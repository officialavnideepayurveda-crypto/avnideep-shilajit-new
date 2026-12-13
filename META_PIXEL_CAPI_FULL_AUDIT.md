# Meta Pixel + Conversions API Audit

**Site:** Avnideep Ayurveda / Avnideep Shilajit  
**Audit date:** 2026-11-04  
**Audit type:** Read-only source, configuration, and observed-events audit  
**Pixel/Dataset ID:** `41240566452194167`  
**Business Manager ID:** `966390764330818`  
**Dataset classification:** Health & Wellness Condition  
**Report location:** project root, `META_PIXEL_CAPI_FULL_AUDIT.md`

> All file paths below are relative to the project root.  
> No source files, Meta settings, production secrets, or customer records were changed.  
> No test purchases or test events were sent to Meta during this audit.

---

## 1. Executive Summary

Meta tracking is implemented across the site and the Conversions API (CAPI) connection is live, but the current Purchase data is **not reliable enough to be used as the primary optimization or reporting signal** without fixes.

The most serious issues are:

1. **Fake Purchase events are possible from the thank-you page.**
   - Any URL containing `razorpay_payment_id` fires a browser Purchase, even without a valid internal `order_id`.
   - Any URL containing `method=cod` plus an arbitrary `order_id` fires both a browser Purchase and a server-side CAPI Purchase, without checking that the order exists.
   - `tests/tracking.test.js:434-451` explicitly encodes this behavior: the test is named “should NOT fire Purchase…” but asserts `shouldTrackPurchase === true`.

2. **`/api/events` is an unauthenticated CAPI relay.**
   - It accepts arbitrary `event_name`, `event_id`, `custom_data`, and `user_data`.
   - Requests without an `Origin`/`Referer` header bypass the origin check.
   - A caller can send a Purchase with any `order_id` and cause `orders.purchase_capi_sent` to be set, suppressing the legitimate server-side Purchase later.

3. **Purchase fires before server verification.**
   - `thank-you.html` fires Purchase before the `PATCH /api/order` verification completes.
   - If verification fails, the page displays “Payment verification pending”, but the Purchase has already been counted.

4. **Legitimate Purchases are also missing in important cases.**
   - If a prepaid customer pays but closes the page before the thank-you `PATCH`, the Razorpay webhook updates the order but sends no Purchase CAPI.
   - If a COD customer never reaches the thank-you page, no Purchase is sent.
   - `duplicate=true` suppresses Purchase even if the first attempt never fired.

5. **Product attribution is wrong for non-Shilajit and pack orders.**
   - Server CAPI always sends `content_name: "AVN-6PRO-001"`.
   - The thank-you page always sends Shilajit content data, even for hair oil, pain oil, or balm.
   - Catalog IDs are lowercase (`avn-6pro-001`) while Pixel/CAPI sends uppercase (`AVN-6PRO-001`).
   - Pack SKUs (`AVN-6PRO-002`, `AVN-OIL-002`, etc.) and mixed-cart `AVN-CART` are not in the catalog feed.

6. **Privacy and consent are not aligned with the actual data flow.**
   - The Pixel fires on page load with no consent banner.
   - The privacy policy says data is shared only with delivery partners, payment processors, and legal authorities, and “nowhere else” — while Meta, Telegram, Google Sheets, Truecaller, and Google Customer Reviews also receive data.
   - The thank-you URL contains name, phone, address, pincode, and city; the page is cacheable and the PII remains in the initial request/CDN logs.

**What is working well:**

- A single Pixel ID is used across active pages.
- `meta-track.js` passes `eventID` in the correct fourth argument to `fbq`.
- Browser and server Purchase events are intended to share `event_id = order_id`.
- PII is hashed server-side before CAPI, and raw PII is not sent to the browser Pixel.
- `_fbp`/`_fbc` are captured and `fbc` can be rebuilt from `fbclid`.
- Server Purchase is guarded by a D1 idempotency flag and is sent only after verified payment.
- CAPI has timeout and retry handling.
- The active pages do not currently load GTM, and no second active Pixel was found.
- Localhost is disabled in `meta-track.js`.

**Bottom line:** The foundation is good, but the Purchase signal is currently vulnerable to both inflation and under-counting, and product/catalog data is too weak for reliable catalog or Advantage+ optimization. Fix the fake-purchase and relay issues first, then close the missing-Purchase paths, then repair product data, then address Meta restrictions and privacy.

---

## 2. Scope, Sources, and Limitations

### 2.1 Sources reviewed

- `assets/meta-track.js`
- `functions/api/_capi.js`
- `functions/api/events.js`
- `functions/api/order.js`
- `functions/api/razorpay-webhook.js`
- `functions/api/config.js`
- `functions/api/leads.js`
- `functions/api/truecaller.js`
- `functions/_middleware.js`
- `index.html`, `thank-you.html`, `payment.html`
- `shilajit/index.html`, `shilajit/app-shilajit.v3.js`
- `hair-oil/index.html`, `hair-oil/app-hairoil.v3.js`
- `herbal-balm/index.html`, `herbal-balm/app-balm.v3.js`
- `pain-oil/index.html`, `pain-oil/app-oil.v3.js`
- `assets/cart.js`
- `privacy-policy.html`
- `_headers`, `_redirects`, `_routes.json`, `wrangler.jsonc`, `.gitignore`
- `gtm-container.json/GTM-N6NFBQR7_workspace29.json`
- `meta-catalog-feed.csv`
- `tests/tracking.test.js`, `tests/capi.test.js`, `tests/order-api.test.js`
- Legacy/ignored assets under `pain oil zip/`

### 2.2 Observed Events Manager facts (owner-provided)

These are treated as observed evidence, not independently re-queried:

- PageView, ViewContent, InitiateCheckout, and Purchase are active.
- AddToCart and Lead show “No recent activity”.
- InitiateCheckout is active with a warning indicator.
- Purchase totals: 24 total, 3 browser, 18 direct CAPI, 3 CAPI with Meta.
- Purchase last received 5 days ago.
- CAPI last received 3 hours ago.
- TestFetch, TestImg, and AddPaymentInfo are blocked by Meta.
- No confirmed events were listed in the event status dialog.
- Purchase deduplication previously displayed “Still parsing your data.”

### 2.3 What could not be verified

- Production Cloudflare secrets and variables: `META_ACCESS_TOKEN`, `META_PIXEL_ID`, `META_TEST_EVENT_CODE`, Razorpay secrets, admin API secrets.
- Live Meta Events Manager, Graph API responses, event match quality, dedup results, restriction eligibility, custom audience permissions, and Purchase optimization permissions.
- D1 order data, `purchase_capi_sent` values, payment statuses, refunds, and cancellations.
- The external admin worker (`avnideep-admin-api...workers.dev`) and its COD confirmation workflow.
- Actual deployed HTML/JS versus the local repository.
- Browser network traces and Cloudflare logs.
- GTM publish state and whether the exported GTM container is live.

### 2.4 Finding labels

- **Confirmed:** Directly verified in source, tests, or observed Events Manager output.
- **Code-derived:** Follows directly from the code path; high confidence, but production behavior may differ if deployed code differs.
- **Hypothesis:** A plausible explanation that requires Meta/Events Manager/D1 evidence.
- **Unknown:** Cannot be determined from the repository.

---

## 3. Current Tracking Architecture

### 3.1 Page-level map

