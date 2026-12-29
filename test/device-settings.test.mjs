import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { EufyMegaClient } from '../dist/index.js';
import { DeviceTransport } from '../dist/device-transport.js';
import { discover } from '../dist/discovery.js';
import { deviceProfiles } from '../dist/device-profiles.js';
import { cameraSettings } from '../dist/device-settings.js';
import { prepareSetting, sendSetting } from '../dist/setting-command.js';
import { rtspEndpoint } from '../dist/rtsp-endpoint.js';
import { CommandType as C, ErrorCode, P2PDataType } from '../dist/vendor/p2p/types.js';
import { cloudFixture } from './fixtures/mega-cloud.mjs';
import { activeHomeBase2Inventory } from './fixtures/homebase2.mjs';

const hub = 'T8030_FIXTURE';
const ip = '192.168.11.210';
const owner = () => ({
  category: 'eufy_security',
  device_sn: hub,
  parent_sn: '',
  device_model: 'T8030',
  device_type: 18,
  main_sw_version: '3.8.9.4',
  p2p_did: 'SYNTHETIC-000002-ABCDE',
  p2p_license: 'SYNTHETIC',
  member: { admin_user_id: 'fixture-user' },
  params: parameters({ 1176: ip }),
});
function parameters(record) {
  return Object.entries(record).map(([key, v]) => ({
    param_type: Number(key),
    param_value: typeof v === 'object' ? JSON.stringify(v) : String(v),
  }));
}
const camera = (record = {}, model = 'T8160', type = 19, channel = 2) => ({
  category: 'eufy_security',
  device_sn: model + '_FIXTURE_' + channel,
  parent_sn: hub,
  device_model: model,
  device_type: type,
  device_channel: channel,
  device_name: 'Fixture',
  main_sw_version: '3.4.3.0',
  params: parameters(record),
});
const settings = (row) => Object.fromEntries((row.settings ?? []).map((s) => [s.key, s]));
const fails = (p, code) => assert.rejects(p, { code });
const sample = {
  1011: 1,
  1015: 1,
  1045: 1,
  1145: 0,
  1210: 5,
  1214: 1,
  1230: 95,
  1240: 0,
  1241: 1,
  1246: 2,
  1249: 30,
  1250: 12,
  1251: 0,
  1277: 2,
  1286: 3,
  1288: 0,
  1289: 2,
  1293: 1,
  1298: 3,
  1401: 70,
  1403: 1,
  1705: 5,
};

async function fixture(t, rows = [owner(), camera(sample)], options = {}) {
  const [base, d] = rows;
  const id = d.device_sn,
    parent = base.device_sn;
  const transport = new DeviceTransport({ canConfigure: () => true, ...options });
  const inventory = discover(rows);
  await transport.load(inventory.raw, inventory);
  const station = transport.stations.get(parent);
  const session = station.p2pSession;
  const commands = [];
  let refresh = 0,
    closes = 0;
  session.connected = true;
  session.connectAddress = { host: ip, port: 32108 };
  transport.encryption.set(parent, 'lan-derived');
  session._sendCommand = async (msg) => {
    commands.push(msg);
  };
  station.getCameraInfo = () => {
    refresh++;
  };
  station.close = async () => {
    closes++;
    session.connected = false;
    station.emit('close', station);
  };
  t.after(async () => {
    session.connected = false;
    await transport.close();
  });
  return {
    id,
    parent,
    transport,
    station,
    session,
    commands,
    refresh: () => refresh,
    closes: () => closes,
    row: () => transport.device(id),
    settings: () => settings(transport.device(id)),
    stationSettings: () => settings(transport.state(parent)),
    set: (key, value, signal, current) =>
      transport.setDeviceSetting(id, key, value, signal, current),
    report: (record) =>
      station.onCameraInfo({
        params: parameters(record).map((p) => ({ ...p, dev_type: d.device_channel })),
      }),
    result: (code = 0, index = commands.length - 1, overrides = {}) => {
      const msg = commands[index];
      assert.ok(msg);
      station.emit('command result', station, {
        channel: msg.p2pCommand.channel,
        command_type: msg.nestedCommandType ?? msg.p2pCommand.commandType,
        return_code: code,
        customData: msg.customData,
        ...overrides,
      });
    },
  };
}

test('T8160 reports its actual levels, timings and inverted bits without protocol defaults', async (t) => {
  const f = await fixture(t);
  const all = f.settings();
  assert.equal(Object.keys(all).length, 26);
  assert.deepEqual(all.recording_clip_length, {
    key: 'recording_clip_length',
    type: 'number',
    min: 5,
    max: 120,
    step: 1,
    value: 30,
    writable: true,
  });
  assert.equal(all.recording_retrigger_interval.min, 5);
  assert.equal(all.recording_retrigger_interval.max, 60);
  assert.equal(all.power_working_mode.value, 'custom_recording');
  assert.equal(all.motion_detection_sensitivity.value, 5);
  assert.equal(all.night_vision.value, 'spotlight');
  assert.equal(all.speaker_volume.value, 'medium');
  assert.equal(all.light_brightness.value, 'medium');
  assert.equal(all.watermark.value, 'timestamp');
  assert.equal(all.microphone.value, false);
  assert.equal(all.audio_recording.value, true);
  assert.equal(all.recording_end_clip_motion_stops.value, true);
  assert.equal(all.notification_type.value, 'include_thumbnail');
  assert.equal(all.motion_human.value, true);
  assert.equal(all.motion_human.writable, false);
  assert.equal(all.motion_vehicle.value, false);
  assert.equal(all.motion_detection_type, undefined);
  assert.equal(all.rtsp_stream.value, false);
  assert.equal(f.commands.length, 0);
  all.watermark.options.length = 0;
  assert.equal(f.settings().watermark.options.length, 3);
  f.report({
    1210: '5garbage',
    1246: 'bad',
    1249: 400,
    1011: 2,
    1288: 'off',
    1251: 1,
    1277: 3,
    1230: 98,
    1401: 55,
  });
  const after = f.settings();
  for (const key of [
    'motion_detection_sensitivity',
    'power_working_mode',
    'recording_clip_length',
    'motion_detection',
    'audio_recording',
    'night_vision',
    'speaker_volume',
    'light_brightness',
  ])
    assert.equal(after[key], undefined, key);
  assert.equal(after.recording_end_clip_motion_stops.value, false);
  assert.equal(after.recording_end_clip_motion_stops.writable, false);
});

test('missing settings, firmware mismatch, unlisted variants and ambiguous channels do not grant writes', async (t) => {
  const blank = await fixture(t, [owner(), camera()]);
  assert.equal(blank.row().settings, undefined);
  assert.equal(blank.stationSettings().alarm_volume, undefined);
  for (const rows of [
    [{ ...owner(), main_sw_version: 'invalid' }, camera(sample)],
    [owner(), camera(sample, 'T8160-X', 19)],
    [owner(), camera(sample), camera(sample, 'T8213', 91, 2)],
    [owner(), camera(sample), camera({}, 'T9999', 999, '02')],
    [owner(), camera(sample, 'T8160', 19, 255)],
    [owner(), camera(sample, 'T8530', 55)],
  ]) {
    const f = await fixture(t, rows);
    assert.deepEqual(f.settings(), {});
    await fails(f.set('status_led', false), 'unsupported_setting');
    assert.equal(f.commands.length, 0);
  }
});

test('a T8140-R on T8010 has its own ranges and PIR encoding, with no HomeBase 3 mask or light', async (t) => {
  const list = activeHomeBase2Inventory();
  const base = list.at(-1),
    d = list[0];
  d.params = parameters({ 1210: 118, 1230: 92, 1252: 2, 1298: 3, 1401: 70, 1277: 1, 1013: 1 });
  const f = await fixture(t, [base, d]);
  const all = f.settings();
  assert.equal(all.motion_detection_type.value, 'all_motions');
  assert.equal(all.speaker_volume.value, 'medium');
  assert.equal(all.auto_night_vision.value, true);
  assert.equal(all.night_vision, undefined);
  assert.equal(all.motion_human, undefined);
  assert.equal(all.light_brightness, undefined);
  assert.equal(all.motion_detection_sensitivity.value, 2);
  const p = f.set('motion_detection_sensitivity', 6);
  assert.equal(f.commands[0].p2pCommand.value, 20);
  f.result();
  await p;
  f.report({ 1210: 119 });
  assert.equal(f.settings().motion_detection_sensitivity, undefined);
});

test('T8213 loitering controls require a complete, single-field report', async (t) => {
  const f = await fixture(t, [owner(), camera({}, 'T8213', 91)]);
  f.report({ 2707: { radar_wd_distance: 2, extra: 1 }, 2708: { radar_wd_time: 4, extra: 0 } });
  assert.equal(f.settings().loitering_detection_length, undefined);
  assert.equal(f.settings().loitering_detection_range, undefined);
  await fails(f.set('loitering_detection_range', '2ft'), 'unsupported_setting');
  assert.equal(f.commands.length, 0);
  f.report({ 2707: { radar_wd_distance: 2 }, 2708: { radar_wd_time: 4 } });
  assert.equal(f.settings().loitering_detection_length.value, '30s');
  assert.equal(f.settings().loitering_detection_range.value, '4ft');
});

test('T8213 doorbell LED keeps all three choices and its own chime, view and power controls', async (t) => {
  const f = await fixture(t, [
    owner(),
    camera(
      {
        1716: 0,
        1246: 0,
        1249: 60,
        1250: 2,
        1702: 1,
        1703: 0,
        1704: 1,
        1708: 37,
        1717: 10,
        1718: 7,
        2700: 12,
        2707: { radar_wd_distance: 2 },
        2708: { radar_wd_time: 4 },
        2723: { ai_bottom_switch: 0, ai_front_switch: 0 },
        2709: 1,
        2712: 0,
        2714: 1,
        1145: 1,
        1214: 1,
      },
      'T8213',
      91,
    ),
  ]);
  const all = f.settings();
  assert.equal(all.rtsp_stream, undefined);
  assert.equal(all.status_led, undefined);
  assert.deepEqual(all.status_led_mode.options, ['off', 'all_day', 'at_night']);
  assert.equal(all.chime_homebase_ringtone_type.value, 'ding');
  assert.equal(all.power_working_mode.value, 'balanced_surveillance');
  assert.equal(all.recording_retrigger_interval.min, 2);
  assert.equal(all.recording_clip_length.writable, false);
  assert.equal(all.watermark.value, 'off');
  assert.equal(all.dual_cam_view.value, 'split_view');
  assert.equal(all.loitering_detection_length.value, '30s');
  assert.equal(all.loitering_detection_range.value, '4ft');
  assert.equal(all.delivery_guard.value, false);
  assert.equal(all.package_guarding.value, true);
  assert.equal(all.package_live_check.value, true);
  assert.equal(all.uncollected_package_alert.value, false);
  assert.equal(all.ringtone_volume.value, 37);
  await fails(f.set('recording_clip_length', 40), 'unsupported_setting');
  for (const [name, n] of [
    ['at_night', 2],
    ['all_day', 1],
    ['off', 0],
  ]) {
    const p = f.set('status_led_mode', name);
    assert.equal(JSON.parse(f.commands.at(-1).p2pCommand.value).payload.light_enable, n);
    f.result();
    await p;
  }
  f.report({ 2723: { ai_bottom_switch: 1024, ai_front_switch: 1 } });
  assert.equal(f.settings().delivery_guard, undefined);
});

test('a T8213 can regain Package Guarding from a valid hub report without using its schedule', async (t) => {
  const d = camera({ 2709: 77 }, 'T8213', 91);
  const f = await fixture(t, [owner(), d]);
  const key = 'package_guarding';
  const report = (value, channel = d.device_channel) =>
    notify(f, 1829, { params: [{ dev_type: channel, param_type: 2709, param_value: value }] });
  f.report({
    2711: { start_h: '18', start_m: '07', end_h: '06', end_m: '30' },
    2723: { ai_bottom_switch: 1024, ai_front_switch: 0 },
  });
  assert.equal(f.settings().package_guarding_start.value, '18:07');
  assert.equal(f.settings().package_guarding_end.value, '06:30');
  assert.equal(f.settings().delivery_guard.value, true);
  assert.equal(f.settings()[key], undefined);
  for (const value of ['09', '2', 'false ', '{"package_guard_switch":1}', 'x'.repeat(65)]) {
    report(value);
    assert.equal(f.settings()[key], undefined);
  }
  report('1', d.device_channel + 1);
  assert.equal(f.settings()[key], undefined);
  await fails(f.set(key, false), 'unsupported_setting');
  assert.equal(f.commands.length, 0);
  const seen = [];
  f.transport.on('device', (row) => seen.push(settings(row)[key]?.value));
  report('0');
  assert.deepEqual(f.settings()[key], { key, type: 'switch', value: false, writable: true });
  assert.equal(seen.at(-1), false);
  report('7');
  assert.equal(f.settings()[key], undefined);
  await fails(f.set(key, true), 'unsupported_setting');
  report('true');
  assert.equal(seen.at(-1), true);
  for (const value of [false, true]) {
    report(value);
    assert.equal(f.settings()[key].value, null);
    assert.equal(f.settings()[key].writable, false);
    f.station.onCameraInfo({
      params: [{ dev_type: d.device_channel, param_type: 2709, param_value: value }],
    });
    assert.equal(f.settings()[key].value, value);
  }
  assert.equal(f.commands.length, 0);
  for (const wanted of [false, true]) {
    const change = f.set(key, wanted);
    const command = JSON.parse(f.commands.at(-1).p2pCommand.value);
    assert.equal(command.cmd, 2709);
    assert.equal(command.mChannel, d.device_channel);
    assert.deepEqual(command.payload, { package_guard_switch: Number(wanted) });
    f.result();
    await change;
    assert.equal(f.settings()[key].value, wanted);
  }
  assert.equal(f.commands.length, 2);
  assert.equal(f.settings().delivery_guard.value, true);
  assert.equal(f.settings().package_guarding_start.value, '18:07');
  assert.equal(f.settings().package_guarding_end.value, '06:30');
});

