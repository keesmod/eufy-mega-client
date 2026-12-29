import type { SettingBinding } from './setting-binding.js';
import { EufyError, type SettingValue } from './types.js';
import type { Device, DoorbellCamera } from './vendor/http/device.js';
import type { PropertyMetadataNumeric } from './vendor/http/interfaces.js';
import type { Station } from './vendor/http/station.js';
import {
  DeviceType,
  MotionDetectionMode,
  NotificationType,
  PropertyName as P,
} from './vendor/http/types.js';
import { getBlocklist, getDistances } from './vendor/http/utils.js';
import { CommandType } from './vendor/p2p/types.js';

const notification = CommandType.CMD_BAT_DOORBELL_SET_NOTIFICATION_MODE;
const radar = CommandType.CMD_DOORBELL_DUAL_RADAR_WD_DETECTION_SENSITIVITY;
const guarding = CommandType.CMD_DOORBELL_DUAL_PACKAGE_GUARD_TIME;
const uncollected = CommandType.CMD_DOORBELL_DUAL_PACKAGE_STRAND_TIME;
const loiter = CommandType.CMD_DOORBELL_DUAL_RADAR_WD_AUTO_RESPONSE;
const ring = CommandType.CMD_DOORBELL_DUAL_RING_AUTO_RESPONSE;

const styles = {
  text_only: NotificationType.MOST_EFFICIENT,
  include_thumbnail: NotificationType.INCLUDE_THUMBNAIL,
  text_then_thumbnail: NotificationType.FULL_EFFECT,
};
const modes = { standard: MotionDetectionMode.STANDARD, advanced: MotionDetectionMode.ADVANCED };
const sectors = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;
const batteryTypes = new Set<number>([
  DeviceType.BATTERY_DOORBELL,
  DeviceType.BATTERY_DOORBELL_PLUS,
  DeviceType.BATTERY_DOORBELL_PLUS_E340,
  DeviceType.BATTERY_DOORBELL_C30,
  DeviceType.BATTERY_DOORBELL_C31,
]);

// A grouped setter replaces the entire parameter. Unknown fields would be lost.
function exact(value: unknown, fields: string[]): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}

function bit(value: unknown): value is 0 | 1 {
  return value === 0 || value === 1;
}

// The Station setters read sibling values from the decoded properties. Check
// those against the report, including metadata, before offering any member.
function reported(camera: Device, parameter: number) {
  const metadata = camera.getPropertiesMetadata();
  return (property: P, value: SettingValue, options?: Record<string, number>) => {
    const field = metadata[property];
    if (
      field?.key !== parameter ||
      field.name !== property ||
      field.type !== typeof value ||
      field.readable !== true ||
      field.writeable !== true ||
      // The response view below supplies this one property from the wire.
      (property !== P.DeviceRingAutoResponseVoiceResponse &&
        camera.getPropertyValue(property) !== value)
    )
      return false;
    if (typeof value !== 'number') return true;
    const { states, min, max, steps } = field as PropertyMetadataNumeric;
    if (options)
      return (
        !!states &&
        typeof states === 'object' &&
        !Array.isArray(states) &&
        Object.values(options).every(
          (code) => Object.hasOwn(states, code) && typeof states[code] === 'string',
        )
      );
    if (parameter === radar)
      return min === 1 && max === 5 && states === undefined && (steps === undefined || steps === 1);
    return true;
  };
}

function toggle(
  parameter: number,
  property: P,
  key: string,
  value: boolean,
  send: (value: boolean) => void,
): SettingBinding {
  return {
    parameter,
    property,
    shared: true,
    setting: { key, type: 'switch', value, writable: true },
    write(next) {
      if (typeof next !== 'boolean') throw new EufyError('invalid_setting');
      send(next);
    },
  };
}

function select(
  parameter: number,
  property: P,
  key: string,
  value: number,
  codes: Record<string, number>,
  send: (value: number) => void,
): SettingBinding {
  const options = Object.keys(codes);
  return {
    parameter,
    property,
    shared: true,
    setting: {
      key,
      type: 'select',
      value: options.find((option) => codes[option] === value)!,
      options,
      writable: true,
    },
    write(next) {
      if (typeof next !== 'string' || !Object.hasOwn(codes, next))
        throw new EufyError('invalid_setting');
      send(codes[next]!);
    },
  };
}

