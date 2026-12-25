'use strict';

/**
 * 跨启动器互通大厅（Scaffolding-MC 协议）。
 *
 * 房号形如 U/XXXX-XXXX-XXXX-XXXX，由 16 位 Base34 字符组成，
 * 按小端 Base34 解析后必须能被 7 整除，作为跨启动器的统一房间标识。
 * 房主在本地开一个协议端口回答「服务器端口」等查询，客机通过 EasyTier
 * 虚拟网络找到房主并做端口转发，因此可与支持同一协议的主流启动器互通。
 */

const net = require('node:net');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const crypto = require('node:crypto');
const easytier = require('./easytier');

const ALPHABET = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE_PATTERN = /(?:U\/)?(?:[0-9A-Z]{4}-){3}[0-9A-Z]{4}/i;
const HOST_IP = '10.114.51.41';
const HOST_PREFIX = 'scaffolding-mc-server-';
const PROTOCOLS = ['c:ping', 'c:protocols', 'c:server_port', 'c:player_ping'];
const STATUS_OK = 0;
const STATUS_UNAVAILABLE = 32;

let baseDir = '';
let machineId = 'bmcl';
let child = null;
let scfServer = null;
let sockets = new Set();
let watcher = null;
let selfName = '';
let state = {
  status: 'idle', mode: '', progress: 0, message: '', code: '', address: '', port: 0,
  players: [], members: [], memberError: ''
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

function invalid(message) {
  return { ok: false, message };
}

function formatCode(raw) {
  const groups = [];
  for (let i = 0; i < 16; i += 4) groups.push(raw.slice(i, i + 4));
  return 'U/' + groups.join('-');
}

/** 小端 Base34 数值对 7 取模 */
function valueMod7(raw) {
  let value = 0n;
  for (let i = 15; i >= 0; i--) {
    value = (value * 34n + BigInt(ALPHABET.indexOf(raw[i]))) % 7n;
  }
  return Number(value);
}

/**
 * 解析房号。
 * @param {string} input
 * @returns {{ok:true, code:string, payload:string, networkName:string, networkSecret:string}
 *          | {ok:false, message:string}}
 */
function parseRoomCode(input) {
  const text = String(input || '').trim().toUpperCase();
  const match = text.match(CODE_PATTERN);
  if (!match) return invalid('房号格式不正确，应形如 U/XXXX-XXXX-XXXX-XXXX');
  const raw = match[0].replace(/^U\//, '').replace(/-/g, '').replace(/I/g, '1').replace(/O/g, '0');
  if (raw.length !== 16) return invalid('房号长度不正确');
  for (const char of raw) {
    if (ALPHABET.indexOf(char) < 0) return invalid('房号包含无效字符：' + char);
  }
  if (valueMod7(raw) !== 0) return invalid('房号校验失败，请确认没有输错或漏字符');
  const payload = raw.match(/.{4}/g).join('-');
  return {
    ok: true,
    code: 'U/' + payload,
    payload,
    networkName: 'scaffolding-mc-' + payload.slice(0, 9),
    networkSecret: payload.slice(10)
  };
}

/**
 * 生成一个合法房号。
 * @param {() => number} [random] 便于测试注入
 */
function generateRoomCode(random = Math.random) {
  for (let attempt = 0; attempt < 500; attempt++) {
    let raw = '';
    for (let i = 0; i < 16; i++) {
      raw += ALPHABET[Math.floor(random() * ALPHABET.length)];
    }
    if (valueMod7(raw) === 0) return formatCode(raw);
  }
  throw new Error('生成房号失败，请重试');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '0.0.0.0', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildFrame(type, body) {
  const typeBuf = Buffer.from(type, 'ascii');
  const payload = body || Buffer.alloc(0);
  const out = Buffer.alloc(1 + typeBuf.length + 4 + payload.length);
  out[0] = typeBuf.length;
  typeBuf.copy(out, 1);
  out.writeUInt32BE(payload.length, 1 + typeBuf.length);
  payload.copy(out, 1 + typeBuf.length + 4);
  return out;
}

function buildResponse(status, body) {
  const payload = body || Buffer.alloc(0);
  const out = Buffer.alloc(5 + payload.length);
  out[0] = status;
  out.writeUInt32BE(payload.length, 1);
  payload.copy(out, 5);
  return out;
}

function recordPlayers(body) {
  let profile = null;
  try { profile = JSON.parse(body.toString('utf8')); } catch { profile = null; }
  if (!profile || typeof profile !== 'object') return;
  const name = String(profile.name || '').trim();
  if (!name) return;
  const players = state.players.filter((item) => item.name !== name);
  players.push({
    name,
    machineId: String(profile.machine_id || ''),
    vendor: String(profile.vendor || '')
  });
  emit({ players });
}

/** 房主的协议服务：回答客机对端口、延迟等信息的查询 */
function startScfServer(scfPort, mcPort) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      sockets.add(socket);
      let buffer = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 5) {
          const typeLen = buffer[0];
          if (!typeLen || typeLen > 64 || buffer.length < 1 + typeLen + 4) break;
          const type = buffer.slice(1, 1 + typeLen).toString('ascii');
          const bodyLen = buffer.readUInt32BE(1 + typeLen);
          if (bodyLen > 1024 * 1024) { socket.destroy(); return; }
          if (buffer.length < 1 + typeLen + 4 + bodyLen) break;
          const body = buffer.slice(1 + typeLen + 4, 1 + typeLen + 4 + bodyLen);
          buffer = buffer.slice(1 + typeLen + 4 + bodyLen);
          let response;
          if (type === 'c:ping') {
            response = buildResponse(STATUS_OK, body);
          } else if (type === 'c:protocols') {
            response = buildResponse(STATUS_OK, Buffer.from(PROTOCOLS.join('\0'), 'ascii'));
          } else if (type === 'c:server_port') {
            if (!mcPort) {
              response = buildResponse(STATUS_UNAVAILABLE);
            } else {
              const payload = Buffer.alloc(2);
              payload.writeUInt16BE(mcPort);
              response = buildResponse(STATUS_OK, payload);
            }
          } else if (type === 'c:player_ping') {
            recordPlayers(body);
            response = buildResponse(STATUS_OK);
          } else {
            response = buildResponse(1);
          }
          try { socket.write(response); } catch { /* 客机可能已断开 */ }
        }
      });
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
    });
    server.on('error', reject);
    server.listen(scfPort, '0.0.0.0', () => {
      scfServer = server;
      resolve();
    });
  });
}

