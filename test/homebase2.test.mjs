import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { PushNotificationService } from '../dist/vendor/push/service.js';

import test from 'node:test';
import assert from 'node:assert/strict';
import { EufyMegaClient } from '../dist/index.js';
import { discover } from '../dist/discovery.js';
import { CommandType } from '../dist/vendor/p2p/types.js';
import { cloudFixture } from './fixtures/mega-cloud.mjs';
import { grayPreview } from './fixtures/recording-thumbnail.mjs';
import {
  homeBase2Inventory,
  activeHomeBase2Inventory as activeInventory,
} from './fixtures/homebase2.mjs';

// Synthetic Mega descriptors. Only the T8010 model was observed via HomeKit.
const row = (device_sn, device_model, device_type, parent_sn = '') => ({
  category: 'eufy_security',
  device_sn,
  device_model,
  device_type,
  parent_sn,
  device_name: 'HomeBase 2',
  main_sw_version: '3.2.1.0',
  params: [],
});
const hb2 = row('BASE_A', 'T8010', 0);
const hb3 = row('T8030_B', 'T8030', 18);
const camera = row('CAM_A', 'T8113', 8, 'BASE_A');

test('inventory groups unique roots regardless of order, display name or camera model', () => {
  const other = row('BASE_C', 'T8010', 0, 'BASE_C');
  const rows = [
    camera,
    row('CAM_B', 'T8113', 8, hb3.device_sn),
    hb3,
    other,
    hb2,
    row('SENSOR', 'T8900', 2, 'BASE_C'),
  ];
  const inv = discover(rows);
  assert.deepEqual(
    inv.result.stationInventory.map((s) => [s.model, s.transport, s.childIds]),
    [
      ['T8030', 'h3-lan', ['CAM_B']],
      ['T8010', 'unsupported', ['SENSOR']],
      ['T8010', 'unsupported', ['CAM_A']],
    ],
  );
  assert.deepEqual([...inv.owners.keys()], [hb3.device_sn]);
  assert.equal(inv.relationships.get('CAM_B').ownerId, hb3.device_sn);
  assert.equal(inv.relationships.get('CAM_A').reason, 'unsupported_station');
  assert.equal(inv.accessories.size, 0);
  assert.equal(discover([hb3]).result.stationInventory[0].transport, 'h3-lan');
  for (const bad of [
    [hb2, hb2],
    [{ ...hb2, device_type: 18 }],
    [{ ...hb2, parent_sn: 'OTHER' }],
    [{ ...hb2, device_model: 'T8001' }],
  ])
    assert.deepEqual(discover([...bad, camera]).result.stationInventory, []);
});

test('public discovery refreshes cloud state without a transport, commands stay blocked', async () => {
  const rows = [
    hb2,
    { ...camera, params: [{ param_type: CommandType.CMD_GET_DEV_STATUS, param_value: '0' }] },
  ];
  const f = cloudFixture({ inventory: rows }),
    client = new EufyMegaClient(f.options);
  try {
    await client.connect();
    const first = await client.discoverDevices();
    assert.equal(first.devices[0].availability, 'offline');
    assert.equal(first.devices[0].battery, null);
    assert.equal(first.stationInventory[0].firmware, '3.2.1.0');
    rows[1].params[0].param_value = '1';
    assert.equal((await client.discoverDevices()).devices[0].availability, 'online');
    assert.equal(client.transport, undefined);
    const caps = await client.getCameraCapabilities('CAM_A');
    for (const cap of Object.values(caps)) assert.equal(cap.available, false);
    await assert.rejects(client.startLive('CAM_A'), { code: 'unsupported_station' });
    await assert.rejects(client.snapshot('CAM_A'), { code: 'unsupported_station' });
    assert.equal(client.transport.stations.size, 0);
  } finally {
    await client.close();
  }
});
test('locked login never fetches inventory', async () => {
  const f = cloudFixture({ inventory: [hb2], lock: true }),
    client = new EufyMegaClient(f.options);
  try {
    assert.equal((await client.connect()).state, 'locked');
    assert.ok(!f.calls.some((c) => c.path.endsWith('get_devs_list')));
  } finally {
    await client.close();
  }
});

