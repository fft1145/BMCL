'use strict';

/**
 * BMCL 启动器主进程。
 * 所有业务逻辑放在 src/core 下的纯模块，这里只负责窗口、IPC 与进程管理。
 */

const { app, BrowserWindow, ipcMain, shell, dialog, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;
const crypto = require('node:crypto');
const https = require('node:https');
const { spawn, execFile } = require('node:child_process');

const settingsCore = require('./src/core/settings');
const vm = require('./src/core/version-manifest');
const installer = require('./src/core/installer');
const launcherCore = require('./src/core/launcher');
const bedrock = require('./src/core/bedrock');
const updater = require('./src/core/updater');
const crashGuard = require('./src/core/crash-guard');
const javaCore = require('./src/core/java');
const repairCore = require('./src/core/repair');
const tools = require('./src/core/tools');
const accounts = require('./src/core/accounts');
const microsoft = require('./src/core/microsoft');
const terracotta = require('./src/core/terracotta');
const easytier = require('./src/core/easytier');
const scaffolding = require('./src/core/scaffolding');
const serverCore = require('./src/core/server');
const ociCore = require('./src/core/oci');
const javaScan = require('./src/core/java-scan');
const javaDownload = require('./src/core/java-download');
const admin = require('./src/core/admin');
const aiCore = require('./src/core/ai');
const musicCore = require('./src/core/music');
const themesCore = require('./src/core/themes');
const skinStore = require('./src/core/skin-store');
const seasonal = require('./src/core/seasonal');

const APP_NAME = 'BMCL';
const APP_VERSION = require('./package.json').version;
const WEBSITE = 'https://bmcl26.traesite.cn';
// 管理员下发公告：优先读线上 API（数据库），静态文件仅作兜底
const NOTICE_URLS = [
  WEBSITE + '/api/notices',
  'https://raw.githubusercontent.com/fft1145/BMCL/gh-pages/notices.json'
];

// ===== 数据目录：跟随启动器所在目录 =====
// 便携版与自定义目录安装（比如装在 E 盘）时，账号、设置、皮肤、音乐等数据放在启动器旁边的 BMCLData；
// 装在 Program Files 这类不可写目录时自动回退到系统默认目录，避免因权限问题无法启动。
const DEFAULT_USER_DATA = app.getPath('userData');
// 便携版 exe 会解压到临时目录运行，真实所在目录由 electron-builder 写入这个环境变量
const LAUNCHER_DIR = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe'));
const DATA_DIR = (() => {
  if (!app.isPackaged) return DEFAULT_USER_DATA;
  const dir = path.join(LAUNCHER_DIR, 'BMCLData');
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.write-test');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return dir;
  } catch {
    return DEFAULT_USER_DATA;
  }
})();
if (DATA_DIR !== DEFAULT_USER_DATA) app.setPath('userData', DATA_DIR);

// 复制旧数据时跳过 Chromium 缓存，只搬真正有用的东西
const SKIP_MIGRATE = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'ShaderCache', 'blob_storage', 'Crashpad', 'logs', 'update-tmp']);
function copyDataTree(from, to) {
  let count = 0;
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIP_MIGRATE.has(entry.name)) continue;
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true });
      count += copyDataTree(src, dst);
    } else if (entry.isFile()) {
      // 新目录里已有的文件不覆盖，避免旧数据回灌
      if (fs.existsSync(dst)) continue;
      fs.copyFileSync(src, dst);
      count += 1;
    }
  }
  return count;
}

/** 把 C 盘旧目录里的数据搬到启动器旁边，搬完删除旧目录（只在启动画面期间执行一次） */
function migrateOldData() {
  if (DATA_DIR === DEFAULT_USER_DATA) return 0;
  if (!fs.existsSync(DEFAULT_USER_DATA)) return 0;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const count = copyDataTree(DEFAULT_USER_DATA, DATA_DIR);
    fs.rmSync(DEFAULT_USER_DATA, { recursive: true, force: true });
    console.log('[数据迁移] 已迁移 ' + count + ' 个文件到 ' + DATA_DIR);
    return count;
  } catch (err) {
    console.error('[数据迁移] 失败：' + (err && err.message));
    return 0;
  }
}

let win = null;
let splash = null;
let splashStartedAt = 0;
let gameProcess = null;
/** 正在进行中的微软设备码登录：flowId → { deviceCode, clientId, interval, expiresAt } */
const pendingMsFlows = new Map();

function userData() {
  return app.getPath('userData');
}
function settingsFile() {
  return path.join(userData(), 'settings.json');
}
function sessionFile() {
  return path.join(userData(), 'session.json');
}
function wallpaperDir() {
  return path.join(userData(), 'wallpapers');
}
function skinCacheDir() {
  return path.join(userData(), 'skins', 'cache');
}

// ===== 启动器数据目录说明（设置 → 启动器设置）=====
// Chromium 的界面缓存，删掉会自动重建，不影响账号与设置
const CACHE_SUBDIRS = [
  'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'ShaderCache', 'blob_storage', 'Crashpad', 'update-tmp'
];

function launcherDataItems() {
  const dir = userData();
  return [
    { key: 'settings', label: '设置与启动参数', paths: [settingsFile()] },
    { key: 'accounts', label: '账号与微软登录会话', paths: [path.join(dir, 'accounts.json'), sessionFile()] },
    { key: 'storage', label: '音乐收藏与界面本地存储', paths: [path.join(dir, 'Local Storage')] },
    { key: 'skins', label: '皮肤与披风历史', paths: [path.join(dir, 'skins')] },
    { key: 'wallpapers', label: '自定义背景', paths: [wallpaperDir()] },
    { key: 'easytier', label: '联机组件（EasyTier）', paths: [path.join(dir, 'EasyTier')] },
    { key: 'java', label: '下载的 Java 运行时', paths: [path.join(dir, 'java')] },
    { key: 'logs', label: '日志与崩溃记录', paths: [path.join(dir, 'logs')] },
    { key: 'cache', label: '界面缓存', paths: CACHE_SUBDIRS.map((name) => path.join(dir, name)) },
    { key: 'game', label: '启动器内游戏目录', paths: [path.join(dir, 'game')] }
  ];
}

/** 把玩家选择的背景复制进数据目录，避免原文件被移动后失效 */
function importWallpaper(source) {
  const stat = fs.statSync(source);
  const ext = path.extname(source).toLowerCase();
  const isVideo = ['.mp4', '.webm', '.ogv', '.mkv', '.mov'].includes(ext);
  const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif'].includes(ext);
  if (!isVideo && !isImage) throw new Error('只支持常见图片或视频格式');
  if (stat.size > 300 * 1024 * 1024) throw new Error('背景文件不能超过 300 MB');
  const dir = wallpaperDir();
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'wallpaper' + ext);
  // 清掉旧背景，避免堆积
  for (const file of fs.readdirSync(dir)) {
    if (file.startsWith('wallpaper')) {
      try { fs.unlinkSync(path.join(dir, file)); } catch (e) { /* 忽略 */ }
    }
  }
  fs.copyFileSync(source, target);
  return { path: target, type: isVideo ? 'video' : 'image' };
}

function getSettings() {
  const s = settingsCore.load(settingsFile());
  // 玩家可能填的是 versions 目录或单个版本目录，统一归一化到游戏根目录
  if (s.gameDir) s.gameDir = tools.normalizeGameDir(s.gameDir);
  // 已保存的游戏目录若不再可用（被删除/移动/本身为空壳），重新检测
  if (!s.gameDir || !tools.isValidGameDir(s.gameDir)) {
    const found = tools.scanMinecraftDirs({ extra: s.extraGameDirs || [] });
    if (found.length) {
      s.gameDir = found[0].path;
    } else if (!s.gameDir) {
      s.gameDir = path.join(userData(), 'game');
    }
  }
  return s;
}

function dataDirs() {
  const s = getSettings();
  const gameDir = s.gameDir;
  return {
    gameDir,
    versionsDir: path.join(gameDir, 'versions'),
    librariesDir: path.join(gameDir, 'libraries'),
    assetsDir: path.join(gameDir, 'assets'),
    nativesBase: path.join(gameDir, 'natives')
  };
}

/**
 * 当前实例真正存放游戏数据的目录。
 * 开启「隔离所有实例」后是 <游戏目录>/versions/<版本>，
 * 此时 mods / saves / resourcepacks / config / logs 都在版本文件夹里。
 */
function instanceDataDir(versionId) {
  const globalSettings = getSettings();
  const id = versionId || globalSettings.versionId;
  // 版本隔离方式允许按实例覆盖，取该版本实际生效的设置
  const s = settingsCore.forVersion(globalSettings, id);
  return tools.instanceDir(s.gameDir, id, s.versionIsolation);
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function onlineUsername() {
  const account = accounts.getActiveAccount(userData());
  return (account && account.name) || getSettings().playerName || 'BMCL';
}

function machineId() {
  const file = path.join(userData(), 'easytier-id');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved) return saved;
  } catch (err) { /* 首次运行时还没有文件 */ }
  const id = crypto.randomUUID();
  try { fs.writeFileSync(file, id, 'utf8'); } catch (err) { /* 忽略写入失败 */ }
  return id;
}

function log(message, level) {
  send('app:log', { message, level: level || 'info', time: new Date().toISOString() });
}

/* ===== 开服自动内网穿透 =====
 * 服务端启动后自动用 Easytier 建一个互通大厅，把 MC 端口转发出去，
 * 朋友在「联机 → 大厅」里输入房号即可加入（PCL CE / HMCL / FCL 通用）。
 */
let serverTunnel = { status: 'idle', code: '', address: '', message: '' };
let serverTunnelOwned = false;

function sendServerTunnel(patch) {
  serverTunnel = { ...serverTunnel, ...patch };
  send('server:tunnel', serverTunnel);
}

async function startServerTunnel(port) {
  const current = scaffolding.getState();
  if (current.status === 'running' && current.mode === 'host') {
    sendServerTunnel({
      status: 'running',
      code: current.code,
      address: current.address,
      message: '沿用已创建的大厅'
    });
    return;
  }
  sendServerTunnel({ status: 'preparing', code: '', address: '', message: '正在创建内网穿透…' });
  serverTunnelOwned = true;
  try {
    const result = await scaffolding.host(port, onlineUsername());
    sendServerTunnel({
      status: 'running',
      code: result.code,
      address: result.address,
      message: '内网穿透已就绪'
    });
    log('内网穿透已就绪，房号 ' + result.code);
  } catch (err) {
    sendServerTunnel({
      status: 'error',
      code: '',
      address: '',
      message: err.message || '内网穿透失败'
    });
    log('内网穿透失败：' + (err.message || '未知错误'), 'warn');
  }
}

function stopServerTunnel() {
  if (!serverTunnelOwned) return;
  serverTunnelOwned = false;
  scaffolding.stop();
  sendServerTunnel({ status: 'idle', code: '', address: '', message: '' });
}

function extractZip(zipFile, destDir) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(destDir, { recursive: true });
    if (process.platform === 'win32') {
      const cmd =
        "Expand-Archive -LiteralPath '" + String(zipFile).replace(/'/g, "''") +
        "' -DestinationPath '" + String(destDir).replace(/'/g, "''") + "' -Force";
      execFile('powershell.exe', ['-NoProfile', '-Command', cmd], { timeout: 120000 }, (err) => {
        if (err) reject(err); else resolve();
      });
    } else {
      execFile('unzip', ['-o', zipFile, '-d', destDir], { timeout: 120000 }, (err) => {
        if (err) reject(err); else resolve();
      });
    }
  });
}

async function installedVersions() {
  const s = getSettings();
  return gameDirState(s);
}

