import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { PassThrough } from 'node:stream';
import { EufyMegaClient, EufyError } from '../dist/index.js';
import { sampleFrames } from './fixtures/recording-frames.mjs';
import { grayPreview } from './fixtures/recording-thumbnail.mjs';
import { cloudFixture } from './fixtures/mega-cloud.mjs';
import { activeHomeBase2Inventory } from './fixtures/homebase2.mjs';
import { discover } from '../dist/discovery.js';
import { DeviceTransport } from '../dist/device-transport.js';
import { Station } from '../dist/vendor/http/index.js';
import { CommandName } from '../dist/vendor/http/types.js';
import {
  CommandType,
  P2PDataType,
  P2PDataTypeHeader,
  P2PConnectionType,
} from '../dist/vendor/p2p/types.js';

// ha-eufy-cam#152: what a recording operation saw, for a standalone T8410 and a
// HomeBase 3 owner. A real vendor Station and P2P session without a socket. Device
// answers pass through the session's own CMD_DATABASE parser and its command
// result handling. All rows, DIDs, addresses and paths are synthetic.
const DAY = '2026-10-15';
const t8410 = {
  category: 'eufy_security',
  device_sn: 'T8410_FIXTURE',
  parent_sn: '',
  device_model: 'T8410',
  device_type: 31,
  device_channel: 0,
  device_name: 'Synthetic Indoor Pan Tilt',
  main_sw_version: '2.3.2.4',
  p2p_did: 'SYNTHETIC-000003-ABCDE',
  p2p_license: 'SYNTHETIC',
  member: { admin_user_id: 'synthetic-admin' },
  params: [{ param_type: 1176, param_value: '192.168.1.42' }],
};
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
const eufyCam = {
  category: 'eufy_security',
  device_sn: 'T8161_FIXTURE',
  parent_sn: 'T8030_OWNER',
  device_model: 'T8161',
  device_type: 23,
  device_channel: 1,
  device_name: 'Synthetic eufyCam',
  params: [],
};
const owners = {
  previews: {
    rows: [...activeHomeBase2Inventory(), homeBase, eufyCam],
    owner: 'T8010_TEST',
    camera: 'CAM_0',
  },
  standalone: { rows: [t8410], owner: 'T8410_FIXTURE', camera: 'T8410_FIXTURE' },
  station: { rows: [homeBase, eufyCam], owner: 'T8030_OWNER', camera: 'T8161_FIXTURE' },
};
const secrets = [
  'FIXTURE',
  'OWNER',
  'SYNTHETIC',
  'synthetic',
  '192.168',
  '/media',
  'mmcblk',
  'T8410',
  'T8030',
  'T8161',
];
const pageKeys = ['ackCode', 'answered', 'command', 'elapsedMs', 'limit', 'resultCode', 'rows'];
const observationKeys = [
  'code',
  'elapsedMs',
  'historyPages',
  'operation',
  'owner',
  'pages',
  'remoteCode',
  'rowClasses',
  'sessionOpen',
  'stage',
  'transfer',
  'unhandledReason',
  'unhandledReplies',
  'unhandledResultCode',
];
const int = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const code = (value) => value === null || int(value, -999999, 999999);
/** The page sizes each operation may request, by the page's inner database command. */
const pageLimits = (operation, command) =>
  ({
    probe: { 10017: [20] },
    calendar: { 10008: [0] },
    list: { 10006: [100, 500, 2000, 10000], 10011: [50], 10017: [20] },
    delete: {
      10006: [100, 500, 2000, 10000],
      10011: [50],
      10001: Array.from({ length: 20 }, (_, i) => i + 1),
    },
  })[operation]?.[command] ?? [];

/** The single observation of an operation, checked for shape, bounds and privacy. */
function only(observations, expectedPreview) {
  assert.equal(observations.length, 1);
  const [observation] = observations;
  assert.deepEqual(
    Object.keys(observation).sort(),
    expectedPreview ? [...observationKeys, 'previewOnly'].sort() : observationKeys,
  );
  if (expectedPreview) {
    assert.equal(observation.operation, 'list');
    assert.deepEqual(observation.previewOnly, expectedPreview);
    for (const count of Object.values(observation.previewOnly)) assert.ok(int(count, 0, 10000));
  }
  assert.ok(int(observation.elapsedMs, 0, 3_600_000));
  assert.ok(code(observation.remoteCode) && code(observation.unhandledResultCode));
  assert.ok(int(observation.unhandledReplies, 0, 99));
  assert.ok(int(observation.historyPages, 0, 200));
  assert.ok(observation.pages.length <= 4);
  for (const page of observation.pages) {
    assert.deepEqual(Object.keys(page).sort(), pageKeys);
    assert.ok(pageLimits(observation.operation, page.command).includes(page.limit));
    assert.ok(int(page.elapsedMs, 0, 3_600_000));
    assert.ok(code(page.ackCode) && code(page.resultCode));
    assert.ok(page.rows === null || int(page.rows, 0, 10000));
  }
  for (const value of Object.values(observation.rowClasses ?? {})) assert.ok(int(value, 0, 10000));
  const text = JSON.stringify(observation);
  for (const secret of secrets) assert.equal(text.includes(secret), false, secret);
  return observation;
}
/** The observation without its timings, for exact comparisons. */
const timeless = ({ elapsedMs, pages, ...rest }) => ({
  ...rest,
  pages: pages.map(({ elapsedMs: _, ...page }) => page),
});