function notifications(station: Station, camera: Device): SettingBinding[] {
  const raw: unknown = camera.getRawProperty(notification);
  if (!exact(raw, ['notification_ring_onoff', 'notification_motion_onoff', 'notification_style']))
    return [];
  const {
    notification_ring_onoff: ringing,
    notification_motion_onoff: motion,
    notification_style: style,
  } = raw;
  const matches = reported(camera, notification);
  if (
    !bit(ringing) ||
    !bit(motion) ||
    typeof style !== 'number' ||
    !Object.values(styles).includes(style) ||
    !matches(P.DeviceNotificationRing, ringing === 1) ||
    !matches(P.DeviceNotificationMotion, motion === 1) ||
    !matches(P.DeviceNotificationType, style, styles)
  )
    return [];
  return [
    toggle(notification, P.DeviceNotificationRing, 'notification_ring', ringing === 1, (v) =>
      station.setNotificationRing(camera, v),
    ),
    toggle(notification, P.DeviceNotificationMotion, 'notification_motion', motion === 1, (v) =>
      station.setNotificationMotion(camera, v),
    ),
    select(notification, P.DeviceNotificationType, 'notification_type', style, styles, (v) =>
      station.setNotificationType(camera, v),
    ),
  ];
}

function sensitivity(station: Station, camera: Device): SettingBinding[] {
  const raw: unknown = camera.getRawProperty(radar);
  if (!exact(raw, ['model', 'block_list'])) return [];
  const { model, block_list: blocks } = raw;
  if (
    !bit(model) ||
    !Array.isArray(blocks) ||
    blocks.length !== 5 ||
    !blocks.every(Number.isSafeInteger)
  )
    return [];
  // getDistances seeds missing sectors with 3. Only a canonical round trip
  // proves all eight distances, including real values of 3.
  const distances = getDistances(blocks);
  if (!getBlocklist(distances).every((block, i) => block === blocks[i])) return [];
  const matches = reported(camera, radar);
  if (!matches(P.DeviceMotionDetectionSensitivityMode, model, modes)) return [];
  const result = [
    select(radar, P.DeviceMotionDetectionSensitivityMode, 'radar_mode', model, modes, (v) =>
      station.setMotionDetectionSensitivityMode(camera, v),
    ),
  ];
  const standard = model === modes.standard;
  if (standard && !distances.every((distance) => distance === distances[0])) return [];
  // Neither the inactive standard value nor the inactive sectors are reported.
  for (const [index, sector] of sectors.entries()) {
    const property = standard
      ? P.DeviceMotionDetectionSensitivityStandard
      : P[`DeviceMotionDetectionSensitivityAdvanced${sector}`];
    const value = distances[index]!;
    if (!matches(property, value)) return [];
    const key = standard ? 'radar_sensitivity' : `radar_sensitivity_${sector.toLowerCase()}`;
    result.push({
      parameter: radar,
      property,
      shared: true,
      setting: { key, type: 'number', min: 1, max: 5, step: 1, value, writable: true },
      write(next) {
        if (typeof next !== 'number' || !Number.isInteger(next) || next < 1 || next > 5)
          throw new EufyError('invalid_setting');
        if (standard) station.setMotionDetectionSensitivityStandard(camera, next);
        else station[`setMotionDetectionSensitivityAdvanced${sector}`](camera, next);
      },
    });
    if (standard) break;
  }
  return result;
}

type TimeKey =
  | `${'ring_auto_response' | 'loitering_response' | 'package_guarding'}_${'start' | 'end'}`
  | 'uncollected_package_check_time';

function localTime(
  parameter: typeof ring | typeof loiter | typeof guarding | typeof uncollected,
  property: P,
  key: TimeKey,
  value: string,
  send: (value: string) => void,
): SettingBinding {
  return {
    parameter,
    property,
    shared: true,
    setting: { key, type: 'time', value, writable: true },
    write(next) {
      if (typeof next !== 'string' || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(next))
        throw new EufyError('invalid_setting');
      send(next);
    },
  };
}

// Keep the exact components for the untouched time. The SDK pads them
// while reading, then sends both ends of a window as strings on every edit.
function time(hour: unknown, minute: unknown) {
  if (
    typeof hour === 'string' &&
    /^(?:[01]?\d|2[0-3])$/.test(hour) &&
    typeof minute === 'string' &&
    /^[0-5]?\d$/.test(minute)
  )
    return {
      wire: `${hour}:${minute}`,
      decoded: `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`,
    };
}

const guardStart = P.DeviceDeliveryGuardPackageGuardingActivatedTimeFrom;
const guardEnd = P.DeviceDeliveryGuardPackageGuardingActivatedTimeTo;
const checkAt = P.DeviceDeliveryGuardUncollectedPackageAlertTimeToCheck;