function gameDirState(s) {
  const versions = tools.listVersionsIn(s.gameDir);
  return {
    gameDir: s.gameDir,
    valid: tools.isValidGameDir(s.gameDir),
    versions,
    candidates: tools.scanMinecraftDirs({ extra: s.extraGameDirs || [] })
  };
}

/**
 * 递归解析 inheritsFrom 版本链，并合并成可直接启动的完整 version json。
 * 返回 { json, levels, clientJar, nativesDir }
 */
function resolveVersionChain(versionsDir, versionId) {
  const levels = [];
  const seen = new Set();
  let id = versionId;
  let merged = null;
  while (id) {
    if (seen.has(id)) throw new Error('版本继承出现循环：' + id);
    seen.add(id);
    const dir = path.join(versionsDir, id);
    const file = path.join(dir, id + '.json');
    if (!fs.existsSync(file)) {
      throw new Error(id === versionId
        ? '版本 ' + id + ' 未安装，请先在「下载」页安装'
        : '缺少父版本 ' + id + '，请先安装它');
    }
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    levels.push({ id, dir, json });
    merged = merged ? launcherCore.mergeVersionJson(json, merged) : json;
    id = typeof json.inheritsFrom === 'string' ? json.inheritsFrom.trim() : '';
  }
  let clientJar = '';
  for (const level of levels) {
    const candidate = path.join(level.dir, level.id + '.jar');
    if (fs.existsSync(candidate)) {
      clientJar = candidate;
      break;
    }
  }
  // 同一运行库只保留一个版本（防止 asm 9.3 与 9.9 同时进 classpath）
  if (merged) merged.libraries = launcherCore.dedupeLibraries(merged.libraries);
  return { json: merged, levels, clientJar };
}

/**
 * 统计已安装版本需要哪些 Java 大版本，哪些已经满足。
 * 返回 { totalVersions, needed: [{ major, versions, runtime }], satisfied: [...] }
 */
async function collectJavaNeeds() {
  const s = getSettings();
  const usable = (s.javaList || []).filter((j) => j && j.ok);
  let ids = [];
  try {
    ids = fs.readdirSync(dirs.versionsDir).filter((id) =>
      fs.existsSync(path.join(dirs.versionsDir, id, id + '.json')));
  } catch (e) { /* 还没有版本目录 */ }

  const groups = new Map();
  for (const id of ids) {
    let major = 8;
    try {
      const chain = resolveVersionChain(dirs.versionsDir, id);
      major = (chain.json && chain.json.javaVersion && chain.json.javaVersion.majorVersion) || 8;
    } catch (e) {
      continue;
    }
    if (!groups.has(major)) groups.set(major, []);
    groups.get(major).push(id);
  }

  let runtimes = [];
  try {
    runtimes = await javaDownload.listRuntimes({ source: s.source });
  } catch (e) {
    runtimes = [];
  }

  const needed = [];
  const satisfied = [];
  for (const [major, versions] of Array.from(groups.entries()).sort((a, b) => a[0] - b[0])) {
    const best = javaScan.pickForMajor(usable, major);
    if (best && best.major >= major) {
      satisfied.push({ major, versions, java: best });
      continue;
    }
    needed.push({ major, versions, runtime: javaDownload.pickRuntimeForMajor(runtimes, major) });
  }
  return { totalVersions: ids.length, needed, satisfied };
}

async function fetchText(url, timeoutMs) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs || 20000) : null;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'fft1145-bmcl-launcher' },
      signal: controller ? controller.signal : undefined
    });
    if (!res.ok) throw new Error('请求失败 HTTP ' + res.status + ' · ' + url);
    return await res.text();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** NeoForge 版本号与 MC 版本对应：1.21.3 → 21.3.x */
function neoForgePrefix(gameVersion) {
  const m = /^1\.(\d+)(?:\.(\d+))?/.exec(String(gameVersion));
  if (!m) return null;
  const minor = m[1];
  if (!m[2]) return null;
  return minor + '.' + m[2] + '.';
}

async function listForgeLoaders(gameVersion, loader) {
  const game = String(gameVersion || '').trim();
  if (!game) throw new Error('请先选择游戏版本');
  if (loader === 'neoforge') {
    const xml = await fetchText('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml');
    const all = [];
    const re = /<version>([^<]+)<\/version>/g;
    let m;
    while ((m = re.exec(xml))) all.push(m[1]);
    const prefix = neoForgePrefix(game);
    if (!prefix) return [];
    return all.filter((v) => v.startsWith(prefix)).reverse().slice(0, 30).map((v) => ({ version: v }));
  }
  const promo = await fetchJson('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json');
  const promos = (promo && promo.promos) || {};
  const list = [];
  if (promos[game + '-recommended']) list.push({ version: promos[game + '-recommended'], tag: 'recommended' });
  if (promos[game + '-latest'] && promos[game + '-latest'] !== promos[game + '-recommended']) {
    list.push({ version: promos[game + '-latest'], tag: 'latest' });
  }
  if (!list.length) throw new Error('Forge 没有为 Minecraft ' + game + ' 提供安装器');
  return list;
}

function runProcess(command, args, options) {
  const timeout = (options && options.timeout) || 15 * 60 * 1000;
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, {
      cwd: options && options.cwd,
      windowsHide: true,
      env: Object.assign({}, process.env)
    });
    let output = '';
    const timer = setTimeout(() => {
      try { proc.kill(); } catch (e) { /* ignore */ }
      reject(new Error('安装器执行超时（' + Math.round(timeout / 60000) + ' 分钟）'));
    }, timeout);
    proc.stdout.on('data', (d) => {
      output += d.toString();
      if (options && options.onOutput) options.onOutput(d.toString());
    });
    proc.stderr.on('data', (d) => {
      output += d.toString();
      if (options && options.onOutput) options.onOutput(d.toString());
    });
    proc.on('error', (err) => { clearTimeout(timer); reject(err); });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(output);
      else reject(new Error('安装器退出码 ' + code + '：' + output.slice(-600)));
    });
  });
}

/** 安装 Forge / NeoForge（下载官方 installer 并执行 --installClient） */
async function installForge(gameVersion, loader, loaderVersion) {
  const s = getSettings();
  const dirs = dataDirs();
  const game = String(gameVersion || '').trim();
  if (!game) throw new Error('请先选择游戏版本');
  const kind = loader === 'neoforge' ? 'neoforge' : 'forge';
  if (!fs.existsSync(path.join(dirs.versionsDir, game, game + '.json'))) {
    log(kind + ' 需要先安装原版 ' + game + '，正在安装…');
    await installVersion(game);
  }
  let version = String(loaderVersion || '').trim();
  if (!version) {
    const list = await listForgeLoaders(game, kind);
    version = list[0].version;
  }
  const javaProbe = await javaCore.probeJava(s.javaPath || 'java');
  if (!javaProbe.ok) throw new Error('没有找到可用的 Java，无法运行安装器：' + javaProbe.message);

  const jarUrl = kind === 'neoforge'
    ? 'https://maven.neoforged.net/releases/net/neoforged/neoforge/' + version + '/neoforge-' + version + '-installer.jar'
    : 'https://maven.minecraftforge.net/net/minecraftforge/forge/' + game + '-' + version + '/forge-' + game + '-' + version + '-installer.jar';
  const tmpJar = path.join(app.getPath('temp'), 'bmcl-' + kind + '-installer-' + version + '.jar');
  send('install:progress', { stage: '下载 ' + kind + ' 安装器', done: 0, total: 0 });
  await tools.downloadFile(jarUrl, tmpJar);

  const before = fs.existsSync(dirs.versionsDir) ? fs.readdirSync(dirs.versionsDir) : [];
  send('install:progress', { stage: '运行 ' + kind + ' 安装器（可能需要几分钟）', done: 0, total: 0 });
  log('运行 ' + kind + ' 安装器：' + version);
  await runProcess(javaProbe.javaPath, ['-jar', tmpJar, '--installClient', dirs.gameDir], {
    cwd: dirs.gameDir,
    onOutput: (text) => send('game:log', { text })
  });
  try { fs.unlinkSync(tmpJar); } catch (e) { /* ignore */ }

  const after = fs.readdirSync(dirs.versionsDir);
  const created = after.filter((id) => !before.includes(id));
  const matched = created.find((id) => new RegExp(kind, 'i').test(id)) ||
    after.find((id) => new RegExp(game + '.*' + kind, 'i').test(id));
  if (!matched) throw new Error(kind + ' 安装器运行完成，但没有找到生成的新版本，请查看日志');
  settingsCore.save(settingsFile(), Object.assign(getSettings(), { versionId: matched }));
  send('install:progress', { stage: '完成', done: 1, total: 1 });
  log(kind + ' ' + version + ' 安装完成：' + matched, 'ok');
  return { versionId: matched, loaderVersion: version };
}

// ===== OptiFine（通过 BMCLAPI 列表 + 官方安装器 --installClient）=====
const OPTIFINE_LIST_URL = 'https://bmclapi2.bangbang93.com/optifine/versionList';
const OPTIFINE_DOWNLOAD_BASE = 'https://bmclapi2.bangbang93.com/optifine';

async function listOptifineLoaders(gameVersion) {
  const game = String(gameVersion || '').trim();
  if (!game) throw new Error('请先选择游戏版本');
  const list = await fetchJson(OPTIFINE_LIST_URL);
  if (!Array.isArray(list)) return [];
  const matched = list.filter((x) => x && x.mcversion === game);
  if (!matched.length) throw new Error('OptiFine 暂不支持 Minecraft ' + game);
  // 优先稳定版（非 preview），再按 patch 倒序
  const stable = matched.filter((x) => !/^preview_/i.test(x.filename || ''));
  const ordered = (stable.length ? stable : matched).slice().sort((a, b) =>
    String(b.patch || '').localeCompare(String(a.patch || ''))
  );
  return ordered.slice(0, 30).map((x) => ({
    version: (x.type || '') + ' ' + (x.patch || ''),
    type: x.type || '',
    patch: x.patch || '',
    filename: x.filename || '',
    forge: x.forge || ''
  }));
}

async function installOptifine(gameVersion, loaderVersion) {
  const s = getSettings();
  const dirs = dataDirs();
  const game = String(gameVersion || '').trim();
  if (!game) throw new Error('请先选择游戏版本');
  if (!fs.existsSync(path.join(dirs.versionsDir, game, game + '.json'))) {
    log('OptiFine 需要先安装原版 ' + game + '，正在安装…');
    await installVersion(game);
  }
  // 解析 loaderVersion："HD_U I5" → type=HD_U, patch=I5
  let type = '';
  let patch = '';
  const lv = String(loaderVersion || '').trim();
  if (lv) {
    const idx = lv.lastIndexOf(' ');
    if (idx > 0) { type = lv.slice(0, idx); patch = lv.slice(idx + 1); }
    else { patch = lv; }
  }
  if (!type || !patch) {
    const list = await listOptifineLoaders(game);
    const first = list[0];
    type = first.type;
    patch = first.patch;
  }
  const javaProbe = await javaCore.probeJava(s.javaPath || 'java');
  if (!javaProbe.ok) throw new Error('没有找到可用的 Java，无法运行安装器：' + javaProbe.message);

  const filename = 'OptiFine_' + game + '_' + type + '_' + patch + '.jar';
  const jarUrl = OPTIFINE_DOWNLOAD_BASE + '/' + encodeURIComponent(game) +
    '/' + encodeURIComponent(type) + '/' + encodeURIComponent(patch);
  const tmpJar = path.join(app.getPath('temp'), 'bmcl-optifine-' + game + '-' + type + '-' + patch + '.jar');
  send('install:progress', { stage: '下载 OptiFine 安装器', done: 0, total: 0 });
  await tools.downloadFile(jarUrl, tmpJar);

  const before = fs.existsSync(dirs.versionsDir) ? fs.readdirSync(dirs.versionsDir) : [];
  send('install:progress', { stage: '运行 OptiFine 安装器（可能需要几分钟）', done: 0, total: 0 });
  log('运行 OptiFine 安装器：' + filename);
  await runProcess(javaProbe.javaPath, ['-jar', tmpJar, '--installClient', dirs.gameDir], {
    cwd: dirs.gameDir,
    onOutput: (text) => send('game:log', { text })
  });
  try { fs.unlinkSync(tmpJar); } catch (e) { /* ignore */ }

  const after = fs.readdirSync(dirs.versionsDir);
  const created = after.filter((id) => !before.includes(id));
  const matched = created.find((id) => /optifine/i.test(id)) ||
    after.find((id) => new RegExp(game + '.*OptiFine', 'i').test(id));
  if (!matched) throw new Error('OptiFine 安装器运行完成，但没有找到生成的新版本，请查看日志');
  settingsCore.save(settingsFile(), Object.assign(getSettings(), { versionId: matched }));
  send('install:progress', { stage: '完成', done: 1, total: 1 });
  log('OptiFine ' + type + ' ' + patch + ' 安装完成：' + matched, 'ok');
  return { versionId: matched, loaderVersion: type + ' ' + patch };
}

