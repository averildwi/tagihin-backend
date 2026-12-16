import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { formatDateOnly, wibToday } from '../../common/helpers/date.helper.js';
import { idrToString } from '../../common/helpers/idr.helper.js';
import { isUuidLike } from '../../proposals/proposal.helper.js';
import { deriveMilestoneStatus } from '../../milestones/milestone.helper.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  AgentToolError,
  type AgentToolName,
  type AgentToolResult,
  type InvoiceToolRow,
  type MilestoneToolRow,
  type ToolScope,
} from './agent-tool.types.js';

const DEFAULT_TOOL_LIMIT = 20;
const MAX_TOOL_LIMIT = 50;

interface ToolCursor {
  createdAt: Date;
  id: string;
}

function encodeCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(
    JSON.stringify({ c: row.createdAt.toISOString(), i: row.id }),
  ).toString('base64url');
}

function decodeCursor(value: string): ToolCursor {
  try {
    const raw = JSON.parse(
      Buffer.from(value, 'base64url').toString('utf8'),
    ) as Record<string, unknown> | null;
    if (
      !raw ||
      typeof raw.c !== 'string' ||
      typeof raw.i !== 'string' ||
      !isUuidLike(raw.i)
    ) {
      throw new AgentToolError('Invalid cursor');
    }
    const createdAt = new Date(raw.c);
    if (Number.isNaN(createdAt.getTime())) {
      throw new AgentToolError('Invalid cursor');
    }
    return { createdAt, id: raw.i };
  } catch (error) {
    if (error instanceof AgentToolError) throw error;
    throw new AgentToolError('Invalid cursor');
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AgentToolError('Invalid tool input');
  }
  return value as Record<string, unknown>;
}

function parseOptionalUuid(
  input: Record<string, unknown>,
  key: string,
): string | undefined {
  if (!(key in input) || input[key] === undefined) return undefined;
  const value = input[key];
  if (!isUuidLike(value)) {
    throw new AgentToolError('Invalid target ID');
  }
  return value;
}

function parseLimit(input: Record<string, unknown>): number {
  if (!('limit' in input) || input.limit === undefined) {
    return DEFAULT_TOOL_LIMIT;
  }
  const value = input.limit;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_TOOL_LIMIT
  ) {
    throw new AgentToolError('Invalid page limit');
  }
  return value;
}

function parseCursor(input: Record<string, unknown>): ToolCursor | undefined {
  if (!('cursor' in input) || input.cursor === undefined) return undefined;
  if (typeof input.cursor !== 'string' || input.cursor.length === 0) {
    throw new AgentToolError('Invalid cursor');
  }
  return decodeCursor(input.cursor);
}

@Injectable()
export class AgentToolsService {
  constructor(private readonly prisma: PrismaService) {}

  async callTool(
    name: AgentToolName,
    rawArgs: unknown,
    scope: ToolScope,
  ): Promise<AgentToolResult> {
    const input = asRecord(rawArgs ?? {});
    if (name === 'read_project_milestones') {
      return this.readProjectMilestones(input, scope);
    }
    if (name === 'read_invoice_context') {
      return this.readInvoiceContext(input, scope);
    }
    throw new AgentToolError('Unknown tool');
  }

