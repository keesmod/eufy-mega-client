import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { setImmediate as turn } from 'node:timers/promises';
import { EufyMegaClient } from '../dist/index.js';
import { stepPanTilt, isPanTiltDirection, panTiltDirections } from '../dist/pan-tilt.js';
import { hasCameraPanTilt } from '../dist/camera-media.js';
import { DeviceTransport } from '../dist/device-transport.js';
import { discover } from '../dist/discovery.js';
import {
  Station,
  SoloCamera,
  FloodlightCamera,
  IndoorCamera,
  CommandName,
} from '../dist/vendor/http/index.js';
import { CommandType, P2PDataType, PanTiltDirection } from '../dist/vendor/p2p/types.js';
import { panTiltProfiles } from './fixtures/pan-tilt.mjs';
import { cloudFixture } from './fixtures/mega-cloud.mjs';

// ha-eufy-cam#430, #488, #535. Synthetic owners and real session frames test
// command routing and result handling. Physical reports live in MODEL_MATRIX.md.
const ROTATE = CommandType.CMD_INDOOR_ROTATE;
const WIRE = { left: 1, right: 2, up: 3, down: 4 };
const settled = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ code: error.code, remoteCode: error.remoteCode }),
  );
const pending = async (promise) => {
  await turn();
  return Promise.race([promise, turn().then(() => 'pending')]);
};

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
    panAndTilt(camera, direction, ...rest) {
      sends.push({ channel: camera.getChannel(), direction, rest });
      if (fail) throw new Error('synthetic refusal');
    },
  });
  const camera = { getChannel: () => 2 };
  const result = (code, { direction = 1, ...overrides } = {}) =>
    station.emit('command result', station, {
      command_type: ROTATE,
      channel: 2,
      return_code: code,
      customData: { command: { name: CommandName.DevicePanAndTilt, value: direction } },
      ...overrides,
    });
  return { station, camera, sends, result };
}
function released(f, s) {
  for (const event of ['command result', 'close', 'connection error'])
    assert.equal(f.station.listenerCount(event), 0, event);
  assert.equal(s.listeners(), 0);
}

test('the four directions map to the vendored rotate types, 360° rotation is not offered', () => {
  assert.deepEqual({ ...panTiltDirections }, WIRE);
  assert.deepEqual(WIRE, {
    left: PanTiltDirection.LEFT,
    right: PanTiltDirection.RIGHT,
    up: PanTiltDirection.UP,
    down: PanTiltDirection.DOWN,
  });
  assert.equal(Object.isFrozen(panTiltDirections), true);
  for (const direction of Object.keys(WIRE)) assert.equal(isPanTiltDirection(direction), true);
  for (const value of [
    'LEFT',
    ' left',
    'rotate360',
    'ROTATE360',
    'toString',
    '__proto__',
    'constructor',
    'hasOwnProperty',
    '',
    1,
    0,
    null,
    undefined,
    {},
    ['left'],
  ])
    assert.equal(isPanTiltDirection(value), false, String(value));
});

test('a step resolves on its HomeBase result with the elapsed time and sends once', async () => {
  for (const [direction, wire] of Object.entries(WIRE)) {
    const f = owner(),
      s = tracked();
    const stepping = stepPanTilt(f.station, f.camera, direction, s.signal);
    // The vendored default command, never a 360° rotation.
    assert.deepEqual(f.sends, [{ channel: 2, direction: wire, rest: [] }]);
    f.result(0, { direction: wire });
    const elapsed = await stepping;
    assert.ok(Number.isInteger(elapsed) && elapsed >= 0);
    assert.equal(f.sends.length, 1);
    released(f, s);
  }
});

test('results for another command, channel, direction or name never settle the step', async () => {
  const f = owner(),
    s = tracked();
  const stepping = settled(stepPanTilt(f.station, f.camera, 'left', s.signal));
  // The outer envelope type, as a session without the nested type would report it.
  f.result(0, { command_type: CommandType.CMD_DOORBELL_SET_PAYLOAD });
  f.result(0, { command_type: CommandType.CMD_OUTDOOR_ROTATE });
  f.result(0, { command_type: CommandType.CMD_FLOODLIGHT_SET_MOTION_PRESET_POSITION });
  f.result(-1, { channel: 3 });
  f.result(-1, { direction: 2 });
  f.result(-1, { direction: 0 });
  f.result(-1, { direction: '1' });
  f.result(-1, {
    customData: { command: { name: CommandName.DevicePresetPosition, value: 1 } },
  });
  f.result(-1, { customData: { property: { name: CommandName.DevicePanAndTilt, value: 1 } } });
  f.result(-1, { customData: undefined });
  assert.equal(await pending(stepping), 'pending');
  f.result(0);
  assert.ok(Number.isInteger((await stepping).value));
  assert.equal(f.sends.length, 1);
  released(f, s);
});

