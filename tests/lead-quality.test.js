/**
 * Tests for the lead-quality feedback loop:
 *   functions/api/_lib/lead-quality.js (dashboard quality -> Meta stage event)
 *   functions/api/admin/lead-quality.js (protected endpoint)
 *
 * Meta Graph API calls are mocked — no network, no real token needed.
 */

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

const lq = await import('../functions/api/_lib/lead-quality.js');
const endpoint = await import('../functions/api/admin/lead-quality.js');
const capi = await import('../functions/api/_capi.js');

async function sha256(str) {
  const data = new TextEncoder().encode(String(str));
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sampleOrder() {
  return {
    order_id: 'AVN-TEST-001',
    name: 'Rahul Sharma',
    phone: '9876543210',
    email: '',
    amount: 1250,
    product: 'Avnideep 6Pro Vitality Shilajit Capsules',
    payment_method: 'cod',
    status: 'cod_order',
    page_url: 'https://avnideepayurveda.in/shilajit/',
    fbp: 'fb.1.111.222',
    fbc: '',
    ip_address: '203.0.113.9',
    user_agent: 'TestUA/1.0',
    lead_quality: '',
    lead_quality_reason: '',
    meta_quality_event: '',
    meta_quality_event_id: '',
    meta_quality_status: '',
    meta_quality_sent_at: '',
  };
}

// Minimal in-memory D1 stub for the exact SQL shapes lead-quality uses.
function makeFakeDB(initialRow) {
  const state = { row: initialRow ? { ...initialRow } : null };
  return {
    state,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (/FROM orders/i.test(sql)) {
                return state.row && state.row.order_id === args[0] ? { ...state.row } : null;
              }
              return null;
            },
            async run() {
              if (/ALTER TABLE/i.test(sql)) return { success: true };
              const m = sql.match(/UPDATE orders SET (.+?) WHERE/i);
              if (m && state.row) {
                const cols = m[1].split(',').map((s) => s.split('=')[0].trim());
                cols.forEach((c, i) => { state.row[c] = args[i]; });
              }
              return { success: true, meta: { changes: state.row ? 1 : 0 } };
            },
          };
        },
      };
    },
  };
}

let fetchCalls;
function mockGraphFetch(eventsReceived = 1) {
  fetchCalls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    fetchCalls.push({ url: String(url), opts, body: JSON.parse(opts.body) });
    return {
      ok: true,
      status: 200,
      json: async () => ({ events_received: eventsReceived, fbtrace_id: 'trace_123' }),
      headers: { get: () => null },
    };
  }));
}

function metaEnv(db) {
  return { META_ACCESS_TOKEN: 'test-token-xyz', META_PIXEL_ID: '999888777', DB: db };
}

