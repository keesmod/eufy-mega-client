import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { DeviceTransport } from '../dist/device-transport.js';
import { discover } from '../dist/discovery.js';
import {
  accessoryProfiles,
  deviceProfiles,
  exactDeviceProfile,
  variantProfile,
  variantTypes,
} from '../dist/device-profiles.js';
import { Station } from '../dist/vendor/http/index.js';
import { VideoCodec } from '../dist/vendor/p2p/types.js';
import { mediaFixture } from './fixtures/media.mjs';

// Synthetic inventory. A variant is recognition with software evidence, not hardware support.
const HB = 'T8030_SYNTHETIC';
const owner = (extra = {}) => ({
  category: 'eufy_security',
  device_sn: HB,
  parent_sn: '',
  device_model: 'T8030',
  device_type: 18,
  device_name: 'Base',
  main_sw_version: '3.8.6.0',
  p2p_did: 'synthetic',
  member: { admin_user_id: 'synthetic' },
  params: [],
  ...extra,
});
const camera = (device_model, device_type, extra = {}) => ({
  category: 'eufy_security',
  device_sn: 'CAM',
  parent_sn: HB,
  device_model,
  device_type,
  device_name: 'Camera',
  device_channel: 2,
  main_sw_version: '1.2.3',
  params: [],
  ...extra,
});
/** The listed models of every type that admits a variant, written out independently. */
const listed = {
  1: ['T8111'],
  4: ['T8112'],
  7: ['T8210', 'T8210C'],
  8: ['T8113', 'T8113-Z', 'T8113-V'],
  9: ['T8114', 'T8114-Z'],
  14: ['T8140', 'T8140-Z'],
  15: ['T8142', 'T8142-Z', 'T8142-R'],
  19: ['T8160', 'T8160-C'],
  23: ['T8161'],
  24: ['T8600'],
  26: ['T8162'],
  30: ['T8400'],
  31: ['T8410', 'T8410C'],
  32: ['T8130'],
  33: ['T8131'],
  34: ['T8401'],
  35: ['T8411'],
  45: ['T8441'],
  46: ['T8442'],
  47: ['T8425'],
  48: ['T8170'],
  49: ['T8144'],
  60: ['T8122'],
  61: ['T8123'],
  62: ['T8124'],
  63: ['T8134'],
  64: ['T8B00'],
  87: ['T8426'],
  88: ['T8171'],
  89: ['T8172'],
  91: ['T8213'],
  94: ['T8214'],
  95: ['T8224'],
  96: ['T8224', 'T8223'],
  97: ['T8215'],
  98: ['T8173'],
  100: ['T8414'],
  104: ['T8416'],
  105: ['T8417'],
  111: ['T86P2'],
  314: ['T8404'],
  10005: ['T81A0'],
  10008: ['T8W11C'],
  10009: ['T8419'],
  10010: ['T8W11C'],
  10031: ['T817L'],
  10035: ['T8110'],
};
const admitted = (rows) => {
  const { result, relationships } = discover(rows);
  const device = result.devices.find((d) => d.id === 'CAM');
  return { result, device, relationship: relationships.get('CAM') };
};
const refused = (rows, message) => {
  const { result, device } = admitted(rows);
  assert.equal(device, undefined, message);
  const issue = result.issues.find((i) => i.deviceId === 'CAM');
  assert.equal(issue?.code, 'unsupported_device', message);
  return issue;
};
async function transport(rows, check) {
  const original = Station.getInstance;
  Station.getInstance = async (_provider, wire) =>
    Object.assign(new EventEmitter(), {
      getSerial: () => wire.station_sn,
      setConnectionType() {},
      setKeyWithoutAnswer() {},
      initialize() {},
      update() {},
      dispose: async () => {},
      hasProperty: () => false,
      isConnected: () => false,
    });
  const t = new DeviceTransport();
  try {
    const inventory = discover(rows);
    await t.load(inventory.raw, inventory);
    await check(t);
  } finally {
    await t.close();
    Station.getInstance = original;
  }
}

