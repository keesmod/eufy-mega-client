import test from 'node:test';
import assert from 'node:assert/strict';
import { EufyMegaClient } from '../dist/index.js';
import { setImmediate as turn } from 'node:timers/promises';
import { readGuardMode } from '../dist/guard.js';
import { CommandType, ErrorCode, P2PDataType } from '../dist/vendor/p2p/types.js';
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
    if (!customData.dispatchOnce()) return;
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
  return { client, station, transport, state, owner, rows, observe, f };
}

test('T8030 in a mixed account reads every guard and current mode as a number and decimal text', async (t) => {
  const { client, transport, f } = await fixture(t);
  const station = transport.stations.get(h3);
  const modes = [0, 1, 2, 3, 4, 5, 6, 47, 63];
  const calls = f.calls.length;
  for (const encode of [Number, String]) {
    for (const [index, guard] of modes.entries()) {
      // Independent values expose swapped parameters and stale cached observations.
      const current = modes[(index + 1) % modes.length];
      station.getCameraInfo = () => {
        station.emit(
          'parameter observed',
          station,
          CommandType.CMD_SET_ARMING,
          encode(guard),
          'p2p',
        );
        station.emit(
          'parameter observed',
          station,
          CommandType.CMD_GET_ALARM_MODE,
          encode(current),
          'p2p',
        );
      };
      assert.equal(await readGuardMode(station, new AbortController().signal, 500), guard);
      const row = await client.getStationState(h3);
      assert.deepEqual([row.guardMode, row.currentMode], [guard, current]);
    }
  }
  const other = await client.getStationState(id);
  assert.deepEqual([other.guardMode, other.currentMode], [null, null]);
  assert.equal(f.calls.length, calls);
});

test('an expired owner session prevents a T8010 change even with a connected local station', async (t) => {
  const { client, transport, state, f } = await fixture(t);
  const calls = f.calls.length;
  assert.ok(transport.state(id).availableModes.includes(63));
  client.cloud.session.expiresAt = 0;
  assert.equal(transport.state(id).connected, true);
  assert.deepEqual(transport.state(id).availableModes, []);
  await assert.rejects(client.setGuardMode(id, 63), { code: 'authentication_required' });
  assert.equal(state.reads, 0);
  assert.deepEqual(state.sent, []);
  assert.equal(f.calls.length, calls);
});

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
  transport.guardBounds.confirm = 5;
  await assert.rejects(client.setGuardMode(id, 0), { code: 'guard_mode_unconfirmed' });
  assert.equal(state.connected, false);
  assert.deepEqual(state.sent, [0]);
  assert.equal((await client.getStationState(id)).guardMode, 1);
  assert.deepEqual((await client.getStationState(id)).availableModes, standard);
});

test('unrelated discovery during the preflight read does not revoke a T8010 change', async (t) => {
  const { client, station, rows, observe, state } = await fixture(t);
  const ready = Promise.withResolvers();
  const read = station.getCameraInfo;
  station.getCameraInfo = ready.resolve;
  const operation = client.setGuardMode(id, 63);
  await ready.promise;
  rows.at(-1).device_name = 'Updated other station';
  await client.discoverDevices();
  station.getCameraInfo = read;
  observe('1');
  assert.equal((await operation).confirmed, true);
  assert.deepEqual(state.sent, [63]);
});

// Retain the real station queue, result parser and timers. Neither of the
// session's two send paths reaches the network.
async function queued(t, stationId = id) {
  const f = await fixture(t, [3]);
  const station = f.transport.stations.get(stationId),
    session = station.p2pSession;
  delete session.sendCommandWithStringPayload;
  delete station.close;
  session.connected = true;
  session.connectAddress = { host: '192.0.2.1', port: 32108 };
  const frames = [];
  session.sendMessage = async (name, _address, _type, data) => {
    if (name === 'Send p2p command') frames.push(data);
  };
  session.socket.send = (message, _port, _host, callback) => {
    frames.push(message);
    callback?.(null, message.length);
  };
  function result(code = 0) {
    const [outbound] = session.messageStates.values();
    assert.ok(outbound);
    const data = Buffer.alloc(4);
    data.writeInt32LE(code);
    session.handleData({
      dataType: P2PDataType.DATA,
      type: 1,
      seqNo: outbound.sequence,
      commandId: outbound.commandType,
      bytesToRead: 4,
      signCode: 0,
      channel: 0,
      data,
    });
  }
  return { ...f, station, session, frames, result };
}

