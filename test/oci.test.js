'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const oci = require('../src/core/oci');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bmcl-oci-'));
oci.configure({ dir });

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test('生成的密钥带标准 OpenSSH 公钥与 MD5 指纹', () => {
  const { publicKey, fingerprint } = oci.generateKeyPair();
  assert.match(publicKey, /^-----BEGIN PUBLIC KEY-----/);
  assert.match(fingerprint, /^([0-9A-F]{2}:){15}[0-9A-F]{2}$/);
  const ssh = oci.sshPublicKey(publicKey);
  const parts = ssh.split(' ');
  assert.equal(parts[0], 'ssh-rsa');
  assert.ok(parts[1].length > 300);
  // 公钥要能被 OpenSSH 解析：base64 解出来的开头是 "ssh-rsa" 的长度前缀
  const blob = Buffer.from(parts[1], 'base64');
  assert.equal(blob.readUInt32BE(0), 7);
  assert.equal(blob.subarray(4, 11).toString(), 'ssh-rsa');
});

test('配置保存后不把私钥暴露给界面', () => {
  oci.saveConfig({
    region: ' ap-osaka-1 ',
    tenancy: 'ocid1.tenancy.oc1..aaa',
    user: 'ocid1.user.oc1..bbb',
    fingerprint: 'AA:BB'
  });
  const cfg = oci.getConfig();
  assert.equal(cfg.region, 'ap-osaka-1');
  assert.equal(cfg.tenancy, 'ocid1.tenancy.oc1..aaa');
  assert.equal(cfg.compartmentId, 'ocid1.tenancy.oc1..aaa');
  assert.equal(cfg.privateKey, undefined);
  assert.ok(cfg.hasKey);
  assert.ok(cfg.publicKey.startsWith('-----BEGIN PUBLIC KEY-----'));
});

test('cloud-init 会写入端口、正版验证与开机自启', () => {
  const script = oci.buildCloudInit({
    version: '1.21.4',
    port: 25566,
    memory: 6144,
    onlineMode: true,
    motd: '测试服'
  });
  assert.match(script, /server-port=25566/);
  assert.match(script, /online-mode=true/);
  assert.match(script, /motd=测试服/);
  assert.match(script, /version\/1\.21\.4\/server/);
  assert.match(script, /systemctl enable mc\.service/);
  assert.match(script, /-Xmx6144M/);
  assert.match(script, /openjdk-21-jre-headless/);
});

test('控制台地址带上区域与实例 ID', () => {
  assert.match(oci.consoleUrl('ap-tokyo-1', 'ocid1.instance.oc1..x'), /region=ap-tokyo-1/);
  assert.match(oci.consoleUrl('ap-tokyo-1', 'ocid1.instance.oc1..x'), /ocid1\.instance\.oc1\.\.x/);
  assert.match(oci.profileUrl(), /api-keys/);
});

test('配置不完整时拒绝部署并给出中文提示', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'bmcl-oci-empty-'));
  oci.configure({ dir: empty });
  await assert.rejects(oci.deploy({ version: '1.21.4' }), /配置不完整/);
  fs.rmSync(empty, { recursive: true, force: true });
  oci.configure({ dir });
});