test('a full T8213 report restores both switch states without a notification or a write grant', async (t) => {
  const d = camera({ 2709: 73 }, 'T8213', 91);
  const f = await fixture(t, [owner(), d], { canConfigure: () => false });
  const key = 'package_guarding';
  assert.equal(f.settings()[key], undefined);
  for (const value of [false, true]) {
    f.report({ 2709: Number(value) });
    assert.deepEqual(f.settings()[key], { key, type: 'switch', value, writable: false });
    await fails(f.set(key, !value), 'unsupported_setting');
  }
  f.report({ 2709: 7 });
  const notice = { dev_type: d.device_channel, param_type: 2709, param_value: '1' };
  f.station.emit(
    'param report',
    f.station,
    [{ channel: d.device_channel, type: 2709, value: '1' }],
    true,
  );
  assert.equal(f.settings()[key], undefined);
  f.session.connected = false;
  notify(f, 1829, { params: [notice] });
  assert.equal(f.settings()[key], undefined);
  f.session.connected = true;
  notify(f, 1829, { params: [notice] });
  assert.deepEqual(f.settings()[key], { key, type: 'switch', value: true, writable: false });
  await fails(f.set(key, false), 'unsupported_setting');
  assert.equal(f.commands.length, 0);
});

test('a later invalid T8213 notification cannot revive Package Guarding from a pending inventory', async (t) => {
  for (const invalid of ['7', 'x'.repeat(65), false, 'truncated']) {
    const doorbell = (value) => camera({ 2709: value }, 'T8213', 91);
    const f = await fixture(t, [owner(), doorbell(77)]);
    const inv = discover([owner(), doorbell(1)]);
    f.transport.reconcileSettings(inv);
    const entry = { dev_type: 2, param_type: 2709, param_value: invalid };
    notify(f, 1829, { params: invalid === 'truncated' ? Array(33).fill(entry) : [entry] });
    await f.transport.load(inv.raw, inv);
    assert.notEqual(f.settings().package_guarding?.writable, true, String(invalid));
    assert.equal(f.settings().package_guarding?.value ?? null, null);
    await fails(f.set('package_guarding', false), 'unsupported_setting');
    assert.equal(f.commands.length, 0);
    notify(f, 1829, { params: [{ ...entry, param_value: 0 }] });
    assert.equal(f.settings().package_guarding.value, false);
    if (invalid === 'truncated') {
      // The hub may also have omitted a power change.
      assert.equal(f.settings().package_guarding.writable, false);
      f.report({ 1035: 0 });
    }
    assert.equal(f.settings().package_guarding.writable, true, String(invalid));
  }
});

test('a failed T8213 cannot prevent truncation from revoking another doorbell switch', async (t) => {
  const broken = { ...camera({}, 'T8213', 91, 2), params: [null] };
  const working = camera({ 2709: 1 }, 'T8213', 91, 3);
  const rows = [owner(), broken, working];
  const f = await fixture(t, rows);
  assert.throws(f.row, { code: 'device_initialization_failed' });
  const switchRow = () => settings(f.transport.device(working.device_sn)).package_guarding;
  assert.equal(switchRow().writable, true);
  const inv = discover(rows);
  f.transport.reconcileSettings(inv);
  notify(f, 1829, {
    params: [
      ...Array(32).fill({ dev_type: 2, param_type: 1241, param_value: '1' }),
      { dev_type: 3, param_type: 2709, param_value: '0' },
    ],
  });
  assert.equal(switchRow().value, null);
  await f.transport.load(inv.raw, inv);
  assert.equal(switchRow().writable, false);
  await fails(
    f.transport.setDeviceSetting(working.device_sn, 'package_guarding', false),
    'unsupported_setting',
  );
  assert.equal(f.commands.length, 0);
});

test('the setting API validates exact input and dependencies before staging a command', async (t) => {
  const f = await fixture(t);
  for (const [key, value] of [
    ['speaker_volume', 95],
    ['recording_clip_length', '30'],
    ['recording_clip_length', 30.5],
    ['recording_retrigger_interval', 4],
    ['recording_clip_length', 121],
    ['speaker', 1],
    ['rtsp_stream', 'false'],
    ['watermark', 'on'],
    ['motion_detection_sensitivity', NaN],
  ])
    await fails(f.set(key, value), 'invalid_setting');
  for (const key of [
    '__proto__',
    'setGuardMode',
    'alarm_volume',
    'rtsp_password',
    'custom_rtspStreamUrl',
    'format',
    '',
  ])
    await fails(f.set(key, true), 'unsupported_setting');
  await fails(f.set('speaker', false, AbortSignal.abort()), 'cancelled');
  await f.set('speaker', true);
  assert.equal(f.commands.length, 0);
  const p = f.set('power_working_mode', 'optimal_surveillance');
  f.result();
  await p;
  assert.equal(f.settings().recording_clip_length.writable, false);
  await fails(f.set('recording_clip_length', 40), 'unsupported_setting');
  f.report({ 1246: 2 });
  assert.equal(f.settings().recording_clip_length.writable, true);
  assert.equal(f.refresh(), 1);
  f.transport.encryption.clear();
  await fails(f.set('speaker', false), 'device_disconnected');
});

test('only the exact command result counts, both LEDs must accept and concurrent operations stay out', async (t) => {
  const f = await fixture(t);
  const p = f.set('status_led', false);
  assert.equal(f.commands[0].p2pCommand.commandType, 1045);
  assert.equal(f.commands[0].p2pCommand.value, 0);
  assert.equal(f.commands[0].p2pCommand.channel, 2);
  assert.equal(f.commands[0].customData.dispatchOnce(), false);
  f.result(0, 0, { customData: { ...f.commands[0].customData } });
  f.result(0, 0, { channel: 3 });
  f.result(0, 0, { command_type: 1056 });
  assert.equal(f.commands.length, 1);
  await fails(f.set('motion_detection', false), 'station_busy');
  await fails(f.transport.load(new Map()), 'devices_busy');
  f.result();
  assert.equal(f.commands[1].p2pCommand.commandType, 1056);
  assert.equal(f.commands[1].p2pCommand.value, 0);
  assert.equal(f.settings().status_led.value, true);
  f.result(0, 0);
  assert.equal(f.transport.commands.has(hub), true);
  f.result();
  await p;
  assert.equal(f.settings().status_led.value, false);
  assert.equal(f.transport.commands.has(hub), false);
  assert.equal(f.refresh(), 1);
  // Even an identical report supersedes an assumed setting.
  f.report({ 1045: 1 });
  assert.equal(f.settings().status_led.value, true);
});

test('one HomeBase 3 choice preserves siblings, ignores a repeated Off and waits for a new report', async (t) => {
  const f = await fixture(t);
  await fails(f.set('motion_vehicle', true), 'unsupported_setting');
  f.report({ 1298: 3 });
  await f.set('motion_vehicle', false);
  assert.equal(f.commands.length, 0);
  await fails(f.set('motion_human', false), 'invalid_setting');
  f.report({ 1298: 3 | 8192 });
  const p = f.set('motion_vehicle', true);
  const first = f.commands.at(-1);
  assert.equal(first.nestedCommandType, 1298);
  assert.deepEqual(JSON.parse(first.p2pCommand.value).payload, {
    ai_detect_type: 8199,
    channel: 2,
  });
  f.result();
  await p;
  assert.equal(f.settings().motion_vehicle.value, true);
  assert.equal(f.settings().motion_pet.writable, false);
  await fails(f.set('motion_pet', true), 'unsupported_setting');
  f.report({ 1298: 8199 });
  assert.equal(f.settings().motion_pet.writable, true);
  const next = f.set('motion_recognition', true);
  assert.equal(
    JSON.parse(f.commands.at(-1).p2pCommand.value).payload.ai_detect_type,
    8199 | 131072 | 65536,
  );
  // A concurrent device report wins over the older command's acknowledgement.
  f.report({ 1298: 7 });
  f.result();
  await next;
  assert.equal(f.settings().motion_recognition.value, false);
  f.station.emit('close', f.station);
  assert.equal(f.settings().motion_human.writable, false);
});

test('rejection preserves a reading, partial LED results and timeouts leave it unknown', async (t) => {
  const f = await fixture(t);
  const a = f.set('speaker', false);
  f.result(451);
  await fails(a, 'setting_rejected');
  assert.equal(f.closes(), 0);
  assert.equal(f.settings().speaker.value, true);
  const p = f.set('status_led', false);
  f.result();
  f.result(451);
  await fails(p, 'device_request_timeout');
  assert.equal(f.closes(), 1);
  assert.equal(f.settings().status_led.value, null);
  assert.equal(f.settings().status_led.writable, false);
  f.report({ 1045: 0 });
  assert.equal(f.settings().status_led.value, null);
  f.session.connected = true;
  f.transport.encryption.set(hub, 'cipher');
  f.report({ 1045: 0 });
  assert.equal(f.settings().status_led.value, false);
  const g = await fixture(t);
  const failed = g.set('speaker', false);
  g.result(ErrorCode.ERROR_FAILED_TO_REQUEST);
  await fails(failed, 'device_request_timeout');
  assert.equal(g.commands.length, 1);
  assert.equal(g.settings().speaker.value, null);
});

test('queued settings lose their send grant on cancellation, changed identity or a newer shared report', async (t) => {
  for (const reason of ['cancel', 'identity', 'report']) {
    const f = await fixture(t);
    const controller = new AbortController();
    let current = true;
    f.report({ 1298: 3 });
    f.session.keyWithoutAnswerPending = true;
    const p = f.set('motion_vehicle', true, controller.signal, () => current);
    assert.equal(f.commands.length, 0);
    assert.equal(f.session.sendQueue.length, 1);
    const queued = f.session.sendQueue[0];
    if (reason === 'identity') current = false;
    if (reason === 'report') f.report({ 1298: 11 });
    if (reason === 'cancel') controller.abort();
    f.session.keyWithoutAnswerPending = false;
    f.session.sendQueuedMessage();
    await fails(p, reason === 'cancel' ? 'cancelled' : 'unsupported_setting');
    assert.equal(queued.customData.dispatchOnce(), false);
    assert.equal(f.commands.length, 0);
    assert.equal(f.transport.commands.size, 0);
  }
});

test('settings settle once on timeout without listeners, data or a later dispatch', async (t) => {
  const f = await fixture(t);
  const before = f.station.listenerCount('command result');
  const binding = f.transport
    .settingBindings(f.id)
    .find((b) => b.setting.key === 'power_working_mode');
  const parts = prepareSetting(f.station, 2, binding, 'optimal_surveillance');
  await fails(
    sendSetting(f.station, parts, new AbortController().signal, () => true, 10),
    'device_request_timeout',
  );
  assert.equal(f.station.listenerCount('command result'), before);
  assert.equal(f.commands[0].customData.dispatchOnce(), false);
  assert.throws(() => parts[0].send(() => true));
  assert.equal(f.commands.length, 1);
  const bad = { ...binding, write: () => {} };
  assert.throws(() => prepareSetting(f.station, 2, bad, 'optimal_surveillance'), {
    code: 'unsupported_setting',
  });
  assert.throws(() => prepareSetting(f.station, 3, binding, 'optimal_surveillance'), {
    code: 'unsupported_setting',
  });
  assert.throws(
    () => prepareSetting(f.station, 2, { ...binding, property: 'other' }, 'optimal_surveillance'),
    { code: 'unsupported_setting' },
  );
});

test('HomeBase settings and storage are separate from the camera, with no unsolicited writes', async (t) => {
  const base = owner();
  base.params.push(...parameters({ 1292: 15, 1235: 10, 1281: 1, 1253: 0 }));
  const f = await fixture(t, [base, camera(sample)]);
  assert.equal(f.stationSettings().time_format.value, '12h');
  assert.equal(f.stationSettings().prompt_volume.min, 0);
  assert.equal(f.stationSettings().alarm_volume.min, 1);
  assert.equal(f.stationSettings().alarm_tone.value, 'alarm_1');
  assert.equal(f.settings().prompt_volume, undefined);
  await fails(f.transport.setDeviceSetting(hub, 'microphone', true), 'unsupported_setting');
  const p = f.transport.setDeviceSetting(hub, 'prompt_volume', 22);
  assert.equal(f.commands[0].p2pCommand.channel, 255);
  assert.equal(f.commands[0].nestedCommandType, 1292);
  f.result();
  await p;
  assert.equal(f.stationSettings().prompt_volume.value, 22);
  f.station.updateRawProperty(1292, '15', 'p2p');
  await turn();
  assert.equal(f.stationSettings().prompt_volume.value, 15);
  const info = {
    emmc_info: { disk_size: 14500, disk_used: 3500, work_status: 0, health: 0 },
    hdd_info: {
      disk_size_1024: 225600,
      system_size: 10,
      system_size_data: 10,
      video_used: 20,
      work_status: 0,
      health: 0,
      parted_status: 1,
    },
  };
  f.station.emit('storage info hb3', f.station, 2, info);
  assert.equal(f.stationSettings().storage_free, undefined);
  f.station.emit('storage info hb3', f.station, 0, info);
  assert.equal(f.stationSettings().storage_free.value, 11000);
  assert.equal(f.stationSettings().disk_used.value, 40);
  await fails(f.transport.setDeviceSetting(hub, 'disk_used', 1), 'unsupported_setting');
  f.station.emit('storage info hb3', f.station, 255, { emmc_info: info.emmc_info });
  assert.equal(f.stationSettings().disk_used, undefined);
  f.transport.refreshStorage(hub, f.station);
  f.transport.refreshStorage(hub, f.station);
  assert.equal(f.commands.filter((c) => c.nestedCommandType === 1307).length, 1);
  f.station.emit('close', f.station);
  assert.equal(f.stationSettings().storage_total, undefined);
});

test('only sanitized, owner-bound RTSP information leaves the authenticated session', async (t) => {
  const f = await fixture(t);
  const url = 'rtsp://synthetic:private@' + ip + '/live7';
  const event = (value = url, channel = 2) => f.station.emit('rtsp url', f.station, channel, value);
  event();
  assert.equal(f.row().rtspEndpoint, undefined);
  f.report({ 1145: 1 });
  event(url, 3);
  assert.equal(f.row().rtspEndpoint, undefined);
  event();
  assert.deepEqual(f.row().rtspEndpoint, { host: ip, port: 554, path: '/live7' });
  assert.equal(JSON.stringify(f.row()).includes('private'), false);
  f.row().rtspEndpoint.port = 500;
  assert.equal(f.row().rtspEndpoint.port, 554);
  event('rtsp://' + ip + ':8554/live');
  assert.equal(f.row().rtspEndpoint.port, 8554);
  f.report({ 1145: 0 });
  f.report({ 1145: 1 });
  assert.equal(f.row().rtspEndpoint, undefined);
  for (const entry of [
    url + '?password=private',
    url + '#private',
    url + '/../live0',
    'rtsp://192.168.11.211/live7',
    'rtsp://' + ip + ':0/live',
    'rtsp://' + ip + ':65536/live',
    'https://' + ip + '/live2',
    'rtsp://' + ip + '/secret',
    'rtsp://' + ip + '/live9000',
    undefined,
  ]) {
    event(entry ?? '');
    assert.equal(f.row().rtspEndpoint, undefined);
  }
  assert.equal(rtspEndpoint('rtsp://8.8.8.8/live2', '8.8.8.8'), undefined);
  event();
  f.station.emit('close', f.station);
  f.transport.encryption.set(hub, 'lan-derived');
  assert.equal(f.row().rtspEndpoint, undefined);
});

