'use strict';

const test = require('node:test');
const assert = require('node:assert');
const server = require('../src/core/server');

test('默认 server.properties 写入端口与正版验证', () => {
  const text = server.buildServerProperties({ port: 25566, onlineMode: false });
  assert.match(text, /^server-port=25566$/m);
  assert.match(text, /^online-mode=false$/m);
  assert.match(text, /^motd=BMCL 服务器$/m);
});

test('已存在的配置只更新端口与正版验证，保留其它设置', () => {
  const original = ['motd=我的服务器', 'server-port=25565', 'online-mode=true', 'level-name=world_nether'].join('\n') + '\n';
  const merged = server.mergeServerProperties(original, { port: 30000, onlineMode: false });
  assert.match(merged, /^server-port=30000$/m);
  assert.match(merged, /^online-mode=false$/m);
  assert.match(merged, /^motd=我的服务器$/m);
  assert.match(merged, /^level-name=world_nether$/m);
  assert.equal(merged.match(/server-port=/g).length, 1);
});

test('局域网地址至少包含本机回环地址', () => {
  const addresses = server.lanAddresses(25565);
  assert.ok(addresses.some((item) => item.ip === '127.0.0.1'));
  for (const item of addresses) {
    assert.match(item.address, /:25565$/);
  }
});
