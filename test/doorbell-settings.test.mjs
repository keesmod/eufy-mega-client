import test from 'node:test';
import assert from 'node:assert/strict';
import { doorbellSettings } from '../dist/doorbell-settings.js';
import { prepareSetting } from '../dist/setting-command.js';
import { BatteryDoorbellCamera, PropertyName as P, Station } from '../dist/vendor/http/index.js';
import { P2PClientProtocol } from '../dist/vendor/p2p/session.js';

const notification = {
  notification_motion_onoff: 0,
  notification_ring_onoff: 1,
  notification_style: 3,
};
const advanced = { model: 1, block_list: [0, 0xff01, 0xff83, 0xffc7, 0xffef] };
const standard = { model: 0, block_list: [0, 0, 0, 0, 0xffff] };
const ring = {
  active: 0,
  auto_voice_id: 17,
  auto_voice_name: 'Synthetic private label',
  auto_voice_resp: 1,
  familiar_id: 0,
  start_hour: '22',
  start_min: '08',
  end_hour: '06',
  end_min: '35',
};
const loiter = {
  ...ring,
  auto_voice_id: 28,
  auto_voice_resp: 0,
  homebase_alert: 1,
  push_notify: 0,
};
const profile = (rule) => ({ num: 1, setting: [rule] });
const guarding = { start_h: '7', start_m: '2', end_h: '9', end_m: '8' };
const uncollected = { start_h: '20', start_m: '0' };

// Real vendor decoder, property setters and command staging. Stop at the
// in-memory queue, without creating any connection, socket or cloud account.
async function fixture(params = {}, model = 'T8213', type = 91) {
  const camera = await BatteryDoorbellCamera.getInstance(
    { getVoices: async () => ({}) },
    {
      device_sn: model + '_FIXTURE',
      device_model: model,
      device_type: type,
      device_channel: 4,
      station_sn: 'T8030_OWNER',
      params: Object.entries(params).map(([key, value]) => ({
        param_type: Number(key),
        param_value: JSON.stringify(value),
      })),
    },
    {},
  );
  camera.initialize();
  const session = Object.assign(Object.create(P2PClientProtocol.prototype), {
    connected: true,
    sendQueue: [],
    sendQueuedMessage() {},
  });
  const station = Object.assign(Object.create(Station.prototype), {
    rawStation: {
      station_sn: camera.getStationSerial(),
      device_type: 18,
      member: { admin_user_id: 'synthetic' },
    },
    p2pSession: session,
  });
  const bindings = () => doorbellSettings(station, camera);
  const settings = () =>
    Object.fromEntries(bindings().map(({ setting }) => [setting.key, setting]));
  function write(key, value, parameter, property, encoded = value) {
    const binding = bindings().find((item) => item.setting.key === key);
    assert.ok(binding, key);
    assert.equal(binding.shared, true);
    assert.equal(binding.parameter, parameter);
    assert.equal(binding.property, property);
    const before = settings();
    const parts = prepareSetting(station, camera.getChannel(), binding, value);
    assert.equal(parts.length, 1);
    assert.equal(session.sendQueue.length, 0);
    const [part] = parts;
    assert.equal(part.commandType, parameter);
    assert.equal(part.channel, 4);
    assert.deepEqual(part.data, {
      property: { name: property, value: encoded },
      requireSettingResult: true,
    });
    part.send(() => true);
    assert.equal(session.sendQueue.length, 1);
    const { p2pCommand, customData } = session.sendQueue.shift();
    assert.equal(customData, part.data);
    assert.equal(p2pCommand.commandType, 1350);
    assert.equal(p2pCommand.channel, 4);
    const { payload, ...envelope } = JSON.parse(p2pCommand.value);
    const hasChannel = parameter !== 1710 || (type === 94 && key === 'notification_type');
    assert.deepEqual(envelope, {
      account_id: 'synthetic',
      cmd: parameter,
      mValue3: 0,
      ...(hasChannel ? { mChannel: 4 } : {}),
    });
    assert.deepEqual(settings(), before);
    return payload;
  }
  return { camera, station, bindings, settings, write };
}