const clock = (minute, second) =>
  `${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
const record = (owner, camera, id, extra = {}) => ({
  device_sn: camera,
  station_sn: owner,
  device_type: 31,
  record_id: id,
  start_time: `${DAY} 10:${clock(Math.floor(id / 60), id % 60)}`,
  end_time: `${DAY} 11:${clock(Math.floor(id / 60), id % 60)}`,
  storage_path: `/media/mmcblk0p1/Camera00/${id}.dat`,
  thumb_path: `/media/mmcblk0p1/Camera00/${id}.jpg`,
  cipher_id: 0,
  folder_size: 1000,
  frame_num: 450,
  trigger_type: 1,
  video_type: 0,
  storage_type: 1,
  storage_cloud: 0,
  ...extra,
});
const byDate = (data, mIntRet = 0) => ({
  cmd: CommandType.CMD_DATABASE_QUERY_BY_DATE,
  mIntRet,
  data,
  table: 'history_record_info',
  transaction: '1',
  version: '1.1.0.1',
  msg: '',
});
const countByDate = (data, mIntRet = 0) => ({
  cmd: CommandType.CMD_DATABASE_COUNT_BY_DATE,
  mIntRet,
  data,
  table: 'history_record_info',
  transaction: '1',
  version: '1.1.0.1',
  msg: '',
});

/**
 * A loaded transport with a real vendor Station for one owner. Sends are
 * captured instead of leaving a socket. `reply` feeds a CMD_DATABASE CONTROL
 * message through the session's parser, `ack` the session's result for a sent
 * command through its DATA result handling.
 */
async function rig(kind, { connected = true, client } = {}) {
  const { rows, owner, camera } = owners[kind];
  const transport = client ? await client.deviceTransport() : new DeviceTransport();
  if (!client) {
    const inventory = discover(rows, { experimentalStandalone: true });
    await transport.load(inventory.raw, inventory);
  }
  const station = transport.stations.get(owner);
  assert.ok(station instanceof Station);
  const session = station.p2pSession;
  session.sendMessage = async () => {};
  if (connected) {
    session.connected = true;
    session.connectAddress = { host: '192.0.2.1', port: 32108 };
    transport.encryption.set(owner, 'lan-derived');
  }
  const sent = [],
    unhandled = [];
  let closes = 0,
    sequence = 1000,
    responder;
  const close = station.close.bind(station);
  station.close = async () => {
    closes++;
    return close();
  };
  session.sendCommandWithStringPayload = (command, customData) => {
    if (customData?.singleDelete && !customData.dispatchOnce()) return;
    if (customData?.singleDelete) customData.singleDelete.sends++;
    const entry = { command, customData, json: JSON.parse(command.value) };
    sent.push(entry);
    if (responder) setImmediate(() => responder(entry));
  };
  station.on('database unhandled', (_station, info) => unhandled.push(info));
  const results = station.listenerCount('command result');
  return {
    transport,
    station,
    session,
    sent,
    unhandled,
    owner,
    camera,
    closes: () => closes,
    respond(fn) {
      responder = fn;
    },
    reply(body) {
      session.handleDataControl({
        commandId: CommandType.CMD_DATABASE,
        channel: 0,
        signCode: 0,
        type: 0,
        seqNo: 0,
        dataType: P2PDataType.CONTROL,
        data: Buffer.from((typeof body === 'string' ? body : JSON.stringify(body)) + '\0'),
      });
    },
    ack(entry, returnCode) {
      const seqNo = sequence++;
      session.messageStates.set(seqNo, {
        sequence: seqNo,
        commandType: entry.command.commandType,
        nestedCommandType: entry.json.cmd,
        channel: entry.command.channel ?? 0,
        data: Buffer.alloc(0),
        retries: 0,
        acknowledged: true,
        customData: entry.customData,
      });
      const data = Buffer.alloc(4);
      data.writeInt32LE(returnCode);
      session.handleData({
        dataType: P2PDataType.DATA,
        type: 1,
        seqNo,
        commandId: entry.command.commandType,
        bytesToRead: 4,
        signCode: 0,
        channel: 0,
        data,
      });
    },
    /** The operation removed every listener it added. */
    released() {
      assert.equal(station.listenerCount('database unhandled'), 1);
      assert.equal(station.listenerCount('command result'), results);
    },
    async done() {
      session.connected = false;
      await (client ?? transport).close();
    },
  };
}
const settled = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ code: error.code, remoteCode: error.remoteCode }),
  );
const turns = async (count = 5) => {
  for (let i = 0; i < count; i++) await turn();
};

test('a standalone list reports its page, the ACK and the classes of its rows', async () => {
  const r = await rig('standalone');
  const observations = [];
  try {
    const { owner, camera } = r;
    const rows = [
      record(owner, camera, 1),
      // Own, but started on the previous day, and without a cipher ID field.
      record(owner, camera, 2, {
        start_time: '2026-10-14 23:59:00',
        end_time: `${DAY} 00:00:30`,
        cipher_id: undefined,
      }),
      // Another device, with a compact time the vendor parser turns into an invalid date.
      record('T8410_OTHER', 'T8410_OTHER', 3, {
        start_time: '20261015100000',
        cipher_id: undefined,
      }),
      // Another device with a null cipher ID.
      record(owner, 'T8410_OTHER', 4, { cipher_id: null }),
    ];
    r.respond((entry) => {
      // A result for another command, such as a latest-info refresh, is not this page's ACK.
      r.ack(
        { ...entry, customData: { command: { name: CommandName.StationDatabaseQueryLatestInfo } } },
        -1,
      );
      r.ack(entry, 0);
      r.reply(byDate(rows));
    });
    const result = await r.transport.recordings.list(owner, DAY, undefined, {
      onObservation: (o) => observations.push(o),
    });
    assert.equal(result.returned, 4);
    assert.deepEqual(
      result.recordings.map((recording) => [recording.deviceId, recording.start]),
      [[camera, `${DAY}T10:00:01`]],
    );
    const observation = only(observations);
    assert.deepEqual(timeless(observation), {
      operation: 'list',
      owner: 'standalone',
      sessionOpen: true,
      stage: 'validate',
      code: null,
      remoteCode: null,
      pages: [{ command: 10006, limit: 100, answered: true, ackCode: 0, resultCode: 0, rows: 4 }],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: {
        own: 2,
        otherDevice: 2,
        stationMismatch: 0,
        invalidTime: 1,
        otherDay: 1,
        cipherId: 2,
      },
      transfer: null,
    });
    assert.equal(r.closes(), 0);
    r.released();
  } finally {
    await r.done();
  }
});

test('a list counts a station mismatch and widens to the next page', async () => {
  const r = await rig('standalone');
  const observations = [];
  try {
    const { owner, camera } = r;
    const full = Array.from({ length: 100 }, (_, i) => record(owner, camera, i + 1));
    r.respond((entry) => {
      const count = entry.json.payload.payload.count;
      r.reply(byDate(count === 100 ? full : [...full, record('T8030_OWNER', camera, 101, {})]));
    });
    const outcome = await settled(
      r.transport.recordings.list(owner, DAY, undefined, {
        onObservation: (o) => observations.push(o),
      }),
    );
    assert.deepEqual(outcome, { code: 'invalid_recording', remoteCode: undefined });
    const observation = only(observations);
    assert.equal(observation.stage, 'validate');
    assert.deepEqual(
      observation.pages.map(({ limit, answered, rows }) => [limit, answered, rows]),
      [
        [100, true, 100],
        [500, true, 101],
      ],
    );
    assert.deepEqual(observation.rowClasses, {
      own: 100,
      otherDevice: 0,
      stationMismatch: 1,
      invalidTime: 0,
      otherDay: 0,
      cipherId: 101,
    });
    assert.equal(r.closes(), 1);
    r.released();
  } finally {
    await r.done();
  }
});

test('history_rejected reports the answer and its result code', async () => {
  const r = await rig('standalone');
  const observations = [];
  try {
    r.respond(() => r.reply(byDate('[]', -1100)));
    const outcome = await settled(
      r.transport.recordings.list(r.owner, DAY, undefined, {
        onObservation: (o) => observations.push(o),
      }),
    );
    assert.deepEqual(outcome, { code: 'history_rejected', remoteCode: -1100 });
    assert.deepEqual(timeless(only(observations)), {
      operation: 'list',
      owner: 'standalone',
      sessionOpen: true,
      stage: 'validate',
      code: 'history_rejected',
      remoteCode: -1100,
      pages: [
        { command: 10006, limit: 100, answered: true, ackCode: null, resultCode: -1100, rows: 0 },
      ],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: {
        own: 0,
        otherDevice: 0,
        stationMismatch: 0,
        invalidTime: 0,
        otherDay: 0,
        cipherId: 0,
      },
      transfer: null,
    });
    assert.equal(r.closes(), 1);
    r.released();
  } finally {
    await r.done();
  }
});

test('a negative ACK without an answer keeps device_request_timeout and reports ackCode', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await rig('standalone');
  const observations = [];
  try {
    r.respond((entry) => r.ack(entry, -104));
    const listing = settled(
      r.transport.recordings.list(r.owner, DAY, undefined, {
        onObservation: (o) => observations.push(o),
      }),
    );
    await turns();
    assert.equal(observations.length, 0);
    t.mock.timers.tick(15000);
    assert.deepEqual(await listing, { code: 'device_request_timeout', remoteCode: undefined });
    assert.deepEqual(timeless(only(observations)), {
      operation: 'list',
      owner: 'standalone',
      sessionOpen: true,
      stage: 'query',
      code: 'device_request_timeout',
      remoteCode: null,
      pages: [
        {
          command: 10006,
          limit: 100,
          answered: false,
          ackCode: -104,
          resultCode: null,
          rows: null,
        },
      ],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: null,
      transfer: null,
    });
    assert.equal(r.sent.length, 1);
    assert.equal(r.closes(), 1);
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a reply without an inner command is counted as unhandled and still times out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await rig('standalone');
  const observations = [];
  try {
    r.respond(() => r.reply({ mIntRet: -6006, msg: 'ERROR_NO_SUPPORT', version: '1.2.0.1' }));
    const listing = settled(
      r.transport.recordings.list(r.owner, DAY, undefined, {
        onObservation: (o) => observations.push(o),
      }),
    );
    await turns();
    // The vendor event carries numbers only.
    assert.deepEqual(r.unhandled, [{ innerCmd: null, resultCode: -6006, reason: 'unknown_cmd' }]);
    t.mock.timers.tick(15000);
    assert.deepEqual(await listing, { code: 'device_request_timeout', remoteCode: undefined });
    const observation = only(observations);
    assert.deepEqual(
      {
        unhandledReplies: observation.unhandledReplies,
        unhandledReason: observation.unhandledReason,
        unhandledResultCode: observation.unhandledResultCode,
        stage: observation.stage,
        answered: observation.pages[0].answered,
      },
      {
        unhandledReplies: 1,
        unhandledReason: 'unknown_cmd',
        unhandledResultCode: -6006,
        stage: 'query',
        answered: false,
      },
    );
    assert.equal(r.closes(), 1);
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('replies the session cannot parse are counted as parse_error', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await rig('standalone');
  const observations = [];
  try {
    r.respond(() => {
      // The inner command parses, its rows do not.
      r.reply(byDate({ total: 0 }));
      r.reply('not json');
    });
    const listing = settled(
      r.transport.recordings.list(r.owner, DAY, undefined, {
        onObservation: (o) => observations.push(o),
      }),
    );
    await turns();
    assert.deepEqual(r.unhandled, [
      { innerCmd: CommandType.CMD_DATABASE_QUERY_BY_DATE, resultCode: 0, reason: 'parse_error' },
      { innerCmd: null, resultCode: null, reason: 'parse_error' },
    ]);
    t.mock.timers.tick(15000);
    assert.deepEqual(await listing, { code: 'device_request_timeout', remoteCode: undefined });
    const observation = only(observations);
    assert.equal(observation.unhandledReplies, 2);
    assert.equal(observation.unhandledReason, 'parse_error');
    assert.equal(observation.unhandledResultCode, null);
    assert.equal(observation.pages[0].answered, false);
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a session close during the query reports device_disconnected', async () => {
  const r = await rig('standalone');
  const observations = [];
  try {
    r.respond(() => void r.session.close());
    const outcome = await settled(
      r.transport.recordings.list(r.owner, DAY, undefined, {
        onObservation: (o) => observations.push(o),
      }),
    );
    assert.deepEqual(outcome, { code: 'device_disconnected', remoteCode: undefined });
    const observation = only(observations);
    assert.equal(observation.stage, 'query');
    assert.equal(observation.sessionOpen, true);
    assert.deepEqual(
      observation.pages.map(({ answered, ackCode }) => [answered, ackCode]),
      [[false, null]],
    );
    assert.equal(r.closes(), 1);
    r.released();
  } finally {
    await r.done();
  }
});

test('admission refusals are reported before any connection or command', async () => {
  const busy = await rig('standalone');
  const observations = [];
  try {
    busy.transport.starting.set(busy.owner, 0);
    const outcome = await settled(
      busy.transport.recordings.list(busy.owner, DAY, undefined, {
        onObservation: (o) => observations.push(o),
      }),
    );
    assert.deepEqual(outcome, { code: 'station_busy', remoteCode: undefined });
    assert.deepEqual(timeless(only(observations)), {
      operation: 'list',
      owner: 'standalone',
      sessionOpen: true,
      stage: 'admission',
      code: 'station_busy',
      remoteCode: null,
      pages: [],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: null,
      transfer: null,
    });
    assert.equal(busy.sent.length, 0);
    assert.equal(busy.closes(), 0);
    busy.transport.starting.delete(busy.owner);
  } finally {
    await busy.done();
  }
  // Another connection attempt for the owner is in flight.
  const connecting = await rig('standalone', { connected: false });
  observations.length = 0;
  try {
    connecting.transport.connecting.set(connecting.owner, new Promise(() => {}));
    const outcome = await settled(
      connecting.transport.recordings.calendar(connecting.owner, '2026-10', {
        onObservation: (o) => observations.push(o),
      }),
    );
    assert.deepEqual(outcome, { code: 'connection_busy', remoteCode: undefined });
    const observation = only(observations);
    assert.equal(observation.operation, 'calendar');
    assert.equal(observation.stage, 'connect');
    assert.equal(observation.sessionOpen, false);
    assert.deepEqual(observation.pages, []);
    assert.equal(connecting.sent.length, 0);
    connecting.transport.connecting.delete(connecting.owner);
  } finally {
    await connecting.done();
  }
  // Invalid input is refused at admission too.
  const input = await rig('standalone');
  observations.length = 0;
  try {
    const outcome = await settled(
      input.transport.recordings.list(input.owner, '2026-02-30', undefined, {
        onObservation: (o) => observations.push(o),
      }),
    );
    assert.deepEqual(outcome, { code: 'invalid_recording_date', remoteCode: undefined });
    assert.equal(only(observations).stage, 'admission');
  } finally {
    await input.done();
  }
});

test('a failed connect reports its stage and forwards progress and lookup', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await rig('standalone', { connected: false });
  const observations = [],
    progress = [],
    lookups = [];
  try {
    // The camera answers the lookup and never completes the handshake.
    r.station.connect = async () => {
      r.station.emit('station found', r.station);
    };
    const listing = settled(
      r.transport.recordings.list(r.owner, DAY, undefined, {
        onObservation: (o) => observations.push(o),
        onProgress: (p) => progress.push(p.stage),
        onLookup: (l) => lookups.push(l),
      }),
    );
    await turns();
    t.mock.timers.tick(20000);
    assert.deepEqual(await listing, { code: 'device_request_timeout', remoteCode: undefined });
    assert.deepEqual(progress, ['lookup', 'station_found']);
    assert.equal(lookups.length, 1);
    assert.deepEqual(timeless(only(observations)), {
      operation: 'list',
      owner: 'standalone',
      sessionOpen: false,
      stage: 'connect',
      code: 'device_request_timeout',
      remoteCode: null,
      pages: [],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: null,
      transfer: null,
    });
    assert.equal(r.sent.length, 0);
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a cancelled list reports cancelled at its stage and closes the owner session', async () => {
  const r = await rig('standalone');
  const observations = [];
  try {
    const controller = new AbortController();
    r.respond(() => controller.abort());
    const outcome = await settled(
      r.transport.recordings.list(r.owner, DAY, undefined, {
        signal: controller.signal,
        onObservation: (o) => observations.push(o),
      }),
    );
    assert.deepEqual(outcome, { code: 'cancelled', remoteCode: undefined });
    const observation = only(observations);
    assert.equal(observation.code, 'cancelled');
    assert.equal(observation.stage, 'query');
    assert.equal(observation.pages.length, 1);
    assert.equal(observation.pages[0].answered, false);
    assert.equal(r.closes(), 1);
    r.released();
  } finally {
    await r.done();
  }
});

test('a calendar reports its single page, and calendar_rejected its result code', async () => {
  const r = await rig('standalone');
  const observations = [];
  try {
    r.respond((entry) => {
      r.ack(entry, 0);
      r.reply(
        countByDate([
          { days: '20261015', count: 3 },
          { days: '20261014', count: 0 },
        ]),
      );
    });
    const days = await r.transport.recordings.calendar(r.owner, '2026-10', {
      onObservation: (o) => observations.push(o),
    });
    assert.deepEqual(days, ['2026-10-15']);
    assert.deepEqual(timeless(only(observations)), {
      operation: 'calendar',
      owner: 'standalone',
      sessionOpen: true,
      stage: 'validate',
      code: null,
      remoteCode: null,
      pages: [{ command: 10008, limit: 0, answered: true, ackCode: 0, resultCode: 0, rows: 2 }],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: null,
      transfer: null,
    });
    r.released();
    observations.length = 0;
    r.respond(() => r.reply(countByDate('[]', -1)));
    const outcome = await settled(
      r.transport.recordings.calendar(r.owner, '2026-10', {
        onObservation: (o) => observations.push(o),
      }),
    );
    assert.deepEqual(outcome, { code: 'calendar_rejected', remoteCode: -1 });
    const rejected = only(observations);
    assert.equal(rejected.stage, 'validate');
    assert.deepEqual(rejected.pages, [
      {
        command: 10008,
        limit: 0,
        elapsedMs: rejected.pages[0].elapsedMs,
        answered: true,
        ackCode: null,
        resultCode: -1,
        rows: 0,
      },
    ]);
    assert.equal(r.closes(), 1);
    r.released();
  } finally {
    await r.done();
  }
});

test('download and thumbnail refusals are observed at their stage', async () => {
  const r = await rig('standalone');
  const observations = [];
  try {
    r.respond(() => r.reply(byDate([record(r.owner, r.camera, 1)])));
    const { recordings } = await r.transport.recordings.list(r.owner, DAY);
    const [{ id }] = recordings;
    const sent = r.sent.length;
    // The record carries cipher ID 0, which a standalone owner cannot decrypt.
    const outcome = await settled(
      r.transport.recordings.download(id, { onObservation: (o) => observations.push(o) }),
    );
    assert.deepEqual(outcome, { code: 'recording_cipher_unavailable', remoteCode: undefined });
    assert.deepEqual(timeless(only(observations)), {
      operation: 'download',
      owner: 'standalone',
      sessionOpen: true,
      stage: 'admission',
      code: 'recording_cipher_unavailable',
      remoteCode: null,
      pages: [],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: null,
      transfer: null,
    });
    assert.equal(r.sent.length, sent);
    // ha-eufy-cam#175: a standalone thumbnail is refused before any image request.
    // A record without a cipher ID reaches the same refusal in a download.
    const images = [];
    r.station.downloadImage = (path) => {
      images.push(path);
      setImmediate(() => r.station.emit('image download', r.station, path, Buffer.from('text')));
    };
    r.respond(() => r.reply(byDate([record(r.owner, r.camera, 2, { cipher_id: undefined })])));
    const [{ id: plain }] = (await r.transport.recordings.list(r.owner, DAY)).recordings;
    const listed = r.sent.length;
    for (const [operation, recording] of [
      ['thumbnail', id],
      ['download', plain],
    ]) {
      observations.length = 0;
      const refused = await settled(
        r.transport.recordings[operation](recording, {
          onObservation: (o) => observations.push(o),
        }),
      );
      assert.deepEqual(
        refused,
        { code: 'standalone_recordings_unverified', remoteCode: undefined },
        operation,
      );
      assert.deepEqual(timeless(only(observations)), {
        operation,
        owner: 'standalone',
        sessionOpen: true,
        stage: 'admission',
        code: 'standalone_recordings_unverified',
        remoteCode: null,
        pages: [],
        historyPages: 0,
        unhandledReplies: 0,
        unhandledReason: null,
        unhandledResultCode: null,
        rowClasses: null,
        transfer: null,
      });
    }
    assert.deepEqual(images, []);
    assert.equal(r.sent.length, listed);
    // An unknown recording ID has no known owner.
    observations.length = 0;
    await settled(
      r.transport.recordings.thumbnail('unknown', { onObservation: (o) => observations.push(o) }),
    );
    const expired = only(observations);
    assert.deepEqual(
      [expired.code, expired.stage, expired.owner, expired.sessionOpen],
      ['recording_expired', 'admission', 'station', false],
    );
    assert.equal(r.closes(), 0);
    r.released();
  } finally {
    await r.done();
  }
});

test('a HomeBase thumbnail answer that is not a JPEG fails its validation', async () => {
  const r = await rig('station');
  const observations = [];
  try {
    r.respond(() => r.reply(byDate([record(r.owner, r.camera, 1)])));
    const { recordings } = await r.transport.recordings.list(r.owner, DAY);
    const [{ id }] = recordings;
    r.station.downloadImage = (path) =>
      setImmediate(() => r.station.emit('image download', r.station, path, Buffer.from('text')));
    const thumbnail = await settled(
      r.transport.recordings.thumbnail(id, { onObservation: (o) => observations.push(o) }),
    );
    assert.deepEqual(thumbnail, { code: 'invalid_thumbnail', remoteCode: undefined });
    const observation = only(observations);
    assert.deepEqual(
      [observation.operation, observation.owner, observation.stage, observation.code],
      ['thumbnail', 'station', 'validate', 'invalid_thumbnail'],
    );
    assert.deepEqual(observation.pages, []);
    assert.equal(r.closes(), 1);
    r.released();
  } finally {
    await r.done();
  }
});

test('the AbortSignal form keeps working without an observation', async () => {
  const r = await rig('standalone');
  try {
    r.respond(() => r.reply(byDate([record(r.owner, r.camera, 1)])));
    const listed = await r.transport.recordings.list(
      r.owner,
      DAY,
      [r.camera],
      new AbortController().signal,
    );
    assert.equal(listed.recordings.length, 1);
    // Without onObservation the operation adds no listener.
    let added = 0;
    const count = (event) => {
      if (event === 'command result' || event === 'database unhandled') added++;
    };
    r.station.on('newListener', count);
    await r.transport.recordings.list(r.owner, DAY);
    r.station.off('newListener', count);
    assert.equal(added, 0);
    // An aborted signal cancels, and the failed operation closes the session as before.
    assert.deepEqual(
      await settled(r.transport.recordings.calendar(r.owner, '2026-10', AbortSignal.abort())),
      { code: 'cancelled', remoteCode: undefined },
    );
    assert.equal(r.closes(), 1);
  } finally {
    await r.done();
  }
});

test('the client passes a signal or recording options through unchanged', async () => {
  const calls = [];
  const recordings = Object.fromEntries(
    ['list', 'calendar', 'thumbnail', 'download'].map((name) => [
      name,
      async (...args) => calls.push([name, ...args]),
    ]),
  );
  const client = Object.assign(Object.create(EufyMegaClient.prototype), {
    deviceTransport: async () => ({ recordings }),
  });
  const signal = new AbortController().signal;
  const options = { signal, onObservation() {}, onProgress() {}, onLookup() {} };
  const { prototype } = EufyMegaClient;
  await prototype.listRecordings.call(client, 'S', DAY);
  await prototype.listRecordings.call(client, 'S', DAY, ['C'], signal);
  await prototype.listRecordings.call(client, 'S', DAY, undefined, options);
  await prototype.recordingCalendar.call(client, 'S', '2026-10', signal);
  await prototype.recordingCalendar.call(client, 'S', '2026-10', options);
  await prototype.recordingThumbnail.call(client, 'R', signal);
  await prototype.recordingThumbnail.call(client, 'R', options);
  await prototype.downloadRecording.call(client, 'R', signal);
  await prototype.downloadRecording.call(client, 'R', options);
  const downloadOptions = { ...options, onFrameTiming() {}, onVideoFrameTiming() {} };
  await prototype.downloadRecording.call(client, 'R', downloadOptions);
  assert.equal(calls.at(-1)[2].onFrameTiming, downloadOptions.onFrameTiming);
  assert.equal(calls.at(-1)[2].onVideoFrameTiming, downloadOptions.onVideoFrameTiming);
  assert.deepEqual(calls, [
    ['list', 'S', DAY, undefined, undefined],
    ['list', 'S', DAY, ['C'], signal],
    ['list', 'S', DAY, undefined, options],
    ['calendar', 'S', '2026-10', signal],
    ['calendar', 'S', '2026-10', options],
    ['thumbnail', 'R', signal],
    ['thumbnail', 'R', options],
    ['download', 'R', signal],
    ['download', 'R', options],
    ['download', 'R', downloadOptions],
  ]);
});

test('a HomeBase 3 owner sends the identical 10006 payload and gets identical codes', async (t) => {
  const now = 1792000000000;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  // The query exactly as 0.30.0 sends it, apart from the account of the owner.
  const payload = (count) =>
    JSON.stringify({
      account_id: 'synthetic-admin',
      cmd: CommandType.CMD_DATABASE,
      mChannel: 0,
      mValue3: 0,
      payload: {
        cmd: CommandType.CMD_DATABASE_QUERY_BY_DATE,
        payload: {
          count,
          detection_type: 0,
          device_info: [],
          end_date: '20261016',
          event_type: 0,
          flag: 0,
          res_unzip: 1,
          start_date: '20261015',
          start_time: '20261015000000',
          storage_cloud: -1,
          ai_type: 0,
        },
        table: 'history_record_info',
        transaction: `${now}`,
      },
    });
  const scenarios = {
    rows: (r) => () => r.reply(byDate([record(r.owner, r.camera, 1)])),
    rejected: (r) => () => r.reply(byDate('[]', -1100)),
    ackOnly: (r) => (entry) => r.ack(entry, -104),
    unhandled: (r) => () => r.reply({ mIntRet: -6006 }),
    closed: (r) => () => void r.session.close(),
  };
  const run = async (scenario, observe) => {
    t.mock.timers.setTime(now);
    const r = await rig('station');
    const observations = [];
    try {
      r.respond(scenarios[scenario](r));
      const listing = settled(
        r.transport.recordings.list(
          r.owner,
          DAY,
          undefined,
          observe ? { onObservation: (o) => observations.push(o) } : undefined,
        ),
      );
      await turns();
      t.mock.timers.tick(15000);
      const outcome = await listing;
      if (outcome.value) outcome.value = outcome.value.returned;
      if (observe) only(observations);
      return {
        outcome,
        closes: r.closes(),
        sent: r.sent.map(({ command, customData }) => ({
          commandType: command.commandType,
          channel: command.channel,
          value: command.value,
          name: customData?.command?.name,
        })),
        observation: observations[0] && timeless(observations[0]),
      };
    } finally {
      await r.done();
    }
  };
  try {
    const expected = {
      rows: { value: 1 },
      rejected: { code: 'history_rejected', remoteCode: -1100 },
      ackOnly: { code: 'device_request_timeout', remoteCode: undefined },
      unhandled: { code: 'device_request_timeout', remoteCode: undefined },
      closed: { code: 'device_disconnected', remoteCode: undefined },
    };
    for (const scenario of Object.keys(scenarios)) {
      const plain = await run(scenario, false);
      const observed = await run(scenario, true);
      assert.deepEqual(plain.outcome, expected[scenario], scenario);
      assert.deepEqual(observed.outcome, plain.outcome, scenario);
      assert.equal(observed.closes, plain.closes, scenario);
      assert.equal(plain.closes, scenario === 'rows' ? 0 : 1, scenario);
      assert.deepEqual(observed.sent, plain.sent, scenario);
      assert.deepEqual(plain.sent, [
        {
          commandType: CommandType.CMD_SET_PAYLOAD,
          channel: 0,
          value: payload(100),
          name: CommandName.StationDatabaseQueryByDate,
        },
      ]);
      assert.equal(observed.observation.owner, 'station', scenario);
      assert.equal(observed.observation.code, expected[scenario].code ?? null, scenario);
    }
    const ack = await run('ackOnly', true);
    assert.equal(ack.observation.pages[0].ackCode, -104);
    const unhandled = await run('unhandled', true);
    assert.equal(unhandled.observation.unhandledResultCode, -6006);
  } finally {
    t.mock.timers.reset();
  }
});

test('an onObservation that throws changes neither result nor error', async () => {
  const r = await rig('standalone');
  const fail = () => {
    throw new Error('consumer failure');
  };
  try {
    r.respond(() => r.reply(byDate([record(r.owner, r.camera, 1)])));
    const listed = await r.transport.recordings.list(r.owner, DAY, undefined, {
      onObservation: fail,
    });
    assert.equal(listed.returned, 1);
    assert.equal(listed.recordings.length, 1);
    r.released();
    r.respond(() => r.reply(byDate('[]', -1)));
    assert.deepEqual(
      await settled(r.transport.recordings.list(r.owner, DAY, undefined, { onObservation: fail })),
      { code: 'history_rejected', remoteCode: -1 },
    );
    assert.equal(r.closes(), 1);
    assert.equal(r.transport.recordings.busy(r.owner), false);
    r.released();
  } finally {
    await r.done();
  }
});

test('a session result timeout of an earlier list never counts, the result of the next list does', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await rig('standalone');
  let sequence = 5000;
  // The device acknowledges the frame on the transport. The session then waits up to
  // 30 s for the command result and reports -133 for that earlier query without one.
  const transportAck = (entry) => {
    const seqNo = sequence++;
    r.session.messageStates.set(seqNo, {
      sequence: seqNo,
      commandType: entry.command.commandType,
      nestedCommandType: entry.json.cmd,
      channel: 0,
      data: Buffer.alloc(0),
      retries: 0,
      acknowledged: false,
      customData: entry.customData,
    });
    const message = Buffer.alloc(10);
    message[0] = 0xf1;
    message[1] = 0xd1;
    message.writeUInt16BE(6, 2);
    message[4] = 0xd1;
    message[5] = P2PDataType.DATA;
    message.writeUInt16BE(1, 6);
    message.writeUInt16BE(seqNo, 8);
    r.session.handleMsg(message, {
      address: '192.0.2.1',
      port: 32108,
      family: 'IPv4',
      size: message.length,
    });
    return seqNo;
  };
  // The device's own command result for an acknowledged frame.
  const deviceResult = (seqNo, returnCode) => {
    const data = Buffer.alloc(4);
    data.writeInt32LE(returnCode);
    r.session.handleData({
      dataType: P2PDataType.DATA,
      type: 1,
      seqNo,
      commandId: CommandType.CMD_SET_PAYLOAD,
      bytesToRead: 4,
      signCode: 0,
      channel: 0,
      data,
    });
  };
  try {
    const first = [];
    r.respond((entry) => {
      transportAck(entry);
      r.reply(byDate([record(r.owner, r.camera, 1)]));
    });
    const one = await r.transport.recordings.list(r.owner, DAY, undefined, {
      onObservation: (observation) => first.push(observation),
    });
    assert.equal(one.returned, 1);
    assert.equal(only(first).pages[0].ackCode, null);
    t.mock.timers.tick(20000);
    // Another earlier query of the same name stays pending without any result, so
    // the second list's own result must count while earlier commands still wait.
    r.session.messageStates.set(4999, {
      sequence: 4999,
      commandType: CommandType.CMD_SET_PAYLOAD,
      nestedCommandType: CommandType.CMD_DATABASE,
      channel: 0,
      data: Buffer.alloc(0),
      retries: 0,
      acknowledged: true,
      customData: { command: { name: CommandName.StationDatabaseQueryByDate } },
    });
    const second = [];
    r.respond((entry) => {
      const seqNo = transportAck(entry);
      setTimeout(() => {
        deviceResult(seqNo, -104);
        r.reply(byDate([record(r.owner, r.camera, 1)]));
      }, 12000);
    });
    const two = settled(
      r.transport.recordings.list(r.owner, DAY, undefined, {
        onObservation: (observation) => second.push(observation),
      }),
    );
    await turns();
    // The first query's -133 arrives here, while the second page waits. Then the
    // second query's own result -104 and its answer.
    t.mock.timers.tick(12000);
    const outcome = await two;
    assert.equal(outcome.value.returned, 1);
    const [page] = only(second).pages;
    assert.equal(page.answered, true);
    assert.equal(page.ackCode, -104);
    assert.equal(r.sent.length, 2);
    assert.equal(r.closes(), 0);
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a device that keeps answering 503 reports the session result -133 as its ackCode', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await rig('standalone');
  const observations = [];
  // The session resends a command the device answers with 503 (failed to request)
  // and gives up with its own -133 once its retries are used up.
  r.respond((entry) => {
    const seqNo = 7000;
    r.session.messageStates.set(seqNo, {
      sequence: seqNo,
      commandType: entry.command.commandType,
      nestedCommandType: entry.json.cmd,
      channel: 0,
      data: Buffer.alloc(4),
      retries: 10,
      acknowledged: true,
      customData: entry.customData,
    });
    const data = Buffer.alloc(4);
    data.writeInt32LE(503);
    r.session.handleData({
      dataType: P2PDataType.DATA,
      type: 1,
      seqNo,
      commandId: entry.command.commandType,
      bytesToRead: 4,
      signCode: 0,
      channel: 0,
      data,
    });
  });
  try {
    const outcome = settled(
      r.transport.recordings.list(r.owner, DAY, undefined, {
        onObservation: (observation) => observations.push(observation),
      }),
    );
    await turns();
    t.mock.timers.tick(15000);
    assert.equal((await outcome).code, 'device_request_timeout');
    const observation = only(observations);
    assert.equal(observation.stage, 'query');
    assert.deepEqual(
      observation.pages.map(({ answered, ackCode }) => [answered, ackCode]),
      [[false, -133]],
    );
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

// ha-eufy-cam#178: the standalone recording probe. One read-only 10017 request per
// call, answered through the session's own CMD_DATABASE_QUERY_LOCAL parser.
const PROBE_DAY_NOON = new Date(2026, 9, 15, 12, 0, 0).getTime();
const local = (data, mIntRet = 0) => ({
  cmd: CommandType.CMD_DATABASE_QUERY_LOCAL,
  mIntRet,
  data,
  table: 'history_record_info',
  transaction: '1',
  version: '1.1.0.1',
  msg: '',
});
const history = (owner, camera, id, extra = {}) => ({
  record_id: id,
  device_sn: camera,
  station_sn: owner,
  device_type: 31,
  account: 'synthetic-admin',
  start_time: `${DAY} 10:00:${String(id).padStart(2, '0')}`,
  end_time: `${DAY} 10:01:${String(id).padStart(2, '0')}`,
  frame_num: 450,
  storage_type: 1,
  storage_cloud: 0,
  cipher_id: 0,
  vision: 0,
  video_type: 0,
  has_lock: 0,
  automation_id: 0,
  trigger_type: 1,
  push_mode: 0,
  mic_status: 1,
  res_change: 0,
  res_best_width: 0,
  res_best_height: 0,
  self_learning: 0,
  storage_path: `/media/mmcblk0p1/Camera00/${id}.dat`,
  thumb_path: `/media/mmcblk0p1/Camera00/${id}.jpg`,
  write_status: 1,
  cloud_path: '',
  folder_size: 1000,
  storage_status: 0,
  storage_label: '',
  time_zone: '',
  mp4_cloud: '',
  snapshot_cloud: '',
  table_version: '1.2.1',
  ...extra,
});
const picture = (owner, camera, id) => ({
  record_id: id,
  device_sn: camera,
  station_sn: owner,
  picture_id: id,
  detection_type: 1,
  person_id: 0,
  crop_path: `/media/mmcblk0p1/Camera00/${id}_crop.jpg`,
  event_time: `${DAY} 10:00:00`,
  person_recog_flag: 0,
  crop_pic_quality: 0,
  pic_marking_flag: 0,
  group_id: 0,
  crop_id: 0,
  start_time: `${DAY} 10:00:00`,
  storage_type: 1,
  storage_status: 0,
  storage_label: '',
  table_version: '1.2.1',
  update_time: '',
});
const noClasses = {
  own: 0,
  otherDevice: 0,
  stationMismatch: 0,
  invalidTime: 0,
  otherDay: 0,
  cipherId: 0,
};
/** Every request a probe sent is the read-only 10017 query, one per call. */
function probeRequests(r, calls = 1) {
  assert.equal(r.sent.length, calls);
  for (const entry of r.sent) {
    assert.equal(entry.command.commandType, CommandType.CMD_SET_PAYLOAD);
    assert.equal(entry.json.cmd, CommandType.CMD_DATABASE);
    assert.equal(entry.json.payload.cmd, CommandType.CMD_DATABASE_QUERY_LOCAL);
    assert.equal(entry.customData.command.name, CommandName.StationDatabaseQueryLocal);
  }
}
/** A probe resolves with its observation, never rejects, after admission. */
const probe = (r, options) => r.transport.recordings.probe(r.owner, options);

test('a standalone probe sends exactly one 10017 query for today and reports an empty page', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: PROBE_DAY_NOON });
  const r = await rig('standalone');
  try {
    r.respond((entry) => {
      r.ack(entry, 0);
      r.reply(local('[]'));
    });
    const observation = only([await probe(r)]);
    probeRequests(r);
    const [{ command, customData, json }] = r.sent;
    assert.equal(command.channel, 0);
    assert.deepEqual(customData, { command: { name: CommandName.StationDatabaseQueryLocal } });
    assert.deepEqual(json, {
      account_id: 'synthetic-admin',
      cmd: CommandType.CMD_DATABASE,
      mChannel: 0,
      mValue3: 0,
      payload: {
        cmd: CommandType.CMD_DATABASE_QUERY_LOCAL,
        table: 'history_record_info',
        transaction: `${PROBE_DAY_NOON}`,
        payload: {
          count: 20,
          start_date: '20261015',
          end_date: '20261016',
          start_time: '0',
          event_type: 0,
          ai_type: 0,
          storage_cloud: -1,
          trigger_type: 0,
          detection_type: 0,
          flag: 0,
        },
      },
    });
    // Exactly these keys: no device_info, no res_unzip.
    assert.deepEqual(Object.keys(json).sort(), [
      'account_id',
      'cmd',
      'mChannel',
      'mValue3',
      'payload',
    ]);
    assert.deepEqual(Object.keys(json.payload).sort(), ['cmd', 'payload', 'table', 'transaction']);
    assert.deepEqual(Object.keys(json.payload.payload).sort(), [
      'ai_type',
      'count',
      'detection_type',
      'end_date',
      'event_type',
      'flag',
      'start_date',
      'start_time',
      'storage_cloud',
      'trigger_type',
    ]);
    assert.deepEqual(timeless(observation), {
      operation: 'probe',
      owner: 'standalone',
      sessionOpen: true,
      stage: 'validate',
      code: null,
      remoteCode: null,
      pages: [{ command: 10017, limit: 20, answered: true, ackCode: 0, resultCode: 0, rows: 0 }],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: noClasses,
      transfer: null,
    });
    assert.equal(r.closes(), 0);
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a probe answered with rows counts them by class without identifiers or references', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: PROBE_DAY_NOON });
  const r = await rig('standalone');
  try {
    const { owner, camera } = r;
    r.respond((entry) => {
      r.ack(entry, 0);
      r.reply(
        local([
          {
            table_name: 'history_record_info',
            payload: [
              // Own, today.
              history(owner, camera, 1),
              // Own, on the previous day.
              history(owner, camera, 2, {
                start_time: '2026-10-14 23:00:00',
                end_time: '2026-10-14 23:01:00',
              }),
              // Another device, without a cipher ID field.
              history('T8410_OTHER', 'T8410_OTHER', 3, { cipher_id: undefined }),
            ],
          },
          {
            table_name: 'record_crop_picture_info',
            // A picture of record 1, and a record with a picture only.
            payload: [picture(owner, camera, 1), picture(owner, camera, 4)],
          },
        ]),
      );
    });
    const observation = only([await probe(r)]);
    probeRequests(r);
    assert.deepEqual(timeless(observation), {
      operation: 'probe',
      owner: 'standalone',
      sessionOpen: true,
      stage: 'validate',
      code: null,
      remoteCode: null,
      pages: [{ command: 10017, limit: 20, answered: true, ackCode: 0, resultCode: 0, rows: 4 }],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: {
        own: 2,
        otherDevice: 1,
        // The picture-only record has no storage path and no valid time.
        stationMismatch: 1,
        invalidTime: 1,
        otherDay: 1,
        cipherId: 2,
      },
      transfer: null,
    });
    // No recording ID, and the capability stays unavailable.
    assert.equal(r.transport.recordings.references.size, 0);
    assert.deepEqual(r.transport.cameraCapabilities(camera).recordings, {
      available: false,
      status: 'unsupported',
      reason: 'standalone_recordings_unverified',
    });
    assert.equal(r.closes(), 0);
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a probe answer with a non-zero result reports history_rejected and keeps the session open', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: PROBE_DAY_NOON });
  const r = await rig('standalone');
  try {
    r.respond(() => r.reply(local('[]', -1100)));
    assert.deepEqual(timeless(only([await probe(r)])), {
      operation: 'probe',
      owner: 'standalone',
      sessionOpen: true,
      stage: 'validate',
      code: 'history_rejected',
      remoteCode: -1100,
      pages: [
        { command: 10017, limit: 20, answered: true, ackCode: null, resultCode: -1100, rows: 0 },
      ],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: noClasses,
      transfer: null,
    });
    // Unlike a list, the answered probe does not close the owner's session.
    assert.equal(r.closes(), 0);
    assert.equal(r.transport.recordings.busy(r.owner), false);
    r.released();
    // An answer without a database result is rejected too, without a remote code.
    const { mIntRet: _, ...withoutResult } = local('[]');
    r.respond(() => r.reply(withoutResult));
    const missing = only([await probe(r)]);
    assert.deepEqual(
      [missing.code, missing.remoteCode, missing.stage, missing.pages[0].resultCode],
      ['history_rejected', null, 'validate', null],
    );
    assert.equal(missing.pages[0].rows, 0);
    probeRequests(r, 2);
    assert.equal(r.closes(), 0);
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a silent probe with ACK 0 times out after 15 seconds and sends nothing more', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: PROBE_DAY_NOON });
  const r = await rig('standalone');
  try {
    r.respond((entry) => r.ack(entry, 0));
    let observation;
    const probing = probe(r).then((o) => (observation = o));
    await turns();
    t.mock.timers.tick(14999);
    await turns();
    assert.equal(observation, undefined);
    t.mock.timers.tick(1);
    await probing;
    assert.deepEqual(timeless(only([observation])), {
      operation: 'probe',
      owner: 'standalone',
      sessionOpen: true,
      stage: 'query',
      code: 'device_request_timeout',
      remoteCode: null,
      pages: [
        { command: 10017, limit: 20, answered: false, ackCode: 0, resultCode: null, rows: null },
      ],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: null,
      transfer: null,
    });
    assert.equal(r.closes(), 1);
    t.mock.timers.tick(120000);
    await turns();
    probeRequests(r);
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a probe refused in its command result reports the negative ACK', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: PROBE_DAY_NOON });
  const r = await rig('standalone');
  try {
    r.respond((entry) => r.ack(entry, -104));
    const probing = probe(r);
    await turns();
    t.mock.timers.tick(15000);
    const observation = only([await probing]);
    assert.deepEqual(
      [observation.code, observation.stage, observation.pages[0].ackCode],
      ['device_request_timeout', 'query', -104],
    );
    assert.equal(observation.pages[0].answered, false);
    probeRequests(r);
    assert.equal(r.closes(), 1);
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a probe counts every unhandled reply but one to the latest-info query 10013', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: PROBE_DAY_NOON });
  const r = await rig('standalone');
  try {
    r.respond(() => {
      // A 10017 answer whose records the session cannot iterate.
      r.reply(local([{ table_name: 'history_record_info' }], 0));
      // A latest-info reply, such as the one sent at connect, that fails to parse,
      // which is not the probe's, and a reply with an inner command no handler
      // takes, which may be the camera's answer under another inner command.
      r.reply({ cmd: CommandType.CMD_DATABASE_QUERY_LATEST_INFO, mIntRet: -5, data: { x: 1 } });
      r.reply({ cmd: 10099, mIntRet: -7 });
    });
    const probing = probe(r);
    await turns();
    assert.deepEqual(r.unhandled, [
      { innerCmd: CommandType.CMD_DATABASE_QUERY_LOCAL, resultCode: 0, reason: 'parse_error' },
      {
        innerCmd: CommandType.CMD_DATABASE_QUERY_LATEST_INFO,
        resultCode: -5,
        reason: 'parse_error',
      },
      { innerCmd: 10099, resultCode: -7, reason: 'unknown_cmd' },
    ]);
    // A reply without an inner command still counts.
    r.reply('not json');
    await turns();
    t.mock.timers.tick(15000);
    const observation = only([await probing]);
    assert.deepEqual(
      {
        code: observation.code,
        stage: observation.stage,
        answered: observation.pages[0].answered,
        unhandledReplies: observation.unhandledReplies,
        unhandledReason: observation.unhandledReason,
        unhandledResultCode: observation.unhandledResultCode,
      },
      {
        code: 'device_request_timeout',
        stage: 'query',
        answered: false,
        unhandledReplies: 3,
        unhandledReason: 'parse_error',
        unhandledResultCode: null,
      },
    );
    probeRequests(r);
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a probe connects a disconnected owner with progress and lookup and reports a failed connect', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: PROBE_DAY_NOON });
  const r = await rig('standalone', { connected: false });
  const progress = [],
    lookups = [];
  try {
    // The camera answers the lookup and never completes the handshake.
    r.station.connect = async () => {
      r.station.emit('station found', r.station);
    };
    const probing = probe(r, {
      onProgress: (p) => progress.push(p.stage),
      onLookup: (l) => lookups.push(l),
    });
    await turns();
    t.mock.timers.tick(20000);
    assert.deepEqual(timeless(only([await probing])), {
      operation: 'probe',
      owner: 'standalone',
      sessionOpen: false,
      stage: 'connect',
      code: 'device_request_timeout',
      remoteCode: null,
      pages: [],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: null,
      transfer: null,
    });
    assert.deepEqual(progress, ['lookup', 'station_found']);
    assert.equal(lookups.length, 1);
    assert.equal(r.sent.length, 0);
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a probe that connects its owner sends after the connect-time 10013 and does not count its reply', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: PROBE_DAY_NOON });
  const r = await rig('standalone', { connected: false });
  try {
    r.station.connect = async () => {
      r.session.connected = true;
      r.session.connectAddress = { host: '192.0.2.1', port: 32108 };
      // The Station sends 10013 on the session's connect, before encryption is ready.
      r.session.emit('connect', r.session.connectAddress);
      r.session.emit('encryption ready', 'lan-derived');
    };
    r.respond((entry) => {
      if (entry.json.payload.cmd === CommandType.CMD_DATABASE_QUERY_LATEST_INFO) {
        r.reply({ cmd: CommandType.CMD_DATABASE_QUERY_LATEST_INFO, mIntRet: -5, data: { x: 1 } });
        return;
      }
      r.ack(entry, 0);
      r.reply(local('[]'));
    });
    const observation = timeless(only([await probe(r)]));
    assert.deepEqual(
      r.sent.map((entry) => [entry.command.commandType, entry.json.cmd, entry.json.payload.cmd]),
      [
        [
          CommandType.CMD_SET_PAYLOAD,
          CommandType.CMD_DATABASE,
          CommandType.CMD_DATABASE_QUERY_LATEST_INFO,
        ],
        [
          CommandType.CMD_SET_PAYLOAD,
          CommandType.CMD_DATABASE,
          CommandType.CMD_DATABASE_QUERY_LOCAL,
        ],
      ],
    );
    assert.deepEqual(r.unhandled, [
      {
        innerCmd: CommandType.CMD_DATABASE_QUERY_LATEST_INFO,
        resultCode: -5,
        reason: 'parse_error',
      },
    ]);
    assert.deepEqual(
      {
        sessionOpen: observation.sessionOpen,
        stage: observation.stage,
        code: observation.code,
        pages: observation.pages,
        unhandledReplies: observation.unhandledReplies,
      },
      {
        sessionOpen: false,
        stage: 'validate',
        code: null,
        pages: [{ command: 10017, limit: 20, answered: true, ackCode: 0, resultCode: 0, rows: 0 }],
        unhandledReplies: 0,
      },
    );
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a probe on a busy owner reports station_busy at admission without a request', async () => {
  const r = await rig('standalone');
  try {
    // A list waits for its answer on the same owner.
    const listing = settled(r.transport.recordings.list(r.owner, DAY));
    await turns();
    assert.equal(r.sent.length, 1);
    assert.deepEqual(timeless(only([await probe(r)])), {
      operation: 'probe',
      owner: 'standalone',
      sessionOpen: true,
      stage: 'admission',
      code: 'station_busy',
      remoteCode: null,
      pages: [],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: null,
      transfer: null,
    });
    // Only the list's request was sent.
    assert.equal(r.sent.length, 1);
    assert.equal(r.sent[0].json.payload.cmd, CommandType.CMD_DATABASE_QUERY_BY_DATE);
    r.reply(byDate('[]'));
    assert.equal((await listing).value.returned, 0);
    assert.equal(r.closes(), 0);
  } finally {
    await r.done();
  }
});

test('a cancelled probe reports cancelled and closes the owner session', async () => {
  const r = await rig('standalone');
  try {
    const controller = new AbortController();
    r.respond(() => controller.abort());
    const observation = only([await probe(r, { signal: controller.signal })]);
    assert.deepEqual(
      [
        observation.code,
        observation.stage,
        observation.pages.length,
        observation.pages[0].answered,
      ],
      ['cancelled', 'query', 1, false],
    );
    probeRequests(r);
    assert.equal(r.closes(), 1);
    r.released();
  } finally {
    await r.done();
  }
});

test('a probe whose station lacks the query command sends nothing and reports the failed request', async () => {
  const r = await rig('standalone');
  try {
    const hasCommand = r.station.hasCommand.bind(r.station);
    r.station.hasCommand = (name) =>
      name !== CommandName.StationDatabaseQueryLocal && hasCommand(name);
    assert.throws(() => r.station.databaseQueryLocalNewest(new Date(), new Date()), {
      name: 'NotSupportedError',
    });
    const observation = only([await probe(r)]);
    assert.deepEqual(
      [observation.code, observation.stage, observation.pages],
      ['device_request_failed', 'query', []],
    );
    assert.equal(r.sent.length, 0);
    assert.equal(r.closes(), 1);
    r.released();
  } finally {
    await r.done();
  }
});

test('a probe refuses every owner but an experimental standalone camera before any connection', async () => {
  const r = await rig('station');
  let connects = 0;
  try {
    r.transport.connect = async () => {
      connects++;
    };
    for (const id of [r.owner, r.camera, 'UNKNOWN'])
      assert.deepEqual(await settled(r.transport.recordings.probe(id)), {
        code: 'operation_outside_hardware_scope',
        remoteCode: undefined,
      });
    assert.deepEqual(r.sent, []);
    assert.equal(r.closes(), 0);
    assert.equal(connects, 0);
  } finally {
    await r.done();
  }
  // The same T8410 without experimentalStandalone has no standalone owner.
  const transport = new DeviceTransport();
  try {
    const inventory = discover([t8410], { experimentalStandalone: false });
    await transport.load(inventory.raw, inventory);
    transport.connect = async () => {
      connects++;
    };
    assert.deepEqual(await settled(transport.recordings.probe(t8410.device_sn)), {
      code: 'operation_outside_hardware_scope',
      remoteCode: undefined,
    });
    assert.equal(connects, 0);
  } finally {
    await transport.close();
  }
});

test('the client passes the probe and its options through unchanged', async () => {
  const calls = [];
  const recordings = { probe: async (...args) => (calls.push(args), { operation: 'probe' }) };
  const client = Object.assign(Object.create(EufyMegaClient.prototype), {
    deviceTransport: async () => ({ recordings }),
  });
  const options = { signal: new AbortController().signal, onProgress() {}, onLookup() {} };
  const { prototype } = EufyMegaClient;
  assert.deepEqual(await prototype.probeStandaloneRecordings.call(client, 'S'), {
    operation: 'probe',
  });
  await prototype.probeStandaloneRecordings.call(client, 'S', options);
  assert.deepEqual(calls, [
    ['S', undefined],
    ['S', options],
  ]);
});

test('a list and a calendar count unhandled replies with any inner command', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    for (const run of [
      (r, onObservation) => r.transport.recordings.list(r.owner, DAY, undefined, { onObservation }),
      (r, onObservation) => r.transport.recordings.calendar(r.owner, '2026-10', { onObservation }),
    ]) {
      const r = await rig('standalone');
      const observations = [];
      try {
        r.respond(() => {
          r.reply({ cmd: CommandType.CMD_DATABASE_QUERY_LATEST_INFO, mIntRet: -5, data: { x: 1 } });
          r.reply({ cmd: 10099, mIntRet: -7 });
        });
        const outcome = settled(run(r, (o) => observations.push(o)));
        await turns();
        assert.deepEqual(r.unhandled, [
          {
            innerCmd: CommandType.CMD_DATABASE_QUERY_LATEST_INFO,
            resultCode: -5,
            reason: 'parse_error',
          },
          { innerCmd: 10099, resultCode: -7, reason: 'unknown_cmd' },
        ]);
        t.mock.timers.tick(15000);
        assert.deepEqual(await outcome, { code: 'device_request_timeout', remoteCode: undefined });
        const observation = only(observations);
        assert.deepEqual(
          [
            observation.unhandledReplies,
            observation.unhandledReason,
            observation.unhandledResultCode,
          ],
          [2, 'unknown_cmd', -7],
        );
        r.released();
      } finally {
        await r.done();
      }
    }
  } finally {
    t.mock.timers.reset();
  }
});

// ha-eufy-cam#380: a HomeBase 3 caps one 10006 answer at 100 rows on some firmware.
// Only then, and only for a T8030 owner, the list reads the same day again page by
// page with the 10011 history verb. Synthetic rows. The other tables of a 10011
// page carry synthetic markers that must never leave the session's parser.
const FACE = 'FACE-FEATURE-MARKER';
const PERSON = 'PERSON-NAME-MARKER';
const otherTables = (id) => [
  { table_name: 'record_crop_picture_info', payload: [{ record_id: id, crop_path: '/crop.jpg' }] },
  { table_name: 'cross_mirror_relation_info', payload: [{ record_id: id }] },
  { table_name: 'record_heat_map_info', payload: [{ record_id: id }] },
  { table_name: 'person_basic_info', payload: [{ person_id: 1, person_name: PERSON }] },
  { table_name: 'face_feature_info', payload: [{ person_id: 1, record_id: id, feature: FACE }] },
  { table_name: 'reid_feature_info', payload: [] },
];
/** A 10011 reply as a HomeBase 3 sends it: one wrapper per table, page bounds on top. */
const historyReply = (rows, { mIntRet = 0, ...bounds } = {}) => ({
  cmd: CommandType.CMD_DATABASE_QUERY_COMBINATION_WITH_AI,
  mIntRet,
  msg: 'SUCCESSFUL',
  table: 'history_record_info',
  transaction: '1',
  version: '1.1.0.1',
  start_id: rows[0]?.record_id ?? 0,
  end_id: rows.at(-1)?.record_id ?? 1,
  ...bounds,
  data: [
    { table_name: 'history_record_info', payload: rows },
    ...otherTables(rows[0]?.record_id ?? 1),
  ],
});
/** The 10006 query exactly as before 0.31.10. */
const byDatePayload = (count, now) => ({
  account_id: 'synthetic-admin',
  cmd: 1306,
  mChannel: 0,
  mValue3: 0,
  payload: {
    cmd: 10006,
    payload: {
      count,
      detection_type: 0,
      device_info: [],
      end_date: '20261016',
      event_type: 0,
      flag: 0,
      res_unzip: 1,
      start_date: '20261015',
      start_time: '20261015000000',
      storage_cloud: -1,
      ai_type: 0,
    },
    table: 'history_record_info',
    transaction: `${now}`,
  },
});
/** The 10011 history page in the field set of alaraun/python-eufy-home-security. */
const historyPayload = (startId, now) => ({
  account_id: 'synthetic-admin',
  cmd: 1306,
  mChannel: 255,
  mValue3: 0,
  payload: {
    cmd: 10011,
    payload: {
      count: 50,
      start_date: '20261015',
      end_date: '20261016',
      start_id: startId,
      end_id: 1,
      flag: 0,
      need_ai: 1,
      res_unzip: 1,
      update_time: '0',
      start_time: '0',
      alarm_id: '',
    },
    table: 'history_record_info',
    transaction: `${now}`,
  },
});
const isHistory = (entry) => entry.json.payload.cmd === 10011;
/**
 * Answers a list on a rig for a day of `rows`, newest first. 10006 answers at most
 * `cap` rows at any count. 10011 pages from the cursor as a HomeBase 3 does. `page`
 * may replace a 10011 page, `ack` acknowledges a sent command, `other` answers any
 * other command.
 */
function station380(r, rows, { cap = 100, page, ack, other } = {}) {
  const pages = [];
  r.respond((entry) => {
    ack?.(entry);
    const inner = entry.json.payload;
    // Any other command, such as a delete (ha-eufy-cam#499).
    if (inner.cmd !== 10006 && inner.cmd !== 10011) {
      other?.(entry);
      return;
    }
    if (inner.cmd === 10006) {
      r.reply(byDate(rows.slice(0, Math.min(cap, inner.payload.count))));
      return;
    }
    const { start_id: startId, count } = inner.payload;
    const from = startId === 0 ? 0 : rows.findIndex((row) => row.record_id === startId);
    const reply = historyReply(rows.slice(from, from + count));
    pages.push(startId);
    const replaced = page?.(pages.length, reply, startId);
    if (replaced !== null) r.reply(replaced ?? reply);
  });
  return pages;
}
/** The day's rows of the station rig's camera, newest first, record IDs `count` down to 1. */
const day380 = (r, count, extra = () => ({})) =>
  Array.from({ length: count }, (_, i) => record(r.owner, r.camera, count - i, extra(count - i)));
/** The starts of the recordings of the record IDs `ids`, in their order, as `record()` builds them. */
const starts380 = (ids) => ids.map((id) => `${DAY}T10:${clock(Math.floor(id / 60), id % 60)}`);
/** The record IDs `from` down to 1. */
const descending = (from) => Array.from({ length: from }, (_, i) => from - i);
const listed = (r, observations, cameraIds) =>
  settled(
    r.transport.recordings.list(r.owner, DAY, cameraIds, {
      onObservation: (o) => observations.push(o),
    }),
  );

test('a HomeBase 3 day under the 10006 cap sends exactly the 10006 pages it sent before', async () => {
  for (const [count, limits] of [
    [58, [100]],
    [371, [100, 500]],
  ]) {
    const r = await rig('station');
    const observations = [];
    try {
      station380(r, day380(r, count), { cap: 10000 });
      const { value } = await listed(r, observations);
      assert.equal(value.returned, count);
      assert.deepEqual(
        r.sent.map((entry) => entry.json.payload.payload.count),
        limits,
      );
      assert.equal(r.sent.some(isHistory), false);
      const observation = only(observations);
      assert.equal(observation.historyPages, 0);
      assert.deepEqual(
        observation.pages.map((page) => page.command),
        limits.map(() => 10006),
      );
      r.released();
    } finally {
      await r.done();
    }
  }
});

test('a capped HomeBase 3 day pages through 10011 to a complete list with older rows', async (t) => {
  const now = 1792000000000;
  t.mock.timers.enable({ apis: ['Date'], now });
  const r = await rig('station');
  const observations = [];
  try {
    const rows = day380(r, 130);
    // A row of another device counts as before and is skipped.
    rows.splice(10, 1, record(r.owner, 'T8161_OTHER', 120));
    const pages = station380(r, rows, {
      ack: (entry) => {
        // The second 10006 page gets no command result. Each 10011 page gets one.
        if (isHistory(entry)) r.ack(entry, 0);
        else if (entry.json.payload.payload.count === 100) r.ack(entry, 0);
      },
    });
    const { value } = await listed(r, observations);
    assert.equal(value.complete, true);
    assert.equal(value.returned, 130);
    assert.equal(value.recordings.length, 129);
    // The oldest rows lie outside the capped 10006 window of record IDs 130 to 31.
    assert.deepEqual(value.recordings.at(-1).start, `${DAY}T10:00:01`);
    // Every row of the day exactly once, the row of another device skipped.
    assert.deepEqual(
      value.recordings.map((recording) => recording.start),
      starts380(descending(130).filter((id) => id !== 120)),
    );
    assert.deepEqual(pages, [0, 81, 32]);
    assert.deepEqual(
      r.sent.map(({ command, customData }) => [
        command.commandType,
        command.channel,
        customData.command.name,
      ]),
      [
        [1350, 0, 'stationDatabaseQueryByDate'],
        [1350, 0, 'stationDatabaseQueryByDate'],
        [1350, 0, 'stationDatabaseQueryHistory'],
        [1350, 0, 'stationDatabaseQueryHistory'],
        [1350, 0, 'stationDatabaseQueryHistory'],
      ],
    );
    // The 10006 pages are unchanged, the 10011 pages exactly as the eufy app sends them.
    assert.deepEqual(
      r.sent.map((entry) => entry.command.value),
      [
        JSON.stringify(byDatePayload(100, now)),
        JSON.stringify(byDatePayload(500, now)),
        JSON.stringify(historyPayload(0, now)),
        JSON.stringify(historyPayload(81, now)),
        JSON.stringify(historyPayload(32, now)),
      ],
    );
    const observation = only(observations);
    assert.deepEqual(timeless(observation), {
      operation: 'list',
      owner: 'station',
      sessionOpen: true,
      stage: 'validate',
      code: null,
      remoteCode: null,
      // The first two and the last two of five pages. Results match by command name,
      // so the missing result of the second 10006 page takes none of the 10011 pages.
      pages: [
        { command: 10006, limit: 100, answered: true, ackCode: 0, resultCode: 0, rows: 100 },
        { command: 10006, limit: 500, answered: true, ackCode: null, resultCode: 0, rows: 100 },
        { command: 10011, limit: 50, answered: true, ackCode: 0, resultCode: 0, rows: 50 },
        { command: 10011, limit: 50, answered: true, ackCode: 0, resultCode: 0, rows: 32 },
      ],
      historyPages: 3,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      // The rows of the last page, record IDs 32 down to 1.
      rowClasses: {
        own: 32,
        otherDevice: 0,
        stationMismatch: 0,
        invalidTime: 0,
        otherDay: 0,
        cipherId: 32,
      },
      transfer: null,
    });
    const text = JSON.stringify([value, observation]);
    for (const marker of [FACE, PERSON, '/crop.jpg']) assert.equal(text.includes(marker), false);
    assert.equal(r.closes(), 0);
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a recording is a doorbell ring when its row carries a ring trigger type (ha-eufy-cam#400)', async () => {
  // Exactly 8 ring, 64 missed ring or 128 answered ring. The type is no set of flags,
  // so 72 is not a ring. 4 marked person and pet recordings on the bench HomeBase 3.
  const triggers = {
    1: 64,
    2: 8,
    3: 128,
    4: 72,
    5: 4,
    6: 1,
    7: 0,
    8: undefined,
    9: '64',
    10: 2 ** 32 + 8,
    11: -64,
    12: 64.5,
    13: null,
  };
  const r = await rig('station');
  try {
    station380(
      r,
      day380(r, 13, (id) => ({ trigger_type: triggers[id] })),
      { cap: 10000 },
    );
    const { value } = await listed(r, []);
    assert.deepEqual(
      value.recordings.map((recording) => [recording.start, recording.ring]),
      descending(13).map((id) => [starts380([id])[0], id <= 3]),
    );
    r.released();
  } finally {
    await r.done();
  }
});

test('a recording read through 10011 keeps its ring trigger (ha-eufy-cam#400)', async () => {
  const r = await rig('station');
  try {
    // Record ID 1 lies outside the capped 10006 window of record IDs 130 to 31.
    station380(
      r,
      day380(r, 130, (id) => ({ trigger_type: id === 1 || id === 100 ? 64 : 4 })),
      { ack: (entry) => r.ack(entry, 0) },
    );
    const { value } = await listed(r, []);
    assert.equal(value.recordings.length, 130);
    assert.deepEqual(
      value.recordings.filter((recording) => recording.ring).map((recording) => recording.start),
      starts380([100, 1]),
    );
    r.released();
  } finally {
    await r.done();
  }
});

test('only a HomeBase 3 automation target gets a linked mark without a push or track', async (t) => {
  const r = await rig('station');
  t.after(() => r.done());
  const rule = 9876543210;
  const cases = [
    { automation_id: rule, trigger_type: 1, is_push: 0 },
    ...[undefined, null, false, true, '1', 0, -1, 0.5, 2 ** 53].map((automation_id) => ({
      automation_id,
      trigger_type: 1,
    })),
    ...[undefined, null, true, '1', 4, 64].map((trigger_type) => ({
      automation_id: rule,
      trigger_type,
    })),
    { linked: true, hasAutomationId: true },
  ];
  const observations = [],
    parsed = [];
  r.station.on('database query by date', (_station, _code, rows) => parsed.push(...rows));
  station380(
    r,
    day380(r, cases.length, (id) => cases[id - 1]),
  );
  const { value } = await listed(r, observations);
  assert.equal(parsed.length, cases.length);
  assert.equal(value.recordings.length, cases.length);
  assert.deepEqual(
    value.recordings.filter((x) => 'linked' in x).map((x) => [x.start, x.linked]),
    [[starts380([1])[0], true]],
  );
  assert.deepEqual(
    r.sent.map((entry) => entry.json.payload.cmd),
    [10006],
  );
  assert.doesNotMatch(JSON.stringify([parsed, value, observations]), /automation_id|9876543210/);
  assert.doesNotMatch(JSON.stringify([value, observations]), /hasAutomationId/);
});

test('paged 10011 history keeps linked recordings, including a boundary and an older page', async (t) => {
  const r = await rig('station');
  t.after(() => r.done());
  const parsed = [];
  r.station.on('database query history', (_station, _code, rows) => parsed.push(...rows));
  station380(
    r,
    day380(r, 130, (id) => ({
      automation_id: [81, 2, 1].includes(id) ? 9876543210 : 0,
      trigger_type: id === 2 ? 4 : 1,
    })),
  );
  const { value } = await listed(r, []);
  assert.deepEqual(
    value.recordings.filter((x) => x.linked).map((x) => x.start),
    starts380([81, 1]),
  );
  assert.doesNotMatch(JSON.stringify([parsed, value]), /automation_id|9876543210/);
});

test('tracking cannot add or remove a linked mark from the complete day', async (t) => {
  const r = await rig('station');
  t.after(() => r.done());
  station380(
    r,
    day380(r, 2, (id) => ({ automation_id: id === 1 ? 7 : 0 })),
    {
      page: (_, reply) => {
        reply.data[0].payload = reply.data[0].payload.map((row) => ({
          ...row,
          automation_id: row.record_id === 2 ? 7 : 0,
        }));
        return trackingPage(reply, [
          [1, 0, 2],
          [2, 1, 0],
        ]);
      },
    },
  );
  const { recordings } = await r.transport.recordings.list(r.owner, DAY, [r.camera], {
    tracking: true,
  });
  assert.equal(recordings[1].linked, true);
  assert.equal(recordings[1].trackNextId, recordings[0].id);
  assert.equal('linked' in recordings[0], false);
});

test('the HomeBase 3 linked mark stays off standalone and HomeBase 2 recordings', async (t) => {
  for (const kind of ['standalone', 'previews']) {
    const r = await rig(kind);
    t.after(() => r.done());
    const fields = { automation_id: 7, trigger_type: 1 };
    const preview = kind === 'previews';
    r.respond(() =>
      r.reply(
        preview
          ? previewReply([previewRow(r, 1, fields)])
          : byDate([record(r.owner, r.camera, 1, fields)]),
      ),
    );
    const access = r.transport.recordings;
    const { recordings } = await (preview
      ? access.previews(r.owner, DAY)
      : access.list(r.owner, DAY));
    assert.equal('linked' in recordings[0], false);
  }
});

test('a capped 10011 list keeps the camera filter and every check of the 10006 rows', async () => {
  // Each case on its own rig, because a failed list closes the owner's session.
  const cases = [
    // A camera filter does not change the full-day query.
    [{}, [(r) => r.camera], { returned: 130, recordings: 130 }],
    // A row of an own camera without a storage path fails the list as for 10006.
    [{ storage_path: '' }, [], { code: 'invalid_recording' }],
    // A 10011 time that does not parse fails it with invalid_recording_date.
    [{ start_time: '20261015100005' }, [], { code: 'invalid_recording_date' }],
    // A row of another day is skipped as before.
    [
      { start_time: '2026-10-14 23:59:00', end_time: `${DAY} 00:00:30` },
      [],
      { returned: 130, recordings: 129 },
    ],
  ];
  for (const [extra, filter, expected] of cases) {
    const r = await rig('station');
    try {
      station380(
        r,
        day380(r, 130, (id) => (id === 5 ? extra : {})),
      );
      const cameraIds = filter.length ? filter.map((id) => id(r)) : undefined;
      const outcome = await settled(r.transport.recordings.list(r.owner, DAY, cameraIds));
      assert.equal(r.sent.filter(isHistory).length, 3);
      if (expected.code) {
        assert.deepEqual(outcome, { code: expected.code, remoteCode: undefined });
        assert.equal(r.closes(), 1);
      } else {
        assert.equal(outcome.value.returned, expected.returned);
        assert.equal(outcome.value.recordings.length, expected.recordings);
        assert.equal(r.closes(), 0);
      }
    } finally {
      await r.done();
    }
  }
});

test('a 10011 page that breaks the cursor chain, the order or the capped rows fails the list', async () => {
  const cases = {
    // Page 2 does not start with the cursor row 81.
    cursor: [
      {
        page: (n, reply) =>
          n === 2
            ? {
                ...reply,
                data: [
                  { table_name: 'history_record_info', payload: reply.data[0].payload.slice(1) },
                ],
                start_id: 80,
              }
            : undefined,
      },
      'history_changed',
    ],
    // Page 1 names another oldest row than it holds.
    endId: [
      { page: (n, reply) => (n === 1 ? { ...reply, end_id: 82 } : undefined) },
      'history_changed',
    ],
    // Page 1 is oldest first.
    order: [
      {
        page: (n, reply) =>
          n === 1
            ? {
                ...reply,
                data: [
                  {
                    table_name: 'history_record_info',
                    payload: [...reply.data[0].payload].reverse(),
                  },
                ],
              }
            : undefined,
      },
      'invalid_history_page',
    ],
    // Page 1 repeats a row.
    duplicate: [
      {
        page: (n, reply) =>
          n === 1
            ? {
                ...reply,
                data: [
                  {
                    table_name: 'history_record_info',
                    payload: [reply.data[0].payload[0], ...reply.data[0].payload.slice(0, 49)],
                  },
                ],
              }
            : undefined,
      },
      'invalid_history_page',
    ],
    // The history lacks record 50, which the capped 10006 answer holds.
    capped: [{ drop: 50 }, 'history_changed'],
    // The history lacks record 130, the newest capped row and newer than all its rows.
    newest: [{ drop: 130 }, 'history_changed'],
  };
  for (const [name, [options, code]] of Object.entries(cases)) {
    const r = await rig('station');
    const observations = [];
    try {
      const rows = day380(r, 130);
      if (options.drop) {
        const capped = rows.slice(0, 100);
        r.respond((entry) => {
          const inner = entry.json.payload;
          if (inner.cmd === 10006) return r.reply(byDate(capped));
          const all = rows.filter((row) => row.record_id !== options.drop);
          const { start_id: startId, count } = inner.payload;
          const from = startId === 0 ? 0 : all.findIndex((row) => row.record_id === startId);
          r.reply(historyReply(all.slice(from, from + count)));
        });
      } else station380(r, rows, options);
      assert.deepEqual(await listed(r, observations), { code, remoteCode: undefined }, name);
      const observation = only(observations);
      assert.equal(observation.code, code, name);
      assert.equal(observation.stage, 'validate', name);
      assert.ok(observation.historyPages >= 1, name);
      assert.equal(r.closes(), 1, name);
      assert.equal(r.transport.recordings.references.size, 0, name);
      r.released();
    } finally {
      await r.done();
    }
  }
});

test('a non-zero 10011 result is history_rejected with its code', async () => {
  const r = await rig('station');
  const observations = [];
  try {
    station380(r, day380(r, 130), {
      page: (n) => (n === 2 ? historyReply([], { mIntRet: -1100 }) : undefined),
    });
    assert.deepEqual(await listed(r, observations), {
      code: 'history_rejected',
      remoteCode: -1100,
    });
    const observation = only(observations);
    assert.deepEqual(
      [observation.remoteCode, observation.historyPages, observation.pages.at(-1)],
      [
        -1100,
        2,
        {
          command: 10011,
          limit: 50,
          answered: true,
          ackCode: null,
          resultCode: -1100,
          rows: 0,
          elapsedMs: observation.pages.at(-1).elapsedMs,
        },
      ],
    );
    assert.equal(r.closes(), 1);
    assert.equal(r.transport.recordings.references.size, 0);
  } finally {
    await r.done();
  }
});

test('a silent 10011 page times out once, closes the session once and keeps no reference', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await rig('station');
  const observations = [];
  try {
    station380(r, day380(r, 130), { page: (n) => (n === 2 ? null : undefined) });
    const outcome = listed(r, observations);
    await turns(40);
    assert.equal(r.sent.filter(isHistory).length, 2);
    t.mock.timers.tick(15000);
    assert.deepEqual(await outcome, { code: 'device_request_timeout', remoteCode: undefined });
    const observation = only(observations);
    assert.equal(observation.stage, 'query');
    assert.deepEqual(
      observation.pages.map(({ command, answered }) => [command, answered]),
      [
        [10006, true],
        [10006, true],
        [10011, true],
        [10011, false],
      ],
    );
    assert.equal(r.sent.length, 4);
    assert.equal(r.closes(), 1);
    assert.equal(r.transport.recordings.references.size, 0);
    r.released();
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('only a capped HomeBase 3 answer starts 10011, no other owner or outcome does', async () => {
  // A standalone owner keeps failing with unconfirmed history.
  const standalone = await rig('standalone');
  try {
    station380(standalone, day380(standalone, 130));
    const observations = [];
    assert.deepEqual(await listed(standalone, observations), {
      code: 'history_completeness_unconfirmed',
      remoteCode: undefined,
    });
    assert.deepEqual(
      standalone.sent.map((entry) => entry.json.payload.payload.count),
      [100, 500],
    );
    assert.equal(only(observations).historyPages, 0);
    assert.equal(standalone.closes(), 1);
  } finally {
    await standalone.done();
  }
  // A HomeBase 3 that caps 10006 at 500 rows instead of 100 still pages with 10011.
  const capped500 = await rig('station');
  try {
    const starts = station380(capped500, day380(capped500, 520), { cap: 500 });
    const observations = [];
    const outcome = await listed(capped500, observations);
    assert.equal(outcome.code, undefined);
    assert.equal(outcome.value.complete, true);
    assert.equal(outcome.value.returned, 520);
    // Every row of the day exactly once, repeated cursor rows included only once.
    assert.deepEqual(
      outcome.value.recordings.map((recording) => recording.start),
      starts380(descending(520)),
    );
    assert.deepEqual(
      capped500.sent.filter((entry) => !isHistory(entry)).map((e) => e.json.payload.payload.count),
      [100, 500, 2000],
    );
    // Page 1 from 0, then each page from the oldest row of the one before.
    assert.deepEqual(starts, [0, 471, 422, 373, 324, 275, 226, 177, 128, 79, 30]);
    const observation = only(observations);
    assert.equal(observation.historyPages, 11);
    assert.deepEqual(
      observation.pages.map(({ command, limit, rows }) => [command, limit, rows]),
      [
        [10006, 100, 100],
        [10006, 500, 500],
        [10011, 50, 50],
        [10011, 50, 30],
      ],
    );
    assert.equal(capped500.closes(), 0);
    capped500.released();
  } finally {
    await capped500.done();
  }
  // A HomeBase 3 day that fills every 10006 count still fails at the 10,000-row bound.
  const full = await rig('station');
  try {
    const rows = day380(full, 10001);
    full.respond((entry) => full.reply(byDate(rows.slice(0, entry.json.payload.payload.count))));
    const observations = [];
    assert.deepEqual(await listed(full, observations), {
      code: 'history_completeness_unconfirmed',
      remoteCode: undefined,
    });
    assert.deepEqual(
      full.sent.map((entry) => entry.json.payload.payload.count),
      [100, 500, 2000, 10000],
    );
    assert.equal(only(observations).historyPages, 0);
    assert.equal(full.closes(), 1);
  } finally {
    await full.done();
  }
  // A changed or invalid 10006 answer of a HomeBase 3 fails as before.
  for (const [code, answer] of [
    [
      'history_changed',
      (r, count) => day380(r, 130).slice(count === 100 ? 0 : 1, count === 100 ? 100 : 121),
    ],
    ['invalid_history_page', (r) => [record(r.owner, r.camera, '7')]],
  ]) {
    const r = await rig('station');
    try {
      r.respond((entry) => r.reply(byDate(answer(r, entry.json.payload.payload.count))));
      assert.deepEqual(await settled(r.transport.recordings.list(r.owner, DAY)), {
        code,
        remoteCode: undefined,
      });
      assert.equal(r.sent.some(isHistory), false, code);
      assert.equal(r.closes(), 1, code);
    } finally {
      await r.done();
    }
  }
});

test('a recording read through 10011 serves its thumbnail and its download', async () => {
  const r = await rig('station');
  try {
    station380(r, day380(r, 130));
    const { recordings } = await r.transport.recordings.list(r.owner, DAY);
    const oldest = recordings.at(-1);
    assert.equal(oldest.start, `${DAY}T10:00:01`);
    const images = [];
    r.station.downloadImage = (path) => {
      images.push(path);
      setImmediate(() =>
        r.station.emit('image download', r.station, path, Buffer.from([255, 216, 255, 0])),
      );
    };
    const thumbnail = await r.transport.recordings.thumbnail(oldest.id);
    assert.deepEqual([...thumbnail], [255, 216, 255, 0]);
    assert.deepEqual(images, ['/media/mmcblk0p1/Camera00/1.jpg']);
    const downloads = [];
    r.station.startDownload = async (camera, path, cipher) => {
      downloads.push([camera.getSerial(), path, cipher]);
      const video = new PassThrough(),
        audio = new PassThrough();
      setImmediate(() => {
        r.station.emit(
          'download start',
          r.station,
          camera.getChannel(),
          { videoCodec: 1, audioCodec: 3, videoFPS: 15, videoWidth: 1920, videoHeight: 1080 },
          video,
          audio,
        );
        video.end(Buffer.from('v'));
        audio.end();
        r.station.emit('download finish', r.station, camera.getChannel());
        r.station.emit('download complete', r.station, camera.getChannel());
      });
    };
    const download = await r.transport.recordings.download(oldest.id);
    download.video.resume();
    download.audio.resume();
    assert.deepEqual(await download.completed, { complete: true, bytes: 1 });
    assert.deepEqual(downloads, [[r.camera, '/media/mmcblk0p1/Camera00/1.dat', 0]]);
  } finally {
    await r.done();
  }
});

test('the session passes on only the history rows of a 10011 reply and its page bounds', async () => {
  const r = await rig('station');
  const events = [];
  r.station.on('database query history', (...args) => events.push(args.slice(1)));
  try {
    const own = record(r.owner, r.camera, 2026101500002, {
      start_time: `${DAY} 10:00:02`,
      end_time: `${DAY} 11:00:02`,
    });
    // Wrappers: only the history_record_info rows, every other table is dropped.
    r.reply(historyReply([own]));
    // A reply without rows, with data the string "[]" or without data.
    r.reply({ ...historyReply([]), data: '[]', start_id: 0, end_id: 1 });
    const { data: _data, ...bare } = historyReply([]);
    r.reply({ ...bare, start_id: '5', end_id: 2 ** 53 });
    // Bare rows without a wrapper, a row that is no object and a time that does not parse.
    r.reply({
      ...historyReply([]),
      data: [record(r.owner, r.camera, 3, { start_time: '20261015100003' }), ...otherTables(3)],
      start_id: 1.5,
      end_id: 3,
    });
    r.reply({
      ...historyReply([]),
      data: [{ table_name: 'history_record_info', payload: [own, 'row'] }, ...otherTables(1)],
    });
    assert.equal(events.length, 5);
    const [first, empty, missing, bareRows, malformed] = events;
    assert.deepEqual(first[0], 0);
    assert.deepEqual(first[1], [
      {
        device_sn: r.camera,
        device_type: 31,
        start_time: new Date(`${DAY}T10:00:02`),
        end_time: new Date(`${DAY}T11:00:02`),
        storage_path: own.storage_path,
        thumb_path: own.thumb_path,
        cipher_id: 0,
        folder_size: 1000,
        frame_num: 450,
        trigger_type: 1,
        video_type: 0,
        record_id: 2026101500002,
        station_sn: r.owner,
        storage_type: 1,
        storage_cloud: 0,
      },
    ]);
    assert.deepEqual(first[2], { startId: 2026101500002, endId: 2026101500002 });
    assert.deepEqual(empty, [0, [], { startId: 0, endId: 1 }]);
    assert.deepEqual(missing, [0, [], { startId: undefined, endId: undefined }]);
    assert.equal(bareRows[1].length, 1);
    assert.equal(bareRows[1][0].record_id, 3);
    assert.equal(Number.isNaN(bareRows[1][0].start_time.valueOf()), true);
    assert.deepEqual(bareRows[2], { startId: undefined, endId: 3 });
    // A row that is no object stays a row without a record ID, so the page is refused.
    assert.equal(malformed[1].length, 2);
    assert.equal(malformed[1][1].record_id, undefined);
    // No face, person, crop, relation or heat map data reaches any event.
    const text = JSON.stringify(events);
    for (const marker of [FACE, PERSON, '/crop.jpg', 'person_id', 'feature'])
      assert.equal(text.includes(marker), false, marker);
    // A history wrapper or data that holds no row list cannot be read.
    r.reply({
      ...historyReply([]),
      data: [{ table_name: 'history_record_info', payload: { x: 1 } }],
    });
    r.reply({ ...historyReply([]), data: { x: 1 } });
    assert.equal(events.length, 5);
    assert.deepEqual(r.unhandled, [
      { innerCmd: 10011, resultCode: 0, reason: 'parse_error' },
      { innerCmd: 10011, resultCode: 0, reason: 'parse_error' },
    ]);
    // A refused page is passed on without rows, whatever its data holds.
    r.reply({ ...historyReply([]), data: { x: 1 }, mIntRet: -3 });
    r.reply({ ...historyReply([own]), mIntRet: -3 });
    assert.equal(events.length, 7);
    assert.deepEqual(events[5], [-3, [], { startId: 0, endId: 1 }]);
    assert.equal(events[6][0], -3);
    assert.deepEqual(events[6][1], []);
    assert.equal(r.unhandled.length, 2);
  } finally {
    await r.done();
  }
});

test('the vendored Station sends a 10011 page only with a valid count and start', () => {
  const sent = [];
  const station = Object.create(Station.prototype);
  station.rawStation = {
    station_sn: 'T8030_OWNER',
    device_type: 18,
    member: { admin_user_id: 'synthetic-admin' },
  };
  station.p2pSession = {
    sendCommandWithStringPayload: (command, data) => sent.push([command, data]),
  };
  const start = new Date(2026, 9, 15, 12),
    end = new Date(2026, 9, 16, 12);
  for (const [startId, count] of [
    [0, 0],
    [0, 101],
    [0, 1.5],
    [-1, 50],
    [0.5, 50],
    [2 ** 53, 50],
  ])
    assert.throws(() => station.databaseQueryHistory(start, end, startId, count));
  assert.equal(sent.length, 0);
  station.databaseQueryHistory(start, end, 2026101500081, 100);
  station.databaseQueryHistory(start, end, 0, 1);
  assert.deepEqual(
    sent.map(([command, data]) => [
      command.commandType,
      command.channel,
      JSON.parse(command.value).mChannel,
      JSON.parse(command.value).payload.payload.start_id,
      JSON.parse(command.value).payload.payload.count,
      data.command.name,
    ]),
    [
      [1350, 0, 255, 2026101500081, 100, CommandName.StationDatabaseQueryHistory],
      [1350, 0, 255, 0, 1, CommandName.StationDatabaseQueryHistory],
    ],
  );
  // A station without the by-date database command gets no 10011 page.
  station.rawStation = { ...station.rawStation, device_type: 2 };
  assert.throws(() => station.databaseQueryHistory(start, end, 0, 50));
  assert.equal(sent.length, 2);
});

// ha-eufy-cam#403: a download reports what the HomeBase 3 answered to its
// download command before the media started, through the session's own result
// and CMD_CONVERT_MP4_OK handling.
const transferKeys = [
  'announcedBytes',
  'announcedMs',
  'binaryDatagrams',
  'binaryMessages',
  'channelMoved',
  'discarded',
  'endedMs',
  'finishedBeforeStart',
  'idleDatagrams',
  'messageHeaders',
  'otherCommand',
  'queuedDatagrams',
  'resultCode',
  'resultMs',
  'signCode',
  'staleDatagrams',
  'startedMs',
  'storageType',
  'unframedDatagrams',
  'videoDatagrams',
  'videoFrames',
];
const receivedCounts = [
  'binaryDatagrams',
  'videoDatagrams',
  'staleDatagrams',
  'queuedDatagrams',
  'idleDatagrams',
  'unframedDatagrams',
  'messageHeaders',
  'binaryMessages',
  'videoFrames',
];
const transferOf = (observation) => {
  const { transfer } = observation;
  assert.deepEqual(Object.keys(transfer).sort(), transferKeys);
  for (const key of ['resultMs', 'announcedMs', 'startedMs'])
    assert.ok(transfer[key] === null || int(transfer[key], 0, 3_600_000), key);
  assert.ok(int(transfer.endedMs, 0, 3_600_000));
  for (const key of ['resultMs', 'announcedMs', 'startedMs'])
    assert.ok(transfer[key] === null || transfer[key] <= transfer.endedMs, key);
  for (const key of receivedCounts) assert.ok(int(transfer[key], 0, 99999), key);
  assert.ok(transfer.otherCommand === null || int(transfer.otherCommand, 0, 65535));
  assert.ok(transfer.signCode === null || int(transfer.signCode, 0, 255));
  assert.ok([null, 'key_undecryptable', 'key_missing'].includes(transfer.discarded));
  assert.ok([null, true, false].includes(transfer.finishedBeforeStart));
  assert.ok([null, true, false].includes(transfer.channelMoved));
  return transfer;
};
const isDownload = (entry) => entry.json.cmd === CommandType.CMD_DOWNLOAD_VIDEO;
/** The HomeBase 3 announces a file of `bytes` on channel 255, as it does before its media. */
const announce = (r, bytes, channel = 255) => {
  const data = Buffer.alloc(5);
  data.writeUInt32LE(bytes, 1);
  r.session.handleDataControl({
    commandId: CommandType.CMD_CONVERT_MP4_OK,
    channel,
    signCode: 0,
    type: 0,
    seqNo: 0,
    dataType: P2PDataType.CONTROL,
    data,
  });
};

test('a HomeBase 3 download that never starts reports its command result and storage type (ha-eufy-cam#403)', async () => {
  for (const [storageType, expected, result] of [
    [3, 3, 0],
    ['2', null, null],
  ]) {
    const r = await rig('station');
    try {
      r.respond((entry) => {
        if (!isDownload(entry))
          r.reply(byDate([record(r.owner, r.camera, 1, { storage_type: storageType })]));
        else if (result !== null) r.ack(entry, result);
      });
      const [{ id }] = (await r.transport.recordings.list(r.owner, DAY)).recordings;
      r.station.cancelDownload = (camera) =>
        setImmediate(() =>
          r.station.emit('command result', r.station, {
            command_type: CommandType.CMD_DOWNLOAD_CANCEL,
            channel: camera.getChannel(),
            return_code: 0,
          }),
        );
      const observations = [];
      const controller = new AbortController();
      const download = settled(
        r.transport.recordings.download(id, {
          signal: controller.signal,
          onObservation: (o) => observations.push(o),
        }),
      );
      // The download command leaves, and its result, if any, arrives before the cancel.
      while (!r.sent.some(isDownload)) await turn();
      await turn();
      await turn();
      controller.abort();
      assert.deepEqual(await download, { code: 'download_cancelled', remoteCode: undefined });
      const observation = only(observations);
      assert.equal(observation.stage, 'transfer');
      const transfer = transferOf(observation);
      assert.deepEqual(
        { ...transfer, resultMs: transfer.resultMs === null ? null : 'ms', endedMs: 'ms' },
        {
          storageType: expected,
          resultCode: result,
          resultMs: result === null ? null : 'ms',
          announcedMs: null,
          announcedBytes: null,
          startedMs: null,
          endedMs: 'ms',
          ...Object.fromEntries(receivedCounts.map((key) => [key, 0])),
          otherCommand: null,
          discarded: null,
          signCode: null,
          finishedBeforeStart: false,
          channelMoved: null,
        },
      );
      r.released();
      assert.equal(r.station.listenerCount('download announced'), 0);
    } finally {
      await r.done();
    }
  }
});

test('a HomeBase 3 download reports its result, announcement and start in order (ha-eufy-cam#403)', async () => {
  const r = await rig('station');
  try {
    r.respond((entry) => {
      if (!isDownload(entry))
        return r.reply(byDate([record(r.owner, r.camera, 1, { storage_type: 2 })]));
      r.ack(entry, 0);
      setImmediate(() => {
        announce(r, 1_234_567);
        // A second announcement is not counted.
        announce(r, 7);
        const video = new PassThrough(),
          audio = new PassThrough();
        r.station.emit(
          'download start',
          r.station,
          1,
          { videoCodec: 1, audioCodec: 3, videoFPS: 15, videoWidth: 1920, videoHeight: 1080 },
          video,
          audio,
        );
        video.end(Buffer.from('v'));
        audio.end();
        r.station.emit('download finish', r.station, 1);
        r.station.emit('download complete', r.station, 1);
      });
    });
    const [{ id }] = (await r.transport.recordings.list(r.owner, DAY)).recordings;
    // A connect stage of at least 60 ms, which endedMs leaves out.
    const connection = r.transport.recordings.connection;
    const connect = connection.station.bind(connection);
    connection.station = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return connect(...args);
    };
    const observations = [];
    const download = await r.transport.recordings.download(id, {
      onObservation: (o) => observations.push(o),
    });
    download.video.resume();
    download.audio.resume();
    assert.deepEqual(await download.completed, { complete: true, bytes: 1 });
    const observation = only(observations);
    assert.equal(observation.code, null);
    const transfer = transferOf(observation);
    assert.equal(transfer.storageType, 2);
    assert.equal(transfer.resultCode, 0);
    assert.equal(transfer.announcedBytes, 1_234_567);
    assert.ok(transfer.resultMs <= transfer.announcedMs);
    assert.ok(transfer.announcedMs <= transfer.startedMs);
    // The transfer ends at its start, and its times leave out the connect stage.
    assert.ok(
      transfer.endedMs - transfer.startedMs < 50,
      `${transfer.endedMs} ${transfer.startedMs}`,
    );
    assert.ok(
      observation.elapsedMs - transfer.endedMs >= 55,
      `${observation.elapsedMs} ${transfer.endedMs}`,
    );
    r.released();
    assert.equal(r.station.listenerCount('download announced'), 0);
  } finally {
    await r.done();
  }
});

test('a HomeBase 3 download counts only its own command result, also a refusal (ha-eufy-cam#403)', async () => {
  const r = await rig('station');
  try {
    // A download command for another camera that still waits for its result.
    const stale = {
      command: { commandType: CommandType.CMD_SET_PAYLOAD, channel: 2 },
      customData: { command: { name: CommandName.DeviceStartDownload } },
      json: { cmd: CommandType.CMD_DOWNLOAD_VIDEO },
    };
    r.respond((entry) => {
      if (!isDownload(entry))
        return r.reply(byDate([record(r.owner, r.camera, 1, { storage_type: 2 })]));
      r.ack(stale, 0);
      setImmediate(() => r.ack(entry, -104));
    });
    const [{ id }] = (await r.transport.recordings.list(r.owner, DAY)).recordings;
    r.session.messageStates.set(999, {
      sequence: 999,
      commandType: CommandType.CMD_SET_PAYLOAD,
      nestedCommandType: CommandType.CMD_DOWNLOAD_VIDEO,
      channel: 2,
      data: Buffer.alloc(0),
      retries: 0,
      acknowledged: true,
      customData: stale.customData,
    });
    const observations = [];
    const outcome = await settled(
      r.transport.recordings.download(id, { onObservation: (o) => observations.push(o) }),
    );
    assert.deepEqual(outcome, { code: 'download_rejected', remoteCode: undefined });
    const transfer = transferOf(only(observations));
    assert.deepEqual([transfer.resultCode, transfer.storageType], [-104, 2]);
    assert.ok(int(transfer.resultMs, 0, 3_600_000));
    r.released();
  } finally {
    r.session.messageStates.delete(999);
    await r.done();
  }
});

/** A P2P DATA datagram of `type` with one whole message, as the session receives it. */
const datagram = (type, seqNo, commandId, payload, signCode = 0) => {
  const head = Buffer.alloc(16);
  head.write('XZYH', 0, 'ascii');
  head.writeUInt16LE(commandId, 4);
  head.writeUInt32LE(payload.length, 6);
  head.writeUInt8(255, 12);
  head.writeUInt8(signCode, 13);
  const body = Buffer.concat([head, payload]);
  const msg = Buffer.alloc(8 + body.length);
  msg.writeUInt16BE(0xf1d0, 0);
  msg.writeUInt16BE(body.length + 4, 2);
  type.copy(msg, 4);
  msg.writeUInt16BE(seqNo, 6);
  body.copy(msg, 8);
  return msg;
};

for (const [discarded, rsaKey] of [
  // Node can return a synthetic value for a wrong PKCS#1 block, so a refusal is stubbed.
  [
    'key_undecryptable',
    {
      decrypt() {
        throw new Error('synthetic refusal');
      },
    },
  ],
  ['key_missing', null],
])
  test(`a HomeBase 3 transfer reports what reached its session, also a stream discarded for ${discarded} (ha-eufy-cam#403)`, async () => {
    const r = await rig('station');
    try {
      const from = { address: '192.0.2.1', port: 32108 };
      // A signed video frame whose 128-byte AES key the session cannot decrypt.
      const frame = Buffer.alloc(200, 7);
      frame.writeUInt32LE(160, 0);
      frame.writeUInt8(1, 4);
      r.respond((entry) => {
        if (!isDownload(entry))
          return r.reply(byDate([record(r.owner, r.camera, 1, { storage_type: 2 })]));
        r.ack(entry, 0);
        announce(r, 4_172_011);
        r.session.currentMessageState[P2PDataType.BINARY].rsaKey = rsaKey;
        const binary = P2PDataTypeHeader.BINARY;
        r.session.handleMsg(datagram(binary, 0, 4321, Buffer.alloc(8)), from);
        r.session.handleMsg(datagram(binary, 1, CommandType.CMD_VIDEO_FRAME, frame, 1), from);
        // A repeat of a processed sequence number, then one after a gap.
        r.session.handleMsg(datagram(binary, 1, CommandType.CMD_VIDEO_FRAME, frame, 1), from);
        r.session.handleMsg(datagram(binary, 3, CommandType.CMD_VIDEO_FRAME, frame, 1), from);
        r.session.handleMsg(
          datagram(P2PDataTypeHeader.VIDEO, 0, CommandType.CMD_VIDEO_FRAME, frame),
          from,
        );
      });
      const [{ id }] = (await r.transport.recordings.list(r.owner, DAY)).recordings;
      r.station.cancelDownload = (camera) =>
        setImmediate(() =>
          r.station.emit('command result', r.station, {
            command_type: CommandType.CMD_DOWNLOAD_CANCEL,
            channel: camera.getChannel(),
            return_code: 0,
          }),
        );
      const observations = [];
      const controller = new AbortController();
      const download = settled(
        r.transport.recordings.download(id, {
          signal: controller.signal,
          onObservation: (o) => observations.push(o),
        }),
      );
      while (!r.sent.some(isDownload)) await turn();
      await turn();
      controller.abort();
      assert.deepEqual(await download, { code: 'download_cancelled', remoteCode: undefined });
      const transfer = transferOf(only(observations));
      assert.deepEqual(
        Object.fromEntries(
          [...receivedCounts, 'otherCommand', 'discarded', 'signCode', 'startedMs'].map((key) => [
            key,
            transfer[key],
          ]),
        ),
        {
          binaryDatagrams: 4,
          videoDatagrams: 1,
          staleDatagrams: 1,
          queuedDatagrams: 1,
          idleDatagrams: 0,
          unframedDatagrams: 0,
          messageHeaders: 2,
          binaryMessages: 2,
          videoFrames: 1,
          otherCommand: 4321,
          discarded,
          signCode: 1,
          startedMs: null,
        },
      );
      // The counts end with the observation.
      assert.equal(r.station.endTransferCounts(), undefined);
    } finally {
      await r.done();
    }
  });