function stopScfServer() {
  for (const socket of sockets) {
    try { socket.destroy(); } catch { /* 忽略 */ }
  }
  sockets.clear();
  if (scfServer) {
    try { scfServer.close(); } catch { /* 忽略 */ }
    scfServer = null;
  }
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
        fail(new Error('联机组网内核已退出（代码 ' + code + '）'));
        return;
      }
      if (child === proc) {
        child = null;
        stopWatcher();
        emit({
          status: 'idle', mode: '', code: '', address: '', port: 0,
          players: [], members: [], memberError: '', message: ''
        });
      }
    });
    setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve();
    }, 1200);
  });
}

function stop() {
  stopWatcher();
  stopScfServer();
  if (!child) {
    if (state.status !== 'idle') {
      emit({
        status: 'idle', mode: '', code: '', address: '', port: 0, progress: 0,
        players: [], members: [], memberError: '', message: ''
      });
    }
    return;
  }
  const target = child;
  child = null;
  try { target.kill(); } catch { /* 进程可能已退出 */ }
  emit({
    status: 'idle', mode: '', code: '', address: '', port: 0, progress: 0,
    players: [], members: [], memberError: '', message: ''
  });
}

// ===== 房间成员 =====
function stopWatcher() {
  if (watcher) {
    watcher.stop();
    watcher = null;
  }
}

function startWatcher(dir, rpcPort, role, ip) {
  stopWatcher();
  watcher = easytier.watchMembers({
    dir,
    rpcPort,
    self: { name: selfName || '我', role, ip: ip || '' },
    isActive: () => Boolean(child),
    onUpdate: (members, error) => emit({ members, memberError: error || '' })
  });
}

async function refreshMembers() {
  if (!watcher) return state.members || [];
  return watcher.refresh();
}