test('the public API binds an administrative grant to the signed-in user and the exact device', async (t) => {
  const base = owner(),
    d = camera({ 1241: 1, 1298: 3 });
  const rows = [base, d];
  const cloud = cloudFixture({ inventory: rows });
  const client = new EufyMegaClient(cloud.options);
  t.after(() => client.close());
  await client.connect();
  const refresh = async () => {
    const result = await client.discoverDevices();
    assert.equal(
      result.devices.some((row) => row.settings),
      false,
    );
    return settings(await client.getDeviceState(d.device_sn)).speaker.writable;
  };
  assert.equal(await refresh(), true);
  const admin = { admin_user_id: 'other-owner', member_type: 1, member_user_id: 'fixture-user' };
  base.member = { ...admin };
  assert.equal(await refresh(), false);
  d.member = { ...admin, member_type: 0 };
  assert.equal(await refresh(), false);
  await fails(client.setDeviceSetting(d.device_sn, 'speaker', false), 'unsupported_setting');
  d.member = { ...admin, member_user_id: 'different' };
  assert.equal(await refresh(), false);
  d.member = { ...admin };
  assert.equal(await refresh(), true);
  d.member.admin_user_id = '';
  base.member.admin_user_id = '';
  assert.equal(client.cloud.canConfigure(base, d), false);
  d.member.admin_user_id = 'other-owner';
  base.member.admin_user_id = 'other-owner';
  const tr = client.transport;
  const station = tr.stations.get(hub),
    session = station.p2pSession;
  session.connected = true;
  tr.encryption.set(hub, 'lan-derived');
  session._sendCommand = async () => assert.fail('stale discovery must never send');
  session.keyWithoutAnswerPending = true;
  const p = client.setDeviceSetting(d.device_sn, 'speaker', false);
  await turn();
  assert.equal(session.sendQueue.length, 1);
  d.member.member_type = 0;
  await client.discoverDevices();
  session.keyWithoutAnswerPending = false;
  session.sendQueuedMessage();
  await fails(p, 'unsupported_setting');
  session.connected = false;
  assert.equal(await refresh(), false);
});

test('a shared HomeBase 2 account cannot set camera parameters or volumes', async (t) => {
  const rows = activeHomeBase2Inventory();
  for (const d of rows)
    d.member = { admin_user_id: 'different', member_type: 1, member_user_id: 'fixture-user' };
  rows[0].params = parameters({ 1230: 90 });
  rows.at(-1).params = parameters({ 1235: 7 });
  const client = new EufyMegaClient(cloudFixture({ inventory: rows }).options);
  t.after(() => client.close());
  await client.connect();
  const id = rows[0].device_sn;
  await fails(client.setDeviceSetting(id, 'speaker_volume', 'high'), 'unsupported_setting');
  await fails(
    client.setDeviceSetting(rows.at(-1).device_sn, 'alarm_volume', 9),
    'unsupported_setting',
  );
  rows.at(-1).member.admin_user_id = 'fixture-user';
  await client.discoverDevices();
  assert.equal(settings(await client.getDeviceState(id)).speaker_volume.writable, false);
  rows[0].member = { admin_user_id: 'fixture-user' };
  await client.discoverDevices();
  assert.equal(settings(await client.getDeviceState(id)).speaker_volume.writable, true);
});

test('a real vendor queue and result parser forward the exact property and cannot retry it', async (t) => {
  const f = await fixture(t);
  const { session } = f;
  delete session._sendCommand;
  const frames = [];
  session.connectAddress = { host: '192.0.2.1', port: 32108 };
  session.sendMessage = async (_name, _address, _type, data) => {
    frames.push(data);
  };
  session.socket.send = (msg, _port, _host, cb) => cb?.(null, msg.length);
  const reply = (code) => {
    const messages = [...session.messageStates.values()];
    assert.equal(messages.length, 1);
    const [state] = messages;
    assert.equal(state.channel, 2);
    const ack = Buffer.from([0xf1, 0xd1, 0, 6, 0xd1, P2PDataType.DATA, 0, 1, 0, 0]);
    ack.writeUInt16BE(state.sequence, 8);
    session.handleMsg(ack, { address: '192.0.2.1', port: 32108, family: 'IPv4', size: 10 });
    const data = Buffer.alloc(4);
    data.writeInt32LE(code);
    session.handleData({
      dataType: P2PDataType.DATA,
      type: 1,
      seqNo: state.sequence,
      commandId: state.commandType,
      bytesToRead: 4,
      signCode: 0,
      channel: state.channel,
      data,
    });
  };
  const write = f.set('notification_type', 'text_only');
  assert.equal(frames.length, 1);
  reply(0);
  await write;
  assert.equal(f.settings().notification_type.value, 'text_only');
  const next = f.set('microphone', true);
  reply(ErrorCode.ERROR_FAILED_TO_REQUEST);
  await fails(next, 'device_request_timeout');
  await turn();
  assert.equal(frames.length, 2);
  assert.equal(f.settings().microphone.value, null);
});

// Exercise the adapter's own encoders for every admitted type, without
// manufacturing hardware support for the resulting commands.
test('every advertised scalar choice and range endpoint prepares for the correct nonzero channel', async (t) => {
  const rows = [];
  for (const [model, profile] of Object.entries(deviceProfiles)) {
    if (
      profile.kind !== 'camera' ||
      profile.family === 'integrated' ||
      profile.features.live === 'blocked'
    )
      continue;
    for (const type of [profile.type, ...(profile.reportedTypes ?? [])])
      rows.push(camera({}, model, type, rows.length + 1));
  }
  const f = await fixture(t, [owner(), ...rows]);
  assert.equal(f.transport.cameras.size, rows.length);
  const keys = new Set();
  for (const [id, d] of f.transport.cameras) {
    for (const m of Object.values(d.getPropertiesMetadata())) {
      if (!m.writeable || !m.readable || typeof m.key !== 'number') continue;
      let seed = String(
        m.type === 'boolean' ? 1 : m.states ? Object.keys(m.states)[0] : (m.min ?? 1),
      );
      if (m.key === 1210 && d.isCamera2Product()) seed = '118';
      if (m.key === 1210 && [1, 4].includes(d.getDeviceType())) seed = '190';
      if (m.key === 1298) seed = String(3 | 4 | 8 | 32768 | 65536 | 131072);
      if (m.key === 1710)
        seed = JSON.stringify({
          notification_ring_onoff: 1,
          notification_motion_onoff: 1,
          notification_style: 2,
        });
      if (m.key === 2707) seed = JSON.stringify({ radar_wd_distance: 2 });
      if (m.key === 2708) seed = JSON.stringify({ radar_wd_time: 2 });
      if (m.key === 2723) seed = JSON.stringify({ ai_front_switch: 0, ai_bottom_switch: 1024 });
      if (m.key === 1246) seed = '2';
      if ([2705, 2716, 2715, 1421, 1422].includes(m.key)) continue;
      if ([2730, 2731].includes(m.key))
        seed = Buffer.from(
          JSON.stringify({
            cur_mode: 0,
            mode_0: { quality: Number(seed) },
            mode_1: { quality: 1 },
          }),
        ).toString('base64');
      d.updateRawProperty(m.key, seed, 'p2p');
    }
    const bindings = cameraSettings(f.station, d);
    assert.equal(new Set(bindings.map((b) => b.setting.key)).size, bindings.length, id);
    for (const binding of bindings) {
      const row = binding.setting;
      keys.add(row.key);
      const inputs =
        row.type === 'switch'
          ? [true, false]
          : row.type === 'number'
            ? [row.min, row.max]
            : row.options;
      for (const value of inputs) {
        if (row.value === value && binding.shared) continue;
        assert.doesNotThrow(
          () => prepareSetting(f.station, d.getChannel(), binding, value),
          id + ' ' + row.key + ' ' + value,
        );
      }
    }
  }
  assert.ok(
    keys.has('motion_tracking') && keys.has('light_brightness') && keys.has('chime_homebase'),
  );
  assert.equal(f.commands.length, 0);
});

test('only an encrypted session grants writes, shared reports, storage or an RTSP address', async (t) => {
  const f = await fixture(t);
  const event = () => f.station.emit('rtsp url', f.station, 2, 'rtsp://' + ip + '/live2');
  f.transport.encryption.set(hub, 'none');
  await fails(f.set('speaker', false), 'device_disconnected');
  f.report({ 1298: 3, 1145: 1 });
  event();
  f.transport.refreshStorage(hub, f.station);
  assert.equal(f.commands.length, 0);
  f.transport.encryption.set(hub, 'cipher');
  assert.equal(f.settings().motion_vehicle.writable, false);
  assert.equal(f.row().rtspEndpoint, undefined);
  f.report({ 1298: 3 });
  assert.equal(f.settings().motion_vehicle.writable, true);
  f.transport.cameras.get(f.id).updateRawProperty(1298, '7', 'push');
  assert.equal(f.settings().motion_vehicle.writable, false);
  f.session.connectAddress.host = '192.168.11.211';
  event();
  assert.equal(f.row().rtspEndpoint, undefined);
  f.session.connectAddress.host = ip;
  event();
  assert.equal(f.row().rtspEndpoint.host, ip);
  f.session.connectAddress.host = '192.168.11.211';
  assert.equal(f.row().rtspEndpoint, undefined);
});

test('clip options wait for the physical custom mode reading, including after a successful command', async (t) => {
  const f = await fixture(t);
  f.report({ 1246: 0 });
  assert.equal(f.settings().recording_clip_length.writable, false);
  const p = f.set('power_working_mode', 'custom_recording');
  f.result();
  await p;
  assert.equal(f.settings().power_working_mode.value, 'custom_recording');
  await fails(f.set('recording_clip_length', 43), 'unsupported_setting');
  f.report({ 1246: 2 });
  const clip = f.set('recording_clip_length', 43);
  f.result();
  await clip;
  assert.equal(f.settings().recording_clip_length.value, 43);
});

function notify(f, cmd, payload, channel = 0) {
  f.session.handleDataControl({
    commandId: C.CMD_NOTIFY_PAYLOAD,
    channel,
    signCode: 0,
    type: 0,
    seqNo: 0,
    dataType: P2PDataType.CONTROL,
    data: Buffer.from(JSON.stringify({ cmd, payload }) + '\0'),
  });
}

function realQueue(f) {
  const { session } = f;
  delete session._sendCommand;
  session.sendMessage = async () => {};
  session.socket.send = (msg, _port, _host, cb) => cb?.(null, msg.length);
  return (data, channel) => {
    const messages = [...session.messageStates.values()];
    assert.equal(messages.length, 1);
    const [state] = messages;
    session.handleData({
      dataType: P2PDataType.DATA,
      type: 1,
      seqNo: state.sequence,
      commandId: state.commandType,
      bytesToRead: data.length,
      signCode: 0,
      channel: channel ?? state.channel,
      data,
    });
  };
}

test('wall light cameras use an audio enable bit, not the eufyCam mute bit', async (t) => {
  const f = await fixture(t, [owner(), camera({ 1288: 1 }, 'T81A0', 10005)]);
  assert.equal(f.settings().audio_recording.value, true);
  const mute = f.set('audio_recording', false);
  assert.equal(JSON.parse(f.commands[0].p2pCommand.value).data, 0);
  f.result();
  await mute;
  assert.equal(f.settings().audio_recording.value, false);
});

test('a report before physical dispatch does not cancel a later accepted RTSP change', async (t) => {
  const f = await fixture(t);
  f.session.keyWithoutAnswerPending = true;
  const on = f.set('rtsp_stream', true);
  f.report({ 1145: 0 });
  assert.equal(f.commands.length, 0);
  f.session.keyWithoutAnswerPending = false;
  f.session.sendQueuedMessage();
  f.result();
  await on;
  assert.equal(f.settings().rtsp_stream.value, true);
  const off = f.set('rtsp_stream', false);
  assert.equal(f.commands.length, 2);
  f.result();
  await off;
  assert.equal(f.settings().rtsp_stream.value, false);
});

test('a hub notification withdraws a queued group and turning off RTSP drops the address', async (t) => {
  const f = await fixture(t);
  f.report({ 1298: 3, 1145: 1 });
  f.station.emit('rtsp url', f.station, 2, 'rtsp://' + ip + '/live2');
  assert.equal(f.row().rtspEndpoint.host, ip);
  f.session.keyWithoutAnswerPending = true;
  const update = f.set('motion_vehicle', true);
  notify(f, 1829, {
    params: [
      { dev_type: 2, param_type: 1298, param_value: '11' },
      { dev_type: 2, param_type: 1145, param_value: '0' },
    ],
  });
  f.session.keyWithoutAnswerPending = false;
  f.session.sendQueuedMessage();
  if (f.commands.length) f.result();
  await fails(update, 'unsupported_setting');
  assert.equal(f.commands.length, 0);
  assert.equal(f.settings().motion_pet.value, true);
  assert.equal(f.settings().rtsp_stream.value, false);
  assert.equal(f.row().rtspEndpoint, undefined);
});

test('invalid or duplicate device identities still occupy their HomeBase channel', async (t) => {
  for (const other of [[{ device_sn: '' }], [{ device_sn: 'DUP' }, { device_sn: 'DUP' }]]) {
    const conflict = other.map((x) => ({ ...camera(), device_channel: '02', ...x }));
    const target = camera({ 1145: 0 });
    const client = new EufyMegaClient(
      cloudFixture({ inventory: [owner(), target, ...conflict] }).options,
    );
    t.after(() => client.close());
    await client.connect();
    await client.discoverDevices();
    assert.equal((await client.getDeviceState(target.device_sn)).settings, undefined);
    await fails(
      client.setDeviceSetting(target.device_sn, 'rtsp_stream', true),
      'unsupported_setting',
    );
  }
});