/** A P2P DATA datagram of `type` that carries `body` as it is, framed or not. */
const raw = (type, seqNo, body) => {
  const msg = Buffer.alloc(8 + body.length);
  msg.writeUInt16BE(0xf1d0, 0);
  msg.writeUInt16BE(body.length + 4, 2);
  type.copy(msg, 4);
  msg.writeUInt16BE(seqNo, 6);
  body.copy(msg, 8);
  return msg;
};
/** A message header declaring `bytes` for `commandId`, as a first datagram part starts. */
const header = (commandId, bytes) => {
  const head = Buffer.alloc(16);
  head.write('XZYH', 0, 'ascii');
  head.writeUInt16LE(commandId, 4);
  head.writeUInt32LE(bytes, 6);
  head.writeUInt8(255, 12);
  return head;
};
/** Cancels a rig download through the station's cancel result. */
const cancelling = (r) => {
  r.station.cancelDownload = (camera) =>
    setImmediate(() =>
      r.station.emit('command result', r.station, {
        command_type: CommandType.CMD_DOWNLOAD_CANCEL,
        channel: camera.getChannel(),
        return_code: 0,
      }),
    );
};

test('a HomeBase 3 transfer counts idle, unframed, split and incomplete BINARY data apart (ha-eufy-cam#403)', async () => {
  const r = await rig('station');
  try {
    const from = { address: '192.0.2.1', port: 32108 };
    const binary = P2PDataTypeHeader.BINARY;
    r.respond((entry) => {
      if (!isDownload(entry))
        return r.reply(byDate([record(r.owner, r.camera, 1, { storage_type: 2 })]));
      r.ack(entry, 0);
      // Before the announcement this rig's session does not count the transfer as streaming.
      r.session.handleMsg(datagram(binary, 0, 4321, Buffer.alloc(8)), from);
      announce(r, 4_172_011);
      // Data without a message header, then one message split over two datagrams.
      r.session.handleMsg(raw(binary, 1, Buffer.alloc(40, 9)), from);
      r.session.handleMsg(
        raw(binary, 2, Buffer.concat([header(4321, 100), Buffer.alloc(60)])),
        from,
      );
      r.session.handleMsg(raw(binary, 3, Buffer.alloc(40)), from);
      // An empty message of a real command counts, unlike the one unframed data leaves.
      r.session.handleMsg(raw(binary, 4, header(4322, 0)), from);
      // A command-0 message with a payload counts as well.
      r.session.handleMsg(raw(binary, 5, Buffer.concat([header(0, 4), Buffer.alloc(4)])), from);
      // A message whose declared length never arrives.
      r.session.handleMsg(
        raw(binary, 6, Buffer.concat([header(CommandType.CMD_VIDEO_FRAME, 300), Buffer.alloc(50)])),
        from,
      );
    });
    const [{ id }] = (await r.transport.recordings.list(r.owner, DAY)).recordings;
    cancelling(r);
    const observations = [];
    const controller = new AbortController();
    const download = settled(
      r.transport.recordings.download(id, {
        signal: controller.signal,
        onObservation: (o) => observations.push(o),
      }),
    );
    while (!r.sent.some(isDownload)) await turn();
    await turn();
    controller.abort();
    assert.deepEqual(await download, { code: 'download_cancelled', remoteCode: undefined });
    const transfer = transferOf(only(observations));
    assert.deepEqual(
      Object.fromEntries(
        [...receivedCounts, 'otherCommand', 'discarded', 'signCode'].map((key) => [
          key,
          transfer[key],
        ]),
      ),
      {
        binaryDatagrams: 7,
        videoDatagrams: 0,
        staleDatagrams: 0,
        queuedDatagrams: 0,
        idleDatagrams: 1,
        unframedDatagrams: 1,
        messageHeaders: 4,
        binaryMessages: 3,
        videoFrames: 0,
        otherCommand: 4321,
        discarded: null,
        signCode: null,
      },
    );
  } finally {
    await r.done();
  }
});

