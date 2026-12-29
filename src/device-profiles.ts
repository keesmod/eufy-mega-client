import type { AccessoryCategory, WireDevice } from './types.js';

// Explicit, so an optional capability such as presets, pan and tilt, the light or the camera
// switch never enters MediaPolicy.
export type CameraMediaFeature = 'snapshot' | 'live' | 'recordings';
export type MediaAdmission = 'established' | 'h3' | 'blocked';
export type MediaPolicy = Readonly<Record<CameraMediaFeature, MediaAdmission>>;
export type CameraFamily =
  | 'eufycam'
  | 'solo'
  | 'indoor'
  | 'battery-doorbell'
  | 'wired-doorbell'
  | 'floodlight'
  | 'walllight'
  | 'garage'
  | 'integrated'
  | 'lte';
export type CameraTopology = 'h3' | 'h3-or-standalone' | 'standalone';
// ha-eufy-cam#396, #430: a camera command route, under an admitted HomeBase 3 or the
// experimental standalone route.
export type CommandRoute = 'h3' | 'standalone';
export interface DeviceProfile {
  readonly type: number;
  // Additional exact types for this model, each with a dated report in MODEL_MATRIX.md.
  readonly reportedTypes?: readonly number[];
  readonly kind: 'camera' | 'station';
  readonly family: CameraFamily | 'homebase';
  readonly topology: CameraTopology | 'owner';
  readonly features: MediaPolicy;
  // Standalone owner route behind the client's experimentalStandalone opt-in only.
  readonly experimentalStandalone?: true;
  // ha-eufy-cam#185: motion and person pushes on the standalone route. Only with experimentalStandalone.
  readonly standaloneEvents?: true;
  // ha-eufy-cam#229: moves to a saved preset, only under an admitted HomeBase 3.
  readonly presets?: true;
  // ha-eufy-cam#430, #488: pan and tilt steps, only on these routes: under an admitted
  // HomeBase 3, on the experimental standalone route, or both.
  readonly panTilt?: readonly CommandRoute[];
  // ha-eufy-cam#434: talkback during the camera's own live view, only under an admitted HomeBase 3.
  readonly talkback?: true;
  // ha-eufy-cam#434: talkback starts and stops with CMD_START_TALKBACK and CMD_STOP_TALKBACK,
  // not with the vendored station's choice for the model. Only with talkback.
  readonly talkbackCommand?: true;
  // ha-eufy-cam#360: switches the floodlight light on or off, only under an admitted HomeBase 3.
  readonly light?: true;
  // ha-eufy-cam#396, #488: switches the camera itself on or off, only on these routes: under
  // an admitted HomeBase 3, on the experimental standalone route, or both.
  readonly enable?: readonly CommandRoute[];
  // A real switch reading and the same grant as other model settings are required.
  readonly reportedEnable?: true;
  // ha-eufy-cam#283: a push that names the camera as its own station belongs to its HomeBase 3.
  readonly selfNamedPushes?: true;
}

// Each feature is explicit. Shared policies avoid repeating identical admission rules.
const h3Media: MediaPolicy = Object.freeze({ snapshot: 'h3', live: 'h3', recordings: 'h3' });
const establishedMedia: MediaPolicy = Object.freeze({
  snapshot: 'established',
  live: 'established',
  recordings: 'established',
});
const blockedMedia: MediaPolicy = Object.freeze({
  snapshot: 'blocked',
  live: 'blocked',
  recordings: 'blocked',
});
const routes = (...list: CommandRoute[]): readonly CommandRoute[] => Object.freeze(list);
const camera = (
  type: number,
  family: CameraFamily,
  topology: CameraTopology,
  features: MediaPolicy,
  reportedTypes?: readonly number[],
): DeviceProfile =>
  Object.freeze({
    type,
    ...(reportedTypes && { reportedTypes: Object.freeze([...reportedTypes]) }),
    kind: 'camera',
    family,
    topology,
    features: Object.freeze(features),
  });

