import { Catalogue, levels, quality, settingInteger } from './setting-catalogue.js';
import type { SettingBinding } from './setting-binding.js';
import { doorbellSettings } from './doorbell-settings.js';
import type { Device } from './vendor/http/device.js';
import type { Station } from './vendor/http/station.js';
import {
  DeviceType,
  HB3DetectionTypes as Detection,
  PropertyName as P,
} from './vendor/http/types.js';
import { CommandType as C } from './vendor/p2p/types.js';
import { EufyError } from './types.js';

/** The two human choices each include a second bit. Never toggle a bit by XOR
 * unless it is known to be set. A last-choice write would be undone by the hub. */
const detections = [
  ['motion_human', P.DeviceMotionDetectionTypeHuman, Detection.HUMAN_DETECTION, 1],
  [
    'motion_recognition',
    P.DeviceMotionDetectionTypeHumanRecognition,
    Detection.HUMAN_RECOGNITION,
    65536,
  ],
  ['motion_vehicle', P.DeviceMotionDetectionTypeVehicle, Detection.VEHICLE_DETECTION, 0],
  ['motion_pet', P.DeviceMotionDetectionTypePet, Detection.PET_DETECTION, 0],
  ['motion_other', P.DeviceMotionDetectionTypeAllOtherMotions, Detection.ALL_OTHER_MOTION, 0],
] as const;

function homeBaseDetections(station: Station, camera: Device): SettingBinding[] {
  const parameter = C.CMD_SET_MOTION_DETECTION_TYPE_HB3;
  const mask = settingInteger(camera.getRawProperty(parameter));
  if (mask === undefined || mask > 0x7fffffff) return [];
  const metadata = camera.getPropertiesMetadata();
  const result: SettingBinding[] = [];
  for (const [key, property, type, extra] of detections) {
    const field = metadata[property];
    if (field?.key !== parameter || field.type !== 'boolean' || !field.readable || !field.writeable)
      continue;
    const bits = type | extra;
    const value = (mask & bits) === bits;
    result.push({
      setting: { key, type: 'switch', value, writable: true },
      property,
      parameter,
      shared: true,
      write: (requested) => {
        if (
          typeof requested !== 'boolean' ||
          requested === value ||
          (!requested &&
            !result.some((other) => other.property !== property && other.setting.value === true))
        )
          throw new EufyError('invalid_setting');
        station.setMotionDetectionTypeHB3(camera, type, requested);
      },
    });
  }
  return result;
}

const stationParameters = { prompt: 1292, alarm: 1235, tone: 1281, time: 1253 };
export const isStationSetting = (type: number) => Object.values(stationParameters).includes(type);

export function stationSettings(station: Station): SettingBinding[] {
  const c = new Catalogue(station);
  c.number('prompt_volume', P.StationPromptVolume, stationParameters.prompt, (v) =>
    station.setStationPromptVolume(v),
  );
  c.number('alarm_volume', P.StationAlarmVolume, stationParameters.alarm, (v) =>
    station.setStationAlarmRingtoneVolume(v),
  );
  c.select(
    'alarm_tone',
    P.StationAlarmTone,
    stationParameters.tone,
    { 'Alarm sound 1': 'alarm_1', 'Alarm sound 2': 'alarm_2' },
    (v) => station.setStationAlarmTone(v),
  );
  c.select(
    'time_format',
    P.StationTimeFormat,
    stationParameters.time,
    { '12h': '12h', '24h': '24h' },
    (v) => station.setStationTimeFormat(v),
  );
  return c.bindings;
}

function sensitivity(camera: Device, wire: number): number {
  if (camera.isCamera2Product()) return [192, 118, 72, 46, 30, 20, 14].indexOf(wire) + 1;
  if (
    camera.getDeviceType() === DeviceType.CAMERA ||
    camera.getDeviceType() === DeviceType.CAMERA_E
  )
    return (200 - wire) / 2 + 1;
  return wire;
}

