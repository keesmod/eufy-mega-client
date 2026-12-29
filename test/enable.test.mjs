import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { setImmediate as turn } from 'node:timers/promises';
import { EufyMegaClient } from '../dist/index.js';
import {
  switchEnabled,
  enabledValue,
  enableForm,
  enableParameters,
  enableResults,
  privacyMinimumFirmware,
} from '../dist/enable.js';
import { hasCameraEnable } from '../dist/camera-media.js';
import { DeviceTransport } from '../dist/device-transport.js';
import { discover } from '../dist/discovery.js';
import {
  Station,
  Camera,
  FloodlightCamera,
  BatteryDoorbellCamera,
  IndoorCamera,
  PropertyName,
} from '../dist/vendor/http/index.js';
import { CommandType, P2PDataType } from '../dist/vendor/p2p/types.js';
import { cloudFixture } from './fixtures/mega-cloud.mjs';

// ha-eufy-cam#396: the camera switch. A HomeBase 3 on firmware 3.8.9.4 accepted
// CMD_DEVS_SWITCH for a T8160 off and on on 2026-12-06 and then reported
// parameter 1035 as 1 and 0 in its device information. Fake stations establish
// the client's ownership rules only. All rows, DIDs and addresses are synthetic.
// ha-eufy-cam#488: a T8400 or T8410 under a HomeBase 3 gets the vendored wrapped
// privacy command. No hardware has answered it through this client.
const SWITCH = CommandType.CMD_DEVS_SWITCH;
const PRIVACY = CommandType.CMD_INDOOR_ENABLE_PRIVACY_MODE_S350;
const settled = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ code: error.code, remoteCode: error.remoteCode }),
  );
const pending = async (promise) => {
  await turn();
  return Promise.race([promise, turn().then(() => 'pending')]);
};

test('the enabled parameters are the switch type under a HomeBase 3 and open-device standalone', () => {
  assert.deepEqual({ ...enableParameters }, { h3: 1035, 'h3-privacy': 6250, standalone: 2001 });
  assert.equal(Object.isFrozen(enableParameters), true);
  // ha-eufy-cam#488: the session reports the nested type of the wrapped privacy command.
  assert.deepEqual({ ...enableResults }, { h3: 1035, 'h3-privacy': 6250, standalone: 1035 });
  assert.equal(Object.isFrozen(enableResults), true);
});

test('an Indoor camera under a HomeBase 3 takes the privacy form from firmware 2.3.1.0', () => {
  assert.equal(privacyMinimumFirmware, '2.3.1.0');
  const row = (model, type, main_sw_version) => ({
    device_sn: 'CAMERA',
    device_model: model,
    device_type: type,
    main_sw_version,
  });
  for (const [model, type] of [
    ['T8400', 30],
    ['T8410', 31],
  ]) {
    for (const firmware of ['2.3.1.0', '2.3.1.6', '2.3.2.4', '2.4.0.0', '3.0.0.1', '10.0.0.0'])
      assert.equal(enableForm('h3', row(model, type, firmware)), 'h3-privacy', firmware);
    // Below the vendored branch, or firmware the client does not read, is never sent.
    for (const firmware of ['2.3.0.9', '2.2.9.9', '1.9.9.9', '2.3.1', 'v2.3.2.4', '', 'unknown'])
      assert.equal(enableForm('h3', row(model, type, firmware)), undefined, firmware);
    assert.equal(enableForm('h3', row(model, type, undefined)), undefined);
    assert.equal(enableForm('h3', row(model, type, 2.3)), undefined);
    // The standalone route never depends on the firmware.
    assert.equal(enableForm('standalone', row(model, type, '1.0.0.0')), 'standalone');
  }
  // Types outside the vendored Indoor branch keep CMD_DEVS_SWITCH under a HomeBase 3.
  for (const [model, type] of [
    ['T8114-Z', 9],
    ['T8160', 19],
    ['T8213', 91],
    ['T8214', 94],
    ['T8425', 47],
  ])
    assert.equal(enableForm('h3', row(model, type, '1.0.0.0')), 'h3', model);
  // The vendored send picks its branch by type, not by the client's family. An Indoor
  // family model whose type is not a vendored Indoor camera type keeps CMD_DEVS_SWITCH,
  // and an Indoor camera type takes the privacy form whatever model the row names.
  for (const [model, type] of [
    ['T817L', 10031],
    ['T8404', 314],
  ])
    assert.equal(enableForm('h3', row(model, type, '2.3.2.4')), 'h3', model);
  for (const model of ['T8171', 'UNKNOWN'])
    assert.equal(enableForm('h3', row(model, 30, '2.3.2.4')), 'h3-privacy', model);
});

test('types for which the vendored switch has another envelope have no form', () => {
  // The Indoor Cam Mini has its own envelope. S350-type and outdoor pan/tilt cameras get
  // the wrapped command on every route, also standalone. Under a HomeBase 3 it matches
  // the privacy form, but the client admits the switch for none of them yet.
  for (const [model, type] of [
    ['T8414', 100],
    ['T8416', 104],
    ['T8W11C', 10008],
    ['T8170', 48],
    ['T8172', 89],
  ])
    for (const route of ['h3', 'standalone'])
      for (const firmware of ['1.0.0.0', '2.3.2.4', '10.0.0.0'])
        assert.equal(
          enableForm(route, {
            device_sn: 'CAMERA',
            device_model: model,
            device_type: type,
            main_sw_version: firmware,
          }),
          undefined,
          `${model} ${route} ${firmware}`,
        );
});

test('an enabled parameter reads strictly, inverted under a HomeBase 3', () => {
  for (const [value, read] of [
    ['0', true],
    ['1', false],
    [' 0 ', true],
    ['true', null],
    ['false', null],
    ['2', null],
    ['', null],
    [0, null],
    [1, null],
    [true, null],
    [null, null],
    [undefined, null],
  ])
    for (const form of ['h3', 'h3-privacy'])
      assert.equal(enabledValue(form, value), read, `${form} ${String(value)}`);
  // Only the vendored form. No hardware has shown a number in parameter 2001.
  for (const [value, read] of [
    ['true', true],
    [' FALSE ', false],
    ['1', null],
    ['0', null],
    ['2', null],
    ['', null],
    [1, null],
    [true, null],
    [undefined, null],
  ])
    assert.equal(enabledValue('standalone', value), read, `standalone ${String(value)}`);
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
    enableDevice(camera, enabled) {
      sends.push({ channel: camera.getChannel(), enabled });
      if (fail) throw new Error('synthetic refusal');
    },
  });
  const camera = { getChannel: () => 2 };
  const result = (code, { enabled = true, ...overrides } = {}) =>
    station.emit('command result', station, {
      command_type: SWITCH,
      channel: 2,
      return_code: code,
      customData: { property: { name: PropertyName.DeviceEnabled, value: enabled } },
      ...overrides,
    });
  return { station, camera, sends, result };
}
function released(f, s) {
  for (const event of ['command result', 'close', 'connection error'])
    assert.equal(f.station.listenerCount(event), 0, event);
  assert.equal(s.listeners(), 0);
}

