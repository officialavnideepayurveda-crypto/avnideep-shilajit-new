# Meta New Account Setup — Pixel, CAPI, Catalog, Custom Conversions

**Date:** 2026-12-11
**Site:** https://avnideepayurveda.in
**Repo:** `E:\Avnideep LIVE GitHub repo` (Cloudflare Pages project `avnideep-shilajit-new`)

> This file is blocked from being served by `functions/_middleware.js`
> (`/^\/META_[A-Za-z0-9_-]*\.md$/`), so it is safe to keep in the repo.

---

## 1. Kya hua (facts, MCP + Graph API se verify kiye)

| Cheez | Detail |
|---|---|
| Purana pixel | `41240566452194167` — dusre (purane) account ka tha, **disable** ho gaya hai. Naye token se uska access hi nahi milta (`Missing perms`). Isi liye website ab usi dead pixel ko bhej rahi hai — ads ke liye bekaar. |
| Naya MCP account | User **Deep Mala** (`122101177707570555`), token local env `META_ACCESS_TOKEN` me hai. Permissions: `ads_management, business_management, catalog_management, ads_read` — sab sahi hain. |
| Target business | **Avnideep Ayurveda** `1175590258196401` (Page: **Avnideep Ayurveda** `1609652985555086`, ad account `act_1485739977037053` USD, ACTIVE, **payment method nahi hai**). |
| Dusra business | Avnideep Ayurveda India `1746861213667971` — khali hai (na page, na ad account). Use nahi karna. |
| Personal account | INR ad account `act_1155448847338096` + pixel `2041025136578437` — ye personal hai, business ads isse nahi chalenge. Use nahi karna. |
| **Blocker** | Business A ka **Admin dusra account hai** ("Deep mala" `122119390508339698`). Naya token user admin nahi hai, isliye pixel/catalog creation API pe ruk gaya: Graph API → `2FA required ... 2fac-protected business`, MCP → `No permission to set associated pixel's business` / catalog pe Meta ne Hindi me bola: *"आप व्यवसाय के प्रशासक नहीं हैं"*. |
| Page access | Token user ko Avnideep Ayurveda Page se ads chalane ka access **hai** (MCP `ads_get_user_pages` se confirm). Ads Page se hi chalenge. |

**Seedhi baat:** Pixel banana Meta me business-admin ka kaam hai. OTP chat me dene se API unlock nahi hoga (aur safe bhi nahi hai) — 2FA code sirf browser me, admin login pe lagega. Isliye neeche wala 1 admin step zaroori hai. Uske baad baaki sab main MCP/API se kar dunga.

---

## 2. USER KO KARNA HAI — sirf 1 step, 5 minute (browser me)

Admin wale account se login karo (jis email/FB account se Avnideep Ayurveda business + page bana tha — wahi "Deep mala" admin account). **Do path me se ek chuno:**

### Path A (Recommended — iske baad main sab kar dunga)
1. https://business.facebook.com → top-left business select karo: **Avnideep Ayurveda**
2. **Business Settings → Users → People → Add** → "Deep Mala" ko add karo (us account ka email jo MCP token wala hai). Agar email na mile to user ID search karo: `122101177707570555`
3. Role do: **Full control / Admin** (ya kam se kam: Manage ad accounts + Manage data sources/pixels + Manage catalogs)
4. Us account se invite **Accept** karo.
5. Yahan chat me likh do: **`admin de diya`**
   → Main phir MCP se naya pixel, catalog, automatic matching, custom conversions (jahan API dega) sab bana dunga. Aapko aur kuch nahi karna padega, sirf CAPI token generation ke liye file wala step (§4) rahega.

### Path B (Agar admin access nahi de sakte)
1. https://business.facebook.com/events_manager → business **Avnideep Ayurveda** select karo
2. **Data Sources → + Create Data Source → Website** → Naam: `Avnideep Ayurveda Website` → Create
3. OTP aayega — **browser me daal do** (chat me mat bhejo).
4. Bana hua **Pixel ID yahan bhej do** (ye secret nahi hai, public ID hai).
   → Main website me pixel replace + CAPI secrets ke liye aage badhunga.

---

### 2.1 Agar "You can't make this change at the moment" (device checkpoint) aaye

Meta ne admin account ko naye device se sensitive change (admin add karna / pixel banana) rok diya hai:
*"we noticed you are using a device you don't usually use... We'll allow you to make this change after you've used this device for a while."*

Iska API/MCP bypass nahi hai aur OTP isko khol nahi sakta. Kya karna hai:

