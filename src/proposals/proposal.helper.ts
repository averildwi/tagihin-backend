import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';

export const FACT_KINDS = [
  'MILESTONE',
  'INVOICE',
  'PAYMENT',
  'PAYMENT_PROMISE',
  'PROJECT_COST',
] as const;

export type FactKind = (typeof FACT_KINDS)[number];

export interface ProposalFact {
  kind: FactKind;
  recordId: string;
  summary: string;
}

export interface CandidateFactInput {
  kind: string;
  recordId: string;
}

export interface AgentCandidate {
  type:
    | 'ISSUE_INVOICE'
    | 'SEND_REMINDER'
    | 'SETTLE_PAYMENT'
    | 'WAIT'
    | 'NEEDS_CONTEXT';
  targetId: string;
  facts: CandidateFactInput[];
  reason: string;
  emailDraft?: {
    subject: string;
    body: string;
  };
}

export interface ProposalRevisionFields {
  reason: string;
  facts: ProposalFact[];
  dueOn: string | null;
  recipientEmail: string | null;
  emailSubject: string | null;
  emailBody: string | null;
}

export const SHARE_URL_PLACEHOLDER = '{{shareUrl}}';

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`;
}

export function hashPayload(payload: unknown): string {
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

export function computeEligibilityKey(input: {
  equivalenceKey: string;
  dueOn: string | null;
  recipientEmail: string | null;
  emailSubject: string | null;
  emailBody: string | null;
}): string {
  return hashPayload(input);
}

export function parseFacts(value: Prisma.JsonValue): ProposalFact[] {
  if (!Array.isArray(value)) return [];
  const facts: ProposalFact[] = [];
  for (const item of value) {
    if (item === null || typeof item !== 'object' || Array.isArray(item))
      continue;
    const row = item as Record<string, unknown>;
    if (
      typeof row.kind === 'string' &&
      (FACT_KINDS as readonly string[]).includes(row.kind) &&
      typeof row.recordId === 'string' &&
      typeof row.summary === 'string'
    ) {
      facts.push({
        kind: row.kind as FactKind,
        recordId: row.recordId,
        summary: row.summary,
      });
    }
  }
  return facts;
}

export function factsToJson(facts: ProposalFact[]): Prisma.InputJsonValue {
  return facts as unknown as Prisma.InputJsonValue;
}

/** Removes model-supplied URLs and guarantees the reviewed share-link slot is present. */
export function normalizeIssuanceBody(rawBody: string): string {
  const withoutLinks = rawBody.replace(/https?:\/\/\S+/gi, '').trim();
  if (withoutLinks.includes(SHARE_URL_PLACEHOLDER)) return withoutLinks;
  return `${withoutLinks}\n\n${SHARE_URL_PLACEHOLDER}`.trim();
}

export function replaceSharePlaceholder(
  body: string,
  shareUrl: string,
): string {
  return body.split(SHARE_URL_PLACEHOLDER).join(shareUrl);
}

export function isUuidLike(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}
