/**
 * Tests for functions/api/reviews.js — storefront product reviews.
 * GET  -> approved reviews + aggregate only, always 200/empty on trouble.
 * POST -> validation, honeypot, per-IP throttle, stored as pending.
 */
import { describe, it, expect, vi } from 'vitest';

function makeEnv(seedRows = []) {
  const store = seedRows.map((r, i) => ({ id: i + 1, city: '', status: 'approved', created_at: '2026-12-01 10:00:00', ...r }));
  let seq = store.length;
  const kv = new Map();

  const DB = {
    prepare: (sql) => ({
      bind: (...args) => ({
        first: async () => {
          if (sql.includes('COUNT(*)')) {
            const rows = store.filter((r) => r.product_key === args[0] && r.status === 'approved');
            const avg = rows.length ? rows.reduce((s, r) => s + r.rating, 0) / rows.length : null;
            return { c: rows.length, a: avg };
          }
          return null;
        },
        all: async () => {
          const rows = store
            .filter((r) => r.product_key === args[0] && r.status === 'approved')
            .sort((x, y) => y.id - x.id)
            .slice(0, args[1]);
          return { results: rows };
        },
        run: async () => {
          if (sql.trim().startsWith('INSERT')) {
            store.push({
              id: ++seq,
              product_key: args[0],
              rating: args[1],
              reviewer_name: args[2],
              city: args[3],
              review_text: args[4],
              status: 'pending',
              created_at: '2026-12-11 10:00:00',
            });
          }
          return { success: true };
        },
      }),
    }),
  };

  const RATE_LIMIT_KV = {
    get: async (k) => (kv.has(k) ? kv.get(k) : null),
    put: async (k, v) => { kv.set(k, v); },
  };

  return { env: { DB, RATE_LIMIT_KV }, store, kv };
}

function getReq(product, limit) {
  const q = new URLSearchParams();
  if (product != null) q.set('product', product);
  if (limit != null) q.set('limit', String(limit));
  return new Request('https://avnideepayurveda.in/api/reviews?' + q.toString(), {
    headers: { Origin: 'https://avnideepayurveda.in' },
  });
}

function postReq(body, ip = '203.0.113.7') {
  return new Request('https://avnideepayurveda.in/api/reviews', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, Origin: 'https://avnideepayurveda.in' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const validBody = {
  product_key: 'shilajit',
  rating: 5,
  reviewer_name: 'Priya Sharma',
  city: 'Jaipur',
  review_text: 'Tees din se roz le raha hoon, energy dinbhar bani rehti hai.',
  website: '',
};

describe('GET /api/reviews', () => {
  it('returns only approved reviews for the product, newest first, with aggregate', async () => {
    const { onRequestGet } = await import('../functions/api/reviews.js');
    const { env } = makeEnv([
      { product_key: 'shilajit', rating: 5, reviewer_name: 'A', review_text: 'bahut badhiya hai ye product', status: 'approved' },
      { product_key: 'shilajit', rating: 1, reviewer_name: 'B', review_text: 'pending wala review yahan hai', status: 'pending' },
      { product_key: 'pain_oil', rating: 4, reviewer_name: 'C', review_text: 'dusre product ka review hai', status: 'approved' },
      { product_key: 'shilajit', rating: 3, reviewer_name: 'D', review_text: 'theek theek hai overall anubhav', status: 'approved' },
    ]);
    const res = await onRequestGet({ request: getReq('shilajit'), env });
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(data.aggregate).toEqual({ count: 2, average: 4 });
    expect(data.reviews.map((r) => r.reviewer_name)).toEqual(['D', 'A']);
    expect(res.headers.get('Cache-Control')).toContain('s-maxage=300');
  });

  it('clamps limit to 20', async () => {
    const { onRequestGet } = await import('../functions/api/reviews.js');
    const seed = Array.from({ length: 25 }, (_, i) => ({
      product_key: 'pain_oil', rating: 5, reviewer_name: 'U' + i, review_text: 'review number ' + i + ' text', status: 'approved',
    }));
    const { env } = makeEnv(seed);
    const res = await onRequestGet({ request: getReq('pain_oil', 100), env });
    const data = await res.json();
    expect(data.reviews.length).toBe(20);
    expect(data.aggregate.count).toBe(25);
  });

  it('unknown product or missing DB returns empty ok payload (never breaks the page)', async () => {
    const { onRequestGet } = await import('../functions/api/reviews.js');
    const { env } = makeEnv([]);
    const bad = await (await onRequestGet({ request: getReq('hair_oil'), env })).json();
    expect(bad).toMatchObject({ ok: true, reviews: [], aggregate: { count: 0, average: null } });
    const missing = await (await onRequestGet({ request: getReq('shilajit'), env: {} })).json();
    expect(missing.reviews).toEqual([]);
  });
});

describe('POST /api/reviews', () => {
  it('stores a valid review as pending and returns 201', async () => {
    const { onRequestPost } = await import('../functions/api/reviews.js');
    const { env, store } = makeEnv([]);
    const res = await onRequestPost({ request: postReq(validBody), env });
    const data = await res.json();
    expect(res.status).toBe(201);
    expect(data.ok).toBe(true);
    expect(store.length).toBe(1);
    expect(store[0]).toMatchObject({ product_key: 'shilajit', rating: 5, reviewer_name: 'Priya Sharma', city: 'Jaipur', status: 'pending' });
  });

  it('rejects invalid rating, short name and short text without storing', async () => {
    const { onRequestPost } = await import('../functions/api/reviews.js');
    const { env, store } = makeEnv([]);
    for (const bad of [
      { ...validBody, rating: 0 },
      { ...validBody, rating: 6 },
      { ...validBody, reviewer_name: 'A' },
      { ...validBody, review_text: 'short' },
      { ...validBody, product_key: 'hair_oil' },
    ]) {
      const res = await onRequestPost({ request: postReq(bad), env });
      expect(res.status).toBe(400);
    }
    expect(store.length).toBe(0);
  });

  it('honeypot filled -> fake success, nothing stored', async () => {
    const { onRequestPost } = await import('../functions/api/reviews.js');
    const { env, store } = makeEnv([]);
    const res = await onRequestPost({ request: postReq({ ...validBody, website: 'http://spam.example' }), env });
    expect(res.status).toBe(201);
    expect(store.length).toBe(0);
  });

  it('throttles after 5 submissions per IP per hour', async () => {
    const { onRequestPost } = await import('../functions/api/reviews.js');
    const { env, store } = makeEnv([]);
    for (let i = 0; i < 5; i++) {
      const res = await onRequestPost({ request: postReq(validBody, '198.51.100.9'), env });
      expect(res.status).toBe(201);
    }
    const sixth = await onRequestPost({ request: postReq(validBody, '198.51.100.9'), env });
    expect(sixth.status).toBe(429);
    expect(store.length).toBe(5);
  });

  it('invalid JSON body -> 400', async () => {
    const { onRequestPost } = await import('../functions/api/reviews.js');
    const { env, store } = makeEnv([]);
    const res = await onRequestPost({ request: postReq('not-json{'), env });
    expect(res.status).toBe(400);
    expect(store.length).toBe(0);
  });
});