beforeEach(() => {
  mockGraphFetch(1);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('lead-quality mapping', () => {
  it('maps delivered -> ConvertedLead, confirmed -> QualifiedLead, fake/rto -> DisqualifiedLead', () => {
    expect(lq.qualityToEvent('delivered').eventName).toBe('ConvertedLead');
    expect(lq.qualityToEvent('confirmed').eventName).toBe('QualifiedLead');
    expect(lq.qualityToEvent('fake').eventName).toBe('DisqualifiedLead');
    expect(lq.qualityToEvent('fake').reason).toBe('fake_number');
    expect(lq.qualityToEvent('rto').reason).toBe('rto');
    expect(lq.qualityToEvent('duplicate').reason).toBe('duplicate_order');
  });

  it('returns null for pending and unknown qualities', () => {
    expect(lq.qualityToEvent('pending')).toBeNull();
    expect(lq.qualityToEvent('blah')).toBeNull();
    expect(lq.qualityToEvent('')).toBeNull();
  });

  it('maps order statuses to qualities', () => {
    expect(lq.qualityFromStatus('delivered')).toBe('delivered');
    expect(lq.qualityFromStatus('cancelled_by_customer')).toBe('cancelled');
    expect(lq.qualityFromStatus('rto')).toBe('rto');
    expect(lq.qualityFromStatus('cod_order')).toBeNull();
    expect(lq.qualityFromStatus('shipped')).toBeNull();
  });
});

describe('sendLeadQualityToMeta', () => {
  it('delivered: sends ConvertedLead with CRM fields, hashed phone, token NOT in URL', async () => {
    const db = makeFakeDB(sampleOrder());
    const res = await lq.sendLeadQualityToMeta(sampleOrder(), { quality: 'delivered', env: metaEnv(db) });

    expect(res.ok).toBe(true);
    expect(fetchCalls).toHaveLength(1);
    const call = fetchCalls[0];
    expect(call.url).toContain('/999888777/events');
    expect(call.url).not.toContain('test-token-xyz');
    expect(call.opts.headers.Authorization).toBe('Bearer test-token-xyz');

    const ev = call.body.data[0];
    expect(ev.event_name).toBe('ConvertedLead');
    expect(ev.action_source).toBe('system_generated');
    expect(ev.event_id).toBe('AVN-TEST-001_delivered');
    expect(ev.custom_data.lead_event_source).toBe('Avnideep CRM');
    expect(ev.custom_data.event_source).toBe('crm');
    expect(ev.custom_data.lifecycle_stage_name).toBe('Converted');
    expect(ev.custom_data.order_id).toBe('AVN-TEST-001');
    expect(ev.custom_data.value).toBe(1250);
    expect(ev.user_data.ph).toBe(await sha256('919876543210'));
    expect(ev.user_data.ph).not.toContain('9876543210');

    expect(db.state.row.meta_quality_status).toBe('sent');
    expect(db.state.row.meta_quality_event).toBe('ConvertedLead');
    expect(db.state.row.lead_quality).toBe('delivered');
  });

  it('fake number: sends DisqualifiedLead with disqualifying_reason', async () => {
    const db = makeFakeDB(sampleOrder());
    const res = await lq.sendLeadQualityToMeta(sampleOrder(), { quality: 'fake', env: metaEnv(db) });
    expect(res.ok).toBe(true);
    const ev = fetchCalls[0].body.data[0];
    expect(ev.event_name).toBe('DisqualifiedLead');
    expect(ev.event_id).toBe('AVN-TEST-001_disqualified');
    expect(ev.custom_data.disqualifying_reason).toBe('fake_number');
    expect(ev.custom_data.lead_score).toBe(0);
  });

  it('is idempotent: same stage twice sends only once', async () => {
    const db = makeFakeDB(sampleOrder());
    const env = metaEnv(db);
    const first = await lq.sendLeadQualityToMeta(sampleOrder(), { quality: 'confirmed', env });
    const second = await lq.sendLeadQualityToMeta(db.state.row, { quality: 'confirmed', env });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.alreadySent).toBe(true);
    expect(fetchCalls).toHaveLength(1);
  });

  it('stage progression confirmed -> delivered sends two distinct events', async () => {
    const db = makeFakeDB(sampleOrder());
    const env = metaEnv(db);
    await lq.sendLeadQualityToMeta(sampleOrder(), { quality: 'confirmed', env });
    await lq.sendLeadQualityToMeta(db.state.row, { quality: 'delivered', env });
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0].body.data[0].event_name).toBe('QualifiedLead');
    expect(fetchCalls[1].body.data[0].event_name).toBe('ConvertedLead');
  });

  it('missing Meta credentials: skipped honestly, fetch never called, status=failed', async () => {
    const db = makeFakeDB(sampleOrder());
    const res = await lq.sendLeadQualityToMeta(sampleOrder(), { quality: 'delivered', env: { DB: db } });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('meta_credentials_missing');
    expect(fetchCalls).toHaveLength(0);
    expect(db.state.row.meta_quality_status).toBe('failed');
  });

  it('Meta events_received=0 is treated as failure', async () => {
    mockGraphFetch(0);
    const db = makeFakeDB(sampleOrder());
    const res = await lq.sendLeadQualityToMeta(sampleOrder(), { quality: 'delivered', env: metaEnv(db) });
    expect(res.ok).toBe(false);
    expect(db.state.row.meta_quality_status).toBe('failed');
  });

  it('pending quality sends nothing', async () => {
    const db = makeFakeDB(sampleOrder());
    const res = await lq.sendLeadQualityToMeta(sampleOrder(), { quality: 'pending', env: metaEnv(db) });
    expect(res.skipped).toBe(true);
    expect(fetchCalls).toHaveLength(0);
  });
});

