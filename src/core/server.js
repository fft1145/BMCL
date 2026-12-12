'use strict';

/**
 * 服务端下载与一键开服。
 *
 * 按版本从镜像下载官方服务端 server.jar，自动写好 eula.txt、server.properties
 * 与启动脚本，然后挑选合适的 Java 直接启动，并把局域网地址反馈给界面。
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const tools = require('./tools');
const javaCore = require('./java');
const javaScan = require('./java-scan');

const MANIFEST_MIRROR = 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json';
const MANIFEST_OFFICIAL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const USER_AGENT = 'fft1145-bmcl-launcher';

let baseDir = '';
let getSettings = () => ({});
let child = null;
let stopTimer = null;
let state = {
  status: 'idle',
  progress: 0,
  message: '',
  version: '',
  dir: '',
  port: 25565,
  addresses: [],
  players: 0,
  javaPath: ''
};
const listeners = new Set();
const logListeners = new Set();
let versionCache = { at: 0, list: [] };

function configure(options = {}) {
  baseDir = options.dir || baseDir;
  if (typeof options.getSettings === 'function') getSettings = options.getSettings;
}

function onStatus(handler) {
  listeners.add(handler);
  return () => listeners.delete(handler);
}

function onLog(handler) {
  logListeners.add(handler);
  return () => logListeners.delete(handler);
}

function emit(patch) {
  state = { ...state, ...patch };
  for (const handler of listeners) {
    try { handler(state); } catch { /* 忽略前端回调异常 */ }
  }
}

function emitLog(line, level) {
  for (const handler of logListeners) {
    try { handler({ line, level: level || 'info' }); } catch { /* 忽略前端回调异常 */ }
  }
}

async function fetchVersionJson(version) {
  try {
    return await fetchJson('https://bmclapi2.bangbang93.com/version/' +
      encodeURIComponent(version) + '/json');
  } catch (err) {
    const manifest = await fetchJson(MANIFEST_OFFICIAL);
    const item = (manifest.versions || []).find((entry) => entry.id === version);
    if (!item || !item.url) throw err;
    return fetchJson(item.url);
  }
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error('请求失败 HTTP ' + res.status + ' · ' + url);
  return res.json();
}

/** 可下载服务端的正式版列表（10 分钟内复用缓存） */
async function listVersions() {
  if (versionCache.list.length && Date.now() - versionCache.at < 10 * 60 * 1000) {
    return versionCache.list;
  }
  let data;
  try {
    data = await fetchJson(MANIFEST_MIRROR);
  } catch {
    data = await fetchJson(MANIFEST_OFFICIAL);
  }
  const list = (data.versions || [])
    .filter((item) => item && item.type === 'release' && item.id)
    .map((item) => ({ id: item.id, type: item.type, releaseTime: item.releaseTime || '' }));
  versionCache = { at: Date.now(), list };
  return list;
}

function serverDir(version) {
  return path.join(baseDir, version);
}

/** 生成默认 server.properties */
function buildServerProperties(options = {}) {
  const port = Number(options.port) || 25565;
  return [
    'motd=' + (options.motd || 'BMCL 服务器'),
    'server-port=' + port,
    'online-mode=' + (options.onlineMode ? 'true' : 'false'),
    'max-players=' + (Number(options.maxPlayers) || 10),
    'gamemode=survival',
    'difficulty=easy',
    'pvp=true',
    'allow-flight=true',
    'enable-command-block=true',
    'spawn-protection=0',
    'view-distance=10',
    'simulation-distance=10',
    'level-name=world',
    'enable-rcon=false',
    'enable-query=false'
  ].join('\n') + '\n';
}

/** 已存在的 server.properties 只更新端口与正版验证，保留其它自定义项 */
function mergeServerProperties(text, options = {}) {
  const portLine = 'server-port=' + (Number(options.port) || 25565);
  const onlineLine = 'online-mode=' + (options.onlineMode ? 'true' : 'false');
  const kept = new Set();
  const lines = String(text).split(/\r?\n/).map((line) => {
    if (/^server-port\s*=/.test(line)) { kept.add('port'); return portLine; }
    if (/^online-mode\s*=/.test(line)) { kept.add('online'); return onlineLine; }
    return line;
  });
  if (!kept.has('port')) lines.push(portLine);
  if (!kept.has('online')) lines.push(onlineLine);
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n') + '\n';
}

