/**
 * Tests for pack -> single catalog-id mapping.
 *
 * The Meta catalog carries only the single-pack item per product
 * (avn-6pro-001, ...): pack listings were rejected by Meta Commerce
 * review (same landing URL, different prices). So every event layer
 * maps pack SKUs (avn-6pro-002/-003, AVN-OIL-002, ...) to the single
 * catalog id, while quantities and event VALUE keep the real pack data.
 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

vi.mock('../functions/api/_capi.js', () => ({
  sendCAPIEvent: vi.fn(async () => ({ events_received: 1 })),
  buildUserData: vi.fn(async () => ({})),
  buildCustomData: vi.fn(() => ({})),
  hashPhone: vi.fn(async () => ''),
}));

const { productDataForOrder } = await import('../functions/api/order.js');

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const read = (rel) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('productDataForOrder maps pack SKUs to the single catalog id', () => {
  it('pack of 2 order (snapshot items) emits the -001 id', () => {
    const order = {
      product: 'Avnideep 6Pro Vitality Shilajit Capsules (Pack of 2)',
      amount: 2500,
      pricing_snapshot: JSON.stringify({ items: [{ family: 'shilajit', pack: 2, qty: 1 }] }),
    };
    const pd = productDataForOrder(order);
    expect(pd.contentIds).toEqual(['avn-6pro-001']);
    expect(pd.contents).toEqual([expect.objectContaining({ id: 'avn-6pro-001', quantity: 1 })]);
  });

  it('pack of 3 order from product text only still emits -001', () => {
    const order = {
      product: 'Avnideep 6Pro Vitality Shilajit Capsules (Pack of 3)',
      amount: 3750,
      pricing_snapshot: '{}',
    };
    const pd = productDataForOrder(order);
    expect(pd.contentIds).toEqual(['avn-6pro-001']);
  });

  it('mixed cart keeps per-family single ids and quantities', () => {
    const order = {
      product: 'Mixed cart',
      amount: 1696,
      pricing_snapshot: JSON.stringify({
        items: [
          { family: 'oil', pack: 2, qty: 1 },
          { family: 'hair', pack: 1, qty: 2 },
        ],
      }),
    };
    const pd = productDataForOrder(order);
    expect(pd.contentIds).toEqual(['avn-oil-001', 'avn-hair-001']);
    expect(pd.contents.map((c) => c.quantity)).toEqual([1, 2]);
    expect(pd.numItems).toBe(3);
  });

  it('single-pack order is unchanged', () => {
    const order = {
      product: 'Avnideep Herbal Hair Oil',
      amount: 499,
      pricing_snapshot: JSON.stringify({ items: [{ family: 'hair', pack: 1, qty: 1 }] }),
    };
    expect(productDataForOrder(order).contentIds).toEqual(['avn-hair-001']);
  });
});

describe('browser + relay layers carry the same pack->single mapping', () => {
  it('assets/meta-track.js normalize maps pack SKUs to the catalog id', () => {
    const src = read('assets/meta-track.js');
    expect(src).toContain('function catalogId(id)');
    expect(src).toContain("-00[23]$");
  });

  it('every trackFbEvent helper maps pack SKUs before fbq', () => {
    for (const rel of [
      'app.v3.js',
      'shilajit/app-shilajit.v3.js',
      'hair-oil/app-hairoil.v3.js',
      'massage-oil/app-oil.v3.js',
      'herbal-balm/app-balm.v3.js',
    ]) {
      expect(read(rel), rel).toContain("-00[23]$");
    }
  });

  it('functions/api/events.js relay maps pack SKUs server-side', () => {
    expect(read('functions/api/events.js')).toContain("-00[23]$");
  });
});

describe('feeds carry no pack items and no risky bedroom image', () => {
  it('build-meta-feed.mjs has no pack-variant generation', () => {
    expect(read('scripts/build-meta-feed.mjs')).not.toContain('PACK_PRICES');
  });

  it('merchant + meta feeds have no shilajit-2 image', () => {
    expect(read('merchant-feed.xml')).not.toContain('shilajit-2');
    expect(read('meta-catalog-feed.csv')).not.toContain('shilajit-2');
    expect(read('meta-catalog-feed.csv')).not.toContain('avn-6pro-002');
  });
});
