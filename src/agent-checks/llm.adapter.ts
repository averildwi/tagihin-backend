import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  LLM_TRANSPORT,
  type LlmMessage,
  type LlmToolCall,
  type LlmToolDefinition,
  type LlmTransport,
} from './llm-transport.js';

const LLM_URL = 'https://api.tokenrouter.com/v1/chat/completions';
const LLM_TIMEOUT_MS = 20_000;

export class LlmUnavailableError extends Error {}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseToolCalls(value: unknown): LlmToolCall[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const calls: LlmToolCall[] = [];
  for (const item of value) {
    const record = asRecord(item);
    const fn = record ? asRecord(record.function) : null;
    if (
      !record ||
      typeof record.id !== 'string' ||
      record.type !== 'function' ||
      !fn ||
      typeof fn.name !== 'string' ||
      typeof fn.arguments !== 'string'
    ) {
      return undefined;
    }
    calls.push({
      id: record.id,
      type: 'function',
      function: { name: fn.name, arguments: fn.arguments },
    });
  }
  return calls;
}

@Injectable()
export class LlmAdapter {
  private readonly apiKey: string;
  private readonly model: string;

  constructor(
    config: ConfigService,
    @Inject(LLM_TRANSPORT) private readonly transport: LlmTransport,
  ) {
    this.apiKey = config.getOrThrow<string>('LLM_API_KEY');
    this.model = config.getOrThrow<string>('LLM_MODEL');
  }

  async complete(
    messages: LlmMessage[],
    tools: LlmToolDefinition[],
  ): Promise<{ content: string | null; toolCalls?: LlmToolCall[] }> {
    let response;
    try {
      response = await this.transport.send({
        method: 'POST',
        url: LLM_URL,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          messages,
          tools,
          tool_choice: 'auto',
          temperature: 0,
        }),
        timeoutMs: LLM_TIMEOUT_MS,
      });
    } catch {
      throw new LlmUnavailableError('LLM provider unavailable');
    }

    if (response.status < 200 || response.status >= 300) {
      throw new LlmUnavailableError('LLM provider unavailable');
    }
    const body = asRecord(response.body);
    const choices = body && Array.isArray(body.choices) ? body.choices : null;
    const first = choices && choices.length > 0 ? asRecord(choices[0]) : null;
    const message = first ? asRecord(first.message) : null;
    if (!message) {
      throw new LlmUnavailableError('LLM provider unavailable');
    }
    const content =
      typeof message.content === 'string' ? message.content : null;
    const toolCalls =
      message.tool_calls === undefined
        ? undefined
        : parseToolCalls(message.tool_calls);
    if (message.tool_calls !== undefined && toolCalls === undefined) {
      throw new LlmUnavailableError('LLM provider unavailable');
    }
    if (content === null && (!toolCalls || toolCalls.length === 0)) {
      throw new LlmUnavailableError('LLM provider unavailable');
    }
    return { content, ...(toolCalls ? { toolCalls } : {}) };
  }
}
