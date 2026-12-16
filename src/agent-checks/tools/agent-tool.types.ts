export type AgentToolName = 'read_project_milestones' | 'read_invoice_context';

export interface ToolScope {
  workspaceId: string;
  projectIds?: string[];
}

export type ToolFactKey = string;

export interface AgentToolResult {
  data: unknown;
  factKeys: ToolFactKey[];
  recordCount: number;
}

export interface AgentTraceEntry {
  tool: string;
  durationMs: number;
  outcome: 'OK' | 'ERROR';
  recordCount: number;
}

export class AgentToolError extends Error {}

export interface MilestoneToolRow {
  projectId: string;
  title: string;
  milestoneId: string;
  amountIdr: string;
  status: 'BLOCKED' | 'READY' | 'INVOICED';
  trigger: 'DATE' | 'PROGRESS';
  readyOn: string | null;
  progressCondition: string | null;
  progressConfirmedAt: string | null;
  agreedDueOn: string | null;
  invoiceId: string | null;
}

export interface InvoiceToolRow {
  invoiceId: string;
  milestoneId: string | null;
  amountIdr: string;
  dueOn: string;
  status: 'OPEN' | 'PAYMENT_REVIEW' | 'PAID';
  payment?: {
    id: string;
    source: string;
    status: string;
    amountIdr: string;
  };
  latestPromise?: {
    id: string;
    promisedOn: string;
    note?: string;
  };
}
