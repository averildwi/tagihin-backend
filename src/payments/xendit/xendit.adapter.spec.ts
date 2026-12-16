import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import {
  XENDIT_TRANSPORT,
  type XenditHttpRequest,
  type XenditHttpResponse,
} from './xendit-transport.js';
import { XenditAdapter } from './xendit.adapter.js';

describe('XenditAdapter', () => {
  let adapter: XenditAdapter;
  let transport: { send: Mock };

  beforeEach(async () => {
    transport = { send: vi.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        XenditAdapter,
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: (key: string) =>
              key === 'XENDIT_TEST_API_KEY' ? 'xnd_test_key' : 'demo-business',
          },
        },
        { provide: XENDIT_TRANSPORT, useValue: transport },
      ],
    }).compile();
    adapter = moduleRef.get(XenditAdapter);
  });

  const createBody = (over: Record<string, unknown> = {}) => ({
    business_id: 'demo-business',
    reference_id: 'ref-1',
    payment_request_id: 'pr-1',
    type: 'PAY',
    country: 'ID',
    currency: 'IDR',
    request_amount: 1800000,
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
        value: 'QR-PAYLOAD',
      },
    ],
    status: 'REQUIRES_ACTION',
    ...over,
  });

  const input = {
    referenceId: 'ref-1',
    amountIdr: 1800000n,
    expiresAt: new Date('2027-01-05T09:00:00.000Z'),
  };

  const request = () => transport.send.mock.calls[0]?.[0] as XenditHttpRequest;

  describe('XenditAdapter.createPaymentRequest', () => {
    it('creates a QRIS PAY request and reads only the QR_STRING presentation action', async () => {
      transport.send.mockResolvedValue({ status: 201, body: createBody() });

      const result = await adapter.createPaymentRequest(input);

      expect(result).toEqual({
        kind: 'created',
        providerRequestId: 'pr-1',
        qrString: 'QR-PAYLOAD',
        expiresAt: new Date('2027-01-05T10:00:00.000Z'),
      });
      const sent = request();
      expect(sent.url).toMatch(/\/v3\/payment_requests$/);
      expect(sent.headers['api-version']).toBe('2024-11-11');
      expect(sent.headers.Authorization).toMatch(/^Basic /);
      expect(JSON.parse(sent.body ?? '{}')).toMatchObject({
        reference_id: 'ref-1',
        type: 'PAY',
        country: 'ID',
        currency: 'IDR',
        request_amount: 1800000,
        capture_method: 'AUTOMATIC',
        channel_code: 'QRIS',
        channel_properties: { expires_at: '2027-01-05T09:00:00.000Z' },
      });
    });

    it.each([
      [
        'an arbitrary action value is returned instead of QR_STRING',
        {
          status: 201,
          body: createBody({
            actions: [
              {
                type: 'PRESENT_TO_CUSTOMER',
                descriptor: 'VIRTUAL_ACCOUNT_NUMBER',
                value: '123',
              },
            ],
          }),
        },
      ],
      [
        'the reference or business does not match',
        { status: 201, body: createBody({ reference_id: 'other' }) },
      ],
      [
        'an expiry is missing',
        { status: 201, body: createBody({ channel_properties: {} }) },
      ],
      ['the provider returns 500', { status: 500, body: {} }],
    ])(
      'returns uncertain when %s',
      async (_case, response: XenditHttpResponse) => {
        transport.send.mockResolvedValue(response);

        const result = await adapter.createPaymentRequest(input);

        expect(result.kind).toBe('uncertain');
      },
    );

    it('returns uncertain when the transport times out or throws', async () => {
      transport.send.mockRejectedValue(new Error('timeout'));

      const result = await adapter.createPaymentRequest(input);

      expect(result).toEqual({ kind: 'uncertain', providerRequestId: null });
    });

    it.each([400, 403, 422])(
      'returns rejected for a verified %i provider rejection',
      async (status) => {
        transport.send.mockResolvedValue({ status, body: { message: 'bad' } });

        const result = await adapter.createPaymentRequest(input);

        expect(result).toEqual({ kind: 'rejected', httpStatus: status });
      },
    );

    it('treats 429 as uncertain rather than a safe rejection', async () => {
      transport.send.mockResolvedValue({ status: 429, body: {} });

      const result = await adapter.createPaymentRequest(input);

      expect(result.kind).toBe('uncertain');
    });
  });

  describe('XenditAdapter.getPaymentRequest', () => {
    const lookupBody = (over: Record<string, unknown> = {}) => ({
      business_id: 'demo-business',
      reference_id: 'ref-1',
      payment_request_id: 'pr-1',
      type: 'PAY',
      country: 'ID',
      currency: 'IDR',
      request_amount: 1800000,
      capture_method: 'AUTOMATIC',
      channel_code: 'QRIS',
      channel_properties: { expires_at: '2027-01-05T10:00:00Z' },
      actions: [
        {
          type: 'PRESENT_TO_CUSTOMER',
          descriptor: 'QR_STRING',
          value: 'QR-PAYLOAD',
        },
      ],
      status: 'REQUIRES_ACTION',
      ...over,
    });

    it('returns a normalized snapshot on success', async () => {
      transport.send.mockResolvedValue({ status: 200, body: lookupBody() });

      const result = await adapter.getPaymentRequest('pr-1');

      expect(result).toEqual({
        kind: 'found',
        snapshot: {
          paymentRequestId: 'pr-1',
          businessId: 'demo-business',
          referenceId: 'ref-1',
          type: 'PAY',
          country: 'ID',
          currency: 'IDR',
          requestAmount: 1800000,
          captureMethod: 'AUTOMATIC',
          channelCode: 'QRIS',
          status: 'REQUIRES_ACTION',
          expiresAt: new Date('2027-01-05T10:00:00.000Z'),
          qrString: 'QR-PAYLOAD',
        },
      });
      expect(request().url).toMatch(/\/v3\/payment_requests\/pr-1$/);
    });

    it.each([
      ['404 not found', { status: 404, body: {} }, 'notFound'],
      ['500 server error', { status: 500, body: {} }, 'transient'],
      ['429 rate limit', { status: 429, body: {} }, 'transient'],
      [
        'malformed body',
        { status: 200, body: { payment_request_id: 'pr-1' } },
        'transient',
      ],
    ])('returns %s as %s', async (_case, response, expected) => {
      transport.send.mockResolvedValue(response);

      const result = await adapter.getPaymentRequest('pr-1');

      expect(result.kind).toBe(expected);
    });

    it('returns transient when the transport throws', async () => {
      transport.send.mockRejectedValue(new Error('offline'));

      const result = await adapter.getPaymentRequest('pr-1');

      expect(result.kind).toBe('transient');
    });
  });
});
