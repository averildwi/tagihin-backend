import { Injectable } from '@nestjs/common';
import type {
  XenditHttpRequest,
  XenditHttpResponse,
  XenditTransport,
} from './xendit-transport.js';

@Injectable()
export class FetchXenditTransport implements XenditTransport {
  async send(request: XenditHttpRequest): Promise<XenditHttpResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        ...(request.body !== undefined ? { body: request.body } : {}),
        signal: controller.signal,
      });
      const text = await response.text();
      let body: unknown = null;
      if (text.length > 0) {
        try {
          body = JSON.parse(text) as unknown;
        } catch {
          // Malformed provider body is classified by the adapter as uncertain.
          body = null;
        }
      }
      return { status: response.status, body };
    } finally {
      clearTimeout(timeout);
    }
  }
}
