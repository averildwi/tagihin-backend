export const LLM_TRANSPORT = Symbol('LLM_TRANSPORT');

export interface LlmHttpRequest {
  method: 'POST';
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface LlmHttpResponse {
  status: number;
  body: unknown;
}

/** Provider transport boundary; tests replace it with a fake implementation. */
export interface LlmTransport {
  send(request: LlmHttpRequest): Promise<LlmHttpResponse>;
}

export interface LlmToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: LlmToolCall[];
  tool_call_id?: string;
}

export interface LlmToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}
