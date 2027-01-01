import type { MegaIdentity } from './crypto.js';

export class EufyError extends Error {
  constructor(
    readonly code: string,
    readonly remoteCode?: number,
  ) {
    super(remoteCode === undefined ? code : `${code} (${remoteCode})`);
    this.name = 'EufyError';
  }
}

export type AuthState =
  | { state: 'disconnected' | 'connected' | 'verification_required' | 'locked' }
  | { state: 'captcha_required'; captchaId: string; image: string };
export interface Credentials {
  email: string;
  password: string;
  country: string;
}
export type AuthAnswer = { verifyCode: string } | { captchaId: string; answer: string };
/** Secret material. Store privately; never include this object in diagnostics. */
export interface Session {
  version: 1;
  country: string;
  deviceId: string;
  accountHash: string;
  phase: 'authenticated' | 'verification' | 'captcha' | 'locked' | 'new';
  domain?: string;
  token?: string;
  userId?: string;
  expiresAt?: number;
  identities: Record<string, MegaIdentity>;
  events?: EventSession;
}
export interface SessionStore {
  load(): Promise<Session | undefined>;
  save(session: Session): Promise<void>;
}
/** Software admission only. Availability does not establish hardware validation. */
export interface CameraMediaCapability {
  available: boolean;
  status: 'experimental' | 'unsupported';
  reason: string | null;
}
export interface CameraCapabilities {
  /** Experimental HomeBase 2 motion and person pushes only. Absent on other routes. */
  readonly homeBase2Detections?: CameraMediaCapability;
  snapshot: CameraMediaCapability;
  live: CameraMediaCapability;
  recordings: CameraMediaCapability;
  /** Since 0.31.18. Bounded history and thumbnails, independent of playback. */
  readonly recordingPreviews?: CameraMediaCapability;
  /** Opt-in playback of eligible rows only. Never grants deletion. */
  readonly recordingPlayback?: CameraMediaCapability;
  /**
   * Since 0.30.3, ha-eufy-cam#229: moves to a saved preset. This client always
   * sets it. Available only for an admitted T8170, and since 0.31.14
   * (ha-eufy-cam#431) an admitted T8425, under a HomeBase 3.
   */
  readonly presets?: CameraMediaCapability;
  /**
   * Since 0.31.9, ha-eufy-cam#360: switches the floodlight light on or off.
   * This client always sets it. Available only for an admitted T8425 under a
   * HomeBase 3.
   */
  readonly light?: CameraMediaCapability;
  /**
   * Since 0.31.11, ha-eufy-cam#396: switches the camera itself on or off. This
   * client always sets it. Available only for an admitted T8114-Z, T8160,
   * T8214 or T8425 under a HomeBase 3, and for a T8400 or T8410 on the
   * experimental standalone route or, since 0.31.15 (ha-eufy-cam#488) and with
   * camera firmware 2.3.1.0 or later, under an admitted HomeBase 3.
   */
  readonly enable?: CameraMediaCapability;
  /**
   * Since 0.31.13, ha-eufy-cam#430: pan and tilt steps. This client always
   * sets it. Only exact profiles on their admitted HomeBase 3 or experimental
   * standalone route qualify. See docs/API.md, pan and tilt steps.
   */
  readonly panTilt?: CameraMediaCapability;
  /**
   * Since 0.31.13, ha-eufy-cam#434 and #431: talkback through the camera's
   * speaker during its own live view. This client always sets it. Available
   * only for an admitted T8170, T8160, T8213, T8214, T8425 or T8W11C under a
   * HomeBase 3.
   */
  readonly talkback?: CameraMediaCapability;
}
/**
 * A preset move the HomeBase accepted. Acceptance is not proof that the camera
 * finished moving. See docs/API.md, preset moves.
 */
export interface PresetMoveResult {
  /** Wire index 0..3, the app's preset 1..4. */
  readonly preset: number;
  /** Time from the send to the HomeBase result. */
  readonly elapsedMs: number;
}
/** Since 0.31.13, ha-eufy-cam#430: the direction of one pan or tilt step. */
export type PanTiltDirection = 'left' | 'right' | 'up' | 'down';
/**
 * Since 0.31.13, ha-eufy-cam#430: a pan or tilt step that the connection
 * owner, the HomeBase or a standalone camera, accepted. Acceptance is not
 * proof that the camera finished moving. See docs/API.md, pan and tilt steps.
 */
export interface PanTiltStepResult {
  /** The step direction that the connection owner accepted. */
  readonly direction: PanTiltDirection;
  /** Time from the send to the connection owner's result. */
  readonly elapsedMs: number;
}
/**
 * Since 0.31.13, ha-eufy-cam#434: how a talkback session ended. `stopped` is a
 * stop the session confirmed. `live_ended` means the camera's live stream
 * ended first, `connection_lost` that its session closed, and `unconfirmed`
 * that a stop got no confirmation, after which the client stopped the live
 * stream as well.
 */
export interface TalkbackStop {
  readonly confirmed: boolean;
  readonly reason: 'stopped' | 'live_ended' | 'connection_lost' | 'unconfirmed';
}
/**
 * Since 0.31.13, ha-eufy-cam#434: talkback to one camera during its own live
 * stream. See docs/API.md, talkback.
 */
export interface TalkbackSession {
  readonly id: string;
  readonly deviceId: string;
  /**
   * Sends one AAC ADTS frame to the camera: AAC LC, 16 kHz, mono, one raw data
   * block, at most 2048 bytes. Returns false, and sends nothing, once the
   * session ended or for anything that is not one such frame.
   */
  write(frame: Buffer): boolean;
  /** Stops talkback once and resolves with how the session ended. */
  stop(): Promise<TalkbackStop>;
  readonly ended: Promise<TalkbackStop>;
}
/**
 * A light switch command the HomeBase accepted. Acceptance is not proof that
 * the light is on or off. See docs/API.md, floodlight light.
 */
export interface LightSwitchResult {
  /** The requested state that the HomeBase accepted. */
  readonly on: boolean;
  /** Time from the send to the HomeBase result. */
  readonly elapsedMs: number;
}
/**
 * Since 0.31.11, ha-eufy-cam#396: a camera switch command that the connection
 * owner accepted. Acceptance is not proof that the camera is on or off. See
 * docs/API.md, camera switch.
 */
export interface EnableSwitchResult {
  /** The requested state that the connection owner accepted. */
  readonly enabled: boolean;
  /** Time from the send to the result. */
  readonly elapsedMs: number;
}
/**
 * Since 0.31.9, ha-eufy-cam#360: the P2P route of a light report. `data` is
 * the light message (P2P 1400), `camera_info` a parameter 1400 in the
 * HomeBase's device information (CMD_CAMERA_INFO) and `hub_notify` a parameter
 * 1400 in a hub notify update (P2P 1829).
 */
