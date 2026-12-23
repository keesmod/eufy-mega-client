import test from 'node:test';
import assert from 'node:assert/strict';
import { EufyMegaClient } from '../dist/index.js';
import { customGuardModeNames } from '../dist/guard-mode-names.js';
import { cloudFixture } from './fixtures/mega-cloud.mjs';

// ha-eufy-cam#538: the shape of parameter 1256 on a real T8030, with synthetic values.
const row = (mode, title) => ({
  doorsensor_action: 0,
  title,
  detail: '',
  iconType: 2,
  mode,
  mode_action: 0,
});
const encode = (value) =>
  Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64');
const list = (...modes) => encode({ modes, mode_id: 3, operate_type: 100, account_id: 'SYNTH' });
const base = (...values) => ({
  category: 'eufy_security',
  device_sn: 'HB',
  parent_sn: '',
  device_model: 'T8030',
  device_type: 18,
  device_name: 'Base',
  p2p_did: 'synthetic',
  member: { admin_user_id: 'synthetic' },
  params: values.map((param_value) => ({ param_type: 1256, param_value })),
});
const names = (...values) => customGuardModeNames(base(...values)).guardModeNames;

test('discovery and getDeviceState name the custom guard modes of a HomeBase only', async () => {
  const value = list(row(1, ''), row(0, ''), row(3, 'Nachtmodus'), row(5, 'Vakantie 🏖️'));
  const camera = {
    ...base(value),
    device_sn: 'CAM',
    parent_sn: 'HB',
    device_model: 'T8134',
    device_type: 63,
    device_channel: 2,
  };
  const client = new EufyMegaClient(cloudFixture({ inventory: [base(value), camera] }).options);
  try {
    await client.connect();
    const [station, cam] = await client.listDevices();
    assert.deepEqual(station.guardModeNames, { 3: 'Nachtmodus', 5: 'Vakantie 🏖️' });
    assert.equal('guardModeNames' in cam, false);
    assert.deepEqual(await client.getDeviceState('HB'), station);
    assert.equal('guardModeNames' in (await client.getDeviceState('CAM')), false);
  } finally {
    await client.close();
  }
});

test('only custom modes with a text title get a name, and the last parameter counts', () => {
  assert.deepEqual(names(list(row(3, 'Old')), list(row(4, 'New'))), { 4: 'New' });
  assert.deepEqual(
    names(
      list(
        row(0, 'Away name'),
        row(1, 'Home name'),
        row(2, 'x'),
        row(6, 'x'),
        row(47, 'x'),
        row(63, 'x'),
        row('3', 'x'),
        row(4, 7),
        row(5, 'Kept'),
        null,
        'x',
      ),
    ),
    { 5: 'Kept' },
  );
  assert.equal(names(list(row(3, ''), row(4, ' \n\t '))), undefined);
});

test('a name is one bounded line that survives JSON', () => {
  assert.deepEqual(names(list(row(3, '  Late\n\u0000 shift '))), { 3: 'Late shift' });
  assert.deepEqual(names(encode('{"modes":[{"mode":3,"title":"a\\ud800b"}]}')), { 3: 'a b' });
  const long = names(list(row(3, '🌙'.repeat(80))))[3];
  assert.equal(long, '🌙'.repeat(64));
});

test('a missing, malformed or oversized list gives no names and no error', () => {
  for (const params of [null, undefined, 'x', [], [null], [{ param_type: 1256 }]])
    assert.deepEqual(customGuardModeNames({ ...base(), params }), {});
  for (const value of ['', 'not base64 json', 7, null, encode('null'), encode('[]'), encode('{}')])
    assert.equal(names(value), undefined);
  assert.equal(names(encode({ modes: { 3: 'x' } })), undefined);
  assert.equal(names(encode({ modes: [row(3, 'x')], pad: 'x'.repeat(65536) })), undefined);
  assert.equal(names(list(...Array(64).fill(row(1, '')), row(3, 'x'))), undefined);
});
