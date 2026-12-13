# Meta Ads + Lead Quality Feedback Setup — Avnideep Ayurveda

**Date:** 2026-12-13
**Site:** https://avnideepayurveda.in (`E:\Avnideep LIVE GitHub repo`, Cloudflare Pages `avnideep-shilajit-new`)
**Ye file server se block hai** (`functions/_middleware.js` me `META_*.md` pattern), isliye repo me rakhna safe hai.

---

## 0. Seedhi sachai pehle (aaj verify kiya)

| Cheez | Haqiqat |
|---|---|
| Live site ka pixel | `41240566452194167` — ye **purana pixel hai jo disable ho chuka hai** (`META_NEW_ACCOUNT_SETUP.md` §1 dekho). Is par ads/optimization nahi chalegi. |
| Local `META_ACCESS_TOKEN` | **Invalid hai** — Graph API ne turant bola: `190 / session invalid because the user logged out`. Ye token expire/revoke hai, isse CAPI live par nahi jayega. |
| Website ka code | Pixel + CAPI (browser + server, dedup ke saath) pehle se sahi wired hai. Nov-2026 audit (`META_PIXEL_CAPI_FULL_AUDIT.md`) ke critical fake-Purchase issues fix ho chuke hain. Tracking tests **55/55 pass** hain. |
| Lead quality loop (naya) | **Code ready + tests pass (18 naye tests).** Dashboard me Delivered/Fake/RTO update karte hi Meta ko stage event jayega (niche §3). Lekin Meta events tabhi **asli dataset** me jayenge jab naya pixel + naya token Cloudflare secrets me dalenge. |
| Payment method | USD ad account `act_1485739977037053` par abhi bhi payment method nahi hai (Dec-11 doc ke hisab se) — bina iske ads delivery nahi lenge. |

**Matlab:** Code side ka kaam ho gaya hai. Jo bachega wo sirf Meta side ka hai — naya pixel banana, token lena, payment method add karna. Ye OTP/login wala kaam sirf aap browser me kar sakte ho (admin account se). Neeche §1 me sirf wahi steps hain.

---

## 1. AAPKO KARNA HAI — browser me, 10 minute (admin account se)

Poori detail `META_NEW_ACCOUNT_SETUP.md` §2 me hai. Short me:

- **Path A (recommended):** Business **Avnideep Ayurveda** (`1175590258196401`) me Deep Mala (`122101177707570555`) ko **Full control/Admin** do → chat me likh do `admin de diya`. Phir pixel/catalog sab API se ban jayega, aapko aur kuch nahi.
- **Path B:** Admin login se Events Manager → Data Source banao → **naya Pixel ID yahan bhej do** (public ID hai, secret nahi).
- Agar device checkpoint ("you can't make this change") aaye to purana device/browser, VPN OFF, 1–3 din normal use — detail purane doc §2.1 me hai.

Saath me ye bhi kar do (Ads Manager / Business Settings, browser me):

- [ ] **Payment method add karo** — naya business ad account **`act_1046659181051633`** ("Avnideep Ayurveda", portfolio `1175590258196401` me bana hai, 2026-12-14) par. Yehi sales ads ke liye sahi account hai. Purane accounts use NAHI karne: personal INR `act_1155448847338096` (dataset se connected nahi) aur USD "Messaging campaigns" `act_1485739977037053` (dusra portfolio). Domain `avnideepayurveda.in` purane permanently-disabled portfolio (`966390764330818`) me locked hai — Meta support ne specialist release se mana kar diya (2026-12-14); domain verification ads ke liye zaroori nahi hai, month me ek baar retry karte rehna jab purana portfolio system delete kare.
- [ ] **Domain verify** — Business Settings → Brand Safety → Domains → `avnideepayurveda.in` verify (DNS TXT mile to bhej dena, Cloudflare par laga dunga).
- [ ] **Business verification** — Security Center me GST/Udyam + address proof.
- [ ] **CAPI token file me save karo** (pixel banne ke baad): Events Manager → pixel → Settings → Conversions API → Generate access token → token ko `C:\Users\ayurv\meta-capi-token.txt` me daal kar chat me likh do `token file me daal diya`. **Token chat me kabhi mat bhejo.**