test('1710 preserves ring, motion and style on the admitted battery doorbell types', async () => {
  for (const [model, type] of [
    ['T8213', 91],
    ['T8214', 94],
    ['T8210', 7],
    ['T8210C', 7],
    ['T8224', 95],
    ['T8224', 96],
    ['T8223', 96],
    ['T8223', 95],
  ]) {
    const { settings, write } = await fixture({ 1710: notification }, model, type);
    assert.deepEqual(settings(), {
      notification_ring: { key: 'notification_ring', type: 'switch', value: true, writable: true },
      notification_motion: {
        key: 'notification_motion',
        type: 'switch',
        value: false,
        writable: true,
      },
      notification_type: {
        key: 'notification_type',
        type: 'select',
        value: 'text_then_thumbnail',
        options: ['text_only', 'include_thumbnail', 'text_then_thumbnail'],
        writable: true,
      },
    });
    assert.deepEqual(write('notification_ring', false, 1710, P.DeviceNotificationRing), {
      ...notification,
      notification_ring_onoff: 0,
    });
    assert.deepEqual(write('notification_motion', true, 1710, P.DeviceNotificationMotion), {
      ...notification,
      notification_motion_onoff: 1,
    });
    for (const [slug, code] of [
      ['text_only', 1],
      ['include_thumbnail', 2],
      ['text_then_thumbnail', 3],
    ]) {
      assert.deepEqual(write('notification_type', slug, 1710, P.DeviceNotificationType, code), {
        ...notification,
        notification_style: code,
      });
    }
  }
});

test('missing, malformed or conflicting notification siblings suppress the whole group', async () => {
  const { camera, settings } = await fixture({ 1289: 2 });
  assert.deepEqual(settings(), {});
  for (const invalid of [
    { notification_ring_onoff: undefined },
    { notification_motion_onoff: null },
    { notification_style: 0 },
    { notification_style: 4 },
    { notification_style: '1x' },
    { notification_motion_onoff: true },
    { notification_ring_onoff: 2 },
    { extra: 1 },
  ]) {
    camera.updateRawProperty(1710, JSON.stringify({ ...notification, ...invalid }), 'p2p');
    assert.deepEqual(settings(), {});
  }
  camera.updateRawProperty(1710, JSON.stringify(notification), 'p2p');
  camera.updateProperty(P.DeviceNotificationMotion, true);
  assert.deepEqual(settings(), {});
});

test('standard radar exposes only the reported distance and changes mode without fallback sectors', async () => {
  const { camera, settings, write } = await fixture({ 2705: standard });
  assert.equal(camera.getPropertyValue(P.DeviceMotionDetectionSensitivityAdvancedA), 3);
  assert.deepEqual(settings(), {
    radar_mode: {
      key: 'radar_mode',
      type: 'select',
      value: 'standard',
      options: ['standard', 'advanced'],
      writable: true,
    },
    radar_sensitivity: {
      key: 'radar_sensitivity',
      type: 'number',
      value: 4,
      min: 1,
      max: 5,
      step: 1,
      writable: true,
    },
  });
  assert.deepEqual(
    write('radar_mode', 'advanced', 2705, P.DeviceMotionDetectionSensitivityMode, 1),
    { ...standard, model: 1 },
  );
  assert.deepEqual(
    write('radar_sensitivity', 1, 2705, P.DeviceMotionDetectionSensitivityStandard),
    { model: 0, block_list: [0, 65535, 65535, 65535, 65535] },
  );
});

