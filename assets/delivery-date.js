/* Delivery-by date: fills [data-delivery-by] with today + 5 days.
   Site promise is 24h dispatch + 3-7 business days delivery; the
   static fallback text in the HTML covers the no-JS case. */
(function () {
  'use strict';
  var nodes = document.querySelectorAll('[data-delivery-by]');
  if (!nodes.length) return;
  var d = new Date();
  d.setDate(d.getDate() + 5);
  var s = '';
  try {
    s = d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  } catch (e) { s = ''; }
  if (s) nodes.forEach(function (n) { n.textContent = s; });
})();
