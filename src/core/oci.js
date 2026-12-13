'use strict';

/**
 * Oracle Cloud（OCI）自动开服。
 *
 * 只调用 Oracle 官方 REST API：校验账号 → 准备虚拟网络（VCN / 网关 / 路由 / 安全列表 / 子网）
 * → 选 Ubuntu ARM 镜像 → 创建 Always Free A1 实例 → 等待运行 → 取公网 IP。
 * 实例首次启动时用 cloud-init 自动装 Java、下载官方服务端、写好配置并注册 systemd 开机自启。
 *
 * 私钥只保存在本机 userData/oci.json，不会上传到任何第三方。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const net = require('node:net');

const API_VERSION = '/20160918';
const INSTANCE_NAME = 'bmcl-server';
const VCN_NAME = 'bmcl-vcn';
const SUBNET_NAME = 'bmcl-subnet';
const USER_AGENT = 'fft1145-bmcl-launcher';

/** 支持开服的常用区域（Always Free 额度在账号的「主区域」生效，请选注册时的区域） */
const REGIONS = [
  { id: 'ap-osaka-1', name: '日本 · 大阪' },
  { id: 'ap-tokyo-1', name: '日本 · 东京' },
  { id: 'ap-seoul-1', name: '韩国 · 首尔' },
  { id: 'ap-singapore-1', name: '新加坡' },
  { id: 'ap-singapore-2', name: '新加坡（二号）' },
  { id: 'ap-hyderabad-1', name: '印度 · 海得拉巴' },
  { id: 'ap-mumbai-1', name: '印度 · 孟买' },
  { id: 'ap-melbourne-1', name: '澳大利亚 · 墨尔本' },
  { id: 'ap-sydney-1', name: '澳大利亚 · 悉尼' },
  { id: 'us-ashburn-1', name: '美国 · 阿什本' },
  { id: 'us-phoenix-1', name: '美国 · 凤凰城' },
  { id: 'us-sanjose-1', name: '美国 · 圣何塞' },
  { id: 'ca-toronto-1', name: '加拿大 · 多伦多' },
  { id: 'ca-montreal-1', name: '加拿大 · 蒙特利尔' },
  { id: 'uk-london-1', name: '英国 · 伦敦' },
  { id: 'eu-frankfurt-1', name: '德国 · 法兰克福' },
  { id: 'eu-amsterdam-1', name: '荷兰 · 阿姆斯特丹' },
  { id: 'eu-zurich-1', name: '瑞士 · 苏黎世' },
  { id: 'eu-stockholm-1', name: '瑞典 · 斯德哥尔摩' },
  { id: 'eu-marseille-1', name: '法国 · 马赛' },
  { id: 'eu-milan-1', name: '意大利 · 米兰' },
  { id: 'eu-madrid-1', name: '西班牙 · 马德里' },
  { id: 'eu-paris-1', name: '法国 · 巴黎' },
  { id: 'sa-saopaulo-1', name: '巴西 · 圣保罗' },
  { id: 'sa-santiago-1', name: '智利 · 圣地亚哥' },
  { id: 'me-jeddah-1', name: '沙特 · 吉达' },
  { id: 'me-dubai-1', name: '阿联酋 · 迪拜' },
  { id: 'il-jerusalem-1', name: '以色列 · 耶路撒冷' },
  { id: 'af-johannesburg-1', name: '南非 · 约翰内斯堡' }
];

let baseDir = '';
let cancelled = false;
let deploying = false;
let state = {
  status: 'idle',
  message: '',
  progress: 0,
  region: '',
  version: '',
  instanceId: '',
  publicIp: '',
  address: '',
  consoleUrl: ''
};
const listeners = new Set();
const logListeners = new Set();

class CancelledError extends Error {
  constructor() {
    super('已取消部署');
    this.name = 'CancelledError';
  }
}