describe('buildCustomData CRM fields stay optional', () => {
  it('default website payload is unchanged (no CRM keys)', () => {
    const cd = capi.buildCustomData({ value: 999 });
    expect(Object.keys(cd).sort()).toEqual(['content_name', 'content_type', 'currency', 'value']);
  });

  it('adds CRM keys only when provided', () => {
    const cd = capi.buildCustomData({ value: 0, leadEventSource: 'Avnideep CRM', eventSource: 'crm', lifecycleStageName: 'Converted', leadScore: 1 });
    expect(cd.lead_event_source).toBe('Avnideep CRM');
    expect(cd.event_source).toBe('crm');
    expect(cd.lead_score).toBe(1);
  });
});

function mockRequest({ key = 'secret-key-1', body } = {}) {
  return {
    headers: { get: (n) => (n === 'x-lead-quality-key' ? key : '') },
    json: async () => body,
    url: 'https://avnideepayurveda.in/api/admin/lead-quality',
  };
}

describe('POST /api/admin/lead-quality endpoint', () => {
  it('503 when LEAD_QUALITY_KEY is not configured', async () => {
    const db = makeFakeDB(sampleOrder());
    const res = await endpoint.onRequestPost({
      request: mockRequest({ body: { order_id: 'AVN-TEST-001', quality: 'delivered' } }),
      env: metaEnv(db),
    });
    expect(res.status).toBe(503);
  });

  it('401 on wrong key', async () => {
    const db = makeFakeDB(sampleOrder());
    const res = await endpoint.onRequestPost({
      request: mockRequest({ key: 'wrong', body: { order_id: 'AVN-TEST-001', quality: 'delivered' } }),
      env: { ...metaEnv(db), LEAD_QUALITY_KEY: 'secret-key-1' },
    });
    expect(res.status).toBe(401);
    expect(fetchCalls).toHaveLength(0);
  });

  it('400 on invalid quality, 404 on unknown order', async () => {
    const db = makeFakeDB(sampleOrder());
    const env = { ...metaEnv(db), LEAD_QUALITY_KEY: 'secret-key-1' };
    const bad = await endpoint.onRequestPost({
      request: mockRequest({ body: { order_id: 'AVN-TEST-001', quality: 'nope' } }), env,
    });
    expect(bad.status).toBe(400);
    const missing = await endpoint.onRequestPost({
      request: mockRequest({ body: { order_id: 'AVN-NOPE-999', quality: 'delivered' } }), env,
    });
    expect(missing.status).toBe(404);
  });

  it('delivered happy path records quality and reports meta.sent=true', async () => {
    const db = makeFakeDB(sampleOrder());
    const env = { ...metaEnv(db), LEAD_QUALITY_KEY: 'secret-key-1' };
    const res = await endpoint.onRequestPost({
      request: mockRequest({ body: { order_id: 'AVN-TEST-001', quality: 'delivered' } }), env,
    });
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(data.meta.sent).toBe(true);
    expect(data.meta.event_name).toBe('ConvertedLead');
    expect(db.state.row.lead_quality).toBe('delivered');
  });

  it('meta credentials missing: quality still recorded, meta.sent=false honestly', async () => {
    const db = makeFakeDB(sampleOrder());
    const env = { DB: db, LEAD_QUALITY_KEY: 'secret-key-1' };
    const res = await endpoint.onRequestPost({
      request: mockRequest({ body: { order_id: 'AVN-TEST-001', quality: 'fake', reason: 'fake_number' } }), env,
    });
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(data.meta.sent).toBe(false);
    expect(data.meta.error).toBe('meta_credentials_missing');
    expect(data.meta.event_name).toBe('DisqualifiedLead');
    expect(fetchCalls).toHaveLength(0);
  });

  it('pending records only, sends nothing to Meta', async () => {
    const db = makeFakeDB(sampleOrder());
    const env = { ...metaEnv(db), LEAD_QUALITY_KEY: 'secret-key-1' };
    const res = await endpoint.onRequestPost({
      request: mockRequest({ body: { order_id: 'AVN-TEST-001', quality: 'pending' } }), env,
    });
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.meta.sent).toBe(false);
    expect(fetchCalls).toHaveLength(0);
    expect(db.state.row.lead_quality).toBe('pending');
  });
});
