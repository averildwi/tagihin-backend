import { Prisma, MilestoneTrigger } from '../../generated/prisma/client.js';
import { formatDateOnly, wibToday } from '../common/helpers/date.helper.js';
import { idrToString } from '../common/helpers/idr.helper.js';

export const milestoneSelect = {
  id: true,
  label: true,
  amountIdr: true,
  trigger: true,
  readyOn: true,
  progressCondition: true,
  progressConfirmedAt: true,
  agreedDueOn: true,
} satisfies Prisma.MilestoneSelect;

export type MilestoneRow = Prisma.MilestoneGetPayload<{
  select: typeof milestoneSelect;
}> & { invoice?: { id: string } | null };

export type MilestoneStatus = 'BLOCKED' | 'READY' | 'INVOICED';

/** Derives milestone state from stored facts and the current WIB business day. */
export function deriveMilestoneStatus(
  milestone: Pick<
    MilestoneRow,
    'trigger' | 'readyOn' | 'progressConfirmedAt'
  > & { invoice?: { id: string } | null },
  today: string = wibToday(),
): MilestoneStatus {
  if (milestone.invoice) return 'INVOICED';
  if (milestone.trigger === MilestoneTrigger.DATE) {
    return milestone.readyOn && formatDateOnly(milestone.readyOn) <= today
      ? 'READY'
      : 'BLOCKED';
  }
  return milestone.progressConfirmedAt ? 'READY' : 'BLOCKED';
}

export function mapMilestone(row: MilestoneRow, today: string = wibToday()) {
  return {
    id: row.id,
    label: row.label,
    amountIdr: idrToString(row.amountIdr),
    trigger: row.trigger,
    readyOn: row.readyOn ? formatDateOnly(row.readyOn) : null,
    progressCondition: row.progressCondition,
    progressConfirmedAt: row.progressConfirmedAt
      ? row.progressConfirmedAt.toISOString()
      : null,
    agreedDueOn: row.agreedDueOn ? formatDateOnly(row.agreedDueOn) : null,
    status: deriveMilestoneStatus(row, today),
    invoiceId: row.invoice?.id ?? null,
  };
}
