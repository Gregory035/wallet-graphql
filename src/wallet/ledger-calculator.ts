import type { TransactionStatus } from '../generated/prisma/enums.js';
import {
  centsToMoneyNumber,
  decimalToCents,
  formatUtcYearMonth,
} from './money.js';

export interface LedgerTransactionRow {
  id: number;
  accountFromId: number | null;
  accountToId: number | null;
  amount: { toString(): string } | string | number;
  status: TransactionStatus;
  parentId: number | null;
  createdAt: Date;
}

export interface LedgerAccountRow {
  id: number;
  userId: number;
  currency: string;
}

export interface ComputedBalanceCents {
  balanceCents: bigint;
  availableCents: bigint;
}

export interface ComputedTransactionView {
  id: number;
  accountFromId: number | null;
  accountToId: number | null;
  amount: number;
  status: TransactionStatus;
  parentId: number | null;
  createdAt: Date;
}

export interface ComputedMonthlyStatView {
  month: string;
  currency: string;
  income: number;
  expense: number;
  count: number;
}

export function isOpenHold(
  tx: LedgerTransactionRow,
  resolvedHoldParentIds: ReadonlySet<number>,
): boolean {
  return tx.status === 'HELD' && !resolvedHoldParentIds.has(tx.id);
}

export function buildResolvedHoldParentIdSet(
  transactions: readonly LedgerTransactionRow[],
): Set<number> {
  const resolved = new Set<number>();
  for (const tx of transactions) {
    if (
      tx.parentId !== null &&
      (tx.status === 'COMPLETED' || tx.status === 'FAILED')
    ) {
      resolved.add(tx.parentId);
    }
  }
  return resolved;
}

export function computeAccountBalancesCents(
  accountId: number,
  transactions: readonly LedgerTransactionRow[],
): ComputedBalanceCents {
  const resolvedHolds = buildResolvedHoldParentIdSet(transactions);
  let balanceCents = 0n;
  let openOutgoingHoldsCents = 0n;

  for (const tx of transactions) {
    const cents = decimalToCents(tx.amount);
    if (tx.status === 'COMPLETED') {
      if (tx.accountToId === accountId) {
        balanceCents += cents;
      }
      if (tx.accountFromId === accountId) {
        balanceCents -= cents;
      }
    } else if (
      tx.accountFromId === accountId &&
      isOpenHold(tx, resolvedHolds)
    ) {
      openOutgoingHoldsCents += cents;
    }
  }

  return {
    balanceCents,
    availableCents: balanceCents - openOutgoingHoldsCents,
  };
}

export function formatAccountTransactions(
  accountId: number,
  transactions: readonly LedgerTransactionRow[],
): ComputedTransactionView[] {
  return transactions
    .filter(
      (tx) => tx.accountFromId === accountId || tx.accountToId === accountId,
    )
    .sort((a, b) => {
      const diff = a.createdAt.getTime() - b.createdAt.getTime();
      return diff !== 0 ? diff : a.id - b.id;
    })
    .map((tx) => {
      const cents = decimalToCents(tx.amount);
      const signedCents = tx.accountFromId === accountId ? -cents : cents;
      return {
        id: tx.id,
        accountFromId: tx.accountFromId,
        accountToId: tx.accountToId,
        amount: centsToMoneyNumber(signedCents),
        status: tx.status,
        parentId: tx.parentId,
        createdAt: tx.createdAt,
      };
    });
}

export interface ComputedAccountMonthlyStatView {
  month: string;
  income: number;
  expense: number;
  count: number;
}

export function computeAccountMonthlyStats(
  account: LedgerAccountRow,
  userAccounts: readonly LedgerAccountRow[],
  transactions: readonly LedgerTransactionRow[],
): ComputedAccountMonthlyStatView[] {
  const ownAccountIds = new Set<number>(userAccounts.map((a) => a.id));
  const txById = new Map<number, LedgerTransactionRow>();
  for (const tx of transactions) {
    txById.set(tx.id, tx);
  }

  const buckets = new Map<
    string,
    { month: string; incomeCents: bigint; expenseCents: bigint; count: number }
  >();

  for (const tx of transactions) {
    if (tx.status !== 'COMPLETED') {
      continue;
    }
    const isFrom = tx.accountFromId === account.id;
    const isTo = tx.accountToId === account.id;
    if (!isFrom && !isTo) {
      continue;
    }

    const fromOwn =
      tx.accountFromId !== null && ownAccountIds.has(tx.accountFromId);
    const toOwn = tx.accountToId !== null && ownAccountIds.has(tx.accountToId);
    if (fromOwn && toOwn) {
      continue;
    }

    const month = formatUtcYearMonth(tx.createdAt);
    let bucket = buckets.get(month);
    if (!bucket) {
      bucket = { month, incomeCents: 0n, expenseCents: 0n, count: 0 };
      buckets.set(month, bucket);
    }

    const cents = decimalToCents(tx.amount);
    const parent = tx.parentId !== null ? txById.get(tx.parentId) : undefined;

    if (isTo) {
      const isRefundOfOutgoing =
        parent !== undefined &&
        parent.status === 'COMPLETED' &&
        parent.accountFromId === account.id;
      if (isRefundOfOutgoing) {
        bucket.expenseCents -= cents;
      } else {
        bucket.incomeCents += cents;
      }
      bucket.count += 1;
    } else if (isFrom) {
      let root = parent;
      let depth = 0;
      while (
        root &&
        root.parentId !== null &&
        txById.has(root.parentId) &&
        depth < 10
      ) {
        const next = txById.get(root.parentId)!;
        if (next.status !== 'COMPLETED') {
          break;
        }
        root = next;
        depth += 1;
      }
      const isReversalOfExternalIncome =
        parent !== undefined &&
        parent.status === 'COMPLETED' &&
        parent.accountToId === account.id &&
        root !== undefined &&
        root.accountToId === account.id;
      if (isReversalOfExternalIncome) {
        bucket.incomeCents -= cents;
      } else {
        bucket.expenseCents += cents;
      }
      bucket.count += 1;
    }
  }

  return Array.from(buckets.values())
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((b) => ({
      month: b.month,
      income: centsToMoneyNumber(b.incomeCents),
      expense: centsToMoneyNumber(b.expenseCents),
      count: b.count,
    }));
}