test('advanced radar preserves each of the other seven sectors and the complete list on mode change', async () => {
  const { settings, write } = await fixture({ 2705: advanced });
  const rows = settings();
  assert.equal(rows.radar_mode.value, 'advanced');
  assert.equal(rows.radar_sensitivity, undefined);
  assert.equal(Object.keys(rows).length, 9);
  assert.deepEqual(
    write('radar_mode', 'standard', 2705, P.DeviceMotionDetectionSensitivityMode, 0),
    { ...advanced, model: 0 },
  );
  // Each level blocks one bit per sector. An entirely open level is 0.
  for (const [sector, distance, next, expected] of [
    ['A', 1, 5, [0, 0, 0xff82, 0xffc6, 0xffee]],
    ['B', 2, 5, [0, 0xff01, 0xff81, 0xffc5, 0xffed]],
    ['C', 3, 5, [0, 0xff01, 0xff83, 0xffc3, 0xffeb]],
    ['D', 4, 5, [0, 0xff01, 0xff83, 0xffc7, 0xffe7]],
    ['E', 5, 4, [0, 0xff01, 0xff83, 0xffc7, 0xffff]],
    ['F', 4, 5, [0, 0xff01, 0xff83, 0xffc7, 0xffcf]],
    ['G', 3, 5, [0, 0xff01, 0xff83, 0xff87, 0xffaf]],
    ['H', 2, 5, [0, 0xff01, 0xff03, 0xff47, 0xff6f]],
  ]) {
    const key = 'radar_sensitivity_' + sector.toLowerCase();
    assert.equal(rows[key].value, distance);
    const payload = write(key, next, 2705, P['DeviceMotionDetectionSensitivityAdvanced' + sector]);
    assert.deepEqual(payload, { model: 1, block_list: expected });
  }
});

test('radar accepts only complete canonical masks with consistent active properties', async () => {
  const { camera, settings } = await fixture();
  assert.deepEqual(settings(), {});
  for (const raw of [
    { model: 0 },
    { block_list: advanced.block_list },
    { ...advanced, model: 2 },
    { ...advanced, model: 0 },
    { ...advanced, model: '1' },
    { ...advanced, extra: 1 },
    ...[
      [],
      [0],
      [0, 0, 0, 0, 0, 0],
      [65535, 65535, 65535, 65535, 65535],
      [0, 65535, 0, 0, 0],
      [0, 0, 0, 0, '0'],
      [0, 0, 0, 0, 0.1],
      [0, 0, 0, 0, -1],
      [0, 0, 0, 0, 65536],
      [0, 0, 0, 0, 1],
    ].map((block_list) => ({ model: 1, block_list })),
  ]) {
    camera.updateRawProperty(2705, JSON.stringify(raw), 'p2p');
    assert.deepEqual(settings(), {});
  }
  camera.updateRawProperty(2705, JSON.stringify(advanced), 'p2p');
  camera.updateProperty(P.DeviceMotionDetectionSensitivityAdvancedH, 5);
  assert.deepEqual(settings(), {});
});

test('2715 and 2716 preserve the exact private voice, schedule and independent notification flags', async () => {
  const { camera, settings, write, bindings } = await fixture({
    2715: profile(loiter),
    2716: profile(ring),
  });
  const expected = {
    loitering_voice_response: false,
    loitering_homebase_notification: true,
    loitering_phone_notification: false,
    loitering_response_start: '22:08',
    loitering_response_end: '06:35',
    ring_auto_response: false,
    ring_auto_response_voice_response: true,
    ring_auto_response_start: '22:08',
    ring_auto_response_end: '06:35',
  };
  assert.deepEqual(
    settings(),
    Object.fromEntries(
      Object.entries(expected).map(([key, value]) => [
        key,
        { key, type: typeof value === 'string' ? 'time' : 'switch', value, writable: true },
      ]),
    ),
  );
  assert.equal(JSON.stringify(bindings()).includes(ring.auto_voice_name), false);
  assert.equal(camera.getVoiceName(ring.auto_voice_id), '');
  assert.equal(camera.getPropertyValue(P.DeviceRingAutoResponseVoiceResponse), false);
  for (const [key, property, field] of [
    [
      'loitering_voice_response',
      P.DeviceLoiteringCustomResponseAutoVoiceResponse,
      'auto_voice_resp',
    ],
    [
      'loitering_homebase_notification',
      P.DeviceLoiteringCustomResponseHomeBaseNotification,
      'homebase_alert',
    ],
    [
      'loitering_phone_notification',
      P.DeviceLoiteringCustomResponsePhoneNotification,
      'push_notify',
    ],
  ]) {
    assert.deepEqual(
      write(key, !expected[key], 2715, property),
      profile({ ...loiter, [field]: Number(!expected[key]) }),
    );
  }
  assert.deepEqual(
    write('ring_auto_response', true, 2716, P.DeviceRingAutoResponse),
    profile({ ...ring, active: 1 }),
  );
  assert.deepEqual(
    write('ring_auto_response_voice_response', false, 2716, P.DeviceRingAutoResponseVoiceResponse),
    profile({ ...ring, auto_voice_resp: 0 }),
  );
  assert.equal(camera.getVoiceName(ring.auto_voice_id), '');
  assert.equal(camera.getPropertyValue(P.DeviceRingAutoResponseVoiceResponse), false);
});