async function fetchJson(url, timeoutMs) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs || 20000) : null;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'fft1145-bmcl-launcher' },
      signal: controller ? controller.signal : undefined
    });
    if (!res.ok) throw new Error('请求失败 HTTP ' + res.status + ' · ' + url);
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 安装 Fabric（原版 + Loader 继承），对应 PCL 下载页的「安装包 → Fabric」 */
async function installFabric(gameVersion, loaderVersion) {
  const dirs = dataDirs();
  const game = String(gameVersion || '').trim();
  if (!game) throw new Error('请先选择要安装 Fabric 的游戏版本');
  const baseFile = path.join(dirs.versionsDir, game, game + '.json');
  if (!fs.existsSync(baseFile)) {
    log('Fabric 需要先安装原版 ' + game + '，正在安装…');
    await installVersion(game);
  }
  let loader = String(loaderVersion || '').trim();
  if (!loader) {
    send('install:progress', { stage: '获取 Fabric Loader 版本', done: 0, total: 0 });
    const list = await fetchJson('https://meta.fabricmc.net/v2/versions/loader/' + encodeURIComponent(game));
    if (!Array.isArray(list) || !list.length) throw new Error('Fabric 暂不支持游戏版本 ' + game);
    const stable = list.find((item) => item && item.loader && item.loader.stable);
    loader = ((stable || list[0]).loader || {}).version || '';
  }
  if (!loader) throw new Error('没有找到可用的 Fabric Loader 版本');
  send('install:progress', { stage: '下载 Fabric 配置', done: 0, total: 0 });
  const profile = await fetchJson(
    'https://meta.fabricmc.net/v2/versions/loader/' + encodeURIComponent(game) + '/' + encodeURIComponent(loader) + '/profile/json'
  );
  const id = game + '-Fabric ' + loader;
  profile.id = id;
  profile.inheritsFrom = game;
  const versionDir = path.join(dirs.versionsDir, id);
  await fsp.mkdir(versionDir, { recursive: true });
  await fsp.writeFile(path.join(versionDir, id + '.json'), JSON.stringify(profile, null, 2));

  const plan = installer.buildDownloadPlan(profile, {
    versionsDir: dirs.versionsDir,
    librariesDir: dirs.librariesDir,
    assetsDir: dirs.assetsDir,
    source: getSettings().source,
    versionId: id
  });
  send('install:progress', { stage: '下载 Fabric 运行库', done: 0, total: plan.files.length });
  const result = await installer.runPlan(plan, {
    concurrency: 6,
    retry: 3,
    onProgress: (p) => send('install:progress', { stage: '下载 Fabric 运行库', done: p.done, total: p.total, failed: p.failed })
  });
  if (result.failed > 0) {
    throw new Error('有 ' + result.failed + ' 个 Fabric 运行库下载失败：' + ((result.errors[0] || {}).message || ''));
  }
  settingsCore.save(settingsFile(), Object.assign(getSettings(), { versionId: id }));
  send('install:progress', { stage: '完成', done: 1, total: 1 });
  log('Fabric ' + loader + ' 安装完成（基于 ' + game + '）', 'ok');
  return { versionId: id, loaderVersion: loader, files: plan.files.length };
}

function friendlyInstallError(err) {
  const msg = (err && err.message) ? String(err.message) : String(err);
  if (/fetch failed|ETIMEDOUT|ENOTFOUND|ECONNRESET|ECONNREFUSED|EAI_AGAIN|aborted|网络连接/i.test(msg)) {
    return '网络连接失败（已自动尝试官方源与 BMCLAPI 镜像）。请检查网络或代理后重试：' + msg;
  }
  return msg;
}

async function installVersion(versionId) {
  try {
    return await _installVersion(versionId);
  } catch (err) {
    log('安装失败：' + ((err && err.stack) ? err.stack : err), 'error');
    throw new Error(friendlyInstallError(err));
  }
}

async function _installVersion(versionId) {
  const s = getSettings();
  const dirs = dataDirs();
  send('install:progress', { stage: '获取版本清单', done: 0, total: 0 });
  const manifest = await vm.fetchManifest({ source: s.source });
  const manifestSource = manifest.source;
  const version = vm.findVersion(manifest, versionId);
  if (!version) throw new Error('版本清单中没有 ' + versionId);
  send('install:progress', { stage: '下载版本描述文件', done: 0, total: 0 });
  const fetched = await vm.fetchVersionJson(version, { source: manifestSource });
  const json = fetched.json;
  const activeSource = fetched.source;

  const versionDir = path.join(dirs.versionsDir, versionId);
  await fsp.mkdir(versionDir, { recursive: true });
  await fsp.writeFile(path.join(versionDir, versionId + '.json'), JSON.stringify(json, null, 2));

  const plan = installer.buildDownloadPlan(json, {
    versionsDir: dirs.versionsDir,
    librariesDir: dirs.librariesDir,
    assetsDir: dirs.assetsDir,
    source: activeSource,
    versionId
  });
  send('install:progress', { stage: '下载核心文件', done: 0, total: plan.files.length });
  const result = await installer.runPlan(plan, {
    concurrency: 6,
    onProgress: (p) => send('install:progress', { stage: '下载核心文件', done: p.done, total: p.total, failed: p.failed })
  });
  if (result.failed > 0) {
    throw new Error('有 ' + result.failed + ' 个文件下载失败（已自动尝试官方源与 BMCLAPI 镜像）：' + (result.errors[0] || {}).message);
  }

  for (const native of plan.natives) {
    if (fs.existsSync(native.path)) {
      send('install:progress', { stage: '解压运行库', done: 0, total: plan.natives.length });
      await extractZip(native.path, native.dest);
    }
  }

  if (json.assetIndex) {
    const indexFile = path.join(dirs.assetsDir, 'indexes', json.assetIndex.id + '.json');
    if (fs.existsSync(indexFile)) {
      const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      const assetPlan = installer.buildAssetPlan(index, { assetsDir: dirs.assetsDir, source: activeSource });
      send('install:progress', { stage: '下载游戏资源 (' + assetPlan.files.length + ' 个)', done: 0, total: assetPlan.files.length });
      const assetResult = await installer.runPlan(assetPlan, {
        concurrency: 8,
        retry: 2,
        onProgress: (p) => send('install:progress', { stage: '下载游戏资源', done: p.done, total: p.total, failed: p.failed })
      });
      if (assetResult.failed > 0) log('部分资源文件下载失败，可稍后重试', 'warn');
    }
  }

  send('install:progress', { stage: '完成', done: 1, total: 1 });
  // 安装成功后自动把该版本设为当前实例，避免「装好了却启动不了」
  settingsCore.save(settingsFile(), Object.assign(getSettings(), { versionId }));
  log('版本 ' + versionId + ' 安装完成', 'ok');
  return { versionId, files: plan.files.length };
}

/** 微软账号令牌过期前自动续期；失败则提示重新登录 */
async function ensureMicrosoftAccount(account) {
  const expires = Date.parse(account.expiresAt || '');
  const expired = !account.accessToken || !Number.isFinite(expires) || expires - Date.now() < 5 * 60 * 1000;
  if (!expired) return account;
  try {
    const fresh = await microsoft.refreshAccount(account);
    const saved = accounts.upsertMicrosoftAccount(userData(), fresh);
    log('已刷新微软账号令牌：' + saved.name, 'ok');
    return saved;
  } catch (err) {
    throw new Error('微软账号「' + account.name + '」登录状态已失效，请在账号面板重新登录：' + err.message);
  }
}

