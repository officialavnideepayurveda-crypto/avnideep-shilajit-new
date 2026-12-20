/**
 * Tests for functions/api/social-proof.js — honest order counts only.
 * No personal data (names/phones/cities) ever leaves the server.
 */
import { describe, it, expect } from 'vitest';

function sqldate(d) {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}
function hoursAgo(h) {
  return sqldate(new Date(Date.now() - h * 3600 * 1000));
}

function makeEnv(rows) {
  const DEAD = ['cancelled', 'canceled', 'refunded', 'failed', 'advance_pending'];
  const live = rows.filter((r) => !DEAD.includes(String(r.status || '').toLowerCase()));
  const DB = {
    prepare: (sql) => ({
      first: async () => {
        if (sql.includes('COUNT(*)')) {
          const days = sql.includes("'-24 hours'") ? 1 : 7;
          const cutoff = hoursAgo(days * 24);
          return { c: live.filter((r) => r.created_at >= cutoff).length };
        }
        if (sql.includes('ORDER BY') && sql.includes('LIMIT 1')) {
          const sorted = [...live].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
          return sorted[0] || null;
        }
        return null;
      },
    }),
  };
  return { DB };
}

function getReq() {
  return new Request('https://avnideepayurveda.in/api/social-proof', {
    headers: { Origin: 'https://avnideepayurveda.in' },
  });
}

describe('GET /api/social-proof', () => {
  it('counts last 24h and 7d, excluding cancelled/refunded/failed, and returns latest product', async () => {
    const { onRequestGet } = await import('../functions/api/social-proof.js');
    const env = makeEnv([
      { product: '6Pro Shilajit Capsules (Pack of 2)', status: 'confirmed', created_at: hoursAgo(2) },
      { product: 'Pain Relief Oil 60ml', status: 'confirmed', created_at: hoursAgo(30) },
      { product: 'Herbal Hair Oil', status: 'delivered', created_at: hoursAgo(72) },
      { product: '6Pro Shilajit Capsules', status: 'cancelled', created_at: hoursAgo(1) },
      { product: 'Herbal Balm', status: 'refunded', created_at: hoursAgo(5) },
      { product: '6Pro Shilajit Capsules', status: 'failed', created_at: hoursAgo(3) },
      { product: '6Pro Shilajit Capsules', status: 'advance_pending', created_at: hoursAgo(1) },
    ]);
    const res = await onRequestGet({ request: getReq(), env });
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(data.count_24h).toBe(1);
    expect(data.count_7d).toBe(3);
    expect(data.last.product_short).toBe('6Pro Shilajit');
    expect(data.last.created_at).toBe(hoursAgo(2));
    expect(res.headers.get('Cache-Control')).toContain('s-maxage=120');
  });

  it('maps Hair Oil before generic Oil, and returns empty payload with no DB', async () => {
    const { onRequestGet } = await import('../functions/api/social-proof.js');
    const env = makeEnv([
      { product: 'Avnideep Herbal Hair Oil 100ml', status: 'confirmed', created_at: hoursAgo(50) },
    ]);
    const data = await (await onRequestGet({ request: getReq(), env })).json();
    expect(data.count_24h).toBe(0);
    expect(data.count_7d).toBe(1);
    expect(data.last.product_short).toBe('Hair Oil');

    const none = await (await onRequestGet({ request: getReq(), env: {} })).json();
    expect(none).toEqual({ ok: true, count_24h: 0, count_7d: 0, last: null });
  });

  it('never exposes personal fields even if rows carry them', async () => {
    const { onRequestGet } = await import('../functions/api/social-proof.js');
    const env = makeEnv([
      { product: 'Pain Relief Oil 60ml', status: 'confirmed', created_at: hoursAgo(1), name: 'Secret Name', phone: '9999999999', address: 'Home 1' },
    ]);
    const text = await (await onRequestGet({ request: getReq(), env })).text();
    expect(text).not.toContain('Secret Name');
    expect(text).not.toContain('9999999999');
    expect(text).not.toContain('Home 1');
    const data = JSON.parse(text);
    expect(data.last.product_short).toBe('Warming Massage Oil');
  });
});
