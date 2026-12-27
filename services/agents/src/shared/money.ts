// SPDX-License-Identifier: Apache-2.0
// USD amounts (C-004): integer cents internally; CLI input is a decimal with at most two fractional
// digits, converted exactly (no floating point).

const USD_DECIMAL = /^(\d{1,9})(?:\.(\d{1,2}))?$/;

/** "4.99" → 499; "3.5" → 350; "7" → 700. Returns null for anything else. */
export function parseUsdToCents(text: string): number | null {
  const m = USD_DECIMAL.exec(text.trim());
  if (m === null) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** 499 → "4.99" */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