// ha-eufy-cam#535: exact cameras with pan and tilt steps only via a HomeBase 3.
// A standalone descriptor alone never admits a command.
const panTiltCamera = (
  type: number,
  family: CameraFamily,
  topology: CameraTopology,
): DeviceProfile =>
  Object.freeze({ ...camera(type, family, topology, h3Media), panTilt: routes('h3') });

// Inventory recognition is independent of permission to construct a station session.
const homeBase2 = { model: 'T8010', type: 0, transport: 'unsupported' } as const;

// #412: keep the observed owner pair separate from H3 camera variants.
export const isHomeBase2 = (row?: WireDevice) => !!row && stationProfile(row) === homeBase2;
export const homeBase2Firmware = (row: WireDevice) =>
  typeof row.main_sw_version === 'string' &&
  /^3\.4\.2\.6(?:[a-zA-Z_-][a-zA-Z0-9._-]{0,20})?$/.test(row.main_sw_version)
    ? '3.4.2.6'
    : undefined;

export function homeBase2Pair(child: WireDevice, owner?: WireDevice): boolean {
  return (
    !!owner &&
    isHomeBase2(owner) &&
    !!homeBase2Firmware(owner) &&
    owner.device_sn.startsWith(homeBase2.model) &&
    (owner.parent_sn === '' || owner.parent_sn === owner.device_sn) &&
    child.parent_sn === owner.device_sn &&
    child.device_sn !== owner.device_sn &&
    child.device_model === 'T8140-R' &&
    child.device_type === 14 &&
    Number.isInteger(child.device_channel) &&
    child.device_channel >= 0 &&
    child.device_channel < 255
  );
}

// Existing additional-H3 software boundary, not a measured minimum for every model.
export const h3MediaOwner = Object.freeze({
  model: 'T8030',
  type: 18,
  transport: 'h3-lan' as const,
  minimumFirmware: Object.freeze([2, 0, 9, 7]),
});

const stationProfiles = [homeBase2, h3MediaOwner];
export const stationModel = (model: unknown) => stationProfiles.some((p) => p.model === model);
export const stationProfile = (row: WireDevice) =>
  stationProfiles.find(
    (profile) => profile.model === row.device_model && profile.type === row.device_type,
  );