1. **Wahi device/browser use karo jahan ye account hamesha chalta hai** (purana laptop/PC, wahi Chrome profile jahan pehle se login hai). Naya browser, incognito, dusra PC ya VPN is lock ko aur badha dega — **VPN bilkul OFF** rakho, wahi network/location.
2. Mobile app try karo agar admin account phone pe logged in hai — app aksar trusted device hota hai.
3. 1–3 din tak sirf normal use karo (login, feed, page/business settings kholna-dekhna). Koi sensitive change (password, email, page role, ad account) mat karo. Time Meta khud tay karta hai — koi fixed ghanta nahi hota.
4. Agar screen pe **identity confirm** (photo ID) maange to wahi browser flow complete karo — ye checkpoint kholne ka official tareeka hai.
5. Lock khulte hi §2 Path A dobara karo: Business Settings → People → Deep Mala (`122101177707570555`) ko Admin do → yahan `admin de diya` likh do.

**Temporary option (aapki marzi):** personal INR account ka pixel `2041025136578437` pehle se bana hai. Lock khulne tak usi se website tracking + Page se ads shuru kiye ja sakte hain, phir Business A pixel banne pe swap kar denge. Business-level catalog isse nahi banega.

**2FA ke alawa check kiye gaye raste (2026-12-11, API se test kiye hue):**

| Rasta | Result |
|---|---|
| Business A ka purana dataset `1481615483396776` ("WhatsApp Marketing Message Event Sharing") USD ad account se share karna | ❌ Meta: *"only business admin can share pixel to account"* |
| Personal pixel `2041025136578437` Business A ke USD ad account se share karna | ❌ Wahi error — business-owned account pe pixel share karne ke liye usi business ka admin chahiye |
| Bina pixel ke Business A (USD) account se ads — jaise Click-to-WhatsApp / messaging campaigns (account ka naam hi "Messaging campaigns" hai) | ✅ Possible hai, website pixel ki zaroorat nahi. Pehle us account me payment method add karna hoga — token-user login se billing try karo, ye admin-device lock se alag hai |
| Personal INR account se poora setup (pixel `2041025136578437` website pe + Page se ads) | ✅ Sabse tez rasta — pixel pehle se bana hai, is account pe koi lock nahi |

## 3. Pixel milte hi main kya karunga (website connect)

Naya pixel ID pehle se site ki architecture me 1 jagah badalne se connect hota hai, phir bhi main code me permanent replace karunga taaki purana ID kahin bache na:

```powershell
# 1) Saari HTML files + meta-track.js + middleware/config me pixel ID replace
.\scripts\swap-meta-pixel.ps1 -NewPixelId <NAYA_PIXEL_ID>

# 2) CAPI ke 2 secrets Cloudflare Pages project me set karo (value prompt pe dalega)
npx wrangler pages secret put META_PIXEL_ID --project-name avnideep-shilajit-new
npx wrangler pages secret put META_ACCESS_TOKEN --project-name avnideep-shilajit-new

# 3) Tests + deploy
npx vitest run tests/tracking.test.js tests/capi.test.js tests/meta-catalog-feed.test.js
git add -A; git commit -m "Meta: new pixel <ID> (old disabled pixel replaced)"; git push

# 4) Verify
curl https://avnideepayurveda.in/api/config    # meta_pixel_id = naya ID aana chahiye
```

Website pe events pehle se wired hain (koi naya code nahi lagana): `PageView, ViewContent, AddToCart, InitiateCheckout, AddPaymentInfo, Lead, Contact, Purchase` — browser Pixel + server CAPI, same `event_id` dedup ke saath (`assets/meta-track.js`, `functions/api/events.js`, `_capi.js`, `order.js`).

> Note: `ads_pixel_event_create` (MCP) site pe **use nahi karna** — wo no-code button/URL rules banata hai Events Manager se. Hamari site manually `fbq` events bhejti hai; dono chalu karne se duplicate events honge.

---

## 4. CAPI access token (pixel banne ke baad, 2 minute)

Token **chat me mat bhejo**. Is tarah do:

1. Events Manager → naya pixel select → **Settings → Conversions API → Generate access token**
2. Token copy karke is file me save karo (repo ke **bahar**, taaki git me na jaye):
   `C:\Users\ayurv\meta-capi-token.txt`
3. Chat me likh do: **`token file me daal diya`**
   → Main `wrangler secret put META_ACCESS_TOKEN` kar dunga, phir **file delete** kar dunga.

Test mode ke liye (optional pehle din): Events Manager → Test Events se `testeventcode` milta hai — production me `META_TEST_EVENT_CODE` secret **set bilkul mat karna**, warna saare server events test me jayenge.

---

## 5. Catalog (Business A me — pixel ke baad main MCP se bana dunga)

Abhi Business A me catalog **0** hai (MCP se confirm). Feed ready hai:
https://avnideepayurveda.in/meta-catalog-feed.csv (4 products, daily fetch ke liye sahi).