test('response time writes preserve the other time, original voice and independent flags', async () => {
  for (const [parameter, key, start, end, rule] of [
    [
      2715,
      'loitering_response',
      P.DeviceLoiteringCustomResponseTimeFrom,
      P.DeviceLoiteringCustomResponseTimeTo,
      loiter,
    ],
    [
      2716,
      'ring_auto_response',
      P.DeviceRingAutoResponseTimeFrom,
      P.DeviceRingAutoResponseTimeTo,
      ring,
    ],
  ]) {
    const report = { ...rule, start_hour: '9', start_min: '2', end_hour: '7', end_min: '3' };
    const { camera, settings, write } = await fixture({ [parameter]: profile(report) });
    assert.equal(settings()[key + '_start'].value, '09:02');
    assert.equal(settings()[key + '_end'].value, '07:03');
    assert.deepEqual(
      write(key + '_start', '23:59', parameter, start),
      profile({ ...report, start_hour: '23', start_min: '59' }),
    );
    assert.deepEqual(
      write(key + '_end', '00:00', parameter, end),
      profile({ ...report, end_hour: '00', end_min: '00' }),
    );
    assert.deepEqual(camera.getRawProperty(parameter), profile(report));
    assert.equal(camera.getVoiceName(report.auto_voice_id), '');
  }
});

test('2711 edits only the chosen end of the window and 2713 edits only the check time', async () => {
  const { camera, settings, write } = await fixture({ 2711: guarding, 2713: uncollected });
  assert.deepEqual(settings(), {
    package_guarding_start: {
      key: 'package_guarding_start',
      type: 'time',
      value: '07:02',
      writable: true,
    },
    package_guarding_end: {
      key: 'package_guarding_end',
      type: 'time',
      value: '09:08',
      writable: true,
    },
    uncollected_package_check_time: {
      key: 'uncollected_package_check_time',
      type: 'time',
      value: '20:00',
      writable: true,
    },
  });
  assert.deepEqual(
    write(
      'package_guarding_start',
      '00:00',
      2711,
      P.DeviceDeliveryGuardPackageGuardingActivatedTimeFrom,
    ),
    { ...guarding, start_h: '00', start_m: '00' },
  );
  assert.deepEqual(
    write(
      'package_guarding_end',
      '23:59',
      2711,
      P.DeviceDeliveryGuardPackageGuardingActivatedTimeTo,
    ),
    { ...guarding, end_h: '23', end_m: '59' },
  );
  assert.deepEqual(
    write(
      'uncollected_package_check_time',
      '08:05',
      2713,
      P.DeviceDeliveryGuardUncollectedPackageAlertTimeToCheck,
    ),
    { start_h: '08', start_m: '05' },
  );
  assert.deepEqual(camera.getRawProperty(2711), guarding);
  assert.deepEqual(camera.getRawProperty(2713), uncollected);
  camera.updateProperty(P.DeviceDeliveryGuardPackageGuardingActivatedTimeTo, '12:00');
  assert.deepEqual(Object.keys(settings()), ['uncollected_package_check_time']);
  camera.updateProperty(P.DeviceDeliveryGuardUncollectedPackageAlertTimeToCheck, '20:01');
  assert.deepEqual(settings(), {});
});

