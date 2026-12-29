import test from 'node:test';
import assert from 'node:assert/strict';
import { EufyMegaClient } from '../dist/index.js';
import { discover } from '../dist/discovery.js';
import { DeviceTransport } from '../dist/device-transport.js';
import { Station } from '../dist/vendor/http/index.js';
import { cloudFixture } from './fixtures/mega-cloud.mjs';
import { EventEmitter } from 'node:events';

const base = (id = 'HB') => ({
  category: 'eufy_security',
  device_sn: id,
  parent_sn: '',
  device_model: 'T8030',
  device_type: 18,
  device_name: 'Base',
  params: [],
});
const camera = (id = 'CAM', parent = 'HB') => ({
  category: 'eufy_security',
  device_sn: id,
  parent_sn: parent,
  device_model: 'T8134',
  device_type: 63,
  device_name: 'Camera',
  device_channel: 2,
  params: [],
});

test('mixed inventory retains usable identities and ordered, sanitized per-row reasons', async () => {
  const rows = [
    base(),
    camera(),
    { ...camera('UNKNOWN'), device_model: 'T9999' },
    camera('ORPHAN', 'OTHER'),
    { ...camera('BAD'), parent_sn: null },
    { ...camera('WRONGTYPE'), device_type: 19 },
  ];
  const fixture = cloudFixture({ inventory: rows });
  const client = new EufyMegaClient(fixture.options);
  try {
    await client.connect();
    const result = await client.discoverDevices();
    assert.deepEqual(
      result.devices.map((d) => [d.id, d.stationId, d.kind]),
      [
        ['HB', 'HB', 'station'],
        ['CAM', 'HB', 'camera'],
        ['ORPHAN', 'OTHER', 'camera'],
      ],
    );
    assert.deepEqual(result.relationships[1], { deviceId: 'CAM', kind: 'station', ownerId: 'HB' });
    assert.deepEqual(
      new Map(result.issues.map((i) => [i.deviceId, i.code])),
      new Map([
        ['UNKNOWN', 'unsupported_device'],
        ['BAD', 'invalid_device_relationship'],
        ['WRONGTYPE', 'unsupported_device'],
        ['ORPHAN', 'unsupported_station'],
      ]),
    );
    result.relationships[1].ownerId = 'MUTATED';
    result.devices[1].id = 'MUTATED';
    assert.equal(client.inventory.relationships.get('CAM').ownerId, 'HB');
    assert.equal(client.devices.has('CAM'), true);
    assert.equal(JSON.stringify(result).includes('p2p'), false);
    assert.equal(fixture.calls.at(-1).path, '/app/house/get_devs_list');
  } finally {
    await client.close();
  }
});

for (const parent of ['', 'SOLO'])
  test(`standalone ${parent || 'empty'} relationship owns no alarm entity or transport`, async () => {
    const fixture = cloudFixture({ inventory: [camera('SOLO', parent)] });
    const client = new EufyMegaClient(fixture.options);
    try {
      await client.connect();
      const result = await client.discoverDevices();
      assert.deepEqual(result.relationships, [
        {
          deviceId: 'SOLO',
          kind: 'standalone',
          ownerId: 'SOLO',
          reason: 'standalone_transport_unverified',
          descriptor: { did: false, license: false, adminUser: false, lanAddress: false },
        },
      ]);
      assert.equal(result.devices[0].stationId, 'SOLO');
      assert.equal(result.devices[0].kind, 'camera');
      assert.deepEqual(client.inventory.owners.get('SOLO'), {
        id: 'SOLO',
        kind: 'standalone',
        transport: 'unsupported',
      });
      for (const operation of [
        () => client.startLive('SOLO'),
        () => client.snapshot('SOLO'),
        () => client.setGuardMode('SOLO', 1),
        () => client.connectStation('SOLO'),
      ])
        await assert.rejects(operation(), { code: 'standalone_transport_unverified' });
      assert.equal(client.transport.stations.size, 0);
      assert.equal(client.transport.cameras.size, 0);
      assert.equal(fixture.calls.filter((c) => c.path.includes('get_devs_list')).length, 1);
    } finally {
      await client.close();
    }
  });