test('variant types are exactly the HomeBase 3 camera types, each with one family', () => {
  assert.deepEqual(
    variantTypes,
    Object.keys(listed)
      .map(Number)
      .sort((a, b) => a - b),
  );
  assert.equal(Object.isFrozen(variantTypes), true);
  for (const [type, models] of Object.entries(listed)) {
    const variant = variantProfile(camera('T9999', Number(type)));
    assert.equal(Object.isFrozen(variant), true);
    for (const model of models) {
      const exact = deviceProfiles[model];
      assert.equal(exactDeviceProfile(camera(model, Number(type))), exact);
      assert.equal(variantProfile(camera(model, Number(type))), undefined, model);
      assert.equal(variant.family, exact.family, model);
      assert.equal(variant.selfNamedPushes, exact.selfNamedPushes, model);
    }
    assert.deepEqual(variant.features, { snapshot: 'h3', live: 'h3', recordings: 'h3' });
    assert.equal(variant.topology, 'h3');
    for (const key of ['presets', 'panTilt', 'talkback', 'talkbackCommand', 'light', 'enable'])
      assert.equal(key in variant, false, key);
    for (const key of ['experimentalStandalone', 'standaloneEvents'])
      assert.equal(key in variant, false, key);
  }
});

for (const [model, type] of [
  // New spellings of listed models.
  ['T8142-X', 15],
  ['T8142R', 15],
  ['T8113-Q', 8],
  ['T8140-ZZ', 14],
  ['T8410P', 31],
  ['T8215-Z', 97],
  ['T8W11P', 10009],
  // An unlisted model code with a known type.
  ['T8212', 7],
  ['T8216', 97],
  // A listed model with another known type of its own family, as T8224/96 once was.
  ['T8223', 95],
  ['T8400', 31],
  ['T8W11C', 10009],
])
  test(`${model}/${type} is admitted as a variant under its HomeBase 3`, () => {
    const { result, device, relationship } = admitted([owner(), camera(model, type)]);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(relationship, { kind: 'station', ownerId: HB });
    assert.equal(device.variant, true);
    assert.equal(device.model, model);
    assert.equal(device.kind, 'camera');
    assert.equal(device.stationId, HB);
    assert.equal('light' in device, false);
    assert.equal('enabled' in device, false);
  });

test('a listed pair and the HomeBase never carry the variant mark', async () => {
  const rows = [owner(), camera('T8142', 15)];
  for (const device of discover(rows).result.devices) assert.equal('variant' in device, false);
  await transport(rows, async (t) => {
    assert.equal('variant' in t.device('CAM'), false);
    assert.equal('variant' in t.device(HB), false);
  });
});

test('a variant keeps its inventory order and leaves other rows alone', () => {
  const { result } = discover([
    camera('T8142-X', 15),
    owner(),
    camera('T8134', 63, { device_sn: 'SECOND' }),
    camera('T9999', 9999, { device_sn: 'THIRD' }),
  ]);
  assert.deepEqual(
    result.devices.map((d) => [d.id, d.variant]),
    [
      ['CAM', true],
      [HB, undefined],
      ['SECOND', undefined],
    ],
  );
  assert.deepEqual(
    result.issues.map((i) => [i.deviceId, i.code]),
    [['THIRD', 'unsupported_device']],
  );
});