function doorbell(c: Catalogue, s: Station, d: Device) {
  c.toggle('video_wdr', P.DeviceVideoWDR, 1704, (v) => s.setWDR(d, v));
  c.number('ringtone_volume', P.DeviceRingtoneVolume, 1708, (v) => s.setRingtoneVolume(d, v));
  c.toggle('chime_indoor', P.DeviceChimeIndoor, 1703, (v) => s.enableIndoorChime(d, v));
  c.toggle('chime_homebase', P.DeviceChimeHomebase, 1702, (v) => s.enableHomebaseChime(d, v));
  c.number('chime_homebase_ringtone_volume', P.DeviceChimeHomebaseRingtoneVolume, 1717, (v) =>
    s.setHomebaseChimeRingtoneVolume(d, v),
  );
  c.select(
    'chime_homebase_ringtone_type',
    P.DeviceChimeHomebaseRingtoneType,
    1718,
    {
      Default: 'default',
      Silent: 'silent',
      Beacon: 'beacon',
      Chord: 'chord',
      Christmas: 'christmas',
      Circuit: 'circuit',
      Clock: 'clock',
      Ding: 'ding',
      Hillside: 'hillside',
      Presto: 'presto',
    },
    (v) => s.setHomebaseChimeRingtoneType(d, v),
  );
  if (d.getDeviceType() === DeviceType.BATTERY_DOORBELL_PLUS) {
    c.select(
      'status_led_mode',
      P.DeviceStatusLed,
      1716,
      { Off: 'off', 'All day': 'all_day', 'At night': 'at_night' },
      (v) => s.setStatusLed(d, v),
    );
    c.toggle('notification_radar_detector', P.DeviceNotificationRadarDetector, 2725, (v) =>
      s.setNotificationRadarDetector(d, v),
    );
    c.toggle('loitering_detection', P.DeviceLoiteringDetection, 2706, (v) =>
      s.setLoiteringDetection(d, v),
    );
    c.select(
      'loitering_detection_range',
      P.DeviceLoiteringDetectionRange,
      2707,
      {
        'within 2ft': '2ft',
        'within 4ft': '4ft',
        'within 6ft': '6ft',
        'within 8ft': '8ft',
        'within 10ft': '10ft',
      },
      (v) => s.setLoiteringDetectionRange(d, v),
      'radar_wd_distance',
    );
    c.select(
      'loitering_detection_length',
      P.DeviceLoiteringDetectionLength,
      2708,
      {
        '15s': '15s',
        '20s': '20s',
        '25s': '25s',
        '30s': '30s',
        '45s': '45s',
        '60s': '60s',
      },
      (v) => s.setLoiteringDetectionLength(d, v),
      'radar_wd_time',
    );
  }
  const guard = d.getRawProperty(C.CMD_DOORBELL_DUAL_DELIVERY_GUARD_SWITCH) as unknown;
  const meta = d.getPropertiesMetadata()[P.DeviceDeliveryGuard];
  // The writer replaces both channels, so only use the exact form it can preserve.
  if (
    meta?.writeable &&
    meta.readable &&
    meta.type === 'boolean' &&
    meta.key === C.CMD_DOORBELL_DUAL_DELIVERY_GUARD_SWITCH &&
    guard &&
    typeof guard === 'object' &&
    'ai_front_switch' in guard &&
    guard.ai_front_switch === 0 &&
    'ai_bottom_switch' in guard &&
    (guard.ai_bottom_switch === 0 || guard.ai_bottom_switch === 1024) &&
    Object.keys(guard).length === 2
  ) {
    c.bindings.push({
      setting: {
        key: 'delivery_guard',
        type: 'switch',
        value: guard.ai_bottom_switch === 1024,
        writable: true,
      },
      shared: true,
      parameter: meta.key,
      property: P.DeviceDeliveryGuard,
      write: (v) => s.setDeliveryGuard(d, v === true),
    });
  }
  c.toggle('package_guarding', P.DeviceDeliveryGuardPackageGuarding, 2709, (v) =>
    s.setDeliveryGuardPackageGuarding(d, v),
  );
  c.toggle('package_live_check', P.DeviceDeliveryGuardPackageLiveCheckAssistance, 2714, (v) =>
    s.setDeliveryGuardPackageLiveCheckAssistance(d, v),
  );
  c.toggle('uncollected_package_alert', P.DeviceDeliveryGuardUncollectedPackageAlert, 2712, (v) =>
    s.setDeliveryGuardUncollectedPackageAlert(d, v),
  );
  c.select(
    'dual_cam_view',
    P.DeviceDualCamWatchViewMode,
    2700,
    {
      'Top-Left Picture-in-Picture': 'top_left',
      'Top-Right Picture-in-Picture': 'top_right',
      'Bottom-Left Picture-in-Picture': 'bottom_left',
      'Bottom-Right Picture-in-Picture': 'bottom_right',
      'Split-view': 'split_view',
      'Single view': 'single_view',
      'Double view': 'double_view',
    },
    (v) => s.setDualCamWatchViewMode(d, v),
  );
  c.bindings.push(...doorbellSettings(s, d));
}