function configure(options = {}) {
  if (options.dir) baseDir = options.dir;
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

function checkCancel() {
  if (cancelled) throw new CancelledError();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ===== 配置 ===== */

function configFile() {
  return path.join(baseDir || process.cwd(), 'oci.json');
}

function loadRaw() {
  try {
    const text = fs.readFileSync(configFile(), 'utf8');
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function saveRaw(data) {
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* Windows 上不支持，忽略 */ }
}

function clean(value) {
  return String(value == null ? '' : value).trim();
}

/** 给界面用的配置（不含私钥） */
function getConfig() {
  const cfg = loadRaw();
  return {
    region: clean(cfg.region),
    tenancy: clean(cfg.tenancy),
    user: clean(cfg.user),
    fingerprint: clean(cfg.fingerprint),
    compartmentId: clean(cfg.compartmentId) || clean(cfg.tenancy),
    hasKey: !!cfg.privateKey,
    publicKey: clean(cfg.publicKey),
    regions: REGIONS
  };
}

function saveConfig(patch = {}) {
  const cfg = loadRaw();
  for (const key of ['region', 'tenancy', 'user', 'fingerprint', 'compartmentId', 'privateKey', 'publicKey']) {
    if (patch[key] === undefined) continue;
    cfg[key] = clean(patch[key]);
  }
  saveRaw(cfg);
  return getConfig();
}

/** 生成 2048 位 RSA 密钥对，算出 OCI 要求的 MD5 指纹（DER 编码，全大写冒号分隔） */
function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  const der = crypto.createPublicKey(publicKey).export({ type: 'spki', format: 'der' });
  const md5 = crypto.createHash('md5').update(der).digest('hex').toUpperCase();
  const fingerprint = md5.match(/.{2}/g).join(':');
  const cfg = loadRaw();
  cfg.publicKey = publicKey;
  cfg.privateKey = privateKey;
  cfg.fingerprint = fingerprint;
  saveRaw(cfg);
  return { publicKey, fingerprint };
}

/** OpenSSH 格式公钥（ssh-rsa AAAA... bmcl），用于实例的 ssh_authorized_keys */
function sshPublicKey(pem) {
  const jwk = crypto.createPublicKey(pem).export({ format: 'jwk' });
  const mpint = (b64url) => {
    let buf = Buffer.from(b64url, 'base64url');
    while (buf.length > 0 && buf[0] === 0) buf = buf.subarray(1);
    if (buf.length === 0) return Buffer.from([0, 0, 0, 0]);
    if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0]), buf]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(buf.length, 0);
    return Buffer.concat([head, buf]);
  };
  const type = Buffer.from('ssh-rsa');
  const typeLen = Buffer.alloc(4);
  typeLen.writeUInt32BE(type.length, 0);
  const blob = Buffer.concat([typeLen, type, mpint(jwk.e), mpint(jwk.n)]);
  return 'ssh-rsa ' + blob.toString('base64') + ' bmcl';
}

function requireConfig() {
  const cfg = loadRaw();
  const missing = [];
  if (!clean(cfg.region)) missing.push('区域');
  if (!clean(cfg.tenancy)) missing.push('租户 OCID');
  if (!clean(cfg.user)) missing.push('用户 OCID');
  if (!clean(cfg.fingerprint)) missing.push('指纹');
  if (!clean(cfg.privateKey)) missing.push('私钥（点击「生成密钥」）');
  if (missing.length) {
    throw new Error('Oracle Cloud 配置不完整：缺少 ' + missing.join('、'));
  }
  const region = clean(cfg.region);
  if (!/^[a-z]{2,3}-[a-z]+-\d$/.test(region)) {
    throw new Error('区域格式不正确，例如 ap-osaka-1');
  }
  return {
    region,
    tenancy: clean(cfg.tenancy),
    user: clean(cfg.user),
    fingerprint: clean(cfg.fingerprint),
    compartmentId: clean(cfg.compartmentId) || clean(cfg.tenancy),
    privateKey: cfg.privateKey,
    publicKey: cfg.publicKey || ''
  };
}

/* ===== 请求签名 ===== */

function endpointHost(region) {
  return 'iaas.' + region + '.oraclecloud.com';
}

function encodeQuery(params) {
  const usp = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === '') continue;
    usp.set(key, String(value));
  }
  const text = usp.toString().replace(/\+/g, '%20');
  return text ? '?' + text : '';
}

/**
 * 调 Oracle REST API。
 * 返回 { status, data }；HTTP 错误会抛出带 OCI code/message 的异常，
 * opts.allow404 为 true 时 404 直接返回 null。
 */