export type LightReportRoute = 'data' | 'camera_info' | 'hub_notify';
/**
 * Since 0.31.9: the device that a light report's HomeBase and channel name.
 * `light_camera` is a camera whose exact profile has the light switch, also
 * while the switch is unavailable, `other_camera` another camera of that
 * HomeBase and `no_camera` a channel without a camera, such as the HomeBase's
 * own channel.
 */
export type LightReportTarget = 'light_camera' | 'other_camera' | 'no_camera';
/** Since 0.31.9: the light reports of one route. */
export interface LightReportCounts {
  targets: Record<LightReportTarget, number>;
  /**
   * By the reported value. A value that reads as neither on nor off is
   * `other`. The `data` route only has on and off, because the session reads
   * its first byte as on when it is 1 and off otherwise.
   */
  values: { on: number; off: number; other: number };
  /** By channel number. At most 16 channels, then `other`. */
  channels: Record<string, number>;
}
/**
 * Since 0.31.9, ha-eufy-cam#360: numbers-only counts of the light reports
 * that the primary sessions received. Since 0.31.10 a report whose HomeBase
 * and channel name exactly one camera, a light camera, also sets that
 * camera's `Device.light` (ha-eufy-cam#388).
 */
export interface LightReportObservation {
  routes: Record<LightReportRoute, LightReportCounts>;
}
/** A validated setting value. Select values are stable option identifiers. */
export type SettingValue = boolean | number | string;
/** A supported setting with its current reading and the limits of this device. */
export type DeviceSetting = { key: string; writable: boolean } & (
  | { type: 'switch'; value: boolean | null }
  /** Device-local 24-hour HH:MM, at minute precision. */
  | { type: 'time'; value: string | null }
  | { type: 'select'; options: readonly string[]; value: string | null }
  | { type: 'number'; min: number; max: number; step: number; value: number | null }
  | { type: 'sensor'; writable: false; value: number | null }
);

export interface Device {
  /** Private LAN address only, from this session. Never includes RTSP credentials. */
  rtspEndpoint?: { host: string; port: number; path: string };
  /** Reported settings for this camera when available. Absent on discovery rows. */
  settings?: readonly DeviceSetting[];
  /**
   * HomeBase 2 only. False is read-only. True allows only the modes in
   * StationState.availableModes. Other devices keep their existing contract.
   */
  guardModeControl?: boolean;
  id: string;
  stationId: string;
  kind: 'station' | 'camera';
  model: string;
  name: string;
  firmware: string | null;
  hardware: string | null;
  /**
   * Since 0.31.18: this camera's model code is not a listed one, and it was admitted under its
   * HomeBase 3 by its known device type. Media and events only, not yet
   * confirmed on hardware. Absent on every other device.
   */
  variant?: true;
  /**
   * Since 0.31.18, ha-eufy-cam#538: the names from the Eufy app of the custom
   * guard modes 3, 4 and 5, by mode number, only on a HomeBase. The cloud
   * inventory gives them, so a new name appears with the next discovery. A
   * custom mode without a name has no entry. Absent without any name. Each
   * name has at most 64 characters and is private text of the user.
   */
  guardModeNames?: Record<number, string>;
  battery: number | null;
  /** Last reported device status, not reachability inferred from its HomeBase. */
  availability?: 'online' | 'offline' | 'disabled' | null;
  /**
   * Since 0.31.10, ha-eufy-cam#388: the floodlight or spotlight, only on a camera
   * whose exact profile has the light switch, the T8425 and T8600. The last on
   * or off that its HomeBase reported on the camera's own channel or accepted
   * as a light command, whichever came last. `null` while unknown and after a
   * light command without a result, unless a light message or hub notify
   * report came after its send and no device information reply changed the
   * value after the last of them.
   * Discovery rows always give `null`. Absent on every other device.
   */
  light?: boolean | null;
  /**
   * Since 0.31.11, ha-eufy-cam#396: whether the camera itself is switched on,
   * only on a camera whose exact profile has the camera switch. The value of
   * its enabled parameter that the connection owner last reported in its
   * device information, or the state it last accepted as a camera switch
   * command, whichever came last. Before either, the value of that parameter
   * in the cloud inventory except on the T8213, where only discovery shows
   * the cloud value and live state requires local confirmation.
   * `null` while unknown, after a camera switch
   * command without a result until the next report, and on a route without
   * the switch. Absent on every other device.
   */
  enabled?: boolean | null;
}
/**
 * Which connection fields a standalone inventory row carries. Presence only, never
 * values. A present field is not proof that it is valid or authenticates.
 */
export interface StandaloneDescriptor {
  /** The P2P device ID. */
  did: boolean;
  /** The P2P license. */
  license: boolean;
  /** The administrator user ID of the account's membership. */
  adminUser: boolean;
  /** A private IPv4 LAN address in the row. */
  lanAddress: boolean;
}
/** Discovery is software evidence. Owner IDs are stable device IDs, never credentials. */
export type DeviceRelationship =
  | { kind: 'station'; ownerId: string }
  | {
      kind: 'standalone';
      ownerId: string;
      reason: 'standalone_transport_unverified';
      descriptor: StandaloneDescriptor;
    }
  /** Admitted only with the `experimentalStandalone` option. Unverified on hardware. */
  | {
      kind: 'standalone';
      ownerId: string;
      transport: 'experimental';
      descriptor: StandaloneDescriptor;
    }
  | { kind: 'unsupported'; reason: 'invalid_device_relationship' | 'unsupported_station' };
export interface DiscoveryIssue {
  index: number;
  deviceId: string | null;
  /**
   * Unsupported-device and rejected-accessory diagnostics only (accessories since 0.31.0).
   * At most eight characters: T, four uppercase ASCII
   * letters/digits, then optionally one to three more or a hyphen and one or two more.
   */
  deviceModel?: string;
  /**
   * Unsupported-device and rejected-accessory diagnostics only (accessories since 0.31.0).
   * Integer in 0..65535, never coerced.
   */
  deviceType?: number;
  /** Bounded received context. parentId is private, like deviceId. Never log either ID. */
  context?: {
    firmware?: string;
    hardware?: string;
    parentStatus: 'none' | 'self' | 'present' | 'missing' | 'ambiguous' | 'invalid';
    parentId?: string;
    parentModel?: string;
    parentFirmware?: string;
  };
  code:
    | 'invalid_device_identity'
    | 'invalid_device_relationship'
    | 'unsupported_device'
    | 'unsupported_station'
    | 'standalone_transport_unverified';
}
export interface DiscoveryResult {
  /** Exact, unique roots, including inventory-only stations. IDs are private. */
  stationInventory?: {
    id: string;
    index: number;
    model: string;
    firmware: string | null;
    transport: 'unsupported' | 'h3-lan' | 'h2-lan';
    childIds: string[];
  }[];
  devices: Device[];
  relationships: (DeviceRelationship & { deviceId: string })[];
  issues: DiscoveryIssue[];
  /**
   * Since 0.31.0, ha-eufy-cam#275: admitted HomeBase accessories, in inventory
   * order. They are never in `devices` or `relationships`. This client always
   * sets it. Optional so that results written before 0.31.0 still type-check.
   */
  accessories?: Accessory[];
}
/**
 * Since 0.31.0, ha-eufy-cam#275. `entry_sensor`: an Entry Sensor T8900 on a
 * HomeBase 3. `keypad`: a Keypad T8960 on a HomeBase 3. `chime`: a doorbell
 * chime T8026 that is its own parent. None is a camera or a station.
 */
