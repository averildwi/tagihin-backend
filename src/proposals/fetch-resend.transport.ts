import { Injectable } from '@nestjs/common';
import type {
  ResendHttpRequest,
  ResendHttpResponse,
  ResendTransport,
} from './resend-transport.js';

@Injectable()
export class FetchResendTransport implements ResendTransport {
  async send(request: ResendHttpRequest): Promise<ResendHttpResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        signal: controller.signal,
      });
      const text = await response.text();
      let body: unknown = null;
      if (text.length > 0) {
        try {
          body = JSON.parse(text) as unknown;
        } catch {
          // Malformed provider body cannot prove acceptance.
          body = null;
        }
      }
      return { status: response.status, body };
    } finally {
      clearTimeout(timeout);
    }
  }
}