  async readProjectMilestones(
    input: Record<string, unknown>,
    scope: ToolScope,
  ): Promise<AgentToolResult> {
    const projectId = parseOptionalUuid(input, 'projectId');
    const cursor = parseCursor(input);
    const limit = parseLimit(input);

    if (projectId) {
      if (scope.projectIds && !scope.projectIds.includes(projectId)) {
        throw new AgentToolError('Target outside scope');
      }
      const project = await this.prisma.project.findUnique({
        where: { id: projectId },
        select: {
          id: true,
          client: { select: { workspaceId: true } },
        },
      });
      if (!project || project.client.workspaceId !== scope.workspaceId) {
        throw new AgentToolError('Target outside scope');
      }
    }

    if (!projectId && scope.projectIds && scope.projectIds.length === 0) {
      return {
        data: { items: [], nextCursor: null },
        factKeys: [],
        recordCount: 0,
      };
    }

    const where: Prisma.MilestoneWhereInput = {
      project: { client: { workspaceId: scope.workspaceId } },
    };
    if (projectId) {
      where.projectId = projectId;
    } else if (scope.projectIds) {
      where.projectId = { in: scope.projectIds };
    }
    if (cursor) {
      where.OR = [
        { createdAt: { gt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { gt: cursor.id } },
      ];
    }

    const rows = await this.prisma.milestone.findMany({
      where,
      select: {
        id: true,
        projectId: true,
        label: true,
        amountIdr: true,
        trigger: true,
        readyOn: true,
        progressCondition: true,
        progressConfirmedAt: true,
        agreedDueOn: true,
        createdAt: true,
        invoice: { select: { id: true } },
        project: { select: { title: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    const items: MilestoneToolRow[] = page.map((row) => ({
      projectId: row.projectId,
      title: row.project.title,
      milestoneId: row.id,
      amountIdr: idrToString(row.amountIdr),
      status: deriveMilestoneStatus(
        {
          trigger: row.trigger,
          readyOn: row.readyOn,
          progressConfirmedAt: row.progressConfirmedAt,
          invoice: row.invoice,
        },
        wibToday(),
      ),
      trigger: row.trigger,
      readyOn: row.readyOn ? formatDateOnly(row.readyOn) : null,
      progressCondition: row.progressCondition,
      progressConfirmedAt: row.progressConfirmedAt
        ? row.progressConfirmedAt.toISOString()
        : null,
      agreedDueOn: row.agreedDueOn ? formatDateOnly(row.agreedDueOn) : null,
      invoiceId: row.invoice?.id ?? null,
    }));

    return {
      data: {
        items,
        nextCursor: hasMore && last ? encodeCursor(last) : null,
      },
      factKeys: items.map((item) => `MILESTONE:${item.milestoneId}`),
      recordCount: items.length,
    };
  }

  async readInvoiceContext(
    input: Record<string, unknown>,
    scope: ToolScope,
  ): Promise<AgentToolResult> {
    const invoiceId = parseOptionalUuid(input, 'invoiceId');
    const cursor = parseCursor(input);
    const limit = parseLimit(input);

    if (invoiceId) {
      const target = await this.prisma.invoice.findUnique({
        where: { id: invoiceId },
        select: {
          id: true,
          milestone: { select: { projectId: true } },
          client: { select: { workspaceId: true } },
        },
      });
      if (!target || target.client.workspaceId !== scope.workspaceId) {
        throw new AgentToolError('Target outside scope');
      }
      if (
        scope.projectIds &&
        (!target.milestone ||
          !scope.projectIds.includes(target.milestone.projectId))
      ) {
        throw new AgentToolError('Target outside scope');
      }
    }

    if (!invoiceId && scope.projectIds && scope.projectIds.length === 0) {
      return {
        data: { items: [], nextCursor: null },
        factKeys: [],
        recordCount: 0,
      };
    }

    const where: Prisma.InvoiceWhereInput = {
      client: { workspaceId: scope.workspaceId },
    };
    if (scope.projectIds) {
      where.milestone = { projectId: { in: scope.projectIds } };
    }
    if (invoiceId) where.id = invoiceId;
    if (cursor) {
      where.OR = [
        { createdAt: { gt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { gt: cursor.id } },
      ];
    }

    const rows = await this.prisma.invoice.findMany({
      where,
      select: {
        id: true,
        milestoneId: true,
        amountIdr: true,
        dueOn: true,
        status: true,
        createdAt: true,
        payment: {
          select: { id: true, source: true, status: true, amountIdr: true },
        },
        promises: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { id: true, promisedOn: true, note: true },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    const factKeys: string[] = [];
    const items: InvoiceToolRow[] = page.map((row) => {
      factKeys.push(`INVOICE:${row.id}`);
      const item: InvoiceToolRow = {
        invoiceId: row.id,
        milestoneId: row.milestoneId,
        amountIdr: idrToString(row.amountIdr),
        dueOn: formatDateOnly(row.dueOn),
        status: row.status,
      };
      if (row.payment) {
        factKeys.push(`PAYMENT:${row.payment.id}`);
        item.payment = {
          id: row.payment.id,
          source: row.payment.source,
          status: row.payment.status,
          amountIdr: idrToString(row.payment.amountIdr),
        };
      }
      const promise = row.promises[0];
      if (promise) {
        factKeys.push(`PAYMENT_PROMISE:${promise.id}`);
        item.latestPromise = {
          id: promise.id,
          promisedOn: formatDateOnly(promise.promisedOn),
          ...(promise.note ? { note: promise.note } : {}),
        };
      }
      return item;
    });

    return {
      data: {
        items,
        nextCursor: hasMore && last ? encodeCursor(last) : null,
      },
      factKeys,
      recordCount: items.length,
    };
  }
}
