// ============================================================
// AVNIDEEP — Lead quality feedback loop (dashboard -> Meta)
// ------------------------------------------------------------
// Jab admin dashboard me kisi order ki quality update karta hai
// (number sahi / delivered / fake / RTO / cancelled ...), ye lib
// Meta Conversions API par CRM-style stage event bhejti hai:
//
//   confirmed / qualified ..... QualifiedLead   (number sahi hai)
//   delivered / converted ..... ConvertedLead   (order deliver hua)
//   fake / rto / cancelled .... DisqualifiedLead (negative signal)
//
// Meta docs ke hisab se (CRM integration):
//   - action_source = "system_generated"
//   - custom_data me lead_event_source + event_source:"crm" zaroori hai
//   - har stage ka alag deterministic event_id hota hai, taaki retry
//     par Meta duplicate na gine (idempotent).
//   - event_time hamesha "abhi" (send ke time) hota hai, isliye
//     7-day backfill limit kabhi issue nahi banti.
//
// Ye Purchase event ko replace NAHI karta — Purchase order placement
// (prepaid) / confirmed COD par pehle se hi browser+server se jata hai.
// Qualified/Converted/Disqualified alag stages hain jinse Meta ko
// "kitni leads fake, kitni sahi" ka pattern seekhne ko milta hai, aur
// admin Events Manager me in stages par audiences (exclude fake
// numbers, lookalike delivered buyers) bana sakta hai.
// ============================================================

import { sendCAPIEvent, buildUserData, buildCustomData } from '../_capi.js';

export const LEAD_QUALITY_SOURCE = 'Avnideep CRM';

// Dashboard se aane wali quality values -> Meta stage mapping.
// `suffix` event_id ka part hai: "<order_id>_<suffix>".
const QUALITY_MAP = {
  confirmed:     { eventName: 'QualifiedLead',    suffix: 'qualified',    leadScore: 0.8, lifecycle: 'Marketing Qualified Lead' },
  qualified:     { eventName: 'QualifiedLead',    suffix: 'qualified',    leadScore: 0.8, lifecycle: 'Marketing Qualified Lead' },
  valid:         { eventName: 'QualifiedLead',    suffix: 'qualified',    leadScore: 0.8, lifecycle: 'Marketing Qualified Lead' },
  number_valid:  { eventName: 'QualifiedLead',    suffix: 'qualified',    leadScore: 0.8, lifecycle: 'Marketing Qualified Lead' },
  delivered:     { eventName: 'ConvertedLead',    suffix: 'delivered',    leadScore: 1.0, lifecycle: 'Converted' },
  converted:     { eventName: 'ConvertedLead',    suffix: 'delivered',    leadScore: 1.0, lifecycle: 'Converted' },
  fake:          { eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0,   lifecycle: 'Disqualified', defaultReason: 'fake_number' },
  fake_number:   { eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0,   lifecycle: 'Disqualified', defaultReason: 'fake_number' },
  invalid_number:{ eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0,   lifecycle: 'Disqualified', defaultReason: 'invalid_number' },
  wrong_number:  { eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0,   lifecycle: 'Disqualified', defaultReason: 'invalid_number' },
  duplicate:     { eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0,   lifecycle: 'Disqualified', defaultReason: 'duplicate_order' },
  wrong_address: { eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0,   lifecycle: 'Disqualified', defaultReason: 'invalid_address' },
  cancelled:     { eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0,   lifecycle: 'Disqualified', defaultReason: 'cancelled' },
  canceled:      { eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0,   lifecycle: 'Disqualified', defaultReason: 'cancelled' },
  cancelled_by_customer: { eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0, lifecycle: 'Disqualified', defaultReason: 'cancelled' },
  rto:           { eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0,   lifecycle: 'Disqualified', defaultReason: 'rto' },
  returned:      { eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0,   lifecycle: 'Disqualified', defaultReason: 'returned' },
  refunded:      { eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0,   lifecycle: 'Disqualified', defaultReason: 'refunded' },
  no_response:   { eventName: 'DisqualifiedLead', suffix: 'disqualified', leadScore: 0,   lifecycle: 'Disqualified', defaultReason: 'no_response' },
};

