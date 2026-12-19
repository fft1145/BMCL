'use strict';

/**
 * 账号管理页的 3D 预览：显示当前账号的皮肤与披风。
 * 只负责取图并交给 SkinViewer，账号增删改由 bmcl-ui / app 处理。
 */
(function () {
  const canvas = document.getElementById('acPreviewCanvas');
  const nameEl = document.getElementById('acPreviewName');
  const typeEl = document.getElementById('acPreviewType');
  const emptyEl = document.getElementById('acStageEmpty');
  const rotateBtn = document.getElementById('acBtnRotate');
  let viewer = null;
  let busy = false;
  let again = false;

  /** data: / http(s): 直接用，本地路径转 file:// */
  function srcOf(p) {
    if (!p) return '';
    const s = String(p);
    if (/^(data:|https?:|blob:)/i.test(s)) return s;
    const normalized = s.replace(/\\/g, '/');
    return encodeURI('file:///' + normalized.replace(/^\/+/, ''));
  }

  function ensureViewer() {
    if (viewer) return viewer;
    if (!canvas || !window.SkinViewer) return null;
    viewer = new window.SkinViewer(canvas);
    if (!viewer.ok) {
      viewer = null;
      canvas.hidden = true;
      return null;
    }
    return viewer;
  }

  async function refresh() {
    if (!document.body.classList.contains('theme-bmcl')) return;
    if (busy) { again = true; return; }
    busy = true;
    try {
      let acc = null;
      try { acc = await window.bmcl.getActiveAccount(); } catch (_) { acc = null; }

      if (nameEl) nameEl.textContent = acc ? acc.name : '未选择账号';
      if (typeEl) {
        typeEl.textContent = acc ? (acc.type === 'microsoft' ? '正版账号' : '离线账号') : '—';
        typeEl.classList.toggle('offline', !acc || acc.type !== 'microsoft');
      }
      if (emptyEl) emptyEl.classList.toggle('hidden', Boolean(acc));
      if (!acc) {
        if (viewer) viewer.clearCape();
        return;
      }

      const v = ensureViewer();
      if (!v) return;

      try {
        const info = await window.bmcl.skinCurrentFile();
        if (info && info.file) await v.loadFromURL(srcOf(info.file));
      } catch (_) { /* 没有皮肤时保持上一张 */ }
      try {
        const cape = window.bmcl.skinCurrentCape ? await window.bmcl.skinCurrentCape() : null;
        if (cape && cape.file) await v.loadCapeFromURL(srcOf(cape.file));
        else v.clearCape();
      } catch (_) { /* 没有披风时不显示 */ }
    } finally {
      busy = false;
      if (again) {
        again = false;
        refresh();
      }
    }
  }

  if (rotateBtn) {
    rotateBtn.addEventListener('click', () => {
      const v = ensureViewer();
      if (!v) return;
      v.autoRotate = !v.autoRotate;
      if (v.autoRotate) v.start();
      rotateBtn.textContent = '自动旋转：' + (v.autoRotate ? '开' : '关');
    });
  }

  window.PlayerPreview = { refresh };

  window.addEventListener('load', () => {
    if (document.body.classList.contains('theme-bmcl')) refresh();
  });
  document.addEventListener('bmcl:accounts', refresh);
  if (window.bmcl && window.bmcl.onAccountsChanged) window.bmcl.onAccountsChanged(refresh);
})();