function lightFields<K extends string>(raw: unknown, fields: K[]): raw is Record<K, number> {
  return (
    !!raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    Object.keys(raw).length === fields.length &&
    fields.every(
      (k) => Object.hasOwn(raw, k) && Number.isSafeInteger((raw as Record<string, unknown>)[k]),
    )
  );
}

/** Only the T8425 writer preserves all four motion fields. Other models
 * can report these same parameters but use a different setter. */
function floodlight(c: Catalogue, s: Station, d: Device) {
  const motion = C.CMD_SET_LIGHT_CTRL_BRIGHT_PIR_T8425;
  const raw: unknown = d.getRawProperty(motion);
  if (lightFields(raw, ['enable', 'brightness', 'time', 'mode'])) {
    const group = new Catalogue(d, {
      [P.DeviceLightSettingsMotionTriggered]: raw.enable,
      [P.DeviceLightSettingsBrightnessMotion]: raw.brightness,
      [P.DeviceLightSettingsMotionTriggeredTimer]: raw.time,
      [P.DeviceLightSettingsMotionActivationMode]: raw.mode,
    });
    group.toggle('light_motion_triggered', P.DeviceLightSettingsMotionTriggered, motion, (v) =>
      s.setFloodlightLightSettingsMotionTriggered(d, v),
    );
    group.number('light_brightness_motion', P.DeviceLightSettingsBrightnessMotion, motion, (v) =>
      s.setFloodlightLightSettingsBrightnessMotion(d, v),
    );
    group.select(
      'light_motion_timer',
      P.DeviceLightSettingsMotionTriggeredTimer,
      motion,
      (n) => String(n) + 's',
      (v) => s.setFloodlightLightSettingsMotionTriggeredTimer(d, v),
    );
    group.select(
      'light_motion_activation',
      P.DeviceLightSettingsMotionActivationMode,
      motion,
      { Smart: 'smart', Fast: 'fast' },
      (v) => s.setLightSettingsMotionActivationMode(d, v),
    );
    if (group.bindings.length === 4) c.bindings.push(...group.bindings);
  }
  // 1421 may also contain location and schedule data. The brightness setter
  // cannot round-trip those fields. Admit the single-field form only.
  const schedule = C.CMD_SET_LIGHT_CTRL_BRIGHT_SCH_T8425;
  const timed: unknown = d.getRawProperty(schedule);
  if (lightFields(timed, ['brightness'])) {
    const group = new Catalogue(d, { [P.DeviceLightSettingsBrightnessSchedule]: timed.brightness });
    group.number(
      'light_brightness_schedule',
      P.DeviceLightSettingsBrightnessSchedule,
      schedule,
      (v) => s.setFloodlightLightSettingsBrightnessSchedule(d, v),
    );
    c.bindings.push(...group.bindings);
  }
}

