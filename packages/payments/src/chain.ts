// SPDX-License-Identifier: Apache-2.0
// The chain reader port and its JSON-RPC implementation (Feature 009 T010). Every failure throws: an error is
// never a negative answer. A wrong chain is refused before anything is read.
import { decodeFunctionResult, encodeFunctionData, parseAbi, toEventSelector } from 'viem';
import { HttpError, postJson } from './endpoint.js';
import { CHAIN_ID, PaymentError, USDC_ADDRESS, sameAddress } from './network.js';

const ABI = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function authorizationState(address authorizer, bytes32 nonce) view returns (bool)',
  'function name() view returns (string)',
  'function version() view returns (string)',
  'function decimals() view returns (uint8)',
]);
export const TRANSFER_TOPIC = toEventSelector('Transfer(address,address,uint256)');
export const USED_TOPIC = toEventSelector('AuthorizationUsed(address,bytes32)');
export const CANCELED_TOPIC = toEventSelector('AuthorizationCanceled(address,bytes32)');

/** An address as an indexed event topic. */
export const addressTopic = (address: string): string =>
  `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;

/** The widest log search: what the public Base Sepolia RPC accepts (observed 2026-12-27). */
export const MAX_LOG_BLOCKS = 200n;

export interface Block {
  readonly number: bigint;
  readonly timestamp: bigint;
  readonly hash: string;
}
export interface Log {
  readonly address: string;
  readonly topics: readonly string[];
  readonly data: string;
  readonly transactionHash: string;
}
export interface Receipt {
  readonly success: boolean;
  readonly blockNumber: bigint;
  readonly blockHash: string;
  readonly logs: readonly Log[];
}

export interface ChainReader {
  /** The newest block. */
  head(): Promise<Block>;
  block(number: bigint): Promise<Block>;
  receipt(transaction: string): Promise<Receipt | undefined>;
  /** USDC logs with these topics, in a range of at most MAX_LOG_BLOCKS blocks, both ends included. */
  logs(topics: readonly string[], fromBlock: bigint, toBlock: bigint): Promise<readonly Log[]>;
  authorizationUsed(payer: string, nonce: string, atBlock: bigint): Promise<boolean>;
  balanceOf(account: string): Promise<bigint>;
  /** For the token check: read now, never remembered. */
  chainId(): Promise<bigint>;
  codeAt(address: string): Promise<string>;
  storageAt(address: string, slot: string): Promise<string>;
  /** What the token says about itself, for the preflight check. */
  token(): Promise<{ name: string; version: string; decimals: number }>;
}

interface RawLog {
  address: string;
  topics: string[];
  data: string;
  transactionHash: string;
}
const hex = (n: bigint) => `0x${n.toString(16)}`;

/** A rate-limited request (HTTP 429) is tried again this many times, waiting longer each time. */
export const RATE_LIMIT_RETRIES = 3;
/** A server asking for a longer pause than this is not waited for: the caller tries again later. */
const MAX_PAUSE_MS = 5000;

export function rpcChain(
  url: string,
  timeoutMs = 3000,
  sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
): ChainReader {
  let id = 0;
  let checked = false;
  async function request(method: string, params: unknown[]): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await postJson(url, { jsonrpc: '2.0', id: ++id, method, params }, timeoutMs);
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 429) throw error;
        const pause = error.retryAfterMs ?? 500 * 2 ** attempt;
        if (attempt === RATE_LIMIT_RETRIES || pause > MAX_PAUSE_MS) throw error;
        await sleep(pause);
      }
    }
  }
  async function rpc(method: string, params: unknown[]): Promise<unknown> {
    const answer = (await request(method, params)) as { result?: unknown; error?: unknown };
    if (answer.error !== undefined || answer.result === undefined)
      throw new PaymentError('RPC_ERROR', `${method} failed`);
    return answer.result;
  }
  async function call(method: string, params: unknown[]): Promise<unknown> {
    if (!checked) {
      if (BigInt((await rpc('eth_chainId', [])) as string) !== BigInt(CHAIN_ID))
        throw new PaymentError('WRONG_CHAIN', 'the RPC endpoint is not Base Sepolia');
      checked = true;
    }
    return rpc(method, params);
  }
  async function block(tag: string): Promise<Block> {
    const raw = (await call('eth_getBlockByNumber', [tag, false])) as {
      number: string;
      timestamp: string;
      hash: string;
    } | null;
    if (raw === null) throw new PaymentError('RPC_ERROR', 'no such block');
    return { number: BigInt(raw.number), timestamp: BigInt(raw.timestamp), hash: raw.hash };
  }
  const read = async (data: string, atBlock: string) =>
    (await call('eth_call', [{ to: USDC_ADDRESS, data }, atBlock])) as `0x${string}`;

  return {
    chainId: async () => BigInt((await rpc('eth_chainId', [])) as string),
    codeAt: async (address) => (await call('eth_getCode', [address, 'latest'])) as string,
    storageAt: async (address, slot) =>
      (await call('eth_getStorageAt', [address, slot, 'latest'])) as string,
    async token() {
      const ask = async <T>(functionName: 'name' | 'version' | 'decimals') =>
        decodeFunctionResult({
          abi: ABI,
          functionName,
          data: await read(encodeFunctionData({ abi: ABI, functionName }), 'latest'),
        }) as T;
      return {
        name: await ask<string>('name'),
        version: await ask<string>('version'),
        decimals: await ask<number>('decimals'),
      };
    },
    head: () => block('latest'),
    block: (number) => block(hex(number)),
    async receipt(transaction) {
      const raw = (await call('eth_getTransactionReceipt', [transaction])) as {
        status: string;
        blockNumber: string;
        blockHash: string;
        logs: RawLog[];
      } | null;
      if (raw === null) return undefined;
      return {
        success: raw.status === '0x1',
        blockNumber: BigInt(raw.blockNumber),
        blockHash: raw.blockHash,
        logs: raw.logs,
      };
    },
    async logs(topics, fromBlock, toBlock) {
      const raw = (await call('eth_getLogs', [
        { address: USDC_ADDRESS, topics, fromBlock: hex(fromBlock), toBlock: hex(toBlock) },
      ])) as RawLog[];
      return raw.filter((l) => sameAddress(l.address, USDC_ADDRESS));
    },
    async authorizationUsed(payer, nonce, atBlock) {
      const args = [payer as `0x${string}`, nonce as `0x${string}`] as const;
      const data = encodeFunctionData({ abi: ABI, functionName: 'authorizationState', args });
      const result = await read(data, hex(atBlock));
      return decodeFunctionResult({ abi: ABI, functionName: 'authorizationState', data: result });
    },
    async balanceOf(account) {
      const data = encodeFunctionData({
        abi: ABI,
        functionName: 'balanceOf',
        args: [account as `0x${string}`],
      });
      const result = await read(data, 'latest');
      return decodeFunctionResult({ abi: ABI, functionName: 'balanceOf', data: result });
    },
  };
}
