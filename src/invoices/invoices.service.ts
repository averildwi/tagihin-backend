import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client.js';
import {
  formatDateOnly,
  parseDateOnly,
  wibToday,
} from '../common/helpers/date.helper.js';
import { idrToString, parseIdr } from '../common/helpers/idr.helper.js';
import { paginate } from '../common/helpers/paginate.helper.js';
import { deriveMilestoneStatus } from '../milestones/milestone.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProposalsService } from '../proposals/proposals.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { CreateInvoiceDto } from './dto/create-invoice.dto.js';
import { QueryInvoicesDto } from './dto/query-invoices.dto.js';
import { IssueInvoiceDto } from '../milestones/dto/issue-invoice.dto.js';
import { QrService } from '../payments/xendit/qr.service.js';

export const invoiceSelect = {
  id: true,
  reference: true,
  clientId: true,
  milestoneId: true,
  amountIdr: true,
  dueOn: true,
  status: true,
  createdAt: true,
} satisfies Prisma.InvoiceSelect;

export const invoiceDetailSelect = {
  ...invoiceSelect,
  shareToken: true,
} satisfies Prisma.InvoiceSelect;

export const publicInvoiceSelect = {
  id: true,
  reference: true,
  issuerName: true,
  clientName: true,
  amountIdr: true,
  dueOn: true,
  status: true,
} satisfies Prisma.InvoiceSelect;

export type InvoiceSummaryRow = Prisma.InvoiceGetPayload<{
  select: typeof invoiceSelect;
}>;

export type InvoiceDetailRow = Prisma.InvoiceGetPayload<{
  select: typeof invoiceDetailSelect;
}>;

export type PublicInvoiceRow = Prisma.InvoiceGetPayload<{
  select: typeof publicInvoiceSelect;
}>;

export function generateShareToken(): string {
  // 32 random bytes encode to exactly 43 base64url characters.
  return randomBytes(32).toString('base64url');
}

export function generateInvoiceReference(): string {
  return `INV-${randomBytes(6).toString('hex').toUpperCase()}`;
}

export function mapInvoiceSummary(invoice: InvoiceSummaryRow) {
  return {
    id: invoice.id,
    reference: invoice.reference,
    clientId: invoice.clientId,
    milestoneId: invoice.milestoneId,
    amountIdr: idrToString(invoice.amountIdr),
    dueOn: formatDateOnly(invoice.dueOn),
    status: invoice.status,
    createdAt: invoice.createdAt,
  };
}