/** Admission of the exact camera, station and unique channel precedes this catalogue. */
export function cameraSettings(s: Station, d: Device): SettingBinding[] {
  const c = new Catalogue(d);
  const type = d.getDeviceType();
  c.toggle('motion_detection', P.DeviceMotionDetection, [1011, 6040], (v) =>
    s.setMotionDetection(d, v),
  );
  if (!d.isWiredDoorbell() || d.isWiredDoorbellDual())
    c.number(
      'motion_detection_sensitivity',
      P.DeviceMotionDetectionSensitivity,
      [1210, 1276, 6041, 6070],
      (v) => s.setMotionDetectionSensitivity(d, v),
      (wire) => sensitivity(d, wire),
    );
  if (s.getDeviceType() === DeviceType.HB3) c.bindings.push(...homeBaseDetections(s, d));
  else
    c.select(
      'motion_detection_type',
      P.DeviceMotionDetectionType,
      1252,
      { 'Humans only': 'humans_only', 'All motions': 'all_motions' },
      (v) => s.setMotionDetectionType(d, v),
    );
  c.toggle('antitheft_detection', P.DeviceAntitheftDetection, 1015, (v) =>
    s.setAntiTheftDetection(d, v),
  );
  c.toggle('status_led', P.DeviceStatusLed, [1045, 1716, 6014], (v) => s.setStatusLed(d, v));
  c.toggle('auto_night_vision', P.DeviceAutoNightvision, [1013, 1277], (v) =>
    s.setAutoNightVision(d, v),
  );
  c.select(
    'night_vision',
    P.DeviceNightvision,
    1277,
    {
      Off: 'off',
      'B&W Night Vision': 'infrared',
      'Color Night Vision': 'spotlight',
      Auto: 'auto',
      On: 'on',
      PureColor: 'pure_color',
      Infrared: 'infrared',
      Spotlight: 'spotlight',
    },
    (v) => s.setNightVision(d, v),
  );
  // Older Solo encoders address channel zero regardless of the paired camera.
  if (
    !d.isSoloCameras() ||
    d.isSoloCameraSolar() ||
    d.isOutdoorPanAndTiltCamera() ||
    d.isSoloCameraC210() ||
    d.isCameraC35() ||
    d.getChannel() === 0
  )
    c.select(
      'watermark',
      P.DeviceWatermark,
      1214,
      {
        Off: 'off',
        On: 'on',
        Logo: 'logo',
        Timestamp: 'timestamp',
        'Timestamp and Logo': 'timestamp_and_logo',
      },
      (v) => s.setWatermark(d, v),
    );
  c.toggle('rtsp_stream', P.DeviceRTSPStream, 1145, (v) => s.setRTSPStream(d, v));
  c.toggle('microphone', P.DeviceMicrophone, 1240, (v) => s.setMicMute(d, v));
  c.toggle('speaker', P.DeviceSpeaker, 1241, (v) => s.enableSpeaker(d, v));
  c.select('speaker_volume', P.DeviceSpeakerVolume, [1230, 6342], levels, (v) =>
    s.setSpeakerVolume(d, v),
  );
  if (!c.bindings.some((b) => b.property === P.DeviceSpeakerVolume))
    c.number('speaker_volume_level', P.DeviceSpeakerVolume, 1230, (v) => s.setSpeakerVolume(d, v));
  c.toggle(
    'audio_recording',
    P.DeviceAudioRecording,
    1288,
    (v) => s.setAudioRecording(d, v),
    type !== DeviceType.FLOODLIGHT_CAMERA_8423 && !d.isWallLightCam() && !d.isGarageCamera(),
  );
  c.toggle('audio_recording', P.DeviceAudioRecording, 6012, (v) => s.setAudioRecording(d, v));
  c.select(
    'power_source',
    P.DevicePowerSource,
    1293,
    { Battery: 'battery', 'Solar Panel': 'solar_panel' },
    (v) => s.setPowerSource(d, v),
  );
  c.select(
    'power_working_mode',
    P.DevicePowerWorkingMode,
    1246,
    {
      'Optimal Battery Life': 'optimal_battery_life',
      'Optimal Surveillance': 'optimal_surveillance',
      'Custom Recording': 'custom_recording',
      'Balance Surveillance': 'balanced_surveillance',
      'Delivery Mode': 'delivery_mode',
    },
    (v) => s.setPowerWorkingMode(d, v),
  );
  c.number('recording_clip_length', P.DeviceRecordingClipLength, 1249, (v) =>
    s.setRecordingClipLength(d, v),
  );
  c.number('recording_retrigger_interval', P.DeviceRecordingRetriggerInterval, 1250, (v) =>
    s.setRecordingRetriggerInterval(d, v),
  );
  c.toggle(
    'recording_end_clip_motion_stops',
    P.DeviceRecordingEndClipMotionStops,
    1251,
    (v) => s.setRecordingEndClipMotionStops(d, v),
    true,
  );
  c.select(
    'notification_type',
    P.DeviceNotificationType,
    [1289, 6020, 6338],
    {
      'Most Efficient': 'text_only',
      'Text Only': 'text_only',
      'Include Thumbnail': 'include_thumbnail',
      'With Thumbnail': 'include_thumbnail',
      'Full Effect': 'text_then_thumbnail',
    },
    (v) => s.setNotificationType(d, v),
  );
  if (type !== DeviceType.CAMERA_E40) {
    c.select(
      'video_streaming_quality',
      P.DeviceVideoStreamingQuality,
      [1705, 1205, 2031, 2730],
      quality,
      (v) => s.setVideoStreamingQuality(d, v),
    );
    if (!d.isBatteryDoorbellC30() && !d.isBatteryDoorbellC31())
      c.select(
        'video_recording_quality',
        P.DeviceVideoRecordingQuality,
        [1286, 1023, 2034, 2731],
        quality,
        (v) => s.setVideoRecordingQuality(d, v),
      );
  }
  c.toggle('light_settings_enable', P.DeviceLightSettingsEnable, 1403, (v) =>
    s.setFloodlightLightSettingsEnable(d, v),
  );
  c.select('light_brightness', P.DeviceLightSettingsBrightnessManual, 1401, levels, (v) =>
    s.setFloodlightLightSettingsBrightnessManual(d, v),
  );
  if (!c.bindings.some((b) => b.property === P.DeviceLightSettingsBrightnessManual))
    c.number('light_brightness_level', P.DeviceLightSettingsBrightnessManual, 1401, (v) =>
      s.setFloodlightLightSettingsBrightnessManual(d, v),
    );
  if (d.isBatteryDoorbell() || d.isWiredDoorbellDual()) doorbell(c, s, d);
  if (d.isIndoorCamera() || d.isFloodLight() || d.isWallLightCam() || d.isGarageCamera()) {
    c.toggle('sound_detection', P.DeviceSoundDetection, 6043, (v) => s.setSoundDetection(d, v));
    c.select(
      'sound_detection_type',
      P.DeviceSoundDetectionType,
      6046,
      { Crying: 'crying', 'All Sounds': 'all_sounds' },
      (v) => s.setSoundDetectionType(d, v),
    );
    c.number('sound_detection_sensitivity', P.DeviceSoundDetectionSensitivity, 6044, (v) =>
      s.setSoundDetectionSensitivity(d, v),
    );
    c.toggle('pet_detection', P.DevicePetDetection, 6047, (v) => s.setPetDetection(d, v));
    c.toggle('motion_tracking', P.DeviceMotionTracking, 6016, (v) => s.setMotionTracking(d, v));
    c.number('rotation_speed', P.DeviceRotationSpeed, 6015, (v) =>
      s.setPanAndTiltRotationSpeed(d, v),
    );
    c.toggle('notification_person', P.DeviceNotificationPerson, [6022, 6335], (v) =>
      s.setNotificationPerson(d, v),
    );
    c.toggle('notification_pet', P.DeviceNotificationPet, 6026, (v) => s.setNotificationPet(d, v));
    c.toggle('notification_other_motion', P.DeviceNotificationAllOtherMotion, [6023, 6337], (v) =>
      s.setNotificationAllOtherMotion(d, v),
    );
    c.toggle('notification_all_sound', P.DeviceNotificationAllSound, 6025, (v) =>
      s.setNotificationAllSound(d, v),
    );
    c.toggle('notification_crying', P.DeviceNotificationCrying, 6024, (v) =>
      s.setNotificationCrying(d, v),
    );
    c.toggle('continuous_recording', P.DeviceContinuousRecording, 6010, (v) =>
      s.setContinuousRecording(d, v),
    );
    c.select(
      'notification_interval',
      P.DeviceNotificationIntervalTime,
      1250,
      (n) => String(n) + 's',
      (v) => s.setNotificationIntervalTime(d, v),
    );
    if (
      ![DeviceType.INDOOR_OUTDOOR_CAMERA_2K, DeviceType.INDOOR_OUTDOOR_CAMERA_1080P].includes(type)
    )
      c.select(
        'nas_recording_type',
        P.DeviceVideoTypeStoreToNAS,
        6050,
        { Events: 'events', 'Continuous Recording': 'continuous' },
        (v) => s.setVideoTypeStoreToNAS(d, v),
      );
    if (d.isFloodLightT8425()) floodlight(c, s, d);
    if (
      ![
        DeviceType.FLOODLIGHT_CAMERA_8425,
        DeviceType.CAMERA_S4,
        DeviceType.SOLOCAM_E42,
        DeviceType.CAMERA_4G_S330,
        DeviceType.CAMERA_C35,
      ].includes(type)
    )
      c.toggle('light_motion_triggered', P.DeviceLightSettingsMotionTriggered, 1408, (v) =>
        s.setFloodlightLightSettingsMotionTriggered(d, v),
      );
  }
  return c.bindings;
}