export type AccessoryCategory = 'entry_sensor' | 'keypad' | 'chime';
/** An admitted accessory. Read-only: no accessory accepts a command. */
export interface Accessory {
  id: string;
  /** The row's position in the inventory, as in DiscoveryIssue. */
  index: number;
  /** The HomeBase 3 of an entry sensor or keypad. `null` for a chime. */
  stationId: string | null;
  category: AccessoryCategory;
  model: string;
  /** The received device type, the exact type of the accessory profile. */
  deviceType: number;
  name: string;
  firmware: string | null;
  hardware: string | null;
}
/**
 * `p2p`: reported on the HomeBase's local session. `push`: an Eufy push
 * notification. `cloud`: the inventory value that discovery read, which is not
 * an observation. Since 0.31.4 an entry sensor battery reads `cloud` `false`
 * when its inventory row has no battery state, the vendored default.
 * `accessoryParameters(id).cloud.codes` shows whether the latest inventory row
 * had one. Without it the reading is that default or a value kept from an
 * earlier row.
 */
export type AccessorySource = 'p2p' | 'push' | 'cloud';
export interface AccessoryReading<T> {
  value: T;
  source: AccessorySource;
  /** When this client received the value. For `cloud`, when discovery read the inventory. */
  observedAt: string;
  /**
   * Observed by P2P or push since the accessory's HomeBase session last closed.
   * Always false for `cloud`. A close keeps the value and sets this to false.
   */
  live: boolean;
}
/** The readings an accessory category has. A reading is `null` until a value is known. */
export interface AccessoryReadings {
  /** Entry sensor only: the contact is open. */
  open?: AccessoryReading<boolean> | null;
  /** Entry sensor and keypad: the battery is low. */
  batteryLow?: AccessoryReading<boolean> | null;
  /** Keypad only: the battery is charging. */
  charging?: AccessoryReading<boolean> | null;
}
/** Synchronous state, no I/O. A chime has no readings. */
export interface AccessoryState {
  id: string;
  stationId: string | null;
  category: AccessoryCategory;
  readings: AccessoryReadings;
}
/**
 * Since 0.31.0, ha-eufy-cam#275: numbers-only counts of how accessory state
 * arrived, since the device transport was created. No serial, channel, name,
 * value or time. The keys are a contract with ha-eufy-cam, which forwards them
 * unchanged. See docs/ACCESSORIES.md, delivery observation.
 */
export interface AccessoryObservation {
  /** Known, valid parameters for an admitted accessory in hub notify updates (P2P 1829). */
  hub_notify: number;
  /** Valid legacy sensor status notifications (P2P 1550) for an admitted entry sensor. */
  sensor_status: number;
  /** Door sensor pushes that set or confirmed an entry sensor reading. */
  push_door_sensor: number;
  /** Known, valid keypad and entry sensor parameters from the HomeBase's device information (CMD_CAMERA_INFO). */
  camera_info: number;
  /** Readings that discovery seeded from inventory values, labelled `cloud`. */
  cloud_seeded: number;
  /**
   * Pushes with an event time older than the current reading and another value,
   * which are dropped, plus applied pushes without an event time whose value
   * differed from a P2P reading.
   */
  conflicts: number;
  /** Reports whose channel is no single admitted accessory of that HomeBase. Dropped. */
  unknown_channel: number;
}
/**
 * Since 0.31.3, ha-eufy-cam#286: the route an accessory parameter arrived on.
 * `cloud` is the inventory row that discovery read, `camera_info` the
 * HomeBase's device information (CMD_CAMERA_INFO) with its encoded entries and,
 * for a keypad, the session's other parameter reports, and `hub_notify` a hub
 * notify update (P2P 1829).
 */
export type AccessoryParameterRoute = 'cloud' | 'camera_info' | 'hub_notify';
/** Since 0.31.3, ha-eufy-cam#286: what one route carried for a keypad or an entry sensor. */
export interface AccessoryParameterReport {
  /** Each parameter type once, ascending. At most 64 besides the battery keys. */
  types: number[];
  /**
   * The newest raw value of each battery key the route carried, keyed by type:
   * for a keypad 1101 battery level, 1653 battery state, 1654 battery
   * temperature state and 1655 charger state, for an entry sensor 1101 and 1552
   * battery state. A value that is not an integer of at most six digits is
   * `other`. No other parameter value is kept.
   */
  codes: Record<string, string>;
}
/**
 * Since 0.31.3, ha-eufy-cam#286 and #306: which parameters an admitted keypad
 * or entry sensor reported, by route, since its HomeBase was loaded. Evidence
 * for the battery and charging decodes, which are not all confirmed on
 * hardware. The inventory route reflects the latest discovery.
 */
export type AccessoryParameters = Record<AccessoryParameterRoute, AccessoryParameterReport>;
export interface Diagnostic {
  operation: string;
  host: string;
  path: string;
  elapsedMs: number;
  status?: number;
  code?: number;
}
/** A range of local UDP ports, both ends included. See ClientOptions.localP2pPorts. */
export interface LocalP2pPorts {
  first: number;
  last: number;
}
export interface ClientOptions {
  credentials: Credentials;
  sessionStore: SessionStore;
  requestTimeoutMs?: number;
  minRequestIntervalMs?: number;
  /**
   * Concurrent live streams per station, 1 to 4, default 1. Above 1, every
   * further concurrent live camera on a station uses its own P2P session.
   */
  maxLiveStreamsPerStation?: number;
  /**
   * Ceiling for the per-start live bound in milliseconds, 120000 to 3600000,
   * default 120000. A start may request up to this value with `maxDurationMs`.
   */
  liveUpperBoundMs?: number;
  /**
   * Opt-in, default false. Standalone cameras whose exact profile allows it
   * become their own P2P owner on the local LAN-derived route, with experimental
   * snapshot and live. Since 0.30.1 their recordings report unavailable with
   * `standalone_recordings_unverified`, see ha-eufy-cam#175. Since 0.30.1 a
   * standalone owner also accepts one read-only recording probe per call, see
   * EufyMegaClient.probeStandaloneRecordings. Unverified on hardware. See
   * docs/API.md.
   */
  experimentalStandalone?: boolean;
  /** Opt-in, default false. On the EU Mega service, allow a selected HomeBase 2
   * recording to use the app's separate security service for its playback key. */
  homeBase2Playback?: boolean;
  homeBase2Deletion?: boolean;
  /**
   * Optional local UDP ports for the P2P sessions, whole ports from 1024 to
   * 65535 with at least two in the range, for a HomeBase or camera behind a
   * stateful firewall or NAT (ha-eufy-cam#323). Each session binds the next
   * port of the range that no other session of this client holds, so a new
   * connection also uses a new port. Unset, the system picks a free port for
   * every session. See docs/API.md, local P2P ports.
   */
  localP2pPorts?: LocalP2pPorts;
  diagnostics?: (event: Diagnostic) => void;
  /** Injectable for deterministic protocol tests. */
  fetch?: typeof fetch;
}

