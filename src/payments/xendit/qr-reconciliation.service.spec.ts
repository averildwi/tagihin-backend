import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ProposalsService } from '../../proposals/proposals.service.js';
import {
  XenditPaymentStatus,
  XenditWebhookEvent,
  type XenditPaymentWebhookDto,
} from '../dto/xendit-payment-webhook.dto.js';
import { QrReconciliationService } from './qr-reconciliation.service.js';
import { XenditAdapter } from './xendit.adapter.js';
import { extractVerificationFacts } from './xendit-webhook.helper.js';

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, randomUUID: () => 'lease-1' };
});

describe('QrReconciliationService', () => {
  let service: QrReconciliationService;
  let prisma: {
    qrRequest: { findUnique: Mock; updateMany: Mock };
    paymentEvent: {
      updateMany: Mock;
      findMany: Mock;
      findUnique: Mock;
    };
    $transaction: Mock;
  };
  let tx: {
    $queryRaw: Mock;
    invoice: { findUnique: Mock; updateMany: Mock };
    paymentEvent: { findUnique: Mock; updateMany: Mock };
    qrRequest: { findUnique: Mock; updateMany: Mock };
    payment: { create: Mock };
  };
  let adapter: {
    businessId: string;
    getPaymentRequest: Mock;
  };

  beforeEach(async () => {
    tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'row' }]),
      invoice: { findUnique: vi.fn(), updateMany: vi.fn() },
      paymentEvent: { findUnique: vi.fn(), updateMany: vi.fn() },
      qrRequest: { findUnique: vi.fn(), updateMany: vi.fn() },
      payment: { create: vi.fn().mockResolvedValue({ id: 'payment-1' }) },
    };
    prisma = {
      qrRequest: {
        findUnique: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      paymentEvent: {
        updateMany: vi.fn(),
        findMany: vi.fn(),
        findUnique: vi.fn(),
      },
      $transaction: vi.fn((arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (client: typeof tx) => Promise<unknown>)(tx)
          : Promise.all(arg as Promise<unknown>[]),
      ),
    };
    adapter = {
      businessId: 'demo-business',
      getPaymentRequest: vi.fn(),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        QrReconciliationService,
        { provide: PrismaService, useValue: prisma },
        { provide: XenditAdapter, useValue: adapter },
        {
          provide: ProposalsService,
          useValue: {
            cancelInvoiceCollectionProposalsTx: vi.fn(),
            ensureSettlementProposalTx: vi.fn(),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(QrReconciliationService);
  });

  const webhookDto = (
    overrides: Partial<XenditPaymentWebhookDto['data']> = {},
  ): XenditPaymentWebhookDto => ({
    event: XenditWebhookEvent.PAYMENT_CAPTURE,
    business_id: 'demo-business',
    created: '2027-01-04T07:12:23.731Z',
    data: {
      business_id: 'demo-business',
      payment_id: 'py-1',
      payment_request_id: 'pr-1',
      reference_id: 'tagihin-qr-ref',
      country: 'ID',
      currency: 'IDR',
      channel_code: 'QRIS',
      type: 'PAY',
      capture_method: 'AUTOMATIC',
      status: XenditPaymentStatus.SUCCEEDED,
      request_amount: 1800000,
      captures: [
        {
          capture_id: 'cptr-1',
          capture_timestamp: '2027-01-04T07:12:37.200Z',
          capture_amount: 1800000,
        },
      ],
      ...overrides,
    },
  });

  const facts = extractVerificationFacts(webhookDto());
  const event = (over: Record<string, unknown> = {}) => ({
    id: 'event-1',
    qrRequestId: 'qr-1',
    eventType: 'payment.capture',
    providerPaymentId: 'py-1',
    providerRequestId: 'pr-1',
    merchantReference: 'tagihin-qr-ref',
    captureFingerprint: 'f'.repeat(64),
    captureAmountIdr: 1800000n,
    currency: 'IDR',
    result: 'DEFERRED',
    providerCreatedAt: new Date('2027-01-04T07:12:23.731Z'),
    verificationFacts: facts,
    nextCheckAt: new Date('2027-01-04T07:13:23.731Z'),
    verificationAttempts: 1,
    verificationLeaseId: 'lease-1',
    verificationLeaseUntil: new Date(Date.now() + 60_000),
    createdAt: new Date('2027-01-04T07:12:23.731Z'),
    ...over,
  });
  const snapshot = (over: Record<string, unknown> = {}) => ({
    paymentRequestId: 'pr-1',
    businessId: 'demo-business',
    referenceId: 'tagihin-qr-ref',
    type: 'PAY',
    country: 'ID',
    currency: 'IDR',
    requestAmount: 1800000,
    captureMethod: 'AUTOMATIC',
    channelCode: 'QRIS',
    status: 'REQUIRES_ACTION',
    expiresAt: new Date(Date.now() + 30 * 60_000),
    qrString: 'QR-PAYLOAD',
    ...over,
  });
  const openInvoice = {
    id: 'invoice-1',
    status: 'OPEN',
    amountIdr: 1800000n,
    milestoneId: null,
    client: { workspaceId: 'ws-1' },
    payment: null,
  };
  const unboundQr = {
    id: 'qr-1',
    merchantReference: 'tagihin-qr-ref',
    providerRequestId: null,
    status: 'UNCONFIRMED',
    qrString: null,
    expiresAt: null,
    quarantinedAt: null,
  };

  it('sweeps stale CREATING, marks exhausted deferred events, and applies a verified lookup', async () => {
    const now = new Date();
    const current = event({ verificationLeaseId: 'lease-1' });
    prisma.qrRequest.updateMany.mockResolvedValue({ count: 1 });
    prisma.paymentEvent.updateMany
      .mockResolvedValueOnce({ count: 2 }) // exhaustion sweep
      .mockResolvedValueOnce({ count: 1 }); // claim
    prisma.paymentEvent.findMany.mockResolvedValue([{ id: 'event-1' }]);
    prisma.paymentEvent.findUnique.mockResolvedValue(current);
    prisma.qrRequest.findUnique.mockResolvedValue({ invoiceId: 'invoice-1' });
    adapter.getPaymentRequest.mockResolvedValue({
      kind: 'found',
      snapshot: snapshot(),
    });
    tx.paymentEvent.findUnique.mockResolvedValue(current);
    tx.invoice.findUnique.mockResolvedValue(openInvoice);
    tx.qrRequest.findUnique.mockResolvedValue(unboundQr);
    tx.qrRequest.updateMany.mockResolvedValue({ count: 1 });
    tx.invoice.updateMany.mockResolvedValue({ count: 1 });
    tx.paymentEvent.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.runOnce(now);

    expect(result).toEqual({ swept: 1, exhausted: 2, processed: 1 });
    expect(prisma.paymentEvent.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'event-1',
          result: 'DEFERRED',
        }) as unknown,
        data: expect.objectContaining({
          verificationLeaseId: expect.any(String) as string,
          verificationAttempts: { increment: 1 },
        }) as unknown,
      }),
    );
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.qrRequest.updateMany.mock.invocationCallOrder[0] as number,
    );
    expect(tx.qrRequest.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'qr-1',
        providerRequestId: null,
        quarantinedAt: null,
      },
      data: expect.objectContaining({
        providerRequestId: 'pr-1',
        status: 'ACTIVE',
        qrString: 'QR-PAYLOAD',
      }) as unknown,
    });
    expect(tx.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: 'invoice-1', status: 'OPEN' },
      data: { status: 'PAYMENT_REVIEW' },
    });
    expect(tx.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        invoiceId: 'invoice-1',
        eventId: 'event-1',
        providerPaymentId: 'py-1',
        source: 'XENDIT_TEST',
        status: 'DETECTED',
        amountIdr: 1800000n,
      }) as unknown,
      select: { id: true },
    });
    expect(tx.paymentEvent.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'event-1',
        result: 'DEFERRED',
        verificationLeaseId: expect.any(String) as string,
      }) as unknown,
      data: expect.objectContaining({ result: 'MATCHED' }) as unknown,
    });
  });

  it('schedules transient lookup failures with backoff and then marks exhaustion', async () => {
    const now = new Date();
    prisma.paymentEvent.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    prisma.paymentEvent.findMany.mockResolvedValue([{ id: 'event-1' }]);
    prisma.paymentEvent.findUnique.mockResolvedValue(event());
    adapter.getPaymentRequest.mockResolvedValue({ kind: 'transient' });

    await service.runOnce(now);

    const update = prisma.paymentEvent.updateMany.mock.calls[2]?.[0] as {
      where: { verificationLeaseUntil: { gt: Date } };
      data: { result: string; nextCheckAt: Date };
    };
    expect(update.where.verificationLeaseUntil.gt).toBeInstanceOf(Date);
    expect(update.data.result).toBe('DEFERRED');
    expect(update.data.nextCheckAt.getTime()).toBe(now.getTime() + 60_000);
    expect(tx.payment.create).not.toHaveBeenCalled();

    prisma.paymentEvent.updateMany.mockReset();
    prisma.paymentEvent.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    prisma.paymentEvent.findUnique.mockResolvedValue(
      event({ verificationAttempts: 5 }),
    );
    await service.runOnce(now);
    expect(prisma.paymentEvent.updateMany.mock.calls[2]?.[0]).toMatchObject({
      data: {
        result: 'RECONCILIATION_REQUIRED',
        nextCheckAt: null,
      },
    });
  });

  it('leaves the event visible and creates no payment when lookup is not found or proof conflicts', async () => {
    prisma.paymentEvent.findMany.mockResolvedValue([{ id: 'event-1' }]);
    prisma.paymentEvent.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    prisma.paymentEvent.findUnique.mockResolvedValue(event());
    adapter.getPaymentRequest.mockResolvedValue({ kind: 'notFound' });

    await service.runOnce(new Date());
    expect(prisma.paymentEvent.updateMany.mock.calls[2]?.[0]).toMatchObject({
      data: expect.objectContaining({
        result: 'RECONCILIATION_REQUIRED',
      }) as unknown,
    });
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('quarantines a conflicting binding during reconciliation without creating payment', async () => {
    prisma.paymentEvent.findMany.mockResolvedValue([{ id: 'event-1' }]);
    prisma.paymentEvent.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    prisma.paymentEvent.findUnique.mockResolvedValue(event());
    prisma.qrRequest.findUnique.mockResolvedValue({ invoiceId: 'invoice-1' });
    adapter.getPaymentRequest.mockResolvedValue({
      kind: 'found',
      snapshot: snapshot(),
    });
    tx.paymentEvent.findUnique.mockResolvedValue(event());
    tx.invoice.findUnique.mockResolvedValue(openInvoice);
    tx.qrRequest.findUnique.mockResolvedValue({
      ...unboundQr,
      providerRequestId: 'pr-other',
      status: 'ACTIVE',
    });
    tx.paymentEvent.updateMany.mockResolvedValue({ count: 1 });

    await service.runOnce(new Date());

    expect(tx.qrRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'qr-1', quarantinedAt: null },
      data: { quarantinedAt: expect.any(Date) as Date },
    });
    expect(tx.invoice.updateMany).not.toHaveBeenCalled();
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('keeps a late verified capture as reconciliation when the invoice is already paid', async () => {
    prisma.paymentEvent.findMany.mockResolvedValue([{ id: 'event-1' }]);
    prisma.paymentEvent.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    prisma.paymentEvent.findUnique.mockResolvedValue(event());
    prisma.qrRequest.findUnique.mockResolvedValue({ invoiceId: 'invoice-1' });
    adapter.getPaymentRequest.mockResolvedValue({
      kind: 'found',
      snapshot: snapshot(),
    });
    tx.paymentEvent.findUnique.mockResolvedValue(event());
    tx.invoice.findUnique.mockResolvedValue({
      ...openInvoice,
      status: 'PAID',
      payment: { id: 'payment-existing' },
    });
    tx.qrRequest.findUnique.mockResolvedValue(unboundQr);
    tx.qrRequest.updateMany.mockResolvedValue({ count: 1 });
    tx.paymentEvent.updateMany.mockResolvedValue({ count: 1 });

    await service.runOnce(new Date());

    expect(tx.invoice.updateMany).not.toHaveBeenCalled();
    expect(tx.payment.create).not.toHaveBeenCalled();
    expect(tx.paymentEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          result: 'RECONCILIATION_REQUIRED',
        }) as unknown,
      }),
    );
  });

  it('rejects an expired or lost lease before writing reconciliation results', async () => {
    prisma.paymentEvent.findMany.mockResolvedValue([{ id: 'event-1' }]);
    prisma.paymentEvent.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    prisma.paymentEvent.findUnique.mockResolvedValue(event());
    prisma.qrRequest.findUnique.mockResolvedValue({ invoiceId: 'invoice-1' });
    adapter.getPaymentRequest.mockResolvedValue({
      kind: 'found',
      snapshot: snapshot(),
    });
    tx.paymentEvent.findUnique.mockResolvedValue(
      event({ verificationLeaseUntil: new Date(Date.now() - 1000) }),
    );

    await service.runOnce(new Date());

    expect(tx.qrRequest.findUnique).not.toHaveBeenCalled();
    expect(tx.qrRequest.updateMany).not.toHaveBeenCalled();
    expect(tx.payment.create).not.toHaveBeenCalled();
    expect(tx.paymentEvent.updateMany).not.toHaveBeenCalled();
  });

  it('re-drives an exhausted event with fresh proof without changing event identity', async () => {
    prisma.paymentEvent.updateMany.mockResolvedValue({ count: 1 });
    prisma.paymentEvent.findUnique.mockResolvedValue(
      event({
        result: 'RECONCILIATION_REQUIRED',
        verificationAttempts: 5,
        nextCheckAt: null,
      }),
    );
    prisma.qrRequest.findUnique.mockResolvedValue({ invoiceId: 'invoice-1' });
    adapter.getPaymentRequest.mockResolvedValue({
      kind: 'found',
      snapshot: snapshot(),
    });
    tx.paymentEvent.findUnique.mockResolvedValue(
      event({
        verificationAttempts: 6,
        result: 'DEFERRED',
      }),
    );
    tx.invoice.findUnique.mockResolvedValue(openInvoice);
    tx.qrRequest.findUnique.mockResolvedValue(unboundQr);
    tx.qrRequest.updateMany.mockResolvedValue({ count: 1 });
    tx.invoice.updateMany.mockResolvedValue({ count: 1 });
    tx.paymentEvent.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.reDriveEvent('event-1');

    expect(result).toEqual({ processed: true });
    expect(prisma.paymentEvent.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'event-1',
        result: { in: ['DEFERRED', 'RECONCILIATION_REQUIRED'] },
      }) as unknown,
      data: expect.objectContaining({
        result: 'DEFERRED',
        verificationAttempts: { increment: 1 },
      }) as unknown,
    });
    expect(tx.paymentEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'event-1' }) as unknown,
        data: expect.objectContaining({ result: 'MATCHED' }) as unknown,
      }),
    );
    expect(tx.payment.create).toHaveBeenCalled();
  });

  it('returns processed false when an event cannot be leased', async () => {
    prisma.paymentEvent.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.reDriveEvent('event-1')).resolves.toEqual({
      processed: false,
    });
  });
});