function lanAddresses(port) {
  const out = [{ ip: '127.0.0.1', address: '127.0.0.1:' + port, label: '本机' }];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const item of nets[name] || []) {
      if (!item || item.family !== 'IPv4' || item.internal) continue;
      if (out.some((entry) => entry.ip === item.address)) continue;
      out.push({ ip: item.address, address: item.address + ':' + port, label: name });
    }
  }
  return out;
}

async function pickJava(versionJson, mcVersion) {
  const settings = getSettings() || {};
  const major = (versionJson && versionJson.javaVersion && versionJson.javaVersion.majorVersion) ||
    javaCore.recommendJavaMajor(mcVersion);
  const usable = (settings.javaList || []).filter((item) => item && item.ok);
  const best = javaScan.pickForMajor(usable, major);
  if (best && best.major >= major) return best.path;

  for (const candidate of [settings.javaPath, 'java']) {
    if (!candidate) continue;
    try {
      const probe = await javaCore.probeJava(candidate);
      if (probe.ok && probe.major >= major) return probe.javaPath;
    } catch { /* 继续尝试下一个 */ }
  }
  if (best && best.major) {
    throw new Error('这个版本需要 Java ' + major + ' 或更高版本，当前只有 Java ' + best.major +
      '，请先在「设置 → Java」里安装');
  }
  throw new Error('没有找到可用的 Java（需要 Java ' + major + ' 或更高版本），请先在「设置 → Java」里安装');
}

function splitLines(stream, onLine) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buffer += chunk;
    const parts = buffer.split(/\r?\n/);
    buffer = parts.pop();
    for (const line of parts) {
      if (line.trim()) onLine(line);
    }
  });
  stream.on('end', () => {
    if (buffer.trim()) onLine(buffer);
    buffer = '';
  });
}

function handleServerLine(line, version) {
  emitLog(line);
  if (/Done \(.*\)! For help/.test(line)) {
    emit({ status: 'running', progress: 100, players: 0, message: '服务器已启动' });
  }
  if (/joined the game/.test(line)) {
    emit({ players: (state.players || 0) + 1 });
  } else if (/left the game/.test(line)) {
    emit({ players: Math.max(0, (state.players || 0) - 1) });
  }
  if (/You need to agree to the EULA/.test(line)) {
    emitLog('需要同意 EULA，已自动写入 eula=true，请重新启动', 'warn');
    emit({ status: 'error', message: '服务端要求同意 EULA，请重新启动' });
  }
  if (version && /Preparing level/.test(line)) {
    emit({ message: '正在生成世界…' });
  }
}

