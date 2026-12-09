import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import { setImmediate as turn } from 'node:timers/promises';
import { EufyMegaClient } from '../dist/index.js';
import { openTalkback, closeTalkback, isAdtsFrame, resetTalkback } from '../dist/talkback.js';
import { hasCameraTalkback } from '../dist/camera-media.js';
import { DeviceTransport } from '../dist/device-transport.js';
import { discover } from '../dist/discovery.js';
import {
  Station,
  SoloCamera,
  BatteryDoorbellCamera,
  FloodlightCamera,
  IndoorCamera,
  Camera,
  CommandName,
} from '../dist/vendor/http/index.js';
import { CommandType, P2PDataType, P2PDataTypeHeader } from '../dist/vendor/p2p/types.js';
import { cloudFixture } from './fixtures/mega-cloud.mjs';

// ha-eufy-cam#434 and #431: talkback for the exact T8170, T8160, T8213, T8214, T8425 and T8W11C under a HomeBase 3,
// during the camera's own live stream. Fake stations establish the client's
// ownership rules only. Whether a HomeBase 3 plays the audio is not known from
// hardware. All rows, DIDs and addresses are synthetic.
const settled = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ code: error.code }),
  );
const pending = async (promise) => {
  await turn();
  return Promise.race([promise, turn().then(() => 'pending')]);
};
/** A valid ADTS frame of `length` bytes: AAC LC, 16 kHz, mono, one block, no CRC, unless overridden. */
function adts(length = 64, { profile = 1, rate = 8, channels = 1, blocks = 0 } = {}) {
  const frame = Buffer.alloc(length);
  frame[0] = 0xff;
  frame[1] = 0xf1;
  frame[2] = (profile << 6) | (rate << 2) | (channels >> 2);
  frame[3] = ((channels & 3) << 6) | ((length >> 11) & 0x03);
  frame[4] = (length >> 3) & 0xff;
  frame[5] = ((length & 0x07) << 5) | 0x1f;
  frame[6] = 0xfc | blocks;
  return frame;
}

test('only one whole AAC LC 16 kHz mono ADTS frame of at most 2048 bytes passes', () => {
  assert.equal(isAdtsFrame(adts(7)), true);
  assert.equal(isAdtsFrame(adts(200)), true);
  assert.equal(isAdtsFrame(adts(2048)), true);
  const crc = adts(64);
  crc[1] = 0xf0;
  assert.equal(isAdtsFrame(crc), true);
  const wrongLength = adts(64);
  wrongLength[4] = 0;
  const layer = adts(64);
  layer[1] = 0xf3;
  const sync = adts(64);
  sync[0] = 0xfe;
  for (const value of [
    adts(2049),
    Buffer.alloc(6),
    wrongLength,
    layer,
    sync,
    adts(64, { profile: 0 }),
    adts(64, { profile: 2 }),
    adts(64, { rate: 3 }),
    adts(64, { rate: 11 }),
    adts(64, { channels: 2 }),
    adts(64, { blocks: 1 }),
    Buffer.concat([adts(64), adts(64)]),
    new Uint8Array(adts(64)),
    'frame',
    null,
    undefined,
  ])
    assert.equal(isAdtsFrame(value), false);
});

const START = CommandName.DeviceStartTalkback,
  STOP = CommandName.DeviceStopTalkback;
function owner({ fail = false } = {}) {
  const sends = [];
  const station = Object.assign(new EventEmitter(), {
    startTalkback(camera) {
      sends.push(['start', camera.getChannel()]);
      if (fail) throw new Error('synthetic refusal');
    },
    stopTalkback(camera) {
      sends.push(['stop', camera.getChannel()]);
      if (fail) throw new Error('synthetic refusal');
    },
  });
  const camera = { getChannel: () => 2 };
  const result = (name, code, channel = 2) =>
    station.emit('command result', station, {
      command_type: 1700,
      channel,
      return_code: code,
      customData: { command: { name } },
    });
  return { station, camera, sends, result };
}
function released(f) {
  for (const event of ['talkback started', 'command result', 'close', 'connection error'])
    assert.equal(f.station.listenerCount(event), 0, event);
}

test('a start resolves with the stream of its own channel, a stop on its own zero result', async () => {
  const f = owner();
  const stream = new Writable({ write: (_c, _e, done) => done() });
  const starting = openTalkback(f.station, f.camera, new AbortController().signal);
  f.station.emit('talkback started', f.station, 3, new Writable());
  // The start's zero result alone does not settle it: the session reports its stream right after.
  f.result(START, 0);
  assert.equal(await pending(starting), 'pending');
  f.station.emit('talkback started', f.station, 2, stream);
  assert.equal(await starting, stream);
  released(f);
  const stopping = closeTalkback(f.station, f.camera, new AbortController().signal);
  f.result(STOP, 0, 3);
  f.result(START, 0);
  f.station.emit('talkback stopped', f.station, 2);
  assert.equal(await pending(stopping), 'pending');
  f.result(STOP, 0);
  assert.equal(await stopping, undefined);
  assert.deepEqual(f.sends, [
    ['start', 2],
    ['stop', 2],
  ]);
  released(f);
});