test('a validated T8010 accepts a single storage read per idle period and parses the real result', async (t) => {
  const list = activeHomeBase2Inventory();
  const base = list.at(-1),
    d = list[0];
  const f = await fixture(t, [base, d]);
  const reply = realQueue(f);
  f.transport.refreshStorage(f.parent, f.station);
  f.transport.refreshStorage(f.parent, f.station);
  assert.equal(f.session.sendQueue.length, 0);
  assert.deepEqual(
    [...f.session.messageStates.values()].map((s) => s.commandType),
    [1144],
  );
  const data = Buffer.alloc(12);
  data.writeUInt32LE(15000, 4);
  data.writeUInt32LE(10000, 8);
  reply(data);
  assert.equal(f.stationSettings().storage_total.value, 14305);
  assert.equal(f.stationSettings().storage_free.value, 9536);
});

test('a malformed or oversized new doorbell group revokes its previous reading', async (t) => {
  const group = { notification_ring_onoff: 1, notification_motion_onoff: 1, notification_style: 2 };
  const f = await fixture(t, [owner(), camera({}, 'T8213', 91)]);
  for (const report of [
    () => f.report({ 1710: '{' }),
    () =>
      notify(f, 1829, { params: [{ dev_type: 2, param_type: 1710, param_value: 'x'.repeat(65) }] }),
  ]) {
    f.report({ 1710: group });
    assert.equal(f.settings().notification_ring.writable, true);
    report();
    assert.notEqual(f.settings().notification_ring?.writable, true);
    await fails(f.set('notification_ring', false), 'unsupported_setting');
    assert.equal(f.commands.length, 0);
  }
});

test('an unrelated bit or partial category cannot be the last detection', async (t) => {
  const f = await fixture(t);
  for (const mask of [8195, 3 | 65536, 3 | 131072]) {
    f.report({ 1298: mask });
    assert.throws(
      () =>
        prepareSetting(
          f.station,
          2,
          f.transport.settingBindings(f.id).find((x) => x.setting.key === 'motion_human'),
          false,
        ),
      { code: 'invalid_setting' },
    );
  }
  assert.equal(f.commands.length, 0);
});

test('new firmware cannot inherit previous settings from the camera cache', async (t) => {
  const f = await fixture(t);
  const d = { ...camera(), main_sw_version: '3.4.4.0' };
  const inventory = discover([owner(), d]);
  await f.transport.load(inventory.raw, inventory);
  assert.deepEqual(f.settings(), {});
  await fails(f.set('rtsp_stream', true), 'unsupported_setting');
});

test('the last event includes the final group grants and the first station report even at the default', async (t) => {
  const f = await fixture(t);
  const devices = [],
    stations = [];
  f.report({ 1298: 3 });
  f.transport.on('device', (row) => devices.push(row));
  f.transport.on('station', (row) => stations.push(row));
  f.report({ 1298: 3, 2111: 1 });
  f.station.updateRawProperty(1235, '26', 'p2p');
  f.station.updateRawProperty(1253, '0', 'p2p');
  await turn();
  assert.equal(settings(devices.at(-1)).motion_vehicle.writable, true);
  assert.deepEqual(settings(devices.at(-1)), f.settings());
  assert.equal(settings(stations.at(-1)).time_format.value, '12h');
  assert.deepEqual(settings(stations.at(-1)), f.stationSettings());
});

test('T8030 storage rejects command errors and drops a missing disk via the real parser', async (t) => {
  const f = await fixture(t);
  const info = { emmc_info: { disk_size: 14500, disk_used: 3500, work_status: 0, health: 0 } };
  notify(f, 1307, { mIntRet: 0, body: info });
  assert.equal(f.stationSettings().storage_free.value, 11000);
  notify(f, 1307, { mIntRet: -1, body: { emmc_info: { ...info.emmc_info, disk_used: 0 } } });
  assert.equal(f.stationSettings().storage_free.value, 11000);
  notify(f, 1307, { mIntRet: 0, body: { emmc_info: null, hdd_info: null } });
  assert.equal(f.stationSettings().storage_free, undefined);
});

test('an empty or short command result cannot acknowledge a setting', async (t) => {
  for (const length of [0, 1, 3]) {
    const f = await fixture(t);
    const reply = realQueue(f);
    const change = f.set('speaker', false);
    reply(Buffer.alloc(length));
    await fails(change, 'device_request_timeout');
    assert.equal(f.settings().speaker.value, null);
  }
});

test('storage requests wait for an idle round outside the key exchange and active commands', async (t) => {
  const f = await fixture(t);
  const reads = [];
  f.station.getStorageInfoEx = () => reads.push(true);
  f.station.getCameraInfo = () => f.station.emit('camera info params', f.station, []);
  f.station.emit('encryption ready', f.station, 'lan-derived');
  assert.equal(reads.length, 0);
  f.transport.commands.add(hub);
  f.transport.refreshEnabled();
  assert.equal(reads.length, 0);
  f.transport.commands.delete(hub);
  f.transport.refreshEnabled();
  f.transport.refreshEnabled();
  assert.equal(reads.length, 1);
});

test('a resolved channel conflict cannot restore a previous grant or local address', async (t) => {
  const d = camera({ 1298: 3, 1145: 1 });
  const f = await fixture(t, [owner(), d]);
  const reload = async (...extra) => {
    const inv = discover([owner(), d, ...extra]);
    await f.transport.load(inv.raw, inv);
  };
  f.report({ 1298: 3, 1145: 1 });
  f.station.emit('rtsp url', f.station, 2, 'rtsp://' + ip + '/live2');
  assert.equal(f.row().rtspEndpoint.host, ip);
  assert.equal(f.settings().motion_vehicle.writable, true);
  await reload({ ...d, device_sn: '' });
  assert.deepEqual(f.settings(), {});
  notify(f, 1829, {
    params: [
      { dev_type: 2, param_type: 1298, param_value: '11' },
      { dev_type: 2, param_type: 1145, param_value: '0' },
    ],
  });
  await reload();
  assert.equal(f.row().rtspEndpoint, undefined);
  assert.notEqual(f.settings().motion_vehicle?.writable, true);
  await fails(f.set('motion_vehicle', true), 'unsupported_setting');
  f.report({ 1298: 11, 1145: 0 });
  assert.equal(f.settings().motion_pet.value, true);
  const p = f.set('motion_vehicle', true);
  assert.equal(JSON.parse(f.commands[0].p2pCommand.value).payload.ai_detect_type, 15);
  f.result();
  await p;
});

async function releaseQueued(f, change) {
  f.session.keyWithoutAnswerPending = false;
  f.session.sendQueuedMessage();
  if (f.commands.length) f.result();
  await fails(change, 'unsupported_setting');
  assert.equal(f.commands.length, 0);
}

test('bad encoded siblings cannot swallow an updated doorbell schedule', async (t) => {
  const f = await fixture(t, [owner(), camera({}, 'T8213', 91)]);
  const rule = { start_h: '7', start_m: '2', end_h: '9', end_m: '8' };
  f.report({ 2711: rule, 2707: { radar_wd_distance: 2 } });
  f.session.keyWithoutAnswerPending = true;
  const change = f.set('package_guarding_start', '08:09');
  const params = parameters({ 2711: { ...rule, end_h: '10' } }).map((p) => ({ ...p, dev_type: 2 }));
  try {
    f.station.onCameraInfo({
      params,
      db_bypass_str: [{ channel: 2, param_type: 2707, param_value: null }],
    });
  } finally {
    await releaseQueued(f, change);
  }
  assert.equal(f.settings().package_guarding_end.value, '10:08');
  assert.notEqual(f.settings().loitering_detection_range?.writable, true);
  f.station.onCameraInfo({
    params,
    db_bypass_str: [null, { channel: 2, param_type: 2711, param_value: null }],
  });
  assert.notEqual(f.settings().package_guarding_start?.writable, true);
});

test('truncated hub reports revoke queued writes and addresses until a complete reading', async (t) => {
  const f = await fixture(t);
  for (const oversized of [false, true]) {
    f.report({ 1298: 3, 1145: 1 });
    f.station.emit('rtsp url', f.station, 2, 'rtsp://' + ip + '/live2');
    f.session.keyWithoutAnswerPending = true;
    const change = f.set('motion_vehicle', true);
    const params = [
      ...Array(32).fill({ dev_type: 2, param_type: 1241, param_value: '1' }),
      { dev_type: 2, param_type: 1298, param_value: '11' },
      { dev_type: 2, param_type: 1145, param_value: '0' },
    ];
    notify(
      f,
      1829,
      oversized ? JSON.stringify({ params, padding: 'z'.repeat(16384) }) : { params },
    );
    await releaseQueued(f, change);
    assert.equal(f.row().rtspEndpoint, undefined);
    assert.notEqual(f.settings().motion_vehicle?.writable, true);
    f.report({ 1298: 11, 1145: 0 });
    assert.equal(f.settings().motion_vehicle.writable, true);
    assert.equal(f.settings().motion_pet.value, true);
  }
});

test('a setting result must come from the requested channel on the wire', async (t) => {
  for (const channel of [3, 0, 2]) {
    const f = await fixture(t);
    const reply = realQueue(f);
    const change = f.set('speaker', false);
    reply(Buffer.alloc(4), channel);
    if (channel === 2) await change;
    else await fails(change, 'device_request_timeout');
    assert.equal(f.settings().speaker.value, channel === 2 ? false : null);
    assert.equal(f.session.messageStates.size, 0);
  }
});

test('malformed short loitering reports revoke a queued change for either parameter', async (t) => {
  const f = await fixture(t, [owner(), camera({}, 'T8213', 91)]);
  for (const [type, key, value] of [
    [2707, 'loitering_detection_range', '2ft'],
    [2708, 'loitering_detection_length', '20s'],
  ]) {
    f.report({ 2707: { radar_wd_distance: 2 }, 2708: { radar_wd_time: 4 } });
    f.session.keyWithoutAnswerPending = true;
    const change = f.set(key, value);
    notify(f, 1829, { params: [{ dev_type: 2, param_type: type, param_value: '{' }] });
    await releaseQueued(f, change);
    assert.notEqual(f.settings()[key]?.writable, true);
  }
});

test('an unrelated speaker report preserves the early RTSP response until acceptance', async (t) => {
  const f = await fixture(t);
  const change = f.set('rtsp_stream', true);
  f.station.emit('rtsp url', f.station, 2, 'rtsp://' + ip + '/live2');
  notify(f, 1829, { params: [{ dev_type: 2, param_type: 1241, param_value: '0' }] });
  assert.equal(f.row().rtspEndpoint, undefined);
  f.result();
  await change;
  assert.equal(f.row().rtspEndpoint?.host, ip);
  assert.equal(f.settings().speaker.value, false);
});

test('a successful storage refresh without media clears the previous HomeBase 3 counters', async (t) => {
  const f = await fixture(t);
  const info = { emmc_info: { disk_size: 14500, disk_used: 3500, work_status: 0, health: 0 } };
  notify(f, 1307, { mIntRet: 0, body: info });
  assert.equal(f.stationSettings().storage_free.value, 11000);
  notify(f, 1307, { mIntRet: 0, body: { body_version: 1 } });
  assert.equal(f.stationSettings().storage_free, undefined);
});

test('a status-only HomeBase 2 removal clears previously reported capacity', async (t) => {
  const rows = activeHomeBase2Inventory();
  const f = await fixture(t, [rows.at(-1), rows[0]]);
  f.station.emit('sd info ex', f.station, 0, 15000, 10000);
  assert.equal(f.stationSettings().storage_free.value, 9536);
  const reply = realQueue(f);
  f.transport.refreshStorage(f.parent, f.station);
  reply(Buffer.from([4, 0, 0, 0]));
  assert.equal(f.stationSettings().storage_free, undefined);
});

test('wire acknowledgements for camera zero and the station use their own channels', async (t) => {
  const f = await fixture(t, [
    { ...owner(), params: parameters({ 1176: ip, 1292: 12 }) },
    camera(sample, 'T8160', 19, 0),
  ]);
  const reply = realQueue(f);
  const update = f.set('speaker', false);
  reply(Buffer.alloc(4), 0);
  await update;
  assert.equal(f.settings().speaker.value, false);
  const station = f.transport.setDeviceSetting(hub, 'prompt_volume', 17);
  reply(Buffer.alloc(4), 255);
  await station;
  assert.equal(f.stationSettings().prompt_volume.value, 17);
});

test('RTSP cannot reuse a URL from before dispatch or after an off reading', async (t) => {
  for (const queued of [true, false]) {
    const f = await fixture(t);
    f.session.keyWithoutAnswerPending = queued;
    const change = f.set('rtsp_stream', true);
    if (!queued) f.report({ 1145: 0 });
    f.station.emit('rtsp url', f.station, 2, 'rtsp://' + ip + '/live2');
    f.session.keyWithoutAnswerPending = false;
    f.session.sendQueuedMessage();
    f.result();
    await change;
    f.report({ 1145: 1 });
    assert.equal(f.row().rtspEndpoint, undefined);
    f.station.emit('rtsp url', f.station, 2, 'rtsp://' + ip + '/live2');
    assert.equal(f.row().rtspEndpoint.host, ip);
  }
});

const lightParam = (value) => Buffer.from(JSON.stringify(value)).toString('base64');
const motionLight = { brightness: 40, enable: 1, mode: 0, time: 60 };

