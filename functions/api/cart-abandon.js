// ============================================================
// AVNIDEEP ABANDONED-CART API - Cloudflare Pages Function
// Endpoint: POST /api/cart-abandon
//
// Called (fire-and-forget beacon) when a visitor has typed a valid name +
// mobile number in the checkout popup but has NOT completed an order. Stores
// the partial checkout in D1 and alerts the owner on Telegram with a one-tap
// WhatsApp link so they can follow up manually.
//
// No WhatsApp Business API is involved: the owner taps the wa.me link in the
// Telegram alert. If TELEGRAM_* secrets are not configured the lead is still
// saved; only the alert is skipped.
// ============================================================

// Perf: bootstrap the table once per isolate, not on every ping.
let abandonedSchemaReady = false;

const TABLE_SQL = `CREATE TABLE IF NOT EXISTS abandoned_carts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  name TEXT DEFAULT '',
  product TEXT DEFAULT '',
  pack TEXT DEFAULT '',
  amount REAL DEFAULT 0,
  cart_json TEXT DEFAULT '',
  page_url TEXT DEFAULT '',
  method TEXT DEFAULT '',
  utm_source TEXT DEFAULT '',
  utm_medium TEXT DEFAULT '',
  utm_campaign TEXT DEFAULT '',
  visitor_id TEXT DEFAULT '',
  status TEXT DEFAULT 'open',
  notified_at TEXT DEFAULT '',
  ip_address TEXT DEFAULT '',
  user_agent TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT ''
)`;

const corsHeaders = (request, env) => ({
  "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "https://avnideepayurveda.in",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store, no-cache, must-revalidate",
});

function clean(v, max) {
  return String(v == null ? "" : v).trim().slice(0, max);
}

function money(v) {
  const n = Number(String(v == null ? "" : v).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function istNow() {
  try {
    return new Date().toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit", hour12: true,
    });
  } catch (e) {
    return "";
  }
}

async function sendTelegram(lead, env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    return { skipped: true, reason: "telegram_credentials_missing" };
  }
  const wa = "https://wa.me/91" + lead.phone +
    "?text=" + encodeURIComponent(
      "Hi " + (lead.name && lead.name !== "Unknown" ? lead.name : "") +
      ", aapne Avnideep par " + (lead.product || "order") +
      " checkout me rakha tha. Kya main order complete karne me help karun? " +
      "Prepaid par 20% off hai."
    );

  const lines = [
    "ABANDONED CART - Avnideep",
    "--------------------------------",
    "Name: " + (lead.name || "Unknown"),
    "Phone: " + lead.phone,
    lead.product ? "Product: " + lead.product : "",
    lead.pack ? "Pack: " + lead.pack : "",
    lead.amount ? "Amount: Rs " + Math.round(lead.amount).toLocaleString("en-IN") : "",
    lead.method ? "Payment pref: " + lead.method : "",
    lead.cartLines ? "Cart: " + lead.cartLines : "",
    lead.pageUrl ? "Page: " + lead.pageUrl : "",
    lead.utmSource ? "Source: " + lead.utmSource + (lead.utmMedium ? " / " + lead.utmMedium : "") : "",
    "Time: " + istNow(),
    "--------------------------------",
    "WhatsApp: " + wa,
  ].filter(Boolean).join("\n");

  try {
    const res = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: lines,
        disable_web_page_preview: true,
      }),
    });
    return { ok: res.ok, status: res.status };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

export async function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}

