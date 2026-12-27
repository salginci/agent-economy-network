// SPDX-License-Identifier: Apache-2.0
// SIMULATED. A loopback stand-in for Base Sepolia's RPC and an x402 facilitator (Feature 009 T009), so that the
// real adapters are what gets tested. No real network, funds or transaction. It enforces the token's rules that
// matter here: signature, strict time window, one use per nonce, balance.
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { decodeFunctionData, encodeFunctionResult, parseAbi, recoverTypedDataAddress } from 'viem';
import type { PaymentPayload, PaymentRequirements, TransferAuthorization } from '@aen/agent-sdk';
import { typedData } from '../authorization.js';
import { CANCELED_TOPIC, TRANSFER_TOPIC, USED_TOPIC, addressTopic, type Log } from '../chain.js';
import {
  CHAIN_ID,
  NETWORK,
  USDC_ADDRESS,
  USDC_DOMAIN,
  VERIFIED_TOKEN,
  sameAddress,
} from '../network.js';
import { STAND_IN_CODE } from '../token.js';

const ABI = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function authorizationState(address authorizer, bytes32 nonce) view returns (bool)',
  'function name() view returns (string)',
  'function version() view returns (string)',
  'function decimals() view returns (uint8)',
]);

export type SettleFault =
  /** No transaction, no answer. */
  | 'timeout-before'
  /** The transfer happens, the answer is lost. */
  | 'timeout-after'
  /** A hash is returned with `settlement_pending`; `mine()` includes it later. */
  | 'pending'
  /** A hash is returned and never included. */
  | 'drop'
  /** A reverted transaction. */
  | 'revert'
  /** Claims success for a transaction that does not exist. */
  | 'lie'
  /** Claims failure without any transaction. */
  | 'error';

/** The public RPC's limit, enforced here on its own so that an oversized query fails a test. */
const LOG_RANGE_LIMIT = 200n;

export interface FakeChainOptions {
  readonly now?: () => number;
  readonly blockMs?: number;
  /** Atomic units every account holds until told otherwise. */
  readonly defaultBalance?: bigint;
  readonly port?: number;
}

interface Tx {
  readonly success: boolean;
  readonly block: bigint;
  readonly logs: Log[];
}

