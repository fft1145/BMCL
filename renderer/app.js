'use strict';

(function () {
  const bmcl = window.bmcl;
  const $ = (sel) => document.querySelector(sel);
  const state = {
    info: null,
    settings: {},
    installed: [],
    gameState: { gameDir: '', valid: false, versions: [], candidates: [] },
    running: false,
    installing: false,
    preflight: null,
    remote: null,
    pendingUpdate: null,
    accounts: [],
    activeAccount: null,
    modResults: [],
    modDetail: null,
    repair: null,
    msLogin: null,
    instanceId: '',
    onlineStatus: null,
    scaffoldStatus: null,
    versionShown: { release: 200, snapshot: 200, old: 200, april: 200 }
  };

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function toast(message, type) {
    const wrap = $('#toastWrap');
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' ' + type : '');
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity .2s';
      setTimeout(() => el.remove(), 250);
    }, 3200);
  }

  function showBanner(message, type) {
    const el = $('#banner');
    el.className = 'banner' + (type ? ' ' + type : '');
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function switchPage(name, sub) {
    // BMCL 主题没有单独的「实用」入口，主页与启动页合并
    const inBmcl = document.body.classList.contains('theme-bmcl');
    if (inBmcl && name === 'launch') name = 'util';
    if (!inBmcl && name === 'util') name = 'launch';
    const isHome = (p) => p === 'launch' || p === 'util';
    document.querySelectorAll('.nav-btn').forEach((b) => {
      const samePage = b.dataset.page === name || (isHome(b.dataset.page) && isHome(name));
      const sameSub = sub ? b.dataset.sub === sub : !b.dataset.sub;
      b.classList.toggle('active', samePage && sameSub);
    });
    document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'));
    const target = $('#page-' + name);
    if (target) {
      target.classList.add('active');
      // 强制重排以重放进入动画
      void target.offsetWidth;
      target.style.animation = 'none';
      void target.offsetWidth;
      target.style.animation = '';
    }
    if (name === 'download') {
      if (!state.remote) loadRemoteVersions();
      refreshModsList();
    }
    if (name === 'settings' || name === 'tools') {
      const page = $('#page-' + name);
      if (sub) {
        switchSub(name, sub);
        return;
      }
      const active = page.querySelector('.set-cat.active');
      if (!active) switchSub(name, page.querySelector('.set-cat').dataset.sub);
    }
  }

  function switchSub(page, sub) {
    const scope = $('#page-' + page);
    if (!scope) return;
    scope.querySelectorAll('.set-cat').forEach((c) => c.classList.toggle('active', c.dataset.sub === sub));
    scope.querySelectorAll('.set-sub').forEach((s) => s.classList.toggle('active', s.dataset.subbody === sub));
    if (page === 'settings' && sub === 'data') loadLauncherData();
  }

  function setState(running, text) {
    $('#stateDot').classList.toggle('live', running);
    $('#stateText').textContent = text || (running ? '游戏运行中' : '未启动');
    $('#btnLaunch').classList.toggle('hidden', running);
    $('#btnStop').classList.toggle('hidden', !running);
    state.running = running;
  }

  function updateAvatar(name) {
    const av = $('#playerAvatar');
    if (av) {
      av.onerror = () => { av.onerror = null; av.src = '../build/icon.png'; };
      av.src = 'https://mc-heads.net/avatar/' + encodeURIComponent(name || 'fft1145') + '/96';
    }
    if (window.PlayerPreview) window.PlayerPreview.refresh();
  }

  function syncVersionLabel() {
    const label = $('#launchVersionLabel');
    if (!label) return;
    const id = state.settings.versionId || (state.gameState.versions[0] && state.gameState.versions[0].id);
    label.textContent = id || '未选择版本';
  }

  function syncAccountCard() {
    const acc = state.activeAccount;
    const name = (acc && acc.name) || state.settings.playerName || 'fft1145';
    $('#topAccount').textContent = name;
    const tag = document.querySelector('.player-tag');
    if (tag) {
      tag.textContent = acc ? (acc.type === 'offline' ? '离线账号' : '正版账号') : '未登录';
      tag.classList.toggle('offline', !acc || acc.type === 'offline');
    }
    updateAvatar(name);
  }

  // ===== GUI 主题 =====
  function applyTheme(theme) {
    const bmcl = theme === 'bmcl' || theme === 'bmcl-light';
    document.body.classList.toggle('theme-bmcl', bmcl);
    document.body.classList.toggle('bmcl-light', theme === 'bmcl-light');
    const dash = $('#bmclDashboard');
    if (dash) dash.classList.toggle('hidden', !bmcl);
    // 同步设置页里的单选
    const radios = document.querySelectorAll('input[name="uiTheme"]');
    radios.forEach((r) => { r.checked = (r.value === theme); });
    if (window.bmclReapplyAppearance) window.bmclReapplyAppearance();
    if (bmcl) {
      const cur = document.querySelector('.page.active');
      const ok = cur && /^page-(util|manage|download|account|settings)$/.test(cur.id);
      if (!ok) switchPage('util');
      renderBmclDashboard();
      if (window.bmclModelRefresh) setTimeout(window.bmclModelRefresh, 60);
      if (window.PlayerPreview) window.PlayerPreview.refresh();
    } else {
      const cur = document.querySelector('.page.active');
      if (cur && /^page-(util|manage|account)$/.test(cur.id)) switchPage('launch');
    }
  }

  // ===== 液态玻璃开关 =====
  function applyGlass(enabled) {
    document.body.classList.toggle('lg-off', !enabled);
    const sel = $('#setLiquidGlass');
    if (sel) sel.value = enabled ? 'on' : 'off';
  }

  // BMCL 模式专属仪表盘
  async function renderBmclDashboard() {
    const mem = $('#bmclMemory');
    if (mem) mem.textContent = (state.settings.memoryMB || 2048) + ' MB';
    const vEl = $('#bmclVersions');
    if (vEl) vEl.textContent = String((state.gameState.versions || []).length);

    // Java（异步探测，避免阻塞）
    const jEl = $('#bmclJava');
    if (jEl) {
      try {
        const j = await bmcl.probeJava(state.settings.javaPath || '');
        jEl.textContent = j && j.ok ? (j.version || '已就绪') : (j && j.message ? j.message : '未找到');
        jEl.style.color = j && j.ok ? '' : '';
      } catch (e) { jEl.textContent = '探测失败'; }
    }

    // 启动计数
    const lEl = $('#bmclLaunches');
    if (lEl) {
      try { lEl.textContent = String(await bmcl.getLaunchCount()); } catch (e) { lEl.textContent = '0'; }
    }

    // 快捷启动列表
    const list = $('#bmclQuickList');
    if (!list) return;
    const versions = (state.gameState.versions || []).slice(0, 6);
    if (!versions.length) {
      list.innerHTML = '<div class="bmcl-quick-empty">还没有已安装的版本</div>';
      return;
    }
    list.innerHTML = versions.map((v) =>
      '<div class="bmcl-quick-item" data-quick="' + esc(v.id) + '">' +
        '<span class="bmcl-quick-id">' + esc(v.id) + '</span>' +
        '<span class="bmcl-quick-type">' + esc(v.type || 'release') + '</span>' +
      '</div>'
    ).join('');
  }

  /** 应用界面语言（auto 时按系统语言） */
  function applyLanguage(setting) {
    const i18n = window.BMCL_I18N;
    if (!i18n) return;
    const system = (state.info && (state.info.systemLocale || state.info.locale)) || navigator.language;
    i18n.apply(i18n.resolveLocale(setting, system));
    if ($('#setLanguage')) $('#setLanguage').value = setting || 'auto';
  }

  /** 设置页的实例下拉：默认「全局」+ 所有已安装版本 */
  function populateInstanceSelect() {
    const sel = $('#setInstance');
    if (!sel) return;
    const versions = (state.gameState.versions || []).map((v) => v.id);
    const keep = state.instanceId;
    sel.innerHTML = '<option value="">全局默认</option>' + versions.map((id) =>
      '<option value="' + esc(id) + '">' + esc(id) + '</option>'
    ).join('');
    if (keep && versions.includes(keep)) {
      sel.value = keep;
    } else {
      sel.value = '';
      state.instanceId = '';
    }
  }

  /** 读取所选实例的覆盖值并填到表单 */
  async function loadInstanceSettings() {
    const id = state.instanceId || '';
    let s = state.settings;
    if (id && bmcl.getVersionSettings) {
      try { s = await bmcl.getVersionSettings(id); } catch (_) { s = state.settings; }
    }
    $('#setMemory').value = s.memoryMB || 2048;
    $('#setJava').value = s.javaPath || '';
    $('#setPlayer').value = s.playerName || '';
    if ($('#setVersionIsolation')) $('#setVersionIsolation').value = s.versionIsolation || 'all';
    if ($('#setInstanceHint')) {
      $('#setInstanceHint').textContent = id
        ? '已选中实例 ' + id + '：内存 / Java / 玩家名 / 版本隔离只对它的启动生效。'
        : '当前为全局默认设置，没有单独配置的实例都会使用这里的值。';
    }
  }

  function applySettingsToForm(s) {
    $('#setPlayer').value = s.playerName || '';
    $('#setMemory').value = s.memoryMB || 2048;
    $('#setJava').value = s.javaPath || '';
    $('#setGameDir').value = s.gameDir || '';
    $('#setSource').value = s.source || 'bmclapi';
    if ($('#setCurseKey')) $('#setCurseKey').value = s.curseForgeApiKey || '';
    if ($('#setMsClientId')) $('#setMsClientId').value = s.msClientId || '';
    $('#setAutoUpdate').checked = Boolean(s.autoUpdate);
    if ($('#setFestivalMode')) $('#setFestivalMode').value = s.festivalMode || 'auto';
    if ($('#setVersionIsolation')) $('#setVersionIsolation').value = s.versionIsolation || 'all';
    $('#setCrashWatch').checked = Boolean(s.crashWatch);
    $('#setCheckDownloads').checked = Boolean(s.checkDownloads);
    applyTheme(s.uiTheme || 'pcl');
    applyGlass(!s.liquidGlassOff);
    syncAccountCard();
    syncVersionLabel();
    if ($('#setLanguage')) $('#setLanguage').value = s.language || 'auto';
    populateInstanceSelect();
    loadInstanceSettings();
  }

  // ===== 游戏目录 / 已安装版本 =====
  function renderGameDirState() {
    const gs = state.gameState;
    const lines = [];
    lines.push('<div><b>当前目录：</b>' + esc(gs.gameDir || '(未设置)') + '</div>');
    lines.push('<div class="tip">识别到 ' + (gs.versions.length || 0) + ' 个版本' + (gs.valid ? '' : '（该目录下没有可识别的版本，可直接选择 versions 或某个版本文件夹）') + '</div>');
    if (gs.candidates && gs.candidates.length) {
      const others = gs.candidates.filter((c) => c.path !== gs.gameDir);
      if (others.length) {
        lines.push('<div class="diag-sub"><b>还检测到：</b><br>' + others.map((c) =>
          esc(c.label) + ' — ' + esc(c.path) + '（' + c.versions + ' 个版本）'
        ).join('<br>') + '</div>');
      }
    }
    for (const target of ['#gameDirState', '#gameDirState2']) {
      const el = $(target);
      if (el) el.innerHTML = lines.join('');
    }
  }

  function versionItem(v, installed) {
    const badge = installed ? '<span class="installed-tag">已安装</span>' : '';
    const action = installed
      ? '<button class="btn btn-sm btn-primary" data-launch="' + esc(v.id) + '">启动</button>'
      : '<button class="btn btn-sm" data-install="' + esc(v.id) + '">安装</button>';
    return '<div class="version-item">' +
      '<div class="v-left">' +
        '<span class="v-id">' + esc(v.id) + '</span>' +
        '<span class="v-type ' + esc(v.type || '') + '">' + esc(v.type || 'release') + '</span>' +
        '<span class="v-meta">' + esc((v.releaseTime || v.installedAt || '').slice(0, 10)) + '</span>' +
        badge +
      '</div>' + action + '</div>';
  }

  function renderInstanceList() {
    const list = $('#instanceList');
    if (!list) return;
    const gs = state.gameState;
    if (!gs.versions.length) {
      list.innerHTML = '<p class="empty">没有识别到已安装版本。点击上方「选择游戏目录」指定 .minecraft 所在文件夹，或到「下载」页安装一个新版本。</p>';
      return;
    }
    const current = state.settings.versionId;
    list.innerHTML = gs.versions.map((v) =>
      '<div class="version-item' + (v.id === current ? ' selected' : '') + '">' +
        '<div class="v-left">' +
          '<span class="v-id">' + esc(v.id) + '</span>' +
          '<span class="v-type ' + esc(v.type) + '">' + esc(v.type) + '</span>' +
          (v.id === current ? '<span class="installed-tag">当前</span>' : '') +
        '</div>' +
        '<div class="row"><button class="btn btn-sm" data-use="' + esc(v.id) + '">设为当前</button>' +
        '<button class="btn btn-sm btn-primary" data-launch="' + esc(v.id) + '">启动</button></div>' +
      '</div>'
    ).join('');
  }

  function renderInstalled() {
    renderInstanceList();
    populateInstanceSelect();
    renderGameDirState();
    const list = $('#installedVersions');
    if (list) {
      if (!state.gameState.versions.length) {
        list.innerHTML = '<p class="empty">没有识别到已安装版本。可在「下载」页安装，或到「管理」里指定已有游戏目录。</p>';
      } else {
        list.innerHTML = state.gameState.versions.map((v) => versionItem(v, true)).join('');
      }
    }
    $('#launchHint').textContent = state.gameState.versions.length
      ? '已选版本：' + (state.settings.versionId || state.gameState.versions[0].id) + '。点击「启动游戏」开始。'
      : '还没有可用的游戏版本，请到「下载」页安装，或指定已有游戏目录。';
    syncVersionLabel();
    populateModGameVersions();
    populateFabricGames();
    populatePackGames();
    if (document.body.classList.contains('theme-bmcl') && typeof renderBmclDashboard === 'function') renderBmclDashboard();
    document.dispatchEvent(new CustomEvent('bmcl:versions'));
  }

  function populateModGameVersions() {
    const sel = $('#modGameVersion');
    if (!sel) return;
    const current = sel.value;
    sel.innerHTML = '<option value="">全部版本</option>';
    for (const v of state.gameState.versions) {
      const opt = document.createElement('option');
      opt.value = v.id; opt.textContent = v.id;
      sel.appendChild(opt);
    }
    if (current) sel.value = current;
  }

  async function refreshInstalled(forceRescan) {
    const data = forceRescan ? await bmcl.rescanVersions() : await bmcl.listInstalled();
    state.gameState = data;
    state.installed = data.versions || [];
    renderInstalled();
  }

  async function scanGameDirs() {
    try {
      const dirs = await bmcl.scanGameDirs();
      if (!dirs.length) {
        toast('没有扫描到有可用版本的 Minecraft 目录，请用「选择」手动指定', 'error');
        return;
      }
      const first = dirs[0];
      const applied = await bmcl.setGameDir(first.path);
      state.gameState = applied;
      state.settings = await bmcl.getSettings();
      applySettingsToForm(state.settings);
      await refreshInstalled();
      toast('已切换到：' + first.label + '（' + first.versions + ' 个版本）', 'ok');
    } catch (err) {
      toast('扫描失败：' + err.message, 'error');
    }
  }

  async function pickGameDir() {
    try {
      const dir = await bmcl.pickDirectory('选择 .minecraft、versions 或版本文件夹');
      if (!dir) return;
      const applied = await bmcl.setGameDir(dir);
      state.gameState = applied;
      state.settings = await bmcl.getSettings();
      applySettingsToForm(state.settings);
      await refreshInstalled();
      if (applied.versions.length) {
        toast('已设置游戏目录，识别到 ' + applied.versions.length + ' 个版本', 'ok');
      } else {
        toast('目录已设置，但没有识别到版本（需要 <版本>/<版本>.json）', 'error');
      }
    } catch (err) {
      toast('设置目录失败：' + err.message, 'error');
    }
  }

  // ===== 下载页 =====
  function groupOf(v) {
    const id = (v.id || '').toLowerCase();
    const type = v.type || '';
    if (type === 'snapshot') {
      // 愚人节版通常命名为 15w14a / 3d shareware 等
      if (/^1[45]w|^3d|^20w14infinite|^22w13oneblockatatime|^23w13a_or_b|^24w14potato|^25w14craftmine/.test(id)) return 'april';
      return 'snapshot';
    }
    if (type === 'old_beta' || type === 'old_alpha') return 'old';
    return 'release';
  }

  function renderRemote(filter) {
    if (!state.remote) return;
    const q = String(filter || '').trim().toLowerCase();
    const groups = { release: [], snapshot: [], old: [], april: [] };
    const installedIds = new Set(state.gameState.versions.map((v) => v.id));
    for (const v of state.remote.versions) {
      if (q && !v.id.toLowerCase().includes(q)) continue;
      groups[groupOf(v)].push(v);
    }
    const map = {
      release: { body: '#vgRelease', count: '#vgCountRelease' },
      snapshot: { body: '#vgSnapshot', count: '#vgCountSnapshot' },
      old: { body: '#vgOld', count: '#vgCountOld' },
      april: { body: '#vgApril', count: '#vgCountApril' }
    };
    for (const key of Object.keys(map)) {
      const body = $(map[key].body);
      const count = $(map[key].count);
      const total = groups[key].length;
      if (count) count.textContent = '(' + total + ')';
      if (!body) continue;
      if (!total) {
        body.innerHTML = '<p class="empty">没有匹配的版本。</p>';
        continue;
      }
      const shown = Math.min(state.versionShown[key] || 200, total);
      const items = groups[key].slice(0, shown).map((v) => versionItem(v, installedIds.has(v.id))).join('');
      let more = '';
      if (shown < total) {
        const remain = total - shown;
        more = '<div class="row" style="margin-top:8px"><button class="btn btn-sm" data-vmore="' + key + '">显示更多（还有 ' + remain + ' 个）</button></div>';
      }
      body.innerHTML = items + more;
    }
  }

  function showMoreVersions(key) {
    if (!key || !state.versionShown) return;
    state.versionShown[key] = (state.versionShown[key] || 200) + 200;
    renderRemote($('#dlFilter') ? $('#dlFilter').value : '');
  }

  async function loadRemoteVersions() {
    const btn = $('#btnRefreshVersions');
    if (btn) { btn.disabled = true; btn.textContent = '加载中…'; }
    try {
      state.remote = await bmcl.listRemote();
      renderRemote($('#dlFilter') ? $('#dlFilter').value : '');
      toast('已加载 ' + state.remote.versions.length + ' 个版本', 'ok');
    } catch (err) {
      const msg = (err && err.message) || String(err);
      const tip = /HTTP 403|404/i.test(msg)
        ? '（下载源不可用，试试在「设置 → 管理」切换下载源）'
        : '（可能是网络被限制，可在「设置 → 管理」检测下载是否被禁止）';
      ['#vgRelease', '#vgSnapshot', '#vgOld', '#vgApril'].forEach((sel) => {
        const el = $(sel); if (el) el.innerHTML = '<p class="empty">版本清单加载失败：' + esc(msg) + tip + '</p>';
      });
      toast('加载版本清单失败', 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '刷新清单'; }
    }
  }

  function showInstallProgress(stage, done, total) {
    $('#installProgress').classList.remove('hidden');
    $('#installStage').textContent = stage || '安装中';
    $('#installCount').textContent = total ? done + ' / ' + total : '';
    $('#installBar').style.width = total ? Math.min(100, (done / total) * 100) + '%' : '0%';
    const fabricStatus = $('#fabricStatus');
    if (fabricStatus && $('#loaderPanel') && !$('#loaderPanel').classList.contains('hidden')) {
      fabricStatus.textContent = (stage || '安装中') + (total ? ' — ' + done + ' / ' + total : '');
    }
    const packStatus = $('#packStatus');
    if (packStatus && $('#packNoticePanel') && !$('#packNoticePanel').classList.contains('hidden')) {
      packStatus.textContent = (stage || '安装中') + (total ? ' — ' + done + ' / ' + total : '');
    }
  }

  async function installVersion(id) {
    if (state.installing) return;
    state.installing = true;
    showInstallProgress('准备安装 ' + id, 0, 0);
    try {
      await bmcl.installVersion(id);
      toast('版本 ' + id + ' 安装完成，已设为当前实例', 'ok');
      state.settings = await bmcl.getSettings();
      await refreshInstalled(true);
      syncVersionLabel();
    } catch (err) {
      toast('安装失败：' + err.message, 'error');
      $('#installStage').textContent = '安装失败：' + err.message;
    } finally {
      state.installing = false;
      setTimeout(() => $('#installProgress').classList.add('hidden'), 1500);
    }
  }

  function populateFabricGames() {
    const sel = $('#fabricGame');
    if (!sel) return;
    const current = sel.value;
    const ids = [];
    for (const v of state.gameState.versions) ids.push(v.id);
    if (state.remote && Array.isArray(state.remote.versions)) {
      for (const v of state.remote.versions) {
        if (v.type !== 'release') continue;
        if (!ids.includes(v.id)) ids.push(v.id);
        if (ids.length >= 60) break;
      }
    }
    sel.innerHTML = '<option value="">选择游戏版本</option>' +
      ids.map((id) => '<option value="' + esc(id) + '">' + esc(id) + '</option>').join('');
    if (current && ids.includes(current)) sel.value = current;
  }

  async function loadFabricLoaders() {
    const game = $('#fabricGame') ? $('#fabricGame').value : '';
    if (!game) { toast('请先选择一个游戏版本', 'error'); return; }
    const sel = $('#fabricLoader');
    try {
      sel.innerHTML = '<option value="">加载中…</option>';
      const list = await bmcl.listFabricLoaders(game);
      if (!list.length) { sel.innerHTML = '<option value="">该版本没有可用 Loader</option>'; return; }
      sel.innerHTML = '<option value="">自动选择最新稳定版</option>' + list.map((item) =>
        '<option value="' + esc(item.version) + '">' + esc(item.version) + (item.stable ? '（稳定）' : '') + '</option>'
      ).join('');
    } catch (err) {
      sel.innerHTML = '<option value="">获取失败：' + esc(err.message) + '</option>';
    }
  }

  async function installFabricFromUi() {
    const game = $('#fabricGame') ? $('#fabricGame').value : '';
    if (!game) { toast('请先选择一个游戏版本', 'error'); return; }
    if (state.installing) return;
    const loader = $('#fabricLoader') ? $('#fabricLoader').value : '';
    state.installing = true;
    $('#fabricStatus').textContent = '准备安装 Fabric（' + game + '）…';
    try {
      const result = await bmcl.installFabric(game, loader);
      toast('Fabric 安装完成：' + result.versionId, 'ok');
      $('#fabricStatus').textContent = '安装完成：' + result.versionId + '（' + result.files + ' 个运行库），已设为当前实例。';
      state.settings = await bmcl.getSettings();
      await refreshInstalled(true);
      syncVersionLabel();
      populateFabricGames();
    } catch (err) {
      toast('Fabric 安装失败：' + err.message, 'error');
      $('#fabricStatus').textContent = '安装失败：' + err.message;
    } finally {
      state.installing = false;
    }
  }

  const PACK_NOTICES = {
    forge: {
      title: 'Forge 安装',
      hint: '下载官方 installer.jar 并执行 --installClient',
      body: '会先确保原版已安装，再运行 Forge 官方安装器；安装完成后自动识别新版本并设为当前实例。',
      url: 'https://files.minecraftforge.net/net/minecraftforge/forge/'
    },
    neoforge: {
      title: 'NeoForge 安装',
      hint: '下载官方 installer.jar 并执行 --installClient',
      body: '会先确保原版已安装，再运行 NeoForge 官方安装器；安装完成后自动识别新版本并设为当前实例。',
      url: 'https://neoforged.net/'
    },
    optifine: {
      title: 'OptiFine 安装',
      hint: '下载官方安装器并执行 --installClient',
      body: '会先确保原版已安装，再运行 OptiFine 官方安装器给客户端 jar 打补丁；安装完成后自动识别新版本并设为当前实例。',
      url: 'https://optifine.net/downloads'
    }
  };

  function showPackNotice(kind) {
    state.packKind = kind === 'neoforge' ? 'neoforge' : (kind === 'optifine' ? 'optifine' : 'forge');
    const info = PACK_NOTICES[state.packKind];
    $('#packNoticeTitle').textContent = info.title;
    $('#packNoticeHint').textContent = info.hint;
    $('#packNoticeBody').textContent = info.body;
    $('#packStatus').textContent = '';
    // 所有类型都显示安装表单
    $('#packForm').classList.remove('hidden');
    $('#btnPackOpenSite').onclick = () => bmcl.openExternal(info.url);
    populatePackGames();
    // 还没有任何版本可选时自动拉取远程列表，避免「模组加载器列表加载不出来」
    const sel = $('#packGame');
    if (sel && sel.options.length <= 1) {
      $('#packStatus').textContent = '正在获取游戏版本列表…';
      loadRemoteVersions()
        .then(() => {
          populatePackGames();
          autoPickPackGame();
        })
        .catch((err) => {
          $('#packStatus').textContent = '获取游戏版本失败：' + err.message;
        });
    } else {
      autoPickPackGame();
    }
  }

  function autoPickPackGame() {
    const sel = $('#packGame');
    if (!sel || sel.value) return;
    const first = Array.prototype.slice.call(sel.options).find((o) => o.value);
    if (!first) return;
    sel.value = first.value;
    loadPackLoaders();
  }

  function populatePackGames() {
    const sel = $('#packGame');
    if (!sel) return;
    const current = sel.value;
    const ids = [];
    for (const v of state.gameState.versions) ids.push(v.id);
    if (state.remote && Array.isArray(state.remote.versions)) {
      for (const v of state.remote.versions) {
        if (v.type !== 'release') continue;
        if (!ids.includes(v.id)) ids.push(v.id);
        if (ids.length >= 60) break;
      }
    }
    sel.innerHTML = '<option value="">选择游戏版本</option>' +
      ids.map((id) => '<option value="' + esc(id) + '">' + esc(id) + '</option>').join('');
    if (current && ids.includes(current)) sel.value = current;
  }

  async function loadPackLoaders() {
    const game = $('#packGame').value;
    if (!game) { toast('请先选择游戏版本', 'error'); return; }
    const sel = $('#packLoaderVer');
    try {
      sel.innerHTML = '<option value="">加载中…</option>';
      const list = state.packKind === 'optifine'
        ? await bmcl.listOptifineLoaders(game)
        : await bmcl.listForgeLoaders(game, state.packKind);
      if (!list.length) { sel.innerHTML = '<option value="">该版本没有可用安装器</option>'; return; }
      sel.innerHTML = '<option value="">自动选择最新</option>' + list.map((item) =>
        '<option value="' + esc(item.version) + '">' + esc(item.version) + (item.tag ? '（' + item.tag + '）' : '') + '</option>'
      ).join('');
    } catch (err) {
      sel.innerHTML = '<option value="">获取失败：' + esc(err.message) + '</option>';
    }
  }

  async function installPack() {
    const kind = state.packKind || 'forge';
    const game = $('#packGame').value;
    if (!game) { toast('请先选择游戏版本', 'error'); return; }
    if (state.installing) return;
    const version = $('#packLoaderVer').value;
    state.installing = true;
    $('#packStatus').textContent = '准备安装 ' + kind + '（' + game + '）…';
    $('#btnPackInstall').disabled = true;
    try {
      const result = kind === 'optifine'
        ? await bmcl.installOptifine(game, version)
        : await bmcl.installForge(game, kind, version);
      toast(kind + ' 安装完成：' + result.versionId, 'ok');
      $('#packStatus').textContent = '安装完成：' + result.versionId + '，已设为当前实例。';
      state.settings = await bmcl.getSettings();
      await refreshInstalled(true);
      syncVersionLabel();
      populatePackGames();
    } catch (err) {
      toast(kind + ' 安装失败：' + err.message, 'error');
      $('#packStatus').textContent = '安装失败：' + err.message;
    } finally {
      state.installing = false;
      $('#btnPackInstall').disabled = false;
    }
  }

  function showDlPanel(target) {
    ['#mcPanel', '#modPanel', '#mapPanel', '#instancePanel', '#loaderPanel', '#packNoticePanel', '#dlBedrockPanel'].forEach((sel) => {
      const el = $(sel);
      if (el) el.classList.toggle('hidden', sel !== target);
    });
    if (target !== '#modPanel' && state.modDetail) closeModDetail();
  }

  function currentVersionId() {
    return state.settings.versionId ||
      ((state.gameState.versions[0] && state.gameState.versions[0].id) || '');
  }

  function showLaunchProgress(stage, percent) {
    const wrap = $('#launchProgress');
    if (!wrap) return;
    wrap.classList.remove('hidden');
    $('#launchProgressStage').textContent = stage || '准备启动…';
    const value = Math.max(0, Math.min(100, Number(percent) || 0));
    $('#launchProgressBar').style.width = value + '%';
    $('#launchProgressPct').textContent = Math.round(value) + '%';
  }

  function hideLaunchProgress(delay) {
    const wrap = $('#launchProgress');
    if (!wrap) return;
    setTimeout(() => wrap.classList.add('hidden'), delay == null ? 1200 : delay);
  }

  async function launchGame(versionId) {
    const id = versionId || state.settings.versionId || (state.gameState.versions[0] && state.gameState.versions[0].id);
    if (!id) { toast('还没有可启动的版本，请先安装或指定游戏目录', 'error'); return; }
    $('#gameLog').textContent = '';
    $('#launchHint').textContent = '正在启动 ' + id + ' …';
    showLaunchProgress('准备启动 ' + id, 4);
    try {
      await bmcl.launch(id);
      setState(true, '游戏运行中');
      hideLaunchProgress(1500);
    } catch (err) {
      $('#launchHint').textContent = '';
      showLaunchProgress('启动失败：' + err.message, 100);
      hideLaunchProgress(3200);
      toast('启动失败：' + err.message, 'error');
      appendGameLog('[启动失败] ' + err.message + '\n');
    }
  }

  async function stopGame() {
    try { await bmcl.stop(); } catch (err) { toast(err.message, 'error'); }
  }

  function appendGameLog(text) {
    const el = $('#gameLog');
    el.textContent += text;
    if (el.textContent.length > 400000) el.textContent = el.textContent.slice(-300000);
    el.scrollTop = el.scrollHeight;
    const el2 = $('#gameLog2');
    if (el2) { el2.textContent = el.textContent; el2.scrollTop = el2.scrollHeight; }
  }

  // ===== 崩溃 / 网络 / 更新 =====
  function renderDiagnosis(target, report) {
    if (!target) return;
    if (!report || (!report.summary && !(report.causes || []).length)) {
      target.innerHTML = '<span class="tip">未发现崩溃记录。</span>'; return;
    }
    const causes = (report.causes || []).map((c) =>
      '<div class="cause">· ' + esc(c.cause) + '</div><div class="tip">建议：' + esc(c.suggestion) + '</div>'
    ).join('');
    const stack = (report.stack || []).length
      ? '<div class="diag-sub"><b>调用栈</b><br>' + report.stack.map(esc).join('<br>') + '</div>' : '';
    target.innerHTML =
      '<div><b>诊断：</b>' + esc(report.summary || '') + '</div>' +
      (causes ? '<div class="diag-sub">' + causes + '</div>' : '') + stack +
      (report.reportPath ? '<div class="diag-sub">崩溃报告：' + esc(report.reportPath) + '</div>' : '');
  }

  function openCrashPanel(report) {
    $('#crashBox').hidden = false;
    renderDiagnosis($('#crashResult'), report);
  }

  async function diagnoseNow() {
    const report = await bmcl.diagnoseCrash();
    renderDiagnosis($('#crashSettingsResult'), report);
    openCrashPanel(report);
    switchPage('launch');
    toast('诊断完成', 'ok');
  }

  async function checkNet() {
    $('#netHint').textContent = '检测中…';
    const result = await bmcl.checkNetwork();
    if (result.allowed) {
      $('#netHint').textContent = '网络正常（HTTP ' + result.status + '）';
      toast('下载通路正常', 'ok');
    } else {
      $('#netHint').textContent = '下载可能被禁止：' + (result.reason || '网络不可用');
      toast('检测到下载可能被禁止，请检查网络/代理', 'error');
    }
    return result;
  }

  async function checkUpdate(preferMirror) {
    $('#updateResult').innerHTML = '<span class="tip">检查中…' + (preferMirror ? '（备用线路）' : '') + '</span>';
    try {
      const result = await bmcl.checkUpdate({ mirror: Boolean(preferMirror) });
      state.pendingUpdate = result;
      const via = result.source ? '，线路：' + esc(result.source) : '';
      if (result.hasUpdate) {
        $('#btnApplyUpdate').classList.remove('hidden');
        $('#updateResult').innerHTML =
          '<div><b>发现新版本 ' + esc(result.release.version) + '</b>（当前 ' + esc(result.currentVersion) + via + '）</div>' +
          (result.release.notes ? '<div class="diag-sub">' + esc(result.release.notes).slice(0, 1000) + '</div>' : '');
        toast('发现新版本 ' + result.release.version, 'ok');
      } else {
        $('#btnApplyUpdate').classList.add('hidden');
        $('#updateResult').innerHTML = '<span class="tip">已是最新版本' + (via ? '（' + esc(result.source) + '）' : '') + '</span>';
      }
    } catch (err) {
      $('#updateResult').innerHTML = '<span class="cause">更新检查失败：' + esc(err.message) + '</span>';
    }
  }

  async function applyUpdate() {
    if (!state.pendingUpdate || !state.pendingUpdate.hasUpdate) return;
    const btn = $('#btnApplyUpdate');
    const box = $('#updateProgress');
    btn.disabled = true; btn.textContent = '更新中…';
    if (box) box.classList.remove('hidden');
    setUpdateProgress({ stage: 'prepare', percent: 0, message: '准备下载…' });
    try {
      const result = await bmcl.applyUpdate(state.pendingUpdate);
      if (result.restarting) {
        setUpdateProgress({ stage: 'done', percent: 100, message: '更新完成，正在重启…' });
        toast('更新完成，启动器即将自动重启', 'ok');
        $('#updateResult').innerHTML = '<span class="tip">已下载新版（' + Math.round((result.size || 0) / 1048576) + ' MB），启动器会自动重启完成替换。</span>';
      } else if (result.redirected) {
        setUpdateProgress({ stage: 'done', percent: 100, message: '已打开发布页' });
        toast('已打开发布页，请下载新版便携版 exe', 'ok');
      } else {
        setUpdateProgress({ stage: 'done', percent: 100, message: '更新完成' });
        toast('更新完成，重启启动器后生效', 'ok');
        $('#updateResult').innerHTML = '<span class="tip">已更新 ' + result.updated + ' 个启动器文件，未触碰游戏文件。</span>';
        $('#btnApplyUpdate').classList.add('hidden');
      }
    } catch (err) {
      if (box) box.classList.add('hidden');
      $('#updateResult').innerHTML = '<span class="cause">更新失败：' + esc(err.message) + '</span>';
      toast('更新失败：' + err.message, 'error');
    } finally {
      btn.disabled = false; btn.textContent = '立即更新';
    }
  }

  function setUpdateProgress(p) {
    if (!p) return;
    const box = $('#updateProgress');
    const bar = $('#updateProgressBar');
    const text = $('#updateProgressText');
    const percent = $('#updateProgressPercent');
    if (!box) return;
    box.classList.remove('hidden');
    const value = Math.max(0, Math.min(100, Number(p.percent) || 0));
    if (bar) bar.style.width = value + '%';
    if (percent) percent.textContent = value + '%';
    if (text) {
      let label = p.message || '';
      if (!label) {
        if (p.stage === 'download') label = '正在下载更新包' + (p.total ? '（' + (p.received / 1048576).toFixed(1) + ' / ' + (p.total / 1048576).toFixed(1) + ' MB）' : '');
        else if (p.stage === 'retry') label = '下载中断，正在切换线路…';
        else if (p.stage === 'apply') label = '正在写入启动器文件（' + (p.done || 0) + ' / ' + (p.total || 0) + '）';
        else label = '处理中…';
      }
      text.textContent = label;
    }
  }

  // ===== 设置 =====
  async function saveSettings() {
    const payload = {
      playerName: $('#setPlayer').value.trim() || 'fft1145',
      memoryMB: Number($('#setMemory').value) || 2048,
      javaPath: $('#setJava').value.trim(),
      source: $('#setSource').value,
      curseForgeApiKey: $('#setCurseKey') ? $('#setCurseKey').value.trim() : '',
      msClientId: $('#setMsClientId') ? $('#setMsClientId').value.trim() : '',
      autoUpdate: $('#setAutoUpdate').checked,
      versionIsolation: $('#setVersionIsolation') ? $('#setVersionIsolation').value : 'all',
      crashWatch: $('#setCrashWatch').checked,
      checkDownloads: $('#setCheckDownloads').checked,
      festivalMode: $('#setFestivalMode') ? $('#setFestivalMode').value : 'auto',
      uiTheme: (document.querySelector('input[name="uiTheme"]:checked') || {}).value || 'pcl',
      language: ($('#setLanguage') && $('#setLanguage').value) || state.settings.language || 'auto',
      versionId: state.settings.versionId || ''
    };
    if (state.instanceId && bmcl.saveVersionSettings) {
      // 实例级：内存 / Java / 玩家名 / 隔离方式只写进该版本，不动全局
      const patch = {
        memoryMB: payload.memoryMB,
        javaPath: payload.javaPath,
        playerName: payload.playerName,
        versionIsolation: payload.versionIsolation
      };
      delete payload.memoryMB;
      delete payload.javaPath;
      delete payload.playerName;
      delete payload.versionIsolation;
      state.settings = await bmcl.saveSettings(payload);
      await bmcl.saveVersionSettings(state.instanceId, patch);
    } else {
      state.settings = await bmcl.saveSettings(payload);
    }
    applySettingsToForm(state.settings);
    if (typeof window.bmclReloadFestival === 'function') window.bmclReloadFestival();
    // 游戏目录单独走 setGameDir，保证会被校验并立即生效
    const typed = $('#setGameDir').value.trim();
    if (typed && typed !== state.gameState.gameDir) {
      try {
        state.gameState = await bmcl.setGameDir(typed);
        state.settings = await bmcl.getSettings();
        await refreshInstalled();
      } catch (err) {
        toast('游戏目录无效：' + err.message, 'error');
      }
    }
    $('#saveHint').textContent = '已保存';
    toast('设置已保存', 'ok');
    setTimeout(() => { $('#saveHint').textContent = ''; }, 2500);
  }

  async function probeJava() {
    $('#javaHint').textContent = '检测中…';
    const input = $('#setJava').value.trim();
    const result = await bmcl.probeJava(input);
    if (result.ok) {
      const resolved = result.javaPath && result.javaPath !== input ? ' · ' + result.javaPath : '';
      $('#javaHint').textContent = 'Java ' + result.version + '（主版本 ' + result.major + '）' + resolved;
    } else {
      $('#javaHint').textContent = '未找到可用的 Java：' + (result.message || '');
    }
  }

  function fmtBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value >= 1024 * 1024 * 1024) return (value / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    if (value >= 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB';
    if (value >= 1024) return Math.round(value / 1024) + ' KB';
    return value + ' B';
  }

  // ===== 启动器设置：数据位置与清理 =====
  async function loadLauncherData() {
    const list = $('#dataList');
    if (!list) return;
    list.innerHTML = '<p class="hint">正在统计…</p>';
    $('#dataTotal').textContent = '统计中…';
    try {
      const info = await bmcl.launcherDataInfo();
      state.launcherData = info;
      $('#dataDir').value = info.dir || '';
      $('#btnDataOpenLauncher').dataset.dir = info.launcherDir || '';
      $('#dataDirMode').textContent = info.portable ? '跟着启动器' : '系统用户目录';
      $('#dataDirHint').textContent = info.portable
        ? '数据保存在启动器旁边的 BMCLData，移动启动器时数据一起走；卸载时可以选择是否删除。'
        : '启动器目录不可写，数据放在系统用户目录：' + (info.fallbackDir || info.dir);
      $('#dataTotal').textContent = '共 ' + fmtBytes(info.total);
      list.innerHTML = (info.items || []).map((item) =>
        '<div class="data-item">' +
          '<span class="data-name">' + esc(item.label) + '</span>' +
          '<span class="data-size">' + (item.size ? fmtBytes(item.size) : '—') + '</span>' +
        '</div>'
      ).join('');
    } catch (err) {
      list.innerHTML = '<p class="hint">读取失败：' + esc(err.message) + '</p>';
      $('#dataTotal').textContent = '统计失败';
    }
  }

  async function clearLauncherData(key, label) {
    if (!window.confirm('确定清理' + label + '吗？清理后下次需要时会自动重新生成。')) return;
    try {
      const res = await bmcl.launcherClearData(key);
      toast('已清理' + label + '，释放 ' + fmtBytes(res.freed), 'ok');
      loadLauncherData();
    } catch (err) {
      toast('清理失败：' + err.message, 'error');
    }
  }

  async function scanRepair() {
    $('#repairResult').innerHTML = '<span class="tip">扫描中…</span>';
    $('#repairState').textContent = '扫描中';
    try {
      const report = await bmcl.scanRepair();
      state.repair = report;
      renderRepair(report, 'scan');
      toast(report.ok ? '启动器状态正常' : '发现 ' + countFixable(report) + ' 项可修复问题', report.ok ? 'ok' : 'error');
    } catch (err) {
      $('#repairResult').innerHTML = '<span class="cause">扫描失败：' + esc(err.message) + '</span>';
      $('#repairState').textContent = '扫描失败';
    }
  }

  async function runRepair() {
    const btn = $('#btnRepairRun');
    btn.disabled = true; btn.textContent = '修复中…';
    try {
      const result = await bmcl.runRepair();
      state.repair = result;
      renderRepair(result, 'fixed');
      state.settings = await bmcl.getSettings();
      applySettingsToForm(state.settings);
      await refreshInstalled();
      syncVersionLabel();
      toast(result.failed > 0 ? '修复完成，' + result.failed + ' 项需要手动处理' : '修复完成，共修复 ' + result.fixed + ' 项', result.failed > 0 ? 'error' : 'ok');
    } catch (err) {
      toast('修复失败：' + err.message, 'error');
    } finally {
      btn.disabled = false; btn.textContent = '一键修复';
    }
  }

  function countFixable(report) {
    return (report.issues || []).filter((i) => i.status === 'skip').length;
  }

  function renderRepair(report, mode) {
    const rows = (report.issues || []).map((i) => {
      if (i.status === 'ok') return '<div class="tip">✔ ' + esc(i.title) + '：正常</div>';
      if (i.status === 'fixed') return '<div class="tip">✔ ' + esc(i.title) + '：已修复（' + esc(i.detail) + '）</div>';
      if (i.status === 'fail') return '<div class="cause">✖ ' + esc(i.title) + '：无法修复（' + esc(i.detail) + '）</div>';
      return '<div>· ' + esc(i.title) + '：待修复（' + esc(i.detail) + '）</div>';
    }).join('');
    $('#repairResult').innerHTML = rows || '<span class="tip">没有需要检查的项目。</span>';
    const pending = countFixable(report);
    const failed = (report.issues || []).filter((i) => i.status === 'fail').length;
    if (mode === 'fixed') {
      $('#repairState').textContent = failed > 0 ? failed + ' 项待手动处理' : '已修复 ' + report.fixed + ' 项';
      $('#btnRepairRun').classList.add('hidden');
    } else {
      $('#repairState').textContent = failed > 0 ? failed + ' 项需手动处理' : (pending ? pending + ' 项待修复' : '全部正常');
      $('#btnRepairRun').classList.toggle('hidden', pending === 0);
    }
  }

  // ===== 账号 =====
  async function refreshAccounts() {
    const data = await bmcl.listAccounts();
    state.accounts = data.accounts || [];
    state.activeAccount = state.accounts.find((a) => a.id === data.active) || state.accounts[0] || null;
    renderAccountList();
    syncAccountCard();
    syncLoginWall();
    document.dispatchEvent(new CustomEvent('bmcl:accounts'));
  }

  function renderAccountList() {
    const list = $('#accountList');
    if (!list) return;
    if (!state.accounts.length) {
      list.innerHTML = '<p class="empty" style="padding:10px">暂无账号。可以添加离线账号，或使用上方「微软正版登录」。</p>';
      return;
    }
    list.innerHTML = state.accounts.map((a) => {
      const active = state.activeAccount && state.activeAccount.id === a.id;
      return '<div class="ap-item' + (active ? ' active' : '') + '" data-acc="' + esc(a.id) + '">' +
        '<span class="ap-name">' + esc(a.name) + '</span>' +
        '<span class="ap-type">' + (a.type === 'offline' ? '离线' : '正版') + '</span>' +
        (active ? '<span class="ap-check">✓</span>' : '') +
        '<button class="ap-del" data-del="' + esc(a.id) + '">删除</button>' +
      '</div>';
    }).join('');
  }

  async function addAccount() {
    const name = $('#newAccountName').value.trim();
    if (!name) { toast('请输入玩家名', 'error'); return; }
    try {
      await bmcl.addAccount(name);
      $('#newAccountName').value = '';
      await refreshAccounts();
      state.settings = await bmcl.getSettings();
      syncVersionLabel();
      toast('账号「' + name + '」已添加并设为当前', 'ok');
    } catch (err) { toast(err.message, 'error'); }
  }

  async function setActiveAccount(id) {
    await bmcl.setActiveAccount(id);
    await refreshAccounts();
    toast('已切换账号', 'ok');
  }

  async function removeAccount(id) {
    await bmcl.removeAccount(id);
    await refreshAccounts();
    toast('账号已删除', 'ok');
  }

  // ===== 首次使用登录墙：登录启动器账号（不是 Minecraft 账号） =====
  const LW_API = 'https://bmcl26.traesite.cn/api';
  let lwMode = 'login';

  function launcherToken() {
    const acc = state.settings && state.settings.launcherAccount;
    return (acc && acc.token) || '';
  }

  function syncLoginWall() {
    const wall = $('#loginWall');
    if (!wall) return;
    const need = !launcherToken();
    wall.classList.toggle('show', need);
    if (need) {
      const input = $('#lwUser');
      if (input) setTimeout(() => input.focus(), 60);
    }
  }

  function setLoginWallMode(mode) {
    lwMode = mode === 'register' ? 'register' : 'login';
    const register = lwMode === 'register';
    $('#lwTitle').textContent = register ? '注册 BMCL 启动器账号' : '登录 BMCL 启动器';
    $('#lwEmailRow').classList.toggle('hidden', !register);
    $('#lwSubmit').textContent = register ? '注册并登录' : '登录';
    $('#lwToggle').textContent = register ? '返回登录' : '注册新账号';
    $('#lwPass').setAttribute('autocomplete', register ? 'new-password' : 'current-password');
    $('#lwStatus').textContent = '';
  }

  async function lwApi(path, payload) {
    const res = await fetch(LW_API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.message || '请求失败（HTTP ' + res.status + '）');
    return data;
  }

  function offlineNameFrom(username) {
    const name = String(username || '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 16);
    return name || 'Player';
  }

  async function loginWallSubmit() {
    const username = $('#lwUser').value.trim();
    const password = $('#lwPass').value;
    const email = $('#lwEmail').value.trim();
    const status = $('#lwStatus');
    const btn = $('#lwSubmit');
    if (!username || !password) { status.textContent = '请填写启动器账号和密码'; return; }
    if (lwMode === 'register') {
      if (!email) { status.textContent = '注册需要填写邮箱，用于找回密码'; return; }
      if (password.length < 6) { status.textContent = '密码至少 6 位'; return; }
    }
    if (btn.disabled) return;
    btn.disabled = true;
    status.textContent = lwMode === 'register' ? '正在注册…' : '正在登录…';
    try {
      let data;
      if (lwMode === 'register') {
        data = await lwApi('/auth/register', { username, password, email, phone: '' });
      } else {
        const osInfo = await bmcl.getOsInfo().catch(() => ({ platform: 'unknown', version: '' }));
        const clientIp = await bmcl.getClientIp().catch(() => '');
        data = await lwApi('/auth/login', {
          username,
          password,
          ip: clientIp,
          os: osInfo.platform + ' ' + osInfo.version,
          config: {
            theme: state.settings.themePreset,
            language: state.settings.language,
            memoryMB: state.settings.memoryMB
          }
        });
      }
      state.settings = await bmcl.saveSettings(Object.assign({}, state.settings, {
        launcherAccount: {
          username: data.user.username,
          token: data.token,
          premium: data.user.premium,
          premiumUntil: data.user.premiumUntil
        }
      }));
      // 还没有 Minecraft 账号时，用启动器账号名建一个离线玩家，保证进入后能直接启动
      if (!state.accounts.length) {
        try { await bmcl.addAccount(offlineNameFrom(data.user.username)); } catch (_) {}
      }
      await refreshAccounts();
      document.dispatchEvent(new CustomEvent('bmcl:launcher-account'));
      status.textContent = '登录成功，正在进入…';
      toast('欢迎，' + data.user.username, 'ok');
    } catch (err) {
      status.textContent = (lwMode === 'register' ? '注册失败：' : '登录失败：') + err.message;
    } finally {
      btn.disabled = false;
    }
  }

  // ===== 微软正版登录（设备代码流）=====
  function stopMsPolling() {
    if (state.msLogin && state.msLogin.timer) clearTimeout(state.msLogin.timer);
    state.msLogin = null;
  }

  async function startMsLogin() {
    stopMsPolling();
    try {
      const flow = await bmcl.msLoginStart();
      state.msLogin = { flowId: flow.flowId, interval: flow.interval || 5, timer: null };
      $('#msFlow').classList.remove('hidden');
      $('#msFlowCode').textContent = flow.userCode;
      const url = flow.verificationUri || 'https://microsoft.com/devicelogin';
      $('#msFlowUrl').textContent = url;
      $('#msFlowUrl').href = url;
      $('#msFlowStatus').textContent = '等待你在浏览器中授权…（' + Math.round((flow.expiresIn || 900) / 60) + ' 分钟内有效）';
      try { await bmcl.openExternal(url); } catch (e) { /* 打不开浏览器时用户可手动复制 */ }
      scheduleMsPoll();
    } catch (err) {
      toast('发起微软登录失败：' + err.message, 'error');
    }
  }

  function scheduleMsPoll() {
    if (!state.msLogin) return;
    state.msLogin.timer = setTimeout(pollMsLogin, Math.max(3, state.msLogin.interval || 5) * 1000);
  }

  async function pollMsLogin() {
    if (!state.msLogin) return;
    const flowId = state.msLogin.flowId;
    try {
      const result = await bmcl.msLoginPoll(flowId);
      if (result.pending) {
        if (result.slowDown) state.msLogin.interval = (state.msLogin.interval || 5) + 5;
        $('#msFlowStatus').textContent = '等待你在浏览器中授权…';
        scheduleMsPoll();
        return;
      }
      stopMsPolling();
      $('#msFlow').classList.add('hidden');
      await refreshAccounts();
      state.settings = await bmcl.getSettings();
      applySettingsToForm(state.settings);
      toast('微软正版登录成功：' + result.account.name, 'ok');
    } catch (err) {
      stopMsPolling();
      $('#msFlow').classList.add('hidden');
      toast('微软登录失败：' + err.message, 'error');
    }
  }

  async function cancelMsLogin() {
    const flowId = state.msLogin && state.msLogin.flowId;
    stopMsPolling();
    $('#msFlow').classList.add('hidden');
    if (flowId) { try { await bmcl.msLoginCancel(flowId); } catch (e) { /* ignore */ } }
    toast('已取消微软登录', 'ok');
  }

  async function uploadSkinFromTool() {
    const variant = $('#skinVariant') ? $('#skinVariant').value : 'classic';
    try {
      const account = state.activeAccount;
      if (account && account.type === 'offline') {
        const result = await bmcl.uploadLocalSkin(variant);
        if (!result) return;
        toast('皮肤已保存到离线账号「' + result.name + '」', 'ok');
        updateAvatar(result.name);
        return;
      }
      const result = await bmcl.uploadSkin(variant);
      if (!result) return;
      toast('皮肤已上传到正版账号「' + result.name + '」', 'ok');
      updateAvatar(result.name);
    } catch (err) {
      toast('上传皮肤失败：' + err.message, 'error');
    }
  }

  async function resetSkinFromTool() {
    try {
      await bmcl.resetSkin();
      toast('已恢复默认皮肤', 'ok');
    } catch (err) {
      toast('恢复默认皮肤失败：' + err.message, 'error');
    }
  }

  // ===== 社区资源（模组 / 整合包 / 资源包 / 光影 / 数据包 / 世界）=====
  const MOD_TYPE_META = {
    mod: { title: '模组', instTitle: '已安装模组', dir: 'mods', placeholder: '搜索模组，例如 sodium / jei' },
    modpack: { title: '整合包', instTitle: '已安装整合包', dir: 'modpacks', placeholder: '搜索整合包，例如 better mc' },
    resourcepack: { title: '资源包', instTitle: '已安装资源包', dir: 'resourcepacks', placeholder: '搜索资源包' },
    shader: { title: '光影包', instTitle: '已安装光影包', dir: 'shaderpacks', placeholder: '搜索光影，例如 complementary' },
    datapack: { title: '数据包', instTitle: '已安装数据包', dir: 'datapacks', placeholder: '搜索数据包' },
    world: { title: '世界', instTitle: '已安装世界', dir: 'saves', placeholder: '搜索世界' }
  };

  function modType() { return state.modType || 'mod'; }
  function modMeta(type) { return MOD_TYPE_META[type] || MOD_TYPE_META.mod; }
  function modSource() { return $('#modSource') ? $('#modSource').value : 'curseforge'; }

  function fmtDownloads(n) {
    const value = Number(n) || 0;
    if (value >= 1e8) return (value / 1e8).toFixed(1) + ' 亿';
    if (value >= 1e4) return (value / 1e4).toFixed(1) + ' 万';
    return String(value);
  }

  function findProject(id) {
    return (state.modResults || []).find((m) => m.id === String(id)) ||
      (state.modFavorites || []).find((m) => m.id === String(id)) || null;
  }

  function loadFavorites() {
    try {
      const raw = localStorage.getItem('bmcl.favorites');
      const list = raw ? JSON.parse(raw) : [];
      state.modFavorites = Array.isArray(list) ? list : [];
    } catch { state.modFavorites = []; }
  }

  function saveFavorites() {
    try { localStorage.setItem('bmcl.favorites', JSON.stringify(state.modFavorites || [])); } catch { /* ignore */ }
  }

  function toggleFavorite(project) {
    if (!project) return;
    state.modFavorites = state.modFavorites || [];
    const idx = state.modFavorites.findIndex((m) => m.id === project.id && m.source === project.source);
    if (idx >= 0) {
      state.modFavorites.splice(idx, 1);
      toast('已取消收藏', 'ok');
    } else {
      state.modFavorites.unshift({
        id: project.id, title: project.title, iconUrl: project.iconUrl,
        source: project.source, projectType: project.projectType,
        downloads: project.downloads, description: project.description
      });
      toast('已加入收藏夹', 'ok');
    }
    saveFavorites();
    renderModResults(state.modResults || []);
  }

  function setModType(type) {
    const meta = modMeta(type);
    state.modType = MOD_TYPE_META[type] ? type : 'mod';
    state.modOffset = 0;
    if (state.modDetail) closeModDetail();
    if ($('#modPanelTitle')) $('#modPanelTitle').textContent = meta.title + '下载';
    if ($('#modInstalledTitle')) $('#modInstalledTitle').textContent = meta.instTitle;
    if ($('#modSearch')) $('#modSearch').placeholder = meta.placeholder;
    if ($('#btnOpenModsDir')) $('#btnOpenModsDir').textContent = '打开 ' + meta.dir + ' 目录';
    if ($('#modResults')) $('#modResults').innerHTML = '<p class="empty">正在获取' + meta.title + '列表…</p>';
    if (state.viewingFavorites === true) { renderFavorites(); return; }
    refreshModsList();
    loadModResults(true);
  }

  async function loadModResults(reset) {
    if (state.modLoading) return;
    const btn = $('#btnModSearch');
    const isFav = state.viewingFavorites === true;
    if (reset) {
      state.modOffset = 0;
      state.modResults = [];
      $('#modResults').innerHTML = '<p class="empty">正在获取…</p>';
    }
    const query = $('#modSearch') ? $('#modSearch').value.trim() : '';
    const requestedSource = isFav ? 'curseforge' : modSource();
    const options = {
      source: requestedSource,
      projectType: modType(),
      sort: $('#modSort') ? $('#modSort').value : 'downloads',
      limit: 20,
      offset: state.modOffset
    };
    const gv = $('#modGameVersion') ? $('#modGameVersion').value : '';
    if (gv) options.gameVersion = gv;
    if (btn) { btn.disabled = true; btn.textContent = '获取中…'; }
    state.modLoading = true;
    try {
      const results = await bmcl.searchMods(query, options);
      // 检测后端是否因 CurseForge Key 失效而回退到了 Modrinth
      const actualSource = results.length && results[0].source ? results[0].source : requestedSource;
      if (requestedSource === 'curseforge' && actualSource === 'modrinth') {
        const sel = $('#modSource');
        if (sel) sel.value = 'modrinth';
        toast('CurseForge 不可用，已自动切换到 Modrinth', 'ok');
      }
      state.modResults = reset ? results : (state.modResults || []).concat(results);
      state.modOffset += results.length;
      renderModResults(state.modResults);
      if ($('#btnModMore')) $('#btnModMore').classList.toggle('hidden', results.length < 20);
      if (!state.modResults.length) {
        $('#modResults').innerHTML = '<p class="empty">没有找到结果。换个关键词，或在右上角切换到 Modrinth 试试。</p>';
      }
    } catch (err) {
      $('#modResults').innerHTML = '<p class="empty">获取失败：' + esc(err.message) + '</p>';
      toast('获取失败：' + err.message, 'error');
      if ($('#btnModMore')) $('#btnModMore').classList.add('hidden');
    } finally {
      state.modLoading = false;
      if (btn) { btn.disabled = false; btn.textContent = '搜索'; }
    }
  }

  async function searchMods() {
    state.viewingFavorites = false;
    await loadModResults(true);
  }

  function renderFavorites() {
    const list = state.modFavorites || [];
    if (!list.length) {
      $('#modResults').innerHTML = '<p class="empty">收藏夹是空的。在结果里点 ☆ 即可收藏。</p>';
      if ($('#btnModMore')) $('#btnModMore').classList.add('hidden');
      return;
    }
    $('#modResults').innerHTML = list.map((m) => {
      return '<div class="mod-item mod-item-click" data-moddetail="' + esc(m.id) + '" data-src="' + esc(m.source || 'curseforge') + '" data-ptype="' + esc(m.projectType || 'mod') + '">' +
        (m.iconUrl ? '<img class="mod-icon" src="' + esc(m.iconUrl) + '" alt="" loading="lazy">' : '<div class="mod-icon"></div>') +
        '<div class="mod-info">' +
          '<div class="mod-title">' + esc(m.title) + '</div>' +
          '<div class="mod-desc">' + esc(m.description || '') + '</div>' +
          '<div class="mod-meta">' + esc(m.source === 'modrinth' ? 'Modrinth' : 'CurseForge') +
            ' · 下载量 ' + fmtDownloads(m.downloads) + '</div>' +
        '</div>' +
        '<div class="mod-actions">' +
          '<button class="btn btn-sm btn-primary" data-modinstall="' + esc(m.id) + '" data-src="' + esc(m.source || 'curseforge') + '" data-ptype="' + esc(m.projectType || 'mod') + '">安装</button>' +
          '<button class="btn btn-sm" data-moddetail="' + esc(m.id) + '" data-src="' + esc(m.source || 'curseforge') + '" data-ptype="' + esc(m.projectType || 'mod') + '">详情</button>' +
          '<button class="btn btn-sm" data-unfav="' + esc(m.id) + '">☆</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function renderModResults(results) {
    const list = $('#modResults');
    if (!results.length) { list.innerHTML = '<p class="empty">没有找到结果。</p>'; return; }
    list.innerHTML = results.map((m) =>
      '<div class="mod-item mod-item-click" data-moddetail="' + esc(m.id) + '" data-src="' + esc(m.source || 'curseforge') + '" data-ptype="' + esc(m.projectType || modType()) + '">' +
        (m.iconUrl ? '<img class="mod-icon" src="' + esc(m.iconUrl) + '" alt="" loading="lazy">' : '<div class="mod-icon"></div>') +
        '<div class="mod-info">' +
          '<div class="mod-title">' + esc(m.title) + '</div>' +
          '<div class="mod-desc">' + esc(m.description || '') + '</div>' +
          '<div class="mod-cats">' + (m.categories || []).slice(0, 4).map((c) => '<span class="mod-cat">' + esc(c) + '</span>').join('') + '</div>' +
          '<div class="mod-meta">' + esc(m.author || '未知作者') + ' · 下载量 ' + fmtDownloads(m.downloads) +
            ' · ' + esc(m.source === 'modrinth' ? 'Modrinth' : 'CurseForge') + '</div>' +
        '</div>' +
        '<div class="mod-actions">' +
          '<button class="btn btn-sm btn-primary" data-modinstall="' + esc(m.id) + '" data-src="' + esc(m.source || 'curseforge') + '" data-ptype="' + esc(m.projectType || modType()) + '">安装</button>' +
          '<button class="btn btn-sm" data-moddetail="' + esc(m.id) + '" data-src="' + esc(m.source || 'curseforge') + '" data-ptype="' + esc(m.projectType || modType()) + '">详情</button>' +
          '<button class="btn btn-sm" data-fav="' + esc(m.id) + '">' +
            ((state.modFavorites || []).some((f) => f.id === m.id && f.source === m.source) ? '★' : '☆') +
          '</button>' +
        '</div>' +
      '</div>'
    ).join('');
  }

  // ===== 资源详情页（PCL 风格）=====
  const TRANSLATE_LANG_NAMES = {
    'zh-CN': '简体中文', 'zh-TW': '繁體中文', 'zh-HK': '繁體中文',
    'en-US': 'English', 'en-GB': 'English', 'en-AU': 'English',
    'ja-JP': '日本語', 'de-DE': 'Deutsch'
  };

  function targetLocale() {
    const lang = (state.settings && state.settings.language) || 'auto';
    if (lang !== 'auto') return lang;
    return (window.BMCL_I18N && window.BMCL_I18N.getLocale()) || document.documentElement.lang || 'zh-CN';
  }

  function countCjk(text) {
    return (String(text || '').match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  }

  function looksEnglish(text) {
    const plain = String(text || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/https?:\/\/\S+/g, ' ');
    return countCjk(plain) < 12 && (plain.match(/[A-Za-z]/g) || []).length > 40;
  }

  function sanitizeHtml(html) {
    const box = document.createElement('div');
    box.innerHTML = String(html || '');
    box.querySelectorAll('script,style,iframe,object,embed,link,meta,form,input,button,textarea').forEach((node) => node.remove());
    box.querySelectorAll('*').forEach((node) => {
      Array.from(node.attributes).forEach((attr) => {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on')) node.removeAttribute(attr.name);
        if ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(attr.value)) node.removeAttribute(attr.name);
      });
    });
    return box.innerHTML;
  }

  function markdownToHtml(markdown) {
    const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let list = '';
    let inCode = false;
    const inline = (text) => esc(text)
      .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, '<img alt="$1" src="$2" loading="lazy">')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    const closeList = () => { if (list) { out.push('</' + list + '>'); list = ''; } };
    for (const line of lines) {
      const text = line.trim();
      if (/^```/.test(text)) {
        closeList();
        out.push(inCode ? '</code></pre>' : '<pre><code>');
        inCode = !inCode;
        continue;
      }
      if (inCode) { out.push(esc(line)); continue; }
      if (!text) { closeList(); continue; }
      const heading = text.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        closeList();
        const level = Math.min(4, heading[1].length + 2);
        out.push('<h' + level + '>' + inline(heading[2]) + '</h' + level + '>');
        continue;
      }
      const bullet = text.match(/^[-*+]\s+(.*)$/);
      if (bullet) {
        if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
        out.push('<li>' + inline(bullet[1]) + '</li>');
        continue;
      }
      const ordered = text.match(/^\d+[.)]\s+(.*)$/);
      if (ordered) {
        if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
        out.push('<li>' + inline(ordered[1]) + '</li>');
        continue;
      }
      if (/^>/.test(text)) {
        closeList();
        out.push('<blockquote>' + inline(text.replace(/^>\s?/, '')) + '</blockquote>');
        continue;
      }
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(text)) { closeList(); out.push('<hr>'); continue; }
      closeList();
      out.push('<p>' + inline(text) + '</p>');
    }
    closeList();
    if (inCode) out.push('</code></pre>');
    return out.join('');
  }

  function renderProjectBody(raw) {
    const text = String(raw || '').trim();
    if (!text) return '<p class="md-empty">该项目没有填写简介。</p>';
    if (/<\/?(p|div|br|h[1-6]|ul|ol|li|img|a|table|strong|em)\b/i.test(text)) return sanitizeHtml(text);
    return markdownToHtml(text);
  }

  function translationKey(project) {
    return 'bmcl.trans.' + project.source + '.' + project.id + '.' + targetLocale();
  }

  function readTranslation(key) {
    try {
      const data = JSON.parse(localStorage.getItem(key) || 'null');
      return data && data.text ? data : null;
    } catch { return null; }
  }

  function writeTranslation(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 忽略容量问题 */ }
  }

  function closeModDetail() {
    state.modDetail = null;
    const view = $('#modDetailView');
    const list = $('#modListView');
    if (view) { view.classList.add('hidden'); view.innerHTML = ''; }
    if (list) list.classList.remove('hidden');
  }

  async function openModDetail(projectId, source, projectType) {
    const cached = findProject(projectId);
    const src = source || (cached && cached.source) || modSource();
    const ptype = projectType || (cached && cached.projectType) || modType();
    const project = Object.assign({
      id: String(projectId), source: src, projectType: ptype, title: String(projectId),
      description: '', iconUrl: '', author: '', downloads: 0, categories: []
    }, cached || {}, { id: String(projectId), source: src, projectType: ptype });
    state.modDetail = {
      project, detail: null, versions: null, translation: null,
      translating: false, error: '', versionError: '', showOriginal: false
    };
    const view = $('#modDetailView');
    const list = $('#modListView');
    if (view) view.classList.remove('hidden');
    if (list) list.classList.add('hidden');
    renderModDetail();
    try {
      const detail = await bmcl.getModDetail(src, projectId);
      if (!state.modDetail) return;
      state.modDetail.detail = detail || null;
      renderModDetail();
      maybeTranslateDetail();
    } catch (err) {
      if (!state.modDetail) return;
      state.modDetail.error = err.message;
      renderModDetail();
    }
    try {
      const gv = $('#modGameVersion') ? $('#modGameVersion').value : '';
      const versions = await bmcl.getModVersions(src, projectId, gv || undefined);
      if (!state.modDetail) return;
      state.modDetail.versions = versions || [];
      renderModDetail();
    } catch (err) {
      if (!state.modDetail) return;
      state.modDetail.versionError = err.message;
      renderModDetail();
    }
  }

  async function maybeTranslateDetail() {
    const st = state.modDetail;
    if (!st || !st.detail) return;
    const raw = String(st.detail.body || st.detail.description || '').trim();
    const locale = targetLocale();
    if (!raw || locale.startsWith('en') || !looksEnglish(raw)) return;
    const key = translationKey(st.project);
    const cached = readTranslation(key);
    if (cached) {
      st.translation = cached;
      renderModDetail();
      return;
    }
    st.translating = true;
    st.translateError = '';
    renderModDetail();
    try {
      const res = await bmcl.aiTranslate({ text: raw.slice(0, 6000), target: locale });
      if (state.modDetail !== st) return;
      st.translation = { text: res.text, truncated: Boolean(res.truncated) };
      writeTranslation(key, st.translation);
    } catch (err) {
      if (state.modDetail !== st) return;
      st.translateError = err.message || '翻译失败';
    } finally {
      if (state.modDetail === st) {
        st.translating = false;
        renderModDetail();
      }
    }
  }

  function mdStat(label, value) {
    return '<div class="md-stat"><b>' + esc(value) + '</b><span>' + esc(label) + '</span></div>';
  }

  function renderDetailVersions(st) {
    if (st.versionError) return '<p class="md-empty">获取版本失败：' + esc(st.versionError) + '</p>';
    if (st.versions === null) return '<p class="md-empty">正在获取可用版本…</p>';
    if (!st.versions.length) return '<p class="md-empty">没有适配当前游戏版本的文件，可在列表上方把游戏版本设为「全部版本」后再试。</p>';
    return st.versions.slice(0, 60).map((v) =>
      '<div class="md-version">' +
        '<div class="v-left">' +
          '<span class="v-id">' + esc(v.versionNumber || v.name) + '</span>' +
          '<span class="v-meta">' + esc((v.gameVersions || []).slice(0, 6).join(', ')) + '</span>' +
          '<span class="v-meta">' + esc((v.loaders || []).map(String).join(', ')) +
            ' · ' + ((v.fileSize || 0) / 1024 / 1024).toFixed(2) + ' MB' +
            (v.datePublished ? ' · ' + esc(String(v.datePublished).slice(0, 10)) : '') + '</span>' +
        '</div>' +
        '<button class="btn btn-sm btn-primary" data-modfile="' + esc(v.fileUrl) + '" data-fn="' + esc(v.fileName) +
          '" data-ptype="' + esc(st.project.projectType || modType()) + '">下载</button>' +
      '</div>'
    ).join('');
  }

  function renderModDetail() {
    const view = $('#modDetailView');
    const st = state.modDetail;
    if (!view || !st) return;
    const p = Object.assign({}, st.project, st.detail || {});
    const meta = modMeta(p.projectType || modType());
    const localeName = TRANSLATE_LANG_NAMES[targetLocale()] || '简体中文';
    const translated = st.translation && !st.showOriginal;
    const bodyText = translated ? st.translation.text : (p.body || p.description || '');
    const gallery = (p.gallery || []).filter((g) => g && g.url).slice(0, 8);
    const stateText = st.translating
      ? '<span class="md-state">正在用 AI 翻译为' + esc(localeName) + '…</span>'
      : st.translation
        ? '<span class="md-state">' + (st.showOriginal ? '当前显示原文' : '已由 AI 翻译为' + esc(localeName)) + '</span>' +
          '<button class="btn btn-sm" data-mdtrans="1">' + (st.showOriginal ? '查看译文' : '查看原文') + '</button>'
        : st.translateError
          ? '<span class="md-state">翻译失败，显示原文</span>'
          : '';

    view.innerHTML = '<div class="mod-detail">' +
      '<div class="md-bar">' +
        '<button class="btn btn-sm" data-mdback="1">← 返回列表</button>' +
        '<span class="hint">' + esc(meta.title) + '详情 · ' + esc(p.source === 'modrinth' ? 'Modrinth' : 'CurseForge') + '</span>' +
      '</div>' +
      '<div class="md-hero">' +
        (p.iconUrl ? '<img class="md-icon" src="' + esc(p.iconUrl) + '" alt="">' : '<div class="md-icon"></div>') +
        '<div class="md-head">' +
          '<div class="md-title">' + esc(p.title || p.id) + '</div>' +
          '<div class="md-sub">' + esc(p.author || '未知作者') + ' · 下载量 ' + fmtDownloads(p.downloads) +
            (p.license ? ' · 协议 ' + esc(p.license) : '') + '</div>' +
          '<div class="md-cats">' + (p.categories || []).slice(0, 8).map((c) => '<span class="mod-cat">' + esc(c) + '</span>').join('') + '</div>' +
          '<div class="md-actions">' +
            '<button class="btn btn-sm btn-primary" data-modinstall="' + esc(p.id) + '" data-src="' + esc(p.source) +
              '" data-ptype="' + esc(p.projectType || modType()) + '">一键安装最新版</button>' +
            (p.webUrl ? '<button class="btn btn-sm" data-mdopen="' + esc(p.webUrl) + '">在网页查看</button>' : '') +
            (p.sourceUrl ? '<button class="btn btn-sm" data-mdopen="' + esc(p.sourceUrl) + '">源码</button>' : '') +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="md-stats">' +
        mdStat('下载量', fmtDownloads(p.downloads)) +
        mdStat('关注', fmtDownloads(p.followers)) +
        mdStat('游戏版本', (p.gameVersions || []).slice(-3).join(' / ') || '—') +
        mdStat('加载器', (p.loaders || []).slice(0, 3).join(' / ') || '—') +
        mdStat('最近更新', String(p.updated || '').slice(0, 10) || '—') +
      '</div>' +
      (st.error ? '<p class="md-empty">详情加载失败：' + esc(st.error) + '</p>' : '') +
      '<div class="md-section"><span>简介</span>' + stateText + '</div>' +
      '<div class="md-body">' + renderProjectBody(bodyText) + '</div>' +
      (st.translation && st.translation.truncated ? '<p class="md-empty">介绍较长，仅翻译了前面一部分。</p>' : '') +
      (gallery.length
        ? '<div class="md-section"><span>截图</span></div><div class="md-gallery">' +
          gallery.map((g) => '<img src="' + esc(g.url) + '" alt="' + esc(g.title || '截图') + '" data-mdopen="' + esc(g.url) + '" loading="lazy">').join('') +
          '</div>'
        : '') +
      '<div class="md-section"><span>可用版本</span>' +
        (st.versions === null ? '<span class="md-state">正在获取…</span>'
          : '<span class="md-state">共 ' + (st.versions || []).length + ' 个</span>') + '</div>' +
      '<div class="md-versions">' + renderDetailVersions(st) + '</div>' +
    '</div>';
  }

  async function quickInstallMod(projectId, source, projectType) {
    const mod = findProject(projectId);
    const src = source || (mod && mod.source) || modSource();
    const ptype = projectType || (mod && mod.projectType) || modType();
    const gv = $('#modGameVersion') ? $('#modGameVersion').value : '';
    try {
      const versions = await bmcl.getModVersions(src, projectId, gv || undefined);
      if (!versions.length) {
        toast('该项目没有适配 ' + (gv || '当前') + ' 版本的文件，试试切换游戏版本', 'error');
        return;
      }
      const release = versions.find((v) => v.releaseType === 1) || versions.find((v) => !v.releaseType) || versions[0];
      await doInstallMod({
        fileUrl: release.fileUrl,
        fileName: release.fileName,
        projectType: ptype,
        source: src
      });
    } catch (err) {
      toast('安装失败：' + err.message, 'error');
    }
  }

  async function doInstallMod(modVersion, btn) {
    if (!modVersion || !modVersion.fileUrl) { toast('该文件没有可用的下载地址', 'error'); return; }
    if (btn) { btn.disabled = true; btn.textContent = '下载中…'; }
    try {
      const r = await bmcl.installMod(modVersion, modVersion.projectType, currentVersionId());
      toast('已安装 ' + modVersion.fileName + '（' + (r.size / 1024 / 1024).toFixed(2) + ' MB）', 'ok');
      await refreshModsList();
    } catch (err) {
      toast('下载失败：' + err.message, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '下载'; }
    }
  }

  async function refreshModsList() {
    const list = $('#installedMods');
    if (!list) return;
    const meta = modMeta(modType());
    const vid = currentVersionId();
    try {
      const mods = await bmcl.listInstalledMods(modType(), vid);
      if (!mods.length) {
        list.innerHTML = '<p class="empty">当前实例（' + esc(vid || '未选择版本') +
          '）的 ' + esc(meta.title) + ' 目录里没有文件。' +
          (state.settings.versionIsolation === 'all'
            ? '已开启版本隔离，请在 versions/' + esc(vid || '<版本>') + '/' + meta.dir + ' 中查看。'
            : '') + '</p>';
        return;
      }
      list.innerHTML = mods.map((m) =>
        '<div class="version-item">' +
          '<div class="v-left"><span class="v-id">' + esc(m.name) + '</span>' +
          '<span class="v-meta">' + (m.size / 1024 / 1024).toFixed(2) + ' MB</span>' +
          '<span class="v-meta">' + esc((m.modifiedAt || '').slice(0, 10)) + '</span></div>' +
        '</div>'
      ).join('');
    } catch {
      list.innerHTML = '<p class="empty">读取列表失败。</p>';
    }
  }


  // ===== 工具 =====
  async function cleanJunk() {
    try {
      const r = await bmcl.cleanJunk();
      toast('已清理 ' + r.removed + ' 个文件，释放 ' + (r.freed / 1024 / 1024).toFixed(2) + ' MB', 'ok');
    } catch (err) { toast('清理失败：' + err.message, 'error'); }
  }

  async function showLaunchCount() {
    try {
      const count = await bmcl.getLaunchCount();
      toast('累计启动游戏 ' + count + ' 次', 'ok');
    } catch { toast('读取启动计数失败', 'error'); }
  }

  async function createShortcut() {
    try {
      const r = await bmcl.createShortcut();
      toast('快捷方式已创建：' + r.path, 'ok');
    } catch (err) { toast('创建快捷方式失败：' + err.message, 'error'); }
  }

  function setCustomProgress(stage, received, total) {
    const wrap = $('#customProgress');
    if (!wrap) return;
    wrap.classList.remove('hidden');
    $('#customProgressStage').textContent = stage || '下载中…';
    const pct = total ? Math.min(100, Math.round((received / total) * 100)) : 0;
    $('#customProgressPct').textContent = total
      ? (received / 1024 / 1024).toFixed(1) + ' / ' + (total / 1024 / 1024).toFixed(1) + ' MB · ' + pct + '%'
      : (received / 1024 / 1024).toFixed(1) + ' MB';
    $('#customProgressBar').style.width = (total ? pct : 0) + '%';
  }

  async function customDownload() {
    const url = $('#customUrl').value.trim();
    const dir = $('#customSaveDir').value.trim();
    const name = $('#customFileName').value.trim() || undefined;
    if (!url) { toast('请输入下载地址', 'error'); return; }
    if (!/^https?:\/\//i.test(url)) { toast('下载地址必须以 http(s):// 开头', 'error'); return; }
    if (!dir) { toast('请先选择保存目录', 'error'); return; }
    const btn = $('#btnCustomDownload');
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = '下载中…';
    setCustomProgress('正在连接…', 0, 0);
    try {
      const r = await bmcl.downloadFile(url, dir, name);
      setCustomProgress('下载完成', r.bytes, r.bytes);
      toast('下载完成：' + (r.bytes / 1024 / 1024).toFixed(2) + ' MB → ' + r.path, 'ok');
    } catch (err) {
      setCustomProgress('下载失败：' + err.message, 0, 0);
      toast('下载失败：' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '开始下载';
    }
  }

  async function pickSaveDir() {
    try {
      const dir = await bmcl.pickDirectory('选择保存目录');
      if (dir) $('#customSaveDir').value = dir;
    } catch (err) { toast('选择目录失败：' + err.message, 'error'); }
  }

  async function downloadSkin() {
    const name = $('#skinPlayer').value.trim();
    if (!name) { toast('请输入玩家名', 'error'); return; }
    try {
      const r = await bmcl.downloadSkin(name);
      toast('皮肤已下载：' + r.path, 'ok');
    } catch (err) { toast('下载皮肤失败：' + err.message, 'error'); }
  }

  async function netTest() {
    $('#netTestResult').innerHTML = '<span class="tip">测试中…</span>';
    try {
      const result = await bmcl.checkNetwork();
      $('#netTestResult').innerHTML = result.allowed
        ? '<span class="tip">网络正常（HTTP ' + result.status + '）</span>'
        : '<span class="cause">网络不可用：' + esc(result.reason || '') + '</span>';
      toast(result.allowed ? '网络测试通过' : '网络测试失败', result.allowed ? 'ok' : 'error');
    } catch (err) {
      $('#netTestResult').innerHTML = '<span class="cause">测试失败：' + esc(err.message) + '</span>';
    }
  }

  async function refreshLobbyInstances() {
    const sel = $('#lobbyInstance');
    sel.innerHTML = '<option value="">（请选择实例）</option>';
    for (const v of state.gameState.versions) {
      const opt = document.createElement('option');
      opt.value = v.id; opt.textContent = v.id;
      sel.appendChild(opt);
    }
    toast('已刷新实例列表（' + state.gameState.versions.length + ' 个）', 'ok');
  }

  // ===== 陶瓦联机 =====
  function memberRoleLabel(member) {
    return member.role === 'host' ? '房主' : '成员';
  }

  function renderLobbyMembers(boxSelector, countSelector, s) {
    const box = $(boxSelector);
    if (!box) return;
    const members = (s && s.members) || [];
    const count = $(countSelector);
    if (count) count.textContent = members.length + ' 人';
    if (!members.length) {
      const message = (s && s.memberError)
        ? '读取成员失败：' + s.memberError
        : (s && s.status === 'preparing' ? '正在连接，稍后显示成员…' : '还没有检测到其他成员');
      box.innerHTML = '<p class="hint">' + esc(message) + '</p>';
      return;
    }
    box.innerHTML = members.map((m) => {
      const meta = [m.ip || '', m.tunnel, m.latency != null ? m.latency + ' ms' : ''].filter(Boolean).join(' · ');
      return '<div class="lm-item' + (m.self ? ' self' : '') + '">' +
        '<span class="lm-badge' + (m.role === 'host' ? '' : ' member') + '">' + memberRoleLabel(m) + '</span>' +
        '<span class="lm-name" title="' + esc(m.name) + '">' + esc(m.name) + (m.self ? '（我）' : '') + '</span>' +
        '<span class="lm-meta">' + esc(meta || '—') + '</span>' +
      '</div>';
    }).join('');
  }

  function renderOnlineStatus(s) {
    state.onlineStatus = s;
    const card = $('#onlineStatusCard');
    if (!card) return;
    const status = (s && s.status) || 'idle';
    const text = $('#onlineStatusText');
    const preparing = status === 'preparing';
    if (status === 'idle') {
      card.classList.add('hidden');
      text.textContent = '';
      return;
    }
    card.classList.remove('hidden');
    text.textContent = preparing
      ? (s.message || '正在准备陶瓦联机…') + (s.progress ? ' ' + s.progress + '%' : '')
      : (s.message || (status === 'running' ? '联机运行中' : '联机异常'));
    $('#onlineCode').value = s.code || '';
    $('#onlineAddress').value = s.address || '';
    $('#btnLobbyJoin').disabled = preparing;
    $('#btnLobbyCreate').disabled = preparing;
    $('#btnOnlineCopy').disabled = !s.code;
    renderLobbyMembers('#onlineMembers', '#onlineMemberCount', s);
  }

  async function joinLobby() {
    if (!requireEasyTier()) return;
    const code = $('#lobbyCode').value.trim();
    if (!code) { toast('请输入大厅编号', 'error'); return; }
    if (!/^[A-Za-z0-9]{5}(-[A-Za-z0-9]{5}){4}$/.test(code)) {
      toast('大厅编号格式不对，应形如 XXXXX-XXXXX-XXXXX-XXXXX-XXXXX', 'error');
      return;
    }
    try {
      const result = await bmcl.onlineJoin(code);
      toast('已加入大厅，连接地址：' + result.address, 'ok');
    } catch (err) {
      toast((err && err.message) || '加入大厅失败', 'error');
    }
  }

  async function createLobby() {
    if (!requireEasyTier()) return;
    const port = Number($('#lobbyPort').value.trim());
    if (!Number.isInteger(port) || port < 100 || port > 65535) {
      toast('请填写游戏内「对局域网开放」给出的端口', 'error');
      return;
    }
    try {
      const result = await bmcl.onlineHost(port);
      toast('大厅已创建：' + result.code, 'ok');
    } catch (err) {
      toast(err.message || '创建大厅失败', 'error');
    }
  }

  // ===== EasyTier 账号（互通大厅 / 陶瓦联机的前置条件）=====
  const etState = { supported: false, loggedIn: false, user: '' };

  function renderEtState() {
    const hint = $('#etState');
    if (!hint) return;
    const card = $('#easyTierCard');
    if (card) card.style.display = etState.supported ? '' : 'none';
    if (!etState.supported) return;
    hint.textContent = etState.loggedIn ? '已登录：' + etState.user : '未登录';
    $('#btnEtLogin').style.display = etState.loggedIn ? 'none' : '';
    $('#btnEtLogout').style.display = etState.loggedIn ? '' : 'none';
    const user = $('#etUser');
    const pass = $('#etPass');
    user.disabled = etState.loggedIn;
    pass.disabled = etState.loggedIn;
    if (etState.loggedIn) {
      user.value = etState.user;
      pass.value = '';
    }
  }

  async function refreshEtState() {
    etState.supported = typeof bmcl.easyTierStatus === 'function';
    if (!etState.supported) {
      etState.loggedIn = false;
      etState.user = '';
      renderEtState();
      return;
    }
    try {
      const s = await bmcl.easyTierStatus();
      etState.loggedIn = Boolean(s && s.loggedIn);
      etState.user = (s && s.user) || '';
    } catch (_) {
      etState.loggedIn = false;
      etState.user = '';
    }
    renderEtState();
  }

  /** 没登录 EasyTier 就不发请求，直接提示并聚焦账号框（账号接口不可用时放行） */
  function requireEasyTier() {
    if (!etState.supported || etState.loggedIn) return true;
    toast('请先登录 EasyTier 账号再加入大厅', 'error');
    const user = $('#etUser');
    if (user) {
      user.scrollIntoView({ block: 'center', behavior: 'smooth' });
      user.focus();
    }
    return false;
  }

  async function loginEasyTier() {
    const user = $('#etUser').value.trim();
    const pass = $('#etPass').value;
    if (!user) { toast('请填写 EasyTier 账号', 'error'); $('#etUser').focus(); return; }
    if (!pass) { toast('请填写 EasyTier 密码', 'error'); $('#etPass').focus(); return; }
    const btn = $('#btnEtLogin');
    btn.disabled = true;
    try {
      if (typeof bmcl.easyTierLogin !== 'function') throw new Error('当前版本暂不支持账号登录，请升级启动器');
      const r = await bmcl.easyTierLogin(user, pass);
      etState.loggedIn = true;
      etState.user = (r && r.user) || user;
      renderEtState();
      toast('EasyTier 已登录：' + etState.user, 'ok');
    } catch (err) {
      toast((err && err.message) || 'EasyTier 登录失败', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  async function logoutEasyTier() {
    if (typeof bmcl.easyTierLogout !== 'function') {
      etState.loggedIn = false;
      etState.user = '';
      renderEtState();
      return;
    }
    try { await bmcl.easyTierLogout(); } catch (_) {}
    etState.loggedIn = false;
    etState.user = '';
    renderEtState();
    toast('已退出 EasyTier 账号');
  }

  // 房号统一成 ABCD-EFGH-IJKL-MNOP：去掉 U/ 前缀、空格与大小写差异
  function normalizeLobbyCode(raw) {
    return String(raw || '').trim().replace(/\s+/g, '').replace(/^U\//i, '').toUpperCase();
  }

  function isLobbyCodeValid(code) {
    return /^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/.test(code);
  }

  // ===== 跨启动器互通大厅 =====
  function renderScaffoldStatus(s) {
    state.scaffoldStatus = s;
    const card = $('#scaffoldStatusCard');
    if (!card) return;
    const status = (s && s.status) || 'idle';
    const text = $('#scaffoldStatusText');
    if (status === 'idle') {
      card.classList.add('hidden');
      text.textContent = '';
      return;
    }
    card.classList.remove('hidden');
    text.textContent = status === 'preparing'
      ? (s.message || '正在准备互通大厅…') + (s.progress ? ' ' + s.progress + '%' : '')
      : (s.message || (status === 'running' ? '互通大厅运行中' : '互通大厅异常'));
    $('#scaffoldCodeOut').value = s.code || '';
    $('#scaffoldAddress').value = s.address || '';
    const busy = status === 'preparing';
    $('#btnScaffoldJoin').disabled = busy;
    $('#btnScaffoldCreate').disabled = busy;
    $('#btnScaffoldCopy').disabled = !s.code;
    renderLobbyMembers('#scaffoldMembers', '#scaffoldMemberCount', s);
    const gameEl = $('#scaffoldGamePlayers');
    if (gameEl) {
      const names = ((s && s.players) || []).map((item) => item && item.name).filter(Boolean);
      gameEl.classList.toggle('hidden', !names.length);
      gameEl.textContent = names.length ? '已进入游戏：' + names.join('、') : '';
    }
  }

  async function joinScaffold() {
    if (!requireEasyTier()) return;
    const code = normalizeLobbyCode($('#scaffoldCode').value);
    if (!code) { toast('请输入房号', 'error'); return; }
    if (!isLobbyCodeValid(code)) { toast('房号格式不对，应形如 U/ABCD-EFGH-IJKL-MNOP', 'error'); return; }
    try {
      const result = await bmcl.onlineScaffoldJoin(code);
      toast('已加入互通大厅，连接地址：' + result.address, 'ok');
    } catch (err) {
      toast((err && err.message) || '加入互通大厅失败', 'error');
    }
  }

  async function createScaffold() {
    if (!requireEasyTier()) return;
    const port = Number($('#scaffoldPort').value.trim());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      toast('请填写游戏内「对局域网开放」或服务端使用的端口', 'error');
      return;
    }
    try {
      const result = await bmcl.onlineScaffoldHost(port);
      toast('互通大厅已创建：' + result.code, 'ok');
    } catch (err) {
      toast(err.message || '创建互通大厅失败', 'error');
    }
  }

  // ===== 服务端下载与一键开服 =====
  async function loadServerVersions() {
    const sel = $('#serverVersion');
    if (!sel) return;
    try {
      const list = await bmcl.serverVersions();
      sel.innerHTML = '';
      for (const item of list) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item.id;
        sel.appendChild(opt);
      }
      if (!list.length) sel.innerHTML = '<option value="">没有可用的服务端版本</option>';
      const preferred = (state.settings && state.settings.versionId) || '';
      if (preferred && list.some((item) => item.id === preferred)) sel.value = preferred;
    } catch (err) {
      sel.innerHTML = '<option value="">获取版本失败</option>';
      toast('获取服务端版本失败：' + (err.message || '网络不可用'), 'error');
    }
  }

  function appendServerLog(entry) {
    const box = $('#serverLog');
    if (!box || !entry || !entry.line) return;
    box.textContent += entry.line + '\n';
    if (box.textContent.length > 200000) box.textContent = box.textContent.slice(-150000);
    box.scrollTop = box.scrollHeight;
  }

  function renderServerStatus(s) {
    const card = $('#serverStatusCard');
    if (!card) return;
    const status = (s && s.status) || 'idle';
    if (status === 'idle') {
      card.classList.add('hidden');
      $('#serverStatusText').textContent = '';
      return;
    }
    card.classList.remove('hidden');
    const labels = {
      preparing: '准备中',
      starting: '启动中',
      running: '运行中',
      stopping: '正在停止',
      stopped: '已停止',
      error: '异常'
    };
    let text = labels[status] || status;
    if (status === 'preparing' && s.progress) text += ' ' + s.progress + '%';
    if (s.message) text += ' · ' + s.message;
    $('#serverStatusText').textContent = text;
    $('#serverAddresses').value = (s.addresses || []).map((item) => item.address).join('   ');
    $('#serverPlayers').value = String(s.players || 0);
    const busy = status === 'preparing' || status === 'starting';
    $('#btnServerStart').disabled = busy;
    $('#btnServerStop').disabled = !(status === 'starting' || status === 'running');
  }

  function renderServerTunnel(t) {
    const code = $('#serverTunnelCode');
    if (!code) return;
    const status = (t && t.status) || 'idle';
    code.value = (t && t.code) || '';
    const hint = $('#serverTunnelHint');
    if (!hint) return;
    if (status === 'running') {
      hint.textContent = '内网穿透已开启，房号发给朋友，在「联机 → 大厅」输入即可加入（PCL CE / HMCL / FCL 通用）';
    } else if (status === 'preparing') {
      hint.textContent = '正在创建内网穿透…首次使用会先下载组网内核';
    } else if (status === 'error') {
      hint.textContent = '内网穿透失败：' + ((t && t.message) || '网络不可用') + '，当前只能局域网联机';
    } else {
      hint.textContent = '开服后自动创建互通大厅，把房号发给朋友，在「联机 → 大厅」输入即可加入（PCL CE / HMCL / FCL 通用）';
    }
  }

  async function startServer() {
    const version = $('#serverVersion').value;
    if (!version) { toast('请先选择要开服的游戏版本', 'error'); return; }
    const port = Number($('#serverPort').value.trim());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      toast('端口必须是 1-65535 之间的整数', 'error');
      return;
    }
    const memory = Number($('#serverMemory').value.trim()) || 2048;
    $('#serverLog').textContent = '';
    renderServerTunnel({ status: 'idle' });
    try {
      const result = await bmcl.serverCreate({
        version,
        port,
        memory,
        onlineMode: $('#serverOnlineMode').value === 'on',
        autoTunnel: $('#serverAutoTunnel').value !== 'off'
      });
      const first = (result.addresses || [])[0];
      toast('服务器已启动' + (first ? '：' + first.address : ''), 'ok');
    } catch (err) {
      toast(err.message || '开服失败', 'error');
    }
  }

  // ===== Oracle Cloud 自动开服 =====
  let ociBusy = false;

  function ociFormValues() {
    return {
      region: $('#ociRegion').value,
      tenancy: $('#ociTenancy').value.trim(),
      user: $('#ociUser').value.trim(),
      fingerprint: $('#ociFingerprint').value.trim()
    };
  }

  async function saveOciForm() {
    const result = await bmcl.ociSaveConfig(ociFormValues());
    state.oci = result;
    return result;
  }

  async function loadOciConfig() {
    const sel = $('#ociRegion');
    if (!sel) return;
    try {
      const cfg = await bmcl.ociGetConfig();
      state.oci = cfg;
      sel.innerHTML = '';
      (cfg.regions || []).forEach((item) => {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item.name + '（' + item.id + '）';
        sel.appendChild(opt);
      });
      const current = cfg.region || 'ap-osaka-1';
      if (!Array.from(sel.options).some((opt) => opt.value === current)) {
        const opt = document.createElement('option');
        opt.value = current;
        opt.textContent = current;
        sel.appendChild(opt);
      }
      sel.value = current;
      $('#ociTenancy').value = cfg.tenancy || '';
      $('#ociUser').value = cfg.user || '';
      $('#ociFingerprint').value = cfg.fingerprint || '';
      $('#ociPublicKey').value = cfg.publicKey || '';
    } catch { /* 首次读取失败时不打扰用户 */ }
  }

  function appendOciLog(entry) {
    const box = $('#ociLog');
    if (!box || !entry || !entry.line) return;
    box.textContent += entry.line + '\n';
    if (box.textContent.length > 120000) box.textContent = box.textContent.slice(-90000);
    box.scrollTop = box.scrollHeight;
  }

  function renderOciStatus(s) {
    const v = s || {};
    const status = v.status || 'idle';
    const labels = {
      idle: '',
      preparing: '准备中',
      network: '配置网络',
      image: '选择镜像',
      instance: '创建实例',
      waiting: '等待实例启动',
      booting: '安装并启动服务端',
      ready: '已开服',
      error: '部署失败',
      cancelled: '已取消'
    };
    ociBusy = ['preparing', 'network', 'image', 'instance', 'waiting', 'booting'].includes(status);
    const text = $('#ociStatusText');
    if (text) {
      if (status === 'idle') {
        text.textContent = '免费云服务器 · 关掉电脑也在线';
      } else {
        let line = labels[status] || status;
        if (ociBusy && v.progress) line += ' ' + v.progress + '%';
        if (v.message) line += ' · ' + v.message;
        text.textContent = line;
      }
    }
    const deployBtn = $('#btnOciDeploy');
    if (deployBtn) deployBtn.disabled = ociBusy;
    const cancelBtn = $('#btnOciCancel');
    if (cancelBtn) cancelBtn.disabled = !ociBusy;
    const box = $('#ociResult');
    if (box) {
      if (v.address) {
        $('#ociAddress').value = v.address;
        box.classList.remove('hidden');
      } else if (status === 'idle' || status === 'cancelled') {
        box.classList.add('hidden');
      }
    }
  }

  async function testOci() {
    const btn = $('#btnOciTest');
    if (btn.disabled) return;
    btn.disabled = true;
    $('#ociLog').textContent = '';
    try {
      await saveOciForm();
      const result = await bmcl.ociTest();
      toast('连接成功：' + result.region, 'ok');
    } catch (err) {
      toast(err.message || '连接 Oracle 失败', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  async function deployOci() {
    if (ociBusy) return;
    const version = $('#serverVersion').value;
    if (!version) { toast('请先选择要开服的游戏版本', 'error'); return; }
    const port = Number($('#serverPort').value.trim());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      toast('端口必须是 1-65535 之间的整数', 'error');
      return;
    }
    const gb = Math.min(10, Math.max(1, Number($('#ociMemory').value.trim()) || 8));
    $('#ociMemory').value = String(gb);
    $('#ociLog').textContent = '';
    try {
      await saveOciForm();
      const result = await bmcl.ociDeploy({
        version,
        port,
        memory: gb * 1024,
        onlineMode: $('#serverOnlineMode').value === 'on'
      });
      if (result && result.address) toast('云服务器已开服：' + result.address, 'ok');
    } catch (err) {
      toast(err.message || '部署失败', 'error');
    }
  }

  // ===== 事件绑定 =====
  function bindEvents() {
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchPage(btn.dataset.page, btn.dataset.sub));
    });
    document.querySelectorAll('[data-goto]').forEach((btn) => {
      btn.addEventListener('click', () => switchPage(btn.dataset.goto));
    });

    document.querySelectorAll('.set-cat').forEach((cat) => {
      cat.addEventListener('click', () => {
        const page = cat.closest('.page');
        switchSub(page.id.replace('page-', ''), cat.dataset.sub);
      });
    });

    // 下载页分类
    const catHandlers = {
      mc: () => showDlPanel('#mcPanel'),
      'mc-install': () => showDlPanel('#mcPanel'),
      mods: () => { showDlPanel('#modPanel'); setModType('mod'); },
      mods2: () => { showDlPanel('#modPanel'); setModType('mod'); },
      modpacks: () => { showDlPanel('#modPanel'); setModType('modpack'); },
      datapacks: () => { showDlPanel('#modPanel'); setModType('datapack'); },
      resourcepacks: () => { showDlPanel('#modPanel'); setModType('resourcepack'); },
      shaders: () => { showDlPanel('#modPanel'); setModType('shader'); },
      worlds: () => { showDlPanel('#mapPanel'); },
      maps: () => { showDlPanel('#mapPanel'); },
      bedrock: () => { showDlPanel('#dlBedrockPanel'); refreshBedrock(); },
      favorites: () => {
        showDlPanel('#modPanel');
        state.viewingFavorites = true;
        setModType('mod');
        renderFavorites();
      },
      fabric: () => {
        showDlPanel('#loaderPanel');
        populateFabricGames();
        const sel = $('#fabricGame');
        if (sel && sel.options.length <= 1) {
          loadRemoteVersions().then(() => {
            populateFabricGames();
            if (!sel.value && sel.options.length > 1) {
              sel.value = sel.options[1].value;
              loadFabricLoaders();
            }
          }).catch(() => {});
        } else if (sel && !sel.value && sel.options.length > 1) {
          sel.value = sel.options[1].value;
          loadFabricLoaders();
        }
      },
      forge: () => { showDlPanel('#packNoticePanel'); showPackNotice('forge'); },
      neoforge: () => { showDlPanel('#packNoticePanel'); showPackNotice('neoforge'); },
      optifine: () => { showDlPanel('#packNoticePanel'); showPackNotice('optifine'); }
    };
    document.querySelectorAll('.dl-cat').forEach((cat) => {
      cat.addEventListener('click', () => {
        cat.parentElement.querySelectorAll('.dl-cat').forEach((c) => c.classList.remove('active'));
        cat.classList.add('active');
        state.viewingFavorites = false;
        const handler = catHandlers[cat.dataset.cat] || catHandlers.mc;
        handler();
      });
    });

    // 版本组折叠
    document.querySelectorAll('.vg-toggle').forEach((tg) => {
      tg.addEventListener('click', () => {
        const group = tg.closest('.version-group');
        const body = group.querySelector('.vg-body');
        const collapsed = body.classList.toggle('collapsed');
        group.classList.toggle('collapsed', collapsed);
      });
    });

    [['winMin', 'winMinimize'], ['winClose', 'winClose']].forEach(([id, fn]) => {
      const el = document.getElementById(id);
      if (el && bmcl && typeof bmcl[fn] === 'function') el.addEventListener('click', () => bmcl[fn]());
    });

    document.querySelectorAll('[data-open]').forEach((el) => {
      el.addEventListener('click', (e) => { e.preventDefault(); bmcl.openExternal(el.dataset.open); });
    });

    // 隐私条款：打开随程序附带的离线副本，失败时由主进程回退到官网页面
    const privacyBtn = $('#btnOpenPrivacy');
    if (privacyBtn) privacyBtn.addEventListener('click', () => bmcl.openPrivacy());

    // 启动页：Java / 基岩版
    const bedrockState = { mode: 'java', installed: false, mods: [] };
    window.__bmclLaunchMode = 'java';

    function escHtml(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
      ));
    }

    function applyLaunchMode() {
      const btn = $('#btnLaunch');
      const t = btn && btn.querySelector('.lb-title');
      if (t) t.textContent = bedrockState.mode === 'bedrock' ? '启动基岩版' : '启动游戏';
      const sub = $('#launchVersionLabel');
      if (sub) {
        sub.textContent = bedrockState.mode === 'bedrock'
          ? (bedrockState.installed ? '已检测到基岩版' : '未安装 · 点此去下载')
          : (currentVersionId() || '未选择版本');
      }
      const ut = $('#btnUtilLaunch');
      const utTitle = ut && ut.querySelector('.lb-title');
      if (utTitle) utTitle.textContent = bedrockState.mode === 'bedrock' ? '启动基岩版' : '启动游戏';
      document.querySelectorAll('.launch-menu button[data-mode]').forEach((b) => {
        b.classList.toggle('on', b.dataset.mode === bedrockState.mode);
      });
    }

    function renderBedrockMods() {
      const listEl = $('#bpMods');
      if (!listEl) return;
      if (!bedrockState.mods.length) {
        listEl.innerHTML = '<p class="bp-empty">还没有导入内容包。支持 .mcaddon（附加包）、.mcpack（资源包 / 行为包）与 .mcworld（世界存档）。</p>';
        return;
      }
      listEl.innerHTML = bedrockState.mods.map((m) =>
        '<div class="bp-item"><span class="bp-kind">' + escHtml(m.label) + '</span>' +
        '<span class="bp-name">' + escHtml(m.name) + '</span>' +
        '<button class="bp-del" data-type="' + escHtml(m.type) + '" data-id="' + escHtml(m.id) + '">删除</button></div>'
      ).join('');
      listEl.querySelectorAll('.bp-del').forEach((btn) => btn.addEventListener('click', async () => {
        try {
          await bmcl.bedrock.removeMod(btn.dataset.type, btn.dataset.id);
          toast('已删除', 'ok');
          await refreshBedrock();
        } catch (err) { toast(err.message, 'error'); }
      }));
    }

    async function refreshBedrock() {
      const stateEl = $('#bpState');
      if (!stateEl) return;
      if (!bmcl || !bmcl.bedrock || typeof bmcl.bedrock.status !== 'function') {
        stateEl.textContent = '当前版本不支持';
        return;
      }
      try {
        const st = await bmcl.bedrock.status();
        bedrockState.installed = Boolean(st && st.installed);
        stateEl.textContent = bedrockState.installed ? '已安装' : '未安装';
        stateEl.classList.toggle('on', bedrockState.installed);
        bedrockState.mods = (await bmcl.bedrock.mods()) || [];
      } catch (err) {
        stateEl.textContent = '检测失败';
        bedrockState.mods = [];
      }
      renderBedrockMods();
      refreshBedrockDownloads();
      applyLaunchMode();
    }

    async function refreshBedrockDownloads() {
      const listEl = $('#bpDlList');
      if (!listEl) return;
      let items = [];
      try {
        if (bmcl && bmcl.bedrock && typeof bmcl.bedrock.downloads === 'function') {
          items = await bmcl.bedrock.downloads();
        }
      } catch (_) { items = []; }
      if (!items || !items.length) {
        listEl.innerHTML = '<p class="bp-empty">暂无收录版本。可以手动添加社区分享的安装包直链，添加后随时可移除。</p>';
        return;
      }
      listEl.innerHTML = items.map((v) =>
        '<div class="bp-item"><span class="bp-kind">' + escHtml(v.version || v.id) + '</span>' +
        '<span class="bp-name">' + escHtml(v.note || '社区分享') + '</span>' +
        '<button class="bp-get" data-url="' + escHtml(v.url) + '">下载</button>' +
        '<button class="bp-del" data-id="' + escHtml(v.id) + '">移除</button></div>'
      ).join('');
      listEl.querySelectorAll('.bp-get').forEach((btn) => btn.addEventListener('click', async () => {
        try { await bmcl.bedrock.openLink(btn.dataset.url); } catch (err) { toast(err.message, 'error'); }
      }));
      listEl.querySelectorAll('.bp-del').forEach((btn) => btn.addEventListener('click', async () => {
        try {
          await bmcl.bedrock.removeDownload(btn.dataset.id);
          toast('已移除该版本', 'ok');
          await refreshBedrockDownloads();
        } catch (err) { toast(err.message, 'error'); }
      }));
    }

    async function loadBedrockLatest() {
      const btn = $('#bpLatestLoad');
      const listEl = $('#bpLatestList');
      if (!btn || !listEl) return;
      if (btn.disabled) return;
      btn.disabled = true;
      btn.textContent = '查询中…';
      listEl.innerHTML = '<p class="bp-empty">正在向微软分发查询当前最新版…</p>';
      try {
        const data = await bmcl.bedrock.latest();
        const files = (data && data.files) || [];
        if (!files.length) throw new Error('没有返回可下载的文件');
        const deps = files.filter((f) => f.role === 'dep');
        const main = files.filter((f) => f.role !== 'dep');
        const ordered = deps.concat(main);
        listEl.innerHTML = '<p class="bp-empty">最新版本 <b>' + escHtml(data.version || '未知') + '</b> · ' + escHtml(data.arch) +
          ' · 链接几小时后失效，失效后重新点「获取最新版」。</p>' +
          ordered.map((f) =>
            '<div class="bp-item"><span class="bp-kind">' + (f.role === 'dep' ? '依赖' : '主程序') + '</span>' +
            '<span class="bp-name">' + escHtml(f.name) + '</span>' +
            '<span class="bp-name">' + escHtml(f.size || '') + '</span>' +
            '<button class="bp-get bp-file-get" data-url="' + escHtml(f.url) + '" data-name="' + escHtml(f.name) + '">下载</button></div>'
          ).join('');
        listEl.querySelectorAll('.bp-file-get').forEach((el) => el.addEventListener('click', async () => {
          if (el.disabled) return;
          el.disabled = true;
          el.textContent = '下载中…';
          try {
            const dir = await bmcl.bedrock.downloadsDir();
            const r = await bmcl.downloadFile(el.dataset.url, dir, el.dataset.name);
            toast('已下载到 ' + r.path, 'ok');
            bmcl.openPath(dir);
          } catch (err) {
            toast('下载失败：' + err.message, 'error');
          } finally {
            el.disabled = false;
            el.textContent = '下载';
          }
        }));
      } catch (err) {
        listEl.innerHTML = '<p class="bp-empty">获取失败：' + escHtml(err.message) + '。可以改用在下方手动添加链接，或点「去 Microsoft Store 安装」。</p>';
      } finally {
        btn.disabled = false;
        btn.textContent = '获取最新版';
      }
    }

    function gotoBedrock() {
      switchPage('download');
      const tab = document.querySelector('.dl-bmcl-tab[data-mcat="bedrock"]');
      if (tab) tab.click();
      else {
        const cat = document.querySelector('.dl-side .dl-cat[data-cat="bedrock"]');
        if (cat) cat.click();
        showDlPanel('#dlBedrockPanel');
      }
      refreshBedrock();
    }

    async function launchBedrock() {
      if (!bmcl || !bmcl.bedrock || typeof bmcl.bedrock.launch !== 'function') {
        toast('当前版本不支持基岩版启动', 'error');
        return;
      }
      try {
        await bmcl.bedrock.launch();
        toast('已唤起 Minecraft 基岩版', 'ok');
      } catch (err) {
        toast(err.message || '启动失败', 'error');
        if (err.code === 'BEDROCK_NOT_INSTALLED') gotoBedrock();
      }
    }
    window.__bmclLaunchBedrock = launchBedrock;

    $('#btnLaunch').addEventListener('click', () => {
      if (bedrockState.mode === 'bedrock') launchBedrock();
      else launchGame();
    });

    [['btnLaunchMode', 'launchModeMenu'], ['btnUtilLaunchMode', 'launchModeMenuPcl']].forEach(([btnId, menuId]) => {
      const btn = $('#' + btnId);
      const menu = $('#' + menuId);
      if (!btn || !menu) return;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = menu.hidden;
        document.querySelectorAll('.launch-menu').forEach((m) => { m.hidden = true; });
        menu.hidden = !willOpen;
        btn.setAttribute('aria-expanded', String(willOpen));
      });
      menu.addEventListener('click', (e) => e.stopPropagation());
      menu.querySelectorAll('button[data-mode]').forEach((item) => {
        item.addEventListener('click', () => {
          menu.hidden = true;
          bedrockState.mode = item.dataset.mode;
          window.__bmclLaunchMode = bedrockState.mode;
          applyLaunchMode();
          if (bedrockState.mode === 'bedrock') {
            refreshBedrock().then(() => {
              if (!bedrockState.installed) {
                toast('未检测到基岩版，已跳到下载页', 'error');
                gotoBedrock();
              } else {
                toast('已切换到基岩版', 'ok');
              }
            });
          } else {
            toast('已切换到 Java 版', 'ok');
          }
        });
      });
    });
    document.addEventListener('click', () => {
      document.querySelectorAll('.launch-menu').forEach((m) => { m.hidden = true; });
    });

    const bpLaunchBtn = $('#bpLaunch');
    if (bpLaunchBtn) bpLaunchBtn.addEventListener('click', launchBedrock);
    const bpStoreBtn = $('#bpStore');
    if (bpStoreBtn) bpStoreBtn.addEventListener('click', () => bmcl.bedrock.openStore());
    const bpOpenDirBtn = $('#bpOpenDir');
    if (bpOpenDirBtn) bpOpenDirBtn.addEventListener('click', () => bmcl.bedrock.openDir());
    const bpImportBtn = $('#bpImport');
    if (bpImportBtn) bpImportBtn.addEventListener('click', async () => {
      try {
        const r = await bmcl.bedrock.importPacks();
        if (r && !r.canceled) {
          toast('已导入 ' + ((r.imported && r.imported.length) || 0) + ' 个内容包', 'ok');
          await refreshBedrock();
        }
      } catch (err) { toast(err.message, 'error'); }
    });
    const bpRefreshBtn = $('#bpRefresh');
    if (bpRefreshBtn) bpRefreshBtn.addEventListener('click', async () => {
      try {
        const r = await bmcl.bedrock.refresh();
        await refreshBedrockDownloads();
        if (r && r.ok) toast('已同步最新清单，共 ' + r.count + ' 个版本', 'ok');
        else toast('同步失败，显示本地缓存（' + ((r && r.count) || 0) + ' 个）', 'error');
      } catch (err) { toast(err.message, 'error'); }
    });
    const bpLatestLoadBtn = $('#bpLatestLoad');
    if (bpLatestLoadBtn) bpLatestLoadBtn.addEventListener('click', loadBedrockLatest);
    const bpLatestDirBtn = $('#bpLatestDir');
    if (bpLatestDirBtn) bpLatestDirBtn.addEventListener('click', async () => {
      try { bmcl.openPath(await bmcl.bedrock.downloadsDir()); } catch (err) { toast(err.message, 'error'); }
    });
    const bpDlAddBtn = $('#bpDlAdd');
    if (bpDlAddBtn) bpDlAddBtn.addEventListener('click', async () => {
      try {
        await bmcl.bedrock.addDownload({
          version: ($('#bpDlVersion') || {}).value,
          url: ($('#bpDlUrl') || {}).value,
          note: '手动添加'
        });
        if ($('#bpDlVersion')) $('#bpDlVersion').value = '';
        if ($('#bpDlUrl')) $('#bpDlUrl').value = '';
        toast('已添加，下载按钮已生效', 'ok');
        await refreshBedrockDownloads();
      } catch (err) { toast(err.message, 'error'); }
    });
    refreshBedrock();
    if (bmcl && bmcl.bedrock && typeof bmcl.bedrock.refresh === 'function') {
      bmcl.bedrock.refresh().then(() => refreshBedrockDownloads()).catch(() => {});
    }
    $('#btnStop').addEventListener('click', stopGame);
    $('#btnInstanceSelect').addEventListener('click', async () => {
      switchPage('download');
      showDlPanel('#instancePanel');
      await refreshInstalled(true);
    });
    ['#btnOpenDir2', '#btnOpenDir3', '#btnOpenDir4'].forEach((sel) => {
      const el = $(sel);
      if (el) el.addEventListener('click', () => bmcl.openGameDir());
    });
    $('#btnClearLog').addEventListener('click', () => { $('#gameLog').textContent = ''; });
    $('#btnClearLog2').addEventListener('click', () => { $('#gameLog2').textContent = ''; });
    $('#btnCloseCrash').addEventListener('click', () => { $('#crashBox').hidden = true; });
    $('#btnNoticeClose').addEventListener('click', () => { $('#noticeCard').classList.add('hidden'); });

    // 历史公告
    const historyBtn = $('#btnNoticeHistory');
    if (historyBtn) historyBtn.addEventListener('click', openNoticeHistory);
    document.querySelectorAll('.ann-history-btn').forEach((btn) => {
      btn.addEventListener('click', openNoticeHistory);
    });
    const historyModal = $('#annHistoryModal');
    if (historyModal) {
      historyModal.addEventListener('click', (e) => {
        if (e.target === historyModal) historyModal.classList.add('hidden');
      });
    }
    if ($('#annHistoryClose')) {
      $('#annHistoryClose').addEventListener('click', () => $('#annHistoryModal').classList.add('hidden'));
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && historyModal && !historyModal.classList.contains('hidden')) {
        historyModal.classList.add('hidden');
      }
    });

    // 下载页
    $('#btnRefreshVersions').addEventListener('click', loadRemoteVersions);
    $('#dlFilter').addEventListener('input', (e) => renderRemote(e.target.value));
    $('#btnRescanVersions').addEventListener('click', async () => {
      await refreshInstalled(true);
      toast('已重新扫描，识别到 ' + state.gameState.versions.length + ' 个版本', 'ok');
    });
    $('#btnPickGameDir').addEventListener('click', pickGameDir);
    $('#btnPickGameDir2').addEventListener('click', pickGameDir);
    $('#btnScanGameDir').addEventListener('click', scanGameDirs);

    // Fabric 安装
    $('#btnFabricGames').addEventListener('click', async () => {
      await loadRemoteVersions();
      populateFabricGames();
    });
    $('#btnFabricLoaders').addEventListener('click', loadFabricLoaders);
    if ($('#fabricGame')) {
      $('#fabricGame').addEventListener('change', () => {
        if ($('#fabricGame').value) loadFabricLoaders();
      });
    }
    $('#btnInstallFabric').addEventListener('click', installFabricFromUi);

    // Forge / NeoForge 安装
    $('#btnPackGames').addEventListener('click', async () => {
      await loadRemoteVersions();
      populatePackGames();
      autoPickPackGame();
    });
    $('#btnPackLoaders').addEventListener('click', loadPackLoaders);
    if ($('#packGame')) {
      $('#packGame').addEventListener('change', () => {
        if ($('#packGame').value) loadPackLoaders();
      });
    }
    $('#btnPackInstall').addEventListener('click', installPack);

    // 版本列表：安装 / 启动 / 设为当前
    document.addEventListener('click', (e) => {
      const vmore = e.target.closest('[data-vmore]');
      if (vmore) { showMoreVersions(vmore.dataset.vmore); return; }
      const install = e.target.closest('[data-install]');
      if (install) { installVersion(install.dataset.install); return; }
      const launch = e.target.closest('[data-launch]');
      if (launch) {
        state.settings.versionId = launch.dataset.launch;
        syncVersionLabel();
        refreshModsList();
        if (!document.body.classList.contains('theme-bmcl')) switchPage('launch');
        launchGame(launch.dataset.launch);
        return;
      }
      const use = e.target.closest('[data-use]');
      if (use) {
        state.settings.versionId = use.dataset.use;
        bmcl.saveSettings({ versionId: use.dataset.use }).then(() => {
          syncVersionLabel();
          renderInstanceList();
          refreshModsList();
          toast('当前实例：' + use.dataset.use, 'ok');
        });
        return;
      }
      const modInstall = e.target.closest('[data-modinstall]');
      if (modInstall) {
        quickInstallMod(modInstall.dataset.modinstall, modInstall.dataset.src, modInstall.dataset.ptype);
        return;
      }
      const fav = e.target.closest('[data-fav]');
      if (fav) { toggleFavorite(findProject(fav.dataset.fav)); return; }
      const unfav = e.target.closest('[data-unfav]');
      if (unfav) {
        state.modFavorites = (state.modFavorites || []).filter((m) => m.id !== unfav.dataset.unfav);
        saveFavorites();
        renderFavorites();
        return;
      }
      const modView = e.target.closest('[data-moddetail]');
      if (modView) {
        openModDetail(modView.dataset.moddetail, modView.dataset.src, modView.dataset.ptype);
        return;
      }
      const mdBack = e.target.closest('[data-mdback]');
      if (mdBack) { closeModDetail(); return; }
      const mdTrans = e.target.closest('[data-mdtrans]');
      if (mdTrans) {
        if (state.modDetail) {
          state.modDetail.showOriginal = !state.modDetail.showOriginal;
          renderModDetail();
        }
        return;
      }
      const mdOpen = e.target.closest('[data-mdopen]');
      if (mdOpen) { bmcl.openExternal(mdOpen.dataset.mdopen); return; }
      const modFile = e.target.closest('[data-modfile]');
      if (modFile) {
        doInstallMod({
          fileUrl: modFile.dataset.modfile,
          fileName: modFile.dataset.fn,
          projectType: modFile.dataset.ptype || modType()
        }, modFile);
        return;
      }
      const quick = e.target.closest('[data-quick]');
      if (quick) {
        const id = quick.dataset.quick;
        bmcl.saveSettings({ ...state.settings, versionId: id }).then(() => {
          state.settings = Object.assign(state.settings, { versionId: id });
          syncVersionLabel();
          launchGame(id);
        }).catch((err) => toast('启动失败：' + err.message, 'error'));
        return;
      }
    });

    // 设置页
    $('#btnSaveSettings').addEventListener('click', saveSettings);
    $('#btnProbeJava').addEventListener('click', probeJava);
    $('#btnCheckNet').addEventListener('click', checkNet);
    $('#btnCheckUpdate').addEventListener('click', () => checkUpdate(false));
    $('#btnCheckUpdateMirror').addEventListener('click', () => checkUpdate(true));
    $('#btnApplyUpdate').addEventListener('click', applyUpdate);
    $('#btnDiagnose').addEventListener('click', diagnoseNow);
    $('#btnRepairScan').addEventListener('click', scanRepair);
    $('#btnRepairRun').addEventListener('click', runRepair);
    // 启动器设置：数据目录与清理
    $('#btnDataOpen').addEventListener('click', () => {
      const dir = $('#dataDir').value;
      if (dir) bmcl.openPath(dir);
    });
    $('#btnDataCopy').addEventListener('click', async () => {
      const dir = $('#dataDir').value;
      if (!dir) return;
      try {
        await navigator.clipboard.writeText(dir);
        toast('数据目录已复制', 'ok');
      } catch (e) {
        toast('复制失败', 'error');
      }
    });
    $('#btnDataRefresh').addEventListener('click', loadLauncherData);
    $('#btnDataOpenLauncher').addEventListener('click', (e) => {
      const dir = e.currentTarget.dataset.dir || '';
      if (dir) bmcl.openPath(dir);
    });
    $('#btnDataClearLogs').addEventListener('click', () => clearLauncherData('logs', '日志'));
    $('#btnDataClearCache').addEventListener('click', () => clearLauncherData('cache', '界面缓存'));
    $('#btnDataClearJava').addEventListener('click', () => clearLauncherData('java', '下载的 Java 运行时'));
    $('#btnDataClearEasyTier').addEventListener('click', () => clearLauncherData('easytier', '联机组件'));
    $('#setSource').addEventListener('change', () => { state.remote = null; });
    document.querySelectorAll('input[name="uiTheme"]').forEach((r) => {
      r.addEventListener('change', async () => {
        state.settings.uiTheme = r.value;
        applyTheme(r.value);
        try {
          state.settings = await bmcl.saveSettings({ ...state.settings, uiTheme: r.value });
        } catch (e) { /* ignore */ }
      });
    });
    if ($('#setLiquidGlass')) {
      $('#setLiquidGlass').addEventListener('change', async (e) => {
        const off = e.target.value === 'off';
        applyGlass(!off);
        try {
          state.settings = await bmcl.saveSettings(Object.assign({}, state.settings, { liquidGlassOff: off }));
        } catch (_) { /* 忽略保存失败 */ }
      });
    }

    // 实例级设置
    if ($('#setInstance')) {
      $('#setInstance').addEventListener('change', async (e) => {
        state.instanceId = e.target.value || '';
        await loadInstanceSettings();
      });
    }
    if ($('#btnResetInstanceSettings')) {
      $('#btnResetInstanceSettings').addEventListener('click', async () => {
        if (!state.instanceId) { toast('当前已经是全局默认设置', 'error'); return; }
        try {
          await bmcl.clearVersionSettings(state.instanceId);
          state.settings = await bmcl.getSettings();
          await loadInstanceSettings();
          toast('已恢复为全局设置', 'ok');
        } catch (err) { toast('恢复失败：' + err.message, 'error'); }
      });
    }
    // 界面语言
    if ($('#setLanguage')) {
      $('#setLanguage').addEventListener('change', async (e) => {
        const value = e.target.value;
        applyLanguage(value);
        try {
          state.settings = await bmcl.saveSettings(Object.assign({}, state.settings, { language: value }));
        } catch (_) { /* 忽略 */ }
        toast('界面语言已切换', 'ok');
      });
    }
    // 节日彩蛋。具体行为见 festival.js
    // 地图下载
    if ($('#btnOpenSavesDir')) {
      $('#btnOpenSavesDir').addEventListener('click', () => bmcl.openModsDir('world', currentVersionId()));
    }

    // 账号
    $('#btnSwitchAccount').addEventListener('click', () => $('#accountPanel').classList.toggle('hidden'));
    $('#btnAccountClose').addEventListener('click', () => $('#accountPanel').classList.add('hidden'));
    $('#btnAddAccount').addEventListener('click', addAccount);
    // 首次使用登录墙（启动器账号）
    $('#lwSubmit').addEventListener('click', loginWallSubmit);
    $('#lwToggle').addEventListener('click', () => setLoginWallMode(lwMode === 'login' ? 'register' : 'login'));
    ['#lwUser', '#lwPass', '#lwEmail'].forEach((sel) => {
      const el = $(sel);
      if (el) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') loginWallSubmit(); });
    });
    $('#btnMsLogin').addEventListener('click', startMsLogin);
    $('#btnMsCancel').addEventListener('click', cancelMsLogin);
    $('#btnMsCopy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText($('#msFlowCode').textContent || '');
        toast('登录代码已复制', 'ok');
      } catch (e) { toast('无法写入剪贴板，请手动复制', 'error'); }
    });
    $('#newAccountName').addEventListener('keydown', (e) => { if (e.key === 'Enter') addAccount(); });
    $('#accountList').addEventListener('click', (e) => {
      const del = e.target.closest('[data-del]');
      if (del) { e.stopPropagation(); removeAccount(del.dataset.del); return; }
      const item = e.target.closest('[data-acc]');
      if (item) setActiveAccount(item.dataset.acc);
    });
    $('#btnEditProfile').addEventListener('click', () => {
      $('#accountPanel').classList.remove('hidden');
      $('#newAccountName').focus();
    });
    $('#btnSkin').addEventListener('click', async () => {
      const account = state.activeAccount;
      if (!account) {
        $('#accountPanel').classList.remove('hidden');
        toast('请先添加离线账号或登录正版账号', 'warn');
        return;
      }
      if (account.type === 'microsoft') {
        switchPage('fx');
        if (window.bmclOpenFxTab) window.bmclOpenFxTab('skin');
        return;
      }
      if (account.type === 'offline') {
        try {
          const result = await bmcl.uploadLocalSkin('classic');
          if (!result) return;
          toast('皮肤已保存到离线账号「' + result.name + '」', 'ok');
          updateAvatar(result.name);
        } catch (err) {
          toast('上传皮肤失败：' + err.message, 'error');
        }
        return;
      }
      // 第三方账号：皮肤与披风由认证服务器管理，直接打开对应网站
      const raw = account.server || account.authServer || account.website || 'https://littleskin.cn';
      let site = raw;
      try { site = new URL(raw).origin; } catch (_) { /* 保留原始地址 */ }
      bmcl.openExternal(site);
    });
    $('#btnUploadSkin').addEventListener('click', uploadSkinFromTool);
    $('#btnResetSkin').addEventListener('click', resetSkinFromTool);

    // 模组
    $('#btnModSearch').addEventListener('click', searchMods);
    $('#modSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') searchMods(); });
    $('#modSource').addEventListener('change', () => { state.modOffset = 0; loadModResults(true); });
    $('#modSort').addEventListener('change', () => loadModResults(true));
    $('#modGameVersion').addEventListener('change', () => loadModResults(true));
    $('#btnModMore').addEventListener('click', () => loadModResults(false));
    $('#btnRefreshMods').addEventListener('click', refreshModsList);
    $('#btnOpenModsDir').addEventListener('click', () => bmcl.openModsDir(modType()));

    // 联机（陶瓦联机）
    $('#btnEtLogin').addEventListener('click', loginEasyTier);
    $('#btnEtLogout').addEventListener('click', logoutEasyTier);
    $('#etPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') loginEasyTier(); });
    refreshEtState();
    $('#btnLobbyClear').addEventListener('click', () => { $('#lobbyCode').value = ''; });
    $('#btnLobbyPaste').addEventListener('click', async () => {
      try {
        if (navigator.clipboard) $('#lobbyCode').value = await navigator.clipboard.readText();
        else toast('无法读取剪贴板，请手动粘贴', 'error');
      } catch { toast('无法读取剪贴板，请手动粘贴', 'error'); }
    });
    $('#btnLobbyJoin').addEventListener('click', joinLobby);
    $('#btnLobbyRefresh').addEventListener('click', refreshLobbyInstances);
    $('#btnLobbyCreate').addEventListener('click', createLobby);
    $('#btnOnlineCopy').addEventListener('click', async () => {
      const code = $('#onlineCode').value.trim();
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        toast('大厅编号已复制', 'ok');
      } catch { toast('复制失败，请手动选择复制', 'error'); }
    });
    $('#btnOnlineStop').addEventListener('click', async () => {
      try { await bmcl.onlineStop(); toast('已断开联机', 'ok'); } catch (err) { toast(err.message, 'error'); }
    });
    $('#btnOnlineMembers').addEventListener('click', async () => {
      const btn = $('#btnOnlineMembers');
      btn.disabled = true;
      try {
        const members = await bmcl.onlineMembers();
        renderOnlineStatus(Object.assign({ status: 'running' }, state.onlineStatus || {}, { members, memberError: '' }));
        toast('成员列表已刷新', 'ok');
      } catch (err) {
        toast('刷新成员失败：' + err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    // 跨启动器互通大厅
    $('#btnScaffoldClear').addEventListener('click', () => { $('#scaffoldCode').value = ''; });
    $('#btnScaffoldPaste').addEventListener('click', async () => {
      try {
        if (navigator.clipboard) $('#scaffoldCode').value = await navigator.clipboard.readText();
        else toast('无法读取剪贴板，请手动粘贴', 'error');
      } catch { toast('无法读取剪贴板，请手动粘贴', 'error'); }
    });
    $('#btnScaffoldJoin').addEventListener('click', joinScaffold);
    $('#btnScaffoldCreate').addEventListener('click', createScaffold);
    $('#btnScaffoldCopy').addEventListener('click', async () => {
      const code = $('#scaffoldCodeOut').value.trim();
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        toast('房号已复制，发给朋友即可', 'ok');
      } catch { toast('复制失败，请手动选择复制', 'error'); }
    });
    $('#btnScaffoldStop').addEventListener('click', async () => {
      try { await bmcl.onlineScaffoldStop(); toast('已断开互通大厅', 'ok'); } catch (err) { toast(err.message, 'error'); }
    });
    $('#btnScaffoldMembers').addEventListener('click', async () => {
      const btn = $('#btnScaffoldMembers');
      btn.disabled = true;
      try {
        const members = await bmcl.onlineScaffoldMembers();
        renderScaffoldStatus(Object.assign({ status: 'running' }, state.scaffoldStatus || {}, { members, memberError: '' }));
        toast('成员列表已刷新', 'ok');
      } catch (err) {
        toast('刷新成员失败：' + err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    // 开服
    $('#btnServerReload').addEventListener('click', loadServerVersions);
    $('#btnServerStart').addEventListener('click', startServer);
    $('#btnServerStop').addEventListener('click', async () => {
      try { await bmcl.serverStop(); toast('正在停止服务器…', 'ok'); } catch (err) { toast(err.message, 'error'); }
    });
    $('#btnServerOpenDir').addEventListener('click', () => {
      bmcl.serverOpenDir().catch((err) => toast(err.message, 'error'));
    });
    $('#btnCopyTunnelCode').addEventListener('click', async () => {
      const code = $('#serverTunnelCode').value.trim();
      if (!code) { toast('还没有房号，开服后会自动生成', 'error'); return; }
      try {
        await navigator.clipboard.writeText(code);
        toast('房号已复制', 'ok');
      } catch {
        toast('复制失败，请手动选中房号', 'error');
      }
    });

    // Oracle Cloud 自动开服
    $('#btnOciGenKey').addEventListener('click', async () => {
      if ($('#ociPublicKey').value.trim() &&
        !window.confirm('重新生成会替换现有密钥，之前添加到 Oracle 的公钥将失效。确定继续吗？')) return;
      try {
        const result = await bmcl.ociGenKey();
        $('#ociPublicKey').value = result.publicKey;
        $('#ociFingerprint').value = result.fingerprint;
        toast('密钥已生成，指纹已自动填入', 'ok');
      } catch (err) {
        toast(err.message || '生成密钥失败', 'error');
      }
    });
    $('#btnOciCopyKey').addEventListener('click', async () => {
      const key = $('#ociPublicKey').value.trim();
      if (!key) { toast('请先点击「生成密钥」', 'error'); return; }
      try {
        await navigator.clipboard.writeText(key);
        toast('公钥已复制', 'ok');
      } catch {
        toast('复制失败，请手动选中复制', 'error');
      }
    });
    $('#btnOciConsole').addEventListener('click', () => {
      bmcl.ociOpenConsole('profile').catch((err) => toast(err.message, 'error'));
    });
    $('#btnOciViewInstance').addEventListener('click', () => {
      bmcl.ociOpenConsole('instance').catch((err) => toast(err.message, 'error'));
    });
    $('#btnOciTest').addEventListener('click', testOci);
    $('#btnOciDeploy').addEventListener('click', deployOci);
    $('#btnOciCancel').addEventListener('click', async () => {
      try {
        await bmcl.ociCancel();
        toast('正在取消部署…', 'ok');
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    $('#btnOciCopyAddress').addEventListener('click', async () => {
      const address = $('#ociAddress').value.trim();
      if (!address) { toast('还没有公网地址', 'error'); return; }
      try {
        await navigator.clipboard.writeText(address);
        toast('公网地址已复制', 'ok');
      } catch {
        toast('复制失败，请手动选中地址', 'error');
      }
    });
    ['#ociRegion', '#ociTenancy', '#ociUser', '#ociFingerprint'].forEach((sel) => {
      const el = $(sel);
      if (el) el.addEventListener('change', () => { saveOciForm().catch(() => {}); });
    });

    // 百宝箱
    $('#btnCleanJunk').addEventListener('click', cleanJunk);
    $('#btnFortune').addEventListener('click', () => {
      const fortunes = ['大吉', '中吉', '小吉', '吉', '末吉', '凶'];
      toast('今日人品：' + fortunes[Math.floor(Math.random() * fortunes.length)], 'ok');
    });
    $('#btnShortcut').addEventListener('click', createShortcut);
    $('#btnLaunchCount').addEventListener('click', showLaunchCount);
    $('#btnPickSaveDir').addEventListener('click', pickSaveDir);
    $('#btnCustomDownload').addEventListener('click', customDownload);
    $('#btnOpenCustomDir').addEventListener('click', () => {
      const dir = $('#customSaveDir').value.trim();
      if (dir) bmcl.openPath(dir); else toast('请先选择保存目录', 'error');
    });
    $('#btnDownloadSkin').addEventListener('click', downloadSkin);
    $('#btnNetTest').addEventListener('click', netTest);

    // BMCL 模式：退出启动器
    const btnQuit = $('#btnQuit');
    if (btnQuit) btnQuit.addEventListener('click', () => { if (bmcl && bmcl.winClose) bmcl.winClose(); });

    // BMCL「更多」页按钮
    if ($('#btnSkinMgr')) $('#btnSkinMgr').addEventListener('click', () => switchPage('tools'));
    if ($('#btnAccount')) $('#btnAccount').addEventListener('click', () => {
      switchPage('launch');
      $('#accountPanel').classList.remove('hidden');
    });
    if ($('#btnSkinUpload')) $('#btnSkinUpload').addEventListener('click', uploadSkinFromTool);
    if ($('#btnCape')) $('#btnCape').addEventListener('click', () => {
      switchPage('tools');
      if (window.bmclOpenFxTab) window.bmclOpenFxTab('skin');
      const box = $('#fxCapeList');
      if (box && box.scrollIntoView) box.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    if ($('#btnProfileEdit')) $('#btnProfileEdit').addEventListener('click', () => {
      toast('玩家名需要在 Minecraft 官网修改，正在打开…', 'info');
      bmcl.openExternal('https://www.minecraft.net/zh-hans/msaprofile/mygames/editprofile').catch(() => {});
    });
    if ($('#btnEditPassword')) $('#btnEditPassword').addEventListener('click', () => {
      toast('密码是登录 Minecraft 官网的微软账号密码，正在打开安全设置…', 'info');
      bmcl.openExternal('https://account.microsoft.com/security').catch(() => {});
    });
    if ($('#btnBackup')) $('#btnBackup').addEventListener('click', () => toast('游戏目录备份功能开发中', 'info'));
    if ($('#btnRestore')) $('#btnRestore').addEventListener('click', () => toast('还原备份功能开发中', 'info'));
  }

  function bindBridgeEvents() {
    bmcl.onLog((entry) => {
      if (entry && entry.level === 'error') appendGameLog('[启动器] ' + entry.message + '\n');
    });
    bmcl.onGameLog((entry) => { if (entry && entry.text) appendGameLog(entry.text); });
    bmcl.onGameState((payload) => {
      const running = Boolean(payload && payload.running);
      setState(running, running ? '游戏运行中' : '未启动');
      if (!running && payload && payload.code === 0) appendGameLog('[游戏已退出]\n');
      if (!running && payload && payload.code != null && payload.code !== 0) appendGameLog('[游戏异常退出，退出码 ' + payload.code + ']\n');
    });
    bmcl.onGameCrash((report) => { openCrashPanel(report); toast('游戏崩溃，已生成诊断', 'error'); });
    bmcl.onGameProgress((p) => {
      if (!p) return;
      showLaunchProgress(p.stage || '启动中…', p.percent);
      if (Number(p.percent) >= 100) hideLaunchProgress(1800);
    });
    bmcl.onInstallProgress((p) => showInstallProgress(p.stage, p.done, p.total));
    bmcl.onUpdateProgress((p) => setUpdateProgress(p));
    bmcl.onDownloadProgress(() => {});
    if (bmcl.onCustomDownload) {
      bmcl.onCustomDownload((p) => {
        if (!p) return;
        setCustomProgress('下载中…', p.received || 0, p.total || 0);
      });
    }
    bmcl.onOnlineStatus((s) => renderOnlineStatus(s));
    bmcl.onlineStatus().then(renderOnlineStatus).catch(() => {});
    bmcl.onOnlineScaffoldStatus((s) => renderScaffoldStatus(s));
    bmcl.onlineScaffoldStatus().then(renderScaffoldStatus).catch(() => {});
    bmcl.onlineScaffoldStatus().then(renderScaffoldStatus).catch(() => {});
    bmcl.onServerStatus((s) => renderServerStatus(s));
    bmcl.onServerLog((entry) => appendServerLog(entry));
    bmcl.onServerTunnel((t) => renderServerTunnel(t));
    bmcl.serverStatus().then(renderServerStatus).catch(() => {});
    bmcl.serverTunnel().then(renderServerTunnel).catch(() => {});
    bmcl.onOciStatus((s) => renderOciStatus(s));
    bmcl.onOciLog((entry) => appendOciLog(entry));
    bmcl.ociStatus().then(renderOciStatus).catch(() => {});
    if (bmcl.onAccountsChanged) bmcl.onAccountsChanged(() => { refreshAccounts(); });
    loadOciConfig();
    loadServerVersions();
  }

  /** 管理员下发公告：展示最新一条未读公告，全部公告可在「历史公告」里回看。 */
  async function loadAnnouncements() {
    const cards = document.querySelectorAll('.ann-card');
    if (!cards.length || !bmcl || !bmcl.getNotices) return;
    let notices = [];
    try {
      const res = await bmcl.getNotices();
      notices = (res && res.notices) || [];
      if (notices.length) {
        try { localStorage.setItem('bmcl.notices.cache', JSON.stringify(notices)); } catch (_) { /* 忽略 */ }
      }
    } catch (_) {
      try { notices = JSON.parse(localStorage.getItem('bmcl.notices.cache') || '[]'); } catch (_) { notices = []; }
    }
    if (!notices.length) return;
    const visible = notices.filter((n) => n && n.id && !localStorage.getItem('bmcl.notice.' + n.id));
    if (!visible.length) return;
    const n = visible[0];
    cards.forEach((card) => {
      card.querySelector('.notice-title').textContent = n.title || '公告';
      const body = card.querySelector('.ann-body');
      body.innerHTML = '';
      String(n.body || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).forEach((line) => {
        const p = document.createElement('p');
        p.textContent = line;
        body.appendChild(p);
      });
      const foot = card.querySelector('.ann-foot');
      foot.textContent = '';
      if (n.date) foot.textContent = '下发时间：' + n.date + ' · 管理员公告';
      if (n.url) {
        const a = document.createElement('a');
        a.href = n.url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = ' 查看详情 →';
        foot.appendChild(a);
      }
      card.querySelector('.notice-close').onclick = () => {
        try { localStorage.setItem('bmcl.notice.' + n.id, '1'); } catch (_) { /* 忽略 */ }
        cards.forEach((c) => c.classList.add('hidden'));
      };
      card.classList.remove('hidden');
    });
  }

  /** 历史公告：优先用本次拉取结果，离线时用上次缓存 */
  function openNoticeHistory() {
    const modal = $('#annHistoryModal');
    const list = $('#annHistoryList');
    if (!modal || !list) return;
    let notices = [];
    try { notices = JSON.parse(localStorage.getItem('bmcl.notices.cache') || '[]'); } catch (_) { notices = []; }
    if (!Array.isArray(notices) || !notices.length) {
      list.innerHTML = '<p class="ann-history-empty">还没有历史公告。</p>';
    } else {
      list.innerHTML = notices.map((n) => {
        const body = esc(n.body || '').replace(/\r?\n/g, '<br>');
        const link = /^https?:\/\//i.test(n.url || '')
          ? '<a href="' + esc(n.url) + '" target="_blank" rel="noopener">查看详情 →</a>'
          : '';
        return '<article class="ann-history-item">' +
          '<h3>' + esc(n.title || '公告') + '</h3>' +
          (n.date ? '<time>' + esc(n.date) + '</time>' : '') +
          '<p>' + body + '</p>' + link + '</article>';
      }).join('');
    }
    modal.classList.remove('hidden');
  }

  async function boot() {
    if (!bmcl) { showBanner('未检测到 Electron 环境：请用 npm start 运行启动器。', 'error'); return; }
    state.info = await bmcl.info();
    state.settings = await bmcl.getSettings();
    ['#sideVersion', '#updVersion', '#updVersion2', '#codeVer'].forEach((sel) => {
      const el = $(sel); if (el) el.textContent = 'v' + state.info.version;
    });
    await refreshAccounts();
    loadFavorites();
    applyLanguage(state.settings.language || 'auto');
    applySettingsToForm(state.settings);
    setState(false, '未启动');
    bindEvents();
    bindBridgeEvents();
    loadAnnouncements();
    await refreshInstalled(true);

    const preflight = await bmcl.preflight();
    state.preflight = preflight;

    if (preflight.selfCheck && !preflight.selfCheck.ok) {
      const bad = preflight.selfCheck.checks.filter((c) => !c.ok).map((c) => c.name).join('、');
      showBanner('启动器自检未通过：' + bad + '（可尝试重新安装启动器，游戏文件不受影响）', 'error');
    }
    if (preflight.crash && preflight.crash.launcherCrashed) {
      openCrashPanel(preflight.crash);
      showBanner('检测到上次启动器异常退出，已自动生成诊断。', 'error');
      $('#crashSettingsResult').innerHTML = '<span class="cause">上次启动器异常退出（' + esc((preflight.crash.startedAt || '').slice(0, 16).replace('T', ' ')) + '）</span>';
    } else if (preflight.crash && preflight.crash.summary) {
      $('#crashSettingsResult').innerHTML = '<span class="tip">' + esc(preflight.crash.summary) + '</span>';
    }
    if (preflight.download && !preflight.download.allowed) {
      showBanner('检测到下载可能被禁止（网络不可用）：版本与更新下载可能失败，可在「设置 → 软件更新 → 备用线路」重试。原因：' + preflight.download.reason, 'error');
      $('#netHint').textContent = '下载可能被禁止';
      if (!preflight.update) $('#updateResult').innerHTML = '<span class="tip">网络检测未通过，可点「备用线路」再试一次。</span>';
    }
    if (preflight.update) {
      state.pendingUpdate = preflight.update;
      if (preflight.update.hasUpdate) {
        showBanner('发现启动器新版本 ' + preflight.update.release.version + '，可在「设置 → 软件更新」中更新。', 'ok');
        $('#btnApplyUpdate').classList.remove('hidden');
        $('#updateResult').innerHTML = '<div><b>发现新版本 ' + esc(preflight.update.release.version) + '</b>（当前 v' + esc(preflight.update.currentVersion) + '）</div>' +
          (preflight.update.release.notes ? '<div class="diag-sub">' + esc(preflight.update.release.notes).slice(0, 1000) + '</div>' : '');
      } else {
        $('#updateResult').innerHTML = '<span class="tip">已是最新版本</span>';
      }
    } else if (preflight.updateError) {
      $('#updateResult').innerHTML = '<span class="cause">更新检查失败：' + esc(preflight.updateError) + '</span>';
    }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
