// SPDX-License-Identifier: Apache-2.0
// What the owner wants to sell and buy, and the limits (data-model.md). Anything missing or unexpected
// refuses the whole file: an agent without a clear limit must not trade.
import { readFileSync } from 'node:fs';

export interface ForSaleItem {
  readonly productId: string;
  readonly name: string;
  readonly unit: string;
  readonly tag: string;
  /** Asking price per unit. */
  readonly listCents: number;
  /** Never offer, agree or confirm below this. */
  readonly floorCents: number;
  readonly stock: number;
}

export interface WantedItem {
  readonly productId: string;
  readonly tag: string;
  readonly quantity: 1;
  /** Take any offer at or below this. */
  readonly targetCents: number;
  /** Never counter, accept or order above this. */
  readonly maxCents: number;
}

export interface Items {
  readonly forSale: readonly ForSaleItem[];
  readonly wanted: readonly WantedItem[];
}

export class ItemsError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'ItemsError';
  }
}

/** The largest amount the negotiation contract carries. */
const MAX_CENTS = 1_000_000_000_000;

type Check = (value: unknown) => boolean;
const matching =
  (pattern: RegExp): Check =>
  (v) =>
    typeof v === 'string' && pattern.test(v);
const text =
  (max: number): Check =>
  (v) =>
    typeof v === 'string' && v.trim() !== '' && v.length <= max;
const cents: Check = (v) => Number.isInteger(v) && (v as number) > 0 && (v as number) <= MAX_CENTS;

const productId = matching(/^[A-Za-z0-9._-]{1,64}$/);
const tag = matching(/^[a-z0-9-]{1,64}$/);

const FOR_SALE: Record<keyof ForSaleItem, Check> = {
  productId,
  name: text(200),
  unit: text(32),
  tag,
  listCents: cents,
  floorCents: cents,
  stock: (v) => Number.isInteger(v) && (v as number) >= 0,
};
const WANTED: Record<keyof WantedItem, Check> = {
  productId,
  tag,
  quantity: (v) => v === 1,
  targetCents: cents,
  maxCents: cents,
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

function onlyKeys(value: unknown, keys: string[], where: string): Record<string, unknown> {
  if (!isObject(value)) throw new ItemsError(`${where} must be an object`);
  const unknown = Object.keys(value).find((k) => !keys.includes(k));
  if (unknown !== undefined) throw new ItemsError(`${where} has an unknown field "${unknown}"`);
  return value;
}

function list<T extends { productId: string }>(
  value: unknown,
  checks: Record<string, Check>,
  where: string,
): T[] {
  if (!Array.isArray(value)) throw new ItemsError(`${where} must be a list`);
  const seen = new Set<string>();
  return value.map((entry, i) => {
    const item = onlyKeys(entry, Object.keys(checks), `${where}[${i}]`);
    for (const [name, ok] of Object.entries(checks))
      if (!ok(item[name])) throw new ItemsError(`${where}[${i}].${name} is missing or not valid`);
    const found = item as unknown as T;
    if (seen.has(found.productId))
      throw new ItemsError(`${where} lists "${found.productId}" twice`);
    seen.add(found.productId);
    return found;
  });
}

export function parseItems(value: unknown): Items {
  const root = onlyKeys(value, ['forSale', 'wanted'], 'the items file');
  const forSale = list<ForSaleItem>(root['forSale'], FOR_SALE, 'forSale');
  const wanted = list<WantedItem>(root['wanted'], WANTED, 'wanted');
  for (const item of forSale)
    if (item.floorCents > item.listCents)
      throw new ItemsError(`${item.productId}: floorCents is above listCents`);
  for (const item of wanted)
    if (item.targetCents > item.maxCents)
      throw new ItemsError(`${item.productId}: targetCents is above maxCents`);
  return { forSale, wanted };
}

export function loadItems(file: string): Items {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new ItemsError(`Cannot read the items file ${file} as JSON; nothing will be traded`);
  }
  return parseItems(parsed);
}