function api(cfg, method, apiPath, params, body, opts = {}) {
  const query = encodeQuery(params);
  const target = API_VERSION + apiPath + query;
  const host = endpointHost(cfg.region);
  const payload = body === undefined || body === null ? '' : JSON.stringify(body);
  const date = new Date().toUTCString();
  const headers = { date, host, 'user-agent': USER_AGENT };
  const names = ['date', '(request-target)', 'host'];
  const lines = [
    'date: ' + date,
    '(request-target): ' + method.toLowerCase() + ' ' + target,
    'host: ' + host
  ];
  if (method === 'POST' || method === 'PUT') {
    const sha = crypto.createHash('sha256').update(payload).digest('base64');
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(Buffer.byteLength(payload));
    headers['x-content-sha256'] = sha;
    names.push('content-length', 'content-type', 'x-content-sha256');
    lines.push('content-length: ' + headers['content-length']);
    lines.push('content-type: application/json');
    lines.push('x-content-sha256: ' + sha);
  }
  let signature;
  try {
    signature = crypto.sign('sha256', Buffer.from(lines.join('\n')), cfg.privateKey).toString('base64');
  } catch {
    throw new Error('私钥格式不正确，请重新点击「生成密钥」');
  }
  headers.authorization = 'Signature version="1",keyId="' +
    cfg.tenancy + '/' + cfg.user + '/' + cfg.fingerprint +
    '",algorithm="rsa-sha256",headers="' + names.join(' ') + '",signature="' + signature + '"';
  if (payload) headers['content-length'] = String(Buffer.byteLength(payload));

  return new Promise((resolve, reject) => {
    const req = https.request({
      method,
      hostname: host,
      path: target,
      headers,
      timeout: 30000
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; if (text.length > 8 * 1024 * 1024) req.destroy(); });
      res.on('end', () => {
        let data = null;
        if (text) {
          try { data = JSON.parse(text); } catch { data = { message: text.slice(0, 400) }; }
        }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ status: res.statusCode, data });
          return;
        }
        if (res.statusCode === 404 && opts.allow404) {
          resolve(null);
          return;
        }
        const code = (data && data.code) || '';
        const message = (data && data.message) || ('HTTP ' + res.statusCode);
        const err = new Error(message);
        err.status = res.statusCode;
        err.code = code;
        reject(err);
      });
    });
    req.on('timeout', () => req.destroy(new Error('连接 Oracle API 超时，请检查网络或代理')));
    req.on('error', (err) => {
      if (/certificate|self.signed/i.test(err.message)) {
        reject(new Error('访问 Oracle API 失败：' + err.message + '（请关闭抓包/代理的证书拦截）'));
      } else {
        reject(new Error('访问 Oracle API 失败：' + err.message));
      }
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function friendlyError(err) {
  const code = err && err.code;
  if (code === 'NotAuthenticated' || err.status === 401) {
    return new Error('Oracle 账号校验失败：请检查租户 OCID、用户 OCID、指纹与私钥是否匹配');
  }
  if (code === 'NotAuthorizedOrNotFound' || err.status === 404) {
    return new Error('Oracle 资源不存在或没有权限：请确认 OCID 属于当前账号，且在该区域可用');
  }
  if (code === 'TooManyRequests' || err.status === 429) {
    return new Error('请求过于频繁，请稍后再试');
  }
  if (code === 'LimitExceeded' || /limit/i.test(err.message || '')) {
    return new Error('超出 Always Free 额度：请检查是否已有其它 A1 实例或配额已用完');
  }
  return err;
}

async function call(cfg, method, apiPath, params, body, opts) {
  try {
    return await api(cfg, method, apiPath, params, body, opts);
  } catch (err) {
    throw friendlyError(err);
  }
}

/* ===== 业务接口 ===== */

async function test(cfg) {
  const config = cfg || requireConfig();
  emitLog('正在验证 Oracle Cloud 账号…');
  const res = await call(config, 'GET', '/instances', {
    compartmentId: config.compartmentId,
    limit: 1
  });
  const list = (res && res.data) || [];
  emitLog('账号验证通过（区域 ' + config.region + '，可读取 ' + list.length + ' 台实例）', 'ok');
  return { ok: true, region: config.region, instances: list.length };
}

async function availabilityDomains(cfg) {
  const res = await call(cfg, 'GET', '/availabilityDomains', { compartmentId: cfg.compartmentId });
  const list = ((res && res.data) || []).map((item) => item.name).filter(Boolean);
  if (!list.length) throw new Error('该区域没有可用的可用性域');
  return list;
}

async function ensureNetwork(cfg) {
  emit({ status: 'network', message: '正在准备虚拟网络…', progress: 12 });
  emitLog('检查虚拟网络（VCN）…');

  let vcn = null;
  const vcns = (await call(cfg, 'GET', '/vcns', { compartmentId: cfg.compartmentId, limit: 100 })).data || [];
  vcn = vcns.find((item) => item.displayName === VCN_NAME && item.lifecycleState !== 'TERMINATED');
  if (!vcn) {
    emitLog('未找到 ' + VCN_NAME + '，正在创建 10.0.0.0/16 的虚拟网络');
    const created = await call(cfg, 'POST', '/vcns', null, {
      compartmentId: cfg.compartmentId,
      cidrBlock: '10.0.0.0/16',
      displayName: VCN_NAME,
      dnsLabel: 'bmclvcn'
    });
    vcn = created.data;
    emitLog('虚拟网络已创建：' + vcn.id);
  } else {
    emitLog('复用已有的虚拟网络');
  }
  const vcnId = vcn.id;

  // 互联网网关
  const gateways = (await call(cfg, 'GET', '/internetGateways', {
    compartmentId: cfg.compartmentId, vcnId, limit: 100
  })).data || [];
  let igw = gateways.find((item) => item.enabled && item.lifecycleState === 'AVAILABLE');
  if (!igw) {
    emitLog('正在创建互联网网关…');
    igw = (await call(cfg, 'POST', '/internetGateways', null, {
      compartmentId: cfg.compartmentId,
      vcnId,
      displayName: 'bmcl-igw',
      isEnabled: true
    })).data;
  }

  // 路由表：0.0.0.0/0 → 互联网网关
  let routeTable = null;
  const routeTables = (await call(cfg, 'GET', '/routeTables', {
    compartmentId: cfg.compartmentId, vcnId, limit: 100
  })).data || [];
  routeTable = routeTables.find((item) => item.lifecycleState === 'AVAILABLE' &&
    (item.displayName === 'Default Route Table for ' + VCN_NAME || item.displayName === VCN_NAME ||
      item.displayName === 'bmcl-rt')) || routeTables[0];
  if (routeTable) {
    const current = routeTable.routeRules || [];
    const existing = current.find((rule) => rule.destination === '0.0.0.0/0');
    if (!existing || existing.networkEntityId !== igw.id) {
      const rules = current.filter((rule) => rule.destination !== '0.0.0.0/0');
      rules.push({ destination: '0.0.0.0/0', destinationType: 'CIDR_BLOCK', networkEntityId: igw.id });
      emitLog('正在把默认路由指向互联网网关…');
      routeTable = (await call(cfg, 'PUT', '/routeTables/' + routeTable.id, null, {
        routeRules: rules
      })).data;
    }
  }

  // 安全列表：放行 22 与 MC 端口
  let securityList = null;
  const lists = (await call(cfg, 'GET', '/securityLists', {
    compartmentId: cfg.compartmentId, vcnId, limit: 100
  })).data || [];
  securityList = lists.find((item) => item.lifecycleState === 'AVAILABLE' &&
    /default/i.test(item.displayName || '')) || lists[0];
  if (securityList) {
    securityList = await ensureSecurityRules(cfg, securityList);
  }

  // 子网
  let subnet = null;
  const subnets = (await call(cfg, 'GET', '/subnets', {
    compartmentId: cfg.compartmentId, vcnId, limit: 100
  })).data || [];
  subnet = subnets.find((item) => item.displayName === SUBNET_NAME && item.lifecycleState !== 'TERMINATED');
  if (!subnet) {
    emitLog('正在创建子网 10.0.1.0/24…');
    subnet = (await call(cfg, 'POST', '/subnets', null, {
      compartmentId: cfg.compartmentId,
      vcnId,
      cidrBlock: '10.0.1.0/24',
      displayName: SUBNET_NAME,
      dnsLabel: 'bmclsub',
      routeTableId: routeTable ? routeTable.id : undefined,
      securityListIds: securityList ? [securityList.id] : undefined
    })).data;
  } else if (securityList && !(subnet.securityListIds || []).includes(securityList.id)) {
    subnet = (await call(cfg, 'PUT', '/subnets/' + subnet.id, null, {
      securityListIds: [securityList.id]
    })).data;
  }

  emitLog('虚拟网络已就绪', 'ok');
  return { vcnId, subnetId: subnet.id };
}

async function ensureSecurityRules(cfg, securityList) {
  const port = Number(state.port) || 25565;
  const wanted = [
    { protocol: '6', source: '0.0.0.0/0', sourceType: 'CIDR_BLOCK', isStateless: false,
      description: 'SSH', tcpOptions: { destinationPortRange: { min: 22, max: 22 } } },
    { protocol: '6', source: '0.0.0.0/0', sourceType: 'CIDR_BLOCK', isStateless: false,
      description: 'Minecraft', tcpOptions: { destinationPortRange: { min: port, max: port } } }
  ];
  const exists = (rule) => {
    if (rule.protocol !== '6') return false;
    if (rule.source !== '0.0.0.0/0') return false;
    const range = rule.tcpOptions && rule.tcpOptions.destinationPortRange;
    if (!range) return false;
    return wanted.some((item) => {
      const target = item.tcpOptions.destinationPortRange;
      return Number(range.min) <= target.min && Number(range.max) >= target.max;
    });
  };
  const ingress = (securityList.ingressSecurityRules || []).slice();
  let changed = false;
  for (const rule of wanted) {
    if (!ingress.some(exists)) {
      ingress.push(rule);
      changed = true;
    }
  }
  const egress = (securityList.egressSecurityRules || []).length
    ? securityList.egressSecurityRules
    : [{ protocol: 'all', destination: '0.0.0.0/0', destinationType: 'CIDR_BLOCK', isStateless: false }];
  if (!changed) return securityList;
  emitLog('正在安全列表放行 22 与 ' + port + ' 端口…');
  const res = await call(cfg, 'PUT', '/securityLists/' + securityList.id, null, {
    ingressSecurityRules: ingress,
    egressSecurityRules: egress
  });
  return res.data;
}

/** 选最近可用的 Ubuntu 镜像，优先 24.04，其次 22.04 */
async function pickImage(cfg) {
  emit({ status: 'image', message: '正在挑选 Ubuntu 镜像…', progress: 26 });
  const res = await call(cfg, 'GET', '/images', {
    compartmentId: cfg.compartmentId,
    operatingSystem: 'Canonical Ubuntu',
    shape: 'VM.Standard.A1.Flex',
    sortBy: 'TIMECREATED',
    sortOrder: 'DESC',
    limit: 100
  });
  const list = (res && res.data) || [];
  const usable = list.filter((item) => item.lifecycleState === 'AVAILABLE');
  const pool = usable.length ? usable : list;
  const pick = pool.find((item) => /24\.04/.test(item.displayName || '')) ||
    pool.find((item) => /22\.04/.test(item.displayName || '')) ||
    pool[0];
  if (!pick) throw new Error('该区域没有找到 Ubuntu ARM 镜像，请换一个区域试试');
  emitLog('使用镜像：' + pick.displayName);
  return pick;
}

/** 版本 → 需要的 Java 大版本（1.20.5 起需要 21） */
function javaMajorFor(version) {
  const match = /^1\.(\d+)(?:\.(\d+))?/.exec(version);
  if (!match) return 21;
  const minor = Number(match[1]);
  const patch = Number(match[2] || 0);
  if (minor > 20 || (minor === 20 && patch >= 5)) return 21;
  return 17;
}

function assertVersion(version) {
  const match = /^1\.(\d+)/.exec(version);
  if (match && Number(match[1]) < 18) {
    throw new Error('云开服仅支持 1.18 及以上版本（需要新版 Java），' + version + ' 请用本地开服');
  }
}

function buildServerProperties(options) {
  const port = Number(options.port) || 25565;
  return [
    'motd=' + (options.motd || 'BMCL Oracle Server'),
    'server-port=' + port,
    'online-mode=' + (options.onlineMode ? 'true' : 'false'),
    'max-players=' + (Number(options.maxPlayers) || 20),
    'gamemode=survival',
    'difficulty=easy',
    'pvp=true',
    'allow-flight=true',
    'enable-command-block=true',
    'spawn-protection=0',
    'view-distance=6',
    'simulation-distance=4',
    'level-name=world',
    'enable-rcon=false',
    'enable-query=false'
  ].join('\n') + '\n';
}

/** 首次启动时自动装环境并开服的脚本（systemd 托管，开机自启） */
function buildCloudInit(options) {
  const version = options.version;
  const port = Number(options.port) || 25565;
  const memory = Number(options.memory) || 8192;
  const javaMajor = javaMajorFor(version);
  const props = buildServerProperties(options);
  return `#!/bin/bash
set -euo pipefail
exec > /var/log/bmcl-init.log 2>&1
export DEBIAN_FRONTEND=noninteractive
echo "[bmcl] cloud-init start"
apt-get update -y
apt-get install -y curl ca-certificates

install_java() {
  if command -v java >/dev/null 2>&1; then return 0; fi
  if apt-get install -y openjdk-${javaMajor}-jre-headless; then return 0; fi
  ARCH="$(uname -m)"
  case "$ARCH" in
    aarch64|arm64) ADOPT_ARCH=aarch64 ;;
    *) ADOPT_ARCH=x64 ;;
  esac
  mkdir -p /opt/jre
  curl -fL --retry 5 --retry-delay 5 -o /tmp/jre.tar.gz \
    "https://api.adoptium.net/v3/binary/latest/${javaMajor}/ga/linux/\${ADOPT_ARCH}/jre/hotspot/normal/eclipse"
  tar -xzf /tmp/jre.tar.gz -C /opt/jre --strip-components=1
  ln -sf /opt/jre/bin/java /usr/local/bin/java
}
install_java

mkdir -p /opt/mc
cd /opt/mc
if [ ! -s server.jar ]; then
  for i in 1 2 3 4 5; do
    curl -fL --retry 3 --retry-delay 5 -o server.jar \
      "https://bmclapi2.bangbang93.com/version/${version}/server" && break
    sleep 5
  done
fi
[ -s server.jar ] || { echo "[bmcl] server.jar download failed"; exit 1; }

echo "eula=true" > eula.txt
cat > server.properties <<'PROPS'
${props}PROPS

JAVA_BIN="$(command -v java || true)"
[ -n "$JAVA_BIN" ] || JAVA_BIN=/usr/local/bin/java

iptables -I INPUT -p tcp --dport ${port} -j ACCEPT || true
iptables -I INPUT -p tcp --dport 22 -j ACCEPT || true
if command -v netfilter-persistent >/dev/null 2>&1; then netfilter-persistent save || true
elif [ -d /etc/iptables ]; then iptables-save > /etc/iptables/rules.v4 || true
fi
if command -v ufw >/dev/null 2>&1; then ufw allow ${port}/tcp || true; fi

cat > /etc/systemd/system/mc.service <<SERVICE
[Unit]
Description=BMCL Minecraft Server (${version})
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/mc
ExecStart=$JAVA_BIN -Xms${Math.round(memory / 2)}M -Xmx${memory}M -jar /opt/mc/server.jar nogui
Restart=on-failure
RestartSec=15
User=root
SuccessExitStatus=0 143

[Install]
WantedBy=multi-user.target
SERVICE

systemctl daemon-reload
systemctl enable mc.service
systemctl restart mc.service
echo "[bmcl] ready" > /opt/mc/.bmcl-ready
echo "[bmcl] cloud-init done"
`;
}

async function findInstance(cfg) {
  const res = await call(cfg, 'GET', '/instances', { compartmentId: cfg.compartmentId, limit: 100 });
  const list = (res && res.data) || [];
  return list.find((item) => item.displayName === INSTANCE_NAME &&
    item.lifecycleState !== 'TERMINATED') || null;
}

async function launch(cfg, options, subnetId, imageId) {
  const ads = await availabilityDomains(cfg);
  emitLog('可用性域：' + ads.join('、'));
  const body = {
    compartmentId: cfg.compartmentId,
    displayName: INSTANCE_NAME,
    shape: 'VM.Standard.A1.Flex',
    shapeConfig: { ocpus: 2, memoryInGBs: 12 },
    sourceDetails: { sourceType: 'image', imageId, bootVolumeSizeInGBs: 50 },
    createVnicDetails: {
      subnetId,
      assignPublicIp: true,
      displayName: 'bmcl-vnic'
    },
    metadata: {
      ssh_authorized_keys: sshPublicKey(cfg.publicKey),
      user_data: Buffer.from(buildCloudInit(options), 'utf8').toString('base64')
    }
  };

  let lastError = null;
  for (let round = 0; round < 3; round += 1) {
    for (const ad of ads) {
      checkCancel();
      emitLog('正在 ' + ad + ' 创建实例（2 OCPU / 12 GB / 50 GB）…');
      try {
        const res = await call(cfg, 'POST', '/instances', null, { ...body, availabilityDomain: ad });
        emitLog('实例已提交，正在等待 Oracle 分配资源…', 'ok');
        return res.data;
      } catch (err) {
        lastError = err;
        const capacity = /capacity|out of host|internalerror/i.test((err.code || '') + ' ' + (err.message || ''));
        if (!capacity) throw err;
        emitLog(ad + ' 暂时没有免费额度（容量不足），换一个可用性域重试', 'warn');
        await sleep(8000);
      }
    }
    if (round < 2) {
      emitLog('本轮所有可用性域都满了，30 秒后重试…', 'warn');
      await sleep(30000);
    }
  }
  throw new Error('创建实例失败：' + ((lastError && lastError.message) || '免费容量不足，请稍后再试或换区域'));
}

async function waitRunning(cfg, instanceId) {
  emit({ status: 'waiting', message: '等待实例启动…', progress: 55 });
  const started = Date.now();
  let lastState = '';
  while (Date.now() - started < 12 * 60 * 1000) {
    checkCancel();
    const res = await call(cfg, 'GET', '/instances/' + instanceId);
    const data = res.data || {};
    if (data.lifecycleState !== lastState) {
      lastState = data.lifecycleState;
      emitLog('实例状态：' + lastState);
      const progress = lastState === 'PROVISIONING' ? 62 : lastState === 'STARTING' ? 72 : 80;
      emit({ progress });
    }
    if (lastState === 'RUNNING') return data;
    if (lastState === 'TERMINATED' || lastState === 'TERMINATING') {
      throw new Error('实例已被终止，请到 Oracle 控制台查看原因');
    }
    await sleep(8000);
  }
  throw new Error('等待实例运行超时，请稍后到 Oracle 控制台查看');
}

async function publicIpOf(cfg, instanceId) {
  emit({ status: 'network', message: '正在获取公网 IP…', progress: 85 });
  const res = await call(cfg, 'GET', '/vnicAttachments', {
    compartmentId: cfg.compartmentId,
    instanceId,
    limit: 20
  });
  const attachments = (res && res.data) || [];
  for (const item of attachments) {
    if (!item.vnicId) continue;
    const vnic = await call(cfg, 'GET', '/vnics/' + item.vnicId);
    const ip = vnic && vnic.data && vnic.data.publicIp;
    if (ip) return ip;
  }
  throw new Error('实例没有拿到公网 IP，请检查子网是否允许分配公网 IP');
}

/** 每 10 秒探测一次服务端端口，确认真的起来了 */
async function waitPort(ip, port) {
  emit({ status: 'booting', message: '正在等待服务端自动安装并启动（首次约 3-8 分钟）…', progress: 90 });
  const started = Date.now();
  while (Date.now() - started < 10 * 60 * 1000) {
    checkCancel();
    const ok = await new Promise((resolve) => {
      const socket = net.connect({ host: ip, port, timeout: 4000 });
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('timeout', () => { socket.destroy(); resolve(false); });
      socket.once('error', () => { socket.destroy(); resolve(false); });
    });
    if (ok) return true;
    await sleep(10000);
  }
  return false;
}

function consoleUrl(region, instanceId) {
  const base = 'https://cloud.oracle.com/compute/instances';
  const query = '?region=' + encodeURIComponent(region || '');
  return instanceId ? base + '/' + encodeURIComponent(instanceId) + query : base + query;
}

/** Oracle 控制台的「我的资料 → API 密钥」页面，用户在这里添加公钥 */
function profileUrl() {
  return 'https://cloud.oracle.com/identity/domains/my-profile/api-keys';
}

async function deploy(options = {}) {
  if (deploying) throw new Error('正在部署中，请等待当前任务结束');
  const cfg = requireConfig();
  const version = clean(options.version);
  if (!/^[0-9][0-9A-Za-z._-]*$/.test(version)) throw new Error('请先选择要开服的游戏版本');
  assertVersion(version);
  const port = Number(options.port) || 25565;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须是 1-65535 之间的整数');
  const memory = Math.min(10240, Math.max(1024, Number(options.memory) || 8192));

  deploying = true;
  cancelled = false;
  state = {
    status: 'preparing',
    message: '开始部署…',
    progress: 0,
    region: cfg.region,
    version,
    port,
    instanceId: '',
    publicIp: '',
    address: '',
    consoleUrl: consoleUrl(cfg.region)
  };
  emit(state);
  emitLog('目标区域：' + cfg.region + ' · 版本 ' + version + ' · 端口 ' + port + ' · 内存 ' + memory + ' MB');

  try {
    await test(cfg);
    checkCancel();
    emit({ progress: 6, message: '账号验证通过' });

    const { subnetId } = await ensureNetwork(cfg);
    checkCancel();

    const image = await pickImage(cfg);
    checkCancel();

    let instance = await findInstance(cfg);
    if (instance) {
      emitLog('检测到已有实例（' + instance.lifecycleState + '），直接复用；如需换版本请到控制台重装', 'ok');
      if (instance.lifecycleState === 'STOPPED') {
        emitLog('实例已停止，正在开机…');
        await call(cfg, 'POST', '/instances/' + instance.id + '/actions', null, { action: 'START' });
      }
    } else {
      emit({ status: 'instance', message: '正在创建免费云服务器…', progress: 38 });
      instance = await launch(cfg, { version, port, memory, onlineMode: !!options.onlineMode, motd: options.motd }, subnetId, image.id);
    }
    checkCancel();

    emit({ instanceId: instance.id, consoleUrl: consoleUrl(cfg.region, instance.id) });
    await waitRunning(cfg, instance.id);
    checkCancel();

    const ip = await publicIpOf(cfg, instance.id);
    emit({
      publicIp: ip,
      address: ip + ':' + port,
      message: '实例已就绪，等待服务端自动开服…',
      progress: 88
    });
    emitLog('公网 IP：' + ip + '，端口 ' + port, 'ok');

    const ready = await waitPort(ip, port);
    if (ready) {
      emit({ status: 'ready', message: '服务器已开服', progress: 100 });
      emitLog('服务器已就绪，把 ' + ip + ':' + port + ' 发给朋友即可加入', 'ok');
    } else {
      emit({
        status: 'ready',
        message: '实例已运行，服务端可能仍在安装（多等几分钟再试）',
        progress: 100
      });
      emitLog('暂时还没检测到 ' + port + ' 端口，首次安装较慢，请稍后重试连接', 'warn');
    }
    return {
      ok: true,
      region: cfg.region,
      instanceId: instance.id,
      publicIp: ip,
      address: ip + ':' + port,
      consoleUrl: consoleUrl(cfg.region, instance.id)
    };
  } catch (err) {
    if (err instanceof CancelledError) {
      emit({ status: 'cancelled', message: '已取消部署' });
      emitLog('部署已取消', 'warn');
      return { ok: false, cancelled: true };
    }
    emit({ status: 'error', message: err.message || '部署失败' });
    emitLog('部署失败：' + (err.message || '未知错误'), 'error');
    throw err;
  } finally {
    deploying = false;
  }
}

function cancel() {
  if (!deploying) return { ok: true, idle: true };
  cancelled = true;
  emit({ message: '正在取消…' });
  return { ok: true };
}

module.exports = {
  configure,
  onStatus,
  onLog,
  getState: () => state,
  getConfig,
  saveConfig,
  generateKeyPair,
  sshPublicKey,
  test,
  deploy,
  cancel,
  consoleUrl,
  profileUrl,
  listRegions: () => REGIONS,
  buildCloudInit
};
