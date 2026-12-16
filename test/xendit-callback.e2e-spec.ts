import { randomBytes, randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  XENDIT_TRANSPORT,
  type XenditHttpRequest,
  type XenditHttpResponse,
  type XenditTransport,
} from '../src/payments/xendit/xendit-transport.js';
import { createApp } from './utils/create-app.js';
import { nextIp, provisionOwner, signIn } from './utils/fixtures.js';

class CountingTransport implements XenditTransport {
  calls: XenditHttpRequest[] = [];
  send(req: XenditHttpRequest): Promise<XenditHttpResponse> {
    this.calls.push(req);
    return Promise.resolve({ status: 500, body: {} });
  }
}

describe('Xendit callback (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;
  let transport: CountingTransport;
  let businessId: string;
  let callbackToken: string;
  const prefix = 'xendit-callback-e2e-';

  beforeAll(async () => {
    transport = new CountingTransport();
    ({ app } = await createApp((builder) =>
      builder.overrideProvider(XENDIT_TRANSPORT).useValue(transport),
    ));
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    const config = app.get(ConfigService);
    businessId = config.getOrThrow<string>('XENDIT_TEST_BUSINESS_ID');
    callbackToken = config.getOrThrow<string>('XENDIT_TEST_CALLBACK_TOKEN');
    http = app.getHttpServer();
  });

  afterAll(async () => {
    const owned = {
      client: { workspace: { owner: { email: { startsWith: prefix } } } },
    };
    await prisma.auditEvent.deleteMany({
      where: { workspace: { owner: { email: { startsWith: prefix } } } },
    });
    await prisma.proposalRevision.deleteMany({
      where: {
        proposal: { workspace: { owner: { email: { startsWith: prefix } } } },
      },
    });
    await prisma.proposal.deleteMany({
      where: { workspace: { owner: { email: { startsWith: prefix } } } },
    });
    await prisma.payment.deleteMany({ where: { invoice: owned } });
    await prisma.paymentEvent.deleteMany({
      where: { qrRequest: { invoice: owned } },
    });
    await prisma.qrRequest.deleteMany({ where: { invoice: owned } });
    await prisma.invoice.deleteMany({ where: owned });
    await prisma.client.deleteMany({
      where: { workspace: { owner: { email: { startsWith: prefix } } } },
    });
    await prisma.workspace.deleteMany({
      where: { owner: { email: { startsWith: prefix } } },
    });
    await prisma.user.deleteMany({
      where: { email: { startsWith: prefix } },
    });
    await app.close();
  });

  beforeEach(() => {
    transport.calls = [];
  });

  async function ownerWithInvoice(
    options: {
      status?: 'OPEN' | 'PAYMENT_REVIEW' | 'PAID';
      bindQr?: boolean;
      providerRequestId?: string | null;
      merchantReference?: string;
      qrStatus?: 'CREATING' | 'ACTIVE' | 'UNCONFIRMED';
      quarantined?: boolean;
    } = {},
  ) {
    const owner = await provisionOwner(prisma, hashing, { prefix });
    if (!owner.workspace) throw new Error('workspace not provisioned');
    const client = await prisma.client.create({
      data: {
        workspaceId: owner.workspace.id,
        displayName: 'Studio Demo',
        email: 'studio@example.test',
      },
      select: { id: true },
    });
    const shareToken = randomBytes(32).toString('base64url');
    const invoice = await prisma.invoice.create({
      data: {
        clientId: client.id,
        reference: `INV-${randomUUID().slice(0, 8).toUpperCase()}`,
        shareToken,
        issuerName: 'Issuer Workspace',
        clientName: 'Studio Demo',
        amountIdr: 1800000n,
        dueOn: new Date('2027-01-05T00:00:00.000Z'),
        status: options.status ?? 'OPEN',
      },
      select: { id: true, reference: true, shareToken: true },
    });
    const merchantReference =
      options.merchantReference ?? `tagihin-qr-${randomUUID()}`;
    const providerRequestId =
      options.providerRequestId === undefined
        ? undefined
        : options.providerRequestId;
    let qrRequestId: string | null = null;
    if (options.bindQr !== false) {
      const qr = await prisma.qrRequest.create({
        data: {
          invoiceId: invoice.id,
          merchantReference,
          providerRequestId:
            providerRequestId === undefined
              ? `pr-${randomUUID()}`
              : providerRequestId,
          status: options.qrStatus ?? 'ACTIVE',
          qrString: 'QR-PAYLOAD',
          expiresAt: new Date(Date.now() + 60 * 60_000),
          ...(options.quarantined ? { quarantinedAt: new Date() } : {}),
        },
        select: { id: true },
      });
      qrRequestId = qr.id;
    }
    const token = await signIn(http, owner.email, owner.password);
    return {
      owner,
      client,
      invoice,
      token,
      merchantReference,
      qrRequestId,
    };
  }

  const payload = (
    merchantReference: string,
    providerRequestId: string,
    overrides: {
      event?: string;
      providerPaymentId?: string;
      businessId?: string;
      dataBusinessId?: string;
      requestAmount?: number;
      captureAmount?: number;
      status?: string;
      channelCode?: string;
      captures?: unknown[];
      created?: string;
      extraRoot?: Record<string, unknown>;
      extraData?: Record<string, unknown>;
    } = {},
  ) => ({
    event: overrides.event ?? 'payment.capture',
    business_id: overrides.businessId ?? businessId,
    created: overrides.created ?? '2027-01-04T07:12:23.731Z',
    data: {
      business_id: overrides.dataBusinessId ?? businessId,
      payment_id: overrides.providerPaymentId ?? `py-${randomUUID()}`,
      payment_request_id: providerRequestId,
      reference_id: merchantReference,
      country: 'ID',
      currency: 'IDR',
      channel_code: overrides.channelCode ?? 'QRIS',
      type: 'PAY',
      capture_method: 'AUTOMATIC',
      status: overrides.status ?? 'SUCCEEDED',
      request_amount: overrides.requestAmount ?? 1800000,
      captures:
        overrides.captures === undefined
          ? [
              {
                capture_id: `cptr-${randomUUID()}`,
                capture_timestamp: '2027-01-04T07:12:37.200Z',
                capture_amount: overrides.captureAmount ?? 1800000,
              },
            ]
          : overrides.captures,
      payment_details: { payer_name: 'ignored extension' },
      ...overrides.extraData,
    },
    metadata: { ignored: true },
    ...overrides.extraRoot,
  });

  const callback = (
    body: unknown,
    token: string = callbackToken,
    ip = nextIp(),
  ) => {
    const req = request(http)
      .post('/api/webhooks/xendit')
      .set('X-Forwarded-For', ip);
    if (token !== '') req.set('x-callback-token', token);
    return req.send(body as object);
  };

  it('rejects missing or wrong callback tokens and malformed consumed bodies without writing', async () => {
    const { merchantReference } = await ownerWithInvoice();
    const body = payload(merchantReference, `pr-${randomUUID()}`);

    const missing = await callback(body, '').expect(401);
    expect((missing.body as { message: string }).message).toBe(
      'Invalid callback token',
    );
    await callback(body, 'wrong-token').expect(401);
    await request(http)
      .post('/api/webhooks/xendit')
      .set('X-Forwarded-For', nextIp())
      .send(body)
      .expect(401);

    const badNumber = payload(merchantReference, `pr-${randomUUID()}`, {
      requestAmount: '1800000' as unknown as number,
    });
    await callback(badNumber).expect(400);
    const badTimestamp = payload(merchantReference, `pr-${randomUUID()}`, {
      created: '2027-01-04T07:12:23',
    });
    await callback(badTimestamp).expect(400);
    const missingCaptures = payload(merchantReference, `pr-${randomUUID()}`, {
      captures: [],
    });
    await callback(missingCaptures).expect(400);
    const nullCaptures = payload(merchantReference, `pr-${randomUUID()}`, {
      captures: null as unknown as unknown[],
    });
    await callback(nullCaptures).expect(400);

    expect(await prisma.paymentEvent.count()).toBe(0);
  });

  it('acknowledges a qualifying capture once, moves OPEN to PAYMENT_REVIEW and ignores extensions', async () => {
    const { invoice, token, merchantReference } = await ownerWithInvoice();
    const providerRequestId = await prisma.qrRequest
      .findFirstOrThrow({
        where: { invoiceId: invoice.id },
        select: { providerRequestId: true },
      })
      .then((row) => row.providerRequestId as string);
    const providerPaymentId = `py-${randomUUID()}`;
    const body = payload(merchantReference, providerRequestId, {
      providerPaymentId,
      extraRoot: { arbitrary_provider_extension: { nested: true } },
    });

    const res = await callback(body).expect(200);
    expect(res.body).toMatchObject({
      statusCode: 200,
      message: 'Webhook acknowledged',
      data: null,
    });

    const storedInvoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { status: true },
    });
    expect(storedInvoice.status).toBe('PAYMENT_REVIEW');

    const payments = await prisma.payment.findMany({
      where: { invoiceId: invoice.id },
      select: {
        source: true,
        status: true,
        amountIdr: true,
        paidAt: true,
        eventId: true,
        providerPaymentId: true,
        recordedAt: true,
        recordedById: true,
        bankReference: true,
      },
    });
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      source: 'XENDIT_TEST',
      status: 'DETECTED',
      amountIdr: 1800000n,
      paidAt: new Date('2027-01-04T07:12:37.200Z'),
      providerPaymentId,
      recordedAt: null,
      recordedById: null,
      bankReference: null,
    });
    expect(payments[0]?.eventId).toEqual(expect.any(String));

    const events = await prisma.paymentEvent.findMany({
      where: { providerPaymentId },
      select: {
        id: true,
        result: true,
        qrRequestId: true,
        captureAmountIdr: true,
        nextCheckAt: true,
        verificationFacts: true,
      },
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      result: 'MATCHED',
      captureAmountIdr: 1800000n,
      nextCheckAt: null,
    });
    expect(events[0]?.qrRequestId).toEqual(expect.any(String));
    expect(events[0]?.id).toBe(payments[0]?.eventId);
    const facts = JSON.stringify(events[0]?.verificationFacts);
    expect(facts).not.toContain('ignored extension');
    expect(facts).not.toContain('arbitrary_provider_extension');

    const replay = await callback(body).expect(200);
    expect((replay.body as { message: string }).message).toBe(
      'Webhook acknowledged',
    );
    expect(
      await prisma.paymentEvent.count({ where: { providerPaymentId } }),
    ).toBe(1);
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(1);

    const publicRes = await request(http)
      .get(`/api/public-invoices/${invoice.shareToken}`)
      .set('X-Forwarded-For', nextIp())
      .expect(200);
    expect(
      (publicRes.body as { data: Record<string, unknown> }).data,
    ).toMatchObject({
      status: 'PAYMENT_REVIEW',
      statusLabel: 'Pembayaran terdeteksi, sedang ditinjau',
      paymentOptions: [],
    });

    const list = await request(http)
      .get('/api/payments?status=DETECTED&source=XENDIT_TEST')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect((list.body as { meta: { total: number } }).meta.total).toBe(1);
  });

  it('stores fractional or mismatched captures as MISMATCHED without creating a receipt', async () => {
    const { invoice, merchantReference } = await ownerWithInvoice();
    const providerRequestId = await prisma.qrRequest
      .findFirstOrThrow({
        where: { invoiceId: invoice.id },
        select: { providerRequestId: true },
      })
      .then((row) => row.providerRequestId as string);

    const fractionalPayment = `py-${randomUUID()}`;
    await callback(
      payload(merchantReference, providerRequestId, {
        providerPaymentId: fractionalPayment,
        captureAmount: 1800000.5,
      }),
    ).expect(200);
    await callback(
      payload(merchantReference, providerRequestId, {
        providerPaymentId: `py-${randomUUID()}`,
        captureAmount: 1700000,
      }),
    ).expect(200);
    await callback(
      payload(merchantReference, providerRequestId, {
        providerPaymentId: `py-${randomUUID()}`,
        status: 'PENDING',
      }),
    ).expect(200);
    await callback(
      payload(merchantReference, providerRequestId, {
        providerPaymentId: `py-${randomUUID()}`,
        dataBusinessId: 'other-business',
      }),
    ).expect(200);

    const events = await prisma.paymentEvent.findMany({
      where: { qrRequest: { invoiceId: invoice.id } },
      select: {
        providerPaymentId: true,
        result: true,
        captureAmountIdr: true,
      },
    });
    expect(events).toHaveLength(4);
    expect(events.every((event) => event.result === 'MISMATCHED')).toBe(true);
    expect(
      events.find((event) => event.providerPaymentId === fractionalPayment)
        ?.captureAmountIdr,
    ).toBeNull();
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(0);
    const stored = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { status: true },
    });
    expect(stored.status).toBe('OPEN');
  });

  it('defers a capture on an unbound reservation and deduplicates replay', async () => {
    const { invoice, merchantReference, qrRequestId } = await ownerWithInvoice({
      providerRequestId: null,
      qrStatus: 'CREATING',
    });
    const providerRequestId = `pr-${randomUUID()}`;
    const providerPaymentId = `py-${randomUUID()}`;
    const body = payload(merchantReference, providerRequestId, {
      providerPaymentId,
    });

    await callback(body).expect(200);
    await callback(body).expect(200);

    const events = await prisma.paymentEvent.findMany({
      where: { providerPaymentId },
      select: {
        qrRequestId: true,
        result: true,
        nextCheckAt: true,
        verificationAttempts: true,
        verificationLeaseId: true,
      },
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      qrRequestId,
      result: 'DEFERRED',
      verificationAttempts: 0,
      verificationLeaseId: null,
    });
    expect(events[0]?.nextCheckAt).toBeInstanceOf(Date);
    const qr = await prisma.qrRequest.findUniqueOrThrow({
      where: { id: qrRequestId as string },
      select: { providerRequestId: true, status: true },
    });
    expect(qr).toEqual({ providerRequestId: null, status: 'CREATING' });
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(0);
  });

  it('quarantines a conflicting bound provider ID, hides QR and creates no receipt', async () => {
    const originalProviderId = `pr-${randomUUID()}`;
    const { invoice, merchantReference, qrRequestId } = await ownerWithInvoice({
      providerRequestId: originalProviderId,
    });
    transport.calls = [];

    await callback(payload(merchantReference, `pr-${randomUUID()}`)).expect(
      200,
    );

    const qr = await prisma.qrRequest.findUniqueOrThrow({
      where: { id: qrRequestId as string },
      select: {
        providerRequestId: true,
        status: true,
        quarantinedAt: true,
      },
    });
    expect(qr.providerRequestId).toBe(originalProviderId);
    expect(qr.status).toBe('ACTIVE');
    expect(qr.quarantinedAt).toBeInstanceOf(Date);
    const event = await prisma.paymentEvent.findFirstOrThrow({
      where: { qrRequestId: qrRequestId as string },
      select: { result: true },
    });
    expect(event.result).toBe('RECONCILIATION_REQUIRED');
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(0);

    const pub = await request(http)
      .get(`/api/public-invoices/${invoice.shareToken}`)
      .set('X-Forwarded-For', nextIp())
      .expect(200);
    expect((pub.body as { data: Record<string, unknown> }).data).toMatchObject({
      paymentOptions: [{ channel: 'QRIS', testMode: true, available: false }],
    });
    await request(http)
      .post(`/api/public-invoices/${invoice.shareToken}/prepare-qr`)
      .set('X-Forwarded-For', nextIp())
      .expect(503);
    expect(transport.calls).toHaveLength(0);
  });

  it('preserves a late capture as reconciliation when the invoice is already paid', async () => {
    const { invoice, token, merchantReference } = await ownerWithInvoice();
    const providerRequestId = await prisma.qrRequest
      .findFirstOrThrow({
        where: { invoiceId: invoice.id },
        select: { providerRequestId: true },
      })
      .then((row) => row.providerRequestId as string);
    const transferRes = await request(http)
      .post(`/api/invoices/${invoice.id}/record-transfer`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send({
        amountIdr: '1800000',
        paidAt: '2027-01-04T14:12:00+07:00',
      })
      .expect(200);
    expect((transferRes.body as { message: string }).message).toBe(
      'Transfer recorded',
    );

    const providerPaymentId = `py-${randomUUID()}`;
    await callback(
      payload(merchantReference, providerRequestId, { providerPaymentId }),
    ).expect(200);

    const events = await prisma.paymentEvent.findMany({
      where: { providerPaymentId },
      select: { result: true },
    });
    expect(events).toEqual([{ result: 'RECONCILIATION_REQUIRED' }]);
    const payments = await prisma.payment.findMany({
      where: { invoiceId: invoice.id },
      select: { source: true },
    });
    expect(payments).toEqual([{ source: 'MANUAL_TRANSFER' }]);
    const stored = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { status: true },
    });
    expect(stored.status).toBe('PAID');
  });

  it('serializes concurrent identical callbacks into one receipt', async () => {
    const { invoice, merchantReference } = await ownerWithInvoice();
    const providerRequestId = await prisma.qrRequest
      .findFirstOrThrow({
        where: { invoiceId: invoice.id },
        select: { providerRequestId: true },
      })
      .then((row) => row.providerRequestId as string);
    const providerPaymentId = `py-${randomUUID()}`;
    const body = payload(merchantReference, providerRequestId, {
      providerPaymentId,
    });

    const responses = await Promise.all([
      callback(body),
      callback(body),
      callback(body),
    ]);
    expect(responses.map((res) => res.status)).toEqual([200, 200, 200]);
    expect(
      await prisma.paymentEvent.count({ where: { providerPaymentId } }),
    ).toBe(1);
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(1);
    const stored = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { status: true },
    });
    expect(stored.status).toBe('PAYMENT_REVIEW');
  });

  it('races a transfer and a callback into exactly one receipt without double counting', async () => {
    const { invoice, token, merchantReference } = await ownerWithInvoice();
    const providerRequestId = await prisma.qrRequest
      .findFirstOrThrow({
        where: { invoiceId: invoice.id },
        select: { providerRequestId: true },
      })
      .then((row) => row.providerRequestId as string);
    const providerPaymentId = `py-${randomUUID()}`;

    const [transferRes, callbackRes] = await Promise.all([
      request(http)
        .post(`/api/invoices/${invoice.id}/record-transfer`)
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${token}`)
        .send({
          amountIdr: '1800000',
          paidAt: '2027-01-04T14:12:00+07:00',
        }),
      callback(
        payload(merchantReference, providerRequestId, {
          providerPaymentId,
        }),
      ),
    ]);

    expect([200, 400]).toContain(transferRes.status);
    expect(callbackRes.status).toBe(200);
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(1);
    expect(
      await prisma.paymentEvent.count({ where: { providerPaymentId } }),
    ).toBe(1);
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { invoiceId: invoice.id },
      select: { source: true, status: true },
    });
    const storedInvoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { status: true },
    });
    if (transferRes.status === 200) {
      expect(payment).toEqual({
        source: 'MANUAL_TRANSFER',
        status: 'RECORDED',
      });
      expect(storedInvoice.status).toBe('PAID');
    } else {
      expect(payment).toEqual({ source: 'XENDIT_TEST', status: 'DETECTED' });
      expect(storedInvoice.status).toBe('PAYMENT_REVIEW');
    }
  });
});