test('a station model with a camera type cannot become a variant or a child', () => {
  const result = discover([hb3, row('BAD', 'T8010', 8, hb3.device_sn)]).result;
  assert.deepEqual(result.stationInventory[0].childIds, []);
  assert.deepEqual(
    result.devices.map((d) => d.id),
    [hb3.device_sn],
  );
  assert.equal(result.issues[0].code, 'unsupported_device');
});

test('observed T8140-R rows belong to the trailing T8010 without an H3 session', () => {
  const inventory = discover(homeBase2Inventory(), { experimentalStandalone: true });
  assert.deepEqual(inventory.result.stationInventory, [
    {
      id: 'BASE',
      index: 3,
      model: 'T8010',
      firmware: null,
      transport: 'unsupported',
      childIds: ['CAM_0', 'CAM_2', 'CAM_1'],
    },
  ]);
  assert.equal(inventory.owners.size, 0);
  assert.deepEqual(
    inventory.result.issues
      .slice(0, 3)
      .map((issue) => [
        issue.deviceModel,
        issue.deviceType,
        issue.context.parentId,
        issue.context.parentModel,
        issue.context.firmware,
        issue.context.hardware,
      ]),
    Array(3).fill(['T8140-R', 14, 'BASE', 'T8010', '3.0.8.6', '01']),
  );
});

test('a shared HomeBase 2 stays read-only and isolated from an H3, with preview-only H2 recordings', async () => {
  const rows = activeInventory();
  const f = cloudFixture({ inventory: [...rows, hb3, row('CAM_B', 'T8113', 8, hb3.device_sn)] }),
    client = new EufyMegaClient(f.options);
  try {
    await client.connect();
    const result = await client.discoverDevices();
    assert.deepEqual(
      result.stationInventory.map((r) => r.transport),
      ['h2-lan', 'h3-lan'],
    );
    assert.equal(result.devices.find((d) => d.id === 'T8010_TEST').guardModeControl, false);
    assert.equal(result.devices.find((d) => d.id === 'CAM_B').stationId, hb3.device_sn);
    for (const child of rows.slice(0, 3)) {
      const caps = await client.getCameraCapabilities(child.device_sn);
      assert.deepEqual(
        Object.keys(caps).filter((k) => caps[k].available),
        ['snapshot', 'live', 'homeBase2Detections', 'recordingPreviews'],
      );
    }
    for (const event of ['motion', 'person'])
      assert.equal(client.transport.supportsEvent('CAM_0', event), false);
    assert.deepEqual((await client.getStationState('T8010_TEST')).availableModes, []);
    await assert.rejects(client.setGuardMode('T8010_TEST', 1), { code: 'invalid_guard_mode' });
    await assert.rejects(client.listRecordings('T8010_TEST', '2026-12-28'), {
      code: 'camera_media_unverified',
    });
    assert.equal((await client.getStationState('T8010_TEST')).connected, false);
  } finally {
    await client.close();
  }
});
test('HomeBase 2 requires a verified owner, unique channels and exact camera pairs', () => {
  for (const patch of [
    { main_sw_version: '' },
    { main_sw_version: '3.4.2.60' },
    { device_type: 18 },
    { parent_sn: 'FOREIGN' },
  ]) {
    const rows = activeInventory();
    Object.assign(rows.at(-1), patch);
    assert.equal(discover(rows).owners.size, 0);
  }
  const rows = activeInventory();
  rows[1].device_channel = 0;
  rows[2].device_type = 15;
  assert.equal(discover(rows).owners.size, 0);
  rows[1].device_channel = 2;
  const mixed = discover(rows);
  assert.equal(mixed.raw.has('CAM_1'), false);
  assert.equal(mixed.raw.has('CAM_0'), true);
});

