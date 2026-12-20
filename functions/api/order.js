// ============================================================
// AVNIDEEP ORDER API v5 - EDGE OPTIMIZED
// Storage: D1 (primary) + Google Sheets (backup) + Telegram + Email
// Handles 1000+ concurrent users on Cloudflare free tier
// ============================================================

import { sendCAPIEvent, buildUserData, buildCustomData } from './_capi';
import { sendLeadQualityToMeta, qualityFromStatus } from './_lib/lead-quality';
import { parseRefCookie, parseRefTs, recordOrderAttribution } from './_lib/attribution';
import {
  pricesFromMrp,
  pricePacks,
  paymentKind,
  splitPaymentPaise,
  toPaise,
  fromPaise,
  initialPaymentState,
  verifiedPaymentState,
  normalizePaymentConfig,
  DEFAULT_ADVANCE_AMOUNT,
} from './_lib/pricing';
import { verifyOtpToken } from './_lib/whatsapp-otp';

const jsonHeaders = (env) => ({
  "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS, GET, PATCH",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
  "Content-Type": "application/json; charset=utf-8", 
  "Cache-Control": "no-store, no-cache, must-revalidate",
});

function allowedOrderHosts(env) {
  const hosts = ["avnideepayurveda.in"];
  try {
    if (env.ALLOWED_ORIGIN) hosts.push(new URL(env.ALLOWED_ORIGIN).hostname.toLowerCase());
  } catch (e) {}
  if (env.ALLOW_STAGING === "1") {
    hosts.push("avnideep-shilajit-new.pages.dev", "localhost", "127.0.0.1");
  }
  return [...new Set(hosts.filter(Boolean))];
}

function orderOriginAllowed(origin, env) {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return allowedOrderHosts(env).some((allowed) => host === allowed || host.endsWith("." + allowed));
  } catch (e) {
    return false;
  }
}

// Timeout wrapper for external calls (prevents hung requests)
async function withTimeout(promise, ms = 5000, name = "request") {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${name} timeout after ${ms}ms`)), ms))
  ]);
}

const REQUIRED = ["name", "phone", "paymentMethod"];

// Client-generated InitiateCheckout id (shared with the browser Pixel/CAPI).
// Accept only a conservative id shape; anything else falls back to order_id.
function sanitizeEventId(value) {
  const s = String(value || "").trim();
  return /^[A-Za-z0-9_-]{6,80}$/.test(s) ? s : "";
}

// Order-total sanity range in ₹ (see "Step 4b" below before changing these).
// Cheapest catalogue price today is ₹279 (oil prepaid; COD ₹349) and the biggest coupon is ₹100
// off with a ₹599 minimum spend, so ₹99 is comfortably below any genuine total
// while blocking the "₹1 / 0 / negative / NaN order" abuse.
const MIN_ORDER_AMOUNT = 99;
const MAX_ORDER_AMOUNT = 100000;

// Server-to-server Razorpay signature verification. The admin worker already
// holds RAZORPAY_KEY_SECRET and exposes the same /razorpay/verify endpoint the
// checkout calls, so the storefront never needs the secret locally. Used by the
// PATCH confirm guard below.
const DEFAULT_ADMIN_API_URL = "https://avnideep-admin-api.officialavnideepayurveda.workers.dev/api/admin";
const DEFAULT_ADMIN_WORKER_URL = "https://avnideep-admin-api.officialavnideepayurveda.workers.dev";

function adminWorkerBase(env) {
  const explicit = String(env.ADMIN_WORKER_URL || "").trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const api = String(env.ADMIN_API_URL || DEFAULT_ADMIN_API_URL).replace(/\/+$/, "");
  return api.replace(/\/api\/admin$/i, "") || DEFAULT_ADMIN_WORKER_URL;
}

// Fire-and-forget nudge so a confirmed/paid order is booked on Ekart within
// seconds instead of waiting for the 10-minute cron. The admin Worker re-checks
// eligibility, auto_book, mode and live approval before calling Ekart, and the
// booking itself is idempotent.
async function triggerEkartBooking(env, orderId) {
  if (!env || !env.EKART_INTERNAL_KEY || !orderId) return false;
  try {
    const res = await withTimeout(fetch(adminWorkerBase(env) + "/api/internal/ekart/book", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Internal-Key": env.EKART_INTERNAL_KEY,
      },
      body: JSON.stringify({ order_id: orderId }),
    }), 6000, "ekart_book");
    if (!res.ok) console.warn("EKART_BOOK_TRIGGER", orderId, res.status);
    return res.ok;
  } catch (e) {
    console.warn("EKART_BOOK_TRIGGER_FAILED", orderId, String(e.message || e).slice(0, 150));
    return false;
  }
}

async function verifyRazorpayPayment(env, oid, pid, sig) {
  if (!oid || !pid || !sig) return false;
  const base = String(env.ADMIN_API_URL || DEFAULT_ADMIN_API_URL).replace(/\/+$/, "");
  try {
    const res = await withTimeout(fetch(base + "/razorpay/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ razorpay_order_id: oid, razorpay_payment_id: pid, razorpay_signature: sig }),
    }), 8000, "razorpay_verify");
    const data = await res.json().catch(() => null);
    return !!(res.ok && data && data.ok && data.data && data.data.verified);
  } catch (e) {
    console.warn("RAZORPAY_VERIFY_FAILED", String(e.message || e).slice(0, 150));
    return false;
  }
}

// ============================================================
// HELPERS
// ============================================================
function escHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function normalizePhone(raw) {
  // Strip non-digits, then country/trunk prefixes so pasted "+91 98765 43210"
  // becomes the correct 10-digit subscriber number (frontend slices to 10
  // chars which corrupts +91 pastes into "9198765432").
  let d = String(raw || "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return d.slice(0, 15);
}

// Server-side fallback pricing. A valid client amount (Step 4a) always wins;
// this only covers a caller that omits `amount`. It must mirror assets/cart.js
// PRODUCTS and the PDP pack tables exactly, indexed by pack number - 1.
//
// PRICING RULE: MRP is the COD price and prepaid is MRP - 20%. The catalogue
// below therefore stores MRPs only and every price is derived through
// pricesFromMrp(), so COD/prepaid can never drift from the MRP again.
const CATALOGUE_MRP = {
  shilajit: [1250, 2500, 3750],
  oil:      [349, 698, 1047],
  hair:     [499, 998, 1497],
  balm:     [349, 698, 1047],
};
// Per-pack explicit overrides — the bundled OFFLINE fallback only. The live
// source of truth is the D1 `products` row (price_cod / price_advance /
// price_prepaid). Single packs carry the configured booking-advance TOTAL and,
// where it differs from MRP - 20%, an explicit prepaid price.
const CATALOGUE_EXPLICIT = {
  shilajit: [{ advance: 1200 }],
  oil:      [{ advance: 320, prepaid: 299 }],
};
const CATALOGUE = Object.keys(CATALOGUE_MRP).reduce((acc, fam) => {
  const ex = CATALOGUE_EXPLICIT[fam] || [];
  acc[fam] = pricePacks(CATALOGUE_MRP[fam].map((mrp, i) => ({ mrp, explicit: ex[i] })));
  return acc;
}, {});

function familyFromText(ref) {
  const text = " " + String(ref || "").toLowerCase() + " ";
  return /shilajit/.test(text) ? "shilajit" :
    /hair/.test(text) ? "hair" :
    /balm/.test(text) ? "balm" :
    /oil|pain/.test(text) ? "oil" : null;
}

function packFromText(ref) {
  const pm = String(ref || "").match(/pack\s*of\s*(\d)/i);
  return pm ? Math.min(Math.max(parseInt(pm[1], 10), 1), 3) : 1;
}

// Catalogue IDs are lowercase in meta-catalog-feed.csv, so CAPI content_ids
// must use the same case to match catalog items.
const SKU_PREFIX = { shilajit: "avn-6pro", oil: "avn-oil", hair: "avn-hair", balm: "avn-balm" };

function skuForItem(item) {
  // Catalog carries only the single-pack item per product (Meta rejected
  // pack listings: same landing URL, different prices). Always emit the
  // single catalog id so Purchase/InitiateCheckout events match; the pack
  // count still travels in contents[].quantity (productDataForOrder) and
  // the event VALUE keeps the full pack amount. Pack split stays in D1.
  const family = item && SKU_PREFIX[item.family] ? item.family : (familyFromText(item && item.id) || "shilajit");
  return SKU_PREFIX[family] + "-001";
}

export function productDataForOrder(order) {
  const product = String((order && order.product) || "Avnideep 6Pro Shilajit Capsules");
  let items = [];
  try {
    const snap = JSON.parse((order && order.pricing_snapshot) || "{}");
    if (Array.isArray(snap.items)) items = snap.items;
  } catch (e) {}
  if (!items.length) {
    const family = familyFromText(product);
    items = family ? [{ family, pack: packFromText(product), qty: 1 }] : [{ family: "shilajit", pack: 1, qty: 1 }];
  }
  const contents = items.map((item) => {
    const qty = Math.max(1, Math.min(99, parseInt(item && item.qty, 10) || 1));
    return { id: skuForItem(item), quantity: qty };
  });
  const numItems = contents.reduce((sum, item) => sum + item.quantity, 0);
  const value = Number(order && order.amount) || 0;
  contents.forEach((item) => { item.item_price = value / Math.max(1, numItems); });
  return {
    contentName: product,
    contentIds: contents.map((item) => item.id),
    numItems,
    contents
  };
}

function getProductPrice(ref, body) {
  const m = String((body && body.paymentMethod) || "").trim().toLowerCase();
  const kind = m.includes("prepaid") ? "prepaid" : "cod";
  const packs = CATALOGUE[familyFromText(ref)] || CATALOGUE.shilajit;
  // The client labels multi-packs "(Pack of 2|3)"; pack 1 and mixed-cart
  // " (N items)" labels fall back to pack 1.
  const idx = packFromText(ref) - 1;
  return packs[idx][kind];
}

// Legacy clients (payment.html, old cached PDPs) sent only a product label and
// an amount. Convert the label into the same itemised line the new checkout
// sends, so the server can price it from the catalogue instead of trusting the
// browser total.
function syntheticItemsFromBody(body) {
  if (!body || Array.isArray(body.items) && body.items.length) return null;
  const family = familyFromText(body.product);
  if (!family) return null;
  const qty = Math.max(1, Math.min(99, parseInt(body.qty, 10) || 1));
  return [{ family, pack: packFromText(body.product), qty }];
}

// Admin-managed product prices (D1 `products` table, the same table
// /api/products serves and site-sync.js applies to the storefront). When a row
// exists it is the source of truth; CATALOGUE below is the offline fallback so
// an order can still be verified if the table is missing/unreachable.
// Returns null when D1 has no rows (or the mock/DB cannot answer) — callers then
// use CATALOGUE.
async function loadProductPrices(env) {
  try {
    if (!env || !env.DB || typeof env.DB.prepare !== "function") return null;
    // `price_advance` may not exist on older DBs — fall back to the legacy
    // column set so an order can still be verified.
    let rows = [];
    try {
      const res = await env.DB.prepare("SELECT id, price_cod, price_prepaid, price_advance, mrp FROM products WHERE active = 1").all();
      rows = (res && res.results) || [];
    } catch (colErr) {
      const res = await env.DB.prepare("SELECT id, price_cod, price_prepaid, mrp FROM products WHERE active = 1").all();
      rows = (res && res.results) || [];
    }
    const map = {};
    for (const r of rows) {
      const id = String((r && r.id) || "").trim().toLowerCase();
      if (!id) continue;
      // Each row carries an explicit COD / advance-total / prepaid triple. A
      // field left at 0 falls back to the default rule (MRP = COD, prepaid =
      // MRP - 20%, advance = COD) via pricesFromMrp().
      const explicit = {
        cod: Number(r.price_cod),
        prepaid: Number(r.price_prepaid),
        advance: Number(r.price_advance),
      };
      const mrp = Number(r.mrp) || explicit.cod || explicit.prepaid;
      if (!(mrp > 0) && !(explicit.advance > 0)) continue;
      map[id] = pricesFromMrp(mrp, explicit);
    }
    return Object.keys(map).length ? map : null;
  } catch (e) {
    return null;
  }
}

// Payment-method config (single source of truth = D1 settings section
// 'payment'). Admin edits these; the storefront + order API both read them so
// the enabled options, the default selection and the flat booking advance can
// never drift between admin, storefront and backend.
async function loadPaymentConfig(env) {
  const defaults = normalizePaymentConfig({});
  try {
    if (!env || !env.DB || typeof env.DB.prepare !== "function") return defaults;
    const res = await env.DB.prepare("SELECT key, value FROM settings WHERE section = 'payment'").all();
    const raw = {};
    for (const row of (res && res.results) || []) {
      const k = String((row && row.key) || "").trim();
      const v = String(row && row.value == null ? "" : row.value).trim();
      if (k === "advance_amount") { const n = Math.round(Number(v)); if (Number.isFinite(n) && n > 0) raw.advance_amount = n; }
      else if (k === "cod_enabled" || k === "advance_enabled" || k === "prepaid_enabled") raw[k] = v === "1" || v === "true" || v === "yes" || v === "on";
      else if (k === "default_method" || k === "checkout_mode") raw[k] = v.toLowerCase();
    }
    return normalizePaymentConfig(raw);
  } catch (e) {
    // A fresh database without the settings table has no admin configuration
    // to be stale: fall back to the documented defaults. Any other DB failure
    // is ambiguous, so refuse the order rather than charge a wrong amount.
    if (/no such table/i.test(String(e && e.message || e))) return defaults;
    return null;
  }
}

// Server-authoritative price for an itemised order. The client sends
// items:[{ id, family, pack, qty }] (one entry per cart line); the total charged
// is recomputed from the DB catalogue (falling back to CATALOGUE) so a tampered
// client amount cannot under-pay. Every line is unit selling price x quantity,
// and the order total is the sum of those lines — never a client grand total.
// Returns null when there is nothing to verify (no items / unknown family).
function priceItems(items, dbPrices) {
  if (!Array.isArray(items) || !items.length) return null;
  let cod = 0, advance = 0, prepaid = 0;
  for (const it of items) {
    let fam = String((it && it.family) || "").trim().toLowerCase();
    const qty = Math.max(1, parseInt((it && it.qty), 10) || 1);
    let packRaw = parseInt((it && it.pack), 10) || 1;
    const rawId = String((it && it.id) || "").trim().toLowerCase();
    if (!fam && rawId) {
      fam = rawId.replace(/\d+$/, "");
      const tail = rawId.match(/(\d+)$/);
      if (tail) packRaw = parseInt(tail[1], 10) || 1;
    }
    const packs = CATALOGUE[fam];
    if (!packs) return null;
    const pack = Math.min(Math.max(packRaw, 1), packs.length);
    // Never let a client-supplied id point at a different (cheaper) product
    // than the family/pack it claims: derive the catalogue id ourselves.
    const id = fam + (pack > 1 ? pack : "");
    const db = dbPrices && dbPrices[id];
    const unitCod = db && db.cod > 0 ? db.cod : packs[pack - 1].cod;
    // Advance total: explicit per-product value if configured, else it equals
    // the COD total (the default when no booking incentive is set).
    const unitAdvance = db && db.advance > 0 ? db.advance : (db && db.cod > 0 ? db.cod : packs[pack - 1].advance);
    const unitPrepaid = db && db.prepaid > 0 ? db.prepaid : packs[pack - 1].prepaid;
    cod += unitCod * qty;
    advance += unitAdvance * qty;
    prepaid += unitPrepaid * qty;
  }
  return { cod, advance, prepaid };
}

// Pick the order total that matches the chosen payment kind.
function totalFor(kind, totals) {
  if (kind === "prepaid") return totals.prepaid;
  if (kind === "advance") return totals.advance;
  return totals.cod;
}

function normalizeOrder(body, ip) {
  return {
    order_id: body.orderId || `AVN-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: String(body.name || "").trim().slice(0, 100),
    phone: normalizePhone(body.phone),
    pincode: String(body.pincode || "").trim().slice(0, 6),
    address: String(body.address || "").trim().slice(0, 500),
    payment_method: String(body.paymentMethod || "cod").trim().toLowerCase(),
    // Payable-now (online) and still-due-on-delivery split. Filled after the
    // server-authoritative total is known; defaults keep the INSERT valid.
    // NOTE: advance_amount is the VERIFIED amount paid online (not the amount
    // due), so a freshly created order starts at 0 for every method.
    advance_amount: 0,
    online_paid_amount: 0,
    online_due_amount: 0,
    cod_due: 0,
    amount_paise: 0,
    online_paid_paise: 0,
    online_due_paise: 0,
    cod_due_paise: 0,
    pricing_snapshot: "",
    config_snapshot: "",
    // Server-side sanity price. A valid client amount (if sent) overrides this
    // AFTER Step 4a's range validation; an absent/invalid amount falls back to
    // this catalogue price so the order can never save as 0/negative.
    amount: getProductPrice(body.product || "", body),
    product: String(body.product || "Avnideep 6Pro Shilajit Capsules").slice(0, 100),
    // Workflow status is whitelisted to the states the checkout legitimately
    // creates. Anything else (e.g. "delivered"/"paid") is coerced to cod_order so
    // a caller can't set an order to a fulfilled/paid state.
    // The initial status is derived server-side from the verified payment kind
    // (see Step 4c). Any client-supplied status is ignored.
    status: "",
    page_url: String(body.pageUrl || "").slice(0, 300),
    utr: String(body.utr || "").trim().slice(0, 50),
    payment_note: String(body.paymentNote || "").trim().slice(0, 200),
    created_at: body.createdAt || new Date().toISOString(),
    ip_address: ip || "unknown",
    user_agent: String(body.userAgent || "").slice(0, 200),
    utm_source: String(body.utm_source || "").slice(0, 100),
    utm_medium: String(body.utm_medium || "").slice(0, 100),
    utm_campaign: String(body.utm_campaign || "").slice(0, 100),
    source: String(body.source || "").trim().slice(0, 50),
    fbp: String(body.fbp || "").slice(0, 100),
    fbc: String(body.fbc || ""),
    // InitiateCheckout id generated by the browser checkout (meta-track.js).
    // Reusing it server-side makes the Pixel event and this CAPI event dedup
    // to ONE InitiateCheckout instead of counting two.
    ic_event_id: String(body.ic_event_id || "").slice(0, 100),
    razorpay_order_id: String(body.razorpay_order_id || body.razorpayOrderId || "").slice(0, 100),
    razorpay_payment_id: String(body.razorpay_payment_id || body.razorpayPaymentId || "").slice(0, 100),
    razorpay_signature: String(body.razorpay_signature || body.razorpaySignature || "").slice(0, 300),
    // Payment truth is server-derived ONLY. The client must never be able to
    // declare an order paid / webhook-verified / refunded by POSTing these fields
    // (payment-forgery vector). The Razorpay webhook and the admin PATCH endpoint
    // are the only writers of these columns.
    payment_status: "",
    payment_captured: 0,
    updated_at: body.updatedAt || new Date().toISOString(),
    webhook_verified: 0,
    refund_status: "",
  };
}

