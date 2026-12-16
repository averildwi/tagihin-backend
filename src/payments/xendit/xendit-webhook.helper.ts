import { createHash } from 'node:crypto';
import { eligibleProviderAmount } from './qr.helper.js';
import type { XenditPaymentWebhookDto } from '../dto/xendit-payment-webhook.dto.js';

export interface XenditCaptureFact {
  captureId: string;
  captureTimestamp: string;
  captureAmount: number;
}

export interface XenditVerificationFacts {
  event: string;
  businessId: string;
  created: string;
  dataBusinessId: string;
  providerPaymentId: string;
  providerRequestId: string;
  merchantReference: string;
  country: string;
  currency: string;
  channelCode: string;
  type: string;
  captureMethod: string;
  status: string;
  requestAmount: number;
  captures: XenditCaptureFact[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function canonicalTime(value: string): string {
  return new Date(value).toISOString();
}

export function extractVerificationFacts(
  dto: XenditPaymentWebhookDto,
): XenditVerificationFacts {
  const captures = (dto.data.captures ?? [])
    .map((capture) => ({
      captureId: capture.capture_id,
      captureTimestamp: canonicalTime(capture.capture_timestamp),
      captureAmount: capture.capture_amount,
    }))
    .sort(
      (a, b) =>
        a.captureId.localeCompare(b.captureId) ||
        a.captureTimestamp.localeCompare(b.captureTimestamp) ||
        a.captureAmount - b.captureAmount,
    );
  return {
    event: dto.event,
    businessId: dto.business_id,
    created: canonicalTime(dto.created),
    dataBusinessId: dto.data.business_id,
    providerPaymentId: dto.data.payment_id,
    providerRequestId: dto.data.payment_request_id,
    merchantReference: dto.data.reference_id,
    country: dto.data.country,
    currency: dto.data.currency,
    channelCode: dto.data.channel_code,
    type: dto.data.type,
    captureMethod: dto.data.capture_method,
    status: dto.data.status,
    requestAmount: dto.data.request_amount,
    captures,
  };
}

/** Canonical decision-field fingerprint; captures are sorted and extensions excluded. */
export function computeCaptureFingerprint(
  dto: XenditPaymentWebhookDto,
): string {
  const facts = extractVerificationFacts(dto);
  const decision = {
    event: facts.event,
    businessId: facts.businessId,
    dataBusinessId: facts.dataBusinessId,
    providerPaymentId: facts.providerPaymentId,
    providerRequestId: facts.providerRequestId,
    merchantReference: facts.merchantReference,
    country: facts.country,
    currency: facts.currency,
    channelCode: facts.channelCode,
    type: facts.type,
    captureMethod: facts.captureMethod,
    status: facts.status,
    requestAmount: facts.requestAmount,
    captures: facts.captures,
  };
  return createHash('sha256').update(JSON.stringify(decision)).digest('hex');
}

export function parseVerificationFacts(
  value: unknown,
): XenditVerificationFacts | null {
  const record = asRecord(value);
  if (!record) return null;
  const stringKeys = [
    'event',
    'businessId',
    'created',
    'dataBusinessId',
    'providerPaymentId',
    'providerRequestId',
    'merchantReference',
    'country',
    'currency',
    'channelCode',
    'type',
    'captureMethod',
    'status',
  ] as const;
  for (const key of stringKeys) {
    if (typeof record[key] !== 'string') return null;
  }
  if (typeof record.requestAmount !== 'number') return null;
  if (!Array.isArray(record.captures)) return null;
  const captures: XenditCaptureFact[] = [];
  for (const item of record.captures) {
    const capture = asRecord(item);
    if (
      !capture ||
      typeof capture.captureId !== 'string' ||
      typeof capture.captureTimestamp !== 'string' ||
      typeof capture.captureAmount !== 'number'
    ) {
      return null;
    }
    captures.push({
      captureId: capture.captureId,
      captureTimestamp: capture.captureTimestamp,
      captureAmount: capture.captureAmount,
    });
  }
  return {
    event: record.event as string,
    businessId: record.businessId as string,
    created: record.created as string,
    dataBusinessId: record.dataBusinessId as string,
    providerPaymentId: record.providerPaymentId as string,
    providerRequestId: record.providerRequestId as string,
    merchantReference: record.merchantReference as string,
    country: record.country as string,
    currency: record.currency as string,
    channelCode: record.channelCode as string,
    type: record.type as string,
    captureMethod: record.captureMethod as string,
    status: record.status as string,
    requestAmount: record.requestAmount,
    captures,
  };
}

export function evaluateCaptureEligibility(
  facts: XenditVerificationFacts,
  expected: { businessId: string; amountIdr: bigint },
): {
  qualifies: boolean;
  captureAmountIdr: bigint | null;
  captureTimestamp: string | null;
} {
  const singleCapture =
    facts.captures.length === 1 ? facts.captures[0] : undefined;
  const captureAmountIdr = singleCapture
    ? eligibleProviderAmount(singleCapture.captureAmount)
    : null;
  const requestAmount = eligibleProviderAmount(facts.requestAmount);
  const qualifies =
    facts.event === 'payment.capture' &&
    facts.businessId === expected.businessId &&
    facts.dataBusinessId === expected.businessId &&
    facts.country === 'ID' &&
    facts.currency === 'IDR' &&
    facts.channelCode === 'QRIS' &&
    facts.type === 'PAY' &&
    facts.captureMethod === 'AUTOMATIC' &&
    facts.status === 'SUCCEEDED' &&
    requestAmount !== null &&
    requestAmount === expected.amountIdr &&
    facts.captures.length === 1 &&
    captureAmountIdr !== null &&
    captureAmountIdr === expected.amountIdr &&
    singleCapture !== undefined;
  return {
    qualifies,
    captureAmountIdr: captureAmountIdr ?? null,
    captureTimestamp: singleCapture?.captureTimestamp ?? null,
  };
}