Pixel ID + token milte hi main ye kar dunga (aapko nahi karna):

```powershell
cd "E:\Avnideep LIVE GitHub repo"
.\scripts\swap-meta-pixel.ps1 -NewPixelId <NAYA_PIXEL_ID>
npx wrangler pages secret put META_PIXEL_ID --project-name avnideep-shilajit-new      # value: naya pixel
npx wrangler pages secret put META_ACCESS_TOKEN --project-name avnideep-shilajit-new  # value: naya token (file se)
# Lead-quality endpoint ki key (random 32-byte hex banao, dashboard ko bhi yehi dena):
#   PowerShell 5.1: $b=New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [System.BitConverter]::ToString($b).Replace("-","").ToLower()
npx wrangler pages secret put LEAD_QUALITY_KEY --project-name avnideep-shilajit-new
# Optional: Graph API version upgrade (default v22.0 live par chal raha hai).
# v26.0 set karke Test Events me verify karo; fail ho to secret hata dena (v22.0 fallback):
npx wrangler pages secret put META_GRAPH_VERSION --project-name avnideep-shilajit-new   # value: v26.0
npx wrangler d1 execute avnideep-orders --file=migrations/0013_lead_quality.sql --remote
npx vitest run tests/tracking.test.js tests/capi.test.js tests/lead-quality.test.js
git add -A; git commit -m "Meta: new pixel + lead quality loop"; git push
```

> `META_TEST_EVENT_CODE` secret production me **kabhi set mat karna** (sirf pehle din Test Events verify karne ke liye temporarily, phir hata dena), warna saare server events test me jayenge.

---

## 2. Website se Meta ko abhi kya-kya jata hai (funnel)

| Stage | Event | Kab fire hota hai |
|---|---|---|
| Dekha | `PageView` (browser+server dedup) | Har page load |
| Product dekha | `ViewContent` | Product pages |
| Cart | `AddToCart` | Add-to-cart par |
| Checkout | `InitiateCheckout` | Checkout khulte hi |
| Payment select | `AddPaymentInfo` | COD/prepaid/advance radio par |
| Call/WhatsApp click | `Contact` | tel:/wa.me click |
| Order form bhara | `Lead` | Order submit par |
| **Number sahi confirm** | **`QualifiedLead`** (naya) | Dashboard me `confirmed` mark karte hi |
| **Delivered** | **`ConvertedLead`** (naya, value ke saath) | Dashboard me `delivered` mark karte hi |
| **Fake / RTO / Cancelled** | **`DisqualifiedLead`** (naya, reason ke saath) | Dashboard me fake/rto/cancelled mark karte hi |
| Asli paisa | `Purchase` | Prepaid: verified payment par. COD: confirmed order par (server-verify gate ke baad hi) |

`Purchase` purani tarah hi rehti hai — lead-quality usko replace nahi karta, uske *baad* ka sach (delivered hua ya fake nikla) alag stage events se Meta ko deta hai. Isse revenue double-count nahi hota.

---

## 3. Lead quality loop — dashboard me update = Meta ko signal

Dashboard me jab aap order ki quality update karoge, Meta ko ye jayega (hashed phone/name ke saath, taaki Meta sahi user ko match kare):

| Dashboard me mark karo | Meta event | `event_id` | custom_data me |
|---|---|---|---|
| Number sahi hai / confirmed | `QualifiedLead` | `<order_id>_qualified` | `lead_score: 0.8`, stage: Marketing Qualified Lead |
| Delivered | `ConvertedLead` | `<order_id>_delivered` | `value` (order amount), stage: Converted |
| Fake number | `DisqualifiedLead` | `<order_id>_disqualified` | `disqualifying_reason: fake_number` |
| Galat/band number | `DisqualifiedLead` | wahi | `invalid_number` |
| Duplicate order | `DisqualifiedLead` | wahi | `duplicate_order` |
| Galat address | `DisqualifiedLead` | wahi | `invalid_address` |
| RTO / refused | `DisqualifiedLead` | wahi | `rto` |
| Customer ne cancel kiya | `DisqualifiedLead` | wahi | `cancelled` |
| No response | `DisqualifiedLead` | wahi | `no_response` |
| Returned / refunded | `DisqualifiedLead` | wahi | `returned` / `refunded` |

