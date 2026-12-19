import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { TransactionStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  computeAccountBalancesCents,
  computeUserMonthlyStats,
  formatAccountTransactions,
  type ComputedMonthlyStatView,
  type ComputedTransactionView,
  type LedgerAccountRow,
  type LedgerTransactionRow,
} from './ledger-calculator.js';
import {
  centsToDecimalString,
  centsToMoneyNumber,
  parsePositiveAmountToCents,
} from './money.js';

interface LockedAccountRow {
  id: number;
  user_id: number;
  currency: string;
}

@Injectable()
export class WalletService {
  constructor(private readonly prisma: PrismaService) {}

  async findUserByName(
    name: string,
  ): Promise<{ id: number; name: string } | null> {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new BadRequestException('User name must not be empty');
    }

    // Exact case-sensitive match (seed has 'Alice', 'alice', and 'Alice Jr').
    return this.prisma.user.findFirst({
      where: { name: trimmed },
      orderBy: { id: 'asc' },
      select: { id: true, name: true },
    });
  }

  async getAccountsByUserId(userId: number): Promise<LedgerAccountRow[]> {
    const rows = await this.prisma.account.findMany({
      where: { userId },
      orderBy: { id: 'asc' },
      select: { id: true, userId: true, currency: true },
    });
    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      currency: r.currency.trim(),
    }));
  }

  async getAccountBalancesMap(
    accountIds: readonly number[],
  ): Promise<Map<number, { balance: number; available: number }>> {
    const result = new Map<number, { balance: number; available: number }>();
    if (accountIds.length === 0) {
      return result;
    }

    const txs = await this.loadTransactionsForAccounts(accountIds);
    for (const accountId of accountIds) {
      const relevant = txs.filter(
        (tx) => tx.accountFromId === accountId || tx.accountToId === accountId,
      );
      const { balanceCents, availableCents } = computeAccountBalancesCents(
        accountId,
        relevant,
      );
      result.set(accountId, {
        balance: centsToMoneyNumber(balanceCents),
        available: centsToMoneyNumber(availableCents),
      });
    }
    return result;
  }

  async getAccountTransactions(
    accountId: number,
  ): Promise<ComputedTransactionView[]> {
    const txs = await this.loadTransactionsForAccounts([accountId]);
    return formatAccountTransactions(accountId, txs);
  }

  async getUserMonthlyStats(
    userId: number,
  ): Promise<ComputedMonthlyStatView[]> {
    const accounts = await this.getAccountsByUserId(userId);
    if (accounts.length === 0) {
      return [];
    }
    const accountIds = accounts.map((a) => a.id);
    const txs = await this.loadTransactionsForAccountsWithParents(accountIds);
    return computeUserMonthlyStats(accounts, txs);
  }

  async deposit(
    accountId: number,
    amount: number,
  ): Promise<ComputedTransactionView> {
    const amountCents = parsePositiveAmountToCents(amount);

    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedAccountRow[]>`
        SELECT "id", "user_id", "currency"
        FROM "accounts"
        WHERE "id" = ${accountId}
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException(`Account ${accountId} not found`);
      }

      const created = await tx.transaction.create({
        data: {
          accountFromId: null,
          accountToId: accountId,
          amount: centsToDecimalString(amountCents),
          status: TransactionStatus.COMPLETED,
        },
      });

      return {
        id: created.id,
        accountFromId: created.accountFromId,
        accountToId: created.accountToId,
        amount: centsToMoneyNumber(amountCents),
        status: created.status,
        parentId: created.parentId,
        createdAt: created.createdAt,
      };
    });
  }

  async withdraw(
    accountId: number,
    amount: number,
  ): Promise<ComputedTransactionView> {
    const amountCents = parsePositiveAmountToCents(amount);

    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedAccountRow[]>`
        SELECT "id", "user_id", "currency"
        FROM "accounts"
        WHERE "id" = ${accountId}
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException(`Account ${accountId} not found`);
      }

      const history = await tx.transaction.findMany({
        where: {
          OR: [{ accountFromId: accountId }, { accountToId: accountId }],
        },
        orderBy: { id: 'asc' },
      });

      const { availableCents } = computeAccountBalancesCents(
        accountId,
        history,
      );
      if (availableCents < amountCents) {
        throw new BadRequestException(
          `Insufficient available funds on account ${accountId}: available ${centsToDecimalString(availableCents)}, requested ${centsToDecimalString(amountCents)}`,
        );
      }

      const created = await tx.transaction.create({
        data: {
          accountFromId: accountId,
          accountToId: null,
          amount: centsToDecimalString(amountCents),
          status: TransactionStatus.COMPLETED,
        },
      });

      return {
        id: created.id,
        accountFromId: created.accountFromId,
        accountToId: created.accountToId,
        amount: centsToMoneyNumber(amountCents),
        status: created.status,
        parentId: created.parentId,
        createdAt: created.createdAt,
      };
    });
  }

  async transfer(
    fromAccountId: number,
    toAccountId: number,
    amount: number,
  ): Promise<ComputedTransactionView> {
    if (fromAccountId === toAccountId) {
      throw new BadRequestException(
        'Source and destination accounts must be different',
      );
    }
    const amountCents = parsePositiveAmountToCents(amount);
    const firstLockId = Math.min(fromAccountId, toAccountId);
    const secondLockId = Math.max(fromAccountId, toAccountId);

    return this.prisma.$transaction(async (tx) => {
      // Lock both accounts in deterministic ascending ID order to prevent deadlocks
      // across concurrent opposite transfers (A -> B vs B -> A) across all replicas.
      const locked = await tx.$queryRaw<LockedAccountRow[]>`
        SELECT "id", "user_id", "currency"
        FROM "accounts"
        WHERE "id" IN (${firstLockId}, ${secondLockId})
        ORDER BY "id" ASC
        FOR UPDATE
      `;

      const fromAcc = locked.find((a) => a.id === fromAccountId);
      const toAcc = locked.find((a) => a.id === toAccountId);
      if (!fromAcc) {
        throw new NotFoundException(`Account ${fromAccountId} not found`);
      }
      if (!toAcc) {
        throw new NotFoundException(`Account ${toAccountId} not found`);
      }

      if (fromAcc.currency.trim() !== toAcc.currency.trim()) {
        throw new BadRequestException(
          `Currency mismatch between account ${fromAccountId} (${fromAcc.currency.trim()}) and account ${toAccountId} (${toAcc.currency.trim()})`,
        );
      }

      const history = await tx.transaction.findMany({
        where: {
          OR: [
            { accountFromId: fromAccountId },
            { accountToId: fromAccountId },
          ],
        },
        orderBy: { id: 'asc' },
      });

      const { availableCents } = computeAccountBalancesCents(
        fromAccountId,
        history,
      );
      if (availableCents < amountCents) {
        throw new BadRequestException(
          `Insufficient available funds on account ${fromAccountId}: available ${centsToDecimalString(availableCents)}, requested ${centsToDecimalString(amountCents)}`,
        );
      }

      const created = await tx.transaction.create({
        data: {
          accountFromId: fromAccountId,
          accountToId: toAccountId,
          amount: centsToDecimalString(amountCents),
          status: TransactionStatus.COMPLETED,
        },
      });

      return {
        id: created.id,
        accountFromId: created.accountFromId,
        accountToId: created.accountToId,
        amount: centsToMoneyNumber(amountCents),
        status: created.status,
        parentId: created.parentId,
        createdAt: created.createdAt,
      };
    });
  }

  async getTransactionsWithParentsForAccountIds(
    accountIds: readonly number[],
  ): Promise<LedgerTransactionRow[]> {
    if (accountIds.length === 0) {
      return [];
    }
    return this.loadTransactionsForAccountsWithParents(accountIds);
  }

  private async loadTransactionsForAccounts(
    accountIds: readonly number[],
  ): Promise<LedgerTransactionRow[]> {
    const ids = [...accountIds];
    return this.prisma.transaction.findMany({
      where: {
        OR: [{ accountFromId: { in: ids } }, { accountToId: { in: ids } }],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  private async loadTransactionsForAccountsWithParents(
    accountIds: readonly number[],
  ): Promise<LedgerTransactionRow[]> {
    const rows = await this.loadTransactionsForAccounts(accountIds);
    const loadedIds = new Set<number>(rows.map((r) => r.id));
    let missingParentIds = rows
      .map((r) => r.parentId)
      .filter((pid): pid is number => pid !== null && !loadedIds.has(pid));

    while (missingParentIds.length > 0) {
      const uniqueIds = Array.from(new Set(missingParentIds));
      const parents = await this.prisma.transaction.findMany({
        where: { id: { in: uniqueIds } },
      });
      if (parents.length === 0) {
        break;
      }
      for (const p of parents) {
        if (!loadedIds.has(p.id)) {
          loadedIds.add(p.id);
          rows.push(p);
        }
      }
      missingParentIds = parents
        .map((p) => p.parentId)
        .filter((pid): pid is number => pid !== null && !loadedIds.has(pid));
    }

    return rows;
  }
}