test('empty sibling channel metadata does not shadow a real channel zero', () => {
  const rows = activeInventory();
  for (const device_channel of ['', ' ', '0', '00', 0]) {
    const sibling = { ...rows[0], device_sn: 'OTHER', device_model: 'T9999', device_channel };
    const inv = discover([...rows, sibling]);
    assert.equal(inv.raw.has('CAM_0'), device_channel === '' || device_channel === ' ');
  }
});

test('H2 security pushes use the SDK decoder, respect ownership and settle once alongside H3', async (t) => {
  const rows = [
    ...activeInventory(),
    {
      ...hb3,
      main_sw_version: '3.8.7.4',
      p2p_did: 'synthetic',
      member: { admin_user_id: 'synthetic' },
    },
    { ...row('CAM_B', 'T8161', 23, hb3.device_sn), device_channel: 1 },
  ];
  rows[1].main_sw_version = '3.0.8.7';
  const client = new EufyMegaClient(cloudFixture({ inventory: rows }).options);
  const service = Object.assign(new EventEmitter(), {
    open: async () => {
      setImmediate(() => service.emit('connect', 'synthetic'));
      return {};
    },
    close() {},
    getPersistentIds: () => [],
    setCredentials() {},
    setPersistentIds() {},
  });
  t.mock.method(PushNotificationService, 'initialize', async () => service);
  const events = [],
    rejected = [];
  client.on('event', (e) => events.push(e));
  client.on('push-unrouted', (e) => rejected.push(e));
  const push = (session_id, extra = {}) =>
    PushNotificationService.prototype._normalizePushMessage.call(service, {
      payload: {
        type: '14',
        station_sn: 'T8010_TEST',
        device_sn: 'CAM_0',
        event_time: String(Date.now()),
        push_time: String(Date.now()),
        payload: { a: 1, session_id, channel: 0, ...extra },
      },
    });
  try {
    await client.connect();
    await client.discoverDevices();
    await client.startEvents();
    assert.equal(
      (await client.getCameraCapabilities('CAM_2')).homeBase2Detections.available,
      false,
    );
    const station = client.transport.stations.get('T8010_TEST');
    const sdk = t.mock.method(station, 'processPushNotification', () => {});
    const h3sdk = t.mock.method(
      client.transport.stations.get(hb3.device_sn),
      'processPushNotification',
      () => {},
    );
    const time = String(Date.now());
    const decode = (fields, envelope = {}) =>
      PushNotificationService.prototype._normalizePushMessage.call(service, {
        payload: {
          type: '14',
          station_sn: 'T8010_TEST',
          device_sn: 'CAM_0',
          event_time: time,
          push_time: time,
          payload: { a: 1, session_id: 'PRIVATE', ...fields },
          ...envelope,
        },
      });
    for (const [message, reason] of [
      [decode({ session_id: undefined }, { event_time: undefined }), 'invalid_time'],
      [decode({}, { event_time: time + 'bad' }), 'invalid_time'],
      [decode({ session_id: undefined }), 'missing_identity'],
      [decode({ session_id: undefined, i: '23' }), 'missing_identity'],
      [decode({ session_id: '  ' }), 'missing_identity'],
      [decode({ event_type: 3102 }), 'conflicting_event'],
      [decode({ f: 'PRIVATE' }), 'person_without_fetch_id'],
      [decode({ nick_name: 'PRIVATE' }), 'person_without_fetch_id'],
      [decode({}, { type: '14abc' }), 'invalid_type'],
      [decode({ i: '' }), 'empty_fetch_id'],
      [decode({ i: null }), 'empty_fetch_id'],
      [decode({ i: 0 }), 'invalid_fetch_id'],
      [decode({ i: -2 }), 'invalid_fetch_id'],
      [decode({ i: 1.5 }), 'invalid_fetch_id'],
      [decode({ i: Number.MAX_SAFE_INTEGER + 1 }), 'invalid_fetch_id'],
      [decode({ i: '12abc' }), 'invalid_fetch_id'],
      [decode({ i: '0' }), 'invalid_fetch_id'],
      [decode({ i: '-1' }), 'invalid_fetch_id'],
      [decode({}, { device_sn: '' }), 'missing_camera'],
      [decode({ a: 999 }, { device_sn: undefined }), 'missing_camera'],
      [decode({}, { device_sn: undefined, type: '0' }), 'missing_camera'],
    ]) {
      service.emit('message', message);
      assert.equal(rejected.pop()?.rejection, reason);
    }
    assert.equal(sdk.mock.callCount(), 0);
    service.emit('message', decode({ a: 9 }, { device_sn: undefined, type: '0' }));
    assert.equal(rejected.length, 0);
    assert.equal(client.transport.refreshTimers.size, 0);
    const older = decode({ i: '12abc' }, { station_sn: 'T8001_OTHER' });
    assert.equal(older.fetch_id, 12);
    assert.equal(older.h2Invalid, undefined);
    const motion = decode({ session_id: undefined, unique_id: 'motion' });
    service.emit('message', motion);
    service.emit('message', motion);
    const person = decode({ session_id: 'person', i: '12', event_type: 0 });
    service.emit('message', person);
    for (const a of [null, 0]) {
      service.emit(
        'message',
        decode({ a, event_type: 1, i: 12, unique_id: '  ', session_id: 'person' }),
      );
    }
    assert.equal(decode({ event_type: null }).h2Invalid, undefined);
    service.emit('message', { ...person, fetch_id: undefined });
    service.emit('message', {
      ...motion,
      device_sn: 'CAM_B',
      station_sn: hb3.device_sn,
      type: 23,
      event_type: 3101,
    });
    for (const patch of [
      { event_type: 999 },
      { event_type: 3102 },
      { type: 18 },
      { channel: 2 },
      { fetch_id: NaN },
      { station_sn: hb3.device_sn },
      { device_sn: 'CAM_2', channel: 2 },
    ])
      service.emit('message', {
        ...motion,
        ...patch,
        person_name: 'PRIVATE',
        custom_PRIVATE: 'PRIVATE',
        pic_url: 'PRIVATE',
      });
    assert.equal(h3sdk.mock.callCount(), 1);
    assert.deepEqual([...client.transport.refreshTimers.keys()], ['T8010_TEST', hb3.device_sn]);
    station.emit('push notification', station, motion);
    await delay(570);
    assert.deepEqual(
      events.map((e) => [e.deviceId, e.type, e.vendorEventType]),
      [
        ['CAM_0', 'motion', 1],
        ['CAM_0', 'person', 1],
        ['CAM_B', 'motion', 3101],
      ],
    );
    assert.equal(sdk.mock.callCount(), 1, 'only the station mode push reaches the SDK');
    assert.equal(rejected.length, 8);
    assert.equal(rejected[0].eventCode, 999);
    assert.ok(rejected[0].fields.includes('event_type'));
    assert.doesNotMatch(JSON.stringify(rejected), /PRIVATE|CAM_0|T8010_TEST/);
    service.emit('close');
    service.emit('connect', 'synthetic');
    await delay(10);
    service.emit('message', motion);
    // A different timestamp bypasses the exact hash. The companion window must
    // use the same session fallback as admission, including after reconnect.
    service.emit(
      'message',
      decode(
        { a: 0, event_type: 1, i: 12, unique_id: 42, session_id: 'person' },
        { event_time: String(Number(time) + 300) },
      ),
    );
    service.emit('message', push('new'));
    await delay(550);
    assert.equal(events.length, 4);
    service.emit('message', push('pending'));
    const second = { ...rows[3], device_sn: 'T8010_SECOND' };
    rows.push(second);
    rows[0] = { ...rows[0], parent_sn: second.device_sn };
    await client.discoverDevices();
    service.emit('message', push('old'));
    assert.equal((await client.getCameraCapabilities('CAM_0')).homeBase2Detections.available, true);
    service.emit('message', push('still-old'));
    service.emit('message', { ...push('current'), station_sn: second.device_sn });
    await delay(550);
    assert.equal(events.length, 5);
    assert.equal(events.at(-1).deviceId, 'CAM_0');
    assert.equal(rejected.at(-1).reason, 'owner_mismatch');
  } finally {
    await client.close();
  }
});