// Exact existing discovery and media policy. A camera outside this table is admitted only as
// a variant under a HomeBase 3, see variantProfile.
// The original four established routes intentionally retain their model-only media
// check. Discovery still validates their exact pairs and actual connection owner.
export const deviceProfiles: Readonly<Record<string, DeviceProfile>> = Object.freeze({
  // ha-eufy-cam#352: standalone T8400 behind experimentalStandalone. H3 media is unchanged.
  T8400: Object.freeze({
    ...camera(30, 'indoor', 'h3-or-standalone', h3Media),
    experimentalStandalone: true,
    // ha-eufy-cam#396: the camera switch on the standalone route.
    // ha-eufy-cam#488: and under an admitted HomeBase 3.
    enable: routes('h3', 'standalone'),
  }),
  // ha-eufy-cam#152: standalone T8410 behind experimentalStandalone. H3 media is unchanged.
  T8410: Object.freeze({
    ...camera(31, 'indoor', 'h3-or-standalone', h3Media),
    experimentalStandalone: true,
    // ha-eufy-cam#396: the camera switch on the standalone route.
    // ha-eufy-cam#488: and under an admitted HomeBase 3.
    enable: routes('h3', 'standalone'),
    // ha-eufy-cam#430: pan and tilt steps on the standalone route.
    // ha-eufy-cam#488: and under an admitted HomeBase 3.
    panTilt: routes('h3', 'standalone'),
  }),
  // ha-eufy-cam#149, 2026-10-12: public evidence of T8410C/type 31 under a HomeBase 3.
  // ha-eufy-cam#168: standalone T8410C behind experimentalStandalone. H3 media is unchanged.
  T8410C: Object.freeze({
    ...camera(31, 'indoor', 'h3-or-standalone', h3Media),
    experimentalStandalone: true,
    panTilt: routes('h3', 'standalone'),
  }),
  T8401: camera(34, 'indoor', 'h3-or-standalone', h3Media),
  T8411: panTiltCamera(35, 'indoor', 'h3-or-standalone'),
  T8441: camera(45, 'indoor', 'h3-or-standalone', h3Media),
  T8442: camera(46, 'indoor', 'h3-or-standalone', h3Media),
  T8414: panTiltCamera(100, 'indoor', 'h3-or-standalone'),
  T8416: panTiltCamera(104, 'indoor', 'h3-or-standalone'),
  T8417: panTiltCamera(105, 'indoor', 'h3-or-standalone'),
  // ha-eufy-cam#319: Indoor Cam C210, reported as T8419/10009 as its own parent. Only this
  // exact pair. Standalone behind experimentalStandalone, H3 media under a HomeBase 3.
  T8419: Object.freeze({
    ...camera(10009, 'indoor', 'h3-or-standalone', h3Media),
    experimentalStandalone: true,
    panTilt: routes('h3', 'standalone'),
  }),
  // ha-eufy-cam#403: Indoor Cam C220. Public reports name T8W11C/10010 under a T8030 and
  // T8W11C/10008 on Wi-Fi without a HomeBase. Only these exact pairs. Standalone behind
  // experimentalStandalone, H3 media under a HomeBase 3.
  // ha-eufy-cam#431: talkback under an admitted HomeBase 3, never on the standalone route.
  T8W11C: Object.freeze({
    ...camera(10010, 'indoor', 'h3-or-standalone', h3Media, [10008]),
    experimentalStandalone: true,
    panTilt: routes('h3', 'standalone'),
    talkback: true,
  }),
  // ha-eufy-cam#136: Wired Cam C31, reported as T817L/10031 under a T8030. Only this exact pair.
  T817L: panTiltCamera(10031, 'indoor', 'h3-or-standalone'),
  // ha-eufy-cam#283: T8404/type 314 under a T8030, reported on 2026-11-21. Only this exact pair.
  // Its pushes reached no event on that HomeBase 3, see docs/INDOOR.md, E10 events.
  T8404: Object.freeze({
    ...camera(314, 'indoor', 'h3-or-standalone', h3Media),
    selfNamedPushes: true,
  }),
  [h3MediaOwner.model]: Object.freeze({
    type: h3MediaOwner.type,
    kind: 'station',
    family: 'homebase',
    topology: 'owner',
    features: blockedMedia,
  }),
  T86P2: panTiltCamera(111, 'lte', 'h3-or-standalone'),
  T8111: camera(1, 'eufycam', 'h3', h3Media),
  T8110: camera(10035, 'eufycam', 'h3-or-standalone', h3Media),
  T8112: camera(4, 'eufycam', 'h3', h3Media),
  T8113: camera(8, 'eufycam', 'h3', h3Media),
  // ha-eufy-cam#129: an inventory reports eufyCam 2C cameras as T8113-Z. Only this exact model.
  'T8113-Z': camera(8, 'eufycam', 'h3', h3Media),
  // ha-eufy-cam#66: T8113-V/type 8 under a T8030, reported on 2026-10-09.
  'T8113-V': camera(8, 'eufycam', 'h3', h3Media),
  T8114: camera(9, 'eufycam', 'h3', h3Media),
  // ha-eufy-cam#352: an eufyCam 2 reported as T8114-Z/9 under a HomeBase 3. Only this exact model.
  // ha-eufy-cam#396: with the camera switch under an admitted HomeBase 3.
  'T8114-Z': Object.freeze({ ...camera(9, 'eufycam', 'h3', h3Media), enable: routes('h3') }),
  T8140: camera(14, 'eufycam', 'h3', h3Media),
  // ha-eufy-cam#327: eufyCam 2 Pro cameras reported as T8140-Z/14 under a T8030. Only this exact model.
  'T8140-Z': camera(14, 'eufycam', 'h3', h3Media),
  T8161: camera(23, 'eufycam', 'h3', h3Media),
  // ha-eufy-cam#475: the spotlight switch for the exact T8600 under an admitted HomeBase 3.
  T8600: Object.freeze({ ...camera(24, 'eufycam', 'h3', h3Media), light: true }),
  T8162: camera(26, 'eufycam', 'h3', h3Media),
  T8144: camera(49, 'eufycam', 'h3', h3Media),
  T8172: panTiltCamera(89, 'eufycam', 'h3'),
  // ha-eufy-cam#396: with the camera switch under an admitted HomeBase 3.
  // ha-eufy-cam#434: talkback under an admitted HomeBase 3, started with CMD_START_TALKBACK.
  // The vendored local start without a command played nothing on the maintainer bench, the
  // command did.
  T8160: Object.freeze({
    ...camera(19, 'eufycam', 'h3', establishedMedia),
    enable: routes('h3'),
    talkback: true,
    talkbackCommand: true,
  }),
  // ha-eufy-cam#149: T8160-C/type 19 under a T8030, reported on 2026-10-09. H3 media only.
  'T8160-C': camera(19, 'eufycam', 'h3', h3Media),
  T8200: camera(5, 'wired-doorbell', 'standalone', blockedMedia),
  T8201: camera(5, 'wired-doorbell', 'standalone', blockedMedia),
  T8202: camera(5, 'wired-doorbell', 'standalone', blockedMedia),
  T8203: camera(93, 'wired-doorbell', 'standalone', blockedMedia),
  // ha-eufy-cam#198: public evidence of T8210 and T8210C with type 7. Only these exact pairs.
  T8210: camera(7, 'battery-doorbell', 'h3', h3Media),
  T8210C: camera(7, 'battery-doorbell', 'h3', h3Media),
  // ha-eufy-cam#431: talkback under an admitted HomeBase 3.
  T8213: Object.freeze({
    ...camera(91, 'battery-doorbell', 'h3', establishedMedia),
    enable: routes('h3'),
    reportedEnable: true,
    talkback: true,
  }),
  // ha-eufy-cam#396: with the camera switch under an admitted HomeBase 3.
  // ha-eufy-cam#431: talkback under an admitted HomeBase 3.
  T8214: Object.freeze({
    ...camera(94, 'battery-doorbell', 'h3', h3Media),
    enable: routes('h3'),
    talkback: true,
  }),
  // ha-eufy-cam#40: an inventory reports a C30 with the C31 type. Only this exact pair.
  T8224: camera(95, 'battery-doorbell', 'h3', h3Media, [96]),
  // ha-eufy-cam#564: an inventory reports a C31 with the C30 type. Only this exact pair.
  T8223: camera(96, 'battery-doorbell', 'h3', h3Media, [95]),
  // ha-eufy-cam#252: T8215/type 97 under a T8030, reported on 2026-11-10. Only this exact pair.
  T8215: camera(97, 'battery-doorbell', 'h3', h3Media),
  T8142: camera(15, 'eufycam', 'h3', establishedMedia),
  // ha-eufy-cam#236: T8142-Z/type 15 under a T8030, reported on 2026-10-31. H3 media only.
  'T8142-Z': camera(15, 'eufycam', 'h3', h3Media),
  // ha-eufy-cam#315: T8142-R/type 15 under a T8030, reported on 2026-11-24. H3 media only.
  'T8142-R': camera(15, 'eufycam', 'h3', h3Media),
  T8130: camera(32, 'solo', 'h3-or-standalone', h3Media),
  T8131: camera(33, 'solo', 'h3-or-standalone', h3Media),
  // ha-eufy-cam#229, #430: preset moves and pan and tilt steps for the exact T8170 under an
  // admitted HomeBase 3.
  T8170: Object.freeze({
    ...camera(48, 'solo', 'h3-or-standalone', h3Media),
    presets: true,
    panTilt: routes('h3'),
    // ha-eufy-cam#434: talkback under an admitted HomeBase 3.
    talkback: true,
  }),
  T8122: camera(60, 'solo', 'h3-or-standalone', h3Media),
  T8123: camera(61, 'solo', 'h3-or-standalone', h3Media),
  T8124: camera(62, 'solo', 'h3-or-standalone', h3Media),
  T8134: camera(63, 'solo', 'h3-or-standalone', establishedMedia),
  T8B00: camera(64, 'solo', 'h3-or-standalone', h3Media),
  T8171: panTiltCamera(88, 'solo', 'h3-or-standalone'),
  T8173: panTiltCamera(98, 'solo', 'h3-or-standalone'),
  T8452: camera(132, 'garage', 'standalone', blockedMedia),
  T8453: camera(133, 'garage', 'standalone', blockedMedia),
  // keesmod/eufy-mega-client#142: standalone T84A1 behind experimentalStandalone, ha-eufy-cam#66.
  T84A1: Object.freeze({
    ...camera(151, 'walllight', 'h3-or-standalone', blockedMedia),
    experimentalStandalone: true,
    standaloneEvents: true,
  }),
  T81A0: camera(10005, 'walllight', 'h3-or-standalone', h3Media),
  // ha-eufy-cam#360: the light switch for the exact T8425 under an admitted HomeBase 3.
  // ha-eufy-cam#396: and the camera switch there.
  // ha-eufy-cam#431: and talkback there.
  // ha-eufy-cam#430: and pan and tilt steps there.
  // ha-eufy-cam#431: and preset moves there, with the vendored T8425 preset envelope.
  T8425: Object.freeze({
    ...camera(47, 'floodlight', 'h3-or-standalone', h3Media),
    light: true,
    enable: routes('h3'),
    talkback: true,
    panTilt: routes('h3'),
    presets: true,
  }),
  T8426: panTiltCamera(87, 'floodlight', 'h3-or-standalone'),
  // ha-eufy-cam#129: a T8424 stays its own station when HomeBase 3 stores its video.
  // keesmod/eufy-mega-client#142: standalone T8424 behind experimentalStandalone.
  T8424: Object.freeze({
    ...camera(39, 'floodlight', 'standalone', blockedMedia),
    experimentalStandalone: true,
  }),
  T8530: camera(55, 'integrated', 'h3-or-standalone', h3Media),
  T8790: camera(90, 'integrated', 'h3-or-standalone', h3Media),
  T85V0: camera(203, 'integrated', 'h3-or-standalone', h3Media),
});