test('a dropped audio frame decides nothing, the command result does', async () => {
  for (const [open, name, prefix] of [
    [openTalkback, START, 'talkback_start'],
    [closeTalkback, STOP, 'talkback_stop'],
  ]) {
    for (const [code, outcome] of [
      [-1, 'rejected'],
      [-104, 'rejected'],
      [-133, 'unconfirmed'],
      [-134, 'unconfirmed'],
    ]) {
      const f = owner();
      const waiting = settled(open(f.station, f.camera, new AbortController().signal));
      // The session reports a dropped frame as a talkback error on the same channel.
      f.station.emit(
        'talkback error',
        f.station,
        2,
        new Error('Max send video data retries reached'),
      );
      assert.equal(await pending(waiting), 'pending');
      f.result(name, code);
      assert.deepEqual(await waiting, { code: `${prefix}_${outcome}` }, `${prefix} ${code}`);
      released(f);
    }
  }
});

test('a throw, a close, an abort or the bound end the wait with a fixed code', async () => {
  const cases = {
    close: (f) => f.station.emit('close', f.station),
    'connection error': (f) => f.station.emit('connection error', f.station, new Error('x')),
    abort: (_f, controller) => controller.abort(),
    timeout: () => {},
  };
  for (const [name, end] of Object.entries(cases)) {
    for (const [open, prefix] of [
      [openTalkback, 'talkback_start'],
      [closeTalkback, 'talkback_stop'],
    ]) {
      const f = owner(),
        controller = new AbortController();
      const waiting = settled(open(f.station, f.camera, controller.signal, 20));
      end(f, controller);
      assert.deepEqual(await waiting, { code: `${prefix}_unconfirmed` }, `${prefix} ${name}`);
      assert.equal(f.sends.length, 1);
      released(f);
    }
  }
  for (const [open, prefix] of [
    [openTalkback, 'talkback_start'],
    [closeTalkback, 'talkback_stop'],
  ]) {
    let f = owner({ fail: true });
    assert.deepEqual(await settled(open(f.station, f.camera, new AbortController().signal)), {
      code: `${prefix}_failed`,
    });
    released(f);
    f = owner();
    const aborted = new AbortController();
    aborted.abort();
    assert.deepEqual(await settled(open(f.station, f.camera, aborted.signal)), {
      code: 'cancelled',
    });
    assert.deepEqual(f.sends, []);
    released(f);
  }
});

test('a reset ends only an ongoing local talkback, and never throws', () => {
  const stops = [];
  let ongoing = true;
  const station = {
    isTalkbackOngoing: () => ongoing,
    p2pSession: { stopTalkback: (channel) => stops.push(channel) },
  };
  resetTalkback(station, { getChannel: () => 4 });
  ongoing = false;
  resetTalkback(station, { getChannel: () => 4 });
  assert.deepEqual(stops, [4]);
  resetTalkback(
    {
      isTalkbackOngoing: () => {
        throw new Error('closed');
      },
    },
    { getChannel: () => 4 },
  );
});

test('talkback admission needs an exact talkback model under an admitted HomeBase 3', () => {
  const homeBase = (extra = {}) => ({
    device_sn: 'T8030_OWNER',
    device_model: 'T8030',
    device_type: 18,
    main_sw_version: '3.8.9.4',
    ...extra,
  });
  const camera = (extra = {}) => ({
    device_sn: 'CAMERA',
    parent_sn: 'T8030_OWNER',
    device_model: 'T8170',
    device_type: 48,
    ...extra,
  });
  assert.equal(hasCameraTalkback(camera(), homeBase()), true);
  assert.equal(
    hasCameraTalkback(camera({ device_model: 'T8160', device_type: 19 }), homeBase()),
    true,
  );
  for (const [model, type] of [
    ['T8213', 91],
    ['T8214', 94],
    ['T8425', 47],
    ['T8W11C', 10010],
    ['T8W11C', 10008],
  ])
    assert.equal(
      hasCameraTalkback(camera({ device_model: model, device_type: type }), homeBase()),
      true,
      `${model}/${type}`,
    );
  for (const [row, parent] of [
    [camera({ device_model: 'T8160-C', device_type: 19 }), homeBase()],
    [camera({ device_model: 'T8161', device_type: 23 }), homeBase()],
    [camera({ device_model: 'T8213R', device_type: 91 }), homeBase()],
    [camera({ device_model: 'T8213', device_type: 94 }), homeBase()],
    [camera({ device_model: 'T8214R', device_type: 94 }), homeBase()],
    [camera({ device_model: 'T8214', device_type: 96 }), homeBase()],
    [camera({ device_model: 'T8215', device_type: 97 }), homeBase()],
    [camera({ device_model: 'T8426', device_type: 87 }), homeBase()],
    [camera({ device_model: 'T8425', device_type: 87 }), homeBase()],
    [camera({ device_model: 'T8W11C', device_type: 10009 }), homeBase()],
    [camera({ device_model: 'T8W11C', device_type: 10010, parent_sn: '' }), homeBase()],
    [camera({ device_type: 19 }), homeBase()],
    [camera(), homeBase({ main_sw_version: '2.0.9.6' })],
    [camera({ parent_sn: 'T8030_OTHER' }), homeBase()],
    [camera(), homeBase({ device_model: 'T8010', device_type: 0 })],
    [camera(), undefined],
    [undefined, homeBase()],
  ])
    assert.equal(hasCameraTalkback(row, parent), false);
});