Admin access milte hi:
- MCP `ads_catalog_create` (business `1175590258196401`, naam `Avnideep Ayurveda Products`, feed URL upar wala)
- Phir `ads_catalog_event_source_connect` se **naya pixel catalog se connect** (dynamic ads / Advantage+ catalog ke liye `content_ids` match hona zaroori hai — site lowercase IDs bhejti hai: `avn-6pro-001, avn-oil-001, avn-hair-001, avn-balm-001`)

Pack SKUs (`-002/-003`) abhi feed me nahi hain (Google Merchant feed me jaan-bujh ke nahi dale — same URL pe price mismatch hota hai, `merchant-feed.xml` header comment dekho). Meta-only pack feed chahiye to alag decision lagega; abhi singles se catalog ads chalenge.

---

## 6. Custom Conversions (pixel events aane ke baad)

Site ke events ready hain, to Events Manager me ye custom conversions banao
(**Events Manager → Custom conversions → Create custom conversion**), ya Ads Manager campaign banate time inhi standard events ko conversion event choose karo:

| # | Naam | Rule | Kab use hoga |
|---|---|---|---|
| 1 | Purchase - Avnideep | Event = `Purchase` | Main sales objective / ROAS optimization |
| 2 | Initiate Checkout | Event = `InitiateCheckout` | Checkout intent, warm audiences |
| 3 | Add To Cart | Event = `AddToCart` | Retargeting (cart chhoda) |
| 4 | Lead - Order Form | Event = `Lead` | Form bharne wale (COD orders) |
| 5 | Contact - Call/WhatsApp | Event = `Contact` | Call/WhatsApp click wale |
| 6 | Product View | Event = `ViewContent` | Product dekha, kharida nahi — retargeting pool |

Agar account pe Meta ne custom conversions banana band kiya ho (naye UI me aksar aisa hota hai), to koi baat nahi — Ads Manager me campaign/ad set banate waqt **dataset (naya pixel) + standard event (Purchase)** seedha select hota hai, wahi kaam karta hai.

---

## 7. Ads chalne se pehle ki checks (§2 ke baad bhi ye rehenga)

- [ ] **Payment method add karo** — `act_1485739977037053` pe abhi payment method **nahi** hai (MCP se confirm). Ads Manager → Billing → payment method add karo, warna ads delivery nahi lenge. (USD account hai — billing USD me hogi; INR chahiye to company decision lagega, main badal nahi sakta.)
- [ ] **Domain verify karo** — Business Settings → Brand Safety → Domains → `avnideepayurveda.in` add + verify (DNS TXT). TXT value mile to yahan bhej dena, main Cloudflare DNS pe laga dunga.
- [ ] **Business verification** — dono business abhi `not_verified` hain. Security Center me GST/Udyam + address proof do (ads limits isse khulte hain).
- [ ] **Pixel Terms accept** — pixel banate waqt Events Manager pe Terms accept karna padta hai (browser me admin se).
- [ ] Page **Avnideep Ayurveda** se hi ad chalega — ad banate waqt Page yahi select karna (access confirm hai).

## 8. Deploy ke baad verification (meri checklist)

- [ ] `GET /api/config` → naya `meta_pixel_id`
- [ ] Live HTML me purana `41240566452194167` kahin na dikhe
- [ ] Events Manager → Test Events: homepage `PageView`, product page `ViewContent`, test COD order pe `Purchase` **ek baar** (browser + server dedup)
- [ ] D1 `purchase_capi_sent` sirf tabhi `1` jab Meta `events_received > 0` de
- [ ] Ek din baad: Events Manager me dataset **Active** dikhe, last fired time update ho

---

## 9. Short me — aapko kya karna hai

1. **Admin account se** Business A me ya to (Path A) MCP wale Deep Mala ko Admin do, ya (Path B) Events Manager se pixel banao aur ID bhej do. OTP browser me hi daalna.
2. Pixel banne ke baad CAPI token file me save karke bata dena (`C:\Users\ayurv\meta-capi-token.txt`).
3. Ads Manager me payment method add kar dena.

Baaki sab — pixel website me lagana, CAPI connect, catalog, custom conversions ki list, tests, deploy, verification — main kar dunga.

## 10. Lead quality feedback loop (2026-12-13 update)

Dashboard me Delivered/Fake/RTO update → Meta ko `QualifiedLead`/`ConvertedLead`/`DisqualifiedLead` stage event bhejna code me ready hai (tests pass). Pixel/token milte hi `LEAD_QUALITY_KEY` secret + migration `0013_lead_quality.sql` lagana hai. Poora setup, dashboard integration snippet aur campaign recipe: **`META_LEAD_QUALITY_SETUP.md` §3–§5** dekho. Note: 2026-12-13 ko local `META_ACCESS_TOKEN` invalid nikla (Graph 190 — user logged out), naya token Events Manager se hi aayega.