// Dashboard ko allowed values ki list (validation + docs ke liye).
export const ALLOWED_QUALITIES = [...Object.keys(QUALITY_MAP), 'pending'];

// orders.status vocabulary (track-order.js) -> lead quality.
const STATUS_TO_QUALITY = {
  confirmed: 'confirmed',
  delivered: 'delivered',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  cancelled_by_customer: 'cancelled',
  rto: 'rto',
  returned: 'returned',
  refunded: 'refunded',
};

export function normalizeQuality(quality) {
  return String(quality || '').trim().toLowerCase();
}

export function qualityFromStatus(status) {
  return STATUS_TO_QUALITY[String(status || '').trim().toLowerCase()] || null;
}

export function qualityToEvent(quality, reason) {
  const q = normalizeQuality(quality);
  const mapped = QUALITY_MAP[q];
  if (!mapped) return null;
  const cleanReason = String(reason || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40);
  return {
    quality: q,
    eventName: mapped.eventName,
    suffix: mapped.suffix,
    leadScore: mapped.leadScore,
    lifecycle: mapped.lifecycle,
    reason: mapped.eventName === 'DisqualifiedLead' ? (cleanReason || mapped.defaultReason || 'other') : cleanReason,
  };
}

// ------------------------------------------------------------
// D1 columns (runtime ensure — migration 0013 ke bina bhi chale,
// purani rows par duplicate-column errors safely ignore hote hain)
// ------------------------------------------------------------
const QUALITY_COLUMNS = [
  'lead_quality TEXT DEFAULT \'\'',
  'lead_quality_reason TEXT DEFAULT \'\'',
  'meta_quality_event TEXT DEFAULT \'\'',
  'meta_quality_event_id TEXT DEFAULT \'\'',
  'meta_quality_sent_at TEXT DEFAULT \'\'',
  'meta_quality_status TEXT DEFAULT \'\'',
];

let columnsEnsured = false;
export async function ensureLeadQualityColumns(env) {
  if (!env?.DB || columnsEnsured) return columnsEnsured;
  for (const colDef of QUALITY_COLUMNS) {
    try {
      await env.DB.prepare(`ALTER TABLE orders ADD COLUMN ${colDef}`).run();
    } catch (e) {
      const msg = String(e.message || e);
      if (!/duplicate column|already exists/i.test(msg)) {
        console.warn('LEAD_QUALITY_ALTER_FAILED', msg.slice(0, 120));
      }
    }
  }
  columnsEnsured = true;
  return true;
}

async function updateQualityRecord(env, orderId, fields) {
  if (!env?.DB || !orderId) return false;
  try {
    await ensureLeadQualityColumns(env);
    const cols = Object.keys(fields);
    if (!cols.length) return false;
    const sets = cols.map((c) => `${c} = ?`).join(', ');
    const res = await env.DB.prepare(
      `UPDATE orders SET ${sets} WHERE order_id = ?`
    ).bind(...cols.map((c) => fields[c]), orderId).run();
    return !res || res.success !== false;
  } catch (e) {
    console.warn('LEAD_QUALITY_RECORD_FAILED', String(e.message || e).slice(0, 150));
    return false;
  }
}

