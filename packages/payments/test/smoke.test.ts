// SPDX-License-Identifier: Apache-2.0
// T001: the signing library works on the pinned Node version. The key is ephemeral.
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { verifyTypedData } from 'viem';
import { expect, it } from 'vitest';

it('signs typed data with an ephemeral key', async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const data = {
    domain: { name: 'Test', version: '1', chainId: 84532 },
    types: { Note: [{ name: 'text', type: 'string' }] },
    primaryType: 'Note',
    message: { text: 'hello' },
  } as const;
  const signature = await account.signTypedData(data);
  await expect(verifyTypedData({ ...data, address: account.address, signature })).resolves.toBe(
    true,
  );
});
