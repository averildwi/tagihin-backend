import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { AgentRunner } from './agent-runner.js';
import { LlmAdapter } from './llm.adapter.js';
import { AgentToolsService } from './tools/agent-tools.service.js';
import { AgentToolError } from './tools/agent-tool.types.js';

const milestoneId = '11111111-1111-4111-8111-111111111111';
const scope = {
  workspaceId: '22222222-2222-4222-8222-222222222222',
};

describe('AgentRunner.run', () => {
  let runner: AgentRunner;
  let llm: { complete: Mock };
  let tools: { callTool: Mock };

  beforeEach(async () => {
    llm = { complete: vi.fn() };
    tools = { callTool: vi.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        AgentRunner,
        { provide: LlmAdapter, useValue: llm },
        { provide: AgentToolsService, useValue: tools },
      ],
    }).compile();
    runner = moduleRef.get(AgentRunner);
  });

  it('records only actually invoked scoped tool calls and returns observed facts', async () => {
    llm.complete
      .mockResolvedValueOnce({
        content: null,
        toolCalls: [
          {
            id: 'call-1',
            type: 'function',
            function: {
              name: 'read_project_milestones',
              arguments: '{}',
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          candidates: [
            {
              type: 'ISSUE_INVOICE',
              targetId: milestoneId,
              facts: [{ kind: 'MILESTONE', recordId: milestoneId }],
              reason: 'Milestone is ready',
              emailDraft: {
                subject: 'Invoice ready',
                body: 'Please find the invoice: {{shareUrl}}',
              },
            },
          ],
        }),
      });
    tools.callTool.mockResolvedValue({
      data: {
        items: [
          {
            projectId: '33333333-3333-4333-8333-333333333333',
            title: 'Website',
            milestoneId,
            amountIdr: '2400000',
            status: 'READY',
          },
        ],
        nextCursor: null,
      },
      factKeys: [`MILESTONE:${milestoneId}`],
      recordCount: 1,
    });

    const result = await runner.run(scope);

    expect(tools.callTool).toHaveBeenCalledWith(
      'read_project_milestones',
      {},
      scope,
    );
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      type: 'ISSUE_INVOICE',
      targetId: milestoneId,
      facts: [{ kind: 'MILESTONE', recordId: milestoneId }],
    });
    expect(result.observedFacts.has(`MILESTONE:${milestoneId}`)).toBe(true);
    expect(result.trace).toEqual([
      {
        tool: 'read_project_milestones',
        durationMs: expect.any(Number) as number,
        outcome: 'OK',
        recordCount: 1,
      },
    ]);
  });

  it('records a tool failure in the trace and continues without adding facts', async () => {
    llm.complete
      .mockResolvedValueOnce({
        content: null,
        toolCalls: [
          {
            id: 'call-1',
            type: 'function',
            function: {
              name: 'read_invoice_context',
              arguments: '{"invoiceId":"foreign"}',
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        content: '{"candidates":[]}',
      });
    tools.callTool.mockRejectedValue(
      new AgentToolError('Target outside scope'),
    );

    const result = await runner.run(scope);

    expect(result.candidates).toEqual([]);
    expect(result.observedFacts.size).toBe(0);
    expect(result.trace).toEqual([
      {
        tool: 'read_invoice_context',
        durationMs: expect.any(Number) as number,
        outcome: 'ERROR',
        recordCount: 0,
      },
    ]);
    const toolMessage = llm.complete.mock.calls[1]?.[0] as {
      role: string;
      content: string;
    }[];
    const toolResult = toolMessage.find((message) => message.role === 'tool');
    expect(toolResult?.content).toContain('Target outside scope');
  });

  it('rejects malformed final model output as an agent failure', async () => {
    llm.complete.mockResolvedValue({ content: 'not json' });

    await expect(runner.run(scope)).rejects.toBeInstanceOf(AgentToolError);
  });

  it('drops invalid candidate shapes instead of trusting model output', async () => {
    llm.complete.mockResolvedValue({
      content: JSON.stringify({
        candidates: [
          {
            type: 'ISSUE_INVOICE',
            targetId: 'not-a-uuid',
            facts: [{ kind: 'MILESTONE', recordId: milestoneId }],
            reason: 'Bad target',
          },
          {
            type: 'WAIT',
            targetId: milestoneId,
            facts: [{ kind: 'MILESTONE', recordId: milestoneId }],
            reason: 'Still blocked',
          },
        ],
      }),
    });

    const result = await runner.run(scope);

    expect(result.candidates).toEqual([
      {
        type: 'WAIT',
        targetId: milestoneId,
        facts: [{ kind: 'MILESTONE', recordId: milestoneId }],
        reason: 'Still blocked',
      },
    ]);
  });
});
