/**
 * Tests for WhatsApp OTP checkout verification:
 *  - _lib/whatsapp-otp helper (CRM verify-token call)
 *  - /api/otp-send proxy
 *  - /api/order mandatory OTP gate (when OTP_SHARED_SECRET is set)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../functions/api/_capi.js', () => ({
  sendCAPIEvent: vi.fn(async () => ({ events_received: 1 })),
  buildUserData: vi.fn(async () => ({ ph: 'hashed' })),
  buildCustomData: vi.fn(() => ({})),
}));

function mockFetchJson(status, data) {
  return vi.fn(async (url, init) => ({
    ok: status >= 200 && status < 300,
    status,
    url: String(url),
    init,
    json: async () => data,
  }));
}

function createMockD1() {
  const store = new Map();
  return {
    _store: store,
    prepare: vi.fn((sql) => {
      const stmt = {
        bind: vi.fn((...args) => ({
          run: vi.fn(async () => {
            if (sql.trim().startsWith('INSERT')) {
              if (store.has(args[0])) throw new Error('UNIQUE constraint failed');
              store.set(args[0], { order_id: args[0], phone: args[2], amount: args[6] });
            }
            return { success: true };
          }),
          all: vi.fn(async () => ({ results: [] })),
          first: vi.fn(async () => null),
        })),
        all: vi.fn(async () => ({ results: [] })),
        first: vi.fn(async () => null),
        run: vi.fn(async () => ({ success: true })),
      };
      return stmt;
    }),
  };
}

function orderRequest(body) {
  return new Request('https://avnideepayurveda.in/api/order', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '203.0.113.42',
      Origin: 'https://avnideepayurveda.in',
    },
    body: JSON.stringify(body),
  });
}

const baseOrder = {
  orderId: 'AVN-otp-gate-test-1',
  name: 'Rahul Sharma',
  phone: '9876543210',
  paymentMethod: 'cod',
  amount: 1250,
  product: 'Avnideep 6Pro Vitality Shilajit Capsules',
};

describe('whatsapp-otp helper', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('normalizeIndianMobile accepts +91 / 0 prefixes, rejects junk', async () => {
    const { normalizeIndianMobile } = await import('../functions/api/_lib/whatsapp-otp.js');
    expect(normalizeIndianMobile('+91 98765 43210')).toBe('9876543210');
    expect(normalizeIndianMobile('09876543210')).toBe('9876543210');
    expect(normalizeIndianMobile('12345')).toBeNull();
    expect(normalizeIndianMobile('5876543210')).toBeNull();
  });

  it('verifyOtpToken reports configured:false without a secret (no fetch)', async () => {
    const fetchMock = mockFetchJson(200, { valid: true });
    vi.stubGlobal('fetch', fetchMock);
    const { verifyOtpToken } = await import('../functions/api/_lib/whatsapp-otp.js');
    const res = await verifyOtpToken({}, 'a'.repeat(64), '9876543210');
    expect(res.ok).toBe(false);
    expect(res.configured).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('verifyOtpToken sends secret header + E.164 phone and accepts a valid token', async () => {
    const fetchMock = mockFetchJson(200, { valid: true, phone: '+919876543210' });
    vi.stubGlobal('fetch', fetchMock);
    const { verifyOtpToken } = await import('../functions/api/_lib/whatsapp-otp.js');
    const res = await verifyOtpToken(
      { OTP_SHARED_SECRET: 's3cr3t-value', WACRM_BASE_URL: 'https://crm.example.com/' },
      'a'.repeat(64),
      '9876543210',
    );
    expect(res.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://crm.example.com/api/v1/otp/verify-token');
    expect(init.headers['x-otp-shared-secret']).toBe('s3cr3t-value');
    expect(JSON.parse(init.body)).toEqual({ token: 'a'.repeat(64), phone: '+919876543210' });
  });

  it('verifyOtpToken rejects when the CRM says invalid', async () => {
    vi.stubGlobal('fetch', mockFetchJson(401, { valid: false, error: 'expired' }));
    const { verifyOtpToken } = await import('../functions/api/_lib/whatsapp-otp.js');
    const res = await verifyOtpToken({ OTP_SHARED_SECRET: 'x' }, 'b'.repeat(64), '9876543210');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('expired');
  });
});

describe('/api/otp-send proxy', () => {
  afterEach(() => vi.unstubAllGlobals());

  function sendRequest(phone) {
    return new Request('https://avnideepayurveda.in/api/otp-send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://avnideepayurveda.in' },
      body: JSON.stringify({ phone }),
    });
  }

  it('validates the phone before calling the CRM', async () => {
    const fetchMock = mockFetchJson(200, {});
    vi.stubGlobal('fetch', fetchMock);
    const { onRequestPost } = await import('../functions/api/otp-send.js');
    const res = await onRequestPost({ request: sendRequest('123'), env: { OTP_SHARED_SECRET: 's' } });
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when the shared secret is not configured', async () => {
    const { onRequestPost } = await import('../functions/api/otp-send.js');
    const res = await onRequestPost({ request: sendRequest('9876543210'), env: {} });
    expect(res.status).toBe(503);
  });

  it('proxies a valid request and returns verification_id', async () => {
    const fetchMock = mockFetchJson(200, { success: true, verification_id: 'vid-1', resend_available_in: 60 });
    vi.stubGlobal('fetch', fetchMock);
    const { onRequestPost } = await import('../functions/api/otp-send.js');
    const res = await onRequestPost({
      request: sendRequest('+91 9876543210'),
      env: { OTP_SHARED_SECRET: 's3cr3t-value', ALLOWED_ORIGIN: 'https://avnideepayurveda.in' },
    });
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(data.verification_id).toBe('vid-1');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/api/v1/otp/send');
    expect(init.headers['x-otp-shared-secret']).toBe('s3cr3t-value');
    expect(JSON.parse(init.body).phone).toBe('+919876543210');
  });
});

describe('/api/order OTP gate', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('rejects the order with 401 otp_required when no token is sent', async () => {
    vi.stubGlobal('fetch', mockFetchJson(200, { valid: true }));
    const { onRequestPost } = await import('../functions/api/order.js');
    const env = { DB: createMockD1(), OTP_SHARED_SECRET: 's3cr3t-value', ALLOWED_ORIGIN: '*' };
    const res = await onRequestPost({ request: orderRequest(baseOrder), env, waitUntil: vi.fn() });
    const data = await res.json();
    expect(res.status).toBe(401);
    expect(data.ok).toBe(false);
    expect(data.code).toBe('otp_required');
  });

  it('rejects the order when the CRM token check fails', async () => {
    vi.stubGlobal('fetch', mockFetchJson(401, { valid: false, error: 'expired token' }));
    const { onRequestPost } = await import('../functions/api/order.js');
    const env = { DB: createMockD1(), OTP_SHARED_SECRET: 's3cr3t-value', ALLOWED_ORIGIN: '*' };
    const res = await onRequestPost({
      request: orderRequest({ ...baseOrder, otp_token: 'a'.repeat(64) }),
      env,
      waitUntil: vi.fn(),
    });
    const data = await res.json();
    expect(res.status).toBe(401);
    expect(data.code).toBe('otp_invalid');
  });

  it('accepts the order when the CRM confirms the token', async () => {
    const fetchMock = vi.fn(async (url) => {
      if (String(url).includes('/otp/verify-token')) {
        return { ok: true, status: 200, json: async () => ({ valid: true, phone: '+919876543210' }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, data: { verified: true } }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    const { onRequestPost } = await import('../functions/api/order.js');
    const db = createMockD1();
    const env = { DB: db, OTP_SHARED_SECRET: 's3cr3t-value', ALLOWED_ORIGIN: '*' };
    const res = await onRequestPost({
      request: orderRequest({ ...baseOrder, orderId: 'AVN-otp-gate-test-ok', otp_token: 'a'.repeat(64) }),
      env,
      waitUntil: vi.fn(),
    });
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(db._store.has('AVN-otp-gate-test-ok')).toBe(true);
  });

  it('does not gate when OTP_SHARED_SECRET is unset (transition mode)', async () => {
    vi.stubGlobal('fetch', mockFetchJson(200, { ok: true, data: { verified: true } }));
    const { onRequestPost } = await import('../functions/api/order.js');
    const env = { DB: createMockD1(), ALLOWED_ORIGIN: '*' };
    const res = await onRequestPost({
      request: orderRequest({ ...baseOrder, orderId: 'AVN-otp-gate-test-off' }),
      env,
      waitUntil: vi.fn(),
    });
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);
  });
});
