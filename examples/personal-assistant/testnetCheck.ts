// SPDX-License-Identifier: Apache-2.0
// Read-only checks for a testnet demonstration (Feature 009 T021). It reads the chain and the local payment
// database. It reads no key file, signs nothing and sends no transaction.
//   tsx testnetCheck.ts contract                  is the token still the verified code?
//   tsx testnetCheck.ts rpc                       can this RPC endpoint serve the verifier's log search?
//   tsx testnetCheck.ts wallet <address>          test USDC and ETH held, on Base Sepolia
//   tsx testnetCheck.ts records <data directory>  payment records, audit events and what the chain says
//   tsx testnetCheck.ts tx <hash>                 who sent a transaction and what transfer it authorized
// Options: --rpc <url> (default https://sepolia.base.org), --simulated (read the SIMULATED database).
import {
  CHAIN_ID,
  CONFIRMATION_DEPTH,
  MAX_LOG_BLOCKS,
  MAX_WALLET_ATOMIC,
  PaymentError,
  USDC_ADDRESS,
  VERIFIED_TOKEN,
  explorerUrl,
  inspectToken,
  modeOf,
  postJson,
  rpcChain,
  sameAddress,
  type TokenPins,
} from '@aen/payments';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

export const DEFAULT_RPC = 'https://sepolia.base.org';
const EXPLORER = 'https://sepolia.basescan.org';
/** transferWithAuthorization, with a split or a packed signature. */
const TRANSFER_SELECTORS = ['0xe3ee160e', '0xcf092995'];

type Say = (line: string) => void;
const usdc = (atomic: bigint) => `${Number(atomic) / 1e6} test USDC`;

async function rpc(url: string, method: string, params: unknown[]): Promise<unknown> {
  const answer = (await postJson(url, { jsonrpc: '2.0', id: 1, method, params }, 10_000)) as {
    result?: unknown;
  };
  if (answer.result === undefined) throw new PaymentError('RPC_ERROR', `${method} failed`);
  return answer.result;
}

async function requireBaseSepolia(url: string): Promise<void> {
  if (BigInt((await rpc(url, 'eth_chainId', [])) as string) !== BigInt(CHAIN_ID))
    throw new PaymentError('WRONG_CHAIN', 'the RPC endpoint is not Base Sepolia');
}

/** About a day of 0.2-second blocks. */
const HISTORY_BLOCKS = 432_000n;

export async function rpcRange(url: string, say: Say): Promise<boolean> {
  await requireBaseSepolia(url);
  const chain = rpcChain(url, 10_000);
  const to = (await chain.head()).number - CONFIRMATION_DEPTH;
  const from = to - MAX_LOG_BLOCKS + 1n;
  try {
    // Topics that match nothing: only whether the range is accepted matters.
    await chain.logs([`0x${'0'.repeat(64)}`], from > 0n ? from : 0n, to);
  } catch {
    say(
      `FAIL the endpoint refuses a ${MAX_LOG_BLOCKS}-block log search: a late check cannot succeed`,
    );
    return false;
  }
  say(`ok   the endpoint serves a ${MAX_LOG_BLOCKS}-block log search`);
  try {
    await chain.authorizationUsed(
      `0x${'0'.repeat(40)}`,
      `0x${'0'.repeat(64)}`,
      to > HISTORY_BLOCKS ? to - HISTORY_BLOCKS : 0n,
    );
  } catch {
    say('FAIL the endpoint does not serve old token state: a late check could stay pending');
    return false;
  }
  say(`ok   the endpoint serves token state ${HISTORY_BLOCKS} blocks back`);
  return true;
}

/**
 * The same check the agents make before signing or submitting, shown line by line. False if anything differs.
 */
export async function contract(
  url: string,
  say: Say,
  expected: TokenPins = VERIFIED_TOKEN,
): Promise<boolean> {
  await requireBaseSepolia(url);
  const findings = await inspectToken(rpcChain(url, 10_000), expected);
  for (const f of findings) say(`${f.ok ? 'ok  ' : 'FAIL'} ${f.what}: ${f.found}`);
  const same = findings.every((f) => f.ok);
  if (!same)
    say('STOP: the token is not the verified code. Do not pay until it is reviewed again.');
  return same;
}

export async function wallet(url: string, address: string, say: Say): Promise<boolean> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new PaymentError('BAD_ADDRESS', 'not an address');
  await requireBaseSepolia(url);
  const token = await rpcChain(url, 10_000).balanceOf(address);
  const eth = BigInt((await rpc(url, 'eth_getBalance', [address, 'latest'])) as string);
  say(`Base Sepolia (${CHAIN_ID}) wallet ${address}`);
  say(`  test USDC: ${usdc(token)}`);
  say(`  test ETH (wei): ${eth}${eth === 0n ? ' (none is needed)' : ''}`);
  say(`  ${EXPLORER}/address/${address}`);
  say('  This says nothing about other networks: never send this address anything of real value.');
  if (token > MAX_WALLET_ATOMIC) say('FAIL over the 20 USDC cap: nothing will be signed');
  return token <= MAX_WALLET_ATOMIC;
}

