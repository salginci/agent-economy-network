// SPDX-License-Identifier: Apache-2.0
// The testnet approval gate, as a function: no command is run, no key made, nothing signed.
import { describe, expect, it } from 'vitest';
import { APPROVAL_FLAGS, missingApproval } from '../approvals.js';
import type { PaymentSettings } from '../payments.js';

const rpcUrl = 'https://example.test';
const buyer: PaymentSettings = { truthLabel: 'LIVE', rpcUrl, buyer: { policyFile: 'p.json' } };
const seller: PaymentSettings = {
  truthLabel: 'LIVE',
  rpcUrl,
  seller: { payTo: `0x${'1'.repeat(40)}`, facilitatorUrl: rpcUrl },
};

const gated = [
  { argv: ['register'], settings: buyer, flag: '--approve-registration' },
  { argv: ['register'], settings: seller, flag: '--approve-registration' },
  { argv: ['payments', 'create-wallet'], settings: buyer, flag: '--approve-wallet' },
  { argv: ['buy', '--product', 'sticker-pack'], settings: buyer, flag: '--approve-payment' },
  { argv: ['buy', '--product', 'x', '--cancel'], settings: buyer, flag: '--approve-payment' },
  { argv: ['payments', 'resume'], settings: buyer, flag: '--approve-resume' },
  { argv: ['serve'], settings: seller, flag: '--approve-settlement' },
];

describe('testnet approval', () => {
  for (const { argv, settings, flag } of gated)
    it(`${argv.join(' ')} needs ${flag} and no other`, () => {
      const takes = settings === seller;
      expect(missingApproval(argv, settings, takes)).toBe(flag);
      expect(missingApproval([...argv, flag], settings, takes)).toBeUndefined();
      for (const other of Object.values(APPROVAL_FLAGS).filter((f) => f !== flag))
        expect(missingApproval([...argv, other], settings, takes)).toBe(flag);
      // Only the exact flag counts.
      expect(missingApproval([...argv, `${flag}=false`], settings, takes)).toBe(flag);
      expect(missingApproval([...argv, '--approve'], settings, takes)).toBe(flag);
    });

  it('leaves read-only commands free', () => {
    for (const argv of [['payments', 'status'], ['payments', 'preflight'], ['status'], ['verify']])
      for (const settings of [buyer, seller])
        expect(missingApproval(argv, settings, true)).toBeUndefined();
    // A seller's resume only reads the chain; a buyer's serve signs no payment.
    expect(missingApproval(['payments', 'resume'], seller, true)).toBeUndefined();
    expect(missingApproval(['serve'], buyer, false)).toBeUndefined();
  });

  it('changes nothing outside testnet', () => {
    for (const { argv } of gated) {
      expect(missingApproval(argv, undefined, true)).toBeUndefined();
      expect(
        missingApproval(argv, { ...buyer, ...seller, truthLabel: 'SIMULATED' }, true),
      ).toBeUndefined();
    }
  });
});