test('a HomeBase 3 transfer ends its counts when its media starts (ha-eufy-cam#403)', async () => {
  const r = await rig('station');
  try {
    const from = { address: '192.0.2.1', port: 32108 };
    const binary = P2PDataTypeHeader.BINARY;
    // An unsigned H.264 frame: length 30, key frame, stream type 1, then the data.
    const frame = Buffer.alloc(22 + 30);
    frame.writeUInt32LE(30, 0);
    frame.writeUInt8(1, 4);
    frame.writeUInt8(1, 5);
    Buffer.from([0, 0, 0, 1, 0x67]).copy(frame, 22);
    r.session.streamTimeouts.audioCodecAnalyze = 20;
    r.respond((entry) => {
      if (!isDownload(entry))
        return r.reply(byDate([record(r.owner, r.camera, 1, { storage_type: 2 })]));
      r.ack(entry, 0);
      announce(r, 1_000);
      // The real send marks the transfer for the camera's channel, which this rig bypasses.
      r.session.currentMessageState[P2PDataType.BINARY].p2pStreamChannel = 1;
      r.session.handleMsg(datagram(binary, 0, CommandType.CMD_VIDEO_FRAME, frame), from);
    });
    const [{ id }] = (await r.transport.recordings.list(r.owner, DAY)).recordings;
    cancelling(r);
    const observations = [];
    const download = await r.transport.recordings.download(id, {
      onObservation: (o) => observations.push(o),
    });
    download.video.resume();
    download.audio.resume();
    const transfer = transferOf(only(observations));
    assert.equal(observations[0].code, null);
    assert.ok(transfer.startedMs !== null);
    assert.deepEqual(
      [
        transfer.binaryDatagrams,
        transfer.messageHeaders,
        transfer.binaryMessages,
        transfer.videoFrames,
      ],
      [1, 1, 1, 1],
    );
    assert.deepEqual(
      [transfer.signCode, transfer.discarded, transfer.otherCommand],
      [0, null, null],
    );
    // The counts ended with the observation, so later data is not counted.
    r.session.handleMsg(datagram(binary, 1, CommandType.CMD_VIDEO_FRAME, frame), from);
    assert.equal(r.station.endTransferCounts(), undefined);
    await download.cancel();
  } finally {
    await r.done();
  }
});

