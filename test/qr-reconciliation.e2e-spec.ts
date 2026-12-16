import { randomBytes, randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  QrReconciliationService,
  reconciliationEventSelect,
} from '../src/payments/xendit/qr-reconciliation.service.js';
import { QrReconciliationWorker } from '../src/payments/xendit/qr-reconciliation.worker.js';
import {
  XENDIT_TRANSPORT,
  type XenditHttpRequest,
  type XenditHttpResponse,
  type XenditTransport,
} from '../src/payments/xendit/xendit-transport.js';
import type { XenditVerificationFacts } from '../src/payments/xendit/xendit-webhook.helper.js';
import { createApp } from './utils/create-app.js';
import { nextIp, provisionOwner, signIn } from './utils/fixtures.js';

type Handler = (req: XenditHttpRequest) => Promise<XenditHttpResponse>;

class ControlledTransport implements XenditTransport {
  calls: XenditHttpRequest[] = [];
  handlers: Handler[] = [];
  defaultHandler: Handler = () => Promise.resolve({ status: 500, body: {} });

  enqueue(handler: Handler): void {
    this.handlers.push(handler);
  }

  async send(req: XenditHttpRequest): Promise<XenditHttpResponse> {
    this.calls.push(req);
    const handler = this.handlers.shift() ?? this.defaultHandler;
    return handler(req);
  }

  reset(): void {
    this.calls = [];
    this.handlers = [];
    this.defaultHandler = () => Promise.resolve({ status: 500, body: {} });
  }
}

