// SPDX-License-Identifier: Apache-2.0
// The items file (FR-010, FR-016): anything unclear refuses the whole file.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadItems, parseItems } from '../items.js';

const sale = {
  productId: 'laptop-old',
  name: 'Used laptop',
  unit: 'item',
  tag: 'laptops-used',
  listCents: 45000,
  floorCents: 35000,
  stock: 1,
};
const want = {
  productId: 'laptop-new',
  tag: 'laptops-new',
  quantity: 1,
  targetCents: 110000,
  maxCents: 130000,
};

describe('items file', () => {
  it('accepts a complete file', () => {
    expect(parseItems({ forSale: [sale], wanted: [want] })).toEqual({
      forSale: [sale],
      wanted: [want],
    });
  });

  it.each([
    ['productId', 'has space'],
    ['name', ''],
    ['unit', 'x'.repeat(33)],
    ['tag', 'Laptops'],
    ['listCents', 1.5],
    ['floorCents', 0],
    ['floorCents', 45001],
    ['stock', -1],
    ['floorCents', undefined],
    ['surprise', 1],
  ])('refuses a sale with %s = %s', (field, value) => {
    expect(() => parseItems({ forSale: [{ ...sale, [field]: value }], wanted: [] })).toThrow();
  });

  it.each([
    ['quantity', 2],
    ['targetCents', 130001],
    ['maxCents', undefined],
    ['maxCents', '130000'],
    ['maxCents', 1_000_000_000_001],
    ['tag', ''],
  ])('refuses a wanted item with %s = %s', (field, value) => {
    expect(() => parseItems({ forSale: [], wanted: [{ ...want, [field]: value }] })).toThrow();
  });

  it('refuses a repeated product, a missing list and an unknown list', () => {
    expect(() => parseItems({ forSale: [sale, sale], wanted: [] })).toThrow('twice');
    expect(() => parseItems({ forSale: [] })).toThrow('wanted');
    expect(() => parseItems({ forSale: [], wanted: [], limits: {} })).toThrow('unknown');
    expect(() => parseItems([])).toThrow();
  });

  it('refuses a missing or unreadable file', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'aen-items-'));
    const file = path.join(dir, 'items.json');
    expect(() => loadItems(file)).toThrow('nothing will be traded');
    writeFileSync(file, '{');
    expect(() => loadItems(file)).toThrow('nothing will be traded');
    rmSync(dir, { recursive: true });
  });
});
