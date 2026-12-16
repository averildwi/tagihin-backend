import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { idrToString, parseIdr } from '../common/helpers/idr.helper.js';
import { paginate } from '../common/helpers/paginate.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { QueryPaymentsDto } from './dto/query-payments.dto.js';
import { RecordTransferDto } from './dto/record-transfer.dto.js';

export const paymentSelect = {
  id: true,
  invoiceId: true,
  source: true,
  status: true,
  amountIdr: true,
  paidAt: true,
  recordedAt: true,
  recordedById: true,
  bankReference: true,
} satisfies Prisma.PaymentSelect;

export type PaymentRow = Prisma.PaymentGetPayload<{
  select: typeof paymentSelect;
}>;

export function mapPayment(payment: PaymentRow) {
  return {
    id: payment.id,
    invoiceId: payment.invoiceId,
    source: payment.source,
    status: payment.status,
    amountIdr: idrToString(payment.amountIdr),
    paidAt: payment.paidAt.toISOString(),
    recordedAt: payment.recordedAt?.toISOString() ?? null,
    recordedById: payment.recordedById,
    bankReference: payment.bankReference,
  };
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
  ) {}

  async recordTransfer(
    invoiceId: string,
    dto: RecordTransferDto,
    userId: string,
  ) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);

    return this.prisma.$transaction(async (tx) => {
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
          status: true,
          amountIdr: true,
          client: { select: { workspaceId: true } },
        },
      });
      if (!invoice) throw new NotFoundException('Invoice not found');
      if (invoice.client.workspaceId !== workspace.id) {
        throw new ForbiddenException('Access denied');
      }
      if (invoice.status !== 'OPEN') {
        throw new BadRequestException('Invalid state');
      }
      if (parseIdr(dto.amountIdr) !== invoice.amountIdr) {
        throw new BadRequestException('Invalid state');
      }

      const transitioned = await tx.invoice.updateMany({
        where: { id: invoice.id, status: 'OPEN' },
        data: { status: 'PAID' },
      });
      if (transitioned.count !== 1) {
        throw new BadRequestException('Invalid state');
      }

      const payment = await tx.payment.create({
        data: {
          invoiceId: invoice.id,
          recordedById: userId,
          source: 'MANUAL_TRANSFER',
          status: 'RECORDED',
          amountIdr: invoice.amountIdr,
          paidAt: new Date(dto.paidAt),
          recordedAt: new Date(),
          bankReference: dto.bankReference ?? null,
        },
        select: paymentSelect,
      });
      return mapPayment(payment);
    });
  }

  async findAll(query: QueryPaymentsDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const where: Prisma.PaymentWhereInput = {
      invoice: { client: { workspaceId: workspace.id } },
    };
    if (query.invoiceId) where.invoiceId = query.invoiceId;
    if (query.status) where.status = query.status;
    if (query.source) where.source = query.source;

    const [data, total] = await this.prisma.$transaction([
      this.prisma.payment.findMany({
        where,
        select: paymentSelect,
        skip: query.skip,
        take: query.limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.payment.count({ where }),
    ]);

    return paginate(data.map(mapPayment), total, query.page, query.limit);
  }
}
