import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isInstant } from '../../common/helpers/date.helper.js';
import {
  XENDIT_TRANSPORT,
  type XenditHttpRequest,
  type XenditHttpResponse,
  type XenditTransport,
} from './xendit-transport.js';
import type {
  XenditCreateResult,
  XenditLookupResult,
  XenditPaymentRequestSnapshot,
} from './xendit.types.js';

const XENDIT_BASE_URL = 'https://api.xendit.co';
const XENDIT_API_VERSION = '2024-11-11';
const XENDIT_TIMEOUT_MS = 10_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function parseExpiresAt(channelProperties: unknown): Date | null {
  const properties = asRecord(channelProperties);
  if (!properties) return null;
  const raw = nonEmptyString(properties.expires_at);
  if (!raw || !isInstant(raw)) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Reads only the documented QR presentation action, never another action value. */
function findQrString(actions: unknown): string | null {
  if (!Array.isArray(actions)) return null;
  for (const item of actions) {
    const action = asRecord(item);
    if (!action) continue;
    if (
      action.type === 'PRESENT_TO_CUSTOMER' &&
      action.descriptor === 'QR_STRING'
    ) {
      const value = nonEmptyString(action.value);
      if (value) return value;
    }
  }
  return null;
}

function parseSnapshot(body: unknown): XenditPaymentRequestSnapshot | null {
  const record = asRecord(body);
  if (!record) return null;
  const paymentRequestId = nonEmptyString(record.payment_request_id);
  const businessId = nonEmptyString(record.business_id);
  const referenceId = nonEmptyString(record.reference_id);
  const type = nonEmptyString(record.type);
  const country = nonEmptyString(record.country);
  const currency = nonEmptyString(record.currency);
  const captureMethod = nonEmptyString(record.capture_method);
  const channelCode = nonEmptyString(record.channel_code);
  const status = nonEmptyString(record.status);
  if (
    !paymentRequestId ||
    !businessId ||
    !referenceId ||
    !type ||
    !country ||
    !currency ||
    !captureMethod ||
    !channelCode ||
    !status
  ) {
    return null;
  }
  if (
    typeof record.request_amount !== 'number' ||
    !Number.isFinite(record.request_amount) ||
    record.request_amount < 0
  ) {
    return null;
  }
  return {
    paymentRequestId,
    businessId,
    referenceId,
    type,
    country,
    currency,
    requestAmount: record.request_amount,
    captureMethod,
    channelCode,
    status,
    expiresAt: parseExpiresAt(record.channel_properties),
    qrString: findQrString(record.actions),
  };
}

@Injectable()
export class XenditAdapter {
  private readonly apiKey: string;
  readonly businessId: string;

  constructor(
    config: ConfigService,
    @Inject(XENDIT_TRANSPORT) private readonly transport: XenditTransport,
  ) {
    this.apiKey = config.getOrThrow<string>('XENDIT_TEST_API_KEY');
    this.businessId = config.getOrThrow<string>('XENDIT_TEST_BUSINESS_ID');
  }

  private headers(): Record<string, string> {
    const credentials = Buffer.from(`${this.apiKey}:`).toString('base64');
    return {
      Authorization: `Basic ${credentials}`,
      'api-version': XENDIT_API_VERSION,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  private async send(
    request: Omit<XenditHttpRequest, 'headers' | 'timeoutMs'>,
  ): Promise<XenditHttpResponse | null> {
    try {
      return await this.transport.send({
        ...request,
        headers: this.headers(),
        timeoutMs: XENDIT_TIMEOUT_MS,
      });
    } catch {
      return null;
    }
  }

  async createPaymentRequest(input: {
    referenceId: string;
    amountIdr: bigint;
    expiresAt: Date;
  }): Promise<XenditCreateResult> {
    if (
      input.amountIdr <= 0n ||
      input.amountIdr > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return { kind: 'uncertain', providerRequestId: null };
    }
    const amount = Number(input.amountIdr);
    const response = await this.send({
      method: 'POST',
      url: `${XENDIT_BASE_URL}/v3/payment_requests`,
      body: JSON.stringify({
        reference_id: input.referenceId,
        type: 'PAY',
        country: 'ID',
        currency: 'IDR',
        request_amount: amount,
        capture_method: 'AUTOMATIC',
        channel_code: 'QRIS',
        channel_properties: { expires_at: input.expiresAt.toISOString() },
      }),
    });
    if (!response) return { kind: 'uncertain', providerRequestId: null };

    if (response.status >= 200 && response.status < 300) {
      const record = asRecord(response.body);
      const providerRequestId = record
        ? nonEmptyString(record.payment_request_id)
        : null;
      if (!record || !providerRequestId) {
        return { kind: 'uncertain', providerRequestId: null };
      }
      if (
        record.reference_id !== input.referenceId ||
        record.business_id !== this.businessId ||
        record.type !== 'PAY' ||
        record.country !== 'ID' ||
        record.currency !== 'IDR' ||
        record.channel_code !== 'QRIS' ||
        (record.capture_method !== undefined &&
          record.capture_method !== 'AUTOMATIC') ||
        typeof record.request_amount !== 'number' ||
        !Number.isFinite(record.request_amount) ||
        record.request_amount !== amount
      ) {
        return { kind: 'uncertain', providerRequestId };
      }
      const qrString = findQrString(record.actions);
      const expiresAt = parseExpiresAt(record.channel_properties);
      if (!qrString || !expiresAt) {
        return { kind: 'uncertain', providerRequestId };
      }
      return { kind: 'created', providerRequestId, qrString, expiresAt };
    }
    if (
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 429
    ) {
      return { kind: 'rejected', httpStatus: response.status };
    }
    return { kind: 'uncertain', providerRequestId: null };
  }

  async getPaymentRequest(
    paymentRequestId: string,
  ): Promise<XenditLookupResult> {
    const response = await this.send({
      method: 'GET',
      url: `${XENDIT_BASE_URL}/v3/payment_requests/${encodeURIComponent(paymentRequestId)}`,
    });
    if (!response) return { kind: 'transient' };
    if (response.status === 200) {
      const snapshot = parseSnapshot(response.body);
      return snapshot ? { kind: 'found', snapshot } : { kind: 'transient' };
    }
    if (response.status === 404) return { kind: 'notFound' };
    if (
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 429
    ) {
      return { kind: 'notFound' };
    }
    return { kind: 'transient' };
  }
}
