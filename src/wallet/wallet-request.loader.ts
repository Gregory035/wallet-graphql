import { Injectable, Scope } from '@nestjs/common';
import type {
  ComputedAccountMonthlyStatView,
  ComputedMonthlyStatView,
  ComputedTransactionView,
  LedgerAccountRow,
  LedgerTransactionRow,
} from './ledger-calculator.js';
import {
  computeAccountBalancesCents,
  computeAccountMonthlyStats,
  computeUserMonthlyStats,
  formatAccountTransactions,
} from './ledger-calculator.js';
import { centsToMoneyNumber } from './money.js';
import { WalletService } from './wallet.service.js';

@Injectable({ scope: Scope.REQUEST })
export class WalletRequestLoader {
  private readonly accountsPromiseByUser = new Map<
    number,
    Promise<LedgerAccountRow[]>
  >();
  private readonly txsPromiseByUser = new Map<
    number,
    Promise<LedgerTransactionRow[]>
  >();

  constructor(private readonly walletService: WalletService) {}

  getAccountsForUser(userId: number): Promise<LedgerAccountRow[]> {
    let cached = this.accountsPromiseByUser.get(userId);
    if (!cached) {
      cached = this.walletService.getAccountsByUserId(userId);
      this.accountsPromiseByUser.set(userId, cached);
    }
    return cached;
  }

  private getTransactionsWithParentsForUser(
    userId: number,
  ): Promise<LedgerTransactionRow[]> {
    let cached = this.txsPromiseByUser.get(userId);
    if (!cached) {
      cached = (async () => {
        const accounts = await this.getAccountsForUser(userId);
        if (accounts.length === 0) {
          return [];
        }
        return this.walletService.getTransactionsWithParentsForAccountIds(
          accounts.map((a) => a.id),
        );
      })();
      this.txsPromiseByUser.set(userId, cached);
    }
    return cached;
  }

  async getAccountsWithBalances(userId: number): Promise<
    Array<{
      id: number;
      userId: number;
      currency: string;
      balance: number;
      available: number;
    }>
  > {
    const [accounts, txs] = await Promise.all([
      this.getAccountsForUser(userId),
      this.getTransactionsWithParentsForUser(userId),
    ]);

    return accounts.map((acc) => {
      const relevant = txs.filter(
        (tx) => tx.accountFromId === acc.id || tx.accountToId === acc.id,
      );
      const { balanceCents, availableCents } = computeAccountBalancesCents(
        acc.id,
        relevant,
      );
      return {
        id: acc.id,
        userId: acc.userId,
        currency: acc.currency,
        balance: centsToMoneyNumber(balanceCents),
        available: centsToMoneyNumber(availableCents),
      };
    });
  }

  async getTransactionsForAccount(
    userId: number,
    accountId: number,
  ): Promise<ComputedTransactionView[]> {
    const txs = await this.getTransactionsWithParentsForUser(userId);
    return formatAccountTransactions(accountId, txs);
  }

  async getMonthlyStatsForAccount(
    userId: number,
    accountId: number,
  ): Promise<ComputedAccountMonthlyStatView[]> {
    const [accounts, txs] = await Promise.all([
      this.getAccountsForUser(userId),
      this.getTransactionsWithParentsForUser(userId),
    ]);
    const acc = accounts.find((a) => a.id === accountId);
    if (!acc) {
      return [];
    }
    return computeAccountMonthlyStats(acc, accounts, txs);
  }

  async getMonthlyStatsForUser(
    userId: number,
  ): Promise<ComputedMonthlyStatView[]> {
    const [accounts, txs] = await Promise.all([
      this.getAccountsForUser(userId),
      this.getTransactionsWithParentsForUser(userId),
    ]);
    return computeUserMonthlyStats(accounts, txs);
  }
}