test('T8425 encodes only the requested change in a complete motion light group', async (t) => {
  const f = await fixture(t, [owner(), camera({ 1422: lightParam(motionLight) }, 'T8425', 47)]);
  assert.equal(f.settings().light_brightness_motion.writable, false);
  for (const [key, value, field, expected] of [
    ['light_brightness_motion', 0, 'brightness', 0],
    ['light_brightness_motion', 100, 'brightness', 100],
    ['light_motion_timer', '900s', 'time', 900],
    ['light_motion_triggered', false, 'enable', 0],
    ['light_motion_activation', 'fast', 'mode', 1],
  ]) {
    f.report({ 1422: lightParam(motionLight) });
    const all = f.settings();
    assert.deepEqual(all.light_motion_timer.options, ['30s', '60s', '180s', '300s', '900s']);
    assert.equal(all.light_motion_activation.value, 'smart');
    assert.equal(all.light_motion_triggered.value, true);
    assert.equal(all.light_brightness_motion.value, 40);
    const change = f.set(key, value);
    const cmd = f.commands.at(-1);
    const send = JSON.parse(cmd.p2pCommand.value);
    assert.equal(cmd.p2pCommand.channel, 2);
    assert.equal(send.mChannel, 2);
    assert.equal(send.cmd, 1422);
    assert.deepEqual(send.payload, { ...motionLight, [field]: expected });
    f.result();
    await change;
    assert.equal(f.settings()[key].writable, false);
    await fails(f.set('light_brightness_motion', 50), 'unsupported_setting');
  }
  assert.equal(f.commands.length, 5);
});

test('motion light grants expire with stale, ambiguous or incompatible readings', async (t) => {
  const f = await fixture(t, [owner(), camera({}, 'T8425', 47)]);
  const report = (raw) => f.report({ 1422: lightParam(raw) });
  for (const bad of [
    { brightness: 40 },
    { ...motionLight, private: 'excluded' },
    { ...motionLight, time: 20 },
    { ...motionLight, mode: 2 },
    { ...motionLight, enable: '1' },
    { ...motionLight, brightness: 101 },
  ]) {
    report(bad);
    assert.equal(f.settings().light_motion_triggered, undefined);
    assert.equal(f.settings().light_brightness_motion, undefined);
    assert.equal(f.settings().light_motion_timer, undefined);
    assert.equal(f.settings().light_motion_activation, undefined);
    assert.equal(JSON.stringify(f.row()).includes('excluded'), false);
  }
  report(motionLight);
  f.session.keyWithoutAnswerPending = true;
  const change = f.set('light_motion_timer', '30s');
  report({ ...motionLight, brightness: 63 });
  await releaseQueued(f, change);
  assert.equal(f.settings().light_brightness_motion.value, 63);
  const unsupported = await fixture(t, [owner(), camera({}, 'T8426', 87)]);
  unsupported.report({ 1422: lightParam(motionLight), 1421: lightParam({ brightness: 60 }) });
  assert.equal(unsupported.settings().light_brightness_motion, undefined);
  assert.equal(unsupported.settings().light_brightness_schedule, undefined);
  assert.equal(unsupported.settings().light_motion_timer, undefined);
});

test('T8425 cannot replace a private schedule with a brightness-only command', async (t) => {
  const f = await fixture(t, [owner(), camera({}, 'T8425', 47)]);
  f.report({
    1421: lightParam({
      brightness: 40,
      schedule: [],
      longitude: 'private',
      latitude: 'private',
      sunset2rise: 0,
    }),
  });
  assert.equal(f.settings().light_brightness_schedule, undefined);
  assert.equal(JSON.stringify(f.row()).includes('private'), false);
  await fails(f.set('light_brightness_schedule', 50), 'unsupported_setting');
  f.report({ 1421: lightParam({ brightness: 40 }) });
  assert.equal(f.settings().light_brightness_schedule.value, 40);
  const change = f.set('light_brightness_schedule', 60);
  const sent = JSON.parse(f.commands[0].p2pCommand.value);
  assert.equal(sent.cmd, 1421);
  assert.deepEqual(sent.payload, { brightness: 60 });
  f.result();
  await change;
  assert.equal(f.settings().light_brightness_schedule.writable, false);
});

test('intermediate discovery must invalidate settings before lazy transport reload', async (t) => {
  const d = camera({ 1298: 3, 1145: 1 });
  const rows = [owner(), d];
  const client = new EufyMegaClient(cloudFixture({ inventory: rows }).options);
  t.after(() => client.close());
  await client.connect();
  await client.discoverDevices();
  await client.getDeviceState(d.device_sn);
  const tr = client.transport,
    station = tr.stations.get(hub),
    session = station.p2pSession;
  session.connected = true;
  session.connectAddress = { host: ip, port: 32108 };
  tr.encryption.set(hub, 'lan-derived');
  station.onCameraInfo({ params: d.params.map((p) => ({ ...p, dev_type: 2 })) });
  station.emit('rtsp url', station, 2, 'rtsp://' + ip + '/live2');
  const current = () => client.getDeviceState(d.device_sn);
  assert.equal((await current()).rtspEndpoint.host, ip);
  assert.equal(settings(await current()).motion_vehicle.writable, true);
  rows.push({ ...d, device_sn: '' });
  await client.discoverDevices();
  notify({ session }, 1829, { params: [{ dev_type: 2, param_type: 1298, param_value: '11' }] });
  rows.pop();
  await client.discoverDevices();
  const after = await current();
  session.connected = false;
  assert.equal(after.rtspEndpoint, undefined);
  assert.notEqual(settings(after).motion_vehicle?.writable, true);
  await fails(client.setDeviceSetting(d.device_sn, 'motion_vehicle', true), 'unsupported_setting');
});

test('inventory turning off RTSP revokes the address without a new camera report', async (t) => {
  const d = camera({ 1145: 1, 1241: 1 });
  const f = await fixture(t, [owner(), d]);
  const send = (params) =>
    notify(f, 1829, { params: parameters(params).map((p) => ({ ...p, dev_type: 2 })) });
  f.station.emit('rtsp url', f.station, 2, 'rtsp://' + ip + '/live2');
  assert.equal(f.row().rtspEndpoint.host, ip);
  const inv = discover([owner(), camera({ 1145: 0, 1241: 1 })]);
  await f.transport.load(inv.raw, inv);
  send({ 1241: 0 });
  send({ 1145: 1 });
  assert.equal(f.settings().rtsp_stream.value, true);
  assert.equal(f.row().rtspEndpoint, undefined);
});

test('a HomeBase 2 storage result from another channel cannot change the counters', async (t) => {
  for (const data of [Buffer.from([4, 0, 0, 0]), Buffer.alloc(12)]) {
    const rows = activeHomeBase2Inventory();
    const f = await fixture(t, [rows.at(-1), rows[0]]);
    f.station.emit('sd info ex', f.station, 0, 15000, 10000);
    if (data.length === 12) {
      data.writeUInt32LE(13000, 4);
      data.writeUInt32LE(12000, 8);
    }
    const reply = realQueue(f);
    f.transport.refreshStorage(f.parent, f.station);
    reply(data, 2);
    assert.equal(f.stationSettings().storage_free.value, 9536);
  }
});

test('new inventory cannot leave a local motion timer or scheduled light grant behind', async (t) => {
  const d = (values) => camera(values, 'T8425', 47);
  const f = await fixture(t, [owner(), d({})]);
  const local = { 1421: lightParam({ brightness: 40 }), 1422: lightParam(motionLight) };
  const changed = {
    1421: lightParam({ brightness: 40, schedule: [] }),
    1422: lightParam({ ...motionLight, time: 900 }),
  };
  const inventory = (values) => discover([owner(), d(values)]);
  const replace = async (values) => {
    const inv = inventory(values);
    await f.transport.load(inv.raw, inv);
  };
  f.report(local);
  await replace({
    1421: local[1421],
    1422: lightParam({ time: 60, enable: 1, brightness: 40, mode: 0 }),
  });
  for (const key of ['light_brightness_schedule', 'light_brightness_motion'])
    assert.equal(f.settings()[key].writable, true);
  await replace(changed);
  for (const key of ['light_brightness_schedule', 'light_brightness_motion']) {
    assert.notEqual(f.settings()[key]?.writable, true);
    await fails(f.set(key, 50), 'unsupported_setting');
  }
  assert.equal(f.commands.length, 0);
  f.report(changed);
  assert.equal(f.settings().light_brightness_schedule, undefined);
  assert.equal(f.settings().light_motion_timer.value, '900s');
  const write = f.set('light_brightness_motion', 50);
  assert.equal(JSON.parse(f.commands[0].p2pCommand.value).payload.time, 900);
  f.result();
  await write;
});

test('a disputed detection mask revokes a grouped grant even across lazy and malformed inventory', async (t) => {
  const f = await fixture(t, [owner(), camera({})]);
  for (const param_value of ['7', 'broken', '03']) {
    f.report({ 1298: 3 });
    assert.equal(f.settings().motion_vehicle.writable, true);
    const dispute = camera({});
    dispute.params = [{ param_type: '1298', param_value }];
    f.transport.reconcileSettings(discover([owner(), dispute]));
    const matching = discover([owner(), camera({ 1298: 3 })]);
    await f.transport.load(matching.raw, matching);
    assert.notEqual(f.settings().motion_vehicle?.writable, true);
    await fails(f.set('motion_vehicle', true), 'unsupported_setting');
  }
  assert.equal(f.commands.length, 0);
});

test('an inventory RTSP off or malformed switch cannot resurrect the last address', async (t) => {
  for (const [param_type, param_value] of [
    ['1145', '0'],
    [1145, '01'],
    ['1145', 'true '],
  ]) {
    const f = await fixture(t, [owner(), camera({ 1145: 1 })]);
    f.station.emit('rtsp url', f.station, 2, 'rtsp://' + ip + '/live2');
    assert.equal(f.row().rtspEndpoint.host, ip);
    const off = camera({});
    off.params = [{ param_type, param_value }];
    const inv = discover([owner(), off]);
    await f.transport.load(inv.raw, inv);
    f.report({ 1145: 1 });
    assert.equal(f.settings().rtsp_stream.value, true);
    assert.equal(f.row().rtspEndpoint, undefined);
  }
});

test('SDINFO_EX ignores a wrong channel without consuming the request or sequence mapping', async (t) => {
  for (const mapped of [false, true]) {
    const rows = activeHomeBase2Inventory();
    const f = await fixture(t, [rows.at(-1), rows[0]]);
    f.station.emit('sd info ex', f.station, 0, 15000, 10000);
    realQueue(f);
    f.transport.refreshStorage(f.parent, f.station);
    const [request] = f.session.messageStates.values();
    const seqNo = mapped ? 550 : request.sequence;
    if (mapped) f.session.p2pSeqMapping.set(seqNo, request.sequence);
    const results = [];
    f.station.on('command result', (_, r) => results.push(r));
    const reply = (channel) => {
      const data = Buffer.alloc(12);
      data.writeUInt32LE(13000, 4);
      data.writeUInt32LE(12000, 8);
      f.session.handleData({
        dataType: P2PDataType.DATA,
        type: 1,
        seqNo,
        commandId: request.commandType,
        bytesToRead: data.length,
        signCode: 0,
        channel,
        data,
      });
    };
    reply(2);
    assert.equal(results.length, 0);
    assert.equal(f.session.messageStates.size, 1);
    assert.equal(f.stationSettings().storage_free.value, 9536);
    reply(request.channel);
    assert.equal(results.length, 1);
    assert.equal(f.session.messageStates.size, 0);
    assert.equal(f.stationSettings().storage_free.value, 11444);
    if (mapped) assert.equal(f.session.p2pSeqMapping.has(seqNo), false);
  }
});

test('late RTSP after an inventory withdrawal waits for fresh enablement and a new URL', async (t) => {
  for (const [param_type, param_value] of [
    ['1145', '0'],
    [1145, '01'],
  ]) {
    const f = await fixture(t, [owner(), camera({ 1145: 0 })]);
    f.report({ 1145: 1 });
    const emit = () => f.station.emit('rtsp url', f.station, 2, 'rtsp://' + ip + '/live2');
    emit();
    assert.equal(f.row().rtspEndpoint.host, ip);
    const off = camera({});
    off.params = [{ param_type, param_value }];
    const inv = discover([owner(), off]);
    f.transport.reconcileSettings(inv);
    emit();
    assert.equal(f.row().rtspEndpoint, undefined);
    await f.transport.load(inv.raw, inv);
    emit();
    assert.equal(f.row().rtspEndpoint, undefined);
    f.report({ 1145: 1 });
    assert.equal(f.row().rtspEndpoint, undefined);
    emit();
    assert.equal(f.row().rtspEndpoint.host, ip);
  }
});

test('a report after discovery is newer than the same inventory at lazy load', async (t) => {
  const f = await fixture(t, [owner(), camera({ 1298: 3, 1145: 1 })]);
  f.report({ 1298: 3, 1145: 1 });
  const inv = discover([owner(), camera({ 1298: 7, 1145: 0 })]);
  f.transport.reconcileSettings(inv);
  assert.notEqual(f.settings().motion_vehicle.writable, true);
  f.report({ 1298: 3, 1145: 1 });
  f.station.emit('rtsp url', f.station, 2, 'rtsp://' + ip + '/live2');
  assert.equal(f.settings().motion_vehicle.writable, true);
  await f.transport.load(inv.raw, inv);
  assert.equal(f.settings().motion_vehicle.writable, true);
  assert.equal(f.row().rtspEndpoint.host, ip);
});

function storageWire(f) {
  const { session } = f;
  realQueue(f);
  session.sendAck = () => {};
  const source = { address: '192.0.2.1', port: 32108, family: 'IPv4' };
  const acknowledge = (request) => {
    const ack = Buffer.from([0xf1, 0xd1, 0, 6, 0xd1, P2PDataType.DATA, 0, 1, 0, 0]);
    ack.writeUInt16BE(request.sequence, 8);
    session.handleMsg(ack, { ...source, size: ack.length });
  };
  const read = () => {
    f.transport.storageRequested.clear();
    f.transport.refreshStorage(f.parent, f.station);
    const request = [...session.messageStates.values()].at(-1);
    assert.equal(request.commandType, C.CMD_SDINFO_EX);
    acknowledge(request);
    return request;
  };
  const packet = (seq, channel, free = 12000, command = C.CMD_SDINFO_EX, code = 0) => {
    const msg = Buffer.alloc(36);
    msg.writeUInt16BE(0xf1d0);
    msg.writeUInt16BE(msg.length - 4, 2);
    msg.writeUInt16BE(0xd100 | P2PDataType.DATA, 4);
    msg.writeUInt16BE(seq, 6);
    msg.write('XZYH', 8);
    msg.writeUInt16LE(command, 12);
    msg.writeUInt32LE(12, 14);
    msg[20] = channel;
    msg[22] = 1;
    msg.writeInt32LE(code, 24);
    msg.writeUInt32LE(13000, 28);
    msg.writeUInt32LE(free, 32);
    return msg;
  };
  const submit = (msg) => session.handleMsg(msg, { ...source, size: msg.length });
  const send = (...args) => submit(packet(...args));
  const combine = (seq, commands) => {
    const msg = Buffer.concat(
      commands.map((cmd, i) => packet(seq, 255, 0, cmd).subarray(i === 0 ? 0 : 8)),
    );
    msg.writeUInt16BE(msg.length - 4, 2);
    submit(msg);
  };
  const fragment = (seq, ...buffers) => {
    const msg = Buffer.concat([packet(seq, 255).subarray(0, 8), ...buffers]);
    msg.writeUInt16BE(msg.length - 4, 2);
    submit(msg);
  };
  const payload = (free, code = 0) => packet(0, 255, free, C.CMD_SDINFO_EX, code).subarray(8);
  return { read, send, acknowledge, combine, fragment, payload };
}

