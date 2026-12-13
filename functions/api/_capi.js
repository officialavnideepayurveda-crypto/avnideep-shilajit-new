/**
 * Facebook Conversion API (CAPI) Utility Module
 * Handles sending server-side events to Meta/Facebook
 * with SHA-256 hashing for PII data
 */

// ============================================================
// SHA-256 Hashing using Web Crypto API (Cloudflare Workers native)
// ============================================================
async function sha256(str) {
  const encoder = new TextEncoder();
  const data = encoder.encode(str);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// ============================================================
// Normalize + hash a phone number for Meta.
// Meta expects digits only, including the country code and WITHOUT a leading
// plus (e.g. 919876543210), so hash '91' + the last 10 digits.
// ============================================================
export async function hashPhone(phone) {
  if (!phone) return '';
  const cleaned = String(phone).replace(/[^0-9]/g, '');
  if (!cleaned) return '';
  const last10 = cleaned.length >= 10 ? cleaned.slice(-10) : cleaned;
  return sha256('91' + last10);
}

// ============================================================
// Normalize and hash user data for Facebook CAPI
// ============================================================
async function buildUserData({ name, phone, email, fbp, fbc, ip, ua, orderId, leadId }) {
  const userData = {};

  // Hash phone number (remove non-digits, normalize to E.164)
  if (phone) {
    const ph = await hashPhone(phone);
    if (ph) userData.ph = ph;
  }

  // Hash email (lowercase, trimmed) — Meta recommends hashing all PII
  if (email) {
    userData.em = await sha256(String(email).trim().toLowerCase());
  }

  // Two-letter country code, hashed per Meta's user_data requirements
  userData.country = await sha256('in');

  // Hash name (lowercase, trim)
  if (name) {
    const cleanName = String(name).trim().toLowerCase();
    // Split first and last name
    const parts = cleanName.split(/\s+/);
    if (parts.length >= 2) {
      userData.fn = await sha256(parts[0]);
      userData.ln = await sha256(parts.slice(1).join(' '));
    } else {
      userData.fn = await sha256(cleanName);
    }
  }

  // External ID (order ID for dedup)
  if (orderId) {
    userData.external_id = await sha256(String(orderId));
  }

  // Meta Lead Ads (Instant Forms) CRM events carry the raw lead_id.
  if (leadId) {
    userData.lead_id = String(leadId);
  }

  // Browser cookies
  if (fbp) userData.fbp = fbp;
  if (fbc) userData.fbc = fbc;

  // IP and User Agent (not hashed per Meta's requirements)
  if (ip && ip !== 'unknown') {
    userData.client_ip_address = ip;
  }
  if (ua) {
    userData.client_user_agent = ua;
  }

  return userData;
}

// ============================================================
// Build custom data object for the event
// ============================================================
function buildCustomData({ value, currency = 'INR', orderId, contentName, contentType, contentIds, numItems, contents, contentCategory, searchString, paymentMethod, status, leadEventSource, eventSource, lifecycleStageName, leadScore, disqualifyingReason, disqualifyingGroup, qualifyingGroup }) {
  const customData = {
    value: Number(value) || 0,
    currency,
    content_name: contentName || 'AVN-6PRO-001',
    content_type: contentType || 'product',
  };

  if (orderId) {
    customData.order_id = String(orderId);
  }

  // Catalogue fields matter for Advantage+ / dynamic ads matching. Only add
  // them when present so existing callers keep the exact same payload.
  if (Array.isArray(contentIds) && contentIds.length) {
    customData.content_ids = contentIds.map((id) => String(id));
  }
  if (numItems !== undefined && numItems !== null && numItems !== '') {
    customData.num_items = Number(numItems) || 0;
  }
  if (Array.isArray(contents) && contents.length) {
    customData.contents = contents;
  }
  if (contentCategory) customData.content_category = String(contentCategory);
  if (searchString) customData.search_string = String(searchString);
  if (paymentMethod) customData.payment_method = String(paymentMethod);
  if (status) customData.status = String(status);

  // CRM / lead-quality stage fields (Meta Conversions API for CRM).
  // Only added when present, so existing website events are unchanged.
  if (leadEventSource) customData.lead_event_source = String(leadEventSource);
  if (eventSource) customData.event_source = String(eventSource);
  if (lifecycleStageName) customData.lifecycle_stage_name = String(lifecycleStageName);
  if (leadScore !== undefined && leadScore !== null && leadScore !== '') customData.lead_score = Number(leadScore);
  if (disqualifyingReason) customData.disqualifying_reason = String(disqualifyingReason);
  if (disqualifyingGroup) customData.disqualifying_group = String(disqualifyingGroup);
  if (qualifyingGroup) customData.qualifying_group = String(qualifyingGroup);

  return customData;
}

// ============================================================
// Send event to Facebook/Meta Conversion API
// ============================================================
async function sendCAPIEvent({
  env,
  eventName,
  eventId,
  userData,
  customData,
  eventSourceUrl = '',
  actionSource = 'website',
  timeout = 4000,
  retries = 1
}) {
  if (!env.META_ACCESS_TOKEN || !env.META_PIXEL_ID) {
    return null;
  }

  const pixelId = env.META_PIXEL_ID;
  const accessToken = env.META_ACCESS_TOKEN;
  // Default stays v22.0 (known-good on the live funnel). New-pixel setup
  // ke time META_GRAPH_VERSION secret set karke naya version Test Events
  // me verify karo (capi-diag.js v26.0 use karta hai) — fail ho to secret
  // hata dene se v22.0 par wapas aa jata hai.
  const apiVersion = String(env.META_GRAPH_VERSION || 'v22.0').replace(/[^a-z0-9.]/gi, '') || 'v22.0';
  // Send the token in the Authorization header, never in the URL/query string.
  const url = `https://graph.facebook.com/${apiVersion}/${pixelId}/events`;

  const payload = {
    data: [{
      event_name: eventName,
      event_time: Math.floor(Date.now() / 1000),
      event_id: eventId,
      event_source_url: eventSourceUrl,
      action_source: actionSource,
      user_data: userData,
      custom_data: customData,
    }],
    test_event_code: env.META_TEST_EVENT_CODE || '',
  };

  // Remove empty test event code
  if (!payload.test_event_code) {
    delete payload.test_event_code;
  }

  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeout);

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      const responseData = await response.json().catch(() => ({}));
      console.log(`[CAPI] ${eventName} (${eventId}) attempt ${attempt + 1}: ${response.status}`, JSON.stringify(responseData));

      const received = Number(responseData?.events_received);
      if (response.ok && received > 0) {
        return {
          ok: true,
          events_received: received,
          fbtrace_id: responseData?.fbtrace_id || '',
        };
      }

      // A 200 with events_received:0 means Meta accepted the HTTP call but did
      // not accept the event (e.g. blocked data source / bad payload). Treating
      // that as success is how Purchase failures were silently hidden.
      if (response.ok) {
        lastError = `Meta received ${received || 0} events`;
        break;
      }

      // Rate limited? Wait and retry
      if (response.status === 429 && attempt < retries) {
        const retryAfter = parseInt(response.headers.get('Retry-After') || '5', 10);
        await new Promise(r => setTimeout(r, retryAfter * 1000));
        continue;
      }

      lastError = `Meta API error: ${response.status} - ${JSON.stringify(responseData).slice(0, 200)}`;

      // Non-retryable errors
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        break;
      }
    } catch (err) {
      lastError = String(err.message || err);
      if (err.name === 'AbortError') {
        lastError = 'Request timeout';
      }
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
  }

  return { ok: false, error: lastError || 'Failed after retries' };
}

export { sendCAPIEvent, buildUserData, buildCustomData };