/** The HomeBase 3 ends a transfer, as it does after its last media. */
const finish = (r, channel = 255) =>
  r.session.handleDataControl({
    commandId: CommandType.CMD_DOWNLOAD_FINISH,
    channel,
    signCode: 0,
    type: 0,
    seqNo: 0,
    dataType: P2PDataType.CONTROL,
    data: Buffer.alloc(0),
  });
/** An unsigned H.264 frame of 30 bytes, as its media header and data. */
const plainFrame = () => {
  const frame = Buffer.alloc(22 + 30);
  frame.writeUInt32LE(30, 0);
  frame.writeUInt8(1, 4);
  frame.writeUInt8(1, 5);
  Buffer.from([0, 0, 0, 1, 0x67]).copy(frame, 22);
  return frame;
};
const within = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`not within ${ms} ms`)), ms)),
  ]);

test('a HomeBase 3 transfer without audio that finishes within the audio wait starts and completes (ha-eufy-cam#403)', async () => {
  const r = await rig('station');
  try {
    const from = { address: '192.0.2.1', port: 32108 };
    // The session's own audio wait of 3 s stays, so only the finish can start the transfer in time.
    r.respond((entry) => {
      if (!isDownload(entry))
        return r.reply(byDate([record(r.owner, r.camera, 1, { storage_type: 2 })]));
      r.ack(entry, 0);
      announce(r, 4_172_011);
      r.session.currentMessageState[P2PDataType.BINARY].p2pStreamChannel = 1;
      for (let seq = 0; seq < 3; seq++)
        r.session.handleMsg(
          datagram(P2PDataTypeHeader.BINARY, seq, CommandType.CMD_VIDEO_FRAME, plainFrame()),
          from,
        );
      finish(r);
    });
    const [{ id }] = (await r.transport.recordings.list(r.owner, DAY)).recordings;
    const observations = [];
    const download = await within(
      r.transport.recordings.download(id, { onObservation: (o) => observations.push(o) }),
      1500,
    );
    const chunks = [];
    const video = new Promise((resolve) => {
      download.video.on('data', (chunk) => chunks.push(chunk));
      download.video.on('end', resolve);
    });
    download.audio.resume();
    const result = await within(download.completed, 1500);
    assert.deepEqual(result, { complete: true, bytes: 90 });
    // The three frames the session received before the finish reach the consumer.
    await within(video, 1500);
    assert.equal(Buffer.concat(chunks).length, 90);
    assert.equal(download.metadata.audioCodec, 'none');
    const transfer = transferOf(only(observations));
    assert.deepEqual(
      [
        transfer.videoFrames,
        transfer.finishedBeforeStart,
        transfer.channelMoved,
        transfer.startedMs !== null,
      ],
      [3, true, false, true],
    );
  } finally {
    await r.done();
  }
});

test('a HomeBase 3 transfer that its announcement moves to another channel starts and completes there (ha-eufy-cam#403)', async () => {
  const r = await rig('station');
  try {
    const from = { address: '192.0.2.1', port: 32108 };
    r.session.streamTimeouts.audioCodecAnalyze = 20;
    r.respond((entry) => {
      if (!isDownload(entry))
        return r.reply(byDate([record(r.owner, r.camera, 1, { storage_type: 2 })]));
      r.ack(entry, 0);
      r.session.currentMessageState[P2PDataType.BINARY].p2pStreamChannel = 1;
      // An announcement on channel 7 moves the session's transfer there.
      r.session.handleDataControl({
        commandId: CommandType.CMD_CONVERT_MP4_OK,
        channel: 7,
        signCode: 0,
        type: 0,
        seqNo: 0,
        dataType: P2PDataType.CONTROL,
        data: Buffer.from([0, 30, 0, 0, 0]),
      });
      r.session.handleMsg(
        datagram(P2PDataTypeHeader.BINARY, 0, CommandType.CMD_VIDEO_FRAME, plainFrame()),
        from,
      );
    });
    const [{ id }] = (await r.transport.recordings.list(r.owner, DAY)).recordings;
    const observations = [];
    const download = await within(
      r.transport.recordings.download(id, { onObservation: (o) => observations.push(o) }),
      1500,
    );
    download.video.resume();
    download.audio.resume();
    finish(r);
    const result = await within(download.completed, 1500);
    assert.equal(result.complete, true);
    const transfer = transferOf(only(observations));
    assert.deepEqual([transfer.channelMoved, transfer.finishedBeforeStart], [true, false]);
  } finally {
    await r.done();
  }
});

/** An AAC-ELD audio frame of 10 bytes, as its media header and data. */
const audioFrame = () => {
  const frame = Buffer.alloc(16 + 10);
  frame.writeUInt32LE(10, 0);
  frame.writeUInt8(7, 5);
  return frame;
};

test('a HomeBase 3 finish before any video, or after an audio start, starts nothing more (ha-eufy-cam#403)', async () => {
  for (const withMedia of [false, true]) {
    const r = await rig('station');
    try {
      const from = { address: '192.0.2.1', port: 32108 };
      const starts = [];
      r.station.on('download start', (_station, channel) => starts.push(channel));
      r.respond((entry) => {
        if (!isDownload(entry))
          return r.reply(byDate([record(r.owner, r.camera, 1, { storage_type: 2 })]));
        r.ack(entry, 0);
        announce(r, 1_000);
        r.session.currentMessageState[P2PDataType.BINARY].p2pStreamChannel = 1;
        if (withMedia) {
          // Audio and video start the transfer at once, so the finish only ends it.
          const binary = P2PDataTypeHeader.BINARY;
          r.session.handleMsg(datagram(binary, 0, CommandType.CMD_AUDIO_FRAME, audioFrame()), from);
          r.session.handleMsg(datagram(binary, 1, CommandType.CMD_VIDEO_FRAME, plainFrame()), from);
        }
        finish(r);
      });
      const [{ id }] = (await r.transport.recordings.list(r.owner, DAY)).recordings;
      cancelling(r);
      const observations = [];
      const controller = new AbortController();
      const download = settled(
        r.transport.recordings.download(id, {
          signal: controller.signal,
          onObservation: (o) => observations.push(o),
        }),
      );
      while (!r.sent.some(isDownload)) await turn();
      await turn();
      if (withMedia) {
        const { value } = await within(download, 1500);
        value.video.resume();
        value.audio.resume();
        assert.deepEqual(await within(value.completed, 1500), { complete: true, bytes: 40 });
        assert.deepEqual(starts, [1]);
        assert.equal(value.metadata.audioCodec, 'aac-eld');
      } else {
        // A finish before any video leaves nothing to start, so the download waits as before.
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.deepEqual(starts, []);
        controller.abort();
        assert.deepEqual(await download, { code: 'download_cancelled', remoteCode: undefined });
      }
      assert.equal(transferOf(only(observations)).finishedBeforeStart, false);
    } finally {
      await r.done();
    }
  }
});

test('a HomeBase 3 transfer moved to another channel that finishes within the audio wait delivers all its video (ha-eufy-cam#403)', async () => {
  const r = await rig('station');
  try {
    const from = { address: '192.0.2.1', port: 32108 };
    r.respond((entry) => {
      if (!isDownload(entry))
        return r.reply(byDate([record(r.owner, r.camera, 1, { storage_type: 2 })]));
      r.ack(entry, 0);
      r.session.currentMessageState[P2PDataType.BINARY].p2pStreamChannel = 1;
      r.session.handleDataControl({
        commandId: CommandType.CMD_CONVERT_MP4_OK,
        channel: 7,
        signCode: 0,
        type: 0,
        seqNo: 0,
        dataType: P2PDataType.CONTROL,
        data: Buffer.from([0, 60, 0, 0, 0]),
      });
      for (let seq = 0; seq < 2; seq++)
        r.session.handleMsg(
          datagram(P2PDataTypeHeader.BINARY, seq, CommandType.CMD_VIDEO_FRAME, plainFrame()),
          from,
        );
      finish(r);
    });
    const [{ id }] = (await r.transport.recordings.list(r.owner, DAY)).recordings;
    const observations = [];
    const download = await within(
      r.transport.recordings.download(id, { onObservation: (o) => observations.push(o) }),
      1500,
    );
    const chunks = [];
    const video = new Promise((resolve) => {
      download.video.on('data', (chunk) => chunks.push(chunk));
      download.video.on('end', resolve);
    });
    download.audio.resume();
    assert.deepEqual(await within(download.completed, 1500), { complete: true, bytes: 60 });
    await within(video, 1500);
    assert.equal(Buffer.concat(chunks).length, 60);
    const transfer = transferOf(only(observations));
    assert.deepEqual([transfer.finishedBeforeStart, transfer.channelMoved], [true, true]);
  } finally {
    await r.done();
  }
});

// ha-eufy-cam#499: deleting listed recordings of a HomeBase 3 owner.
const deleteAnswer = (failed = '[]', mIntRet = 0) => ({
  cmd: CommandType.CMD_DATABASE_DELETE,
  mIntRet,
  data: { failed_delete: failed },
  table: 'history_record_info',
  transaction: '1',
  version: '1.1.0.1',
  msg: '',
});
/**
 * A HomeBase 3 rig whose day lists `count` rows and whose delete commands
 * `answer` decides. The day query answers with `rows` as they are at that moment.
 */
async function deleteRig(count, answer = (r) => r.reply(deleteAnswer())) {
  const r = await rig('station');
  const rows = Array.from({ length: count }, (_, i) => record(r.owner, r.camera, i + 1));
  r.respond((entry) => {
    if (entry.json.payload.cmd === CommandType.CMD_DATABASE_QUERY_BY_DATE) r.reply(byDate(rows));
    else if (entry.json.payload.cmd === CommandType.CMD_DATABASE_DELETE) answer(r, entry);
  });
  const { recordings } = await r.transport.recordings.list(r.owner, DAY);
  // Each recording's record ID, from the order of the rows.
  const recordOf = new Map(
    recordings.map((recording) => [
      recording.id,
      rows.find(
        (row) =>
          `${DAY}T10:${clock(Math.floor(row.record_id / 60), row.record_id % 60)}` ===
          recording.start,
      ).record_id,
    ]),
  );
  const commands = (cmd) => r.sent.filter((e) => e.json.payload.cmd === cmd);
  return {
    r,
    rows,
    recordings,
    recordOf,
    deletes: () => commands(CommandType.CMD_DATABASE_DELETE),
    queries: () => commands(CommandType.CMD_DATABASE_QUERY_BY_DATE),
  };
}

test('a delete reads the day again, sends the record IDs once, confirms the answer and drops the deleted IDs', async () => {
  const { r, recordings, recordOf, deletes, queries } = await deleteRig(3);
  const observations = [];
  try {
    const listed = queries().length;
    const chosen = recordings.slice(0, 2).map((recording) => recording.id);
    const result = await r.transport.recordings.delete(chosen, {
      onObservation: (o) => observations.push(o),
    });
    assert.deepEqual(result, { deleted: 2 });
    assert.equal(queries().length, listed + 1);
    assert.ok(r.sent.indexOf(queries().at(-1)) < r.sent.indexOf(deletes()[0]));
    const [sent] = deletes();
    assert.equal(deletes().length, 1);
    assert.equal(sent.command.commandType, CommandType.CMD_SET_PAYLOAD);
    assert.equal(sent.customData.command.name, CommandName.StationDatabaseDelete);
    assert.deepEqual(
      { ...sent.json, payload: { ...sent.json.payload, transaction: undefined } },
      {
        account_id: 'synthetic-admin',
        cmd: CommandType.CMD_DATABASE,
        mChannel: 0,
        mValue3: 0,
        payload: {
          cmd: CommandType.CMD_DATABASE_DELETE,
          payload: chosen.map((id) => ({ id: recordOf.get(id) })),
          table: 'history_record_info',
          transaction: undefined,
        },
      },
    );
    assert.deepEqual(timeless(only(observations)), {
      operation: 'delete',
      owner: 'station',
      sessionOpen: true,
      stage: 'validate',
      code: null,
      remoteCode: null,
      pages: [
        { command: 10006, limit: 100, answered: true, ackCode: null, resultCode: 0, rows: 3 },
        { command: 10001, limit: 2, answered: true, ackCode: null, resultCode: 0, rows: 0 },
      ],
      historyPages: 0,
      unhandledReplies: 0,
      unhandledReason: null,
      unhandledResultCode: null,
      rowClasses: {
        own: 3,
        otherDevice: 0,
        stationMismatch: 0,
        invalidTime: 0,
        otherDay: 0,
        cipherId: 3,
      },
      transfer: null,
    });
    // A deleted recording's ID is gone, the other one stays valid.
    assert.deepEqual(await settled(r.transport.recordings.delete([chosen[0]])), {
      code: 'recording_expired',
      remoteCode: undefined,
    });
    assert.deepEqual(await r.transport.recordings.delete([recordings[2].id]), { deleted: 1 });
    assert.equal(r.closes(), 0);
    r.released();
  } finally {
    await r.done();
  }
});

test('a delete of many recordings sends commands of 20, each after the answer to the one before', async () => {
  let open = 0;
  const { r, recordings, recordOf, deletes } = await deleteRig(45, (rr) => {
    open++;
    assert.equal(open, 1);
    setImmediate(() => {
      open--;
      rr.reply(deleteAnswer());
    });
  });
  const observations = [];
  try {
    const ids = recordings.map((recording) => recording.id);
    assert.deepEqual(
      await r.transport.recordings.delete(ids, { onObservation: (o) => observations.push(o) }),
      { deleted: 45 },
    );
    const batches = deletes().map((e) => e.json.payload.payload.map((row) => row.id));
    assert.deepEqual(
      batches.map((batch) => batch.length),
      [20, 20, 5],
    );
    assert.deepEqual(
      batches.flat(),
      ids.map((id) => recordOf.get(id)),
    );
    assert.deepEqual(
      only(observations).pages.map(({ command, limit, resultCode }) => [
        command,
        limit,
        resultCode,
      ]),
      [
        [10006, 100, 0],
        [10001, 20, 0],
        [10001, 20, 0],
        [10001, 5, 0],
      ],
    );
  } finally {
    await r.done();
  }
});

test('a delete that the HomeBase refuses or answers with failed records fails without a retry', async () => {
  const cases = [
    [
      (r) => r.reply(deleteAnswer('[]', -1100)),
      { code: 'recording_delete_failed', remoteCode: -1100 },
    ],
    [(r) => r.reply(deleteAnswer([7])), { code: 'recording_delete_failed', remoteCode: 0 }],
    // An answer whose failed records cannot be read is no confirmation.
    [
      (r) => r.reply({ ...deleteAnswer(), data: {} }),
      { code: 'recording_delete_failed', remoteCode: 0 },
    ],
  ];
  for (const [answer, expected] of cases) {
    const { r, recordings, deletes } = await deleteRig(2, answer);
    const observations = [];
    try {
      const ids = recordings.map((recording) => recording.id);
      assert.deepEqual(
        await settled(
          r.transport.recordings.delete(ids, { onObservation: (o) => observations.push(o) }),
        ),
        expected,
      );
      assert.equal(deletes().length, 1);
      const observation = only(observations);
      assert.equal(observation.stage, 'validate');
      assert.equal(observation.code, 'recording_delete_failed');
      // The failure closes the owner's session, as for every recording operation.
      assert.equal(r.closes(), 1);
      // The records of the unconfirmed command may be gone, so their IDs are.
      assert.deepEqual(
        ids.map((id) => r.transport.recordings.references.has(id)),
        [false, false],
      );
    } finally {
      await r.done();
    }
  }
});

test('a later delete command that fails drops the IDs of every sent command and keeps those never sent', async () => {
  let answers = 0;
  const { r, recordings, deletes } = await deleteRig(45, (rr) =>
    rr.reply(deleteAnswer('[]', ++answers === 2 ? -1 : 0)),
  );
  try {
    const ids = recordings.map((recording) => recording.id);
    assert.deepEqual(await settled(r.transport.recordings.delete(ids)), {
      code: 'recording_delete_failed',
      remoteCode: -1,
    });
    assert.equal(deletes().length, 2);
    // The first 20 are deleted, the next 20 perhaps. The last five were never sent.
    const { references } = r.transport.recordings;
    assert.deepEqual(
      ids.map((id) => references.has(id)),
      ids.map((_, i) => i >= 40),
    );
  } finally {
    await r.done();
  }
});

test('a delete without an answer times out once, is never sent again and drops its IDs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { r, recordings, deletes } = await deleteRig(1, () => {});
  const observations = [];
  try {
    const deleting = settled(
      r.transport.recordings.delete([recordings[0].id], {
        onObservation: (o) => observations.push(o),
      }),
    );
    await turns(10);
    assert.equal(deletes().length, 1);
    t.mock.timers.tick(15000);
    assert.deepEqual(await deleting, { code: 'device_request_timeout', remoteCode: undefined });
    assert.equal(deletes().length, 1);
    assert.deepEqual(
      only(observations).pages.map(({ command, answered }) => [command, answered]),
      [
        [10006, true],
        [10001, false],
      ],
    );
    assert.equal(r.transport.recordings.references.has(recordings[0].id), false);
  } finally {
    t.mock.timers.reset();
    await r.done();
  }
});

test('a cancel between two delete commands sends no further command and keeps the IDs never sent', async () => {
  const controller = new AbortController();
  const { r, recordings, deletes } = await deleteRig(25, (rr) => {
    rr.reply(deleteAnswer());
    controller.abort();
  });
  try {
    const ids = recordings.map((recording) => recording.id);
    assert.deepEqual(
      await settled(r.transport.recordings.delete(ids, { signal: controller.signal })),
      { code: 'cancelled', remoteCode: undefined },
    );
    assert.equal(deletes().length, 1);
    assert.deepEqual(
      ids.map((id) => r.transport.recordings.references.has(id)),
      ids.map((_, i) => i >= 20),
    );
  } finally {
    await r.done();
  }
});

test('a row that went or changed since its list fails the delete before any delete command', async () => {
  const cases = [
    // Deleted elsewhere, for example in the Eufy app.
    (rows) => rows.splice(0, 1),
    // The HomeBase gave the record ID to a new recording.
    (rows) =>
      (rows[0] = record(rows[0].station_sn, rows[0].device_sn, 1, {
        start_time: `${DAY} 12:00:00`,
      })),
    (rows) => (rows[0] = { ...rows[0], storage_path: '/media/mmcblk0p1/Camera00/new.dat' }),
    (rows) => (rows[0] = { ...rows[0], end_time: `${DAY} 12:00:00` }),
    (rows) => (rows[0] = { ...rows[0], device_sn: 'OTHER-CAMERA' }),
    (rows) => (rows[0] = { ...rows[0], station_sn: 'OTHER-OWNER' }),
  ];
  for (const change of cases) {
    const { r, rows, recordings, recordOf, deletes } = await deleteRig(3);
    const observations = [];
    try {
      const first = recordings.find((recording) => recordOf.get(recording.id) === 1);
      const others = recordings.filter((recording) => recording !== first).map(({ id }) => id);
      change(rows);
      assert.deepEqual(
        await settled(
          r.transport.recordings.delete([first.id, ...others], {
            onObservation: (o) => observations.push(o),
          }),
        ),
        { code: 'recording_expired', remoteCode: undefined },
      );
      assert.equal(deletes().length, 0);
      assert.equal(only(observations).code, 'recording_expired');
      // Only the stale ID goes, and the sound session stays open.
      assert.equal(r.transport.recordings.references.has(first.id), false);
      assert.deepEqual(await r.transport.recordings.delete(others), { deleted: 2 });
      assert.equal(r.closes(), 0);
    } finally {
      await r.done();
    }
  }
});

test('a delete reads every day of its IDs before any delete command, and a changed row on one day blocks all', async () => {
  const DAY2 = '2026-10-16';
  const r = await rig('station');
  const rows = [
    record(r.owner, r.camera, 1),
    record(r.owner, r.camera, 2),
    record(r.owner, r.camera, 3, { start_time: `${DAY2} 10:00:03`, end_time: `${DAY2} 11:00:03` }),
  ];
  r.respond((entry) => {
    if (entry.json.payload.cmd === CommandType.CMD_DATABASE_QUERY_BY_DATE) r.reply(byDate(rows));
    else if (entry.json.payload.cmd === CommandType.CMD_DATABASE_DELETE) r.reply(deleteAnswer());
  });
  const kinds = () => r.sent.map((e) => e.json.payload.cmd);
  // The start dates of the day queries sent since `from`.
  const dates = (from) =>
    r.sent
      .slice(from)
      .filter((e) => e.json.payload.cmd === CommandType.CMD_DATABASE_QUERY_BY_DATE)
      .map((e) => e.json.payload.payload.start_date);
  try {
    const first = (await r.transport.recordings.list(r.owner, DAY)).recordings;
    const second = (await r.transport.recordings.list(r.owner, DAY2)).recordings;
    assert.deepEqual([first.length, second.length], [2, 1]);
    const [one] = first.filter((recording) => recording.start.endsWith('10:00:01'));
    // A changed row on the second day blocks the delete of the first day's row too.
    rows[2] = { ...rows[2], storage_path: '/media/mmcblk0p1/Camera00/new.dat' };
    let sent = r.sent.length;
    assert.deepEqual(await settled(r.transport.recordings.delete([one.id, second[0].id])), {
      code: 'recording_expired',
      remoteCode: undefined,
    });
    assert.deepEqual(kinds().slice(sent), [10006, 10006]);
    assert.deepEqual(dates(sent), ['20261015', '20261016']);
    assert.equal(r.transport.recordings.references.has(one.id), true);
    assert.equal(r.transport.recordings.references.has(second[0].id), false);
    assert.equal(r.closes(), 0);
    // With both days unchanged, both are read before the one delete command.
    const [again] = (await r.transport.recordings.list(r.owner, DAY2)).recordings;
    sent = r.sent.length;
    assert.deepEqual(await r.transport.recordings.delete([one.id, again.id]), { deleted: 2 });
    assert.deepEqual(kinds().slice(sent), [10006, 10006, 10001]);
    assert.deepEqual(dates(sent), ['20261015', '20261016']);
    assert.deepEqual(
      r.sent.at(-1).json.payload.payload.map((row) => row.id),
      [1, 3],
    );
  } finally {
    await r.done();
  }
});

test('a capped HomeBase 3 day is read again through 10011 before a delete', async () => {
  const r = await rig('station');
  const observations = [];
  try {
    const rows = day380(r, 150);
    station380(r, rows, { other: () => r.reply(deleteAnswer()) });
    const { value } = await listed(r, []);
    const target = value.recordings.find((recording) => recording.start === starts380([7])[0]);
    const sent = r.sent.length;
    assert.deepEqual(
      await r.transport.recordings.delete([target.id], {
        onObservation: (o) => observations.push(o),
      }),
      { deleted: 1 },
    );
    const commands = r.sent.slice(sent).map((e) => e.json.payload.cmd);
    assert.ok(commands.includes(10011));
    assert.equal(commands.at(-1), 10001);
    assert.equal(commands.filter((cmd) => cmd === 10001).length, 1);
    assert.deepEqual(r.sent.at(-1).json.payload.payload, [{ id: 7 }]);
    const observation = only(observations);
    assert.ok(observation.historyPages > 0);
    assert.equal(observation.pages.at(-1).command, 10001);
  } finally {
    await r.done();
  }
});

