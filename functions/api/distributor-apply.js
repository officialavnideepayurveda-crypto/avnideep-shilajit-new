// ============================================================
// AVNIDEEP DISTRIBUTOR APPLICATIONS API - Cloudflare Function
// Endpoint: POST /api/distributor-apply
// Called by /distributor (distributor.html) form.
// Stores the enquiry in D1 so it shows up in the admin panel
// (admin.avnideepayurveda.in -> Distributors).
// ============================================================

// Perf: table bootstrap runs once per isolate, not on every submit
let schemaBootstrapped = false;

import { corsHeaders as originCors } from "./_lib/cors.js";

const corsHeaders = (request, env) => ({
  ...originCors(request, env, "POST, OPTIONS"),
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store, no-cache, must-revalidate",
});

const MAX_PER_HOUR = 5;
const TEXT_LIMITS = {
  name: 100,
  email: 120,
  business_name: 150,
  business_type: 60,
  city: 80,
  state: 80,
  gst: 20,
  experience: 200,
  monthly_purchase: 80,
  message: 1000,
};

function clean(value, max) {
  return String(value == null ? "" : value)
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

async function bootstrapSchema(env) {
  if (schemaBootstrapped) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS distributor_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT DEFAULT '',
      business_name TEXT DEFAULT '',
      business_type TEXT DEFAULT '',
      city TEXT DEFAULT '',
      state TEXT DEFAULT '',
      gst TEXT DEFAULT '',
      experience TEXT DEFAULT '',
      monthly_purchase TEXT DEFAULT '',
      message TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'new',
      admin_notes TEXT DEFAULT '',
      source TEXT DEFAULT '',
      ip_address TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT ''
    )`
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_distributor_status ON distributor_applications (status, created_at DESC)"
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_distributor_phone ON distributor_applications (phone)"
  ).run();
  schemaBootstrapped = true;
}

// Simple per-IP throttle so a bot cannot flood the table. KV is optional —
// when the binding is missing the endpoint still works (validation + honeypot).
async function isThrottled(env, ip) {
  if (!env.RATE_LIMIT_KV) return false;
  try {
    const key = `dist_apply_${ip}`;
    const seen = parseInt((await env.RATE_LIMIT_KV.get(key)) || "0", 10);
    if (seen >= MAX_PER_HOUR) return true;
    await env.RATE_LIMIT_KV.put(key, String(seen + 1), { expirationTtl: 3600 });
    return false;
  } catch (e) {
    return false;
  }
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return new Response(
        JSON.stringify({ ok: false, error: "Invalid request body" }),
        { status: 400, headers: corsHeaders(request, env) }
      );
    }

    // Honeypot: real visitors never see or fill this field.
    if (clean(body.company_website, 100)) {
      return new Response(
        JSON.stringify({ ok: false, error: "Could not submit application" }),
        { status: 400, headers: corsHeaders(request, env) }
      );
    }

    const name = clean(body.name, TEXT_LIMITS.name);
    const phone = String(body.phone || "").replace(/[^0-9]/g, "").slice(-10);
    const email = clean(body.email, TEXT_LIMITS.email);
    const businessName = clean(body.business_name, TEXT_LIMITS.business_name);
    const businessType = clean(body.business_type, TEXT_LIMITS.business_type);
    const city = clean(body.city, TEXT_LIMITS.city);
    const state = clean(body.state, TEXT_LIMITS.state);
    const gst = clean(body.gst, TEXT_LIMITS.gst).toUpperCase();
    const experience = clean(body.experience, TEXT_LIMITS.experience);
    const monthlyPurchase = clean(body.monthly_purchase, TEXT_LIMITS.monthly_purchase);
    const message = clean(body.message, TEXT_LIMITS.message);
    const source = clean(body.source, 50) || "distributor-page";

    if (name.length < 2) {
      return new Response(
        JSON.stringify({ ok: false, error: "Please enter your full name" }),
        { status: 400, headers: corsHeaders(request, env) }
      );
    }
    if (!/^[6-9]\d{9}$/.test(phone)) {
      return new Response(
        JSON.stringify({ ok: false, error: "Please enter a valid 10-digit mobile number" }),
        { status: 400, headers: corsHeaders(request, env) }
      );
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return new Response(
        JSON.stringify({ ok: false, error: "Please enter a valid email or leave it blank" }),
        { status: 400, headers: corsHeaders(request, env) }
      );
    }
    if (!city) {
      return new Response(
        JSON.stringify({ ok: false, error: "Please enter your city" }),
        { status: 400, headers: corsHeaders(request, env) }
      );
    }

    if (!env.DB) {
      return new Response(
        JSON.stringify({ ok: false, error: "Application storage unavailable" }),
        { status: 503, headers: corsHeaders(request, env) }
      );
    }

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (await isThrottled(env, ip)) {
      return new Response(
        JSON.stringify({ ok: false, error: "Too many requests. Please try again later." }),
        { status: 429, headers: corsHeaders(request, env) }
      );
    }

    await bootstrapSchema(env);

    // One open application per phone number: if the same person re-applies
    // (or an earlier submit was not followed up yet), refresh that row
    // instead of piling up duplicates in the admin panel.
    const existing = await env.DB.prepare(
      "SELECT id, status FROM distributor_applications WHERE phone = ? ORDER BY id DESC LIMIT 1"
    ).bind(phone).first();

    if (existing && existing.status === "new") {
      // Refresh the open enquiry. Fields the visitor left blank on the second
      // submit keep their earlier values, so a shorter re-submit cannot wipe
      // details the admin already needs.
      const sets = ["name = ?", "city = ?", "state = ?", "created_at = CURRENT_TIMESTAMP"];
      const vals = [name, city, state];
      const optional = [
        ["email", email],
        ["business_name", businessName],
        ["business_type", businessType],
        ["gst", gst],
        ["experience", experience],
        ["monthly_purchase", monthlyPurchase],
        ["message", message],
        ["source", source],
        ["ip_address", ip],
      ];
      for (const [col, val] of optional) {
        if (val) { sets.push(col + " = ?"); vals.push(val); }
      }
      await env.DB.prepare(
        "UPDATE distributor_applications SET " + sets.join(", ") + " WHERE id = ?"
      ).bind(...vals, existing.id).run();
    } else if (existing && existing.status === "rejected") {
      // A rejected applicant may try again later — keep it as a fresh enquiry.
      await env.DB.prepare(
        `INSERT INTO distributor_applications
           (name, phone, email, business_name, business_type, city, state, gst,
            experience, monthly_purchase, message, status, source, ip_address, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, CURRENT_TIMESTAMP)`
      ).bind(
        name, phone, email, businessName, businessType, city, state, gst,
        experience, monthlyPurchase, message, source, ip
      ).run();
    } else if (!existing) {
      await env.DB.prepare(
        `INSERT INTO distributor_applications
           (name, phone, email, business_name, business_type, city, state, gst,
            experience, monthly_purchase, message, status, source, ip_address, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, CURRENT_TIMESTAMP)`
      ).bind(
        name, phone, email, businessName, businessType, city, state, gst,
        experience, monthlyPurchase, message, source, ip
      ).run();
    }
    // existing + already contacted/approved: leave the admin's working row
    // untouched, still answer ok so the visitor is not confused.

    return new Response(
      JSON.stringify({
        ok: true,
        message: "Application received. Our team will contact you within 2 working days.",
      }),
      { status: 200, headers: corsHeaders(request, env) }
    );
  } catch (error) {
    console.error("DISTRIBUTOR_APPLY_ERROR", String(error && error.message ? error.message : error).slice(0, 200));
    return new Response(
      JSON.stringify({ ok: false, error: "Server error. Please try again." }),
      { status: 500, headers: corsHeaders(request, env) }
    );
  }
}

export async function onRequestOptions({ request, env }) {
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(request, env),
      "Access-Control-Max-Age": "86400",
    },
  });
}
