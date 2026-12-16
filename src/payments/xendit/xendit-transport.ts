export const XENDIT_TRANSPORT = Symbol('XENDIT_TRANSPORT');

export interface XenditHttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}

export interface XenditHttpResponse {
  status: number;
  body: unknown;
}

/** Provider transport boundary; tests replace it with a fake implementation. */
export interface XenditTransport {
  send(request: XenditHttpRequest): Promise<XenditHttpResponse>;
}