export function modelProfile(model: unknown): DeviceProfile | undefined {
  return typeof model === 'string' && Object.hasOwn(deviceProfiles, model)
    ? deviceProfiles[model]
    : undefined;
}

export function exactDeviceProfile(raw: WireDevice): DeviceProfile | undefined {
  const profile = modelProfile(raw.device_model);
  return profile &&
    (profile.type === raw.device_type || profile.reportedTypes?.includes(raw.device_type))
    ? profile
    : undefined;
}

/**
 * A received model code in the catalogue shape, at most eight characters. It may end in a
 * hyphen suffix such as T8113-Z (ha-eufy-cam#129) or up to three unhyphenated characters
 * such as T8410C (ha-eufy-cam#149). Serials and free text never match, and values are
 * never trimmed, so diagnostics stay bounded.
 */
export const receivedModel = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 8 &&
  /^T[A-Z0-9]{4}(?:[A-Z0-9]{1,3}|-[A-Z0-9]{1,2})?$/.test(value);

// The HomeBase 3 profile per camera type, for model codes the table does not list. The type
// selects the vendored adapter and every media command, the model code selects nothing there.
// Media and events only: presets, pan and tilt, talkback, the light, the camera switch and the
// standalone route stay with exact pairs. Locks and parcel boxes with a camera never qualify.
const variantProfiles: ReadonlyMap<number, DeviceProfile> = new Map(
  Object.values(deviceProfiles).flatMap(
    ({ type, reportedTypes, family, features, selfNamedPushes }): [number, DeviceProfile][] =>
      family === 'homebase' || family === 'integrated' || features.live === 'blocked'
        ? []
        : [type, ...(reportedTypes ?? [])].map((t) => [
            t,
            Object.freeze({
              ...camera(t, family, 'h3', h3Media),
              ...(selfNamedPushes && { selfNamedPushes }),
            }),
          ]),
  ),
);
/** The camera types that admit a variant, ascending. */
export const variantTypes: readonly number[] = Object.freeze(
  [...variantProfiles.keys()].sort((a, b) => a - b),
);