for (const seq of [0, 1])
  test(
    'storage receives a valid datagram after a wrong channel at wire sequence ' + seq,
    async (t) => {
      const rows = activeHomeBase2Inventory();
      const f = await fixture(t, [rows.at(-1), rows[0]]);
      f.station.emit('sd info ex', f.station, 0, 15000, 10000);
      const { read, send } = storageWire(f);
      const req = read();
      send(0, 2);
      assert.equal(f.stationSettings().storage_free.value, 9536);
      assert.equal(f.session.messageStates.get(req.sequence), req);
      send(seq, 255);
      assert.equal(f.stationSettings().storage_free.value, 11444);
      assert.equal(f.session.messageStates.size, 0);
      assert.equal(f.session.p2pSeqMapping.size, 0);
      send(seq, 255, 1);
      assert.equal(f.stationSettings().storage_free.value, 11444);
      read();
      send(seq + 1, 255, 10000);
      assert.equal(f.stationSettings().storage_free.value, 9536);
      assert.equal(f.session.messageStates.size, 0);
      assert.equal(f.session.p2pSeqMapping.size, 0);
    },
  );

test('a late storage replacement cannot complete a different read after timeout', async (t) => {
  const rows = activeHomeBase2Inventory();
  const f = await fixture(t, [rows.at(-1), rows[0]]);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { read, send } = storageWire(f);
  read();
  send(0, 2);
  assert.equal(f.session.messageStates.size, 1);
  t.mock.timers.tick(f.session.MAX_COMMAND_RESULT_WAIT + 1);
  assert.equal(f.session.messageStates.size, 0);
  assert.equal(f.session.p2pSeqMapping.size, 0);
  assert.equal(f.session.misplacedStorage, undefined);
  const next = read();
  send(0, 255, 1);
  assert.equal(f.session.messageStates.get(next.sequence), next);
  assert.equal(f.stationSettings().storage_free, undefined);
  send(1, 255);
  assert.equal(f.stationSettings().storage_free.value, 11444);
  assert.equal(f.session.messageStates.size, 0);
});

test('a queued valid storage result and the following request retain their own sequence', async (t) => {
  const rows = activeHomeBase2Inventory();
  const f = await fixture(t, [rows.at(-1), rows[0]]);
  const { read, send } = storageWire(f);
  read();
  send(1, 255);
  send(0, 2);
  assert.equal(f.stationSettings().storage_free.value, 11444);
  assert.equal(f.session.messageStates.size, 0);
  read();
  send(2, 255, 10000);
  assert.equal(f.stationSettings().storage_free.value, 9536);
  assert.equal(f.session.p2pSeqMapping.size, 0);
});

test('T8213 uses the existing camera switch on its own channel with a real reading and exact grant', async (t) => {
  const f = await fixture(t, [owner(), camera({ 1035: 0 }, 'T8213', 91)]);
  f.report({ 1035: 0 });
  const { transport: tr, id } = f;
  assert.equal(tr.cameraCapabilities(id).enable.available, true);
  assert.equal(f.row().enabled, true);
  assert(!('camera_enabled' in f.settings()));
  await fails(f.set('camera_enabled', false), 'unsupported_setting');
  for (const enabled of [false, true]) {
    const change = tr.setEnabled(id, enabled);
    await turn();
    const cmd = f.commands.at(-1);
    assert.equal(cmd.p2pCommand.commandType, 1035);
    assert.equal(cmd.p2pCommand.channel, 2);
    assert.equal(cmd.p2pCommand.value, enabled ? 0 : 1);
    assert.equal(cmd.p2pCommand.valueSub, 2);
    assert.equal(typeof cmd.customData.dispatchOnce, 'function');
    f.result(0, f.commands.length - 1, { channel: 1 });
    assert.equal(f.row().enabled, !enabled);
    f.result();
    assert.equal((await change).enabled, enabled);
    assert.equal(f.row().enabled, enabled);
    f.report({ 1035: enabled ? 0 : 1 });
  }
  assert.equal(f.commands.length, 2);
  f.report({ 1035: 'unknown' });
  await fails(tr.setEnabled(id, false), 'operation_outside_hardware_scope');
  assert.equal(f.commands.length, 2);
});

test('T8213 requires an encrypted, undisputed channel, ownership or admin rights and a switch report', async (t) => {
  const d = camera({ 1035: 1 }, 'T8213', 91);
  for (const [device, extra, allowed] of [
    [camera({}, 'T8213', 91), [], true],
    [d, [], false],
    [d, [camera({ 1035: 0 })], true],
    [camera({ 1035: 0 }, 'T8213', 91, 255), [], true],
  ]) {
    const f = await fixture(t, [owner(), device, ...extra], { canConfigure: () => allowed });
    if (device.params.length) f.report({ 1035: 1 });
    assert.equal(f.transport.cameraCapabilities(f.id).enable.available, false);
    await fails(f.transport.setEnabled(f.id, true), 'operation_outside_hardware_scope');
    assert.equal(f.commands.length, 0);
  }
  const f = await fixture(t, [owner(), d]);
  f.report({ 1035: 1 });
  f.transport.encryption.set(hub, 'none');
  await fails(f.transport.setEnabled(f.id, true), 'device_disconnected');
  f.transport.encryption.set(hub, 'cipher');
  let allowed = true;
  f.transport.canConfigure = () => allowed;
  f.session.keyWithoutAnswerPending = true;
  const change = f.transport.setEnabled(f.id, true);
  await turn();
  assert.equal(f.session.sendQueue.length, 1);
  allowed = false;
  f.session.keyWithoutAnswerPending = false;
  f.session.sendQueuedMessage();
  await fails(change, 'operation_outside_hardware_scope');
  assert.equal(f.commands.length, 0);
});

test('the doorbell camera switch preserves fresh readings and sends no repeat after uncertain acceptance', async (t) => {
  const f = await fixture(t, [owner(), camera({ 1035: 0 }, 'T8213', 91)]);
  f.report({ 1035: 0 });
  const write = (enabled) => f.transport.setEnabled(f.id, enabled);
  const a = write(false);
  await turn();
  f.report({ 1035: 0 });
  f.result();
  assert.equal((await a).enabled, false);
  assert.equal(f.row().enabled, true);
  const b = write(false);
  await turn();
  f.result(7);
  await fails(b, 'enable_switch_rejected');
  assert.equal(f.row().enabled, true);
  const queued = write(false);
  await turn();
  f.result(ErrorCode.ERROR_FAILED_TO_REQUEST);
  await fails(queued, 'enable_switch_unconfirmed');
  assert.equal(f.row().enabled, null);
  await fails(write(true), 'operation_outside_hardware_scope');
  assert.equal(f.commands.length, 3);
  assert.equal(f.commands.at(-1).customData.dispatchOnce(), false);
  f.report({ 1035: 1 });
  assert.equal(f.row().enabled, false);
  const ctrl = new AbortController();
  ctrl.abort();
  await fails(f.transport.setEnabled(f.id, true, ctrl.signal), 'cancelled');
  assert.equal(f.commands.length, 3);
});

test('T8213 rejects queued switches after a malformed camera reading', async (t) => {
  for (const info of [
    { params: [{ dev_type: 2, param_type: 1035, param_value: null }] },
    { db_bypass_str: [{ channel: 2, param_type: 1035, param_value: '!' }] },
  ]) {
    const f = await fixture(t, [owner(), camera({ 1035: 0 }, 'T8213', 91)]);
    f.report({ 1035: 0 });
    f.session.keyWithoutAnswerPending = true;
    const queued = f.transport.setEnabled(f.id, false);
    const rejected = fails(queued, 'operation_outside_hardware_scope');
    await turn();
    assert.equal(f.session.sendQueue.length, 1);
    f.station.onCameraInfo(info);
    f.session.keyWithoutAnswerPending = false;
    f.session.sendQueuedMessage();
    if (f.commands.length) f.result();
    await rejected;
    assert.equal(f.row().enabled, null);
    assert.equal(f.commands.length, 0);
    f.report({ 1035: 1 });
    assert.equal(f.row().enabled, false);
  }
});

test('T8213 takes a fresh switch notification before the command result and withdraws a truncated grant', async (t) => {
  const f = await fixture(t, [owner(), camera({ 1035: 0 }, 'T8213', 91)]);
  f.report({ 1035: 0 });
  const write = f.transport.setEnabled(f.id, false);
  await turn();
  const report = (value, channel = 2) =>
    notify(f, 1829, { params: [{ dev_type: channel, param_type: 1035, param_value: value }] });
  report('0');
  f.result();
  await write;
  assert.equal(f.row().enabled, true);
  report('1', 3);
  assert.equal(f.row().enabled, true);
  report('1');
  assert.equal(f.row().enabled, false);
  f.station.emit('param report', f.station, [], true);
  assert.equal(f.row().enabled, null);
  assert.equal(f.transport.cameraCapabilities(f.id).enable.available, false);
  report('0');
  assert.equal(f.row().enabled, true);
});

test('T8213 ignores switch readings before the session is encrypted', async (t) => {
  const f = await fixture(t, [owner(), camera({}, 'T8213', 91)]);
  f.transport.encryption.delete(hub);
  f.report({ 1035: 0 });
  f.transport.encryption.set(hub, 'cipher');
  assert.equal(f.row().enabled, null);
  assert.equal(f.transport.cameraCapabilities(f.id).enable.available, false);
  f.report({ 1035: 0 });
  assert.equal(f.row().enabled, true);
});

async function pendingDiscovery(t) {
  const base = owner();
  base.params.push(...parameters({ 1292: 15 }));
  const d = camera({ 1145: 1 });
  const rows = [base, d];
  const client = new EufyMegaClient(cloudFixture({ inventory: rows }).options);
  await client.connect();
  await client.discoverDevices();
  await client.getDeviceState(d.device_sn);
  const transport = client.transport,
    station = transport.stations.get(hub),
    session = station.p2pSession;
  session.sendMessage = async () => {};
  session.socket.send = (msg, _port, _host, cb) => cb?.(null, msg.length);
  session.connected = true;
  t.after(async () => {
    session.connected = false;
    await client.close();
  });
  session.connectAddress = { host: ip, port: 32108 };
  transport.encryption.set(hub, 'lan-derived');
  const local = () =>
    station.onCameraInfo({ params: parameters({ 1145: 1 }).map((p) => ({ ...p, dev_type: 2 })) });
  local();
  station.emit('rtsp url', station, 2, 'rtsp://' + ip + '/live1');
  rows[0] = { ...owner(), params: parameters({ 1176: ip, 1292: 22 }) };
  rows[1] = camera({ 1145: 0 });
  await client.discoverDevices();
  return { client, transport, station, rows, local, id: d.device_sn };
}
test('public client retains a fresh local RTSP address through lazy load without restoring an old one', async (t) => {
  const { client, transport, station, local, id } = await pendingDiscovery(t);
  assert.equal(transport.device(id).rtspEndpoint, undefined);
  local();
  station.emit('rtsp url', station, 2, 'rtsp://' + ip + '/live2');
  assert.equal(transport.device(id).rtspEndpoint, undefined);
  const row = await client.getDeviceState(id);
  assert.equal(settings(row).rtsp_stream.value, true);
  assert.deepEqual(row.rtspEndpoint, { host: ip, port: 554, path: '/live2' });
});
test('public client keeps repeated station observations that follow discovery', async (t) => {
  const { client, station } = await pendingDiscovery(t);
  station.updateRawProperty(1292, '15', 'p2p');
  const row = await client.getStationState(hub);
  assert.equal(settings(row).prompt_volume.value, 15);
});
test('queued storage correction wins only for the pending read before an earlier reply arrives', async (t) => {
  const rows = activeHomeBase2Inventory();
  const f = await fixture(t, [rows.at(-1), rows[0]]);
  const { read, send, acknowledge } = storageWire(f);
  f.session.sendCommandWithInt({ commandType: C.CMD_CAMERA_INFO, value: 255, channel: 255 });
  const [first] = f.session.messageStates.values();
  acknowledge(first);
  const storage = read();
  assert.equal(storage.sequence, 1);
  send(1, 2);
  send(1, 255);
  send(1, 3, 111);
  assert.equal(f.stationSettings().storage_free, undefined);
  send(0, 255, 0, C.CMD_CAMERA_INFO);
  assert.equal(f.stationSettings().storage_free?.value, 11444);
  assert.equal(f.session.messageStates.size, 0);
  assert.equal(f.session.p2pSeqMapping.size, 0);
});
test('storage corrections survive sequence rollover without consuming the next reading', async (t) => {
  const rows = activeHomeBase2Inventory();
  const f = await fixture(t, [rows.at(-1), rows[0]]);
  const { read, send } = storageWire(f);
  f.session.expectedSeqNo[P2PDataType.DATA] = 65535;
  f.session.p2pDataSeqNumber = 65535;
  read();
  send(65535, 2);
  send(65535, 255);
  assert.equal(f.stationSettings().storage_free?.value, 11444);
  read();
  send(0, 255, 10000);
  assert.equal(f.stationSettings().storage_free.value, 9536);
  assert.equal(f.session.currentMessageState[P2PDataType.DATA].queuedData.size, 0);
});

test('a pending discovery never retains an RTSP address after a permission change', async (t) => {
  const { client, transport, station, rows, local, id } = await pendingDiscovery(t);
  rows[0].member = {
    admin_user_id: 'another-user',
    member_type: 0,
    member_user_id: 'fixture-user',
  };
  await client.discoverDevices();
  local();
  station.emit('rtsp url', station, 2, 'rtsp://' + ip + '/live2');
  assert.equal(transport.endpoints.has(id), false);
  assert.equal((await client.getDeviceState(id)).rtspEndpoint, undefined);
});