test('a camera switch command resolves on its own result and sends once', async () => {
  for (const enabled of [true, false]) {
    const f = owner(),
      s = tracked();
    const switching = settled(switchEnabled(f.station, f.camera, enabled, 'h3', s.signal));
    assert.deepEqual(f.sends, [{ channel: 2, enabled }]);
    // Results for another command, channel, value or property never settle it.
    f.result(-1, { command_type: CommandType.CMD_SET_FLOODLIGHT_MANUAL_SWITCH, enabled });
    f.result(-1, { channel: 3, enabled });
    f.result(-1, { enabled: !enabled });
    f.result(-1, { enabled: enabled ? 1 : 0 });
    f.result(-1, {
      customData: { property: { name: PropertyName.DeviceLight, value: enabled } },
    });
    f.result(-1, { customData: undefined });
    assert.equal(await pending(switching), 'pending');
    f.result(0, { enabled });
    assert.ok(Number.isInteger((await switching).value));
    assert.equal(f.sends.length, 1);
    released(f, s);
  }
});

test('a refused camera switch keeps the code, and every end without a result is unconfirmed', async () => {
  for (const [code, expected] of [
    [-1, 'enable_switch_rejected'],
    [1, 'enable_switch_rejected'],
    [-133, 'enable_switch_unconfirmed'],
    [-134, 'enable_switch_unconfirmed'],
  ]) {
    const f = owner(),
      s = tracked();
    const switching = settled(switchEnabled(f.station, f.camera, false, 'h3', s.signal));
    f.result(code, { enabled: false });
    assert.deepEqual(await switching, { code: expected, remoteCode: code });
    released(f, s);
  }
  const ends = {
    timeout: () => {},
    close: (f) => f.station.emit('close', f.station),
    'connection error': (f) => f.station.emit('connection error', f.station, new Error('lost')),
    abort: (_f, s) => s.controller.abort(),
  };
  for (const [name, end] of Object.entries(ends)) {
    const f = owner(),
      s = tracked();
    const switching = settled(switchEnabled(f.station, f.camera, false, 'h3', s.signal, 20));
    end(f, s);
    assert.deepEqual(
      await switching,
      { code: 'enable_switch_unconfirmed', remoteCode: undefined },
      name,
    );
    assert.equal(f.sends.length, 1, name);
    released(f, s);
  }
  let f = owner(),
    s = tracked();
  s.controller.abort();
  await assert.rejects(switchEnabled(f.station, f.camera, true, 'h3', s.signal), {
    code: 'cancelled',
  });
  assert.equal(f.sends.length, 0);
  f = owner({ fail: true });
  s = tracked();
  assert.deepEqual(await settled(switchEnabled(f.station, f.camera, true, 'h3', s.signal)), {
    code: 'enable_switch_failed',
    remoteCode: undefined,
  });
  released(f, s);
});

test('the privacy form settles only on the nested privacy result, the others on 1035', async () => {
  for (const [form, own, other] of [
    ['h3-privacy', PRIVACY, SWITCH],
    ['h3', SWITCH, PRIVACY],
    ['standalone', SWITCH, PRIVACY],
  ]) {
    const f = owner(),
      s = tracked();
    const switching = settled(switchEnabled(f.station, f.camera, true, form, s.signal));
    f.result(-1, { command_type: other });
    f.result(-1, { command_type: CommandType.CMD_SET_PAYLOAD });
    assert.equal(await pending(switching), 'pending', form);
    f.result(-1, { command_type: own });
    assert.deepEqual(await switching, { code: 'enable_switch_rejected', remoteCode: -1 }, form);
    assert.equal(f.sends.length, 1, form);
    released(f, s);
  }
});

test('HomeBase 3 admission needs an exact camera switch profile under an admitted HomeBase 3', () => {
  const homeBase = (extra = {}) => ({
    device_sn: 'T8030_OWNER',
    device_model: 'T8030',
    device_type: 18,
    main_sw_version: '3.8.9.4',
    ...extra,
  });
  const cam = (model, type, extra = {}) => ({
    device_sn: 'CAMERA',
    parent_sn: 'T8030_OWNER',
    device_model: model,
    device_type: type,
    ...extra,
  });
  for (const [model, type] of [
    ['T8114-Z', 9],
    ['T8160', 19],
    ['T8213', 91],
    ['T8214', 94],
    ['T8425', 47],
    // ha-eufy-cam#488: the transport checks their camera firmware.
    ['T8400', 30],
    ['T8410', 31],
  ]) {
    assert.equal(hasCameraEnable(cam(model, type), homeBase()), true, model);
    assert.equal(
      hasCameraEnable(cam(model, type), homeBase({ main_sw_version: '2.0.9.6' })),
      false,
    );
    assert.equal(
      hasCameraEnable(cam(model, type, { parent_sn: 'T8030_OTHER' }), homeBase()),
      false,
    );
    assert.equal(hasCameraEnable(cam(model, type), undefined), false);
  }
  for (const [model, type] of [
    ['T8114', 9],
    ['T8160-C', 19],
    ['T8160', 9],
    ['T8210', 7],
    ['T8213', 94],
    ['T8426', 87],
    ['T8170', 48],
    ['T8410C', 31],
    ['T8400', 31],
  ])
    assert.equal(hasCameraEnable(cam(model, type), homeBase()), false, model);
  assert.equal(hasCameraEnable(undefined, homeBase()), false);
});

