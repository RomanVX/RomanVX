(() => {
  'use strict';
  if (location.hostname !== 'marketpartners.ru') return;

  const counter = 114864495;
  const tagUrl = 'https://mc.yandex.ru/metrika/tag.js?id=114864495';
  window.ym = window.ym || function () {
    (window.ym.a = window.ym.a || []).push(arguments);
  };
  window.ym.l = Date.now();

  if (![...document.scripts].some(script => script.src === tagUrl)) {
    const tag = document.createElement('script');
    tag.async = true;
    tag.src = tagUrl;
    document.head.append(tag);
  }

  window.ym(counter, 'init', {
    ssr: true,
    webvisor: true,
    clickmap: true,
    ecommerce: 'dataLayer',
    referrer: document.referrer,
    url: location.href,
    accurateTrackBounce: true,
    trackLinks: true,
  });

  document.addEventListener('mp:lead-sent', () => window.ym(counter, 'reachGoal', 'lead_success'));
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    if (!link) return;
    if (link.protocol === 'tel:') window.ym(counter, 'reachGoal', 'phone_click');
    if (link.hostname === 't.me') window.ym(counter, 'reachGoal', 'telegram_click');
  });
})();
