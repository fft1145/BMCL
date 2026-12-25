'use strict';

/**
 * 基岩版支持：安装检测、启动、内容包（.mcpack/.mcaddon/.mcworld）导入。
 * 基岩版客户端只由 Microsoft Store 分发，启动器不提供安装包；
 * 这里负责检测本机是否已安装、唤起游戏、以及把本地内容包装进 com.mojang。
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { shell, dialog } = require('electron');
const { execFile } = require('node:child_process');
const https = require('node:https');

const PKG = 'Microsoft.MinecraftUWP_8wekyb3d8bbwe';
const STORE_URL = 'https://www.microsoft.com/store/productId/9NBLGGH2JHXJ';

function packageDir() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'Packages', PKG);
}

function modsDir() {
  return path.join(packageDir(), 'LocalState', 'games', 'com.mojang');
}

function installed() {
  try {
    return fs.existsSync(path.join(packageDir(), 'LocalState'));
  } catch (_) {
    return false;
  }
}

function status() {
  return { installed: installed(), dir: modsDir(), platform: process.platform, store: STORE_URL };
}

async function launch() {
  if (!installed()) {
    const err = new Error('未检测到本机已安装的基岩版，请先到 Microsoft Store 安装');
    err.code = 'BEDROCK_NOT_INSTALLED';
    throw err;
  }
  await shell.openExternal('minecraft://');
  return true;
}

async function openStore() {
  await shell.openExternal(STORE_URL);
  return true;
}

async function openModsDir() {
  const dir = modsDir();
  fs.mkdirSync(dir, { recursive: true });
  await shell.openPath(dir);
  return dir;
}

function unzip(zipFile, dest) {
  fs.mkdirSync(dest, { recursive: true });
  return new Promise((resolve, reject) => {
    if (process.platform === 'win32') {
      execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        `Expand-Archive -LiteralPath '${zipFile.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`
      ], (err) => (err ? reject(err) : resolve()));
      return;
    }
    execFile('unzip', ['-o', '-q', zipFile, '-d', dest], (err) => (err ? reject(err) : resolve()));
  });
}

function readPackMeta(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const header = raw.header || {};
    const modules = Array.isArray(raw.modules) ? raw.modules : [];
    const behavior = modules.some((m) => m.type === 'data');
    return { name: header.name || path.basename(dir), behavior };
  } catch (_) {
    return null;
  }
}

function listMods() {
  const base = modsDir();
  const groups = [
    { type: 'behavior', dir: path.join(base, 'behavior_packs'), label: '行为包' },
    { type: 'resource', dir: path.join(base, 'resource_packs'), label: '资源包' },
    { type: 'world', dir: path.join(base, 'minecraftWorlds'), label: '世界' }
  ];
  const out = [];
  for (const g of groups) {
    let names = [];
    try { names = fs.readdirSync(g.dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch (_) {}
    for (const name of names) {
      const meta = readPackMeta(path.join(g.dir, name));
      out.push({ type: g.type, label: g.label, id: name, name: (meta && meta.name) || name });
    }
  }
  return out;
}

async function importFiles(files) {
  if (!installed()) {
    const err = new Error('未检测到基岩版，安装后再导入内容包');
    err.code = 'BEDROCK_NOT_INSTALLED';
    throw err;
  }
  const base = modsDir();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bmcl-pack-'));
  const imported = [];
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    const name = path.basename(file, ext);
    if (ext === '.mcworld' || ext === '.mctemplate') {
      const dest = path.join(base, 'minecraftWorlds', name);
      await unzip(file, dest);
      imported.push({ type: 'world', name });
      continue;
    }
    const tmp = path.join(tmpRoot, name);
    await unzip(file, tmp);
    const entries = fs.readdirSync(tmp, { withFileTypes: true }).filter((d) => d.isDirectory());
    const roots = entries.length ? entries.map((d) => path.join(tmp, d.name)) : [tmp];
    for (const root of roots) {
      const meta = readPackMeta(root);
      if (!meta) continue;
      const bucket = meta.behavior ? 'behavior_packs' : 'resource_packs';
      const dest = path.join(base, bucket, path.basename(root));
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(root, dest, { recursive: true });
      imported.push({ type: meta.behavior ? 'behavior' : 'resource', name: meta.name });
    }
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  return imported;
}

async function pickAndImport() {
  const picked = await dialog.showOpenDialog({
    title: '选择基岩版内容包',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '基岩版内容包', extensions: ['mcpack', 'mcaddon', 'mcworld', 'mctemplate', 'zip'] }]
  });
  if (picked.canceled || !picked.filePaths.length) return { canceled: true, imported: [] };
  const imported = await importFiles(picked.filePaths);
  return { canceled: false, imported };
}

function removeMod(type, id) {
  const bucket = type === 'behavior' ? 'behavior_packs' : type === 'resource' ? 'resource_packs' : 'minecraftWorlds';
  const target = path.join(modsDir(), bucket, id);
  if (!target.startsWith(modsDir())) throw new Error('非法路径');
  fs.rmSync(target, { recursive: true, force: true });
  return true;
}

/* ---------- 历史版本下载入口（社区链接，启动器不托管文件） ---------- */

const REMOTE_URL = 'https://bmcl26.traesite.cn/data/bedrock-versions.json';
let localStore = null;
let cacheFile = null;

function initStore(userDataDir) {
  localStore = path.join(userDataDir, 'bedrock-versions.local.json');
  cacheFile = path.join(userDataDir, 'bedrock-versions.cache.json');
}

function readCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    return Array.isArray(raw.versions) ? raw.versions : [];
  } catch (_) {
    return [];
  }
}