describe('Xendit QR reconciliation (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;
  let transport: ControlledTransport;
  let reconciliation: QrReconciliationService;
  let businessId: string;
  const prefix = 'qr-reconciliation-e2e-';

  beforeAll(async () => {
    transport = new ControlledTransport();
    ({ app } = await createApp((builder) =>
      builder
        .overrideProvider(XENDIT_TRANSPORT)
        .useValue(transport)
        .overrideProvider(QrReconciliationWorker)
        .useValue({}),
    ));
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    reconciliation = app.get(QrReconciliationService);
    businessId = app
      .get(ConfigService)
      .getOrThrow<string>('XENDIT_TEST_BUSINESS_ID');
    http = app.getHttpServer();
  });

  async function cleanup() {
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
  }

  afterAll(async () => {
    await cleanup();
    await app.close();
  });

  beforeEach(() => {
    transport.reset();
  });

  afterEach(async () => {
    await cleanup();
  });

  const snapshotBody = (
    providerRequestId: string,
    merchantReference: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    business_id: businessId,
    reference_id: merchantReference,
    payment_request_id: providerRequestId,
    type: 'PAY',
    country: 'ID',
    currency: 'IDR',
    request_amount: 1800000,
    capture_method: 'AUTOMATIC',
    channel_code: 'QRIS',
    channel_properties: {
      expires_at: new Date(Date.now() + 60 * 60_000).toISOString(),
    },
    actions: [
      {
        type: 'PRESENT_TO_CUSTOMER',
        descriptor: 'QR_STRING',
        value: 'QR-RECOVERED',
      },
    ],
    status: 'REQUIRES_ACTION',
    ...overrides,
  });

  const foundHandler =
    (
      providerRequestId: string,
      merchantReference: string,
      overrides: Record<string, unknown> = {},
    ): Handler =>
    () =>
      Promise.resolve({
        status: 200,
        body: snapshotBody(providerRequestId, merchantReference, overrides),
      });

  async function ownerWithInvoice(
    options: {
      invoiceStatus?: 'OPEN' | 'PAYMENT_REVIEW' | 'PAID';
      qrProviderRequestId?: string | null;
      qrStatus?: 'CREATING' | 'ACTIVE' | 'UNCONFIRMED';
      withManualPayment?: boolean;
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
        status: options.invoiceStatus ?? 'OPEN',
      },
      select: { id: true, shareToken: true },
    });
    const merchantReference = `tagihin-qr-${randomUUID()}`;
    const qr = await prisma.qrRequest.create({
      data: {
        invoiceId: invoice.id,
        merchantReference,
        providerRequestId:
          options.qrProviderRequestId === undefined
            ? null
            : options.qrProviderRequestId,
        status: options.qrStatus ?? 'UNCONFIRMED',
        qrString: null,
        expiresAt: null,
      },
      select: { id: true },
    });
    if (options.withManualPayment) {
      await prisma.payment.create({
        data: {
          invoiceId: invoice.id,
          recordedById: owner.user.id,
          source: 'MANUAL_TRANSFER',
          status: 'RECORDED',
          amountIdr: 1800000n,
          paidAt: new Date('2027-01-04T07:12:00.000Z'),
          recordedAt: new Date('2027-01-04T07:13:00.000Z'),
        },
      });
    }
    const token = await signIn(http, owner.email, owner.password);
    return { owner, client, invoice, merchantReference, qr, token };
  }

  function factsFor(input: {
    merchantReference: string;
    providerRequestId: string;
    providerPaymentId: string;
  }): XenditVerificationFacts {
    return {
      event: 'payment.capture',
      businessId,
      created: '2027-01-04T07:12:23.731Z',
      dataBusinessId: businessId,
      providerPaymentId: input.providerPaymentId,
      providerRequestId: input.providerRequestId,
      merchantReference: input.merchantReference,
      country: 'ID',
      currency: 'IDR',
      channelCode: 'QRIS',
      type: 'PAY',
      captureMethod: 'AUTOMATIC',
      status: 'SUCCEEDED',
      requestAmount: 1800000,
      captures: [
        {
          captureId: `cptr-${randomUUID()}`,
          captureTimestamp: '2027-01-04T07:12:37.200Z',
          captureAmount: 1800000,
        },
      ],
    };
  }

  async function createEvent(input: {
    qrRequestId: string;
    merchantReference: string;
    providerRequestId?: string;
    providerPaymentId?: string;
    result?: 'DEFERRED' | 'RECONCILIATION_REQUIRED';
    nextCheckAt?: Date | null;
    verificationAttempts?: number;
  }) {
    const providerRequestId = input.providerRequestId ?? `pr-${randomUUID()}`;
    const providerPaymentId = input.providerPaymentId ?? `py-${randomUUID()}`;
    return prisma.paymentEvent.create({
      data: {
        qrRequestId: input.qrRequestId,
        eventType: 'payment.capture',
        providerPaymentId,
        providerRequestId,
        merchantReference: input.merchantReference,
        captureFingerprint: randomUUID().replaceAll('-', '').padEnd(64, 'a'),
        captureAmountIdr: 1800000n,
        currency: 'IDR',
        result: input.result ?? 'DEFERRED',
        providerCreatedAt: new Date('2027-01-04T07:12:23.731Z'),
        verificationFacts: factsFor({
          merchantReference: input.merchantReference,
          providerRequestId,
          providerPaymentId,
        }),
        nextCheckAt:
          input.nextCheckAt === undefined
            ? new Date(Date.now() - 60_000)
            : input.nextCheckAt,
        verificationAttempts: input.verificationAttempts ?? 0,
      },
      select: { id: true, providerRequestId: true, providerPaymentId: true },
    });
  }

  const callbackPayload = (
    merchantReference: string,
    providerRequestId: string,
    providerPaymentId: string,
  ) => ({
    event: 'payment.capture',
    business_id: businessId,
    created: '2027-01-04T07:12:23.731Z',
    data: {
      business_id: businessId,
      payment_id: providerPaymentId,
      payment_request_id: providerRequestId,
      reference_id: merchantReference,
      country: 'ID',
      currency: 'IDR',
      channel_code: 'QRIS',
      type: 'PAY',
      capture_method: 'AUTOMATIC',
      status: 'SUCCEEDED',
      request_amount: 1800000,
      captures: [
        {
          capture_id: `cptr-${randomUUID()}`,
          capture_timestamp: '2027-01-04T07:12:37.200Z',
          capture_amount: 1800000,
        },
      ],
    },
  });

  it('reconciles an early deferred callback, binds the QR and applies one detected payment', async () => {
    const { invoice, merchantReference, qr } = await ownerWithInvoice();
    const providerRequestId = `pr-${randomUUID()}`;
    const providerPaymentId = `py-${randomUUID()}`;
    await request(http)
      .post('/api/webhooks/xendit')
      .set('X-Forwarded-For', nextIp())
      .set(
        'x-callback-token',
        app.get(ConfigService).getOrThrow<string>('XENDIT_TEST_CALLBACK_TOKEN'),
      )
      .send(
        callbackPayload(
          merchantReference,
          providerRequestId,
          providerPaymentId,
        ),
      )
      .expect(200);

    const deferred = await prisma.paymentEvent.findFirstOrThrow({
      where: { providerPaymentId },
      select: { result: true },
    });
    expect(deferred.result).toBe('DEFERRED');

    const now = new Date(Date.now() + 2 * 60_000);
    transport.enqueue(foundHandler(providerRequestId, merchantReference));
    const outcome = await reconciliation.runOnce(now);
    expect(outcome.processed).toBe(1);

    const event = await prisma.paymentEvent.findFirstOrThrow({
      where: { providerPaymentId },
      select: {
        id: true,
        result: true,
        nextCheckAt: true,
        verificationLeaseId: true,
        verificationLeaseUntil: true,
      },
    });
    expect(event).toMatchObject({
      result: 'MATCHED',
      nextCheckAt: null,
      verificationLeaseId: null,
      verificationLeaseUntil: null,
    });
    const boundQr = await prisma.qrRequest.findUniqueOrThrow({
      where: { id: qr.id },
      select: { providerRequestId: true, status: true, qrString: true },
    });
    expect(boundQr).toMatchObject({
      providerRequestId,
      status: 'ACTIVE',
      qrString: 'QR-RECOVERED',
    });
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { invoiceId: invoice.id },
      select: { eventId: true, source: true, status: true, amountIdr: true },
    });
    expect(payment).toEqual({
      eventId: event.id,
      source: 'XENDIT_TEST',
      status: 'DETECTED',
      amountIdr: 1800000n,
    });
    const storedInvoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { status: true },
    });
    expect(storedInvoice.status).toBe('PAYMENT_REVIEW');

    const again = await reconciliation.runOnce(
      new Date(now.getTime() + 60_000),
    );
    expect(again.processed).toBe(0);
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(1);
    expect(
      await prisma.paymentEvent.count({ where: { providerPaymentId } }),
    ).toBe(1);
  });

  it('backs off transient lookup failures and marks the event RECONCILIATION_REQUIRED after five attempts without replacement', async () => {
    const { invoice, merchantReference, qr } = await ownerWithInvoice();
    const event = await createEvent({
      qrRequestId: qr.id,
      merchantReference,
      nextCheckAt: new Date(Date.now() - 60_000),
    });
    transport.defaultHandler = () => Promise.resolve({ status: 500, body: {} });
    const base = new Date(Date.now() - 10_000);
    let now = base;

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const outcome = await reconciliation.runOnce(now);
      expect(outcome.processed).toBe(1);
      const row = await prisma.paymentEvent.findUniqueOrThrow({
        where: { id: event.id },
        select: {
          result: true,
          verificationAttempts: true,
          nextCheckAt: true,
          verificationLeaseId: true,
        },
      });
      expect(row.result).toBe('DEFERRED');
      expect(row.verificationAttempts).toBe(attempt);
      expect(row.verificationLeaseId).toBeNull();
      const backoff = [1, 2, 4, 8][attempt - 1] ?? 1;
      expect(row.nextCheckAt?.getTime()).toBe(now.getTime() + backoff * 60_000);
      now = new Date(row.nextCheckAt?.getTime() ?? now.getTime());
    }
    const fifth = await reconciliation.runOnce(now);
    expect(fifth.processed).toBe(1);
    const exhausted = await prisma.paymentEvent.findUniqueOrThrow({
      where: { id: event.id },
      select: {
        result: true,
        verificationAttempts: true,
        nextCheckAt: true,
        verificationLeaseId: true,
      },
    });
    expect(exhausted).toEqual({
      result: 'RECONCILIATION_REQUIRED',
      verificationAttempts: 5,
      nextCheckAt: null,
      verificationLeaseId: null,
    });
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(0);
    const qrRow = await prisma.qrRequest.findUniqueOrThrow({
      where: { id: qr.id },
      select: { providerRequestId: true, status: true },
    });
    expect(qrRow.providerRequestId).toBeNull();
    expect(['CREATING', 'UNCONFIRMED']).toContain(qrRow.status);

    transport.reset();
    await request(http)
      .post(`/api/public-invoices/${invoice.shareToken}/prepare-qr`)
      .set('X-Forwarded-For', nextIp())
      .expect(503);
    expect(
      transport.calls.filter((call) => call.method === 'POST'),
    ).toHaveLength(0);
  });

  it('rejects an expired lease without writing reconciliation results', async () => {
    const { invoice, merchantReference, qr } = await ownerWithInvoice();
    const event = await createEvent({
      qrRequestId: qr.id,
      merchantReference,
      nextCheckAt: new Date(Date.now() - 60_000),
    });
    let started!: () => void;
    const lookupStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let resolveLookup!: (response: XenditHttpResponse) => void;
    const pending = new Promise<XenditHttpResponse>((resolve) => {
      resolveLookup = resolve;
    });
    transport.enqueue(() => {
      started();
      return pending;
    });

    const worker = reconciliation.runOnce(new Date());
    await lookupStarted;
    await prisma.paymentEvent.update({
      where: { id: event.id },
      data: { verificationLeaseUntil: new Date(Date.now() - 1000) },
    });
    resolveLookup({
      status: 200,
      body: snapshotBody(event.providerRequestId, merchantReference),
    });
    expect((await worker).processed).toBe(1);

    const row = await prisma.paymentEvent.findUniqueOrThrow({
      where: { id: event.id },
      select: reconciliationEventSelect,
    });
    expect(row.result).toBe('DEFERRED');
    expect(row.verificationAttempts).toBe(1);
    const qrRow = await prisma.qrRequest.findUniqueOrThrow({
      where: { id: qr.id },
      select: { providerRequestId: true },
    });
    expect(qrRow.providerRequestId).toBeNull();
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(0);
    const stored = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { status: true },
    });
    expect(stored.status).toBe('OPEN');
  });

  it('prevents an obsolete worker from overwriting a newer reconciliation pass', async () => {
    const { invoice, merchantReference, qr } = await ownerWithInvoice();
    const event = await createEvent({
      qrRequestId: qr.id,
      merchantReference,
      nextCheckAt: new Date(Date.now() - 60_000),
    });
    let firstStarted!: () => void;
    const firstLookupStarted = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    let resolveFirst!: (response: XenditHttpResponse) => void;
    const firstPending = new Promise<XenditHttpResponse>((resolve) => {
      resolveFirst = resolve;
    });
    transport.enqueue(() => {
      firstStarted();
      return firstPending;
    });
    transport.enqueue(foundHandler(event.providerRequestId, merchantReference));

    const staleWorker = reconciliation.runOnce(new Date());
    await firstLookupStarted;
    await prisma.paymentEvent.update({
      where: { id: event.id },
      data: { verificationLeaseUntil: new Date(Date.now() - 1000) },
    });
    const freshOutcome = await reconciliation.runOnce(new Date());
    expect(freshOutcome.processed).toBe(1);
    const matched = await prisma.paymentEvent.findUniqueOrThrow({
      where: { id: event.id },
      select: { result: true, verificationAttempts: true },
    });
    expect(matched).toEqual({ result: 'MATCHED', verificationAttempts: 2 });

    resolveFirst({
      status: 200,
      body: snapshotBody(event.providerRequestId, merchantReference, {
        status: 'EXPIRED',
        channel_properties: {
          expires_at: new Date(Date.now() - 60_000).toISOString(),
        },
      }),
    });
    await staleWorker;

    const after = await prisma.paymentEvent.findUniqueOrThrow({
      where: { id: event.id },
      select: { result: true, verificationAttempts: true },
    });
    expect(after).toEqual({ result: 'MATCHED', verificationAttempts: 2 });
    const qrRow = await prisma.qrRequest.findUniqueOrThrow({
      where: { id: qr.id },
      select: { providerRequestId: true, status: true },
    });
    expect(qrRow).toEqual({
      providerRequestId: event.providerRequestId,
      status: 'ACTIVE',
    });
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(1);
    expect(
      await prisma.paymentEvent.count({ where: { qrRequestId: qr.id } }),
    ).toBe(1);
  });

  it('quarantines a conflicting binding and keeps proof mismatches visible without payment', async () => {
    const first = await ownerWithInvoice();
    const event = await createEvent({
      qrRequestId: first.qr.id,
      merchantReference: first.merchantReference,
      nextCheckAt: new Date(Date.now() - 60_000),
    });
    const otherProviderId = `pr-${randomUUID()}`;
    await prisma.qrRequest.update({
      where: { id: first.qr.id },
      data: { providerRequestId: otherProviderId, status: 'ACTIVE' },
    });
    transport.enqueue(
      foundHandler(event.providerRequestId, first.merchantReference),
    );
    await reconciliation.runOnce(new Date());

    const qrRow = await prisma.qrRequest.findUniqueOrThrow({
      where: { id: first.qr.id },
      select: { providerRequestId: true, status: true, quarantinedAt: true },
    });
    expect(qrRow.providerRequestId).toBe(otherProviderId);
    expect(qrRow.status).toBe('ACTIVE');
    expect(qrRow.quarantinedAt).toBeInstanceOf(Date);
    const firstEvent = await prisma.paymentEvent.findUniqueOrThrow({
      where: { id: event.id },
      select: { result: true },
    });
    expect(firstEvent.result).toBe('RECONCILIATION_REQUIRED');
    expect(
      await prisma.payment.count({ where: { invoiceId: first.invoice.id } }),
    ).toBe(0);

    const second = await ownerWithInvoice();
    const secondEvent = await createEvent({
      qrRequestId: second.qr.id,
      merchantReference: second.merchantReference,
      nextCheckAt: new Date(Date.now() - 60_000),
    });
    transport.enqueue(
      foundHandler(secondEvent.providerRequestId, second.merchantReference, {
        reference_id: 'different-reference',
      }),
    );
    await reconciliation.runOnce(new Date());
    const secondRow = await prisma.paymentEvent.findUniqueOrThrow({
      where: { id: secondEvent.id },
      select: { result: true },
    });
    expect(secondRow.result).toBe('RECONCILIATION_REQUIRED');
    expect(
      await prisma.payment.count({ where: { invoiceId: second.invoice.id } }),
    ).toBe(0);
  });

  it('re-drives an exhausted event with fresh proof and leaves absent proof visible', async () => {
    const { invoice, merchantReference, qr } = await ownerWithInvoice();
    const event = await createEvent({
      qrRequestId: qr.id,
      merchantReference,
      result: 'RECONCILIATION_REQUIRED',
      nextCheckAt: null,
      verificationAttempts: 5,
    });
    transport.enqueue(foundHandler(event.providerRequestId, merchantReference));

    const result = await reconciliation.reDriveEvent(event.id);

    expect(result.processed).toBe(true);
    const after = await prisma.paymentEvent.findUniqueOrThrow({
      where: { id: event.id },
      select: {
        id: true,
        result: true,
        verificationAttempts: true,
        nextCheckAt: true,
        verificationLeaseId: true,
      },
    });
    expect(after).toMatchObject({
      id: event.id,
      result: 'MATCHED',
      verificationAttempts: 6,
      nextCheckAt: null,
      verificationLeaseId: null,
    });
    expect(
      await prisma.paymentEvent.count({ where: { qrRequestId: qr.id } }),
    ).toBe(1);
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(1);
    const qrRow = await prisma.qrRequest.findUniqueOrThrow({
      where: { id: qr.id },
      select: { providerRequestId: true, status: true },
    });
    expect(qrRow.providerRequestId).toBe(event.providerRequestId);
    expect(qrRow.status).toBe('ACTIVE');

    const second = await ownerWithInvoice();
    const exhausted = await createEvent({
      qrRequestId: second.qr.id,
      merchantReference: second.merchantReference,
      result: 'RECONCILIATION_REQUIRED',
      nextCheckAt: null,
      verificationAttempts: 5,
    });
    transport.enqueue(() => Promise.resolve({ status: 404, body: {} }));
    const absent = await reconciliation.reDriveEvent(exhausted.id);
    expect(absent.processed).toBe(true);
    const stillVisible = await prisma.paymentEvent.findUniqueOrThrow({
      where: { id: exhausted.id },
      select: { result: true, nextCheckAt: true, verificationLeaseId: true },
    });
    expect(stillVisible).toEqual({
      result: 'RECONCILIATION_REQUIRED',
      nextCheckAt: null,
      verificationLeaseId: null,
    });
    expect(
      await prisma.payment.count({ where: { invoiceId: second.invoice.id } }),
    ).toBe(0);
  });

  it('keeps a late proven capture on a paid invoice as an owner-visible reconciliation issue', async () => {
    const { invoice, token, merchantReference, qr } = await ownerWithInvoice({
      invoiceStatus: 'PAID',
      withManualPayment: true,
    });
    const event = await createEvent({
      qrRequestId: qr.id,
      merchantReference,
      nextCheckAt: new Date(Date.now() - 60_000),
    });
    transport.enqueue(foundHandler(event.providerRequestId, merchantReference));

    await reconciliation.runOnce(new Date());

    const eventRow = await prisma.paymentEvent.findUniqueOrThrow({
      where: { id: event.id },
      select: { result: true },
    });
    expect(eventRow.result).toBe('RECONCILIATION_REQUIRED');
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(1);
    const stored = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { status: true },
    });
    expect(stored.status).toBe('PAID');
    const qrRow = await prisma.qrRequest.findUniqueOrThrow({
      where: { id: qr.id },
      select: { providerRequestId: true },
    });
    expect(qrRow.providerRequestId).toBe(event.providerRequestId);

    const detail = await request(http)
      .get(`/api/invoices/${invoice.id}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const detailData = (detail.body as { data: Record<string, unknown> }).data;
    expect(detailData.reconciliation).toEqual({
      eventId: event.id,
      createdAt: expect.any(String) as string,
      reconciliationStatus: 'NEEDS_REVIEW',
      reason: 'Payment evidence requires review',
    });
    const serialized = JSON.stringify(detailData.reconciliation);
    expect(serialized).not.toContain(event.providerRequestId);
    expect(serialized).not.toContain(event.providerPaymentId);
  });

  it('has no public recovery endpoint', async () => {
    await request(http)
      .post('/api/reconcile-xendit-event')
      .set('X-Forwarded-For', nextIp())
      .expect(404);
  });
});
