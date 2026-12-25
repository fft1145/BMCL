'use strict';

/**
 * EasyTier 内核管理：陶瓦联机用它建立 P2P 虚拟网络。
 * 首次使用时会自动下载 Windows 版 EasyTier 到用户数据目录。
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const https = require('node:https');
const net = require('node:net');
const { spawn, execFile } = require('node:child_process');
const terracotta = require('./terracotta');

const ET_VERSION = '2.6.4';
const ET_URL = 'https://github.com/EasyTier/EasyTier/releases/download/v' + ET_VERSION +
  '/easytier-windows-x86_64-v' + ET_VERSION + '.zip';

let baseDir = '';
let machineId = 'bmcl';
let child = null;
let watcher = null;
let selfName = '';
let selfRole = 'member';
let selfIp = '';
let state = {
  status: 'idle', mode: '', progress: 0, message: '', code: '', address: '', port: 0,
  members: [], memberError: ''
};
const listeners = new Set();

function configure(options = {}) {
  baseDir = options.dir || baseDir;
  machineId = options.machineId || machineId;
}

function onStatus(handler) {
  listeners.add(handler);
  return () => listeners.delete(handler);
}

function emit(patch) {
  state = { ...state, ...patch };
  for (const handler of listeners) {
    try { handler(state); } catch { /* 忽略前端回调异常 */ }
  }
}

function findFile(dir, name) {
  if (!fs.existsSync(dir)) return '';
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFile(full, name);
      if (hit) return hit;
    } else if (entry.name.toLowerCase() === name.toLowerCase()) {
      return full;
    }
  }
  return '';
}

function request(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'BMCL' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 5) { reject(new Error('下载重定向次数过多')); return; }
        request(new URL(res.headers.location, url).toString(), redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('下载 EasyTier 失败（HTTP ' + res.statusCode + '）'));
        return;
      }
      resolve(res);
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('下载 EasyTier 超时，请检查网络')));
  });
}

async function download(url, dest) {
  const res = await request(url);
  const total = Number(res.headers['content-length'] || 0);
  let received = 0;
  await new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    res.on('data', (chunk) => {
      received += chunk.length;
      if (total) emit({ status: 'preparing', progress: Math.min(99, Math.round(received / total * 100)) });
    });
    res.pipe(file);
    file.on('finish', () => file.close(resolve));
    file.on('error', reject);
    res.on('error', reject);
  });
}

function extract(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Expand-Archive -LiteralPath '" + zipPath.replace(/'/g, "''") + "' -DestinationPath '" +
        destDir.replace(/'/g, "''") + "' -Force"
    ], { timeout: 120000 }, (err) => {
      if (err) reject(new Error('解压 EasyTier 失败：' + err.message));
      else resolve();
    });
  });
}

async function ensureCore() {
  if (process.platform !== 'win32') {
    throw new Error('联机功能目前仅支持 Windows');
  }
  const versionDir = path.join(baseDir, ET_VERSION);
  const existing = findFile(versionDir, 'easytier-core.exe');
  if (existing) return path.dirname(existing);

  await fsp.mkdir(versionDir, { recursive: true });
  const zipPath = path.join(versionDir, 'easytier.zip');
  emit({ status: 'preparing', progress: 0, message: '正在下载联机组网组件（首次使用）…' });
  await download(ET_URL, zipPath);
  emit({ status: 'preparing', progress: 100, message: '正在解压联机组网组件…' });
  await extract(zipPath, versionDir);
  await fsp.rm(zipPath, { force: true });

  const core = findFile(versionDir, 'easytier-core.exe');
  if (!core) throw new Error('EasyTier 解压后未找到 easytier-core.exe');
  return path.dirname(core);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

// ===== 房间成员：通过 easytier-cli 读取当前网络里的节点 =====
function runCli(dir, rpcPort, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(path.join(dir, 'easytier-cli.exe'), ['--rpc-portal', '127.0.0.1:' + rpcPort].concat(args), {
      timeout: timeoutMs || 6000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(String(stderr || err.message).trim() || '读取房间成员失败'));
        return;
      }
      resolve(String(stdout || ''));
    });
  });
}

function parsePeerList(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  try {
    if (start >= 0 && end > start) {
      const data = JSON.parse(raw.slice(start, end + 1));
      return Array.isArray(data) ? data : [];
    }
    const data = JSON.parse(raw);
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.peers)) return data.peers;
  } catch { /* 输出不是 JSON 时当作暂时不可用 */ }
  return [];
}