test('H2 pushes coalesce stored snapshot refreshes and recheck the owner before querying', async (t) => {
  const rows = activeInventory();
  const client = new EufyMegaClient(cloudFixture({ inventory: rows }).options);
  const pictures = [];
  client.on('snapshot', (picture) => pictures.push(picture));
  try {
    await client.connect();
    await client.discoverDevices();
    await client.getCameraCapabilities('CAM_0');
    const transport = client.transport,
      id = rows[3].device_sn,
      station = transport.stations.get(id);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const push = (patch = {}) =>
      transport.filterPush(
        {
          device_sn: 'CAM_0',
          station_sn: id,
          type: 14,
          event_type: 1,
          event_time: Date.now(),
          event_session: 'session',
          ...patch,
        },
        'cloud',
      );
    let connected = true;
    t.mock.method(station, 'isConnected', () => connected);
    const query = t.mock.method(station, 'databaseQueryLatestInfo', () => {
      station.emit('database query latest', station, 0, [
        { device_sn: 'CAM_0', crop_local_path: '/synthetic/new', event_count: 1 },
      ]);
    });
    // The station sends a 640x360 picture with the size fields of a smaller one.
    const data = grayPreview();
    t.mock.method(station, 'downloadImage', (path) =>
      station.emit('image download', station, path, data),
    );
    assert.equal(push({ event_type: 999 }), false);
    assert.equal(push({ station_sn: 'foreign' }), false);
    assert.equal(push({ fetch_id: NaN }), false);
    transport.processPush({ device_sn: id, station_sn: id, type: 0, event_type: 999 });
    assert.equal(transport.refreshTimers.size, 0);
    assert.equal(push(), 'motion');
    assert.equal(push({ fetch_id: 1 }), 'person');
    assert.equal(transport.refreshTimers.size, 1);
    transport.lives.set(id, {});
    t.mock.timers.tick(2000);
    transport.lives.delete(id);
    const busy = t.mock.method(transport.recordings, 'busy', () => true);
    t.mock.timers.tick(2000);
    assert.equal(query.mock.callCount(), 0);
    busy.mock.restore();
    t.mock.timers.tick(2000);
    assert.equal(query.mock.callCount(), 1);
    assert.deepEqual(
      pictures.map((p) => [p.deviceId, p.data]),
      [['CAM_0', grayPreview({ width: 640, height: 360 })]],
    );
    push();
    connected = false;
    station.emit('close', station);
    connected = true;
    t.mock.timers.tick(2000);
    assert.equal(query.mock.callCount(), 1);
    push();
    rows.push({ ...rows[3], device_sn: 'T8010_OTHER' });
    rows[0] = { ...rows[0], parent_sn: 'T8010_OTHER' };
    await client.discoverDevices();
    assert.equal(push(), false);
    t.mock.timers.tick(2000);
    assert.equal(query.mock.callCount(), 1);
    await client.getCameraCapabilities('CAM_0');
    assert.equal(push({ device_sn: 'CAM_1' }), 'motion');
    assert.equal(transport.refreshTimers.size, 1);
    await client.close();
    assert.equal(transport.refreshTimers.size, 0);
  } finally {
    await client.close();
  }
});

