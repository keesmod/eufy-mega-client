import test from 'node:test';
import assert from 'node:assert/strict';
import { EufyMegaClient } from '../dist/index.js';
import { CommandType } from '../dist/vendor/p2p/types.js';
import { PropertyName } from '../dist/vendor/http/types.js';
import { activeHomeBase2Inventory } from './fixtures/homebase2.mjs';
import { cloudFixture } from './fixtures/mega-cloud.mjs';

const id = 'T8010_TEST';
const h3 = 'T8030_TEST';
const standard = [0, 1, 2, 47, 63];
const all = [0, 1, 2, 3, 4, 5, 47, 63];

// Use the normal discovery, transport and vendored Station. Replace the local
// session at the send boundary so these tests never touch hardware.
async function fixture(t, custom = []) {
  const rows = activeHomeBase2Inventory();
  const owner = rows.at(-1);
  owner.member.admin_user_id = 'fixture-user';
  owner.params.push({
    param_type: CommandType.CMD_SET_CUSTOM_MODE,
    param_value: Buffer.from(
      JSON.stringify({ modes: custom.map((mode) => ({ mode, title: 'Slot ' + mode })) }),
    ).toString('base64'),
  });
  rows.push({
    ...owner,
    device_sn: h3,
    device_model: 'T8030',
    device_type: 18,
    main_sw_version: '3.8.9.4',
    p2p_did: 'other',
    params: [],
  });
  const f = cloudFixture({ inventory: rows });
  const client = new EufyMegaClient(f.options);
  t.after(() => client.close());
  await client.connect();
  const result = await client.discoverDevices();
  assert.equal(result.devices.find((d) => d.id === id).guardModeControl, true);
  assert.equal(result.devices.find((d) => d.id === h3).guardModeControl, undefined);
  await client.getStationState(id);
  const transport = client.transport;
  const station = transport.stations.get(id);
  const state = { mode: 1, connected: true, reads: 0, sent: [], reply: 0, apply: true };
  const observe = (value, type = CommandType.CMD_SET_ARMING) =>
    station.emit('parameter observed', station, type, value, 'p2p');
  station.isConnected = () => state.connected;
  station.close = async () => {
    state.connected = false;
    station.emit('close', station);
  };
  station.connect = async () => {
    state.connected = true;
    station.emit('encryption ready', station, 'lan-derived');
  };
  transport.encryption.set(id, 'lan-derived');
  station.getCameraInfo = () => {
    state.reads++;
    queueMicrotask(() => observe(String(state.mode)));
  };
  station.p2pSession.sendCommandWithInt = () => assert.fail('unexpected legacy command');
  station.p2pSession.sendCommandWithStringPayload = (wire, customData) => {
    const { cmd, payload, account_id } = JSON.parse(wire.value);
    assert.equal(wire.commandType, CommandType.CMD_SET_PAYLOAD);
    assert.equal(cmd, CommandType.CMD_SET_ARMING);
    assert.equal(account_id, 'fixture-user');
    state.sent.push(payload.mode_type);
    if (!state.reply && state.apply) state.mode = payload.mode_type;
    queueMicrotask(() =>
      station.emit('command result', station, {
        command_type: cmd,
        return_code: state.reply,
        customData,
      }),
    );
  };
  return { client, station, transport, state, owner, observe, f };
}

test('T8010 owner selects standard and configured modes with one matching ACK and read each', async (t) => {
  const { client, state, observe, f } = await fixture(t, [3, 4, 5]);
  assert.equal((await client.getDeviceState(id)).guardModeControl, true);
  assert.deepEqual((await client.getStationState(id)).availableModes, all);
  observe('1', CommandType.CMD_GET_ALARM_MODE);
  const calls = f.calls.length;
  for (const mode of all) {
    const reply = await client.setGuardMode(id, mode);
    assert.equal(reply.commandSent, true);
    assert.equal(reply.confirmed, true);
    assert.equal(reply.state.guardMode, mode);
    assert.equal(reply.state.currentMode, 1);
  }
  assert.equal((await client.setGuardMode(id, 63)).commandSent, false);
  assert.equal(state.reads, 2 * all.length + 1);
  assert.deepEqual(state.sent, all);
  assert.equal(f.calls.length, calls);
});

