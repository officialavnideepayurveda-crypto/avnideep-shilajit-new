/*
 * Avnideep - abandoned-checkout capture (beacon).
 *
 * Runs only where the checkout popup exists (#oForm). When the visitor has
 * typed a valid name + 10-digit mobile and then leaves (tab hidden, page
 * unload, popup close) or goes idle on the checkout for ~3 minutes, it sends a
 * fire-and-forget beacon to /api/cart-abandon. The server stores the lead and
 * alerts the owner on Telegram with a one-tap WhatsApp link.
 *
 * It never fires for a completed order: the app bundles set `avn_last_order`
 * (COD/advance) or `avn_rzp` (verified prepaid) before redirecting to the
 * thank-you page, and those are checked here.
 */
(function () {
  "use strict";

  var form = document.getElementById("oForm");
  if (!form) return;

  var IDLE_MS = 180000;        // 3 minutes on the checkout = likely abandoned
  var THROTTLE_MS = 1800000;   // do not ping the same number twice in 30 min

  function byId(id) { return document.getElementById(id); }
  function digits(s) { return String(s == null ? "" : s).replace(/[^0-9]/g, ""); }
  function trim(s) { return String(s == null ? "" : s).replace(/^\s+|\s+$/g, ""); }
  function ss(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }

  function phone() {
    var el = byId("tcPhoneInput");
    var d = digits(el && el.value);
    if (d.length > 10) d = d.slice(-10);
    return d;
  }
  function name() {
    var el = byId("cName");
    return trim(el && el.value).slice(0, 100);
  }
  function valid() {
    return /^[6-9]\d{9}$/.test(phone()) && name().length >= 2;
  }
  function done() {
    if (ss("avn_last_order") || ss("avn_rzp")) return true;
    return /thank-?you/i.test(location.pathname || "");
  }

  function product() {
    var b = document.querySelector("#orderPopup .oh-prod-x b") ||
            document.querySelector(".oh-prod-x b");
    return b ? trim(b.textContent).slice(0, 200) : trim(document.title).slice(0, 200);
  }
  function pack() {
    var el = byId("ohPack");
    return el ? trim(el.textContent).slice(0, 80) : "";
  }
  function amount() {
    var el = byId("sTot") || byId("sAmt");
    var n = Number(digits(el && el.textContent));
    return n > 0 ? n : 0;
  }
  function method() {
    var el = document.querySelector('input[name="paymentMethod"]:checked');
    return el ? String(el.value || "").slice(0, 30) : "";
  }
  function state() { try { return window.AVN_CART_STATE || null; } catch (e) { return null; } }
  function cartLines() {
    var st = state();
    if (!st || !st.items || !st.items.length) return "";
    return st.items.map(function (it) {
      return it.name + (it.pack ? " (" + it.pack + ")" : "") + " x" + it.qty;
    }).join("; ").slice(0, 500);
  }
  function cartJson() {
    var st = state();
    if (!st || !st.items || !st.items.length) return "";
    try {
      return JSON.stringify(st.items.map(function (it) {
        return { id: it.id, name: it.name, pack: it.pack, qty: it.qty };
      })).slice(0, 4000);
    } catch (e) { return ""; }
  }
  function utm(key) {
    try { return new URLSearchParams(location.search).get(key) || ""; }
    catch (e) { return ""; }
  }
  function visitorId() {
    try { return localStorage.getItem("avnideep_vid") || ""; } catch (e) { return ""; }
  }

  function payload() {
    return {
      phone: phone(),
      name: name(),
      product: product(),
      pack: pack(),
      amount: amount(),
      cartLines: cartLines(),
      cartJson: cartJson(),
      pageUrl: location.href.slice(0, 500),
      method: method(),
      utmSource: utm("utm_source").slice(0, 100),
      utmMedium: utm("utm_medium").slice(0, 100),
      utmCampaign: utm("utm_campaign").slice(0, 100),
      visitorId: visitorId().slice(0, 80)
    };
  }

  var sending = false;
  function ping(reason) {
    if (sending || !valid() || done()) return;
    var ph = phone();
    var key = "avn_abandon_pinged_" + ph;
    var last = 0;
    try { last = Number(sessionStorage.getItem(key) || 0); } catch (e) {}
    if (last && (Date.now() - last) < THROTTLE_MS) return;

    sending = true;
    try { sessionStorage.setItem(key, String(Date.now())); } catch (e) {}

    var data = JSON.stringify(payload());
    var sent = false;
    try {
      if (navigator.sendBeacon) {
        sent = navigator.sendBeacon("/api/cart-abandon",
          new Blob([data], { type: "application/json" }));
      }
    } catch (e) { sent = false; }
    if (!sent) {
      try {
        fetch("/api/cart-abandon", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: data,
          keepalive: true
        }).catch(function () {});
      } catch (e) {}
    }
    sending = false;
  }

  var timer = null;
  function arm() {
    if (timer) clearTimeout(timer);
    if (!valid() || done()) return;
    timer = setTimeout(function () { ping("idle"); }, IDLE_MS);
  }

  form.addEventListener("input", arm);
  form.addEventListener("change", arm);
  document.addEventListener("focusin", function (e) {
    if (e.target && (e.target.id === "cName" || e.target.id === "tcPhoneInput")) arm();
  });

  window.addEventListener("pagehide", function () {
    if (timer) clearTimeout(timer);
    ping("pagehide");
  });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") ping("hidden");
  });

  // Popup closed via the X button or the dim backdrop.
  document.addEventListener("click", function (e) {
    var t = e.target;
    if (!t) return;
    var isClose = (t.id === "orderPopupOverlay") ||
                  (t.closest && t.closest(".popup-close"));
    if (isClose) setTimeout(function () { ping("close"); }, 500);
  }, true);

  setTimeout(arm, 1500);
  window.AVN_ABANDON = { ping: ping };
})();