async function launchGame(versionId) {
  if (gameProcess) throw new Error('游戏已经在运行中');
  const globalSettings = getSettings();
  const dirs = dataDirs();
  // 没有指定版本时，退回到设置里的版本；再退回到第一个已安装版本
  let id = versionId || globalSettings.versionId;
  if (!id || !fs.existsSync(path.join(dirs.versionsDir, id, id + '.json'))) {
    const first = tools.listVersionsIn(dirs.gameDir)[0];
    id = first ? first.id : '';
  }
  if (!id) throw new Error('没有可启动的游戏版本。请先到「下载」页安装，或在「管理」里指定已有的游戏目录');
  if (id !== globalSettings.versionId) {
    settingsCore.save(settingsFile(), Object.assign(globalSettings, { versionId: id }));
  }
  // 版本级设置（内存 / Java / 玩家名 / 隔离方式）优先于全局设置
  const s = settingsCore.forVersion(getSettings(), id);
  const progress = (stage, percent) => send('game:progress', { versionId: id, stage, percent });
  progress('读取版本信息', 10);
  const versionDir = path.join(dirs.versionsDir, id);
  versionId = id;
  // 版本隔离：游戏数据目录改到 versions/<id>，mods/saves/config 等都跟着走
  const instanceDir = tools.instanceDir(dirs.gameDir, id, s.versionIsolation);
  const chain = resolveVersionChain(dirs.versionsDir, id);
  const json = chain.json;
  if (!json.libraries || !json.libraries.length) throw new Error('版本 ' + id + ' 的 json 不完整，请重新安装');

  progress('检查 Java 环境', 25);
  // 优先用玩家指定的 Java；没指定时，按版本需要的 Java 主版本从扫描结果里自动挑
  const wantedMajor = (json.javaVersion && json.javaVersion.majorVersion) || 8;
  const usable = (s.javaList || []).filter((j) => j && j.ok);
  const majorDir = String((s.javaMajorDirs || {})[wantedMajor] || '');
  const inMajorDir = majorDir
    ? usable.filter((j) => path.normalize(String(j.path)).toLowerCase().startsWith(path.normalize(majorDir).toLowerCase()))
    : [];
  let javaPath = s.javaPath || '';
  // 分版本 Java 目录优先：配了对应大版本的目录且目录里有可用 Java，就用它
  const scoped = inMajorDir.length ? javaScan.pickForMajor(inMajorDir, wantedMajor) : null;
  if (scoped) {
    javaPath = scoped.path;
  } else if (usable.length) {
    const matched = javaPath && usable.find((j) => path.normalize(j.path).toLowerCase() === path.normalize(javaPath).toLowerCase());
    if (!matched) {
      const best = javaScan.pickForMajor(usable, wantedMajor);
      if (best) javaPath = best.path;
    }
  }
  const javaProbe = await javaCore.probeJava(javaPath || 'java');
  if (!javaProbe.ok) {
    throw new Error('没有找到可用的 Java。可到「增强 → Java → 自动补全 Java」一键下载所需的官方运行时，或手动添加 Java 目录（' + javaProbe.message + '）');
  }
  let activeAccount = accounts.getActiveAccount(userData());
  if (activeAccount && activeAccount.type === 'microsoft') {
    activeAccount = await ensureMicrosoftAccount(activeAccount);
  }
  const playerName = (activeAccount && activeAccount.name) || (s.playerName || '').trim() || 'Player';
  const uuid = (activeAccount && activeAccount.uuid) || launcherCore.offlineUuid(playerName);
  const accessToken = activeAccount && activeAccount.type === 'microsoft' ? activeAccount.accessToken : '0';
  const userType = activeAccount && activeAccount.type === 'microsoft' ? 'msa' : 'legacy';
  const ctx = { os: require('./src/core/rules').detectContext().os, features: {} };
  progress('校验游戏文件', 45);
  const libraryPaths = launcherCore.collectLibraryPaths(json, dirs.librariesDir, ctx);
  const clientJar = chain.clientJar || path.join(versionDir, versionId + '.jar');
  let nativesDir = '';
  for (const level of chain.levels) {
    const candidate = path.join(level.dir, 'natives');
    if (fs.existsSync(candidate) && fs.readdirSync(candidate).length) { nativesDir = candidate; break; }
  }
  if (!nativesDir) {
    nativesDir = path.join(versionDir, 'natives');
    fs.mkdirSync(nativesDir, { recursive: true });
  }
  if (!fs.existsSync(clientJar)) {
    throw new Error('找不到 ' + versionId + ' 的核心 jar（' + clientJar + '）。请重新安装该版本。');
  }

  progress('构建启动参数', 70);
  const classpath = launcherCore.buildClasspath(libraryPaths, clientJar);
  const cmd = launcherCore.buildCommand({
    versionJson: json,
    versionId,
    playerName,
    uuid,
    accessToken,
    userType,
    gameDir: instanceDir,
    assetsDir: dirs.assetsDir,
    assetIndexId: json.assetIndex && json.assetIndex.id,
    classpath,
    nativesDir,
    memoryMB: s.memoryMB,
    javaPath: javaProbe.javaPath,
    launcherName: APP_NAME,
    launcherVersion: APP_VERSION
  });

  progress('准备日志与运行目录', 85);
  const logsDir = path.join(instanceDir, 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const logFile = path.join(logsDir, 'latest.log');
  fs.writeFileSync(logFile, '', 'utf8');

  progress('启动 Java 进程', 95);
  log('启动命令：' + cmd.javaPath + ' ' + cmd.args.slice(0, 6).join(' ') + ' …');
  gameProcess = spawn(cmd.javaPath, cmd.args, {
    cwd: instanceDir,
    windowsHide: true,
    env: Object.assign({}, process.env)
  });
  send('game:state', { running: true, versionId });
  progress('游戏已启动', 100);
  const count = tools.incrementLaunchCount(userData());
  log('启动计数：' + count);

  const append = (chunk) => {
    const text = chunk.toString();
    fs.appendFile(logFile, text, () => {});
    send('game:log', { text });
  };
  gameProcess.stdout.on('data', append);
  gameProcess.stderr.on('data', append);

  gameProcess.on('error', (err) => {
    send('game:state', { running: false, versionId });
    send('game:crash', { summary: '无法启动 Java：' + err.message, causes: [] });
    gameProcess = null;
  });

  gameProcess.on('exit', (code) => {
    const proc = gameProcess;
    gameProcess = null;
    send('game:state', { running: false, versionId, code });
    if (code !== 0 && code !== null) {
      const report = crashGuard.diagnoseGameDir(instanceDir, { exitCode: code });
      send('game:crash', report);
      log('游戏异常退出（代码 ' + code + '）：' + report.summary, 'error');
    } else {
      log('游戏已正常退出', 'ok');
    }
  });

  return { pid: gameProcess.pid };
}

function stopGame() {
  if (!gameProcess) return { stopped: false };
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(gameProcess.pid), '/f']);
    } else {
      gameProcess.kill('SIGTERM');
    }
  } catch (e) {
    /* ignore */
  }
  return { stopped: true };
}

async function selfCheck() {
  const checks = [];
  const root = app.getAppPath();
  for (const rel of ['main.js', 'preload.js', 'src/core/launcher.js', 'renderer/index.html']) {
    checks.push({ name: rel, ok: fs.existsSync(path.join(root, rel)) });
  }
  try {
    const probe = path.join(userData(), '.write-test');
    fs.mkdirSync(userData(), { recursive: true });
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    checks.push({ name: '数据目录可写', ok: true });
  } catch (e) {
    checks.push({ name: '数据目录可写', ok: false });
  }
  return { ok: checks.every((c) => c.ok), checks };
}

function repairContext() {
  const s = getSettings();
  return {
    userDataDir: userData(),
    appDir: app.getAppPath(),
    settingsFile: settingsFile(),
    sessionFile: sessionFile(),
    gameDir: s.gameDir,
    appFiles: ['main.js', 'preload.js', 'src/core/launcher.js', 'renderer/index.html']
  };
}

async function preflight() {
  const s = getSettings();
  const out = { settings: s, selfCheck: await selfCheck(), crash: null, download: null, update: null };
  if (s.crashWatch) {
    const previous = crashGuard.detectPreviousCrash(sessionFile());
    if (previous && previous.crashed) {
      out.crash = crashGuard.diagnoseGameDir(instanceDataDir(), {});
      out.crash.launcherCrashed = true;
      out.crash.startedAt = previous.startedAt;
    }
  }
  if (s.checkDownloads) {
    out.download = await updater.checkDownloadAllowed({});
  }
  if (s.autoUpdate) {
    try {
      out.update = await updater.checkForUpdate({ currentVersion: APP_VERSION });
    } catch (e) {
      out.updateError = e.message;
    }
  }
  return out;
}

/** Windows 便携版自替换脚本：等旧进程退出 → 覆盖 exe → 重新启动 */
function windowsUpdateScript(newExe, targetExe) {
  const lines = [
    '@echo off',
    'chcp 65001 >nul',
    'for /l %%i in (1,1,60) do (',
    '  move /y "' + newExe + '" "' + targetExe + '" >nul 2>&1',
    '  if not exist "' + newExe + '" goto done',
    '  timeout /t 1 /nobreak >nul',
    ')',
    ':done',
    'start "" "' + targetExe + '"',
    'del "%~f0"'
  ];
  return lines.join('\r\n');
}

async function applyUpdate(release) {
  if (!release || !release.asset) throw new Error('该版本没有可下载的更新包');
  const asset = release.asset;
  const isExe = /\.exe$/i.test(asset.name || '');
  const isZip = /\.zip$/i.test(asset.name || '');

  // 开发环境：直接覆盖启动器源码文件
  if (!app.isPackaged) {
    if (!isZip) {
      await shell.openExternal(release.htmlUrl);
      return { redirected: true, url: release.htmlUrl };
    }
    const appDir = app.getAppPath();
    const tmpDir = path.join(userData(), 'update-tmp');
    await fsp.rm(tmpDir, { recursive: true, force: true });
    await fsp.mkdir(tmpDir, { recursive: true });
    const zipPath = path.join(tmpDir, 'update.zip');
    log('正在下载更新包…');
    await updater.downloadAsset(asset, zipPath, {
      onProgress: (p) => send('update:progress', p)
    });
    const extractDir = path.join(tmpDir, 'extracted');
    await extractZip(zipPath, extractDir);
    const result = await updater.applyUpdateTree(extractDir, appDir, {
      onProgress: (p) => send('update:progress', Object.assign({ stage: 'apply' }, p))
    });
    log('启动器已更新 ' + result.updated + ' 个文件（未触碰任何游戏文件）', 'ok');
    return { updated: result.updated };
  }

  // 便携版 exe：下载新版 → 退出 → 脚本替换 → 自动重启
  if (isExe && process.platform === 'win32') {
    const target = process.execPath;
    const tmpDir = path.join(userData(), 'update-tmp');
    await fsp.rm(tmpDir, { recursive: true, force: true });
    await fsp.mkdir(tmpDir, { recursive: true });
    const newExe = path.join(tmpDir, asset.name || 'BMCL-update.exe');
    log('正在下载更新包（' + Math.round((Number(asset.size) || 0) / 1048576) + ' MB）…');
    const result = await updater.downloadAsset(asset, newExe, {
      onProgress: (p) => send('update:progress', p)
    });
    // 校验 PE 文件头，防止把 HTML 错误页当成 exe
    const head = Buffer.alloc(2);
    const fd = fs.openSync(newExe, 'r');
    try { fs.readSync(fd, head, 0, 2, 0); } finally { fs.closeSync(fd); }
    if (head.toString('latin1') !== 'MZ') throw new Error('更新包不是有效的 Windows 程序');
    const batPath = path.join(tmpDir, 'apply-update.bat');
    fs.writeFileSync(batPath, windowsUpdateScript(newExe, target), 'utf8');
    log('更新已就绪，正在重启启动器完成替换…', 'ok');
    const child = spawn('cmd.exe', ['/c', batPath], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    setTimeout(() => { try { app.exit(0); } catch (_) { /* 已退出 */ } }, 900);
    return { restarting: true, size: result.size, url: result.url };
  }

  // 其他情况（zip / 非 Windows）：引导到发布页
  await shell.openExternal(release.htmlUrl);
  return { redirected: true, url: release.htmlUrl };
}

/** 启动画面：显示 BMCL 商标与加载进度 */
function createSplash() {
  if (process.argv.includes('--no-splash')) return;
  splashStartedAt = Date.now();
  splash = new BrowserWindow({
    width: 420,
    height: 280,
    frame: false,
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: true,
    backgroundColor: '#0b1424',
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  });
  splash.loadFile(path.join(__dirname, 'renderer', 'splash.html'));
  splash.center();
  splash.on('closed', () => { splash = null; });
}

function closeSplash() {
  if (!splash) return;
  const target = splash;
  splash = null;
  try { target.close(); } catch (e) { /* 忽略 */ }
}

/** 在启动画面上显示一行状态（数据迁移等耗时步骤） */
function setSplashStage(text) {
  if (!splash) return;
  try {
    splash.webContents.executeJavaScript(
      'var el=document.getElementById("stage");if(el)el.textContent=' + JSON.stringify(text) + ';'
    );
  } catch (e) { /* 启动画面可能已关闭 */ }
}

let launchReported = false;

/** 每次启动上报 IP 给管理员后端（清单未配置 adminApi 时只写本地日志） */
function reportLaunchOnce() {
  if (launchReported) return;
  launchReported = true;
  setTimeout(async () => {
    try {
      const adminApi = await admin.loadAdminApi();
      const result = await admin.reportLaunch({
        adminApi,
        version: APP_VERSION,
        userDataDir: userData()
      });
      if (!result.banned) return;
      dialog.showMessageBoxSync({
        type: 'error',
        title: '访问已被禁止',
        message: '你已被管理员禁止使用 BMCL 启动器',
        detail: '原因：' + (result.reason || '未填写原因') + '\n\n如有疑问，请联系管理员。',
        buttons: ['确定'],
        noLink: true
      });
      app.quit();
    } catch (e) {
      log('启动上报失败：' + e.message, 'warn');
    }
  }, 3500);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 960,
    minHeight: 640,
    title: APP_NAME,
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#f3f6fa',
    frame: false,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    // 保证启动画面至少显示 1.1 秒，避免一闪而过
    const wait = Math.max(0, 1100 - (Date.now() - splashStartedAt));
    setTimeout(() => {
      closeSplash();
      if (win && !win.isDestroyed()) win.show();
    }, wait);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => { win = null; });
}