// Transport ownership with fake primary sessions, as in light.test.mjs.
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
    enables: [],
    stops: 0,
    // The result for a camera switch command, or undefined for no answer.
    answer: 0,
    // The type of that result, the nested type for the wrapped privacy command.
    resultType: SWITCH,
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
    enableDevice(camera, enabled) {
      station.enables.push(enabled);
      if (station.answer === undefined) return;
      const code = station.answer;
      queueMicrotask(() =>
        station.emit('command result', station, {
          command_type: station.resultType,
          channel: camera.getChannel(),
          return_code: code,
          customData: { property: { name: PropertyName.DeviceEnabled, value: enabled } },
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
/** A camera with a raw parameter store, like the vendored camera's. */
function fakeCamera(id, model, stationId, channel, params = {}) {
  const raw = { ...params };
  return {
    getModel: () => model,
    getSerial: () => id,
    getStationSerial: () => stationId,
    getChannel: () => channel,
    getRawProperty: (type) => raw[type],
    updateRawProperty: (type, value) => {
      raw[type] = value;
    },
    destroy() {},
    removeAllListeners() {},
  };
}
/**
 * A camera under a HomeBase 3, or with `standalone` its own connection owner.
 * `cameraFirmware` is the camera's own firmware, `firmware` the HomeBase's.
 */
function transport({
  options,
  model = 'T8160',
  type = 19,
  firmware = '3.8.9.4',
  cameraFirmware,
  parent = HB,
  connected = true,
  standalone = false,
  params = {},
} = {}) {
  const t = new DeviceTransport(options);
  const stationId = standalone ? 'CAM' : HB;
  const primary = fakeStation(stationId, connected);
  // The vendored send wraps the privacy command for an Indoor camera under a HomeBase.
  if (!standalone && ['T8400', 'T8410'].includes(model)) primary.resultType = PRIVACY;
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
  // `params` is the camera's cloud inventory row. The vendored camera holds the same values.
  t.raw.set('CAM', {
    device_sn: 'CAM',
    parent_sn: standalone ? '' : parent,
    device_model: model,
    device_type: type,
    ...(cameraFirmware !== undefined && { main_sw_version: cameraFirmware }),
    params: Object.entries(params).map(([type, value]) => ({
      param_type: Number(type),
      param_value: value,
    })),
  });
  if (standalone) t.standalone.add('CAM');
  t.cameras.set('CAM', fakeCamera('CAM', model, stationId, standalone ? 0 : 2, params));
  t.bind(primary);
  const results = primary.listenerCount('command result');
  return {
    t,
    primary,
    stationId,
    extras,
    released() {
      assert.equal(primary.listenerCount('command result'), results);
      assert.equal(primary.listenerCount('close'), 1);
      assert.equal(primary.listenerCount('connection error'), 1);
      assert.equal(t.commands.size, 0);
    },
  };
}
const standaloneIndoor = (model = 'T8400', type = 30, extra = {}) =>
  transport({ model, type, standalone: true, ...extra });
// ha-eufy-cam#488: an Indoor camera under a HomeBase 3, on firmware a public report gave a T8410.
const homeBaseIndoor = (model = 'T8400', type = 30, extra = {}) =>
  transport({ model, type, cameraFirmware: '2.3.2.4', ...extra });

test('a camera switch connects the owner, sends once and reports the accepted state', async () => {
  const cases = [
    ['T8114-Z', 9],
    ['T8160', 19],
    ['T8214', 94],
    ['T8425', 47],
  ].map(([model, type]) => [model, () => transport({ model, type, connected: false })]);
  cases.push(['standalone T8400', () => standaloneIndoor('T8400', 30, { connected: false })]);
  cases.push(['standalone T8410', () => standaloneIndoor('T8410', 31, { connected: false })]);
  cases.push(['T8400 under a HomeBase 3', () => homeBaseIndoor('T8400', 30, { connected: false })]);
  cases.push(['T8410 under a HomeBase 3', () => homeBaseIndoor('T8410', 31, { connected: false })]);
  for (const [name, make] of cases) {
    const f = make();
    try {
      assert.deepEqual(
        f.t.cameraCapabilities('CAM').enable,
        { available: true, status: 'experimental', reason: null },
        name,
      );
      assert.equal(f.t.device('CAM').enabled, null, name);
      const switching = f.t.setEnabled('CAM', false);
      // The lock is held from before the connection until the result.
      assert.equal(f.t.commands.has(f.stationId), true, name);
      const result = await switching;
      assert.deepEqual(Object.keys(result).sort(), ['elapsedMs', 'enabled'], name);
      assert.equal(result.enabled, false, name);
      assert.ok(Number.isInteger(result.elapsedMs) && result.elapsedMs >= 0, name);
      assert.equal(f.t.device('CAM').enabled, false, name);
      assert.equal((await f.t.setEnabled('CAM', true)).enabled, true, name);
      assert.equal(f.t.device('CAM').enabled, true, name);
      assert.deepEqual(f.primary.enables, [false, true], name);
      assert.equal(f.primary.closes, 0, name);
      assert.equal(f.t.state(f.stationId).connected, true, name);
      f.released();
    } finally {
      await f.t.close();
    }
  }
});

test('a camera switch is refused while a command, a primary live, a start or a recording holds the owner', async () => {
  for (const make of [() => transport(), () => standaloneIndoor(), () => homeBaseIndoor()]) {
    const f = make();
    try {
      const busy = async () => {
        await assert.rejects(f.t.setEnabled('CAM', false), { code: 'station_busy' });
        assert.deepEqual(f.primary.enables, []);
      };
      f.t.commands.add(f.stationId);
      await busy();
      f.t.commands.delete(f.stationId);
      f.t.starting.set(f.stationId, 2);
      await busy();
      f.t.starting.delete(f.stationId);
      f.t.recordings.operations.add(f.stationId);
      await busy();
      f.t.recordings.operations.delete(f.stationId);
      const channel = f.t.cameras.get('CAM').getChannel();
      const live = await f.t.startLive('CAM');
      await busy();
      const stopping = live.stop();
      f.primary.ack(channel);
      await stopping;
      await f.t.setEnabled('CAM', false);
      assert.deepEqual(f.primary.enables, [false]);
    } finally {
      await f.t.close();
    }
  }
});

test('a camera switch in flight refuses a second one, a light command and a recovery', async () => {
  const f = transport({ model: 'T8425', type: 47 });
  try {
    f.primary.answer = undefined;
    const first = settled(f.t.setEnabled('CAM', false));
    await turn();
    await assert.rejects(f.t.setEnabled('CAM', true), { code: 'station_busy' });
    f.primary.switchLight = () => assert.fail('no light command while the switch waits');
    await assert.rejects(f.t.setLight('CAM', true), { code: 'station_busy' });
    await assert.rejects(f.t.ensureLiveStopped('CAM'), { code: 'station_busy' });
    assert.deepEqual(f.primary.enables, [false]);
    f.primary.emit('command result', f.primary, {
      command_type: SWITCH,
      channel: 2,
      return_code: 0,
      customData: { property: { name: PropertyName.DeviceEnabled, value: false } },
    });
    assert.equal((await first).value.enabled, false);
    f.primary.answer = 0;
    await f.t.setEnabled('CAM', true);
    assert.deepEqual(f.primary.enables, [false, true]);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('a live stream on an extra session leaves the primary session free for a camera switch', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 2 } });
  try {
    const live = await f.t.startLive('CAM');
    assert.equal((await f.t.setEnabled('CAM', false)).enabled, false);
    assert.deepEqual(f.primary.enables, [false]);
    assert.deepEqual(f.extras[0].enables, []);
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
    for (const enabled of [1, 0, 'true', 'off', null, undefined, Number.NaN, {}, [true]])
      await assert.rejects(f.t.setEnabled('CAM', enabled), { code: 'invalid_enable_value' });
    assert.deepEqual(f.primary.enables, []);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('a camera switch without any result closes the session and makes the state unknown', async () => {
  for (const [answer, code, remoteCode, closes] of [
    [-1, 'enable_switch_rejected', -1, 0],
    [-133, 'enable_switch_unconfirmed', -133, 0],
    [-134, 'enable_switch_unconfirmed', -134, 0],
  ]) {
    const f = transport();
    try {
      await f.t.setEnabled('CAM', true);
      f.primary.answer = answer;
      assert.deepEqual(await settled(f.t.setEnabled('CAM', false)), { code, remoteCode });
      assert.equal(f.primary.closes, closes, String(answer));
      // A rejection leaves the state, a session answer without a result makes it unknown.
      assert.equal(f.t.device('CAM').enabled, answer === -1 ? true : null, String(answer));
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
    for (const make of [() => transport(), () => standaloneIndoor()]) {
      const f = make(),
        controller = new AbortController();
      try {
        f.primary.answer = undefined;
        const switching = settled(f.t.setEnabled('CAM', false, controller.signal));
        await turn();
        assert.deepEqual(f.primary.enables, [false]);
        end(f, controller);
        assert.deepEqual(
          await switching,
          { code: 'enable_switch_unconfirmed', remoteCode: undefined },
          name,
        );
        assert.equal(f.primary.closes, 1, name);
        assert.equal(f.t.device('CAM').enabled, null, name);
        f.released();
      } finally {
        await f.t.close();
      }
    }
  }
});

test("a camera switch's own 40-second bound closes the session", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = transport();
  try {
    f.primary.answer = undefined;
    const switching = settled(f.t.setEnabled('CAM', false));
    await turn();
    t.mock.timers.tick(39_999);
    assert.equal(await pending(switching), 'pending');
    t.mock.timers.tick(1);
    assert.deepEqual(await switching, {
      code: 'enable_switch_unconfirmed',
      remoteCode: undefined,
    });
    assert.equal(f.primary.closes, 1);
    f.released();
  } finally {
    t.mock.timers.reset();
    await f.t.close();
  }
});

test('refusals before the send leave the session open and the state unchanged', async () => {
  const aborted = new AbortController();
  aborted.abort();
  const f = transport({ params: { [SWITCH]: '0' } });
  try {
    await assert.rejects(f.t.setEnabled('CAM', false, aborted.signal), { code: 'cancelled' });
    f.primary.enableDevice = () => {
      throw new Error('synthetic refusal');
    };
    await assert.rejects(f.t.setEnabled('CAM', false), { code: 'enable_switch_failed' });
    assert.equal(f.primary.closes, 0);
    assert.equal(f.t.device('CAM').enabled, true);
    f.released();
  } finally {
    await f.t.close();
  }
});

test('other models, owners and routes are refused before any connection', async () => {
  const refusals = [
    { model: 'T8114', type: 9 },
    { model: 'T8160-C', type: 19 },
    { model: 'T8213', type: 91 },
    { model: 'T8426', type: 87 },
    { model: 'T8160', type: 9 },
    { firmware: '2.0.9.6' },
    { firmware: 'unknown' },
    { parent: 'T8030_OTHER' },
    // ha-eufy-cam#488: an Indoor camera under a HomeBase 3 below the wrapped privacy branch,
    // where the vendored send would use CMD_DEVS_SWITCH with the standalone values, or with
    // firmware the client does not read.
    { model: 'T8400', type: 30 },
    { model: 'T8410', type: 31 },
    { model: 'T8400', type: 30, cameraFirmware: '2.3.0.9' },
    { model: 'T8410', type: 31, cameraFirmware: '2.2.0.5' },
    { model: 'T8410', type: 31, cameraFirmware: 'unknown' },
    // And under an unadmitted HomeBase or another owner.
    { model: 'T8400', type: 30, cameraFirmware: '2.3.2.4', firmware: '2.0.9.6' },
    { model: 'T8410', type: 31, cameraFirmware: '2.3.2.4', parent: 'T8030_OTHER' },
    { model: 'T8410C', type: 31, cameraFirmware: '2.3.2.4' },
    // A HomeBase 3 profile on the standalone route.
    { model: 'T8425', type: 47, standalone: true },
    // A standalone indoor camera without the switch.
    { model: 'T8410C', type: 31, standalone: true },
  ];
  for (const options of refusals) {
    const f = transport({ ...options, connected: false });
    try {
      await assert.rejects(f.t.setEnabled('CAM', false), {
        code: 'operation_outside_hardware_scope',
      });
      assert.deepEqual(f.t.cameraCapabilities('CAM').enable, {
        available: false,
        status: 'unsupported',
        reason: 'operation_outside_hardware_scope',
      });
      assert.deepEqual(f.primary.enables, []);
      assert.equal(f.primary.closes, 0);
      assert.equal(f.t.state(f.stationId).connected, false);
      f.released();
    } finally {
      await f.t.close();
    }
  }
  const f = transport();
  try {
    await assert.rejects(f.t.setEnabled('MISSING', false), { code: 'unknown_camera' });
    await assert.rejects(f.t.setEnabled(HB, false), { code: 'unknown_camera' });
    f.t.failures.set('CAM', 'device_initialization_failed');
    await assert.rejects(f.t.setEnabled('CAM', false), { code: 'device_initialization_failed' });
    f.t.failures.clear();
    f.t.failures.set(HB, 'invalid_connection_credentials');
    await assert.rejects(f.t.setEnabled('CAM', false), {
      code: 'invalid_connection_credentials',
    });
    assert.equal(f.t.cameraCapabilities('CAM').enable.reason, 'invalid_connection_credentials');
    f.t.failures.clear();
    assert.deepEqual(f.primary.enables, []);
  } finally {
    await f.t.close();
  }
});

test('the enabled state follows the cloud parameter, then reports and accepted commands', async () => {
  const f = transport({ params: { [SWITCH]: '1' } });
  try {
    const emitted = [];
    f.t.on('device', (device) => emitted.push(device.enabled));
    // Before any report or command, the camera's own cloud parameter tells.
    assert.equal(f.t.device('CAM').enabled, false);
    await f.t.setEnabled('CAM', true);
    assert.equal(f.t.device('CAM').enabled, true);
    // Device information reports the parameter for every camera, also without a change.
    const report = (value, source = 'p2p') =>
      f.primary.emit('raw device property changed', 'CAM', { [SWITCH]: { value, source } });
    report('1');
    assert.equal(f.t.device('CAM').enabled, false);
    report('1');
    // Another source or another key changes nothing.
    report('0', 'http');
    f.primary.emit('raw device property changed', 'CAM', { 2001: { value: '1', source: 'p2p' } });
    assert.equal(f.t.device('CAM').enabled, false);
    // Another camera's report and a report through another owner leave this one.
    f.primary.emit('raw device property changed', 'OTHER', {
      [SWITCH]: { value: '0', source: 'p2p' },
    });
    const stranger = fakeStation('T8030_STRANGER');
    f.t.bind(stranger);
    stranger.emit('raw device property changed', 'CAM', {
      [SWITCH]: { value: '0', source: 'p2p' },
    });
    assert.equal(f.t.device('CAM').enabled, false);
    // A value that reads as neither on nor off makes the state unknown.
    report('x');
    assert.equal(f.t.device('CAM').enabled, null);
    report('0');
    assert.deepEqual(emitted, [true, false, null, true]);
    // Reading a state never sends anything.
    assert.deepEqual(f.primary.enables, [true]);
  } finally {
    await f.t.close();
  }
  // The standalone route reads its open-device parameter.
  const s = standaloneIndoor('T8410', 31, { params: { 2001: 'true' } });
  try {
    assert.equal(s.t.device('CAM').enabled, true);
    // A number stays unknown on this route, so the camera's state is unknown.
    s.primary.emit('raw device property changed', 'CAM', { 2001: { value: '0', source: 'p2p' } });
    assert.equal(s.t.device('CAM').enabled, null);
    s.primary.emit('raw device property changed', 'CAM', {
      2001: { value: 'false', source: 'p2p' },
    });
    assert.equal(s.t.device('CAM').enabled, false);
    s.primary.emit('raw device property changed', 'CAM', {
      [SWITCH]: { value: '1', source: 'p2p' },
    });
    assert.equal(s.t.device('CAM').enabled, false);
  } finally {
    await s.t.close();
  }
  // ha-eufy-cam#488: an Indoor camera under a HomeBase 3 reads the wrapped privacy parameter,
  // inverted like 1035. The vendored source says 1035 goes stale for cameras on that command.
  const h = homeBaseIndoor('T8410', 31, {
    params: { [PRIVACY]: '0', [SWITCH]: '1', 2001: 'false' },
  });
  try {
    assert.equal(h.t.device('CAM').enabled, true);
    const report = (key, value) =>
      h.primary.emit('raw device property changed', 'CAM', { [key]: { value, source: 'p2p' } });
    report(SWITCH, '1');
    report(2001, 'false');
    assert.equal(h.t.device('CAM').enabled, true);
    report(PRIVACY, '1');
    assert.equal(h.t.device('CAM').enabled, false);
    await h.t.setEnabled('CAM', true);
    assert.equal(h.t.device('CAM').enabled, true);
    report(PRIVACY, 'true');
    assert.equal(h.t.device('CAM').enabled, null);
    report(PRIVACY, '0');
    assert.equal(h.t.device('CAM').enabled, true);
    assert.deepEqual(h.primary.enables, [true]);
  } finally {
    await h.t.close();
  }
});

test('a T8213 transport row needs a local report even when discovery supplied the same value', async () => {
  const f = transport({ model: 'T8213', type: 91, params: { [SWITCH]: '0' } });
  try {
    assert.equal(f.t.device('CAM').enabled, null);
    f.primary.emit('raw device property changed', 'CAM', {
      [SWITCH]: { value: '0', source: 'p2p' },
    });
    assert.equal(f.t.device('CAM').enabled, true);
  } finally {
    await f.t.close();
  }
});

test('only a camera switch profile carries the field, null off its route', async () => {
  for (const [options, expected] of [
    [{ model: 'T8210', type: 7, params: { [SWITCH]: '0' } }, undefined],
    [{ model: 'T8114', type: 9, params: { [SWITCH]: '0' } }, undefined],
    // Under an unadmitted HomeBase firmware the state still reads.
    [{ firmware: '2.0.9.6', params: { [SWITCH]: '0' } }, true],
    // ha-eufy-cam#488: an Indoor camera under a HomeBase 3 without the privacy form.
    [{ model: 'T8400', type: 30, params: { 2001: '1', [SWITCH]: '0', [PRIVACY]: '0' } }, null],
    [
      {
        model: 'T8400',
        type: 30,
        cameraFirmware: '2.3.0.9',
        params: { 2001: '1', [SWITCH]: '0', [PRIVACY]: '0' },
      },
      null,
    ],
    [{ model: 'T8425', type: 47, standalone: true, params: { [SWITCH]: '0' } }, null],
  ]) {
    const f = transport(options);
    try {
      const device = f.t.device('CAM');
      if (expected === undefined) assert.equal('enabled' in device, false, options.model);
      else assert.equal(device.enabled, expected, JSON.stringify(options));
      f.primary.emit('raw device property changed', 'CAM', {
        [SWITCH]: { value: '1', source: 'p2p' },
        [PRIVACY]: { value: '1', source: 'p2p' },
        2001: { value: '0', source: 'p2p' },
      });
      // A report changes nothing off the camera's route.
      if (expected === null) assert.equal(f.t.device('CAM').enabled, null);
      if (f.stationId === HB) assert.equal('enabled' in f.t.device(HB), false);
    } finally {
      await f.t.close();
    }
  }
});

test('a reply on a channel that two cameras share sets neither', async () => {
  const f = transport({ params: { [SWITCH]: '0' } });
  try {
    f.t.raw.set('CAM2', {
      device_sn: 'CAM2',
      parent_sn: HB,
      device_model: 'T8425',
      device_type: 47,
      params: [{ param_type: SWITCH, param_value: '0' }],
    });
    f.t.cameras.set('CAM2', fakeCamera('CAM2', 'T8425', HB, 2, { [SWITCH]: '0' }));
    const emitted = [];
    f.t.on('device', (device) => emitted.push(device.id));
    // The vendored Station names the first camera on that channel.
    for (const id of ['CAM', 'CAM2'])
      f.primary.emit('raw device property changed', id, {
        [SWITCH]: { value: '1', source: 'p2p' },
      });
    assert.equal(f.t.device('CAM').enabled, true);
    assert.equal(f.t.device('CAM2').enabled, true);
    assert.deepEqual(emitted, []);
    // Another channel of the same owner tells again.
    f.t.cameras.set('CAM2', fakeCamera('CAM2', 'T8425', HB, 3, { [SWITCH]: '0' }));
    f.primary.emit('raw device property changed', 'CAM', {
      [SWITCH]: { value: '1', source: 'p2p' },
    });
    assert.equal(f.t.device('CAM').enabled, false);
  } finally {
    await f.t.close();
  }
});

// The real vendored camera and Station, with a captured P2P send.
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
const h3Camera = (model, type, channel, params = []) => ({
  category: 'eufy_security',
  device_sn: `${model}_FIXTURE`,
  parent_sn: 'T8030_OWNER',
  device_model: model,
  device_type: type,
  device_channel: channel,
  device_name: `Synthetic ${model}`,
  main_sw_version: '1.2.3',
  params,
});
const standaloneCamera = (model, type, params = []) => ({
  category: 'eufy_security',
  device_sn: `${model}_FIXTURE`,
  parent_sn: '',
  device_model: model,
  device_type: type,
  device_channel: 0,
  device_name: `Synthetic ${model}`,
  main_sw_version: '2.3.2.4',
  p2p_did: 'SYNTHETIC-000003-ABCDE',
  p2p_license: 'SYNTHETIC',
  member: { admin_user_id: 'synthetic-admin' },
  params: [{ param_type: 1176, param_value: '192.168.1.42' }, ...params],
});

test('each admitted model sends the vendored switch on its own channel and reads its own key', async () => {
  const rows = [
    [h3Camera('T8114-Z', 9, 1), Camera, 1035, [1, 0]],
    [h3Camera('T8160', 19, 2), Camera, 1035, [1, 0]],
    [h3Camera('T8214', 94, 3), BatteryDoorbellCamera, 1035, [1, 0]],
    [h3Camera('T8425', 47, 4), FloodlightCamera, 1035, [1, 0]],
    [standaloneCamera('T8400', 30), IndoorCamera, 2001, [0, 1]],
    [standaloneCamera('T8410', 31), IndoorCamera, 2001, [0, 1]],
  ];
  const inventory = discover([homeBase, ...rows.map(([row]) => row)], {
    experimentalStandalone: true,
  });
  assert.deepEqual(inventory.result.issues, []);
  const t = new DeviceTransport();
  try {
    await t.load(inventory.raw, inventory);
    for (const [row, family, key, [off, on]] of rows) {
      const camera = t.cameras.get(row.device_sn);
      assert.equal(camera.constructor, family, row.device_model);
      // The vendored property and this client read the same parameter.
      assert.equal(
        camera.getPropertyMetadata(PropertyName.DeviceEnabled).key,
        key,
        row.device_model,
      );
      assert.equal(enableParameters[row.parent_sn ? 'h3' : 'standalone'], key, row.device_model);
      assert.equal(t.cameraCapabilities(row.device_sn).enable.available, true, row.device_model);
      const sent = [];
      const station = Object.create(Station.prototype);
      station.rawStation = {
        station_sn: camera.getStationSerial(),
        device_type: row.parent_sn ? 18 : row.device_type,
        member: { admin_user_id: 'fixture' },
      };
      station.p2pSession = {
        sendCommandWithIntString: (command, customData) => sent.push({ command, customData }),
        sendCommandWithStringPayload: () => assert.fail('no wrapped envelope for this model'),
      };
      const form = row.parent_sn ? 'h3' : 'standalone';
      for (const enabled of [false, true]) {
        const signal = new AbortController().signal;
        const switching = switchEnabled(station, camera, enabled, form, signal);
        assert.deepEqual(sent.at(-1), {
          command: {
            commandType: SWITCH,
            value: enabled ? on : off,
            valueSub: row.device_channel,
            strValue: 'fixture',
            channel: row.device_channel,
          },
          customData: { property: { name: PropertyName.DeviceEnabled, value: enabled } },
        });
        station.emit('command result', station, {
          command_type: SWITCH,
          channel: row.device_channel,
          return_code: 0,
          customData: sent.at(-1).customData,
        });
        assert.ok(Number.isInteger(await switching));
      }
    }
  } finally {
    await t.close();
  }
});

test('a T8400 or T8410 under a HomeBase 3 sends the vendored wrapped privacy command', async () => {
  // Firmware 2.3.1.6 and 2.3.2.4: public reports of two standalone T8410 (ha-eufy-cam#152).
  const rows = [
    { ...h3Camera('T8400', 30, 1), main_sw_version: '2.3.2.4' },
    { ...h3Camera('T8410', 31, 2), main_sw_version: '2.3.1.6' },
  ];
  const inventory = discover([homeBase, ...rows]);
  assert.deepEqual(inventory.result.issues, []);
  const t = new DeviceTransport();
  try {
    await t.load(inventory.raw, inventory);
    for (const row of rows) {
      const camera = t.cameras.get(row.device_sn);
      assert.equal(camera.constructor, IndoorCamera, row.device_model);
      assert.equal(t.cameraCapabilities(row.device_sn).enable.available, true, row.device_model);
      // The vendored property reads 1035 here. The client reads the privacy parameter, where
      // the vendored source says a HomeBase 3 keeps the state of a camera on this command.
      assert.equal(camera.getPropertyMetadata(PropertyName.DeviceEnabled).key, SWITCH);
      assert.equal(enableParameters['h3-privacy'], PRIVACY);
      const sent = [];
      const station = Object.create(Station.prototype);
      station.rawStation = {
        station_sn: camera.getStationSerial(),
        device_type: 18,
        member: { admin_user_id: 'fixture' },
      };
      station.p2pSession = {
        sendCommandWithIntString: () => assert.fail('no CMD_DEVS_SWITCH for this camera'),
        sendCommandWithStringPayload: (command, customData) => sent.push({ command, customData }),
      };
      for (const enabled of [false, true]) {
        const signal = new AbortController().signal;
        const switching = switchEnabled(station, camera, enabled, 'h3-privacy', signal);
        const { command, customData } = sent.at(-1);
        assert.deepEqual(
          { ...command, value: JSON.parse(command.value) },
          {
            commandType: CommandType.CMD_SET_PAYLOAD,
            value: {
              account_id: 'fixture',
              cmd: PRIVACY,
              mChannel: row.device_channel,
              mValue3: 0,
              // Inverted like 1035 under a HomeBase 3: 0 is on, 1 is off.
              payload: { switch: enabled ? 0 : 1 },
            },
            channel: row.device_channel,
          },
          row.device_model,
        );
        assert.deepEqual(customData, {
          property: { name: PropertyName.DeviceEnabled, value: enabled },
        });
        station.emit('command result', station, {
          command_type: PRIVACY,
          channel: row.device_channel,
          return_code: 0,
          customData,
        });
        assert.ok(Number.isInteger(await switching));
      }
      assert.equal(sent.length, 2);
    }
  } finally {
    await t.close();
  }
});

test('discovery rows carry the cloud value on the profile route only', () => {
  const rows = [
    h3Camera('T8160', 19, 1, [{ param_type: SWITCH, param_value: '1' }]),
    h3Camera('T8425', 47, 2, [{ param_type: SWITCH, param_value: '0' }]),
    h3Camera('T8214', 94, 3, [{ param_type: SWITCH, param_value: 'x' }]),
    h3Camera('T8114-Z', 9, 4, []),
    h3Camera('T8213', 91, 5, [{ param_type: SWITCH, param_value: '0' }]),
    h3Camera('T8210', 7, 9, [{ param_type: SWITCH, param_value: '0' }]),
    // ha-eufy-cam#488: an Indoor camera under a HomeBase 3 reads the privacy parameter from
    // firmware 2.3.1.0, and has no value below it.
    { ...h3Camera('T8400', 30, 6, [{ param_type: 2001, param_value: '1' }]) },
    {
      ...h3Camera('T8410', 31, 7, [
        { param_type: PRIVACY, param_value: '1' },
        { param_type: SWITCH, param_value: '0' },
      ]),
      device_sn: 'T8410_HOMEBASE',
      main_sw_version: '2.3.1.6',
    },
    {
      ...h3Camera('T8400', 30, 8, [{ param_type: PRIVACY, param_value: '0' }]),
      device_sn: 'T8400_HOMEBASE',
      main_sw_version: '2.3.2.4',
    },
    standaloneCamera('T8410', 31, [{ param_type: 2001, param_value: 'false' }]),
    {
      ...standaloneCamera('T8400', 30, [{ param_type: 2001, param_value: '1' }]),
      device_sn: 'T8400_STANDALONE',
    },
  ];
  const expected = {
    T8160_FIXTURE: false,
    T8425_FIXTURE: true,
    T8214_FIXTURE: null,
    'T8114-Z_FIXTURE': null,
    T8213_FIXTURE: true,
    T8210_FIXTURE: undefined,
    T8400_FIXTURE: null,
    T8410_HOMEBASE: false,
    T8400_HOMEBASE: true,
    // A number stays unknown on the standalone route.
    T8400_STANDALONE: null,
    T8030_OWNER: undefined,
  };
  for (const experimentalStandalone of [false, true]) {
    const inventory = discover([homeBase, ...rows], { experimentalStandalone });
    // Without the opt-in a standalone camera is not on its route, as in the device transport.
    expected.T8410_FIXTURE = experimentalStandalone ? false : null;
    for (const device of inventory.result.devices) {
      if (expected[device.id] === undefined) assert.equal('enabled' in device, false, device.id);
      else assert.equal(device.enabled, expected[device.id], device.id);
    }
  }
});

/**
 * A loaded transport with a real vendor Station and P2P session for the
 * HomeBase, as in light.test.mjs. The session builds and queues the real
 * frame. Only its socket writes are captured.
 */
async function sessionRig(params = [], camera = h3Camera('T8160', 19, 2, params)) {
  const t = new DeviceTransport();
  const inventory = discover([homeBase, camera]);
  await t.load(inventory.raw, inventory);
  const station = t.stations.get('T8030_OWNER');
  assert.ok(station instanceof Station);
  const session = station.p2pSession;
  const frames = [],
    sends = [];
  session.sendMessage = async (_name, _address, _type, data) => {
    frames.push(data);
  };
  session.socket.send = (message, _port, _host, callback) => callback?.(null, message.length);
  session.connected = true;
  session.connectAddress = { host: '192.0.2.1', port: 32108 };
  t.encryption.set('T8030_OWNER', 'lan-derived');
  for (const method of ['sendCommandWithIntString', 'sendCommandWithStringPayload']) {
    const send = session[method].bind(session);
    session[method] = (command, customData) => {
      sends.push(structuredClone({ command, customData }));
      send(command, customData);
    };
  }
  let closes = 0;
  const close = station.close.bind(station);
  station.close = async () => {
    closes++;
    return close();
  };
  let sequence = 9000;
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
    id: camera.device_sn,
    station,
    session,
    frames,
    sends,
    closes: () => closes,
    /** The HomeBase's ACK and DATA result for the switch through the session's own parser. */
    answer(code) {
      const states = [...session.messageStates.values()].filter((state) =>
        [SWITCH, CommandType.CMD_SET_PAYLOAD].includes(state.commandType),
      );
      assert.equal(states.length, 1);
      const [state] = states;
      const ack = Buffer.alloc(10);
      ack[0] = 0xf1;
      ack[1] = 0xd1;
      ack.writeUInt16BE(6, 2);
      ack[4] = 0xd1;
      ack[5] = P2PDataType.DATA;
      ack.writeUInt16BE(1, 6);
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
        channel: 0,
        data,
      });
    },
    /** A device information reply (CMD_CAMERA_INFO) with these parameters. */
    cameraInfo: (params) =>
      control(CommandType.CMD_CAMERA_INFO, Buffer.from(`${JSON.stringify({ params })}\0`)),
    async done() {
      session.connected = false;
      await t.close();
    },
  };
}

test('the real session carries the switch and its result, and device information sets the state', async () => {
  const r = await sessionRig([{ param_type: SWITCH, param_value: '0' }]);
  try {
    // The cloud parameter until the HomeBase reports.
    assert.equal(r.t.device(r.id).enabled, true);
    const emitted = [];
    r.t.on('device', (device) => emitted.push(device.enabled));
    const switching = settled(r.t.setEnabled(r.id, false));
    await turn();
    assert.deepEqual(r.sends, [
      {
        command: {
          commandType: SWITCH,
          value: 1,
          valueSub: 2,
          strValue: 'synthetic-admin',
          channel: 2,
        },
        customData: { property: { name: PropertyName.DeviceEnabled, value: false } },
      },
    ]);
    assert.equal(r.frames.length, 1);
    // A device information reply on the way never settles the command.
    r.cameraInfo([{ dev_type: 2, param_type: SWITCH, param_value: '0' }]);
    assert.equal(await pending(switching), 'pending');
    assert.equal(r.t.device(r.id).enabled, true);
    r.answer(0);
    assert.equal((await switching).value.enabled, false);
    assert.equal(r.t.device(r.id).enabled, false);
    assert.equal(r.closes(), 0);
    assert.equal(r.session.messageStates.size, 0);
    // The next device information tells again, also a change made in the Eufy app.
    r.cameraInfo([{ dev_type: 2, param_type: SWITCH, param_value: '1' }]);
    assert.equal(r.t.device(r.id).enabled, false);
    const before = emitted.length;
    r.cameraInfo([{ dev_type: 2, param_type: SWITCH, param_value: '0' }]);
    assert.equal(r.t.device(r.id).enabled, true);
    // Every event of the change already carries the new state.
    assert.ok(emitted.length > before);
    assert.deepEqual(new Set(emitted.slice(before)), new Set([true]));
    assert.equal(r.sends.length, 1);
  } finally {
    await r.done();
  }
});

test('the real session carries the wrapped command, its nested result settles it', async () => {
  const camera = { ...h3Camera('T8410', 31, 2), main_sw_version: '2.3.2.4' };
  const r = await sessionRig([], camera);
  try {
    assert.equal(r.t.device(r.id).enabled, null);
    const switching = settled(r.t.setEnabled(r.id, false));
    await turn();
    assert.equal(r.sends.length, 1);
    const [{ command, customData }] = r.sends;
    assert.equal(command.commandType, CommandType.CMD_SET_PAYLOAD);
    assert.deepEqual(JSON.parse(command.value).payload, { switch: 1 });
    assert.deepEqual(customData, { property: { name: PropertyName.DeviceEnabled, value: false } });
    assert.equal(r.frames.length, 1);
    assert.deepEqual(
      [...r.session.messageStates.values()].map((state) => state.nestedCommandType),
      [PRIVACY],
    );
    // A device information reply on the way never settles the command.
    r.cameraInfo([{ dev_type: 2, param_type: PRIVACY, param_value: '0' }]);
    assert.equal(await pending(switching), 'pending');
    r.answer(0);
    assert.equal((await switching).value.enabled, false);
    assert.equal(r.t.device(r.id).enabled, false);
    assert.equal(r.closes(), 0);
    assert.equal(r.session.messageStates.size, 0);
    // The privacy parameter of the next device information tells, 1035 does not.
    r.cameraInfo([{ dev_type: 2, param_type: SWITCH, param_value: '0' }]);
    assert.equal(r.t.device(r.id).enabled, false);
    r.cameraInfo([{ dev_type: 2, param_type: PRIVACY, param_value: '0' }]);
    assert.equal(r.t.device(r.id).enabled, true);
    assert.equal(r.sends.length, 1);
  } finally {
    await r.done();
  }
});

test('a reload keeps the state of an unchanged camera and forgets a replaced one', async () => {
  const r = await sessionRig();
  try {
    assert.equal(r.t.device(r.id).enabled, null);
    r.cameraInfo([{ dev_type: 2, param_type: SWITCH, param_value: '1' }]);
    assert.equal(r.t.device(r.id).enabled, false);
    const same = discover([homeBase, h3Camera('T8160', 19, 2)]);
    await r.t.load(same.raw, same);
    assert.equal(r.t.device(r.id).enabled, false);
    // Another channel replaces the camera, so its state starts from its cloud parameter.
    const moved = discover([
      homeBase,
      h3Camera('T8160', 19, 3, [{ param_type: SWITCH, param_value: '0' }]),
    ]);
    await r.t.load(moved.raw, moved);
    assert.equal(r.t.device(r.id).enabled, true);
  } finally {
    await r.done();
  }
});

test('EufyMegaClient exposes the camera switch and its state without opening a connection', async () => {
  const camera = h3Camera('T8160', 19, 2, [{ param_type: SWITCH, param_value: '1' }]);
  const fixture = cloudFixture({ inventory: [homeBase, camera] });
  const client = new EufyMegaClient(fixture.options);
  try {
    await client.connect();
    const listed = await client.listDevices();
    assert.equal(listed.find((d) => d.id === camera.device_sn).enabled, false);
    assert.equal('enabled' in listed.find((d) => d.id === 'T8030_OWNER'), false);
    assert.deepEqual((await client.getCameraCapabilities(camera.device_sn)).enable, {
      available: true,
      status: 'experimental',
      reason: null,
    });
    assert.equal((await client.getDeviceState(camera.device_sn)).enabled, false);
    await assert.rejects(client.setEnabled(camera.device_sn, 0), { code: 'invalid_enable_value' });
    await assert.rejects(client.setEnabled('T8030_OWNER', true), { code: 'unknown_camera' });
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(client.setEnabled(camera.device_sn, true, aborted.signal), {
      code: 'cancelled',
    });
    assert.equal(client.transport.state('T8030_OWNER').connected, false);
    // Device information changes reach the client's device events.
    const rows = [];
    client.on('device', (device) => rows.push([device.id, device.enabled]));
    const station = client.transport.stations.get('T8030_OWNER');
    station.emit('raw device property changed', camera.device_sn, {
      [SWITCH]: { value: '0', source: 'p2p' },
    });
    assert.equal((await client.getDeviceState(camera.device_sn)).enabled, true);
    assert.deepEqual(rows.at(-1), [camera.device_sn, true]);
  } finally {
    await client.close();
  }
});

test('an owner with a camera on its switch route asks for device information every minute', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const counted = (f) => {
    let asks = 0;
    const ask = f.primary.getCameraInfo.bind(f.primary);
    f.primary.getCameraInfo = () => {
      asks++;
      ask();
    };
    return () => asks;
  };
  for (const make of [() => transport(), () => standaloneIndoor(), () => homeBaseIndoor()]) {
    const f = make();
    const asks = counted(f);
    try {
      t.mock.timers.tick(59_999);
      assert.equal(asks(), 0);
      t.mock.timers.tick(1);
      assert.equal(asks(), 1);
      // The reply sets the state, here a change made in the Eufy app.
      const key =
        f.stationId !== HB ? 2001 : f.t.raw.get('CAM').device_model === 'T8400' ? PRIVACY : SWITCH;
      f.primary.emit('raw device property changed', 'CAM', {
        [key]: { value: f.stationId === HB ? '1' : 'false', source: 'p2p' },
      });
      assert.equal(f.t.device('CAM').enabled, false);
      // A busy or disconnected session waits for the next round.
      const id = f.stationId;
      const holds = [
        [() => f.t.lives.set(id, {}), () => f.t.lives.delete(id)],
        [() => f.t.starting.set(id, 0), () => f.t.starting.delete(id)],
        [() => f.t.recordings.operations.add(id), () => f.t.recordings.operations.delete(id)],
        [() => f.t.commands.add(id), () => f.t.commands.delete(id)],
        [() => f.t.encryption.delete(id), () => f.t.encryption.set(id, 'lan-derived')],
      ];
      for (const [hold, release] of holds) {
        hold();
        t.mock.timers.tick(60_000);
        release();
        assert.equal(asks(), 1);
      }
      t.mock.timers.tick(60_000);
      assert.equal(asks(), 2);
      await f.primary.close();
      t.mock.timers.tick(60_000);
      assert.equal(asks(), 2);
    } finally {
      await f.t.close();
    }
    // A closed transport asks nothing.
    t.mock.timers.tick(60_000);
    assert.equal(asks(), 2);
  }
  // Other models, and a profile off its route, get no extra requests.
  for (const options of [
    { model: 'T8210', type: 7 },
    { model: 'T8400', type: 30 },
    { model: 'T8400', type: 30, cameraFirmware: '2.3.0.9' },
    { model: 'T8425', type: 47, standalone: true },
  ]) {
    const f = transport(options);
    const asks = counted(f);
    try {
      t.mock.timers.tick(120_000);
      assert.equal(asks(), 0, options.model);
    } finally {
      await f.t.close();
    }
  }
});

test('an owner with an accessory and a camera on its switch route gets one request a minute', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = transport();
  // The accessory round's own owners, as with an admitted keypad.
  f.t.accessories.hasStation = (id) => id === HB;
  let asks = 0;
  const ask = f.primary.getCameraInfo.bind(f.primary);
  f.primary.getCameraInfo = () => {
    asks++;
    ask();
  };
  try {
    t.mock.timers.tick(300_000);
    // Five minute rounds and no second request when the accessory round is due.
    assert.equal(asks, 5);
    // Without a camera on its route the accessory round asks again every five minutes.
    f.t.raw.get('CAM').device_model = 'T8210';
    f.t.raw.get('CAM').device_type = 7;
    t.mock.timers.tick(300_000);
    assert.equal(asks, 6);
  } finally {
    await f.t.close();
  }
});