export async function startFakeChain(options: FakeChainOptions = {}) {
  const now = options.now ?? Date.now;
  const blockMs = options.blockMs ?? 200;
  const genesis = now() - 1000 * blockMs;
  const headNumber = () => BigInt(Math.floor((now() - genesis) / blockMs));
  const timestamp = (n: bigint) => BigInt(Math.floor((genesis + Number(n) * blockMs) / 1000));

  const balances = new Map<string, bigint>();
  const balanceOf = (a: string) =>
    balances.get(a.toLowerCase()) ?? options.defaultBalance ?? 15_000_000n;
  /** key payer:nonce -> the block in which the nonce was consumed. */
  const consumed = new Map<string, bigint>();
  const transactions = new Map<string, Tx>();
  const pending = new Map<string, TransferAuthorization>();
  const keyOf = (payer: string, nonce: string) => `${payer}:${nonce}`.toLowerCase();

  const control = {
    settleFaults: [] as SettleFault[],
    verifyInvalid: false,
    verifyReason: 'refused',
    /** Every log query received, as [from, to]. */
    logQueries: [] as [bigint, bigint][],
    /** Answer log queries with nothing, as an incomplete endpoint would. */
    hideLogs: false,
    /** Fail the log query with this number (1 is the next one), once. */
    failLogQuery: 0,
    /** When set, state older than this many blocks is not served, as on a node without history. */
    historyBlocks: undefined as bigint | undefined,
    /** Answer this many of the next requests with HTTP 429. */
    rateLimited: 0,
    /** Every state read at a block number. */
    stateReads: [] as bigint[],
    rpcDown: false,
    facilitatorDown: false,
    chainId: CHAIN_ID,
    /** What the proxy points to, and the stand-in code at each address: change them to "upgrade" the token. */
    implementation: VERIFIED_TOKEN.implementation as string,
    code: {
      [USDC_ADDRESS.toLowerCase()]: STAND_IN_CODE.proxy as string,
      [VERIFIED_TOKEN.implementation]: STAND_IN_CODE.implementation as string,
      [VERIFIED_TOKEN.library]: STAND_IN_CODE.library as string,
    } as Record<string, string>,
    /** RPC methods that fail while listed, for example `eth_getCode`. */
    failMethods: [] as string[],
    /** `/verify` and `/settle` requests received. */
    facilitatorCalls: 0,
    /** Every `/settle` request received, by nonce. */
    submissions: [] as string[],
    transfers: [] as { from: string; to: string; value: bigint; transaction: string }[],
  };

  const newHash = () => `0x${randomBytes(32).toString('hex')}`;
  const log = (topics: string[], data: string, transactionHash: string): Log => ({
    address: USDC_ADDRESS,
    topics,
    data,
    transactionHash,
  });

  async function invalidReason(
    a: TransferAuthorization,
    signature: string,
  ): Promise<string | null> {
    const signer = await recoverTypedDataAddress({
      ...typedData(a),
      signature: signature as `0x${string}`,
    }).catch(() => undefined);
    if (signer === undefined || !sameAddress(signer, a.from)) return 'invalid_signature';
    const t = timestamp(headNumber());
    if (!(BigInt(a.validAfter) < t && t < BigInt(a.validBefore))) return 'invalid_time';
    if (consumed.has(keyOf(a.from, a.nonce))) return 'authorization_used';
    if (balanceOf(a.from) < BigInt(a.value)) return 'insufficient_funds';
    return null;
  }

  /** Includes a transfer in the current block; it reverts if the token's rules refuse it now. */
  function include(a: TransferAuthorization, hash: string, forceRevert = false): boolean {
    const block = headNumber();
    const t = timestamp(block);
    const success =
      !forceRevert &&
      t < BigInt(a.validBefore) &&
      !consumed.has(keyOf(a.from, a.nonce)) &&
      balanceOf(a.from) >= BigInt(a.value);
    const logs: Log[] = [];
    if (success) {
      consumed.set(keyOf(a.from, a.nonce), block);
      balances.set(a.from.toLowerCase(), balanceOf(a.from) - BigInt(a.value));
      balances.set(a.to.toLowerCase(), balanceOf(a.to) + BigInt(a.value));
      logs.push(
        log([USED_TOPIC, addressTopic(a.from), a.nonce], '0x', hash),
        log(
          [TRANSFER_TOPIC, addressTopic(a.from), addressTopic(a.to)],
          `0x${BigInt(a.value).toString(16).padStart(64, '0')}`,
          hash,
        ),
      );
      control.transfers.push({
        from: a.from,
        to: a.to,
        value: BigInt(a.value),
        transaction: hash,
      });
    }
    transactions.set(hash, { success, block, logs });
    return success;
  }

  const rpcBlock = (n: bigint) =>
    n > headNumber()
      ? null
      : {
          number: `0x${n.toString(16)}`,
          timestamp: `0x${timestamp(n).toString(16)}`,
          hash: `0x${n.toString(16).padStart(64, '0')}`,
        };

  function rpc(method: string, params: unknown[]): unknown {
    const at = (tag: unknown) => (tag === 'latest' ? headNumber() : BigInt(tag as string));
    if (control.failMethods.includes(method)) throw new Error('failed');
    if (method === 'eth_getCode') return control.code[(params[0] as string).toLowerCase()] ?? '0x';
    if (method === 'eth_getStorageAt')
      return `0x${control.implementation.slice(2).padStart(64, '0')}`;
    if (method === 'eth_chainId') return `0x${control.chainId.toString(16)}`;
    if (method === 'eth_getBlockByNumber') return rpcBlock(at(params[0]));
    if (method === 'eth_getTransactionReceipt') {
      const tx = transactions.get(params[0] as string);
      return tx === undefined
        ? null
        : {
            status: tx.success ? '0x1' : '0x0',
            blockNumber: `0x${tx.block.toString(16)}`,
            blockHash: rpcBlock(tx.block)?.hash,
            logs: tx.logs,
          };
    }
    if (method === 'eth_getLogs') {
      const filter = params[0] as { topics: string[]; fromBlock: string; toBlock: string };
      const from = BigInt(filter.fromBlock);
      const to = BigInt(filter.toBlock);
      control.logQueries.push([from, to]);
      if (to - from + 1n > LOG_RANGE_LIMIT) throw new RangeError('eth_getLogs range too large');
      if (control.failLogQuery > 0 && --control.failLogQuery === 0) throw new Error('failed');
      if (control.hideLogs) return [];
      return [...transactions.values()]
        .filter((tx) => tx.block >= from && tx.block <= to)
        .flatMap((tx) => tx.logs)
        .filter((l) =>
          filter.topics.every((t, i) => l.topics[i]?.toLowerCase() === t.toLowerCase()),
        );
    }
    if (method === 'eth_call') {
      if (
        control.historyBlocks !== undefined &&
        at(params[1]) < headNumber() - control.historyBlocks
      )
        throw new Error('missing historical state');
      const call = decodeFunctionData({
        abi: ABI,
        data: (params[0] as { data: `0x${string}` }).data,
      });
      if (call.functionName === 'balanceOf')
        return encodeFunctionResult({
          abi: ABI,
          functionName: 'balanceOf',
          result: balanceOf(call.args[0]),
        });
      if (call.functionName === 'name')
        return encodeFunctionResult({
          abi: ABI,
          functionName: 'name',
          result: USDC_DOMAIN.name,
        });
      if (call.functionName === 'version')
        return encodeFunctionResult({
          abi: ABI,
          functionName: 'version',
          result: USDC_DOMAIN.version,
        });
      if (call.functionName === 'decimals')
        return encodeFunctionResult({ abi: ABI, functionName: 'decimals', result: 6 });
      const usedAt = consumed.get(keyOf(call.args[0], call.args[1]));
      control.stateReads.push(at(params[1]));
      return encodeFunctionResult({
        abi: ABI,
        functionName: 'authorizationState',
        result: usedAt !== undefined && usedAt <= at(params[1]),
      });
    }
    throw new Error('unsupported method');
  }

  async function facilitator(
    path: string,
    request: { paymentPayload: PaymentPayload; paymentRequirements: PaymentRequirements },
  ): Promise<object | 'silent'> {
    const { signature, authorization: a } = request.paymentPayload.payload;
    const r = request.paymentRequirements;
    const mismatch =
      r.network !== NETWORK ||
      !sameAddress(r.asset, USDC_ADDRESS) ||
      !sameAddress(r.payTo, a.to) ||
      r.amount !== a.value;
    const reason = mismatch ? 'invalid_requirements' : await invalidReason(a, signature);
    if (path === '/verify') {
      const bad = control.verifyInvalid ? control.verifyReason : reason;
      return bad === null ? { isValid: true } : { isValid: false, invalidReason: bad };
    }
    control.submissions.push(a.nonce);
    const fault = control.settleFaults.shift();
    const hash = newHash();
    const answer = { network: NETWORK, payer: a.from, transaction: hash };
    if (fault === 'timeout-before') return 'silent';
    if (fault === 'error') return { ...answer, success: false, transaction: '' };
    if (fault === 'lie' || fault === 'drop') return { ...answer, success: true };
    if (fault === 'pending') {
      pending.set(hash, a);
      return { ...answer, success: false, errorReason: 'settlement_pending' };
    }
    if (reason !== null) return { ...answer, success: false, transaction: '', errorReason: reason };
    const success = include(a, hash, fault === 'revert');
    return fault === 'timeout-after' ? 'silent' : { ...answer, success };
  }

  const supported = { kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK }] };

  const server = http.createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/supported') {
      response.writeHead(200, { 'content-type': 'application/json' });
      return void response.end(JSON.stringify(supported));
    }
    const chunks: Buffer[] = [];
    request.on('data', (c: Buffer) => chunks.push(c));
    request.on('end', () => {
      const reply = (status: number, body: unknown) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };
      void (async () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (request.url === '/verify' || request.url === '/settle') {
          control.facilitatorCalls++;
          if (control.facilitatorDown) return reply(503, {});
          const answer = await facilitator(request.url, body);
          return answer === 'silent' ? request.socket.destroy() : reply(200, answer);
        }
        if (control.rpcDown) return reply(503, {});
        if (control.rateLimited > 0) {
          control.rateLimited--;
          return reply(429, {});
        }
        try {
          reply(200, { jsonrpc: '2.0', id: body.id, result: rpc(body.method, body.params) });
        } catch (error) {
          // As the public RPC does for a range over its limit.
          const status = error instanceof RangeError ? 413 : 200;
          reply(status, { jsonrpc: '2.0', id: body.id, error: { code: -32000 } });
        }
      })().catch(() => response.destroy());
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as { port: number };

  return {
    url: `http://127.0.0.1:${port}`,
    control,
    balanceOf,
    setBalance: (a: string, value: bigint) => void balances.set(a.toLowerCase(), value),
    /** Includes a pending transaction now. */
    mine(hash?: string): void {
      for (const [h, a] of pending) {
        if (hash !== undefined && h !== hash) continue;
        pending.delete(h);
        include(a, h);
      }
    },
    /** What anyone holding a signed payload can do, whatever an order says: send it to the token. */
    async execute(payload: PaymentPayload): Promise<boolean> {
      const { authorization, signature } = payload.payload;
      if ((await invalidReason(authorization, signature)) !== null) return false;
      return include(authorization, newHash());
    },
    /** A revocation made outside AEN (cancelAuthorization). False if the nonce is already consumed. */
    revoke(payer: string, nonce: string): boolean {
      if (consumed.has(keyOf(payer, nonce))) return false;
      const block = headNumber();
      const hash = newHash();
      consumed.set(keyOf(payer, nonce), block);
      transactions.set(hash, {
        success: true,
        block,
        logs: [log([CANCELED_TOPIC, addressTopic(payer), nonce], '0x', hash)],
      });
      return true;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export type FakeChain = Awaited<ReturnType<typeof startFakeChain>>;