| Page / flow | Pixel loading | Browser events | Server CAPI path |
|---|---|---|---|
| Homepage `/` | `meta-track.js` in head, plus fallback | PageView, ViewContent (`AVN-HOME`), AddToCart, InitiateCheckout, AddPaymentInfo, Contact, Lead | `/api/events` relay for PageView/ViewContent/AddToCart/InitiateCheckout/AddPaymentInfo/Contact/Lead; `/api/order` for InitiateCheckout and verified Purchase |
| Product pages (`/shilajit/`, `/hair-oil/`, `/herbal-balm/`, `/pain-oil/`) | `meta-track.js` plus page-local `sendCAPIEvent()` helper | PageView, ViewContent, AddToCart, InitiateCheckout, AddPaymentInfo, Contact, Lead | Page-local `/api/events` for ViewContent/InitiateCheckout; `/api/order` for InitiateCheckout and verified Purchase |
| Cart drawer | `meta-track.js` | AddToCart, InitiateCheckout | `/api/events` relay |
| Checkout popup / order submit | `meta-track.js` | Lead; server InitiateCheckout | `/api/order` POST |
| Thank-you page | `meta-track.js` plus fallback | PageView, Purchase | COD: `/api/events` relay; prepaid/advance: `/api/order` PATCH |
| `payment.html` (legacy) | `meta-track.js` plus fallback | PageView, InitiateCheckout | `/api/events` relay; no Purchase |

### 3.2 Server endpoints

- `POST /api/events` — browser-to-server CAPI relay (`functions/api/events.js`).
- `POST /api/order` — creates orders and sends InitiateCheckout CAPI (`functions/api/order.js:1522`).
- `PATCH /api/order` — verifies Razorpay payment and sends Purchase CAPI (`functions/api/order.js:1926`, `:2051`).
- `POST /api/razorpay-webhook` — updates payment/refund state; sends no Meta events.
- `GET /api/config` — returns the configured Pixel ID.
- `POST /api/leads` — saves Truecaller leads to D1; sends no Meta events.
- `POST /api/truecaller` — verifies Truecaller; logs PII/access token.

### 3.3 Event ID strategy

| Event | Browser event ID | Server event ID | Dedup intention |
|---|---|---|---|
| PageView | `pv_<timestamp>_<random>` | same | Browser + one server relay |
| ViewContent | page-specific generated ID | same | Browser + one server relay |
| AddToCart | generated ID | same | Browser + one server relay |
| InitiateCheckout | `ico_<timestamp>_<random>` via `checkoutId()` | same, plus `/api/order` server event with same ID | Browser + relay + order API (two server events) |
| AddPaymentInfo | generated ID | same | Browser + one server relay |
| Lead | generated ID | same | Browser + one server relay |
| Contact | generated ID | same | Browser + one server relay |
| Purchase | `order_id` (or Razorpay payment ID fallback) | `order_id` | Browser + one server event |

`order_id` is a **custom data parameter**, not the dedup key. The dedup key is `event_id`. The code often uses `order_id` as the Purchase `event_id`, which is acceptable, but the two concepts must not be confused in reporting.

### 3.4 Active configuration

- `meta-track.js` is loaded synchronously in `<head>` on the active pages.
- The inline fallback only runs if `window.AVN_META` is missing.
- `meta-track.js:25` disables tracking on `localhost`, `127.0.0.1`, `::1`, and `[::1]`.
- `functions/_middleware.js` can replace the baked-in Pixel ID with the admin-managed value from D1 `settings/tracking/meta_pixel_id`.
- `functions/api/config.js:9` defaults to `41240566452194167`.
- `wrangler.jsonc:21` sets `ALLOWED_ORIGIN` to `https://avnideepayurveda.in`.
- `events.js` also allows `avnideep-shilajit-new.pages.dev`, `localhost`, and `127.0.0.1` as hostnames.

---

## 4. Pixel Implementation Audit

### 4.1 What is working

- `meta-track.js` bootstraps the official `fbq` queue and fires `init` + PageView immediately (`assets/meta-track.js:93-121`).
- `eventID` is passed in the fourth argument to `fbq`, which is the correct placement (`assets/meta-track.js:195`, `:226`).
- Raw PII is not passed to the browser Pixel; `identify()` stores it in memory and only the server receives it (`assets/meta-track.js:28`, `:151-177`, `:315-320`).
- `cleanSource()` removes name/phone/email/address/pincode/city/wa_url from `event_source_url` (`assets/meta-track.js:58-66`).
- A synthetic `_fbp` is created early so the first CAPI event can carry a browser identifier (`assets/meta-track.js:78-85`).
- `DISABLED` prevents localhost events (`assets/meta-track.js:25`).
- `PageView` is queued before the fbevents bundle finishes loading, so a quick bounce should still register (`assets/meta-track.js:114-121`).
- `Contact` and `AddPaymentInfo` are auto-bound (`assets/meta-track.js:250-301`).

### 4.2 Pixel findings

#### F-01 — Critical — Confirmed
**Finding:** The thank-you page fires Purchase for any URL containing `razorpay_payment_id`, even without a valid internal `order_id`.  
**Evidence:** `thank-you.html:404` sets `isRazorpaySuccess = !!razorpayPaymentId`; `:463` falls back to `razorpayOrderId || razorpayPaymentId`; `:504` allows `shouldTrackPurchase`; `:526` uses the payment ID as `eventId`; `:579-585` fires immediately. `tests/tracking.test.js:434-451` asserts this behavior.  
**Impact:** Anyone can inflate Purchase counts and revenue with a crafted URL. If a real order ID is used, a fake browser Purchase can collide with the legitimate server Purchase for the same `event_id`, potentially causing Meta to keep the wrong value.  
**Confidence:** High.  
**Recommended action:** Do not fire Purchase unless the server has verified the payment and returned a signed/verified order. Require a valid internal `order_id`; never use a Razorpay payment/order ID as the internal order ID. Move the Pixel Purchase after a successful `PATCH /api/order` response, or use a short-lived server-issued purchase token.

#### F-02 — Critical — Confirmed
**Finding:** The thank-you page fires Purchase for `method=cod` plus any `order_id`, without checking that the order exists or belongs to the visitor.  
**Evidence:** `thank-you.html:423` sets `isConfirmedCod = method === 'cod' && !!orderId`; `:504` allows tracking; `:539-547` routes through `trackPurchase` with `capi: isConfirmedCod`; the COD relay is sent with the arbitrary order ID.  
**Impact:** Fake COD Purchases reach both the browser Pixel and CAPI. This inflates Purchase, pollutes product/value data, and can create false optimization signals.  
**Confidence:** High.  
**Recommended action:** Require server confirmation of COD order existence and status before firing Purchase. At minimum, call a read-only endpoint that returns a server-signed confirmation for the order and only then fire Pixel/CAPI. Do not trust `method` or `order_id` from the URL.

#### F-03 — Critical — Confirmed
**Finding:** `thank-you.html` fires Purchase before server verification, and a verification failure does not suppress the Purchase.  
**Evidence:** `trackFacebookPurchase()` is called at `thank-you.html:579-585`; the first `PATCH /api/order` starts at `:605`; `confirmAndShow()` starts another PATCH at `:769`; `verificationFailed` is set at `:785` but is only used for display at `:693`.  
**Impact:** A failed, forged, or mismatched payment still counts as a Purchase. The page may say “Payment verification pending” while Meta has already recorded a sale.  
**Confidence:** High.  
**Recommended action:** Fire Purchase only after a successful verified server response. If the page must fire optimistically, gate it on a server-signed confirmation token and suppress/retract on failure. Add a test that a failed PATCH produces zero Purchase events.

