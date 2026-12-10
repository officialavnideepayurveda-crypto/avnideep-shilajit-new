/* Real order-proof popup (honest replacement for the old fake one).
   Shows only what /api/social-proof returns (counts + product +
   recency), max 3 times per session, bottom-left so it never fights
   the WhatsApp float (bottom-right) or the sticky buy bar.
   Close button dismisses it for the whole session. */
(function () {
  'use strict';
  try { if (sessionStorage.getItem('avd_sp_closed') === '1') return; } catch (e) {}
  if (document.querySelector('.avd-sp')) return;

  function parseUtc(s) {
    if (!s) return null;
    var d = new Date(String(s).replace(' ', 'T') + (String(s).indexOf('Z') === -1 ? 'Z' : ''));
    return isNaN(d.getTime()) ? null : d;
  }

  function agoText(d) {
    var mins = Math.floor((Date.now() - d.getTime()) / 60000);
    if (mins < 1) return 'thodi der pehle';
    if (mins < 60) return mins + ' minute pehle';
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + ' ghante pehle';
    var days = Math.floor(hrs / 24);
    if (days <= 1) return 'kal';
    return days + ' din pehle';
  }

  if (!document.getElementById('avd-sp-style')) {
    var st = document.createElement('style');
    st.id = 'avd-sp-style';
    st.textContent =
      '.avd-sp{position:fixed;left:16px;bottom:88px;z-index:95;max-width:min(320px,calc(100vw - 32px));background:#fff;' +
      'border:1px solid #E7EFEA;border-radius:14px;box-shadow:0 12px 32px rgba(10,40,30,.18);' +
      'padding:12px 38px 12px 14px;display:flex;gap:10px;align-items:flex-start;opacity:0;' +
      'transform:translateY(8px);transition:opacity .35s ease,transform .35s ease;pointer-events:none}' +
      '.avd-sp.show{opacity:1;transform:none;pointer-events:auto}' +
      '.avd-sp-icon{width:32px;height:32px;flex:0 0 32px;border-radius:50%;background:#EAF7F0;color:#0E7A4D;' +
      'display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:800}' +
      '.avd-sp-txt{font-size:13px;line-height:1.45;color:#334155}' +
      '.avd-sp-txt b{color:#12362A}' +
      '.avd-sp-close{position:absolute;top:6px;right:8px;background:none;border:0;font-size:18px;line-height:1;color:#8592A0;cursor:pointer;padding:2px 4px}';
    document.head.appendChild(st);
  }

  var box = document.createElement('div');
  box.className = 'avd-sp';
  box.setAttribute('role', 'status');
  var icon = document.createElement('div');
  icon.className = 'avd-sp-icon';
  icon.textContent = '✓';
  var txt = document.createElement('div');
  txt.className = 'avd-sp-txt';
  var closeBtn = document.createElement('button');
  closeBtn.className = 'avd-sp-close';
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Band karein');
  closeBtn.textContent = '×';
  box.appendChild(icon);
  box.appendChild(txt);
  box.appendChild(closeBtn);
  document.body.appendChild(box);

  var stopped = false;
  var shows = 0;
  function hide() { box.classList.remove('show'); }
  closeBtn.addEventListener('click', function () {
    stopped = true;
    try { sessionStorage.setItem('avd_sp_closed', '1'); } catch (e) {}
    hide();
  });

  function tick() {
    if (stopped || shows >= 3) return;
    shows++;
    box.classList.add('show');
    setTimeout(hide, 6000);
    if (shows < 3) setTimeout(tick, 45000);
  }

  fetch('/api/social-proof', { credentials: 'omit' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (stopped || !d || !d.ok) return;
      var b = document.createElement('b');
      var rest = '';
      if (d.count_24h >= 1) {
        b.textContent = d.count_24h === 1 ? 'Aaj 1 order' : 'Aaj ' + d.count_24h + ' orders';
        rest = ' hue hain — dhanyavaad aapke bharose ke liye';
      } else if (d.last && d.last.created_at) {
        var when = parseUtc(d.last.created_at);
        if (!when) return;
        var daysAgo = Math.floor((Date.now() - when.getTime()) / 86400000);
        if (daysAgo > 7) return; // too old to be meaningful proof
        b.textContent = d.last.product_short || 'Avnideep product';
        rest = ' ka order ' + agoText(when) + ' hua';
      } else {
        return; // nothing real to show — stay hidden
      }
      txt.appendChild(b);
      txt.appendChild(document.createTextNode(rest));
      setTimeout(tick, 6000);
    })
    .catch(function () { /* silent: popup simply never appears */ });
})();