Har stage ka `event_id` fixed hota hai, isliye ek hi update do baar bhejne par Meta duplicate nahi ginega (idempotent). `pending` mark karne par Meta ko kuch nahi jata.

### Dashboard ko sirf ek call jodna hai (agar dashboard direct status update karta hai)

Agar aapka dashboard (admin worker / uska frontend) pehle se `PATCH /api/order` par `status` bhejta hai to setup auto hai — website khud Meta ko bhej degi, dashboard ko kuch nahi karna.

Agar dashboard apne tareeke se status update karta hai to quality update ke time ye **ek fetch** jod do (key sirf server-side secret me rakho, browser JS me kabhi nahi):

```js
// order ki quality badalte hi ye call karo (admin worker ke server code se)
await fetch('https://avnideepayurveda.in/api/admin/lead-quality', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'x-lead-quality-key': process.env.LEAD_QUALITY_KEY, // wahi key jo Cloudflare secret me hai
  },
  body: JSON.stringify({
    order_id: 'AVN-XXXXXX',
    quality: 'delivered',        // confirmed | delivered | fake | duplicate | wrong_address | cancelled | rto | returned | refunded | no_response | pending
    reason: 'fake_number',       // sirf fake/rto type ke liye (upar wali table dekho)
    sync_status: true,           // optional: orders.status bhi isi quality se set kar do
  }),
});
// response: { ok:true, meta:{ sent:true/false, event_name, event_id, fbtrace_id, error } }
// meta.sent=false aaye to matlab quality save ho gayi par Meta token/pixel issue hai —
// error padh kar fix karo, dobara wahi call bhejne se event chala jayega (idempotent).
```

Status check karne ke liye: `GET /api/admin/lead-quality?order_id=...` (wahi key header).

### Roz ka routine (telecaller/admin ke liye)

1. Order aate hi call/WhatsApp par number verify karo → sahi hai to **confirmed** mark karo (`QualifiedLead` jayega).
2. Number fake/band/duplicate nikle → turant **fake + sahi reason** mark karo.
3. Courier delivered bole → **delivered** mark karo (usi din, late update = Meta attribution kamzor).
4. RTO/cancel/refused → usi din mark karo.

---

## 4. Events Manager me funnel set karo (pixel events aane ke 2–3 din baad)

Meta CRM docs ke hisab se system-generated stage events ko funnel me arrange karna padta hai, tabhi optimization quality seekhti hai:

1. Events Manager → naya dataset select karo → funnel configure karne ka prompt/settings aayega ("Configure your sales funnel" / conversion stages).
2. **Positive stages:** `Lead` → `QualifiedLead` → `ConvertedLead` (isi order me).
3. **Other / hatao:** `DisqualifiedLead` ko minus karke funnel ke positive stages se hatao. **Event dataset me rahega** — sirf positive funnel se hatega, isliye isse audience (fake exclusion) banegi.
4. Optimization target sabse pehle positive stage rakho jab volume bane (niche §5).

Agar funnel UI na dikhe to ye audience wali setting hi kaafi hai (neeche §5 step 3) — funnel config Meta ki taraf se baad me enable hota hai.

---

## 5. Ads Manager campaign recipe (galtiyaan na hon iske liye)

