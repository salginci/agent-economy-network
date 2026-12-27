// SPDX-License-Identifier: Apache-2.0
// The buyer against a seller that does not keep to the rules (FR-013, FR-015): no commitment above the
// maximum is ever sent, and a busy or silent seller gets the identical message again.
import { BuyerError, type Buyer, type Session } from '@aen/agent-sdk';
import { describe, expect, it, vi } from 'vitest';
import { BUSY_RETRIES, purchase } from '../buy.js';

const item = {
  productId: 'p',
  tag: 't',
  quantity: 1 as const,
  targetCents: 1000,
  maxCents: 2000,
};
const usd = (amountCents: number) => ({ amountCents, currency: 'USD' }) as const;
const offered = (cents: number, isFinal = true) =>
  ({ offer: { unitPrice: usd(cents), isFinal } }) as unknown as Session;
const agreed = (cents: number) =>
  ({
    outcome: { outcome: 'AGREED', agreedTerms: { unitPrice: usd(cents) } },
  }) as unknown as Session;

function fake(first: Session, after: Session = agreed(1000)) {
  const order = { result: 'PLACED', order: { orderId: 'o1', status: 'PLACED' } };
  return {
    quote: vi.fn(async () => first),
    counter: vi.fn(async () => after),
    accept: vi.fn(async () => after),
    reject: vi.fn(async () => ({ outcome: { outcome: 'REJECTED' } }) as unknown as Session),
    placeOrder: vi.fn(async () => order),
    orderStatus: vi.fn(async () => order),
    cancelOrder: vi.fn(async () => ({ result: 'CANCELED' })),
  };
}

async function buy(buyer: ReturnType<typeof fake>, lines: string[] = []) {
  await purchase({
    buyer: buyer as unknown as Buyer,
    sellerAgentId: 's',
    item,
    cancel: false,
    say: (line) => lines.push(line),
    pause: async () => undefined,
  });
  return lines.join('\n');
}

const busy = (resend: () => Promise<unknown>) =>
  new BuyerError('SELLER_UNAVAILABLE', 'HTTP 429', false, resend);

describe('limits before every commitment', () => {
  it('declines a final offer over the maximum', async () => {
    const buyer = fake(offered(2001));
    expect(await buy(buyer)).toContain(
      'p: price 20.01 USD is over your maximum 20.00 USD; nothing was bought',
    );
    expect(buyer.accept).not.toHaveBeenCalled();
    expect(buyer.placeOrder).not.toHaveBeenCalled();
  });

  it('does not order an agreement over the maximum', async () => {
    const buyer = fake(offered(1500), agreed(2001));
    expect(await buy(buyer)).toContain('over your maximum');
    expect(buyer.placeOrder).not.toHaveBeenCalled();
  });

  it('orders at the maximum', async () => {
    const buyer = fake(offered(2000), agreed(2000));
    expect(await buy(buyer)).toContain('order PLACED o1: p at 20.00 USD');
  });
});

describe('a seller that is busy or does not confirm', () => {
  it('gets the same message again, through the resend the SDK gives', async () => {
    const buyer = fake(offered(900));
    const resend = vi.fn(async () => agreed(900));
    buyer.accept.mockRejectedValueOnce(busy(resend));
    expect(await buy(buyer)).toContain('order PLACED');
    expect(resend).toHaveBeenCalledOnce();
    expect(buyer.accept).toHaveBeenCalledOnce();
  });

  it('is given up on after a bounded number of tries', async () => {
    const buyer = fake(offered(900));
    const resend: () => Promise<never> = vi.fn(async () => {
      throw busy(resend);
    });
    buyer.quote.mockRejectedValueOnce(busy(resend));
    await expect(buy(buyer)).rejects.toThrow('SELLER_UNAVAILABLE');
    expect(resend).toHaveBeenCalledTimes(BUSY_RETRIES);
  });

  it('gets an unconfirmed order once more', async () => {
    const buyer = fake(offered(900));
    const resend = vi.fn(async () => ({ result: 'ALREADY_ORDERED', order: { orderId: 'o1' } }));
    buyer.placeOrder.mockRejectedValueOnce(
      new BuyerError('SELLER_UNREACHABLE', undefined, true, resend),
    );
    expect(await buy(buyer)).toContain('order ALREADY_ORDERED o1');
    expect(resend).toHaveBeenCalledOnce();
  });

  it.each([
    ['the resend is refused before it is sent', new BuyerError('REGISTRY_UNAVAILABLE')],
    ['the resend is not understood', new BuyerError('INVALID_SELLER_RESPONSE', 'x', true)],
    ['the resend fails in some other way', new Error('boom')],
  ])('says the order may exist when %s', async (_, failure) => {
    const buyer = fake(offered(900));
    const resend = vi.fn(async () => Promise.reject(failure));
    buyer.placeOrder.mockRejectedValueOnce(
      new BuyerError('SELLER_UNREACHABLE', undefined, true, resend),
    );
    const lines: string[] = [];
    await expect(buy(buyer, lines)).rejects.toBe(failure);
    expect(lines.join('\n')).toContain('may already exist with seller s');
  });

  it('does not claim an order may exist when nothing was sent', async () => {
    const buyer = fake(offered(900));
    buyer.placeOrder.mockRejectedValueOnce(new BuyerError('REGISTRY_UNAVAILABLE'));
    const lines: string[] = [];
    await expect(buy(buyer, lines)).rejects.toThrow('REGISTRY_UNAVAILABLE');
    expect(lines.join('\n')).not.toContain('UNKNOWN');
  });
});
