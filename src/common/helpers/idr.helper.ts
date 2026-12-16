/** PostgreSQL signed BIGINT maximum, used for exact whole-rupiah amounts. */
export const IDR_MAX = 9223372036854775807n;

export function idrToString(value: bigint): string {
  return value.toString();
}

export function parseIdr(value: string): bigint {
  return BigInt(value);
}