1. **Pehla campaign (volume ke liye):** Objective Sales → Conversion location **Website** → Dataset = naya pixel → Conversion event = **`Purchase`** (prepaid verified + confirmed COD). Chhota budget, 1–2 ad sets, broad audience.
2. **Quality test (jab delivered orders ~50/week ho jayein):** Events Manager → Custom Conversions → banao: Event = `ConvertedLead`. Ek test ad set is par optimize karo, `Purchase` wale se compare karo (cost per *delivered* order dekho, sirf order count nahi). Jo sasta delivered order de, usi ko scale karo.
3. **Exclusions har prospecting ad set me:**
   - Custom Audience: `DisqualifiedLead` events wale log (fake/RTO numbers) → **Exclude** karo.
   - Custom Audience: `ConvertedLead` / `Purchase` wale (purane sahi buyers) → prospecting se exclude, alag se unko repeat-offer campaign me rakho.
4. **Fake% par nazar:** Dashboard me `Disqualified / (Qualified + Disqualified)` ratio dekho. Agar zyada hai to creative/audience badlo — Meta ko fake signal ja raha hai, system dheere-dheere waisi audience se door hoga jahan fake zyada aata hai.
5. **Lead Ads (Instant Forms) chalane lago to:** wahi quality events kaam karenge; order ke saath `lead_id` (Meta lead id) bhi bhejo to Conversion Leads optimization khulta hai (condition: ≥200 leads/month, roz upload, target stage 28 din ke andar). Abhi website funnel hi main hai.

> Dhyaan: Meta `Purchase` ko kabhi retract nahi karta, isliye COD `Purchase` sirf *confirmed* order par jata hai (code me server-verify gate hai). Fake pakda gaya to `Purchase` wapas nahi hoga — isiliye quality stages + exclusions hi asal filter hain. Prepaid me fake lagbhag hota hi nahi (asli payment verified hota hai).

---

## 6. Deploy ke baad meri verification checklist

- [ ] `GET https://avnideepayurveda.in/api/config` → naya `meta_pixel_id`
- [ ] Live HTML/JS me purana `41240566452194167` kahin na dikhe
- [ ] Cloudflare secrets: `META_PIXEL_ID`, `META_ACCESS_TOKEN`, `LEAD_QUALITY_KEY` set; `META_TEST_EVENT_CODE` **nahi** set
- [ ] Events Manager → Test Events (pehle din ke liye): homepage `PageView`, product `ViewContent`, test COD order → `Lead` + `Purchase` (ek baar, dedup ke saath)
- [ ] Test order ko dashboard me `confirmed` → `QualifiedLead` dikhe; `delivered` → `ConvertedLead`; dusre test order ko `fake` → `DisqualifiedLead` (reason ke saath)
- [ ] `POST /api/admin/lead-quality` response me `meta.sent:true` aaye; D1 me `meta_quality_status='sent'`
- [ ] Ek din baad Events Manager dataset **Active**, last fired time update

## 7. Troubleshooting

| Symptom | Matlab / fix |
|---|---|
| `meta.sent:false, error:"meta_credentials_missing"` | Cloudflare me `META_PIXEL_ID`/`META_ACCESS_TOKEN` set nahi ya galat naam. Secret list check karo. |
| `meta.sent:false` + Meta error text | Token expire/revoke hua hai (purani galti dobara). Events Manager se naya system-user token banao, secret update karo, wahi quality call dobara bhejo — idempotent hai. |
| Events Manager me stage event nahi dikh raha | Pehle `/api/admin/lead-quality?order_id=` se `meta_quality_status` check karo. `sent` hai to dataset/pixel mismatch hai (token kisi aur pixel ka hai). |
| `401 Invalid key` | Dashboard wali `LEAD_QUALITY_KEY` Cloudflare secret se match nahi karti. |

---

## 8. Short me — aapko kya karna hai

1. **Admin account se** pixel banao ya admin access do (Path A/B, §1) + payment method add karo.
2. Pixel ID yahan bhej do; token `C:\Users\ayurv\meta-capi-token.txt` me daal kar bata do.
3. Baaki sab (website swap, secrets, migration, deploy, tests, Test Events verification) — ready hai, main kar dunga.
4. Dashboard wale dev/agent ko §3 wala ek fetch snippet de dena (ya bata dena ki dashboard `PATCH /api/order` status bhejta hai — phir kuch nahi karna, loop auto hai).
