import { randomBytes } from 'node:crypto';

export const QRIS_MIN_IDR = 1n;
/** Xendit QRIS documented maximum request amount. */
export const QRIS_MAX_IDR = 10_000_000n;
export const QR_EXPIRY_MINUTES = 30;
export const CREATING_STALE_MS = 2 * 60_000;

export function isSupportedQrAmount(amount: bigint): boolean {
  return (
    amount >= QRIS_MIN_IDR &&
    amount <= QRIS_MAX_IDR &&
    amount <= BigInt(Number.MAX_SAFE_INTEGER)
  );
}

export function toProviderQrAmount(amount: bigint): number | null {
  return isSupportedQrAmount(amount) ? Number(amount) : null;
}

/**
 * Converts a provider numeric amount only when it is a safe whole rupiah value
 * inside the QRIS range; fractional or out-of-range wire values disqualify.
 */
export function eligibleProviderAmount(value: unknown): bigint | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (!Number.isSafeInteger(value)) return null;
  if (value < Number(QRIS_MIN_IDR) || value > Number(QRIS_MAX_IDR)) return null;
  return BigInt(value);
}

export function generateMerchantReference(): string {
  return `tagihin-qr-${randomBytes(12).toString('hex')}`;
}

export function formatQrInstructions(qrString: string, expiresAt: Date) {
  return {
    channel: 'QRIS' as const,
    testMode: true as const,
    qrString,
    expiresAt: expiresAt.toISOString(),
  };
}