#### F-04 — High — Confirmed
**Finding:** Active staging/preview hosts send production Pixel/CAPI events.  
**Evidence:** `meta-track.js:25` disables only localhost/loopback. `events.js:45` explicitly allows `avnideep-shilajit-new.pages.dev`.  
**Impact:** Preview deployments and tests can pollute the production dataset, especially PageView and test Purchase events.  
**Confidence:** High.  
**Recommended action:** Disable Meta tracking on all non-production hosts, or use a separate Pixel/dataset and `META_TEST_EVENT_CODE` in staging. Remove `pages.dev` from the production CAPI allowlist or require an explicit staging flag.

#### F-05 — Medium — Code-derived
**Finding:** The Pixel may fire twice if GTM is ever published with the Facebook Pixel tag.  
**Evidence:** `gtm-container.json/GTM-N6NFBQR7_workspace29.json:193-204` contains a Facebook Pixel tag with Pixel ID `41240566452194167`; no active page loads `GTM-N6NFBQR7` or `gtm.js`.  
**Impact:** Latent duplicate PageView/Purchase risk if GTM is enabled or published.  
**Confidence:** High that GTM is not currently loaded; impact is conditional.  
**Recommended action:** Remove the Pixel tag from the GTM container, or explicitly document that GTM must never be loaded on pages that use `meta-track.js`. Audit the GTM publish state.

#### F-06 — Low/Medium — Code-derived
**Finding:** A legacy extracted folder contains a different Pixel ID and old tracking code.  
**Evidence:** `pain oil zip/saveweb2zip-com-healthveda-store/index.html:101` initializes `1490993233086657`; `.gitignore:43` ignores `pain oil zip/`.  
**Impact:** If the folder is ever deployed (for example by direct upload rather than a git-based deploy), it serves a second Pixel and old events.  
**Confidence:** Medium; depends on deploy method.  
**Recommended action:** Delete the folder from the working tree or ensure the deploy pipeline excludes it. Verify the live site does not serve `/pain%20oil%20zip/...`.

#### F-07 — Medium — Confirmed
**Finding:** The privacy policy does not disclose Meta Pixel/CAPI and contradicts the actual data flow.  
**Evidence:** `privacy-policy.html:105-106` says data is shared only with delivery partners, payment processors, and legal authorities, and “nowhere else”; the site also sends data to Meta, Telegram, Google Sheets, Truecaller, and Google Customer Reviews.  
**Impact:** Compliance and trust risk; the policy is inaccurate for the current implementation.  
**Confidence:** High.  
**Recommended action:** Update the privacy policy to name Meta/Facebook, the purpose (ads/measurement), the categories of data (hashed identifiers, cookies, event data), retention, and opt-out/consent. Include all processors.

#### F-08 — Medium — Confirmed
**Finding:** There is no consent mechanism before the Pixel fires.  
**Evidence:** `meta-track.js:114-121` fires PageView on load; no consent banner or gating was found in the active HTML/JS.  
**Impact:** Depending on jurisdiction and the dataset category, this may violate consent/notice requirements (including India DPDP Act obligations and GDPR where applicable).  
**Confidence:** High that no consent gate exists; legal applicability requires counsel.  
**Recommended action:** Add a consent management flow that gates Meta/GA/GCR until consent, records consent, and offers withdrawal. At minimum, update notices and obtain legal review.

---

## 5. CAPI Implementation Audit

### 5.1 What is working

- `_capi.js` uses Web Crypto SHA-256 (`functions/api/_capi.js:10-16`).
- Phone, name, email, and `external_id` are hashed; `fbp`/`fbc` and IP/UA are sent unhashed as Meta expects (`_capi.js:32-80`).
- `country` is hashed (`_capi.js:47`).
- CAPI has a 4-second timeout and one retry (`_capi.js:119-208`).
- 429 responses are retried with `Retry-After` (`_capi.js:184-188`).
- `test_event_code` is supported (`_capi.js:149-155`).
- `events.js` runs CAPI in `waitUntil` so the browser gets a fast response (`events.js:129-158`).
- `order.js` sends Purchase only after a verified payment and guards it with `purchase_capi_sent` (`order.js:1063-1100`, `:1922-1930`).

### 5.2 CAPI findings

#### F-09 — High — Confirmed
**Finding:** The Meta access token is placed in the URL query string.  
**Evidence:** `_capi.js:137` builds `.../events?access_token=${accessToken}`.  
**Impact:** Tokens in URLs can leak through proxy logs, request tracing, error reporting, and third-party tooling. A leaked token can allow unauthorized event injection or data access.  
**Confidence:** High.  
**Recommended action:** Send the token in the `Authorization` header or POST body, never in the URL. Rotate the token if it may have been logged. Restrict token permissions and monitor usage.

#### F-10 — High — Confirmed
**Finding:** A Meta 200 response with `events_received: 0` is treated as success.  
**Evidence:** `_capi.js:178` uses `events_received: responseData?.events_received || 1`; `order.js:1926-1927` and `:2051-2053` mark `purchase_capi_sent` when `result.ok`; `events.js:145-150` does the same.  
**Impact:** An event that Meta did not accept can be marked as sent, permanently suppressing the legitimate retry. This can cause missing Purchases and misleading “sent” logs.  
**Confidence:** High.  
**Recommended action:** Treat `events_received === 0` as failure, log the Meta response, and do not set `purchase_capi_sent`. Add an alert for 0-event responses.

#### F-11 — High — Code-derived
**Finding:** Phone hashes include a leading `+`, which likely does not match Meta’s normalized phone format.  
**Evidence:** `_capi.js:21-27` hashes `'+91' + last10`. Meta’s documented normalization removes symbols such as `+` and uses the country code digits.  
**Impact:** Phone matching can fail or degrade for every event, reducing match quality and attribution.  
**Confidence:** High that the code includes `+`; the exact match-quality impact should be confirmed in Events Manager.  
**Recommended action:** Hash `'91' + last10` (digits only), keep E.164 for display/storage, and verify match quality before/after. Add unit tests for `+91`, `91`, `0`, spaces, and dashes.

#### F-12 — Medium/High — Confirmed
**Finding:** Email is never forwarded to CAPI, and checkout does not collect it.  
**Evidence:** `events.js:102-110` passes name, phone, fbp, fbc, IP, UA, and orderId, but not email. `thank-you.html:498` identifies only name and phone.  
**Impact:** Lower match quality, especially for users where phone matching is weak.  
**Confidence:** High.  
**Recommended action:** Collect email with consent at checkout (optional), forward it to `/api/events`, hash it server-side, and include it in `user_data`. Do not send raw email to the Pixel.

#### F-13 — High — Confirmed
**Finding:** Server-side Purchase and InitiateCheckout always use Shilajit content data and omit `content_ids`.  
**Evidence:** `order.js:1014-1019` passes only `value`, `currency`, `orderId`, and `contentName: 'AVN-6PRO-001'`. `buildCustomData()` supports `contentIds`, `contents`, and `numItems`, but `order.js` does not pass them.  
**Impact:** Non-Shilajit orders are attributed to Shilajit; catalog matching and Advantage+ signals are weakened; server and browser events disagree.  
**Confidence:** High.  
**Recommended action:** Derive the SKU(s), product name(s), quantity, and contents from the order line items. Pass `content_ids`, `contents`, `num_items`, and the correct `content_name` for every product. Use the catalog `id` values exactly.

#### F-14 — Medium — Confirmed
**Finding:** Graph API version `v22.0` is hardcoded.  
**Evidence:** `_capi.js:136`.  
**Impact:** Meta periodically retires Graph API versions; an expired version can cause CAPI failures.  
**Confidence:** Medium; depends on Meta’s current support window.  
**Recommended action:** Verify `v22.0` is still supported; move to a currently supported version and add a calendar reminder for version review.