test('a refused step keeps the HomeBase code, and the session timeouts stay unconfirmed', async () => {
  for (const [code, expected] of [
    [-1, 'pan_tilt_step_rejected'],
    [1, 'pan_tilt_step_rejected'],
    [-104, 'pan_tilt_step_rejected'],
    [-133, 'pan_tilt_step_unconfirmed'],
    [-134, 'pan_tilt_step_unconfirmed'],
  ]) {
    const f = owner(),
      s = tracked();
    const stepping = settled(stepPanTilt(f.station, f.camera, 'up', s.signal));
    f.result(code, { direction: 3 });
    assert.deepEqual(await stepping, { code: expected, remoteCode: code });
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
    const stepping = settled(stepPanTilt(f.station, f.camera, 'down', s.signal, 20));
    end(f, s);
    assert.deepEqual(
      await stepping,
      { code: 'pan_tilt_step_unconfirmed', remoteCode: undefined },
      name,
    );
    assert.equal(f.sends.length, 1, name);
    released(f, s);
    // A late result for the same step changes nothing.
    f.result(0, { direction: 4 });
  }
});

test('an aborted signal sends nothing and a synchronous refusal is a step that was not sent', async () => {
  let f = owner(),
    s = tracked();
  s.controller.abort();
  await assert.rejects(stepPanTilt(f.station, f.camera, 'right', s.signal), { code: 'cancelled' });
  assert.equal(f.sends.length, 0);
  released(f, s);
  f = owner({ fail: true });
  s = tracked();
  const failed = await settled(stepPanTilt(f.station, f.camera, 'right', s.signal));
  assert.deepEqual(failed, { code: 'pan_tilt_step_failed', remoteCode: undefined });
  assert.equal(f.sends.length, 1);
  released(f, s);
});

test("the step's default bound is 40 seconds, after the session's 30-second result wait", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = owner(),
    s = tracked();
  const stepping = settled(stepPanTilt(f.station, f.camera, 'left', s.signal));
  t.mock.timers.tick(39_999);
  assert.equal(await pending(stepping), 'pending');
  t.mock.timers.tick(1);
  assert.deepEqual(await stepping, { code: 'pan_tilt_step_unconfirmed', remoteCode: undefined });
  released(f, s);
});

