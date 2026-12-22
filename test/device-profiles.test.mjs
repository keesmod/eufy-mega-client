import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import {
  deviceProfiles,
  exactDeviceProfile,
  modelProfile,
  profileEvidence,
} from '../dist/device-profiles.js';
import { discover } from '../dist/discovery.js';
import { enableForm } from '../dist/enable.js';
import { hasCameraMedia } from '../dist/camera-media.js';
import { EufyError } from '../dist/index.js';
import { BatteryDoorbellCamera, CommandName, IndoorCamera } from '../dist/vendor/http/index.js';
import { renderDeviceProfiles } from '../scripts/device-profiles.mjs';
import { profileBaseline } from './fixtures/device-profile-baseline.mjs';
import { mediaFixture } from './fixtures/media.mjs';
import { indoorMedia } from './fixtures/indoor-media.mjs';
import { batteryDoorbellMedia } from './fixtures/battery-doorbell-media.mjs';

test('registry contains exactly the characterized profiles with explicit immutable feature policy', async () => {
  assert.deepEqual(
    Object.keys(deviceProfiles).sort(),
    profileBaseline.map(([model]) => model).sort(),
  );
  assert.equal(Object.isFrozen(deviceProfiles), true);
  for (const [model, type, kind, , , , policy] of profileBaseline) {
    const profile = deviceProfiles[model];
    assert.equal(profile.type, type);
    assert.equal(profile.kind, kind);
    assert.deepEqual(profile.features, { snapshot: policy, live: policy, recordings: policy });
    assert.equal(Object.isFrozen(profile), true);
    assert.equal(Object.isFrozen(profile.features), true);
    await access(new URL(`../docs/${profileEvidence[profile.family]}`, import.meta.url));
    assert.equal(exactDeviceProfile({ device_model: model, device_type: type }), profile);
    assert.equal(exactDeviceProfile({ device_model: model, device_type: -1 }), undefined);
  }
});

test('ha-eufy-cam#229, #431: only T8170 and T8425 offer preset moves', () => {
  for (const [model, profile] of Object.entries(deviceProfiles))
    assert.equal(profile.presets, ['T8170', 'T8425'].includes(model) ? true : undefined, model);
  assert.equal(Object.isFrozen(deviceProfiles.T8170), true);
  assert.equal(Object.isFrozen(deviceProfiles.T8425), true);
});

test('ha-eufy-cam#430 and #488: only T8170, T8425 and T8410 offer pan and tilt steps', () => {
  // ha-eufy-cam#488: the T8410 on both routes, under a HomeBase 3 and standalone.
  const routes = { T8170: ['h3'], T8425: ['h3'], T8410: ['h3', 'standalone'] };
  for (const [model, profile] of Object.entries(deviceProfiles))
    assert.deepEqual(profile.panTilt, routes[model], model);
  for (const model of Object.keys(routes)) {
    assert.equal(Object.isFrozen(deviceProfiles[model]), true, model);
    assert.equal(Object.isFrozen(deviceProfiles[model].panTilt), true, model);
  }
  // The standalone route needs the standalone opt-in of the same profile.
  assert.equal(deviceProfiles.T8410.experimentalStandalone, true);
});

test('ha-eufy-cam#434 and #431: only T8170, T8160, T8213, T8214, T8425 and T8W11C offer talkback', () => {
  const models = ['T8170', 'T8160', 'T8213', 'T8214', 'T8425', 'T8W11C'];
  for (const [model, profile] of Object.entries(deviceProfiles))
    assert.equal(profile.talkback, models.includes(model) ? true : undefined, model);
  for (const model of models) assert.equal(Object.isFrozen(deviceProfiles[model]), true, model);
});

test('ha-eufy-cam#434: only T8160 starts talkback with CMD_START_TALKBACK', () => {
  for (const [model, profile] of Object.entries(deviceProfiles))
    assert.equal(profile.talkbackCommand, model === 'T8160' ? true : undefined, model);
});

test('ha-eufy-cam#360 and #475: only T8425 and T8600 offer the light switch', () => {
  for (const [model, profile] of Object.entries(deviceProfiles))
    assert.equal(profile.light, ['T8425', 'T8600'].includes(model) ? true : undefined, model);
  assert.equal(Object.isFrozen(deviceProfiles.T8425), true);
  assert.equal(Object.isFrozen(deviceProfiles.T8600), true);
});

test('ha-eufy-cam#396 and #488: only six exact models offer the camera switch', () => {
  // ha-eufy-cam#488: the T8400 and T8410 on both routes, under a HomeBase 3 and standalone.
  const routes = {
    'T8114-Z': ['h3'],
    T8160: ['h3'],
    T8214: ['h3'],
    T8425: ['h3'],
    T8400: ['h3', 'standalone'],
    T8410: ['h3', 'standalone'],
  };
  for (const [model, profile] of Object.entries(deviceProfiles)) {
    assert.deepEqual(profile.enable, routes[model], model);
    if (routes[model]) {
      assert.equal(Object.isFrozen(profile), true, model);
      assert.equal(Object.isFrozen(profile.enable), true, model);
    }
    // ha-eufy-cam#488: every admitted type has a switch form on each listed route, so a
    // profile never offers a switch whose vendored envelope the client cannot confirm.
    for (const type of profile.enable ? [profile.type, ...(profile.reportedTypes ?? [])] : [])
      for (const route of profile.enable)
        assert.ok(
          enableForm(route, { device_model: model, device_type: type, main_sw_version: '9.9.9.9' }),
          `${model}/${type} ${route}`,
        );
  }
  // The standalone route needs the experimental standalone admission of the same profile.
  for (const model of ['T8400', 'T8410'])
    assert.equal(deviceProfiles[model].experimentalStandalone, true, model);
});

