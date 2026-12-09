// Tests for the abandoned-checkout capture endpoint.
// Runs the real handler against a real in-memory SQLite database through a
// D1-shaped adapter (same approach as tests/api-hardening.test.js).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { onRequestPost } from '../functions/api/cart-abandon.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const db = new DatabaseSync(':memory:');

beforeAll(() => {
  db.exec(readFileSync(resolve(ROOT, 'migrations/0001_bootstrap_tables.sql'), 'utf8'));
  db.exec(readFileSync(resolve(ROOT, 'migrations/0011_abandoned_carts.sql'), 'utf8'));
});

function makeD1() {
  return {
    prepare(sql) {
      const state = { params: [] };
      const api = {
        bind(...p) { state.params = p; return api; },
        first() {
          const row = db.prepare(sql).get(...state.params);
          return row === undefined ? null : row;
        },
        all() { return { results: db.prepare(sql).all(...state.params) }; },
        run() {
          const r = db.prepare(sql).run(...state.params);
          return { success: true, meta: { changes: Number(r.changes || 0), last_row_id: Number(r.lastInsertRowid || 0) } };
        },
      };
      return api;
    },
  };
}

const env = { DB: makeD1(), ALLOWED_ORIGIN: 'https://avnideepayurveda.in' };
const waitUntil = () => {};
function req(body) {
  return { headers: new Headers({ 'Content-Type': 'application/json' }), json: async () => body };
}

beforeEach(() => {
  db.exec('DELETE FROM abandoned_carts');
  db.exec('DELETE FROM orders');
});

describe('POST /api/cart-abandon', () => {
  it('stores a valid abandoned checkout', async () => {
    const res = await onRequestPost({
      request: req({ name: 'Ravi Test', phone: '9876543210', product: 'Avnideep Pain Oil (60ml)', amount: 299, cartLines: 'Pain Oil x1' }),
      env, waitUntil,
    });
    const j = await res.json();
    expect(res.status).toBe(200);
    expect(j.ok).toBe(true);
    const row = db.prepare('SELECT phone, name, status FROM abandoned_carts WHERE phone = ?').get('9876543210');
    expect(row.phone).toBe('9876543210');
    expect(row.name).toBe('Ravi Test');
  });

  it('dedups repeated pings for the same phone', async () => {
    const body = { name: 'Ravi Test', phone: '9876543211', product: 'Balm', amount: 279 };
    await onRequestPost({ request: req(body), env, waitUntil });
    await onRequestPost({ request: req(body), env, waitUntil });
    const c = db.prepare('SELECT COUNT(*) AS n FROM abandoned_carts WHERE phone = ?').get('9876543211');
    expect(c.n).toBe(1);
  });

  it('rejects an invalid phone number', async () => {
    const res = await onRequestPost({ request: req({ name: 'X', phone: '12345' }), env, waitUntil });
    expect(res.status).toBe(400);
  });

  it('skips numbers that already have a paid order', async () => {
    db.prepare(
      `INSERT INTO orders (order_id, name, phone, payment_method, status, razorpay_payment_id)
       VALUES ('ORD-1','Paid','9876543212','prepaid','payment_captured','pay_abc123')`
    ).run();
    const res = await onRequestPost({ request: req({ name: 'Paid', phone: '9876543212' }), env, waitUntil });
    const j = await res.json();
    expect(j.ok).toBe(true);
    expect(j.recovered).toBe(true);
    const c = db.prepare('SELECT COUNT(*) AS n FROM abandoned_carts WHERE phone = ?').get('9876543212');
    expect(c.n).toBe(0);
  });
});