/** Private wire data. These values are not returned by the public client API. */
export interface WireDevice extends Record<string, unknown> {
  device_sn: string;
  parent_sn: string;
  device_model: string;
  device_name: string;
  device_type: number;
  device_channel: number;
  category: string;
  p2p_did: string;
  p2p_license: string;
  member: { admin_user_id: string; [key: string]: unknown };
  params: { param_type: number; param_value: string; update_time?: number }[] | null;
}

export interface StationState {
  /** Reported settings for this HomeBase when available. Absent on discovery rows. */
  settings?: readonly DeviceSetting[];
  id: string;
  connected: boolean;
  guardMode: number | null;
  currentMode: number | null;
  alarm: boolean;
  alarmDelay: number;
  armDelay: number;
  /** `none`: an experimental standalone camera that offered no key, its commands are not encrypted. */
  commandEncryption: 'lan-derived' | 'cipher' | 'none' | null;
  /**
   * Since 0.31.0, ha-eufy-cam#275: the guard modes `setGuardMode` accepts for
   * this owner, ascending. Mode 6 (Off) only with an admitted keypad on this
   * HomeBase. Empty for a read-only station or an experimental standalone
   * owner. This client always sets it.
   */
  availableModes?: number[];
}
export interface Snapshot {
  deviceId: string;
  data: Buffer;
  mime: 'image/jpeg';
  receivedAt: string;
}
export interface MediaMetadata {
  videoCodec: 'h264' | 'h265' | 'unknown';
  audioCodec: 'aac' | 'aac-lc' | 'aac-eld' | 'none' | 'unknown';
  fps: number;
  width: number;
  height: number;
}
export interface StreamStop {
  confirmed: boolean;
  reason: 'device' | 'connection_lost' | 'timeout' | 'shutdown';
}
export interface LiveStream {
  id: string;
  deviceId: string;
  /** Current observed codecs. Audio may become known after bounded video startup. */
  metadata: MediaMetadata;
  video: import('node:stream').Readable;
  audio: import('node:stream').Readable;
  ended: Promise<StreamStop>;
  stop(): Promise<StreamStop>;
}
export interface LiveStartOptions {
  signal?: AbortSignal;
  /**
   * Upper bound for this stream in milliseconds, 1000 up to the client's
   * `liveUpperBoundMs`, default 120000. The library sends STOP at the bound.
   */
  maxDurationMs?: number;
  /**
   * Called synchronously once per stage of this start, from the call until the
   * start resolves, fails or is cancelled, so a consumer can record how far a
   * start without media got. Errors it throws are ignored. It cannot change,
   * end or retry the start. See docs/API.md, live start stages.
   */
  onProgress?: (progress: LiveStartProgress) => void;
  /**
   * Called synchronously with the camera timing of each video and audio frame
   * of this stream. The frames already pushed when the stream starts come
   * first, then each new frame right before its bytes are pushed. The first
   * calls can run before `startLive` resolves, so the callback cannot use the
   * returned stream. It runs in the P2P receive path, so slow work in it
   * delays that frame and every later P2P message. Errors it throws are
   * ignored and cannot change or end the stream. See docs/API.md, live frame
   * timing.
   */
  onFrameTiming?: (timing: LiveFrameTiming) => void;
}
/** One frame of a live stream on the camera's clock. No identifiers. */
export interface LiveFrameTiming {
  kind: 'video' | 'audio';
  /** Position of the frame's first byte in `video` or `audio`, counted from 0. */
  offset: number;
  /** The frame's length in bytes. */
  bytes: number;
  /** The camera's clock in milliseconds, from the frame's header. */
  timestampMs: number;
  /** The header marks a video key frame. Always false for audio. */
  keyFrame: boolean;
}
/** One audio frame of a recording download on the camera's clock. No identifiers. */
export interface RecordingFrameTiming {
  kind: 'audio';
  /** Position of the frame's first byte in the download's `audio`, counted from 0. */
  offset: number;
  /** The frame's length in bytes. */
  bytes: number;
  /** The camera's clock in milliseconds, from the frame's header. */
  timestampMs: number;
}
/** One video frame of a recording download on the camera's clock. No identifiers. */
export interface RecordingVideoFrameTiming {
  kind: 'video';
  /** Position of the frame's first byte in the download's `video`, counted from 0. */
  offset: number;
  /** The frame's initial chunk length in bytes. */
  bytes: number;
  /** The camera's clock in milliseconds, from the frame's header. */
  timestampMs: number;
  /** The header marks a video key frame. */
  keyFrame: boolean;
}
/**
 * `session_ready`: the P2P session that carries the stream is connected, and
 * encrypted unless an experimental standalone camera went on without a command
 * key. `start_issued`: START was handed to that session.
 * `start_result`: the station answered START, with `returnCode`.
 * `no_data_end`: the P2P library ended the stream because no media followed.
 * `metadata`: the stream's metadata arrived and the start resolves.
 */
export type LiveStartStage =
  'session_ready' | 'start_issued' | 'start_result' | 'no_data_end' | 'metadata';
/** One stage of a live start. No identifiers, and every value is bounded. */
export interface LiveStartProgress {
  stage: LiveStartStage;
  /** Milliseconds since the `startLive` call, 0 to 3600000. */
  elapsedMs: number;
  /** Only with `start_result`: the station's numeric return code, 0 for success. */
  returnCode?: number;
}
/**
 * `lookup`: the station connection started and its local lookup is about to begin.
 * `station_found`: the station answered the lookup with its own DID.
 * `session_open`: the station answered the session handshake.
 * `encryption_ready`: the command key is in place, or an experimental standalone
 * camera went on without one, and the connection resolves.
 */
export type StationConnectionStage =
  'lookup' | 'station_found' | 'session_open' | 'encryption_ready';
/** One stage of a station connection. No identifiers or addresses. */
export interface StationConnectionProgress {
  stage: StationConnectionStage;
  /** Milliseconds since this connection attempt started, 0 to 3600000. */
  elapsedMs: number;
  /**
   * Only with `lookup`: whether the station's session was created with a private
   * LAN address from the inventory.
   */
  inventoryAddress?: boolean;
}
/**
 * What the local lookup of one connection attempt saw. No DID, address, port,
 * serial or interface name. Counts saturate at 999 unless stated.
 * See docs/API.md, station lookup observation.
 */