/**
 * The profile of a model code outside the table whose type is a known HomeBase 3 camera type,
 * such as a new regional suffix. A listed model keeps its exact types. Only for a row that names
 * a T8030 as its parent. Discovery also requires that parent to be an admitted HomeBase 3.
 */
export function variantProfile(raw: WireDevice): DeviceProfile | undefined {
  const model: unknown = raw.device_model,
    parent: unknown = raw.parent_sn;
  if (
    !receivedModel(model) ||
    stationModel(model) ||
    modelProfile(model) ||
    Object.hasOwn(accessoryProfiles, model) ||
    typeof parent !== 'string' ||
    !parent.startsWith(h3MediaOwner.model) ||
    parent === raw.device_sn
  )
    return undefined;
  return variantProfiles.get(raw.device_type);
}

/** The exact profile, else the variant profile. Command features always need the exact one. */
export const deviceProfile = (raw: WireDevice): DeviceProfile | undefined =>
  exactDeviceProfile(raw) ?? variantProfile(raw);

// Software evidence only. Dated hardware observations stay in MODEL_MATRIX.md.
export const profileEvidence: Readonly<Record<DeviceProfile['family'], string>> = Object.freeze({
  homebase: 'DISCOVERY.md',
  eufycam: 'EUFYCAM.md',
  solo: 'SOLOCAM.md',
  indoor: 'INDOOR.md',
  'battery-doorbell': 'BATTERY_DOORBELLS.md',
  'wired-doorbell': 'WIRED_DOORBELLS.md',
  floodlight: 'FLOODLIGHT.md',
  walllight: 'WALLLIGHT.md',
  garage: 'GARAGE.md',
  integrated: 'INTEGRATED_CAMERAS.md',
  lte: 'LTE.md',
});