test('a delete answer without data confirms its command', async () => {
  const { r, recordings, deletes } = await deleteRig(1, (rr) => {
    const { data: _, ...answer } = deleteAnswer();
    rr.reply(answer);
  });
  try {
    assert.deepEqual(await r.transport.recordings.delete([recordings[0].id]), { deleted: 1 });
    assert.equal(deletes().length, 1);
    assert.equal(r.closes(), 0);
  } finally {
    await r.done();
  }
});

test('two lists give a row two IDs, and a delete with both sends the record once and drops both', async () => {
  const { r, recordings, deletes } = await deleteRig(2);
  try {
    const again = (await r.transport.recordings.list(r.owner, DAY)).recordings;
    const first = recordings[0];
    const same = again.find((recording) => recording.start === first.start);
    assert.notEqual(same.id, first.id);
    assert.deepEqual(await r.transport.recordings.delete([first.id, same.id]), { deleted: 1 });
    assert.equal(deletes()[0].json.payload.payload.length, 1);
    for (const id of [first.id, same.id])
      assert.deepEqual(await settled(r.transport.recordings.delete([id])), {
        code: 'recording_expired',
        remoteCode: undefined,
      });
  } finally {
    await r.done();
  }
});

test('a delete drops only the IDs of its own owner', async () => {
  const { r, recordings } = await deleteRig(2);
  try {
    const again = (await r.transport.recordings.list(r.owner, DAY)).recordings;
    const first = recordings[0];
    const same = again.find((recording) => recording.start === first.start);
    // Another owner's row with the same record ID.
    const { references } = r.transport.recordings;
    references.get(same.id).stationId = 'OTHER-OWNER';
    assert.deepEqual(await r.transport.recordings.delete([first.id]), { deleted: 1 });
    assert.equal(references.has(first.id), false);
    assert.equal(references.has(same.id), true);
  } finally {
    await r.done();
  }
});

test('a delete refuses an invalid selection and a standalone owner before any command', async () => {
  const { r, recordings, deletes } = await deleteRig(3);
  const observations = [];
  try {
    const [id, second, third] = recordings.map((recording) => recording.id);
    const tooMany = Array.from({ length: 101 }, (_, i) => `${id}-${i}`);
    const sparse = [id];
    sparse.length = 2;
    // Refused by its length before any copy.
    const huge = [];
    huge.length = 2 ** 32 - 1;
    // A copy by index ignores an iterator that yields other IDs than the array holds.
    const iterated = [id];
    iterated[Symbol.iterator] = function* () {
      yield* [id, second, third];
    };
    const empty = [id];
    empty[Symbol.iterator] = function* () {};
    // A length that is no integer.
    const odd = new Proxy([id], { get: (target, key) => (key === 'length' ? NaN : target[key]) });
    for (const ids of [[], [id, id], [id, 7], 'id', tooMany, sparse, huge, odd]) {
      observations.length = 0;
      assert.deepEqual(
        await settled(
          r.transport.recordings.delete(ids, { onObservation: (o) => observations.push(o) }),
        ),
        { code: 'invalid_recording_selection', remoteCode: undefined },
      );
      assert.equal(only(observations).stage, 'admission');
    }
    assert.deepEqual(await settled(r.transport.recordings.delete([id, 'unknown'])), {
      code: 'recording_expired',
      remoteCode: undefined,
    });
    // Both read their one element: the copy reaches the unknown-ID check with it.
    iterated[0] = empty[0] = 'unknown';
    for (const ids of [iterated, empty])
      assert.deepEqual(await settled(r.transport.recordings.delete(ids)), {
        code: 'recording_expired',
        remoteCode: undefined,
      });
    const { references } = r.transport.recordings;
    // IDs of two owners.
    references.get(second).stationId = 'OTHER-OWNER';
    assert.deepEqual(await settled(r.transport.recordings.delete([id, second])), {
      code: 'invalid_recording_selection',
      remoteCode: undefined,
    });
    // A camera the transport no longer admits.
    const row = references.get(third).row;
    references.get(third).row = { ...row, device_sn: 'UNKNOWN-CAMERA' };
    assert.deepEqual(await settled(r.transport.recordings.delete([id, third])), {
      code: 'unknown_camera',
      remoteCode: undefined,
    });
    // A record ID that is no safe integer.
    references.get(third).row = { ...row, record_id: 2 ** 53 };
    assert.deepEqual(await settled(r.transport.recordings.delete([id, third])), {
      code: 'invalid_recording',
      remoteCode: undefined,
    });
    assert.equal(r.sent.length, 1);
    assert.equal(deletes().length, 0);
    assert.equal(r.closes(), 0);
    // The length is read once: a list that later claims three IDs deletes the one it was checked with.
    let reads = 0;
    const growing = new Proxy([id, second, third], {
      get: (target, key) => (key === 'length' ? (++reads === 1 ? 1 : 3) : target[key]),
    });
    assert.deepEqual(await r.transport.recordings.delete(growing), { deleted: 1 });
    assert.equal(reads, 1);
    assert.equal(deletes()[0].json.payload.payload.length, 1);
  } finally {
    await r.done();
  }
  const s = await rig('standalone');
  try {
    s.respond(() => s.reply(byDate([record(s.owner, s.camera, 1)])));
    const [{ id }] = (await s.transport.recordings.list(s.owner, DAY)).recordings;
    const sent = s.sent.length;
    assert.deepEqual(await settled(s.transport.recordings.delete([id])), {
      code: 'operation_outside_hardware_scope',
      remoteCode: undefined,
    });
    assert.equal(s.sent.length, sent);
    assert.equal(s.closes(), 0);
  } finally {
    await s.done();
  }
});

test('a delete on a busy owner, or on one whose station has no delete command, sends nothing', async () => {
  let pending;
  const { r, recordings, deletes } = await deleteRig(2, (_rr, entry) => (pending = entry));
  try {
    const [id, second] = recordings.map((recording) => recording.id);
    const first = r.transport.recordings.delete([id]);
    await turns(10);
    assert.equal(deletes().length, 1);
    assert.deepEqual(await settled(r.transport.recordings.delete([second])), {
      code: 'station_busy',
      remoteCode: undefined,
    });
    assert.ok(pending);
    r.reply(deleteAnswer());
    assert.deepEqual(await first, { deleted: 1 });
    const sent = r.sent.length;
    const has = r.station.hasCommand.bind(r.station);
    r.station.hasCommand = (name) => name !== CommandName.StationDatabaseDelete && has(name);
    assert.deepEqual(await settled(r.transport.recordings.delete([second])), {
      code: 'operation_outside_hardware_scope',
      remoteCode: undefined,
    });
    assert.equal(r.sent.length, sent);
    assert.equal(r.transport.recordings.references.has(second), true);
  } finally {
    await r.done();
  }
});

test('the client passes deleteRecordings to the recordings of its transport unchanged', async () => {
  const calls = [];
  const client = Object.assign(Object.create(EufyMegaClient.prototype), {
    deviceTransport: async () => ({
      recordings: { delete: async (...args) => (calls.push(args), { deleted: 1 }) },
    }),
  });
  const signal = new AbortController().signal;
  const options = { signal, onObservation() {}, onProgress() {}, onLookup() {} };
  const { prototype } = EufyMegaClient;
  assert.deepEqual(await prototype.deleteRecordings.call(client, ['a'], signal), { deleted: 1 });
  await prototype.deleteRecordings.call(client, ['a', 'b'], options);
  assert.deepEqual(calls, [
    [['a'], signal],
    [['a', 'b'], options],
  ]);
});

// #415: real 10017 parser, preview IDs and the same mixed-account transport as the public API.
const previewRow = (r, id, patch) =>
  history(r.owner, r.camera, id, { device_type: 14, cipher_id: 7, ...patch });
const previewReply = (rows, code = 0) =>
  local([{ table_name: 'history_record_info', payload: rows }], code);

test('only preview references correct the T8010 JPEG geometry, without changing shared image bytes', async (t) => {
  const source = grayPreview();
  for (const kind of ['previews', 'station']) {
    const r = await rig(kind);
    t.after(() => r.done());
    const access = r.transport.recordings;
    const preview = kind === 'previews';
    r.respond(() =>
      r.reply(preview ? previewReply([previewRow(r, 1)]) : byDate([record(r.owner, r.camera, 1)])),
    );
    const { recordings } = await (preview
      ? access.previews(r.owner, DAY)
      : access.list(r.owner, DAY));
    r.station.downloadImage = (path) => r.station.emit('image download', r.station, path, source);
    const result = await access.thumbnail(recordings[0].id);
    if (preview) assert.deepEqual(result, grayPreview({ width: 640, height: 360 }));
    else assert.equal(result, source);
    assert.deepEqual(source, grayPreview());
    r.released();
  }
});

test('HomeBase 2 month markers, bounded local history and JPEG never grant playback or deletion', async (t) => {
  const r = await rig('previews');
  t.after(() => r.done());
  const client = Object.assign(Object.create(EufyMegaClient.prototype), {
    deviceTransport: async () => r.transport,
  });
  const api = EufyMegaClient.prototype;
  const reports = [];
  const { owner, camera } = r;
  r.respond((entry) => {
    r.ack(entry, 0);
    if (entry.json.payload.cmd === 10008) {
      r.reply(
        countByDate([
          { days: '20261015', count: 1 },
          { days: '20261016', count: 0 },
          { days: '20261101', count: 3 },
        ]),
      );
    } else {
      r.reply(
        previewReply([
          previewRow(r, 1, { start_time: DAY + ' 00:00:00' }),
          previewRow(r, 2, { start_time: DAY + ' 23:59:52', end_time: '2026-10-16 00:00:02' }),
          previewRow(r, 3, { device_sn: 'CAM_1' }),
          previewRow(r, 4, { device_sn: eufyCam.device_sn, station_sn: homeBase.device_sn }),
          previewRow(r, 5, { start_time: '2026-10-14 23:59:55' }),
          previewRow(r, 6, { start_time: '2026-10-16 00:00:00', end_time: '2026-10-16 00:00:20' }),
        ]),
      );
    }
  });
  assert.deepEqual(await api.recordingCalendar.call(client, owner, '2026-10'), [DAY]);
  const page = await api.listRecordingPreviews.call(client, owner, DAY, [camera], {
    onObservation: (o) => reports.push(o),
  });
  assert.equal(page.returned, 6);
  assert.equal(page.truncated, true);
  assert.deepEqual(
    page.recordings.map((x) => [x.stationId, x.deviceId, x.start, x.thumbnail]),
    [
      [owner, camera, DAY + 'T23:59:52', true],
      [owner, camera, DAY + 'T00:00:00', true],
    ],
  );
  assert.doesNotMatch(JSON.stringify(page), /cipher|storage_path|thumb_path|media\/|record_id/);
  const report = only(reports);
  assert.equal(report.operation, 'list');
  assert.equal(report.pages[0].command, 10017);
  assert.equal(report.rowClasses.cipherId, 6);
  assert.deepEqual(
    r.sent.map(
      ({
        json: {
          payload: { cmd, payload: p },
        },
      }) => [cmd, p.start_date, p.end_date, p.start_time],
    ),
    [
      [10008, '20261001', '20261101', undefined],
      [10017, '20261015', '20261016', '0'],
    ],
  );
  const id = page.recordings[0].id;
  const jpeg = Buffer.from([255, 216, 255, 1, 255, 217]);
  let images = 0;
  r.station.downloadImage = (path) => {
    images++;
    assert.equal(path, previewRow(r, 2).thumb_path);
    r.station.emit('image download', r.station, 'other', Buffer.from([0]));
    r.station.emit('image download', r.station, path, jpeg);
  };
  assert.deepEqual(await api.recordingThumbnail.call(client, id), jpeg);
  await assert.rejects(api.downloadRecording.call(client, id), { code: 'recording_expired' });
  await assert.rejects(api.deleteRecordings.call(client, [id]), { code: 'recording_expired' });
  assert.equal(r.transport.recordings.references.size, 0);
  assert.equal(r.sent.length, 2);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(15 * 60000);
  await assert.rejects(r.transport.recordings.thumbnail(id), { code: 'recording_expired' });
  assert.equal(images, 1);
  r.released();
});

for (const inclusive of [true, false]) {
  for (const size of [4, 20, 21, 40, 58]) {
    test(
      'HomeBase 2 reads ' +
        size +
        ' rows with ' +
        (inclusive ? 'inclusive' : 'exclusive') +
        ' cursor before camera filtering',
      async (t) => {
        const r = await rig('previews');
        t.after(() => r.done());
        const rows = Array.from({ length: size }, (_, i) =>
          previewRow(r, size - i, i < 20 ? { device_sn: 'CAM_1' } : {}),
        );
        r.respond((entry) => {
          const cursor = entry.json.payload.payload.start_time;
          const at = rows.findIndex((row) => row.start_time.replace(/\D/g, '') === cursor);
          assert.ok(cursor === '0' || at >= 0);
          const offset = cursor === '0' ? 0 : at + Number(!inclusive);
          r.reply(previewReply(rows.slice(offset, offset + 20)));
        });
        const page = await r.transport.recordings.previews(r.owner, DAY, [r.camera]);
        assert.equal(page.complete, false);
        assert.equal(page.truncated, true);
        assert.equal(page.returned, size);
        assert.equal(page.recordings.length, Math.max(0, size - 20));
        assert.equal(new Set(page.recordings.map((row) => row.start)).size, page.recordings.length);
        assert.ok(page.paging.rows.at(-1) < 20);
        assert.equal(page.paging.end, 'end_reached');
        assert.equal(r.sent.length, page.paging.rows.length);
        assert.ok(r.sent.every((e) => e.json.payload.cmd === 10017));
        if (size > 20) {
          const id = page.recordings[0].id;
          await assert.rejects(r.transport.recordings.delete([id]), { code: 'recording_expired' });
          await assert.rejects(r.transport.recordings.download(id), { code: 'recording_expired' });
        }
      },
    );
  }
}
for (const mode of [
  'repeat',
  'reordered',
  'changed',
  'boundary',
  'duplicate',
  'disconnect',
  'send failure',
  'rejected',
  'cancel',
  'timeout',
]) {
  test('HomeBase 2 paging stops safely on ' + mode, async (t) => {
    const r = await rig('previews');
    t.after(() => r.done());
    const rows = Array.from({ length: 25 }, (_, i) => previewRow(r, 25 - i));
    const controller = new AbortController();
    if (mode === 'timeout') {
      t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
      t.mock.method(r.station, 'close', async () => {});
    }
    let calls = 0;
    r.respond((entry) => {
      calls++;
      const cursor = entry.json.payload.payload.start_time;
      const at = rows.findIndex((row) => row.start_time.replace(/\D/g, '') === cursor);
      const answer = rows.slice(Math.max(0, at), Math.max(0, at) + 20);
      if (calls === 2) {
        if (mode === 'cancel' || mode === 'timeout') return;
        if (mode === 'repeat') return r.reply(previewReply(rows.slice(0, 20)));
        if (mode === 'rejected') return r.reply(previewReply([], -104));
        if (mode === 'reordered') answer.reverse();
        if (mode === 'changed') answer[1] = { ...answer[1], storage_path: '/media/other.dat' };
        if (mode === 'boundary') answer[2] = { ...answer[2], start_time: '2026-10-14 23:59:59' };
        if (mode === 'duplicate') answer[2] = { ...answer[2], record_id: rows[0].record_id };
      }
      if (calls === 1 && mode === 'send failure')
        r.station.databaseQueryLocalNewest = () => {
          throw Error();
        };
      if (calls === 2 && mode === 'disconnect') return r.station.emit('close', r.station);
      r.reply(previewReply(answer));
    });
    const events = [];
    const pending = r.transport.recordings.previews(r.owner, DAY, undefined, {
      signal: controller.signal,
      onObservation: (o) => events.push(o),
    });
    if (mode === 'cancel' || mode === 'timeout') {
      await turns();
      assert.equal(calls, 2);
      if (mode === 'cancel') {
        controller.abort();
        await assert.rejects(pending, { code: 'cancelled' });
        assert.equal(r.transport.recordings.previewReferences.size, 0);
        return;
      }
      t.mock.timers.tick(4999);
      await turns();
      assert.equal(r.station.close.mock.callCount(), 0);
      t.mock.timers.tick(2);
      await turns();
      assert.equal(r.station.close.mock.callCount(), 1);
    }
    const page = await pending;
    assert.equal(page.complete, false);
    assert.equal(page.truncated, true);
    assert.equal(page.recordings.length, 20);
    assert.equal(page.recordings.at(-1).start, DAY + 'T10:00:06');
    assert.equal(calls, mode === 'send failure' ? 1 : 2);
    if (mode === 'rejected') assert.equal(events[0].remoteCode, -104);
    if (mode === 'disconnect') assert.equal(events[0].code, 'device_disconnected');
    if (mode === 'timeout') {
      assert.equal(page.paging.end, 'timeout');
      assert.equal(r.station.close.mock.callCount(), 1);
      t.mock.timers.tick(899999);
      const again = await r.transport.recordings.previews(r.owner, DAY);
      assert.equal(again.paging.end, 'limit');
      assert.equal(calls, 3);
      t.mock.timers.tick(2);
      const retried = await r.transport.recordings.previews(r.owner, DAY);
      assert.equal(retried.returned, 25);
      assert.equal(calls, 5);
    }
  });
}
for (const mode of [
  'clock rollback',
  'storage order',
  'insert',
  'remove',
  'same second',
  'split group',
  'bad path',
  'bad end',
  'summary',
  'deadline',
  'owner',
]) {
  test('HomeBase 2 partial history: ' + mode, async (t) => {
    const r = await rig('previews');
    t.after(() => r.done());
    const day = mode === 'clock rollback' ? '2026-10-25' : DAY;
    const rows = Array.from({ length: 26 }, (_, i) =>
      previewRow(r, 26 - i, {
        start_time: day + ' 02:15:' + String(26 - i).padStart(2, '0'),
        end_time: day + ' 02:16:00',
      }),
    );
    if (mode === 'same second' || mode === 'split group') rows[19].start_time = rows[18].start_time;
    const reports = [];
    r.respond(() => {
      if (r.sent.length === 1) {
        r.reply(previewReply(rows.slice(0, 20)));
        return;
      }
      const next = rows.slice(mode === 'same second' || mode === 'split group' ? 17 : 18);
      if (mode === 'split group') next.splice(1, 1);
      if (mode === 'bad path') next[3].storage_path = '';
      if (mode === 'bad end') next[3].end_time = day + ' 00:00:00';
      if (mode === 'insert') rows.splice(5, 0, previewRow(r, 40));
      if (mode === 'remove') rows.splice(5, 1);
      if (mode === 'clock rollback') next[3].start_time = day + ' 02:15:59';
      if (mode === 'storage order') [next[2], next[3], next[4]] = [next[4], next[2], next[3]];
      if (mode === 'owner')
        return r.transport.recordings.invalidatePreviews((id) => id === r.camera);
      r.reply(previewReply(next));
    });
    const pending = r.transport.recordings.previews(r.owner, day, undefined, {
      onObservation: (o) => reports.push(o),
      previewFirstPageOnly: mode === 'summary',
      previewDeadline: mode === 'deadline' ? performance.now() + 100 : undefined,
    });
    if (mode === 'owner') {
      await assert.rejects(pending, { code: 'cancelled' });
      return;
    }
    const page = await pending;
    assert.equal(page.complete, false);
    assert.equal(page.truncated, true);
    const limit = ['summary', 'deadline'].includes(mode);
    const bad = ['bad path', 'bad end'].includes(mode);
    const changed = ['clock rollback', 'storage order', 'split group'].includes(mode);
    assert.equal(
      page.paging.end,
      limit ? 'limit' : bad ? 'rejected' : changed ? 'changed' : 'end_reached',
    );
    assert.equal(page.returned, limit || mode === 'split group' ? 20 : bad || changed ? 21 : 26);
    assert.equal(page.recordings.length, page.returned);
    assert.equal(r.sent.length, limit ? 1 : 2);
    assert.equal(reports[0].code === null, mode === 'summary' || page.paging.end === 'end_reached');
    assert.equal(r.closes(), 0);
  });
}
for (const mode of [
  'foreign first',
  'foreign later',
  'foreign overlap',
  'cursor ties',
  'admission',
  'inclusive switch',
  'exclusive switch',
]) {
  test('HomeBase 2 station traversal ' + mode, async (t) => {
    const r = await rig('previews');
    t.after(() => r.done());
    const rows = Array.from({ length: 45 }, (_, i) => previewRow(r, 45 - i));
    const index = { 'foreign first': 3, 'foreign later': 23, 'foreign overlap': 19 }[mode];
    if (index !== undefined)
      Object.assign(rows[index], { device_sn: 'REMOVED', device_type: 99, storage_path: '' });
    if (mode === 'cursor ties') rows[18].start_time = rows[17].start_time;
    const access = r.transport.recordings;
    r.respond((entry) => {
      const cursor = entry.json.payload.payload.start_time;
      const at = rows.findIndex((row) => row.start_time.replace(/\D/g, '') === cursor);
      const exclusive =
        mode === 'exclusive switch'
          ? r.sent.length === 2
          : mode === 'inclusive switch' && r.sent.length === 3;
      const offset = cursor === '0' ? 0 : at + Number(exclusive);
      if (mode === 'admission' && r.sent.length === 3)
        t.mock.method(access.connection, 'previewCameras', () => new Map());
      r.reply(previewReply(rows.slice(offset, offset + 20)));
    });
    const pending = access.previews(r.owner, DAY);
    if (mode === 'admission') {
      await assert.rejects(pending, { code: 'camera_media_unverified' });
      assert.equal(access.previewReferences.size, 0);
      return;
    }
    const page = await pending;
    if (mode.endsWith('switch')) {
      assert.equal(page.paging.end, 'changed');
      assert.equal(page.returned, mode === 'exclusive switch' ? 39 : 38);
      return;
    }
    assert.equal(page.paging.end, 'end_reached');
    assert.equal(page.returned, 45);
    assert.equal(page.recordings.length, index === undefined ? 45 : 44);
    assert.ok(page.recordings.every((row) => row.deviceId === r.camera));
    assert.equal(access.previewReferences.size, page.recordings.length);
  });
}
for (const [field, value] of Object.entries({
  record_id: 99,
  device_sn: 'OTHER_REMOVED',
  start_time: DAY + ' 10:00:07',
  end_time: DAY + ' 10:01:07',
})) {
  test('removed sibling overlap must keep its ' + field, async (t) => {
    const r = await rig('previews');
    t.after(() => r.done());
    const rows = Array.from({ length: 25 }, (_, i) => previewRow(r, 25 - i));
    rows[19].device_sn = 'REMOVED';
    r.respond(() => {
      if (r.sent.length === 1) return r.reply(previewReply(rows.slice(0, 20)));
      const next = rows.slice(18);
      next[1] = { ...next[1], [field]: value };
      r.reply(previewReply(next));
    });
    const page = await r.transport.recordings.previews(r.owner, DAY);
    assert.equal(page.paging.end, 'changed');
    assert.equal(page.returned, 20);
    assert.equal(page.recordings.length, 19);
  });
}

test('cursor timeout and owner invalidation are isolated per station', async (t) => {
  const a = await rig('previews'),
    b = await rig('previews');
  t.after(async () => {
    await a.done();
    await b.done();
  });
  const access = a.transport.recordings;
  const stations = new Map([
    ['A', a],
    ['B', b],
  ]);
  t.mock.method(access.connection, 'station', async (id) => stations.get(id).station);
  t.mock.method(access.connection, 'previewCameras', (id) => new Map([['CAM_' + id, 14]]));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [owner, r] of stations) {
    t.mock.method(r.station, 'close', async () => {});
    const rows = Array.from({ length: 25 }, (_, i) =>
      previewRow(r, 25 - i, { station_sn: owner, device_sn: 'CAM_' + owner }),
    );
    r.respond((entry) => {
      if (entry.json.payload.payload.start_time === '0') r.reply(previewReply(rows.slice(0, 20)));
      else if (r.sent.length > 2) r.reply(previewReply(rows.slice(18)));
    });
    const pending = access.previews(owner, DAY);
    await turns();
    assert.equal(r.sent.length, 2);
    t.mock.timers.tick(5001);
    assert.equal((await pending).paging.end, 'timeout');
  }
  for (const owner of stations.keys())
    assert.equal((await access.previews(owner, DAY)).paging.end, 'limit');
  access.invalidatePreviews((id) => id === 'A');
  assert.equal((await access.previews('A', DAY)).returned, 25);
  assert.equal((await access.previews('B', DAY)).paging.end, 'limit');
  assert.equal(a.sent.length, 5);
  assert.equal(b.sent.length, 4);
});
test('HomeBase 2 never treats a marked day without rows as complete', async (t) => {
  const r = await rig('previews');
  t.after(() => r.done());
  r.respond((e) =>
    r.reply(
      e.json.payload.cmd === 10008
        ? countByDate([{ days: '20261015', count: 1 }])
        : previewReply([]),
    ),
  );
  const api = r.transport.recordings;
  assert.deepEqual(await api.calendar(r.owner, '2026-10'), [DAY]);
  const page = await api.previews(r.owner, DAY);
  assert.deepEqual(page.recordings, []);
  assert.equal(page.complete, false);
  assert.equal(page.truncated, true);
  assert.equal(r.sent.length, 2);
});
test('HomeBase 2 bounds an endless sequence of advancing pages', async (t) => {
  const r = await rig('previews');
  t.after(() => r.done());
  let newest = 1800;
  r.respond(() => {
    r.reply(
      previewReply(
        Array.from({ length: 20 }, (_, i) => {
          const n = newest - i,
            time =
              DAY +
              ' 10:' +
              String(Math.floor(n / 60)).padStart(2, '0') +
              ':' +
              String(n % 60).padStart(2, '0');
          return previewRow(r, n, { start_time: time, end_time: time });
        }),
      ),
    );
    newest -= 18;
  });
  const page = await r.transport.recordings.previews(r.owner, DAY);
  assert.equal(page.paging.end, 'limit');
  assert.equal(page.complete, false);
  assert.equal(page.returned, 20 + 63 * 18);
  assert.equal(r.sent.length, 64);
});
test('HomeBase 2 marks a full newest page truncated before camera filtering', async (t) => {
  const r = await rig('previews');
  t.after(() => r.done());
  const { owner, camera } = r;
  const access = r.transport.recordings;
  r.respond(() =>
    r.reply(
      previewReply(
        Array.from({ length: 20 }, (_, i) =>
          previewRow(r, i, {
            thumb_path:
              ['/media/dir/../other.jpg', '/media/dir/clip.dat', 'https://example.invalid/a.jpg'][
                i
              ] ?? '',
          }),
        ),
      ),
    ),
  );
  assert.deepEqual(await access.previews(owner, DAY, ['CAM_1']), {
    recordings: [],
    returned: 20,
    complete: false,
    paging: { rows: [20], advances: 0, end: 'changed' },
    truncated: true,
  });
  const all = await access.previews(owner, DAY);
  assert.equal(all.recordings.length, 20);
  assert.equal(all.truncated, true);
  assert.ok(all.recordings.every((x) => x.deviceId === camera && !x.thumbnail));
  await assert.rejects(access.thumbnail(all.recordings[0].id), { code: 'thumbnail_unavailable' });
  assert.equal(r.sent.length, 2);
});

