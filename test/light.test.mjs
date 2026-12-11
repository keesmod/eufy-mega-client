import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { setImmediate as turn } from 'node:timers/promises';
import { EufyMegaClient } from '../dist/index.js';
import { switchLight } from '../dist/light.js';
import { LightReportCounter, lightValue } from '../dist/light-reports.js';
import { hasCameraLight } from '../dist/camera-media.js';
import { DeviceTransport } from '../dist/device-transport.js';
import { discover } from '../dist/discovery.js';
import { Station, Camera, FloodlightCamera, PropertyName } from '../dist/vendor/http/index.js';
import { CommandType, P2PDataType } from '../dist/vendor/p2p/types.js';
import { cloudFixture } from './fixtures/mega-cloud.mjs';

// ha-eufy-cam#360: the floodlight light of the exact T8425 under a HomeBase 3,
// and since ha-eufy-cam#475 the spotlight of the exact T8600 there. Fake
// stations establish the client's ownership rules only. What a HomeBase 3 and
// the light do is known only from reports in MODEL_MATRIX.md. All rows, DIDs
// and addresses are synthetic.
const LIGHT = CommandType.CMD_SET_FLOODLIGHT_MANUAL_SWITCH;
const settled = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ code: error.code, remoteCode: error.remoteCode }),
  );
const pending = async (promise) => {
  await turn();
  return Promise.race([promise, turn().then(() => 'pending')]);
};
const emptyCounts = () => ({
  targets: { light_camera: 0, other_camera: 0, no_camera: 0 },
  values: { on: 0, off: 0, other: 0 },
  channels: {},
});
const noReports = () => ({
  routes: { data: emptyCounts(), camera_info: emptyCounts(), hub_notify: emptyCounts() },
});

/** An abort signal that counts its listeners. */
function tracked(controller = new AbortController()) {
  const { signal } = controller;
  let listeners = 0;
  const add = signal.addEventListener.bind(signal),
    remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = (...args) => {
    listeners++;
    add(...args);
  };
  signal.removeEventListener = (...args) => {
    listeners--;
    remove(...args);
  };
  return { controller, signal, listeners: () => listeners };
}

function owner({ fail = false } = {}) {
  const sends = [];
  const station = Object.assign(new EventEmitter(), {
    switchLight(camera, on) {
      sends.push({ channel: camera.getChannel(), on });
      if (fail) throw new Error('synthetic refusal');
    },
  });
  const camera = { getChannel: () => 2 };
  const result = (code, { on = true, ...overrides } = {}) =>
    station.emit('command result', station, {
      command_type: LIGHT,
      channel: 2,
      return_code: code,
      customData: { property: { name: PropertyName.DeviceLight, value: on } },
      ...overrides,
    });
  return { station, camera, sends, result };
}
function released(f, s) {
  for (const event of ['command result', 'close', 'connection error'])
    assert.equal(f.station.listenerCount(event), 0, event);
  assert.equal(s.listeners(), 0);
}

test('a light command resolves on its HomeBase result with the elapsed time and sends once', async () => {
  for (const on of [true, false]) {
    const f = owner(),
      s = tracked();
    const switching = switchLight(f.station, f.camera, on, s.signal);
    assert.deepEqual(f.sends, [{ channel: 2, on }]);
    f.result(0, { on });
    const elapsed = await switching;
    assert.ok(Number.isInteger(elapsed) && elapsed >= 0);
    assert.equal(f.sends.length, 1);
    released(f, s);
  }
});

test('results for another command, channel, value or property never settle the command', async () => {
  const f = owner(),
    s = tracked();
  const switching = settled(switchLight(f.station, f.camera, true, s.signal));
  // The outer envelope type, as a session without the nested type would report it.
  f.result(0, { command_type: CommandType.CMD_DOORBELL_SET_PAYLOAD });
  f.result(-1, { channel: 3 });
  f.result(-1, { on: false });
  f.result(-1, { on: 1 });
  f.result(-1, { on: 'true' });
  f.result(-1, {
    customData: { property: { name: PropertyName.DeviceLightSettingsEnable, value: true } },
  });
  f.result(-1, { customData: { command: { name: PropertyName.DeviceLight, value: true } } });
  f.result(-1, { customData: undefined });
  assert.equal(await pending(switching), 'pending');
  f.result(0);
  assert.ok(Number.isInteger((await switching).value));
  assert.equal(f.sends.length, 1);
  released(f, s);
});

test('a refused command keeps the HomeBase code, and the session timeouts stay unconfirmed', async () => {
  for (const [code, expected] of [
    [-1, 'light_switch_rejected'],
    [1, 'light_switch_rejected'],
    [-104, 'light_switch_rejected'],
    [-133, 'light_switch_unconfirmed'],
    [-134, 'light_switch_unconfirmed'],
  ]) {
    const f = owner(),
      s = tracked();
    const switching = settled(switchLight(f.station, f.camera, true, s.signal));
    f.result(code);
    assert.deepEqual(await switching, { code: expected, remoteCode: code });
    assert.equal(f.sends.length, 1);
    released(f, s);
  }
});

test('own timeout, close, connection error and abort after the send are unconfirmed', async () => {
  const cases = {
    timeout: () => {},
    close: (f) => f.station.emit('close', f.station),
    'connection error': (f) => f.station.emit('connection error', f.station, new Error('lost')),
    abort: (_f, s) => s.controller.abort(),
  };
  for (const [name, end] of Object.entries(cases)) {
    const f = owner(),
      s = tracked();
    const switching = settled(switchLight(f.station, f.camera, false, s.signal, 20));
    end(f, s);
    assert.deepEqual(
      await switching,
      { code: 'light_switch_unconfirmed', remoteCode: undefined },
      name,
    );
    assert.equal(f.sends.length, 1, name);
    released(f, s);
    // A late result for the same command changes nothing.
    f.result(0, { on: false });
  }
});

test('an aborted signal sends nothing and a synchronous refusal is a command that was not sent', async () => {
  let f = owner(),
    s = tracked();
  s.controller.abort();
  await assert.rejects(switchLight(f.station, f.camera, true, s.signal), { code: 'cancelled' });
  assert.equal(f.sends.length, 0);
  released(f, s);
  f = owner({ fail: true });
  s = tracked();
  const failed = await settled(switchLight(f.station, f.camera, true, s.signal));
  assert.deepEqual(failed, { code: 'light_switch_failed', remoteCode: undefined });
  assert.equal(f.sends.length, 1);
  released(f, s);
});

test("the owner's default bound is 40 seconds, after the session's 30-second result wait", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = owner(),
    s = tracked();
  const switching = settled(switchLight(f.station, f.camera, true, s.signal));
  t.mock.timers.tick(39_999);
  assert.equal(await pending(switching), 'pending');
  t.mock.timers.tick(1);
  assert.deepEqual(await switching, { code: 'light_switch_unconfirmed', remoteCode: undefined });
  released(f, s);
});

