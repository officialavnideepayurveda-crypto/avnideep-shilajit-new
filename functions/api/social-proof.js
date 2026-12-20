// ============================================================
// Real order counts for the honest social-proof popup.
// GET /api/social-proof -> { ok, count_24h, count_7d, last }
// Counts only: no names, phones, addresses or cities ever leave
// the server. Cancelled/refunded/failed orders are excluded.
// Always 200 (empty payload on any DB problem) — display code
// simply hides the popup when there is nothing real to show.
// ============================================================

import { corsHeaders } from './_lib/cors.js';

function shortProduct(p) {
  const s = String(p || '');
  if (/hair/i.test(s)) return 'Hair Oil';
  if (/balm/i.test(s)) return 'Herbal Balm';
  if (/shilajit/i.test(s)) return '6Pro Shilajit';
  if (/oil/i.test(s)) return 'Warming Massage Oil';
  return 'Avnideep product';
}

export async function onRequestGet({ request, env }) {
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'public, max-age=60, s-maxage=120',
    ...corsHeaders(request, env, 'GET, OPTIONS'),
  };
  const empty = { ok: true, count_24h: 0, count_7d: 0, last: null };
  if (!env?.DB) return new Response(JSON.stringify(empty), { headers });

  try {
    // datetime() normalizes mixed stored formats ('YYYY-MM-DD HH:MM:SS'
    // and ISO 'T...Z'), otherwise string comparison miscounts recency.
    // advance_pending is excluded: payment not completed = not an order yet.
    const live = "status NOT IN ('cancelled','canceled','refunded','failed','advance_pending')";
    const [c24, c7, last] = await Promise.all([
      env.DB.prepare(
        `SELECT COUNT(*) AS c FROM orders WHERE ${live} AND datetime(created_at) >= datetime('now','-24 hours')`
      ).first(),
      env.DB.prepare(
        `SELECT COUNT(*) AS c FROM orders WHERE ${live} AND datetime(created_at) >= datetime('now','-7 days')`
      ).first(),
      env.DB.prepare(
        `SELECT product, created_at FROM orders WHERE ${live} ORDER BY datetime(created_at) DESC LIMIT 1`
      ).first(),
    ]);

    return new Response(JSON.stringify({
      ok: true,
      count_24h: c24 ? Number(c24.c || 0) : 0,
      count_7d: c7 ? Number(c7.c || 0) : 0,
      last: last ? { product_short: shortProduct(last.product), created_at: last.created_at } : null,
    }), { headers });
  } catch (err) {
    console.warn('social-proof lookup failed:', String(err && err.message || err).slice(0, 160));
    return new Response(JSON.stringify(empty), { headers });
  }
}
