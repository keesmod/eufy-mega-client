import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createHmac } from 'node:crypto';
import { MegaCloud } from '../dist/cloud.js';
import { megaDecryptBody, megaEncryptBody, presetDecrypt, presetEncrypt } from '../dist/crypto.js';
import { recordingFrames } from '../dist/recording-frames.js';
import { activeHomeBase2Inventory } from './fixtures/homebase2.mjs';
import { cloudFixture } from './fixtures/mega-cloud.mjs';
import { sampleFrames } from './fixtures/recording-frames.mjs';

const inventory = activeHomeBase2Inventory();
const station = inventory.at(-1),
  camera = inventory[0];
station.member.admin_user_id = 'fixture-user';
const service = 'https://security-app-eu.eufylife.com';
const preset = '118c12c81e211149304bd70a0c071d01';
const keyId = 19;

async function fixture(t, enabled = true) {
  const f = cloudFixture({ inventory }),
    calls = [];
  let shared;
  const responses = {};
  const reply = (data) => new Response(JSON.stringify(data));
  const options = {
    ...f.options,
    homeBase2Playback: enabled,
    fetch: async (url, init) => {
      if (!url.startsWith(service)) return f.options.fetch(url, init);
      calls.push(url);
      const h = init.headers;
      assert.equal(h.authorization, 'secret-auth-token');
      assert.equal(init.redirect, 'error');
      assert.equal(init.method, 'POST');
      const bootstrap = url === service + '/v3/openapi/oauth/key/exchange';
      const message = bootstrap ? JSON.parse(init.body).client_public_key : init.body;
      const signature = createHmac('sha256', bootstrap ? preset : shared.slice(0, 32))
        .update([h['x-request-ts'], h['x-request-once'], message].join('+'))
        .digest('hex');
      assert.equal(h['x-signature'], signature);
      if (bootstrap) {
        const server = createECDH('prime256v1');
        server.generateKeys();
        shared = server
          .computeSecret(Buffer.from(presetDecrypt(message, preset), 'hex'))
          .toString('hex');
        responses.afterHandshake?.();
        return reply({
          code: 0,
          data: { server_public_key: presetEncrypt(server.getPublicKey('hex'), preset) },
        });
      }
      assert.equal(url, service + '/v3/app/cipher/get_ciphers');
      assert.equal(h.category, 'eufy_security');
      const key = Buffer.from(shared.slice(0, 32), 'hex');
      const request = JSON.parse(megaDecryptBody(message, key));
      assert.deepEqual(request, {
        cipher_ids: [keyId],
        user_id: 'fixture-user',
        station_sn: station.device_sn,
      });
      if (responses.error) return reply({ code: responses.error });
      return reply({ code: 0, data: megaEncryptBody(JSON.stringify(responses.rows), key) });
    },
  };
  const cloud = new MegaCloud(options);
  t.after(() => cloud.close());
  await cloud.connect();
  const read = (
    owner = station,
    child = camera,
    id = keyId,
    signal = new AbortController().signal,
  ) =>
    cloud.recordingKey(owner, child, id, signal, () => {
      if (responses.revoked) throw new Error('selection expired');
    });
  return { cloud, calls, responses, read, options, f };
}
const denied = { code: 'recording_cipher_unavailable' };
test('HomeBase 2 security service requires explicit immutable consent, EU login and an exact owned pair', async (t) => {
  for (const enabled of [false, 'true', 1]) {
    const r = await fixture(t, enabled);
    r.options.homeBase2Playback = true;
    await assert.rejects(r.read(), denied);
    assert.deepEqual(r.calls, []);
  }
  const r = await fixture(t);
  for (const owner of [
    { ...station, device_model: 'T8030', device_type: 18 },
    { ...station, main_sw_version: '' },
    { ...station, member: { admin_user_id: 'other' } },
  ])
    await assert.rejects(r.read(owner), denied);
  for (const child of [
    { ...camera, parent_sn: 'other' },
    { ...camera, device_channel: -1 },
    { ...camera, device_model: 'T8140' },
  ])
    await assert.rejects(r.read(station, child), denied);
  for (const id of [-1, 0, 1.5, 256, 0x08000013])
    await assert.rejects(r.read(station, camera, id), denied);
  r.cloud.session.domain = 'mega-us-pr.eufy.com';
  await assert.rejects(r.read(), denied);
  r.cloud.session.domain = 'mega-eu-pr.eufy.com';
  r.cloud.session.expiresAt = 0;
  await assert.rejects(r.read(), denied);
  assert.deepEqual(r.calls, []);
});