// Transport ownership with fake sessions, as in pan-tilt.test.mjs.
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
    talks: [],
    commands: [],
    written: [],
    resets: [],
    /** How the session answers a talkback command: 'ok', 'error' or undefined for no answer. */
    talkAnswer: 'ok',
    stopAnswer: 'ok',
    talking: false,
    getSerial: () => serial,
    hasProperty: () => false,
    isConnected: () => connected,
    getCameraInfo() {
      queueMicrotask(() => station.emit('camera info params', station, []));
    },
    connect: async () => {
      connected = true;
      station.emit('encryption ready', station, 'lan-derived');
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
    startTalkback(camera) {
      const channel = camera.getChannel();
      station.talks.push(['start', channel]);
      if (station.talkAnswer === undefined) return;
      queueMicrotask(() => {
        const code = station.talkAnswer === 'error' ? -1 : 0;
        station.emit('command result', station, {
          command_type: 1001,
          channel,
          return_code: code,
          customData: { command: { name: START } },
        });
        if (code) return;
        station.talking = true;
        const stream = new Writable({
          write: (chunk, _e, done) => {
            station.written.push(chunk);
            done();
          },
        });
        station.emit('talkback started', station, channel, stream);
      });
    },
    stopTalkback(camera) {
      const channel = camera.getChannel();
      station.talks.push(['stop', channel]);
      if (station.stopAnswer === undefined) return;
      queueMicrotask(() => {
        // Upstream ends its own talkback state whatever the HomeBase answered.
        station.talking = false;
        station.emit('talkback stopped', station, channel);
        station.emit('command result', station, {
          command_type: 1002,
          channel,
          return_code: station.stopAnswer === 'error' ? -1 : 0,
          customData: { command: { name: STOP } },
        });
      });
    },
    isTalkbackOngoing: () => station.talking,
    // The camera's live stream runs on the session whenever a test starts talkback.
    isLiveStreaming: () => station.streaming,
    streaming: true,
    p2pSession: {
      stopTalkback: (channel) => {
        station.talking = false;
        station.resets.push(channel);
      },
      // ha-eufy-cam#434: a T8160 starts and stops with CMD_START_TALKBACK and CMD_STOP_TALKBACK,
      // which the session answers as the vendored start and stop above.
      sendCommandWithInt: (command, customData) => {
        station.commands.push([
          command.commandType,
          command.value,
          command.channel,
          customData.command.name,
        ]);
        const camera = { getChannel: () => command.channel };
        if (command.commandType === CommandType.CMD_START_TALKBACK) station.startTalkback(camera);
        else if (command.commandType === CommandType.CMD_STOP_TALKBACK)
          station.stopTalkback(camera);
      },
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
  model = 'T8160',
  type = 19,
  firmware = '3.8.9.4',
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
  const add = (id, channel, cameraModel, cameraType) => {
    t.raw.set(id, {
      device_sn: id,
      parent_sn: HB,
      device_model: cameraModel,
      device_type: cameraType,
    });
    t.cameras.set(id, {
      getModel: () => cameraModel,
      getSerial: () => id,
      getStationSerial: () => HB,
      getChannel: () => channel,
      destroy() {},
      removeAllListeners() {},
    });
  };
  add('CAM', 2, model, type);
  add('OTHER', 3, 'T8160', 19);
  t.bind(primary);
  return { t, primary, extras };
}
async function live(f, id = 'CAM') {
  const opening = f.t.startLive(id);
  await turn();
  return opening;
}

test("talkback needs the camera's own running live stream and reports its capability", async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    assert.deepEqual(f.t.cameraCapabilities('CAM').talkback, {
      available: true,
      status: 'experimental',
      reason: null,
    });
    await assert.rejects(f.t.startTalkback('CAM'), { code: 'live_not_running' });
    // Another camera's stream on the primary session is not this camera's.
    const other = await live(f, 'OTHER');
    await assert.rejects(f.t.startTalkback('CAM'), { code: 'live_not_running' });
    const stopping = other.stop();
    f.primary.ack(3);
    await stopping;
    assert.deepEqual(f.primary.talks, []);
  } finally {
    await f.t.close();
  }
});