#### F-15 — Medium — Unknown
**Finding:** Production `META_TEST_EVENT_CODE` state is unknown.  
**Evidence:** `_capi.js:149` automatically includes `env.META_TEST_EVENT_CODE` if set; it is not present in `.dev.vars` or `wrangler.jsonc`.  
**Impact:** If set in production, server events go to Test Events instead of the live dataset, which can make CAPI look active while production reporting is incomplete.  
**Confidence:** Unknown.  
**Recommended action:** Confirm the production secret is unset or intentionally scoped to staging. Add a startup log that reports whether test mode is active (without logging the code).

#### F-16 — Medium — Unknown
**Finding:** Production `META_PIXEL_ID` and `META_ACCESS_TOKEN` presence cannot be verified from the repo.  
**Evidence:** `_capi.js:130-132` returns `null` when either is missing; callers then treat CAPI as failed/skipped. `wrangler.jsonc` does not define them.  
**Impact:** If either secret is missing or misnamed, all server CAPI silently stops. Observed “CAPI last received 3 hours ago” suggests they are set, but this must be confirmed.  
**Confidence:** Unknown.  
**Recommended action:** Add a health check that verifies required Meta env vars are present and logs a clear error (without values). Alert if CAPI has not succeeded in a defined window.

---

## 6. Event-by-Event Audit

| Event | Trigger | Browser | Server CAPI | Dedup | Observed status | Main issues |
|---|---|---|---|---|---|---|
| PageView | Every page load | `meta-track.js:114-121` | `/api/events` relay | `pv_*` event ID | Active | Staging hosts also send; no consent |
| ViewContent | Homepage/product load | `index.html:749-750`; `shilajit/index.html:661` | Page-local helper / relay | generated ID | Active | `AVN-HOME` has no `content_ids`; hardcoded base values |
| AddToCart | Cart add | `assets/cart.js:302-308` | `/api/events` relay | generated ID | No recent activity | Trigger exists; cause unknown; value uses MRP |
| InitiateCheckout | CTA/cart open | `cart.js:863-874`; product pages `:1341-1342` | Relay + `/api/order:1522` | `ico_*` | Active with warning | Two server events with same ID; value/product inconsistent |
| AddPaymentInfo | Payment selection | `meta-track.js:250-268` | Relay | generated ID | Blocked by Meta | Hardcoded Shilajit content; event blocked |
| Lead | Order form submit | `app.v3.js:1364`; product app files | Relay | generated ID | No recent activity | Fires before success; cause unknown |
| Contact | Tel/WhatsApp click | `meta-track.js:280-284` | Relay | generated ID | Unknown | Low volume; no value |
| Purchase | Thank-you / PATCH | `thank-you.html:579-585` | COD relay; prepaid/advance PATCH | `order_id` | Active but unreliable | Fake vectors; missing cases; wrong product data |
| Refund | None | None | None | None | Not sent | Refunded orders remain counted |
| Custom | None | None | None | None | Not used | No refund/cancellation strategy |

### 6.1 Event-specific notes

- **PageView:** The PageView `event_id` is generated and mirrored server-side. This is structurally correct. The main risks are staging traffic, consent, and the synthetic `_fbp` mismatch.
- **ViewContent:** Product pages send both Pixel and CAPI with the same ID. Homepage uses `content_name: 'AVN-HOME'` and no `content_ids`, so it cannot match a catalog product.
- **AddToCart:** Code exists on homepage cards and the cart drawer. The “No recent activity” status is inconsistent with the code path; see Section 10.
- **InitiateCheckout:** Browser and relay share the `ico_*` ID. The order API also sends a server-side InitiateCheckout with the same ID, creating a server-to-server duplicate. The warning indicator may be related; verify the exact warning text.
- **AddPaymentInfo:** Auto-bind fires on real payment selection, but Meta reports it blocked. This is evidence of a Meta-side event restriction, not a missing trigger.
- **Lead:** Fires on every submit before the order is created. If Meta begins processing it, volume will be inflated by failed/duplicate submissions.
- **Purchase:** The most important event and the most fragile. See Section 7.
- **Refund:** No Meta event is sent on refund or cancellation. The webhook updates D1 only.

---

## 7. Purchase Flow Audit

### 7.1 Prepaid flow

1. Customer submits the form. `app.v3.js` fires `Lead` at `app.v3.js:1364` before creating the order.
2. For prepaid, `app.v3.js` pre-saves the order with `status: 'payment_pending'` (`app.v3.js:1376`).
3. `openRazorpayCheckout()` verifies the payment and stashes Razorpay IDs in `sessionStorage` (`app.v3.js:3493-3500`).
4. The browser redirects to `/thank-you.html` with `order_id`, `amount`, `name`, `phone`, `method=prepaid`, and `razorpay_payment_id` (`app.v3.js:1528`).
5. `thank-you.html` fires Purchase immediately (`:579-585`).
6. `thank-you.html` calls `PATCH /api/order` at `:605` and again in `confirmAndShow()` at `:769`.
7. The server verifies the Razorpay signature/payment, updates D1, and sends Purchase CAPI with `event_id = order_id` (`order.js:1922-1930`).
8. If the user closes the page before step 6, the Razorpay webhook may update payment status, but **no Purchase CAPI is sent**.

### 7.2 Advance flow

- Similar to prepaid, but the redirect uses `method=advance_cod` and the order has an online advance plus COD balance.
- `thank-you.html` does **not** fire Purchase for `advance_cod` (`isConfirmedCod` is only `method === 'cod'`).
- The server PATCH sends Purchase CAPI after verification.
- If the user closes before PATCH, the webhook updates the order but sends no Purchase CAPI.

### 7.3 COD flow

1. Customer submits the form. `Lead` fires before order creation.
2. `POST /api/order` saves the COD order, sends InitiateCheckout CAPI, and triggers Telegram/email/Ekart.
3. The browser redirects to `/thank-you?order_id=...&method=cod...` with name, phone, address, pincode, and city (`app.v3.js:1593`).
4. `thank-you.html` treats any `method=cod` + `order_id` as a confirmed COD Purchase (`:423`), fires Pixel + CAPI (`:539-547`), and marks `purchase_capi_sent` after Meta success (`events.js:145-150`).
5. There is no server check that the order exists, is not cancelled, or belongs to the visitor.
6. If the customer never reaches the thank-you page, no Purchase is sent.

### 7.4 Webhook

`functions/api/razorpay-webhook.js` handles `payment.captured`, `payment.failed`, `order.paid`, and `refund.processed`. It updates D1 but sends no Meta events. This is the main reason a paid order can be missing from Meta when the thank-you PATCH never runs.

### 7.5 Purchase findings

#### F-17 — High — Confirmed
**Finding:** A paid prepaid/advance order can be missing from Meta if the thank-you page is not reached or the PATCH fails, because the webhook sends no Purchase CAPI.  
**Evidence:** `razorpay-webhook.js` updates payment state but has no `sendCAPIEvent`/`sendFacebookCAPI` call. Purchase CAPI exists only in `order.js:1926` and `:2051`.  
**Impact:** Under-counted revenue and missing optimization signals, especially for customers who close the tab after paying.  
**Confidence:** High.  
**Recommended action:** On `payment.captured`/`order.paid`, if the order exists and `purchase_capi_sent = 0`, send Purchase CAPI with `event_id = order_id` and mark the flag only after a successful Meta response with `events_received > 0`. Add retries/queueing.

