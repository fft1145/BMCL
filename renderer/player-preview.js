'use strict';

/**
 * BMCL 主界面的 3D 玩家模型（与「增强 → 皮肤」使用同一个渲染器）。
 * 只负责取当前账号的皮肤 / 披风并交给 SkinViewer，不参与任何账号逻辑。
 */
(function () {
  const canvas = document.getElementById('playerPreviewCanvas');
  let viewer = null;
  let busy = false;
  let again = false;

  function fileUrl(p) {
    if (!p) return '';
    const normalized = String(p).replace(/\\/g, '/');
    return encodeURI('file:///' + normalized.replace(/^\/+/, ''));
  }

  function ensureViewer() {
    if (viewer) return viewer;
    if (!canvas || !window.SkinViewer) return null;
    if (!canvas.clientWidth || !canvas.clientHeight) return null;
    viewer = new window.SkinViewer(canvas);
    if (!viewer.ok) {
      viewer = null;
      canvas.hidden = true;
    }
    return viewer;
  }

  async function refresh() {
    if (!document.body.classList.contains('theme-bmcl')) return;
    if (busy) { again = true; return; }
    busy = true;
    try {
      const v = ensureViewer();
      if (!v) return;
      try {
        const info = await window.bmcl.skinCurrentFile();
        if (info && info.file) await v.loadFromURL(fileUrl(info.file));
      } catch (_) { /* 没有皮肤时保持上一张 */ }
      try {
        const cape = window.bmcl.skinCurrentCape ? await window.bmcl.skinCurrentCape() : null;
        if (cape && cape.file) await v.loadCapeFromURL(fileUrl(cape.file));
        else v.clearCape();
      } catch (_) { /* 没有披风时保持不显示 */ }
    } finally {
      busy = false;
      if (again) {
        again = false;
        refresh();
      }
    }
  }

  window.PlayerPreview = { refresh };

  window.addEventListener('load', () => {
    if (document.body.classList.contains('theme-bmcl')) refresh();
  });
})();