// ============================================================
// 1️⃣ TELEGRAM NOTIFICATION (Instant Lead Alert)
// ============================================================
async function sendTelegram(order, env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    return { skipped: true, reason: "telegram_credentials_missing" };
  }

  const isPrepaid = order.payment_method === "prepaid";
  const emoji = isPrepaid ? "💳" : "💵";
  const istTime = new Date(order.created_at).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true
  });

  const text = [
    `🛒 *NEW ORDER RECEIVED* ${emoji}`,
    `━━━━━━━━━━━━━━━━━━`,
    `🆔 Order: \`${order.order_id}\``,
    `👤 Name: *${order.name}*`,
    `📞 Phone: \`${order.phone}\``,
    `📍 Pincode: ${order.pincode}`,
    `🏠 Address: ${order.address}`,
    `${emoji} Payment: *${order.payment_method.toUpperCase()}*`,
    `💰 Amount: *₹${order.amount}*`,
    `📦 Status: ${order.status}`,
    order.utr ? `🔎 UTR: \`${order.utr}\`` : '',
    order.payment_note ? `📝 Note: ${order.payment_note}` : '',
    `🕒 Time: ${istTime}`,
    `━━━━━━━━━━━━━━━━━━`,
    `⚡ *ACTION:* Call ${order.phone} to confirm`,
  ].filter(Boolean).join("\n");

  try {
    const res = await withTimeout(fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: text,
        parse_mode: "Markdown",
        disable_web_page_preview: true,
      }),
    }), 4000, "telegram");

    if (!res.ok) {
      // Retry without markdown if Markdown parsing fails
      const retryRes = await withTimeout(fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: env.TELEGRAM_CHAT_ID,
          text: text.replace(/[*_`]/g, ""),
          disable_web_page_preview: true,
        }),
      }), 4000, "telegram_retry");
      return { ok: retryRes.ok, status: retryRes.status };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

// ============================================================
// 2️⃣ D1 DATABASE (Primary Storage - Cloudflare Edge)
// Fast SQLite at the edge - no external API calls needed
// ============================================================
// Perf: CREATE TABLE + 11 ALTERs only run ONCE (KV flag), not on every order.
// Saves ~12 D1 statements per order — critical for D1 free-tier quotas under traffic.
let ordersSchemaBootstrapped = false;

// Additive payment columns. Old orders tables predate them (and a stale KV
// schema flag can skip saveToD1's bootstrap), so the ensure step below always
// attempts them once per isolate. "duplicate column" is the normal no-op.
const ORDER_PAYMENT_COLUMNS = [
  `ALTER TABLE orders ADD COLUMN advance_amount REAL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN cod_due REAL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN online_due_amount REAL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN online_paid_amount REAL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN amount_paise INTEGER DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN online_due_paise INTEGER DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN online_paid_paise INTEGER DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN cod_due_paise INTEGER DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN pricing_snapshot TEXT DEFAULT ''`,
  `ALTER TABLE orders ADD COLUMN config_snapshot TEXT DEFAULT ''`,
];
async function ensurePaymentColumns(env) {
  for (const ddl of ORDER_PAYMENT_COLUMNS) {
    try { await env.DB.prepare(ddl).run(); }
    catch (e) {
      const m = String(e.message || e);
      if (m.indexOf('duplicate column name') < 0 && m.indexOf('already exists') < 0) {
        console.log('D1_ALTER_COLUMN_FAILED', m.slice(0, 100));
      }
    }
  }
}

// WARN-3 FIX: ensure the orders table exists BEFORE the duplicate-detection query runs
// (previously the table was only created inside saveToD1, so the very first request
// logged "no such table: orders" in the dedup check). Idempotent + once-only via flags.
async function ensureOrdersTable(env) {
  if (!env?.DB || ordersSchemaBootstrapped) return true;
  try {
    if ((await env.RATE_LIMIT_KV?.get('d1_schema_orders_v4')) === '1') {
      ordersSchemaBootstrapped = true;
      return true;
    }
  } catch (e) {}
  try {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS orders (
      order_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      pincode TEXT DEFAULT '',
      address TEXT DEFAULT '',
      payment_method TEXT DEFAULT 'cod',
      amount REAL DEFAULT 0,
      product TEXT DEFAULT 'Avnideep 6Pro Shilajit Capsules',
      status TEXT DEFAULT 'cod_order',
      source TEXT DEFAULT '',
      page_url TEXT DEFAULT '',
      utr TEXT DEFAULT '',
      payment_note TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      ip_address TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      utm_source TEXT DEFAULT '',
      utm_medium TEXT DEFAULT '',
      utm_campaign TEXT DEFAULT '',
      fbp TEXT DEFAULT '',
      fbc TEXT DEFAULT '',
      razorpay_order_id TEXT DEFAULT '',
      razorpay_payment_id TEXT DEFAULT '',
      razorpay_signature TEXT DEFAULT '',
      payment_status TEXT DEFAULT '',
      payment_captured INTEGER DEFAULT 0,
      webhook_verified INTEGER DEFAULT 0,
      refund_status TEXT DEFAULT '',
      purchase_capi_sent INTEGER DEFAULT 0,
      advance_amount REAL DEFAULT 0,
      cod_due REAL DEFAULT 0,
      online_due_amount REAL DEFAULT 0,
      online_paid_amount REAL DEFAULT 0,
      amount_paise INTEGER DEFAULT 0,
      online_due_paise INTEGER DEFAULT 0,
      online_paid_paise INTEGER DEFAULT 0,
      cod_due_paise INTEGER DEFAULT 0,
      pricing_snapshot TEXT DEFAULT '',
      config_snapshot TEXT DEFAULT '',
      updated_at TEXT DEFAULT ''
    )`).run();
    // A pre-existing table is not changed by IF NOT EXISTS; add any missing
    // payment columns before caching the schema as ready.
    await ensurePaymentColumns(env);
    ordersSchemaBootstrapped = true;
    return true;
  } catch (e) {
    console.warn("ENSURE_ORDERS_TABLE_FAILED", String(e.message || e).slice(0, 100));
    return false;
  }
}


async function saveToD1(order, env) {
  if (!env.DB) {
    return { skipped: true, reason: "d1_not_configured" };
  }

  try {
    // Auto-create orders table only once (KV flag) - avoids 14 D1 statements on every order
    let schemaDone = null;
    if (ordersSchemaBootstrapped) { schemaDone = '1'; }
    else { try { schemaDone = await env.RATE_LIMIT_KV.get('d1_schema_orders_v4'); } catch (e) {} }
    if (schemaDone !== '1') {
    // Auto-create orders table if not exists (handles first run after deploy)
    let bootstrapOk = true;
    try {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS orders (
          order_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          phone TEXT NOT NULL,
          pincode TEXT DEFAULT '',
          address TEXT DEFAULT '',
          payment_method TEXT DEFAULT 'cod',
          amount REAL DEFAULT 0,
          product TEXT DEFAULT 'Avnideep 6Pro Shilajit Capsules',
          status TEXT DEFAULT 'cod_order',
          source TEXT DEFAULT '',
          page_url TEXT DEFAULT '',
          utr TEXT DEFAULT '',
          payment_note TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now')),
          ip_address TEXT DEFAULT '',
          user_agent TEXT DEFAULT '',
          utm_source TEXT DEFAULT '',
          utm_medium TEXT DEFAULT '',
          utm_campaign TEXT DEFAULT '',
          fbp TEXT DEFAULT '',
          fbc TEXT DEFAULT '',
          razorpay_order_id TEXT DEFAULT '',
          razorpay_payment_id TEXT DEFAULT '',
          razorpay_signature TEXT DEFAULT '',
          payment_status TEXT DEFAULT '',
          payment_captured INTEGER DEFAULT 0,
          webhook_verified INTEGER DEFAULT 0,
          refund_status TEXT DEFAULT '',
          purchase_capi_sent INTEGER DEFAULT 0,
          advance_amount REAL DEFAULT 0,
          cod_due REAL DEFAULT 0,
          online_due_amount REAL DEFAULT 0,
          online_paid_amount REAL DEFAULT 0,
          amount_paise INTEGER DEFAULT 0,
          online_due_paise INTEGER DEFAULT 0,
          online_paid_paise INTEGER DEFAULT 0,
          cod_due_paise INTEGER DEFAULT 0,
          pricing_snapshot TEXT DEFAULT '',
          config_snapshot TEXT DEFAULT '',
          updated_at TEXT DEFAULT ''
        )`
      ).run();
      try {
        await env.DB.prepare(`ALTER TABLE orders ADD COLUMN source TEXT DEFAULT ''`).run();
      } catch (alterErr) {
        // ignore if column already exists or if D1 does not support alter in this context
        if (String(alterErr.message || alterErr).indexOf('duplicate column name') < 0 && String(alterErr.message || alterErr).indexOf('already exists') < 0) {
          bootstrapOk = false; console.log("D1_ALTER_COLUMN_FAILED", String(alterErr.message || alterErr).slice(0, 100));
        }
      }
      try {
        await env.DB.prepare(`ALTER TABLE orders ADD COLUMN razorpay_order_id TEXT DEFAULT ''`).run();
      } catch (alterErr) { if (String(alterErr.message || alterErr).indexOf('duplicate column name') < 0 && String(alterErr.message || alterErr).indexOf('already exists') < 0) { bootstrapOk = false; console.log("D1_ALTER_COLUMN_FAILED", String(alterErr.message || alterErr).slice(0, 100)); } }
      try {
        await env.DB.prepare(`ALTER TABLE orders ADD COLUMN razorpay_payment_id TEXT DEFAULT ''`).run();
      } catch (alterErr) { if (String(alterErr.message || alterErr).indexOf('duplicate column name') < 0 && String(alterErr.message || alterErr).indexOf('already exists') < 0) { bootstrapOk = false; console.log("D1_ALTER_COLUMN_FAILED", String(alterErr.message || alterErr).slice(0, 100)); } }
      try {
        await env.DB.prepare(`ALTER TABLE orders ADD COLUMN razorpay_signature TEXT DEFAULT ''`).run();
      } catch (alterErr) { if (String(alterErr.message || alterErr).indexOf('duplicate column name') < 0 && String(alterErr.message || alterErr).indexOf('already exists') < 0) { bootstrapOk = false; console.log("D1_ALTER_COLUMN_FAILED", String(alterErr.message || alterErr).slice(0, 100)); } }
      try {
        await env.DB.prepare(`ALTER TABLE orders ADD COLUMN payment_status TEXT DEFAULT ''`).run();
      } catch (alterErr) { if (String(alterErr.message || alterErr).indexOf('duplicate column name') < 0 && String(alterErr.message || alterErr).indexOf('already exists') < 0) { bootstrapOk = false; console.log("D1_ALTER_COLUMN_FAILED", String(alterErr.message || alterErr).slice(0, 100)); } }
      try {
        await env.DB.prepare(`ALTER TABLE orders ADD COLUMN payment_captured INTEGER DEFAULT 0`).run();
      } catch (alterErr) { if (String(alterErr.message || alterErr).indexOf('duplicate column name') < 0 && String(alterErr.message || alterErr).indexOf('already exists') < 0) { bootstrapOk = false; console.log("D1_ALTER_COLUMN_FAILED", String(alterErr.message || alterErr).slice(0, 100)); } }
      try {
        await env.DB.prepare(`ALTER TABLE orders ADD COLUMN webhook_verified INTEGER DEFAULT 0`).run();
      } catch (alterErr) { if (String(alterErr.message || alterErr).indexOf('duplicate column name') < 0 && String(alterErr.message || alterErr).indexOf('already exists') < 0) { bootstrapOk = false; console.log("D1_ALTER_COLUMN_FAILED", String(alterErr.message || alterErr).slice(0, 100)); } }
      try {
        await env.DB.prepare(`ALTER TABLE orders ADD COLUMN refund_status TEXT DEFAULT ''`).run();
      } catch (alterErr) { if (String(alterErr.message || alterErr).indexOf('duplicate column name') < 0 && String(alterErr.message || alterErr).indexOf('already exists') < 0) { bootstrapOk = false; console.log("D1_ALTER_COLUMN_FAILED", String(alterErr.message || alterErr).slice(0, 100)); } }
      try {
        await env.DB.prepare(`ALTER TABLE orders ADD COLUMN advance_amount REAL DEFAULT 0`).run();
      } catch (alterErr) { if (String(alterErr.message || alterErr).indexOf('duplicate column name') < 0 && String(alterErr.message || alterErr).indexOf('already exists') < 0) { bootstrapOk = false; console.log("D1_ALTER_COLUMN_FAILED", String(alterErr.message || alterErr).slice(0, 100)); } }
      try {
        await env.DB.prepare(`ALTER TABLE orders ADD COLUMN cod_due REAL DEFAULT 0`).run();
      } catch (alterErr) { if (String(alterErr.message || alterErr).indexOf('duplicate column name') < 0 && String(alterErr.message || alterErr).indexOf('already exists') < 0) { bootstrapOk = false; console.log("D1_ALTER_COLUMN_FAILED", String(alterErr.message || alterErr).slice(0, 100)); } }
      await ensurePaymentColumns(env);
      try {
        await env.DB.prepare(`ALTER TABLE orders ADD COLUMN purchase_capi_sent INTEGER DEFAULT 0`).run();
      } catch (alterErr) { if (String(alterErr.message || alterErr).indexOf('duplicate column name') < 0 && String(alterErr.message || alterErr).indexOf('already exists') < 0) { bootstrapOk = false; console.log("D1_ALTER_COLUMN_FAILED", String(alterErr.message || alterErr).slice(0, 100)); } }
      try {
        await env.DB.prepare(`ALTER TABLE orders ADD COLUMN updated_at TEXT DEFAULT ''`).run();
      } catch (alterErr) { if (String(alterErr.message || alterErr).indexOf('duplicate column name') < 0 && String(alterErr.message || alterErr).indexOf('already exists') < 0) { bootstrapOk = false; console.log("D1_ALTER_COLUMN_FAILED", String(alterErr.message || alterErr).slice(0, 100)); } }
    } catch (tableErr) {
      bootstrapOk = false;
      console.log("D1_TABLE_CREATE_SKIPPED", String(tableErr.message || tableErr).slice(0, 100));
    }
    if (bootstrapOk) {
      // Mark schema ready (30-day KV TTL; re-runs once after expiry - cheap and safe)
      try { await env.RATE_LIMIT_KV.put('d1_schema_orders_v4', '1', { expirationTtl: 86400 * 30 }); } catch (e) {}
      ordersSchemaBootstrapped = true;
    }
    }

    // Retry D1 write up to 3 times
    let query = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        query = await env.DB.prepare(
          `INSERT INTO orders (
            order_id, name, phone, pincode, address, 
            payment_method, amount, product, status, source, page_url,
            created_at, ip_address, user_agent, 
            utm_source, utm_medium, utm_campaign,
            utr, payment_note, fbp, fbc,
            razorpay_order_id, razorpay_payment_id, razorpay_signature,
            payment_status, payment_captured, webhook_verified, refund_status,
            advance_amount, cod_due,
            online_due_amount, online_paid_amount,
            amount_paise, online_due_paise, online_paid_paise, cod_due_paise,
            pricing_snapshot, config_snapshot,
            updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          order.order_id,
          order.name,
          order.phone,
          order.pincode,
          order.address,
          order.payment_method,
          order.amount,
          order.product,
          order.status,
          order.source || '',
          order.page_url,
          order.created_at,
          order.ip_address,
          order.user_agent,
          order.utm_source,
          order.utm_medium,
          order.utm_campaign,
          order.utr || '',
          order.payment_note || '',
          order.fbp || '',
          order.fbc || '',
          order.razorpay_order_id || '',
          order.razorpay_payment_id || '',
          order.razorpay_signature || '',
          order.payment_status || '',
          order.payment_captured || 0,
          order.webhook_verified || 0,
          order.refund_status || '',
          order.advance_amount || 0,
          order.cod_due || 0,
          order.online_due_amount || 0,
          order.online_paid_amount || 0,
          order.amount_paise || 0,
          order.online_due_paise || 0,
          order.online_paid_paise || 0,
          order.cod_due_paise || 0,
          order.pricing_snapshot || '',
          order.config_snapshot || '',
          order.updated_at || ''
        ).run();
        if (query && query.success) {
          return { ok: true, status: 200, message: "Order saved to D1" };
        }
        // If attempt < 3, wait before retrying
        if (attempt < 3) {
          await new Promise(r => setTimeout(r, 200 * attempt));
        }
      } catch (retryErr) {
        // On UNIQUE constraint: if payment completed (razorpay ids present), update existing order
        if (String(retryErr.message || retryErr).indexOf("UNIQUE constraint") >= 0) {
          if (order.razorpay_payment_id) {
            try {
              await env.DB.prepare(
                `UPDATE orders SET
                  razorpay_order_id = CASE WHEN razorpay_order_id IS NULL OR razorpay_order_id = '' THEN ? ELSE razorpay_order_id END,
                  razorpay_payment_id = CASE WHEN razorpay_payment_id IS NULL OR razorpay_payment_id = '' THEN ? ELSE razorpay_payment_id END,
                  razorpay_signature = CASE WHEN razorpay_signature IS NULL OR razorpay_signature = '' THEN ? ELSE razorpay_signature END,
                  payment_note = ?,
                  updated_at = ?
                WHERE order_id = ?`
              ).bind(
                order.razorpay_order_id || '',
                order.razorpay_payment_id || '',
                order.razorpay_signature || '',
                order.payment_note || '',
                new Date().toISOString(),
                order.order_id
              ).run();
              console.log("D1_DUPLICATE_ORDER_PAYMENT_LINKED", { order_id: order.order_id });
              return { ok: true, status: 200, note: "duplicate_order_id_updated" };
            } catch (updErr) {
              console.error("D1_DUPLICATE_UPDATE_FAILED", String(updErr.message || updErr));
            }
          }
          console.log("D1_DUPLICATE_ORDER_ID", { order_id: order.order_id });
          return { ok: true, status: 200, note: "duplicate_order_id" };
        }
        // If last attempt, rethrow
        if (attempt === 3) throw retryErr;
        await new Promise(r => setTimeout(r, 200 * attempt));
      }
    }
    return { ok: false, error: "D1 insert failed after 3 retries" };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

// ============================================================
// 3️⃣ EMAIL NOTIFICATION - 3 FREE PROVIDERS SUPPORTED
// Auto-detects which provider to use based on env variables
//   - Brevo (300 emails/day FREE forever) ⭐ RECOMMENDED
//   - MailerSend (3000 emails/month FREE)
//   - Web3Forms (250 emails/day FREE, no signup needed!)
//   - Resend (only 100/day free - fallback)
// ============================================================
function buildEmailHtml(order) {
  const isPrepaid = order.payment_method === "prepaid";
  const paymentColor = isPrepaid ? "#00b248" : "#ff9800";
  const paymentLabel = isPrepaid ? "💳 PREPAID" : "💵 COD";
  const istTime = new Date(order.created_at).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true
  });

  return `<!doctype html>
<html><head><meta charset="utf-8"><title>New Order</title></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f4f4;padding:20px 0">
<tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" border="0" style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 8px 24px rgba(0,0,0,0.1);max-width:600px">
  <tr><td style="background:linear-gradient(135deg,#7A0C0C,#B94A48);padding:24px;text-align:center">
    <h1 style="color:#ffd54f;margin:0;font-size:24px;font-weight:900">🛒 NEW ORDER RECEIVED</h1>
    <p style="color:#fff;margin:6px 0 0;font-size:14px;opacity:0.9">Avnideep Ayurveda</p>
  </td></tr>
  <tr><td style="padding:24px">
    <div style="background:${paymentColor};color:#fff;padding:8px 16px;border-radius:50px;display:inline-block;font-weight:800;font-size:13px;margin-bottom:18px">
      ${paymentLabel} • ₹${order.amount}
    </div>
    <h2 style="color:#333;margin:0 0 8px;font-size:20px">Order #${escHtml(order.order_id)}</h2>
    <p style="color:#888;font-size:13px;margin:0 0 20px">${istTime}</p>
    <table width="100%" cellpadding="10" cellspacing="0" border="0" style="background:#fafafa;border-radius:8px">
      <tr><td width="120" style="color:#666;font-weight:600;font-size:13px;border-bottom:1px solid #eee">👤 Name</td>
          <td style="color:#222;font-weight:700;font-size:14px;border-bottom:1px solid #eee">${escHtml(order.name)}</td></tr>
      <tr><td style="color:#666;font-weight:600;font-size:13px;border-bottom:1px solid #eee">📞 Phone</td>
          <td style="border-bottom:1px solid #eee">
            <a href="tel:${escHtml(order.phone)}" style="color:#7A0C0C;font-weight:700;font-size:15px;text-decoration:none">${escHtml(order.phone)}</a>
            &nbsp;•&nbsp;
            <a href="https://wa.me/91${escHtml(order.phone)}?text=Hi%20${encodeURIComponent(order.name)}%2C%20your%20order%20${escHtml(order.order_id)}%20is%20being%20processed." style="color:#25D366;font-weight:700;font-size:13px;text-decoration:none">💬 WhatsApp</a>
          </td></tr>
      ${order.pincode ? `<tr><td style="color:#666;font-weight:600;font-size:13px;border-bottom:1px solid #eee">📍 Pincode</td>
          <td style="color:#222;font-weight:600;font-size:14px;border-bottom:1px solid #eee">${escHtml(order.pincode)}</td></tr>` : ''}
      ${order.address ? `<tr><td style="color:#666;font-weight:600;font-size:13px;border-bottom:1px solid #eee;vertical-align:top">🏠 Address</td>
          <td style="color:#222;font-size:13px;line-height:1.5;border-bottom:1px solid #eee">${escHtml(order.address)}</td></tr>` : ''}
      <tr><td style="color:#666;font-weight:600;font-size:13px;border-bottom:1px solid #eee">📦 Product</td>
          <td style="color:#222;font-size:13px;border-bottom:1px solid #eee">${escHtml(order.product)}</td></tr>
      ${order.utr ? `<tr><td style="color:#666;font-weight:600;font-size:13px;border-bottom:1px solid #eee">🔎 UTR</td><td style="color:#222;font-weight:700;font-size:14px;border-bottom:1px solid #eee">${escHtml(order.utr)}</td></tr>` : ''}
      ${order.payment_note ? `<tr><td style="color:#666;font-weight:600;font-size:13px;border-bottom:1px solid #eee">📝 Note</td><td style="color:#222;font-weight:600;font-size:14px;border-bottom:1px solid #eee">${escHtml(order.payment_note)}</td></tr>` : ''}
      <tr><td style="color:#666;font-weight:600;font-size:13px">💰 Total</td>
          <td style="color:#7A0C0C;font-weight:900;font-size:18px">₹${order.amount}</td></tr>
    </table>
    <div style="background:#fff7e6;border-left:4px solid #ff9800;padding:14px;margin-top:20px;border-radius:6px">
      <strong style="color:#7A0C0C;font-size:14px">⚡ ACTION REQUIRED:</strong>
      <p style="color:#333;font-size:13px;margin:6px 0 0;line-height:1.5">Call <a href="tel:${escHtml(order.phone)}" style="color:#7A0C0C;font-weight:700">${escHtml(order.phone)}</a> to confirm this order ASAP. ${isPrepaid ? "Payment already received as prepaid order." : "Verify COD address before dispatch."}</p>
    </div>
    <p style="color:#aaa;font-size:11px;margin-top:24px;text-align:center">
      Order ID: ${escHtml(order.order_id)} • IP: ${escHtml(order.ip_address)}
    </p>
  </td></tr>
  <tr><td style="background:#222;color:#aaa;padding:14px;text-align:center;font-size:11px">
    Avnideep Ayurveda Order System
  </td></tr>
</table></td></tr></table>
</body></html>`;
}

function buildEmailText(order) {
  const isPrepaid = order.payment_method === "prepaid";
  const istTime = new Date(order.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
  return `NEW ORDER - Avnideep Ayurveda

Order ID: ${order.order_id}
Time: ${istTime}

Name: ${order.name}
Phone: ${order.phone}
${order.pincode ? `Pincode: ${order.pincode}
` : ''}${order.address ? `Address: ${order.address}
` : ''}
Payment: ${order.payment_method.toUpperCase()}
Amount: Rs.${order.amount}
Product: ${order.product}
${order.utr ? `UTR: ${order.utr}
` : ''}${order.payment_note ? `Note: ${order.payment_note}
` : ''}${isPrepaid ? "Payment already received as prepaid order." : "ACTION: Call to confirm COD order."}

Call: ${order.phone}`;
}

// PROVIDER 1: Brevo (formerly Sendinblue) - 300 emails/day FREE forever
async function sendViaBrevo(order, env) {
  const subject = `🛒 NEW ${order.payment_method.toUpperCase()} Order • ₹${order.amount} • ${order.name}`;
  const recipients = String(env.NOTIFY_EMAIL).split(",").map(e => e.trim()).filter(Boolean);

  const res = await withTimeout(fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": env.BREVO_API_KEY,
      "Content-Type": "application/json",
      "Accept": "application/json",
    },
    body: JSON.stringify({
      sender: {
        name: env.FROM_NAME || "Avnideep Orders",
        email: env.FROM_EMAIL || env.NOTIFY_EMAIL.split(",")[0].trim(),
      },
      to: recipients.map(e => ({ email: e })),
      subject: subject,
      htmlContent: buildEmailHtml(order),
      textContent: buildEmailText(order),
    }),
  }), 5000, "brevo");

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return { ok: false, provider: "brevo", status: res.status, error: errText.slice(0, 200) };
  }
  return { ok: true, provider: "brevo", status: res.status };
}