test('duplicate identities cannot shadow owners even across unsupported models or categories', () => {
  for (const duplicate of [
    { ...base(), device_model: 'UNKNOWN' },
    { ...base(), category: 'other' },
    base(),
  ]) {
    const result = discover([
      base(),
      duplicate,
      camera(),
      base('GOOD'),
      camera('GOODCAM', 'GOOD'),
    ]).result;
    assert.equal(
      result.devices.some((d) => d.id === 'HB'),
      false,
    );
    assert.equal(
      result.relationships.find((r) => r.deviceId === 'CAM').reason,
      'unsupported_station',
    );
    assert.equal(result.relationships.find((r) => r.deviceId === 'GOODCAM').ownerId, 'GOOD');
    assert.ok(
      result.issues.some((i) => i.deviceId === 'HB' && i.code === 'invalid_device_identity'),
    );
  }
});

test('malformed owners, chains and cycles cannot inherit station command ownership', () => {
  const result = discover([
    { ...base(), parent_sn: 'CAM' },
    camera(),
    camera('CHAIN', 'CAM'),
    camera('CYCLE1', 'CYCLE2'),
    camera('CYCLE2', 'CYCLE1'),
    { ...camera('BAD'), parent_sn: '../secret' },
    null,
  ]).result;
  assert.equal(
    result.relationships.every((r) => r.kind === 'unsupported'),
    true,
  );
  assert.equal(result.issues.find((i) => i.deviceId === 'HB').code, 'invalid_device_relationship');
  assert.equal(result.issues.find((i) => i.index === 6).deviceId, null);
});

test('inventory envelopes and completeness remain explicit whole-response errors', () => {
  for (const value of [null, {}, 'bad'])
    assert.throws(() => discover(value), { code: 'invalid_inventory' });
  for (const count of [100, 101])
    assert.throws(() => discover(Array(count).fill(base())), {
      code: 'inventory_completeness_unconfirmed',
    });
  assert.equal(
    discover(Array.from({ length: 99 }, (_, i) => camera(`UNKNOWN${i}`, 'NO'))).result.devices
      .length,
    99,
  );
});

test('one owner with missing credentials does not block another owner or valid camera initialization', async () => {
  const original = Station.getInstance;
  const created = [];
  Station.getInstance = async (_provider, wire) => {
    created.push(wire.station_sn);
    return Object.assign(new EventEmitter(), {
      setConnectionType() {},
      setKeyWithoutAnswer() {},
      initialize() {},
      getSerial: () => wire.station_sn,
      hasProperty: () => false,
      isConnected: () => false,
      dispose: async () => {},
      update() {},
    });
  };
  const t = new DeviceTransport();
  try {
    const inventory = discover([
      base('BAD'),
      { ...base('GOOD'), p2p_did: 'synthetic', member: { admin_user_id: 'synthetic' } },
      camera('GOODCAM', 'GOOD'),
      camera('BADCAM', 'BAD'),
    ]);
    await t.load(inventory.raw, inventory);
    assert.deepEqual(created, ['GOOD']);
    assert.equal(t.state('GOOD').id, 'GOOD');
    assert.ok(t.cameras.has('GOODCAM'));
    assert.equal(t.device('GOODCAM').stationId, 'GOOD');
    await assert.rejects(t.connect('BAD'), { code: 'invalid_connection_credentials' });
    await assert.rejects(t.snapshot('BADCAM'), { code: 'invalid_connection_credentials' });
  } finally {
    Station.getInstance = original;
    await t.close();
  }
});

test('relationship refresh discards stale cameras and blocks their former route', async () => {
  const t = new DeviceTransport();
  try {
    const first = discover([base(), camera()]);
    await t.load(first.raw, first);
    const previous = t.cameras.get('CAM');
    assert.ok(previous);
    const second = discover([base(), camera('CAM', '')]);
    await t.load(second.raw, second);
    assert.equal(t.cameras.has('CAM'), false);
    await assert.rejects(t.startLive('CAM'), { code: 'standalone_transport_unverified' });
  } finally {
    await t.close();
  }
});