test('light admission needs the exact T8425 or T8600 under an admitted HomeBase 3', () => {
  const homeBase = (extra = {}) => ({
    device_sn: 'T8030_OWNER',
    device_model: 'T8030',
    device_type: 18,
    main_sw_version: '2.0.9.7',
    ...extra,
  });
  const e340 = (extra = {}) => ({
    device_sn: 'T8425_CAMERA',
    parent_sn: 'T8030_OWNER',
    device_model: 'T8425',
    device_type: 47,
    ...extra,
  });
  assert.equal(hasCameraLight(e340(), homeBase()), true);
  assert.equal(hasCameraLight(e340(), homeBase({ main_sw_version: '3.8.5.2' })), true);
  // ha-eufy-cam#475: the eufyCam E330 Professional.
  const e330 = (extra = {}) => e340({ device_model: 'T8600', device_type: 24, ...extra });
  assert.equal(hasCameraLight(e330(), homeBase()), true);
  for (const [camera, parent] of [
    [e330({ device_type: 23 }), homeBase()],
    [e330({ device_type: 47 }), homeBase()],
    [e330({ device_type: '24' }), homeBase()],
    [e340({ device_model: 'T8161', device_type: 24 }), homeBase()],
    [e330(), homeBase({ main_sw_version: '2.0.9.6' })],
    [e330({ parent_sn: 'T8030_OTHER' }), homeBase()],
    [e330(), homeBase({ device_model: 'T8010', device_type: 0 })],
    [e340({ device_model: 'T8426', device_type: 87 }), homeBase()],
    [e340({ device_model: 'T8424', device_type: 39 }), homeBase()],
    [e340({ device_model: 'T8170', device_type: 48 }), homeBase()],
    [e340({ device_model: 'T8160', device_type: 19 }), homeBase()],
    [e340({ device_model: 'T84A1', device_type: 151 }), homeBase()],
    [e340({ device_type: 87 }), homeBase()],
    [e340({ device_type: '47' }), homeBase()],
    [e340(), homeBase({ main_sw_version: '2.0.9.6' })],
    [e340(), homeBase({ main_sw_version: 'unknown' })],
    [e340(), homeBase({ main_sw_version: undefined })],
    [e340({ parent_sn: 'T8030_OTHER' }), homeBase()],
    [e340({ parent_sn: '' }), homeBase()],
    [e340({ parent_sn: 'T8425_CAMERA' }), e340({ parent_sn: 'T8425_CAMERA' })],
    [e340(), homeBase({ device_model: 'T8010', device_type: 0 })],
    [e340({ parent_sn: 'HB_OWNER' }), homeBase({ device_sn: 'HB_OWNER' })],
    [e340(), undefined],
    [undefined, homeBase()],
  ])
    assert.equal(hasCameraLight(camera, parent), false);
});

test('light reports read like the vendored boolean property and cap their channels', () => {
  for (const [value, read] of [
    [true, true],
    [false, false],
    ['1', true],
    ['0', false],
    ['true', true],
    [' FALSE ', false],
    ['2', undefined],
    ['', undefined],
    [1, undefined],
    [null, undefined],
  ])
    assert.equal(lightValue(value), read, String(value));
  const counter = new LightReportCounter();
  for (let channel = 0; channel < 20; channel++)
    counter.record('data', 'no_camera', channel, channel % 2 === 0);
  counter.record('data', 'no_camera', 3, undefined);
  const status = counter.snapshot();
  assert.deepEqual(status.routes.data.values, { on: 10, off: 10, other: 1 });
  assert.equal(Object.keys(status.routes.data.channels).length, 17);
  assert.equal(status.routes.data.channels['3'], 2);
  assert.equal(status.routes.data.channels.other, 4);
  assert.deepEqual(status.routes.camera_info, emptyCounts());
  // A snapshot is a copy.
  status.routes.data.values.on = 99;
  status.routes.data.channels['0'] = 99;
  assert.equal(counter.snapshot().routes.data.values.on, 10);
  assert.equal(counter.snapshot().routes.data.channels['0'], 1);
});

// Transport ownership with a fake primary session, as in preset.test.mjs.
const HB = 'T8030_HB';
const metadata = {
  videoCodec: 0,
  audioCodec: 1,
  videoFPS: 15,
  videoWidth: 1920,
  videoHeight: 1080,
};
function fakeStation(serial, connected = false) {
  const station = Object.assign(new EventEmitter(), {
    closes: 0,
    lights: [],
    stops: 0,
    // The HomeBase result for a light command, or undefined for no answer.
    answer: 0,
    // A HomeBase answers the state request of a new session (ha-eufy-cam#349).
    silent: false,
    getSerial: () => serial,
    hasProperty: () => false,
    isConnected: () => connected,
    getCameraInfo() {
      if (!station.silent) queueMicrotask(() => station.emit('camera info params', station, []));
    },
    connect: async () => {
      connected = true;
      station.emit('encryption ready', station, 'lan-derived');
    },
    switchLight(camera, on) {
      station.lights.push(on);
      if (station.answer === undefined) return;
      const code = station.answer;
      queueMicrotask(() =>
        station.emit('command result', station, {
          command_type: LIGHT,
          channel: camera.getChannel(),
          return_code: code,
          customData: { property: { name: PropertyName.DeviceLight, value: on } },
        }),
      );
    },
    startLivestream(camera) {
      queueMicrotask(() =>
        station.emit(
          'livestream start',
          station,
          camera.getChannel(),
          metadata,
          new Readable({ read() {} }),
          new Readable({ read() {} }),
        ),
      );
    },
    stopLivestream(camera) {
      station.stops++;
      station.emit('livestream stop', station, camera.getChannel());
    },
    ack: (channel) =>
      station.emit('command result', station, { command_type: 1004, channel, return_code: 0 }),
    close: async () => {
      station.closes++;
      if (!connected) return;
      connected = false;
      station.emit('close', station);
    },
    dispose: async () => station.close(),
  });
  return station;
}
function transport({
  options,
  model = 'T8425',
  type = 47,
  firmware = '3.8.6.0',
  parent = HB,
  connected = true,
} = {}) {
  const t = new DeviceTransport(options);
  const primary = fakeStation(HB, connected);
  const extras = [];
  t.createExtraStation = async (stationId) => {
    const station = fakeStation(stationId);
    extras.push(station);
    return station;
  };
  t.stations.set(HB, primary);
  if (connected) t.encryption.set(HB, 'lan-derived');
  t.raw.set(HB, {
    device_sn: HB,
    parent_sn: '',
    device_model: 'T8030',
    device_type: 18,
    main_sw_version: firmware,
  });
  t.raw.set('CAM', { device_sn: 'CAM', parent_sn: parent, device_model: model, device_type: type });
  t.cameras.set('CAM', {
    getModel: () => model,
    getSerial: () => 'CAM',
    getStationSerial: () => HB,
    getChannel: () => 2,
    getRawProperty: () => undefined,
    destroy() {},
    removeAllListeners() {},
  });
  t.bind(primary);
  const results = primary.listenerCount('command result');
  return {
    t,
    primary,
    extras,
    /** The command removed its listeners and released the station lock. */
    released() {
      assert.equal(primary.listenerCount('command result'), results);
      assert.equal(primary.listenerCount('close'), 1);
      assert.equal(primary.listenerCount('connection error'), 1);
      assert.equal(t.commands.size, 0);
    },
  };
}

