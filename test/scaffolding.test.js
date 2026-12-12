'use strict';

const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const scaffolding = require('../src/core/scaffolding');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function query(port, type, body) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let buffer = Buffer.alloc(0);
    socket.setTimeout(3000, () => { socket.destroy(); reject(new Error('超时')); });
    socket.on('connect', () => socket.write(scaffolding.buildFrame(type, body)));
    socket.on('error', reject);
    socket.on('close', () => { if (!buffer.length) reject(new Error('连接关闭')); });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 5) return;
      const bodyLen = buffer.readUInt32BE(1);
      if (buffer.length < 5 + bodyLen) return;
      socket.destroy();
      resolve({ status: buffer[0], body: buffer.slice(5, 5 + bodyLen) });
    });
  });
}

test('生成的房号格式正确且能解析回自身', () => {
  for (let i = 0; i < 30; i++) {
    const code = scaffolding.generateRoomCode();
    assert.match(code, /^U\/([0-9A-Z]{4}-){3}[0-9A-Z]{4}$/);
    const parsed = scaffolding.parseRoomCode(code);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.code, code);
    assert.equal(parsed.payload, code.slice(2));
    assert.equal(parsed.networkName, 'scaffolding-mc-' + parsed.payload.slice(0, 9));
    assert.equal(parsed.networkSecret, parsed.payload.slice(10));
  }
});

test('解析时接受小写与不带 U/ 前缀的房号', () => {
  const code = scaffolding.generateRoomCode();
  const parsed = scaffolding.parseRoomCode(code.slice(2).toLowerCase());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.code, code);
});

test('房号数值必须能被 7 整除', () => {
  const bad = scaffolding.parseRoomCode('U/0000-0000-0000-0001');
  assert.equal(bad.ok, false);
  assert.match(bad.message, /校验失败/);
});

test('格式错误会被拒绝', () => {
  for (const input of ['', 'ABC', 'U/1234-5678-9012', 'U/####-####-####-####']) {
    const parsed = scaffolding.parseRoomCode(input);
    assert.equal(parsed.ok, false);
  }
});

test('同一随机序列可稳定生成合法房号', () => {
  let seed = 1;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const code = scaffolding.generateRoomCode(random);
  assert.equal(scaffolding.parseRoomCode(code).ok, true);
});

test('房主协议服务返回服务器端口并回显 ping', async () => {
  const port = await freePort();
  await scaffolding.startScfServer(port, 25565);
  try {
    const res = await query(port, 'c:server_port');
    assert.equal(res.status, 0);
    assert.equal(res.body.readUInt16BE(0), 25565);

    const ping = await query(port, 'c:ping', Buffer.from('hello'));
    assert.equal(ping.status, 0);
    assert.equal(ping.body.toString(), 'hello');

    const protocols = await query(port, 'c:protocols');
    assert.equal(protocols.status, 0);
    assert.match(protocols.body.toString(), /c:server_port/);
  } finally {
    scaffolding.stopScfServer();
  }
});

test('服务器未就绪时协议返回状态 32', async () => {
  const port = await freePort();
  await scaffolding.startScfServer(port, 0);
  try {
    const res = await query(port, 'c:server_port');
    assert.equal(res.status, 32);
    assert.equal(res.body.length, 0);
  } finally {
    scaffolding.stopScfServer();
  }
});