test('bad camera initialization is isolated and never leaks protocol errors', async () => {
  const t = new DeviceTransport();
  try {
    const inventory = discover([
      base(),
      camera('GOOD'),
      { ...camera('BAD'), params: { secret: 'private-marker' } },
    ]);
    await t.load(inventory.raw, inventory);
    assert.ok(t.cameras.has('GOOD'));
    assert.equal(t.cameras.has('BAD'), false);
    await assert.rejects(t.startLive('BAD'), {
      code: 'device_initialization_failed',
      message: 'device_initialization_failed',
    });
  } finally {
    await t.close();
  }
});

test('unsupported discovery includes only bounded model and numeric type diagnostics', () => {
  const detailedIssue = (model, type = 95) =>
    discover([
      base(),
      camera(),
      {
        ...camera('PRIVATE_SERIAL'),
        device_model: model,
        device_type: type,
        token: 'PRIVATE_TOKEN',
        device_name: 'PRIVATE_NAME',
        address: '192.0.2.1',
      },
    ]).result;
  const issue = (...args) => {
    const result = detailedIssue(...args);
    return { ...result, issues: result.issues.map(({ context, ...row }) => row) };
  };
  const result = issue('T9999');
  assert.deepEqual(result.issues, [
    {
      index: 2,
      deviceId: 'PRIVATE_SERIAL',
      code: 'unsupported_device',
      deviceModel: 'T9999',
      deviceType: 95,
    },
  ]);
  assert.deepEqual(
    result.devices.map((d) => d.id),
    ['HB', 'CAM'],
  );
  assert.deepEqual(issue('T8224', 97).issues[0], {
    index: 2,
    deviceId: 'PRIVATE_SERIAL',
    code: 'unsupported_device',
    deviceModel: 'T8224',
    deviceType: 97,
  });
  // A valid C30 pair, including the reported type 96, still passes with its real parent.
  assert.equal(issue('T8224').devices.length, 3);
  assert.equal(issue('T8224', 96).devices.length, 3);
  // ha-eufy-cam#564: the C31 passes with its reported type 95 too, never with type 97.
  assert.equal(issue('T8223', 96).devices.length, 3);
  assert.equal(issue('T8223', 95).devices.length, 3);
  assert.equal(issue('T8223', 97).issues[0].code, 'unsupported_device');
  // A model code with a short suffix is reported as received (ha-eufy-cam#129).
  // Catalogue codes with one to three unhyphenated characters too (ha-eufy-cam#149).
  for (const model of [
    'T8113-X',
    'T9999-ZZ',
    'T8410-C',
    'T8410C',
    'T8W11C',
    'T8419N',
    'T9999AB',
    'T9999ABC',
    'T8410C21',
  ])
    assert.deepEqual(issue(model).issues[0], {
      index: 2,
      deviceId: 'PRIVATE_SERIAL',
      code: 'unsupported_device',
      deviceModel: model,
      deviceType: 95,
    });
  assert.equal(issue('T8113-Z', 8).devices.length, 3);
  assert.equal(issue('T8113-V', 8).devices.length, 3);
  assert.equal(issue('T8160-C', 19).devices.length, 3);
  assert.equal(issue('T8142-Z', 15).devices.length, 3);
  // ha-eufy-cam#315: only the reported T8142-R/15 pair.
  assert.equal(issue('T8142-R', 15).devices.length, 3);
  // ha-eufy-cam#327: only the reported T8140-Z/14 pair.
  assert.equal(issue('T8140-Z', 14).devices.length, 3);
  // ha-eufy-cam#352: only the reported T8114-Z/9 pair.
  assert.equal(issue('T8114-Z', 9).devices.length, 3);
  assert.equal(issue('T8410C', 31).devices.length, 3);
  assert.equal(issue('T8410', 31).devices.length, 3);
  assert.equal(issue('T8210', 7).devices.length, 3);
  assert.equal(issue('T8210C', 7).devices.length, 3);
  // ha-eufy-cam#252: only the reported T8215/97 pair. T8224/97 above stays rejected.
  assert.equal(issue('T8215', 97).devices.length, 3);
  // ha-eufy-cam#283: only the reported T8404/314 pair.
  assert.equal(issue('T8404', 314).devices.length, 3);
  // ha-eufy-cam#319: only the reported T8419/10009 pair.
  assert.equal(issue('T8419', 10009).devices.length, 3);
  // ha-eufy-cam#403: only the reported T8W11C/10010 and T8W11C/10008 pairs.
  assert.equal(issue('T8W11C', 10010).devices.length, 3);
  assert.equal(issue('T8W11C', 10008).devices.length, 3);
  for (const [model, type] of [
    ['T8160-C', 23],
    ['T8142-Z', 14],
    ['T8142-R', 14],
    ['T8142-R', 19],
    ['T8142R', 15],
    ['T8142-RR', 15],
    ['T8140-Z', 15],
    ['T8140-Z', 8],
    ['T8140Z', 14],
    ['T8140-ZZ', 14],
    ['T8114-Z', 8],
    ['T8114-Z', 14],
    ['T8114Z', 9],
    ['T8114-ZZ', 9],
    ['T8410C', 30],
    ['T8210', 16],
    ['T8210C', 16],
    ['T8212', 7],
    ['T8215', 96],
    ['T8215', 7],
    ['T8215', 94],
    ['T8215C', 97],
    ['T8215-Z', 97],
    ['T8216', 97],
    ['T8404', 31],
    ['T8404', 313],
    ['T8404', 315],
    ['T8404C', 314],
    ['T8404-Z', 314],
    ['T8405', 314],
    ['T817L', 314],
    ['T8419', 10008],
    ['T8419', 10010],
    ['T8419', 10011],
    ['T8419', 104],
    ['T8419N', 10009],
    ['T8419N', 10011],
    ['T8W11P', 10009],
    ['T8419-C', 10009],
    ['T8W11C', 10009],
    ['T8W11C', 10011],
    ['T8W11C', 104],
    ['T8W11P', 10010],
    ['T8W11P', 10008],
    ['T8W11', 10010],
  ])
    assert.deepEqual(issue(model, type).issues[0], {
      index: 2,
      deviceId: 'PRIVATE_SERIAL',
      code: 'unsupported_device',
      deviceModel: model,
      deviceType: type,
    });
  // Lower case and whitespace stay rejected and outside the bounded model diagnostic.
  for (const [model, type] of [
    ['t8215', 97],
    ['T8215 ', 97],
    ['t8404', 314],
    ['T8404 ', 314],
    ['t8419', 10009],
    ['T8419 ', 10009],
    ['t8w11c', 10010],
    ['T8W11C ', 10008],
    // A suffix after the three unhyphenated characters is outside the bound too.
    ['T8W11C-Z', 10010],
  ])
    assert.deepEqual(issue(model, type).issues[0], {
      index: 2,
      deviceId: 'PRIVATE_SERIAL',
      code: 'unsupported_device',
      deviceType: type,
    });
  // A string type is not a numeric device type.
  assert.deepEqual(issue('T8215', '97').issues[0], {
    index: 2,
    deviceId: 'PRIVATE_SERIAL',
    code: 'invalid_device_relationship',
  });
  for (const model of [
    undefined,
    null,
    8224,
    {},
    [],
    'T8224PRIVATE_SERIAL',
    'T8224-PRIVATE_SERIAL',
    'T8224-ABC',
    'T8224-',
    'T8224-z',
    'T8224\nPRIVATE_TOKEN',
    'T8224\r',
    'T8224\u001b[31m',
    ' T8224',
    't8224',
    '192.0.2.1',
    'PRIVATE_NAME',
    'T9999'.repeat(1000),
    // Widened shape: nine characters, mixed forms, case, separators and serial-like values.
    'T9999ABCD',
    'T8410C21X',
    'T8224A-B',
    'T8410C-Z',
    'T8410c',
    'T8410Cc',
    'T8410_C',
    'T8410.C',
    'T841',
    'T8410P0000000000',
    'T8410C0000000000',
    'T8030000000000000',
    'T8410C\n',
    'T8410C\r',
    'T8410\tC',
    'T8410C\u0000',
    'T8410 C',
    'T8410C ',
    ' T8410C',
    'T8410\u00a0C',
    'T8410\u200bC',
    'T8410C\u200b',
    '\uff348410C',
    '\u04228410C',
  ]) {
    const rejection = issue(model).issues[0];
    assert.deepEqual(rejection, {
      index: 2,
      deviceId: 'PRIVATE_SERIAL',
      code: 'unsupported_device',
      deviceType: 95,
    });
  }
  for (const type of [0, 65535]) assert.equal(issue('T9999', type).issues[0].deviceType, type);
  for (const type of [-1, 65536, Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(issue('T9999', type).issues[0], {
      index: 2,
      deviceId: 'PRIVATE_SERIAL',
      code: 'unsupported_device',
      deviceModel: 'T9999',
    });
  }
  for (const type of ['95', null, {}, [], 1.5, NaN, Infinity]) {
    assert.deepEqual(issue('T9999', type).issues[0], {
      index: 2,
      deviceId: 'PRIVATE_SERIAL',
      code: 'invalid_device_relationship',
    });
  }
});

test('rejection context preserves received firmware and parent evidence without guessing', () => {
  const rejected = {
    ...camera('UNKNOWN'),
    device_model: 'T9999',
    main_sw_version: '0.2.1.8',
    main_hw_version: '1.0',
  };
  const get = (row, parents = [{ ...base(), main_sw_version: '3.8.6.0' }]) =>
    discover([...parents, row]).result.issues.find((i) => i.deviceId === 'UNKNOWN');
  assert.deepEqual(get(rejected).context, {
    firmware: '0.2.1.8',
    hardware: '1.0',
    parentStatus: 'present',
    parentId: 'HB',
    parentModel: 'T8030',
    parentFirmware: '3.8.6.0',
  });
  for (const [parent_sn, status] of [
    ['', 'none'],
    ['UNKNOWN', 'self'],
    ['MISSING', 'missing'],
    ['HB\n', 'invalid'],
  ]) {
    const value = get({ ...rejected, parent_sn }).context;
    assert.equal(value.parentStatus, status);
    assert.equal(value.parentId, undefined);
  }
  assert.equal(get(rejected, [base(), base()]).context.parentStatus, 'ambiguous');
  for (const version of [
    '1\n',
    'PRIVATE_TOKEN',
    '1.2.3.4.5',
    '12345',
    '1'.repeat(1000),
    null,
    {},
    42,
  ]) {
    const value = get({ ...rejected, main_sw_version: version, main_hw_version: version }, [
      { ...base(), main_sw_version: version, device_model: 'T8030\nPRIVATE' },
    ]).context;
    assert.equal(value.firmware, undefined);
    assert.equal(value.hardware, undefined);
    assert.equal(value.parentFirmware, undefined);
    assert.equal(value.parentModel, undefined);
  }
  assert.equal(get({ ...rejected, device_type: null }).context.firmware, '0.2.1.8');
  // The parent model uses the same bound as the rejected model (ha-eufy-cam#149).
  for (const [device_model, parentModel] of [
    ['T8W11C', 'T8W11C'],
    ['T8410C', 'T8410C'],
    ['T9999ABCD', undefined],
    ['T8410C0000000000', undefined],
    ['T8410c', undefined],
  ])
    assert.equal(
      get(rejected, [{ ...base(), device_model }]).context.parentModel,
      parentModel,
      device_model,
    );
});