// PROVIDER 2: MailerSend - 3000 emails/month FREE
async function sendViaMailerSend(order, env) {
  const subject = `🛒 NEW ${order.payment_method.toUpperCase()} Order • ₹${order.amount} • ${order.name}`;
  const recipients = String(env.NOTIFY_EMAIL).split(",").map(e => e.trim()).filter(Boolean);

  const res = await withTimeout(fetch("https://api.mailersend.com/v1/email", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${env.MAILERSEND_API_KEY}`,
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
    },
    body: JSON.stringify({
      from: {
        email: env.FROM_EMAIL || "orders@trial-xxx.mlsender.net",
        name: env.FROM_NAME || "Avnideep Orders",
      },
      to: recipients.map(e => ({ email: e })),
      subject: subject,
      html: buildEmailHtml(order),
      text: buildEmailText(order),
    }),
  }), 5000, "mailersend");

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return { ok: false, provider: "mailersend", status: res.status, error: errText.slice(0, 200) };
  }
  return { ok: true, provider: "mailersend", status: res.status };
}

// PROVIDER 3: Web3Forms - UNLIMITED FREE, no signup required (just access key)
async function sendViaWeb3Forms(order, env) {
  const subject = `🛒 NEW ${order.payment_method.toUpperCase()} Order • ₹${order.amount} • ${order.name}`;

  const res = await withTimeout(fetch("https://api.web3forms.com/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "application/json" },
    body: JSON.stringify({
      access_key: env.WEB3FORMS_KEY,
      subject: subject,
      from_name: "Avnideep Orders",
      email: env.NOTIFY_EMAIL,
      message: buildEmailText(order),
      // Web3Forms also supports HTML via this trick:
      _autoresponse: "",
    }),
  }), 5000, "web3forms");

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return { ok: false, provider: "web3forms", status: res.status, error: errText.slice(0, 200) };
  }
  return { ok: true, provider: "web3forms", status: res.status };
}

// PROVIDER 4: Resend (fallback, only 100/day free)
async function sendViaResend(order, env) {
  const subject = `🛒 NEW ${order.payment_method.toUpperCase()} Order • ₹${order.amount} • ${order.name}`;
  const recipients = String(env.NOTIFY_EMAIL).split(",").map(e => e.trim()).filter(Boolean);

  const res = await withTimeout(fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.FROM_EMAIL || "Avnideep Orders <orders@resend.dev>",
      to: recipients,
      subject: subject,
      html: buildEmailHtml(order),
      text: buildEmailText(order),
    }),
  }), 5000, "resend");

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return { ok: false, provider: "resend", status: res.status, error: errText.slice(0, 200) };
  }
  return { ok: true, provider: "resend", status: res.status };
}

// MAIN EMAIL FUNCTION - Auto-detects provider based on env vars
async function sendEmail(order, env) {
  if (!env.NOTIFY_EMAIL) {
    return { skipped: true, reason: "no_notify_email" };
  }

  const providers = [
    { key: 'BREVO_API_KEY', fn: sendViaBrevo, name: 'brevo' },
    { key: 'MAILERSEND_API_KEY', fn: sendViaMailerSend, name: 'mailersend' },
    { key: 'WEB3FORMS_KEY', fn: sendViaWeb3Forms, name: 'web3forms' },
    { key: 'RESEND_API_KEY', fn: sendViaResend, name: 'resend' },
  ];

  let lastResult = { skipped: true, reason: "no_email_provider_configured" };

  for (const provider of providers) {
    if (!env[provider.key]) {
      continue;
    }

    try {
      const result = await provider.fn(order, env);
      if (result.ok) {
        return result;
      }
      lastResult = result;
    } catch (err) {
      lastResult = { ok: false, provider: provider.name, error: String(err.message || err) };
    }
  }

  return lastResult;
}

// ============================================================
// 🔷 FACEBOOK CONVERSION API (Server-Side Events)
// Uses shared CAPI utility from _capi.js for consistent event tracking
// ============================================================
async function sendFacebookCAPI(order, env, eventName = 'Purchase', requestUa = '', eventIdOverride = '') {
  try {
    const rawPhone = String(order.phone || '').replace(/[^0-9]/g, '');
    if (!rawPhone) {
      return { skipped: true, reason: 'no_phone_for_matching' };
    }


    const userData = await buildUserData({
      name: order.name,
      phone: order.phone,
      fbp: order.fbp,
      fbc: order.fbc,
      ip: (order.ip_address && order.ip_address !== 'unknown') ? order.ip_address : '',
      ua: order.user_agent || requestUa || '',
      orderId: order.order_id
    });

    const productData = productDataForOrder(order);
    const customData = buildCustomData({
      value: order.amount,
      currency: 'INR',
      orderId: order.order_id,
      contentName: productData.contentName,
      contentType: 'product',
      contentIds: productData.contentIds,
      numItems: productData.numItems,
      contents: productData.contents,
      paymentMethod: order.payment_method,
      status: order.status
    });

    const resolvedEventId = eventIdOverride || String(order.order_id || "");
    console.log(`[CAPILOG] SERVER CAPI: eventName=${eventName} eventId=${resolvedEventId} content_ids=${productData.contentIds.join(',')}`);
    const result = await sendCAPIEvent({
      env,
      eventName: eventName,
      eventId: resolvedEventId,
      userData,
      customData,
      eventSourceUrl: order.page_url || 'https://avnideepayurveda.in/',
      actionSource: 'website',
      timeout: 4000,
      retries: 1
    });

    if (!result) {
      return { ok: false, error: 'meta_credentials_missing' };
    }
    if (result.error) {
      return { ok: false, error: String(result.error) };
    }

    return {
      ok: true,
      events_received: result?.events_received || 0,
      message: result?.events_received ? 'Events sent to Facebook' : 'Unknown response',
    };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

// ============================================================
// 4a️⃣ PURCHASE CAPI IDEMPOTENCY
// Ensures Purchase CAPI is sent exactly once per order_id
// ============================================================

/**
 * Read-only check: has Purchase CAPI already been sent for this order_id?
 * Step 1 in the idempotency flow. Does NOT mark as sent.
 * Returns { canSend: boolean, reason: string }
 */
async function canSendPurchaseCAPI(orderId, env) {
  try {
    const row = await env.DB.prepare(
      'SELECT purchase_capi_sent FROM orders WHERE order_id = ?'
    ).bind(orderId).first();

    if (!row) {
      console.warn('CAPI_CHECK_ORDER_NOT_FOUND', orderId);
      return { canSend: false, reason: 'order_not_found' };
    }

    if (row.purchase_capi_sent === 1) {
      return { canSend: false, reason: 'already_sent' };
    }

    return { canSend: true, reason: 'not_sent' };
  } catch (err) {
    console.error('CAPI_CHECK_FAILED', orderId, err.message);
    // Column might not exist yet (pre-migration) - fail-safe: don't send
    return { canSend: false, reason: 'check_error', error: err.message };
  }
}

/**
 * Mark Purchase CAPI as sent in D1.
 * Step 4 in the idempotency flow - only call AFTER Meta API confirms success.
 * If Meta fails, do NOT call this - keep purchase_capi_sent = 0 for retry.
 */
async function markPurchaseCAPISent(orderId, env) {
  try {
    const markResult = await env.DB.prepare(
      'UPDATE orders SET purchase_capi_sent = 1 WHERE order_id = ? AND (purchase_capi_sent IS NULL OR purchase_capi_sent = 0)'
    ).bind(orderId).run();
    console.log('CAPI_PURCHASE_MARKED_SENT', { order_id: orderId, changes: markResult?.meta?.changes });
  } catch (err) {
    console.error('CAPI_MARK_FAILED', orderId, err.message);
  }
}

// ============================================================
// 5️⃣ GOOGLE SHEETS (Apps Script Web App)
// Saves order to your Google Sheet automatically
// ============================================================
export async function onRequestOptions({ env }) {
  return new Response(null, { status: 204, headers: jsonHeaders(env) });
}

// ============================================================
// MAIN ORDER HANDLER
// ============================================================
export async function onRequestPost({ request, env, waitUntil }) {
  const wu = (typeof waitUntil === 'function') ? waitUntil : (p) => { if (p && typeof p.catch === 'function') p.catch(() => {}); };
  const ip = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";

  // WARN-3 FIX: create the orders table before any query touches it (dedup, D1 write)
  try { await ensureOrdersTable(env); } catch (e) { console.warn("PRE_DEDUP_SCHEMA_FAILED", String(e.message || e).slice(0, 100)); }

  // ============================================================
  // CSRF/ORIGIN CHECK - Prevent external form submissions
  // ============================================================
  const origin = request.headers.get("Origin") || request.headers.get("Referer") || "";
  if (!origin || !orderOriginAllowed(origin, env)) {
    console.warn("CSRF_BLOCKED", { origin, ip });
    return new Response(
      JSON.stringify({ ok: false, error: "Access denied" }),
      { status: 403, headers: jsonHeaders(env) }
    );
  }

  // ============================================================
  // RATE LIMITING - Smart bot protection
  // 30/IP/min threshold. Phone bypass: known phones skip IP limit.
  // Duplicate detection below handles refresh+resubmit gracefully.
  // ============================================================
  if (env.RATE_LIMIT_KV) {
    const now = Date.now();
    const WINDOW_MS = 60000;
    const MAX_REQUESTS = 30;  // 30/IP/min - enough for shared IPs
    // Per-phone quota — this is now the ONLY bound for a known phone, because the
    // IP check is skipped for them (see the phoneBypass branch below).
    const PHONE_WINDOW_MS = 600000;   // 10 minutes
    const PHONE_WINDOW_S = 600;       // KV TTL in seconds (>= PHONE_WINDOW_MS)
    const MAX_PHONE_REQUESTS = 10;    // 10 orders per phone per 10 min

    try {
      // PHONE BYPASS: Check if this phone was seen before (handles refreshes)
      let phoneBypass = false;
      let seenPhone = null;
      try {
        const clonedReq = request.clone();
        const bodyPreview = await clonedReq.json().catch(() => null);
        if (bodyPreview && bodyPreview.phone) {
          const rawPhone = String(bodyPreview.phone).replace(/[^0-9]/g, '');
          if (rawPhone.length >= 10) {
            seenPhone = rawPhone.slice(-10);
            const phoneKey = `seen_phone:${seenPhone}`;
            console.log('[KV-VERIFY] order read', { key: phoneKey, type: 'phone_seen' });
            const phoneSeen = await env.RATE_LIMIT_KV.get(phoneKey).catch(() => null);
            if (phoneSeen === '1') {
              phoneBypass = true;
            }
          }
        }
      } catch (e) {}

      const rateKey = `rate_limit:${ip}`;
      const phoneKey = seenPhone ? `seen_phone:${seenPhone}` : null;

      if (phoneBypass && phoneKey) {
        // BUG FIX — this branch used to be EMPTY. A known phone skipped the IP
        // rate limit and hit no other limit either, so a single phone number
        // could place unlimited orders (and `seen_phone:<phone>` is written by
        // this very code on the first attempt, so it self-armed). Skipping the
        // IP check is still right — a shared mobile/CGNAT IP must not block a
        // genuine returning buyer — but it has to be bounded, so a known phone
        // now gets its own per-phone quota instead of unlimited requests.
        const phoneRateKey = `phone_orders:${seenPhone}`;
        console.log('[KV-VERIFY] order read', { key: phoneRateKey, type: 'phone_quota' });
        const phoneRecord = await env.RATE_LIMIT_KV.get(phoneRateKey, { type: 'json' }).catch(() => null);
        const phoneTimestamps = Array.isArray(phoneRecord?.timestamps)
          ? phoneRecord.timestamps.filter(t => (now - t) < PHONE_WINDOW_MS)
          : [];

        if (phoneTimestamps.length >= MAX_PHONE_REQUESTS) {
          console.log("PHONE_RATE_LIMIT_EXCEEDED", { phone: seenPhone, count: phoneTimestamps.length });
          return new Response(
            JSON.stringify({
              ok: false,
              error: "Too many requests. WhatsApp par order karein: https://wa.me/917060101043",
              retry_after: 60,
              whatsapp: "https://wa.me/917060101043?text=Mujhe order karna hai"
            }),
            { status: 429, headers: jsonHeaders(env) }
          );
        }
        console.log('[KV-VERIFY] order write', { key: phoneRateKey, type: 'phone_quota' });
        phoneTimestamps.push(now);
        await env.RATE_LIMIT_KV.put(phoneRateKey, JSON.stringify({ count: phoneTimestamps.length, timestamps: phoneTimestamps }), { expirationTtl: PHONE_WINDOW_S }).catch(() => {});
      } else {
        // IP-based rate limiting for unknown visitors.
        console.log('[KV-VERIFY] order read', { key: rateKey, type: 'rate_limit' });
        const record = await env.RATE_LIMIT_KV.get(rateKey, { type: 'json' }).catch(() => null);
      const timestamps = Array.isArray(record?.timestamps)
        ? record.timestamps.filter(t => (now - t) < WINDOW_MS)
        : [];

      if (timestamps.length >= MAX_REQUESTS) {
        console.log("RATE_LIMIT_EXCEEDED", { ip, count: timestamps.length });
        return new Response(
          JSON.stringify({
            ok: false,
            error: "Too many requests. WhatsApp par order karein: https://wa.me/917060101043",
            retry_after: 60,
            whatsapp: "https://wa.me/917060101043?text=Mujhe order karna hai"
          }),
          { status: 429, headers: jsonHeaders(env) }
        );
      }
console.log('[KV-VERIFY] order write', { key: rateKey, type: 'rate_limit' });
      
      timestamps.push(now);
      await env.RATE_LIMIT_KV.put(rateKey, JSON.stringify({ count: timestamps.length, timestamps }), { expirationTtl: 120 }).catch(() => {});

        if (phoneKey) {
          await env.RATE_LIMIT_KV.put(phoneKey, '1', { expirationTtl: 3600 }).catch(() => {});
        }
      }
    } catch (rateErr) {
      console.warn("RATE_LIMIT_CHECK_FAILED", String(rateErr.message || rateErr));
    }
}


  try {
    // Step 1: Parse JSON body
    let body;
    try {
      body = await request.json();
    } catch (e) {
      return new Response(
        JSON.stringify({ ok: false, error: "Invalid request body" }),
        { status: 400, headers: jsonHeaders(env) }
      );
    }

    // Step 3: Validate required fields
    const missing = REQUIRED.filter((k) => body[k] === undefined || body[k] === "" || body[k] === null);
    if (missing.length) {
      return new Response(
        JSON.stringify({ ok: false, error: `Missing fields: ${missing.join(", ")}` }),
        { status: 400, headers: jsonHeaders(env) }
      );
    }

    const order = normalizeOrder(body, ip);

    // Step 4a: Reject a tampered client-submitted total BEFORE pricing.
    // The client may omit `amount` (server prices authoritatively), but when it
    // does send one it must be a plausible finite number — not 0/-500/"abc".
    if (body.amount !== undefined && body.amount !== null && body.amount !== "") {
      const clientAmount = Number(body.amount);
      if (!Number.isFinite(clientAmount) || clientAmount < MIN_ORDER_AMOUNT || clientAmount > MAX_ORDER_AMOUNT) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: `Order amount must be between Rs.${MIN_ORDER_AMOUNT} and Rs.${MAX_ORDER_AMOUNT}.`
          }),
          { status: 400, headers: jsonHeaders(env) }
        );
      }
      order.amount = clientAmount;
    }

    // Step 4a-ii: Recompute the total from the product catalogue. This is the
    // single verified figure the summary, the Razorpay gateway and this DB
    // write all agree on; a tampered client amount is ignored. DB prices
    // (admin-managed) win over the bundled fallback. Legacy callers without
    // `items` get a synthetic line built from their product label.
    let verifiedTotals = null;
    let pricedItems = null;
    try {
      const kind = paymentKind(order.payment_method);
      const items = (Array.isArray(body.items) && body.items.length) ? body.items : syntheticItemsFromBody(body);
      const dbPrices = items && items.length ? await loadProductPrices(env) : null;
      const verified = priceItems(items, dbPrices);
      if (verified) {
        const clientAmount = body.amount === undefined || body.amount === null || body.amount === ""
          ? null : Number(body.amount);
        const verifiedTotal = totalFor(kind, verified);
        if (Number.isFinite(clientAmount) && Math.abs(clientAmount - verifiedTotal) > 0.5) {
          console.warn("PRICE_MISMATCH", { order_id: order.order_id, client: clientAmount, verified: verifiedTotal });
        }
        order.amount = verifiedTotal;
        verifiedTotals = verified;
        pricedItems = Array.isArray(items) ? items : null;
      }
    } catch (itemErr) {
      console.warn("ITEM_PRICING_FAILED", String(itemErr.message || itemErr).slice(0, 100));
    }

    // Step 4: Validate phone
    if (!/^[6-9]\d{9}$/.test(order.phone)) {
      return new Response(
        JSON.stringify({ ok: false, error: "कृपया सही 10 अंकों का मोबाइल नंबर दर्ज करें।" }),
        { status: 400, headers: jsonHeaders(env) }
      );
    }

    // Step 4a-iii: WhatsApp OTP gate. When OTP_SHARED_SECRET is set on
    // this deployment (production), an order is accepted only with a
    // proof token the CRM issued after verifying this exact phone via
    // WhatsApp OTP, re-validated server-to-server here. The browser
    // cannot forge it: the token is only minted by the CRM after a
    // correct OTP, and this handler checks it against the CRM, never
    // trusting the client. When the secret is NOT set the gate stays
    // off (transition period only — production must set the secret on
    // both the shop and the CRM, or otp_token checks silently pass).
    // PATCH (payment confirm) deliberately has no gate: the order row
    // already passed it at creation.
    if (env.OTP_SHARED_SECRET) {
      const otpToken = String(body.otp_token || body.otpToken || "").trim();
      if (!otpToken) {
        return new Response(
          JSON.stringify({
            ok: false,
            code: "otp_required",
            error: "Order se pehle WhatsApp par aaya OTP verify karein.",
          }),
          { status: 401, headers: jsonHeaders(env) }
        );
      }
      const otpCheck = await verifyOtpToken(env, otpToken, order.phone);
      if (!otpCheck.ok) {
        return new Response(
          JSON.stringify({
            ok: false,
            code: "otp_invalid",
            error: otpCheck.error || "WhatsApp OTP verification valid nahi hai. Dobara OTP verify karein.",
          }),
          { status: 401, headers: jsonHeaders(env) }
        );
      }
    }

    // Step 4b: Validate the order total.
    // BUG FIX — amount was taken verbatim from the client, so 1, 0, -500,
    // "abc"/NaN and 999999999 were all accepted and saved as real orders.
    // The amount is now computed server-side from the catalogue (see
    // getProductPrice); only its plausibility is checked here.
    const amount = Number(order.amount);
    if (!Number.isFinite(amount)) {
      return new Response(
        JSON.stringify({ ok: false, error: "Invalid order amount." }),
        { status: 400, headers: jsonHeaders(env) }
      );
    }
    if (amount < MIN_ORDER_AMOUNT || amount > MAX_ORDER_AMOUNT) {
      return new Response(
        JSON.stringify({
          ok: false,
          error: `Order amount must be between Rs.${MIN_ORDER_AMOUNT} and Rs.${MAX_ORDER_AMOUNT}.`
        }),
        { status: 400, headers: jsonHeaders(env) }
      );
    }
    order.amount = Math.round(amount * 100) / 100;

    // Step 4c: Payment split + initial state, derived ONLY from the saved
    // admin configuration and the server-verified total.
    //   COD      -> online due 0, COD due = total, pending_collection
    //   advance  -> online due = flat advance (never × qty), COD due = rest,
    //               advance_pending (nothing is marked paid yet)
    //   prepaid  -> online due = total, COD due 0, payment_pending
    // The flat booking advance is an order-level value from the admin config —
    // never multiplied by quantity and never added on top of the total.
    let payCfg;
    try {
      payCfg = await loadPaymentConfig(env);
    } catch (cfgErr) {
      payCfg = null;
    }
    if (!payCfg) {
      return new Response(
        JSON.stringify({ ok: false, error: "Payment configuration unavailable. Please retry." }),
        { status: 503, headers: jsonHeaders(env) }
      );
    }

    const kind = paymentKind(order.payment_method);
    if (kind === "cod" && !payCfg.cod_enabled) {
      return new Response(JSON.stringify({ ok: false, error: "Cash on Delivery is currently unavailable." }), { status: 400, headers: jsonHeaders(env) });
    }
    if (kind === "advance" && !payCfg.advance_enabled) {
      return new Response(JSON.stringify({ ok: false, error: "The advance booking option is currently unavailable." }), { status: 400, headers: jsonHeaders(env) });
    }
    if (kind === "prepaid" && !payCfg.prepaid_enabled) {
      return new Response(JSON.stringify({ ok: false, error: "Online prepaid is currently unavailable." }), { status: 400, headers: jsonHeaders(env) });
    }

    const totalPaise = toPaise(order.amount);
    const split = splitPaymentPaise(kind, order.amount, payCfg.advance_amount);
    const state = initialPaymentState(kind);
    order.payment_method = kind === "prepaid" ? "prepaid" : kind === "advance" ? "advance_cod" : "cod";
    order.amount = fromPaise(totalPaise);
    order.amount_paise = totalPaise;
    // Expected online amount (due, not yet paid) vs verified amount paid.
    order.online_due_paise = split.payNowPaise;
    order.online_due_amount = fromPaise(split.payNowPaise);
    order.online_paid_paise = 0;
    order.online_paid_amount = 0;
    order.advance_amount = 0;
    order.cod_due_paise = split.payLaterPaise;
    order.cod_due = fromPaise(split.payLaterPaise);
    order.payment_status = state.paymentStatus;
    order.status = state.orderStatus;
    order.payment_captured = 0;
    order.config_snapshot = JSON.stringify({
      cod_enabled: payCfg.cod_enabled,
      advance_enabled: payCfg.advance_enabled,
      prepaid_enabled: payCfg.prepaid_enabled,
      default_method: payCfg.default_method,
      advance_amount: payCfg.advance_amount,
    });
    order.pricing_snapshot = JSON.stringify({
      method: order.payment_method,
      items: pricedItems || [],
      totals: verifiedTotals || { cod: order.amount },
      amount_paise: totalPaise,
      online_due_paise: split.payNowPaise,
      cod_due_paise: split.payLaterPaise,
    });

    // Step 5: 🛡️ DUPLICATE DETECTION - Two-layer check
    // Layer 1: Exact order_id match in D1 (handles retries with same ID)
    // Layer 2: Same phone + amount within 30 seconds (handles retries with different IDs)
    let isDup = false;
    let existingOrderId = null;
    try {
      if (env.DB) {
        // LAYER 1: Check if exact order_id already exists in D1 (most reliable)
        if (order.order_id) {
          const idCheck = await env.DB.prepare(
            `SELECT order_id FROM orders WHERE order_id = ?`
          ).bind(order.order_id).first();
          if (idCheck) {
            isDup = true;
            existingOrderId = idCheck.order_id;
            console.log("DUPLICATE_BY_ORDER_ID", { existing: existingOrderId, new: order.order_id });
          }
        }
        
        // Layer 2 (fallback): Phone + amount within 60s (when no KV)
        if (!isDup) {
          const dupResult = await env.DB.prepare(
            `SELECT order_id, amount, created_at FROM orders WHERE phone = ? ORDER BY created_at DESC LIMIT 1`
          ).bind(order.phone).first();
          if (dupResult) {
            const lastTime = new Date(dupResult.created_at).getTime();
            const now = Date.now();
            if (String(dupResult.amount) === String(order.amount) && (now - lastTime) < 30000) {
              isDup = true;
              existingOrderId = dupResult.order_id;
              console.log("DUPLICATE_BY_PHONE_AMOUNT", { existing: existingOrderId, phone: order.phone });
            }
          }
        }
      }
    } catch (dupErr) {
      console.warn("DEDUP_CHECK_FAILED", String(dupErr.message || dupErr));
    }

    // If duplicate detected:
    // - If payment completed (razorpay ids present), UPDATE the existing order with payment info
    // - Otherwise skip processing entirely (prevents duplicate orders / double FB events)
    if (isDup && existingOrderId) {
      // EXACT order_id match (Layer 1) + payment ids present → link the ids to
      // the existing row for webhook reconciliation. NEVER mark it paid here:
      // the browser can POST arbitrary ids. Only the verified PATCH/webhook may
      // move payment_status forward.
      if (order.razorpay_payment_id && existingOrderId === order.order_id) {
        try {
          await env.DB.prepare(
            `UPDATE orders SET
              razorpay_order_id = CASE WHEN razorpay_order_id IS NULL OR razorpay_order_id = '' THEN ? ELSE razorpay_order_id END,
              razorpay_payment_id = CASE WHEN razorpay_payment_id IS NULL OR razorpay_payment_id = '' THEN ? ELSE razorpay_payment_id END,
              razorpay_signature = CASE WHEN razorpay_signature IS NULL OR razorpay_signature = '' THEN ? ELSE razorpay_signature END,
              payment_note = ?,
              updated_at = ?
            WHERE order_id = ?`
          ).bind(
            order.razorpay_order_id || '',
            order.razorpay_payment_id || '',
            order.razorpay_signature || '',
            order.payment_note || '',
            new Date().toISOString(),
            existingOrderId
          ).run();
          console.log("DUP_PAYMENT_LINKED_UNVERIFIED", { existing: existingOrderId, payment_id: order.razorpay_payment_id });
          return new Response(
            JSON.stringify({
              ok: true,
              orderId: existingOrderId,
              duplicate: true,
              updated: true,
              message: "Order exists; payment still awaiting verification",
              channels: { d1: true, facebook_capi: false },
            }),
            { status: 200, headers: jsonHeaders(env) }
          );
        } catch (updErr) {
          console.error("DUP_PAYMENT_UPDATE_FAILED", String(updErr.message || updErr));
        }
      }
      // No payment → true duplicate, skip entirely (prevents duplicate orders / double FB events)
      if (!order.razorpay_payment_id) {
        console.log("DUPLICATE_SKIPPED", { existing: existingOrderId, phone: order.phone });
        return new Response(
          JSON.stringify({
            ok: true,
            orderId: existingOrderId,
            duplicate: true,
            message: "Order already exists",
            channels: { d1: true, facebook_capi: true },
          }),
          { status: 200, headers: jsonHeaders(env) }
        );
      }
      // Payment present but duplicate matched a DIFFERENT order (Layer 2 phone+amount):
      // fall through to saveToD1 — INSERT succeeds since this order_id is free, and the
      // Razorpay webhook reconciles payment_status by razorpay_order_id.
    }

    // Step 6: 🚀 SAVE TO D1 FIRST (source of truth - UNIQUE constraint on order_id)
    // Facebook CAPI only fires AFTER D1 confirms new order, preventing duplicate FB events
    const d1result = await saveToD1(order, env);

    // Only send Facebook CAPI if D1 saved successfully (not a duplicate)
    let facebookCapi = { skipped: true, reason: "d1_not_confirmed" };
    let capiPromise = Promise.resolve();
    if (d1result.ok && !d1result.note?.includes('duplicate')) {
      // Purchase NEVER fires on form submit. It only fires on the thank-you page
      // AFTER payment: COD -> /api/events with matching event_id (dedup), and
      // prepaid/advance -> PATCH /api/order autoConfirm from thank-you.html.
      // Form submit always reports InitiateCheckout (funnel step), all methods.
      capiPromise = (async () => {
        if (!order.ic_event_id) await sendFacebookCAPI(order, env, 'InitiateCheckout', request.headers.get('User-Agent') || '', order.ic_event_id || ''); // the checkout page already relayed this exact event_id to CAPI
      })();
    } else if (d1result.note?.includes('duplicate')) {
      // D1 UNIQUE constraint caught duplicate order_id
      isDup = true;
      existingOrderId = order.order_id;
      console.log("DUPLICATE_BY_D1_UNIQUE", { order_id: order.order_id });
    }
    // Perf: CAPI fires in background so the order response isn't delayed by Meta latency
    if (typeof waitUntil === 'function') waitUntil(capiPromise.catch(() => {}));
    else capiPromise.catch(() => {});

    // Fire Telegram + Email in background — don't block the response
    wu(sendTelegram(order, env).catch(() => {}));
    wu(sendEmail(order, env).catch(() => {}));

    // COD orders are bookable immediately. Prepaid/advance are triggered after
    // the server-verified payment in the PATCH handler below.
    if (d1result.ok && !isDup && order.payment_method === "cod") {
      wu(triggerEkartBooking(env, order.order_id));
    }

    // Placeholder for Telegram + Email (fire-and-forget)
    const telegram = { ok: null, skipped: null, note: "fire-and-forget" };
    const email = { ok: null, skipped: null, note: "fire-and-forget" };

    // Step 7: Log results (visible in Cloudflare logs)
    console.log("ORDER_RESULT", JSON.stringify({
      order_id: order.order_id,
      phone: order.phone,
      payment: order.payment_method,
      amount: order.amount,
      duplicate: isDup,
      channels: { d1: d1result, facebook_capi: facebookCapi },
    }));

    // Step 8: Success only if at least one channel worked
    // Critical channels: D1 + Google Sheets determine order success
    const successCount = [d1result, facebookCapi].filter((c) => c.ok).length;
    const skippedCount = [d1result].filter((c) => c.skipped).length;
    if (!d1result.ok) {
      const errorMessage = "Order save failed. D1 database error. कृपया WhatsApp पर contact करें।";

      return new Response(
        JSON.stringify({
          ok: false,        error: errorMessage,
        debug: { d1: d1result, facebook_capi: facebookCapi },
      }),
        { status: 500, headers: jsonHeaders(env) }
      );
    }

    // ============================================================
    // REFERRAL ATTRIBUTION (Sprint 2) — PRIMARY
    // Reads the avnideep_ref cookie (written by app.v3.js when the
    // visitor arrived via ?ref=CODE) and attributes this order to the
    // partner. Best-effort: never fails or delays the order response.
    // Duplicates, self-referrals and ineligible partners are ignored.
    // ============================================================
    try {
      if (!isDup) {
        const cookieHeader = request.headers.get("Cookie") || "";
        const refCode = parseRefCookie(cookieHeader);
        if (refCode) {
          const attr = await recordOrderAttribution(env, {
            order_id: order.order_id,
            ref_code: refCode,
            customer_mobile: order.phone,
            source: "order_cookie",
            ref_set_at: parseRefTs(cookieHeader),
          });
          console.log("ORDER_ATTRIBUTED", { order_id: order.order_id, ref: refCode, ok: attr.attributed, reason: attr.reason || "ok" });
        }
      }
    } catch (attrErr) {
      console.warn("ATTRIBUTION_FAILED", String(attrErr.message || attrErr).slice(0, 150));
    }

    return new Response(
      JSON.stringify({
        ok: true,
        orderId: order.order_id,
        duplicate: isDup,
        // Server-verified money, so the success page never has to trust a URL
        // amount supplied by the browser.
        amount: order.amount,
        amount_paise: order.amount_paise,
        paymentMethod: order.payment_method,
        paymentStatus: order.payment_status,
        onlineDue: order.online_due_amount,
        onlinePaid: order.online_paid_amount,
        codDue: order.cod_due,
        channels: {
          d1: d1result.ok || false,
          facebook_capi: facebookCapi.ok || false,
        },
        debug: { d1: d1result },
      }),
      { status: 200, headers: jsonHeaders(env) }
    );
  } catch (error) {
    console.error("ORDER_ERROR", error);
    return new Response(
      JSON.stringify({ ok: false, error: error instanceof Error ? error.message : "Server error" }),
      { status: 500, headers: jsonHeaders(env) }
    );
  }
}

// ============================================================
// HEALTH CHECK ENDPOINT (GET /api/order)
// Visit this URL to verify all credentials are set
// ============================================================
export async function onRequestGet({ request, env }) {
  // Public order summary for the success page. The full record (address,
  // phone, notes) is never exposed: order id + matching phone are required so
  // the page can show the server-verified total, online paid and COD due.
  try {
    const url = new URL(request.url);
    const orderId = String(url.searchParams.get("order_id") || "").trim();
    if (orderId) {
      const phone = normalizePhone(url.searchParams.get("phone") || "");
      if (!/^[6-9]\d{9}$/.test(phone)) {
        return new Response(JSON.stringify({ ok: false, error: "phone is required" }), { status: 400, headers: jsonHeaders(env) });
      }
      if (!env?.DB) {
        return new Response(JSON.stringify({ ok: false, error: "Order storage unavailable" }), { status: 503, headers: jsonHeaders(env) });
      }
      const row = await env.DB.prepare(
        "SELECT order_id, amount, product, pricing_snapshot, payment_method, payment_status, status, advance_amount, online_paid_amount, online_due_amount, cod_due, created_at FROM orders WHERE order_id = ? AND phone = ?"
      ).bind(orderId, phone).first();
      if (!row) {
        return new Response(JSON.stringify({ ok: false, error: "Order not found" }), { status: 404, headers: jsonHeaders(env) });
      }
      const productData = productDataForOrder(row);
      return new Response(
        JSON.stringify({
          ok: true,
          order: {
            orderId: row.order_id,
            amount: Number(row.amount) || 0,
            product: productData.contentName,
            contentIds: productData.contentIds,
            numItems: productData.numItems,
            contents: productData.contents,
            paymentMethod: row.payment_method || "cod",
            paymentStatus: row.payment_status || "",
            status: row.status || "",
            onlinePaid: Number(row.online_paid_amount || row.advance_amount) || 0,
            onlineDue: Number(row.online_due_amount) || 0,
            codDue: Number(row.cod_due) || 0,
            createdAt: row.created_at || "",
          },
        }),
        { status: 200, headers: jsonHeaders(env) }
      );
    }
  } catch (e) {
    console.warn("ORDER_SUMMARY_FAILED", String(e.message || e).slice(0, 120));
    return new Response(JSON.stringify({ ok: false, error: "Order lookup failed" }), { status: 500, headers: jsonHeaders(env) });
  }

  return new Response(
    JSON.stringify({
      ok: true,
      message: "Avnideep Order API is running ✅",
      version: "v3",
      env_check: {
        telegram: !!env.TELEGRAM_BOT_TOKEN && !!env.TELEGRAM_CHAT_ID,
        d1: !!env.DB,
        email_provider: !!env.NOTIFY_EMAIL ? (
          env.BREVO_API_KEY ? "brevo (300/day FREE)" :
          env.MAILERSEND_API_KEY ? "mailersend (3000/mo FREE)" :
          env.WEB3FORMS_KEY ? "web3forms (250/day FREE)" :
          env.RESEND_API_KEY ? "resend (100/day FREE)" :
          false
        ) : false,
        facebook_capi: !!env.META_ACCESS_TOKEN && !!env.META_PIXEL_ID,
        rate_limit_kv: !!env.RATE_LIMIT_KV,
        allowed_origin: env.ALLOWED_ORIGIN || "* (not set)",
      },
      time: new Date().toISOString(),
    }, null, 2),
    { status: 200, headers: jsonHeaders(env) }
  );
}

// ============================================================
// 5️⃣ PATCH /api/order - CONFIRM PREPAID PAYMENT WITH UTR
// Called from payment.html after user completes UPI payment
// Updates D1 database, notifies Telegram, sends email
// ============================================================
export async function onRequestPatch({ request, env, waitUntil }) {
  const wu = (typeof waitUntil === 'function') ? waitUntil : (p) => { if (p && typeof p.catch === 'function') p.catch(() => {}); };
  const jsonH = { ...jsonHeaders(env), "Access-Control-Allow-Methods": "POST, OPTIONS, GET, PATCH" };

  // Best-effort: make sure newer columns exist before a PATCH touches them.
  try { await ensureOrdersTable(env); } catch (e) { console.warn("PATCH_SCHEMA_FAILED", String(e.message || e).slice(0, 100)); }

  // CSRF/origin check (mirror of POST) — blocks cross-site form posts.
  const patchOrigin = request.headers.get("Origin") || request.headers.get("Referer") || "";
  if (!patchOrigin || !orderOriginAllowed(patchOrigin, env)) {
    console.warn("PATCH_CSRF_BLOCKED", { origin: patchOrigin });
    return new Response(JSON.stringify({ ok: false, error: "Access denied" }), { status: 403, headers: jsonH });
  }
  
  try {
    let body;
    try {
      body = await request.json();
    } catch (e) {
      return new Response(JSON.stringify({ ok: false, error: "Invalid request body" }), { status: 400, headers: jsonH });
    }
    // request.json() returns null for a literal "null" body (and non-objects for
    // scalars/arrays); reading properties then threw a TypeError -> 500.
    if (!body || typeof body !== "object") {
      return new Response(JSON.stringify({ ok: false, error: "Invalid request body" }), { status: 400, headers: jsonH });
    }
    
    const orderId = String(body.orderId || "").trim();
    if (!orderId) {
      return new Response(JSON.stringify({ ok: false, error: "orderId is required" }), { status: 400, headers: jsonH });
    }

    const utr = String(body.utr || "").trim();
    const name = String(body.name || "").trim();
    const phone = String(body.phone || "").trim();
    const amount = Number(body.amount || 0);
    const autoConfirm = body.autoConfirm === true;
    const newStatus = String(body.status || "").trim();
    const address = String(body.address || "").trim();
    const pincode = String(body.pincode || "").trim();
    const razorpayPaymentId = String(body.razorpay_payment_id || body.razorpayPaymentId || "").trim();
    const razorpayOrderId = String(body.razorpay_order_id || body.razorpayOrderId || "").trim();
    const razorpaySignature = String(body.razorpay_signature || body.razorpaySignature || "").trim();

    // Backward compat: if old-style call (utr present or autoConfirm), use that flow
    const isOldStyle = (utr || autoConfirm) && !newStatus;

    // A request is a "payment confirmation" when it would move the order into a
    // paid state (autoConfirm / utr legacy, or an explicit paid status).
    const PAID_STATUSES = ["paid", "advance_paid", "payment_received", "payment_confirmed"];
    const isPaymentConfirm = PAID_STATUSES.includes(
      String(newStatus || (isOldStyle ? "payment_received" : "")).toLowerCase()
    );

    // 🛡️ PAYMENT-CONFIRM GUARD — this endpoint used to trust the client blindly,
    // so anyone could mark any order paid (and fire Purchase CAPI + notifications)
    // by PATCHing { orderId, autoConfirm:true }. A confirmation now needs either a
    // Razorpay payment that verifies against the gateway, or a row the Razorpay
    // webhook has already verified for this exact payment id.
    if (isPaymentConfirm) {
      let alreadyVerified = false;
      if (env.DB) {
        try {
          const row = await env.DB.prepare(
            "SELECT razorpay_payment_id, webhook_verified FROM orders WHERE order_id = ?"
          ).bind(orderId).first();
          if (row && Number(row.webhook_verified) === 1 && razorpayPaymentId &&
              String(row.razorpay_payment_id || "") === razorpayPaymentId) {
            alreadyVerified = true;
          }
        } catch (e) { console.warn("CONFIRM_LOOKUP_FAILED", String(e.message || e)); }
      }
      const sigOk = alreadyVerified
        ? true
        : await verifyRazorpayPayment(env, razorpayOrderId, razorpayPaymentId, razorpaySignature);
      if (!sigOk) {
        console.warn("PATCH_CONFIRM_REJECTED", { order_id: orderId, has_sig: !!razorpaySignature });
        return new Response(
          JSON.stringify({ ok: false, error: "Payment could not be verified." }),
          { status: 403, headers: jsonH }
        );
      }
      // Anti-replay: a single Razorpay payment must not confirm two orders.
      if (env.DB && razorpayPaymentId) {
        try {
          const clash = await env.DB.prepare(
            "SELECT order_id FROM orders WHERE razorpay_payment_id = ? AND order_id != ?"
          ).bind(razorpayPaymentId, orderId).first();
          if (clash) {
            console.warn("PATCH_CONFIRM_REPLAY", { order_id: orderId, payment_id: razorpayPaymentId });
            return new Response(
              JSON.stringify({ ok: false, error: "Payment already linked to another order." }),
              { status: 409, headers: jsonH }
            );
          }
        } catch (e) {}
      }
    }

    // ============================================================
    // VERIFIED ONLINE PAYMENT — dedicated, idempotent state machine
    // ------------------------------------------------------------
    // Only a server-verified Razorpay payment may reach this branch. The
    // amount is NEVER taken from the request: it is derived from the stored
    // order (method + total + expected online due) and the method's state:
    //   prepaid -> paid, online_paid = total, cod_due = 0
    //   advance -> partially_paid, online_paid = flat advance, cod_due = rest
    //   cod     -> rejected (a COD order has no online payment)
    // ============================================================
    if (isPaymentConfirm) {
      if (!env.DB) {
        return new Response(JSON.stringify({ ok: false, error: "Order storage unavailable" }), { status: 503, headers: jsonH });
      }
      const row = await env.DB.prepare("SELECT * FROM orders WHERE order_id = ?").bind(orderId).first();
      if (!row) {
        return new Response(JSON.stringify({ ok: false, error: "Order not found. Please retry or contact support.", orderId }), { status: 404, headers: jsonH });
      }
      const method = paymentKind(row.payment_method);
      if (method === "cod") {
        return new Response(JSON.stringify({ ok: false, error: "A COD order has no online payment to verify." }), { status: 403, headers: jsonH });
      }
      if (row.razorpay_order_id && razorpayOrderId && String(row.razorpay_order_id) !== razorpayOrderId) {
        console.warn("PATCH_ORDER_MISMATCH", { order_id: orderId });
        return new Response(JSON.stringify({ ok: false, error: "Payment does not belong to this order." }), { status: 409, headers: jsonH });
      }

      const totalPaise = Number(row.amount_paise) > 0
        ? Number(row.amount_paise)
        : toPaise(row.amount);
      // New rows store the expected online due; legacy rows stored it in
      // advance_amount for advance_cod orders.
      const legacyDue = method === "prepaid"
        ? totalPaise
        : toPaise(row.advance_amount || DEFAULT_ADVANCE_AMOUNT);
      const duePaise = Number(row.online_due_paise) > 0 ? Number(row.online_due_paise) : legacyDue;
      const expectedPaidPaise = method === "prepaid" ? totalPaise : Math.min(duePaise, totalPaise);
      const state = verifiedPaymentState(method, fromPaise(totalPaise), fromPaise(expectedPaidPaise));

      const samePayment = !!razorpayPaymentId && String(row.razorpay_payment_id || "") === razorpayPaymentId;
      const alreadyFinal = ["paid", "partially_paid"].includes(String(row.payment_status || ""));
      if (samePayment && alreadyFinal) {
        const alreadyProduct = productDataForOrder(row);
        return new Response(
          JSON.stringify({
            ok: true, orderId, alreadyVerified: true,
            order: {
              amount: fromPaise(totalPaise),
              product: alreadyProduct.contentName,
              contentIds: alreadyProduct.contentIds,
              numItems: alreadyProduct.numItems,
              contents: alreadyProduct.contents,
              paymentStatus: row.payment_status,
              onlinePaid: fromPaise(Number(row.online_paid_paise) || expectedPaidPaise),
              codDue: fromPaise(Number(row.cod_due_paise) || state.codDuePaise)
            },
          }),
          { status: 200, headers: jsonH }
        );
      }
      if (alreadyFinal && !samePayment) {
        return new Response(JSON.stringify({ ok: false, error: "Order already has a verified payment." }), { status: 409, headers: jsonH });
      }

      const upd = await env.DB.prepare(
        `UPDATE orders SET
          razorpay_order_id = ?, razorpay_payment_id = ?, razorpay_signature = ?,
          payment_status = ?, status = ?, payment_captured = ?, webhook_verified = 1,
          amount_paise = ?, online_due_paise = ?, online_due_amount = ?,
          online_paid_paise = ?, online_paid_amount = ?, advance_amount = ?,
          cod_due_paise = ?, cod_due = ?, payment_note = ?, updated_at = ?
        WHERE order_id = ?
          AND (razorpay_payment_id IS NULL OR razorpay_payment_id = '' OR razorpay_payment_id = ?)`
      ).bind(
        razorpayOrderId || row.razorpay_order_id || '',
        razorpayPaymentId,
        razorpaySignature,
        state.paymentStatus,
        state.orderStatus,
        method === "prepaid" ? 1 : 0,
        totalPaise,
        duePaise,
        fromPaise(duePaise),
        state.onlinePaidPaise,
        fromPaise(state.onlinePaidPaise),
        fromPaise(state.onlinePaidPaise),
        state.codDuePaise,
        fromPaise(state.codDuePaise),
        `Razorpay ${razorpayPaymentId} verified (₹${fromPaise(expectedPaidPaise)} ${method === "advance" ? "advance" : "online"})`,
        new Date().toISOString(),
        orderId,
        razorpayPaymentId
      ).run();

      const changes = upd && upd.meta && typeof upd.meta.changes === "number"
        ? upd.meta.changes
        : (upd && upd.success ? 1 : 0);
      if (upd && upd.success === false) {
        return new Response(JSON.stringify({ ok: false, error: "Payment could not be recorded." }), { status: 500, headers: jsonH });
      }
      if (changes === 0) {
        // A concurrent request recorded the same payment first: re-read and
        // return its state instead of charging/recording twice.
        const after = await env.DB.prepare("SELECT * FROM orders WHERE order_id = ?").bind(orderId).first();
        if (after && String(after.razorpay_payment_id || "") === razorpayPaymentId) {
          const afterProduct = productDataForOrder(after);
          return new Response(
            JSON.stringify({
              ok: true,
              orderId,
              alreadyVerified: true,
              order: {
                amount: Number(after.amount) || 0,
                product: afterProduct.contentName,
                contentIds: afterProduct.contentIds,
                numItems: afterProduct.numItems,
                contents: afterProduct.contents,
                paymentStatus: after.payment_status,
                onlinePaid: Number(after.online_paid_amount) || 0,
                codDue: Number(after.cod_due) || 0
              }
            }),
            { status: 200, headers: jsonH }
          );
        }
        return new Response(JSON.stringify({ ok: false, error: "Payment already linked to another order or state." }), { status: 409, headers: jsonH });
      }

      const dbOrder = await env.DB.prepare("SELECT * FROM orders WHERE order_id = ?").bind(orderId).first();
      wu(sendTelegram(dbOrder, env).catch(() => {}));
      wu(sendEmail(dbOrder, env).catch(() => {}));
      wu(triggerEkartBooking(env, orderId));
      wu((async () => {
        try {
          const capiCheck = await canSendPurchaseCAPI(orderId, env);
          if (capiCheck.canSend) {
            const capiResult = await sendFacebookCAPI(dbOrder, env, 'Purchase', request.headers.get('User-Agent') || '');
            if (capiResult && capiResult.ok) await markPurchaseCAPISent(orderId, env);
          }
        } catch (e) { console.warn("CAPI_PATCH_FAILED", String(e.message || e)); }
      })());

      const verifiedProduct = productDataForOrder(row);
      return new Response(
        JSON.stringify({
          ok: true,
          orderId,
          message: method === "advance" ? "Advance verified — balance due on delivery" : "Payment verified ✅",
          order: {
            amount: fromPaise(totalPaise),
            product: verifiedProduct.contentName,
            contentIds: verifiedProduct.contentIds,
            numItems: verifiedProduct.numItems,
            contents: verifiedProduct.contents,
            paymentMethod: row.payment_method,
            paymentStatus: state.paymentStatus,
            onlinePaid: fromPaise(state.onlinePaidPaise),
            codDue: fromPaise(state.codDuePaise),
          },
        }),
        { status: 200, headers: jsonH }
      );
    }

    // Build ORDER BY UPDATE clause dynamically
    const setClauses = [];
    const bindValues = [];
    
    if (isOldStyle) {
      // Backward compat: set utr + payment_received status
      setClauses.push("utr = ?", "status = ?");
      bindValues.push(utr, "payment_received");
    } else {
      if (newStatus) {
        setClauses.push("status = ?");
        bindValues.push(newStatus);
      }
      if (address) {
        setClauses.push("address = ?");
        bindValues.push(address);
      }
      if (pincode) {
        setClauses.push("pincode = ?");
        bindValues.push(pincode);
      }
      if (razorpayPaymentId) {
        setClauses.push("payment_note = ?");
        bindValues.push("Razorpay Payment ID: " + razorpayPaymentId);
      }
      if (razorpayOrderId) {
        setClauses.push("razorpay_order_id = ?");
        bindValues.push(razorpayOrderId);
      }
      if (razorpayPaymentId) {
        setClauses.push("razorpay_payment_id = ?");
        bindValues.push(razorpayPaymentId);
      }
      if (razorpaySignature) {
        setClauses.push("razorpay_signature = ?");
        bindValues.push(razorpaySignature);
      }
    }
    
    if (setClauses.length === 0) {
      return new Response(JSON.stringify({ ok: false, error: "No fields to update. Send status, address, pincode, or utr." }), { status: 400, headers: jsonH });
    }
    
    // Update D1
    let d1UpdateOk = false;
    let dbOrder = null;
    try {
      if (env.DB) {
        bindValues.push(orderId);
        const updateRes = await env.DB.prepare(
          `UPDATE orders SET ${setClauses.join(", ")} WHERE order_id = ?`
        ).bind(...bindValues).run();
        // success=true even with 0 matched rows — check meta.changes so a
        // confirm for a never-saved order does NOT report ok / fire notifications
        const changed = updateRes && updateRes.meta && typeof updateRes.meta.changes === "number"
          ? updateRes.meta.changes
          : (updateRes && updateRes.success ? 1 : 0);
        d1UpdateOk = updateRes.success && changed > 0;
        
        // Fetch updated order for notifications
        dbOrder = await env.DB.prepare("SELECT * FROM orders WHERE order_id = ?").bind(orderId).first();
      }
    } catch (e) {
      console.warn("D1_PATCH_FAILED", String(e.message || e));
    }
    
    if (!dbOrder) {
      // Build minimal order from request body
      dbOrder = {
        order_id: orderId,
        name: name || "Customer",
        phone: phone || "Unknown",
        pincode: pincode || "",
        address: address || "",
        payment_method: body.paymentMethod || (body.amount === 100 ? "advance_cod" : "prepaid"),
        amount: amount || 1250,
        product: body.product || "Avnideep 6Pro Shilajit Capsules",
        status: isOldStyle ? "payment_received" : (newStatus || "updated"),
        page_url: body.pageUrl || "",
        utr: utr || "",
        payment_note: razorpayPaymentId ? "Razorpay Payment ID: " + razorpayPaymentId : "",
        created_at: new Date().toISOString(),
        ip_address: request.headers.get("CF-Connecting-IP") || "unknown",
        user_agent: "",
        fbp: body.fbp || "",
        fbc: body.fbc || "",
      };
    }
    
    // Determine if this is a payment confirmation (send notifications)
    // NOTE: isPaymentConfirm was already computed and verified up-front by the guard.
    
    if (isPaymentConfirm && d1UpdateOk) {
      // Send Telegram + Email in background
      wu(sendTelegram(dbOrder, env).catch(() => {}));
      wu(sendEmail(dbOrder, env).catch(() => {}));
      
      // Send Facebook Purchase CAPI (idempotent)
      wu((async () => {
        try {
          const capiCheck = await canSendPurchaseCAPI(orderId, env);
          if (capiCheck.canSend) {
            const capiResult = await sendFacebookCAPI(dbOrder, env, 'Purchase', request.headers.get('User-Agent') || '');
            if (capiResult && capiResult.ok) {
              await markPurchaseCAPISent(orderId, env);
            }
          }
        } catch(e) {
          console.warn("CAPI_PATCH_FAILED", String(e.message || e));
        }
      })());
    }
    
    if (isPaymentConfirm && !d1UpdateOk && env.DB) {
      // Payment succeeded but no order row exists (fire-and-forget POST never
      // landed). Don't fake success — frontend retries, admin sees the failure.
      // (PATCH is fire-and-forget from thank-you page, so no UX impact.)
      return new Response(
        JSON.stringify({ ok: false, error: "Order not found. Please retry or contact support.", orderId: orderId }),
        { status: 404, headers: jsonH }
      );
    }

    // Lead-quality feedback: dashboard ne status delivered / confirmed /
    // cancelled / rto / returned / refunded kiya hai to wahi signal Meta
    // ko CRM stage event (ConvertedLead / QualifiedLead / DisqualifiedLead)
    // ke roop me bhejo, taaki Meta fake vs sahi leads ka pattern seekhe.
    // Sirf real D1 row par chalta hai (fallback body-object par nahi), aur
    // sendLeadQualityToMeta khud idempotent hai (same stage dobara nahi jata).
    if (!isOldStyle && d1UpdateOk && env.DB && dbOrder) {
      const patchQuality = qualityFromStatus(newStatus);
      if (patchQuality) {
        wu(sendLeadQualityToMeta(dbOrder, { quality: patchQuality, env }).catch(() => {}));
      }
    }

    return new Response(
      JSON.stringify({
        ok: true,
        orderId: orderId,
        message: isPaymentConfirm ? "Payment confirmed ✅" : "Order updated ✅",
        updated: setClauses.map(c => c.split(" = ")[0]),
      }),
      { status: 200, headers: jsonH }
    );
  } catch (error) {
    console.error("PATCH_ERROR", error);
    return new Response(
      JSON.stringify({ ok: false, error: error instanceof Error ? error.message : "Server error" }),
      { status: 500, headers: jsonHeaders(env) }
    );
  }
}