@Injectable()
export class InvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly config: ConfigService,
    private readonly qrService: QrService,
    private readonly proposals: ProposalsService,
  ) {}

  buildShareUrl(shareToken: string): string {
    const base = this.config
      .getOrThrow<string>('PUBLIC_APP_URL')
      .replace(/\/+$/, '');
    return `${base}/invoices/${shareToken}`;
  }

  mapInvoiceDetail(invoice: InvoiceDetailRow) {
    return {
      ...mapInvoiceSummary(invoice),
      shareUrl: this.buildShareUrl(invoice.shareToken),
    };
  }

  async createOneOff(dto: CreateInvoiceDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const client = await this.prisma.client.findUnique({
      where: { id: dto.clientId },
      select: { id: true, displayName: true, workspaceId: true },
    });
    if (!client) throw new NotFoundException('Client not found');
    if (client.workspaceId !== workspace.id) {
      throw new ForbiddenException('Access denied');
    }

    const invoice = await this.prisma.invoice.create({
      data: {
        clientId: client.id,
        reference: generateInvoiceReference(),
        shareToken: generateShareToken(),
        issuerName: workspace.displayName,
        clientName: client.displayName,
        amountIdr: parseIdr(dto.amountIdr),
        dueOn: parseDateOnly(dto.dueOn),
        status: 'OPEN',
      },
      select: invoiceDetailSelect,
    });
    return this.mapInvoiceDetail(invoice);
  }

  async issueMilestone(
    milestoneId: string,
    dto: IssueInvoiceDto,
    userId: string,
  ) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);

    return this.prisma.$transaction(async (tx) => {
      // Cross-entity lock order starts at the milestone: serializes billing and
      // prevents duplicate invoices for the same milestone.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "milestones"
        WHERE "id" = CAST(${milestoneId} AS uuid)
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException('Milestone not found');
      }

      const milestone = await tx.milestone.findUnique({
        where: { id: milestoneId },
        select: {
          id: true,
          amountIdr: true,
          trigger: true,
          readyOn: true,
          progressConfirmedAt: true,
          agreedDueOn: true,
          invoice: { select: { id: true } },
          project: {
            select: {
              clientId: true,
              client: { select: { displayName: true, workspaceId: true } },
            },
          },
        },
      });
      if (!milestone) throw new NotFoundException('Milestone not found');
      if (milestone.project.client.workspaceId !== workspace.id) {
        throw new ForbiddenException('Access denied');
      }
      if (milestone.invoice) {
        throw new ConflictException('Milestone already billed');
      }

      const ready =
        deriveMilestoneStatus(
          {
            trigger: milestone.trigger,
            readyOn: milestone.readyOn,
            progressConfirmedAt: milestone.progressConfirmedAt,
            invoice: null,
          },
          wibToday(),
        ) === 'READY';
      if (!ready) throw new BadRequestException('Invalid state');

      let dueOn: Date;
      if (milestone.agreedDueOn) {
        const agreed = formatDateOnly(milestone.agreedDueOn);
        if (dto.dueOn !== undefined && dto.dueOn !== agreed) {
          throw new BadRequestException('Invalid state');
        }
        dueOn = milestone.agreedDueOn;
      } else {
        if (dto.dueOn === undefined) {
          throw new BadRequestException('Invalid state');
        }
        dueOn = parseDateOnly(dto.dueOn);
      }

      const invoice = await tx.invoice.create({
        data: {
          clientId: milestone.project.clientId,
          milestoneId: milestone.id,
          reference: generateInvoiceReference(),
          shareToken: generateShareToken(),
          issuerName: workspace.displayName,
          clientName: milestone.project.client.displayName,
          amountIdr: milestone.amountIdr,
          dueOn,
          status: 'OPEN',
        },
        select: invoiceDetailSelect,
      });
      await this.proposals.cancelMilestoneProposalsTx(
        tx,
        workspace.id,
        milestone.id,
      );
      return this.mapInvoiceDetail(invoice);
    });
  }

  async findAll(query: QueryInvoicesDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    if (query.dueFrom && query.dueTo && query.dueFrom > query.dueTo) {
      throw new BadRequestException('Invalid due date range');
    }

    const where: Prisma.InvoiceWhereInput = {
      client: { workspaceId: workspace.id },
    };
    if (query.clientId) where.clientId = query.clientId;
    if (query.status) where.status = query.status;
    if (query.dueFrom || query.dueTo) {
      where.dueOn = {};
      if (query.dueFrom) where.dueOn.gte = parseDateOnly(query.dueFrom);
      if (query.dueTo) where.dueOn.lte = parseDateOnly(query.dueTo);
    }

    const [data, total] = await this.prisma.$transaction([
      this.prisma.invoice.findMany({
        where,
        select: invoiceSelect,
        skip: query.skip,
        take: query.limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.invoice.count({ where }),
    ]);

    return paginate(
      data.map(mapInvoiceSummary),
      total,
      query.page,
      query.limit,
    );
  }

  async findOne(invoiceId: string, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const row = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: {
        ...invoiceDetailSelect,
        client: { select: { workspaceId: true } },
      },
    });
    if (!row) throw new NotFoundException('Invoice not found');
    if (row.client.workspaceId !== workspace.id) {
      throw new ForbiddenException('Access denied');
    }
    const { client: _client, ...invoice } = row;
    const reconciliation = await this.findReconciliation(invoice.id);
    return { ...this.mapInvoiceDetail(invoice), reconciliation };
  }

  private async findReconciliation(invoiceId: string) {
    const event = await this.prisma.paymentEvent.findFirst({
      where: {
        qrRequest: { invoiceId },
        result: { in: ['DEFERRED', 'RECONCILIATION_REQUIRED'] },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        createdAt: true,
        result: true,
        qrRequest: { select: { quarantinedAt: true } },
      },
    });
    if (!event) return null;
    const reason = event.qrRequest?.quarantinedAt
      ? 'Payment reference conflict requires review'
      : event.result === 'DEFERRED'
        ? 'Payment confirmation is being reconciled'
        : 'Payment evidence requires review';
    return {
      eventId: event.id,
      createdAt: event.createdAt.toISOString(),
      reconciliationStatus: 'NEEDS_REVIEW' as const,
      reason,
    };
  }

  async findPublic(token: string) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { shareToken: token },
      select: publicInvoiceSelect,
    });
    if (!invoice) throw new NotFoundException('Link not found');

    const qrAvailable =
      invoice.status === 'OPEN'
        ? await this.qrService.isQrAvailable(invoice)
        : false;
    return {
      reference: invoice.reference,
      issuerName: invoice.issuerName,
      clientName: invoice.clientName,
      amountIdr: idrToString(invoice.amountIdr),
      currency: 'IDR' as const,
      dueOn: formatDateOnly(invoice.dueOn),
      status: invoice.status,
      statusLabel:
        invoice.status === 'PAYMENT_REVIEW'
          ? 'Pembayaran terdeteksi, sedang ditinjau'
          : null,
      paymentOptions:
        invoice.status === 'OPEN'
          ? [
              {
                channel: 'QRIS' as const,
                testMode: true,
                available: qrAvailable,
              },
            ]
          : [],
    };
  }
}