function peerIpv4(peer) {
  const routes = Array.isArray(peer && peer.routes) ? peer.routes : [];
  for (const route of routes) {
    const value = route && (route.ipv4_addr || route.ipv4Addr || route.ipv4);
    const ip = String(value || '').split('/')[0].trim();
    if (net.isIPv4(ip)) return ip;
  }
  let value = peer && (peer.ipv4 || peer.ipv4_addr || peer.ipv4Addr);
  if (Array.isArray(value)) value = value[0];
  const ip = String(value || '').split('/')[0].split(':')[0].trim();
  return net.isIPv4(ip) ? ip : '';
}

function peerLatency(peer) {
  const conns = Array.isArray(peer && peer.conns) ? peer.conns : [];
  for (const conn of conns) {
    const value = Number(conn && (conn.latency_ms != null ? conn.latency_ms : conn.latencyMs));
    if (Number.isFinite(value) && value > 0) return Math.round(value);
  }
  const fallback = Number(peer && (peer.latency_ms != null ? peer.latency_ms : peer.latencyMs));
  return Number.isFinite(fallback) && fallback > 0 ? Math.round(fallback) : null;
}

function peerTunnel(peer) {
  const conns = Array.isArray(peer && peer.conns) ? peer.conns : [];
  const types = conns.map((conn) => String((conn && (conn.conn_type || conn.tunnel_type || conn.type)) || '').toLowerCase());
  if (types.some((t) => t.includes('relay'))) return '中继';
  if (types.some((t) => t.includes('p2p') || t.includes('direct'))) return '直连';
  const first = types.filter(Boolean)[0];
  return first ? first.toUpperCase() : '';
}

function memberFromPeer(peer, index) {
  const hostname = String((peer && peer.hostname) || '').trim();
  let role = 'member';
  let name = hostname;
  const tagged = hostname.match(/^([HJ])\|(.+)$/i);
  if (tagged) {
    role = tagged[1].toUpperCase() === 'H' ? 'host' : 'member';
    name = tagged[2].trim();
  } else if (hostname.startsWith('scaffolding-mc-server-')) {
    role = 'host';
    name = '房主';
  }
  const ip = peerIpv4(peer);
  const id = String((peer && (peer.peer_id != null ? peer.peer_id : peer.peerId)) || ('peer-' + index));
  if (!name && !ip) return null;
  return {
    id,
    name: name || 'Peer ' + id.slice(0, 6),
    role,
    ip,
    latency: peerLatency(peer),
    tunnel: peerTunnel(peer),
    self: false
  };
}

/** 读取当前房间里的节点（含本机），供联机面板显示成员 */
async function collectMembers(dir, rpcPort, options = {}) {
  const members = [];
  const me = options.self || {};
  if (me.name) {
    members.push({
      id: 'self',
      name: me.name,
      role: me.role === 'host' ? 'host' : 'member',
      ip: me.ip || '',
      latency: null,
      tunnel: '',
      self: true
    });
  }
  let peers = [];
  try {
    peers = parsePeerList(await runCli(dir, rpcPort, ['-o', 'json', 'peer']));
  } catch (err) {
    err.members = members;
    throw err;
  }
  peers.forEach((peer, index) => {
    const item = memberFromPeer(peer, index);
    if (!item) return;
    if (!item.ip && !String((peer && peer.hostname) || '').trim()) return;
    members.push(item);
  });
  // 房主排最前，其次是自己，其余按名称排序
  members.sort((a, b) => {
    if (a.role !== b.role) return a.role === 'host' ? -1 : 1;
    if (a.self !== b.self) return a.self ? -1 : 1;
    return String(a.name).localeCompare(String(b.name));
  });
  return members;
}

/**
 * 定时轮询成员列表，变化时才回调。
 * @returns {{stop: Function, refresh: () => Promise<Array>}}
 */
function watchMembers(options) {
  let timer = null;
  let lastKey = '';
  let lastMembers = [];
  const pull = async () => {
    const members = await collectMembers(options.dir, options.rpcPort, { self: options.self });
    lastMembers = members;
    const key = JSON.stringify(members);
    if (key !== lastKey) {
      lastKey = key;
      options.onUpdate(members, '');
    }
    return members;
  };
  const tick = async () => {
    if (options.isActive && !options.isActive()) return;
    try {
      await pull();
    } catch (err) {
      options.onUpdate(err.members || lastMembers, err.message);
    }
  };
  tick();
  timer = setInterval(tick, options.interval || 5000);
  if (timer.unref) timer.unref();
  return {
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    refresh: pull
  };
}

