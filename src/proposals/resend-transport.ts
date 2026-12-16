export const RESEND_TRANSPORT = Symbol('RESEND_TRANSPORT');

export interface ResendHttpRequest {
  method: 'POST';
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface ResendHttpResponse {
  status: number;
  body: unknown;
}

/** Provider transport boundary; tests replace it with a fake implementation. */
export interface ResendTransport {
  send(request: ResendHttpRequest): Promise<ResendHttpResponse>;
}
