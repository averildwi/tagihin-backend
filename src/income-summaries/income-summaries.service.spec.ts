import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';
import {
  formatDateOnly,
  parseDateOnly,
  wibToday,
} from '../common/helpers/date.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { IncomeSummariesService } from './income-summaries.service.js';

function shiftDate(date: string, days: number): string {
  const value = parseDateOnly(date);
  value.setUTCDate(value.getUTCDate() + days);
  return formatDateOnly(value);
}

describe('IncomeSummariesService', () => {
  let service: IncomeSummariesService;
  let prisma: { $transaction: Mock };
  let tx: {
    payment: { aggregate: Mock };
    invoice: { aggregate: Mock };
    milestone: { findMany: Mock };
  };
  let workspaces: { requireOwnedWorkspace: Mock };

  beforeEach(async () => {
    tx = {
      payment: { aggregate: vi.fn() },
      invoice: { aggregate: vi.fn() },
      milestone: { findMany: vi.fn() },
    };
    prisma = {
      $transaction: vi.fn((cb: (client: typeof tx) => Promise<unknown>) =>
        cb(tx),
      ),
    };
    workspaces = {
      requireOwnedWorkspace: vi.fn().mockResolvedValue({
        id: 'ws-1',
        displayName: 'Demo Workspace',
      }),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        IncomeSummariesService,
        { provide: PrismaService, useValue: prisma },
        { provide: WorkspacesService, useValue: workspaces },
      ],
    }).compile();
    service = moduleRef.get(IncomeSummariesService);
  });

  describe('IncomeSummariesService.current', () => {
    it('reads one repeatable-read snapshot scoped to the owned workspace and sums each amount once', async () => {
      const today = wibToday();
      tx.payment.aggregate.mockResolvedValue({ _sum: { amountIdr: 3000000n } });
      tx.invoice.aggregate
        .mockResolvedValueOnce({ _sum: { amountIdr: 1900000n } }) // OPEN
        .mockResolvedValueOnce({ _sum: { amountIdr: 2000000n } }); // PAYMENT_REVIEW
      tx.milestone.findMany.mockResolvedValue([
        {
          amountIdr: 500000n,
          trigger: 'DATE',
          readyOn: parseDateOnly(shiftDate(today, -1)),
          progressConfirmedAt: null,
        },
        {
          amountIdr: 200000n,
          trigger: 'PROGRESS',
          readyOn: null,
          progressConfirmedAt: new Date(),
        },
        {
          amountIdr: 700000n,
          trigger: 'PROGRESS',
          readyOn: null,
          progressConfirmedAt: null,
        },
        {
          amountIdr: 300000n,
          trigger: 'DATE',
          readyOn: parseDateOnly(shiftDate(today, 1)),
          progressConfirmedAt: null,
        },
      ]);

      const result = await service.current('user-1');

      expect(result).toEqual({
        currency: 'IDR',
        recordedIdr: '3000000',
        detectedIdr: '2000000',
        outstandingIdr: '1900000',
        readyUnbilledIdr: '700000',
        notReadyIdr: '1000000',
      });
      expect(workspaces.requireOwnedWorkspace).toHaveBeenCalledWith('user-1');
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      });
      expect(tx.payment.aggregate).toHaveBeenCalledWith({
        where: {
          status: 'RECORDED',
          invoice: { client: { workspaceId: 'ws-1' } },
        },
        _sum: { amountIdr: true },
      });
      expect(tx.invoice.aggregate).toHaveBeenNthCalledWith(1, {
        where: { status: 'OPEN', client: { workspaceId: 'ws-1' } },
        _sum: { amountIdr: true },
      });
      expect(tx.invoice.aggregate).toHaveBeenNthCalledWith(2, {
        where: { status: 'PAYMENT_REVIEW', client: { workspaceId: 'ws-1' } },
        _sum: { amountIdr: true },
      });
      expect(tx.milestone.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            project: { client: { workspaceId: 'ws-1' } },
            invoice: { is: null },
          },
        }),
      );
    });

    it('returns zero digit strings when the workspace has no data', async () => {
      tx.payment.aggregate.mockResolvedValue({ _sum: { amountIdr: null } });
      tx.invoice.aggregate.mockResolvedValue({ _sum: { amountIdr: null } });
      tx.milestone.findMany.mockResolvedValue([]);

      await expect(service.current('user-1')).resolves.toEqual({
        currency: 'IDR',
        recordedIdr: '0',
        detectedIdr: '0',
        outstandingIdr: '0',
        readyUnbilledIdr: '0',
        notReadyIdr: '0',
      });
    });
  });
});