function startProcess(javaPath, args, dir, version) {
  return new Promise((resolve, reject) => {
    const proc = spawn(javaPath, args, {
      cwd: dir,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    child = proc;
    let settled = false;
    proc.on('error', (err) => {
      child = null;
      if (!settled) {
        settled = true;
        emit({ status: 'error', message: '启动服务器失败：' + err.message });
        reject(new Error('启动服务器失败：' + err.message));
      }
    });
    splitLines(proc.stdout, (line) => handleServerLine(line, version));
    splitLines(proc.stderr, (line) => handleServerLine(line, version));
    proc.on('exit', (code) => {
      child = null;
      if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; }
      if (!settled) {
        settled = true;
        const message = code === 0
          ? '服务器已退出'
          : '服务器启动失败（退出代码 ' + code + '），请查看下方日志';
        emit({ status: code === 0 ? 'stopped' : 'error', message });
        reject(new Error(message));
        return;
      }
      emit({
        status: code === 0 ? 'stopped' : 'error',
        message: code === 0 ? '服务器已停止' : '服务器异常退出（代码 ' + code + '）',
        players: 0
      });
      resolve();
    });
    setTimeout(() => {
      if (settled) return;
      settled = true;
      emit({ status: 'starting', message: '服务器正在启动…' });
      resolve();
    }, 1500);
  });
}

async function downloadJar(version, versionJson, dest) {
  const urls = ['https://bmclapi2.bangbang93.com/version/' + encodeURIComponent(version) + '/server'];
  const official = versionJson && versionJson.downloads && versionJson.downloads.server &&
    versionJson.downloads.server.url;
  if (official) urls.push(official);
  if (!urls.length) throw new Error('该版本没有可下载的服务端，请选择正式版');

  let lastError = null;
  for (const url of urls) {
    try {
      await tools.downloadFile(url, dest, {
        headers: { 'User-Agent': USER_AGENT },
        onProgress: (p) => {
          const percent = p.total ? Math.round(p.received / p.total * 70) : 0;
          emit({ status: 'preparing', progress: percent, message: '正在下载服务端…' });
        }
      });
      return;
    } catch (err) {
      lastError = err;
      try { fs.rmSync(dest + '.part', { force: true }); } catch { /* 忽略 */ }
    }
  }
  throw new Error('下载服务端失败：' + (lastError ? lastError.message : '未知错误'));
}

/** 下载并启动服务端 */
async function create(options = {}) {
  if (child) throw new Error('服务器已经在运行，请先停止');
  const version = String(options.version || '').trim();
  if (!/^[0-9][0-9A-Za-z._-]*$/.test(version)) throw new Error('请选择要开服的游戏版本');
  const port = Number(options.port) || 25565;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须是 1-65535 之间的整数');
  const memory = Math.min(32768, Math.max(512, Number(options.memory) || 2048));

  emit({
    status: 'preparing',
    progress: 0,
    message: '正在获取版本信息…',
    version,
    port,
    players: 0,
    addresses: [],
    javaPath: '',
    dir: ''
  });
  const versionJson = await fetchVersionJson(version);

  const dir = serverDir(version);
  await fsp.mkdir(dir, { recursive: true });
  emit({ dir });

  const jar = path.join(dir, 'server.jar');
  if (!fs.existsSync(jar)) {
    await downloadJar(version, versionJson, jar);
  } else {
    emit({ progress: 70, message: '已检测到服务端文件' });
  }
  if (!fs.existsSync(jar)) throw new Error('服务端文件下载不完整，请重试');

  const eula = path.join(dir, 'eula.txt');
  if (!fs.existsSync(eula)) {
    await fsp.writeFile(eula, 'eula=true\n', 'utf8');
  }

  const properties = path.join(dir, 'server.properties');
  if (fs.existsSync(properties)) {
    const text = await fsp.readFile(properties, 'utf8');
    await fsp.writeFile(properties, mergeServerProperties(text, { port, onlineMode: options.onlineMode }), 'utf8');
  } else {
    await fsp.writeFile(properties, buildServerProperties({
      port,
      onlineMode: options.onlineMode
    }), 'utf8');
  }

  const script = [
    '@echo off',
    'title BMCL Server ' + version,
    'java -Xms' + memory + 'M -Xmx' + memory + 'M -jar server.jar nogui',
    'pause'
  ].join('\r\n');
  await fsp.writeFile(path.join(dir, 'start.bat'), script + '\r\n', 'utf8');

  const javaPath = await pickJava(versionJson, version);
  emit({ status: 'starting', progress: 85, javaPath, message: '正在启动服务器…' });

  const args = ['-Xms' + memory + 'M', '-Xmx' + memory + 'M', '-jar', 'server.jar', 'nogui'];
  await startProcess(javaPath, args, dir, version);
  const addresses = lanAddresses(port);
  emit({ addresses, message: '服务器启动中，生成世界可能需要一点时间…' });
  return { version, dir, port, addresses, javaPath };
}

/** 停止服务端：优先发送 stop 指令，超时后结束进程 */
function stop() {
  if (!child) {
    if (state.status !== 'idle') {
      emit({ status: 'stopped', message: '服务器已停止', players: 0 });
    }
    return;
  }
  const target = child;
  emit({ status: 'stopping', message: '正在停止服务器…' });
  try {
    target.stdin.write('stop\n');
  } catch { /* 标准输入可能已关闭 */ }
  if (stopTimer) clearTimeout(stopTimer);
  stopTimer = setTimeout(() => {
    stopTimer = null;
    try { target.kill(); } catch { /* 进程可能已退出 */ }
  }, 15000);
}

function openDir() {
  const dir = state.dir || (state.version ? serverDir(state.version) : baseDir);
  return dir;
}

module.exports = {
  configure,
  onStatus,
  onLog,
  getState: () => state,
  listVersions,
  create,
  stop,
  openDir,
  buildServerProperties,
  mergeServerProperties,
  lanAddresses
};