function stopWatcher() {
  if (watcher) {
    watcher.stop();
    watcher = null;
  }
}

function startWatcher(dir, rpcPort) {
  stopWatcher();
  watcher = watchMembers({
    dir,
    rpcPort,
    self: { name: selfName, role: selfRole, ip: selfIp },
    isActive: () => Boolean(child),
    onUpdate: (members, error) => emit({ members, memberError: error || '' })
  });
}

async function refreshMembers() {
  if (!watcher) return state.members || [];
  return watcher.refresh();
}

function stop() {
  stopWatcher();
  if (!child) {
    if (state.status !== 'idle') {
      emit({ status: 'idle', mode: '', code: '', address: '', port: 0, message: '', members: [], memberError: '' });
    }
    return;
  }
  const target = child;
  child = null;
  try { target.kill(); } catch { /* 进程可能已退出 */ }
  emit({ status: 'idle', mode: '', code: '', address: '', port: 0, progress: 0, message: '', members: [], memberError: '' });
}

function launch(args, dir) {
  return new Promise((resolve, reject) => {
    const proc = spawn(path.join(dir, 'easytier-core.exe'), args, {
      cwd: dir,
      windowsHide: true
    });
    child = proc;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (child === proc) child = null;
      emit({ status: 'error', message: err.message });
      reject(err);
    };
    proc.on('error', fail);
    proc.stderr.on('data', (data) => {
      const text = String(data).trim();
      if (text) emit({ message: text.split('\n').slice(-1)[0] });
    });
    proc.on('exit', (code) => {
      if (!settled) {
        fail(new Error('EasyTier 已退出（代码 ' + code + '）'));
        return;
      }
      if (child === proc) {
        child = null;
        stopWatcher();
        emit({ status: 'idle', mode: '', code: '', address: '', port: 0, message: '', members: [], memberError: '' });
      }
    });
    setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve();
    }, 1200);
  });
}

/** 加入陶瓦大厅，返回本地转发端口 */
async function join(room, username) {
  stop();
  emit({ status: 'preparing', mode: 'join', progress: 0, message: '正在准备陶瓦联机…', members: [], memberError: '' });
  selfName = String(username || '').trim() || '我';
  selfRole = 'member';
  selfIp = '';
  const dir = await ensureCore();
  const localPort = await freePort();
  const rpcPort = await freePort();
  const args = terracotta.buildJoinArgs(room, localPort, rpcPort, username, machineId);
  await launch(args, dir);
  emit({
    status: 'running',
    mode: 'join',
    progress: 100,
    message: '已加入大厅',
    code: room.code,
    address: '127.0.0.1:' + localPort,
    port: localPort
  });
  startWatcher(dir, rpcPort);
  return { code: room.code, address: '127.0.0.1:' + localPort, port: localPort };
}

/** 创建陶瓦大厅，返回房号与局域网端口 */
async function host(port, username) {
  stop();
  const networkName = terracotta.generateRoomCode(port);
  const decoded = terracotta.parseRoomCode(networkName);
  if (!decoded.ok) throw new Error('生成大厅编号失败');
  emit({ status: 'preparing', mode: 'host', progress: 0, message: '正在准备陶瓦联机…', members: [], memberError: '' });
  selfName = String(username || '').trim() || '我';
  selfRole = 'host';
  selfIp = '10.144.144.1';
  const dir = await ensureCore();
  const rpcPort = await freePort();
  const args = terracotta.buildHostArgs(port, decoded.networkName, decoded.networkSecret,
    rpcPort, username, machineId);
  await launch(args, dir);
  emit({
    status: 'running',
    mode: 'host',
    progress: 100,
    message: '大厅已创建',
    code: decoded.code,
    address: '10.144.144.1:' + port,
    port
  });
  startWatcher(dir, rpcPort);
  return { code: decoded.code, address: '10.144.144.1:' + port, port };
}

module.exports = {
  configure,
  onStatus,
  getState: () => state,
  ensureCore,
  join,
  host,
  stop,
  collectMembers,
  watchMembers,
  refreshMembers
};
