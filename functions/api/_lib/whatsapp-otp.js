// ============================================================
// WhatsApp OTP helper — talks to the WACRM instance
// (whatsapp.avnideepayurveda.in/api/v1/otp/*) server-to-server.
//
// The browser NEVER calls the CRM directly: the shop's own Pages
// Functions (/api/otp-send, /api/otp-verify) proxy with the shared
// secret, and /api/order re-validates the proof token here before it
// accepts an order. Secrets:
//   OTP_SHARED_SECRET  (wrangler secret — same value as on the CRM)
//   WACRM_BASE_URL     (wrangler var — defaults to the CRM domain)
// ============================================================

export function getWacrmBase(env) {
  const raw = String((env && env.WACRM_BASE_URL) || "https://whatsapp.avnideepayurveda.in");
  return raw.replace(/\/+$/, "");
}

// 10-digit Indian mobile validation shared by the OTP endpoints.
export function normalizeIndianMobile(raw) {
  const phone = String(raw == null ? "" : raw).replace(/[^0-9]/g, "").slice(-10);
  return /^[6-9]\d{9}$/.test(phone) ? phone : null;
}

async function fetchWithTimeout(url, init, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, ms || 8000);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function callWacrmOtp(env, path, bodyObj) {
  const secret = String((env && env.OTP_SHARED_SECRET) || "");
  const headers = { "Content-Type": "application/json" };
  if (secret) headers["x-otp-shared-secret"] = secret;
  const res = await fetchWithTimeout(getWacrmBase(env) + path, {
    method: "POST",
    headers,
    body: JSON.stringify(bodyObj || {}),
  }, 8000);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data: data || {} };
}

/**
 * Validate a customer OTP proof token against the CRM.
 * Returns { ok:true, phone } only when the CRM confirms the token is
 * genuine, unexpired and bound to this phone number.
 * When OTP_SHARED_SECRET is not configured the gate is considered
 * disabled ({ ok:false, configured:false }) and callers must decide.
 */
export async function verifyOtpToken(env, token, phone10) {
  if (!env || !env.OTP_SHARED_SECRET) return { ok: false, configured: false };
  const cleanToken = String(token || "").trim();
  if (!cleanToken) return { ok: false, configured: true, error: "WhatsApp OTP verify karein, phir order place karein." };
  try {
    const { ok, data } = await callWacrmOtp(env, "/api/v1/otp/verify-token", {
      token: cleanToken,
      phone: "+91" + phone10,
    });
    if (ok && data && data.valid === true) return { ok: true, configured: true, phone: data.phone || "+91" + phone10 };
    return {
      ok: false,
      configured: true,
      error: (data && data.error) || "WhatsApp OTP verification valid nahi hai. Dobara OTP verify karein.",
    };
  } catch (e) {
    return { ok: false, configured: true, error: "WhatsApp OTP verify nahi ho saka. Dobara try karein." };
  }
}
