// ============================================================
// POST /api/otp-verify — customer ne jo OTP dala wo check karo
//
// Browser is endpoint ko call karta hai; ye CRM (WACRM) ko
// server-to-server proxy karta hai. Success par proof token milta
// hai jo browser order ke saath bhejta hai — /api/order use dobara
// CRM se validate karta hai (token client-side proof nahi hai).
//   Request:  { "verification_id": "…", "otp": "123456" }
//   Success:  { "ok": true, "token": "…", "phone": "+91…", "expires_in": 900 }
// ============================================================

import { callWacrmOtp } from "./_lib/whatsapp-otp";

const corsHeaders = (request, env) => ({
  "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "https://avnideepayurveda.in",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store, no-cache, must-revalidate",
});

export async function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}

export async function onRequestPost({ request, env }) {
  const headers = corsHeaders(request, env);
  const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers });

  try {
    let body = {};
    try { body = await request.json(); } catch (e) { body = {}; }

    const verificationId = String(body.verification_id || "").trim().slice(0, 100);
    const otp = String(body.otp || "").replace(/[^0-9]/g, "");
    if (!verificationId || !/^\d{6}$/.test(otp)) {
      return reply({ ok: false, error: "6-digit OTP daalein." }, 400);
    }

    if (!env || !env.OTP_SHARED_SECRET) {
      return reply({ ok: false, error: "OTP service abhi available nahi hai. Thodi der baad try karein." }, 503);
    }

    const upstream = await callWacrmOtp(env, "/api/v1/otp/verify", {
      verification_id: verificationId,
      otp,
    });
    if (!upstream.ok) {
      const out = { ok: false, error: upstream.data.error || "Galat OTP hai. Dobara try karein." };
      if (typeof upstream.data.attempts_remaining === "number") out.attempts_remaining = upstream.data.attempts_remaining;
      if (upstream.data.maxed_out) out.maxed_out = true;
      return reply(out, upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502);
    }

    return reply({
      ok: true,
      token: upstream.data.token,
      phone: upstream.data.phone,
      expires_in: upstream.data.expires_in,
    });
  } catch (e) {
    return reply({ ok: false, error: "OTP verify nahi ho saka. Dobara try karein." }, 502);
  }
}