const ownerId = 'T8010_TEST';
const entry = (dev_type, param_type, param_value) => ({ dev_type, param_type, param_value });
async function diagnosticsFixture() {
  const rows = activeInventory();
  rows[2].main_sw_version = '3.0.8.7';
  const other = { ...rows[0], parent_sn: hb3.device_sn, device_sn: 'CAM_B' };
  const inventory = [...rows, { ...rows.at(-1), ...hb3 }, other];
  const client = new EufyMegaClient(cloudFixture({ inventory }).options);
  await client.connect();
  const reload = async () => {
    await client.discoverDevices();
    await client.getCameraCapabilities('CAM_B');
  };
  await reload();
  const station = client.transport.stations.get(ownerId);
  const reports = () => client.homeBase2SwitchReports(ownerId);
  const reply = (params = [], db_bypass_str = []) =>
    station.p2pSession.emit('camera info', { params, db_bypass_str });
  return { client, station, inventory, reload, reports, reply };
}
test('switch evidence scans the entire plain and encoded reply without retaining arbitrary values', async (t) => {
  const { client, station, reports, reply } = await diagnosticsFixture();
  t.after(() => client.close());
  for (const id of ['CAM_0', 'CAM_1', 'CAM_B']) {
    const caps = await client.getCameraCapabilities(id);
    assert.equal(caps.enable.available, false);
    assert.equal(caps.talkback.available, false);
  }
  client.transport.stations
    .get(hb3.device_sn)
    .p2pSession.emit('camera info', { params: [entry(0, 1035, 1)] });
  station.emit('param report', station, [{ channel: 0, type: 1035, value: '1' }]);
  assert.deepEqual(
    reports().map((r) => r.status),
    ['no_reply', 'no_reply', 'other_firmware'],
  );
  const now = Date.now();
  reply(
    [
      ...Array(2048).fill(entry(0, 1234, 'PRIVATE')),
      entry(0, 99904, 0),
      entry(0, 1035, '1'),
      entry(0, 2001, 'PRIVATE'.repeat(20)),
      entry(2, 1035, true),
      entry(1, 1035, 1),
      entry(8, 99904, 1),
    ],
    [
      { channel: 2, param_type: 99904, param_value: 'MQ==' },
      { channel: 2, param_type: 2001, param_value: 'bad' },
    ],
  );
  const first = reports();
  assert.ok(first[0].receivedAt >= now && first[0].receivedAt <= Date.now());
  const common = { status: 'observed', sample: 1, receivedAt: first[0].receivedAt };
  assert.deepEqual(first, [
    { ...common, channel: 0, 99904: 0, 1035: 1, 2001: 'other' },
    { ...common, channel: 2, 99904: 1, 1035: 'other', 2001: 'other' },
    {
      channel: 1,
      status: 'other_firmware',
      sample: null,
      receivedAt: null,
      99904: null,
      1035: null,
      2001: null,
    },
  ]);
  first[0].channel = 99;
  assert.equal(reports()[0].channel, 0);
  reply([entry(2, 2001, '0')]);
  assert.equal(reports()[0][99904], null);
  assert.equal(reports()[1][2001], 0);
  assert.equal(station.p2pSession.sendQueue.length, 0);
  assert.equal(station.p2pSession.messageStates.size, 0);
});
for (const reason of ['close', 'removed', 'load failure', 'channel changed'])
  test('switch observations expire on ' + reason, async (t) => {
    const { client, station, reports, reply, inventory, reload } = await diagnosticsFixture();
    t.after(() => client.close());
    reply([entry(0, 99904, 1)]);
    assert.equal(reports()[0][99904], 1);
    if (reason === 'close') station.emit('close', station);
    else {
      if (reason === 'removed') inventory.splice(0, 4);
      if (reason === 'load failure')
        station.update = () => {
          throw new Error('fixture');
        };
      if (reason === 'channel changed') inventory[0].device_channel = 4;
      await reload();
    }
    if (reason === 'removed' || reason === 'load failure') assert.equal(reports(), 'not_loaded');
    else
      assert.equal(
        reports().some((r) => r[99904] === 1),
        false,
      );
    assert.equal(client.transport.switchReports.get(ownerId)?.has('CAM_0') ?? false, false);
  });
