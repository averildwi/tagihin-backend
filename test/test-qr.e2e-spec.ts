import { randomBytes, randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { QrService } from '../src/payments/xendit/qr.service.js';
import {
  XENDIT_TRANSPORT,
  type XenditHttpRequest,
  type XenditHttpResponse,
  type XenditTransport,
} from '../src/payments/xendit/xendit-transport.js';
import { createApp } from './utils/create-app.js';
import { nextIp, provisionOwner, signIn } from './utils/fixtures.js';

class FakeXenditTransport implements XenditTransport {
  calls: XenditHttpRequest[] = [];
  createHandler: (
    body: Record<string, unknown>,
  ) => Promise<XenditHttpResponse> = () =>
    Promise.resolve({ status: 500, body: {} });
  lookupHandler: (id: string) => Promise<XenditHttpResponse> = () =>
    Promise.resolve({ status: 500, body: {} });

  async send(req: XenditHttpRequest): Promise<XenditHttpResponse> {
    this.calls.push(req);
    if (req.method === 'POST') {
      return this.createHandler(
        JSON.parse(req.body ?? '{}') as Record<string, unknown>,
      );
    }
    const id = decodeURIComponent(req.url.split('/').pop() ?? '');
    return this.lookupHandler(id);
  }

  createCalls() {
    return this.calls.filter((call) => call.method === 'POST');
  }
}

describe('Test QR preparation (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;
  let transport: FakeXenditTransport;
  let businessId: string;
  const prefix = 'test-qr-e2e-';

  beforeAll(async () => {
    transport = new FakeXenditTransport();
    ({ app } = await createApp((builder) =>
      builder.overrideProvider(XENDIT_TRANSPORT).useValue(transport),
    ));
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    businessId = app
      .get(ConfigService)
      .getOrThrow<string>('XENDIT_TEST_BUSINESS_ID');
    http = app.getHttpServer();
  });

  afterAll(async () => {
    const owned = {
      client: { workspace: { owner: { email: { startsWith: prefix } } } },
    };
    await prisma.qrRequest.deleteMany({ where: { invoice: owned } });
    await prisma.payment.deleteMany({ where: { invoice: owned } });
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
    transport.createHandler = () => Promise.resolve({ status: 500, body: {} });
    transport.lookupHandler = () => Promise.resolve({ status: 500, body: {} });
  });

  async function ownerWithInvoice(
    overrides: {
      amountIdr?: bigint;
      status?: 'OPEN' | 'PAYMENT_REVIEW' | 'PAID';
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
        amountIdr: overrides.amountIdr ?? 1800000n,
        dueOn: new Date('2027-01-05T00:00:00.000Z'),
        status: overrides.status ?? 'OPEN',
      },
      select: { id: true, reference: true, shareToken: true },
    });
    const token = await signIn(http, owner.email, owner.password);
    return { owner, client, invoice, token };
  }

  const prepare = (shareToken: string) =>
    request(http)
      .post(`/api/public-invoices/${shareToken}/prepare-qr`)
      .set('X-Forwarded-For', nextIp());

  const publicInvoice = (shareToken: string) =>
    request(http)
      .get(`/api/public-invoices/${shareToken}`)
      .set('X-Forwarded-For', nextIp());

  const createResponse = (
    body: Record<string, unknown>,
    overrides: Record<string, unknown> = {},
  ): XenditHttpResponse => ({
    status: 201,
    body: {
      business_id: businessId,
      reference_id: body.reference_id,
      payment_request_id: `pr-${randomUUID()}`,
      type: 'PAY',
      country: 'ID',
      currency: 'IDR',
      request_amount: body.request_amount,
      capture_method: 'AUTOMATIC',
      channel_code: 'QRIS',
      channel_properties: { expires_at: '2027-01-05T10:00:00Z' },
      actions: [
        {
          type: 'REDIRECT_CUSTOMER',
          descriptor: 'WEB_URL',
          value: 'https://wrong',
        },
        {
          type: 'PRESENT_TO_CUSTOMER',
          descriptor: 'QR_STRING',
          value: '000201QR-PAYLOAD',
        },
      ],
      status: 'REQUIRES_ACTION',
      ...overrides,
    },
  });

  it('rejects missing token, paid/review invoices and unsupported amounts without provider I/O', async () => {
    await request(http)
      .post('/api/public-invoices/short/prepare-qr')
      .set('X-Forwarded-For', nextIp())
      .expect(404);
    await prepare('A'.repeat(43)).expect(404);

    const review = await ownerWithInvoice({ status: 'PAYMENT_REVIEW' });
    await prepare(review.invoice.shareToken).expect(400);
    const paid = await ownerWithInvoice({ status: 'PAID' });
    await prepare(paid.invoice.shareToken).expect(400);
    const tooLarge = await ownerWithInvoice({ amountIdr: 10_000_001n });
    await prepare(tooLarge.invoice.shareToken).expect(400);

    expect(transport.calls).toHaveLength(0);
    expect(
      await prisma.qrRequest.count({
        where: {
          invoice: {
            client: { workspace: { owner: { email: { startsWith: prefix } } } },
          },
        },
      }),
    ).toBe(0);
  });

  it('reserves one QR, returns exact instructions, reuses it and exposes availability', async () => {
    const { invoice } = await ownerWithInvoice();
    transport.createHandler = (body) => Promise.resolve(createResponse(body));

    const first = await prepare(invoice.shareToken).expect(200);
    const firstData = (first.body as { data: Record<string, unknown> }).data;
    expect(firstData).toEqual({
      channel: 'QRIS',
      testMode: true,
      qrString: '000201QR-PAYLOAD',
      expiresAt: '2027-01-05T10:00:00.000Z',
    });
    expect(transport.createCalls()).toHaveLength(1);
    const sentBody = JSON.parse(
      transport.createCalls()[0]?.body ?? '{}',
    ) as Record<string, unknown>;
    expect(sentBody).toMatchObject({
      type: 'PAY',
      country: 'ID',
      currency: 'IDR',
      request_amount: 1800000,
      capture_method: 'AUTOMATIC',
      channel_code: 'QRIS',
    });

    const rows = await prisma.qrRequest.findMany({
      where: { invoiceId: invoice.id },
      select: {
        status: true,
        qrString: true,
        providerRequestId: true,
        merchantReference: true,
      },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'ACTIVE',
      qrString: '000201QR-PAYLOAD',
    });
    expect(rows[0]?.merchantReference).toBe(sentBody.reference_id);
    expect(rows[0]?.providerRequestId).toEqual(expect.any(String));

    const second = await prepare(invoice.shareToken).expect(200);
    expect((second.body as { data: unknown }).data).toEqual(firstData);
    expect(transport.createCalls()).toHaveLength(1);

    const pub = await publicInvoice(invoice.shareToken).expect(200);
    expect((pub.body as { data: Record<string, unknown> }).data).toMatchObject({
      status: 'OPEN',
      paymentOptions: [{ channel: 'QRIS', testMode: true, available: true }],
    });
  });

  it('reserves CREATING before provider I/O so a concurrent prepare cannot spawn a second request', async () => {
    const { invoice } = await ownerWithInvoice();
    let providerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      providerStarted = resolve;
    });
    let release!: (response: XenditHttpResponse) => void;
    const released = new Promise<XenditHttpResponse>((resolve) => {
      release = resolve;
    });
    transport.createHandler = (body) => {
      providerStarted();
      return released.then(() => createResponse(body));
    };

    const first = prepare(invoice.shareToken).then((res) => res);
    await started;
    await prepare(invoice.shareToken).expect(503);
    release({ status: 0, body: null });
    expect((await first).status).toBe(200);
    expect(transport.createCalls()).toHaveLength(1);
    expect(
      await prisma.qrRequest.count({ where: { invoiceId: invoice.id } }),
    ).toBe(1);
  });

  it('marks an uncertain create UNCONFIRMED and never replaces it on repeat or public page', async () => {
    const { invoice } = await ownerWithInvoice();
    transport.createHandler = () => Promise.reject(new Error('timeout'));

    const res = await prepare(invoice.shareToken).expect(503);
    expect((res.body as { message: string }).message).toBe(
      'Payment instructions unavailable',
    );
    const rows = await prisma.qrRequest.findMany({
      where: { invoiceId: invoice.id },
      select: { status: true, providerRequestId: true },
    });
    expect(rows).toEqual([{ status: 'UNCONFIRMED', providerRequestId: null }]);

    await prepare(invoice.shareToken).expect(503);
    expect(transport.createCalls()).toHaveLength(1);
    const pub = await publicInvoice(invoice.shareToken).expect(200);
    expect((pub.body as { data: Record<string, unknown> }).data).toMatchObject({
      paymentOptions: [{ channel: 'QRIS', testMode: true, available: false }],
    });
  });

  it('marks a verified rejection UNAVAILABLE and allows one later attempt', async () => {
    const { invoice } = await ownerWithInvoice();
    transport.createHandler = () => Promise.resolve({ status: 400, body: {} });

    await prepare(invoice.shareToken).expect(503);
    let rows = await prisma.qrRequest.findMany({
      where: { invoiceId: invoice.id },
      select: { status: true },
    });
    expect(rows).toEqual([{ status: 'UNAVAILABLE' }]);

    transport.createHandler = (body) => Promise.resolve(createResponse(body));
    await prepare(invoice.shareToken).expect(200);
    expect(transport.createCalls()).toHaveLength(2);
    rows = await prisma.qrRequest.findMany({
      where: { invoiceId: invoice.id },
      select: { status: true },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((row) => row.status).sort()).toEqual([
      'ACTIVE',
      'UNAVAILABLE',
    ]);
  });

  it('does not replace a locally expired ACTIVE QR without provider proof', async () => {
    const { invoice } = await ownerWithInvoice();
    const providerRequestId = `pr-${randomUUID()}`;
    const merchantReference = `tagihin-qr-${randomUUID()}`;
    await prisma.qrRequest.create({
      data: {
        invoiceId: invoice.id,
        merchantReference,
        providerRequestId,
        status: 'ACTIVE',
        qrString: 'OLD-QR',
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    transport.lookupHandler = () => Promise.resolve({ status: 500, body: {} });

    await prepare(invoice.shareToken).expect(503);
    expect(transport.createCalls()).toHaveLength(0);
    const row = await prisma.qrRequest.findUniqueOrThrow({
      where: { merchantReference },
      select: { status: true },
    });
    expect(row.status).toBe('ACTIVE');
    const pub = await publicInvoice(invoice.shareToken).expect(200);
    expect((pub.body as { data: Record<string, unknown> }).data).toMatchObject({
      paymentOptions: [{ channel: 'QRIS', testMode: true, available: false }],
    });
  });

  it('replaces an expired QR only after authoritative provider proof and keeps old references', async () => {
    const { invoice } = await ownerWithInvoice();
    const providerRequestId = `pr-${randomUUID()}`;
    const merchantReference = `tagihin-qr-${randomUUID()}`;
    const oldExpiry = new Date(Date.now() - 60_000);
    await prisma.qrRequest.create({
      data: {
        invoiceId: invoice.id,
        merchantReference,
        providerRequestId,
        status: 'ACTIVE',
        qrString: 'OLD-QR',
        expiresAt: oldExpiry,
      },
    });
    transport.lookupHandler = () =>
      Promise.resolve({
        status: 200,
        body: {
          business_id: businessId,
          reference_id: merchantReference,
          payment_request_id: providerRequestId,
          type: 'PAY',
          country: 'ID',
          currency: 'IDR',
          request_amount: 1800000,
          capture_method: 'AUTOMATIC',
          channel_code: 'QRIS',
          channel_properties: { expires_at: oldExpiry.toISOString() },
          actions: [],
          status: 'EXPIRED',
        },
      });
    transport.createHandler = (body) => Promise.resolve(createResponse(body));

    const res = await prepare(invoice.shareToken).expect(200);
    expect((res.body as { data: Record<string, unknown> }).data).toMatchObject({
      channel: 'QRIS',
      testMode: true,
      qrString: '000201QR-PAYLOAD',
    });
    const rows = await prisma.qrRequest.findMany({
      where: { invoiceId: invoice.id },
      select: { merchantReference: true, status: true },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows).toHaveLength(2);
    expect(
      rows.find((row) => row.merchantReference === merchantReference)?.status,
    ).toBe('EXPIRED');
    expect(rows.some((row) => row.status === 'ACTIVE')).toBe(true);
    expect(transport.createCalls()).toHaveLength(1);
  });

  it('blocks replacement and hides QR when an attempt is quarantined', async () => {
    const { invoice } = await ownerWithInvoice();
    await prisma.qrRequest.create({
      data: {
        invoiceId: invoice.id,
        merchantReference: `tagihin-qr-${randomUUID()}`,
        providerRequestId: `pr-${randomUUID()}`,
        status: 'ACTIVE',
        qrString: 'OLD-QR',
        expiresAt: new Date(Date.now() + 60_000),
        quarantinedAt: new Date(),
      },
    });

    await prepare(invoice.shareToken).expect(503);
    expect(transport.calls).toHaveLength(0);
    const pub = await publicInvoice(invoice.shareToken).expect(200);
    expect((pub.body as { data: Record<string, unknown> }).data).toMatchObject({
      paymentOptions: [{ channel: 'QRIS', testMode: true, available: false }],
    });
  });

  it('moves stale CREATING reservations to UNCONFIRMED without releasing the slot', async () => {
    const { invoice } = await ownerWithInvoice();
    const qr = await prisma.qrRequest.create({
      data: {
        invoiceId: invoice.id,
        merchantReference: `tagihin-qr-${randomUUID()}`,
        status: 'CREATING',
        createdAt: new Date(Date.now() - 10 * 60_000),
      },
      select: { id: true },
    });
    const qrService = app.get(QrService);

    expect(await qrService.sweepStaleCreating()).toBeGreaterThan(0);
    const row = await prisma.qrRequest.findUniqueOrThrow({
      where: { id: qr.id },
      select: { status: true },
    });
    expect(row.status).toBe('UNCONFIRMED');
    await prepare(invoice.shareToken).expect(503);
    expect(transport.createCalls()).toHaveLength(0);
  });
});