function runCli(dir, rpcPort, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(path.join(dir, 'easytier-cli.exe'), ['--rpc-portal', '127.0.0.1:' + rpcPort].concat(args), {
      timeout: timeoutMs || 15000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error('读取联机信息失败：' + String(stderr || err.message).trim()));
        return;
      }
      resolve(String(stdout || ''));
    });
  });
}

function parsePeers(text) {
  const raw = String(text || '');
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) {
    try {
      const data = JSON.parse(raw);
      return Array.isArray(data.peers) ? data.peers : [];
    } catch {
      return [];
    }
  }
  try {
    const data = JSON.parse(raw.slice(start, end + 1));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function peerIpv4(peer) {
  let value = peer && (peer.ipv4 || peer.ipv4_addr || peer.ipv4Addr);
  if (Array.isArray(value)) value = value[0];
  const ip = String(value || '').split('/')[0].split(':')[0].trim();
  return net.isIPv4(ip) ? ip : '';
}

/** 轮询 EasyTier 邻居，找到房主的协议端口与虚拟 IP */
async function findHost(dir, rpcPort) {
  let lastMessage = '正在通过房号寻找房主…';
  for (let i = 0; i < 40; i++) {
    let peers = [];
    try {
      peers = parsePeers(await runCli(dir, rpcPort, ['-o', 'json', 'peer']));
    } catch (err) {
      lastMessage = err.message;
    }
    for (const peer of peers) {
      const hostname = String(peer.hostname || '');
      if (!hostname.startsWith(HOST_PREFIX)) continue;
      const scfPort = Number(hostname.slice(HOST_PREFIX.length));
      const ip = peerIpv4(peer);
      if (Number.isInteger(scfPort) && scfPort > 0 && scfPort < 65536 && ip) {
        return { ip, scfPort };
      }
    }
    emit({ status: 'preparing', message: lastMessage + '（' + (i + 1) + 's）' });
    await sleep(1000);
  }
  throw new Error('没有找到房主，请确认房号正确、房主已创建大厅且网络畅通');
}

async function addForward(dir, rpcPort, localPort, host, remotePort) {
  await runCli(dir, rpcPort, ['port-forward', 'add', 'tcp', '127.0.0.1:' + localPort,
    host + ':' + remotePort]);
}

function queryFrame(host, port, type, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let buffer = Buffer.alloc(0);
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err); else resolve(value);
    };
    socket.setTimeout(timeoutMs || 5000, () => finish(new Error('连接房主超时')));
    socket.on('connect', () => socket.write(buildFrame(type)));
    socket.on('error', (err) => finish(err));
    socket.on('close', () => {
      if (!settled) finish(new Error('房主提前断开了连接'));
    });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 5) return;
      const bodyLen = buffer.readUInt32BE(1);
      if (buffer.length < 5 + bodyLen) return;
      finish(null, { status: buffer[0], body: buffer.slice(5, 5 + bodyLen) });
    });
  });
}

async function readServerPort(host, port) {
  let lastError = null;
  for (let i = 0; i < 20; i++) {
    try {
      const res = await queryFrame(host, port, 'c:server_port');
      if (res.status === STATUS_OK && res.body.length >= 2) {
        const mcPort = res.body.readUInt16BE(0);
        if (mcPort > 0) return mcPort;
      }
      lastError = new Error('房主还没有开放局域网或服务器');
    } catch (err) {
      lastError = err;
    }
    emit({ status: 'preparing', message: '正在等待房主的服务器就绪…（' + (i + 1) + 's）' });
    await sleep(1000);
  }
  throw lastError || new Error('无法获取房主的服务器端口');
}