test('a session on the primary live stream sends frames, refuses others and stops once', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const stream = await live(f);
    const talk = await f.t.startTalkback('CAM');
    assert.deepEqual(Object.keys(talk).sort(), ['deviceId', 'ended', 'id', 'stop', 'write']);
    assert.equal(talk.deviceId, 'CAM');
    assert.equal(f.t.commands.size, 0, 'the start released the command lock');
    // One talkback per stream.
    await assert.rejects(f.t.startTalkback('CAM'), { code: 'talkback_busy' });
    const frame = adts(80);
    assert.equal(talk.write(frame), true);
    assert.equal(talk.write(Buffer.alloc(80)), false);
    assert.equal(talk.write(Buffer.concat([adts(64), adts(64)])), false);
    await turn();
    assert.deepEqual(f.primary.written, [frame]);
    // A pan or tilt step or another command may still use the session during talkback.
    assert.equal(f.t.commands.size, 0);
    const first = talk.stop(),
      second = talk.stop();
    assert.equal(first, second);
    assert.deepEqual(await first, { confirmed: true, reason: 'stopped' });
    assert.deepEqual(await talk.ended, { confirmed: true, reason: 'stopped' });
    assert.equal(talk.write(adts(80)), false);
    assert.deepEqual(f.primary.talks, [
      ['start', 2],
      ['stop', 2],
    ]);
    // The live stream runs on, and a new talkback can start.
    assert.equal(f.t.lives.get(HB).handle, stream);
    const again = await f.t.startTalkback('CAM');
    await again.stop();
  } finally {
    await f.t.close();
  }
});

test('the start on the primary session follows the command rule', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    await live(f);
    f.t.commands.add(HB);
    await assert.rejects(f.t.startTalkback('CAM'), { code: 'station_busy' });
    f.t.commands.delete(HB);
    f.t.recordings.operations.add(HB);
    await assert.rejects(f.t.startTalkback('CAM'), { code: 'station_busy' });
    f.t.recordings.operations.delete(HB);
    assert.deepEqual(f.primary.talks, []);
    // The start holds the lock until the session answers.
    f.primary.talkAnswer = undefined;
    const controller = new AbortController();
    const starting = settled(f.t.startTalkback('CAM', controller.signal));
    await turn();
    assert.equal(f.t.commands.has(HB), true);
    controller.abort();
    assert.deepEqual(await starting, { code: 'talkback_start_unconfirmed' });
    assert.equal(f.t.commands.size, 0);
  } finally {
    await f.t.close();
  }
});

test('ha-eufy-cam#434: a T8160 starts and stops with CMD_START_TALKBACK, a T8170 with its vendored command', async () => {
  for (const [model, type, command] of [
    ['T8160', 19, true],
    ['T8170', 48, false],
  ]) {
    const f = transport({ model, type, options: { maxLiveStreamsPerStation: 1 } });
    try {
      const stream = await live(f);
      const talk = await f.t.startTalkback('CAM');
      assert.deepEqual(await talk.stop(), { confirmed: true, reason: 'stopped' }, model);
      assert.deepEqual(
        f.primary.commands,
        command
          ? [
              [CommandType.CMD_START_TALKBACK, 0, 2, START],
              [CommandType.CMD_STOP_TALKBACK, 0, 2, STOP],
            ]
          : [],
        model,
      );
      assert.deepEqual(f.primary.talks, [
        ['start', 2],
        ['stop', 2],
      ]);
      const stopping = stream.stop();
      f.primary.ack(2);
      await stopping;
    } finally {
      await f.t.close();
    }
  }
});

test('the command route sends nothing without the camera live stream on the session', async () => {
  const sent = [];
  const station = Object.assign(new EventEmitter(), {
    isLiveStreaming: () => false,
    p2pSession: { sendCommandWithInt: (...args) => sent.push(args) },
  });
  const camera = { getChannel: () => 2 };
  for (const [open, prefix] of [
    [openTalkback, 'talkback_start'],
    [closeTalkback, 'talkback_stop'],
  ])
    assert.deepEqual(
      await settled(open(station, camera, new AbortController().signal, 1000, 'command')),
      { code: `${prefix}_failed` },
    );
  assert.deepEqual(sent, []);
  for (const event of ['talkback started', 'command result', 'close', 'connection error'])
    assert.equal(station.listenerCount(event), 0, event);
});

test('a stopping stream refuses a start', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const stream = await live(f);
    const stop = f.primary.stopLivestream;
    f.primary.stopLivestream = () => {};
    const stopping = stream.stop();
    await assert.rejects(f.t.startTalkback('CAM'), { code: 'live_not_running' });
    stop(f.t.cameras.get('CAM'));
    f.primary.ack(2);
    await stopping;
    assert.deepEqual(f.primary.talks, []);
  } finally {
    await f.t.close();
  }
});