test('diagnostic refresh only uses an idle connected HomeBase 2 and never closes it', async (t) => {
  const { client, station, reply, reports } = await diagnosticsFixture();
  t.after(() => client.close());
  const refresh = (signal, id = ownerId) =>
    client.refreshStationState(id, signal, { diagnosticsOnly: true });
  let calls = 0,
    closes = 0;
  station.getCameraInfo = () => calls++;
  station.close = async () => {
    closes++;
  };
  await assert.rejects(refresh(), { code: 'device_disconnected' });
  await assert.rejects(refresh(undefined, hb3.device_sn), {
    code: 'operation_outside_hardware_scope',
  });
  client.transport.encryption.set(ownerId, 'lan-derived');
  station.isConnected = () => false;
  await assert.rejects(refresh(), { code: 'device_disconnected' });
  station.isConnected = () => true;
  client.transport.commands.add(ownerId);
  await assert.rejects(refresh(), { code: 'station_busy' });
  client.transport.commands.clear();
  for (const busy of [
    client.transport.connecting,
    client.transport.lives,
    client.transport.starting,
    client.transport.extraStarting,
    client.transport.guardRequests,
  ]) {
    busy.set(ownerId, ownerId);
    await assert.rejects(refresh(), { code: 'station_busy' });
    busy.clear();
  }
  t.mock.method(client.transport.recordings, 'busy', () => true);
  await assert.rejects(refresh(), { code: 'station_busy' });
  client.transport.recordings.busy.mock.restore();
  assert.equal(calls, 0);
  const request = refresh();
  await assert.rejects(refresh(), { code: 'station_busy' });
  reply([entry(0, 99904, 1)]);
  await request;
  const abort = new AbortController();
  const cancelled = refresh(abort.signal);
  abort.abort();
  await assert.rejects(cancelled, { code: 'cancelled' });
  await assert.rejects(refresh(), { code: 'device_request_timeout' });
  assert.equal(reports()[0][99904], 1);
  assert.equal(calls, 3);
  assert.equal(closes, 0);
});