for (const loss of ['owner', 'custom mode', 'session', 'device']) {
  test('queued T8010 command never leaves after loss of ' + loss, async (t) => {
    const { client, owner, session, frames } = await queued(t);
    session.messageStates.set(4999, { commandType: CommandType.CMD_PING, acknowledged: false });
    const op = client.setGuardMode(id, loss === 'custom mode' ? 3 : 63);
    await turn();
    assert.equal(session.sendQueue.length, 1);
    assert.deepEqual(frames, []);
    if (loss === 'session') client.cloud.session.expiresAt = 0;
    else {
      if (loss === 'owner') owner.member.admin_user_id = 'other';
      if (loss === 'custom mode') owner.params = [];
      if (loss === 'device') owner.p2p_did = 'changed';
      await client.discoverDevices();
      if (loss === 'owner') {
        // A later matching discovery cannot resurrect the queued request.
        owner.member.admin_user_id = 'fixture-user';
        await client.discoverDevices();
      }
    }
    session.messageStates.delete(4999);
    session.sendQueuedMessage();
    // Settle even on regression, without waiting out a real session timeout.
    if (frames.length) session.emit('close');
    await assert.rejects(op, { code: 'invalid_guard_mode' });
    assert.deepEqual(frames, []);
  });
}

test('a T8010 write reaches the queue once, without retry on a failed request', async (t) => {
  const { client, session, frames, result } = await queued(t);
  const op = client.setGuardMode(id, 63);
  await turn();
  assert.equal(frames.length, 1);
  result(ErrorCode.ERROR_FAILED_TO_REQUEST);
  if (frames.length > 1) session.emit('close');
  await assert.rejects(op, { code: 'guard_mode_unconfirmed' });
  assert.equal(frames.length, 1);
});