test('on an extra live session the talkback uses that session, never the primary one', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 2 } });
  try {
    const stream = await f.t.startLive('CAM');
    assert.equal(f.t.lives.size, 0);
    const talk = await f.t.startTalkback('CAM');
    assert.equal(talk.write(adts(32)), true);
    await turn();
    assert.equal(f.extras[0].written.length, 1);
    assert.deepEqual(f.primary.talks, []);
    // The primary session stays free for commands while the extra session talks.
    assert.equal(f.t.commands.size, 0);
    assert.deepEqual(await talk.stop(), { confirmed: true, reason: 'stopped' });
    assert.deepEqual(f.extras[0].talks, [
      ['start', 2],
      ['stop', 2],
    ]);
    const stopping = stream.stop();
    f.extras[0].ack(2);
    await stopping;
  } finally {
    await f.t.close();
  }
});

test('the end of the live stream ends the talkback and its local state', async () => {
  for (const limit of [1, 2]) {
    const f = transport({ options: { maxLiveStreamsPerStation: limit } });
    try {
      const stream = await live(f);
      const talk = await f.t.startTalkback('CAM');
      const session = limit === 1 ? f.primary : f.extras[0];
      assert.equal(session.talking, true);
      const stopping = stream.stop();
      session.ack(2);
      await stopping;
      assert.deepEqual(await talk.ended, { confirmed: false, reason: 'live_ended' }, String(limit));
      assert.equal(session.talking, false);
      assert.deepEqual(session.resets, [2]);
      assert.equal(talk.write(adts(32)), false);
      // A stop after the end sends nothing.
      assert.deepEqual(await talk.stop(), { confirmed: false, reason: 'live_ended' });
      assert.deepEqual(session.talks, [['start', 2]]);
    } finally {
      await f.t.close();
    }
  }
});

test('a lost session ends the talkback as connection_lost', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    await live(f);
    const talk = await f.t.startTalkback('CAM');
    f.primary.emit('livestream error', f.primary, 2, new Error('lost'));
    assert.deepEqual(await talk.ended, { confirmed: false, reason: 'connection_lost' });
  } finally {
    await f.t.close();
  }
});

test('a refused start leaves the live stream, an unconfirmed one stops it', async () => {
  let f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const stream = await live(f);
    f.primary.talkAnswer = 'error';
    await assert.rejects(f.t.startTalkback('CAM'), { code: 'talkback_start_rejected' });
    assert.equal(f.t.lives.get(HB).handle, stream);
    f.primary.talkAnswer = 'ok';
    const talk = await f.t.startTalkback('CAM');
    await talk.stop();
  } finally {
    await f.t.close();
  }
  f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const stream = await live(f);
    f.primary.talkAnswer = undefined;
    const controller = new AbortController();
    const starting = settled(f.t.startTalkback('CAM', controller.signal));
    await turn();
    controller.abort();
    assert.deepEqual(await starting, { code: 'talkback_start_unconfirmed' });
    // Without a result the session may still hold the start, so it is closed,
    // which ends the live stream on it.
    assert.equal(f.primary.closes, 1);
    assert.deepEqual(await stream.ended, { confirmed: false, reason: 'connection_lost' });
    assert.equal(f.t.lives.size, 0);
  } finally {
    await f.t.close();
  }
});

test('an unconfirmed stop ends the talkback and stops the live stream', async (t) => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const stream = await live(f);
    const talk = await f.t.startTalkback('CAM');
    f.primary.stopAnswer = undefined;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const stopping = talk.stop();
    await turn();
    t.mock.timers.tick(4_999);
    assert.equal(await pending(stopping), 'pending');
    t.mock.timers.tick(1);
    assert.deepEqual(await stopping, { confirmed: false, reason: 'unconfirmed' });
    t.mock.timers.reset();
    assert.deepEqual(f.primary.resets, [2]);
    f.primary.ack(2);
    assert.deepEqual(await stream.ended, { confirmed: true, reason: 'device' });
  } finally {
    t.mock.timers.reset();
    await f.t.close();
  }
});

test('one talkback runs per client, also across cameras, because the frame counters are shared', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 2 } });
  try {
    const first = await f.t.startLive('CAM');
    const second = await f.t.startLive('OTHER');
    const talk = await f.t.startTalkback('CAM');
    await assert.rejects(f.t.startTalkback('OTHER'), { code: 'talkback_busy' });
    assert.deepEqual(f.extras[1].talks, []);
    await talk.stop();
    const other = await f.t.startTalkback('OTHER');
    assert.deepEqual(await other.stop(), { confirmed: true, reason: 'stopped' });
    for (const [stream, extra] of [
      [first, f.extras[0]],
      [second, f.extras[1]],
    ]) {
      const stopping = stream.stop();
      extra.ack(stream === first ? 2 : 3);
      await stopping;
    }
  } finally {
    await f.t.close();
  }
});