// ------------------------------------------------------------
// Main: ek order ki quality Meta ko bhejo (idempotent)
// ------------------------------------------------------------
export async function sendLeadQualityToMeta(orderRow, { quality, reason = '', env, leadId = '' } = {}) {
  const mapped = qualityToEvent(quality, reason);
  if (!mapped) {
    return { ok: false, skipped: true, error: 'pending_or_unknown_quality', quality: normalizeQuality(quality) };
  }
  const orderId = String(orderRow?.order_id || orderRow?.orderId || '').trim();
  if (!orderId) {
    return { ok: false, skipped: true, error: 'no_order_id', eventName: mapped.eventName };
  }
  const eventId = `${orderId}_${mapped.suffix}`;

  // Idempotency: ye stage pehle hi Meta ko ja chuka hai to dobara mat bhejo.
  if (env?.DB) {
    try {
      await ensureLeadQualityColumns(env);
      const prev = await env.DB.prepare(
        'SELECT meta_quality_event_id, meta_quality_status FROM orders WHERE order_id = ?'
      ).bind(orderId).first();
      if (prev && String(prev.meta_quality_event_id || '') === eventId && String(prev.meta_quality_status || '') === 'sent') {
        return { ok: true, alreadySent: true, eventName: mapped.eventName, eventId, quality: mapped.quality };
      }
    } catch (e) { /* check fail ho to bhej kar dekho — Meta event_id se dedup karega */ }
  }

  // Meta credentials nahi hain to jhootha "sent" mat likho — dashboard ko
  // saaf batao taaki pixel/token fix hone par dobara bheja ja sake.
  if (!env?.META_ACCESS_TOKEN || !env?.META_PIXEL_ID) {
    await updateQualityRecord(env, orderId, {
      lead_quality: mapped.quality,
      lead_quality_reason: mapped.reason,
      meta_quality_event: mapped.eventName,
      meta_quality_event_id: eventId,
      meta_quality_status: 'failed',
    });
    return { ok: false, skipped: true, error: 'meta_credentials_missing', eventName: mapped.eventName, eventId };
  }

  try {
    const userData = await buildUserData({
      name: orderRow.name,
      phone: orderRow.phone,
      email: orderRow.email,
      fbp: orderRow.fbp,
      fbc: orderRow.fbc,
      ip: orderRow.ip_address && orderRow.ip_address !== 'unknown' ? orderRow.ip_address : '',
      ua: orderRow.user_agent || '',
      orderId,
      leadId,
    });

    const customData = buildCustomData({
      value: Number(orderRow.amount) || 0,
      currency: 'INR',
      orderId,
      contentName: orderRow.product || undefined,
      status: mapped.lifecycle,
      leadEventSource: LEAD_QUALITY_SOURCE,
      eventSource: 'crm',
      lifecycleStageName: mapped.lifecycle,
      leadScore: mapped.leadScore,
      disqualifyingReason: mapped.eventName === 'DisqualifiedLead' ? mapped.reason : undefined,
      disqualifyingGroup: mapped.eventName === 'DisqualifiedLead' ? 'inside_sales' : undefined,
      qualifyingGroup: mapped.eventName === 'QualifiedLead' ? 'inside_sales' : undefined,
    });

    const result = await sendCAPIEvent({
      env,
      eventName: mapped.eventName,
      eventId,
      userData,
      customData,
      eventSourceUrl: orderRow.page_url || 'https://avnideepayurveda.in/',
      actionSource: 'system_generated',
      timeout: 5000,
      retries: 1,
    });

    if (result && result.ok && Number(result.events_received) > 0) {
      await updateQualityRecord(env, orderId, {
        lead_quality: mapped.quality,
        lead_quality_reason: mapped.reason,
        meta_quality_event: mapped.eventName,
        meta_quality_event_id: eventId,
        meta_quality_status: 'sent',
        meta_quality_sent_at: new Date().toISOString(),
      });
      console.log('LEAD_QUALITY_SENT', { order_id: orderId, event: mapped.eventName, event_id: eventId });
      return { ok: true, eventName: mapped.eventName, eventId, fbtrace_id: result.fbtrace_id || '', quality: mapped.quality };
    }

    await updateQualityRecord(env, orderId, {
      lead_quality: mapped.quality,
      lead_quality_reason: mapped.reason,
      meta_quality_event: mapped.eventName,
      meta_quality_event_id: eventId,
      meta_quality_status: 'failed',
    });
    return { ok: false, error: (result && result.error) || 'meta_not_accepted', eventName: mapped.eventName, eventId };
  } catch (e) {
    await updateQualityRecord(env, orderId, {
      lead_quality: mapped.quality,
      lead_quality_reason: mapped.reason,
      meta_quality_event: mapped.eventName,
      meta_quality_event_id: eventId,
      meta_quality_status: 'failed',
    });
    return { ok: false, error: String(e.message || e).slice(0, 200), eventName: mapped.eventName, eventId };
  }
}