/** 创建互通大厅，返回房号与虚拟网络地址 */
async function host(port, username) {
  const mcPort = Number(port);
  if (!Number.isInteger(mcPort) || mcPort < 1 || mcPort > 65535) {
    throw new Error('端口必须是 1-65535 之间的整数');
  }
  stop();
  emit({ status: 'preparing', mode: 'host', progress: 0, message: '正在准备互通大厅…', members: [], memberError: '' });
  selfName = String(username || '').trim() || '我';
  try {
    const dir = await easytier.ensureCore();
    const scfPort = await freePort();
    await startScfServer(scfPort, mcPort);

    const code = generateRoomCode();
    const room = parseRoomCode(code);
    if (!room.ok) throw new Error(room.message);
    const rpcPort = await freePort();
    const args = [
      '--no-tun',
      '--multi-thread',
      '--enable-kcp-proxy',
      '--enable-quic-proxy',
      '--encryption-algorithm', 'aes-gcm',
      '--compression', 'zstd',
      '--network-name', room.networkName,
      '--network-secret', room.networkSecret,
      '--machine-id', machineId,
      '--rpc-portal', '127.0.0.1:' + rpcPort,
      '--private-mode=true',
      '-i', HOST_IP,
      '--hostname', HOST_PREFIX + scfPort,
      '--tcp-whitelist', String(scfPort),
      '--tcp-whitelist', String(mcPort),
      '--udp-whitelist', String(mcPort),
      '-l', 'tcp://0.0.0.0:0',
      '-l', 'udp://0.0.0.0:0'
    ];
    await launch(args, dir);
    emit({
      status: 'running',
      mode: 'host',
      progress: 100,
      message: '大厅已创建，快把房号发给朋友',
      code: room.code,
      address: HOST_IP + ':' + mcPort,
      port: mcPort,
      players: []
    });
    startWatcher(dir, rpcPort, 'host', HOST_IP);
    return { code: room.code, address: HOST_IP + ':' + mcPort, port: mcPort, host: username || '' };
  } catch (err) {
    stop();
    emit({ status: 'error', message: err.message });
    throw err;
  }
}

/** 加入互通大厅，返回本机可直连的地址 */
async function join(code, username) {
  const room = parseRoomCode(code);
  if (!room.ok) throw new Error(room.message);
  stop();
  emit({ status: 'preparing', mode: 'join', progress: 0, message: '正在准备互通大厅…', members: [], memberError: '' });
  selfName = String(username || '').trim() || '我';
  try {
    const dir = await easytier.ensureCore();
    const rpcPort = await freePort();
    const localScfPort = await freePort();
    const localMcPort = await freePort();
    const args = [
      '--no-tun',
      '--multi-thread',
      '--enable-kcp-proxy',
      '--enable-quic-proxy',
      '--encryption-algorithm', 'aes-gcm',
      '--compression', 'zstd',
      '--network-name', room.networkName,
      '--network-secret', room.networkSecret,
      '--machine-id', machineId,
      '--rpc-portal', '127.0.0.1:' + rpcPort,
      '--private-mode=true',
      '-d',
      '--hostname', crypto.randomUUID(),
      '--tcp-whitelist', '0',
      '--udp-whitelist', '0'
    ];
    await launch(args, dir);

    emit({ status: 'preparing', message: '正在通过房号寻找房主…' });
    const target = await findHost(dir, rpcPort);
    await addForward(dir, rpcPort, localScfPort, target.ip, target.scfPort);
    const mcPort = await readServerPort('127.0.0.1', localScfPort);
    await addForward(dir, rpcPort, localMcPort, target.ip, mcPort);

    emit({
      status: 'running',
      mode: 'join',
      progress: 100,
      message: '已加入大厅',
      code: room.code,
      address: '127.0.0.1:' + localMcPort,
      port: localMcPort,
      host: target.ip + ':' + mcPort,
      players: []
    });
    startWatcher(dir, rpcPort, 'member', '');
    return {
      code: room.code,
      address: '127.0.0.1:' + localMcPort,
      port: localMcPort,
      host: target.ip + ':' + mcPort,
      hostName: username || ''
    };
  } catch (err) {
    stop();
    emit({ status: 'error', message: err.message });
    throw err;
  }
}

module.exports = {
  ALPHABET,
  HOST_IP,
  PROTOCOLS,
  configure,
  onStatus,
  getState: () => state,
  parseRoomCode,
  generateRoomCode,
  host,
  join,
  stop,
  refreshMembers,
  // 供单元测试验证协议帧，运行期由 host/join 内部调用
  buildFrame,
  buildResponse,
  startScfServer,
  stopScfServer
};
