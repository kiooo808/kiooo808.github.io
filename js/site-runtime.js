/* Lightweight site runtime display and monthly keyword backtracking. */
(function () {
  'use strict';
  const target = document.getElementById('runtime_span');
  if (target) {
    const start = new Date('2026-04-02T20:00:00+08:00').getTime();
    function render() {
      const diff = Math.max(0, Date.now() - start);
      const days = Math.floor(diff / 86400000);
      const hours = Math.floor((diff % 86400000) / 3600000);
      const minutes = Math.floor((diff % 3600000) / 60000);
      target.textContent = `已稳定运行 ${days} 天 ${hours} 小时 ${minutes} 分`;
    }
    render();
    setInterval(render, 60000);
  }

  document.addEventListener('click', function (event) {
    const btn = event.target.closest('[data-keyword-month]');
    if (!btn) return;
    const root = btn.closest('[data-keywords-root]');
    if (!root) return;
    const month = btn.getAttribute('data-keyword-month');
    const label = btn.getAttribute('data-keyword-label');
    const title = root.querySelector('[data-keywords-title]');
    if (title && label) title.textContent = label + ' · 个人关键词';
    root.querySelectorAll('[data-keyword-month]').forEach(function (item) {
      const active = item === btn;
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    root.querySelectorAll('[data-keyword-panel]').forEach(function (panel) {
      panel.classList.toggle('is-hidden', panel.getAttribute('data-keyword-panel') !== month);
    });
  });
})();