#### F-18 — High — Confirmed
**Finding:** COD Purchase is counted at order placement, not at confirmation/delivery, and cancellations/fake COD orders inflate Purchase.  
**Evidence:** `thank-you.html:423` accepts `method=cod` + `order_id`; `:539-547` sends Pixel/CAPI; no status check.  
**Impact:** Purchase volume and revenue are inflated by orders that are later cancelled or never delivered. Optimization learns from orders that may not convert to revenue.  
**Confidence:** High.  
**Recommended action:** Decide the business definition of a COD Purchase. If it should mean “confirmed order”, require server confirmation and exclude cancelled/fraudulent orders. If it should mean “delivered/paid”, fire Purchase on delivery/COD collection instead, and use InitiateCheckout/Lead for order placement.

#### F-19 — Medium — Confirmed
**Finding:** `duplicate=true` suppresses Purchase even if the original attempt never fired.  
**Evidence:** `thank-you.html:394` reads `duplicate`; `:504` requires `!isDuplicate`. `order.js` returns `duplicate: true` for duplicate orders (`:1497`).  
**Impact:** A legitimate first sale can be suppressed if the customer retries after a failed thank-you load.  
**Confidence:** High.  
**Recommended action:** Do not use a URL parameter alone to suppress Purchase. Check the server’s `purchase_capi_sent`/event history and only suppress when a confirmed Purchase already exists.

#### F-20 — Medium — Confirmed
**Finding:** Refunds and cancellations send no Meta event.  
**Evidence:** `razorpay-webhook.js` handles `refund.processed` but has no Meta call.  
**Impact:** Refunded revenue remains counted; ad optimization and reporting overstate net revenue.  
**Confidence:** High.  
**Recommended action:** Define a refund/cancellation strategy. Meta does not have a single universal “Refund” standard event; use a documented custom event or offline conversions, and reconcile net revenue separately. Do not silently leave refunds in Purchase totals.

#### F-21 — Medium — Confirmed
**Finding:** The thank-you page makes two PATCH calls, and `order.js` marks Purchase as sent unconditionally after success.  
**Evidence:** `thank-you.html:605` and `:769`; `order.js:1091-1099`.  
**Impact:** Redundant requests and a small risk of duplicate/confusing state if the two paths race or if the mark fails.  
**Confidence:** High that two calls exist; impact is low/medium.  
**Recommended action:** Use one PATCH path, make the mark conditional (`WHERE purchase_capi_sent IS NULL OR purchase_capi_sent = 0`), and log the affected rows.

#### F-22 — Medium — Confirmed
**Finding:** `thank-you.html` can treat a Razorpay order/payment ID as the internal order ID.  
**Evidence:** `thank-you.html:451` and `:463`.  
**Impact:** Purchase can fire with the wrong `event_id`, and the PATCH can fail with “order not found”. This also makes the fake-purchase vector easier.  
**Confidence:** High.  
**Recommended action:** Require the internal `order_id`; if it is missing, look up the order server-side by `razorpay_order_id` and return the internal ID. Never substitute a Razorpay ID for the internal order ID.

---

## 8. Deduplication and Event ID Audit

### 8.1 What is structurally correct

- Purchase uses `event_id = order_id` on both browser and server paths.
- COD uses browser Pixel + one server relay with the same ID.
- Prepaid/advance uses browser Pixel + one server PATCH event with the same ID.
- PageView, ViewContent, AddToCart, AddPaymentInfo, Lead, and Contact use one browser event and one server relay event with the same ID.
- `checkoutId()` keeps one InitiateCheckout ID per session (`meta-track.js:40-49`).

### 8.2 Dedup findings

#### F-23 — Medium/High — Code-derived
**Finding:** InitiateCheckout is sent to CAPI twice from the server: once by the browser relay and once by `/api/order`, both with the same `event_id`.  
**Evidence:** Browser relay in `events.js:131-141`; order API at `order.js:1522`; `sendOrder` sets `ic_event_id` from `checkoutId(false)` (`app.v3.js:1006`, `app-shilajit.v3.js:500`).  
**Impact:** Meta’s documented dedup guarantee is for browser + server pairs. Two server events with the same ID may or may not collapse; this can inflate InitiateCheckout and may be related to the warning indicator.  
**Confidence:** High that two server events are sent; dedup outcome is unverified.  
**Recommended action:** Remove one server path (prefer the order API as the authoritative server event, or the relay, not both). Verify the InitiateCheckout count before/after in Events Manager.

#### F-24 — High — Confirmed
**Finding:** A client can set `purchase_capi_sent` for an arbitrary order through `/api/events`.  
**Evidence:** `events.js:145-150` updates `orders SET purchase_capi_sent = 1` for any `event_name === 'Purchase'` with `custom_data.order_id`, without authenticating the caller or checking order ownership.  
**Impact:** An attacker can suppress the legitimate server Purchase for a target order. This is a direct data-integrity attack.  
**Confidence:** High.  
**Recommended action:** Do not let the browser relay mutate order state. Move the flag update to the verified server Purchase path, or require a signed server token and order ownership check.

#### F-25 — Medium — Confirmed
**Finding:** Purchase dedup is vulnerable to the `events_received: 0` bug.  
**Evidence:** `_capi.js:178`; `events.js:145-150`; `order.js:1926-1927`.  
**Impact:** A non-accepted event can mark the order as sent, causing a missing Purchase on retry.  
**Confidence:** High.  
**Recommended action:** See F-10.

### 8.3 `event_id` vs `order_id`

- `event_id` is the dedup key.
- `order_id` is a custom data field used for reporting and order reconciliation.
- The code often uses `order_id` as the Purchase `event_id`; that is acceptable, but it means the same value appears in two roles.
- Do not assume that matching `order_id` alone deduplicates events. Meta uses `event_name` + `event_id` for browser/server dedup.
- Do not calculate a dedup rate or match quality from the observed 24 Purchase events; the Events Manager dedup screen was “Still parsing.”

---

## 9. Data Quality and Catalog Matching

### 9.1 SKU/catalog comparison

| Product | Catalog `id` | Pixel/CAPI SKU | Match? |
|---|---|---|---|
| Shilajit single | `avn-6pro-001` | `AVN-6PRO-001` | Case mismatch |
| Shilajit pack of 2 | Not in feed | `AVN-6PRO-002` | Missing from catalog |
| Shilajit pack of 3 | Not in feed | `AVN-6PRO-003` | Missing from catalog |
| Pain oil single | `avn-oil-001` | `AVN-OIL-001` | Case mismatch |
| Pain oil pack of 2/3 | Not in feed | `AVN-OIL-002/003` | Missing from catalog |
| Hair oil single | `avn-hair-001` | `AVN-HAIR-001` | Case mismatch |
| Hair oil pack of 2/3 | Not in feed | `AVN-HAIR-002/003` | Missing from catalog |
| Herbal balm single | `avn-balm-001` | `AVN-BALM-001` | Case mismatch |
| Herbal balm pack of 2/3 | Not in feed | `AVN-BALM-002/003` | Missing from catalog |
| Mixed cart | Not in feed | `AVN-CART` | Missing from catalog |

Evidence: `meta-catalog-feed.csv`; `assets/cart.js:35-117`; `shilajit/app-shilajit.v3.js:234-236`.

### 9.2 Data-quality findings

