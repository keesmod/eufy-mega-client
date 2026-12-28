import test from 'node:test';
import assert from 'node:assert/strict';
import { EufyMegaClient } from '../dist/index.js';
import { discover } from '../dist/discovery.js';
import { CommandType } from '../dist/vendor/p2p/types.js';
import { cloudFixture } from './fixtures/mega-cloud.mjs';
import { homeBase2Inventory } from './fixtures/homebase2.mjs';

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

function activeInventory() {
  const rows = homeBase2Inventory();
  const owner = rows.at(-1);
  Object.assign(owner, {
    device_sn: 'T8010_TEST',
    main_sw_version: '3.4.2.6',
    p2p_did: 'synthetic',
    member: { admin_user_id: 'synthetic' },
    params: [],
  });
  for (const c of rows.slice(0, 3)) {
    c.parent_sn = owner.device_sn;
    c.params = [];
  }
  return rows;
}

test('verified HomeBase 2 and H3 owners stay isolated, with read-only modes and no H2 recordings', async () => {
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
        ['snapshot', 'live'],
      );
    }
    for (const event of ['notification', 'motion', 'person'])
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
