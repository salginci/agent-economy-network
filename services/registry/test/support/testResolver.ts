// SPDX-License-Identifier: Apache-2.0
// Controllable in-process DNS resolver for tests (T033; R-15, R-20).
// Supports scripted answer sequences per hostname so rebinding (a different answer on a later
// lookup) and loopback scenarios can be reproduced without any real DNS traffic.
import type { LookupAddress } from 'node:dns';

export interface AddressAnswer {
  readonly address: string;
  readonly family: 4 | 6;
}

export interface ResolverCall {
  readonly kind: 'lookup' | 'resolveTxt';
  readonly name: string;
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

function notFound(name: string): NodeJS.ErrnoException {
  const error = new Error(`queryA ENOTFOUND ${name}`) as NodeJS.ErrnoException;
  error.code = 'ENOTFOUND';
  return error;
}

export class TestResolver {
  private readonly addresses = new Map<string, AddressAnswer[][]>();
  private readonly txt = new Map<string, string[][]>();
  private readonly lookupCounts = new Map<string, number>();
  public readonly calls: ResolverCall[] = [];

  /**
   * Scripts the answers for `hostname`. The n-th lookup returns the n-th set; once the sequence
   * is exhausted, the last set repeats.
   */
  public setAddresses(hostname: string, ...sequence: AddressAnswer[][]): this {
    if (sequence.length === 0) throw new Error('At least one answer set is required');
    this.addresses.set(hostname.toLowerCase(), sequence);
    this.lookupCounts.set(hostname.toLowerCase(), 0);
    return this;
  }

  /** Scripts TXT records for `name` (each record is a list of character-strings). */
  public setTxt(name: string, records: string[][]): this {
    this.txt.set(name.toLowerCase(), records);
    return this;
  }

  public lookupCount(hostname: string): number {
    return this.lookupCounts.get(hostname.toLowerCase()) ?? 0;
  }

  /** Promise form returning every address for the next scripted answer. */
  public lookupAll(hostname: string): Promise<AddressAnswer[]> {
    const name = hostname.toLowerCase();
    this.calls.push({ kind: 'lookup', name });
    const sequence = this.addresses.get(name);
    if (sequence === undefined) return Promise.reject(notFound(hostname));
    const index = this.lookupCounts.get(name) ?? 0;
    this.lookupCounts.set(name, index + 1);
    const answer = sequence[Math.min(index, sequence.length - 1)] ?? [];
    return Promise.resolve(answer.map((a) => ({ ...a })));
  }

  /** `dns.lookup`-compatible callback form (supports `{ all: true }`), for undici connect hooks. */
  public readonly lookup = (
    hostname: string,
    options: { all?: boolean } | number | LookupCallback,
    maybeCallback?: LookupCallback,
  ): void => {
    const callback = (typeof options === 'function' ? options : maybeCallback) as LookupCallback;
    const all = typeof options === 'object' && options.all === true;
    this.lookupAll(hostname).then(
      (answers) => {
        if (all) callback(null, answers);
        else if (answers[0]) callback(null, answers[0].address, answers[0].family);
        else callback(notFound(hostname), '');
      },
      (err: NodeJS.ErrnoException) => callback(err, all ? [] : ''),
    );
  };

  public resolveTxt(name: string): Promise<string[][]> {
    const key = name.toLowerCase();
    this.calls.push({ kind: 'resolveTxt', name: key });
    const records = this.txt.get(key);
    if (records === undefined) {
      const error = new Error(`queryTxt ENODATA ${name}`) as NodeJS.ErrnoException;
      error.code = 'ENODATA';
      return Promise.reject(error);
    }
    return Promise.resolve(records.map((r) => [...r]));
  }
}