function httpGetJson(url, redirects) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: { 'User-Agent': 'BMCL/' + APP_VERSION, Accept: 'application/json' },
      timeout: 6000
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && (redirects || 0) < 3) {
        res.resume();
        return resolve(httpGetJson(new URL(res.headers.location, url).toString(), (redirects || 0) + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { if (data.length < 256 * 1024) data += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (err) { reject(err); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

/** 拉取管理员下发的公告；离线或全部源失败时返回空列表，不阻塞启动。 */
async function fetchNotices() {
  for (const url of NOTICE_URLS) {
    try {
      const sep = url.includes('?') ? '&' : '?';
      const data = await httpGetJson(url + sep + 't=' + Date.now());
      const list = Array.isArray(data) ? data : (data && Array.isArray(data.notices) ? data.notices : null);
      if (!list) continue;
      return {
        notices: list.filter((n) => n && n.title).map((n) => ({
          id: String(n.id || n.title),
          title: String(n.title),
          body: String(n.content || n.body || ''),
          date: n.createdAt ? new Date(n.createdAt).toLocaleString('zh-CN') : String(n.date || ''),
          level: ['warning', 'danger'].includes(n.level) ? n.level : 'info',
          url: typeof n.url === 'string' ? n.url : ''
        })).slice(0, 20)
      };
    } catch (_) { /* 换下一个源 */ }
  }
  return { notices: [] };
}

function registerIpc() {
  ipcMain.handle('app:info', () => ({
    name: APP_NAME,
    version: APP_VERSION,
    website: WEBSITE,
    packaged: app.isPackaged,
    locale: app.getLocale(),
    systemLocale: app.getSystemLocale ? app.getSystemLocale() : app.getLocale()
  }));
  ipcMain.handle('festival:get', () => seasonal.resolveFestival(getSettings().festivalMode, new Date(), app.getLocale()));
  ipcMain.handle('notices:fetch', () => fetchNotices());
  ipcMain.handle('preflight', () => preflight());
  ipcMain.handle('settings:get', () => getSettings());
  ipcMain.handle('launcher:dataInfo', () => {
    const dir = userData();
    const items = launcherDataItems().map((item) => ({
      key: item.key,
      label: item.label,
      size: item.paths.reduce((sum, target) => sum + tools.pathSize(target), 0)
    }));
    return {
      dir,
      launcherDir: LAUNCHER_DIR,
      portable: DATA_DIR === dir && dir !== DEFAULT_USER_DATA,
      fallbackDir: DEFAULT_USER_DATA,
      items,
      total: items.reduce((sum, item) => sum + item.size, 0)
    };
  });
  ipcMain.handle('launcher:clearData', (e, key) => {
    const map = {
      logs: () => [path.join(userData(), 'logs')],
      cache: () => CACHE_SUBDIRS.map((name) => path.join(userData(), name)),
      java: () => [path.join(userData(), 'java')],
      easytier: () => [path.join(userData(), 'EasyTier')]
    };
    const pick = map[key];
    if (!pick) throw new Error('不支持清理这一项');
    let freed = 0;
    let failed = 0;
    for (const target of pick()) {
      freed += tools.pathSize(target);
      try {
        fs.rmSync(target, { recursive: true, force: true });
      } catch (_) {
        failed += 1;
      }
    }
    log('清理启动器数据：' + key + '，释放 ' + freed + ' 字节');
    return { key, freed, failed };
  });
  ipcMain.handle('settings:save', (e, value) => {
    const current = getSettings();
    // 如果 patch 中没有 launcherAccount，保留当前的，防止意外覆盖
    if (!value || !Object.prototype.hasOwnProperty.call(value, 'launcherAccount')) {
      value = Object.assign({}, value, { launcherAccount: current.launcherAccount });
    }
    const saved = settingsCore.save(settingsFile(), Object.assign(current, value || {}));
    return saved;
  });
  ipcMain.handle('settings:getVersion', (e, versionId) =>
    settingsCore.forVersion(getSettings(), String(versionId || '').trim())
  );
  ipcMain.handle('settings:saveVersion', (e, versionId, patch) => {
    const id = String(versionId || '').trim();
    if (!id) throw new Error('缺少版本 ID');
    const s = getSettings();
    const current = s.versionSettings[id] || {};
    const allowed = {};
    for (const key of settingsCore.VERSION_KEYS) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, key)) allowed[key] = patch[key];
    }
    s.versionSettings[id] = Object.assign({}, current, allowed);
    const saved = settingsCore.save(settingsFile(), s);
    return settingsCore.forVersion(saved, id);
  });
  ipcMain.handle('settings:clearVersion', (e, versionId) => {
    const id = String(versionId || '').trim();
    const s = getSettings();
    delete s.versionSettings[id];
    return settingsCore.save(settingsFile(), s);
  });
  ipcMain.handle('versions:installed', () => installedVersions());
  ipcMain.handle('versions:delete', async (e, id) => {
    const versionId = String(id || '').trim();
    if (!versionId || /[\\/:*?"<>|]/.test(versionId) || versionId.includes('..')) throw new Error('版本名不合法');
    const dir = path.join(dataDirs().versionsDir, versionId);
    if (!fs.existsSync(dir)) throw new Error('版本不存在：' + versionId);
    const result = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['取消', '删除'],
      defaultId: 0,
      cancelId: 0,
      title: '删除版本',
      message: '确定删除版本「' + versionId + '」？',
      detail: '会删除 versions/' + versionId + ' 文件夹，且无法恢复。'
    });
    if (result.response !== 1) return { ok: false, canceled: true };
    await fsp.rm(dir, { recursive: true, force: true });
    log('已删除版本：' + versionId, 'warn');
    return { ok: true, id: versionId };
  });
  ipcMain.handle('saves:list', () => {
    const savesDir = path.join(instanceDataDir(), 'saves');
    if (!fs.existsSync(savesDir)) return [];
    return fs.readdirSync(savesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const dir = path.join(savesDir, d.name);
        let lastPlayed = 0;
        try {
          const level = path.join(dir, 'level.dat');
          if (fs.existsSync(level)) lastPlayed = fs.statSync(level).mtimeMs;
        } catch (err) { /* 忽略单个存档读取错误 */ }
        return { name: d.name, lastPlayed, dir };
      })
      .sort((a, b) => b.lastPlayed - a.lastPlayed);
  });
  ipcMain.handle('versions:rescan', () => gameDirState(getSettings()));
  ipcMain.handle('game:scanDirs', () => tools.scanMinecraftDirs({ extra: getSettings().extraGameDirs || [] }));
  ipcMain.handle('game:setDir', (e, dir) => {
    const value = String(dir || '').trim();
    if (!value) throw new Error('游戏目录不能为空');
    if (!tools.isDirectory(value)) throw new Error('目录不存在：' + value);
    // 允许直接指定 versions 目录或单个版本目录
    const gameDir = tools.normalizeGameDir(value);
    const extra = (getSettings().extraGameDirs || []).slice();
    if (!extra.some((item) => String(item).toLowerCase() === gameDir.toLowerCase())) extra.push(gameDir);
    const saved = settingsCore.save(settingsFile(), Object.assign(getSettings(), {
      gameDir,
      extraGameDirs: extra
    }));
    return gameDirState(saved);
  });
  ipcMain.handle('dialog:pickDir', async (e, title) => {
    const result = await dialog.showOpenDialog(win, {
      title: title || '选择文件夹',
      properties: ['openDirectory']
    });
    return result.canceled ? '' : result.filePaths[0];
  });
  ipcMain.handle('dialog:pickFile', async (e, title) => {
    const result = await dialog.showOpenDialog(win, {
      title: title || '选择文件',
      properties: ['openFile']
    });
    return result.canceled ? '' : result.filePaths[0];
  });
  ipcMain.handle('versions:list', async () => {
    const s = getSettings();
    const manifest = await vm.fetchManifest({ source: s.source });
    return { source: manifest.source, latest: manifest.latest, versions: manifest.versions };
  });
  ipcMain.handle('versions:install', (e, versionId) => installVersion(versionId));
  ipcMain.handle('versions:installFabric', (e, gameVersion, loaderVersion) => installFabric(gameVersion, loaderVersion));
  ipcMain.handle('versions:installForge', (e, gameVersion, loader, loaderVersion) => installForge(gameVersion, loader, loaderVersion));
  ipcMain.handle('versions:installOptifine', (e, gameVersion, loaderVersion) => installOptifine(gameVersion, loaderVersion));
  ipcMain.handle('forge:loaders', (e, gameVersion, loader) => listForgeLoaders(gameVersion, loader));
  ipcMain.handle('optifine:loaders', (e, gameVersion) => listOptifineLoaders(gameVersion));
  ipcMain.handle('fabric:loaders', async (e, gameVersion) => {
    const game = String(gameVersion || '').trim();
    if (!game) return [];
    const list = await fetchJson('https://meta.fabricmc.net/v2/versions/loader/' + encodeURIComponent(game));
    return (Array.isArray(list) ? list : []).slice(0, 30).map((item) => ({
      version: (item.loader || {}).version || '',
      stable: Boolean((item.loader || {}).stable)
    })).filter((item) => item.version);
  });
  ipcMain.handle('game:launch', (e, versionId) => launchGame(versionId));
  ipcMain.handle('bedrock:status', () => bedrock.status());
  ipcMain.handle('bedrock:launch', () => bedrock.launch());
  ipcMain.handle('bedrock:store', () => bedrock.openStore());
  ipcMain.handle('bedrock:openDir', () => bedrock.openModsDir());
  ipcMain.handle('bedrock:mods', () => bedrock.listMods());
  ipcMain.handle('bedrock:import', () => bedrock.pickAndImport());
  ipcMain.handle('bedrock:remove', (e, type, id) => bedrock.removeMod(type, id));
  ipcMain.handle('bedrock:downloads', () => bedrock.listDownloads());
  ipcMain.handle('bedrock:refresh', () => bedrock.refreshRemote());
  ipcMain.handle('bedrock:addDownload', (e, entry) => bedrock.addDownload(entry));
  ipcMain.handle('bedrock:removeDownload', (e, id) => bedrock.removeDownload(id));
  ipcMain.handle('bedrock:openLink', (e, url) => {
    if (typeof url !== 'string' || !/^https:\/\//i.test(url)) throw new Error('链接不合法');
    return shell.openExternal(url);
  });
  ipcMain.handle('bedrock:latest', () => bedrock.fetchLatest());
  ipcMain.handle('bedrock:downloadsDir', () => {
    const dir = path.join(app.getPath('downloads'), 'BMCL-基岩版');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  });
  ipcMain.handle('game:stop', () => stopGame());
  ipcMain.handle('game:openDir', () => {
    shell.openPath(dataDirs().gameDir);
    return dataDirs().gameDir;
  });
  ipcMain.handle('crash:diagnose', () => crashGuard.diagnoseGameDir(instanceDataDir(), {}));
  ipcMain.handle('net:check', () => updater.checkDownloadAllowed({}));
  ipcMain.handle('update:check', (e, opts) => updater.checkForUpdate({
    currentVersion: APP_VERSION,
    preferMirror: Boolean(opts && opts.mirror)
  }));
  ipcMain.handle('update:apply', (e, release) => applyUpdate(updater.normalizeRelease(release)));
  ipcMain.handle('java:probe', (e, javaPath) => javaCore.probeJava(javaPath || getSettings().javaPath || 'java'));
  ipcMain.handle('repair:scan', () => repairCore.scan(repairContext()));
  ipcMain.handle('repair:run', () => {
    const result = repairCore.repair(repairContext());
    log('一键修复完成：修复 ' + result.fixed + ' 项，失败 ' + result.failed + ' 项', result.failed ? 'warn' : 'ok');
    return result;
  });
  ipcMain.handle('shell:open', (e, url) => {
    if (typeof url === 'string' && /^https?:\/\//.test(url)) return shell.openExternal(url);
    return null;
  });
  ipcMain.handle('shell:openPath', (e, target) => {
    if (typeof target === 'string' && target) return shell.openPath(target);
    return null;
  });
  // 打开随程序附带的隐私条款；离线副本缺失时打开官网页面
  ipcMain.handle('shell:openPrivacy', async () => {
    const resources = process.resourcesPath || '';
    const candidates = [
      path.join(__dirname, 'build', 'privacy.html'),
      path.join(resources, 'privacy.html'),
      path.join(resources, 'app.asar', 'build', 'privacy.html')
    ];
    const local = candidates.find((file) => {
      try { return fs.existsSync(file); } catch (e) { return false; }
    });
    if (local) {
      const error = await shell.openPath(local);
      if (!error) return { local: true, path: local };
    }
    await shell.openExternal('https://bmcl26.traesite.cn/privacy.html');
    return { local: false };
  });
  ipcMain.handle('window:minimize', () => { if (win && !win.isDestroyed()) win.minimize(); });
  ipcMain.handle('window:maximize', () => {
    if (!win || win.isDestroyed()) return false;
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
    return win.isMaximized();
  });
  ipcMain.handle('window:close', () => { if (win && !win.isDestroyed()) win.close(); });

  // ===== 账号 =====
  ipcMain.handle('account:list', () => accounts.listAccounts(userData()));
  /** 取当前正版账号；令牌快过期时先自动刷新（与 PCL CE 的做法一致） */
  async function freshMicrosoftAccount() {
    let account = accounts.getActiveAccount(userData());
    if (!account || account.type !== 'microsoft') throw new Error('请先登录微软正版账号');
    const expires = account.expiresAt ? Date.parse(account.expiresAt) : 0;
    if (!expires || expires - Date.now() < 60 * 1000) {
      try {
        const fresh = await microsoft.refreshAccount(account);
        account = accounts.upsertMicrosoftAccount(userData(), fresh);
        log('正版账号令牌已自动刷新', 'info');
      } catch (e) {
        log('自动刷新正版账号失败：' + e.message, 'warn');
      }
    }
    return account;
  }

  /** 遇到 401/403 时强制刷新一次令牌并重试 */
  async function withMsTokenRetry(account, fn) {
    try {
      return await fn(account);
    } catch (err) {
      if (!/HTTP 40[13]|Unauthorized|未授权/i.test(err.message || '')) throw err;
      const fresh = accounts.upsertMicrosoftAccount(userData(), await microsoft.refreshAccount(account));
      log('正版令牌失效，已刷新后重试', 'info');
      return fn(fresh);
    }
  }
  ipcMain.handle('account:active', () => accounts.getActiveAccount(userData()));
  ipcMain.handle('account:add', (e, name) => {
    const acc = accounts.addOfflineAccount(userData(), name);
    if (acc && acc.name) settingsCore.save(settingsFile(), Object.assign(getSettings(), { playerName: acc.name }));
    return acc;
  });
  ipcMain.handle('account:remove', (e, id) => accounts.removeAccount(userData(), id));
  ipcMain.handle('account:setActive', (e, id) => {
    const acc = accounts.setActiveAccount(userData(), id);
    if (acc && acc.name) settingsCore.save(settingsFile(), Object.assign(getSettings(), { playerName: acc.name }));
    return acc;
  });

  // ===== 微软正版登录（设备代码流）=====
  ipcMain.handle('account:msStart', async () => {
    const s = getSettings();
    const device = await microsoft.requestDeviceCode({ clientId: s.msClientId || '' });
    const flowId = crypto.randomUUID();
    pendingMsFlows.set(flowId, {
      deviceCode: device.deviceCode,
      clientId: device.clientId,
      interval: device.interval,
      expiresAt: Date.now() + device.expiresIn * 1000
    });
    log('微软登录：请在浏览器输入代码 ' + device.userCode);
    return {
      flowId,
      userCode: device.userCode,
      verificationUri: device.verificationUri,
      expiresIn: device.expiresIn,
      interval: device.interval,
      message: device.message
    };
  });
  ipcMain.handle('account:msPoll', async (e, flowId) => {
    const flow = pendingMsFlows.get(flowId);
    if (!flow) throw new Error('登录会话已失效，请重新发起微软登录');
    if (Date.now() > flow.expiresAt) {
      pendingMsFlows.delete(flowId);
      throw new Error('设备代码已过期，请重新发起登录');
    }
    const result = await microsoft.pollDeviceCode({ clientId: flow.clientId, deviceCode: flow.deviceCode, interval: flow.interval });
    if (result.pending) {
      if (result.slowDown && result.interval) flow.interval = result.interval;
      return { pending: true, slowDown: Boolean(result.slowDown) };
    }
    pendingMsFlows.delete(flowId);
    const profile = await microsoft.completeLogin(result, { clientId: flow.clientId });
    const account = accounts.upsertMicrosoftAccount(userData(), profile);
    settingsCore.save(settingsFile(), Object.assign(getSettings(), { playerName: account.name }));
    log('微软正版登录成功：' + account.name, 'ok');
    return { pending: false, account };
  });
  ipcMain.handle('account:msCancel', (e, flowId) => {
    pendingMsFlows.delete(flowId);
    return true;
  });
  ipcMain.handle('account:refresh', async (e, accountId) => {
    const account = accounts.getAccountById(userData(), accountId) || accounts.getActiveAccount(userData());
    if (!account || account.type !== 'microsoft') throw new Error('只有微软正版账号需要刷新');
    const fresh = await microsoft.refreshAccount(account);
    return accounts.upsertMicrosoftAccount(userData(), fresh);
  });
  ipcMain.handle('account:skinUpload', async (e, variant) => {
    const account = await freshMicrosoftAccount();
    const picked = await dialog.showOpenDialog(win, {
      title: '选择皮肤 PNG（64×64 或 64×32）',
      filters: [{ name: '皮肤', extensions: ['png'] }],
      properties: ['openFile']
    });
    if (picked.canceled || !picked.filePaths.length) return null;
    const file = picked.filePaths[0];
    await withMsTokenRetry(account, (acc) => microsoft.uploadSkin(acc.accessToken, acc.uuid, file, variant));
    const record = skinStore.add(userData(), file, {
      name: path.basename(file),
      variant,
      source: 'upload',
      account: account.name
    });
    log('皮肤已上传：' + account.name, 'ok');
    return { ok: true, name: account.name, record };
  });
  ipcMain.handle('account:skinReset', async () => {
    const account = await freshMicrosoftAccount();
    await withMsTokenRetry(account, (acc) => microsoft.resetSkin(acc.accessToken));
    return { ok: true };
  });
  /** 离线账号：直接把本地 PNG 存进皮肤库，不访问 Mojang */
  ipcMain.handle('account:skinUploadLocal', async (e, variant) => {
    const picked = await dialog.showOpenDialog(win, {
      title: '选择皮肤 PNG（64×64 或 64×32）',
      filters: [{ name: '皮肤', extensions: ['png'] }],
      properties: ['openFile']
    });
    if (picked.canceled || !picked.filePaths.length) return null;
    const file = picked.filePaths[0];
    let size = null;
    try {
      const buf = fs.readFileSync(file);
      if (buf.length >= 24 && buf.toString('ascii', 1, 4) === 'PNG') {
        size = { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
      }
    } catch (err) {
      throw new Error('无法读取皮肤文件：' + err.message);
    }
    if (!size || size.width !== 64 || (size.height !== 32 && size.height !== 64)) {
      throw new Error('皮肤必须是 64×64 或 64×32 的 PNG 图片');
    }
    const account = accounts.getActiveAccount(userData());
    const record = skinStore.add(userData(), file, {
      name: path.basename(file),
      variant: variant === 'slim' ? 'slim' : 'classic',
      source: 'local',
      account: account ? account.name : ''
    });
    if (account && account.type === 'offline') {
      const data = accounts.loadAccounts(userData());
      const target = data.accounts.find((a) => a.id === account.id);
      if (target) {
        target.skins = [{
          file: record.file,
          variant: variant === 'slim' ? 'slim' : 'classic',
          source: 'local'
        }];
        target.updatedAt = new Date().toISOString();
        accounts.saveAccounts(userData(), data);
      }
    }
    log('本地皮肤已保存：' + (account ? account.name : path.basename(file)), 'ok');
    return { ok: true, name: account ? account.name : '本地皮肤', record };
  });

  // ===== 游戏目录扫描 =====
  // （game:scanDirs / game:setDir / dialog:pick* 已在上面注册）

  // ===== 模组 / 资源包 / 光影（Modrinth + CurseForge）=====
  ipcMain.handle('mods:search', (e, query, options) => {
    const s = getSettings();
    const opts = Object.assign({}, options || {});
    // 不强制按当前版本过滤：前端选「全部版本」时应返回全量结果，
    // 否则推荐数量过少、分页按钮提前消失。
    if (!opts.apiKey) opts.apiKey = s.curseForgeApiKey || '';
    return tools.searchProjects(query, opts);
  });
  ipcMain.handle('mods:versions', (e, source, projectId, gameVersion) => {
    const s = getSettings();
    return tools.projectFiles(source, projectId, gameVersion || s.versionId || '', {
      apiKey: s.curseForgeApiKey || ''
    });
  });
  ipcMain.handle('mods:detail', (e, source, projectId) => {
    const s = getSettings();
    return tools.projectDetail(source, projectId, { apiKey: s.curseForgeApiKey || '' });
  });
  ipcMain.handle('mods:install', (e, modVersion, projectType, versionId) =>
    tools.installMod(modVersion, instanceDataDir(versionId), {
      projectType,
      onProgress: (p) => send('download:progress', p)
    })
  );
  ipcMain.handle('mods:list', (e, type, versionId) => tools.listInstalledMods(instanceDataDir(versionId), type));
  ipcMain.handle('mods:openDir', (e, type, versionId) => {
    const dirName = { resourcepack: 'resourcepacks', shader: 'shaderpacks', datapack: 'datapacks', modpack: 'modpacks', world: 'saves' }[type] || 'mods';
    const dir = path.join(instanceDataDir(versionId), dirName);
    fs.mkdirSync(dir, { recursive: true });
    shell.openPath(dir);
    return dir;
  });

  // ===== 工具 =====
  ipcMain.handle('tools:cleanJunk', async () => tools.cleanJunk(instanceDataDir()));
  ipcMain.handle('tools:launchCount', () => tools.getLaunchCount(userData()));
  ipcMain.handle('tools:createShortcut', async () => {
    const exe = app.isPackaged ? process.execPath : null;
    return tools.createShortcut(app.getAppPath(), exe);
  });

  // ===== 陶瓦联机 =====
  ipcMain.handle('online:join', async (e, code) => {
    scaffolding.stop();
    const room = terracotta.parseRoomCode(code);
    if (!room.ok) throw new Error(room.message);
    return easytier.join(room, onlineUsername());
  });
  ipcMain.handle('online:host', async (e, port) => {
    scaffolding.stop();
    const value = Number(port);
    if (!Number.isInteger(value) || value < 100 || value > 65535) {
      throw new Error('端口必须是 100-65535 之间的整数');
    }
    return easytier.host(value, onlineUsername());
  });
  ipcMain.handle('online:stop', () => {
    easytier.stop();
    return { ok: true };
  });
  ipcMain.handle('online:status', () => easytier.getState());
  ipcMain.handle('online:members', () => easytier.refreshMembers());

  // ===== 跨启动器互通大厅 =====
  ipcMain.handle('online:scaffoldJoin', async (e, code) => {
    easytier.stop();
    return scaffolding.join(code, onlineUsername());
  });
  ipcMain.handle('online:scaffoldHost', async (e, port) => {
    easytier.stop();
    return scaffolding.host(port, onlineUsername());
  });
  ipcMain.handle('online:scaffoldStop', () => {
    scaffolding.stop();
    return { ok: true };
  });
  ipcMain.handle('online:scaffoldStatus', () => scaffolding.getState());
  ipcMain.handle('online:scaffoldMembers', () => scaffolding.refreshMembers());

  // ===== 服务端下载与一键开服 =====
  ipcMain.handle('server:versions', () => serverCore.listVersions());
  ipcMain.handle('server:create', async (e, options) => {
    const opts = options || {};
    const result = await serverCore.create(opts);
    if (opts.autoTunnel !== false) {
      startServerTunnel(result.port);
    }
    return result;
  });
  ipcMain.handle('server:tunnel', () => serverTunnel);
  ipcMain.handle('server:stop', () => {
    serverCore.stop();
    stopServerTunnel();
    return { ok: true };
  });
  ipcMain.handle('server:status', () => serverCore.getState());
  ipcMain.handle('server:openDir', () => {
    const dir = serverCore.openDir();
    fs.mkdirSync(dir, { recursive: true });
    shell.openPath(dir);
    return dir;
  });

  // ===== Oracle Cloud 自动开服 =====
  ipcMain.handle('oci:getConfig', () => ociCore.getConfig());
  ipcMain.handle('oci:saveConfig', (e, patch) => ociCore.saveConfig(patch || {}));
  ipcMain.handle('oci:genKey', () => ociCore.generateKeyPair());
  ipcMain.handle('oci:test', () => ociCore.test());
  ipcMain.handle('oci:deploy', (e, options) => ociCore.deploy(options || {}));
  ipcMain.handle('oci:cancel', () => ociCore.cancel());
  ipcMain.handle('oci:status', () => ociCore.getState());
  ipcMain.handle('oci:openConsole', (e, target) => {
    const s = ociCore.getState();
    const region = s.region || ociCore.getConfig().region;
    const url = target === 'instance'
      ? ociCore.consoleUrl(region, s.instanceId)
      : ociCore.profileUrl();
    shell.openExternal(url);
    return url;
  });

  // ===== 通用下载（自定义文件 / 皮肤）=====
  ipcMain.handle('download:file', async (e, url, destDir, fileName) => {
    let name = String(fileName || '').trim();
    if (!name) {
      try { name = path.basename(new URL(url).pathname); } catch (_) { name = ''; }
    }
    name = (name || 'download.bin').replace(/[\\/:*?"<>|]/g, '_');
    const dest = path.join(destDir || instanceDataDir(), name);
    return tools.downloadFile(url, dest, { onProgress: (p) => send('download:custom', p) });
  });
  ipcMain.handle('download:skin', async (e, playerName) => {
    const dest = path.join(dataDirs().gameDir, 'skins', playerName + '.png');
    return tools.downloadSkin(playerName, dest);
  });

  // ===== 2.3.0 Java 环境目录 =====
  ipcMain.handle('java:list', () => getSettings().javaList || []);
  ipcMain.handle('java:pickDirs', async () => {
    const picked = await dialog.showOpenDialog(win, {
      title: '选择存放 Java 的目录（会自动找出目录下所有 Java）',
      properties: ['openDirectory', 'multiSelections']
    });
    if (picked.canceled || !picked.filePaths.length) return { canceled: true, added: [] };
    return { canceled: false, added: picked.filePaths };
  });
  ipcMain.handle('java:scanDir', async (e, dir) => {
    const target = String(dir || '').trim();
    if (!target) throw new Error('目录不能为空');
    const s = getSettings();
    const found = await javaScan.scanJavaDir(target);
    const merged = javaScan.mergeScans(s.javaList, found);
    const dirs = Array.from(new Set([].concat(s.javaDirs || [], [target])));
    settingsCore.save(settingsFile(), Object.assign(s, { javaDirs: dirs, javaList: merged }));
    log('扫描 Java 目录：' + target + '，找到 ' + found.length + ' 个', 'ok');
    return { found: found.length, list: merged };
  });
  ipcMain.handle('java:rescan', async () => {
    const s = getSettings();
    let merged = [];
    for (const dir of s.javaDirs || []) {
      const found = await javaScan.scanJavaDir(dir);
      merged = javaScan.mergeScans(merged, found);
    }
    settingsCore.save(settingsFile(), Object.assign(s, { javaList: merged }));
    return merged;
  });
  ipcMain.handle('java:removeDir', (e, dir) => {
    const s = getSettings();
    const target = String(dir || '').trim();
    const dirs = (s.javaDirs || []).filter((d) => d !== target);
    const list = (s.javaList || []).filter((j) => !String(j.path).toLowerCase().startsWith(target.toLowerCase()));
    settingsCore.save(settingsFile(), Object.assign(s, { javaDirs: dirs, javaList: list }));
    return { javaDirs: dirs, javaList: list };
  });
  ipcMain.handle('java:setDefault', (e, javaPath) => {
    const s = getSettings();
    return settingsCore.save(settingsFile(), Object.assign(s, { javaPath: String(javaPath || '') }));
  });
  // 分大版本 Java 目录：Java 8 / 17 / 21 / 25 各记一个目录
  ipcMain.handle('java:majorDirs', () => getSettings().javaMajorDirs || {});
  ipcMain.handle('java:setMajorDir', async (e, major, dir) => {
    const majorNum = Number(major) || 0;
    if (!settingsCore.JAVA_MAJORS.includes(majorNum)) throw new Error('不支持的 Java 大版本：' + major);
    const target = String(dir || '').trim();
    if (!target) throw new Error('目录不能为空');
    const s = getSettings();
    const found = await javaScan.scanJavaDir(target);
    const merged = javaScan.mergeScans(s.javaList, found);
    const dirs = Array.from(new Set([].concat(s.javaDirs || [], [target])));
    const majorDirs = Object.assign({}, s.javaMajorDirs, { [majorNum]: target });
    const matched = javaScan.pickForMajor(found, majorNum);
    const patch = { javaDirs: dirs, javaList: merged, javaMajorDirs: majorDirs };
    if (matched && !s.javaPath) patch.javaPath = matched.path;
    settingsCore.save(settingsFile(), Object.assign(s, patch));
    log('Java ' + majorNum + ' 目录：' + target + '，找到 ' + found.length + ' 个 Java', 'ok');
    return {
      javaMajorDirs: majorDirs,
      javaDirs: dirs,
      javaList: merged,
      javaPath: patch.javaPath || s.javaPath,
      found: found.length,
      java: matched || null
    };
  });
  ipcMain.handle('java:clearMajorDir', (e, major) => {
    const majorNum = Number(major) || 0;
    const s = getSettings();
    const majorDirs = Object.assign({}, s.javaMajorDirs, { [majorNum]: '' });
    const saved = settingsCore.save(settingsFile(), Object.assign(s, { javaMajorDirs: majorDirs }));
    return { javaMajorDirs: saved.javaMajorDirs };
  });
  // 可下载的 Java 运行时（照搬 PCL CE 的 java-runtime 清单）
  ipcMain.handle('java:runtimes', async () => javaDownload.listRuntimes({ source: getSettings().source }));
  ipcMain.handle('java:defaultDir', () => path.join(userData(), 'java'));
  ipcMain.handle('java:download', async (e, payload) => {
    const p = payload || {};
    const s = getSettings();
    const dir = String(p.dir || '').trim();
    if (!dir) throw new Error('请先选择 Java 下载目录');
    fs.mkdirSync(dir, { recursive: true });

    // 目录中之前下载过 Java：直接复用，不再重复下载
    const before = await javaScan.scanJavaDir(dir);
    const wantMajor = Number(p.major) || 0;
    const usable = before.filter((j) => j.ok);
    const existing = (wantMajor && usable.find((j) => j.major === wantMajor)) || usable[0];
    if (existing) {
      const merged = javaScan.mergeScans(s.javaList, before);
      const dirs = Array.from(new Set([].concat(s.javaDirs || [], [dir])));
      settingsCore.save(settingsFile(), Object.assign(s, { javaDirs: dirs, javaList: merged, javaPath: existing.path }));
      log('Java 下载目录中已有 Java，直接使用：' + existing.path, 'ok');
      return { reused: true, java: existing, list: merged, javaPath: existing.path };
    }

    const installed = await javaDownload.installRuntime(p.name, dir, {
      source: s.source,
      onProgress: (prog) => send('java:progress', prog)
    });
    const after = await javaScan.scanJavaDir(dir);
    const merged = javaScan.mergeScans(s.javaList, after);
    const dirs = Array.from(new Set([].concat(s.javaDirs || [], [dir])));
    const okList = after.filter((j) => j.ok);
    const pick = (wantMajor && okList.find((j) => j.major === wantMajor)) || okList[0] || null;
    settingsCore.save(settingsFile(), Object.assign(s, {
      javaDirs: dirs,
      javaList: merged,
      javaPath: pick ? pick.path : s.javaPath
    }));
    log('Java 下载完成：' + installed.name + '（' + installed.files + ' 个文件）', 'ok');
    return { reused: false, java: pick, list: merged, javaPath: pick ? pick.path : s.javaPath, installed };
  });

  ipcMain.handle('java:autofillPlan', () => collectJavaNeeds());
  ipcMain.handle('java:autofill', async (event, payload) => {
    const p = payload || {};
    const dir = String(p.dir || '').trim();
    if (!dir) throw new Error('请先选择 Java 安装目录');
    fs.mkdirSync(dir, { recursive: true });

    const s = getSettings();
    const before = (await javaScan.scanJavaDir(dir)).filter((j) => j.ok);
    const plan = await collectJavaNeeds();
    const results = [];
    let index = 0;

    for (const need of plan.needed) {
      index += 1;
      const existing = before.find((j) => j.major === need.major) ||
        before.slice().filter((j) => j.major > need.major).sort((a, b) => a.major - b.major)[0];
      if (existing) {
        results.push({ major: need.major, ok: true, reused: true, path: existing.path });
        continue;
      }
      if (!need.runtime) {
        results.push({
          major: need.major,
          ok: false,
          message: 'Mojang 没有为 Java ' + need.major + ' 提供官方运行时，请手动安装'
        });
        continue;
      }
      try {
        await javaDownload.installRuntime(need.runtime.name, dir, {
          source: s.source,
          onProgress: (prog) => send('java:autofillProgress', Object.assign({}, prog, {
            major: need.major,
            runtime: need.runtime.name,
            index,
            total: plan.needed.length
          }))
        });
        results.push({ major: need.major, ok: true, runtime: need.runtime.name });
      } catch (err) {
        results.push({ major: need.major, ok: false, message: err.message });
      }
    }

    const after = await javaScan.scanJavaDir(dir);
    const merged = javaScan.mergeScans(s.javaList, after);
    const javaDirs = Array.from(new Set([].concat(s.javaDirs || [], [dir])));
    const stillValid = (s.javaPath || '') &&
      (s.javaList || []).some((j) => j.ok && j.path === s.javaPath);
    let javaPath = s.javaPath || '';
    if (!stillValid) {
      const pick = javaScan.pickForMajor(after.filter((j) => j.ok), plan.needed[0] ? plan.needed[0].major : 8);
      if (pick) javaPath = pick.path;
    }
    settingsCore.save(settingsFile(), Object.assign(s, { javaDirs, javaList: merged, javaPath }));
    const lastPlan = await collectJavaNeeds();
    return { results, list: merged, javaPath, plan: lastPlan };
  });

  // ===== 2.3.0 AI 助手 =====
  ipcMain.handle('ai:chat', (e, payload) => {
    const s = getSettings();
    const p = payload || {};
    return aiCore.chat({
      apiKey: p.apiKey || s.aiApiKey,
      model: p.model || s.aiModel,
      baseUrl: p.baseUrl || s.aiBaseUrl,
      messages: p.messages,
      provider: p.provider || 'minimax'
    });
  });
  ipcMain.handle('ai:translate', async (e, payload) => {
    const s = getSettings();
    const p = payload || {};
    return aiCore.translate({
      text: p.text,
      target: p.target,
      apiKey: p.apiKey || s.aiApiKey,
      model: p.model || s.aiModel,
      baseUrl: p.baseUrl || s.aiBaseUrl,
      provider: p.provider || 'minimax'
    });
  });
  ipcMain.handle('ai:crash', async (e, payload) => {
    const s = getSettings();
    const p = payload || {};
    const report = p.report || crashGuard.diagnoseGameDir(instanceDataDir(), { exitCode: p.exitCode });
    const logFile = path.join(instanceDataDir(), 'logs', 'latest.log');
    const question = aiCore.buildCrashQuestion(Object.assign({}, report, {
      logTail: crashGuard.readTail(logFile, 120)
    }));
    const result = await aiCore.chat({
      apiKey: s.aiApiKey,
      model: s.aiModel,
      baseUrl: s.aiBaseUrl,
      messages: [{ role: 'user', content: question }],
      provider: p.provider || 'minimax'
    });
    return Object.assign({ question }, result, { report });
  });

  // ===== 2.3.0 音乐播放器 =====
  ipcMain.handle('music:search', (e, keyword, page, source) => musicCore.search(keyword, page, source));
  ipcMain.handle('music:resolve', (e, id, source) => musicCore.resolveAudio(id, source));

  // ===== 2.3.0 主题与背景 =====
  ipcMain.handle('theme:presets', () => themesCore.list());
  ipcMain.handle('wallpaper:pick', async () => {
    const picked = await dialog.showOpenDialog(win, {
      title: '选择背景：图片或视频（动态壁纸）',
      filters: [
        { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'] },
        { name: '视频', extensions: ['mp4', 'webm', 'ogv', 'mkv', 'mov'] }
      ],
      properties: ['openFile']
    });
    if (picked.canceled || !picked.filePaths.length) return { canceled: true };
    const imported = importWallpaper(picked.filePaths[0]);
    const s = getSettings();
    settingsCore.save(settingsFile(), Object.assign(s, {
      wallpaper: Object.assign({}, s.wallpaper, imported)
    }));
    return Object.assign({ canceled: false }, imported);
  });
  ipcMain.handle('wallpaper:clear', () => {
    const s = getSettings();
    const dir = wallpaperDir();
    try {
      for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
    } catch (e) { /* 目录可能不存在 */ }
    return settingsCore.save(settingsFile(), Object.assign(s, {
      wallpaper: Object.assign({}, s.wallpaper, { type: 'none', path: '' })
    }));
  });

  // ===== 2.3.0 皮肤 / 披风历史 =====
  ipcMain.handle('skin:history', () => skinStore.list(userData()));
  ipcMain.handle('skin:removeHistory', (e, id) => skinStore.remove(userData(), id));
  ipcMain.handle('skin:applyHistory', async (e, id, variant) => {
    const account = accounts.getActiveAccount(userData());
    if (!account || account.type !== 'microsoft') throw new Error('请先登录微软正版账号');
    const item = skinStore.get(userData(), String(id || ''));
    if (!item) throw new Error('历史记录不存在');
    await microsoft.uploadSkin(account.accessToken, account.uuid, item.file, variant || item.variant);
    const record = skinStore.add(userData(), item.file, {
      name: item.name,
      variant: variant || item.variant,
      source: 'history',
      account: account.name
    });
    log('已切换回历史皮肤：' + item.name, 'ok');
    return { ok: true, item: record };
  });
  ipcMain.handle('skin:capes', async () => {
    const account = await freshMicrosoftAccount();
    let capes = [];
    try {
      capes = await withMsTokenRetry(account, (acc) => microsoft.listCapes(acc.accessToken));
    } catch (err) {
      log('读取披风列表失败，改用登录时保存的披风：' + err.message, 'warn');
    }
    if (!capes.length) {
      capes = (account.capes || []).map((cape) => ({
        id: cape.id,
        alias: cape.alias || '',
        url: String(cape.url || '').replace(/^http:\/\//i, 'https://'),
        active: cape.state === 'ACTIVE'
      }));
    }
    return { capes, history: skinStore.listCapeRecords(userData()) };
  });
  ipcMain.handle('skin:setCape', async (e, capeId) => {
    const account = await freshMicrosoftAccount();
    const capes = await withMsTokenRetry(account, (acc) => microsoft.listCapes(acc.accessToken)).catch(() => []);
    const target = capes.find((c) => c.id === capeId);
    await withMsTokenRetry(account, (acc) => microsoft.setCape(acc.accessToken, String(capeId || '')));
    skinStore.addCapeRecord(userData(), {
      capeId,
      alias: (target && target.alias) || '',
      url: (target && target.url) || '',
      account: account.name
    });
    return { ok: true, active: capeId };
  });
  ipcMain.handle('skin:clearCape', async () => {
    const account = await freshMicrosoftAccount();
    await withMsTokenRetry(account, (acc) => microsoft.clearCape(acc.accessToken));
    skinStore.addCapeRecord(userData(), { capeId: '', alias: '关闭披风', account: account.name });
    return { ok: true };
  });
  /** 取当前账号皮肤文件（用于本地裁出大头照 / 3D 模型） */
  ipcMain.handle('skin:currentFile', async () => {
    const account = accounts.getActiveAccount(userData());
    const dir = skinCacheDir();
    fs.mkdirSync(dir, { recursive: true });

    // 离线账号：优先用户自己上传的本地皮肤
    if (account && account.type === 'offline') {
      const local = (account.skins || []).find((skin) => skin && skin.file && fs.existsSync(skin.file));
      if (local) return { file: local.file, source: 'local', name: account.name };
      // 没有上传过就拉一张默认皮肤，让 3D 预览有模型可显示
      const safeName = String(account.name || 'steve').replace(/[^A-Za-z0-9_]/g, '_');
      const cache = path.join(dir, 'offline-' + safeName + '.png');
      try {
        const stat = fs.existsSync(cache) ? fs.statSync(cache) : null;
        if (!stat || Date.now() - stat.mtimeMs > 24 * 60 * 60 * 1000) {
          const res = await fetch('https://mc-heads.net/skin/' + encodeURIComponent(safeName));
          if (res.ok) fs.writeFileSync(cache, Buffer.from(await res.arrayBuffer()));
        }
      } catch (err) {
        log('读取默认皮肤失败：' + err.message, 'warn');
      }
      if (fs.existsSync(cache)) return { file: cache, source: 'default', name: account.name };
    }

    if (account) {
      const skin = (account.skins || [])[0];
      const cache = path.join(dir, (account.uuid || 'offline') + '.png');
      if (skin && skin.file && fs.existsSync(skin.file)) {
        return { file: skin.file, source: 'local', name: account.name };
      }
      if (skin && skin.url) {
        try {
          const stat = fs.existsSync(cache) ? fs.statSync(cache) : null;
          if (!stat || Date.now() - stat.mtimeMs > 6 * 60 * 60 * 1000) {
            const res = await fetch(skin.url);
            if (res.ok) {
              const buf = Buffer.from(await res.arrayBuffer());
              fs.writeFileSync(cache, buf);
            }
          }
          if (fs.existsSync(cache)) return { file: cache, source: 'mojang', name: account.name };
        } catch (e) {
          log('下载皮肤失败：' + e.message, 'warn');
        }
      }
    }

    const history = skinStore.list(userData());
    if (history.length && fs.existsSync(history[0].file)) {
      return { file: history[0].file, source: 'history', name: account ? account.name : '本地皮肤' };
    }
    return null;
  });

  /** 当前正版账号使用中的披风，缓存到本地供 3D 模型贴图 */
  ipcMain.handle('skin:currentCape', async () => {
    let account = accounts.getActiveAccount(userData());
    if (!account || account.type !== 'microsoft') return null;
    let capes = [];
    try {
      account = await freshMicrosoftAccount();
      capes = await withMsTokenRetry(account, (acc) => microsoft.listCapes(acc.accessToken));
    } catch (err) {
      capes = account.capes || [];
    }
    const active = capes.find((cape) => cape && (cape.state === 'ACTIVE' || cape.active));
    if (!active || !active.url) return null;
    const url = String(active.url).replace(/^http:\/\//i, 'https://');
    const dir = path.join(skinCacheDir(), 'capes');
    fs.mkdirSync(dir, { recursive: true });
    const hash = crypto.createHash('md5').update(url).digest('hex').slice(0, 10);
    const cache = path.join(dir, hash + '.png');
    try {
      const stat = fs.existsSync(cache) ? fs.statSync(cache) : null;
      if (!stat || Date.now() - stat.mtimeMs > 6 * 60 * 60 * 1000) {
        const res = await fetch(url);
        if (res.ok) fs.writeFileSync(cache, Buffer.from(await res.arrayBuffer()));
      }
    } catch (err) {
      log('下载披风贴图失败：' + err.message, 'warn');
    }
    if (!fs.existsSync(cache)) return null;
    return { file: cache, url, alias: active.alias || active.id || '' };
  });

  // 系统信息（用于启动器账号登录时上报）
  ipcMain.handle('os:info', () => {
    const os = require('os');
    return { platform: os.platform(), version: os.release(), arch: os.arch() };
  });
  ipcMain.handle('client:ip', async () => {
    try {
      const res = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(5000) });
      const data = await res.json();
      return data.ip || '';
    } catch {
      return '';
    }
  });
}

app.whenReady().then(async () => {
  bedrock.initStore(app.getPath('userData'));
  crashGuard.markSessionStart(sessionFile(), { version: APP_VERSION });
  easytier.configure({ dir: path.join(userData(), 'EasyTier'), machineId: machineId() });
  easytier.onStatus((value) => send('online:status', value));
  scaffolding.configure({ dir: path.join(userData(), 'EasyTier'), machineId: machineId() });
  scaffolding.onStatus((value) => send('online:scaffoldStatus', value));
  serverCore.configure({ dir: path.join(userData(), 'servers'), getSettings });
  serverCore.onStatus((value) => {
    send('server:status', value);
    // 服务端停下后，自动创建的内网穿透也一起收掉
    if (value && (value.status === 'stopped' || value.status === 'error' || value.status === 'idle')) {
      stopServerTunnel();
    }
  });
  serverCore.onLog((value) => send('server:log', value));
  ociCore.configure({ dir: userData() });
  ociCore.onStatus((value) => send('oci:status', value));
  ociCore.onLog((value) => send('oci:log', value));
  // B 站音频直链必须带 Referer，否则 403
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['*://*.bilivideo.com/*', '*://*.bilivideo.cn/*', '*://*.bilivideo.net/*', '*://*.hdslb.com/*'] },
    (details, callback) => {
      details.requestHeaders.Referer = 'https://www.bilibili.com/';
      details.requestHeaders['User-Agent'] = musicCore.UA;
      callback({ requestHeaders: details.requestHeaders });
    }
  );
  registerIpc();
  createSplash();
  // 首次升级时把 C 盘旧数据搬到启动器旁边（装在 E 盘就搬到 E 盘），期间在启动画面提示，搬完再开主窗口
  if (DATA_DIR !== DEFAULT_USER_DATA && fs.existsSync(DEFAULT_USER_DATA)) {
    setSplashStage('正在迁移数据到 ' + DATA_DIR);
    await new Promise((resolve) => setTimeout(resolve, 150));
    migrateOldData();
  }
  createWindow();
  reportLaunchOnce();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (gameProcess) stopGame();
  easytier.stop();
  scaffolding.stop();
  serverCore.stop();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (gameProcess) stopGame();
  easytier.stop();
  scaffolding.stop();
  serverCore.stop();
  crashGuard.markSessionEnd(sessionFile());
});