#### F-26 — High — Confirmed
**Finding:** Catalog IDs and Pixel/CAPI IDs do not match by case, and pack/mixed-cart SKUs are absent from the catalog.  
**Evidence:** `meta-catalog-feed.csv` uses lowercase IDs; `cart.js` uses uppercase SKUs; the feed has only four single-product rows.  
**Impact:** Catalog matching, dynamic ads, and Advantage+ catalog signals are weakened or fail for pack and mixed-cart orders.  
**Confidence:** High.  
**Recommended action:** Standardize on the catalog `id` values everywhere (lowercase), or update the catalog to the exact SKU values. Add every sellable pack and the mixed-cart SKU to the catalog, or stop sending `AVN-CART` as a product ID.

#### F-27 — High — Confirmed
**Finding:** Purchase and InitiateCheckout content is hardcoded to Shilajit for non-Shilajit orders.  
**Evidence:** `order.js:1018`; `thank-you.html:534-535`; `_capi.js:89` default.  
**Impact:** Hair oil, pain oil, and balm orders are reported as Shilajit; product-level reporting and optimization are wrong.  
**Confidence:** High.  
**Recommended action:** Derive product data from the order line items; pass the correct `content_name`, `content_ids`, `contents`, and `num_items` for every event.

#### F-28 — Medium — Confirmed
**Finding:** Event values are inconsistent across the funnel.  
**Evidence:** Homepage ViewContent uses 1000 (`index.html:749`); product-page InitiateCheckout hardcodes the base price (`shilajit/index.html:1341`); cart InitiateCheckout uses the COD subtotal (`cart.js:874`); AddToCart uses the COD/MRP price (`cart.js:306`); server events use the verified order amount (`order.js:1015`).  
**Impact:** Meta may optimize toward the wrong value, especially for prepaid discounts and multi-pack orders.  
**Confidence:** High.  
**Recommended action:** Define one value convention per event (for example, the actual selected pack price and payment method), and use it consistently in Pixel and CAPI. Document whether value is gross MRP or net prepaid.

#### F-29 — Medium — Confirmed
**Finding:** The homepage ViewContent uses `content_name: 'AVN-HOME'` and no `content_ids`.  
**Evidence:** `index.html:749-750`.  
**Impact:** The homepage view cannot match a catalog product.  
**Confidence:** High.  
**Recommended action:** Use the hero product’s real SKU and `content_ids`, or intentionally classify it as a non-product page view.

#### F-30 — Medium — Confirmed
**Finding:** `AddPaymentInfo` is hardcoded to Shilajit content.  
**Evidence:** `meta-track.js:260-267`.  
**Impact:** On non-Shilajit pages, the event is misattributed. The event is currently blocked by Meta, so impact is latent.  
**Confidence:** High.  
**Recommended action:** Derive the product from the current page/pack; do not hardcode the SKU.

#### F-31 — Low/Medium — Code-derived
**Finding:** The synthetic `_fbp` may differ from the `_fbp` later generated by fbevents.js, and the rebuilt `fbc` uses the current timestamp rather than the original click time.  
**Evidence:** `meta-track.js:78-85`; `events.js:94-99`.  
**Impact:** Minor match-quality loss.  
**Confidence:** Medium.  
**Recommended action:** Prefer the official `_fbp` once available; preserve the original `fbclid` timestamp when rebuilding `fbc`.

---

## 10. Meta Restriction and Dataset Classification Assessment

### 10.1 Observed facts

- Dataset classification is **Health & Wellness Condition**.
- A previous category review was rejected.
- Meta indicated a 30-day wait from the decision date **November 4, 2026**.
- TestFetch, TestImg, and AddPaymentInfo are blocked.
- AddToCart and Lead show “No recent activity”.
- InitiateCheckout is active with a warning indicator.
- Purchase is active but last received 5 days ago.
- CAPI is active and last received 3 hours ago.
- No confirmed events were listed.
- Purchase dedup was “Still parsing.”

### 10.2 What the code can and cannot prove

The code proves that triggers exist for AddToCart and Lead:

- AddToCart: `assets/cart.js:302-308`.
- Lead: `app.v3.js:1364`, `shilajit/app-shilajit.v3.js:636`, `hair-oil/app-hairoil.v3.js:619`, `herbal-balm/app-balm.v3.js:1382`, `pain-oil/app-oil.v3.js:631`.

The code does **not** prove that Meta is accepting or processing those events. “No recent activity” can mean:

1. Meta is blocking/restricting the event type for this dataset.
2. The event is being sent but not processed/displayed yet.
3. The event volume is genuinely zero or below the display threshold.
4. The browser Pixel is blocked for those users (ad blockers, ITP, consent).
5. The server relay is failing for those events.

Given that Purchase is active and orders exist, the AddToCart/Lead discrepancy is more consistent with a Meta-side restriction/processing issue than with a total absence of triggers. This is a **hypothesis**, not a confirmed cause.

### 10.3 Restriction assessment

- CAPI **does not bypass** Meta’s health/wellness restrictions. Sending server events does not make a restricted event eligible.
- A dataset classified as Health & Wellness Condition may have limits on event collection, custom audiences, optimization, or ads use. The exact limits must be confirmed by Meta Support and the Events Manager diagnostics.
- The 30-day wait from November 4, 2026 means eligibility cannot be assumed before approximately December 4, 2026. Do not attempt to work around the wait or reclassify the dataset to evade review.
- The blocked TestFetch/TestImg/AddPaymentInfo events are evidence that Meta is applying event-type restrictions, not evidence that the code is missing those events.

### 10.4 Recommended questions for Meta Support

1. Which event types are currently restricted for this dataset, and why?
2. Is the Health & Wellness Condition classification limiting AddToCart, Lead, AddPaymentInfo, or Purchase optimization?
3. What exactly does the InitiateCheckout warning mean?
4. Are the server events being accepted? Can you share `events_received`, error codes, and `fbtrace_id` for recent Purchase/InitiateCheckout calls?
5. Is Purchase usable for optimization, or only for reporting?
6. Are custom audiences and retargeting available for this dataset?
7. What is the current eligibility date after the 30-day wait?
8. Are there required business verification, domain verification, or dataset quality steps?
9. Does the catalog need to match the exact `content_ids` sent by Pixel/CAPI?
10. What is the recommended remediation path for blocked events without changing the truthful classification?

### 10.5 What not to do

- Do not create a new Pixel/dataset to evade the restriction.
- Do not change the dataset classification to something inaccurate.
- Do not assume CAPI traffic proves the restriction is resolved.
- Do not optimize on Purchase until the fake/missing Purchase issues are fixed.

---

## 11. Security and Abuse Findings

#### F-32 — Critical — Confirmed
**Finding:** `/api/events` is an unauthenticated CAPI relay with no event allowlist, no order validation, and no required origin.  
**Evidence:** `events.js:12` CORS `*`; `:30-53` origin check only when `Origin`/`Referer` is present; `:79-84` only checks that `event_name` and `event_id` exist; `:102-127` accepts arbitrary user/custom data; `:145-150` updates `purchase_capi_sent`.  
**Impact:** Arbitrary event injection, fake Purchase, value/PII pollution, and suppression of legitimate Purchases.  
**Confidence:** High.  
**Recommended action:** Require a server-issued nonce/token for browser relays, enforce an event-name allowlist, validate `event_id` format/length, validate that `order_id` exists and belongs to the session, reject requests without a valid `Origin`, and remove order-state mutation from the relay.