test('pan and tilt admission needs an exact pair and an admitted HomeBase 3', () => {
  const homeBase = (extra = {}) => ({
    device_sn: 'T8030_OWNER',
    device_model: 'T8030',
    device_type: 18,
    main_sw_version: '2.0.9.7',
    ...extra,
  });
  const s340 = (extra = {}) => ({
    device_sn: 'T8170_CAMERA',
    parent_sn: 'T8030_OWNER',
    device_model: 'T8170',
    device_type: 48,
    ...extra,
  });
  const t8425 = (extra = {}) => s340({ device_model: 'T8425', device_type: 47, ...extra });
  assert.equal(hasCameraPanTilt(s340(), homeBase()), true);
  assert.equal(hasCameraPanTilt(s340(), homeBase({ main_sw_version: '3.8.9.4' })), true);
  assert.equal(hasCameraPanTilt(t8425(), homeBase()), true);
  assert.equal(hasCameraPanTilt(t8425(), homeBase({ main_sw_version: '2.0.9.6' })), false);
  assert.equal(hasCameraPanTilt(t8425({ parent_sn: 'T8030_OTHER' }), homeBase()), false);
  assert.equal(hasCameraPanTilt(t8425({ device_type: 87 }), homeBase()), false);
  // ha-eufy-cam#488: the T8410 profile under a HomeBase 3.
  const t8410 = (extra = {}) => s340({ device_model: 'T8410', device_type: 31, ...extra });
  assert.equal(hasCameraPanTilt(t8410(), homeBase()), true);
  assert.equal(hasCameraPanTilt(t8410(), homeBase({ main_sw_version: '2.0.9.6' })), false);
  assert.equal(hasCameraPanTilt(t8410({ parent_sn: 'T8030_OTHER' }), homeBase()), false);
  assert.equal(hasCameraPanTilt(t8410({ device_type: 30 }), homeBase()), false);
  for (const [camera, parent] of [
    // Unknown variants are media-only. A known model with a wrong type is refused too.
    [s340({ device_model: 'T8410-Z', device_type: 31 }), homeBase()],
    [s340({ device_model: 'T8410C', device_type: 35 }), homeBase()],
    [s340({ device_model: 'T8W11C', device_type: 10009 }), homeBase()],
    [s340({ device_model: 'T8424', device_type: 39 }), homeBase()],
    [s340({ device_model: 'T8400', device_type: 30 }), homeBase()],
    [s340({ device_type: 88 }), homeBase()],
    [s340({ device_type: '48' }), homeBase()],
    [s340(), homeBase({ main_sw_version: '2.0.9.6' })],
    [s340(), homeBase({ main_sw_version: 'unknown' })],
    [s340(), homeBase({ main_sw_version: undefined })],
    [s340({ parent_sn: 'T8030_OTHER' }), homeBase()],
    [s340(), homeBase({ device_model: 'T8010', device_type: 0 })],
    [s340({ parent_sn: 'HB_OWNER' }), homeBase({ device_sn: 'HB_OWNER' })],
    [s340(), undefined],
    [undefined, homeBase()],
  ])
    assert.equal(hasCameraPanTilt(camera, parent), false);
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
    steps: [],
    moves: [],
    // The HomeBase result for a command, or undefined for no answer.
    answer: 0,
    getSerial: () => serial,
    hasProperty: () => false,
    isConnected: () => connected,
    // A HomeBase answers the state request of a new session (ha-eufy-cam#349).
    getCameraInfo() {
      queueMicrotask(() => station.emit('camera info params', station, []));
    },
    connect: async () => {
      connected = true;
      station.emit('encryption ready', station, 'lan-derived');
    },
    panAndTilt(camera, direction) {
      station.steps.push(direction);
      if (station.answer === undefined) return;
      const code = station.answer;
      queueMicrotask(() =>
        station.emit('command result', station, {
          command_type: ROTATE,
          channel: camera.getChannel(),
          return_code: code,
          customData: { command: { name: CommandName.DevicePanAndTilt, value: direction } },
        }),
      );
    },
    presetPosition(camera, preset) {
      station.moves.push(preset);
      queueMicrotask(() =>
        station.emit('command result', station, {
          command_type: CommandType.CMD_FLOODLIGHT_SET_MOTION_PRESET_POSITION,
          channel: camera.getChannel(),
          return_code: 0,
          customData: { command: { name: CommandName.DevicePresetPosition, value: preset } },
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
/** A camera under a HomeBase 3, or with `standalone` its own connection owner. */
function transport({
  options,
  model = 'T8170',
  type = 48,
  firmware = '3.8.9.4',
  parent = HB,
  connected = true,
  standalone = false,
} = {}) {
  const t = new DeviceTransport(options);
  const stationId = standalone ? 'CAM' : HB;
  const primary = fakeStation(stationId, connected);
  const extras = [];
  t.createExtraStation = async (id) => {
    const station = fakeStation(id);
    extras.push(station);
    return station;
  };
  t.stations.set(stationId, primary);
  if (connected) t.encryption.set(stationId, 'lan-derived');
  if (!standalone)
    t.raw.set(HB, {
      device_sn: HB,
      parent_sn: '',
      device_model: 'T8030',
      device_type: 18,
      main_sw_version: firmware,
    });
  const add = (id, channel, cameraModel = model, cameraType = type) => {
    t.raw.set(id, {
      device_sn: id,
      parent_sn: standalone ? '' : parent,
      device_model: cameraModel,
      device_type: cameraType,
    });
    t.cameras.set(id, {
      getModel: () => cameraModel,
      getSerial: () => id,
      getStationSerial: () => stationId,
      getChannel: () => channel,
      destroy() {},
      removeAllListeners() {},
    });
  };
  add('CAM', standalone ? 0 : 2);
  if (standalone) t.standalone.add('CAM');
  // A second camera on the same HomeBase that has no pan and tilt.
  else add('OTHER', 3, 'T8160', 30);
  t.bind(primary);
  const results = primary.listenerCount('command result');
  return {
    t,
    primary,
    stationId,
    extras,
    /** The step removed its listeners and released the station lock. */
    released() {
      assert.equal(primary.listenerCount('command result'), results);
      assert.equal(primary.listenerCount('close'), 1);
      assert.equal(primary.listenerCount('connection error'), 1);
      assert.equal(t.commands.size, 0);
    },
  };
}

test('a step connects the primary session, sends once and reports the accepted direction', async () => {
  const f = transport({ connected: false });
  try {
    assert.deepEqual(f.t.cameraCapabilities('CAM').panTilt, {
      available: true,
      status: 'experimental',
      reason: null,
    });
    const stepping = f.t.panTiltStep('CAM', 'right');
    // The lock is held from before the connection until the result.
    assert.equal(f.t.commands.has(HB), true);
    const result = await stepping;
    assert.deepEqual(Object.keys(result).sort(), ['direction', 'elapsedMs']);
    assert.equal(result.direction, 'right');
    assert.ok(Number.isInteger(result.elapsedMs) && result.elapsedMs >= 0);
    assert.deepEqual(f.primary.steps, [2]);
    assert.equal(f.primary.closes, 0);
    assert.equal(f.t.state(HB).connected, true);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('a T8425 or T8410 under a HomeBase 3 and a standalone T8410 step on their own owner', async () => {
  for (const [name, options] of [
    ['T8425', { model: 'T8425', type: 47 }],
    ['T8410 under a HomeBase 3', { model: 'T8410', type: 31 }],
    ['standalone T8410', { model: 'T8410', type: 31, standalone: true }],
  ]) {
    const f = transport({ ...options, connected: false });
    try {
      assert.deepEqual(
        f.t.cameraCapabilities('CAM').panTilt,
        { available: true, status: 'experimental', reason: null },
        name,
      );
      const stepping = f.t.panTiltStep('CAM', 'down');
      // The lock is held on the camera's own connection owner.
      assert.equal(f.t.commands.has(f.stationId), true, name);
      assert.equal((await stepping).direction, 'down', name);
      assert.equal((await f.t.panTiltStep('CAM', 'left')).direction, 'left', name);
      assert.deepEqual(f.primary.steps, [4, 1], name);
      assert.equal(f.primary.closes, 0, name);
      assert.equal(f.t.state(f.stationId).connected, true, name);
      f.released();
    } finally {
      await f.t.close();
    }
  }
});

test('a standalone T8410 step joins its own live view and is refused while the camera is busy', async () => {
  const f = transport({ model: 'T8410', type: 31, standalone: true });
  try {
    const busy = async () => {
      await assert.rejects(f.t.panTiltStep('CAM', 'left'), { code: 'station_busy' });
      assert.deepEqual(f.primary.steps, []);
    };
    f.t.commands.add('CAM');
    await busy();
    f.t.commands.delete('CAM');
    f.t.starting.set('CAM', 0);
    await busy();
    f.t.starting.delete('CAM');
    const opening = f.t.startLive('CAM');
    await turn();
    const live = await opening;
    assert.equal(f.t.lives.get('CAM').handle, live);
    assert.equal((await f.t.panTiltStep('CAM', 'up')).direction, 'up');
    assert.deepEqual(f.primary.steps, [3]);
    assert.equal(f.t.lives.get('CAM').handle, live);
    assert.equal(f.extras.length, 0);
    assert.equal(f.primary.closes, 0);
    f.released();
    const stopping = live.stop();
    f.primary.ack(0);
    assert.deepEqual(await stopping, { confirmed: true, reason: 'device' });
  } finally {
    await f.t.close();
  }
});

test('only the four step directions are sent', async () => {
  const f = transport();
  try {
    for (const direction of ['LEFT', 'rotate360', 0, 1, '__proto__', 'toString', null, undefined])
      await assert.rejects(f.t.panTiltStep('CAM', direction), {
        code: 'invalid_pan_tilt_direction',
      });
    assert.deepEqual(f.primary.steps, []);
    f.released();
    for (const direction of ['left', 'right', 'up', 'down'])
      await f.t.panTiltStep('CAM', direction);
    assert.deepEqual(f.primary.steps, [1, 2, 3, 4]);
  } finally {
    await f.t.close();
  }
});

test("a step is refused while a command, another camera's primary live, a start or a recording holds the HomeBase", async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const busy = async () => {
      await assert.rejects(f.t.panTiltStep('CAM', 'left'), { code: 'station_busy' });
      assert.deepEqual(f.primary.steps, []);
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
    // The camera's own stream that the session reported stopped holds it, also without a stop request.
    f.t.lives.set(HB, { channel: 2, handle: { deviceId: 'CAM' }, stopped: true });
    await busy();
    f.t.lives.delete(HB);
    // Another camera's live view on the primary session holds it.
    const opening = f.t.startLive('OTHER');
    await turn();
    const live = await opening;
    await busy();
    const stopping = live.stop();
    f.primary.ack(3);
    await stopping;
    await f.t.panTiltStep('CAM', 'left');
    assert.deepEqual(f.primary.steps, [1]);
    assert.equal(f.primary.closes, 0);
    f.released();
  } finally {
    await f.t.close();
  }
});

test("steps and a preset move join the camera's own running live view on the primary session", async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const opening = f.t.startLive('CAM');
    await turn();
    const live = await opening;
    assert.equal(f.t.lives.get(HB).handle, live);
    assert.equal(f.extras.length, 0);
    for (const direction of ['left', 'up', 'right', 'down'])
      assert.equal((await f.t.panTiltStep('CAM', direction)).direction, direction);
    assert.equal((await f.t.moveToPreset('CAM', 0)).preset, 0);
    assert.deepEqual(f.primary.steps, [1, 3, 2, 4]);
    assert.deepEqual(f.primary.moves, [0]);
    assert.equal(f.primary.closes, 0);
    f.released();
    // The stream itself is untouched and still the camera's own.
    assert.equal(f.t.lives.get(HB).handle, live);
    // While a step waits for its result, a second command is refused, not queued.
    f.primary.answer = undefined;
    const waiting = settled(f.t.panTiltStep('CAM', 'left'));
    await turn();
    await assert.rejects(f.t.panTiltStep('CAM', 'right'), { code: 'station_busy' });
    await assert.rejects(f.t.moveToPreset('CAM', 1), { code: 'station_busy' });
    // A stop during the step is not refused. The step still waits for its own result.
    const stopping = live.stop();
    f.primary.ack(2);
    assert.deepEqual(await stopping, { confirmed: true, reason: 'device' });
    f.primary.emit('command result', f.primary, {
      command_type: ROTATE,
      channel: 2,
      return_code: 0,
      customData: { command: { name: CommandName.DevicePanAndTilt, value: 1 } },
    });
    assert.equal((await waiting).value.direction, 'left');
    assert.equal(f.primary.closes, 0);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('a stopping own stream holds the session until its stop is confirmed', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const opening = f.t.startLive('CAM');
    await turn();
    const live = await opening;
    // The real session reports livestream stop only once STOP went out, which can wait
    // behind an unacknowledged message. Until then the stop alone holds the session.
    const stop = f.primary.stopLivestream;
    f.primary.stopLivestream = () => {};
    const stopping = live.stop();
    assert.equal(f.t.lives.get(HB).stopped, false);
    assert.ok(f.t.lives.get(HB).stop);
    await assert.rejects(f.t.panTiltStep('CAM', 'left'), { code: 'station_busy' });
    await assert.rejects(f.t.moveToPreset('CAM', 0), { code: 'station_busy' });
    stop(f.t.cameras.get('CAM'));
    assert.equal(f.t.lives.get(HB).stopped, true);
    await assert.rejects(f.t.panTiltStep('CAM', 'left'), { code: 'station_busy' });
    f.primary.ack(2);
    await stopping;
    await f.t.panTiltStep('CAM', 'left');
    assert.deepEqual(f.primary.steps, [1]);
    assert.deepEqual(f.primary.moves, []);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('an unconfirmed step during the own stream closes the session and ends that stream', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const opening = f.t.startLive('CAM');
    await turn();
    const live = await opening;
    f.primary.answer = undefined;
    const controller = new AbortController();
    const stepping = settled(f.t.panTiltStep('CAM', 'down', controller.signal));
    await turn();
    controller.abort();
    assert.deepEqual(await stepping, { code: 'pan_tilt_step_unconfirmed', remoteCode: undefined });
    assert.equal(f.primary.closes, 1);
    assert.deepEqual(await live.ended, { confirmed: false, reason: 'connection_lost' });
    assert.equal(f.t.lives.size, 0);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('a live stream on an extra session leaves the primary session free for a step', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 2 } });
  try {
    const live = await f.t.startLive('CAM');
    assert.equal(f.t.lives.size, 0);
    assert.equal((await f.t.panTiltStep('CAM', 'up')).direction, 'up');
    assert.deepEqual(f.primary.steps, [3]);
    assert.deepEqual(f.extras[0].steps, []);
    const stopping = live.stop();
    f.extras[0].ack(2);
    await stopping;
  } finally {
    await f.t.close();
  }
});

test('a step without any result closes the session, a HomeBase or session answer does not', async () => {
  const outcomes = [
    // Answered by the HomeBase or the session: the session already dropped the step.
    [-1, 'pan_tilt_step_rejected', -1, 0],
    [-133, 'pan_tilt_step_unconfirmed', -133, 0],
    [-134, 'pan_tilt_step_unconfirmed', -134, 0],
  ];
  for (const [answer, code, remoteCode, closes] of outcomes) {
    const f = transport();
    try {
      f.primary.answer = answer;
      assert.deepEqual(await settled(f.t.panTiltStep('CAM', 'left')), { code, remoteCode });
      assert.equal(f.primary.closes, closes, String(answer));
      assert.deepEqual(f.primary.steps, [1]);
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
      const stepping = settled(f.t.panTiltStep('CAM', 'left', controller.signal));
      await turn();
      assert.deepEqual(f.primary.steps, [1]);
      end(f, controller);
      assert.deepEqual(
        await stepping,
        { code: 'pan_tilt_step_unconfirmed', remoteCode: undefined },
        name,
      );
      assert.equal(f.primary.closes, 1, name);
      f.released();
    } finally {
      await f.t.close();
    }
  }
});

test('refusals before the send leave the session open, a failed own connection is closed once', async () => {
  const aborted = new AbortController();
  aborted.abort();
  let f = transport();
  try {
    await assert.rejects(f.t.panTiltStep('CAM', 'left', aborted.signal), { code: 'cancelled' });
    f.primary.panAndTilt = () => {
      throw new Error('synthetic refusal');
    };
    await assert.rejects(f.t.panTiltStep('CAM', 'left'), { code: 'pan_tilt_step_failed' });
    assert.equal(f.primary.closes, 0);
    f.released();
  } finally {
    await f.t.close();
  }
  f = transport({ connected: false });
  try {
    // connect() closes its own cancelled attempt. The step adds no second close.
    await assert.rejects(f.t.panTiltStep('CAM', 'left', aborted.signal), { code: 'cancelled' });
    assert.equal(f.primary.closes, 1);
    assert.deepEqual(f.primary.steps, []);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('other models, owners and routes are refused before any connection', async () => {
  const refusals = [
    { model: 'T8171-Z', type: 88 },
    { model: 'T8173', type: 89 },
    { model: 'T8426', type: 47 },
    { model: 'T8170', type: 88 },
    { firmware: '2.0.9.6' },
    { parent: 'T8030_OTHER' },
    { model: 'T8425', type: 47, firmware: '2.0.9.6' },
    { model: 'T8425', type: 47, parent: 'T8030_OTHER' },
    // ha-eufy-cam#488: the T8410 under an unadmitted HomeBase or another owner, and other
    // Indoor cameras under a HomeBase 3.
    { model: 'T8410', type: 31, firmware: '2.0.9.6' },
    { model: 'T8410', type: 31, parent: 'T8030_OTHER' },
    { model: 'T8410C', type: 31, firmware: '2.0.9.6' },
    { model: 'T8400', type: 30 },
    // HomeBase 3 profiles and other indoor cameras on the standalone route.
    { model: 'T8170', type: 48, standalone: true },
    { model: 'T8425', type: 47, standalone: true },
    { model: 'T8410C', type: 35, standalone: true },
    { model: 'T8416', type: 104, standalone: true },
    { model: 'T8400', type: 30, standalone: true },
  ];
  for (const options of refusals) {
    const f = transport({ ...options, connected: false });
    try {
      await assert.rejects(f.t.panTiltStep('CAM', 'left'), {
        code: 'operation_outside_hardware_scope',
      });
      assert.deepEqual(f.t.cameraCapabilities('CAM').panTilt, {
        available: false,
        status: 'unsupported',
        reason: 'operation_outside_hardware_scope',
      });
      assert.deepEqual(f.primary.steps, []);
      assert.equal(f.primary.closes, 0);
      assert.equal(f.t.state(f.stationId).connected, false);
      f.released();
    } finally {
      await f.t.close();
    }
  }
  // An otherwise eligible standalone camera still needs the opt-in.
  for (const { model, type, standalone } of panTiltProfiles) {
    if (!standalone) continue;
    const off = transport({ model, type, standalone, connected: false });
    try {
      off.t.standalone.clear();
      await assert.rejects(off.t.panTiltStep('CAM', 'left'), {
        code: 'operation_outside_hardware_scope',
      });
      assert.deepEqual(off.primary.steps, []);
    } finally {
      await off.t.close();
    }
  }
  const f = transport();
  try {
    // A camera outside the scope is refused before its direction is read.
    await assert.rejects(f.t.panTiltStep('OTHER', 'rotate360'), {
      code: 'operation_outside_hardware_scope',
    });
    f.t.standalone.add('CAM');
    await assert.rejects(f.t.panTiltStep('CAM', 'left'), {
      code: 'operation_outside_hardware_scope',
    });
    assert.equal(f.t.cameraCapabilities('CAM').panTilt.reason, 'operation_outside_hardware_scope');
    f.t.standalone.clear();
    await assert.rejects(f.t.panTiltStep('MISSING', 'left'), { code: 'unknown_camera' });
    f.t.failures.set('CAM', 'device_initialization_failed');
    await assert.rejects(f.t.panTiltStep('CAM', 'left'), { code: 'device_initialization_failed' });
    f.t.failures.clear();
    f.t.failures.set(HB, 'invalid_connection_credentials');
    await assert.rejects(f.t.panTiltStep('CAM', 'left'), {
      code: 'invalid_connection_credentials',
    });
    assert.equal(f.t.cameraCapabilities('CAM').panTilt.reason, 'invalid_connection_credentials');
    f.t.failures.clear();
    assert.deepEqual(f.primary.steps, []);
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
  main_sw_version: '3.8.9.4',
  p2p_did: 'SYNTHETIC-000002-ABCDE',
  p2p_license: 'SYNTHETIC',
  member: { admin_user_id: 'synthetic-admin' },
  params: [{ param_type: 1176, param_value: '192.168.1.41' }],
};
const s340 = {
  category: 'eufy_security',
  device_sn: 'T8170_FIXTURE',
  parent_sn: 'T8030_OWNER',
  device_model: 'T8170',
  device_type: 48,
  device_channel: 2,
  device_name: 'Synthetic SoloCam S340',
  main_sw_version: '1.2.3',
  params: [],
};

test('T8170 sends the vendored outdoor pan and tilt envelope on its own channel', async () => {
  const t = new DeviceTransport();
  try {
    await t.load(new Map([[s340.device_sn, s340]]));
    const camera = t.cameras.get(s340.device_sn);
    assert.equal(camera.constructor, SoloCamera);
    assert.equal(camera.isOutdoorPanAndTiltCamera(), true);
    assert.ok(camera.hasCommand(CommandName.DevicePanAndTilt));
    const sent = [];
    const station = Object.create(Station.prototype);
    station.rawStation = {
      station_sn: 'T8030_OWNER',
      device_type: 18,
      main_sw_version: '3.8.9.4',
      member: { admin_user_id: 'fixture' },
    };
    station.p2pSession = {
      sendCommandWithStringPayload: (command, customData) => sent.push({ command, customData }),
    };
    for (const [direction, wire] of Object.entries(WIRE)) {
      const stepping = stepPanTilt(station, camera, direction, new AbortController().signal);
      assert.deepEqual(sent.at(-1), {
        command: {
          commandType: CommandType.CMD_DOORBELL_SET_PAYLOAD,
          value: `{"commandType":${ROTATE},"data":{"cmd_type":1,"rotate_type":${wire},"zoom":1}}`,
          channel: 2,
        },
        customData: { command: { name: CommandName.DevicePanAndTilt, value: wire } },
      });
      station.emit('command result', station, {
        command_type: ROTATE,
        channel: 2,
        return_code: 0,
        customData: sent.at(-1).customData,
      });
      assert.ok(Number.isInteger(await stepping));
    }
    assert.equal(sent.length, 4);
  } finally {
    await t.close();
  }
});

const t8425 = {
  ...s340,
  device_sn: 'T8425_FIXTURE',
  device_model: 'T8425',
  device_type: 47,
  device_channel: 4,
  device_name: 'Synthetic Floodlight Cam E340',
};
// ha-eufy-cam#488: the same camera under a HomeBase 3.
const homeBaseT8410 = {
  ...s340,
  device_sn: 'T8410_HOMEBASE',
  device_model: 'T8410',
  device_type: 31,
  device_channel: 5,
  device_name: 'Synthetic Indoor Cam Pan & Tilt',
  main_sw_version: '2.3.2.4',
};
const t8410 = {
  category: 'eufy_security',
  device_sn: 'T8410_FIXTURE',
  parent_sn: '',
  device_model: 'T8410',
  device_type: 31,
  device_channel: 0,
  device_name: 'Synthetic Indoor Cam Pan & Tilt',
  main_sw_version: '2.3.2.4',
  p2p_did: 'SYNTHETIC-000003-ABCDE',
  p2p_license: 'SYNTHETIC',
  member: { admin_user_id: 'synthetic-admin' },
  params: [{ param_type: 1176, param_value: '192.168.1.42' }],
};

test('T8425 sends the T8170 envelope and a T8410 the indoor one without zoom', async () => {
  const inventory = discover([homeBase, t8425, homeBaseT8410, t8410], {
    experimentalStandalone: true,
  });
  assert.deepEqual(inventory.result.issues, []);
  const t = new DeviceTransport();
  try {
    await t.load(inventory.raw, inventory);
    for (const [row, family, zoom] of [
      // The vendored station gives the T8425 the outdoor branch of the T8170.
      [t8425, FloodlightCamera, ',"zoom":1'],
      // Type 31 takes the vendored default branch, under a HomeBase 3 and standalone.
      [homeBaseT8410, IndoorCamera, ''],
      [t8410, IndoorCamera, ''],
    ]) {
      const camera = t.cameras.get(row.device_sn);
      assert.equal(camera.constructor, family, row.device_model);
      assert.ok(camera.hasCommand(CommandName.DevicePanAndTilt), row.device_model);
      assert.equal(camera.isFloodLightT8425(), row === t8425);
      assert.equal(camera.isOutdoorPanAndTiltCamera(), false);
      assert.equal(camera.isIndoorPanAndTiltCameraS350(), false);
      assert.equal(t.cameraCapabilities(row.device_sn).panTilt.available, true, row.device_model);
      const sent = [];
      const station = Object.create(Station.prototype);
      station.rawStation = {
        station_sn: camera.getStationSerial(),
        device_type: row.parent_sn ? 18 : row.device_type,
        member: { admin_user_id: 'fixture' },
      };
      station.p2pSession = {
        sendCommandWithStringPayload: (command, customData) => sent.push({ command, customData }),
      };
      for (const [direction, wire] of Object.entries(WIRE)) {
        const stepping = stepPanTilt(station, camera, direction, new AbortController().signal);
        assert.deepEqual(sent.at(-1), {
          command: {
            commandType: CommandType.CMD_DOORBELL_SET_PAYLOAD,
            value: `{"commandType":${ROTATE},"data":{"cmd_type":1,"rotate_type":${wire}${zoom}}}`,
            channel: row.device_channel,
          },
          customData: { command: { name: CommandName.DevicePanAndTilt, value: wire } },
        });
        station.emit('command result', station, {
          command_type: ROTATE,
          channel: row.device_channel,
          return_code: 0,
          customData: sent.at(-1).customData,
        });
        assert.ok(Number.isInteger(await stepping));
      }
      assert.equal(sent.length, 4);
    }
  } finally {
    await t.close();
  }
});

/**
 * A loaded transport with a real vendor Station and P2P session for the
 * connection owner, as in preset.test.mjs. The session builds and queues the
 * real frame. Only its socket writes are captured.
 */
async function sessionRig({
  rows = [homeBase, s340],
  owner = 'T8030_OWNER',
  experimentalStandalone = false,
} = {}) {
  const t = new DeviceTransport();
  const inventory = discover(rows, { experimentalStandalone });
  assert.deepEqual(inventory.result.issues, []);
  await t.load(inventory.raw, inventory);
  const station = t.stations.get(owner);
  assert.ok(station instanceof Station);
  const session = station.p2pSession;
  const frames = [],
    payloads = [];
  session.sendMessage = async (_name, _address, _type, data) => {
    frames.push(data);
  };
  session.socket.send = (message, _port, _host, callback) => {
    callback?.(null, message.length);
  };
  session.connected = true;
  session.connectAddress = { host: '192.0.2.1', port: 32108 };
  t.encryption.set(owner, 'lan-derived');
  const send = session.sendCommandWithStringPayload.bind(session);
  session.sendCommandWithStringPayload = (command, customData) => {
    payloads.push(structuredClone({ command, customData }));
    send(command, customData);
  };
  let closes = 0;
  const close = station.close.bind(station);
  station.close = async () => {
    closes++;
    return close();
  };
  return {
    t,
    session,
    frames,
    payloads,
    closes: () => closes,
    /** The HomeBase's ACK for the step's current sequence, through the session's own parser. */
    ack() {
      const states = [...session.messageStates.values()].filter(
        (state) => state.commandType === CommandType.CMD_DOORBELL_SET_PAYLOAD,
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
    async done() {
      session.connected = false;
      await t.close();
    },
  };
}

test('the nested 6030 result from the real session reaches the step', async () => {
  const r = await sessionRig();
  try {
    const stepping = settled(r.t.panTiltStep(s340.device_sn, 'up'));
    await turn();
    assert.equal(r.payloads.length, 1);
    assert.deepEqual(r.payloads[0].customData, {
      command: { name: CommandName.DevicePanAndTilt, value: 3 },
    });
    assert.equal(r.frames.length, 1);
    assert.ok(
      r.frames[0].includes(
        Buffer.from('{"commandType":6030,"data":{"cmd_type":1,"rotate_type":3,"zoom":1}}'),
      ),
    );
    const state = r.ack();
    assert.equal(state.acknowledged, true);
    assert.equal(state.nestedCommandType, ROTATE);
    assert.equal(state.channel, 2);
    r.result(state, 0);
    const { value } = await stepping;
    assert.equal(value.direction, 'up');
    assert.equal(r.closes(), 0);
    assert.equal(r.session.messageStates.size, 0);
  } finally {
    await r.done();
  }
});

for (const { model, type, zoom, standalone } of panTiltProfiles) {
  for (const self of standalone ? [false, true] : [false]) {
    test(`${model}/${type} via ${self ? 'standalone' : 'HomeBase 3'} sends one step on its own channel`, async () => {
      const row = {
        ...(self ? t8410 : s340),
        device_channel: self ? 0 : (type % 5) + 1,
        device_sn: `${model}_FIXTURE`,
        device_model: model,
        device_type: type,
        device_name: 'Synthetic pan and tilt camera',
        ...(model === 'T8410C' && { main_sw_version: '3.3.4.4' }),
      };
      const r = await sessionRig(
        self
          ? { rows: [row], owner: row.device_sn, experimentalStandalone: true }
          : { rows: [homeBase, row] },
      );
      try {
        assert.equal(r.t.standalone.has(row.device_sn), self);
        assert.deepEqual(r.t.cameraCapabilities(row.device_sn).panTilt, {
          available: true,
          status: 'experimental',
          reason: null,
        });
        const stepping = settled(r.t.panTiltStep(row.device_sn, 'right'));
        await turn();
        assert.equal(r.payloads.length, 1);
        assert.equal(r.frames.length, 1);
        assert.ok(
          r.frames[0].includes(
            Buffer.from(
              `{"commandType":6030,"data":{"cmd_type":1,"rotate_type":2${zoom ? ',"zoom":1' : ''}}}`,
            ),
          ),
        );
        const state = r.ack();
        assert.equal(state.nestedCommandType, ROTATE);
        assert.equal(state.channel, row.device_channel);
        r.result(state, 0);
        const { value } = await stepping;
        assert.equal(value.direction, 'right');
        assert.equal(r.closes(), 0);
        assert.equal(r.session.messageStates.size, 0);
      } finally {
        await r.done();
      }
    });
  }
}

test('a HomeBase refusal from the real session keeps its code and leaves the session open', async () => {
  const r = await sessionRig();
  try {
    const stepping = settled(r.t.panTiltStep(s340.device_sn, 'left'));
    await turn();
    const state = r.ack();
    r.result(state, -1);
    assert.deepEqual(await stepping, { code: 'pan_tilt_step_rejected', remoteCode: -1 });
    assert.equal(r.closes(), 0);
    assert.equal(r.payloads.length, 1);
  } finally {
    await r.done();
  }
});

test('EufyMegaClient exposes the pan and tilt capability and step without opening a connection', async () => {
  const fixture = cloudFixture({ inventory: [homeBase, s340] });
  const client = new EufyMegaClient(fixture.options);
  try {
    await client.connect();
    await client.listDevices();
    assert.deepEqual((await client.getCameraCapabilities(s340.device_sn)).panTilt, {
      available: true,
      status: 'experimental',
      reason: null,
    });
    await assert.rejects(client.panTiltStep(s340.device_sn, 'rotate360'), {
      code: 'invalid_pan_tilt_direction',
    });
    await assert.rejects(client.panTiltStep('T8030_OWNER', 'left'), { code: 'unknown_camera' });
    // The wrapper forwards the signal: an aborted one ends the step before any connection.
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(client.panTiltStep(s340.device_sn, 'left', aborted.signal), {
      code: 'cancelled',
    });
    assert.equal(client.transport.state('T8030_OWNER').connected, false);
  } finally {
    await client.close();
  }
});
