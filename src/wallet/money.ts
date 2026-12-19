import { BadRequestException } from '@nestjs/common';

const MAX_SAFE_CENTS = 9_000_000_000_000_00n; // 9 trillion units in cents

export function decimalToCents(
  value: { toString(): string } | string | number,
): bigint {
  const raw =
    typeof value === 'number' ? value.toFixed(2) : value.toString().trim();
  const match = /^(-?)(\d+)(?:\.(\d{1,2})0*)?$/.exec(raw);
  if (!match) {
    const num = Number(raw);
    if (!Number.isFinite(num)) {
      throw new BadRequestException(`Invalid monetary value: ${raw}`);
    }
    return BigInt(Math.round(num * 100));
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = BigInt(match[2]);
  const fracStr = (match[3] ?? '').padEnd(2, '0');
  const frac = BigInt(fracStr);
  return sign * (whole * 100n + frac);
}

export function parsePositiveAmountToCents(amount: number): bigint {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    throw new BadRequestException('Amount must be a finite number');
  }
  if (amount <= 0) {
    throw new BadRequestException('Amount must be greater than zero');
  }
  const scaled = amount * 100;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) > 1e-6) {
    throw new BadRequestException('Amount can have at most two decimal places');
  }
  if (rounded <= 0) {
    throw new BadRequestException('Amount must be at least 0.01');
  }
  const cents = BigInt(rounded);
  if (cents > MAX_SAFE_CENTS) {
    throw new BadRequestException('Amount exceeds maximum supported limit');
  }
  return cents;
}

export function centsToDecimalString(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

export function centsToMoneyNumber(cents: bigint): number {
  return Number(centsToDecimalString(cents));
}

export function formatUtcYearMonth(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}