test('preview admission rejects mixed owners, full lists, invalid days and concurrent work before sending', async (t) => {
  const r = await rig('previews');
  t.after(() => r.done());
  const { owner, camera } = r;
  const access = r.transport.recordings;
  assert.equal(r.transport.cameraCapabilities(eufyCam.device_sn).recordings.available, true);
  assert.equal(
    r.transport.cameraCapabilities(eufyCam.device_sn).recordingPreviews.available,
    false,
  );
  await assert.rejects(access.previews(owner, DAY, [camera, eufyCam.device_sn]), {
    code: 'invalid_camera_filter',
  });
  await assert.rejects(access.previews(homeBase.device_sn, DAY), {
    code: 'camera_media_unverified',
  });
  await assert.rejects(access.previews(owner, '2026-02-29'), { code: 'invalid_recording_date' });
  await assert.rejects(access.list(owner, DAY), { code: 'camera_media_unverified' });
  assert.equal(r.sent.length, 0);
  const signal = new AbortController();
  const waiting = access.previews(owner, DAY, undefined, signal.signal);
  await turns();
  await assert.rejects(access.calendar(owner, '2026-10'), { code: 'station_busy' });
  await assert.rejects(access.previews(owner, DAY), { code: 'station_busy' });
  assert.equal(r.sent.length, 1);
  signal.abort();
  await assert.rejects(waiting, { code: 'cancelled' });
  assert.equal(access.busy(owner), false);
  assert.equal(r.closes(), 1);
  r.released();
});

test('HomeBase 2 rejects malformed pages atomically and invalidates previews on camera removal', async (t) => {
  for (const [code, build] of [
    [
      'invalid_recording',
      (r) => previewReply([previewRow(r, 1), previewRow(r, 2, { station_sn: homeBase.device_sn })]),
    ],
    ['invalid_recording', (r) => previewReply([previewRow(r, 1, { storage_path: '' })])],
    ['invalid_recording', (r) => previewReply([previewRow(r, 1, { device_type: 31 })])],
    [
      'invalid_recording_date',
      (r) => previewReply([previewRow(r, 1, { end_time: DAY + ' 00:00:00' })]),
    ],
    [
      'invalid_history_page',
      (r) => previewReply(Array.from({ length: 21 }, (_, i) => previewRow(r, i))),
    ],
    ['history_rejected', () => previewReply([], -1)],
  ]) {
    const r = await rig('previews');
    try {
      r.respond(() => r.reply(build(r)));
      await assert.rejects(r.transport.recordings.previews(r.owner, DAY), { code });
      assert.equal(r.transport.recordings.previewReferences.size, 0);
      assert.equal(r.transport.recordings.busy(r.owner), false);
    } finally {
      await r.done();
    }
  }
  const r = await rig('previews');
  t.after(() => r.done());
  r.respond(() => r.reply(previewReply([previewRow(r, 1)])));
  const access = r.transport.recordings;
  const page = await access.previews(r.owner, DAY);
  const inventory = discover(owners.previews.rows.filter((d) => d.device_sn !== r.camera));
  await r.transport.load(inventory.raw, inventory);
  assert.equal(access.previewReferences.size, 0);
  await assert.rejects(access.thumbnail(page.recordings[0].id), { code: 'recording_expired' });
});

test('a picture with the same record number cannot relabel a foreign history row', async (t) => {
  const r = await rig('previews');
  t.after(() => r.done());
  r.respond(() =>
    r.reply(
      local([
        { table_name: 'record_crop_picture_info', payload: [picture(r.owner, r.camera, 1)] },
        { table_name: 'history_record_info', payload: [previewRow(r, 1, { device_sn: 'CAM_1' })] },
      ]),
    ),
  );
  const page = await r.transport.recordings.previews(r.owner, DAY, [r.camera]);
  assert.equal(page.recordings.length, 0);
  assert.equal(r.transport.recordings.previewReferences.size, 0);
});

test('ambiguous history IDs cannot collapse a local page into one apparently valid preview', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await rig('previews');
  t.after(() => r.done());
  r.respond(() =>
    r.reply(previewReply([previewRow(r, 1), previewRow(r, 1, { device_sn: 'CAM_1' })])),
  );
  const waiting = settled(r.transport.recordings.previews(r.owner, DAY));
  await turns();
  t.mock.timers.tick(15001);
  assert.equal((await waiting).code, 'device_request_timeout');
  assert.equal(r.unhandled[0]?.reason, 'parse_error');
  assert.equal(r.transport.recordings.previewReferences.size, 0);
  r.released();
});

test('a pending HomeBase 2 diagnostic read never reserves recording history', async (t) => {
  const client = new EufyMegaClient(
    cloudFixture({ inventory: activeHomeBase2Inventory() }).options,
  );
  await client.connect();
  await client.discoverDevices();
  const r = await rig('previews', { client });
  t.after(() => r.done());
  r.station.getCameraInfo = () => {};
  const read = client.refreshStationState(r.owner, undefined, { diagnosticsOnly: true });
  r.respond(() => r.reply(previewReply([previewRow(r, 1)])));
  const page = await client.listRecordingPreviews(r.owner, DAY, [r.camera]);
  assert.equal(page.recordings.length, 1);
  r.station.p2pSession.emit('camera info', { params: [] });
  await read;
});

test('public discovery revokes removed cameras even when the next transport load sees them again', async (t) => {
  const rows = activeHomeBase2Inventory();
  const client = new EufyMegaClient(cloudFixture({ inventory: rows }).options);
  await client.connect();
  await client.discoverDevices();
  const r = await rig('previews', { client });
  t.after(() => r.done());
  r.respond(() => r.reply(previewReply([previewRow(r, 1)])));
  const page = await client.listRecordingPreviews(r.owner, DAY, [r.camera]);
  const id = page.recordings[0].id;
  let reads = 0;
  r.station.downloadImage = (path) => {
    reads++;
    r.station.emit('image download', r.station, path, Buffer.from([255, 216, 255]));
  };
  await client.discoverDevices();
  await client.recordingThumbnail(id);
  const camera = rows.shift();
  assert.equal(camera.device_sn, r.camera);
  await client.discoverDevices();
  rows.unshift(camera);
  await client.discoverDevices();
  await assert.rejects(client.recordingThumbnail(id), { code: 'recording_expired' });
  assert.equal(reads, 1);

  r.respond(() => {});
  const pending = settled(client.listRecordingPreviews(r.owner, DAY, [r.camera]));
  await turns();
  assert.equal(r.sent.length, 2);
  rows.shift();
  await client.discoverDevices();
  r.reply(previewReply([previewRow(r, 2)]));
  assert.equal((await pending).code, 'cancelled');
  assert.equal(r.transport.recordings.previewReferences.size, 0);
  r.released();
});

test('preview history and calendar rejections carry only safe integer remote codes', async () => {
  for (const [result, expected] of [
    ['SYNTHETIC', undefined],
    [1.5, undefined],
    [Number.MAX_SAFE_INTEGER + 1, undefined],
    [-4, -4],
  ]) {
    for (const calendar of [true, false]) {
      const r = await rig('previews');
      try {
        r.respond(() => r.reply(calendar ? countByDate([], result) : previewReply([], result)));
        const access = r.transport.recordings;
        const code = calendar ? 'calendar_rejected' : 'history_rejected';
        await assert.rejects(
          calendar ? access.calendar(r.owner, '2026-10') : access.previews(r.owner, DAY),
          {
            code,
            remoteCode: expected,
            message: expected === undefined ? code : code + ' (' + expected + ')',
          },
        );
      } finally {
        await r.done();
      }
    }
  }
});

test('discovery that replaces the inventory while loading a transport blocks stale preview admission', async (t) => {
  const rows = activeHomeBase2Inventory();
  const client = new EufyMegaClient(cloudFixture({ inventory: rows }).options);
  await client.connect();
  await client.discoverDevices();
  const r = await rig('previews', { client });
  t.after(() => r.done());
  r.respond(() => r.reply(previewReply([previewRow(r, 1)])));
  await client.discoverDevices();
  const load = r.transport.load.bind(r.transport);
  t.mock.method(
    r.transport,
    'load',
    async (...args) => {
      await load(...args);
      assert.equal(rows.shift().device_sn, r.camera);
      await client.discoverDevices();
    },
    { times: 1 },
  );
  await assert.rejects(client.listRecordingPreviews(r.owner, DAY, [r.camera]), {
    code: 'devices_busy',
  });
  assert.equal(r.sent.length, 0);
  assert.equal(r.transport.recordings.previewReferences.size, 0);
  await assert.rejects(client.listRecordingPreviews(r.owner, DAY, [r.camera]), {
    code: 'invalid_camera_filter',
  });
  assert.equal(r.sent.length, 0);
});

// #550. The real discovery, local history and binary parsers, with a synthetic
// recording service and no network or private media.
async function playbackRig(t, homeBase2Deletion = false) {
  const inventory = [...activeHomeBase2Inventory(), homeBase, eufyCam];
  const owner = inventory[3];
  owner.member.admin_user_id = 'fixture-user';
  owner.p2p_did = 'SYNTHETIC-000004-ABCDE';
  const f = cloudFixture({ inventory }),
    client = new EufyMegaClient({ ...f.options, homeBase2Playback: true, homeBase2Deletion });
  await client.connect();
  await client.discoverDevices();
  const r = await rig('previews', { client });
  t.after(() => r.done());
  const sample = sampleFrames(),
    requests = [];
  r.station.getCameraInfo = () => r.station.emit('camera info params', r.station, []);
  const reportKey = (id, station = r.station) => {
    const session = station.p2pSession;
    session.setConnectionType(P2PConnectionType.ONLY_LOCAL);
    const data = Buffer.alloc(20);
    data.writeUInt16LE(id);
    session.handleDataControl({
      commandId: CommandType.CMD_GATEWAYINFO,
      channel: 0,
      signCode: 0,
      type: 0,
      seqNo: 0,
      dataType: P2PDataType.CONTROL,
      data,
    });
  };
  const credentials = async (id, station = r.station) => {
    reportKey(id, station);
    await turns();
    assert.equal(station.getRecordingKeyId(), id);
  };
  await credentials(19);
  const row = (id, patch = {}) =>
    previewRow(r, id, {
      account: owner.member.admin_user_id,
      cipher_id: 0x08000013,
      storage_path: '/media/mmcblk0p1/Camera00/202610151000' + String(id).padStart(2, '0') + '.dat',
      ...patch,
    });
  const list = async (...rows) => {
    r.respond(() => r.reply(previewReply(rows.length ? rows : [row(1)])));
    return (await client.listRecordingPreviews(r.owner, DAY, [r.camera])).recordings;
  };
  client.cloud.recordingKey = async (station, camera, key, signal) => {
    requests.push([station.device_sn, camera.device_sn, key, signal.aborted]);
    return sample.owner;
  };
  return { ...r, client, inventory, sample, requests, credentials, reportKey, row, list };
}

test('HomeBase 2 playback requires its own reference, current session, owner, channel and exact local history', async (t) => {
  const r = await playbackRig(t);
  const { client, requests, row } = r;
  assert.equal((await client.getCameraCapabilities(r.camera)).recordingPlayback.available, true);
  const hb3 = await client.getCameraCapabilities(eufyCam.device_sn);
  assert.equal(hb3.recordingPlayback.available, false);
  assert.equal(hb3.recordings.available, true);
  const other = [
    { cipher_id: 19 },
    { cipher_id: 0x09000013 },
    { cipher_id: 0x08000113 },
    { cipher_id: 0x08000014 },
    { account: 'other' },
    { has_lock: 1 },
    { storage_cloud: 1 },
    { storage_type: 2 },
    { storage_path: '/media/mmcblk0p1/Camera01/20261015100010.dat' },
    { storage_path: '/media/mmcblk0p1/Camera00/20261015100059.dat' },
    { storage_path: '/media/mmcblk0p1/Camera00/../Camera01/20261015100012.dat' },
    { storage_path: '/media/mmcblk0p2/Camera00/20261015100013.dat' },
  ];
  r.respond(() => r.reply(previewReply([row(1), ...other.map((p, i) => row(i + 2, p))])));
  const reports = [];
  const { recordings: rows } = await client.listRecordingPreviews(r.owner, DAY, [r.camera], {
    onObservation: (observation) => reports.push(observation),
  });
  assert.equal(rows.length, other.length + 1);
  // The station names the file, so another file time or a cloud copy does not block playback.
  assert.deepEqual(
    rows.filter((x) => x.playbackId).map((x) => x.start.slice(-2)),
    ['11', '08', '01'],
  );
  only(reports, { path: 3, account: 1, storage: 1, locked: 1, key: 4 });
  const selected = rows.at(-1);
  assert.ok(selected.playbackId && selected.id !== selected.playbackId);
  assert.ok(!JSON.stringify(selected).includes('mmcblk'));
  const expired = { code: 'recording_expired' };
  await assert.rejects(client.downloadRecording(selected.id), expired);
  await assert.rejects(client.recordingThumbnail(selected.playbackId), expired);
  await assert.rejects(client.deleteRecordings([selected.playbackId]), expired);
  await r.credentials(20);
  assert.equal((await r.list())[0].playbackId, undefined);
  await assert.rejects(client.downloadRecording(selected.playbackId), expired);
  assert.deepEqual(requests, []);
  r.released();
});

for (const scenario of [
  'success',
  'authentication',
  'frame channel',
  'announcement channel',
  'finish channel',
])
  test('HomeBase 2 selected transfer checks ' + scenario, async (t) => {
    const r = await playbackRig(t);
    // Send the station's path unchanged, even if its file time and row time differ.
    const source = r.row(1, { storage_path: r.row(2).storage_path, storage_cloud: 1 });
    const [selected] = await r.list(source);
    const frame = plainFrame();
    const data = r.sample.video(frame);
    const corrupt = scenario !== 'success';
    if (scenario === 'authentication') data[data.length - 1] ^= 1;
    let sent = 0,
      stops = 0;
    r.station.cancelDownload = (camera) => {
      stops++;
      setImmediate(() =>
        r.station.emit('command result', r.station, {
          command_type: CommandType.CMD_DOWNLOAD_CANCEL,
          channel: camera.getChannel(),
          return_code: 0,
        }),
      );
    };
    r.session.sendCommandWithString = (command) => {
      assert.equal(command.commandType, 1024);
      assert.equal(command.channel, 0);
      assert.equal(command.strValue, source.storage_path);
      assert.equal(command.strValueSub, 'fixture-user');
      sent++;
      setImmediate(() => {
        r.session.currentMessageState[P2PDataType.BINARY].p2pStreamChannel = 0;
        announce(r, data.length, scenario === 'announcement channel' ? 1 : 0);
        if (scenario === 'announcement channel') return;
        const packet = datagram(P2PDataTypeHeader.BINARY, 0, CommandType.CMD_VIDEO_FRAME, data, 19);
        packet[8 + 10] = 8;
        if (scenario === 'frame channel') packet[8 + 12] = 1;
        r.session.handleMsg(packet, { address: '192.0.2.1', port: 32108 });
        if (!corrupt || scenario === 'finish channel')
          finish(r, scenario === 'finish channel' ? 1 : 0);
      });
    };
    const observations = [];
    const pending = r.client.downloadRecording(selected.playbackId, {
      onObservation: (o) => observations.push(o),
    });
    if (corrupt) {
      await assert.rejects(pending, { code: 'download_rejected' });
      assert.equal(stops, 1);
    } else {
      const x = await within(pending, 1500),
        chunks = [];
      const end = new Promise((resolve) => x.video.once('end', resolve));
      x.video.on('data', (v) => chunks.push(v));
      x.audio.resume();
      assert.deepEqual(await x.completed, { complete: true, bytes: 30 });
      await end;
      assert.deepEqual(Buffer.concat(chunks), frame.subarray(22));
      assert.equal(stops, 0);
    }
    assert.equal(sent, 1);
    assert.deepEqual(r.requests, [[r.owner, r.camera, 19, false]]);
    assert.equal(r.session.recordingDecoder, undefined);
    const observation = only(observations);
    assert.ok(!JSON.stringify(observation).includes(selected.playbackId));
    assert.equal(observation.transfer.signCode, null);
    assert.equal(observation.transfer.videoFrames, scenario === 'announcement channel' ? 0 : 1);
    r.released();
  });

test('HomeBase 2 playback is revoked by discovery while waiting for the selected key', async (t) => {
  const r = await playbackRig(t);
  const [selected] = await r.list();
  const { promise, resolve } = Promise.withResolvers();
  const gate = Promise.withResolvers();
  r.client.cloud.recordingKey = async (_owner, _cam, _id, signal) => {
    resolve(signal);
    await gate.promise;
    return r.sample.owner;
  };
  let sends = 0;
  r.session.sendCommandWithString = () => sends++;
  const pending = r.client.downloadRecording(selected.playbackId);
  const signal = await promise;
  await assert.rejects(r.client.downloadRecording(selected.playbackId), { code: 'station_busy' });
  r.inventory[3].main_sw_version = 'unverified';
  await r.client.discoverDevices();
  assert.equal(signal.aborted, true);
  gate.resolve();
  await assert.rejects(pending, { code: 'cancelled' });
  assert.equal(sends, 0);
  assert.equal(r.session.recordingDecoder, undefined);
  assert.equal(r.transport.recordings.playbackReferences.size, 0);
});

test('HomeBase 2 primary recording key selection is isolated from additional live connections', async (t) => {
  const r = await playbackRig(t);
  const extra = await r.transport.createExtraStation(r.owner);
  extra.p2pSession.sendMessage = async () => {};
  extra.p2pSession.connected = true;
  try {
    await r.credentials(20, extra);
    assert.equal(r.station.getRecordingKeyId(), 19);
    const rows = await r.list(r.row(1), r.row(2, { cipher_id: 0x08000014 }));
    assert.equal(rows[0].playbackId, undefined);
    assert.ok(rows[1].playbackId);
  } finally {
    extra.p2pSession.connected = false;
    await extra.dispose();
  }
});

for (const reason of ['expiry', 'key change', 'disconnect'])
  test('HomeBase 2 key request revalidates the selection after ' + reason, async (t) => {
    const r = await playbackRig(t);
    const [selected] = await r.list();
    let requests = 0;
    r.client.cloud.recordingKey = async (_owner, _cam, _id, _signal, check) => {
      if (reason === 'expiry')
        r.transport.recordings.playbackReferences.get(selected.playbackId).expires = 0;
      if (reason === 'key change') await r.credentials(20);
      if (reason === 'disconnect') r.station.emit('close', r.station);
      check();
      requests++;
      return r.sample.owner;
    };
    await assert.rejects(r.client.downloadRecording(selected.playbackId), {
      code: reason === 'disconnect' ? 'cancelled' : 'recording_expired',
    });
    assert.equal(requests, 0);
  });

test('HomeBase 2 ignores superseded gateway replies and callbacks from an earlier connection', async (t) => {
  const r = await playbackRig(t);
  for (const latest of [0, 256]) {
    r.reportKey(19);
    r.reportKey(latest);
    await turns();
    assert.equal(r.station.getRecordingKeyId(), undefined);
    assert.equal((await r.list())[0].playbackId, undefined);
  }
  r.reportKey(19);
  r.session.connectionGeneration++;
  await turns();
  assert.equal(r.station.getRecordingKeyId(), undefined);
  assert.deepEqual(r.requests, []);
});

test('native recording diagnostics count rejected and late video but never expose its sign byte', async (t) => {
  const r = await playbackRig(t),
    session = r.session;
  const send = () =>
    session.handleDataBinaryAndVideo({
      dataType: P2PDataType.BINARY,
      commandId: CommandType.CMD_VIDEO_FRAME,
      channel: 1,
      mediaVersion: 8,
      signCode: 19,
      data: plainFrame(),
    });
  session.beginTransferCounts();
  let failures = 0;
  session.setRecordingDecoder({
    channel: 0,
    decode: () => assert.fail('wrong channel'),
    failed: () => failures++,
  });
  send();
  send();
  assert.equal(failures, 1);
  const rejected = session.endTransferCounts();
  assert.equal(rejected.videoFrames, 2);
  assert.equal(rejected.binaryMessages, 2);
  session.beginTransferCounts();
  session.setRecordingDecoder();
  session.currentMessageState[P2PDataType.BINARY].invalidStream = false;
  send();
  const late = session.endTransferCounts();
  assert.equal(late.videoFrames, 1);
  assert.equal(late.signCode, null);
});

test('HomeBase 2 rows that share a file with a refused or unread row stay preview-only', async (t) => {
  const r = await playbackRig(t);
  const path = '/media/mmcblk0p1/Camera00/20261015100002.dat';
  const playable = (rows) => rows.filter((x) => x.playbackId).map((x) => x.start.slice(-2));
  for (const patch of [
    { has_lock: 1 },
    { account: 'other' },
    { storage_type: 2 },
    { cipher_id: 0x08000014 },
    { device_sn: 'another-camera' },
  ])
    assert.deepEqual(playable(await r.list(r.row(1, { storage_path: path }), r.row(2, patch))), []);
  assert.deepEqual(playable(await r.list(r.row(1, { storage_path: path }), r.row(2))), [
    '02',
    '01',
  ]);
  // An interrupted list can hide another row of the same file.
  const rows = Array.from({ length: 20 }, (_, i) =>
    r.row(40 - i, i === 5 ? { storage_path: path } : {}),
  );
  let reads = 0;
  r.respond(() => {
    // The second page does not overlap the first.
    r.reply(previewReply(++reads === 1 ? rows : [r.row(3)]));
  });
  const reports = [];
  const page = await r.client.listRecordingPreviews(r.owner, DAY, [r.camera], {
    onObservation: (observation) => reports.push(observation),
  });
  assert.equal(reads, 2);
  assert.equal(page.paging.end, 'changed');
  assert.equal(page.recordings.length, 20);
  assert.ok(!playable(page.recordings).includes('35'));
  assert.equal(playable(page.recordings).length, 19);
  assert.deepEqual(reports[0].previewOnly, { path: 1, account: 0, storage: 0, locked: 0, key: 0 });
});

test('HomeBase 2 checks every answer for file conflicts before dropping overlap or an invalid page', async (t) => {
  const r = await playbackRig(t, true);
  const page = async (pages) => {
    const reports = [];
    let reads = 0;
    r.respond(() => r.reply(previewReply(pages[reads++])));
    const result = await r.client.listRecordingPreviews(r.owner, DAY, [r.camera], {
      onObservation: (o) => reports.push(o),
    });
    assert.equal(reads, pages.length);
    const find = (second) => result.recordings.find((x) => x.start.endsWith(':' + second));
    return { find, counts: reports[0].previewOnly, end: result.paging.end };
  };
  const rows = Array.from({ length: 42 }, (_, i) => r.row(50 - i));
  const first = rows.slice(0, 20);
  const second = rows.slice(18, 38);
  const last = rows.slice(36);
  // A repeated row is one recording. Identical overlap must remain deletable.
  const clean = await page([first, second, last]);
  assert.ok(clean.find('32').playbackId && clean.find('32').deletionId);
  // An unsupported camera acquires a selected file path only on the overlap.
  const foreign = { ...first[19], device_sn: 'REMOVED', device_type: 99 };
  const target = { ...first[0], storage_path: r.row(51).storage_path };
  const alias = await page([
    [target, ...first.slice(1, 19), foreign],
    [second[0], { ...foreign, storage_path: target.storage_path }, ...second.slice(2)],
    last,
  ]);
  assert.equal(alias.end, 'end_reached');
  assert.equal(alias.find('50').deletionId, undefined);
  assert.equal(alias.find('50').playbackId, undefined);
  assert.ok(alias.find('49').deletionId);
  // One shared file becomes locked on a repeated row.
  const changed = await page([
    first,
    [
      { ...second[0], has_lock: 1 },
      second[1],
      { ...second[2], storage_path: second[0].storage_path },
    ],
  ]);
  assert.equal(changed.end, 'end_reached');
  assert.equal(changed.find('32').playbackId, undefined);
  assert.equal(changed.find('30').playbackId, undefined);
  assert.equal(changed.counts.locked, 2);
  // A continuation that fails the overlap test is not a source of new grants.
  // Its lock still blocks the retained file, even if the file time was exact.
  const partial = await page([
    [{ ...first[0], storage_cloud: 1 }, ...first.slice(1)],
    [r.row(2, { has_lock: 1, storage_path: first[0].storage_path })],
  ]);
  assert.equal(partial.end, 'changed');
  assert.equal(partial.find('50').playbackId, undefined);
  assert.equal(partial.counts.locked, 1);
  assert.ok(partial.find('49').playbackId);
  const incomplete = await page([
    [{ ...first[0], storage_cloud: 1 }, ...first.slice(1)],
    [r.row(2)],
  ]);
  assert.equal(incomplete.find('50').playbackId, undefined);
  assert.equal(incomplete.counts.storage, 1);
  // A changed identity or an oversized continuation cannot establish file ownership.
  const moved = await page([
    first,
    [{ ...second[0], storage_path: r.row(51).storage_path }, second[1]],
  ]);
  assert.equal(moved.find('32').playbackId, undefined);
  assert.equal(moved.counts.path, 1);
  const oversized = await page([first, rows.slice(18, 39)]);
  assert.equal(oversized.end, 'rejected');
  assert.equal(oversized.counts.path, 20);
  // The repeated row itself gains a cloud copy, precluding a delete.
  const cloud = await page([first, [{ ...second[0], storage_cloud: 1 }, second[1]]]);
  assert.equal(cloud.find('32').deletionId, undefined);
  assert.ok(cloud.find('32').playbackId);
});