#### F-33 — High — Confirmed
**Finding:** `order.js` CSRF/origin checks allow requests with no `Origin`/`Referer`, and a malformed origin is allowed to proceed.  
**Evidence:** `order.js:1124-1139` (POST) and `:1718-1724` (PATCH) only validate when `origin` is non-empty; the catch block at `:1139` logs `ORIGIN_CHECK_FAILED` and lets the request continue.  
**Impact:** Server-side scripts can create orders without a browser origin, enabling fake COD orders, notification spam, and inflated Purchase. A malformed origin can also bypass the check.  
**Confidence:** High.  
**Recommended action:** Require `Origin` for browser-facing POST/PATCH, or require a CSRF token/nonce. On origin parse failure, reject rather than allow. Keep server-to-server calls on a separate authenticated path.

#### F-34 — High — Confirmed
**Finding:** PII and secrets are logged.  
**Evidence:** `truecaller.js:72` logs `{status, phone, name}`; `truecaller.js:119` logs `"Access token received:"`; `order.js:1021-1023` logs IP, `fbp`, `fbc`, and hashed prefixes; `order.js:1549-1556` logs phone; `order.js:1197`, `:1439`, `:1492` log phone.  
**Impact:** Customer PII and access tokens can leak into Cloudflare logs, support exports, and third-party log tooling.  
**Confidence:** High.  
**Recommended action:** Remove raw phone/name/token logging. Log only order IDs, hashed identifiers, and redacted metadata. Rotate the Truecaller token if it was logged. Review log retention and access.

#### F-35 — High — Conditional
**Finding:** Historical `.dev.vars` exposure is indicated by the middleware comment.  
**Evidence:** `functions/_middleware.js:44-47` says `.dev.vars` was publicly downloadable.  
**Impact:** Any secret present in a deployed `.dev.vars` at that time may have been exposed, including Meta/Razorpay/Truecaller/admin credentials.  
**Confidence:** High that the comment documents an exposure; the exact secrets exposed are unknown.  
**Recommended action:** Rotate all production secrets that could have been in `.dev.vars` (Meta access token, Razorpay keys, admin key, Truecaller token, email/Telegram tokens). Confirm no secret values are in git history or deployed assets. Add secret scanning and deployment checks.

#### F-36 — Medium — Confirmed
**Finding:** The relay rate limit is per IP and generous enough for abuse.  
**Evidence:** `events.js:55-69` allows 120 events/minute per IP.  
**Impact:** An attacker can send many fake events from one IP or distribute across IPs.  
**Confidence:** High.  
**Recommended action:** Add authenticated relay tokens, per-order event limits, anomaly detection, and lower limits for Purchase.

#### F-37 — Medium — Confirmed
**Finding:** The thank-you page and order API expose PII in URLs and logs.  
**Evidence:** `app.v3.js:1593` includes name, phone, address, pincode, and city; `thank-you.html:77` rewrites the URL only after the document starts; `_headers:11-12` makes HTML cacheable; `_middleware.js:64-68` keeps PII query keys in the cache key.  
**Impact:** PII can appear in browser history, CDN logs, cache keys, same-origin Referer headers, and support screenshots.  
**Confidence:** High.  
**Recommended action:** Stop putting PII in URLs. Store order details server-side and fetch them by order ID/session. If URL PII is unavoidable short-term, use `Cache-Control: no-store` for thank-you, exclude PII from cache keys, and redact logs.

---

## 12. Privacy, Consent, and Data Handling

#### F-38 — High — Confirmed
**Finding:** No consent gate exists for Meta Pixel/CAPI, GA, or Google Customer Reviews.  
**Evidence:** `meta-track.js:114-121`; no consent banner found in active HTML/JS.  
**Impact:** Potential violation of consent/notice requirements; health-related data and ad-tech sharing increase sensitivity.  
**Confidence:** High that no gate exists; legal applicability requires counsel.  
**Recommended action:** Implement consent management, gate tracking until consent, record consent, and provide withdrawal. Update the privacy policy and cookie notice.

#### F-39 — High — Confirmed
**Finding:** The privacy policy contradicts the actual data flow.  
**Evidence:** `privacy-policy.html:105-106`; actual recipients include Meta, Telegram, Google Sheets, Truecaller, Google Customer Reviews, Razorpay, and delivery partners.  
**Impact:** Misrepresentation and compliance risk.  
**Confidence:** High.  
**Recommended action:** Rewrite the policy to list all recipients, purposes, data categories, retention, and rights. Include Meta/Facebook, ad measurement, cookies, hashed identifiers, and cross-border transfers.

#### F-40 — Medium — Confirmed
**Finding:** The privacy policy is dated January 2026 and does not reflect the current tracking stack.  
**Evidence:** `privacy-policy.html:83`.  
**Impact:** Stale disclosures.  
**Confidence:** High.  
**Recommended action:** Update the effective date and review it whenever tracking changes.

#### F-41 — Medium — Confirmed
**Finding:** Thank-you HTML is cacheable and may be stored with PII in the URL/cache key.  
**Evidence:** `_headers:11-12`; `_middleware.js:64-68`, `:86-120`.  
**Impact:** PII may persist in CDN/browser caches and logs.  
**Confidence:** High.  
**Recommended action:** Set `Cache-Control: no-store` for `/thank-you` and any URL with PII; exclude PII keys from cache keys; consider disabling edge caching for the thank-you route.

#### F-42 — Medium — Confirmed
**Finding:** Third-party data sharing is broader than the privacy policy states.  
**Evidence:** `order.js` sends order data to Telegram, email, Google Sheets, and Ekart; `truecaller.js` sends/uses Truecaller; `thank-you.html:804-837` loads Google Customer Reviews.  
**Impact:** Undisclosed processing and cross-border transfer risk.  
**Confidence:** High.  
**Recommended action:** Inventory all processors, update the policy, and add data-processing terms where needed. Review retention for Telegram/Sheets/logs.

---

## 13. Reliability, Monitoring, and Missing Events

#### F-43 — High — Confirmed
**Finding:** There is no automatic Purchase fallback from the Razorpay webhook.  
**Evidence:** `razorpay-webhook.js` updates D1 but sends no Meta event.  
**Impact:** Paid orders can be missing from Meta.  
**Confidence:** High.  
**Recommended action:** Add the webhook fallback described in F-17.

#### F-44 — Medium — Confirmed
**Finding:** CAPI failures are not retried beyond one attempt and do not trigger alerts.  
**Evidence:** `_capi.js:157-205`; `events.js` returns success even when background CAPI fails; `order.js` logs a warning but does not queue.  
**Impact:** Transient Meta/network failures silently lose events.  
**Confidence:** High.  
**Recommended action:** Add a durable retry queue (Cloudflare Queue/Workflow or D1-backed retry), alert on repeated failures, and track `purchase_capi_sent` lag.

#### F-45 — Medium — Confirmed
**Finding:** There is no daily reconciliation between orders and Meta Purchase events.  
**Evidence:** No reconciliation job or dashboard was found.  
**Impact:** Missing/inflated Purchase can go unnoticed for days.  
**Confidence:** High.  
**Recommended action:** Build a daily report comparing D1 paid orders, Razorpay captures, and Meta Purchase counts by day and product. Alert on variance above a threshold.

#### F-46 — Medium — Unknown
**Finding:** Production test-event mode and Pixel/secret configuration are unverified.  
**Evidence:** `_capi.js:130-155`.  
**Impact:** Events may be going to Test Events, or CAPI may be silently disabled.  
**Confidence:** Unknown.  
**Recommended action:** Confirm env vars in Cloudflare, add a health check, and log a clear status at startup (without secret values).