test('a refused stop is unconfirmed and stops the live stream', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const stream = await live(f);
    const talk = await f.t.startTalkback('CAM');
    f.primary.stopAnswer = 'error';
    assert.deepEqual(await talk.stop(), { confirmed: false, reason: 'unconfirmed' });
    f.primary.ack(2);
    assert.deepEqual(await stream.ended, { confirmed: true, reason: 'device' });
    assert.equal(f.t.lives.size, 0);
  } finally {
    await f.t.close();
  }
});

test('a live stream that ends during the start fails the start', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const stream = await live(f);
    f.primary.talkAnswer = undefined;
    const starting = settled(f.t.startTalkback('CAM'));
    await turn();
    const stopping = stream.stop();
    f.primary.ack(2);
    await stopping;
    // The session answers the start after the stream ended.
    f.primary.talking = true;
    f.primary.emit('talkback started', f.primary, 2, new Writable({ write: (_c, _e, d) => d() }));
    assert.deepEqual(await starting, { code: 'live_not_running' });
    assert.equal(f.primary.talking, false);
  } finally {
    await f.t.close();
  }
});

test('other models, owners and the standalone route are refused before anything is sent', async () => {
  for (const options of [
    { model: 'T8161', type: 23 },
    { model: 'T8160-C', type: 19 },
    { model: 'T8426', type: 87 },
    { firmware: '2.0.9.6' },
  ]) {
    const f = transport({ ...options, options: { maxLiveStreamsPerStation: 1 } });
    try {
      await assert.rejects(f.t.startTalkback('CAM'), { code: 'operation_outside_hardware_scope' });
      assert.equal(
        f.t.cameraCapabilities('CAM').talkback.reason,
        'operation_outside_hardware_scope',
      );
    } finally {
      await f.t.close();
    }
  }
  const f = transport();
  try {
    f.t.standalone.add('CAM');
    await assert.rejects(f.t.startTalkback('CAM'), { code: 'operation_outside_hardware_scope' });
    f.t.standalone.clear();
    await assert.rejects(f.t.startTalkback('MISSING'), { code: 'unknown_camera' });
    f.t.failures.set(HB, 'invalid_connection_credentials');
    await assert.rejects(f.t.startTalkback('CAM'), { code: 'invalid_connection_credentials' });
    f.t.failures.clear();
    assert.deepEqual(f.primary.talks, []);
  } finally {
    await f.t.close();
  }
});

// The real vendored station and P2P session.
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
const row = (model, type, channel) => ({
  category: 'eufy_security',
  device_sn: `${model}_FIXTURE`,
  parent_sn: 'T8030_OWNER',
  device_model: model,
  device_type: type,
  device_channel: channel,
  device_name: `Synthetic ${model}`,
  main_sw_version: '1.2.3',
  params: [],
});

// ha-eufy-cam#431: the Video Doorbell E340 T8214 takes the same vendored branch as the T8170.
for (const [model, type, channel, adapter] of [
  ['T8170', 48, 2, SoloCamera],
  ['T8214', 94, 3, BatteryDoorbellCamera],
])
  test(`the vendored ${model} start and stop are the nested speak commands on its channel`, async () => {
    const t = new DeviceTransport();
    try {
      const device = row(model, type, channel);
      await t.load(new Map([[device.device_sn, device]]));
      const camera = t.cameras.get(device.device_sn);
      assert.equal(camera.constructor, adapter);
      assert.ok(camera.hasCommand(CommandName.DeviceStartTalkback));
      const sent = [];
      const station = Object.create(Station.prototype);
      station.rawStation = {
        station_sn: 'T8030_OWNER',
        device_type: 18,
        main_sw_version: '3.8.9.4',
        member: { admin_user_id: 'fixture' },
      };
      station.p2pSession = {
        isLiveStreaming: () => true,
        sendCommandWithStringPayload: (command, customData) => sent.push({ command, customData }),
      };
      station.startTalkback(camera);
      station.stopTalkback(camera);
      assert.deepEqual(
        sent.map(({ command }) => command),
        [
          {
            commandType: CommandType.CMD_DOORBELL_SET_PAYLOAD,
            value: '{"commandType":1001}',
            channel,
          },
          {
            commandType: CommandType.CMD_DOORBELL_SET_PAYLOAD,
            value: '{"commandType":1002}',
            channel,
          },
        ],
      );
    } finally {
      await t.close();
    }
  });