test('HomeBase 2 revokes earlier grants when a later list reveals a conflicting file', async (t) => {
  const r = await playbackRig(t, true);
  const target = r.row(50, { storage_path: r.row(51).storage_path });
  const clean = r.row(49);
  const [old, keep] = await r.list(target, clean);
  assert.ok(old.playbackId && old.deletionId && keep.playbackId && keep.deletionId);
  const foreign = r.row(31, { device_sn: 'REMOVED', device_type: 99 });
  const first = [target, clean, ...Array.from({ length: 17 }, (_, i) => r.row(48 - i)), foreign];
  let reads = 0;
  r.respond(() =>
    r.reply(
      previewReply(
        ++reads === 1
          ? first
          : [first[18], { ...foreign, has_lock: 1, storage_path: target.storage_path }],
      ),
    ),
  );
  const next = await r.client.listRecordingPreviews(r.owner, DAY, [r.camera]);
  assert.equal(next.paging.end, 'end_reached');
  assert.equal(next.recordings[0].playbackId, undefined);
  assert.equal(next.recordings[0].deletionId, undefined);
  const access = r.transport.recordings;
  assert.ok(access.playbackReferences.has(keep.playbackId));
  assert.ok(access.deletions.has(keep.deletionId));
  assert.ok(access.previewReferences.has(old.id));
  const before = r.sent.length;
  assert.equal(access.deletions.has(old.deletionId), false);
  assert.equal(access.playbackReferences.has(old.playbackId), false);
  assert.equal((await r.client.deleteHomeBase2Recording(old.deletionId)).reason, 'expired');
  await assert.rejects(r.client.downloadRecording(old.playbackId), { code: 'recording_expired' });
  assert.equal(r.sent.length, before);
  assert.deepEqual(r.requests, []);
});

for (const change of ['end time', 'file', 'oversized page'])
  test('HomeBase 2 revokes an earlier shared file on conflicting overlap: ' + change, async (t) => {
    const r = await playbackRig(t, true);
    const target = r.row(50, { storage_path: r.row(32).storage_path });
    const [old, keep] = await r.list(target, r.row(49));
    assert.ok(old.playbackId && old.deletionId && keep.playbackId && keep.deletionId);
    const first = [target, ...Array.from({ length: 19 }, (_, i) => r.row(49 - i))];
    const next =
      change === 'oversized page'
        ? Array.from({ length: 21 }, (_, i) => r.row(32 - i))
        : [
            r.row(
              32,
              change === 'file'
                ? { storage_path: r.row(52).storage_path }
                : { end_time: DAY + ' 11:03:00' },
            ),
            r.row(31),
          ];
    let reads = 0;
    r.respond(() => r.reply(previewReply(++reads === 1 ? first : next)));
    const page = await r.client.listRecordingPreviews(r.owner, DAY, [r.camera]);
    assert.equal(reads, 2);
    assert.equal(page.recordings[0].playbackId, undefined);
    const access = r.transport.recordings;
    assert.ok(access.previewReferences.has(old.id));
    if (change !== 'oversized page') {
      assert.ok(access.playbackReferences.has(keep.playbackId));
      assert.ok(access.deletions.has(keep.deletionId));
    }
    assert.equal(access.deletions.has(old.deletionId), false);
    assert.equal(access.playbackReferences.has(old.playbackId), false);
    await assert.rejects(r.client.downloadRecording(old.playbackId), { code: 'recording_expired' });
    assert.deepEqual(r.requests, []);
  });

for (const order of ['deletion preflight', 'new list'])
  test(
    'A changed recording time revokes every playback ID for the same file: ' + order,
    async (t) => {
      const r = await playbackRig(t, true);
      const target = r.row(20);
      const alias = r.row(19, { storage_path: target.storage_path });
      const [keep] = await r.list(r.row(21));
      const [first, second] = order === 'deletion preflight' ? [alias, target] : [target, alias];
      const [before] = await r.list(first);
      const [after] = await r.list(second);
      assert.ok(before.playbackId && after.playbackId && after.deletionId);
      const access = r.transport.recordings;
      assert.ok(access.playbackReferences.has(before.playbackId));
      const changed = { ...target, end_time: DAY + ' 11:03:00' };
      if (order === 'deletion preflight') {
        let reads = 0;
        r.respond(({ json }) => {
          const { transaction, cmd } = json.payload;
          assert.equal(cmd, 10017);
          reads++;
          r.reply({ ...previewReply([changed]), transaction });
        });
        const result = await r.client.deleteHomeBase2Recording(after.deletionId);
        assert.equal(result.reason, 'changed');
        assert.equal(result.sends, 0);
        assert.equal(reads, 1);
      } else {
        const [fresh] = await r.list(changed);
        assert.ok(fresh.playbackId && fresh.deletionId);
      }
      for (const row of [before, after]) {
        assert.equal(access.playbackReferences.has(row.playbackId), false);
        await assert.rejects(r.client.downloadRecording(row.playbackId), {
          code: 'recording_expired',
        });
        assert.ok(access.previewReferences.has(row.id));
      }
      assert.ok(access.playbackReferences.has(keep.playbackId));
      assert.ok(access.deletions.has(keep.deletionId));
      assert.deepEqual(r.requests, []);
    },
  );

test('HomeBase 2 counts a missing station key only with eligible opt-in playback', async (t) => {
  const r = await playbackRig(t);
  const off = await rig('previews');
  t.after(() => off.done());
  r.reportKey(0);
  await turns();
  assert.equal(r.station.getRecordingKeyId(), undefined);
  assert.equal((await r.client.getCameraCapabilities(r.camera)).recordingPlayback.available, true);
  for (const [site, rows] of [
    [r, [r.row(1), r.row(2)]],
    [off, [previewRow(off, 1)]],
  ]) {
    const reports = [];
    site.respond(() => site.reply(previewReply(rows)));
    const day = await site.transport.recordings.previews(site.owner, DAY, [site.camera], {
      onObservation: (o) => reports.push(o),
    });
    assert.ok(day.recordings.every((row) => !row.playbackId));
    only(reports, site === r ? { path: 0, account: 0, storage: 0, locked: 0, key: 2 } : undefined);
  }
  assert.deepEqual(r.requests, []);
});

test('T8010 deletion requires its own live owner grant even with playback enabled', async (t) => {
  const off = await playbackRig(t);
  assert.equal((await off.list())[0].deletionId, undefined);
  const r = await playbackRig(t, true);
  const rows = await r.list(
    r.row(1),
    r.row(2, { has_lock: 1 }),
    r.row(3, { account: 'foreign' }),
    r.row(4, { storage_path: '/media/mmcblk0p1/Camera01/20261015100004.dat' }),
    r.row(5, { storage_cloud: 1 }),
    r.row(6, { storage_path: '/media/mmcblk0p1/Camera00/20261015100007.dat' }),
  );
  assert.deepEqual(
    rows.filter((x) => x.deletionId).map((x) => x.start.slice(-2)),
    ['06', '01'],
  );
  const selected = rows.findLast((x) => x.deletionId);
  for (const id of [selected.id, selected.playbackId, [selected.deletionId]])
    assert.equal((await r.client.deleteHomeBase2Recording(id)).outcome, 'rejected');
  assert.equal(
    (await off.client.deleteHomeBase2Recording(selected.deletionId)).outcome,
    'rejected',
  );
  r.transport.recordings.deletions.get(selected.deletionId).expires = 0;
  assert.equal((await r.client.deleteHomeBase2Recording(selected.deletionId)).outcome, 'rejected');
  assert.equal(r.sent.length, 1);
});
for (const [scenario, expected] of Object.entries({
  success: 'confirmed',
  differentFileTime: 'confirmed',
  cloudCopy: 'rejected',
  changedPath: 'rejected',
  changedStart: 'rejected',
  duplicate: 'rejected',
  changedId: 'rejected',
  locked: 'rejected',
  changed: 'rejected',
  missing: 'rejected',
  foreign: 'rejected',
  camera: 'rejected',
  refused: 'rejected',
  silent: 'unknown',
  disconnect: 'unknown',
  unchanged: 'unknown',
  pathAlias: 'rejected',
  wrongFailure: 'unknown',
  emptyFailure: 'unknown',
  firmware: 'rejected',
  shifted: 'unknown',
  sibling: 'unknown',
  absent: 'unknown',
}))
  test('T8010 selected deletion ' + scenario, async (t) => {
    const r = await playbackRig(t, true);
    const target = r.row(
        1,
        scenario === 'differentFileTime' ? { storage_path: r.row(9).storage_path } : {},
      ),
      sibling = r.row(2);
    const [selected] = await r.list(target);
    let deletes = 0;
    r.respond(({ json, customData }) => {
      const { transaction, cmd, payload } = json.payload;
      const reply = (body) => r.reply({ ...body, transaction });
      if (cmd === 10001) {
        deletes++;
        assert.equal(customData.singleDelete.sends, 1);
        assert.deepEqual(payload, [{ id: 1 }]);
        if (scenario === 'disconnect') return r.station.emit('close', r.station);
        if (scenario === 'silent') return reply({ ...deleteAnswer(), data: undefined });
        if (scenario === 'wrongFailure') return reply(deleteAnswer([2], 0));
        if (scenario === 'emptyFailure') return reply(deleteAnswer([], -1));
        if (scenario === 'refused') return reply(deleteAnswer([1], -1));
        return reply(deleteAnswer());
      }
      if (deletes) {
        if (scenario === 'shifted')
          return reply(previewReply(Array.from({ length: 20 }, (_, i) => r.row(i + 2))));
        if (scenario === 'absent') return reply({ ...previewReply([]), data: undefined });
        return reply(
          previewReply(
            scenario === 'unchanged'
              ? [target, sibling]
              : scenario === 'sibling'
                ? []
                : [sibling, r.row(3)],
          ),
        );
      }
      if (scenario === 'duplicate')
        return r.station.emit(
          'database query local',
          r.station,
          0,
          [target, target],
          transaction,
          true,
        );
      if (scenario === 'pathAlias') sibling.storage_path = target.storage_path;
      if (scenario === 'firmware') r.transport.raw.get(r.camera).main_sw_version = '3.0.8.7';
      const patch = {
        cloudCopy: { storage_cloud: 1 },
        changedPath: { storage_path: r.row(9).storage_path },
        changedStart: { start_time: DAY + ' 10:00:02' },
        changedId: { record_id: 3 },
        locked: { has_lock: 1 },
        changed: { end_time: DAY + ' 10:03:00' },
        foreign: { account: 'foreign' },
        camera: { device_sn: 'other' },
      };
      reply(
        previewReply(
          scenario === 'missing' ? [sibling] : [{ ...target, ...patch[scenario] }, sibling],
        ),
      );
    });
    const result = await r.client.deleteHomeBase2Recording(selected.deletionId);
    assert.equal(result.outcome, expected);
    if (
      ['changedStart', 'changed', 'changedPath', 'locked', 'foreign', 'camera'].includes(scenario)
    ) {
      assert.equal(deletes, 0);
      assert.equal(r.transport.recordings.playbackReferences.has(selected.playbackId), false);
      await assert.rejects(r.client.downloadRecording(selected.playbackId), {
        code: 'recording_expired',
      });
      assert.deepEqual(r.requests, []);
    }
    if (scenario === 'unchanged') {
      const later = await r.list(sibling);
      assert.equal(later.length, 1);
      assert.notEqual(later[0].start, selected.start);
      assert.equal(r.sent.length, 5);
    }
    assert.equal(result.sends, deletes);
    assert.equal(
      result.resultCode,
      !deletes || scenario === 'disconnect'
        ? null
        : ['refused', 'emptyFailure'].includes(scenario)
          ? -1
          : 0,
    );
    assert.equal(
      (await r.client.deleteHomeBase2Recording(selected.deletionId)).outcome,
      'rejected',
    );
    assert.equal(deletes, expected === 'rejected' && scenario !== 'refused' ? 0 : 1);
  });
test('T8010 single transmission suppresses the timer and 503 resend paths', async (t) => {
  const r = await playbackRig(t, true);
  const s = r.session;
  delete s.sendCommandWithStringPayload;
  let sends = 0;
  s.sendMessage = async () => {
    sends++;
  };
  r.station.databaseDelete([1], '1234567890123', { sends: 0 }, () => true);
  const state = [...s.messageStates.values()].find((x) => x.customData?.singleDelete);
  assert.ok(state);
  assert.equal(state.customData.singleDelete.sends, 1);
  assert.equal(state.retryTimeout, undefined);
  assert.equal(sends, 1);
  clearTimeout(state.timeout);
  state.returnCode = 503;
  await s._sendCommand(state);
  assert.equal(sends, 1);
  assert.equal(s.messageStates.has(state.sequence), false);
  s.connected = false;
  assert.throws(() => r.station.databaseDelete([1], '1234567890124'));
  assert.equal(
    s.sendQueue.some((x) => x.customData?.singleDelete),
    false,
  );
});

test('T8010 grants no deletion for path aliases, adjacent days, picture rows or other firmware', async (t) => {
  const r = await playbackRig(t, true);
  const target = r.row(1);
  const aliases = await r.list(target, r.row(2, { storage_path: target.storage_path }), r.row(3));
  assert.deepEqual(
    aliases.filter((x) => x.deletionId).map((x) => x.start),
    [DAY + 'T10:00:03'],
  );
  const day = await r.list(target, r.row(2, { start_time: '2026-10-14 10:00:02' }));
  assert.ok(day.every((x) => !x.deletionId));
  r.respond(() =>
    r.reply(
      local([
        { table_name: 'history_record_info', payload: [target] },
        { table_name: 'record_crop_picture_info', payload: [picture(r.owner, r.camera, 3)] },
      ]),
    ),
  );
  const page = await r.client.listRecordingPreviews(r.owner, DAY, [r.camera]);
  assert.equal(page.recordings[0].deletionId, undefined);
  r.transport.raw.get(r.camera).main_sw_version = '3.0.8.7';
  const [row] = await r.list();
  assert.equal(row.deletionId, undefined);
  assert.ok(row.playbackId);
});
for (const reason of ['busy', 'disconnected'])
  test('T8010 reports a definite non-send when ' + reason, async (t) => {
    const r = await playbackRig(t, true);
    const [row] = await r.list();
    r.respond(({ json }) => {
      delete r.session.sendCommandWithStringPayload;
      if (reason === 'busy') r.session.keyWithoutAnswerPending = true;
      else r.session.connected = false;
      r.reply({ ...previewReply([r.row(1)]), transaction: json.payload.transaction });
    });
    assert.deepEqual(await r.client.deleteHomeBase2Recording(row.deletionId), {
      outcome: 'rejected',
      reason,
      resultCode: null,
      sends: 0,
    });
    assert.equal(
      r.session.sendQueue.some((x) => x.customData?.singleDelete),
      false,
    );
  });

for (const ending of ['timeout', 'limit'])
  test('no deletion grants after first-page ' + ending, async (t) => {
    const r = await playbackRig(t, true);
    const rows = Array.from({ length: 20 }, (_, i) => r.row(20 - i));
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    t.mock.method(r.station, 'close', async () => {});
    r.respond(() => {
      if (r.sent.length === 1) r.reply(previewReply(rows));
    });
    const pending = r.client.listRecordingPreviews(r.owner, DAY, [r.camera], {
      previewFirstPageOnly: ending === 'limit',
    });
    await turns();
    if (ending === 'timeout') {
      assert.equal(r.sent.length, 2);
      t.mock.timers.tick(5001);
    }
    const page = await pending;
    assert.equal(page.paging.end, ending);
    assert.equal(page.recordings.length, 20);
    assert.ok(page.recordings.every((row) => !row.deletionId));
  });

test('unsupported sibling paths also disqualify an otherwise eligible recording', async (t) => {
  const r = await playbackRig(t, true);
  const target = r.row(1);
  const rows = await r.list(
    target,
    r.row(2, { device_sn: 'unsupported', device_type: 99, storage_path: target.storage_path }),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].deletionId, undefined);
});

test('rediscovery during delete preflight replaces firmware without mutating transport', async (t) => {
  const r = await playbackRig(t, true);
  const [row] = await r.list();
  r.respond(async ({ json }) => {
    r.inventory.find((d) => d.device_sn === r.camera).main_sw_version = '3.0.9.9';
    await r.client.discoverDevices();
    assert.equal(r.transport.raw.get(r.camera).main_sw_version, '3.0.8.6');
    r.reply({ ...previewReply([r.row(1)]), transaction: json.payload.transaction });
  });
  const result = await r.client.deleteHomeBase2Recording(row.deletionId);
  assert.equal(result.outcome, 'rejected');
  assert.equal(result.sends, 0);
  assert.equal(r.sent.length, 2);
});

test('rediscovery during delete preflight replaces an admitted HomeBase firmware', async (t) => {
  const r = await playbackRig(t, true);
  const [row] = await r.list();
  let authorized;
  r.respond(async ({ json }) => {
    if (json.payload.cmd === 10001) return r.station.emit('close', r.station);
    // A suffixed build stays admitted, so only the changed version can refuse it.
    r.inventory.find((d) => d.device_sn === r.owner).main_sw_version = '3.4.2.6b';
    await r.client.discoverDevices();
    assert.equal(r.transport.raw.get(r.owner).main_sw_version, '3.4.2.6');
    authorized = !!r.transport.recordings.connection.deletion(r.owner, r.camera);
    r.reply({ ...previewReply([r.row(1)]), transaction: json.payload.transaction });
  });
  const result = await r.client.deleteHomeBase2Recording(row.deletionId);
  assert.equal(authorized, false);
  assert.equal(result.outcome, 'rejected');
  assert.equal(result.sends, 0);
  assert.equal(r.sent.length, 2);
});

test('rediscovery during delete preflight replaces the station owner', async (t) => {
  const r = await playbackRig(t, true);
  const [row] = await r.list();
  const original = r.row(1);
  let authorized;
  r.respond(async ({ json }) => {
    if (json.payload.cmd === 10001) return r.station.emit('close', r.station);
    r.inventory[3].member = { admin_user_id: 'other-owner' };
    await r.client.discoverDevices();
    assert.equal(r.transport.raw.get(r.owner).member.admin_user_id, 'fixture-user');
    authorized = !!r.transport.recordings.connection.deletion(r.owner, r.camera);
    r.reply({ ...previewReply([original]), transaction: json.payload.transaction });
  });
  const result = await r.client.deleteHomeBase2Recording(row.deletionId);
  assert.equal(authorized, false);
  assert.equal(result.outcome, 'rejected');
  assert.equal(result.sends, 0);
  assert.equal(r.sent.length, 2);
});

test('dequeue rechecks permission and refuses an expired selection', async (t) => {
  const r = await playbackRig(t, true);
  const [row] = await r.list();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const original = r.station.databaseDelete.bind(r.station);
  r.station.databaseDelete = (...args) => {
    t.mock.timers.tick(16 * 60000);
    original(...args);
  };
  r.respond(({ json }) =>
    r.reply({ ...previewReply([r.row(1)]), transaction: json.payload.transaction }),
  );
  const result = await r.client.deleteHomeBase2Recording(row.deletionId);
  assert.equal(result.reason, 'expired');
  assert.equal(result.sends, 0);
  assert.equal(r.sent.length, 2);
});

test('a sent deletion consumes aliases even if the answer is lost', async (t) => {
  const r = await playbackRig(t, true);
  const [one] = await r.list(),
    [alias] = await r.list();
  assert.notEqual(one.deletionId, alias.deletionId);
  r.respond(({ json }) =>
    json.payload.cmd === 10001
      ? r.station.emit('close', r.station)
      : r.reply({ ...previewReply([r.row(1)]), transaction: json.payload.transaction }),
  );
  assert.equal((await r.client.deleteHomeBase2Recording(one.deletionId)).outcome, 'unknown');
  assert.equal(r.transport.recordings.deletions.has(alias.deletionId), false);
  assert.equal(r.transport.recordings.playbackReferences.has(alias.playbackId), false);
  assert.equal((await r.client.deleteHomeBase2Recording(alias.deletionId)).reason, 'expired');
  assert.equal(r.sent.length, 4);
});

test('closed client reports disconnected before entering recording access', async (t) => {
  const r = await playbackRig(t, true);
  const [row] = await r.list();
  await r.client.close();
  assert.deepEqual(await r.client.deleteHomeBase2Recording(row.deletionId), {
    outcome: 'rejected',
    reason: 'disconnected',
    sends: 0,
    resultCode: null,
  });
});

for (const code of [
  'cancelled',
  'device_request_timeout',
  'device_connection_failed',
  'device_disconnected',
])
  test('deletion preflight reports ' + code + ' as disconnected', async (t) => {
    const r = await playbackRig(t, true);
    const [row] = await r.list();
    t.mock.method(r.transport.recordings.connection, 'station', async () => {
      throw new EufyError(code);
    });
    const result = await r.client.deleteHomeBase2Recording(row.deletionId);
    assert.equal(result.reason, 'disconnected');
    assert.equal(result.sends, 0);
  });

for (const retry of ['command', 'socket'])
  test('artificial ' + retry + ' retry increments the actual transmission count', async (t) => {
    const r = await playbackRig(t, true);
    const s = r.session;
    delete s.sendCommandWithStringPayload;
    const count = { sends: 0 };
    let sends = 0;
    s.sendMessage = async () => {
      sends++;
    };
    r.station.databaseDelete([1], '1234567890123', count, () => true);
    const state = [...s.messageStates.values()].find((x) => x.customData?.singleDelete);
    assert.equal(typeof state.customData.dispatchOnce, 'function');
    assert.equal(count.sends, 1);
    clearTimeout(state.timeout);
    // Deliberately disable the shared one-shot guard on this simulated session only.
    delete state.customData.dispatchOnce;
    if (retry === 'socket') {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      t.mock.method(s.socket, 'send', (message, _port, _host, callback) => {
        sends++;
        callback(null, message.length);
      });
      s.resendNotAcknowledgedCommand(state.sequence);
      t.mock.timers.tick(100);
    } else await s._sendCommand(state);
    clearTimeout(state.timeout);
    clearTimeout(state.retryTimeout);
    assert.equal(sends, 2);
    assert.equal(count.sends, 2);
  });

const crop584 = (id) => '/private/fixture-crop-' + id;
function trackingPage(reply, links) {
  const records = reply.data[0].payload;
  // Replace the default placeholder crop and relation of the first row.
  reply.data = reply.data.filter(
    (t) => !['record_crop_picture_info', 'cross_mirror_relation_info'].includes(t.table_name),
  );
  const included = links.filter(([id]) => records.some((r) => r.record_id === id));
  reply.data.push(
    {
      table_name: 'record_crop_picture_info',
      payload: included.map(([id]) => ({ record_id: id, crop_path: crop584(id) })),
    },
    {
      table_name: 'cross_mirror_relation_info',
      payload: included.map(([id, prev, next]) => ({
        record_id: id,
        cur_crop_path: crop584(id),
        pre_crop_path: prev ? crop584(prev) : '',
        next_crop_path: next ? crop584(next) : '',
        person_id: 'PRIVATE',
      })),
    },
  );
  return reply;
}
test('tracking is opt-in and joins only reciprocal, unique and visible references across history pages', async () => {
  const r = await rig('station');
  try {
    const pages = station380(
      r,
      day380(r, 53, (id) => (id === 9 ? { device_sn: 'NOT_LISTED' } : {})),
      {
        page: (_, reply) =>
          trackingPage(reply, [
            [2, 0, 4],
            [4, 2, 6],
            [6, 4, 0],
            [7, 0, 8],
            [8, 0, 0],
            [9, 0, 10],
            [10, 9, 0],
            [11, 0, 12],
            [12, 11, 0],
            [12, 11, 0],
            [14, 0, 13],
            [13, 14, 0],
            [17, 0, 9],
          ]),
      },
    );
    const observations = [];
    const result = await r.transport.recordings.list(r.owner, DAY, [r.camera], {
      tracking: true,
      onObservation: (o) => observations.push(o),
    });
    assert.deepEqual(pages, [0, 4]);
    const rows = result.recordings,
      get = (id) => rows.find((x) => x.start === starts380([id])[0]);
    assert.equal(only(observations).historyPages, 2);
    assert.equal(rows.length, 52);
    assert.deepEqual(
      rows.filter((x) => x.trackNextId).map((x) => [x.start, x.trackNextId]),
      [
        [get(4).start, get(6).id],
        [get(2).start, get(4).id],
      ],
    );
    for (const marker of ['PRIVATE', 'fixture-crop', 'cur_crop_path', FACE, PERSON])
      assert.ok(!JSON.stringify([result, observations]).includes(marker));
    r.released();
  } finally {
    await r.done();
  }
});
test('a change of camera on the repeat read cannot associate a track with a different recording', async () => {
  const r = await rig('station');
  try {
    station380(r, day380(r, 3), {
      page: (_, reply) => {
        reply.data[0].payload[0].device_sn = 'OTHER';
        return reply;
      },
    });
    const result = await settled(
      r.transport.recordings.list(r.owner, DAY, undefined, { tracking: true }),
    );
    assert.equal(result.code, 'history_changed');
  } finally {
    await r.done();
  }
});

for (const scenario of [
  'duplicate crop',
  'boundary changed',
  'metadata overflow',
  'additional history',
])
  test('tracking protects the original day on ' + scenario, async () => {
    const r = await rig('station');
    try {
      station380(
        r,
        day380(r, 53, (id) => (id === 6 ? { trigger_type: 64 } : {})),
        {
          page: (n, reply) => {
            const list = (reply.data[0].payload = reply.data[0].payload.map((row) => ({ ...row })));
            if (n === 2 && scenario === 'boundary changed') list[0].device_sn = 'NOT_LISTED';
            if (n === 1 && scenario === 'additional history')
              delete list.find((row) => row.record_id === 6).trigger_type;
            if (n === 2 && scenario === 'additional history') {
              list.push(record(r.owner, r.camera, 0));
              reply.end_id = 0;
            }
            trackingPage(reply, [
              [2, 0, 6],
              [6, 2, 0],
            ]);
            const crops = reply.data.find(
              (t) => t.table_name === 'record_crop_picture_info',
            ).payload;
            if (n === 2 && scenario === 'duplicate crop')
              crops.push({ record_id: 1, crop_path: crop584(6) });
            if (n === 2 && scenario === 'metadata overflow')
              crops.push(...Array(1025).fill({ record_id: 1, crop_path: crop584(1) }));
            return reply;
          },
        },
      );
      const result = await settled(
        r.transport.recordings.list(r.owner, DAY, [r.camera], { tracking: true }),
      );
      if (scenario === 'boundary changed') assert.equal(result.code, 'history_changed');
      else {
        const rows = result.value.recordings;
        assert.equal(rows.length, 53);
        assert.equal(rows.find((row) => row.start === starts380([6])[0]).ring, true);
        assert.equal(
          rows.filter((row) => row.trackNextId).length,
          scenario === 'additional history' ? 1 : 0,
        );
      }
    } finally {
      await r.done();
    }
  });