#### F-47 — Low/Medium — Code-derived
**Finding:** Legacy `payment.html` still loads the Pixel and fires InitiateCheckout.  
**Evidence:** `payment.html:20-22`, `:1148-1167`.  
**Impact:** Direct visits or old links can create duplicate InitiateCheckout events.  
**Confidence:** High.  
**Recommended action:** Remove the legacy page or redirect it to the current checkout, and remove its tracking code.

#### F-48 — Low/Medium — Code-derived
**Finding:** Stale comments/documentation can mislead future maintenance.  
**Evidence:** `meta-track.js:112-113` says the bundle is delayed but it loads immediately; `_middleware.js:11-13` says the site does not read `fbclid` but `events.js:94-99` does; `thank-you.html:352` says index.html may have fired COD Purchase but the current code does not.  
**Impact:** Future changes may reintroduce bugs or make wrong assumptions.  
**Confidence:** High.  
**Recommended action:** Update comments to match the current behavior and add tests for the intended behavior.

---

## 14. Prioritized Remediation Plan and Verification Checklist

### 14.1 P0 — Stop integrity and security damage (0-3 days)

1. **Remove the fake Purchase vectors.**
   - Do not fire Purchase from `thank-you.html` unless a server-verified response confirms the order/payment.
   - Require a valid internal `order_id`; never use a Razorpay ID as the internal ID.
   - For COD, require a server check that the order exists and is not cancelled.
2. **Lock down `/api/events`.**
   - Require a valid `Origin` or a server-issued relay token.
   - Add an event-name allowlist.
   - Validate `event_id` and `order_id`.
   - Remove `purchase_capi_sent` mutation from the relay.
3. **Stop marking success on `events_received: 0`.**
   - Treat 0 as failure in `_capi.js`, `events.js`, and `order.js`.
4. **Rotate secrets if the historical `.dev.vars` exposure is confirmed.**
   - Meta access token, Razorpay keys, admin key, Truecaller token, email/Telegram tokens.
5. **Remove raw PII/token logging.**
   - Truecaller phone/name/token; order phone/IP/fbp/fbc; relay logs.
6. **Set `Cache-Control: no-store` for thank-you and any URL with PII.**
   - Exclude PII keys from edge cache keys.

### 14.2 P1 — Fix missing Purchases and product data (1-2 weeks)

1. **Add webhook Purchase fallback.**
   - On `payment.captured`/`order.paid`, send Purchase CAPI if `purchase_capi_sent = 0`.
   - Mark only after `events_received > 0`.
2. **Define COD Purchase timing.**
   - Either count at confirmed order (with cancellation exclusion) or at delivery/collection.
3. **Fix product/SKU data.**
   - Pass real `content_ids`, `content_name`, `contents`, and `num_items` from order line items.
   - Use the catalog IDs exactly; add pack SKUs and handle mixed carts.
4. **Fix phone normalization.**
   - Hash digits-only country code + number; verify match quality.
5. **Add email matching (with consent).**
   - Collect optional email and forward it to CAPI.
6. **Remove the duplicate server InitiateCheckout path.**
   - Keep one authoritative server event; verify the warning disappears.
7. **Add refund/cancellation handling.**
   - Use a documented custom event or offline conversions; reconcile net revenue.
8. **Fix `duplicate=true` suppression.**
   - Check server-side event history instead of trusting the URL parameter.
9. **Fix value/product inconsistencies.**
   - Homepage `AVN-HOME`, product-page hardcoded base values, cart COD total, AddToCart MRP.

### 14.3 P2 — Compliance, observability, and cleanup (2-6 weeks)

1. **Consent management and privacy policy rewrite.**
   - Gate Meta/GA/GCR until consent; disclose Meta, Telegram, Sheets, Truecaller, GCR, Razorpay, Ekart.
2. **Staging isolation.**
   - Disable tracking on all non-production hosts; use a separate dataset/test code.
3. **GTM and legacy cleanup.**
   - Remove the Facebook Pixel tag from GTM; delete `pain oil zip/`; redirect/remove `payment.html`; verify `shop.html` is not served.
4. **Monitoring and reconciliation.**
   - Daily D1/Razorpay/Meta Purchase comparison; CAPI failure alerts; `purchase_capi_sent` lag; 0-event alerts.
5. **API version review.**
   - Confirm `v22.0` is supported; schedule future reviews.
6. **Documentation and tests.**
   - Add tests for fake Purchase rejection, failed verification, webhook fallback, 0 events, phone normalization, and product mapping.
7. **Meta Support follow-up.**
   - Ask the questions in Section 10.4; do not attempt to bypass the 30-day wait or reclassify to evade review.

### 14.4 Verification checklist

- [ ] A URL with only `razorpay_payment_id` and no valid order produces zero Purchase events.
- [ ] A URL with `method=cod` and a non-existent `order_id` produces zero Purchase events.
- [ ] A failed `PATCH /api/order` produces zero Purchase events.
- [ ] A successful prepaid PATCH produces exactly one browser Purchase and one server Purchase with the same `event_id`.
- [ ] A successful COD thank-you produces exactly one browser Purchase and one server Purchase with the same `event_id`.
- [ ] A paid order whose thank-you page is never opened still produces a server Purchase from the webhook.
- [ ] `events_received: 0` does not set `purchase_capi_sent`.
- [ ] `/api/events` rejects no-Origin requests, unknown event names, and unknown order IDs.
- [ ] `/api/events` cannot set `purchase_capi_sent`.
- [ ] Phone hashes match Meta’s normalized format (no `+`).
- [ ] Server Purchase includes the correct `content_ids`, `content_name`, `contents`, and `num_items`.
- [ ] Catalog IDs match exactly, including packs and mixed carts.
- [ ] InitiateCheckout has only one server event per checkout.
- [ ] Refunds/cancellations are reflected in reporting.
- [ ] Staging/preview hosts do not send production events.
- [ ] GTM does not load a second Pixel.
- [ ] Thank-you responses are `no-store` and do not cache PII.
- [ ] Logs contain no raw phone, name, address, or access tokens.
- [ ] Consent gates Meta/GA/GCR until consent.
- [ ] Daily reconciliation shows no unexplained variance between paid orders and Purchase events.

### 14.5 Open questions

1. Is `META_TEST_EVENT_CODE` set in production?
2. Are `META_PIXEL_ID` and `META_ACCESS_TOKEN` present and correctly named in production?
3. What is the exact InitiateCheckout warning text in Events Manager?
4. What do Meta’s CAPI response logs show for recent Purchase/InitiateCheckout calls (`events_received`, error codes, `fbtrace_id`)?
5. How many D1 orders were paid in the last 30 days, and how do they compare with Meta Purchase?
6. How many COD orders were cancelled, returned, or never delivered?
7. Was `.dev.vars` ever deployed with production secrets, and have those secrets been rotated?
8. Is the GTM container published anywhere?
9. Is `pain oil zip/` deployed by the current pipeline?
10. What is the business definition of a COD Purchase (order placed vs confirmed vs delivered/paid)?

### 14.6 Final assessment

The tracking stack is more complete than a typical small-business implementation: it has a shared Pixel/CAPI layer, event IDs, server-side hashing, idempotency flags, retries, and a D1-first order flow. The problem is not that tracking is missing; it is that the Purchase signal is **not trustworthy** in its current form.

Fix the fake-purchase and relay issues before spending on optimization. Then close the missing-Purchase paths, correct product/catalog data, and reconcile daily. Only after those steps should Purchase be treated as a reliable optimization signal. Separately, resolve the Health & Wellness dataset restriction with Meta Support through the correct review process; CAPI does not bypass it, and reclassification to evade review would be inappropriate.
