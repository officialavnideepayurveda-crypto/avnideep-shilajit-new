// ============================================================
// AVNIDEEP — Lead quality update endpoint (dashboard -> Meta)
// ------------------------------------------------------------
// Admin dashboard jab kisi order ki quality update karta hai
// (delivered / fake / rto / confirmed ...), ye endpoint:
//   1) order D1 me lead_quality record karta hai
//   2) Meta Conversions API par corresponding stage event bhejta hai
//      (QualifiedLead / ConvertedLead / DisqualifiedLead)
//
// Auth: header `x-lead-quality-key` == env.LEAD_QUALITY_KEY
//       (fallback env.ADMIN_TOKEN, blog admin wali hi pattern).
// Key Cloudflare Pages secret me rakho, dashboard server-side se bhejo
// (browser JS me kabhi mat likho).
//
// POST /api/admin/lead-quality
//   body: { order_id, quality, reason?, lead_id?, sync_status? }
//   quality: confirmed | delivered | fake | fake_number |
//            invalid_number | duplicate | wrong_address |
//            cancelled | rto | returned | refunded | no_response | pending
//   reason (disqualified ke liye): fake_number | invalid_number |
//            duplicate_order | invalid_address | cancelled |
//            rto | rto_refused | returned | refunded | no_response | other
//   sync_status:true dene par orders.status bhi quality ke hisab se
//            update ho jata hai (delivered/cancelled/rto/returned/refunded).
//
//   response: { ok, order_id, quality, reason,
//               meta: { sent, event_name, event_id, fbtrace_id, error } }
//   ok:true ka matlab quality record ho gayi. Meta sachai `meta.sent`
//   me hai — pixel/token missing ho to sent:false + error milega.
//
// GET /api/admin/lead-quality?order_id=...  -> saved quality status
// ============================================================

import {
  ALLOWED_QUALITIES,
  normalizeQuality,
  qualityFromStatus,
  qualityToEvent,
  sendLeadQualityToMeta,
  ensureLeadQualityColumns,
} from '../_lib/lead-quality';

const jsonHeaders = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-lead-quality-key',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: jsonHeaders });
}

function expectedKey(env) {
  return String(env.LEAD_QUALITY_KEY || env.ADMIN_TOKEN || '');
}

function authorized(request, env) {
  const expected = expectedKey(env);
  if (!expected) return 'not_configured';
  const given = String(request.headers.get('x-lead-quality-key') || '');
  return given && given === expected ? 'ok' : 'bad_key';
}

const QUALITY_TO_STATUS = {
  delivered: 'delivered',
  cancelled: 'cancelled',
  rto: 'rto',
  returned: 'returned',
  refunded: 'refunded',
  confirmed: 'confirmed',
};

