import { Injectable } from '@nestjs/common';
import type {
  LlmHttpRequest,
  LlmHttpResponse,
  LlmTransport,
} from './llm-transport.js';

@Injectable()
export class FetchLlmTransport implements LlmTransport {
  async send(request: LlmHttpRequest): Promise<LlmHttpResponse> {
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
          // Malformed provider body is a provider failure.
          body = null;
        }
      }
      return { status: response.status, body };
    } finally {
      clearTimeout(timeout);
    }
  }
}