/**
 * ha-eufy-cam#275: a HomeBase accessory. It is never a camera or a station, never
 * a connection owner and never offers media. `h3`: admitted only under an
 * admitted HomeBase 3 (T8030). `self`: admitted only as its own parent, and
 * never connected.
 */
export interface AccessoryProfile {
  readonly type: number;
  readonly category: AccessoryCategory;
  readonly topology: 'h3' | 'self';
}
const accessory = (
  type: number,
  category: AccessoryCategory,
  topology: AccessoryProfile['topology'],
): AccessoryProfile => Object.freeze({ type, category, topology });

// Exact pairs only, separate from deviceProfiles so no accessory can reach a
// camera, media or station path. Consulted only when exactDeviceProfile fails.
export const accessoryProfiles: Readonly<Record<string, AccessoryProfile>> = Object.freeze({
  // ha-eufy-cam#275: Entry Sensor T8900/type 2 on a HomeBase 3, reported on 2026-11-18.
  T8900: accessory(2, 'entry_sensor', 'h3'),
  // ha-eufy-cam#275: Keypad T8960/type 11 on a HomeBase 3, reported on 2026-11-18.
  T8960: accessory(11, 'keypad', 'h3'),
  // ha-eufy-cam#275: doorbell chime T8026/type 600, its own parent, reported on 2026-11-18.
  T8026: accessory(600, 'chime', 'self'),
});

export function exactAccessoryProfile(raw: WireDevice): AccessoryProfile | undefined {
  const model = raw.device_model;
  const profile =
    typeof model === 'string' && Object.hasOwn(accessoryProfiles, model)
      ? accessoryProfiles[model]
      : undefined;
  return profile && profile.type === raw.device_type ? profile : undefined;
}

// Software evidence for every accessory profile.
export const accessoryEvidence = 'ACCESSORIES.md';