test('only T8224 and T8W11C admit a reported type, and only for those exact pairs', () => {
  for (const [model, profile] of Object.entries(deviceProfiles))
    if (!['T8224', 'T8W11C'].includes(model)) assert.equal(profile.reportedTypes, undefined, model);
  // ha-eufy-cam#403: the T8W11C pairs are covered in its own test below.
  assert.deepEqual(deviceProfiles.T8W11C.reportedTypes, [10008]);
  const c30 = deviceProfiles.T8224;
  assert.deepEqual(c30.reportedTypes, [96]);
  assert.equal(Object.isFrozen(c30.reportedTypes), true);
  assert.equal(exactDeviceProfile({ device_model: 'T8224', device_type: 96 }), c30);
  for (const [device_model, device_type] of [
    ['T8224', 97],
    ['T8224', '96'],
    ['T8223', 95],
    ['T8214', 96],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined);
  const owner = {
    device_model: 'T8030',
    device_type: 18,
    device_sn: 'T8030_SYNTHETIC',
    main_sw_version: '2.0.9.7',
  };
  const camera = { device_model: 'T8224', device_type: 96, parent_sn: owner.device_sn };
  for (const feature of ['snapshot', 'live', 'recordings']) {
    assert.equal(hasCameraMedia(camera, owner, feature), true);
    assert.equal(hasCameraMedia(camera, { ...owner, main_sw_version: '2.0.9.6' }, feature), false);
    assert.equal(hasCameraMedia({ ...camera, device_type: 9999 }, owner, feature), false);
  }
});

for (const model of ['T8113-Z', 'T8113-V']) {
  test(`${model} carries the exact T8113 policy and actual H3 owner`, () => {
    const suffixed = deviceProfiles[model];
    assert.deepEqual({ ...suffixed }, { ...deviceProfiles.T8113 });
    assert.equal(exactDeviceProfile({ device_model: model, device_type: 8 }), suffixed);
    for (const [device_model, device_type] of [
      [model, 9],
      [model, '8'],
      ['T8113-X', 8],
      [model.replace('-', ''), 8],
      [model.toLowerCase(), 8],
      [model + ' ', 8],
    ])
      assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
    const owner = {
      category: 'eufy_security',
      device_model: 'T8030',
      device_type: 18,
      device_sn: 'T8030_SYNTHETIC',
      parent_sn: '',
      main_sw_version: '3.8.7.4',
    };
    const camera = {
      category: 'eufy_security',
      device_sn: 'CAM',
      device_model: model,
      device_type: 8,
      parent_sn: owner.device_sn,
      main_sw_version: '3.0.7.8',
    };
    const result = discover([owner, camera]);
    assert.deepEqual(result.relationships.get('CAM'), {
      kind: 'station',
      ownerId: owner.device_sn,
    });
    assert.equal(result.result.devices[1].model, model);
    for (const feature of ['snapshot', 'live', 'recordings']) {
      assert.equal(hasCameraMedia(camera, owner, feature), true);
      assert.equal(hasCameraMedia(camera, { ...owner, device_model: 'T8002' }, feature), false);
      assert.equal(
        hasCameraMedia(camera, { ...owner, main_sw_version: '2.0.9.6' }, feature),
        false,
      );
      assert.equal(hasCameraMedia({ ...camera, parent_sn: 'OTHER' }, owner, feature), false);
    }
    assert.equal(
      discover([owner, { ...camera, parent_sn: 'CAM' }]).result.issues[0].code,
      'invalid_device_relationship',
    );
  });
}

// ha-eufy-cam#149: the reported owner and camera firmware. Synthetic identities only.
const reportedOwner = {
  category: 'eufy_security',
  device_model: 'T8030',
  device_type: 18,
  device_sn: 'T8030_SYNTHETIC',
  parent_sn: '',
  main_sw_version: '3.8.7.4',
};
const h3Policy = { snapshot: 'h3', live: 'h3', recordings: 'h3' };
// The additional-H3 owner gates every admitted feature, unlike the established route.
function assertH3OwnerGates(camera, owner) {
  for (const feature of ['snapshot', 'live', 'recordings']) {
    assert.equal(hasCameraMedia(camera, owner, feature), true, feature);
    for (const other of [
      undefined,
      { ...owner, device_model: 'T8002' },
      { ...owner, main_sw_version: '2.0.9.6' },
      { ...owner, main_sw_version: undefined },
    ])
      assert.equal(hasCameraMedia(camera, other, feature), false, feature);
    assert.equal(hasCameraMedia({ ...camera, parent_sn: 'OTHER' }, owner, feature), false);
    assert.equal(
      hasCameraMedia({ ...camera, parent_sn: 'HB' }, { ...owner, device_sn: 'HB' }, feature),
      false,
    );
    assert.equal(hasCameraMedia({ ...camera, parent_sn: '' }, owner, feature), false);
  }
}

test('T8160-C has the T8160 type and adapter with the additional-H3 media policy', () => {
  const profile = deviceProfiles['T8160-C'];
  // Not a copy of the T8160 row: established media stays with the original four models.
  assert.deepEqual(
    { ...profile, features: { ...profile?.features } },
    { type: 19, kind: 'camera', family: 'eufycam', topology: 'h3', features: h3Policy },
  );
  assert.equal(deviceProfiles.T8160.features.live, 'established');
  assert.equal(exactDeviceProfile({ device_model: 'T8160-C', device_type: 19 }), profile);
  for (const [device_model, device_type] of [
    ['T8160-C', 23],
    ['T8160-C', 31],
    ['T8160-C', '19'],
    ['T8160-X', 19],
    ['T8160-Z', 19],
    ['T8160-CC', 19],
    ['T8160C', 19],
    ['t8160-c', 19],
    ['T8160-c', 19],
    ['T8160-C ', 19],
    [' T8160-C', 19],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  const camera = {
    category: 'eufy_security',
    device_sn: 'CAM',
    device_model: 'T8160-C',
    device_type: 19,
    parent_sn: reportedOwner.device_sn,
    main_sw_version: '1.5.8.6',
    main_hw_version: '0.0.3.7',
  };
  const result = discover([reportedOwner, camera]);
  assert.deepEqual(result.relationships.get('CAM'), {
    kind: 'station',
    ownerId: reportedOwner.device_sn,
  });
  assert.equal(result.result.devices[1].model, 'T8160-C');
  assert.equal(result.result.devices[1].firmware, '1.5.8.6');
  assert.deepEqual(result.result.issues, []);
  assertH3OwnerGates(camera, reportedOwner);
  // The original T8160 keeps its model-only check, so only T8160-C needs the owner.
  for (const feature of ['snapshot', 'live', 'recordings']) {
    assert.equal(hasCameraMedia({ ...camera, device_model: 'T8160' }, undefined, feature), true);
    assert.equal(hasCameraMedia(camera, undefined, feature), false);
  }
  for (const parent_sn of ['', 'CAM'])
    assert.deepEqual(discover([reportedOwner, { ...camera, parent_sn }]).relationships.get('CAM'), {
      kind: 'unsupported',
      reason: 'invalid_device_relationship',
    });
  assert.equal(
    discover([reportedOwner, { ...camera, parent_sn: 'HB\n' }]).result.issues[0].code,
    'invalid_device_relationship',
  );
});

// ha-eufy-cam#236: three eufyCam 2C Pro cameras reported as T8142-Z/15 under a T8030.
test('T8142-Z has the T8142 type and adapter with the additional-H3 media policy', () => {
  const profile = deviceProfiles['T8142-Z'];
  // Not a copy of the T8142 row: established media stays with the original four models.
  assert.deepEqual(
    { ...profile, features: { ...profile?.features } },
    { type: 15, kind: 'camera', family: 'eufycam', topology: 'h3', features: h3Policy },
  );
  assert.equal(deviceProfiles.T8142.features.live, 'established');
  assert.equal(exactDeviceProfile({ device_model: 'T8142-Z', device_type: 15 }), profile);
  for (const [device_model, device_type] of [
    ['T8142-Z', 8],
    ['T8142-Z', 14],
    ['T8142-Z', '15'],
    ['T8142R', 15],
    ['T8142-V', 15],
    ['T8142-ZZ', 15],
    ['T8142Z', 15],
    ['t8142-z', 15],
    ['T8142-z', 15],
    ['T8142-Z ', 15],
    [' T8142-Z', 15],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  const camera = {
    category: 'eufy_security',
    device_sn: 'CAM',
    device_model: 'T8142-Z',
    device_type: 15,
    parent_sn: reportedOwner.device_sn,
    main_sw_version: '3.3.8',
  };
  const result = discover([reportedOwner, camera]);
  assert.deepEqual(result.relationships.get('CAM'), {
    kind: 'station',
    ownerId: reportedOwner.device_sn,
  });
  assert.equal(result.result.devices[1].model, 'T8142-Z');
  assert.equal(result.result.devices[1].firmware, '3.3.8');
  assert.deepEqual(result.result.issues, []);
  assertH3OwnerGates(camera, reportedOwner);
  // The original T8142 keeps its model-only check, so only T8142-Z needs the owner.
  for (const feature of ['snapshot', 'live', 'recordings']) {
    assert.equal(hasCameraMedia({ ...camera, device_model: 'T8142' }, undefined, feature), true);
    assert.equal(hasCameraMedia(camera, undefined, feature), false);
  }
  for (const parent_sn of ['', 'CAM'])
    assert.deepEqual(discover([reportedOwner, { ...camera, parent_sn }]).relationships.get('CAM'), {
      kind: 'unsupported',
      reason: 'invalid_device_relationship',
    });
  assert.equal(
    discover([reportedOwner, { ...camera, parent_sn: 'HB\n' }]).result.issues[0].code,
    'invalid_device_relationship',
  );
});

// ha-eufy-cam#315: a eufyCam 2C Pro reported as T8142-R/15 under a T8030 on 3.8.8.0.
test('T8142-R has the T8142 type and adapter with the additional-H3 media policy', () => {
  const profile = deviceProfiles['T8142-R'];
  // Not a copy of the T8142 row: established media stays with the original four models.
  assert.deepEqual(
    { ...profile, features: { ...profile?.features } },
    { type: 15, kind: 'camera', family: 'eufycam', topology: 'h3', features: h3Policy },
  );
  assert.equal(deviceProfiles.T8142.features.live, 'established');
  assert.equal(exactDeviceProfile({ device_model: 'T8142-R', device_type: 15 }), profile);
  for (const [device_model, device_type] of [
    ['T8142-R', 8],
    ['T8142-R', 14],
    ['T8142-R', 19],
    ['T8142-R', '15'],
    ['T8142R', 15],
    ['T8142-RR', 15],
    ['T8142-R1', 15],
    ['t8142-r', 15],
    ['T8142-r', 15],
    ['T8142-R ', 15],
    [' T8142-R', 15],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  const owner = { ...reportedOwner, main_sw_version: '3.8.8.0' };
  const camera = {
    category: 'eufy_security',
    device_sn: 'CAM',
    device_model: 'T8142-R',
    device_type: 15,
    parent_sn: owner.device_sn,
    main_sw_version: '3.0.5.7',
  };
  const result = discover([owner, camera]);
  assert.deepEqual(result.relationships.get('CAM'), { kind: 'station', ownerId: owner.device_sn });
  assert.equal(result.result.devices[1].model, 'T8142-R');
  assert.equal(result.result.devices[1].firmware, '3.0.5.7');
  assert.deepEqual(result.result.issues, []);
  assertH3OwnerGates(camera, owner);
  // The original T8142 keeps its model-only check, so only T8142-R needs the owner.
  for (const feature of ['snapshot', 'live', 'recordings']) {
    assert.equal(hasCameraMedia({ ...camera, device_model: 'T8142' }, undefined, feature), true);
    assert.equal(hasCameraMedia(camera, undefined, feature), false);
  }
  for (const parent_sn of ['', 'CAM'])
    assert.deepEqual(discover([owner, { ...camera, parent_sn }]).relationships.get('CAM'), {
      kind: 'unsupported',
      reason: 'invalid_device_relationship',
    });
  assert.equal(
    discover([owner, { ...camera, parent_sn: 'HB\n' }]).result.issues[0].code,
    'invalid_device_relationship',
  );
});

// ha-eufy-cam#327: two eufyCam 2 Pro cameras reported as T8140-Z/14 on 4.6.9 under a T8030
// on 3.8.9.4. T8140 already uses the additional-H3 policy, so this row is an exact copy.
test('T8140-Z carries the exact T8140 policy and actual H3 owner', () => {
  const profile = deviceProfiles['T8140-Z'];
  assert.deepEqual({ ...profile }, { ...deviceProfiles.T8140 });
  assert.deepEqual(
    { ...profile, features: { ...profile?.features } },
    { type: 14, kind: 'camera', family: 'eufycam', topology: 'h3', features: h3Policy },
  );
  assert.equal(exactDeviceProfile({ device_model: 'T8140-Z', device_type: 14 }), profile);
  for (const [device_model, device_type] of [
    ['T8140-Z', 8],
    ['T8140-Z', 15],
    ['T8140-Z', '14'],
    ['T8140Z', 14],
    ['T8140-ZZ', 14],
    ['T8140-Z1', 14],
    ['T8140-V', 14],
    ['T8140-R', 14],
    ['t8140-z', 14],
    ['T8140-z', 14],
    ['T8140-Z ', 14],
    [' T8140-Z', 14],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  const owner = { ...reportedOwner, main_sw_version: '3.8.9.4' };
  const camera = {
    category: 'eufy_security',
    device_sn: 'CAM',
    device_model: 'T8140-Z',
    device_type: 14,
    parent_sn: owner.device_sn,
    main_sw_version: '4.6.9',
  };
  // Both reported cameras under the same owner, as in the report.
  const second = { ...camera, device_sn: 'CAM2' };
  const result = discover([owner, camera, second]);
  for (const id of ['CAM', 'CAM2'])
    assert.deepEqual(result.relationships.get(id), { kind: 'station', ownerId: owner.device_sn });
  assert.deepEqual(
    result.result.devices.slice(1).map(({ model, firmware }) => [model, firmware]),
    [
      ['T8140-Z', '4.6.9'],
      ['T8140-Z', '4.6.9'],
    ],
  );
  assert.deepEqual(result.result.issues, []);
  assertH3OwnerGates(camera, owner);
  for (const parent_sn of ['', 'CAM'])
    assert.deepEqual(discover([owner, { ...camera, parent_sn }]).relationships.get('CAM'), {
      kind: 'unsupported',
      reason: 'invalid_device_relationship',
    });
  assert.equal(
    discover([owner, { ...camera, parent_sn: 'HB\n' }]).result.issues[0].code,
    'invalid_device_relationship',
  );
});

// ha-eufy-cam#352: an eufyCam 2 reported as T8114-Z/9 under a HomeBase 3. T8114 already uses
// the additional-H3 policy, so this row is an exact copy. No firmware was reported, so the
// test uses the synthetic camera and owner firmware of the shared media fixtures.
test('T8114-Z carries the exact T8114 policy and actual H3 owner', () => {
  const profile = deviceProfiles['T8114-Z'];
  // ha-eufy-cam#396: the camera switch is the only difference.
  const { enable, ...policy } = profile;
  assert.deepEqual(enable, ['h3']);
  assert.deepEqual(policy, { ...deviceProfiles.T8114 });
  assert.deepEqual(
    { ...policy, features: { ...policy.features } },
    { type: 9, kind: 'camera', family: 'eufycam', topology: 'h3', features: h3Policy },
  );
  assert.equal(exactDeviceProfile({ device_model: 'T8114-Z', device_type: 9 }), profile);
  for (const [device_model, device_type] of [
    ['T8114-Z', 8],
    ['T8114-Z', 14],
    ['T8114-Z', '9'],
    ['T8114Z', 9],
    ['T8114-ZZ', 9],
    ['T8114-Z1', 9],
    ['T8114-V', 9],
    ['T8114-R', 9],
    ['t8114-z', 9],
    ['T8114-z', 9],
    ['T8114-Z ', 9],
    [' T8114-Z', 9],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  const owner = { ...reportedOwner, main_sw_version: '3.8.6.0' };
  const camera = {
    category: 'eufy_security',
    device_sn: 'CAM',
    device_model: 'T8114-Z',
    device_type: 9,
    parent_sn: owner.device_sn,
    main_sw_version: '1.2.3',
  };
  const result = discover([owner, camera]);
  assert.deepEqual(result.relationships.get('CAM'), { kind: 'station', ownerId: owner.device_sn });
  assert.deepEqual(
    result.result.devices.slice(1).map(({ model, firmware }) => [model, firmware]),
    [['T8114-Z', '1.2.3']],
  );
  assert.deepEqual(result.result.issues, []);
  assertH3OwnerGates(camera, owner);
  for (const parent_sn of ['', 'CAM'])
    assert.deepEqual(discover([owner, { ...camera, parent_sn }]).relationships.get('CAM'), {
      kind: 'unsupported',
      reason: 'invalid_device_relationship',
    });
  assert.equal(
    discover([owner, { ...camera, parent_sn: 'HB\n' }]).result.issues[0].code,
    'invalid_device_relationship',
  );
});

// ha-eufy-cam#198: T8210/7 and T8210C/7 rest on public evidence, not on the reporter's row.
test('T8210 and T8210C are admitted only as type 7 with the additional-H3 doorbell policy', () => {
  // Separate profiles with the same policy, not a prefix match.
  assert.notEqual(deviceProfiles.T8210, deviceProfiles.T8210C);
  // T8212 stays a type 7 candidate. No other suffix or type-only admission.
  for (const [device_model, device_type] of [
    ['T8210', 16],
    ['T8210', 91],
    ['T8210', '7'],
    ['T8210C', 16],
    ['T8210C', '7'],
    ['T8212', 7],
    ['T8210P', 7],
    ['T8210-C', 7],
    ['T8210CC', 7],
    ['t8210', 7],
    ['T8210c', 7],
    ['T8210 ', 7],
    [' T8210C', 7],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  for (const model of ['T8210', 'T8210C']) {
    const profile = deviceProfiles[model];
    assert.deepEqual(
      { ...profile, features: { ...profile?.features } },
      { type: 7, kind: 'camera', family: 'battery-doorbell', topology: 'h3', features: h3Policy },
    );
    assert.equal(exactDeviceProfile({ device_model: model, device_type: 7 }), profile);
    const camera = {
      category: 'eufy_security',
      device_sn: 'CAM',
      device_model: model,
      device_type: 7,
      parent_sn: reportedOwner.device_sn,
      main_sw_version: '1.2.3',
    };
    const result = discover([reportedOwner, camera]);
    assert.deepEqual(result.relationships.get('CAM'), {
      kind: 'station',
      ownerId: reportedOwner.device_sn,
    });
    assert.equal(result.result.devices[1].model, model);
    assert.deepEqual(result.result.issues, []);
    assertH3OwnerGates(camera, reportedOwner);
    for (const feature of ['snapshot', 'live', 'recordings'])
      assert.equal(hasCameraMedia(camera, undefined, feature), false);
    for (const parent_sn of ['', 'CAM'])
      assert.deepEqual(
        discover([reportedOwner, { ...camera, parent_sn }]).relationships.get('CAM'),
        { kind: 'unsupported', reason: 'invalid_device_relationship' },
      );
  }
});

// ha-eufy-cam#252: a Video Doorbell S4 reported as T8215/97 under a T8030 on 2026-11-10.
test('T8215 admits only the reported Video Doorbell S4 pair, with media commands only', async () => {
  const profile = deviceProfiles.T8215;
  assert.deepEqual(
    { ...profile, features: { ...profile?.features } },
    { type: 97, kind: 'camera', family: 'battery-doorbell', topology: 'h3', features: h3Policy },
  );
  assert.equal(exactDeviceProfile({ device_model: 'T8215', device_type: 97 }), profile);
  for (const [device_model, device_type] of [
    ['T8215', 96],
    ['T8215', 7],
    ['T8215', 94],
    ['T8215', 98],
    ['T8215', '97'],
    ['t8215', 97],
    ['T8215C', 97],
    ['T8215-Z', 97],
    ['T8215 ', 97],
    [' T8215', 97],
    ['T8216', 97],
    ['T8224', 97],
    ['T8223', 97],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  // The reported owner, camera firmware and hardware from ha-eufy-cam#252.
  const owner = { ...reportedOwner, main_sw_version: '3.8.8.0' };
  const camera = {
    category: 'eufy_security',
    device_sn: 'CAM',
    device_model: 'T8215',
    device_type: 97,
    parent_sn: owner.device_sn,
    main_sw_version: '2.0.1.4',
    main_hw_version: '0.0.0.2',
  };
  const result = discover([owner, camera]);
  assert.deepEqual(result.relationships.get('CAM'), { kind: 'station', ownerId: owner.device_sn });
  assert.equal(result.result.devices[1].model, 'T8215');
  assert.equal(result.result.devices[1].firmware, '2.0.1.4');
  assert.deepEqual(result.result.issues, []);
  assertH3OwnerGates(camera, owner);
  for (const feature of ['snapshot', 'live', 'recordings'])
    assert.equal(hasCameraMedia(camera, undefined, feature), false);
  for (const parent_sn of ['', 'CAM'])
    assert.deepEqual(discover([owner, { ...camera, parent_sn }]).relationships.get('CAM'), {
      kind: 'unsupported',
      reason: 'invalid_device_relationship',
    });
  // Every event kind the transport maps. A doorbell under a T8030 supports these ten.
  const kinds = [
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
  const doorbellEvents = [
    'motion',
    'person',
    'ring',
    'vehicle',
    'pet',
    'crying',
    'sound',
    'dog',
    'dog_lick',
    'dog_poop',
  ];
  const supported = async (model) => {
    const f = await mediaFixture(batteryDoorbellMedia.find((p) => p.model === model));
    try {
      const sdk = f.transport.cameras.get(f.camera.device_sn);
      return {
        sdk,
        commands: sdk.getCommands(),
        events: kinds.filter((kind) => f.transport.supportsEvent(f.camera.device_sn, kind)),
        notification: f.transport.supportsEvent(f.camera.device_sn, 'notification'),
      };
    } finally {
      await f.close();
    }
  };
  const s4 = await supported('T8215');
  // The doorbell adapter comes from the exact profile, not from a vendored doorbell predicate.
  assert.equal(s4.sdk.constructor, BatteryDoorbellCamera);
  assert.equal(s4.sdk.isCamera(), true);
  assert.equal(s4.sdk.isDoorbell(), false);
  assert.equal(s4.sdk.isBatteryDoorbell(), false);
  assert.deepEqual(s4.commands, [
    CommandName.DeviceStartLivestream,
    CommandName.DeviceStopLivestream,
    CommandName.DeviceStartDownload,
    CommandName.DeviceCancelDownload,
  ]);
  assert.deepEqual(s4.events, doorbellEvents);
  assert.equal(s4.notification, true);
  // The same detection events as the admitted C31 type 96 under a T8030.
  assert.deepEqual((await supported('T8223')).events, s4.events);
});

// ha-eufy-cam#352: a standalone Indoor Cam 2K T8400. The issue gives no inventory row or
// firmware, so every row here is synthetic.
test('T8400 keeps its H3 policy and admits only the exact pair to the standalone opt-in', () => {
  const profile = deviceProfiles.T8400;
  const { experimentalStandalone, enable, ...h3 } = profile;
  assert.equal(experimentalStandalone, true);
  // ha-eufy-cam#396 and #488: the camera switch on both routes.
  assert.deepEqual(enable, ['h3', 'standalone']);
  assert.equal(profile.standaloneEvents, undefined);
  assert.equal(Object.isFrozen(profile), true);
  assert.deepEqual(
    { ...h3, features: { ...h3.features } },
    {
      type: 30,
      kind: 'camera',
      family: 'indoor',
      topology: 'h3-or-standalone',
      features: h3Policy,
    },
  );
  assert.equal(exactDeviceProfile({ device_model: 'T8400', device_type: 30 }), profile);
  for (const [device_model, device_type] of [
    ['T8400', 31],
    ['T8400', 34],
    ['T8400', 29],
    ['T8400', '30'],
    ['T8400-C', 30],
    ['T8400C', 30],
    ['T8400X', 30],
    ['t8400', 30],
    ['T8400 ', 30],
    [' T8400', 30],
    ['T8401', 30],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  const camera = {
    category: 'eufy_security',
    device_sn: 'CAM',
    device_model: 'T8400',
    device_type: 30,
    parent_sn: reportedOwner.device_sn,
  };
  // Under a HomeBase 3 the H3 relationship and owner gates are unchanged, also with the opt-in.
  for (const options of [{}, { experimentalStandalone: true }]) {
    const result = discover([reportedOwner, camera], options);
    assert.deepEqual(result.relationships.get('CAM'), {
      kind: 'station',
      ownerId: reportedOwner.device_sn,
    });
    assert.equal(result.result.devices[1].model, 'T8400');
    assert.deepEqual(result.result.issues, []);
  }
  assertH3OwnerGates(camera, reportedOwner);
  // An empty or self parent keeps the unverified descriptor without the opt-in and becomes
  // its own experimental owner with it. Missing connection fields stay in the descriptor.
  const descriptor = { did: false, license: false, adminUser: false, lanAddress: false };
  for (const parent_sn of ['', 'CAM']) {
    const standalone = discover([reportedOwner, { ...camera, parent_sn }]);
    assert.deepEqual(standalone.relationships.get('CAM'), {
      kind: 'standalone',
      ownerId: 'CAM',
      reason: 'standalone_transport_unverified',
      descriptor,
    });
    assert.deepEqual(standalone.owners.get('CAM'), {
      id: 'CAM',
      kind: 'standalone',
      transport: 'unsupported',
    });
    const optedIn = discover([reportedOwner, { ...camera, parent_sn }], {
      experimentalStandalone: true,
    });
    assert.deepEqual(optedIn.relationships.get('CAM'), {
      kind: 'standalone',
      ownerId: 'CAM',
      transport: 'experimental',
      descriptor,
    });
    assert.deepEqual(optedIn.owners.get('CAM'), {
      id: 'CAM',
      kind: 'standalone',
      transport: 'lan-experimental',
    });
    assert.deepEqual(optedIn.result.issues, []);
    for (const feature of ['snapshot', 'live', 'recordings'])
      assert.equal(hasCameraMedia({ ...camera, parent_sn }, reportedOwner, feature), false);
  }
  // A wrong pair stays unsupported with the opt-in, also with an empty parent.
  for (const [device_model, device_type] of [
    ['T8400', 31],
    ['T8400', 34],
    ['T8401', 30],
  ]) {
    const wrong = { ...camera, device_model, device_type, parent_sn: '' };
    const optedIn = discover([reportedOwner, wrong], { experimentalStandalone: true });
    assert.equal(optedIn.relationships.get('CAM'), undefined, `${device_model}/${device_type}`);
    assert.equal(optedIn.result.issues[0].code, 'unsupported_device');
  }
  assert.equal(
    discover([reportedOwner, { ...camera, parent_sn: 'HB\n' }]).result.issues[0].code,
    'invalid_device_relationship',
  );
});

test('T8410C has the T8410 H3 policy and its experimental standalone flag', () => {
  const profile = deviceProfiles.T8410C;
  const indoor = { type: 31, kind: 'camera', family: 'indoor', topology: 'h3-or-standalone' };
  // T8410 carries the experimentalStandalone flag since 0.29.1 (ha-eufy-cam#152), T8410C since
  // 0.30.0 (ha-eufy-cam#168). The rest of both profiles is the same H3 policy.
  for (const model of ['T8410', 'T8410C']) {
    const { experimentalStandalone, enable, panTilt, ...h3 } = deviceProfiles[model];
    assert.equal(experimentalStandalone, true, model);
    // ha-eufy-cam#396, #430 and #488: only the T8410 has the camera switch and pan and tilt
    // steps, both on both routes.
    const routes = model === 'T8410' ? ['h3', 'standalone'] : undefined;
    assert.deepEqual(enable, routes, model);
    assert.deepEqual(panTilt, routes, model);
    assert.equal(Object.isFrozen(deviceProfiles[model]), true, model);
    assert.deepEqual({ ...h3, features: { ...h3.features } }, { ...indoor, features: h3Policy });
  }
  assert.equal(exactDeviceProfile({ device_model: 'T8410C', device_type: 31 }), profile);
  assert.equal(
    exactDeviceProfile({ device_model: 'T8410', device_type: 31 }),
    deviceProfiles.T8410,
  );
  for (const [device_model, device_type] of [
    ['T8410C', 30],
    ['T8410C', 19],
    ['T8410C', '31'],
    ['T8410-C', 31],
    ['T8410P', 31],
    ['T8410N', 31],
    ['T8410CC', 31],
    ['T8410C21', 31],
    ['t8410c', 31],
    ['T8410c', 31],
    ['T8410C ', 31],
    [' T8410C', 31],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  const camera = {
    category: 'eufy_security',
    device_sn: 'CAM',
    device_model: 'T8410C',
    device_type: 31,
    parent_sn: reportedOwner.device_sn,
    main_sw_version: '3.3.4.4',
  };
  const result = discover([reportedOwner, camera]);
  assert.deepEqual(result.relationships.get('CAM'), {
    kind: 'station',
    ownerId: reportedOwner.device_sn,
  });
  assert.equal(result.result.devices[1].model, 'T8410C');
  assert.deepEqual(result.result.issues, []);
  assertH3OwnerGates(camera, reportedOwner);
  // An empty or self parent keeps the unverified descriptor without the opt-in and becomes
  // its own experimental owner with it. Missing connection fields stay in the descriptor.
  const descriptor = { did: false, license: false, adminUser: false, lanAddress: false };
  for (const parent_sn of ['', 'CAM']) {
    const standalone = discover([reportedOwner, { ...camera, parent_sn }]);
    assert.deepEqual(standalone.relationships.get('CAM'), {
      kind: 'standalone',
      ownerId: 'CAM',
      reason: 'standalone_transport_unverified',
      descriptor,
    });
    assert.deepEqual(standalone.owners.get('CAM'), {
      id: 'CAM',
      kind: 'standalone',
      transport: 'unsupported',
    });
    const optedIn = discover([reportedOwner, { ...camera, parent_sn }], {
      experimentalStandalone: true,
    });
    assert.deepEqual(optedIn.relationships.get('CAM'), {
      kind: 'standalone',
      ownerId: 'CAM',
      transport: 'experimental',
      descriptor,
    });
    assert.deepEqual(optedIn.owners.get('CAM'), {
      id: 'CAM',
      kind: 'standalone',
      transport: 'lan-experimental',
    });
  }
  assert.equal(
    discover([reportedOwner, { ...camera, parent_sn: 'HB\n' }]).result.issues[0].code,
    'invalid_device_relationship',
  );
});

test('T8424 is recognized as its own station and never as an H3 camera', () => {
  const owner = {
    category: 'eufy_security',
    device_model: 'T8030',
    device_type: 18,
    device_sn: 'T8030_SYNTHETIC',
    parent_sn: '',
    main_sw_version: '3.8.7.4',
  };
  const floodlight = (parent_sn) => ({
    category: 'eufy_security',
    device_sn: 'FLOOD',
    device_model: 'T8424',
    device_type: 39,
    parent_sn,
    main_sw_version: '2.1.1.5',
  });
  for (const parent of ['', 'FLOOD'])
    assert.deepEqual(discover([owner, floodlight(parent)]).relationships.get('FLOOD'), {
      kind: 'standalone',
      ownerId: 'FLOOD',
      reason: 'standalone_transport_unverified',
      descriptor: { did: false, license: false, adminUser: false, lanAddress: false },
    });
  const underHomeBase = discover([owner, floodlight(owner.device_sn)]);
  assert.deepEqual(underHomeBase.relationships.get('FLOOD'), {
    kind: 'unsupported',
    reason: 'unsupported_station',
  });
  for (const feature of ['snapshot', 'live', 'recordings'])
    assert.equal(hasCameraMedia(floodlight(owner.device_sn), owner, feature), false);
  assert.equal(exactDeviceProfile({ device_model: 'T8424', device_type: 37 }), undefined);
});

test('T817L admits only the reported Wired Cam C31 pair, with media commands only', async () => {
  const { T817L } = deviceProfiles;
  assert.equal(exactDeviceProfile({ device_model: 'T817L', device_type: 10031 }), T817L);
  for (const [device_model, device_type] of [
    ['T817L', 10035],
    ['T817L', 96],
    ['T817L121', 10031],
    ['T817', 10031],
    ['t817l', 10031],
    ['T817L ', 10031],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  // The reported owner and camera firmware from ha-eufy-cam#136.
  const owner = {
    category: 'eufy_security',
    device_model: 'T8030',
    device_type: 18,
    device_sn: 'T8030_SYNTHETIC',
    parent_sn: '',
    main_sw_version: '3.8.5.2',
  };
  const camera = (parent_sn) => ({
    category: 'eufy_security',
    device_sn: 'C31',
    device_model: 'T817L',
    device_type: 10031,
    parent_sn,
    main_sw_version: '2.1.0.3',
  });
  assert.deepEqual(discover([owner, camera(owner.device_sn)]).relationships.get('C31'), {
    kind: 'station',
    ownerId: owner.device_sn,
  });
  for (const parent of ['', 'C31'])
    assert.deepEqual(discover([owner, camera(parent)]).relationships.get('C31'), {
      kind: 'standalone',
      ownerId: 'C31',
      reason: 'standalone_transport_unverified',
      descriptor: { did: false, license: false, adminUser: false, lanAddress: false },
    });
  for (const feature of ['snapshot', 'live', 'recordings']) {
    assert.equal(hasCameraMedia(camera(owner.device_sn), owner, feature), true);
    assert.equal(hasCameraMedia(camera(''), owner, feature), false);
  }
  const f = await mediaFixture(indoorMedia.find((p) => p.model === 'T817L'));
  try {
    const sdk = f.transport.cameras.get(f.camera.device_sn);
    assert.equal(sdk.isWiredCamC31(), true);
    assert.deepEqual(sdk.getCommands(), [
      CommandName.DeviceStartLivestream,
      CommandName.DeviceStopLivestream,
      CommandName.DeviceStartDownload,
      CommandName.DeviceCancelDownload,
    ]);
  } finally {
    await f.close();
  }
});

// ha-eufy-cam#283: a Window Camera E10 reported as T8404/314 under a T8030 on 2026-11-21.
test('T8404 admits only the reported Window Camera E10 pair, with media commands only', async () => {
  const profile = deviceProfiles.T8404;
  assert.deepEqual(
    { ...profile, features: { ...profile?.features } },
    {
      type: 314,
      kind: 'camera',
      family: 'indoor',
      topology: 'h3-or-standalone',
      features: h3Policy,
      // ha-eufy-cam#283: since 0.31.3.
      selfNamedPushes: true,
    },
  );
  assert.equal(exactDeviceProfile({ device_model: 'T8404', device_type: 314 }), profile);
  // No other profile routes a push that names the camera as its own station.
  assert.deepEqual(
    Object.entries(deviceProfiles)
      .filter(([, p]) => p.selfNamedPushes)
      .map(([model]) => model),
    ['T8404'],
  );
  for (const [device_model, device_type] of [
    ['T8404', 31],
    ['T8404', 313],
    ['T8404', 315],
    ['T8404', 10031],
    ['T8404', '314'],
    ['t8404', 314],
    ['T8404C', 314],
    ['T8404-Z', 314],
    ['T8404121', 314],
    ['T8404 ', 314],
    [' T8404', 314],
    ['T8405', 314],
    ['T8400', 314],
    ['T817L', 314],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  // The reported owner, camera firmware and hardware from ha-eufy-cam#283.
  const owner = { ...reportedOwner, main_sw_version: '3.8.8.0' };
  const camera = {
    category: 'eufy_security',
    device_sn: 'CAM',
    device_model: 'T8404',
    device_type: 314,
    parent_sn: owner.device_sn,
    main_sw_version: '1.0.5.4',
    main_hw_version: '255.255.255.208',
  };
  const result = discover([owner, camera]);
  assert.deepEqual(result.relationships.get('CAM'), { kind: 'station', ownerId: owner.device_sn });
  assert.equal(result.result.devices[1].model, 'T8404');
  assert.equal(result.result.devices[1].firmware, '1.0.5.4');
  assert.deepEqual(result.result.issues, []);
  assertH3OwnerGates(camera, owner);
  for (const parent_sn of ['', 'CAM'])
    assert.deepEqual(discover([owner, { ...camera, parent_sn }]).relationships.get('CAM'), {
      kind: 'standalone',
      ownerId: 'CAM',
      reason: 'standalone_transport_unverified',
      descriptor: { did: false, license: false, adminUser: false, lanAddress: false },
    });
  // Every event kind the transport maps. The E10 lists human, pet and vehicle detection.
  const kinds = [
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
  const f = await mediaFixture(indoorMedia.find((p) => p.model === 'T8404'));
  try {
    const sdk = f.transport.cameras.get(f.camera.device_sn);
    assert.equal(sdk.constructor, IndoorCamera);
    assert.equal(sdk.isCamera(), true);
    assert.equal(sdk.isIndoorCamera(), false);
    assert.equal(sdk.isWiredCamC31(), false);
    assert.equal(sdk.hasBattery(), false);
    assert.deepEqual(sdk.getCommands(), [
      CommandName.DeviceStartLivestream,
      CommandName.DeviceStopLivestream,
      CommandName.DeviceStartDownload,
      CommandName.DeviceCancelDownload,
    ]);
    assert.deepEqual(
      kinds.filter((kind) => f.transport.supportsEvent(f.camera.device_sn, kind)),
      ['motion', 'person', 'vehicle', 'pet'],
    );
    assert.equal(f.transport.supportsEvent(f.camera.device_sn, 'notification'), true);
  } finally {
    await f.close();
  }
});

// ha-eufy-cam#319: an Indoor Cam C210 reported as T8419/10009, its own parent, on 2026-11-29.
test('T8419 admits only the reported Indoor Cam C210 pair, H3 or behind the standalone opt-in', async () => {
  const profile = deviceProfiles.T8419;
  const { experimentalStandalone, ...h3 } = profile;
  assert.equal(experimentalStandalone, true);
  assert.equal(Object.isFrozen(profile), true);
  assert.deepEqual(
    { ...h3, features: { ...h3.features } },
    {
      type: 10009,
      kind: 'camera',
      family: 'indoor',
      topology: 'h3-or-standalone',
      features: h3Policy,
    },
  );
  assert.equal(exactDeviceProfile({ device_model: 'T8419', device_type: 10009 }), profile);
  for (const [device_model, device_type] of [
    ['T8419', 10008],
    ['T8419', 10010],
    ['T8419', 10011],
    ['T8419', 104],
    ['T8419', 31],
    ['T8419', '10009'],
    ['T8419N', 10009],
    ['T8419N', 10011],
    ['T8W11P', 10009],
    ['T8W11C', 10009],
    ['T8419-C', 10009],
    ['T8419121', 10009],
    ['t8419', 10009],
    ['T8419 ', 10009],
    [' T8419', 10009],
    ['T8416', 10009],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  // The reported camera firmware, and the firmware of the reporter's separate T8030.
  const owner = { ...reportedOwner, main_sw_version: '3.8.9.4' };
  const camera = {
    category: 'eufy_security',
    device_sn: 'CAM',
    device_model: 'T8419',
    device_type: 10009,
    parent_sn: owner.device_sn,
    main_sw_version: '4.0.9.4',
    main_hw_version: '0.0.0.0',
  };
  const result = discover([owner, camera]);
  assert.deepEqual(result.relationships.get('CAM'), { kind: 'station', ownerId: owner.device_sn });
  assert.equal(result.result.devices[1].model, 'T8419');
  assert.equal(result.result.devices[1].firmware, '4.0.9.4');
  assert.deepEqual(result.result.issues, []);
  assertH3OwnerGates(camera, owner);
  // The reported row is its own parent next to an unrelated T8030. Without the opt-in it
  // keeps the unverified descriptor, with it it becomes its own experimental owner.
  const descriptor = { did: false, license: false, adminUser: false, lanAddress: false };
  for (const parent_sn of ['', 'CAM']) {
    const standalone = discover([owner, { ...camera, parent_sn }]);
    assert.deepEqual(standalone.relationships.get('CAM'), {
      kind: 'standalone',
      ownerId: 'CAM',
      reason: 'standalone_transport_unverified',
      descriptor,
    });
    assert.deepEqual(standalone.owners.get('CAM'), {
      id: 'CAM',
      kind: 'standalone',
      transport: 'unsupported',
    });
    const optedIn = discover([owner, { ...camera, parent_sn }], { experimentalStandalone: true });
    assert.deepEqual(optedIn.relationships.get('CAM'), {
      kind: 'standalone',
      ownerId: 'CAM',
      transport: 'experimental',
      descriptor,
    });
    assert.deepEqual(optedIn.owners.get('CAM'), {
      id: 'CAM',
      kind: 'standalone',
      transport: 'lan-experimental',
    });
    assert.deepEqual(optedIn.result.issues, []);
    for (const feature of ['snapshot', 'live', 'recordings'])
      assert.equal(hasCameraMedia({ ...camera, parent_sn }, owner, feature), false, feature);
  }
  const f = await mediaFixture(indoorMedia.find((p) => p.model === 'T8419'));
  try {
    const sdk = f.transport.cameras.get(f.camera.device_sn);
    assert.equal(sdk.constructor, IndoorCamera);
    assert.equal(sdk.isCamera(), true);
    assert.equal(sdk.isIndoorCamera(), true);
    assert.equal(sdk.isIndoorPanAndTiltCameraS350(), true);
    assert.equal(sdk.hasBattery(), false);
    for (const command of [
      CommandName.DeviceStartLivestream,
      CommandName.DeviceStopLivestream,
      CommandName.DeviceStartDownload,
      CommandName.DeviceCancelDownload,
    ])
      assert.equal(sdk.hasCommand(command), true, command);
    // Pan and tilt, talkback and presets stay outside the client API for this camera.
    for (const key of ['presets', 'panTilt'])
      assert.deepEqual(
        f.transport.cameraCapabilities(f.camera.device_sn)[key],
        { available: false, status: 'unsupported', reason: 'operation_outside_hardware_scope' },
        key,
      );
    assert.deepEqual(
      ['motion', 'person', 'ring', 'vehicle', 'pet', 'crying', 'sound'].filter((kind) =>
        f.transport.supportsEvent(f.camera.device_sn, kind),
      ),
      ['motion', 'person', 'vehicle', 'pet', 'crying', 'sound'],
    );
  } finally {
    await f.close();
  }
});

// ha-eufy-cam#403: the Indoor Cam C220. Public reports name T8W11C/10010 under a T8030 and
// T8W11C/10008 on Wi-Fi without a HomeBase. The issue's reporter runs two on a HomeBase 3, firmware
// 2.2.1.7, next to a T8030 on 3.8.8.0 (ha-eufy-cam#380). Their type is not in the report.
test('T8W11C admits only the reported Indoor Cam C220 pairs, H3 or behind the standalone opt-in', async () => {
  const profile = deviceProfiles.T8W11C;
  const { experimentalStandalone, reportedTypes, talkback, ...h3 } = profile;
  assert.equal(experimentalStandalone, true);
  // ha-eufy-cam#431: talkback, only under an admitted HomeBase 3.
  assert.equal(talkback, true);
  assert.deepEqual(reportedTypes, [10008]);
  assert.equal(Object.isFrozen(profile), true);
  assert.equal(Object.isFrozen(reportedTypes), true);
  assert.deepEqual(
    { ...h3, features: { ...h3.features } },
    {
      type: 10010,
      kind: 'camera',
      family: 'indoor',
      topology: 'h3-or-standalone',
      features: h3Policy,
    },
  );
  // No camera switch: the vendored command sends another envelope for this type.
  assert.equal(profile.enable, undefined);
  for (const device_type of [10010, 10008])
    assert.equal(exactDeviceProfile({ device_model: 'T8W11C', device_type }), profile);
  for (const [device_model, device_type] of [
    ['T8W11C', 10009],
    ['T8W11C', 10011],
    ['T8W11C', 10031],
    ['T8W11C', 104],
    ['T8W11C', 31],
    ['T8W11C', '10010'],
    ['T8W11C', '10008'],
    ['T8W11P', 10010],
    ['T8W11P', 10008],
    ['T8W11', 10010],
    ['T8W11C-Z', 10010],
    ['T8W11CC', 10010],
    ['t8w11c', 10010],
    ['T8W11C ', 10010],
    [' T8W11C', 10008],
    ['T8419', 10010],
    ['T8419N', 10008],
  ])
    assert.equal(exactDeviceProfile({ device_model, device_type }), undefined, device_model);
  const owner = { ...reportedOwner, main_sw_version: '3.8.8.0' };
  for (const device_type of [10010, 10008]) {
    const camera = {
      category: 'eufy_security',
      device_sn: 'CAM',
      device_model: 'T8W11C',
      device_type,
      parent_sn: owner.device_sn,
      main_sw_version: '2.2.1.7',
    };
    const result = discover([owner, camera]);
    assert.deepEqual(result.relationships.get('CAM'), {
      kind: 'station',
      ownerId: owner.device_sn,
    });
    assert.equal(result.result.devices[1].model, 'T8W11C');
    assert.equal(result.result.devices[1].firmware, '2.2.1.7');
    assert.deepEqual(result.result.issues, []);
    assertH3OwnerGates(camera, owner);
    // An empty or self parent keeps the unverified descriptor without the opt-in, and
    // becomes its own experimental owner with it, as for the T8419.
    const descriptor = { did: false, license: false, adminUser: false, lanAddress: false };
    for (const parent_sn of ['', 'CAM']) {
      const standalone = discover([owner, { ...camera, parent_sn }]);
      assert.deepEqual(standalone.relationships.get('CAM'), {
        kind: 'standalone',
        ownerId: 'CAM',
        reason: 'standalone_transport_unverified',
        descriptor,
      });
      const optedIn = discover([owner, { ...camera, parent_sn }], { experimentalStandalone: true });
      assert.deepEqual(optedIn.relationships.get('CAM'), {
        kind: 'standalone',
        ownerId: 'CAM',
        transport: 'experimental',
        descriptor,
      });
      assert.deepEqual(optedIn.owners.get('CAM'), {
        id: 'CAM',
        kind: 'standalone',
        transport: 'lan-experimental',
      });
      assert.deepEqual(optedIn.result.issues, []);
      for (const feature of ['snapshot', 'live', 'recordings'])
        assert.equal(hasCameraMedia({ ...camera, parent_sn }, owner, feature), false, feature);
    }
  }
  for (const id of ['indoor-T8W11C-h3', 'indoor-T8W11C-10008-h3']) {
    const f = await mediaFixture(indoorMedia.find((p) => p.id === id));
    try {
      const sdk = f.transport.cameras.get(f.camera.device_sn);
      assert.equal(sdk.constructor, IndoorCamera, id);
      assert.equal(sdk.isCamera(), true);
      assert.equal(sdk.isIndoorCamera(), true);
      assert.equal(sdk.isPanAndTiltCamera(), true);
      assert.equal(sdk.isIndoorPanAndTiltCameraS350(), true);
      // Mains powered: battery stays null like the other Indoor cameras.
      assert.equal(sdk.hasBattery(), false);
      for (const command of [
        CommandName.DeviceStartLivestream,
        CommandName.DeviceStopLivestream,
        CommandName.DeviceStartDownload,
        CommandName.DeviceCancelDownload,
        CommandName.DeviceStartTalkback,
        CommandName.DeviceStopTalkback,
      ])
        assert.equal(sdk.hasCommand(command), true, command);
      const capabilities = f.transport.cameraCapabilities(f.camera.device_sn);
      for (const key of ['presets', 'panTilt', 'light', 'enable'])
        assert.deepEqual(
          capabilities[key],
          { available: false, status: 'unsupported', reason: 'operation_outside_hardware_scope' },
          key,
        );
      // ha-eufy-cam#431: talkback under the admitted HomeBase 3.
      assert.deepEqual(capabilities.talkback, {
        available: true,
        status: 'experimental',
        reason: null,
      });
      assert.deepEqual(
        ['motion', 'person', 'ring', 'vehicle', 'pet', 'crying', 'sound'].filter((kind) =>
          f.transport.supportsEvent(f.camera.device_sn, kind),
        ),
        ['motion', 'person', 'vehicle', 'pet', 'crying', 'sound'],
      );
    } finally {
      await f.close();
    }
  }
});

test('object keys, coercible objects and malformed identities never become profiles', () => {
  for (const device_model of [
    undefined,
    null,
    '',
    'constructor',
    '__proto__',
    'toString',
    { toString: () => 'T8134' },
    ['T8134'],
    'T8134\n',
    'T8134suffix',
  ]) {
    assert.equal(modelProfile(device_model), undefined);
    const raw = {
      category: 'eufy_security',
      device_sn: 'CAM',
      parent_sn: '',
      device_model,
      device_type: 63,
    };
    assert.equal(discover([raw]).result.issues[0].code, 'unsupported_device');
    for (const feature of ['snapshot', 'live', 'recordings'])
      assert.equal(hasCameraMedia(raw, undefined, feature), false);
  }
});

test('every feature retains admission and rejection for every existing profile', () => {
  const owner = {
    device_model: 'T8030',
    device_type: 18,
    device_sn: 'T8030_SYNTHETIC',
    main_sw_version: '2.0.9.7',
  };
  for (const [model, type, , , , , policy] of profileBaseline) {
    const camera = { device_model: model, device_type: type, parent_sn: owner.device_sn };
    for (const feature of ['snapshot', 'live', 'recordings']) {
      assert.equal(hasCameraMedia(camera, owner, feature), policy !== 'blocked');
      assert.equal(
        hasCameraMedia(camera, { ...owner, main_sw_version: '2.0.9.6' }, feature),
        policy === 'established',
      );
      assert.equal(hasCameraMedia(camera, undefined, feature), policy === 'established');
    }
  }
});

test('capabilities preserve individual feature failures and operation policy selection', async (t) => {
  const f = await mediaFixture(indoorMedia[0]);
  try {
    const original = f.transport.camera.bind(f.transport);
    let blocked = 'live';
    t.mock.method(f.transport, 'camera', (id, feature) => {
      if (feature === blocked) throw new EufyError('camera_media_unverified');
      return original(id, feature);
    });
    assert.deepEqual(f.transport.cameraCapabilities(f.camera.device_sn), {
      snapshot: { available: true, status: 'experimental', reason: null },
      live: { available: false, status: 'unsupported', reason: 'camera_media_unverified' },
      recordings: { available: true, status: 'experimental', reason: null },
      presets: {
        available: false,
        status: 'unsupported',
        reason: 'operation_outside_hardware_scope',
      },
      panTilt: {
        available: false,
        status: 'unsupported',
        reason: 'operation_outside_hardware_scope',
      },
      talkback: {
        available: false,
        status: 'unsupported',
        reason: 'operation_outside_hardware_scope',
      },
      light: {
        available: false,
        status: 'unsupported',
        reason: 'operation_outside_hardware_scope',
      },
      enable: {
        available: false,
        status: 'unsupported',
        reason: 'operation_outside_hardware_scope',
      },
    });
    await assert.rejects(f.transport.startLive(f.camera.device_sn), {
      code: 'camera_media_unverified',
    });
    blocked = 'snapshot';
    await assert.rejects(f.transport.snapshot(f.camera.device_sn), {
      code: 'camera_media_unverified',
    });
    blocked = 'recordings';
    f.transport.recordings.references.set('SYNTHETIC', {
      stationId: f.camera.parent_sn,
      row: { device_sn: f.camera.device_sn, thumb_path: 'synthetic.jpg' },
      expires: Date.now() + 1000,
    });
    await assert.rejects(f.transport.recordings.download('SYNTHETIC'), {
      code: 'camera_media_unverified',
    });
    await assert.rejects(f.transport.recordings.thumbnail('SYNTHETIC'), {
      code: 'camera_media_unverified',
    });
    f.transport.failures.set(f.camera.parent_sn, 'invalid_connection_credentials');
    assert.deepEqual(
      Object.values(f.transport.cameraCapabilities(f.camera.device_sn)).map(
        (value) => value.reason,
      ),
      [
        'invalid_connection_credentials',
        'invalid_connection_credentials',
        'camera_media_unverified',
        'operation_outside_hardware_scope',
        'operation_outside_hardware_scope',
        'operation_outside_hardware_scope',
        'operation_outside_hardware_scope',
        'operation_outside_hardware_scope',
      ],
    );
    assert.equal(f.counts.starts, 0);
    assert.equal(f.counts.stops, 0);
  } finally {
    f.transport.failures.clear();
    await f.close();
  }
});

test('profile documentation is generated from the current source', async () => {
  const document = await readFile(new URL('../docs/DEVICE_PROFILES.md', import.meta.url), 'utf8');
  assert.equal(await renderDeviceProfiles(document), document);
  const stale = document.replace('| T8400', '| T9999');
  assert.notEqual(await renderDeviceProfiles(stale), stale);
});