export async function onRequestPost({ request, env, waitUntil }) {
  const headers = corsHeaders(request, env);
  const reply = (obj, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers });

  try {
    let body = {};
    try { body = await request.json(); } catch (e) { body = {}; }

    const phone = String(body.phone || "").replace(/[^0-9]/g, "").slice(-10);
    if (!/^[6-9]\d{9}$/.test(phone)) {
      return reply({ ok: false, error: "Valid phone number required" }, 400);
    }

    const lead = {
      phone,
      name: clean(body.name, 100) || "Unknown",
      product: clean(body.product, 200),
      pack: clean(body.pack, 80),
      amount: money(body.amount),
      cartLines: clean(body.cartLines, 500),
      cartJson: clean(body.cartJson, 4000),
      pageUrl: clean(body.pageUrl, 500),
      method: clean(body.method, 30),
      utmSource: clean(body.utmSource, 100),
      utmMedium: clean(body.utmMedium, 100),
      utmCampaign: clean(body.utmCampaign, 100),
      visitorId: clean(body.visitorId, 80),
    };

    if (!env || !env.DB) {
      return reply({ ok: false, error: "Lead storage unavailable" }, 503);
    }

    if (!abandonedSchemaReady) {
      await env.DB.prepare(TABLE_SQL).run();
      abandonedSchemaReady = true;
    }

    // If a genuinely paid/confirmed order already exists for this number, do
    // not nag the owner. Prepaid checkouts create a `payment_pending` row
    // before Razorpay opens, so only treat paid/confirmed statuses as done.
    let paidOrder = false;
    try {
      const paid = await env.DB.prepare(
        `SELECT order_id FROM orders
          WHERE phone = ?
            AND ( COALESCE(razorpay_payment_id,'') <> ''
                  OR COALESCE(payment_captured,0) = 1
                  OR LOWER(status) IN ('paid','prepaid','confirmed','advance_paid','shipped','delivered') )
          ORDER BY created_at DESC LIMIT 1`
      ).bind(phone).first();
      paidOrder = !!paid;
    } catch (e) { /* orders table may not exist yet - never block */ }

    const ip = request.headers.get("CF-Connecting-IP") || "";
    const ua = clean(request.headers.get("User-Agent"), 300);

    if (paidOrder) {
      return reply({ ok: true, recovered: true, notified: false });
    }

    // One row per phone per 2 hours: refresh the existing open lead instead of
    // creating duplicate rows for a visitor who keeps retrying.
    const recent = await env.DB.prepare(
      `SELECT id, notified_at FROM abandoned_carts
        WHERE phone = ? AND created_at >= datetime('now','-2 hours')
        ORDER BY id DESC LIMIT 1`
    ).bind(phone).first();

    let rowId;
    let recentlyNotified = false;
    if (recent) {
      rowId = recent.id;
      await env.DB.prepare(
        `UPDATE abandoned_carts
            SET name=?, product=?, pack=?, amount=?, cart_json=?, page_url=?,
                method=?, utm_source=?, utm_medium=?, utm_campaign=?,
                visitor_id=?, ip_address=?, user_agent=?, updated_at=datetime('now')
          WHERE id=?`
      ).bind(
        lead.name, lead.product, lead.pack, lead.amount, lead.cartJson, lead.pageUrl,
        lead.method, lead.utmSource, lead.utmMedium, lead.utmCampaign,
        lead.visitorId, ip, ua, rowId
      ).run();
      if (recent.notified_at) {
        const n = await env.DB.prepare(
          `SELECT id FROM abandoned_carts
            WHERE id=? AND notified_at <> '' AND notified_at >= datetime('now','-6 hours')`
        ).bind(rowId).first();
        recentlyNotified = !!n;
      }
    } else {
      const ins = await env.DB.prepare(
        `INSERT INTO abandoned_carts
           (phone, name, product, pack, amount, cart_json, page_url, method,
            utm_source, utm_medium, utm_campaign, visitor_id, ip_address, user_agent,
            status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'open',datetime('now'),datetime('now'))`
      ).bind(
        lead.phone, lead.name, lead.product, lead.pack, lead.amount, lead.cartJson,
        lead.pageUrl, lead.method, lead.utmSource, lead.utmMedium, lead.utmCampaign,
        lead.visitorId, ip, ua
      ).run();
      rowId = ins && ins.meta ? ins.meta.last_row_id : undefined;
    }

    let notified = false;
    if (!recentlyNotified) {
      const job = sendTelegram(lead, env)
        .then(async (r) => {
          if (r && r.ok) {
            try {
              await env.DB.prepare(
                `UPDATE abandoned_carts SET status='notified', notified_at=datetime('now'), updated_at=datetime('now') WHERE id=?`
              ).bind(rowId).run();
            } catch (e) {}
          }
          return r;
        })
        .catch(() => ({}));
      if (typeof waitUntil === "function") waitUntil(job);
      else await job;
      notified = true;
    }

    return reply({ ok: true, stored: true, notified });
  } catch (errore) {
    return reply({ ok: false, error: "Server error" }, 500);
  }
}