test('a variant needs its own admitted HomeBase 3 in the inventory', () => {
  const variant = camera('T8142-X', 15);
  const other = (extra) => [owner(extra), variant];
  for (const [name, rows] of Object.entries({
    'no parent': [owner(), { ...variant, parent_sn: '' }],
    'self parent': [owner(), { ...variant, parent_sn: 'CAM' }],
    'self parent with a HomeBase-like serial': [
      { ...variant, device_sn: 'T8030_CAM', parent_sn: 'T8030_CAM' },
      { ...variant, parent_sn: 'T8030_CAM' },
    ],
    'missing parent': [variant],
    'other parent': [owner(), { ...variant, parent_sn: 'T8030_OTHER' }],
    'duplicate parent': [owner(), owner(), variant],
    'parent of another category': other({ category: 'other' }),
    'parent model': other({ device_model: 'T8010', device_type: 0 }),
    'parent type': other({ device_type: 25 }),
    'nested parent': other({ parent_sn: 'T8030_OTHER' }),
    'malformed parent relationship': other({ parent_sn: null }),
    'parent serial': [owner({ device_sn: 'HB' }), { ...variant, parent_sn: 'HB' }],
    'old parent firmware': other({ main_sw_version: '2.0.9.6' }),
    'unknown parent firmware': other({ main_sw_version: undefined }),
  }))
    refused(rows, name);
  const issue = refused([owner({ main_sw_version: '2.0.9.6' }), variant]);
  assert.equal(issue.deviceModel, 'T8142-X');
  assert.equal(issue.deviceType, 15);
  assert.equal(issue.context.parentFirmware, '2.0.9.6');
});

test('the standalone option never admits a variant without its HomeBase', () => {
  for (const [model, type] of [
    ['T8410P', 31],
    ['T8400-Z', 30],
  ])
    for (const parent_sn of ['', 'CAM']) {
      const { result } = discover([camera(model, type, { parent_sn })], {
        experimentalStandalone: true,
      });
      assert.deepEqual(result.devices, []);
      assert.equal(result.issues[0].code, 'unsupported_device');
    }
});

test('unknown types, other products and other families stay refused', () => {
  for (const [model, type] of [
    // Unknown or never admitted types.
    ['T8142-X', 9999],
    ['T8419N', 10011],
    ['T8220', 16],
    ['T8423', 38],
    ['T8150', 110],
    ['T8E00', 301],
    // Standalone profiles with blocked media, by type and by model.
    ['T8424-Z', 39],
    ['T8424', 47],
    ['T84A1V', 151],
    ['T84A1', 10005],
    ['T8200X', 5],
    ['T8453-Z', 133],
    // Camera-bearing locks and parcel boxes.
    ['T8530V', 55],
    ['T8790-Z', 90],
    ['T85V1', 203],
    // A listed model of another family, a HomeBase and accessories.
    ['T8142', 63],
    ['T8213', 19],
    ['T8530', 15],
    ['T8030', 15],
    ...Object.keys(accessoryProfiles).map((accessory) => [accessory, 15]),
    ['T8142-X', 18],
    ['T8910', 10],
    ['T8900-Z', 2],
  ]) {
    const issue = refused([owner(), camera(model, type)], `${model}/${type}`);
    assert.equal(issue.deviceModel, model);
    assert.equal(issue.deviceType, type);
  }
});

test('a malformed model code never becomes a variant', () => {
  for (const model of [
    undefined,
    null,
    '',
    8142,
    {},
    ['T8142'],
    't8142',
    'T8142 ',
    ' T8142',
    'T8142\n',
    'T8142-',
    'T8142-z',
    'T8142-ABC',
    'T8W11C-Z',
    'T8142ABCD',
    'E8142',
    'T8142P0000000000',
    'constructor',
  ]) {
    assert.equal(variantProfile(camera(model, 15)), undefined);
    assert.equal(
      refused([owner(), camera(model, 15)], String(model)).deviceModel === undefined,
      true,
    );
  }
  for (const type of ['15', null, 15.5, NaN])
    assert.equal(variantProfile(camera('T8142-X', type)), undefined);
});