test('named custom modes are station-specific and missing or read-only metadata cannot widen them', async (t) => {
  const { client, station, state } = await fixture(t, [4]);
  assert.deepEqual((await client.getStationState(id)).availableModes, [0, 1, 2, 4, 47, 63]);
  assert.deepEqual((await client.getStationState(h3)).availableModes, all);
  for (const mode of [3, 5, 6, 7, '1', null])
    await assert.rejects(client.setGuardMode(id, mode), { code: 'invalid_guard_mode' });
  const meta = station.getPropertyMetadata(PropertyName.StationGuardMode);
  station.getPropertyMetadata = () => ({ ...meta, states: { 1: 'Home', 6: 'Off' } });
  assert.deepEqual((await client.getStationState(id)).availableModes, [1]);
  for (const patch of [
    { states: undefined },
    { writeable: false },
    { readable: false },
    { states: [] },
  ]) {
    station.getPropertyMetadata = () => ({ ...meta, ...patch });
    assert.deepEqual((await client.getStationState(id)).availableModes, []);
    await assert.rejects(client.setGuardMode(id, 1), { code: 'invalid_guard_mode' });
  }
  assert.equal((await client.getDeviceState(id)).guardModeControl, false);
  assert.equal((await client.getCameraCapabilities('CAM_0')).live.available, true);
  assert.equal(state.reads, 0);
  assert.deepEqual(state.sent, []);
});

test('a T8010 owner losing access during the preflight read cannot send a mode change', async (t) => {
  const { client, owner, station, state, observe } = await fixture(t);
  const ready = Promise.withResolvers();
  station.getCameraInfo = ready.resolve;
  const op = client.setGuardMode(id, 0);
  await ready.promise;
  owner.member.admin_user_id = 'other';
  const next = await client.discoverDevices();
  assert.equal(next.devices.find((d) => d.id === id).guardModeControl, false);
  observe('1');
  await assert.rejects(op, { code: 'invalid_guard_mode' });
  assert.deepEqual(state.sent, []);
  assert.deepEqual((await client.getStationState(id)).availableModes, []);
});

test('T8010 state ignores malformed parameters and rejects an unencrypted session', async (t) => {
  const { client, transport, state, observe } = await fixture(t);
  for (const value of [false, null, undefined, {}, '', '  ', '00', '0.0', '+1', '0x1'])
    observe(value);
  assert.equal((await client.getStationState(id)).guardMode, null);
  transport.encryption.set(id, 'none');
  await assert.rejects(client.setGuardMode(id, 0), { code: 'device_disconnected' });
  assert.deepEqual(state.sent, []);
});

test('a busy T8010 refuses a command, then recovers after disconnect without replay on rejection', async (t) => {
  const { client, station, state, transport } = await fixture(t);
  transport.starting.set(id, 1);
  await assert.rejects(client.setGuardMode(id, 0), { code: 'station_busy' });
  transport.starting.delete(id);
  await station.close();
  assert.equal((await client.getStationState(id)).connected, false);
  state.reply = -1;
  await assert.rejects(client.setGuardMode(id, 0), { code: 'guard_mode_rejected' });
  assert.deepEqual(state.sent, [0]);
  assert.equal(state.connected, false);
  state.reply = 0;
  assert.equal((await client.setGuardMode(id, 63)).confirmed, true);
  assert.deepEqual(state.sent, [0, 63]);
});

test('T8010 never retries an ACK without matching telemetry', async (t) => {
  const { client, transport, state } = await fixture(t);
  state.apply = false;
  transport.guardBounds.change = 80;
  await assert.rejects(client.setGuardMode(id, 0), { code: 'guard_mode_unconfirmed' });
  assert.equal(state.connected, false);
  assert.deepEqual(state.sent, [0]);
  assert.equal((await client.getStationState(id)).guardMode, 1);
  assert.deepEqual((await client.getStationState(id)).availableModes, standard);
});