export interface StationLookupObservation {
  /** Lookup rounds sent, 0 to 99. A round with no target is not counted. */
  rounds: number;
  /** Directed broadcast targets of the latest round, 0 to 16. */
  broadcastTargets: number;
  /** Whether the session socket accepted broadcasts. False when the attempt ran no lookup. */
  broadcastEnabled: boolean;
  /** Lookup sends that failed. */
  sendErrors: number;
  /** Datagrams received on the session socket while the lookup ran. */
  datagrams: number;
  /** Of those, datagrams that are not lookup replies. */
  otherHeaders: number;
  /** Lookup replies carrying the station's own DID. */
  ownReplies: number;
  /** Only with an own reply: the latest round sent when the first one arrived, 0 to 99. */
  ownRound?: number;
  /** Replies carrying the DID of another device or station in this inventory. */
  accountReplies: number;
  /** Replies carrying a DID that is not in this inventory. */
  foreignReplies: number;
  /** Replies that are not own but match the own DID after normalisation. */
  nearReplies: number;
  /** Class of the first reply from the inventory address, `none` without one. */
  inventoryReply: 'none' | 'own' | 'account' | 'foreign' | 'near';
  /**
   * Only with an inventory address: whether it lies in the IPv4 subnet of one of
   * the host's external interfaces. Absent when the interfaces cannot be read.
   */
  inventoryAddressOnSubnet?: boolean;
  /** Only with an inventory address: whether another inventory row has the same LAN address. */
  inventoryAddressShared?: boolean;
}
/**
 * What the session of one connection attempt saw between `session_open` and its
 * command key. No identifier, address, port or payload. Counts saturate at 999.
 * See docs/API.md, station key setup observation. Since 0.30.2.
 */
export interface StationKeySetupObservation {
  /** Command key requests sent, the first send and every resend. Counted for camera and HomeBase sessions. */
  requestSends: number;
  /** Whether the station acknowledged a key request. */
  requestAcknowledged: boolean;
  /** Whether an acknowledged key request waited 5 seconds without an answer. */
  resultWaitExpired: boolean;
  /** Key answers the session received. */
  answers: number;
  /** DATA datagrams the session received. */
  dataDatagrams: number;
  /** Complete messages the session received that are not a key answer. */
  otherMessages: number;
  /** PING and PONG datagrams the session received. */
  heartbeats: number;
  /** Whether the station ended the session. */
  ended: boolean;
  /**
   * Command results on the DATA channel matched to the key request. They carry no
   * key and end the answer wait. After return code 503 the session resends the
   * request instead of waiting for an answer.
   */
  results: number;
  /** Return code of the latest unencrypted result, absent when none arrived. */
  resultCode?: number;
  /** Whether a result arrived encrypted, so its return code was not readable. */
  resultEncrypted: boolean;
  /** Messages of `otherMessages` on the CONTROL channel. The rest came on the DATA channel. */
  controlMessages: number;
  /** The first three distinct command IDs among `otherMessages`, in arrival order. */
  otherCommands: number[];
  /** VIDEO and BINARY datagrams, which the session does not parse before a stream starts. A repeated one also counts in `repeatedDatagrams`. */
  mediaDatagrams: number;
  /** DATA datagrams the session had already processed, resent by the station. */
  repeatedDatagrams: number;
  /** Messages of `otherMessages` that arrived signed, which means encrypted. */
  signedMessages: number;
  /**
   * Whether the session went on without a command key after a successful key
   * request result without a key answer, so its commands are not encrypted.
   * Only an experimental standalone camera allows that.
   */
  keyWithoutAnswer: boolean;
}
export interface StationConnectOptions {
  signal?: AbortSignal;
  /**
   * Called synchronously once per stage of this connection attempt, until it
   * resolves, fails or is cancelled, so a consumer can record how far a failed
   * connection got. Errors it throws are ignored. See docs/API.md, station
   * connection stages.
   */
  onProgress?: (progress: StationConnectionProgress) => void;
  /**
   * Called synchronously at most once per attempt that reached `lookup`, when it
   * resolves, fails or is cancelled. Errors it throws are ignored. It cannot
   * change the connection. See docs/API.md, station lookup observation.
   */
  onLookup?: (observation: StationLookupObservation) => void;
  /**
   * Called synchronously at most once per attempt that reached `session_open`,
   * when it resolves, fails or is cancelled. Errors it throws are ignored. It
   * cannot change the connection. See docs/API.md, station key setup observation.
   * Since 0.30.2.
   */
  onKeySetup?: (observation: StationKeySetupObservation) => void;
}
/**
 * Bounded station history filtered to the requested cameras.
 */
export interface RecordingPreviewPage {
  recordings: Recording[];
  /** Station rows before filtering. */
  returned: number;
  complete: false;
  paging: {
    rows: number[];
    advances: number;
    end: 'end_reached' | 'changed' | 'limit' | 'timeout' | 'rejected';
  };
  /** Always true until station coverage is established. */
  truncated: true;
}
export interface RecordingDeletionResult {
  outcome: 'confirmed' | 'rejected' | 'unknown';
  reason: 'confirmed' | 'expired' | 'busy' | 'disconnected' | 'changed' | 'station' | 'uncertain';
  sends: number;
  resultCode: number | null;
}
export interface Recording {
  /** HomeBase 3 marks this recording as started by an automation. Since 0.31.21. */
  linked?: true;
  /** Next recording ID in this list only, when requested and reciprocally linked on HomeBase 3. */
  trackNextId?: string;
  id: string;
  /** For an eligible preview, a separate short-lived ID for downloadRecording only. */
  playbackId?: string;
  deletionId?: string;
  deviceId: string;
  stationId: string;
  start: string;
  end: string;
  bytes: number;
  thumbnail: boolean;
  /**
   * Whether the HomeBase recorded this clip for a doorbell press: its row marks a
   * ring, a missed ring or an answered ring. Since 0.31.11.
   */
  ring: boolean;
}
/**
 * `probe` is the standalone recording probe, see EufyMegaClient.probeStandaloneRecordings.
 * `delete` is EufyMegaClient.deleteRecordings, since 0.31.17.
 */
export type RecordingOperation =
  'list' | 'calendar' | 'thumbnail' | 'download' | 'probe' | 'delete';
/**
 * `admission`: input, reference and busy checks before any connection.
 * `connect`: the owner's connection was requested. `query`: the request was
 * issued on the owner's session and awaits its answer. `validate`: an answer
 * arrived and is checked. `transfer`: a download was started on the session.
 */
