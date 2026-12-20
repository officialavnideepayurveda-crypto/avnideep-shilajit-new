// ============================================================
// POST /api/otp-send — WhatsApp OTP bhejo (checkout ke liye)
//
// Browser is endpoint ko call karta hai; ye CRM (WACRM) ko
// server-to-server proxy karta hai shared secret ke saath taaki
// secret browser me kabhi expose na ho aur OTP API public
// spam se protected rahe.
//   Request:  { "phone": "9876543210" }
//   Response: { "ok": true, "verification_id": "…", "resend_available_in": 60 }
// ============================================================

import { callWacrmOtp, normalizeIndianMobile } from "./_lib/whatsapp-otp";

const corsHeaders = (request, env) => ({
  "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "https://avnideepayurveda.in",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store, no-cache, must-revalidate",
});

// Fixed-window counter in KV. Fail-open: a KV hiccup must not block a
// genuine customer (the CRM enforces its own per-phone limits too).
async function rateLimitExceeded(env, key, max, ttlSeconds) {
  const kv = env && env.RATE_LIMIT_KV;
  if (!kv) return false;
  try {
    const current = parseInt((await kv.get(key)) || "0", 10) || 0;
    if (current >= max) return true;
    await kv.put(key, String(current + 1), { expirationTtl: ttlSeconds }).catch(() => {});
  } catch (e) { /* fail-open */ }
  return false;
}

export async function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}

export async function onRequestPost({ request, env }) {
  const headers = corsHeaders(request, env);
  const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers });

  try {
    let body = {};
    try { body = await request.json(); } catch (e) { body = {}; }

    const phone = normalizeIndianMobile(body.phone);
    if (!phone) {
      return reply({ ok: false, error: "Sahi 10-digit mobile number daalein." }, 400);
    }

    if (!env || !env.OTP_SHARED_SECRET) {
      return reply({ ok: false, error: "OTP service abhi available nahi hai. Thodi der baad try karein." }, 503);
    }

    const ip = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
    if (await rateLimitExceeded(env, `waotp_phone:${phone}`, 3, 600)) {
      return reply({ ok: false, error: "Is number par OTP limit poori ho gayi hai. 10 minute baad try karein." }, 429);
    }
    if (await rateLimitExceeded(env, `waotp_ip:${ip}`, 10, 600)) {
      return reply({ ok: false, error: "Bahut zyada OTP requests. Thodi der baad try karein." }, 429);
    }

    const upstream = await callWacrmOtp(env, "/api/v1/otp/send", { phone: "+91" + phone });
    if (!upstream.ok) {
      return reply(
        { ok: false, error: upstream.data.error || "OTP bheja nahi ja saka. Dobara try karein." },
        upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502,
      );
    }

    return reply({
      ok: true,
      verification_id: upstream.data.verification_id,
      resend_available_in: upstream.data.resend_available_in || 60,
      expires_in_minutes: upstream.data.expires_in_minutes || 5,
    });
  } catch (e) {
    return reply({ ok: false, error: "OTP bheja nahi ja saka. Dobara try karein." }, 502);
  }
}
