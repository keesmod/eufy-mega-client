import test from 'node:test';
import assert from 'node:assert/strict';
import { EufyMegaClient } from '../dist/index.js';
import { mediaFixture } from './fixtures/media.mjs';
import { eufycamMedia } from './fixtures/eufycam-media.mjs';
import { batteryDoorbellMedia } from './fixtures/battery-doorbell-media.mjs';
import { indoorMedia } from './fixtures/indoor-media.mjs';
import { solocamMedia } from './fixtures/solocam-media.mjs';
import { walllightMedia } from './fixtures/walllight-media.mjs';
import { floodlightMedia } from './fixtures/floodlight-media.mjs';
import { integratedMedia } from './fixtures/integrated-media.mjs';
import { lteMedia } from './fixtures/lte-media.mjs';
import { cloudFixture } from './fixtures/mega-cloud.mjs';
const media = ['snapshot', 'live', 'recordings'];
for (const profile of [
  ...eufycamMedia,
  ...batteryDoorbellMedia,
  ...solocamMedia,
  ...walllightMedia,
  ...floodlightMedia,
  ...integratedMedia,
  ...lteMedia,
  ...indoorMedia,
]) {
  test(`${profile.model}: capabilities share media admission and do not start commands`, async () => {
    const f = await mediaFixture(profile);
    try {
      const result = f.transport.cameraCapabilities(f.camera.device_sn);
      for (const key of media)
        assert.deepEqual(result[key], { available: true, status: 'experimental', reason: null });
      // ha-eufy-cam#229, #431: preset moves only for the exact T8170 and T8425 under an
      // admitted HomeBase 3.
      // ha-eufy-cam#430: pan and tilt steps there for the exact T8170 and T8425. A T8410
      // under a HomeBase 3 has none, its steps are on the standalone route only.
      for (const [key, models] of [
        ['presets', ['T8170', 'T8425']],
        ['panTilt', ['T8170', 'T8425']],
      ])
        assert.deepEqual(
          result[key],
          models.includes(profile.model)
            ? { available: true, status: 'experimental', reason: null }
            : {
                available: false,
                status: 'unsupported',
                reason: 'operation_outside_hardware_scope',
              },
          key,
        );
      // ha-eufy-cam#434 and #431: talkback only for the exact T8170, T8160, T8213, T8214, T8425
      // and T8W11C under an admitted HomeBase 3.
      assert.deepEqual(
        result.talkback,
        ['T8170', 'T8160', 'T8213', 'T8214', 'T8425', 'T8W11C'].includes(profile.model)
          ? { available: true, status: 'experimental', reason: null }
          : { available: false, status: 'unsupported', reason: 'operation_outside_hardware_scope' },
      );
      // ha-eufy-cam#360 and #475: the light switch only for the exact T8425 and T8600 under an
      // admitted HomeBase 3.
      assert.deepEqual(
        result.light,
        ['T8425', 'T8600'].includes(profile.model)
          ? { available: true, status: 'experimental', reason: null }
          : { available: false, status: 'unsupported', reason: 'operation_outside_hardware_scope' },
      );
      result.live.available = false;
      assert.equal(f.transport.cameraCapabilities(f.camera.device_sn).live.available, true);
      assert.equal(f.counts.starts, 0);
      assert.equal(f.counts.stops, 0);
      f.transport.failures.set(f.camera.parent_sn, 'invalid_connection_credentials');
      assert.equal(
        f.transport.cameraCapabilities(f.camera.device_sn).live.reason,
        'invalid_connection_credentials',
      );
      if (profile.model === 'T8170')
        for (const key of ['presets', 'panTilt'])
          assert.equal(
            f.transport.cameraCapabilities(f.camera.device_sn)[key].reason,
            'invalid_connection_credentials',
            key,
          );
      if (['T8425', 'T8600'].includes(profile.model))
        for (const key of profile.model === 'T8425' ? ['light', 'panTilt', 'presets'] : ['light'])
          assert.equal(
            f.transport.cameraCapabilities(f.camera.device_sn)[key].reason,
            'invalid_connection_credentials',
            key,
          );
      f.transport.failures.clear();
      if (!['T8142', 'T8160', 'T8213', 'T8134'].includes(profile.model)) {
        f.transport.raw.get(f.camera.parent_sn).main_sw_version = '2.0.9.6';
        assert.equal(
          f.transport.cameraCapabilities(f.camera.device_sn).snapshot.reason,
          'camera_media_unverified',
        );
        assert.equal(
          f.transport.cameraCapabilities(f.camera.device_sn).presets.reason,
          'operation_outside_hardware_scope',
        );
        assert.equal(
          f.transport.cameraCapabilities(f.camera.device_sn).panTilt.reason,
          'operation_outside_hardware_scope',
        );
        assert.equal(
          f.transport.cameraCapabilities(f.camera.device_sn).light.reason,
          'operation_outside_hardware_scope',
        );
        await assert.rejects(f.transport.snapshot(f.camera.device_sn), {
          code: 'camera_media_unverified',
        });
      }
    } finally {
      await f.close();
    }
  });
}
test('public capabilities retain standalone reason without creating a connection owner', async () => {
  const fixture = cloudFixture({
    inventory: [
      {
        category: 'eufy_security',
        device_sn: 'SOLO',
        parent_sn: '',
        device_model: 'T8134',
        device_type: 63,
        device_name: 'Solo',
        params: [],
      },
    ],
  });
  const client = new EufyMegaClient(fixture.options);
  try {
    await client.connect();
    await client.listDevices();
    const result = await client.getCameraCapabilities('SOLO');
    for (const feature of Object.values(result))
      assert.deepEqual(feature, {
        available: false,
        status: 'unsupported',
        reason: 'standalone_transport_unverified',
      });
    assert.equal(client.transport.stations.size, 0);
    assert.equal((await client.getCameraCapabilities('MISSING')).live.reason, 'unknown_camera');
  } finally {
    await client.close();
  }
});