export type RecordingOperationStage = 'admission' | 'connect' | 'query' | 'validate' | 'transfer';
/** One database query of a recording operation. No identifiers, every number an integer. */
export interface RecordingQueryPage {
  /**
   * The inner database command of the page: 10006 for a list, and since 0.31.10
   * also 10011 for a list page of the HomeBase 3 history fallback, 10008 for a
   * calendar and 10017 for a preview list or probe. Since 0.31.17 also 10001 for a delete
   * command. Since 0.31.10.
   */
  command: number;
  /**
   * Rows requested: 100, 500, 2000 or 10000 for a 10006 list page, 50 for a 10011
   * list page, 0 for a calendar, 20 for a preview list or probe. For a delete command the
   * records it carried, 1 to 20.
   */
  limit: number;
  /** Milliseconds from sending this page until its answer, or until the operation ended without one, 0 to 3600000. */
  elapsedMs: number;
  /** Whether an answer event for this page arrived. */
  answered: boolean;
  /**
   * Return code of the command result for this query command, clamped to
   * -999999..999999. Results of commands that were still pending when the
   * operation began are not counted. `null` without one.
   */
  ackCode: number | null;
  /** The answer's database result code (mIntRet), clamped to -999999..999999. `null` without one. */
  resultCode: number | null;
  /**
   * Rows in the answer, 0 to 10000. For a delete command the failed records its
   * answer named. `null` without an answer, or for a delete answer whose failed
   * records cannot be read.
   */
  rows: number | null;
}
/**
 * The selected preview rows without a `playbackId`, each counted once by the
 * first check it, or another row of the same file, fails. All zero when every
 * row is playable.
 */
export interface RecordingPreviewOnly {
  /**
   * An invalid path, conflicting references, an oversized page, or a file
   * time mismatch on a list with incomplete paging or inconsistent dates.
   */
  path: number;
  /** The row names another account than the station owner. */
  account: number;
  /** Non-local storage or a cloud copy on an unreliable list. */
  storage: number;
  /** The recording is locked. */
  locked: number;
  /** The current station key is missing or its ID does not match. */
  key: number;
}
/**
 * Counts over the rows of the latest answered page of a list or probe, each 0 to 10000.
 * `own`, `otherDevice` and `stationMismatch` divide the rows. `invalidTime`,
 * `otherDay` and `cipherId` count across them.
 */
export interface RecordingRowClasses {
  /** A camera of this owner, with the owner's station ID and a valid storage path. */
  own: number;
  /** A device that is not a known camera of this owner. */
  otherDevice: number;
  /** A camera of this owner with another station ID or an invalid storage path. */
  stationMismatch: number;
  /** A start or end time that is not a valid date. */
  invalidTime: number;
  /** A valid start time on another day than the requested one. */
  otherDay: number;
  /** A row with a cipher ID field of any value, `null` and 0 included. */
  cipherId: number;
}
/**
 * What a download saw of its transfer, from the start of its `transfer` stage,
 * which sends the download command, until its media started or the operation
 * ended. Every time counts from that start and is 0 to 3600000 ms. Since 0.31.12.
 */
export interface RecordingTransferObservation {
  /**
   * The recording's storage type as its owner listed it, 0 to 99. The vendored
   * names are 1 eMMC, 2 hard drive and 3 SD card. `null` without one.
   */
  storageType: number | null;
  /**
   * Return code of the command result for the download command, clamped to
   * -999999..999999. `null` when none arrived before the operation ended.
   */
  resultCode: number | null;
  /** Milliseconds until that command result. `null` without one. */
  resultMs: number | null;
  /** Milliseconds until the owner announced the file, as a HomeBase 3 does. `null` without one. */
  announcedMs: number | null;
  /** The file size in that announcement, 0 to 4294967295 bytes. `null` without one. */
  announcedBytes: number | null;
  /** Milliseconds until the media started. `null` when it did not start. */
  startedMs: number | null;
  /**
   * Milliseconds until the operation ended, at its media start, failure or
   * cancellation. Unlike `elapsedMs` it leaves out the connect stage.
   */
  endedMs: number;
  /**
   * What reached the owner's session during the transfer, since 0.31.12-beta.3.
   * Each count is 0 to 99999, and every field is `null` when the session reported
   * no counts. BINARY datagrams that arrived, repeats and out-of-order ones
   * included.
   */
  binaryDatagrams: number | null;
  /** VIDEO datagrams that arrived. A transfer sends its media as BINARY. */
  videoDatagrams: number | null;
  /** BINARY datagrams dropped because their sequence number counted as already processed. */
  staleDatagrams: number | null;
  /** The largest number of BINARY datagrams that waited for an earlier sequence number. */
  queuedDatagrams: number | null;
  /** BINARY datagrams in sequence order that arrived while the session did not count the transfer as streaming. */
  idleDatagrams: number | null;
  /** BINARY data that did not start with a message header, which the parser discarded. */
  unframedDatagrams: number | null;
  /**
   * BINARY message headers the parser read. Each above `binaryMessages` is a
   * message that had not completed when the counts ended.
   */
  messageHeaders: number | null;
  /** Complete BINARY messages that reached media handling. */
  binaryMessages: number | null;
  /** BINARY video frames among those. */
  videoFrames: number | null;
  /** The command of the first BINARY message that media handling does not handle, 0 to 65535. */
  otherCommand: number | null;
  /**
   * Why the session discarded the BINARY stream: `key_undecryptable` when a
   * frame's AES key could not be decrypted, `key_missing` without an RSA key.
   */
  discarded: 'key_undecryptable' | 'key_missing' | null;
  /** The sign code of the first BINARY video frame, 0 to 255. */
  signCode: number | null;
  /**
   * Since 0.31.12-beta.4. Whether the owner finished the transfer while the
   * session still waited for audio, so the session started it with its video
   * then. `null` without counts.
   */
  finishedBeforeStart: boolean | null;
  /**
   * Since 0.31.12-beta.4. Whether the announcement moved the transfer to another
   * channel than the camera's. The download follows such a move. `null` without
   * an announcement.
   */
  channelMoved: boolean | null;
}
/**
 * What one recording operation saw, reported once when it resolves, fails or is
 * cancelled. No serial, DID, path, name or address, and every number is a
 * bounded integer. See docs/API.md, recording operation observation.
 */