export async function onRequestPost({ request, env }) {
  const auth = authorized(request, env);
  if (auth === 'not_configured') {
    return json({ ok: false, error: 'LEAD_QUALITY_KEY set nahi hai. Cloudflare Pages secret me LEAD_QUALITY_KEY add karein (META_LEAD_QUALITY_SETUP.md dekho).' }, 503);
  }
  if (auth !== 'ok') return json({ ok: false, error: 'Invalid key' }, 401);
  if (!env?.DB) return json({ ok: false, error: 'Order storage (D1) available nahi hai' }, 503);

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ ok: false, error: 'Invalid request body' }, 400);
  }
  if (!body || typeof body !== 'object') return json({ ok: false, error: 'Invalid request body' }, 400);

  const orderId = String(body.order_id || body.orderId || '').trim();
  const quality = normalizeQuality(body.quality);
  const reason = String(body.reason || '').trim();
  if (!orderId) return json({ ok: false, error: 'order_id required hai' }, 400);
  if (!ALLOWED_QUALITIES.includes(quality)) {
    return json({ ok: false, error: `quality invalid hai. Allowed: ${ALLOWED_QUALITIES.join(', ')}` }, 400);
  }

  try {
    await ensureLeadQualityColumns(env);
    const row = await env.DB.prepare('SELECT * FROM orders WHERE order_id = ?').bind(orderId).first();
    if (!row) return json({ ok: false, error: 'Order not found', order_id: orderId }, 404);

    // pending = sirf record karo, Meta par abhi kuch mat bhejo.
    if (quality === 'pending') {
      await env.DB.prepare(
        'UPDATE orders SET lead_quality = ?, lead_quality_reason = ?, meta_quality_status = ?, updated_at = ? WHERE order_id = ?'
      ).bind('pending', 'pending', 'skipped', new Date().toISOString(), orderId).run();
      return json({
        ok: true, order_id: orderId, quality: 'pending', reason: 'pending',
        meta: { sent: false, skipped: true, error: 'pending_quality' },
      });
    }

    const mapped = qualityToEvent(quality, reason);
    if (!mapped) return json({ ok: false, error: 'quality mapping nahi mili' }, 400);

    if (body.sync_status === true && QUALITY_TO_STATUS[mapped.quality]) {
      await env.DB.prepare(
        'UPDATE orders SET status = ?, updated_at = ? WHERE order_id = ?'
      ).bind(QUALITY_TO_STATUS[mapped.quality], new Date().toISOString(), orderId).run();
      row.status = QUALITY_TO_STATUS[mapped.quality];
    }

    const meta = await sendLeadQualityToMeta(row, {
      quality: mapped.quality,
      reason: mapped.reason,
      env,
      leadId: body.lead_id || body.leadId || '',
    });

    return json({
      ok: true,
      order_id: orderId,
      quality: mapped.quality,
      reason: mapped.reason,
      meta: {
        sent: meta.ok === true,
        already_sent: meta.alreadySent === true,
        event_name: meta.eventName || mapped.eventName,
        event_id: meta.eventId || `${orderId}_${mapped.suffix}`,
        fbtrace_id: meta.fbtrace_id || '',
        error: meta.error || '',
      },
    });
  } catch (e) {
    console.error('LEAD_QUALITY_ENDPOINT_FAILED', String(e.message || e).slice(0, 200));
    return json({ ok: false, error: 'Quality update failed. Dobara try karein.' }, 500);
  }
}

export async function onRequestGet({ request, env }) {
  const auth = authorized(request, env);
  if (auth === 'not_configured') return json({ ok: false, error: 'LEAD_QUALITY_KEY set nahi hai' }, 503);
  if (auth !== 'ok') return json({ ok: false, error: 'Invalid key' }, 401);
  if (!env?.DB) return json({ ok: false, error: 'Order storage (D1) available nahi hai' }, 503);

  const orderId = String(new URL(request.url).searchParams.get('order_id') || '').trim();
  if (!orderId) return json({ ok: false, error: 'order_id required hai' }, 400);
  try {
    await ensureLeadQualityColumns(env);
    const row = await env.DB.prepare(
      'SELECT order_id, status, payment_method, amount, product, lead_quality, lead_quality_reason, meta_quality_event, meta_quality_event_id, meta_quality_status, meta_quality_sent_at FROM orders WHERE order_id = ?'
    ).bind(orderId).first();
    if (!row) return json({ ok: false, error: 'Order not found', order_id: orderId }, 404);
    return json({
      ok: true,
      order_id: row.order_id,
      status: row.status,
      quality_from_status: qualityFromStatus(row.status),
      lead_quality: row.lead_quality || '',
      lead_quality_reason: row.lead_quality_reason || '',
      meta_quality_event: row.meta_quality_event || '',
      meta_quality_event_id: row.meta_quality_event_id || '',
      meta_quality_status: row.meta_quality_status || '',
      meta_quality_sent_at: row.meta_quality_sent_at || '',
    });
  } catch (e) {
    return json({ ok: false, error: 'Quality status load failed' }, 500);
  }
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: jsonHeaders });
}
