# Meta Pixel / Dataset — Restriction Resolution & Purchase Integrity

**Dataset (Pixel) ID:** `41240566452194167`
**Business Manager:** `966390764330818`
**Site:** https://avnideepayurveda.in
**Date:** 2026-11-04
**Companion document:** `META_PIXEL_CAPI_FULL_AUDIT.md` (read-only findings)

This document answers the five Events Manager issues one by one, separates what
Meta controls from what the website controls, and lists the code fixes that were
applied so that Purchase is counted exactly once — never fake, never missing.

---

## 1. What each issue actually is

| # | What you see in Events Manager | What it really means | Who can fix it |
|---|---|---|---|
| 1 | Data source category review **rejected** (Health & Wellness Condition) | Meta's automated classifier put the dataset in a restricted category. Your re-review request was denied, and a **30-day cooling period** from the decision date (4 Nov 2026 → eligible again ~4 Dec 2026) applies before you can ask again. | Meta (review/appeal) + your site content |
| 2 | **TestFetch / TestImg** blocked | These are **not website events**. `TestFetch` / `TestImg` are internal events Meta generates from its own Test Events tool / pixel diagnostics (a test HTTP fetch and a test 1×1 image request). They appear blocked because the dataset is under a data-sharing restriction — a restricted dataset cannot accept new test event types. | Meta (clears when the restriction is lifted) |
| 3 | **AddPaymentInfo** blocked | Same cause: the event is fired correctly from your site (on payment-method selection), but Meta has stopped *processing* it for this dataset because of the category restriction. | Meta + code hygiene (already done, see §4) |
| 4 | Purchase received via Pixel **and** Conversions API | Both paths exist and share `event_id = order_id`, which is the correct dedup design. But before today's fixes the browser Purchase could fire **before** server verification and could be faked from a URL, so the number was not trustworthy. | Fixed in code (§4) |
| 5 | InitiateCheckout / TestImg / TestFetch **warning** | InitiateCheckout was sent to CAPI **twice per checkout** (browser relay + order API), which shows up as a duplicate-signal warning. Now only one server event is sent per checkout. | Fixed in code (§4) |

**Important:** Conversions API does **not** bypass a health/wellness restriction.
Sending the same event server-side does not make a blocked event eligible. The
restriction has to be resolved with Meta; the code changes only ensure that the
data the site sends is accurate, deduplicated, and complete.

---

## 2. Why the dataset was classified "Health & Wellness Condition"

Meta classifies a dataset from what the site and the events say about the
business. Ayurvedic supplements, "stamina", "vitality", "pain relief", "joint
pain" and lab-test/certificate claims are all strong signals, even when the copy
is compliant.

This classification is applied by Meta's classifier; it is not a manual flag you
can toggle. The review you submitted was rejected, which almost always means the
reviewer saw no material change since the classification was applied.

Typical rejection reasons:

- The request was filed without changing the pages that triggered the
  classification (product copy, claims, or event parameters).
- The site still uses medical-condition language ("cures", "treats",
  "relieves pain", "boosts testosterone", "improves sperm count", etc.).
- Business verification is missing or incomplete in Security Center.
- Domain verification does not match the Business Manager that owns the dataset.

---

## 3. Official resolution process (do it in this order)

1. **Confirm the restriction details**
   - Events Manager → **Data sources** → select `41240566452194167` →
     **Settings** → **Data source categories** (Manage data source categories).
   - Note the exact category, the decision date, and whether the screen shows
     *Request review* as disabled with a date. That date is your eligibility
     date (~4 Dec 2026 from the 4 Nov 2026 decision).
   - Settings → **Event status / Diagnostics** → open the flags on
     `InitiateCheckout`, `AddPaymentInfo`. Screenshot the exact warning text.

2. **Finish business + domain verification** (before re-requesting review)
   - Business Manager → **Security Center** → Business verification: submit GST /
     Udyam / shop licence, address proof, and a matching website.
   - Business settings → **Brand safety → Domains** → verify
     `avnideepayurveda.in` (DNS TXT or meta-tag). It must be the same business
     that owns the dataset.