export interface RecordingObservation {
  operation: RecordingOperation;
  /** `standalone` for an experimental standalone owner, else `station`. */
  owner: 'standalone' | 'station';
  /** Whether the owner's session was connected when the operation started. */
  sessionOpen: boolean;
  /** The last stage reached. */
  stage: RecordingOperationStage;
  /** The `EufyError` code on failure, `unexpected_error` for any other error, `null` on success. */
  code: string | null;
  /** The error's numeric `remoteCode`, clamped to -999999..999999, else `null`. */
  remoteCode: number | null;
  /** Milliseconds since the operation started, 0 to 3600000. */
  elapsedMs: number;
  /**
   * A list: one entry per page sent, at most 4. When more were sent, the first two
   * and the last two. A calendar: one entry with limit 0. A probe: one entry with
   * limit 20. A delete: one entry per page of the days it read again, then one
   * per delete command, with the same bound as a list. Otherwise empty.
   */
  pages: RecordingQueryPage[];
  /**
   * 10011 history pages a list, or since 0.31.17 the day read of a delete, sent
   * after its 10006 answer of a HomeBase 3 stayed capped, 0 to 200. 0 when that
   * fallback did not run and for every other operation. Since 0.31.10.
   */
  historyPages: number;
  /**
   * Database replies the owner's session could not dispatch during this operation,
   * 0 to 99. A probe does not count those with inner command 10013, the
   * latest-info query the vendored Station sends at every connect.
   */
  unhandledReplies: number;
  /** Why the latest of those was not dispatched, `null` without one. */
  unhandledReason: 'unknown_cmd' | 'parse_error' | null;
  /** The numeric mIntRet of the latest of those, clamped to -999999..999999, else `null`. */
  unhandledResultCode: number | null;
  /**
   * A list, probe or, since 0.31.17, the day read of a delete, once an answer
   * with a row array arrived. Otherwise `null`.
   */
  rowClasses: RecordingRowClasses | null;
  /** Only on a HomeBase 2 preview list with playback enabled. Since 0.31.18. */
  previewOnly?: RecordingPreviewOnly;
  /** A download that reached the `transfer` stage, otherwise `null`. Since 0.31.12. */
  transfer: RecordingTransferObservation | null;
}
export interface RecordingOperationOptions {
  /** Ask listRecordings for HomeBase 3 tracking links. Other operations ignore this option. */
  tracking?: boolean;
  /** Limit HomeBase 2 summaries to one station page. */
  previewFirstPageOnly?: boolean;
  /** Optional earlier performance.now() deadline for HomeBase 2 continuation reads. */
  previewDeadline?: number;
  signal?: AbortSignal;
  /**
   * Called synchronously exactly once, before the operation's promise settles,
   * on success and on failure, once the call reaches the client's device
   * transport. A call that fails before that, such as with
   * `authentication_required` or `client_closed`, reports nothing. Errors it
   * throws are ignored, and it cannot change the operation. See docs/API.md,
   * recording operation observation.
   */
  onObservation?: (observation: RecordingObservation) => void;
  /** Forwarded to the owner's connection when the operation has to connect. See StationConnectOptions. */
  onProgress?: (progress: StationConnectionProgress) => void;
  /** Forwarded to the owner's connection when the operation has to connect. See StationConnectOptions. */
  onLookup?: (observation: StationLookupObservation) => void;
}
export interface RecordingDownloadOptions extends RecordingOperationOptions {
  /**
   * Called synchronously with the camera timing of each audio frame of the
   * download, so a consumer can split a raw stream such as AAC-ELD, which has
   * no framing of its own. The frames pushed before the transfer starts come
   * first, then each new frame right before its bytes are pushed. These calls
   * can run before `downloadRecording` resolves. Video frames of a download use
   * `onVideoFrameTiming`. It runs in the P2P receive path, so slow work in it
   * delays that frame and every later P2P message. Errors it throws are
   * ignored and cannot change the transfer. No call follows the settlement of
   * `completed`. See docs/API.md, recording download frame timing.
   */
  onFrameTiming?: (timing: RecordingFrameTiming) => void;
  /**
   * Called synchronously with the camera timing of each video frame of the
   * download (each video message starting with an Annex B start code), so a
   * consumer can align audio and video timestamps and derive the actual video
   * cadence when muxing. Follows the same synchronous, error-isolated and
   * settlement rules as `onFrameTiming`.
   */
  onVideoFrameTiming?: (timing: RecordingVideoFrameTiming) => void;
}
export type DownloadResult =
  | { complete: true; bytes: number }
  | {
      complete: false;
      bytes: number;
      reason: 'cancelled' | 'connection_lost' | 'timeout' | 'rejected' | 'too_large';
      stopConfirmed: boolean;
    };
export interface RecordingDownload {
  id: string;
  deviceId: string;
  metadata: MediaMetadata;
  video: import('node:stream').Readable;
  audio: import('node:stream').Readable;
  completed: Promise<DownloadResult>;
  cancel(): Promise<DownloadResult>;
}
export interface EventStatus {
  connected: boolean;
  received: number;
  duplicates: number;
  lastReceivedAt: string | null;
}
/**
 * Why a push that names an experimental standalone owner was refused, ha-eufy-cam#185.
 * Each refused push counts once, under the first rule it failed, in this order.
 */
export type StandalonePushRefusal =
  /** The exact profile has no standalone events, such as every T8400, T8410, T8410C, T8419, T8W11C and T8424 push. */
  | 'events_not_enabled'
  /** The camera is not initialised, or it or its session failed. */
  | 'owner_unavailable'
  /** `device_sn` or `station_sn` is not this camera, an empty value included. */
  | 'serial_mismatch'
  /**
   * The push type is not the camera's inventory device type. On a local push
   * the type is its `msg_type`.
   */
  | 'type_mismatch'
  /** `event_type` is not the number 3101 or 3102, or the camera lacks that detection. */
  | 'unsupported_event';
/**
 * `cloud`: the Eufy push service. `local`: a camera push notification over an
 * already open session.
 */
export type StandalonePushSource = 'cloud' | 'local';
/**
 * Numbers-only observation of the pushes that name an experimental standalone
 * owner, summed over all of them. It carries no serial, DID, address, name, URL,
 * path, timestamp or image. `arrived` equals `admitted` plus every refusal, the
 * sum of `sources`, the sum of `eventCodes` and the sum of `pushTypes`.
 */
export interface StandalonePushObservation {
  /** Push deliveries naming an experimental standalone owner as `device_sn` or `station_sn`. */
  arrived: number;
  /** Of those, passed to detection handling as motion (3101) or person (3102). */
  admitted: number;
  /** Each refused delivery once, under the first rule it failed. All five keys are always present. */
  refused: Record<StandalonePushRefusal, number>;
  /** Deliveries by source. */
  sources: Record<StandalonePushSource, number>;
  /**
   * Arrivals by `event_type`. Key: decimal 0..99999, `'none'` when absent, `'other'`
   * for a non-integer or out-of-range value or once 16 numeric keys exist.
   */
  eventCodes: Record<string, number>;
  /**
   * Arrivals by the push `type` field: the device type on cloud pushes, the
   * `msg_type` on local pushes. Same key rules as `eventCodes`.
   */
  pushTypes: Record<string, number>;
}

/**
 * Since 0.31.3, ha-eufy-cam#283: why a push produced no detection event. Pushes
 * for accessories and experimental standalone owners are left out, because
 * their own paths report them.
 */