function guardWindow(camera: Device) {
  const raw: unknown = camera.getRawProperty(guarding);
  if (!exact(raw, ['start_h', 'start_m', 'end_h', 'end_m'])) return;
  const from = time(raw.start_h, raw.start_m);
  const to = time(raw.end_h, raw.end_m);
  const matches = reported(camera, guarding);
  if (from && to && matches(guardStart, from.decoded) && matches(guardEnd, to.decoded))
    return { from, to };
}

function packageCheck(camera: Device) {
  const raw: unknown = camera.getRawProperty(uncollected);
  if (!exact(raw, ['start_h', 'start_m'])) return;
  const check = time(raw.start_h, raw.start_m);
  if (check && reported(camera, uncollected)(checkAt, check.decoded)) return check.decoded;
}

function packageTimes(station: Station, camera: Device): SettingBinding[] {
  const result: SettingBinding[] = [];
  const window = guardWindow(camera);
  if (window) {
    const device = () => {
      const current = guardWindow(camera);
      if (!current) throw new EufyError('unsupported_setting');
      const view: Device = Object.create(camera);
      view.getPropertyValue = (property) => {
        if (property === guardStart) return current.from.wire;
        if (property === guardEnd) return current.to.wire;
        return camera.getPropertyValue(property);
      };
      return view;
    };
    result.push(
      localTime(guarding, guardStart, 'package_guarding_start', window.from.decoded, (v) =>
        station.setDeliveryGuardPackageGuardingActivatedTimeFrom(device(), v),
      ),
      localTime(guarding, guardEnd, 'package_guarding_end', window.to.decoded, (v) =>
        station.setDeliveryGuardPackageGuardingActivatedTimeTo(device(), v),
      ),
    );
  }
  const check = packageCheck(camera);
  if (check)
    result.push(
      localTime(uncollected, checkAt, 'uncollected_package_check_time', check, (v) => {
        if (!packageCheck(camera)) throw new EufyError('unsupported_setting');
        station.setDeliveryGuardUncollectedPackageAlertTimeToCheck(camera, v);
      }),
    );
  return result;
}

const responseFields = [
  'active',
  'auto_voice_id',
  'auto_voice_name',
  'auto_voice_resp',
  'familiar_id',
  'start_hour',
  'start_min',
  'end_hour',
  'end_min',
];

function response(camera: Device, parameter: typeof ring | typeof loiter) {
  const raw: unknown = camera.getRawProperty(parameter);
  if (
    !exact(raw, ['num', 'setting']) ||
    raw.num !== 1 ||
    !Array.isArray(raw.setting) ||
    raw.setting.length !== 1
  )
    return;
  const rule: unknown = raw.setting[0];
  const ringing = parameter === ring;
  if (!exact(rule, ringing ? responseFields : [...responseFields, 'homebase_alert', 'push_notify']))
    return;
  const { active, auto_voice_id: id, auto_voice_name: name, auto_voice_resp: voice } = rule;
  const from = time(rule.start_hour, rule.start_min);
  const to = time(rule.end_hour, rule.end_min);
  // Both setters send familiar_id=0 and the loitering setter sends active=0.
  if (
    rule.familiar_id !== 0 ||
    !bit(active) ||
    !bit(voice) ||
    !from ||
    !to ||
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    typeof name !== 'string'
  )
    return;
  const matches = reported(camera, parameter);
  const start = ringing
    ? P.DeviceRingAutoResponseTimeFrom
    : P.DeviceLoiteringCustomResponseTimeFrom;
  const end = ringing ? P.DeviceRingAutoResponseTimeTo : P.DeviceLoiteringCustomResponseTimeTo;
  if (!matches(start, from.decoded) || !matches(end, to.decoded)) return;
  if (ringing) {
    // The vendor decoder reads *both* switches from active. The second
    // switch and its use as a sibling must instead come from auto_voice_resp.
    if (
      !matches(P.DeviceRingAutoResponse, active === 1) ||
      !matches(P.DeviceRingAutoResponseVoiceResponse, voice === 1) ||
      !matches(P.DeviceRingAutoResponseVoiceResponseVoice, id)
    )
      return;
  } else if (
    active !== 0 ||
    !bit(rule.homebase_alert) ||
    !bit(rule.push_notify) ||
    !matches(P.DeviceLoiteringCustomResponseAutoVoiceResponse, voice === 1) ||
    !matches(P.DeviceLoiteringCustomResponseAutoVoiceResponseVoice, id) ||
    !matches(P.DeviceLoiteringCustomResponseHomeBaseNotification, rule.homebase_alert === 1) ||
    !matches(P.DeviceLoiteringCustomResponsePhoneNotification, rule.push_notify === 1)
  )
    return;
  return {
    id,
    name,
    start,
    end,
    from,
    to,
    enabled: active === 1,
    voice: voice === 1,
    homebase: rule.homebase_alert === 1,
    phone: rule.push_notify === 1,
  };
}

