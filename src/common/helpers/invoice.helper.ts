import { randomBytes } from 'node:crypto';

export function generateShareToken(): string {
  // 32 random bytes encode to exactly 43 base64url characters.
  return randomBytes(32).toString('base64url');
}

export function generateInvoiceReference(): string {
  return `INV-${randomBytes(6).toString('hex').toUpperCase()}`;
}