export type UnroutedPushReason =
  /** Neither `device_sn` nor `station_sn` is set. */
  | 'no_serial'
  /** `device_sn` names no admitted camera, and the push is not a station push. */
  | 'unknown_device'
  /** `device_sn` is an admitted camera that is not initialised, or it or its owner failed. */
  | 'camera_unavailable'
  /** `device_sn` is an admitted camera, and `station_sn` is not its owner. */
  | 'owner_mismatch'
  /** The camera and owner match, and the camera has no such detection. */
  | 'unsupported_event'
  /** A station push without a camera that carries a camera detection code. */
  | 'station_detection';
/**
 * How `station_sn` relates to the push. `owner`: the owner of the camera that
 * `device_sn` names. `device`: the same value as `device_sn`. `station`: another
 * admitted station. `unknown`: any other value. `missing`: empty or absent.
 */
export type UnroutedPushStation = 'owner' | 'device' | 'station' | 'unknown' | 'missing';
/**
 * Since 0.31.3, ha-eufy-cam#283: a numbers-only record of one push that produced
 * no detection event. It carries no serial, DID, address, name, URL, path,
 * timestamp or image. The integers are null when absent, not an integer or
 * outside -1..99999.
 */
export interface UnroutedPush {
  reason: UnroutedPushReason;
  source: StandalonePushSource;
  /** The model code of the admitted camera that `device_sn` names, else null. */
  model: string | null;
  station: UnroutedPushStation;
  /** The push `type`: the device type on cloud pushes, the `msg_type` on local pushes. */
  pushType: number | null;
  /** Allowlisted normalized field names only, for a HomeBase 2 camera. */
  fields?: string[];
  /** First failed HomeBase 2 check. Never a payload value. */
  rejection?:
    | 'missing_camera'
    | 'unsupported_source'
    | 'not_admitted'
    | 'owner_mismatch'
    | 'invalid_type'
    | 'channel_mismatch'
    | 'unsupported_code'
    | 'conflicting_event'
    | 'invalid_time'
    | 'missing_identity'
    | 'empty_fetch_id'
    | 'invalid_fetch_id'
    | 'person_without_fetch_id';
  eventCode: number | null;
  msgType: number | null;
}

/**
 * Since 0.31.3, ha-eufy-cam#293: what asked the HomeBase for its latest event
 * rows. `push`: the refresh 2 seconds after an accepted push. `request`:
 * `snapshot()` without a stored picture. `connect`: the query the protocol layer
 * sends itself when a session opens, and any reply without a waiting query.
 */
export type SnapshotQueryTrigger = 'push' | 'request' | 'connect';
/** Since 0.31.3, ha-eufy-cam#293: how one latest-info reply treated one camera. */
export type SnapshotRowOutcome =
  /** The reply carried no row for the camera. */
  | 'no_row'
  /** A HomeBase path other than the one shown. Its picture is requested. */
  | 'homebase_path'
  /** The HomeBase path of the picture already shown. Nothing is requested. */
  | 'unchanged_path'
  /** No HomeBase path, only a cloud path, which the client does not fetch. */
  | 'cloud_path_only'
  /** Neither a HomeBase nor a cloud path. */
  | 'no_path'
  /** The row has no HomeBase path field. The protocol layer then keeps no cloud path either. */
  | 'path_absent'
  /** A HomeBase path that is not a string or longer than 2048 characters. */
  | 'invalid_path';
/**
 * Since 0.31.3, ha-eufy-cam#293: how a row's `event_count` compares with the
 * previous row of the same camera. `first`: no earlier row. `unavailable`: not a
 * non-negative integer.
 */
export type SnapshotEventCount = 'first' | 'increased' | 'unchanged' | 'decreased' | 'unavailable';
/** Since 0.31.3, ha-eufy-cam#293: how one requested picture download ended. */
export type SnapshotDownloadOutcome =
  /** A JPEG of at most 5 MB for the camera's current path. It became the snapshot. */
  | 'kept'
  /** The reply was not a JPEG. */
  | 'not_jpeg'
  /** The reply was larger than 5 MB. */
  | 'too_large'
  /** A newer path was requested for the camera before this reply arrived. */
  | 'superseded'
  /** No reply for the path within 15 seconds. */
  | 'no_reply';
/** Since 0.31.3, ha-eufy-cam#293: the counts of one camera model. */
export interface SnapshotRefreshCounts {
  /** Latest-info rows by trigger and outcome. Every key is always present. */
  rows: Record<SnapshotQueryTrigger, Record<SnapshotRowOutcome, number>>;
  /** Rows other than `no_row`, by trigger and `event_count` change. Every key is always present. */
  eventCounts: Record<SnapshotQueryTrigger, Record<SnapshotEventCount, number>>;
  /** Requested picture downloads by outcome. Every key is always present. */
  downloads: Record<SnapshotDownloadOutcome, number>;
}
/**
 * Since 0.31.3, ha-eufy-cam#293: numbers-only counts of how the client refreshes
 * stored snapshots from a HomeBase's latest event rows. Only admitted cameras
 * with snapshot media are counted. It carries no serial, DID, address, name,
 * path, timestamp or image.
 */
export interface SnapshotRefreshObservation {
  /** Replies with result 0, by the query that asked for them. */
  replies: Record<SnapshotQueryTrigger, number>;
  /** Replies with another result. Their rows are not read. */
  failedReplies: number;
  /**
   * Counts by the camera's inventory model, such as `T8404`. At most 16 models,
   * then `other`. An absent model is `unknown`.
   */
  models: Record<string, SnapshotRefreshCounts>;
}

/** Private opaque FCM registration. This is secret session material. */
export interface EventSession {
  version: 1;
  registration: string;
  persistentIds: string[];
  seen: Record<string, number>;
}
export interface DetectionEvent {
  id: string;
  deviceId: string;
  type: string;
  receivedAt: string;
  occurredAt: string | null;
  source: 'device' | 'push';
  personName: string | null;
  recognition: 'known' | 'unknown' | 'unidentified' | 'not_applicable';
  vendorEventType?: number;
}

/** Typed public events. No protocol SDK objects or secret session data. */
export interface ClientEvents {
  auth: [state: AuthState];
  device: [device: Device];
  station: [state: StationState];
  snapshot: [snapshot: Snapshot];
  event: [event: DetectionEvent];
  'events-connection': [connected: boolean];
  'live-stop': [result: StreamStop & { deviceId: string }];
  fault: [error: EufyError];
  /** Since 0.31.0, ha-eufy-cam#275: an accessory reading changed its value, source or `live`. */
  accessory: [state: AccessoryState];
  /** Since 0.31.3, ha-eufy-cam#283: a push produced no detection event. See docs/API.md for the pushes left out. */
  'push-unrouted': [push: UnroutedPush];
}

/** One HomeBase 2 channel. Only observed rows distinguish absent parameters. */
export interface HomeBase2SwitchReport {
  channel: number;
  status: 'observed' | 'no_reply' | 'other_firmware';
  receivedAt: number | null;
  sample: number | null;
  99904: 0 | 1 | 'other' | null;
  1035: 0 | 1 | 'other' | null;
  2001: 0 | 1 | 'other' | null;
}