test('package defaults and malformed or unrepresentable schedules cannot authorize a write', async () => {
  const { camera, settings, bindings, station } = await fixture();
  assert.equal(
    camera.getPropertyValue(P.DeviceDeliveryGuardUncollectedPackageAlertTimeToCheck),
    '20:00',
  );
  assert.deepEqual(settings(), {});
  for (const [parameter, report] of [
    [2711, guarding],
    [2713, uncollected],
  ]) {
    camera.updateRawProperty(parameter, JSON.stringify(report), 'p2p');
    const prior = bindings();
    assert.equal(prior.length, parameter === 2711 ? 2 : 1);
    for (const bad of [
      ...Object.keys(report).map((field) => ({ ...report, [field]: undefined })),
      ...[
        { extra: 'private' },
        { start_h: '24' },
        { start_h: '-1' },
        { start_m: '60' },
        { start_m: '' },
        { start_h: true },
        { start_m: null },
        { start_h: '0x1' },
        { start_m: '1\n' },
        ...(parameter === 2711
          ? [{ end_h: 9 }, { start_m: 2 }, { end_h: '024' }, { end_m: '６' }]
          : []),
      ].map((patch) => ({ ...report, ...patch })),
    ]) {
      camera.updateRawProperty(parameter, JSON.stringify(bad), 'p2p');
      assert.deepEqual(settings(), {});
      for (const binding of prior)
        assert.throws(() => station.prepareSetting(() => binding.write('08:15')), {
          code: 'unsupported_setting',
        });
    }
  }
  assert.deepEqual(station.p2pSession.sendQueue, []);
});

test('all seven local times are T8213 only and reject anything except a single ASCII HH:MM', async () => {
  const params = { 2711: guarding, 2713: uncollected, 2715: profile(loiter), 2716: profile(ring) };
  for (const [model, type] of [
    ['T8214', 94],
    ['T8213-other', 91],
    ['T8213', 94],
  ]) {
    const { bindings } = await fixture(params, model, type);
    assert.ok(!bindings().some(({ setting }) => setting.type === 'time'));
  }
  const { bindings, station } = await fixture(params);
  const times = bindings().filter(({ setting }) => setting.type === 'time');
  assert.equal(times.length, 7);
  for (const binding of times) {
    for (const value of [
      '24:00',
      '23:60',
      '-1:00',
      '8:05',
      '08:5',
      '12:30:00',
      '12:30Z',
      '12:30+01:00',
      ' 12:30',
      '12:30\n',
      '１２:３０',
      '2026-01-01T12:30',
      ring.auto_voice_name,
      1230,
      true,
      null,
      ['12:30'],
      { start: '12:30' },
      profile(ring),
    ]) {
      assert.throws(() => station.prepareSetting(() => binding.write(value)), {
        code: 'invalid_setting',
        message: 'invalid_setting',
      });
    }
  }
  assert.deepEqual(station.p2pSession.sendQueue, []);
});

test('a later E340 report preserves its own voice and single-digit times during encoding', async () => {
  const { camera, settings, write } = await fixture({ 2716: profile(ring) }, 'T8214', 94);
  const report = {
    ...ring,
    active: 1,
    auto_voice_resp: 0,
    auto_voice_id: 3,
    auto_voice_name: 'Other private label',
    start_hour: '7',
    start_min: '2',
    end_hour: '9',
    end_min: '8',
  };
  camera.updateRawProperty(2716, JSON.stringify(profile(report)), 'p2p');
  assert.equal(settings().ring_auto_response.value, true);
  assert.equal(settings().ring_auto_response_voice_response.value, false);
  assert.deepEqual(
    write('ring_auto_response', false, 2716, P.DeviceRingAutoResponse),
    profile({ ...report, active: 0 }),
  );
  assert.equal(camera.getPropertyValue(P.DeviceRingAutoResponseTimeFrom), '07:02');
  assert.equal(camera.getPropertyValue(P.DeviceRingAutoResponseVoiceResponse), true);
  assert.equal(camera.getVoiceName(3), '');
});

test('single-profile encoders refuse partial reports, extra fields, schedules or unsupported fixed fields', async () => {
  for (const [parameter, rule] of [
    [2715, loiter],
    [2716, ring],
  ]) {
    const { camera, settings, bindings } = await fixture({ [parameter]: profile(rule) });
    const prior = bindings();
    for (const bad of [
      { num: 2, setting: [rule, rule] },
      { num: 1, setting: [rule, rule] },
      { num: 0, setting: [rule] },
      { setting: [rule] },
      { ...profile(rule), extra: 1 },
      ...Object.keys(rule).map((field) => profile({ ...rule, [field]: undefined })),
      ...[
        { familiar_id: 8 },
        { active: 2 },
        { auto_voice_resp: '1' },
        { auto_voice_id: -1 },
        { auto_voice_id: 1.5 },
        { auto_voice_name: null },
        { start_hour: '24' },
        { end_min: '60' },
        { start_min: 8 },
        { end_hour: '04x' },
        { extra: 1 },
        ...(parameter === 2715
          ? [{ active: 1 }, { homebase_alert: -1 }, { push_notify: '0' }]
          : []),
      ].map((patch) => profile({ ...rule, ...patch })),
    ]) {
      camera.updateRawProperty(parameter, JSON.stringify(bad), 'p2p');
      assert.deepEqual(settings(), {});
      for (const binding of prior)
        assert.throws(() => binding.write(binding.setting.type === 'time' ? '08:15' : true), {
          code: 'unsupported_setting',
        });
    }
  }
});