function writeCache(list) {
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ fetchedAt: Date.now(), versions: list }, null, 2), 'utf8');
  } catch (_) {}
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 12000, headers: { 'user-agent': 'BMCL/3.1' } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

// 拉取线上最新版本清单并缓存；失败时用缓存
async function refreshRemote() {
  try {
    const data = await getJson(REMOTE_URL);
    const list = Array.isArray(data && data.versions) ? data.versions : [];
    writeCache(list);
    return { ok: true, count: list.length };
  } catch (err) {
    return { ok: false, count: readCache().length, error: err.message };
  }
}

function readLocal() {
  try {
    const raw = JSON.parse(fs.readFileSync(localStore, 'utf8'));
    return {
      added: Array.isArray(raw.added) ? raw.added : [],
      hidden: Array.isArray(raw.hidden) ? raw.hidden : []
    };
  } catch (_) {
    return { added: [], hidden: [] };
  }
}

function writeLocal(data) {
  fs.mkdirSync(path.dirname(localStore), { recursive: true });
  fs.writeFileSync(localStore, JSON.stringify(data, null, 2), 'utf8');
}

function shippedVersions() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'bedrock-versions.json'), 'utf8'));
    return Array.isArray(raw.versions) ? raw.versions : [];
  } catch (_) {
    return [];
  }
}

function listDownloads() {
  if (!localStore) return shippedVersions();
  const local = readLocal();
  const all = shippedVersions().concat(readCache()).concat(local.added);
  return all.filter((v) => v && v.id && !local.hidden.includes(v.id));
}

function addDownload(entry) {
  const version = String((entry && entry.version) || '').trim();
  const url = String((entry && entry.url) || '').trim();
  if (!version) throw new Error('请填写版本号');
  if (!/^https:\/\//i.test(url)) throw new Error('下载地址必须是 https 链接');
  if (!/\.(msixbundle|appxbundle|appx|msix)(\?|$)/i.test(url)) throw new Error('地址需要指向 .msixbundle / .appx 安装包');
  const local = readLocal();
  if (local.added.some((v) => v.id === version)) throw new Error('该版本已存在');
  local.added.push({ id: version, version, url, note: String((entry && entry.note) || '手动添加'), source: 'local' });
  writeLocal(local);
  return true;
}

function removeDownload(id) {
  const local = readLocal();
  const target = String(id || '');
  if (!target) throw new Error('缺少版本号');
  const before = local.added.length;
  local.added = local.added.filter((v) => v.id !== target);
  if (local.added.length === before) {
    if (!local.hidden.includes(target)) local.hidden.push(target);
  }
  writeLocal(local);
  return true;
}

/* ---------- 实时获取微软当前最新版安装包直链 ---------- */
// 微软不提供长期有效的直链，只能按需向 Store 分发查询当前最新版；
// 链接通常几小时后过期，所以每次点「获取最新版」都重新查询。
const RG_API = 'https://store.rg-adguard.net/api/GetFiles';
let latestCache = null;

function pickArch(names) {
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? 'x86' : 'x64';
  const match = names.find((n) => n.includes('_' + arch + '__'));
  return match ? arch : 'x64';
}

function parseStoreHtml(html) {
  const rows = [];
  const re = /<a href="([^"]+)" rel="noreferrer">([^<]+)<\/a>[\s\S]*?<td align="center">([^<]*)<\/td><td align="center">[^<]*<\/td><td align="center">([^<]*)<\/td>/g;
  let m;
  while ((m = re.exec(html))) {
    const url = m[1].replace(/&amp;/g, '&').replace(/^http:/i, 'https:');
    rows.push({ name: m[2], url, expire: m[3].trim(), size: m[4].trim() });
  }
  return rows;
}

async function fetchLatest() {
  if (latestCache && Date.now() - latestCache.at < 10 * 60 * 1000) return latestCache.data;
  const res = await fetch(RG_API, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      referer: 'https://store.rg-adguard.net/'
    },
    body: new URLSearchParams({ type: 'ProductId', url: '9NBLGGH2JHXJ', ring: 'RP', lang: 'zh-CN' }).toString()
  });
  if (!res.ok) throw new Error('查询微软分发失败 HTTP ' + res.status);
  const html = await res.text();
  const rows = parseStoreHtml(html).filter((r) => /\.(appx|appxbundle|msix|msixbundle)$/i.test(r.name));
  if (!rows.length) throw new Error('微软分发没有返回安装包，可能接口临时不可用，请稍后再试');
  const versionMatch = rows.map((r) => (r.name.match(/Microsoft\.MinecraftUWP_([\d.]+)_/) || [])[1]).find(Boolean);
  const arch = pickArch(rows.map((r) => r.name));
  const main = rows.filter((r) => r.name.startsWith('Microsoft.MinecraftUWP_') && r.name.includes('_' + arch + '__'));
  const deps = rows.filter((r) => /^Microsoft\.(VCLibs|UI\.Xaml|NET\.Native)/i.test(r.name) && r.name.includes('_' + arch + '__'));
  if (!main.length) throw new Error('没有找到适用于 ' + arch + ' 的安装包');
  const data = {
    version: versionMatch || '',
    arch,
    files: main.map((r) => ({ role: 'main', name: r.name, url: r.url, size: r.size }))
      .concat(deps.map((r) => ({ role: 'dep', name: r.name, url: r.url, size: r.size }))),
    fetchedAt: Date.now()
  };
  latestCache = { at: Date.now(), data };
  return data;
}

module.exports = {
  status, launch, openStore, openModsDir, listMods, importFiles, pickAndImport, removeMod, modsDir,
  initStore, listDownloads, addDownload, removeDownload, refreshRemote, fetchLatest
};
