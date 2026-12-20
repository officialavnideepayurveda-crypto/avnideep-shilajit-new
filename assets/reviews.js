/* AvdReviews — customer review form + approved reviews list.
   Used on the Shilajit and Warming Massage Oil product pages via the
   [data-avd-reviews] widget. Submissions go to /api/reviews and stay
   hidden until an admin approves them. Rendering uses textContent
   only (no innerHTML with user data). */
(function () {
  'use strict';

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function starsText(rating) {
    var r = Math.max(0, Math.min(5, parseInt(rating, 10) || 0));
    var s = '';
    for (var i = 0; i < 5; i++) s += i < r ? '★' : '☆';
    return s;
  }

  function fmtDate(raw) {
    if (!raw) return '';
    var d = new Date(String(raw).replace(' ', 'T') + (String(raw).indexOf('Z') === -1 ? 'Z' : ''));
    if (isNaN(d.getTime())) return '';
    try {
      return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    } catch (e) { return ''; }
  }

  function initWidget(root) {
    if (!root || root.dataset.avdInit) return;
    root.dataset.avdInit = '1';
    var product = root.getAttribute('data-product') || '';
    var listEl = root.querySelector('[data-avd-list]');
    var form = root.querySelector('[data-avd-form]');
    var msgEl = root.querySelector('[data-avd-msg]');
    var starBtns = root.querySelectorAll('[data-avd-star]');
    var rating = 0;

    function setMsg(text, ok) {
      if (!msgEl) return;
      msgEl.textContent = text || '';
      msgEl.className = 'avd-review-msg' + (text ? (ok ? ' ok' : ' err') : '');
    }

    function paintStars() {
      starBtns.forEach(function (b) {
        var v = parseInt(b.getAttribute('data-avd-star'), 10) || 0;
        b.classList.toggle('on', v <= rating);
        b.setAttribute('aria-checked', String(v === rating));
      });
    }
    starBtns.forEach(function (b) {
      b.addEventListener('click', function () {
        rating = parseInt(b.getAttribute('data-avd-star'), 10) || 0;
        paintStars();
        setMsg('');
      });
    });
    paintStars();

    function renderReviews(data) {
      if (!listEl || !data) return;
      var reviews = data.reviews || [];
      listEl.textContent = '';
      if (!reviews.length) return; // empty stays hidden; form is the point for now

      var agg = data.aggregate || {};
      if (agg.count > 0 && agg.average != null) {
        var sum = el('p', 'avd-reviews-summary',
          agg.average.toFixed(1) + ' ★ average · ' + agg.count + ' customer review' + (agg.count === 1 ? '' : 's'));
        listEl.appendChild(sum);
      }
      reviews.forEach(function (r) {
        var card = el('article', 'avd-review-card');
        var head = el('div', 'avd-review-head');
        head.appendChild(el('span', 'avd-review-stars', starsText(r.rating)));
        var who = el('span', 'avd-review-who',
          String(r.reviewer_name || 'Customer') + (r.city ? ', ' + r.city : ''));
        head.appendChild(who);
        var when = fmtDate(r.created_at);
        if (when) head.appendChild(el('span', 'avd-review-date', when));
        card.appendChild(head);
        card.appendChild(el('p', 'avd-review-text', String(r.review_text || '')));
        listEl.appendChild(card);
      });
    }

    // Load approved real reviews (silent on failure — widget must never break the page)
    if (window.fetch && product) {
      fetch('/api/reviews?product=' + encodeURIComponent(product) + '&limit=10', { credentials: 'omit' })
        .then(function (res) { return res.ok ? res.json() : null; })
        .then(renderReviews)
        .catch(function () { /* inline reviews simply stay hidden */ });
    }

    if (!form) return;
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var fd = new FormData(form);
      var name = String(fd.get('reviewer_name') || '').trim();
      var city = String(fd.get('city') || '').trim();
      var text = String(fd.get('review_text') || '').trim();
      var honeypot = String(fd.get('website') || '');

      if (!rating) { setMsg('Rating chunein (1 se 5 stars)'); return; }
      if (name.length < 2) { setMsg('Apna naam likhein'); return; }
      if (text.length < 10) { setMsg('Review thoda aur detail me likhein (kam se kam 10 akshar)'); return; }

      var btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      setMsg('Bhej rahe hain…');

      fetch('/api/reviews', {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          product_key: product,
          rating: rating,
          reviewer_name: name,
          city: city,
          review_text: text,
          website: honeypot,
        }),
      })
        .then(function (res) {
          return res.json().catch(function () { return { ok: false, error: 'Server error' }; }).then(function (data) {
            return { status: res.status, data: data };
          });
        })
        .then(function (out) {
          if (btn) btn.disabled = false;
          if (out.data && out.data.ok) {
            setMsg(out.data.message || 'Dhanyavaad! Review bhej diya gaya hai.', true);
            form.reset();
            rating = 0;
            paintStars();
          } else {
            setMsg((out.data && out.data.error) || 'Review nahi bhej paye. Dobara try karein.');
          }
        })
        .catch(function () {
          if (btn) btn.disabled = false;
          setMsg('Network error hai. Thodi der baad dobara try karein.');
        });
    });
  }

  // Late init for pages (e.g. thank-you) that only learn the product
  // after the server confirms the order.
  window.AvdReviewsInit = initWidget;

  function boot() {
    document.querySelectorAll('[data-avd-reviews]').forEach(function (r) {
      if (r.getAttribute('data-product')) initWidget(r);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