test('a report cannot grant support beyond its device metadata or its known setter', async () => {
  const all = {
    1710: notification,
    2705: standard,
    2715: profile(loiter),
    2716: profile(ring),
    2711: guarding,
    2713: uncollected,
  };
  const dual = [1710, 2705, 2715, 2716, 2711, 2713];
  for (const [model, type, parameters] of [
    ['T8213', 91, dual],
    ['T8214', 94, [1710, 2716]],
    ['T8224', 95, [1710]],
    ['T8215', 97, []],
    ['T8203', 93, []],
    ['T85V0', 203, []],
  ]) {
    const { bindings } = await fixture(all, model, type);
    assert.deepEqual([...new Set(bindings().map((item) => item.parameter))], parameters);
  }
  const { camera, station, bindings } = await fixture(all);
  station.rawStation.device_type = 0;
  assert.deepEqual(bindings(), []);
  station.rawStation.device_type = 18;
  station.rawStation.station_sn = 'T8030_OTHER';
  assert.deepEqual(bindings(), []);
  station.rawStation.station_sn = camera.getStationSerial();
  const original = camera.getPropertiesMetadata.bind(camera);
  for (const [property, override, excluded] of [
    [P.DeviceNotificationType, { key: 1289 }, 1710],
    [P.DeviceNotificationType, { states: { 1: 'Only' } }, 1710],
    [P.DeviceNotificationMotion, { type: 'number' }, 1710],
    [P.DeviceMotionDetectionSensitivityStandard, { max: 4 }, 2705],
    [P.DeviceMotionDetectionSensitivityStandard, { steps: 2 }, 2705],
    [P.DeviceLoiteringCustomResponseHomeBaseNotification, { writeable: false }, 2715],
    [P.DeviceRingAutoResponseTimeFrom, { readable: false }, 2716],
    [P.DeviceRingAutoResponseVoiceResponseVoice, undefined, 2716],
    [P.DeviceDeliveryGuardPackageGuardingActivatedTimeTo, { readable: false }, 2711],
    [P.DeviceDeliveryGuardPackageGuardingActivatedTimeFrom, { key: 2713 }, 2711],
    [P.DeviceDeliveryGuardUncollectedPackageAlertTimeToCheck, { writeable: false }, 2713],
  ]) {
    camera.getPropertiesMetadata = () => {
      const metadata = original();
      metadata[property] = override && { ...metadata[property], ...override };
      return metadata;
    };
    assert.deepEqual(
      [...new Set(bindings().map((item) => item.parameter))],
      dual.filter((item) => item !== excluded),
    );
  }
});

test('grouped switches, numbers and selects reject coercion and arbitrary strings', async () => {
  const { bindings, station } = await fixture({
    1710: notification,
    2705: standard,
    2716: profile(ring),
  });
  const fields = bindings();
  for (const [key, values] of [
    ['notification_type', [1, '1', 'constructor', '__proto__', 'full_effect']],
    ['notification_motion', ['true', 1, null]],
    ['radar_mode', ['0', 'standard ', true]],
    ['radar_sensitivity', ['2', true, 0, 1.5, 6, NaN, Infinity]],
    ['ring_auto_response', ['00:00', ring.auto_voice_name]],
  ]) {
    const binding = fields.find((item) => item.setting.key === key);
    for (const value of values) {
      assert.throws(() => station.prepareSetting(() => binding.write(value)), {
        code: 'invalid_setting',
      });
    }
  }
  assert.deepEqual(station.p2pSession.sendQueue, []);
});