export function computeUserMonthlyStats(
  userAccounts: readonly LedgerAccountRow[],
  transactions: readonly LedgerTransactionRow[],
): ComputedMonthlyStatView[] {
  const userAccountMap = new Map<number, LedgerAccountRow>();
  for (const acc of userAccounts) {
    userAccountMap.set(acc.id, acc);
  }

  const txById = new Map<number, LedgerTransactionRow>();
  for (const tx of transactions) {
    txById.set(tx.id, tx);
  }

  const buckets = new Map<
    string,
    {
      month: string;
      currency: string;
      incomeCents: bigint;
      expenseCents: bigint;
      count: number;
    }
  >();

  for (const tx of transactions) {
    if (tx.status !== 'COMPLETED') {
      continue;
    }

    const fromOwn =
      tx.accountFromId !== null
        ? userAccountMap.get(tx.accountFromId)
        : undefined;
    const toOwn =
      tx.accountToId !== null ? userAccountMap.get(tx.accountToId) : undefined;

    if (!fromOwn && !toOwn) {
      continue;
    }

    // Own-account transfers move funds between two accounts of the same user,
    // so they are neither external income nor external expense.
    if (fromOwn && toOwn) {
      continue;
    }

    const ownAccount = (fromOwn ?? toOwn)!;
    const currency = ownAccount.currency.trim();
    const month = formatUtcYearMonth(tx.createdAt);
    const key = `${month}:${currency}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        month,
        currency,
        incomeCents: 0n,
        expenseCents: 0n,
        count: 0,
      };
      buckets.set(key, bucket);
    }

    const cents = decimalToCents(tx.amount);
    const parent = tx.parentId !== null ? txById.get(tx.parentId) : undefined;

    if (toOwn) {
      // Check if this incoming COMPLETED row is a refund of an earlier
      // COMPLETED outgoing payment from the same account.
      const isRefundOfOutgoing =
        parent !== undefined &&
        parent.status === 'COMPLETED' &&
        parent.accountFromId === toOwn.id;

      if (isRefundOfOutgoing) {
        bucket.expenseCents -= cents;
      } else {
        bucket.incomeCents += cents;
      }
      bucket.count += 1;
    } else if (fromOwn) {
      // Note: a reversal/chargeback of a refund (e.g. parent was an incoming
      // refund to fromOwn, and now money leaves fromOwn again) is a regular
      // outgoing debit that restores the expense (+cents).
      // An incoming payment reversal (parent was an incoming credit to fromOwn,
      // not a refund) reduces income if its root was external income.
      let root = parent;
      let depth = 0;
      while (
        root &&
        root.parentId !== null &&
        txById.has(root.parentId) &&
        depth < 10
      ) {
        const next = txById.get(root.parentId)!;
        if (next.status !== 'COMPLETED') {
          break;
        }
        root = next;
        depth += 1;
      }

      const isReversalOfExternalIncome =
        parent !== undefined &&
        parent.status === 'COMPLETED' &&
        parent.accountToId === fromOwn.id &&
        root !== undefined &&
        root.accountToId === fromOwn.id;

      if (isReversalOfExternalIncome) {
        bucket.incomeCents -= cents;
      } else {
        bucket.expenseCents += cents;
      }
      bucket.count += 1;
    }
  }

  return Array.from(buckets.values())
    .sort((a, b) => {
      const mCmp = a.month.localeCompare(b.month);
      return mCmp !== 0 ? mCmp : a.currency.localeCompare(b.currency);
    })
    .map((b) => ({
      month: b.month,
      currency: b.currency,
      income: centsToMoneyNumber(b.incomeCents),
      expense: centsToMoneyNumber(b.expenseCents),
      count: b.count,
    }));
}
