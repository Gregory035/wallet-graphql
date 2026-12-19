import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAccountBalancesCents,
  computeUserMonthlyStats,
  formatAccountTransactions,
  type LedgerAccountRow,
  type LedgerTransactionRow,
} from './ledger-calculator.js';
import {
  centsToDecimalString,
  centsToMoneyNumber,
  decimalToCents,
  parsePositiveAmountToCents,
} from './money.js';

void describe('money helpers', () => {
  void it('avoids IEEE-754 drift on 0.1 + 0.2', () => {
    const sum = decimalToCents('0.10') + decimalToCents('0.20');
    assert.equal(centsToDecimalString(sum), '0.30');
    assert.equal(centsToMoneyNumber(sum), 0.3);
  });

  void it('validates positive amounts with at most 2 decimals', () => {
    assert.equal(parsePositiveAmountToCents(25.5), 2550n);
    assert.throws(() => parsePositiveAmountToCents(0));
    assert.throws(() => parsePositiveAmountToCents(-10));
    assert.throws(() => parsePositiveAmountToCents(1.234));
    assert.throws(() => parsePositiveAmountToCents(Number.NaN));
  });
});

void describe('balance & available calculations', () => {
  void it('handles open holds, captured partial holds, failed holds, and incoming holds', () => {
    const txs: LedgerTransactionRow[] = [
      // Initial payroll
      {
        id: 1,
        accountFromId: 701,
        accountToId: 101,
        amount: '1000.00',
        status: 'COMPLETED',
        parentId: null,
        createdAt: new Date('2026-03-01T10:00:00Z'),
      },
      // Open outgoing hold (-300 from available only)
      {
        id: 2,
        accountFromId: 101,
        accountToId: 801,
        amount: '300.00',
        status: 'HELD',
        parentId: null,
        createdAt: new Date('2026-03-05T10:00:00Z'),
      },
      // Hold of 80 captured for 64.50 -> balance -64.50, hold released
      {
        id: 3,
        accountFromId: 101,
        accountToId: 801,
        amount: '80.00',
        status: 'HELD',
        parentId: null,
        createdAt: new Date('2026-03-06T10:00:00Z'),
      },
      {
        id: 4,
        accountFromId: 101,
        accountToId: 801,
        amount: '64.50',
        status: 'COMPLETED',
        parentId: 3,
        createdAt: new Date('2026-03-07T10:00:00Z'),
      },
      // Hold of 25 voided/failed -> neither balance nor available reduced
      {
        id: 5,
        accountFromId: 101,
        accountToId: 801,
        amount: '25.00',
        status: 'HELD',
        parentId: null,
        createdAt: new Date('2026-03-08T10:00:00Z'),
      },
      {
        id: 6,
        accountFromId: 101,
        accountToId: 801,
        amount: '25.00',
        status: 'FAILED',
        parentId: 5,
        createdAt: new Date('2026-03-09T10:00:00Z'),
      },
      // Incoming hold of 500 -> does not inflate balance or available
      {
        id: 7,
        accountFromId: null,
        accountToId: 101,
        amount: '500.00',
        status: 'HELD',
        parentId: null,
        createdAt: new Date('2026-03-10T10:00:00Z'),
      },
    ];

    const { balanceCents, availableCents } = computeAccountBalancesCents(
      101,
      txs,
    );
    assert.equal(centsToDecimalString(balanceCents), '935.50');
    assert.equal(centsToDecimalString(availableCents), '635.50');

    const formatted = formatAccountTransactions(101, txs);
    assert.equal(formatted[0]?.amount, 1000);
    assert.equal(formatted[1]?.amount, -300);
  });
});

void describe('monthlyStats calculations', () => {
  void it('cuts months in UTC, ignores own-account transfers, nets refunds against expense, and separates currencies', () => {
    const accounts: LedgerAccountRow[] = [
      { id: 101, userId: 1, currency: 'USD' },
      { id: 102, userId: 1, currency: 'USD' },
      { id: 103, userId: 1, currency: 'EUR' },
    ];

    const txs: LedgerTransactionRow[] = [
      // Jan 31 23:30 -05:00 == Feb 1 04:30 UTC -> must land in 2026-02
      {
        id: 1,
        accountFromId: 101,
        accountToId: 801,
        amount: '12.34',
        status: 'COMPLETED',
        parentId: null,
        createdAt: new Date('2026-01-31T23:30:00-05:00'),
      },
      // Own-account transfer 101 -> 102 -> excluded from stats
      {
        id: 2,
        accountFromId: 101,
        accountToId: 102,
        amount: '500.00',
        status: 'COMPLETED',
        parentId: null,
        createdAt: new Date('2026-01-10T12:00:00Z'),
      },
      // Purchase 200 in Jan, partial refund 50 in Jan -> expense = 150, count = 2
      {
        id: 3,
        accountFromId: 101,
        accountToId: 801,
        amount: '200.00',
        status: 'COMPLETED',
        parentId: null,
        createdAt: new Date('2026-01-20T14:00:00Z'),
      },
      {
        id: 4,
        accountFromId: 801,
        accountToId: 101,
        amount: '50.00',
        status: 'COMPLETED',
        parentId: 3,
        createdAt: new Date('2026-01-25T11:00:00Z'),
      },
      // EUR income in Feb -> separate EUR bucket
      {
        id: 5,
        accountFromId: 902,
        accountToId: 103,
        amount: '1012.00',
        status: 'COMPLETED',
        parentId: null,
        createdAt: new Date('2026-02-20T12:00:00Z'),
      },
    ];

    const stats = computeUserMonthlyStats(accounts, txs);
    assert.deepEqual(stats, [
      {
        month: '2026-01',
        currency: 'USD',
        income: 0,
        expense: 150,
        count: 2,
      },
      {
        month: '2026-02',
        currency: 'EUR',
        income: 1012,
        expense: 0,
        count: 1,
      },
      {
        month: '2026-02',
        currency: 'USD',
        income: 0,
        expense: 12.34,
        count: 1,
      },
    ]);
  });
});
