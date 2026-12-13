'use strict';

/**
 * 液态玻璃光斑：只更新鼠标悬停卡片的 CSS 变量，光斑位置即指针位置。
 * 用 rAF 合并高频 pointermove，避免每帧多次写样式。
 */
(function () {
  const SURFACE = [
    '.card', '.notice-card', '.fx-card', '.version-group', '.dash-card',
    '.ac-card', '.hm-card', '.map-link', '.ut-list-card', '.ann-dialog',
    '.launch-progress', '.festival-card', '.fx-history-card', '.theme-card',
    '.mg-pack-card', '.account-panel', '.mod-item', '.reco-item', '.quick-item',
    '.bmcl-quick-item', '.version-item', '.ap-item'
  ].join(',');
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let frame = 0;
  let last = null;

  function surfaceOf(node) {
    return node && node.closest ? node.closest(SURFACE) : null;
  }

  function paint(event) {
    if (document.body.classList.contains('lg-off')) return;
    const card = surfaceOf(event.target);
    if (!card) return;
    const rect = card.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = ((event.clientX - rect.left) / rect.width) * 100;
    const y = ((event.clientY - rect.top) / rect.height) * 100;
    card.style.setProperty('--lg-x', Math.max(0, Math.min(100, x)).toFixed(2) + '%');
    card.style.setProperty('--lg-y', Math.max(0, Math.min(100, y)).toFixed(2) + '%');
  }

  function queue(event) {
    last = event;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (last) paint(last);
    });
  }

  document.addEventListener('pointermove', queue, { passive: true });
  document.addEventListener('pointerover', queue, { passive: true });

  // 指针离开卡片时把光斑收回默认位置，下次进入不会停在旧位置
  document.addEventListener('pointerout', (event) => {
    const card = surfaceOf(event.target);
    if (!card) return;
    if (event.relatedTarget && card.contains(event.relatedTarget)) return;
    card.style.removeProperty('--lg-x');
    card.style.removeProperty('--lg-y');
  }, { passive: true });

  if (reduced) {
    document.documentElement.classList.add('lg-reduced');
  }
})();
