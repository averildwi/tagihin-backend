import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pick(
  source: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> {
  const projected: Record<string, unknown> = {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      projected[key] = source[key];
    }
  }
  return projected;
}

/** Projects only consumed webhook fields so provider extension fields stay ignored. */
export function projectXenditWebhookPayload(raw: unknown): unknown {
  const root = asRecord(raw);
  if (!root) return raw;
  const projected = pick(root, ['event', 'business_id', 'created']);
  if (Object.prototype.hasOwnProperty.call(root, 'data')) {
    const data = asRecord(root.data);
    if (!data) {
      projected.data = root.data;
    } else {
      const projectedData = pick(data, [
        'business_id',
        'payment_id',
        'payment_request_id',
        'reference_id',
        'country',
        'currency',
        'channel_code',
        'type',
        'capture_method',
        'status',
        'request_amount',
      ]);
      if (Object.prototype.hasOwnProperty.call(data, 'captures')) {
        if (Array.isArray(data.captures)) {
          projectedData.captures = data.captures.map((item) => {
            const capture = asRecord(item);
            return capture
              ? pick(capture, [
                  'capture_id',
                  'capture_timestamp',
                  'capture_amount',
                ])
              : item;
          });
        } else {
          projectedData.captures = data.captures;
        }
      }
      projected.data = projectedData;
    }
  }
  return projected;
}

@Injectable()
export class XenditWebhookProjectionMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    if (req.body !== undefined) {
      req.body = projectXenditWebhookPayload(req.body);
    }
    next();
  }
}