test('one signed exchange and one selected ID, no login, key persistence or fallback on failure', async (t) => {
  const { cloud, calls, responses, read, f } = await fixture(t);
  const saved = structuredClone(f.session());
  const generated = createECDH('prime256v1');
  generated.generateKeys();
  const row = {
    user_id: 'fixture-user',
    station_sn: station.device_sn,
    cipher_id: keyId,
    ecc_private_key: generated.getPrivateKey('hex').padStart(64, '0'),
  };
  responses.rows = [row];
  const result = await read();
  assert.deepEqual(result.getPublicKey(), generated.getPublicKey());
  assert.equal(calls.length, 2);
  for (const rows of [
    [],
    [row, row],
    [{ ...row, cipher_id: 20 }],
    [{ ...row, station_sn: 'foreign' }],
    [{ ...row, user_id: 'foreign' }],
    [{ ...row, ecc_private_key: '0'.repeat(64) }],
    [{ ...row, ecc_private_key: undefined }],
    null,
  ]) {
    responses.rows = rows;
    const start = calls.length;
    await assert.rejects(read(), denied);
    assert.equal(calls.length, start + 2);
  }
  responses.error = 4416;
  await assert.rejects(read(), denied);
  assert.equal(cloud.connected, true);
  assert.deepEqual(f.session(), saved);
  assert.equal(f.calls.filter((c) => c.path === '/passport/login').length, 1);
  assert.ok(!JSON.stringify([f.diagnostics, f.session()]).includes(row.ecc_private_key));
  assert.ok(!JSON.stringify(f.diagnostics).includes(station.device_sn));
});
test('revocation while the category exchange waits stops before requesting a key', async (t) => {
  for (const reason of ['abort', 'token', 'selection']) {
    const abort = reason === 'abort';
    const r = await fixture(t),
      controller = new AbortController();
    r.responses.afterHandshake = () => {
      if (abort) controller.abort();
      else if (reason === 'selection') r.responses.revoked = true;
      else r.cloud.session.token = 'changed';
    };
    await assert.rejects(
      r.read(station, camera, keyId, controller.signal),
      abort ? { code: 'cancelled' } : denied,
    );
    assert.equal(r.calls.length, 1);
  }
});

test('selected video and audio require correct authentication, length and family, followed by bounded clear continuations', () => {
  const sample = sampleFrames(),
    reader = recordingFrames(sample.owner, keyId);
  const video = Buffer.alloc(22 + 55, 3),
    audio = Buffer.alloc(16 + 24, 4);
  video.writeUInt32LE(55);
  video[4] = 1;
  audio.writeUInt32LE(24);
  const protectedVideo = sample.video(video),
    protectedAudio = sample.audio(audio);
  const clear = Buffer.alloc(22 + 12, 42);
  clear.writeUInt32LE(9);
  clear[4] = 0;
  const read = (data = protectedVideo, id = keyId, v = 8) => reader.decode('video', v, id, data);
  assert.throws(() => read(clear, 0, 1));
  assert.equal(reader.decode('audio', 8, keyId, protectedAudio), undefined);
  assert.throws(() => read(protectedVideo, 20));
  assert.throws(() => read(protectedVideo, keyId, 9));
  for (const offset of [0, 4, 91, 139, 155, protectedVideo.length - 1]) {
    const invalid = Buffer.from(protectedVideo);
    invalid[offset] ^= 1;
    assert.throws(() => read(invalid));
  }
  assert.deepEqual(read(), video);
  assert.deepEqual(reader.decode('audio', 8, keyId, protectedAudio), audio);
  protectedAudio[17] ^= 1;
  assert.throws(() => reader.decode('audio', 8, keyId, protectedAudio));
  assert.throws(() => reader.decode('audio', 1, 0, audio));
  assert.deepEqual(read(clear, 0, 1), clear.subarray(0, 31));
  assert.throws(() => read(clear.subarray(0, 30), 0, 1));
  assert.throws(() => read(Buffer.concat([clear, Buffer.alloc(1)]), 0, 1));
  reader.close();
  assert.throws(() => read());
});