test('every variant uses the adapter, events and media admission of its listed model', async () => {
  const events = [
    'motion',
    'person',
    'ring',
    'vehicle',
    'pet',
    'crying',
    'sound',
    'package_delivered',
    'package_stranded',
    'package_taken',
    'loitering',
    'radar_motion',
    'dog',
    'dog_lick',
    'dog_poop',
  ];
  const rows = Object.entries(listed).flatMap(([type, [model]]) => [
    camera(model, Number(type), { device_sn: `EXACT_${type}` }),
    camera('T9999', Number(type), { device_sn: `VARIANT_${type}` }),
  ]);
  // One inventory holds fewer than 100 rows.
  for (let i = 0; i < rows.length; i += 40)
    await transport([owner(), ...rows.slice(i, i + 40)], async (t) => {
      for (const { device_sn } of rows.slice(i, i + 40)) {
        if (!device_sn.startsWith('VARIANT_')) continue;
        const exact = device_sn.replace('VARIANT', 'EXACT');
        assert.equal(
          t.cameras.get(device_sn).constructor,
          t.cameras.get(exact).constructor,
          device_sn,
        );
        for (const event of events)
          assert.equal(
            t.supportsEvent(device_sn, event),
            t.supportsEvent(exact, event),
            `${device_sn} ${event}`,
          );
        assert.equal(t.device(device_sn).variant, true);
        const { snapshot, live, recordings, ...commands } = t.cameraCapabilities(device_sn);
        for (const media of [snapshot, live, recordings])
          assert.deepEqual(media, { available: true, status: 'experimental', reason: null });
        for (const [name, command] of Object.entries(commands))
          assert.equal(command.available, false, `${device_sn} ${name}`);
      }
    });
});

test('a variant sends the same live start and stop commands as its listed model', () => {
  const key = { exportKey: () => ({ n: Buffer.from([0, 171, 205]) }) };
  const commands = async (model, type) => {
    const sent = [];
    await transport([owner(), camera(model, type)], async (t) => {
      const station = Object.create(Station.prototype);
      station.rawStation = {
        station_sn: HB,
        device_type: 18,
        main_sw_version: '3.8.6.0',
        member: { admin_user_id: 'synthetic' },
      };
      station.isLiveStreaming = () => false;
      station.p2pSession = {
        getRSAPrivateKey: () => key,
        sendCommandWithStringPayload: (command) => sent.push(command),
        sendCommandWithInt: (command) => sent.push(command),
      };
      for (const codec of [VideoCodec.H264, VideoCodec.H265])
        station.startLivestream(t.cameras.get('CAM'), codec);
      station.isLiveStreaming = () => true;
      station.stopLivestream(t.cameras.get('CAM'));
    });
    assert.equal(sent.length, 3, `${model}/${type}`);
    return sent;
  };
  return (async () => {
    for (const [type, [model]] of Object.entries(listed))
      assert.deepEqual(await commands('T9999', Number(type)), await commands(model, Number(type)));
  })();
});

test('a variant streams, stops and refuses every command feature without sending it', async () => {
  const f = await mediaFixture({
    model: 'T8425-Z',
    type: 47,
    topology: 'H3',
    firmware: '1.2.3',
    owner: { model: 'T8030', type: 18, firmware: '3.8.6.0' },
  });
  try {
    const id = f.camera.device_sn;
    for (const command of [
      () => f.transport.moveToPreset(id, 0),
      () => f.transport.panTiltStep(id, 'left'),
      () => f.transport.startTalkback(id),
      () => f.transport.setLight(id, true),
      () => f.transport.setEnabled(id, false),
    ])
      await assert.rejects(command, { code: 'operation_outside_hardware_scope' });
    const opening = f.transport.startLive(id);
    await new Promise((resolve) => setImmediate(resolve));
    f.startEvent();
    const live = await opening;
    assert.equal(f.counts.starts, 1);
    const stop = live.stop();
    f.ack();
    assert.deepEqual(await stop, { confirmed: true, reason: 'device' });
  } finally {
    await f.close();
  }
});

test('only a T8404 type variant has its self-named detection pushes routed to its HomeBase', () =>
  transport(
    [owner(), camera('T8404-Z', 314), camera('T817L-Z', 10031, { device_sn: 'C31' })],
    async (t) => {
      const push = (id, type) => ({ device_sn: id, station_sn: id, type, event_type: 3102 });
      assert.equal(t.routePush(push('CAM', 314)).station_sn, HB);
      assert.equal(t.routePush(push('C31', 10031)).station_sn, 'C31');
    },
  ));