test('queued storage correction cannot replace an earlier valid observation or a different command', async (t) => {
  for (const first of [C.CMD_SDINFO_EX, C.CMD_CAMERA_INFO]) {
    const rows = activeHomeBase2Inventory();
    const f = await fixture(t, [rows.at(-1), rows[0]]);
    const { read, send, acknowledge } = storageWire(f);
    f.session.sendCommandWithInt({ commandType: C.CMD_CAMERA_INFO, value: 255, channel: 255 });
    acknowledge([...f.session.messageStates.values()][0]);
    if (first === C.CMD_SDINFO_EX) read();
    else {
      f.session.sendCommandWithInt({ commandType: C.CMD_CAMERA_INFO, value: 255, channel: 255 });
      acknowledge([...f.session.messageStates.values()].at(-1));
    }
    send(1, 255, 10000, first);
    send(1, 255, 100);
    send(0, 255, 0, C.CMD_CAMERA_INFO);
    assert.equal(
      f.stationSettings().storage_free?.value,
      first === C.CMD_SDINFO_EX ? 9536 : undefined,
    );
    assert.equal(f.session.messageStates.size, 0);
  }
});

for (const seq of [0, 65534, 65535])
  test('storage correction waiting behind combined results at ' + seq, async (t) => {
    const rows = activeHomeBase2Inventory();
    const f = await fixture(t, [rows.at(-1), rows[0]]);
    const { read, send, acknowledge, combine } = storageWire(f);
    f.session.expectedSeqNo[P2PDataType.DATA] = seq;
    f.session.p2pDataSeqNumber = seq;
    const earlier = [C.CMD_CAMERA_INFO, C.CMD_GET_ALARM_MODE];
    for (const commandType of earlier) {
      f.session.sendCommandWithInt({ commandType, value: 255, channel: 255 });
      acknowledge([...f.session.messageStates.values()].at(-1));
    }
    const storage = read();
    assert.equal(storage.sequence, 2);
    const ahead = (seq + 1) & 65535;
    send(ahead, 2);
    send(ahead, 255);
    send(ahead, 3, 111);
    assert.equal(f.stationSettings().storage_free, undefined);
    combine(seq, earlier);
    assert.equal(f.session.offsetDataSeqNumber, 1);
    assert.equal(f.stationSettings().storage_free?.value, 11444);
    assert.equal(f.session.messageStates.size, 0);
    assert.equal(f.session.p2pSeqMapping.size, 0);
    read();
    send((seq + 2) & 65535, 255, 10000);
    assert.equal(f.stationSettings().storage_free.value, 9536);
    assert.equal(f.session.messageStates.size, 0);
  });

for (const replacement of ['firmware', 'membership'])
  test(
    'prior HomeBase readings do not filter a replacement after a change of ' + replacement,
    async (t) => {
      const { client, transport, station, rows } = await pendingDiscovery(t);
      if (replacement === 'firmware') rows[0].main_sw_version = '3.8.9.5';
      else rows[0].member = { ...rows[0].member, member_user_id: 'fixture-user', member_type: 2 };
      await client.discoverDevices();
      if (replacement === 'firmware') station.updateRawProperty(1292, '15', 'p2p');
      else
        notify({ session: station.p2pSession }, 1829, {
          params: [{ dev_type: 255, param_type: 1292, param_value: '15' }],
        });
      const row = await client.getStationState(hub);
      assert.notEqual(transport.stations.get(hub), station);
      assert.equal(settings(row).prompt_volume?.value, 22);
    },
  );

for (const wrong of [false, true])
  for (const corrected of [1, 2])
    test(
      'an early storage reply cannot complete a later attempt, wrong channel ' +
        wrong +
        ', fresh sequence ' +
        corrected,
      async (t) => {
        const rows = activeHomeBase2Inventory();
        const f = await fixture(t, [rows.at(-1), rows[0]]);
        const { read, send, acknowledge } = storageWire(f);
        const request = read();
        const results = [];
        f.station.on('sd info ex', (_s, _status, _total, free) => results.push(free));
        if (wrong) send(1, 2);
        send(1, 255, 1);
        send(0, 255, 0, C.CMD_SDINFO_EX, ErrorCode.ERROR_FAILED_TO_REQUEST);
        assert.equal(request.sequence, 1);
        assert.deepEqual(results, []);
        assert.equal(f.session.messageStates.get(1), request);
        acknowledge(request);
        send(corrected, 255);
        assert.deepEqual(results, [12000]);
        assert.equal(f.session.messageStates.size, 0);
        assert.equal(f.session.p2pSeqMapping.size, 0);
        read();
        send(corrected + 1, 255, 10000);
        assert.deepEqual(results, [12000, 10000]);
      },
    );

test('overlapping acknowledged storage reads keep their individual replies', async (t) => {
  const rows = activeHomeBase2Inventory();
  const f = await fixture(t, [rows.at(-1), rows[0]]);
  const { read, send, acknowledge } = storageWire(f);
  const first = read();
  f.station.getStorageInfoEx();
  const second = [...f.session.messageStates.values()].at(-1);
  assert.notEqual(first, second);
  acknowledge(second);
  const results = [];
  f.station.on('sd info ex', (_s, _status, _total, free) => results.push(free));
  send(1, 2);
  send(1, 255);
  send(0, 255, 10000);
  assert.deepEqual(results, [10000, 12000]);
  assert.equal(f.stationSettings().storage_free.value, 11444);
  assert.equal(f.session.messageStates.size, 0);
  assert.equal(f.session.p2pSeqMapping.size, 0);
});

for (const split of [16, 3, 17, 27])
  test('a split storage result started before the retry, split at ' + split, async (t) => {
    const rows = activeHomeBase2Inventory();
    const f = await fixture(t, [rows.at(-1), rows[0]]);
    const { read, send, fragment, payload, acknowledge } = storageWire(f);
    const request = read();
    const results = [];
    f.station.on('sd info ex', (_s, _status, _total, free) => results.push(free));
    const old = payload(9000);
    fragment(0, payload(0, ErrorCode.ERROR_FAILED_TO_REQUEST), old.subarray(0, split));
    assert.equal(request.sequence, 1);
    acknowledge(request);
    fragment(1, old.subarray(split));
    assert.deepEqual(results, []);
    send(2, 255, 12000);
    assert.deepEqual(results, [12000]);
    read();
    send(3, 255, 10000);
    assert.deepEqual(results, [12000, 10000]);
    assert.equal(f.session.messageStates.size, 0);
    assert.equal(f.session.p2pSeqMapping.size, 0);
  });

test('queued replies on the same storage channel remain bound to their own attempts', async (t) => {
  const rows = activeHomeBase2Inventory();
  const f = await fixture(t, [rows.at(-1), rows[0]]);
  const { read, send, acknowledge } = storageWire(f);
  const request = read();
  f.session.sendCommandWithInt({ commandType: C.CMD_CAMERA_INFO, value: 255, channel: 255 });
  acknowledge(f.session.messageStates.get(1));
  const results = [];
  f.station.on('sd info ex', (_s, _status, _total, free) => results.push(free));
  send(2, 2);
  send(2, 255, 9000);
  send(0, 255, 0, C.CMD_SDINFO_EX, ErrorCode.ERROR_FAILED_TO_REQUEST);
  assert.equal(request.sequence, 2);
  acknowledge(request);
  send(2, 255, 12000);
  send(2, 255, 5000);
  assert.deepEqual(results, []);
  send(1, 255, 0, C.CMD_CAMERA_INFO);
  assert.deepEqual(results, [12000]);
  assert.equal(f.session.messageStates.size, 0);
  assert.equal(f.session.p2pSeqMapping.size, 0);
});

test('a delayed ACK preserves both the queued storage reading and the following sequence', async (t) => {
  const rows = activeHomeBase2Inventory();
  const f = await fixture(t, [rows.at(-1), rows[0]]);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { read, send, acknowledge } = storageWire(f);
  f.session.sendCommandWithInt({ commandType: C.CMD_CAMERA_INFO, value: 255, channel: 255 });
  acknowledge(f.session.messageStates.get(0));
  f.station.getStorageInfoEx();
  const request = f.session.messageStates.get(1);
  const results = [];
  f.station.on('sd info ex', (_s, _status, _total, free) => results.push(free));
  send(1, 255, 12000);
  t.mock.timers.tick(f.session.MAX_AKNOWLEDGE_TIMEOUT + 1);
  assert.equal(request.sequence, 1);
  assert.equal(request.retries, 1);
  acknowledge(request);
  send(0, 255, 0, C.CMD_CAMERA_INFO);
  assert.deepEqual(results, [12000]);
  read();
  send(2, 255, 10000);
  assert.deepEqual(results, [12000, 10000]);
  assert.equal(f.session.messageStates.size, 0);
  assert.equal(f.session.p2pSeqMapping.size, 0);
});

test('every storage header and payload boundary preserves a following non-storage result', async (t) => {
  const rows = activeHomeBase2Inventory();
  const f = await fixture(t, [rows.at(-1), rows[0]]);
  const { read, send, fragment, payload, acknowledge } = storageWire(f);
  const values = [];
  f.station.on('sd info ex', (_s, _status, _total, free) => values.push(free));
  const results = [];
  f.station.on('command result', (_s, reply) => results.push(reply.command_type));
  let seq = 65530;
  f.session.expectedSeqNo[P2PDataType.DATA] = seq;
  f.session.p2pDataSeqNumber = seq;
  const next = () => seq++ & 65535;
  for (let split = 1; split < payload(0).length; split++) {
    read();
    const value = 9500 + split;
    const bytes = payload(value);
    const start = next(),
      finish = next();
    fragment(finish, bytes.subarray(split));
    fragment(start, bytes.subarray(0, split));
    assert.equal(values.at(-1), value, 'split at ' + split);
    f.session.sendCommandWithInt({ commandType: C.CMD_CAMERA_INFO, value: 255, channel: 255 });
    acknowledge([...f.session.messageStates.values()].at(-1));
    send(next(), 255, 0, C.CMD_CAMERA_INFO);
    assert.deepEqual(results.splice(0), [C.CMD_SDINFO_EX, C.CMD_CAMERA_INFO]);
    assert.equal(f.session.messageStates.size, 0);
    assert.equal(f.session.p2pSeqMapping.size, 0);
  }
  assert.equal(values.length, 27);
});

for (const split of [0, 3, 17]) {
  test(
    'a following storage correction survives a second wrong channel behind a gap, split ' + split,
    async (t) => {
      const rows = activeHomeBase2Inventory();
      const f = await fixture(t, [rows.at(-1), rows[0]]);
      const { read, send, fragment, payload, acknowledge } = storageWire(f);
      const request = read();
      const results = [];
      f.station.on('sd info ex', (_s, _status, _total, free) => results.push(free));
      const old = payload(8900);
      if (split) {
        fragment(0, payload(0, ErrorCode.ERROR_FAILED_TO_REQUEST), old.subarray(0, split));
        assert.equal(request.sequence, 1);
        acknowledge(request);
      }
      const start = split ? 1 : 0;
      f.session.sendCommandWithInt({ commandType: C.CMD_CAMERA_INFO, value: 255, channel: 255 });
      acknowledge([...f.session.messageStates.values()].at(-1));
      send(start + 1, 2, 9000);
      send(start + 1, 255, 12000);
      send(start + 1, 255, 4000);
      assert.deepEqual(results, []);
      if (split) fragment(start, old.subarray(split));
      else send(start, 2, 8900);
      send(start + 2, 255, 0, C.CMD_CAMERA_INFO);
      assert.deepEqual(results, [12000]);
      assert.equal(f.session.messageStates.size, 0);
      assert.equal(f.session.p2pSeqMapping.size, 0);
    },
  );
}

for (const model of ['T8160', 'T8140-R', 'T8213']) {
  test(
    model + ' rechecks camera status at dispatch without disabling the power switch',
    async (t) => {
      const h2 = activeHomeBase2Inventory();
      const [base, d] =
        model === 'T8140-R'
          ? [h2.at(-1), h2[0]]
          : [owner(), camera({}, model, model === 'T8213' ? 91 : 19)];
      d.params = parameters({ 1011: 1, 1131: 1, 1035: 0 });
      const f = await fixture(t, [base, d]);
      if (model === 'T8213') f.report({ 1035: 0 });
      const motion = () => f.settings().motion_detection;
      assert.equal(motion().writable, true);
      f.session.keyWithoutAnswerPending = true;
      const queued = f.set('motion_detection', false);
      await turn();
      assert.equal(f.session.sendQueue.length, 1);
      f.report({ 1131: 0 });
      assert.equal(f.row().availability, 'offline');
      f.session.keyWithoutAnswerPending = false;
      f.session.sendQueuedMessage();
      assert.equal(f.commands.length, 0);
      await fails(queued, 'unsupported_setting');
      for (const state of [0, 2]) {
        f.report({ 1131: state });
        assert.equal(motion().writable, false);
        await fails(f.set('motion_detection', false), 'unsupported_setting');
      }
      f.report({ 1131: 1 });
      assert.equal(motion().writable, true);
      if (model === 'T8140-R') return;
      f.report({ 1035: 1 });
      assert.equal(f.row().enabled, false);
      assert.equal(motion().writable, false);
      await fails(f.set('motion_detection', false), 'unsupported_setting');
      assert.equal(f.transport.cameraCapabilities(f.id).enable.available, true);
      assert.equal(f.commands.length, 0);
      f.report({ 1035: 0 });
      assert.equal(motion().writable, true);
    },
  );
}

async function confirmDoorbell(t, client, id) {
  assert.equal((await client.getCameraCapabilities(id)).enable.available, false);
  const transport = client.transport;
  const session = transport.stations.get(hub).p2pSession;
  session.sendMessage = async () => {};
  session.socket.send = (msg, _port, _host, cb) => cb?.(null, msg.length);
  session.connected = true;
  transport.encryption.set(hub, 'lan-derived');
  t.after(async () => {
    session.connected = false;
    await client.close();
  });
  transport.stations
    .get(hub)
    .onCameraInfo({ params: [{ dev_type: 2, param_type: 1035, param_value: '0' }] });
  return session;
}