test('a valid T8010 result without a preceding transport ACK never sends a second packet', async (t) => {
  const { client, state, session, frames, result } = await queued(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const op = client.setGuardMode(id, 63);
  await turn();
  t.mock.timers.tick(session.RESEND_NOT_ACKNOWLEDGED_COMMAND + 1);
  state.mode = 63;
  result();
  assert.equal((await op).confirmed, true);
  t.mock.timers.tick(session.MAX_AKNOWLEDGE_TIMEOUT * 2);
  assert.equal(session.messageStates.size, 0);
  assert.equal(frames.length, 1);
});

test('a silent T8010 write is an unconfirmed outcome without a duplicate datagram', async (t) => {
  const { client, session, frames } = await queued(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const op = client.setGuardMode(id, 63);
  await turn();
  t.mock.timers.tick(session.MAX_AKNOWLEDGE_TIMEOUT + 1);
  if (frames.length > 1) session.emit('close');
  await assert.rejects(op, { code: 'guard_mode_unconfirmed' });
  assert.equal(frames.length, 1);
});

test('normal H3 transport retransmits only until a result arrives, even without the ACK', async (t) => {
  const { station, session, frames, result } = await queued(t, h3);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  station.setGuardMode(1);
  const interval = session.RESEND_NOT_ACKNOWLEDGED_COMMAND;
  assert.equal(frames.length, 1);
  t.mock.timers.tick(interval);
  t.mock.timers.tick(interval);
  assert.equal(frames.length, 2);
  result();
  t.mock.timers.tick(session.MAX_AKNOWLEDGE_TIMEOUT * 2);
  assert.equal(session.messageStates.size, 0);
  assert.equal(frames.length, 2);
});

for (const readElapsed of [0, 26000]) {
  test(
    'T8010 reserves confirmation time at actual dispatch after ' + readElapsed + ' ms of setup',
    async (t) => {
      const { client, session, frames, station } = await queued(t);
      let elapsed = 0;
      t.mock.method(performance, 'now', () => elapsed);
      const read = station.getCameraInfo;
      station.getCameraInfo = () => {
        elapsed = readElapsed;
        read();
      };
      session.messageStates.set(4999, { commandType: CommandType.CMD_PING, acknowledged: false });
      const op = client.setGuardMode(id, 63);
      await turn();
      assert.equal(session.sendQueue.length, 1);
      elapsed += 17000;
      session.messageStates.delete(4999);
      session.sendQueuedMessage();
      if (frames.length) session.emit('close');
      await assert.rejects(op, { code: 'device_request_timeout' });
      assert.equal(frames.length, 0);
    },
  );
}
for (const outcome of ['cancel', 'close', 'timeout', 'sent']) {
  test('T8010 distinguishes a queued command from a sent one on ' + outcome, async (t) => {
    const { client, session, frames, transport } = await queued(t);
    if (outcome !== 'sent')
      session.messageStates.set(4999, { commandType: CommandType.CMD_PING, acknowledged: false });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const ac = new AbortController();
    const op = client.setGuardMode(id, 63, ac.signal);
    await turn();
    if (outcome === 'close') session.emit('close');
    else if (outcome === 'timeout') t.mock.timers.tick(transport.guardBounds.change + 1);
    else ac.abort();
    session.messageStates.delete(4999);
    session.sendQueuedMessage();
    const code = {
      cancel: 'cancelled',
      close: 'device_disconnected',
      timeout: 'device_request_timeout',
      sent: 'guard_mode_unconfirmed',
    }[outcome];
    await assert.rejects(op, { code });
    assert.equal(frames.length, outcome === 'sent' ? 1 : 0);
    assert.equal(session.sendQueue.length, 0);
  });
}

for (const late of ['preflight', 'after ACK'])
  test('a late diagnostic reply cannot confirm Guard Mode at ' + late, async (t) => {
    const { client, station, state, observe } = await fixture(t);
    const target = 0;
    station.getCameraInfo = () => state.reads++;
    const read = client.refreshStationState(id, undefined, { diagnosticsOnly: true });
    const change = client.setGuardMode(id, target);
    await turn();
    assert.equal(state.reads, 2);
    const delayed = () =>
      station.p2pSession.emit('camera info', {
        params: [{ dev_type: 255, param_type: CommandType.CMD_SET_ARMING, param_value: '0' }],
      });
    if (late === 'preflight') {
      delayed();
      await turn();
      assert.equal(state.reads, 3);
    }
    observe('1');
    await turn();
    assert.deepEqual(state.sent, [target]);
    if (late === 'after ACK') delayed();
    else observe('0');
    await read;
    await turn();
    assert.equal(state.reads, late === 'preflight' ? 5 : 4);
    // The apparent match alone cannot finish the operation.
    assert.equal(client.transport.guardRequests.has(id), true);
    if (late === 'after ACK') {
      observe('1');
      await assert.rejects(change, { code: 'guard_mode_unconfirmed' });
    } else {
      observe('0');
      assert.equal((await change).confirmed, true);
    }
    assert.deepEqual(state.sent, [target]);
  });

for (const timing of ['older request', 'download timeout', 'lost reply']) {
  test('HomeBase 2 guard writes survive diagnostic overlap with ' + timing, async (t) => {
    const { client, station, state, transport } = await fixture(t);
    // Exercise the real Station request event, with no network sends.
    delete station.getCameraInfo;
    station.p2pSession.sendCommandWithInt = (command) => {
      assert.equal(command.commandType, CommandType.CMD_CAMERA_INFO);
      state.reads++;
    };
    let replies = 0;
    const reply = (mode) => {
      replies++;
      station.p2pSession.emit('camera info', {
        params: [
          { dev_type: 255, param_type: CommandType.CMD_SET_ARMING, param_value: String(mode) },
        ],
      });
    };
    if (timing === 'older request') station.getCameraInfo();
    else t.mock.timers.enable({ apis: ['setTimeout'] });
    const read = client.refreshStationState(id, undefined, { diagnosticsOnly: true });
    if (timing === 'older request') {
      assert.equal(state.reads, 2);
      reply(1);
      await read;
    } else {
      t.mock.timers.tick(2501);
      await assert.rejects(read, { code: 'device_request_timeout' });
    }
    assert.equal(transport.diagnosticReads.has(station), false);
    const change = client.setGuardMode(id, 0);
    await turn();
    if (timing !== 'lost reply') {
      // The diagnostic response predates the switch to Home (1).
      reply(0);
      await turn();
    }
    reply(1);
    await turn();
    assert.deepEqual(state.sent, [0]);
    reply(0);
    await turn();
    reply(0);
    assert.equal((await change).commandSent, true);
    assert.equal(state.connected, true);
    assert.deepEqual(state.sent, [0]);
    // Unanswered requests keep the protection. The last answer ends it without a close.
    assert.ok(replies < state.reads);
    assert.equal(transport.cameraInfoOutstanding.get(station), state.reads - replies);
    assert.equal(transport.pendingDiagnosticReply.has(station), true);
    if (timing !== 'lost reply') {
      while (replies < state.reads) reply(0);
      assert.equal(transport.cameraInfoOutstanding.has(station), false);
      assert.equal(transport.pendingDiagnosticReply.has(station), false);
    }
    station.emit('close', station);
    assert.equal(transport.pendingDiagnosticReply.has(station), false);
    assert.equal(transport.cameraInfoOutstanding.has(station), false);
  });
}