// ha-eufy-cam#431: under a HomeBase 3 the Video Doorbell Dual T8213, Floodlight Cam E340 T8425
// and the Indoor Cam C220 T8W11C, also reported as type 10008, take the vendored talkback
// commands with a value.
for (const [model, type, channel, adapter] of [
  ['T8213', 91, 2, BatteryDoorbellCamera],
  ['T8425', 47, 4, FloodlightCamera],
  ['T8W11C', 10010, 5, IndoorCamera],
  ['T8W11C', 10008, 5, IndoorCamera],
])
  test(`the vendored ${model}/${type} start and stop are the talkback commands on its channel`, async () => {
    const t = new DeviceTransport();
    try {
      const device = row(model, type, channel);
      await t.load(new Map([[device.device_sn, device]]));
      const camera = t.cameras.get(device.device_sn);
      assert.equal(camera.constructor, adapter);
      assert.ok(camera.hasCommand(CommandName.DeviceStartTalkback));
      assert.ok(camera.hasCommand(CommandName.DeviceStopTalkback));
      const sent = [];
      const station = Object.create(Station.prototype);
      station.rawStation = {
        station_sn: 'T8030_OWNER',
        device_type: 18,
        main_sw_version: '3.8.9.4',
        member: { admin_user_id: 'fixture' },
      };
      station.p2pSession = {
        isLiveStreaming: () => true,
        sendCommandWithInt: (command, customData) => sent.push({ command, customData }),
      };
      station.startTalkback(camera);
      station.stopTalkback(camera);
      assert.deepEqual(
        sent.map(({ command, customData }) => [command, customData.command.name]),
        [
          [
            { commandType: CommandType.CMD_START_TALKBACK, value: 0, channel },
            CommandName.DeviceStartTalkback,
          ],
          [
            { commandType: CommandType.CMD_STOP_TALKBACK, value: 0, channel },
            CommandName.DeviceStopTalkback,
          ],
        ],
      );
    } finally {
      await t.close();
    }
  });

test('a T8160 starts with CMD_START_TALKBACK, sends a frame on the video channel and stops with CMD_STOP_TALKBACK through the real session', async () => {
  const t = new DeviceTransport();
  const eufycam = row('T8160', 19, 1);
  const inventory = discover([homeBase, eufycam]);
  await t.load(inventory.raw, inventory);
  const station = t.stations.get('T8030_OWNER');
  const session = station.p2pSession;
  const frames = [];
  session.sendMessage = async (_name, _address, type, data) => {
    frames.push({ type, data: Buffer.from(data) });
  };
  session.connected = true;
  session.connectAddress = { host: '192.0.2.1', port: 32108 };
  t.encryption.set('T8030_OWNER', 'lan-derived');
  try {
    const camera = t.cameras.get(eufycam.device_sn);
    assert.equal(camera.constructor, Camera);
    // The camera's live stream runs on the session.
    session.currentMessageState[P2PDataType.VIDEO].p2pStreaming = true;
    session.currentMessageState[P2PDataType.VIDEO].p2pStreamChannel = 1;
    t.lives.set('T8030_OWNER', {
      channel: 1,
      handle: { deviceId: eufycam.device_sn },
      stopped: false,
      timer: setTimeout(() => {}, 0),
      finish() {},
    });
    /** The HomeBase's result for the latest command, through the session's own parser. */
    const answer = (code) => {
      const [sequence, state] = [...session.messageStates.entries()].at(-1);
      const data = Buffer.alloc(4);
      data.writeInt32LE(code);
      session.handleData({
        dataType: P2PDataType.DATA,
        type: 1,
        seqNo: sequence,
        commandId: state.commandType,
        bytesToRead: 4,
        signCode: 0,
        channel: 1,
        data,
      });
    };
    const commandOf = (message) => message.readUInt16LE(8);
    const starting = t.startTalkback(eufycam.device_sn);
    await turn();
    // ha-eufy-cam#434: a T8160 starts with CMD_START_TALKBACK, not the vendored local start.
    assert.equal(frames.length, 1);
    assert.equal(commandOf(frames[0].data), CommandType.CMD_START_TALKBACK);
    assert.equal(station.isTalkbackOngoing(camera), false);
    answer(0);
    const talk = await starting;
    assert.equal(station.isTalkbackOngoing(camera), true);
    const frame = adts(96);
    assert.equal(talk.write(frame), true);
    await turn();
    assert.equal(frames.length, 2);
    const message = frames[1].data;
    // Video data type, sequence, magic word, then the command type.
    assert.ok(message.subarray(0, 2).equals(P2PDataTypeHeader.VIDEO));
    assert.equal(commandOf(message), CommandType.CMD_AUDIO_FRAME);
    assert.ok(message.subarray(message.length - frame.length).equals(frame));
    const stopping = talk.stop();
    await turn();
    assert.equal(commandOf(frames.at(-1).data), CommandType.CMD_STOP_TALKBACK);
    answer(0);
    assert.deepEqual(await stopping, { confirmed: true, reason: 'stopped' });
    assert.equal(station.isTalkbackOngoing(camera), false);
  } finally {
    t.lives.clear();
    session.connected = false;
    for (const state of session.messageVideoStates.values()) clearTimeout(state.timeout);
    session.messageVideoStates.clear();
    await t.close();
  }
});