// Only while encoding on this camera. The provider has no voice catalogue.
// Reuse the exact reported name internally, without changing the shared camera.
function responseDevice(camera: Device, parameter: typeof ring | typeof loiter): Device {
  const rule = response(camera, parameter);
  if (!rule) throw new EufyError('unsupported_setting');
  const view: Device & Pick<DoorbellCamera, 'getVoiceName'> = Object.create(camera);
  view.getVoiceName = (id) => {
    if (id !== rule.id) throw new EufyError('unsupported_setting');
    return rule.name;
  };
  view.getPropertyValue = (property) => {
    if (property === rule.start) return rule.from.wire;
    if (property === rule.end) return rule.to.wire;
    if (parameter === ring && property === P.DeviceRingAutoResponseVoiceResponse) return rule.voice;
    return camera.getPropertyValue(property);
  };
  return view;
}

function responses(
  station: Station,
  camera: Device,
  parameter: typeof ring | typeof loiter,
  allowTimes: boolean,
): SettingBinding[] {
  const rule = response(camera, parameter);
  if (!rule) return [];
  const device = () => responseDevice(camera, parameter);
  const times = allowTimes
    ? [
        localTime(
          parameter,
          rule.start,
          parameter === ring ? 'ring_auto_response_start' : 'loitering_response_start',
          rule.from.decoded,
          (v) =>
            parameter === ring
              ? station.setRingAutoResponseTimeFrom(device(), v)
              : station.setLoiteringCustomResponseTimeFrom(device(), v),
        ),
        localTime(
          parameter,
          rule.end,
          parameter === ring ? 'ring_auto_response_end' : 'loitering_response_end',
          rule.to.decoded,
          (v) =>
            parameter === ring
              ? station.setRingAutoResponseTimeTo(device(), v)
              : station.setLoiteringCustomResponseTimeTo(device(), v),
        ),
      ]
    : [];
  if (parameter === ring)
    return [
      toggle(ring, P.DeviceRingAutoResponse, 'ring_auto_response', rule.enabled, (v) =>
        station.setRingAutoResponse(device(), v),
      ),
      toggle(
        ring,
        P.DeviceRingAutoResponseVoiceResponse,
        'ring_auto_response_voice_response',
        rule.voice,
        (v) => station.setRingAutoResponseVoiceResponse(device(), v),
      ),
      ...times,
    ];
  return [
    toggle(
      loiter,
      P.DeviceLoiteringCustomResponseAutoVoiceResponse,
      'loitering_voice_response',
      rule.voice,
      (v) => station.setLoiteringCustomResponseAutoVoiceResponse(device(), v),
    ),
    toggle(
      loiter,
      P.DeviceLoiteringCustomResponseHomeBaseNotification,
      'loitering_homebase_notification',
      rule.homebase,
      (v) => station.setLoiteringCustomResponseHomeBaseNotification(device(), v),
    ),
    toggle(
      loiter,
      P.DeviceLoiteringCustomResponsePhoneNotification,
      'loitering_phone_notification',
      rule.phone,
      (v) => station.setLoiteringCustomResponsePhoneNotification(device(), v),
    ),
    ...times,
  ];
}

/** #563. The caller admits the exact camera profile, HomeBase 3 and channel. */
export function doorbellSettings(station: Station, camera: Device): SettingBinding[] {
  const type = camera.getDeviceType();
  if (
    !batteryTypes.has(type) ||
    station.getDeviceType() !== DeviceType.HB3 ||
    station.getSerial() !== camera.getStationSerial()
  )
    return [];
  const result = notifications(station, camera);
  const allowTimes = type === DeviceType.BATTERY_DOORBELL_PLUS && camera.getModel() === 'T8213';
  if (type === DeviceType.BATTERY_DOORBELL_PLUS) {
    result.push(...sensitivity(station, camera), ...responses(station, camera, loiter, allowTimes));
  }
  if (type === DeviceType.BATTERY_DOORBELL_PLUS || type === DeviceType.BATTERY_DOORBELL_PLUS_E340) {
    result.push(...responses(station, camera, ring, allowTimes));
  }
  if (allowTimes) result.push(...packageTimes(station, camera));
  return result;
}
