import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import {
  formatDateOnly,
  parseDateOnly,
} from '../common/helpers/date.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProposalsService } from '../proposals/proposals.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { CreatePaymentPromiseDto } from './dto/create-payment-promise.dto.js';

export const paymentPromiseSelect = {
  id: true,
  invoiceId: true,
  promisedOn: true,
  note: true,
  createdAt: true,
} satisfies Prisma.PaymentPromiseSelect;

export type PaymentPromiseRow = Prisma.PaymentPromiseGetPayload<{
  select: typeof paymentPromiseSelect;
}>;

export function mapPaymentPromise(promise: PaymentPromiseRow) {
  return {
    id: promise.id,
    invoiceId: promise.invoiceId,
    promisedOn: formatDateOnly(promise.promisedOn),
    note: promise.note,
    createdAt: promise.createdAt.toISOString(),
  };
}

@Injectable()
export class PaymentPromisesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly proposals: ProposalsService,
  ) {}

  async create(
    invoiceId: string,
    dto: CreatePaymentPromiseDto,
    userId: string,
  ) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);

    return this.prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "invoices"
        WHERE "id" = CAST(${invoiceId} AS uuid)
        FOR UPDATE
      `;
        if (locked.length === 0) {
          throw new NotFoundException('Invoice not found');
        }

        const invoice = await tx.invoice.findUnique({
          where: { id: invoiceId },
          select: {
            id: true,
            client: { select: { workspaceId: true } },
          },
        });
        if (!invoice) throw new NotFoundException('Invoice not found');
        if (invoice.client.workspaceId !== workspace.id) {
          throw new ForbiddenException('Access denied');
        }

        const promise = await tx.paymentPromise.create({
          data: {
            invoiceId: invoice.id,
            promisedOn: parseDateOnly(dto.promisedOn),
            note: dto.note ?? null,
          },
          select: paymentPromiseSelect,
        });
        await tx.auditEvent.create({
          data: {
            workspaceId: workspace.id,
            proposalId: null,
            actorUserId: userId,
            actorKind: 'OWNER',
            action: 'PAYMENT_PROMISE_RECORDED',
            version: null,
            outcome: null,
          },
          select: { id: true },
        });
        await this.proposals.cancelInvoiceReminderProposalsTx(
          tx,
          workspace.id,
          invoice.id,
        );
        return mapPaymentPromise(promise);
      },
      { timeout: 20_000 },
    );
  }
}