3. **Remove the signals that justify the classification** (content side)
   - Replace disease/condition claims with structure-function wording. Your
     existing disclaimer ("not a medicine, not intended to diagnose, treat, cure
     or prevent any disease") is correct — keep it, and make sure the headline
     and bullets follow it too.
   - Remove personal-attribute wording ("your low stamina", "your pain",
     "sufferers") from ad copy and landing pages.
   - Delete or redirect the legacy `payment.html` and the ignored
     `pain oil zip/` folder so no stale/staging copy is served.
   - Keep `TestFetch` / `TestImg` out of production: never send test events from
     production pages, and never leave `META_TEST_EVENT_CODE` set in production
     secrets (verify with `wrangler secret list`).

4. **Re-request the category review** — only after steps 2 and 3, and only after
   the cooling period ends.
   - Events Manager → Data sources → dataset → Settings → Data source categories
     → **Request review**.
   - Attach: the changed page URLs, the product licence (AYUSH/GMP), the lab
     test certificate, and a one-paragraph explanation.
   - Meta replies by email; there is no guaranteed SLA (commonly 3–7 business
     days, often longer).

5. **Open a support ticket in parallel** (this is the only way to get the
   blocked-event list explained):
   - Business Help Centre → **Support** → "Events Manager / Conversions API" →
     choose the dataset → ask the questions in §3.1.

6. **While restricted**
   - Keep Purchase flowing for **reporting** (it is the accurate count of sales).
   - Do **not** optimise campaigns on Purchase until Meta confirms eligibility;
     use AddToCart / InitiateCheckout / Lead if they are available, and treat
     Purchase as reporting-only.
   - Do not create a new Pixel/dataset, and do not change the category to
     something inaccurate. Both are treated as evasion and can restrict the whole
     Business Manager.

### 3.1 Questions to send Meta Support (copy-paste)

1. Which event types are currently restricted on dataset `41240566452194167`, and
   why?
2. Is `AddPaymentInfo` blocked because of the Health & Wellness category, or for
   a payload/policy reason?
3. Are `TestFetch` and `TestImg` (from Meta's own test tooling) counted against
   the dataset, and can they be cleared?
4. What is the exact reason the data source category review was rejected?
5. Is Purchase usable for ads optimisation, or reporting only, while the
   restriction is active?
6. What is the earliest date we can re-request the category review?
7. For recent Conversions API calls, please share `events_received`, any error
   code, and `fbtrace_id` for Purchase and InitiateCheckout.
8. Are custom audiences and retargeting available for this dataset?
9. Do our `content_ids` need to match catalog `id` exactly (case included)?
10. What remediation would you accept without changing the truthful category?

### 3.2 Appeal note (edit the placeholders, then paste)

> Subject: Data source category review — dataset 41240566452194167
>
> We sell Ayurvedic food supplements and cosmetic preparations (Shilajit
> capsules, massage oil, hair oil, balm) through avnideepayurveda.in. Our
> products are manufactured in an AYUSH-licensed and GMP-certified facility and
> each batch is third-party lab tested (certificates attached). Our licence
> numbers and business registration documents are attached.
>
> We do not sell medicines, do not make disease or treatment claims, and every
> product page carries the disclaimer "This is an Ayurvedic proprietary food
> supplement / cosmetic preparation, not a medicine. It is not intended to
> diagnose, treat, cure or prevent any disease."
>
> Since the previous decision we have: removed condition-specific wording from
> product pages and ad copy, replaced personal-attribute phrasing, and cleaned up
> the event payloads so no health information is sent to Meta. Pages changed:
> <URLs>.
>
> We are requesting a re-review of the data source category. We are not asking to
> bypass any review — if any specific claim or page still causes concern, please
> tell us which one and we will change it.

---

## 4. Code fixes applied (Purchase integrity)

These were changed in the repository today. No Meta settings and no production
secrets were touched.

### 4.1 Purchase can no longer be faked — `thank-you.html`

| Before | After |
|---|---|
| Any URL with `?razorpay_payment_id=` fired a Purchase, even with no internal order id | Purchase requires the internal `order_id`; a Razorpay id is never substituted for it |
| `?method=cod&order_id=<anything>` fired a Purchase + CAPI Purchase | The order is looked up on the server with `order_id` + phone; not found → no Purchase |
| Purchase fired on page load, **before** the payment verification call | Purchase fires only inside `confirmAndShow()`, after the server responds |
| `event_id` could be a Razorpay payment id (no dedup pair with the server) | `event_id` is always the internal `order_id` |
| Content data hardcoded to Shilajit | Content data comes from the verified order (`product`, `contentIds`, `numItems`, `contents`) |
| Verification failure still counted a Purchase | `purchaseEligible()` requires `paymentStatus` ∈ {paid, partially_paid} for prepaid/advance, and a non-cancelled confirmed order for COD |

### 4.2 Missing Purchases now recover — `functions/api/razorpay-webhook.js`

New `sendPurchaseFallback()` runs on `payment.captured` and `order.paid`:

- skips when `purchase_capi_sent = 1`;
- skips cancelled/refunded/failed orders;
- sends Purchase CAPI with `event_id = order_id` (pairs with the browser Pixel);
- marks `purchase_capi_sent = 1` **only** when Meta answers `events_received > 0`.

So a customer who pays and closes the tab before the thank-you page loads is
still counted exactly once.

### 4.3 Server Purchase bookkeeping

- `markPurchaseCAPISent()` now uses
  `WHERE order_id = ? AND (purchase_capi_sent IS NULL OR purchase_capi_sent = 0)`,
  so a concurrent confirmation cannot flip the flag twice.
- `productDataForOrder()` is exported and reused by the webhook, so the
  webhook's Purchase carries the same product data as the PATCH Purchase.

### 4.4 InitiateCheckout duplicate removed

`/api/order` (POST) now sends the server InitiateCheckout **only when the client
did not supply `ic_event_id`**. In production the checkout page always supplies
it and has already relayed the event through `/api/events` with the same
`event_id`, so Meta receives one server event instead of two — this is the
duplicate warning on InitiateCheckout.

### 4.5 Product attribution fixed — `assets/meta-track.js`

`AddPaymentInfo` and `trackPurchase` no longer hardcode `AVN-6PRO-001`. They use
`window.AVN_PAGE_PRODUCT` or the page path:

| Page | SKU | Name |
|---|---|---|
| `/hair-oil/` | `avn-hair-001` | Avnideep Herbal Hair Oil |
| `/pain-oil/` | `avn-oil-001` | Avnideep Pain Relief Oil |
| `/herbal-balm/` | `avn-balm-001` | Avnideep Herbal Balm |
| everything else | `avn-6pro-001` | Avnideep 6Pro Vitality Shilajit Capsules |

Any page can override this by setting
`window.AVN_PAGE_PRODUCT = { id, name, value }` before `meta-track.js`.

### 4.6 Catalog IDs aligned (lowercase, as the catalog already uses)

The catalog feed (`meta-catalog-feed.csv`), the Google feed (`merchant-feed.xml`)
and the server event builder (`SKU_PREFIX` in `functions/api/order.js`) all use
lowercase ids (`avn-6pro-001`, `avn-oil-001`, `avn-hair-001`, `avn-balm-001`).
The browser was sending uppercase `AVN-…`, so `content_ids` never matched a
catalog item.

`content_ids` is now normalised to lowercase at the two choke points every Meta
event passes through:

- `assets/meta-track.js` → `normalize()` (all Pixel + CAPI events built by the
  shared tracker);
- `functions/api/events.js` → the relay used by page-local helpers.

Neither feed was modified, and **`assets/cart.js` keeps its own SKUs on purpose**:
`assets/site-sync.js` matches cart lines to admin-managed prices with
`admin[k].sku === p.sku`, so changing the stored SKU case would silently break
price sync. Only the value sent to Meta is normalised.

Mixed carts still send `avn-cart`, which is not a catalog item. If you want pack
and mixed-cart orders to match too, the two feeds must gain those SKUs together
(`merchant-feed.xml` + `meta-catalog-feed.csv`), because
`tests/meta-catalog-feed.test.js` requires both feeds to list identical ids.

### 4.7 Already in place from earlier hardening (verified, unchanged)

- `/api/events` requires an `Origin` from the production domain, enforces an
  event allowlist, validates ids, and **cannot** set `purchase_capi_sent`.
- Browser-relayed Purchase is accepted only for an existing, non-cancelled COD
  order.
- Meta access token is sent in the `Authorization` header, never in the URL.
- `events_received: 0` is treated as a failure.
- Phone is hashed as digits only (`91` + last 10), matching Meta's normalisation.
- Staging/preview hosts send no events unless `ALLOW_STAGING=1`.

---

## 5. Verification checklist (run after deploy)

- [ ] `/thank-you?razorpay_payment_id=pay_x` (no order id) → zero Purchase events.
- [ ] `/thank-you?method=cod&order_id=FAKE123` → zero Purchase events (server 404).
- [ ] Real COD order → 1 browser Purchase + 1 server Purchase, same `event_id`.
- [ ] Real prepaid order → 1 browser Purchase + 1 server Purchase, same `event_id`.
- [ ] Pay, then close the tab before thank-you → webhook sends exactly 1 Purchase.
- [ ] `purchase_capi_sent` stays `0` when Meta returns `events_received: 0`.
- [ ] Events Manager → Test Events: Purchase appears once (no duplicate row).
- [ ] Hair-oil / pain-oil / balm order → correct `content_ids` in the payload.
- [ ] `wrangler secret list` shows **no** `META_TEST_EVENT_CODE` in production.
- [ ] Daily check: D1 paid orders vs Meta Purchase count differ by 0 (allow ±1 for
      timezone cut-off).

Local checks used:

```
node -e "Promise.all([import('./functions/api/_capi.js'),import('./functions/api/order.js'),import('./functions/api/events.js'),import('./functions/api/razorpay-webhook.js')]).then(()=>console.log('MODULES OK'))"
npx vitest run tests/tracking.test.js tests/order-api.test.js tests/capi.test.js tests/api-hardening.test.js tests/meta-catalog-feed.test.js
```

---

## 6. Timeline

| When | Action |
|---|---|
| Now | Deploy the code fixes; verify with the checklist in §5 |
| Now → 4 Dec 2026 | Content cleanup (claims, personal-attribute wording), business + domain verification, open the Meta support ticket with §3.1 |
| ~4 Dec 2026 | Request the data source category review with §3.2 and the attachments |
| After approval | Re-check `AddPaymentInfo` / `InitiateCheckout` flags; then move campaigns onto Purchase optimisation |
| Ongoing | Daily D1 ↔ Meta Purchase reconciliation |

---

## 7. Expected result

- Purchase is counted **once** per real order, from browser + server with a shared
  `event_id`, and survives a closed tab (webhook fallback).
- Fake or crafted thank-you URLs create **no** Purchase.
- Product/SKU data matches the catalog, so catalog and Advantage+ style
  optimisation has clean signals.
- AddPaymentInfo and TestFetch/TestImg stay blocked until Meta lifts the dataset
  restriction — that is Meta-side, and the appeal in §3 is the official path.

---

## 8. Content changes applied for the category re-review

The product pages were rewritten to remove condition-based claims, treatment
language and personal-attribute wording. Product names, URLs, SKUs and prices
were **not** changed (they are referenced by tests, feeds and structured data).

### 8.1 Homepage (`index.html`)

| Before | After |
|---|---|
| "Chronic joint pain → deep tissue relief & better mobility" | "Deep tissue massage → warming relief & comfortable movement" |
| "Joint, knee & back pain care" | "Daily massage & movement care" |
| Doctor quote: "We don't just treat symptoms; we restore balance." | "We don't just mask daily discomfort; we support balance." |
| Review: "Knee pain kuch applications me gayab." | "Warming malish ke baad movement comfortable lagta hai." |
| Review: "Back pain ke liye office ke baad lagati hu…" | "Office ke baad lagati hu — halki warming feel turant milti hai." |

### 8.2 Pain oil page (`pain-oil/index.html`)

- **Title / OG title:** "Joint & Back Pain" → "Warming Massage Oil" (product
  name and ₹299 price kept).
- **Meta/twitter description:** "Knee, back, joint pain me warming relief" →
  "Warming malish oil for post-activity stiffness".
- **H1:** "Pain Relief Oil — Ghutne-Kamar Dard Me Ayurvedic Aaram" →
  "Pain Relief Oil — Ayurvedic Warming Malish, Roz Ke Aaram Ke Liye".
- **JSON-LD description:** removed "for knee, back and joint pain", now
  "Ayurvedic massage oil … for external use only".
- **Case-study section:** eyebrow "मरीज़ की तकलीफ़" (patient suffering) →
  "रोज़ की ज़िंदगी"; symptom headlines ("सीढ़ी चढ़ते ही रोक देता है",
  "रात में दर्द बढ़ जाता है", etc.) → daily-massage routine headlines;
  all six image alts re-described as activities instead of symptoms.
- **Condition-targeting cards:** "Diabetes" / "Thyroid" / "ज़्यादा वज़न" claims
  replaced with general safety guidance ("Medical condition", "दवा चल रही हो").
  Diabetes/Thyroid now appear only in the safety note and the "can I use this
  if I have Diabetes?" FAQ, both of which say consult a doctor first.
- **All 8 review quotes** that described symptom outcomes ("knee pain gayab",
  "1 hafte me aaram", "joint pain me kaam kiya", "wrist pain") were rewritten to
  describe usage and sensory experience only.

### 8.3 Herbal balm (`herbal-balm/index.html`)

- "Jodon Ka Dard? Pain Relief Oil Try Karein" → "Roz Ki Malish Ke Liye Pain
  Relief Oil Try Karein".
- "Neck-shoulder jam" / "gardan-kandhon me jakdan" → "Neck-shoulder care" /
  "gardan-kandhon ki halki malish".

### 8.4 Shilajit (`shilajit/index.html`)

- FAQ timeline claim ("Pehle hafte me halki energy, lasting stamina 4–6 weeks")
  → "Har vyakti alag hota hai… parinaam vyakti se vyakti alag ho sakte hain."

### 8.5 Compliance bug fixed in footers

`hair-oil`, `herbal-balm` and `pain-oil` footers all carried the **Shilajit**
disclaimer ("Avnideep 6Pro Shilajit is an Ayurvedic supplement…"). Each now names
its own product ("…is an Ayurvedic cosmetic preparation, not a medicine.").
This is exactly the kind of inconsistency a reviewer marks against you.

### 8.6 Catalog titles cleaned

`merchant-feed.xml` title for `avn-oil-001` changed from
"…Kapoor for Knee, Back & Joint Pain" to "…Kapoor Warming Ayurvedic Massage
Oil". `meta-catalog-feed.csv` was **regenerated** from the feed with
`node scripts/build-meta-feed.mjs`, so the two files cannot drift (only one
line changed in each, all ids/prices/links/descriptions untouched). No title now
contains Knee / Back Pain / Joint Pain.

Re-upload both feeds (Google Merchant Center + Commerce Manager) so the new
titles are what the reviewers actually see.

### 8.7 Still open (needs your decision)

- **Feed descriptions** still read "traditionally used for knee, back, shoulder
  and joint discomfort". Only the titles were in scope here; the descriptions are
  the next strongest signal on the catalog side.
- **Product name "Pain Relief Oil"** is unchanged (URL `/pain-oil/`, SKUs,
  feeds and tests depend on it). Some claim signal is unavoidable while the
  product is named this.
- **Review quotes are still marketing copy.** The rewritten versions no longer
  claim a medical outcome; replace them with the exact text of real customer
  reviews before the re-review so every statement is verifiable.

### 8.8 Product renamed (medical-equipment rejection)

Commerce Manager rejected `avn-oil-001` as "Medical equipment". Root cause was the
feed taxonomy, not the product: `product_type` was
`Health & Beauty > Health Care > Pain Relief` and `google_product_category` was
missing. Fixes applied and deployed:

- `product_type` and `google_product_category` ->
  `Health & Beauty > Personal Care > Massage & Relaxation`
- feed description rewritten to cosmetic language (no knee/back/joint claims)
- product display name: "Avnideep Pain Relief Oil" -> "Avnideep Warming Massage Oil"
  on the site and in both feeds. URL `/pain-oil/`, all SKUs and all prices are unchanged.

### 8.9 Domain-level block on the new dataset (2026-12-18)

After `avnideepayurveda.in` was attached to the new dataset (`41240566452194167`,
business `1175590258196401`), Events Manager showed the domain blocked again:
category "Health & wellness conditions", the same classification as the old
dataset. The trigger was confirmed as the `/pain-oil/` landing page (the "joint
page") plus the signals below, which the earlier Ads-policy cleanup (§8) had
left in place because Ads policy and data-source categorisation are different
checks: categorisation looks at *association* with conditions, not only claims.

Material changes made for the re-review request:

- **Pain-oil page:** body-part headings/cards ("घुटने, कमर और जोड़ों के लिए…"),
  the Orthopaedic-diagnosis doctor section, the "पुराने दर्द में 4–6/6–8 हफ्ते"
  timeline, the Diabetes FAQ and condition-targeting caution cards were rewritten
  as a plain daily-massage routine (visible FAQ **and** JSON-LD). Case images
  renamed (`knee/dard/kamar` filenames removed).
- **Homepage:** product card "Knee • Back • Joints", "Low energy & fatigue /
  Stress & sleeplessness / Slow recovery" benefit rows, "Results in Action",
  timeline FAQ and testimonial outcome claims removed/neutralised.
- **Shilajit page + blogs:** "Energy & Stamina" titles/meta/JSON-LD, benefits
  cards, the "Male vitality / reproductive health" blog card, the comparison
  table's condition rows and named-condition safety lines (diabetes/thyroid)
  rewritten as ingredient/routine information.
- **Blog slug:** `/blog/joint-pain-oil-ke-fayde/` -> `/blog/warming-massage-oil-guide/`
  (301 redirects added in `_redirects`; internal links, sitemap and the admin
  static-slug list updated).
- **Items still in place by design:** `/pain-oil/` URL and the "Pain Oil" product
  name (referenced by SKUs, feeds and checkout mapping), the standard
  "not intended to diagnose, treat, cure or prevent any disease" disclaimer.
- **Events/feeds:** event `content_name` no longer sends "…Vitality Shilajit…"
  (browser + server fallbacks); feed titles/descriptions no longer carry
  "Energy & Stamina / support recovery" or "does not treat …" wording.

Tests: targeted suites pass (`tracking`, `capi`, `order-api`, `pack-mapping`,
`meta-catalog-feed`, `reviews-marquee`, `checkout-hooks`). Two suites have
pre-existing failures unrelated to this change, verified against HEAD:
`pain-oil-story` (its `<div class="wrap">` slice marker does not exist in the
HEAD HTML either) and `gcr-optin` (checkout email-field feature absent from
HEAD app code). The image renames were verified on disk and all JSON-LD blocks
on the edited pages parse.

**Not a guarantee:** Meta may keep the category because the products themselves
(a stamina-positioned supplement and a massage oil) are health-related. The
cleanup only removes the explicit condition association so the re-review
request (§3, with §3.2) is based on changed pages. Do not create a new dataset
or mislabel the category to evade the restriction (§3.6). First read the exact
restriction level under "View details" for the domain (Core Setup / restricted
standard events / full) — that decides which events remain usable meanwhile.