/** Prints chosen fields only: a record may hold a signed authorization until it is final. */
export async function records(url: string, file: string, say: Say): Promise<void> {
  if (!existsSync(file)) throw new PaymentError('NO_STORE', `no payment database at ${file}`);
  await requireBaseSepolia(url);
  const chain = rpcChain(url, 10_000);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare('SELECT record FROM payments').all();
    if (rows.length === 0) say('no payment records');
    for (const row of rows) {
      const r = JSON.parse(row['record'] as string) as Record<string, unknown> & {
        evidence?: { transaction: string; blockNumber: string };
      };
      say(`${String(r['role'])} order ${String(r['orderId'])}: ${String(r['state'])}`);
      say(
        `  ${modeOf(r['truthLabel'] as 'LIVE' | 'SIMULATED')}, amount ${Number(r['amountCents']) / 100} USDC`,
      );
      say(`  payer ${String(r['payer'] ?? 'not yet known')}, payee ${String(r['payTo'])}`);
      say(
        `  usable until ${new Date(Number(r['validBefore']) * 1000).toISOString()}, nonce ${String(r['nonce'] ?? 'none')}`,
      );
      if (typeof r['payer'] === 'string' && typeof r['nonce'] === 'string') {
        const head = await chain.head();
        const at = head.number - CONFIRMATION_DEPTH;
        const used = await chain.authorizationUsed(r['payer'], r['nonce'], at);
        say(
          `  chain at ${CONFIRMATION_DEPTH} blocks' depth: authorization ${used ? 'USED or canceled' : 'not used'}`,
        );
      }
      if (typeof r['verificationPendingSince'] === 'string')
        say(
          `  VERIFICATION_PENDING since ${r['verificationPendingSince']}: held, which does not mean unpaid`,
        );
      if (typeof r['facilitatorReason'] === 'string')
        say(`  facilitator reason: ${r['facilitatorReason']}`);
      const transaction = r.evidence?.transaction ?? r['claimedTransaction'];
      if (typeof transaction === 'string') {
        const note = r.evidence === undefined ? ' (claimed by the facilitator, unproven)' : '';
        const link = explorerUrl(r['truthLabel'] as 'LIVE' | 'SIMULATED', transaction);
        say(`  transaction ${link ?? transaction}${note}`);
      }
    }
    say('audit events:');
    for (const row of db.prepare('SELECT event FROM events ORDER BY seq').all()) {
      const e = JSON.parse(row['event'] as string) as Record<string, unknown>;
      say(
        `  ${String(e['at'])} ${String(e['role'])} ${String(e['type'])} order ${String(e['orderId'])} negotiation ${String(e['negotiationId'])}${e['transaction'] ? ` tx ${String(e['transaction'])}` : ''}`,
      );
    }
  } finally {
    db.close();
  }
}

export async function transaction(url: string, hash: string, say: Say): Promise<boolean> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash))
    throw new PaymentError('BAD_HASH', 'not a transaction hash');
  await requireBaseSepolia(url);
  const tx = (await rpc(url, 'eth_getTransactionByHash', [hash])) as {
    from: string;
    to: string;
    input: string;
  } | null;
  if (tx === null) {
    say('not found (not included, or unknown to this RPC endpoint)');
    return false;
  }
  const receipt = await rpcChain(url, 10_000).receipt(hash);
  say(`sender (pays gas) ${tx.from}, contract ${tx.to}`);
  say(
    `status ${receipt === undefined ? 'pending' : receipt.success ? 'success' : 'REVERTED'}, block ${receipt?.blockNumber ?? '-'}`,
  );
  const selector = tx.input.slice(0, 10);
  if (!sameAddress(tx.to, USDC_ADDRESS) || !TRANSFER_SELECTORS.includes(selector)) {
    say(
      `not a direct USDC transferWithAuthorization (selector ${selector}): check the logs by hand`,
    );
    return false;
  }
  const word = (i: number) => tx.input.slice(10 + i * 64, 74 + i * 64);
  say(`from ${`0x${word(0).slice(24)}`}`);
  say(`to ${`0x${word(1).slice(24)}`}`);
  say(`value ${usdc(BigInt(`0x${word(2)}`))}`);
  say(`validAfter ${BigInt(`0x${word(3)}`)}, validBefore ${BigInt(`0x${word(4)}`)}`);
  say(`nonce 0x${word(5)}`);
  return true;
}

if (process.argv[1] === import.meta.filename) {
  const say: Say = (line) => process.stdout.write(`${line}\n`);
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        rpc: { type: 'string', default: DEFAULT_RPC },
        simulated: { type: 'boolean', default: false },
      },
    });
    const [command, argument] = positionals;
    const usage = 'use contract, rpc, wallet <address>, records <dir> or tx <hash>';
    if (command === 'contract') {
      if (!(await contract(values.rpc, say))) process.exitCode = 1;
    } else if (command === 'rpc') {
      if (!(await rpcRange(values.rpc, say))) process.exitCode = 1;
    } else if (argument === undefined) throw new Error(usage);
    else if (command === 'wallet') {
      if (!(await wallet(values.rpc, argument, say))) process.exitCode = 1;
    } else if (command === 'records') {
      const name = values.simulated ? 'payments-simulated.sqlite' : 'payments.sqlite';
      await records(values.rpc, path.resolve(argument, name), say);
    } else if (command === 'tx') {
      if (!(await transaction(values.rpc, argument, say))) process.exitCode = 1;
    } else throw new Error(usage);
  } catch (error) {
    // The RPC URL may hold a key: it is never printed.
    process.stderr.write(
      `${error instanceof PaymentError ? error.message : String((error as Error).message)}\n`,
    );
    process.exitCode = 1;
  }
}
