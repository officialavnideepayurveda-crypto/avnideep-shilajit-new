/**
 * /api/events - Server-side Facebook CAPI event tracking endpoint
 * Called by app.js (client-side) to forward events with matching event_id for dedup
 * Supports: ViewContent, Lead, InitiateCheckout, Purchase
 */

import { sendCAPIEvent, buildUserData, buildCustomData } from './_capi';

const corsHeaders = {
  // No credentials are used here; "*" + Allow-Credentials is an invalid combo
  // that browsers reject for credentialed requests.
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400'
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

const ALLOWED_EVENTS = new Set([
  'PageView', 'ViewContent', 'Lead', 'Contact', 'AddToCart',
  'InitiateCheckout', 'AddPaymentInfo', 'Purchase'
]);
const SAFE_ID = /^[A-Za-z0-9._:-]{1,120}$/;

function allowedHosts(env) {
  const hosts = ['avnideepayurveda.in'];
  try {
    if (env.ALLOWED_ORIGIN) hosts.push(new URL(env.ALLOWED_ORIGIN).hostname.toLowerCase());
  } catch (e) {}
  // Preview/staging domains must opt in explicitly; otherwise only the
  // production domain can relay events into the production dataset.
  if (env.ALLOW_STAGING === '1') {
    hosts.push('localhost', '127.0.0.1', 'avnideep-shilajit-new.pages.dev');
  }
  return [...new Set(hosts.filter(Boolean))];
}

function hostAllowed(host, env) {
  const h = String(host || '').toLowerCase();
  return allowedHosts(env).some((allowed) => h === allowed || h.endsWith('.' + allowed));
}

export async function onRequestPost(context) {
  const { request, env, waitUntil } = context;

  // Origin validation - this relay is browser-only, so a missing Origin is
  // not a trusted server call. Compare hostnames exactly (plus owned
  // subdomains) so "avnideepayurveda.in.evil.com" cannot pass.
  const origin = request.headers.get('Origin') || request.headers.get('Referer') || '';
  if (!origin) {
    return new Response(JSON.stringify({ error: 'Origin required' }), {
      status: 403,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
  let originHost = '';
  try {
    originHost = new URL(origin).hostname.toLowerCase();
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Invalid origin' }), {
      status: 403,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
  if (!hostAllowed(originHost, env)) {
    return new Response(JSON.stringify({ error: 'Invalid origin' }), {
      status: 403,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  // Per-IP throttle so the CAPI relay cannot be flooded from one client.
  const throttleIp = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown';
  if (env.RATE_LIMIT_KV) {
    try {
      const bucket = Math.floor(Date.now() / 60000);
      const rlKey = 'capi_rl_' + throttleIp + '_' + bucket;
      const seen = parseInt((await env.RATE_LIMIT_KV.get(rlKey)) || '0', 10);
      if (seen >= 120) {
        return new Response(JSON.stringify({ error: 'Too many events' }), {
          status: 429,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
      await env.RATE_LIMIT_KV.put(rlKey, String(seen + 1), { expirationTtl: 120 }).catch(() => {});
    } catch (e) {}
  }

  try {
    const body = await request.json();
    const user_data = body.user_data;
    const custom_data = body.custom_data;
    const event_name = String(body.event_name || '').trim();
    const event_id = String(body.event_id || '').trim();
    // Do NOT log raw user_data - it carries plaintext customer name/phone.
    console.log(`[CAPILOG] BROWSER CAPI RECEIVED: event_name=${event_name} event_id=${event_id}`);

    // Validate required fields
    if (!event_name) {
      return jsonResponse({ error: 'event_name is required' }, 400);
    }
    if (!ALLOWED_EVENTS.has(event_name)) {
      return jsonResponse({ error: 'event_name not allowed' }, 400);
    }
    if (!event_id) {
      return jsonResponse({ error: 'event_id is required for dedup' }, 400);
    }
    if (!SAFE_ID.test(event_id)) {
      return jsonResponse({ error: 'Invalid event_id' }, 400);
    }

    const orderId = String(custom_data?.order_id || '').trim();
    if (orderId && !SAFE_ID.test(orderId)) {
      return jsonResponse({ error: 'Invalid order_id' }, 400);
    }

    // A Purchase relayed from the browser is only trusted for an existing COD
    // order. Prepaid/advance purchases are sent by the verified server PATCH,
    // never by this public endpoint.
    if (event_name === 'Purchase') {
      if (!orderId) {
        return jsonResponse({ error: 'order_id is required for Purchase' }, 400);
      }
      if (!env?.DB) {
        return jsonResponse({ error: 'Order storage unavailable' }, 503);
      }
      const row = await env.DB.prepare(
        'SELECT payment_method, status FROM orders WHERE order_id = ?'
      ).bind(orderId).first();
      if (!row) {
        return jsonResponse({ error: 'Order not found' }, 403);
      }
      const method = String(row.payment_method || '').toLowerCase();
      const status = String(row.status || '').toLowerCase();
      if (method !== 'cod' || ['cancelled', 'canceled', 'refunded', 'failed'].includes(status)) {
        return jsonResponse({ error: 'Order is not eligible for browser Purchase' }, 403);
      }
    }

    let event_source_url = String(body.event_source_url || '');
    try {
      const src = new URL(event_source_url);
      if (!hostAllowed(src.hostname, env)) event_source_url = '';
    } catch (e) {
      event_source_url = '';
    }

    // Build user_data with hashed PII
    // Prefer client_user_agent from request body (sent by browser JS),
    // fall back to User-Agent header for server-to-server calls
    const userUa = user_data?.client_user_agent || request.headers.get('User-Agent') || '';
    const userIp = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || '';

    // If the browser had not set _fbc yet (pixel script deferred), rebuild it
    // from the fbclid on the landing URL so ad clicks still attribute.
    let fbc = user_data?.fbc || '';
    if (!fbc && event_source_url) {
      try {
        const fbclid = new URL(event_source_url).searchParams.get('fbclid');
        if (fbclid) fbc = 'fb.1.' + Date.now() + '.' + fbclid;
      } catch (e) {}
    }

    const userData = await buildUserData({
      name: user_data?.name,
      phone: user_data?.phone,
      fbp: user_data?.fbp,
      fbc: fbc,
      ip: userIp,
      ua: userUa,
      orderId: custom_data?.order_id
    });

    // Build custom_data. PageView has no product payload — sending a default
    // SKU there would wrongly attribute every page view to a product.
    const metaCustomData = event_name === 'PageView' ? {} : buildCustomData({
      value: custom_data?.value,
      currency: custom_data?.currency || 'INR',
      orderId: custom_data?.order_id,
      contentName: custom_data?.content_name,
      contentType: custom_data?.content_type,
      // Lowercase + pack->single so relayed events match the catalog ids
      // exactly (catalog carries only -001 items; see order.js skuForItem).
      contentIds: Array.isArray(custom_data?.content_ids)
        ? custom_data.content_ids.map((id) => String(id).toLowerCase().replace(/-00[23]$/, '-001'))
        : custom_data?.content_ids,
      numItems: custom_data?.num_items,
      contents: Array.isArray(custom_data?.contents)
        ? custom_data.contents.map((c) => (c && c.id ? { ...c, id: String(c.id).toLowerCase().replace(/-00[23]$/, '-001') } : c))
        : custom_data?.contents,
      contentCategory: custom_data?.content_category,
      searchString: custom_data?.search_string,
      paymentMethod: custom_data?.payment_method,
      status: custom_data?.status
    });

    // Perf: send to Meta CAPI in background (waitUntil) so we respond instantly.
    // The browser already fire-and-forgets this call; no client depends on the response body.
    const capiPromise = sendCAPIEvent({
      env,
      eventName: event_name,
      eventId: event_id,
      userData,
      customData: metaCustomData,
      eventSourceUrl: event_source_url || '',
      actionSource: 'website',
      timeout: 4000,
      retries: 1
    });
    // Never mutate order state from this public relay. The verified server
    // PATCH/webhook owns purchase_capi_sent; allowing the browser to flip it
    // let an unauthenticated caller suppress the real Purchase event.
    if (typeof waitUntil === 'function') {
      waitUntil(capiPromise.catch(() => {}));
    } else {
      capiPromise.catch(() => {});
    }

    return jsonResponse({
      success: true,
      event_name,
      event_id,
      meta_response: { ok: true, background: true }
    });
  } catch (err) {
    console.error('Events API error:', err.message);
    return jsonResponse({ error: err.message }, 500);
  }
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders });
}