test('a pending diagnostic read leaves discovery, live and explicit stop available', async (t) => {
  const { Readable } = await import('node:stream');
  const { client, station, reload } = await diagnosticsFixture();
  t.after(() => client.close());
  station.isConnected = () => true;
  client.transport.encryption.set(ownerId, 'lan-derived');
  station.getCameraInfo = () => {};
  const read = client.refreshStationState(ownerId, undefined, { diagnosticsOnly: true });
  const disconnected = assert.rejects(read, { code: 'device_disconnected' });
  await reload();
  assert.equal(client.transport.stations.get(ownerId), station);
  station.startLivestream = () =>
    station.emit(
      'livestream start',
      station,
      0,
      {},
      new Readable({ read() {} }),
      new Readable({ read() {} }),
    );
  let stops = 0;
  station.stopLivestream = () => {
    stops++;
    station.emit('livestream stop', station, 0);
    station.emit('command result', station, {
      command_type: CommandType.CMD_STOP_REALTIME_MEDIA,
      channel: 0,
      return_code: 0,
    });
  };
  const live = await client.startLive('CAM_0');
  assert.equal((await live.stop()).confirmed, true);
  // Explicit STOP has its own normal session reset after the acknowledgement.
  station.close = async () => station.emit('close', station);
  station.connect = async () => {
    station.emit('encryption ready', station, 'lan-derived');
    station.emit('camera info params', station, []);
  };
  assert.equal((await client.ensureLiveStopped('CAM_0')).confirmed, true);
  assert.equal(stops, 2);
  await disconnected;
});