test('the public API needs a fresh grant after signing in again even if discovery fails', async (t) => {
  const grant = { admin_user_id: 'other-owner', member_type: 1, member_user_id: 'fixture-user' };
  const d = { ...camera({ 1035: 0, 1011: 1 }, 'T8213', 91), member: { ...grant } };
  const cloud = cloudFixture({ inventory: [{ ...owner(), member: grant }, d] });
  let fail = false;
  const client = new EufyMegaClient({
    ...cloud.options,
    fetch: (url, init) =>
      fail && new URL(url).pathname === '/app/house/get_devs_list'
        ? Promise.resolve(new Response(null, { status: 503 }))
        : cloud.options.fetch(url, init),
  });
  const id = d.device_sn;
  await client.connect();
  const enabled = async () => (await client.getCameraCapabilities(id)).enable.available;
  const writable = async () => settings(await client.getDeviceState(id)).motion_detection.writable;
  const session = await confirmDoorbell(t, client, id);
  assert.equal(await enabled(), true);
  assert.equal(await writable(), true);
  session.keyWithoutAnswerPending = true;
  const queued = client.setEnabled(id, false);
  await turn();
  assert.equal(session.sendQueue.length, 1);
  client.cloud.session.expiresAt = 1;
  d.member.member_type = 0;
  fail = true;
  await client.connect();
  await fails(client.discoverDevices(), 'http_error');
  session.keyWithoutAnswerPending = false;
  session.sendQueuedMessage();
  await fails(queued, 'operation_outside_hardware_scope');
  assert.deepEqual([await enabled(), await writable()], [false, false]);
  await fails(client.setEnabled(id, false), 'operation_outside_hardware_scope');
  await fails(client.setDeviceSetting(id, 'motion_detection', false), 'unsupported_setting');
  fail = false;
  await client.discoverDevices();
  assert.deepEqual([await enabled(), await writable()], [false, false]);
  const local = () =>
    client.transport.stations.get(hub).onCameraInfo({
      params: [{ dev_type: 2, param_type: 1035, param_value: '0' }],
    });
  local();
  assert.deepEqual([await enabled(), await writable()], [false, false]);
  d.member.member_type = 1;
  await client.discoverDevices();
  // Rediscovery rebuilt the doorbell after a change of privileges.
  assert.deepEqual([await enabled(), await writable()], [false, false]);
  local();
  assert.deepEqual([await enabled(), await writable()], [true, true]);
});

test('a late discovery from an expired session cannot restore a grant on the new login', async (t) => {
  const grant = { admin_user_id: 'other-owner', member_type: 1, member_user_id: 'fixture-user' };
  const d = { ...camera({ 1011: 1 }), member: { ...grant } };
  const cloud = cloudFixture({ inventory: [{ ...owner(), member: grant }, d] });
  const client = new EufyMegaClient(cloud.options);
  t.after(() => client.close());
  await client.connect();
  const writable = async () =>
    settings(await client.getDeviceState(d.device_sn)).motion_detection.writable;
  assert.equal(await writable(), true);
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const call = client.cloud.call.bind(client.cloud);
  client.cloud.call = async (...args) => {
    const result = await call(...args);
    started.resolve();
    await resume.promise;
    return result;
  };
  const old = client.discoverDevices();
  await started.promise;
  client.cloud.call = call;
  d.member.member_type = 0;
  client.cloud.session.expiresAt = 1;
  await client.connect();
  await client.discoverDevices();
  assert.equal(await writable(), false);
  resume.resolve();
  await fails(old, 'authentication_required');
  assert.equal(await writable(), false);
});

for (const queued of [true, false]) {
  test('a repeated storage reply cannot acknowledge an older read, queued ' + queued, async (t) => {
    const rows = activeHomeBase2Inventory();
    const f = await fixture(t, [rows.at(-1), rows[0]]);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { read, send, acknowledge } = storageWire(f);
    const first = read();
    f.station.getStorageInfoEx();
    acknowledge(f.session.messageStates.get(1));
    f.session.sendCommandWithInt({ commandType: C.CMD_CAMERA_INFO, value: 255, channel: 255 });
    acknowledge(f.session.messageStates.get(2));
    const results = [];
    f.station.on('sd info ex', (_s, _status, _total, free) => results.push(free));
    if (queued) send(1, 255);
    send(0, 2);
    if (!queued) send(1, 255);
    send(1, 255);
    send(2, 255, 0, C.CMD_CAMERA_INFO);
    assert.deepEqual(results, [12000]);
    assert.deepEqual([...f.session.messageStates.values()], [first]);
    t.mock.timers.tick(f.session.MAX_COMMAND_RESULT_WAIT + 1);
    assert.equal(f.session.messageStates.size, 0);
    assert.equal(f.session.p2pSeqMapping.size, 0);
    read();
    send(3, 255, 9500);
    assert.deepEqual(results, [12000, 9500]);
  });
}

test('a session that expires one millisecond after starting connect requires fresh discovery', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const d = camera({ 1035: 0, 1011: 1 }, 'T8213', 91);
  const cloud = cloudFixture({ inventory: [owner(), d] });
  const client = new EufyMegaClient(cloud.options);
  const enabled = async () => (await client.getCameraCapabilities(d.device_sn)).enable.available;
  await client.connect();
  await confirmDoorbell(t, client, d.device_sn);
  assert.equal(await enabled(), true);
  const cutoff = client.cloud.session.expiresAt * 1000 - 60000;
  t.mock.timers.setTime(cutoff - 1);
  await client.connect();
  assert.equal(await enabled(), true);
  assert.equal(cloud.calls.filter((c) => c.path === '/passport/login').length, 1);
  const renewed = client.connect();
  t.mock.timers.setTime(cutoff);
  await renewed;
  assert.equal(cloud.calls.filter((c) => c.path === '/passport/login').length, 2);
  assert.equal(await enabled(), false);
  assert.equal(settings(await client.getDeviceState(d.device_sn)).motion_detection.writable, false);
  await client.discoverDevices();
  assert.equal(await enabled(), true);
});

for (const [model, type, parameter, value] of [
  ['T8160', 19, 1131, 0],
  ['T8213', 91, 1131, 2],
  ['T8160', 19, 1035, 1],
  ['T8213', 91, 1035, 1],
  ['T8140-R', 14, 1131, 0],
]) {
  test(
    model + ' status notification ' + parameter + ' cancels a queued setting on that channel',
    async (t) => {
      const rows = activeHomeBase2Inventory();
      const [base, d] =
        model === 'T8140-R' ? [rows.at(-1), rows[0]] : [owner(), camera({}, model, type)];
      d.params = parameters({ 1011: 1, 1131: 1, 1035: 0 });
      const f = await fixture(t, [base, d]);
      if (model === 'T8213') f.report({ 1035: 0 });
      const report = (channel, value) =>
        notify(f, 1829, {
          params: [{ dev_type: channel, param_type: parameter, param_value: String(value) }],
        });
      report(17, value);
      assert.equal(f.settings().motion_detection.writable, true);
      f.session.keyWithoutAnswerPending = true;
      const queued = f.set('motion_detection', false);
      await turn();
      assert.equal(f.session.sendQueue.length, 1);
      report(d.device_channel, value);
      f.session.keyWithoutAnswerPending = false;
      f.session.sendQueuedMessage();
      if (f.commands.length) f.result();
      await fails(queued, 'unsupported_setting');
      assert.equal(f.commands.length, 0);
      assert.equal(f.settings().motion_detection.writable, false);
      if (parameter === 1035) assert.equal(f.row().enabled, false);
      else assert.equal(f.row().availability, value === 2 ? 'disabled' : 'offline');
      report(d.device_channel, parameter === 1035 ? 0 : 1);
      assert.equal(f.settings().motion_detection.writable, true);
    },
  );
}

for (const model of ['T8160', 'T8213']) {
  test(model + ' malformed switch readings cannot reactivate camera settings', async (t) => {
    const f = await fixture(t, [
      owner(),
      camera({ 1035: 0, 1011: 1 }, model, model === 'T8213' ? 91 : 19),
    ]);
    if (model === 'T8213') f.report({ 1035: 0 });
    const motion = () => f.settings().motion_detection.writable;
    f.session.keyWithoutAnswerPending = true;
    const queued = f.set('motion_detection', false);
    await turn();
    f.report({ 1035: 1 });
    assert.equal(motion(), false);
    notify(f, 1829, { params: [{ dev_type: 2, param_type: 1035, param_value: null }] });
    assert.equal(f.row().enabled, null);
    f.session.keyWithoutAnswerPending = false;
    f.session.sendQueuedMessage();
    if (f.commands.length) f.result();
    await fails(queued, 'unsupported_setting');
    assert.equal(f.commands.length, 0);
    assert.equal(motion(), false);
    f.report({ 1035: '?' });
    f.report({ 1011: 1 });
    assert.equal(motion(), false);
    await fails(f.set('motion_detection', false), 'unsupported_setting');
    f.report({ 1035: 0 });
    assert.equal(motion(), true);
  });
}

test('ambiguous power withdraws already published settings even if there was no initial switch value', async (t) => {
  const f = await fixture(t, [owner(), camera({ 1011: 1 })]);
  assert.equal(f.settings().motion_detection.writable, true);
  const reports = [];
  f.transport.on('device', (d) => reports.push(d));
  notify(f, 1829, { params: [{ dev_type: 2, param_type: 1035, param_value: 'x' }] });
  assert.equal(f.settings().motion_detection.writable, false);
  assert.equal(settings(reports.at(-1)).motion_detection.writable, false);
  f.report({ 1035: 0 });
  assert.equal(f.settings().motion_detection.writable, true);
});

test('invalid cloud power or status readings do not grant writes like absent readings', async (t) => {
  for (const record of [{ 1035: '?' }, { 1131: '?' }, { 1131: 8 }]) {
    const f = await fixture(t, [owner(), camera({ 1011: 1, ...record })]);
    assert.equal(f.settings().motion_detection.writable, false);
    f.report({ 1131: 1, 1035: 0 });
    assert.equal(f.settings().motion_detection.writable, true);
    f.report({ 1131: 0 });
    f.report({ 1131: '?' });
    assert.equal(f.settings().motion_detection.writable, false);
  }
});

for (const mode of ['close', 'none'])
  for (const switchedOff of [true, false]) {
    test(
      'T8213 must renew the reported switch after ' +
        mode +
        ' even if unchanged, was off ' +
        switchedOff,
      async (t) => {
        const d = camera({ 1035: Number(switchedOff), 1011: 1, 1702: 1 }, 'T8213', 91);
        const f = await fixture(t, [owner(), d]);
        const events = [];
        const grant = () => f.transport.cameraCapabilities(f.id).enable.available;
        f.transport.on('device', (d) => events.push(d));
        f.report({ 1035: Number(switchedOff) });
        assert.equal(grant(), true);
        assert.equal(f.row().enabled, !switchedOff);
        if (mode === 'close') await f.station.close();
        else f.station.emit('encryption ready', f.station, mode);
        f.session.connected = true;
        f.station.emit('encryption ready', f.station, 'lan-derived');
        f.report({ 1702: 0 });
        assert.equal(f.row().enabled, null);
        assert.equal(grant(), false);
        assert.equal(f.settings().motion_detection.writable, false);
        await fails(f.transport.setEnabled(f.id, switchedOff), 'operation_outside_hardware_scope');
        await fails(f.set('motion_detection', false), 'unsupported_setting');
        events.length = 0;
        f.report({ 1035: Number(switchedOff) });
        assert.equal(grant(), true);
        assert.equal(events.at(-1).enabled, !switchedOff);
        assert.equal(settings(events.at(-1)).motion_detection.writable, !switchedOff);
        assert.equal(f.commands.length, 0);
      },
    );
  }

for (const via of ['camera info', 'notification'])
  for (const value of [0, 1]) {
    test(
      'T8213 first local power from ' + via + ' confirms identical cloud value ' + value,
      async (t) => {
        const d = camera({ 1035: value, 1011: 1, 1702: 1 }, 'T8213', 91);
        const f = await fixture(t, [owner(), d]);
        const events = [];
        f.transport.on('device', (row) => events.push(row));
        const confirm = () =>
          via === 'camera info'
            ? f.report({ 1035: value })
            : notify(f, 1829, {
                params: [{ dev_type: 2, param_type: 1035, param_value: String(value) }],
              });
        const first = [
          f.row().enabled,
          f.transport.cameraCapabilities(f.id).enable.available,
          f.settings().motion_detection.writable,
        ];
        confirm();
        assert.equal(events.at(-1)?.enabled, value === 0);
        assert.equal(f.transport.cameraCapabilities(f.id).enable.available, true);
        assert.equal(settings(events.at(-1)).motion_detection.writable, value === 0);
        assert.deepEqual(first, [null, false, false]);
        assert.equal(f.commands.length, 0);
      },
    );
  }

for (const power of [0, 1, undefined])
  test(
    'T8213 device rebuild cannot restore a switch from cloud ' + power + ' or an unrelated change',
    async (t) => {
      const d = camera({ 1035: 0, 1011: 1, 1702: 1 }, 'T8213', 91);
      const f = await fixture(t, [owner(), d]);
      f.report({ 1035: 1 });
      assert.equal(f.row().enabled, false);
      await f.station.close();
      const params = { 1011: 1, 1702: 1 };
      if (power !== undefined) params[1035] = power;
      const after = { ...d, params: parameters(params), main_sw_version: '3.4.3.1' };
      const inv = discover([owner(), after]);
      f.transport.reconcileSettings(inv);
      await f.transport.load(inv.raw, inv);
      f.session.connected = true;
      f.station.emit('encryption ready', f.station, 'lan-derived');
      f.report({ 1702: 0 });
      assert.equal(f.row().enabled, null);
      assert.equal(f.transport.cameraCapabilities(f.id).enable.available, false);
      assert.equal(f.settings().motion_detection.writable, false);
      await fails(f.set('motion_detection', false), 'unsupported_setting');
      await fails(f.transport.setEnabled(f.id, true), 'operation_outside_hardware_scope');
      const events = [];
      f.transport.on('device', (row) => events.push(row));
      f.report({ 1035: 1 });
      assert.equal(events.at(-1).enabled, false);
      assert.equal(f.transport.cameraCapabilities(f.id).enable.available, true);
      assert.equal(f.settings().motion_detection.writable, false);
      f.report({ 1035: 0 });
      assert.equal(f.settings().motion_detection.writable, true);
      assert.equal(f.commands.length, 0);
    },
  );
