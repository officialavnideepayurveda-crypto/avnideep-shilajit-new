/* ============================================================
 * Avnideep — Checkout WhatsApp OTP (mandatory)
 *
 * Checkout form (#oForm) ke phone field ke neeche OTP block lagata hai:
 * customer apne WhatsApp par 6-digit OTP leta hai, verify karta hai,
 * tabhi order submit hota hai. Server (/api/order) bhi token ko CRM
 * se re-validate karta hai — ye file sirf UX gate hai.
 *
 * - OTP API calls same-origin proxy (/api/otp-send, /api/otp-verify)
 *   se jati hain; koi secret browser me nahi hota.
 * - Submit ko document-capture par rokta hai jab tak current phone
 *   verify na ho. Phone badalne par verification reset hoti hai.
 * - Verified token ko /api/order POST body me otp_token jodta hai
 *   (window.fetch wrap) — app-*.v3.js ki copies me koi change nahi.
 * ============================================================ */
(function () {
  "use strict";
  if (window.__AVN_WA_OTP_INIT__) return;
  window.__AVN_WA_OTP_INIT__ = true;

  var verifiedPhone = null;   // 10-digit phone jiska OTP verify hua
  var otpToken = null;        // CRM proof token (order ke saath jayega)
  var verificationId = null;
  var resendLeft = 0;
  var resendTimer = null;

  var box, sendBtn, verifyRow, otpInput, verifyBtn, resendBtn, doneRow, msgEl, phoneEl;

  function digits10(v) {
    return String(v || "").replace(/[^0-9]/g, "").slice(-10);
  }
  function validPhone(p) {
    return /^[6-9]\d{9}$/.test(p);
  }
  function showMsg(text, ok) {
    if (!msgEl) return;
    msgEl.textContent = text || "";
    msgEl.style.color = ok ? "#1e7d32" : "#c62828";
  }
  function stopResendTimer() {
    if (resendTimer) { clearInterval(resendTimer); resendTimer = null; }
    resendLeft = 0;
  }
  function startResendTimer(seconds) {
    stopResendTimer();
    resendLeft = seconds || 60;
    if (resendBtn) resendBtn.disabled = true;
    resendTimer = setInterval(function () {
      resendLeft -= 1;
      if (resendLeft <= 0) {
        stopResendTimer();
        if (resendBtn) { resendBtn.disabled = false; resendBtn.textContent = "OTP phir bhejo"; }
      } else if (resendBtn) {
        resendBtn.textContent = "OTP phir bhejo (" + resendLeft + "s)";
      }
    }, 1000);
    if (resendBtn) resendBtn.textContent = "OTP phir bhejo (" + resendLeft + "s)";
  }
  function resetVerification() {
    verifiedPhone = null;
    otpToken = null;
    verificationId = null;
    stopResendTimer();
    if (verifyRow) verifyRow.style.display = "none";
    if (doneRow) doneRow.style.display = "none";
    if (sendBtn) { sendBtn.style.display = ""; sendBtn.disabled = false; sendBtn.textContent = "OTP bhejo WhatsApp par"; }
    if (otpInput) otpInput.value = "";
  }
  function markVerified(phone, token) {
    verifiedPhone = phone;
    otpToken = token;
    if (verifyRow) verifyRow.style.display = "none";
    if (sendBtn) sendBtn.style.display = "none";
    if (doneRow) doneRow.style.display = "";
    showMsg("", true);
    try { window.__AVN_WA_OTP__ = { phone: verifiedPhone, token: otpToken }; } catch (e) {}
  }

  function sendOTP() {
    var phone = digits10(phoneEl && phoneEl.value);
    if (!validPhone(phone)) {
      showMsg("Pehle sahi 10-digit mobile number daalein.", false);
      if (phoneEl) phoneEl.focus();
      return Promise.resolve(false);
    }
    sendBtn.disabled = true;
    sendBtn.textContent = "OTP bheja ja raha hai…";
    showMsg("", true);
    return fetch("/api/otp-send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ phone: phone })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok || !data.ok || !data.verification_id) {
          throw new Error(data.error || "OTP nahi bheja gaya. Dobara try karein.");
        }
        return data;
      });
    }).then(function (data) {
      verificationId = data.verification_id;
      if (verifyRow) verifyRow.style.display = "";
      sendBtn.disabled = false;
      sendBtn.textContent = "OTP dobara bhejo";
      showMsg("OTP aapke WhatsApp par bhej diya gaya hai. 5 minute me expire hoga.", true);
      startResendTimer(data.resend_available_in || 60);
      if (otpInput) { otpInput.value = ""; otpInput.focus(); }
      return true;
    }).catch(function (err) {
      sendBtn.disabled = false;
      sendBtn.textContent = "OTP bhejo WhatsApp par";
      showMsg(String(err && err.message ? err.message : err), false);
      return false;
    });
  }

  function verifyOTP() {
    var otp = digits10(otpInput && otpInput.value).slice(0, 6);
    if (!verificationId) {
      showMsg("Pehle OTP mangwayein, phir verify karein.", false);
      return;
    }
    if (!/^\d{6}$/.test(otp)) {
      showMsg("6-digit OTP daalein.", false);
      if (otpInput) otpInput.focus();
      return;
    }
    verifyBtn.disabled = true;
    verifyBtn.textContent = "Verify ho raha hai…";
    fetch("/api/otp-verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ verification_id: verificationId, otp: otp })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok || !data.ok || !data.token) {
          var e = new Error(data.error || "Galat OTP hai.");
          e.data = data;
          throw e;
        }
        return data;
      });
    }).then(function (data) {
      verifyBtn.disabled = false;
      verifyBtn.textContent = "OTP Verify Karo";
      stopResendTimer();
      var phone = digits10(phoneEl && phoneEl.value);
      markVerified(phone, data.token);
    }).catch(function (err) {
      verifyBtn.disabled = false;
      verifyBtn.textContent = "OTP Verify Karo";
      var data = err && err.data ? err.data : {};
      if (data.maxed_out) {
        resetVerification();
        showMsg("Galat OTP ki limit poori ho gayi. Naya OTP mangwayein.", false);
      } else {
        var extra = typeof data.attempts_remaining === "number" ? " " + data.attempts_remaining + " attempts bache hain." : "";
        showMsg(String(err && err.message ? err.message : err) + extra, false);
        if (otpInput) { otpInput.value = ""; otpInput.focus(); }
      }
    });
  }

  function init() {
    phoneEl = document.getElementById("tcPhoneInput");
    var form = document.getElementById("oForm");
    if (!phoneEl || !form) return; // checkout form nahi hai is page par

    box = document.createElement("div");
    box.id = "waOtpBox";
    box.style.cssText = "margin:10px 0 2px;text-align:left";
    box.innerHTML =
      '<div id="waOtpMsg" style="font-size:13px;margin:4px 0;min-height:16px"></div>' +
      '<button type="button" id="waOtpSendBtn" style="width:100%;padding:10px 12px;border-radius:10px;border:1.5px solid #1e7d32;background:#e8f5e9;color:#14532d;font-weight:700;font-size:14px;cursor:pointer">OTP bhejo WhatsApp par</button>' +
      '<div id="waOtpVerifyRow" style="display:none;margin-top:8px">' +
        '<div style="display:flex;gap:8px">' +
          '<input id="waOtpInput" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6-digit OTP" style="flex:1;padding:10px 12px;border:1.5px solid #ccc;border-radius:10px;font-size:16px;letter-spacing:3px;text-align:center">' +
          '<button type="button" id="waOtpVerifyBtn" style="padding:10px 14px;border-radius:10px;border:0;background:#7A0C0C;color:#fff;font-weight:700;font-size:14px;cursor:pointer;white-space:nowrap">OTP Verify Karo</button>' +
        "</div>" +
        '<button type="button" id="waOtpResendBtn" disabled style="margin-top:6px;padding:0;border:0;background:none;color:#1e7d32;font-size:13px;font-weight:600;cursor:pointer">OTP phir bhejo (60s)</button>' +
      "</div>" +
      '<div id="waOtpDone" style="display:none;margin-top:2px;padding:9px 12px;border-radius:10px;background:#e8f5e9;color:#14532d;font-weight:700;font-size:14px">✓ Number verified — ab order place kar sakte hain</div>';

    var anchor = phoneEl.closest(".phone-input-wrap") || phoneEl.parentElement || phoneEl;
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(box, anchor.nextSibling);
    else form.insertBefore(box, phoneEl.nextSibling);

    sendBtn = document.getElementById("waOtpSendBtn");
    verifyRow = document.getElementById("waOtpVerifyRow");
    otpInput = document.getElementById("waOtpInput");
    verifyBtn = document.getElementById("waOtpVerifyBtn");
    resendBtn = document.getElementById("waOtpResendBtn");
    doneRow = document.getElementById("waOtpDone");
    msgEl = document.getElementById("waOtpMsg");

    sendBtn.addEventListener("click", function () { sendOTP(); });
    verifyBtn.addEventListener("click", verifyOTP);
    resendBtn.addEventListener("click", function () { if (resendLeft <= 0) sendOTP(); });
    otpInput.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); verifyOTP(); } });

    // Phone number badla to purana verification invalid.
    phoneEl.addEventListener("input", function () {
      var p = digits10(phoneEl.value);
      if (verifiedPhone && p !== verifiedPhone) {
        resetVerification();
        showMsg("", true);
      }
    });

    // Submit gate: capture phase me document par — app ke form handler
    // tak event pahuchne se pehle ruk jata hai jab OTP verify na ho.
    document.addEventListener("submit", function (e) {
      if (!e.target || e.target.id !== "oForm") return;
      var current = digits10(phoneEl.value);
      if (otpToken && verifiedPhone === current) return; // verified — jane do
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      showMsg("Order se pehle WhatsApp OTP verify karein.", false);
      try { box.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (err) {}
      if (verificationId && verifyRow && verifyRow.style.display !== "none" && otpInput) otpInput.focus();
      else if (sendBtn) sendBtn.focus();
    }, true);

    // Token transport: /api/order POST body me otp_token jodo.
    // (Sirf POST — Razorpay confirm wala PATCH untouched rahega.)
    if (!window.__AVN_WA_OTP_FETCH_WRAPPED__) {
      window.__AVN_WA_OTP_FETCH_WRAPPED__ = true;
      var origFetch = window.fetch;
      window.fetch = function (input, init) {
        try {
          var url = typeof input === "string" ? input : (input && input.url) || "";
          var method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
          if (otpToken && method === "POST" && /\/api\/order(?:\?.*)?$/.test(url) && init && typeof init.body === "string") {
            var payload = JSON.parse(init.body);
            payload.otp_token = otpToken;
            init = Object.assign({}, init, { body: JSON.stringify(payload) });
          }
        } catch (err) { /* body parse fail = original call rehne do, server OTP gate pakdega */ }
        return origFetch.call(this, input, init);
      };
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