for (const [model, type, channel, start] of [
  ['T8170', 48, 2, CommandType.CMD_DOORBELL_SET_PAYLOAD],
  ['T8213', 91, 2, CommandType.CMD_START_TALKBACK],
  ['T8214', 94, 3, CommandType.CMD_DOORBELL_SET_PAYLOAD],
  ['T8425', 47, 4, CommandType.CMD_START_TALKBACK],
  ['T8W11C', 10010, 5, CommandType.CMD_START_TALKBACK],
  ['T8W11C', 10008, 5, CommandType.CMD_START_TALKBACK],
])
  test(`a ${model}/${type} start and stop through the real session settle on their results`, async () => {
    const t = new DeviceTransport();
    const device = row(model, type, channel);
    const inventory = discover([homeBase, device]);
    await t.load(inventory.raw, inventory);
    const station = t.stations.get('T8030_OWNER');
    const session = station.p2pSession;
    session.sendMessage = async () => {};
    session.connected = true;
    session.connectAddress = { host: '192.0.2.1', port: 32108 };
    session.currentMessageState[P2PDataType.VIDEO].p2pStreaming = true;
    session.currentMessageState[P2PDataType.VIDEO].p2pStreamChannel = channel;
    const camera = t.cameras.get(device.device_sn);
    const order = [];
    for (const event of ['command result', 'talkback started', 'talkback stopped'])
      station.on(event, () => order.push(event));
    /** The HomeBase's result for the latest command, through the session's own parser. */
    const answer = (code) => {
      const [sequence, state] = [...session.messageStates.entries()].at(-1);
      const data = Buffer.alloc(4);
      data.writeInt32LE(code);
      session.handleData({
        dataType: P2PDataType.DATA,
        type: 1,
        seqNo: sequence,
        commandId: state.commandType,
        bytesToRead: 4,
        signCode: 0,
        channel,
        data,
      });
    };
    try {
      let waiting = openTalkback(station, camera, new AbortController().signal);
      await turn();
      assert.equal([...session.messageStates.values()].at(-1).commandType, start);
      answer(0);
      const stream = await waiting;
      assert.ok(stream instanceof Writable);
      // The command's result comes first, then the session's own start.
      assert.deepEqual(order, ['command result', 'talkback started']);
      assert.equal(station.isTalkbackOngoing(camera), true);
      order.length = 0;
      waiting = closeTalkback(station, camera, new AbortController().signal);
      await turn();
      answer(0);
      assert.equal(await waiting, undefined);
      assert.deepEqual(order, ['command result', 'talkback stopped']);
      // A refused start stays refused, also with the talkback error that follows it.
      waiting = settled(openTalkback(station, camera, new AbortController().signal));
      await turn();
      answer(-1);
      assert.deepEqual(await waiting, { code: 'talkback_start_rejected' });
      assert.equal(station.isTalkbackOngoing(camera), false);
    } finally {
      for (const state of session.messageStates.values()) clearTimeout(state.timeout);
      session.messageStates.clear();
      session.connected = false;
      await t.close();
    }
  });

test('the slot stays taken until the start settles, also after the live stream ended', async () => {
  const f = transport({ options: { maxLiveStreamsPerStation: 1 } });
  try {
    const stream = await live(f);
    f.primary.talkAnswer = undefined;
    const controller = new AbortController();
    const starting = settled(f.t.startTalkback('CAM', controller.signal));
    await turn();
    // The primary live stream ends while the start waits. The session stays open.
    const stopping = stream.stop();
    f.primary.ack(2);
    await stopping;
    assert.equal(f.primary.closes, 0);
    assert.equal(f.t.talkbacks.size, 1, 'the pending start still holds the slot');
    controller.abort();
    assert.deepEqual(await starting, { code: 'talkback_start_unconfirmed' });
    assert.equal(f.t.talkbacks.size, 0);
    // The unanswered start closed its session, so no late start can follow.
    assert.equal(f.primary.closes, 1);
  } finally {
    await f.t.close();
  }
});

test('EufyMegaClient exposes the talkback capability and refuses a start without live view', async () => {
  const s340 = row('T8170', 48, 2);
  const fixture = cloudFixture({ inventory: [homeBase, s340] });
  const client = new EufyMegaClient(fixture.options);
  try {
    await client.connect();
    await client.listDevices();
    assert.deepEqual((await client.getCameraCapabilities(s340.device_sn)).talkback, {
      available: true,
      status: 'experimental',
      reason: null,
    });
    await assert.rejects(client.startTalkback(s340.device_sn), { code: 'live_not_running' });
    await assert.rejects(client.startTalkback('T8030_OWNER'), { code: 'unknown_camera' });
    assert.equal(client.transport.state('T8030_OWNER').connected, false);
  } finally {
    await client.close();
  }
});