test('a light command connects the primary session, sends once and reports the accepted state', async () => {
  const f = transport({ connected: false });
  try {
    assert.deepEqual(f.t.cameraCapabilities('CAM').light, {
      available: true,
      status: 'experimental',
      reason: null,
    });
    const switching = f.t.setLight('CAM', true);
    // The lock is held from before the connection until the result.
    assert.equal(f.t.commands.has(HB), true);
    const result = await switching;
    assert.deepEqual(Object.keys(result).sort(), ['elapsedMs', 'on']);
    assert.equal(result.on, true);
    assert.ok(Number.isInteger(result.elapsedMs) && result.elapsedMs >= 0);
    assert.equal((await f.t.setLight('CAM', false)).on, false);
    assert.deepEqual(f.primary.lights, [true, false]);
    assert.equal(f.primary.closes, 0);
    assert.equal(f.t.state(HB).connected, true);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('a T8600 light command connects the primary session, sends once and reports the accepted state (ha-eufy-cam#475)', async () => {
  const f = transport({ model: 'T8600', type: 24, connected: false });
  try {
    assert.deepEqual(f.t.cameraCapabilities('CAM').light, {
      available: true,
      status: 'experimental',
      reason: null,
    });
    assert.equal(f.t.device('CAM').light, null);
    assert.equal((await f.t.setLight('CAM', true)).on, true);
    assert.equal(f.t.device('CAM').light, true);
    assert.equal((await f.t.setLight('CAM', false)).on, false);
    assert.equal(f.t.device('CAM').light, false);
    assert.deepEqual(f.primary.lights, [true, false]);
    assert.equal(f.primary.closes, 0);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('a light command is refused while a command, a primary live, a start or a recording holds the HomeBase', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const busy = async () => {
      await assert.rejects(f.t.setLight('CAM', true), { code: 'station_busy' });
      assert.deepEqual(f.primary.lights, []);
    };
    f.t.commands.add(HB);
    await busy();
    f.t.commands.delete(HB);
    f.t.starting.set(HB, 2);
    await busy();
    f.t.starting.delete(HB);
    f.t.recordings.operations.add(HB);
    await busy();
    f.t.recordings.operations.delete(HB);
    // The default limit of one stream runs live view on the primary session.
    const opening = f.t.startLive('CAM');
    await turn();
    const live = await opening;
    await busy();
    const stopping = live.stop();
    f.primary.ack(2);
    await stopping;
    await f.t.setLight('CAM', true);
    assert.deepEqual(f.primary.lights, [true]);
    assert.equal(f.primary.closes, 0);
  } finally {
    await f.t.close();
  }
});

test('a light command in flight is never queued behind or ahead of a second one', async () => {
  const f = transport();
  try {
    f.primary.answer = undefined;
    const first = settled(f.t.setLight('CAM', true));
    await turn();
    // A newer opposite command is refused, never queued behind the older one.
    await assert.rejects(f.t.setLight('CAM', false), { code: 'station_busy' });
    assert.deepEqual(f.primary.lights, [true]);
    f.primary.emit('command result', f.primary, {
      command_type: LIGHT,
      channel: 2,
      return_code: 0,
      customData: { property: { name: PropertyName.DeviceLight, value: true } },
    });
    assert.deepEqual((await first).value.on, true);
    f.primary.answer = 0;
    await f.t.setLight('CAM', false);
    assert.deepEqual(f.primary.lights, [true, false]);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('a live stream on an extra session leaves the primary session free for a light command', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 2 } });
  try {
    const live = await f.t.startLive('CAM');
    assert.equal(f.t.lives.size, 0);
    assert.equal((await f.t.setLight('CAM', true)).on, true);
    assert.deepEqual(f.primary.lights, [true]);
    assert.deepEqual(f.extras[0].lights, []);
    const stopping = live.stop();
    f.extras[0].ack(2);
    await stopping;
  } finally {
    await f.t.close();
  }
});

test('only a boolean is sent', async () => {
  const f = transport();
  try {
    for (const on of [1, 0, 'true', 'on', null, undefined, Number.NaN, {}, [true]])
      await assert.rejects(f.t.setLight('CAM', on), { code: 'invalid_light_value' });
    assert.deepEqual(f.primary.lights, []);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('a light command without any result closes the session, a HomeBase or session answer does not', async () => {
  const outcomes = [
    // Answered by the HomeBase or the session: the session already dropped the command.
    [-1, 'light_switch_rejected', -1, 0],
    [-133, 'light_switch_unconfirmed', -133, 0],
    [-134, 'light_switch_unconfirmed', -134, 0],
  ];
  for (const [answer, code, remoteCode, closes] of outcomes) {
    const f = transport();
    try {
      f.primary.answer = answer;
      assert.deepEqual(await settled(f.t.setLight('CAM', true)), { code, remoteCode });
      assert.equal(f.primary.closes, closes, String(answer));
      assert.deepEqual(f.primary.lights, [true]);
      f.released();
    } finally {
      await f.t.close();
    }
  }
  const ends = {
    abort: (_f, controller) => controller.abort(),
    close: (f) => f.primary.emit('close', f.primary),
    'connection error': (f) => f.primary.emit('connection error', f.primary, new Error('lost')),
  };
  for (const [name, end] of Object.entries(ends)) {
    const f = transport(),
      controller = new AbortController();
    try {
      f.primary.answer = undefined;
      const switching = settled(f.t.setLight('CAM', false, controller.signal));
      await turn();
      assert.deepEqual(f.primary.lights, [false]);
      end(f, controller);
      assert.deepEqual(
        await switching,
        { code: 'light_switch_unconfirmed', remoteCode: undefined },
        name,
      );
      assert.equal(f.primary.closes, 1, name);
      f.released();
    } finally {
      await f.t.close();
    }
  }
});

test("a light command's own 40-second bound closes the session", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = transport();
  try {
    f.primary.answer = undefined;
    const switching = settled(f.t.setLight('CAM', true));
    await turn();
    t.mock.timers.tick(39_999);
    assert.equal(await pending(switching), 'pending');
    assert.equal(f.t.commands.has(HB), true);
    t.mock.timers.tick(1);
    assert.deepEqual(await switching, { code: 'light_switch_unconfirmed', remoteCode: undefined });
    assert.equal(f.primary.closes, 1);
    f.released();
  } finally {
    t.mock.timers.reset();
    await f.t.close();
  }
});

test('refusals before the send leave the session open, a failed own connection is closed once', async () => {
  const aborted = new AbortController();
  aborted.abort();
  let f = transport();
  try {
    await assert.rejects(f.t.setLight('CAM', true, aborted.signal), { code: 'cancelled' });
    f.primary.switchLight = () => {
      throw new Error('synthetic refusal');
    };
    await assert.rejects(f.t.setLight('CAM', true), { code: 'light_switch_failed' });
    assert.equal(f.primary.closes, 0);
    f.released();
  } finally {
    await f.t.close();
  }
  f = transport({ connected: false });
  try {
    // connect() closes its own cancelled attempt. The command adds no second close.
    await assert.rejects(f.t.setLight('CAM', true, aborted.signal), { code: 'cancelled' });
    assert.equal(f.primary.closes, 1);
    assert.deepEqual(f.primary.lights, []);
    f.released();
  } finally {
    await f.t.close();
  }
});

test("connection_busy leaves another caller's connection attempt alone", async () => {
  const f = transport({ connected: false });
  try {
    // A close while that attempt is in flight ends it, as it ends the vendored session's attempt.
    const connect = f.primary.connect;
    let open;
    f.primary.connect = () =>
      new Promise((resolve, reject) => {
        const closes = f.primary.closes;
        open = () =>
          f.primary.closes === closes ? resolve(connect()) : reject(new Error('closed'));
      });
    const other = settled(f.t.connect(HB));
    await assert.rejects(f.t.setLight('CAM', true), { code: 'connection_busy' });
    assert.equal(f.primary.closes, 0);
    assert.deepEqual(f.primary.lights, []);
    assert.equal(f.t.commands.size, 0);
    open();
    assert.deepEqual(await other, { value: undefined });
    assert.equal(f.t.state(HB).connected, true);
    assert.equal(f.primary.closes, 0);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('other models, owners and the standalone route are refused before any connection', async () => {
  const refusals = [
    { model: 'T8426', type: 87 },
    { model: 'T8170', type: 48 },
    { model: 'T8160', type: 19 },
    { model: 'T8425', type: 87 },
    { model: 'T8600', type: 23 },
    { model: 'T8161', type: 24 },
    { firmware: '2.0.9.6' },
    { firmware: 'unknown' },
    { parent: 'T8030_OTHER' },
  ];
  for (const options of refusals) {
    const f = transport({ ...options, connected: false });
    try {
      await assert.rejects(f.t.setLight('CAM', true), {
        code: 'operation_outside_hardware_scope',
      });
      assert.deepEqual(f.t.cameraCapabilities('CAM').light, {
        available: false,
        status: 'unsupported',
        reason: 'operation_outside_hardware_scope',
      });
      assert.deepEqual(f.primary.lights, []);
      assert.equal(f.primary.closes, 0);
      assert.equal(f.t.state(HB).connected, false);
      f.released();
    } finally {
      await f.t.close();
    }
  }
  const f = transport();
  try {
    f.t.standalone.add('CAM');
    await assert.rejects(f.t.setLight('CAM', true), { code: 'operation_outside_hardware_scope' });
    assert.equal(f.t.cameraCapabilities('CAM').light.reason, 'operation_outside_hardware_scope');
    f.t.standalone.clear();
    await assert.rejects(f.t.setLight('MISSING', true), { code: 'unknown_camera' });
    await assert.rejects(f.t.setLight(HB, true), { code: 'unknown_camera' });
    f.t.failures.set('CAM', 'device_initialization_failed');
    await assert.rejects(f.t.setLight('CAM', true), { code: 'device_initialization_failed' });
    f.t.failures.clear();
    f.t.failures.set(HB, 'invalid_connection_credentials');
    await assert.rejects(f.t.setLight('CAM', true), { code: 'invalid_connection_credentials' });
    assert.equal(f.t.cameraCapabilities('CAM').light.reason, 'invalid_connection_credentials');
    f.t.failures.clear();
    assert.deepEqual(f.primary.lights, []);
  } finally {
    await f.t.close();
  }
});

test('a running recovery refuses a light command, and a light command in flight refuses the recovery', async () => {
  const f = transport();
  try {
    // The bridge recovers a HomeBase with ensureLiveStopped. It holds the station until its stop is confirmed.
    const recovering = f.t.ensureLiveStopped('CAM');
    await turn();
    assert.equal(f.primary.stops, 1);
    await assert.rejects(f.t.setLight('CAM', true), { code: 'station_busy' });
    assert.deepEqual(f.primary.lights, []);
    f.primary.ack(2);
    assert.deepEqual(await recovering, { confirmed: true, reason: 'device' });
    // The recovery closed and reopened the session. The light goes on the new one.
    assert.equal(f.primary.closes, 1);
    f.primary.answer = undefined;
    const switching = settled(f.t.setLight('CAM', true));
    await turn();
    assert.deepEqual(f.primary.lights, [true]);
    await assert.rejects(f.t.ensureLiveStopped('CAM'), { code: 'station_busy' });
    await assert.rejects(f.t.startLive('CAM'), { code: 'station_busy' });
    assert.equal(f.primary.stops, 1);
    f.primary.emit('command result', f.primary, {
      command_type: LIGHT,
      channel: 2,
      return_code: 0,
      customData: { property: { name: PropertyName.DeviceLight, value: true } },
    });
    assert.equal((await switching).value.on, true);
    // Once the light command settled, the recovery runs.
    const again = f.t.ensureLiveStopped('CAM');
    await turn();
    f.primary.ack(2);
    assert.deepEqual(await again, { confirmed: true, reason: 'device' });
    assert.deepEqual(f.primary.lights, [true]);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('a silent new session ends the light command unconfirmed and closes with station_unresponsive', async () => {
  const f = transport({ connected: false });
  const faults = [];
  f.t.on('fault', (error) => faults.push(error.code));
  try {
    f.t.guardBounds.session = 20;
    f.primary.silent = true;
    f.primary.answer = undefined;
    assert.deepEqual(await settled(f.t.setLight('CAM', true)), {
      code: 'light_switch_unconfirmed',
      remoteCode: undefined,
    });
    assert.deepEqual(faults, ['station_unresponsive']);
    assert.deepEqual(f.primary.lights, [true]);
    assert.equal(f.t.state(HB).connected, false);
    f.released();
    // The next command opens a new session and is sent once, the older one is never replayed.
    f.primary.silent = false;
    f.primary.answer = 0;
    assert.equal((await f.t.setLight('CAM', false)).on, false);
    assert.deepEqual(f.primary.lights, [true, false]);
  } finally {
    await f.t.close();
  }
});

test('light reports are counted by route, target, value and channel, and set only the light camera (ha-eufy-cam#388)', async () => {
  const f = transport();
  try {
    // A second camera on channel 3 of the same HomeBase, not admitted for the light.
    f.t.raw.set('OTHER', {
      device_sn: 'OTHER',
      parent_sn: HB,
      device_model: 'T8426',
      device_type: 87,
    });
    f.t.cameras.set('OTHER', {
      getModel: () => 'T8426',
      getSerial: () => 'OTHER',
      getStationSerial: () => HB,
      getChannel: () => 3,
      getRawProperty: () => undefined,
      destroy() {},
      removeAllListeners() {},
    });
    const before = f.t.cameraCapabilities('CAM');
    const emitted = [];
    f.t.on('device', (device) => emitted.push([device.id, device.light]));
    // Unknown until the HomeBase reports. Only the light profile has the field.
    assert.equal(f.t.device('CAM').light, null);
    assert.equal('light' in f.t.device('OTHER'), false);
    f.primary.emit('floodlight manual switch', f.primary, 2, true);
    assert.equal(f.t.device('CAM').light, true);
    f.primary.emit('floodlight manual switch', f.primary, 3, false);
    // A report on a channel without a camera.
    f.primary.emit('floodlight manual switch', f.primary, 0, true);
    f.primary.emit('camera info params', f.primary, [
      { channel: 2, type: LIGHT, value: '0' },
      { channel: 2, type: 1401, value: '80' },
      { channel: 255, type: LIGHT, value: 'x' },
    ]);
    assert.equal(f.t.device('CAM').light, false);
    f.primary.emit('param report', f.primary, [{ channel: 2, type: LIGHT, value: '1' }]);
    // A value that reads as neither on nor off leaves the state.
    f.primary.emit('param report', f.primary, [{ channel: 2, type: LIGHT, value: '2' }]);
    // The same state again emits nothing.
    f.primary.emit('floodlight manual switch', f.primary, 2, true);
    assert.deepEqual(emitted, [
      ['CAM', true],
      ['CAM', false],
      ['CAM', true],
    ]);
    assert.equal('light' in f.t.device('OTHER'), false);
    const status = f.t.lightReportStatus();
    assert.deepEqual(status.routes.data, {
      targets: { light_camera: 2, other_camera: 1, no_camera: 1 },
      values: { on: 3, off: 1, other: 0 },
      channels: { 0: 1, 2: 2, 3: 1 },
    });
    assert.deepEqual(status.routes.camera_info, {
      targets: { light_camera: 1, other_camera: 0, no_camera: 1 },
      values: { on: 0, off: 1, other: 1 },
      channels: { 2: 1, 255: 1 },
    });
    assert.deepEqual(status.routes.hub_notify, {
      targets: { light_camera: 2, other_camera: 0, no_camera: 0 },
      values: { on: 1, off: 0, other: 1 },
      channels: { 2: 2 },
    });
    // Reports on a closed or another HomeBase's session never name this camera.
    const stranger = fakeStation('T8030_STRANGER');
    f.t.bind(stranger);
    stranger.emit('floodlight manual switch', stranger, 2, false);
    assert.deepEqual(f.t.lightReportStatus().routes.data.targets, {
      light_camera: 2,
      other_camera: 1,
      no_camera: 2,
    });
    assert.equal(f.t.device('CAM').light, true);
    assert.equal(emitted.length, 3);
    assert.deepEqual(f.t.cameraCapabilities('CAM'), before);
    // The exact profile names the camera, also while its owner firmware keeps the switch unavailable.
    f.t.raw.get(HB).main_sw_version = '2.0.9.6';
    assert.equal(f.t.cameraCapabilities('CAM').light.reason, 'operation_outside_hardware_scope');
    f.primary.emit('floodlight manual switch', f.primary, 2, false);
    assert.equal(f.t.lightReportStatus().routes.data.targets.light_camera, 3);
    assert.equal(f.t.device('CAM').light, false);
    // Reading a state never sends anything.
    assert.deepEqual(f.primary.lights, []);
  } finally {
    await f.t.close();
  }
});

test('acknowledgement and observation stay separate', async () => {
  const f = transport();
  try {
    f.primary.answer = undefined;
    const switching = settled(f.t.setLight('CAM', true));
    await turn();
    // A report of the requested state on the exact channel never settles the command.
    f.primary.emit('floodlight manual switch', f.primary, 2, true);
    f.primary.emit('camera info params', f.primary, [{ channel: 2, type: LIGHT, value: '1' }]);
    f.primary.emit('param report', f.primary, [{ channel: 2, type: LIGHT, value: '1' }]);
    assert.equal(await pending(switching), 'pending');
    assert.equal(f.t.commands.has(HB), true);
    // The reports set the state while the command still waits (ha-eufy-cam#388).
    assert.equal(f.t.device('CAM').light, true);
    const reports = f.t.lightReportStatus();
    // The command result is acceptance only, and counts as no report.
    f.primary.emit('command result', f.primary, {
      command_type: LIGHT,
      channel: 2,
      return_code: 0,
      customData: { property: { name: PropertyName.DeviceLight, value: true } },
    });
    assert.equal((await switching).value.on, true);
    assert.deepEqual(f.t.lightReportStatus(), reports);
    assert.equal(reports.routes.data.targets.light_camera, 1);
    f.released();
  } finally {
    await f.t.close();
  }
  const quiet = transport();
  try {
    await quiet.t.setLight('CAM', false);
    assert.deepEqual(quiet.t.lightReportStatus(), noReports());
  } finally {
    await quiet.t.close();
  }
});

test('an accepted command sets the light state, one without a result makes it unknown, others leave it (ha-eufy-cam#388)', async () => {
  const f = transport();
  try {
    const emitted = [];
    f.t.on('device', (device) => emitted.push(device.light));
    await f.t.setLight('CAM', true);
    assert.equal(f.t.device('CAM').light, true);
    // A rejection and a refusal before the send leave the state.
    f.primary.answer = -1;
    assert.equal((await settled(f.t.setLight('CAM', false))).code, 'light_switch_rejected');
    assert.equal(f.t.device('CAM').light, true);
    await assert.rejects(f.t.setLight('CAM', 'off'), { code: 'invalid_light_value' });
    f.t.commands.add(HB);
    await assert.rejects(f.t.setLight('CAM', false), { code: 'station_busy' });
    f.t.commands.delete(HB);
    assert.equal(f.t.device('CAM').light, true);
    // The session gave up on the command: the light may have switched.
    f.primary.answer = -133;
    assert.equal((await settled(f.t.setLight('CAM', false))).code, 'light_switch_unconfirmed');
    assert.equal(f.t.device('CAM').light, null);
    // The next report tells again.
    f.primary.emit('floodlight manual switch', f.primary, 2, false);
    assert.equal(f.t.device('CAM').light, false);
    assert.deepEqual(emitted, [true, null, false]);
    // A report after the send is newer than an outcome without a result, so it stays.
    f.primary.answer = undefined;
    const switching = settled(f.t.setLight('CAM', true));
    await turn();
    f.primary.emit('floodlight manual switch', f.primary, 2, true);
    f.primary.emit('command result', f.primary, {
      command_type: LIGHT,
      channel: 2,
      return_code: -133,
      customData: { property: { name: PropertyName.DeviceLight, value: true } },
    });
    assert.deepEqual(await switching, { code: 'light_switch_unconfirmed', remoteCode: -133 });
    assert.equal(f.t.device('CAM').light, true);
    assert.deepEqual(emitted, [true, null, false, true]);
  } finally {
    await f.t.close();
  }
  // No result at all closes the session and makes the state unknown too.
  const quiet = transport();
  try {
    quiet.primary.emit('floodlight manual switch', quiet.primary, 2, true);
    quiet.primary.answer = undefined;
    const controller = new AbortController();
    const switching = settled(quiet.t.setLight('CAM', false, controller.signal));
    await turn();
    controller.abort();
    assert.deepEqual(await switching, { code: 'light_switch_unconfirmed', remoteCode: undefined });
    assert.equal(quiet.primary.closes, 1);
    assert.equal(quiet.t.device('CAM').light, null);
    // A report that arrived before the send is older than the command and does not stay.
    quiet.primary.emit('floodlight manual switch', quiet.primary, 2, true);
    const late = settled(quiet.t.setLight('CAM', false));
    await turn();
    quiet.primary.emit('close', quiet.primary);
    assert.equal((await late).code, 'light_switch_unconfirmed');
    assert.equal(quiet.t.device('CAM').light, null);
  } finally {
    await quiet.t.close();
  }
});

test('only a light message or hub notify after the send outlasts an unconfirmed command (ha-eufy-cam#388)', async () => {
  const cases = [
    // A device information reply after the send may answer a request from before it.
    [
      'camera info',
      (f) =>
        f.primary.emit('camera info params', f.primary, [{ channel: 2, type: LIGHT, value: '0' }]),
      null,
    ],
    // The same value as before the send is still a newer report.
    [
      'light message',
      (f) => f.primary.emit('floodlight manual switch', f.primary, 2, false),
      false,
    ],
    [
      'hub notify',
      (f) => f.primary.emit('param report', f.primary, [{ channel: 2, type: LIGHT, value: '0' }]),
      false,
    ],
  ];
  for (const [name, report, expected] of cases) {
    const f = transport();
    try {
      f.primary.emit('floodlight manual switch', f.primary, 2, false);
      f.primary.answer = undefined;
      const switching = settled(f.t.setLight('CAM', true));
      await turn();
      report(f);
      assert.equal(f.t.device('CAM').light, false, name);
      f.primary.emit('close', f.primary);
      assert.equal((await switching).code, 'light_switch_unconfirmed', name);
      assert.equal(f.t.device('CAM').light, expected, name);
    } finally {
      await f.t.close();
    }
  }
  // A light message, then a differing device information reply that may predate the send.
  const late = transport();
  try {
    late.primary.answer = undefined;
    const switching = settled(late.t.setLight('CAM', true));
    await turn();
    late.primary.emit('floodlight manual switch', late.primary, 2, true);
    late.primary.emit('camera info params', late.primary, [
      { channel: 2, type: LIGHT, value: '0' },
    ]);
    late.primary.emit('close', late.primary);
    assert.equal((await switching).code, 'light_switch_unconfirmed');
    assert.equal(late.t.device('CAM').light, null);
  } finally {
    await late.t.close();
  }
  // A reply with the same value as the newer light message leaves its mark.
  const agreeing = transport();
  try {
    agreeing.primary.answer = undefined;
    const switching = settled(agreeing.t.setLight('CAM', true));
    await turn();
    agreeing.primary.emit('floodlight manual switch', agreeing.primary, 2, true);
    agreeing.primary.emit('camera info params', agreeing.primary, [
      { channel: 2, type: LIGHT, value: '1' },
    ]);
    agreeing.primary.emit('close', agreeing.primary);
    assert.equal((await switching).code, 'light_switch_unconfirmed');
    assert.equal(agreeing.t.device('CAM').light, true);
  } finally {
    await agreeing.t.close();
  }
  // Another light camera's report is no newer report for this one.
  const pair = transport();
  try {
    pair.t.raw.set('CAM2', {
      device_sn: 'CAM2',
      parent_sn: HB,
      device_model: 'T8425',
      device_type: 47,
    });
    pair.t.cameras.set('CAM2', {
      getModel: () => 'T8425',
      getSerial: () => 'CAM2',
      getStationSerial: () => HB,
      getChannel: () => 3,
      getRawProperty: () => undefined,
      destroy() {},
      removeAllListeners() {},
    });
    pair.primary.emit('floodlight manual switch', pair.primary, 2, false);
    pair.primary.answer = undefined;
    const switching = settled(pair.t.setLight('CAM', true));
    await turn();
    pair.primary.emit('floodlight manual switch', pair.primary, 3, true);
    pair.primary.emit('close', pair.primary);
    assert.equal((await switching).code, 'light_switch_unconfirmed');
    assert.equal(pair.t.device('CAM').light, null);
    assert.equal(pair.t.device('CAM2').light, true);
  } finally {
    await pair.t.close();
  }
});

test('a report on a channel that two cameras share sets no state (ha-eufy-cam#388)', async () => {
  const f = transport();
  try {
    f.t.raw.set('CAM2', {
      device_sn: 'CAM2',
      parent_sn: HB,
      device_model: 'T8425',
      device_type: 47,
    });
    f.t.cameras.set('CAM2', {
      getModel: () => 'T8425',
      getSerial: () => 'CAM2',
      getStationSerial: () => HB,
      getChannel: () => 2,
      getRawProperty: () => undefined,
      destroy() {},
      removeAllListeners() {},
    });
    const emitted = [];
    f.t.on('device', (device) => emitted.push(device.id));
    f.primary.emit('floodlight manual switch', f.primary, 2, true);
    f.primary.emit('camera info params', f.primary, [{ channel: 2, type: LIGHT, value: '1' }]);
    f.primary.emit('param report', f.primary, [{ channel: 2, type: LIGHT, value: '1' }]);
    assert.equal(f.t.device('CAM').light, null);
    assert.equal(f.t.device('CAM2').light, null);
    assert.deepEqual(emitted, []);
    // Still counted, as a report that names a light camera.
    for (const route of ['data', 'camera_info', 'hub_notify'])
      assert.equal(f.t.lightReportStatus().routes[route].targets.light_camera, 1, route);
  } finally {
    await f.t.close();
  }
});

test('the last light value of one update wins, emitted once (ha-eufy-cam#388)', async () => {
  const f = transport();
  try {
    const emitted = [];
    f.t.on('device', (device) => emitted.push(device.light));
    // A plain entry followed by an encoded one, as in a device information reply.
    f.primary.emit('camera info params', f.primary, [
      { channel: 2, type: LIGHT, value: '1' },
      { channel: 2, type: LIGHT, value: '0' },
      { channel: 2, type: LIGHT, value: 'x' },
    ]);
    assert.deepEqual(emitted, [false]);
    f.primary.emit('param report', f.primary, [
      { channel: 2, type: LIGHT, value: '0' },
      { channel: 2, type: LIGHT, value: '1' },
    ]);
    assert.deepEqual(emitted, [false, true]);
  } finally {
    await f.t.close();
  }
});

// The real vendored camera and Station method, with a captured P2P send.
const homeBase = {
  category: 'eufy_security',
  device_sn: 'T8030_OWNER',
  parent_sn: '',
  device_model: 'T8030',
  device_type: 18,
  main_sw_version: '3.8.7.4',
  p2p_did: 'SYNTHETIC-000002-ABCDE',
  p2p_license: 'SYNTHETIC',
  member: { admin_user_id: 'synthetic-admin' },
  params: [{ param_type: 1176, param_value: '192.168.1.41' }],
};
const e340 = {
  category: 'eufy_security',
  device_sn: 'T8425_FIXTURE',
  parent_sn: 'T8030_OWNER',
  device_model: 'T8425',
  device_type: 47,
  device_channel: 2,
  device_name: 'Synthetic Floodlight Cam E340',
  main_sw_version: '1.2.3',
  params: [],
};
// ha-eufy-cam#475: the eufyCam E330 Professional, on another channel than the E340.
const e330 = {
  ...e340,
  device_sn: 'T8600_FIXTURE',
  device_model: 'T8600',
  device_type: 24,
  device_channel: 3,
  device_name: 'Synthetic eufyCam E330 Professional',
};

test('T8425 sends the vendored light envelope on its own channel', async () => {
  const t = new DeviceTransport();
  try {
    await t.load(new Map([[e340.device_sn, e340]]));
    const camera = t.cameras.get(e340.device_sn);
    assert.equal(camera.constructor, FloodlightCamera);
    assert.equal(camera.getStationSerial(), 'T8030_OWNER');
    assert.ok(camera.hasProperty(PropertyName.DeviceLight));
    const sent = [];
    const station = Object.create(Station.prototype);
    station.rawStation = {
      station_sn: 'T8030_OWNER',
      device_type: 18,
      main_sw_version: '3.8.7.4',
      member: { admin_user_id: 'fixture' },
    };
    station.p2pSession = {
      sendCommandWithStringPayload: (command, customData) => sent.push({ command, customData }),
      sendCommandWithIntString: () => assert.fail('the int-string branch is not the T8425 branch'),
    };
    for (const on of [true, false]) {
      const switching = switchLight(station, camera, on, new AbortController().signal);
      assert.deepEqual(sent.at(-1), {
        command: {
          commandType: CommandType.CMD_DOORBELL_SET_PAYLOAD,
          value: `{"commandType":${LIGHT},"data":{"time":0,"type":2,"value":${on ? 1 : 0}}}`,
          channel: 2,
        },
        customData: { property: { name: PropertyName.DeviceLight, value: on } },
      });
      station.emit('command result', station, {
        command_type: LIGHT,
        channel: 2,
        return_code: 0,
        customData: sent.at(-1).customData,
      });
      assert.ok(Number.isInteger(await switching));
    }
    assert.equal(sent.length, 2);
    assert.equal(CommandType.CMD_DOORBELL_SET_PAYLOAD, 1700);
    assert.equal(LIGHT, 1400);
  } finally {
    await t.close();
  }
});

test('T8600 sends the vendored int-string light command on its own channel (ha-eufy-cam#475)', async () => {
  const t = new DeviceTransport();
  try {
    await t.load(new Map([[e330.device_sn, e330]]));
    const camera = t.cameras.get(e330.device_sn);
    assert.equal(camera.constructor, Camera);
    assert.equal(camera.isCameraProfessional247(), true);
    assert.ok(camera.hasProperty(PropertyName.DeviceLight));
    const sent = [];
    const station = Object.create(Station.prototype);
    station.rawStation = {
      station_sn: 'T8030_OWNER',
      device_type: 18,
      main_sw_version: '3.8.7.4',
      member: { admin_user_id: 'fixture' },
    };
    station.p2pSession = {
      sendCommandWithStringPayload: () => assert.fail('the T8425 envelope is not the T8600 branch'),
      sendCommandWithIntString: (command, customData) => sent.push({ command, customData }),
    };
    for (const on of [true, false]) {
      const switching = switchLight(station, camera, on, new AbortController().signal);
      assert.deepEqual(sent.at(-1), {
        command: {
          commandType: LIGHT,
          value: on ? 1 : 0,
          valueSub: 3,
          strValue: 'fixture',
          channel: 3,
        },
        customData: { property: { name: PropertyName.DeviceLight, value: on } },
      });
      station.emit('command result', station, {
        command_type: LIGHT,
        channel: 3,
        return_code: 0,
        customData: sent.at(-1).customData,
      });
      assert.ok(Number.isInteger(await switching));
    }
    assert.equal(sent.length, 2);
  } finally {
    await t.close();
  }
});

/**
 * A loaded transport with a real vendor Station and P2P session for the
 * HomeBase, as in preset.test.mjs. The session builds and queues the real
 * frame. Only its socket writes are captured: command sends in `frames`, and
 * the session's direct retransmissions in `retransmits`. The camera is the
 * E340 unless another row is given.
 */
async function sessionRig(cameraRow = e340) {
  const t = new DeviceTransport();
  const inventory = discover([homeBase, cameraRow]);
  await t.load(inventory.raw, inventory);
  const station = t.stations.get('T8030_OWNER');
  assert.ok(station instanceof Station);
  const session = station.p2pSession;
  const frames = [],
    payloads = [],
    intStrings = [],
    retransmits = [];
  session.sendMessage = async (_name, _address, _type, data) => {
    frames.push(data);
  };
  session.socket.send = (message, _port, _host, callback) => {
    retransmits.push(Buffer.from(message));
    callback?.(null, message.length);
  };
  const open = () => {
    session.connected = true;
    session.connectAddress = { host: '192.0.2.1', port: 32108 };
    t.encryption.set('T8030_OWNER', 'lan-derived');
  };
  open();
  const send = session.sendCommandWithStringPayload.bind(session);
  session.sendCommandWithStringPayload = (command, customData) => {
    payloads.push(structuredClone({ command, customData }));
    send(command, customData);
  };
  const sendIntString = session.sendCommandWithIntString.bind(session);
  session.sendCommandWithIntString = (command, customData) => {
    intStrings.push(structuredClone({ command, customData }));
    sendIntString(command, customData);
  };
  let closes = 0;
  const close = station.close.bind(station);
  station.close = async () => {
    closes++;
    return close();
  };
  let sequence = 9000;
  /** A CONTROL message from the HomeBase through the session's own parser. */
  const control = (commandId, data, channel = 0) =>
    session.handleData({
      dataType: P2PDataType.CONTROL,
      type: 0,
      seqNo: sequence++,
      commandId,
      bytesToRead: data.length,
      signCode: 0,
      channel,
      data,
    });
  return {
    t,
    station,
    session,
    frames,
    payloads,
    intStrings,
    retransmits,
    open,
    closes: () => closes,
    /** The HomeBase's ACK for the command's current sequence, through the session's own parser. */
    ack() {
      // The E340's envelope, or the E330's direct light command.
      const states = [...session.messageStates.values()].filter((state) =>
        [CommandType.CMD_DOORBELL_SET_PAYLOAD, LIGHT].includes(state.commandType),
      );
      assert.equal(states.length, 1);
      const [state] = states;
      const message = Buffer.alloc(10);
      message[0] = 0xf1;
      message[1] = 0xd1;
      message.writeUInt16BE(6, 2);
      message[4] = 0xd1;
      message[5] = P2PDataType.DATA;
      message.writeUInt16BE(1, 6);
      message.writeUInt16BE(state.sequence, 8);
      session.handleMsg(message, {
        address: '192.0.2.1',
        port: 32108,
        family: 'IPv4',
        size: message.length,
      });
      return state;
    },
    /** A DATA result for that state through the session's own parser. */
    result(state, code) {
      const data = Buffer.alloc(4);
      data.writeInt32LE(code);
      session.handleData({
        dataType: P2PDataType.DATA,
        type: 1,
        seqNo: state.sequence,
        commandId: state.commandType,
        bytesToRead: 4,
        signCode: 0,
        channel: 0,
        data,
      });
    },
    /** The light message (P2P 1400) for a channel. */
    lightMessage: (channel, on) => control(LIGHT, Buffer.from([on ? 1 : 0]), channel),
    /** A device information reply (CMD_CAMERA_INFO) with these parameters. */
    cameraInfo: (params) =>
      control(CommandType.CMD_CAMERA_INFO, Buffer.from(`${JSON.stringify({ params })}\0`)),
    /** A hub notify update (P2P 1829) with these parameters. */
    hub: (params) =>
      control(
        CommandType.CMD_NOTIFY_PAYLOAD,
        Buffer.from(`${JSON.stringify({ cmd: 1829, payload: { params } })}\0`),
      ),
    async done() {
      session.connected = false;
      await t.close();
    },
  };
}

test('the nested 1400 result from the real session reaches the light command', async () => {
  for (const on of [true, false]) {
    const r = await sessionRig();
    try {
      const switching = settled(r.t.setLight(e340.device_sn, on));
      await turn();
      assert.equal(r.payloads.length, 1);
      assert.deepEqual(r.payloads[0], {
        command: {
          commandType: CommandType.CMD_DOORBELL_SET_PAYLOAD,
          value: `{"commandType":1400,"data":{"time":0,"type":2,"value":${on ? 1 : 0}}}`,
          channel: 2,
        },
        customData: { property: { name: PropertyName.DeviceLight, value: on } },
      });
      assert.equal(r.frames.length, 1);
      assert.ok(
        r.frames[0].includes(
          Buffer.from(`{"commandType":1400,"data":{"time":0,"type":2,"value":${on ? 1 : 0}}}`),
        ),
      );
      const state = r.ack();
      assert.equal(state.acknowledged, true);
      assert.equal(state.nestedCommandType, LIGHT);
      assert.equal(state.channel, 2);
      r.result(state, 0);
      assert.deepEqual((await switching).value.on, on);
      assert.equal(r.closes(), 0);
      assert.equal(r.session.messageStates.size, 0);
    } finally {
      await r.done();
    }
  }
});

test('after a 503 answer the session resends the light command, the client sends it once', async (t) => {
  const r = await sessionRig();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // A mocked tick jumps at once, so step 100 ms at a time for the session's
  // 100 ms retransmission timers to run as they would in real time.
  const advance = (ms) => {
    for (let left = ms; left > 0; left -= 100) t.mock.timers.tick(Math.min(100, left));
  };
  // A retransmitted frame carries its sequence after the 4-byte message header.
  const sequenceOf = (frame) => frame.readUInt16BE(6);
  try {
    const switching = settled(r.t.setLight(e340.device_sn, true));
    await turn();
    const state = r.ack(),
      first = state.sequence;
    // An acknowledged command waits for its result without retransmissions.
    advance(1_000);
    assert.equal(r.retransmits.length, 0);
    r.result(state, 503);
    assert.equal(await pending(switching), 'pending');
    assert.equal(r.frames.length, 2);
    // The session sends the command again at once, as a new command with a new sequence.
    const second = state.sequence;
    assert.notEqual(second, first);
    // The command stays marked as acknowledged, so the ACK of the re-send changes nothing.
    assert.equal(r.ack(), state);
    advance(4_900);
    assert.ok(r.retransmits.length > 0);
    assert.ok(r.retransmits.every((frame) => sequenceOf(frame) === second));
    assert.equal(r.frames.length, 2);
    // Five seconds after the re-send it sends the command again, as another new command.
    advance(100);
    assert.equal(r.frames.length, 3);
    assert.notEqual(state.sequence, second);
    assert.equal(state.retries, 2);
    // Every copy is the same absolute value, from one client send.
    assert.equal(r.payloads.length, 1);
    assert.ok(r.frames.every((frame) => frame.includes(Buffer.from('"value":1}}'))));
    r.result(state, 0);
    assert.deepEqual((await switching).value.on, true);
    assert.equal(r.closes(), 0);
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a light command still queued behind an unacknowledged message is dropped on abort or a session drop', async () => {
  const ends = {
    abort: (_r, controller) => controller.abort(),
    // The session's own drop path, as after a lost heartbeat.
    drop: (r) => r.session._disconnected(),
  };
  const on = (frame) => frame?.includes(Buffer.from('"value":1}}')) === true;
  const off = (frame) => frame?.includes(Buffer.from('"value":0}}')) === true;
  for (const [name, end] of Object.entries(ends)) {
    const r = await sessionRig(),
      controller = new AbortController();
    try {
      // An earlier command that the HomeBase has not acknowledged holds the send queue.
      r.session.messageStates.set(4999, {
        sequence: 4999,
        commandType: CommandType.CMD_SET_ARMING,
        channel: 0,
        data: Buffer.alloc(0),
        retries: 0,
        acknowledged: false,
      });
      const switching = settled(r.t.setLight(e340.device_sn, true, controller.signal));
      await turn();
      assert.equal(r.payloads.length, 1, name);
      assert.equal(r.session.sendQueue.length, 1, name);
      assert.equal(r.frames.some(on), false, name);
      end(r, controller);
      assert.deepEqual(
        await switching,
        { code: 'light_switch_unconfirmed', remoteCode: undefined },
        name,
      );
      assert.equal(r.closes(), 1, name);
      assert.equal(r.session.sendQueue.length, 0, name);
      // A reopened, idle session has nothing left to send.
      r.open();
      r.session.messageStates.clear();
      r.session.sendQueuedMessage();
      await turn();
      assert.equal(r.frames.some(on), false, name);
      // A newer opposite command is the only one that reaches the HomeBase.
      const newer = settled(r.t.setLight(e340.device_sn, false));
      await turn();
      const state = r.ack();
      r.result(state, 0);
      assert.equal((await newer).value.on, false, name);
      assert.equal(r.frames.some(on), false, name);
      assert.equal(r.frames.filter(off).length, 1, name);
      assert.equal(r.payloads.length, 2, name);
    } finally {
      await r.done();
    }
  }
});

test('light reports from the real session set the state and never settle the command (ha-eufy-cam#388)', async () => {
  const r = await sessionRig();
  try {
    const camera = r.t.cameras.get(e340.device_sn);
    const before = r.t.device(e340.device_sn);
    assert.equal(before.light, null);
    const emitted = [];
    r.t.on('device', (device) => emitted.push(device.light));
    // The HomeBase's device information after a session opens. The vendored
    // camera's own property change can emit a row first, so check the last one.
    r.cameraInfo([{ dev_type: 2, param_type: LIGHT, param_value: '0' }]);
    assert.equal(r.t.device(e340.device_sn).light, false);
    assert.equal(emitted.at(-1), false);
    const switching = settled(r.t.setLight(e340.device_sn, true));
    await turn();
    const state = r.ack();
    // The light message and the device information parameter for the exact channel.
    r.lightMessage(2, true);
    r.cameraInfo([{ dev_type: 2, param_type: LIGHT, param_value: '1' }]);
    // A report on a channel without a camera.
    r.lightMessage(0, false);
    assert.equal(await pending(switching), 'pending');
    assert.equal(r.t.device(e340.device_sn).light, true);
    assert.deepEqual(r.t.lightReportStatus().routes.data, {
      targets: { light_camera: 1, other_camera: 0, no_camera: 1 },
      values: { on: 1, off: 1, other: 0 },
      channels: { 0: 1, 2: 1 },
    });
    assert.deepEqual(r.t.lightReportStatus().routes.camera_info, {
      targets: { light_camera: 2, other_camera: 0, no_camera: 0 },
      values: { on: 1, off: 1, other: 0 },
      channels: { 2: 2 },
    });
    r.result(state, 0);
    assert.equal((await switching).value.on, true);
    // A change in the Eufy app or by motion arrives as a light message or a hub notify parameter.
    r.lightMessage(2, false);
    assert.equal(r.t.device(e340.device_sn).light, false);
    assert.equal(emitted.at(-1), false);
    r.hub([{ dev_type: 2, param_type: LIGHT, param_value: '1' }]);
    assert.equal(r.t.device(e340.device_sn).light, true);
    assert.equal(emitted.at(-1), true);
    // Only the light field changed.
    assert.deepEqual(r.t.device(e340.device_sn), { ...before, light: true });
    assert.equal(r.payloads.length, 1);
    assert.equal(camera.getStationSerial(), 'T8030_OWNER');
  } finally {
    await r.done();
  }
});

test('a T8600 light command and its result go through the real session, and its reports set the state (ha-eufy-cam#475)', async () => {
  const r = await sessionRig(e330);
  const id = e330.device_sn;
  try {
    assert.deepEqual(r.t.cameraCapabilities(id).light, {
      available: true,
      status: 'experimental',
      reason: null,
    });
    assert.equal(r.t.device(id).light, null);
    for (const on of [true, false]) {
      const switching = settled(r.t.setLight(id, on));
      await turn();
      assert.deepEqual(r.intStrings.at(-1), {
        command: {
          commandType: LIGHT,
          value: on ? 1 : 0,
          valueSub: 3,
          strValue: 'synthetic-admin',
          channel: 3,
        },
        customData: { property: { name: PropertyName.DeviceLight, value: on } },
      });
      const state = r.ack();
      assert.equal(state.acknowledged, true);
      assert.equal(state.channel, 3);
      assert.equal(await pending(switching), 'pending');
      r.result(state, 0);
      assert.equal((await switching).value.on, on);
      assert.equal(r.t.device(id).light, on);
    }
    assert.equal(r.intStrings.length, 2);
    assert.equal(r.payloads.length, 0);
    assert.equal(r.frames.length, 2);
    assert.equal(r.closes(), 0);
    assert.equal(r.session.messageStates.size, 0);
    // A change made elsewhere arrives as a light message, device information or a hub notify.
    r.lightMessage(3, true);
    assert.equal(r.t.device(id).light, true);
    r.cameraInfo([{ dev_type: 3, param_type: LIGHT, param_value: '0' }]);
    assert.equal(r.t.device(id).light, false);
    r.hub([{ dev_type: 3, param_type: LIGHT, param_value: '1' }]);
    assert.equal(r.t.device(id).light, true);
    // A report on another channel names no camera of this HomeBase.
    r.lightMessage(2, false);
    assert.equal(r.t.device(id).light, true);
    assert.deepEqual(r.t.lightReportStatus().routes.data.targets, {
      light_camera: 1,
      other_camera: 0,
      no_camera: 1,
    });
  } finally {
    await r.done();
  }
});

test('the light parameter of the cloud inventory never sets the state (ha-eufy-cam#388)', async () => {
  const t = new DeviceTransport();
  try {
    const row = { ...e340, params: [{ param_type: LIGHT, param_value: '1' }] };
    const inventory = discover([homeBase, row]);
    // The discovery row matches the transport's, unknown until the HomeBase reports.
    assert.equal(inventory.result.devices.find((d) => d.id === e340.device_sn).light, null);
    assert.equal('light' in inventory.result.devices.find((d) => d.id === 'T8030_OWNER'), false);
    await t.load(inventory.raw, inventory);
    assert.equal(t.device(e340.device_sn).light, null);
    assert.equal('light' in t.device('T8030_OWNER'), false);
  } finally {
    await t.close();
  }
});

test('a reload keeps the light state of an unchanged camera and forgets a replaced one (ha-eufy-cam#388)', async () => {
  const r = await sessionRig();
  try {
    r.lightMessage(2, true);
    assert.equal(r.t.device(e340.device_sn).light, true);
    const same = discover([homeBase, e340]);
    await r.t.load(same.raw, same);
    assert.equal(r.t.device(e340.device_sn).light, true);
    // Another channel replaces the camera, so its state starts unknown.
    const moved = discover([homeBase, { ...e340, device_channel: 3 }]);
    await r.t.load(moved.raw, moved);
    assert.equal(r.t.device(e340.device_sn).light, null);
    r.lightMessage(3, false);
    assert.equal(r.t.device(e340.device_sn).light, false);
  } finally {
    await r.done();
  }
});

test('EufyMegaClient exposes the light capability, command and reports without opening a connection', async () => {
  const fixture = cloudFixture({ inventory: [homeBase, e340] });
  const client = new EufyMegaClient(fixture.options);
  try {
    assert.deepEqual(client.lightReportStatus, noReports());
    await client.connect();
    await client.listDevices();
    assert.deepEqual((await client.getCameraCapabilities(e340.device_sn)).light, {
      available: true,
      status: 'experimental',
      reason: null,
    });
    await assert.rejects(client.setLight(e340.device_sn, 1), { code: 'invalid_light_value' });
    await assert.rejects(client.setLight('T8030_OWNER', true), { code: 'unknown_camera' });
    // The wrapper forwards the signal: an aborted one ends the command before any connection.
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(client.setLight(e340.device_sn, true, aborted.signal), {
      code: 'cancelled',
    });
    assert.equal(client.transport.state('T8030_OWNER').connected, false);
    assert.deepEqual(client.lightReportStatus, noReports());
  } finally {
    await client.close();
  }
});

test('EufyMegaClient carries the light state in its device rows and events (ha-eufy-cam#388)', async () => {
  const fixture = cloudFixture({ inventory: [homeBase, e340] });
  const client = new EufyMegaClient(fixture.options);
  try {
    await client.connect();
    await client.listDevices();
    // The device row carries the light state, and the client forwards its changes (ha-eufy-cam#388).
    assert.equal((await client.getDeviceState(e340.device_sn)).light, null);
    const rows = [];
    client.on('device', (device) => rows.push(device));
    const station = client.transport.stations.get('T8030_OWNER');
    station.emit('floodlight manual switch', station, 2, true);
    assert.equal((await client.getDeviceState(e340.device_sn)).light, true);
    assert.deepEqual(
      rows.map((d) => [d.id, d.light]),
      [[e340.device_sn, true]],
    );
    // Discovery rows never carry a known state.
    assert.equal((await client.listDevices()).find((d) => d.id === e340.device_sn).light, null);
  } finally {
    await client.close();
  }
});
