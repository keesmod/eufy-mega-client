import {
  admittedH3Owner,
  hasCameraEnable,
  hasCameraLight,
  hasCameraMedia,
  hasCameraPanTilt,
  hasCameraPresets,
  hasCameraTalkback,
} from './camera-media.js';
import {
  deviceProfile,
  isHomeBase2,
  homeBase2Pair,
  homeBase2Firmware,
  exactDeviceProfile,
  variantProfile,
  type CameraMediaFeature,
  type CommandRoute,
} from './device-profiles.js';
import { cameraSettings, isStationSetting, stationSettings } from './device-settings.js';
import { rtspEndpoint } from './rtsp-endpoint.js';
import { settingBit, settingInteger } from './setting-catalogue.js';
import { asSettings, SettingState } from './setting-state.js';
import type { SettingBinding } from './setting-binding.js';
import { checkSetting, prepareSetting, sendSetting } from './setting-command.js';
import { homeBase2Storage, homeBase3Storage } from './station-storage.js';
import { observedDeviceState, observedInteger } from './device-state.js';
import {
  isIndoorCamera,
  isIntegratedCamera,
  isFloodlightCamera,
  isSoloCamera,
  isStation,
  settingConflicts,
  type Inventory,
} from './discovery.js';
import { LocalPortPool, hostSubnetContains, lanAddress, validLocalP2pPorts } from './network.js';
import { RecordingAccess } from './recordings.js';
import type { MegaCloud } from './cloud.js';
type RecordingService = Pick<MegaCloud, 'canDeleteRecording' | 'canPlayRecording' | 'recordingKey'>;
import {
  guardModes,
  homeBase2GuardModes,
  observedGuardMode,
  readGuardMode,
  changeGuardMode,
  KEYPAD_GUARD_MODE,
} from './guard.js';
import { customGuardModeNames } from './guard-mode-names.js';
import { AccessoryStore, readingName, readingValue } from './accessories.js';
import type { AccessoryRow } from './discovery.js';
import type { CmdCameraInfoResponse } from './vendor/p2p/models.js';
import type { ParamReport } from './vendor/p2p/param-report.js';
import { CusPushEvent } from './vendor/push/types.js';
import { movePreset } from './preset.js';
import { isPanTiltDirection, stepPanTilt } from './pan-tilt.js';
import {
  closeTalkback,
  isAdtsFrame,
  openTalkback,
  resetTalkback,
  type TalkbackRoute,
} from './talkback.js';
import { switchLight } from './light.js';
import {
  cloudEnabled,
  enabledValue,
  enableForm,
  enableParameters,
  switchEnabled,
  switchReportedCamera,
  type EnableForm,
} from './enable.js';
import { LightReportCounter, lightValue } from './light-reports.js';
import { awaitEvent } from './operations.js';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { Readable, Writable } from 'node:stream';
import {
  Station,
  Camera,
  SoloCamera,
  IndoorCamera,
  WallLightCam,
  FloodlightCamera,
  BatteryDoorbellCamera,
  DoorbellCamera,
  SmartDrop,
  PropertyName,
  CommandName,
} from './vendor/http/index.js';
import type { Device as ProtocolDevice } from './vendor/http/device.js';
import type { RawValues } from './vendor/http/interfaces.js';
import type { CloudProvider } from './vendor/http/api.js';
import type { DeviceListResponse, StationListResponse } from './vendor/http/models.js';
import { P2PConnectionType, VideoCodec, AudioCodec, CommandType } from './vendor/p2p/types.js';
import type { StreamMetadata, DatabaseQueryLatestInfo } from './vendor/p2p/interfaces.js';
import type { CommandResult } from './vendor/p2p/models.js';
import { LocalPortUnavailableError } from './vendor/p2p/error.js';
import type { PushMessage } from './vendor/push/models.js';
import { detectionEvents, homeBase2Identity, occurredAt, pushEventType } from './detections.js';
import { previewThumbnail } from './recording-thumbnail.js';
import {
  decideStandalonePush,
  StandalonePushCounter,
  type PushSource,
  type StandaloneOwner,
} from './standalone-events.js';
import {
  EufyError,
  type Device,
  type DeviceSetting,
  type SettingValue,
  type WireDevice,
  type StationState,
  type Snapshot,
  type LiveStream,
  type LiveStartProgress,
  type LiveFrameTiming,
  type StationConnectionProgress,
  type StationConnectionStage,
  type StationLookupObservation,
  type StationKeySetupObservation,
  type StreamStop,
  type MediaMetadata,
  type StandalonePushObservation,
  type StandalonePushSource,
  type SnapshotDownloadOutcome,
  type SnapshotQueryTrigger,
  type SnapshotRefreshObservation,
  type UnroutedPush,
  type UnroutedPushReason,
  type PresetMoveResult,
  type PanTiltDirection,
  type PanTiltStepResult,
  type TalkbackSession,
  type TalkbackStop,
  type LightSwitchResult,
  type EnableSwitchResult,
  type HomeBase2SwitchReport,
  type LightReportObservation,
  type LightReportRoute,
  type LightReportTarget,
  type AccessoryObservation,
  type AccessoryParameters,
  type AccessoryState,
  type LocalP2pPorts,
} from './types.js';
import { LiveStartObserver } from './live-start.js';
import { SnapshotRefreshCounter, eventCountChange } from './snapshot-refresh.js';
import { tapLiveFrames } from './live-frames.js';

import { mediaMetadata } from './media.js';
interface ActiveLive {
  channel: number;
  handle: LiveStream;
  finish(result: StreamStop): void;
  stop?: Promise<StreamStop>;
  acknowledged: boolean;
  stopped: boolean;
  timer: NodeJS.Timeout;
  abort?: () => void;
}
/** One additional P2P session per further concurrent live camera on a station. */
interface ExtraLive extends ActiveLive {
  key: string;
  stationId: string;
  deviceId: string;
  station: Station;
  camera: ProtocolDevice;
}
/** ha-eufy-cam#434: one talkback session on the session of a camera's own live stream. */
interface ActiveTalkback {
  readonly id: string;
  readonly deviceId: string;
  readonly key: string;
  readonly station: Station;
  readonly camera: ProtocolDevice;
  /** True when the live stream, and so the talkback, runs on the primary session. */
  readonly primary: boolean;
  /** How the camera's talkback starts and stops. */
  readonly route: TalkbackRoute;
  stream?: Writable;
  done: boolean;
  /** The start has not settled yet. The session holds the slot until it has. */
  starting: boolean;
  stopping?: Promise<TalkbackStop>;
  readonly ended: Promise<TalkbackStop>;
  finish(result: TalkbackStop): void;
}
const fail = (): never => {
  throw new EufyError('operation_outside_hardware_scope');
};
/**
 * ha-eufy-cam#323: a session that could bind no port of the configured local
 * range ends its attempt with local_port_unavailable instead of the disconnect
 * that its connection error causes.
 */
const sessionFailure = (error: unknown, sessionError: unknown): unknown =>
  sessionError instanceof LocalPortUnavailableError &&
  error instanceof EufyError &&
  error.code === 'device_disconnected'
    ? new EufyError('local_port_unavailable')
    : error;
/**
 * ha-eufy-cam#286: how often an open HomeBase session with an admitted
 * accessory asks for device information again. A keypad's charging state
 * arrives only there, and the HomeBase sends no update when it changes.
 */
const ACCESSORY_REFRESH_MS = 300_000;
/**
 * ha-eufy-cam#396: how often an open session of a connection owner with a
 * camera on its camera switch route asks for device information again. A
 * HomeBase 3 sends no report when a camera is switched elsewhere, for example
 * in the Eufy app, only the parameter in its next device information.
 */
const ENABLED_REFRESH_MS = 60_000;
/** Per-stream upper bound: 120 seconds unless a start asks for more, up to the ceiling. */
const DEFAULT_LIVE_BOUND_MS = 120000;
/** ha-eufy-cam#293: a requested snapshot picture without a reply by then counts as no_reply. */
const IMAGE_REPLY_MS = 15000;
/** ha-eufy-cam#293: latest-info queries remembered per station until their reply. */
const LATEST_QUERIES = 4;
/** ha-eufy-cam#293: a remembered query older than this got no reply and is dropped. */
const LATEST_REPLY_MS = 15000;
const MAX_LIVE_BOUND_MS = 3_600_000;
const MIN_LIVE_BOUND_MS = 1000;
/**
 * ha-eufy-cam#349: the bounds of a guard mode change. `total` bounds the whole
 * call, including one reconnect. `read` and `change` bound each read and the
 * confirmation of a sent command. A command is sent only while `confirm` is
 * left. `session` bounds the first answer of a new HomeBase session.
 */
const GUARD_BOUNDS = {
  total: 45_000,
  read: 10_000,
  change: 20_000,
  confirm: 5_000,
  session: 10_000,
};
/** A push field for the unrouted-push record: an integer in -1..99999, else null. */
const pushInteger = (value: unknown): number | null =>
  Number.isSafeInteger(value) && (value as number) >= -1 && (value as number) <= 99999
    ? (value as number)
    : null;
const serial = (value: unknown): string => (typeof value === 'string' ? value : '');

function connectionChanged(before: WireDevice | undefined, after: WireDevice | undefined): boolean {
  return (
    !after ||
    (before !== undefined &&
      (before.device_model !== after.device_model ||
        before.device_type !== after.device_type ||
        (isHomeBase2(before) && before.main_sw_version !== after.main_sw_version) ||
        before.parent_sn !== after.parent_sn ||
        before.device_channel !== after.device_channel ||
        before.p2p_did !== after.p2p_did ||
        before.p2p_license !== after.p2p_license ||
        before.member?.admin_user_id !== after.member?.admin_user_id))
  );
}

function rtspWithdrawn(row: WireDevice) {
  return (
    Array.isArray(row.params) &&
    row.params.some(
      (p) =>
        settingInteger(p?.param_type) === CommandType.CMD_NAS_SWITCH &&
        settingBit(p.param_value) !== 1,
    )
  );
}

function settingRouteChanged(before: WireDevice | undefined, after: WireDevice | undefined) {
  return (
    connectionChanged(before, after) ||
    before?.main_sw_version !== after?.main_sw_version ||
    before?.member?.member_user_id !== after?.member?.member_user_id ||
    before?.member?.member_type !== after?.member?.member_type
  );
}

/** Private adapter: protocol objects never cross the public library boundary. */
export class DeviceTransport extends EventEmitter {
  private failures = new Map<string, string>();
  private raw = new Map<string, WireDevice>();
  /**
   * Every account row, admitted or not. Classify lookup replies, detect shared
   * inventory addresses and refuse setting writes on ambiguous channels.
   */
  private accountRows: WireDevice[] = [];
  /** Experimental standalone cameras admitted by discovery. Each is its own P2P owner. */
  private standalone = new Set<string>();
  private stations = new Map<string, Station>();
  private cameras = new Map<string, ProtocolDevice>();
  private encryption = new Map<string, 'lan-derived' | 'cipher' | 'none'>();
  /** Whether each station session was created with an inventory LAN address. */
  private stationAddresses = new Map<string, boolean>();
  /** That address itself, read only for the lookup observation. */
  private sessionAddresses = new Map<string, string>();
  private connecting = new Map<string, Promise<void>>();
  private snapshots = new Map<string, Snapshot>();
  private covers = new Map<string, string>();
  /** ha-eufy-cam#293: the picture download requested per camera and not answered yet. */
  private pendingImages = new Map<string, { path: string; timer?: NodeJS.Timeout }>();
  /** ha-eufy-cam#293: each camera's last latest-info `event_count`. */
  private eventCounts = new Map<string, number>();
  /** ha-eufy-cam#293: the latest-info queries sent per station, oldest first. */
  private latestQueries = new Map<string, { trigger: SnapshotQueryTrigger; at: number }[]>();
  /** ha-eufy-cam#293: numbers-only counts of the snapshot refresh. */
  private readonly snapshotRefresh = new SnapshotRefreshCounter();
  private readonly switchReports = new Map<string, Map<string, HomeBase2SwitchReport>>();
  private switchSample = 0;
  // Diagnostics never own the command slot. A late read can still deliver
  // untagged guard telemetry after the download timed out.
  private readonly diagnosticReads = new WeakSet<Station>();
  private readonly cameraInfoOutstanding = new WeakMap<Station, number>();
  private readonly pendingDiagnosticReply = new WeakSet<Station>();
  /** ha-eufy-cam#360: numbers-only counts of P2P light reports. */
  private readonly lightReports = new LightReportCounter();
  /**
   * ha-eufy-cam#388: the light state per camera with the light profile, the
   * last report on its own channel or accepted command, null after a command
   * without a result. Never from the cloud inventory.
   */
  private readonly lights = new Map<string, boolean | null>();
  /**
   * ha-eufy-cam#388: the sequence number of each light camera's last
   * unsolicited report, the light message or a hub notify, so a light command
   * can tell a report newer than its send. A device information reply answers
   * a request and may predate the send, so it never counts, and one that
   * changes the value removes the mark.
   */
  private readonly lightReportedAt = new Map<string, number>();
  private lightSequence = 0;
  /**
   * ha-eufy-cam#396: the enabled state per camera with the camera switch, the
   * last device information report of its enabled parameter or accepted
   * command, null after a command without a result. Absent until either, when
   * the cloud row can tell, except on a profile that requires local power.
   * P2P values reach this state only through reportEnabled, never through
   * the vendored camera.
   */
  private readonly enables = new Map<string, boolean | null>();
  private lives = new Map<string, ActiveLive>();
  /** Primary-session live starts in progress, station id to camera channel. */
  private starting = new Map<string, number>();
  private pendingStarts = new Set<Promise<LiveStream>>();
  private commands = new Set<string>();
  /** ha-eufy-cam#349: the newest guard mode call per station, see setGuardMode. */
  private guardRequests = new Map<
    string,
    {
      supersede: AbortController;
      settled: Promise<void>;
      mode: number;
      revoked: boolean;
    }
  >();
  /** ha-eufy-cam#349: see GUARD_BOUNDS. Tests shorten them. */
  private guardBounds = { ...GUARD_BOUNDS };
  /** Additional live sessions keyed by station and channel. See docs/API.md, live media. */
  private extraLives = new Map<string, ExtraLive>();
  /** ha-eufy-cam#434: the talkback session, by the live key of its camera's stream. At most one. */
  private talkbacks = new Map<string, ActiveTalkback>();
  private extraStarting = new Map<string, string>();
  private readonly liveLimit: number;
  private readonly liveUpperBound: number;
  /** ha-eufy-cam#323: the configured local P2P ports, shared by every session. */
  private readonly localPorts?: LocalPortPool;
  private observedModes = new Map<string, { guard?: number; current?: number }>();
  private refreshTimers = new Map<string, { timer: NodeJS.Timeout; cameras?: Set<string> }>();
  /** ha-eufy-cam#185: numbers-only counts of pushes naming a standalone owner. */
  private readonly standalonePushes = new StandalonePushCounter();
  /** ha-eufy-cam#275: admitted accessories, their readings and delivery counts. */
  private readonly accessories = new AccessoryStore();
  private accessoryRows = new Map<string, AccessoryRow>();
  /** ha-eufy-cam#286: the device information round, see refreshAccessories. */
  private readonly accessoryRefresh: NodeJS.Timeout;
  /** ha-eufy-cam#396: the device information round, see refreshEnabled. */
  private readonly enabledRefresh: NodeJS.Timeout;
  private readonly lifetime = new AbortController();
  private readonly recordingService?: RecordingService;
  private readonly deletionCamera?: (id: string, stationId: string) => WireDevice | undefined;
  // Local reports between cloud discovery and the lazy adapter update
  // must not be overwritten when that same inventory is loaded.
  private pendingSettings?: { inventory: Inventory; newer: Map<string, Set<number>> };
  private staleSettingRoutes = new Set<string>();
  private settingChannelConflicts: ReadonlySet<string> = new Set();
  /** Coalesce property changes until the whole device report has been applied. */
  private readonly reportingSettings = new Map<string, boolean>();
  private readonly pendingCameraSwitches = new Map<string, { reported: boolean }>();
  private readonly settingStates = new Map<string, SettingState>();
  private readonly endpoints = new Map<string, NonNullable<Device['rtspEndpoint']>>();
  private readonly enablingRtsp = new Set<string>();
  private readonly storage = new Map<string, DeviceSetting[]>();
  private readonly storageRequested = new Map<string, number>();
  private readonly canConfigure?: (owner: WireDevice, target: WireDevice) => boolean;
  private readonly guardOwner?: (id: string) => WireDevice | undefined;
  readonly recordings = new RecordingAccess(
    {
      station: async (id, signal, onProgress, onLookup) => {
        await this.connect(id, signal, onProgress, onLookup);
        return this.station(id);
      },
      camera: (id) => this.camera(id, 'recordings'),
      previewCameras: (id) => this.previewCameras(id),
      deletion: (stationId, deviceId) => {
        const owner = this.raw.get(stationId),
          device = this.raw.get(deviceId);
        const currentOwner = this.guardOwner?.(stationId);
        const currentCamera = this.deletionCamera?.(deviceId, stationId);
        if (
          !owner ||
          !currentOwner ||
          connectionChanged(owner, currentOwner) ||
          !device ||
          !currentCamera ||
          connectionChanged(device, currentCamera) ||
          currentCamera.main_sw_version !== '3.0.8.6' ||
          device.main_sw_version !== '3.0.8.6' ||
          !this.recordingService?.canDeleteRecording?.(currentOwner, currentCamera) ||
          !this.previewCameras(stationId)?.has(deviceId)
        )
          return undefined;
        return { camera: this.camera(deviceId), account: owner.member.admin_user_id };
      },
      playback: (stationId, deviceId) => {
        const owner = this.raw.get(stationId),
          device = this.raw.get(deviceId);
        const service = this.recordingService;
        const cipherId = this.stations.get(stationId)?.getRecordingKeyId();
        if (
          !owner ||
          !device ||
          !service?.canPlayRecording(owner, device) ||
          !this.previewCameras(stationId)?.has(deviceId)
        )
          return undefined;
        if (!cipherId) return 'key_missing';
        return {
          camera: this.camera(deviceId),
          account: owner.member.admin_user_id,
          cipherId,
          key: (signal, validate) =>
            service.recordingKey(owner, device, cipherId, signal, validate),
        };
      },
      knownCamera: (id, station) => this.ownerOf(this.raw.get(id)) === station,
      standalone: (id) => this.standalone.has(id),
      connected: (id) => {
        try {
          return this.state(id).connected;
        } catch {
          return false;
        }
      },
      busy: (id) =>
        this.lives.has(id) || this.starting.has(id) || this.commands.has(id) || this.extraBusy(id),
    },
    this.lifetime.signal,
  );
  private readonly provider: CloudProvider = {
    isConnected: () => !this.lifetime.signal.aborted,
    getDevices: () =>
      Object.fromEntries(
        [...this.raw.values()]
          .filter((d) => !isStation(d))
          .map((d) => [d.device_sn, this.cameraWire(d)]),
      ),
    refreshStationData: async () => {
      this.emit('refresh');
    },
    getCommandCredentials: async (stationId, _cipherId, userId) => {
      if (this.raw.get(stationId)?.member?.admin_user_id !== userId)
        throw new EufyError('invalid_connection_credentials');
      return { mode: 'lan-derived' };
    },
    getP2pKey: async () => fail(),
    getCipher: async () => fail(),
    getPublicKey: async () => fail(),
    getImage: async () => fail(),
    getVoices: async () => ({}),
    setParameters: async () => fail(),
    updateUserPassword: async () => fail(),
  };
  constructor(
    options: {
      deletionCamera?: (id: string, stationId: string) => WireDevice | undefined;
      canConfigure?: (owner: WireDevice, target: WireDevice) => boolean;
      guardOwner?: (id: string) => WireDevice | undefined;
      recordingService?: RecordingService;
      maxLiveStreamsPerStation?: number;
      liveUpperBoundMs?: number;
      localP2pPorts?: LocalP2pPorts;
    } = {},
  ) {
    super();
    this.deletionCamera = options.deletionCamera;
    this.canConfigure = options.canConfigure;
    this.guardOwner = options.guardOwner;
    this.recordingService = options.recordingService;
    const limit = options.maxLiveStreamsPerStation ?? 1;
    if (!Number.isInteger(limit) || limit < 1 || limit > 4)
      throw new EufyError('invalid_live_stream_limit');
    this.liveLimit = limit;
    const bound = options.liveUpperBoundMs ?? DEFAULT_LIVE_BOUND_MS;
    if (!Number.isInteger(bound) || bound < DEFAULT_LIVE_BOUND_MS || bound > MAX_LIVE_BOUND_MS)
      throw new EufyError('invalid_live_bound');
    this.liveUpperBound = bound;
    if (options.localP2pPorts !== undefined) {
      if (!validLocalP2pPorts(options.localP2pPorts))
        throw new EufyError('invalid_local_p2p_ports');
      this.localPorts = new LocalPortPool({ ...options.localP2pPorts });
    }
    this.accessoryRefresh = setInterval(() => this.refreshAccessories(), ACCESSORY_REFRESH_MS);
    this.accessoryRefresh.unref();
    this.enabledRefresh = setInterval(() => this.refreshEnabled(), ENABLED_REFRESH_MS);
    this.enabledRefresh.unref();
  }
  private liveBound(maxDurationMs?: number): number {
    if (maxDurationMs === undefined) return DEFAULT_LIVE_BOUND_MS;
    if (
      !Number.isInteger(maxDurationMs) ||
      maxDurationMs < MIN_LIVE_BOUND_MS ||
      maxDurationMs > this.liveUpperBound
    )
      throw new EufyError('invalid_live_bound');
    return maxDurationMs;
  }
  private cameraWire(raw: WireDevice): DeviceListResponse {
    return { ...raw, station_sn: this.ownerOf(raw) } as unknown as DeviceListResponse;
  }
  /** The connection owner: the HomeBase, or the camera itself on the experimental route. */
  private ownerOf(raw: WireDevice | undefined): string | undefined {
    return raw && this.standalone.has(raw.device_sn) ? raw.device_sn : raw?.parent_sn;
  }
  private hasMedia(id: string, feature: CameraMediaFeature): boolean {
    if (this.standalone.has(id)) return true;
    const raw = this.raw.get(id);
    return hasCameraMedia(raw, this.raw.get(this.ownerOf(raw) ?? ''), feature);
  }
  /** Discovery is eager, transport loading is lazy. Revoke even on an intermediate inventory. */
  reconcileRecordingPreviews(inventory: Inventory): void {
    this.recordings.invalidatePreviews(
      (id) =>
        inventory.relationships.get(id)?.kind !== 'station' ||
        connectionChanged(this.raw.get(id), inventory.raw.get(id)),
    );
  }
  private reconcileParameters(id: string, row: WireDevice) {
    const state = this.settingStates.get(id);
    state?.reconcileGroups(row);
    if (!rtspWithdrawn(row)) return;
    // The adapter can retain an earlier P2P "on" over a later HTTP "off".
    // A late URL must not reinstate the address before a fresh local report.
    if (
      this.settingBindings(id).some(
        (b) => b.setting.key === 'rtsp_stream' && b.setting.value === true,
      ) ||
      this.enablingRtsp.has(id)
    )
      this.settingState(id).invalidate(CommandType.CMD_NAS_SWITCH);
    this.endpoints.delete(id);
    this.enablingRtsp.delete(id);
  }

  /** An intermediate discovery can dispute a channel and then restore it
   * before load(). Never reuse observations across that gap. */
  reconcileSettings(inventory: Inventory): void {
    this.pendingSettings = { inventory, newer: new Map() };
    for (const [id, before] of this.raw) {
      if (this.standalone.has(id)) continue;
      const after = inventory.raw.get(id);
      const parent = before.parent_sn;
      if (
        settingRouteChanged(before, after) ||
        (parent &&
          parent !== id &&
          settingRouteChanged(this.raw.get(parent), inventory.raw.get(parent))) ||
        inventory.settingConflicts.has(id) !== this.settingChannelConflicts.has(id)
      ) {
        this.staleSettingRoutes.add(id);
        this.settingStates.delete(id);
        this.storage.delete(id);
      }
      if (after && !this.staleSettingRoutes.has(id)) this.reconcileParameters(id, after);
      else {
        this.endpoints.delete(id);
        this.enablingRtsp.delete(id);
      }
    }
  }

  /** An intermediate removal must invalidate a pending request even if access returns. */
  reconcileGuardModes(): void {
    for (const [id, request] of this.guardRequests) {
      if (isHomeBase2(this.raw.get(id)) && !this.guardModesFor(id).includes(request.mode))
        request.revoked = true;
    }
  }
  /** A repeated reading still wins over an inventory that predates it,
   * even when the adapter kept the same raw value and its HTTP source. */
  private recordSettingReport(id: string, key: number): boolean {
    if (this.staleSettingRoutes.has(id)) return false;
    const pending = this.pendingSettings;
    if (pending && Number.isSafeInteger(key) && key >= 0 && key <= 65535) {
      let newer = pending.newer.get(id);
      if (!newer) pending.newer.set(id, (newer = new Set()));
      newer.add(key);
    }
    return this.settingState(id).report(key);
  }

  async load(raw: Map<string, WireDevice>, inventory?: Inventory): Promise<void> {
    if (this.lifetime.signal.aborted) throw new EufyError('client_closed');
    // Never replace a transport in the middle of a device operation.
    if (
      this.lives.size ||
      this.starting.size ||
      this.commands.size ||
      this.extraLives.size ||
      this.extraStarting.size ||
      this.recordings.active ||
      this.connecting.size
    )
      throw new EufyError('devices_busy');
    this.failures.clear();
    const accountRows = inventory?.accountRows ?? [...raw.values()];
    if (inventory) {
      for (const issue of inventory.result.issues)
        if (issue.deviceId) this.failures.set(issue.deviceId, issue.code);
      raw = new Map([...raw].filter(([id]) => !this.failures.has(id)));
    }
    const previous = this.raw,
      previousStandalone = this.standalone,
      previousConflicts = this.settingChannelConflicts;
    const conflicts = inventory?.settingConflicts ?? settingConflicts(accountRows);
    // New discoveries during asynchronous setup belong to the next load.
    const pending =
      inventory && this.pendingSettings?.inventory === inventory ? this.pendingSettings : undefined;
    const currentParameters = (row: WireDevice) => {
      const newer = pending?.newer.get(row.device_sn);
      if (!newer || !Array.isArray(row.params)) return row;
      return {
        ...row,
        params: row.params.filter((p) => !newer.has(settingInteger(p?.param_type) ?? -1)),
      };
    };
    const stale = this.staleSettingRoutes;
    this.staleSettingRoutes = new Set();
    const standalone = new Set(
      [...(inventory?.owners ?? [])]
        .filter(([id, owner]) => owner.transport === 'lan-experimental' && raw.has(id))
        .map(([id]) => id),
    );
    const replaced = (id: string) =>
      // A disputed channel cannot carry observations into a new assignment.
      stale.has(id) ||
      previousConflicts.has(id) !== conflicts.has(id) ||
      previousStandalone.has(id) !== standalone.has(id) ||
      previous.get(id)?.main_sw_version !== raw.get(id)?.main_sw_version ||
      connectionChanged(previous.get(id), raw.get(id));
    // The vendored device keeps its raw readings across update(). Rebuild
    // both levels on a firmware/owner change before using any settings.
    const changed = (id: string) => {
      const parent = raw.get(id)?.parent_sn;
      return replaced(id) || (!!parent && parent !== id && replaced(parent));
    };
    for (const [owner, reports] of this.switchReports)
      for (const id of reports.keys())
        if (changed(id) || raw.get(id)?.main_sw_version !== '3.0.8.6') reports.delete(id);
    for (const [id, address] of this.endpoints) {
      const row = raw.get(id);
      const owner = row && raw.get(row.parent_sn);
      if (
        !row ||
        !owner ||
        changed(id) ||
        changed(owner.device_sn) ||
        !this.canConfigure?.(owner, row) ||
        address.host !== this.stations.get(owner.device_sn)?.getConnectedHost()
      )
        this.endpoints.delete(id);
    }
    for (const id of this.settingStates.keys()) {
      const row = raw.get(id);
      if (!row || changed(id)) this.settingStates.delete(id);
      else if (!pending) this.reconcileParameters(id, row);
    }
    for (const id of this.stations.keys())
      if (changed(id)) {
        this.storage.delete(id);
        this.storageRequested.delete(id);
      }
    this.recordings.invalidatePreviews(changed);
    this.staleDetections.clear();
    this.raw = raw;
    this.accountRows = accountRows;
    this.settingChannelConflicts = conflicts;
    this.standalone = standalone;
    // ha-eufy-cam#275: before the stations, because an admitted keypad joins its station wire.
    this.accessoryRows = new Map(inventory?.accessories ?? []);
    this.accessories.load(this.accessoryRows);
    for (const [id, camera] of this.cameras)
      if (changed(id)) {
        camera.destroy();
        camera.removeAllListeners();
        this.cameras.delete(id);
        this.snapshots.delete(id);
        this.covers.delete(id);
        this.forgetImage(id);
        this.eventCounts.delete(id);
        this.lights.delete(id);
        this.lightReportedAt.delete(id);
        // Do not carry a local grant through a rebuild. A previously observed
        // doorbell still needs confirmation if the new inventory omits power.
        const next = raw.get(id);
        if (next && exactDeviceProfile(next)?.reportedEnable && this.enables.has(id))
          this.enables.set(id, null);
        else this.enables.delete(id);
      }
    for (const [id, station] of this.stations)
      if (changed(id)) {
        station.removeAllListeners();
        // Removed first, so a pending session check skips it (ha-eufy-cam#349).
        this.stations.delete(id);
        this.switchReports.delete(id);
        await station.dispose();
        this.stationAddresses.delete(id);
        this.sessionAddresses.delete(id);
        this.encryption.delete(id);
        this.latestQueries.delete(id);
        this.observedModes.delete(id);
        // The close handler is gone with the listeners, so end the live readings here.
        for (const accessory of this.accessories.close(id)) this.emitAccessory(accessory);
      }
    for (const device of raw.values())
      if (!isStation(device)) {
        try {
          const existing = this.cameras.get(device.device_sn);
          if (existing) {
            existing.update(this.cameraWire(currentParameters(device)));
            continue;
          }
          // Discovery admits exact pairs and variants by type. Family selection does not grant
          // media access. ha-eufy-cam#252: the battery-doorbell profile also selects the doorbell
          // adapter for a type without a vendored doorbell predicate, such as T8215/97.
          const factory = Camera.isSmartDrop(device.device_type)
            ? SmartDrop
            : Camera.isLockWifiVideo(device.device_type)
              ? DoorbellCamera
              : Camera.isBatteryDoorbell(device.device_type) ||
                  deviceProfile(device)?.family === 'battery-doorbell'
                ? BatteryDoorbellCamera
                : isFloodlightCamera(device)
                  ? FloodlightCamera
                  : isSoloCamera(device)
                    ? SoloCamera
                    : isIndoorCamera(device)
                      ? IndoorCamera
                      : Camera.isWallLightCam(device.device_type)
                        ? WallLightCam
                        : Camera;
          const camera = await factory.getInstance(this.provider, this.cameraWire(device), {
            simultaneousDetections: false,
          });
          this.cameras.set(device.device_sn, camera);
          for (const [key, type] of Object.entries(detectionEvents)) {
            camera.on(key.replace(/^device /, '') as 'person detected', (_device, active, name) => {
              // A standalone camera's events are push-only, see filterPush.
              if (
                active &&
                !this.standalone.has(device.device_sn) &&
                this.supportsEvent(device.device_sn, type)
              )
                this.emit('detection', {
                  id: device.device_sn,
                  type,
                  name,
                  stranger: key === 'device stranger person detected',
                });
            });
          }
          camera.on('property changed', () => {
            if (this.reportingSettings.has(device.device_sn))
              this.reportingSettings.set(device.device_sn, true);
            else this.emit('device', this.device(device.device_sn));
          });
          camera.initialize();
        } catch {
          const camera = this.cameras.get(device.device_sn);
          camera?.destroy();
          camera?.removeAllListeners();
          this.cameras.delete(device.device_sn);
          this.failures.set(device.device_sn, 'device_initialization_failed');
        }
      }
    for (const device of raw.values())
      if (isStation(device) || standalone.has(device.device_sn)) {
        try {
          if (
            typeof device.p2p_did !== 'string' ||
            !device.p2p_did ||
            !device.member?.admin_user_id
          )
            throw new EufyError('invalid_connection_credentials');
          const existing = this.stations.get(device.device_sn);
          if (existing) {
            existing.update(this.stationWire(currentParameters(device)));
            continue;
          }
          // A replacement station cannot inherit readings from the old session.
          const stationWire = this.stationWire(device);
          const address = lanAddress(device);
          const station = await Station.getInstance(this.provider, stationWire, address);
          station.setConnectionType(P2PConnectionType.ONLY_LOCAL);
          if (this.localPorts) station.setLocalPorts(this.localPorts);
          // #142: only an experimental standalone camera may go on without a
          // command key after a successful key request result without a key
          // answer. A change of route recreates the station, so a reused one keeps it.
          station.setKeyWithoutAnswer(standalone.has(device.device_sn));
          this.stations.set(device.device_sn, station);
          this.stationAddresses.set(device.device_sn, address !== undefined);
          if (address !== undefined) this.sessionAddresses.set(device.device_sn, address);
          this.bind(station);
          station.initialize();
        } catch (error) {
          const station = this.stations.get(device.device_sn);
          // Removed first, so a pending session check skips it (ha-eufy-cam#349).
          this.stations.delete(device.device_sn);
          this.switchReports.delete(device.device_sn);
          if (station) {
            station.removeAllListeners();
            await station.dispose();
          }
          this.stationAddresses.delete(device.device_sn);
          this.sessionAddresses.delete(device.device_sn);
          this.encryption.delete(device.device_sn);
          this.observedModes.delete(device.device_sn);
          for (const accessory of this.accessories.close(device.device_sn))
            this.emitAccessory(accessory);
          this.failures.set(
            device.device_sn,
            error instanceof EufyError && error.code === 'invalid_connection_credentials'
              ? error.code
              : 'device_initialization_failed',
          );
        }
      }
    if (this.pendingSettings === pending) this.pendingSettings = undefined;
  }
  device(id: string): Device {
    const failure = this.failures.get(id);
    if (failure) throw new EufyError(failure);
    const raw = this.raw.get(id);
    if (!raw) throw new EufyError('unknown_device');
    const camera = this.cameras.get(id);
    const settings = camera ? this.settingBindings(id) : [];
    const endpoint = this.endpoints.get(id);
    return {
      id,
      stationId: raw.parent_sn || id,
      kind: isStation(raw) ? 'station' : 'camera',
      model: raw.device_model,
      name: String(raw.device_alias_name || raw.device_name || ''),
      firmware:
        typeof raw.main_sw_version === 'string' && raw.main_sw_version ? raw.main_sw_version : null,
      hardware: typeof raw.main_hw_version === 'string' ? raw.main_hw_version : null,
      ...(variantProfile(raw) ? { variant: true as const } : {}),
      ...(isStation(raw) ? customGuardModeNames(raw) : {}),
      ...(isHomeBase2(raw) ? { guardModeControl: this.guardModesFor(id).length > 0 } : {}),
      ...asSettings(settings),
      ...(endpoint &&
      this.settingSession(raw.parent_sn) &&
      endpoint.host === this.stations.get(raw.parent_sn)?.getConnectedHost() &&
      settings.some(
        ({ setting }) =>
          setting.key === 'rtsp_stream' && setting.value === true && setting.writable,
      )
        ? { rtspEndpoint: { ...endpoint } }
        : {}),
      ...observedDeviceState(raw, camera ? (key) => camera.getRawProperty(key) : undefined),
      ...(exactDeviceProfile(raw)?.light === true ? { light: this.lights.get(id) ?? null } : {}),
      ...(exactDeviceProfile(raw)?.enable ? { enabled: this.enabledState(id) } : {}),
    };
  }
  /**
   * ha-eufy-cam#396, #488: the camera switch form on the camera's actual
   * route, when its exact profile has the switch on that route and the client
   * sends it there: the experimental standalone route, or a connection owner
   * of its own HomeBase.
   */
  private switchForm(id: string): EnableForm | undefined {
    const raw = this.raw.get(id);
    const route = this.onRoute(id, raw && exactDeviceProfile(raw)?.enable);
    return raw && route ? enableForm(route, raw) : undefined;
  }
  /**
   * ha-eufy-cam#396, #430, #488: the camera's actual command route, when the
   * profile lists it: the experimental standalone route, or a connection owner
   * of its own HomeBase.
   */
  private onRoute(
    id: string,
    routes: readonly CommandRoute[] | undefined,
  ): CommandRoute | undefined {
    const route = this.standalone.has(id) ? 'standalone' : 'h3';
    return routes?.includes(route) ? route : undefined;
  }
  /** ha-eufy-cam#396: see `enables`. Null on a route without the camera switch. */
  private enabledState(id: string): boolean | null {
    const form = this.switchForm(id);
    if (!form) return null;
    if (this.enables.has(id)) return this.enables.get(id)!;
    const row = this.raw.get(id);
    // Discovery is historical. A T8213 must report on this connection, so
    // even an identical first local reading is a change from unknown.
    return row && exactDeviceProfile(row)?.reportedEnable ? null : cloudEnabled(form, row);
  }
  /** ha-eufy-cam#396: sets a camera's enabled state and emits its device row on a change. */
  private enableState(id: string, enabled: boolean | null): void {
    const before = this.enabledState(id);
    // The first ambiguous report withdraws configuration even if the
    // initial inventory did not contain a camera switch value.
    const uncertain = enabled === null && !this.enables.has(id);
    this.enables.set(id, enabled);
    if (before === enabled && !uncertain) return;
    let device: Device;
    try {
      device = this.device(id);
    } catch {
      return;
    }
    this.emit('device', device);
  }
  /** A replacement connection needs its own reading. An unrelated change
   * cannot restore the previous power state or confirm an in-flight switch. */
  private withdrawReportedPower(stationId: string): void {
    for (const [id, row] of this.raw) {
      if (
        row.parent_sn === stationId &&
        exactDeviceProfile(row)?.reportedEnable &&
        this.enabledState(id) !== null
      )
        this.observeEnabled(id, null);
    }
  }

  /** Some cameras never report status or power. A missing optional field
   * is distinct from an explicit shutdown or an unresolved observation. */
  private cameraActive(id: string, read: (key: number) => unknown): boolean {
    const status = read(CommandType.CMD_GET_DEV_STATUS);
    if (status !== undefined && observedInteger(status, 5) !== 1) return false;
    const form = this.switchForm(id);
    if (!form) return true;
    const enabled = this.enabledState(id);
    if (enabled !== null) return enabled;
    return !this.enables.has(id) && read(enableParameters[form]) === undefined;
  }

  state(id: string): StationState {
    const station = this.station(id);
    const value = (name: PropertyName) =>
      station.hasProperty(name) ? station.getPropertyValue(name) : undefined;
    const number = (name: PropertyName): number | null => {
      const v = value(name);
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    };
    // A standalone owner reports its session only, never alarm state.
    const alarmState = !this.standalone.has(id);
    return {
      id,
      connected: station.isConnected() && this.encryption.has(id),
      guardMode: alarmState ? (this.observedModes.get(id)?.guard ?? null) : null,
      currentMode: alarmState ? (this.observedModes.get(id)?.current ?? null) : null,
      alarm: alarmState && value(PropertyName.StationAlarm) === true,
      alarmDelay: (alarmState && number(PropertyName.StationAlarmDelay)) || 0,
      armDelay: (alarmState && number(PropertyName.StationAlarmArmDelay)) || 0,
      commandEncryption: this.encryption.get(id) ?? null,
      availableModes: alarmState ? this.guardModesFor(id) : [],
      ...(alarmState ? asSettings(this.settingBindings(id), this.storage.get(id)) : {}),
    };
  }
  private settingSession(id: string): boolean {
    const mode = this.encryption.get(id);
    return (
      !this.staleSettingRoutes.has(id) &&
      (mode === 'cipher' || mode === 'lan-derived') &&
      this.stations.get(id)?.isConnected() === true
    );
  }
  private settingState(id: string): SettingState {
    let state = this.settingStates.get(id);
    if (!state) this.settingStates.set(id, (state = new SettingState()));
    return state;
  }

  /** Exact model, current parent, one unambiguous channel. H2 has a separate
   * inventory admission and never inherits an H3 camera type's capabilities. */
  private settingBindings(id: string, reports?: RawValues): SettingBinding[] {
    const row = this.raw.get(id);
    if (!row || this.failures.has(id) || this.standalone.has(id) || this.staleSettingRoutes.has(id))
      return [];
    const base = isStation(row);
    const ownerId = base ? id : row.parent_sn;
    const owner = this.raw.get(ownerId),
      station = this.stations.get(ownerId);
    if (
      !owner ||
      !station ||
      this.failures.has(ownerId) ||
      (isHomeBase2(owner)
        ? !homeBase2Firmware(owner)
        : exactDeviceProfile(owner)?.kind !== 'station' || !ownerId.startsWith('T8030'))
    )
      return [];
    const control = this.canConfigure?.(owner, row) === true;
    const state = this.settingState(id);
    try {
      if (base) return state.apply(stationSettings(station), control);
      const camera = this.cameras.get(id);
      const profile = exactDeviceProfile(row);
      if (
        !camera ||
        camera.getStationSerial() !== ownerId ||
        camera.getChannel() !== row.device_channel ||
        !Number.isInteger(row.device_channel) ||
        row.device_channel < 0 ||
        row.device_channel >= Station.CHANNEL ||
        this.settingChannelConflicts.has(id)
      )
        return [];
      if (isHomeBase2(owner)) {
        if (!homeBase2Pair(row, owner)) return [];
      } else if (
        profile?.kind !== 'camera' ||
        profile.family === 'integrated' ||
        profile.features.live === 'blocked' ||
        !admittedH3Owner(row, owner)
      )
        return [];
      const rows = cameraSettings(station, camera);
      if (reports) state.observeGroups(rows, reports);
      // Re-evaluate the live status here as well as when presenting a row.
      // A camera may go offline while the setting waits for its turn to send.
      const read = (parameter: number) => camera.getRawProperty(parameter);
      return state.apply(rows, control && this.cameraActive(id, read), read);
    } catch {
      // A malformed optional parameter must not prevent media or alarm updates.
      return [];
    }
  }

  /** One authenticated setting operation on the open primary session. */
  async setDeviceSetting(
    id: string,
    key: string,
    value: SettingValue,
    signal?: AbortSignal,
    current: () => boolean = () => true,
  ): Promise<void> {
    const row = this.raw.get(id);
    if (!row) throw new EufyError('unknown_device');
    const stationId = isStation(row) ? id : row.parent_sn;
    const resolve = () => this.settingBindings(id).find((b) => b.setting.key === key);
    const binding = resolve();
    if (!binding || !current()) throw new EufyError('unsupported_setting');
    checkSetting(binding.setting, value);
    const station = this.station(stationId);
    const connected = () =>
      this.stations.get(stationId) === station && this.settingSession(stationId);
    if (!connected()) throw new EufyError('device_disconnected');
    if (
      this.commands.has(stationId) ||
      this.lives.has(stationId) ||
      this.starting.has(stationId) ||
      this.extraBusy(stationId) ||
      this.recordings.busy(stationId) ||
      this.connecting.has(stationId) ||
      this.guardRequests.has(stationId) ||
      this.diagnosticReads.has(station)
    )
      throw new EufyError('station_busy');
    const abort = AbortSignal.any([this.lifetime.signal, ...(signal ? [signal] : [])]);
    if (abort.aborted) throw new EufyError('cancelled');
    if (value === binding.setting.value) return;
    const parts = prepareSetting(
      station,
      id === stationId ? Station.CHANNEL : row.device_channel,
      binding,
      value,
    );
    const state = this.settingState(id);
    const change = state.begin(binding.parameter);
    this.commands.add(stationId);
    let outcome: SettingValue | null | undefined;
    try {
      await sendSetting(station, parts, abort, () => {
        if (!current() || !connected() || (binding.shared && change.reported)) return false;
        const latest = resolve();
        if (
          !latest ||
          latest.property !== binding.property ||
          latest.parameter !== binding.parameter
        )
          return false;
        checkSetting(latest.setting, value);
        // A pre-dispatch reading can revoke a grouped write, but can never
        // count as the result of a command that has not gone out yet.
        if (!change.dispatched) {
          if (key === 'rtsp_stream' && value === true) this.enablingRtsp.add(id);
          change.dispatched = true;
          change.reported = false;
        }
        return true;
      });
      outcome = value;
    } catch (error) {
      if (!(
        error instanceof EufyError &&
        ['setting_rejected', 'unsupported_setting'].includes(error.code)
      )) {
        outcome = null;
        await station.close().catch(() => {});
      }
      throw error;
    } finally {
      state.finish(binding, outcome);
      if (key === 'rtsp_stream') {
        this.enablingRtsp.delete(id);
        if (outcome !== true && (outcome !== undefined || value === true))
          this.endpoints.delete(id);
      }
      this.commands.delete(stationId);
      if (outcome !== undefined && !this.lifetime.signal.aborted && current()) {
        if (id === stationId) this.emit('station', this.state(id));
        else this.emit('device', this.device(id));
        if (outcome !== null && connected()) {
          try {
            station.getCameraInfo();
          } catch {
            /* the idle round asks again */
          }
        }
      }
    }
  }

  /** A storage read never opens a session or holds up station startup. */
  private refreshStorage(id: string, station: Station): void {
    const owner = this.raw.get(id);
    if (
      !owner ||
      (isHomeBase2(owner)
        ? !homeBase2Firmware(owner)
        : owner.device_model !== 'T8030' || owner.device_type !== 18) ||
      !this.canConfigure?.(owner, owner) ||
      !this.settingSession(id) ||
      this.connecting.has(id) ||
      this.guardRequests.has(id) ||
      this.diagnosticReads.has(station) ||
      this.commands.has(id) ||
      this.recordings.busy(id) ||
      this.lives.has(id) ||
      this.starting.has(id) ||
      this.extraBusy(id)
    )
      return;
    const now = performance.now();
    if (now - (this.storageRequested.get(id) ?? -Infinity) < 600000) return;
    this.storageRequested.set(id, now);
    try {
      station.getStorageInfoEx();
    } catch {
      /* no storage reading this round */
    }
  }

  /** ha-eufy-cam#275: Off (6) only on a HomeBase with an admitted keypad. */
  private guardModesFor(id: string): number[] {
    const owner = this.raw.get(id);
    if (owner && isHomeBase2(owner)) {
      const station = this.stations.get(id);
      const current = this.guardOwner?.(id);
      if (!station || !owner.p2p_did?.trim() || !current || connectionChanged(owner, current))
        return [];
      return homeBase2GuardModes(station, current);
    }
    return [
      ...guardModes,
      ...(this.accessories.keypads(id).length ? [KEYPAD_GUARD_MODE] : []),
    ].sort((a, b) => a - b);
  }
  /** ha-eufy-cam#275: synchronous, no I/O. A failed HomeBase keeps its accessories' last values. */
  accessoryState(id: string): AccessoryState {
    const failure = this.failures.get(id);
    if (failure) throw new EufyError(failure);
    const state = this.accessories.state(id);
    if (!state) throw new EufyError('unknown_device');
    return state;
  }
  /** ha-eufy-cam#275: synchronous, no I/O. Counts since this transport was created. */
  accessoryObservation(): AccessoryObservation {
    return this.accessories.snapshot();
  }
  /**
   * ha-eufy-cam#286, #306: synchronous, no I/O. Null for an ID that is no
   * admitted keypad or entry sensor.
   */
  accessoryParameters(id: string): AccessoryParameters | null {
    return this.accessories.parameters(id) ?? null;
  }
  private emitAccessory(id: string): void {
    const state = this.accessories.state(id);
    if (state) this.emit('accessory', state);
  }
  /** Channels of this owner's cameras. An accessory on such a channel is ambiguous. */
  private cameraChannels(stationId: string): Set<number> {
    return new Set(
      [...this.raw.values()]
        .filter((d) => d.device_sn !== stationId && this.ownerOf(d) === stationId)
        .map((d) => d.device_channel),
    );
  }
  /** ha-eufy-cam#275: the parameters of a hub notify update (1829). */
  private paramReport(stationId: string, reports: ParamReport[]): void {
    if (!this.accessories.hasStation(stationId)) return;
    const taken = this.cameraChannels(stationId),
      changed = new Set<string>();
    for (const report of reports) {
      const id = this.accessories.byChannel(stationId, report.channel, taken);
      if (id === undefined || id === 'ambiguous') {
        this.accessories.count('unknown_channel');
        continue;
      }
      this.accessories.parameter(id, 'hub_notify', report.type, report.value);
      const category = this.accessories.category(id)!;
      const name = readingName(category, report.type);
      const value = name && readingValue(category, name, report.value);
      if (!name || value === undefined) continue;
      this.accessories.count('hub_notify');
      if (this.accessories.observe(id, name, value, 'p2p') === 'changed') changed.add(id);
    }
    for (const id of changed) this.emitAccessory(id);
  }
  /**
   * ha-eufy-cam#275: entry sensor parameters of a CMD_CAMERA_INFO reply, which
   * the client already requests when a session opens. Entry sensors stay out of
   * the station wire, so the vendored Station cannot name them itself. Since
   * 0.31.3 the reply's encoded entries follow its plain ones (ha-eufy-cam#306).
   * The keypad is in the wire and arrives through deviceParams. Other channels
   * are cameras, the HomeBase itself or unknown and are skipped without a
   * count, because one reply carries many parameters per channel.
   */
  private cameraInfoReport(stationId: string, reports: ParamReport[]): void {
    if (!this.accessories.hasStation(stationId)) return;
    const taken = this.cameraChannels(stationId),
      latest = new Map<string, Map<number, string>>(),
      changed = new Set<string>();
    for (const report of reports) {
      const id = this.accessories.byChannel(stationId, report.channel, taken);
      if (id === undefined || id === 'ambiguous') continue;
      if (this.accessories.category(id) !== 'entry_sensor') {
        // ha-eufy-cam#286: only the types of a keypad. Its values and readings
        // arrive through deviceParams, where an encoded entry overrides a plain one.
        this.accessories.parameterType(id, 'camera_info', report.type);
        continue;
      }
      // ha-eufy-cam#306: this reply is an entry sensor's only device information.
      this.accessories.parameter(id, 'camera_info', report.type, report.value);
      // The last value of each type wins, as the Station merges a device in the
      // wire, so an encoded entry overrides a plain one without an intermediate change.
      const values = latest.get(id) ?? new Map<number, string>();
      latest.set(id, values.set(report.type, report.value));
    }
    for (const [id, values] of latest)
      for (const [type, raw] of values) {
        const name = readingName('entry_sensor', type);
        const value = name && readingValue('entry_sensor', name, raw);
        if (!name || value === undefined) continue;
        this.accessories.count('camera_info');
        if (this.accessories.observe(id, name, value, 'p2p') === 'changed') changed.add(id);
      }
    for (const id of changed) this.emitAccessory(id);
  }
  /** ha-eufy-cam#275: the legacy entry sensor notification (1550), keyed by channel. */
  private sensorStatus(stationId: string, channel: number, status: unknown): void {
    if (!this.accessories.hasStation(stationId)) return;
    const id = this.accessories.byChannel(stationId, channel, this.cameraChannels(stationId));
    if (id === undefined || id === 'ambiguous' || this.accessories.category(id) !== 'entry_sensor')
      return this.accessories.count('unknown_channel');
    const value = readingValue('entry_sensor', 'open', status);
    if (value === undefined) return;
    this.accessories.count('sensor_status');
    if (this.accessories.observe(id, 'open', value, 'p2p') === 'changed') this.emitAccessory(id);
  }
  /** ha-eufy-cam#275: device information for an admitted keypad in this station's wire. */
  private deviceParams(stationId: string, id: string, params: RawValues): void {
    if (this.accessories.stationOf(id) !== stationId) return;
    const category = this.accessories.category(id)!;
    let changed = false;
    for (const [type, param] of Object.entries(params)) {
      // ha-eufy-cam#286: this path also carries the reply's encoded entries
      // and single parameter notifications, which cameraInfoReport never sees.
      if (param?.source === 'p2p') this.accessories.parameter(id, 'camera_info', type, param.value);
      const name = readingName(category, Number(type));
      if (!name || param?.source !== 'p2p') continue;
      const value = readingValue(category, name, param.value);
      if (value === undefined) continue;
      this.accessories.count('camera_info');
      if (this.accessories.observe(id, name, value, 'p2p') === 'changed') changed = true;
    }
    if (changed) this.emitAccessory(id);
  }
  /**
   * ha-eufy-cam#275: a push that names an admitted accessory never reaches
   * detections or the vendored handlers. Only a door sensor push for an entry
   * sensor from its own, available HomeBase sets a reading.
   */
  private accessoryPush(message: PushMessage): void {
    const id = message.device_sn,
      stationId = this.accessories.stationOf(id);
    if (
      this.accessories.category(id) !== 'entry_sensor' ||
      message.event_type !== CusPushEvent.DOOR_SENSOR ||
      !stationId ||
      message.station_sn !== stationId ||
      !this.stations.has(stationId) ||
      this.failures.has(stationId) ||
      typeof message.sensor_open !== 'boolean'
    )
      return;
    const outcome = this.accessories.observe(
      id,
      'open',
      message.sensor_open,
      'push',
      message.event_time,
    );
    this.accessories.count(outcome === 'late' ? 'conflicts' : 'push_door_sensor');
    if (outcome === 'changed') this.emitAccessory(id);
  }
  private station(id: string): Station {
    const failure = this.failures.get(id);
    if (failure) throw new EufyError(failure);
    const station = this.stations.get(id);
    if (!station) throw new EufyError('unknown_station');
    return station;
  }
  private camera(id: string, feature?: CameraMediaFeature): ProtocolDevice {
    const failure = this.failures.get(id);
    if (failure) throw new EufyError(failure);
    const camera = this.cameras.get(id);
    if (!camera) throw new EufyError('unknown_camera');
    // ha-eufy-cam#175: no recording request with evidence exists on the experimental
    // standalone route.
    if (feature === 'recordings' && this.standalone.has(id))
      throw new EufyError('standalone_recordings_unverified');
    if (feature && !this.hasMedia(id, feature)) throw new EufyError('camera_media_unverified');
    return camera;
  }
  /** ha-eufy-cam#229, #431: an admitted T8170 or T8425 under a HomeBase 3. Never the standalone route. */
  private presetCamera(id: string): ProtocolDevice {
    const camera = this.camera(id);
    const raw = this.raw.get(id);
    if (this.standalone.has(id) || !hasCameraPresets(raw, this.raw.get(this.ownerOf(raw) ?? '')))
      throw new EufyError('operation_outside_hardware_scope');
    return camera;
  }
  /** Only the exact profile's admitted routes can send a step (ha-eufy-cam#535). */
  private panTiltCamera(id: string): ProtocolDevice {
    const camera = this.camera(id);
    const raw = this.raw.get(id);
    const route = this.onRoute(id, raw && exactDeviceProfile(raw)?.panTilt);
    if (
      route === undefined ||
      (route === 'h3' && !hasCameraPanTilt(raw, this.raw.get(this.ownerOf(raw) ?? '')))
    )
      throw new EufyError('operation_outside_hardware_scope');
    return camera;
  }
  /**
   * ha-eufy-cam#434 and #431: an admitted T8170, T8160, T8213, T8214, T8425 or
   * T8W11C under a HomeBase 3. Never the standalone route.
   */
  private talkbackCamera(id: string): ProtocolDevice {
    const camera = this.camera(id);
    const raw = this.raw.get(id);
    if (this.standalone.has(id) || !hasCameraTalkback(raw, this.raw.get(this.ownerOf(raw) ?? '')))
      throw new EufyError('operation_outside_hardware_scope');
    return camera;
  }
  /**
   * ha-eufy-cam#360, #475: an admitted T8425 or T8600 under a HomeBase 3. Never the
   * standalone route.
   */
  private lightCamera(id: string): ProtocolDevice {
    const camera = this.camera(id);
    const raw = this.raw.get(id);
    if (this.standalone.has(id) || !hasCameraLight(raw, this.raw.get(this.ownerOf(raw) ?? '')))
      throw new EufyError('operation_outside_hardware_scope');
    return camera;
  }
  /**
   * ha-eufy-cam#396, #488: an admitted camera switch profile on one of its own
   * routes: an admitted T8114-Z, T8160, T8213, T8214, T8425, or T8400 or T8410 on
   * firmware 2.3.1.0 or later, under a HomeBase 3, or a T8400 or T8410 on the
   * experimental standalone route.
   */
  private enableCamera(id: string): ProtocolDevice {
    const camera = this.camera(id);
    const raw = this.raw.get(id);
    const form = this.switchForm(id);
    if (
      form === undefined ||
      (form !== 'standalone' && !hasCameraEnable(raw, this.raw.get(this.ownerOf(raw) ?? '')))
    )
      throw new EufyError('operation_outside_hardware_scope');
    if (raw && exactDeviceProfile(raw)?.reportedEnable) {
      const owner = this.raw.get(raw.parent_sn);
      if (
        !owner ||
        !this.canConfigure?.(owner, raw) ||
        this.staleSettingRoutes.has(id) ||
        this.settingChannelConflicts.has(id) ||
        this.enabledState(id) === null ||
        camera.getStationSerial() !== owner.device_sn ||
        camera.getChannel() !== raw.device_channel ||
        !Number.isInteger(raw.device_channel) ||
        raw.device_channel < 0 ||
        raw.device_channel >= Station.CHANNEL
      )
        throw new EufyError('operation_outside_hardware_scope');
    }
    return camera;
  }
  private switchCameras(stationId: string): Map<string, HomeBase2SwitchReport> {
    const rows = new Map<string, HomeBase2SwitchReport>();
    const owner = this.raw.get(stationId);
    if (!isHomeBase2(owner) || !this.stations.has(stationId)) return rows;
    for (const [id, camera] of this.cameras) {
      const row = this.raw.get(id);
      if (
        !row ||
        !homeBase2Pair(row, owner) ||
        camera.getStationSerial() !== stationId ||
        this.failures.has(id)
      )
        continue;
      rows.set(id, {
        channel: row.device_channel,
        sample: null,
        receivedAt: null,
        status: row.main_sw_version === '3.0.8.6' ? 'no_reply' : 'other_firmware',
        99904: null,
        1035: null,
        2001: null,
      });
    }
    return rows;
  }
  /** Scan the full reply independently of the bounded general parameter list.
   * Keep only the three candidates. Encoded values follow plain values. */
  private observeHomeBase2Switches(stationId: string, info: CmdCameraInfoResponse): void {
    const rows = this.switchCameras(stationId);
    const channels = new Map<number, HomeBase2SwitchReport>();
    const sample = ++this.switchSample,
      receivedAt = Date.now();
    for (const [id, row] of rows) {
      if (row.status === 'other_firmware') {
        rows.delete(id);
        continue;
      }
      Object.assign(row, { sample, receivedAt, status: 'observed' });
      channels.set(row.channel, row);
    }
    const add = (channel: number, type: number, value: unknown, encoded: boolean) => {
      const row = channels.get(channel);
      if (!row || (type !== 99904 && type !== 1035 && type !== 2001)) return;
      row[type] = encoded
        ? value === 'MA=='
          ? 0
          : value === 'MQ=='
            ? 1
            : 'other'
        : value === '0' || value === 0
          ? 0
          : value === '1' || value === 1
            ? 1
            : 'other';
    };
    for (const p of info.params) if (p) add(p.dev_type, p.param_type, p.param_value, false);
    if (Array.isArray(info.db_bypass_str))
      for (const p of info.db_bypass_str) if (p) add(p.channel, p.param_type, p.param_value, true);
    this.switchReports.set(stationId, rows);
  }
  homeBase2SwitchReports(stationId: string): HomeBase2SwitchReport[] | 'not_loaded' {
    if (!this.stations.has(stationId)) return 'not_loaded';
    const latest = this.switchReports.get(stationId);
    return [...this.switchCameras(stationId)].map(([id, row]) => ({ ...(latest?.get(id) ?? row) }));
  }
  /** A diagnostic download must never open or tear down a session. */
  async refreshHomeBase2Diagnostics(id: string, signal?: AbortSignal): Promise<StationState> {
    if (![...this.switchCameras(id).values()].some((row) => row.status !== 'other_firmware'))
      throw new EufyError('operation_outside_hardware_scope');
    const station = this.station(id);
    if (!station.isConnected() || !this.encryption.has(id))
      throw new EufyError('device_disconnected');
    if (
      this.commands.has(id) ||
      this.lives.has(id) ||
      this.starting.has(id) ||
      this.extraBusy(id) ||
      this.recordings.busy(id) ||
      this.connecting.has(id) ||
      this.guardRequests.has(id) ||
      this.diagnosticReads.has(station)
    )
      throw new EufyError('station_busy');
    this.diagnosticReads.add(station);
    try {
      await awaitEvent(
        station,
        'homebase2 camera info',
        () => {
          this.pendingDiagnosticReply.add(station);
          station.getCameraInfo();
        },
        () => true,
        AbortSignal.any([this.lifetime.signal, ...(signal ? [signal] : [])]),
        2500,
      );
      return this.state(id);
    } finally {
      this.diagnosticReads.delete(station);
    }
  }
  /** Only a preview-only owner returns camera IDs and types. Discovery already excluded ambiguous channels. */
  private previewCameras(stationId: string): ReadonlyMap<string, number> | undefined {
    const owner = this.raw.get(stationId);
    if (!isHomeBase2(owner)) return undefined;
    const types = new Map<string, number>();
    for (const [id, camera] of this.cameras) {
      const row = this.raw.get(id);
      if (
        row &&
        !this.failures.has(id) &&
        camera.getStationSerial() === stationId &&
        homeBase2Pair(row, owner)
      )
        types.set(id, row.device_type);
    }
    return types;
  }
  private readonly staleDetections = new Set<string>();
  // Discovery precedes lazy transport reload. Drop settling pushes on reparenting,
  // even when an intermediate inventory disappears before the next load.
  reconcileDetections(inventory: Inventory, discard: (id: string) => void): void {
    for (const [id, before] of this.raw) {
      const after = inventory.raw.get(id);
      const owner = this.raw.get(before.parent_sn);
      if (
        isStation(before) ||
        (!isHomeBase2(owner) &&
          inventory.owners.get(after?.parent_sn ?? '')?.transport !== 'h2-lan')
      )
        continue;
      if (
        inventory.relationships.get(id)?.kind !== 'station' ||
        connectionChanged(before, after) ||
        before.main_sw_version !== after?.main_sw_version ||
        connectionChanged(owner, inventory.raw.get(before.parent_sn))
      ) {
        this.staleDetections.add(id);
        this.refreshTimers.get(before.parent_sn)?.cameras?.delete(id);
        discard(id);
      }
    }
  }
  private homeBase2Detections(id: string): boolean {
    const row = this.raw.get(id);
    const owner = row && this.raw.get(row.parent_sn);
    return (
      !!row &&
      homeBase2Pair(row, owner) &&
      row.main_sw_version === '3.0.8.6' &&
      this.cameras.get(id)?.getStationSerial() === row.parent_sn &&
      this.stations.has(row.parent_sn) &&
      !this.failures.has(id) &&
      !this.failures.has(row.parent_sn)
    );
  }
  cameraCapabilities(id: string): import('./types.js').CameraCapabilities {
    const capability = (camera: () => ProtocolDevice) => {
      let reason: string | null = null;
      try {
        this.station(camera().getStationSerial());
      } catch (error) {
        reason = error instanceof EufyError ? error.code : 'device_initialization_failed';
      }
      return {
        available: reason === null,
        status: reason === null ? ('experimental' as const) : ('unsupported' as const),
        reason,
      };
    };
    const media = (feature: CameraMediaFeature) => capability(() => this.camera(id, feature));
    return {
      snapshot: media('snapshot'),
      live: media('live'),
      recordings: media('recordings'),
      ...(isHomeBase2(this.raw.get(this.raw.get(id)?.parent_sn ?? ''))
        ? {
            homeBase2Detections: capability(() => {
              if (!this.homeBase2Detections(id))
                throw new EufyError('operation_outside_hardware_scope');
              return this.camera(id);
            }),
          }
        : {}),
      recordingPreviews: capability(() => {
        const camera = this.camera(id);
        if (!this.previewCameras(camera.getStationSerial())?.has(id))
          throw new EufyError('operation_outside_hardware_scope');
        return camera;
      }),
      recordingPlayback: capability(() => {
        const camera = this.camera(id);
        const stationId = camera.getStationSerial();
        const owner = this.raw.get(stationId),
          device = this.raw.get(id);
        if (
          !owner ||
          !device ||
          !this.previewCameras(stationId)?.has(id) ||
          !this.recordingService?.canPlayRecording(owner, device)
        )
          throw new EufyError('operation_outside_hardware_scope');
        return camera;
      }),
      presets: capability(() => this.presetCamera(id)),
      panTilt: capability(() => this.panTiltCamera(id)),
      talkback: capability(() => this.talkbackCamera(id)),
      light: capability(() => this.lightCamera(id)),
      enable: capability(() => this.enableCamera(id)),
    };
  }
  supportsEvent(id: string, type: string): boolean {
    const camera = this.cameras.get(id);
    if (
      !camera ||
      this.staleDetections.has(id) ||
      this.failures.has(id) ||
      this.failures.has(camera.getStationSerial())
    )
      return false;
    // H2 uses only classified pushes, never generic SDK device events.
    if (isHomeBase2(this.raw.get(camera.getStationSerial())))
      return type === 'notification' && this.homeBase2Detections(id);
    if (type === 'notification') return true;
    // Integrated products expose camera detections only, not lock/lid or parcel state.
    if (isIntegratedCamera(this.raw.get(id)!) && !['motion', 'person', 'ring'].includes(type))
      return false;
    const properties: Record<string, PropertyName> = {
      motion: PropertyName.DeviceMotionDetected,
      person: PropertyName.DevicePersonDetected,
      ring: PropertyName.DeviceRinging,
      vehicle: PropertyName.DeviceVehicleDetected,
      pet: PropertyName.DevicePetDetected,
      crying: PropertyName.DeviceCryingDetected,
      sound: PropertyName.DeviceSoundDetected,
      package_delivered: PropertyName.DevicePackageDelivered,
      package_stranded: PropertyName.DevicePackageStranded,
      package_taken: PropertyName.DevicePackageTaken,
      loitering: PropertyName.DeviceSomeoneLoitering,
      radar_motion: PropertyName.DeviceRadarMotionDetected,
      dog: PropertyName.DeviceDogDetected,
      dog_lick: PropertyName.DeviceDogLickDetected,
      dog_poop: PropertyName.DeviceDogPoopDetected,
    };
    const property = properties[type];
    return property !== undefined && camera.hasProperty(property);
  }
  /** ha-eufy-cam#185: the exact profile of this standalone owner allows push events. */
  standaloneEvents(id: string): boolean {
    const raw = this.raw.get(id);
    return (
      this.standalone.has(id) &&
      raw !== undefined &&
      exactDeviceProfile(raw)?.standaloneEvents === true
    );
  }
  private standaloneOwner(message: PushMessage): StandaloneOwner | undefined {
    const id = [message.device_sn, message.station_sn].find(
      (sn) => typeof sn === 'string' && this.standalone.has(sn),
    );
    const raw = id === undefined ? undefined : this.raw.get(id);
    if (id === undefined || !raw) return undefined;
    return {
      id,
      type: raw.device_type,
      events: this.standaloneEvents(id),
      available: this.supportsEvent(id, 'notification'),
      detects: (type) => this.supportsEvent(id, type),
    };
  }
  private homeBase2MissingCamera(message: PushMessage): boolean {
    const device = serial(message.device_sn),
      station = serial(message.station_sn);
    return (
      (device === '' || device === station) &&
      this.stations.has(station) &&
      isHomeBase2(this.raw.get(station)) &&
      (message.event_type === CusPushEvent.SECURITY || Camera.isCamera(message.type))
    );
  }
  private homeBase2Rejection(
    message: PushMessage,
    source: PushSource,
    child: WireDevice,
  ): UnroutedPush['rejection'] {
    if (source !== 'cloud') return 'unsupported_source';
    if (this.staleDetections.has(message.device_sn) || !this.homeBase2Detections(message.device_sn))
      return 'not_admitted';
    if (message.station_sn !== child.parent_sn) return 'owner_mismatch';
    if (message.type !== child.device_type) return 'invalid_type';
    if (message.channel !== undefined && message.channel !== child.device_channel)
      return 'channel_mismatch';
    if (message.h2Invalid) return message.h2Invalid;
    if (message.event_type !== CusPushEvent.SECURITY) return 'unsupported_code';
    if (!occurredAt(message.event_time)) return 'invalid_time';
    if (!homeBase2Identity(message)) return 'missing_identity';
    if (
      message.fetch_id !== undefined &&
      (!Number.isSafeInteger(message.fetch_id) || message.fetch_id <= 0)
    )
      return 'invalid_fetch_id';
    if (message.fetch_id === undefined && message.person_name) return 'person_without_fetch_id';
    return undefined;
  }
  /**
   * The event filter. A push naming an experimental standalone owner is decided
   * and counted here, and only its motion and person detections pass, to
   * Detections. Every other push gets acceptPush, uncounted.
   */
  filterPush(message: PushMessage, source: PushSource): boolean | 'motion' | 'person' {
    const child = this.raw.get(message.device_sn);
    if (child && !isStation(child) && isHomeBase2(this.raw.get(child.parent_sn))) {
      // vendor/src/http/device.ts Camera.processPushNotification and push/service.ts.
      // Keep the original SECURITY code and emit just the most specific detection.
      if (this.homeBase2Rejection(message, source, child)) return false;
      this.refreshSnapshots(child.parent_sn, new Set([message.device_sn]));
      return message.fetch_id === undefined ? 'motion' : 'person';
    }
    if (typeof message.device_sn === 'string' && this.accessories.has(message.device_sn)) {
      this.accessoryPush(message);
      return false;
    }
    const owner = this.standaloneOwner(message);
    if (!owner) return this.acceptPush(message);
    const decision = decideStandalonePush(owner, message);
    this.standalonePushes.record(decision, message, source);
    return decision.admitted;
  }
  /** Synchronous and without I/O. Counts since this transport was created. */
  standalonePushStatus(): StandalonePushObservation {
    return this.standalonePushes.snapshot();
  }
  acceptPush(message: PushMessage): boolean {
    if (this.homeBase2MissingCamera(message)) return false;
    // Standalone owners never pass here. filterPush admits their motion and person
    // pushes for Detections only, and this refusal keeps processPush away from the
    // vendored Station and camera handlers (guard mode, alarm, microSD,
    // loadEventImage, 10013) and refreshSnapshots.
    if (this.standalone.has(message.station_sn) || this.standalone.has(message.device_sn))
      return false;
    const raw = this.raw.get(message.device_sn);
    if (raw && !isStation(raw) && isHomeBase2(this.raw.get(raw.parent_sn))) return false;
    if (raw && isIntegratedCamera(raw) && pushEventType(message) === 'notification') return false;
    if (
      (!message.device_sn || message.device_sn === message.station_sn) &&
      this.stations.has(message.station_sn) &&
      !this.failures.has(message.station_sn)
    )
      return true;
    return (
      this.ownerOf(this.raw.get(message.device_sn)) === message.station_sn &&
      this.stations.has(message.station_sn) &&
      this.supportsEvent(message.device_sn, pushEventType(message))
    );
  }
  /**
   * ha-eufy-cam#283: a camera detection push that names an admitted HomeBase
   * camera as its own station is routed to that camera's HomeBase, when the
   * camera's profile allows it. Every other push is returned unchanged,
   * so a camera's own mode or microSD push never reaches the HomeBase.
   */
  routePush(message: PushMessage): PushMessage {
    const id = serial(message.device_sn);
    if (
      id === '' ||
      message.station_sn !== id ||
      this.standalone.has(id) ||
      pushEventType(message) === 'notification'
    )
      return message;
    const raw = this.raw.get(id);
    const owner = this.ownerOf(raw);
    if (
      !raw ||
      isStation(raw) ||
      deviceProfile(raw)?.selfNamedPushes !== true ||
      owner === undefined ||
      owner === id ||
      !this.stations.has(owner)
    )
      return message;
    return { ...message, station_sn: owner };
  }
  /**
   * ha-eufy-cam#283: the numbers-only record of a push that produced no
   * detection event. Undefined for a push that needs none: an accessory or
   * standalone push, which its own path reports, and a station push without a
   * camera detection code, such as a Guard Mode change.
   */
  unroutedPush(message: PushMessage, source: StandalonePushSource): UnroutedPush | undefined {
    const device = serial(message.device_sn),
      station = serial(message.station_sn);
    if (this.accessories.has(device) || this.standaloneOwner(message)) return undefined;
    const raw = device === '' ? undefined : this.raw.get(device);
    const camera = raw && !isStation(raw) ? raw : undefined;
    const owner = this.ownerOf(camera);
    const stationOnly = this.homeBase2MissingCamera(message);
    let reason: UnroutedPushReason;
    if (device === '' && station === '') reason = 'no_serial';
    else if (camera) {
      if (
        !this.cameras.has(device) ||
        this.failures.has(device) ||
        !owner ||
        this.failures.has(owner) ||
        !this.stations.has(owner)
      )
        reason = 'camera_unavailable';
      else reason = owner === station ? 'unsupported_event' : 'owner_mismatch';
    } else if ((device === '' || device === station) && this.stations.has(station)) {
      if (!stationOnly && pushEventType(message) === 'notification') return undefined;
      reason = 'station_detection';
    } else reason = 'unknown_device';
    return {
      reason,
      source,
      model: camera?.device_model ?? null,
      station:
        station === ''
          ? 'missing'
          : camera && station === owner
            ? 'owner'
            : station === device
              ? 'device'
              : this.stations.has(station)
                ? 'station'
                : 'unknown',
      ...(stationOnly || (camera && owner && isHomeBase2(this.raw.get(owner)))
        ? {
            rejection: camera
              ? this.homeBase2Rejection(message, source, camera)
              : ('missing_camera' as const),
            fields: (
              [
                'type',
                'event_type',
                'msg_type',
                'channel',
                'event_time',
                'event_session',
                'unique_id',
                'fetch_id',
              ] as const
            ).filter((key) => message[key] !== undefined),
          }
        : {}),
      pushType: pushInteger(message.type),
      eventCode: pushInteger(message.event_type),
      msgType: pushInteger(message.msg_type),
    };
  }
  /** A bounded notification may omit the last update for any channel.
   * Keep the accessory parser's limit and wait for fresh camera readings. */
  private invalidateSettings(id: string, station: Station) {
    if (this.stations.get(id) !== station || !this.settingSession(id) || this.standalone.has(id))
      return;
    for (const [serial, row] of this.raw) {
      if (serial !== id && row.parent_sn !== id) continue;
      const parameters = new Set(this.settingBindings(serial).map((b) => b.parameter));
      // A pending discovery may be about to introduce this switch. Its
      // earlier reading cannot override a truncated local notification.
      if (this.pendingSettings && row.device_model === 'T8213')
        parameters.add(CommandType.CMD_DOORBELL_DUAL_PACKAGE_GUARD_SWITCH);
      this.enablingRtsp.delete(serial);
      const address = this.endpoints.delete(serial);
      if (exactDeviceProfile(row)?.reportedEnable) this.observeEnabled(serial, null);
      if (!parameters.size && !address) continue;
      const state = this.settingState(serial);
      for (const parameter of parameters) state.invalidate(parameter);
      // A failed device has no public row. Keep invalidating its neighbours.
      if (this.failures.has(serial)) continue;
      if (serial === id) this.emit('station', this.state(id));
      else this.emit('device', this.device(serial));
    }
  }

  /** A 1829 report supersedes the last snapshot too. A truncated group
   * requires new camera info. */
  private settingReport(
    id: string,
    station: Station,
    channel: number,
    type: number,
    value?: string,
  ) {
    if (this.stations.get(id) !== station || !this.settingSession(id) || this.standalone.has(id))
      return;
    if (channel === Station.CHANNEL || channel === Station.CHANNEL_INDOOR) {
      if (!isStationSetting(type)) return;
      if (value) station.updateRawProperty(type, value, 'p2p');
      else {
        this.settingState(id).invalidate(type);
        this.emit('station', this.state(id));
      }
      return;
    }
    const serial = [...this.cameras].find(
      ([, camera]) => camera.getStationSerial() === id && camera.getChannel() === channel,
    )?.[0];
    if (!serial) return;
    // Camera status and power are prerequisites, not catalogue settings.
    // Short reports must also revoke a command that has not gone out yet.
    if (this.settingChannelConflicts.has(serial) || this.staleSettingRoutes.has(serial)) return;
    if (type === CommandType.CMD_GET_DEV_STATUS) {
      if (value && observedInteger(value, 5) !== null)
        this.cameraReport(id, station, serial, { [type]: { value, source: 'p2p' } });
      return;
    }
    const form = this.switchForm(serial);
    if (form && type === enableParameters[form]) {
      this.reportEnabled(id, serial, { [type]: { value: value ?? '', source: 'p2p' } });
      return;
    }
    const binding = this.settingBindings(serial).find((candidate) => candidate.parameter === type);
    // A T8213 can report Package Guarding after an unrecognized inventory
    // value. Even an invalid report supersedes an older pending inventory.
    // The catalogue checks the bit and metadata before exposing the switch.
    const packageGuard =
      type === CommandType.CMD_DOORBELL_DUAL_PACKAGE_GUARD_SWITCH &&
      this.raw.get(serial)?.device_model === 'T8213';
    if (!binding && !packageGuard) return;
    if (!value || (binding?.shared && type !== CommandType.CMD_SET_MOTION_DETECTION_TYPE_HB3)) {
      // Only a full camera report grants another grouped edit.
      this.settingState(serial).invalidate(type);
      if (binding?.setting.key === 'rtsp_stream') {
        this.enablingRtsp.delete(serial);
        this.endpoints.delete(serial);
      }
      this.emit('device', this.device(serial));
      return;
    }
    this.cameraReport(id, station, serial, { [type]: { value, source: 'p2p' } });
  }

  private cameraReport(id: string, station: Station, serial: string, params: RawValues) {
    const camera = this.cameras.get(serial);
    if (camera?.getStationSerial() !== id || this.stations.get(id) !== station) return;
    this.reportEnabled(id, serial, params);
    const before = this.settingBindings(serial).map((b) => b.setting);
    const authorized = this.settingSession(id);
    this.reportingSettings.set(serial, false);
    let changed = false;
    try {
      for (const [type, p] of Object.entries(params)) {
        if (authorized && p.source === 'p2p') {
          this.recordSettingReport(serial, Number(type));
        }
        camera.updateRawProperty(Number(type), p.value, p.source);
      }
      changed = this.reportingSettings.get(serial) === true;
    } finally {
      this.reportingSettings.delete(serial);
    }
    // Some reports change sibling fields without any decoded property event.
    const after = this.settingBindings(serial, authorized ? params : undefined).map(
      (b) => b.setting,
    );
    // A URL may arrive before the enable command's result. Only an
    // actual RTSP report can supersede it while the command is in flight.
    if (Object.hasOwn(params, CommandType.CMD_NAS_SWITCH)) {
      this.enablingRtsp.delete(serial);
      if (!after.some((s) => s.key === 'rtsp_stream' && s.value === true))
        this.endpoints.delete(serial);
    }
    if (changed || JSON.stringify(before) !== JSON.stringify(after))
      this.emit('device', this.device(serial));
  }

  private bind(station: Station): void {
    const id = station.getSerial();
    station.on('encryption ready', (_station, mode) => {
      if (this.stations.get(id) !== station || this.lifetime.signal.aborted) return;
      this.encryption.set(id, mode);
      if (!this.settingSession(id)) this.withdrawReportedPower(id);
      this.checkSession(id, station);
      // The encryption handshake can also run during a recording operation.
      // Leave storage to the idle maintenance round.
      this.emit('station', this.state(id));
    });
    station.on('rtsp url', (source, channel, input) => {
      if (source !== station || this.stations.get(id) !== station || !this.settingSession(id))
        return;
      const target = [...this.cameras].find(
        ([, d]) => d.getChannel() === channel && d.getStationSerial() === id,
      )?.[0];
      if (!target) return;
      const admission = this.settingBindings(target).find(
        (b) => b.setting.key === 'rtsp_stream',
      )?.setting;
      if (!admission || (!admission.value && !this.enablingRtsp.has(target))) return;
      if (!admission.writable) {
        // Discovery already switched the account grant to the new inventory.
        // On an unchanged route retain a fresh local address under that grant.
        // device() only exposes it once load() revalidates the device and host.
        const inventory = this.pendingSettings?.inventory;
        const owner = inventory?.raw.get(id),
          row = inventory?.raw.get(target);
        if (!owner || !row || !this.canConfigure?.(owner, row)) return;
      }
      const address = rtspEndpoint(input, station.getConnectedHost());
      if (address) this.endpoints.set(target, address);
      else this.endpoints.delete(target);
      this.emit('device', this.device(target));
    });
    station.on('storage info hb3', (source, channel, info) => {
      if (
        source !== station ||
        this.stations.get(id) !== station ||
        !this.settingSession(id) ||
        this.raw.get(id)?.device_model !== 'T8030' ||
        (channel !== 0 && channel !== Station.CHANNEL)
      )
        return;
      this.storage.set(id, homeBase3Storage(info));
      this.emit('station', this.state(id));
    });
    station.on('sd info ex', (source, status, total, free) => {
      if (
        source !== station ||
        this.stations.get(id) !== station ||
        !this.settingSession(id) ||
        !isHomeBase2(this.raw.get(id))
      )
        return;
      this.storage.set(id, homeBase2Storage(status, total, free));
      this.emit('station', this.state(id));
    });
    station.on('homebase2 camera info requested', () => {
      this.cameraInfoOutstanding.set(station, (this.cameraInfoOutstanding.get(station) ?? 0) + 1);
    });
    station.on('homebase2 camera info', (info) => {
      // Replies carry no request ID. Keep corroborating guard observations
      // until all possible senders have answered. A lost reply can cost an
      // extra read, but this count never gates a command or a new download.
      const left = (this.cameraInfoOutstanding.get(station) ?? 0) - 1;
      if (left > 0) this.cameraInfoOutstanding.set(station, left);
      else {
        this.cameraInfoOutstanding.delete(station);
        this.pendingDiagnosticReply.delete(station);
      }
      this.observeHomeBase2Switches(id, info);
    });
    station.on('close', () => {
      if (this.stations.get(id) !== station) return;
      this.encryption.delete(id);
      this.withdrawReportedPower(id);
      const changedCameras: string[] = [];
      for (const [target, state] of this.settingStates) {
        if (target !== id && this.raw.get(target)?.parent_sn !== id) continue;
        state.disconnect();
        const hadEndpoint = this.endpoints.delete(target);
        if (
          this.cameras.has(target) &&
          (hadEndpoint || this.settingBindings(target).some((b) => b.shared))
        )
          changedCameras.push(target);
      }
      this.storage.delete(id);
      this.storageRequested.delete(id);
      this.switchReports.delete(id);
      this.cameraInfoOutstanding.delete(station);
      this.pendingDiagnosticReply.delete(station);
      const refresh = this.refreshTimers.get(id);
      if (refresh?.cameras) {
        clearTimeout(refresh.timer);
        this.refreshTimers.delete(id);
      }
      // A query sent on a closed session gets no reply.
      this.latestQueries.delete(id);
      this.finishLive(id, { confirmed: false, reason: 'connection_lost' });
      this.emit('station', this.state(id));
      for (const target of changedCameras) this.emit('device', this.device(target));
      for (const accessory of this.accessories.close(id)) this.emitAccessory(accessory);
    });
    station.on('connection error', () =>
      this.emit('fault', new EufyError('device_connection_failed')),
    );
    station.on('property changed', () => this.emit('station', this.state(id)));
    let stationUpdatePending = false;
    station.on('parameter observed', (_s, type, value, source) => {
      // A standalone camera's own arming state is not admitted on its route.
      if (this.standalone.has(id)) return;
      // ha-eufy-cam#275: 6 (Off) is read on every HomeBase.
      if (source === 'p2p' && this.settingSession(id) && isStationSetting(type)) {
        const updated = this.recordSettingReport(id, type);
        // A first reading can equal the adapter default and cause no property
        // change. The observation arrives before the raw reading is stored.
        if (!stationUpdatePending && (updated || station.getRawProperty(type) !== value)) {
          stationUpdatePending = true;
          queueMicrotask(() => {
            stationUpdatePending = false;
            if (this.stations.get(id) === station && !this.lifetime.signal.aborted)
              this.emit('station', this.state(id));
          });
        }
      }
      const mode = observedGuardMode(value);
      if (source !== 'p2p' || mode === undefined) return;
      const state = this.observedModes.get(id) ?? {};
      const field =
        type === CommandType.CMD_SET_ARMING
          ? 'guard'
          : type === CommandType.CMD_GET_ALARM_MODE
            ? 'current'
            : undefined;
      if (!field || state[field] === mode) return;
      state[field] = mode;
      this.observedModes.set(id, state);
      this.emit('station', this.state(id));
    });
    station.on('invalid parameter', (source, channel, type) => {
      if (source === station) this.settingReport(id, station, channel, type);
    });
    station.on('param report', (source, reports, truncated) => {
      if (source !== station) return;
      if (truncated) this.invalidateSettings(id, station);
      else
        for (const { channel, type, value } of reports)
          this.settingReport(id, station, channel, type, value);
      this.countLightReports(id, 'hub_notify', reports);
      this.paramReport(id, reports);
    });
    station.on('camera info params', (_s, reports) => {
      this.countLightReports(id, 'camera_info', reports);
      this.cameraInfoReport(id, reports);
    });
    station.on('floodlight manual switch', (_s, channel, enabled) => {
      const camera = this.countLightReport(id, 'data', channel, enabled);
      if (camera !== undefined && typeof enabled === 'boolean')
        this.reportLight(camera, enabled, true);
    });
    station.on('sensor status', (_s, channel, status) => this.sensorStatus(id, channel, status));
    station.on('raw device property changed', (serial, params) => {
      if (this.accessories.has(serial)) return this.deviceParams(id, serial, params);
      this.cameraReport(id, station, serial, params);
    });
    station.on('runtime state', (_s, channel, battery) => {
      const camera = [...this.cameras.values()].find(
        (c) => c.getStationSerial() === id && c.getChannel() === channel,
      );
      if (camera?.hasProperty(PropertyName.DeviceBattery) && observedInteger(battery, 100) !== null)
        camera.updateRawProperty(CommandType.CMD_GET_BATTERY, String(battery), 'p2p');
    });
    // ha-eufy-cam#293: the protocol layer asks for the latest rows itself when a
    // session opens. Counting only, so a failure here never touches the connection.
    station.on('connect', () => {
      try {
        if (station.hasCommand(CommandName.StationDatabaseQueryLatestInfo))
          this.rememberQuery(id, 'connect');
      } catch {
        /* ignored */
      }
    });
    station.on('database query latest', (_s, code, rows) => {
      const trigger = this.replyTrigger(id);
      this.snapshotRefresh.reply(trigger, code === 0);
      if (code === 0) this.latest(id, rows, trigger);
    });
    station.on('image download', (_s, path, data) => {
      this.settleImages(id, path, data);
      if (
        data.length < 3 ||
        data.length > 5_000_000 ||
        data[0] !== 255 ||
        data[1] !== 216 ||
        data[2] !== 255
      )
        return;
      for (const [cameraId, cover] of this.covers)
        if (cover === path && this.ownerOf(this.raw.get(cameraId)) === id) {
          const snapshot: Snapshot = {
            deviceId: cameraId,
            // ha-eufy-cam#550: the T8010 also sends snapshots with the size of a smaller picture.
            data: isHomeBase2(this.raw.get(id)) ? previewThumbnail(data) : data,
            mime: 'image/jpeg',
            receivedAt: new Date().toISOString(),
          };
          this.snapshots.set(cameraId, snapshot);
          this.emit('snapshot', snapshot);
        }
    });
    station.on('command result', (_s, result) => {
      const live = this.lives.get(id);
      if (
        !live ||
        result.channel !== live.channel ||
        result.command_type !== CommandType.CMD_STOP_REALTIME_MEDIA
      )
        return;
      if (result.return_code !== 0) {
        this.finishLive(id, { confirmed: false, reason: 'connection_lost' });
        void station.close();
        return;
      }
      live.acknowledged = true;
      if (live.stopped) this.finishLive(id, { confirmed: true, reason: 'device' });
    });
    station.on('livestream stop', (_s, channel) => {
      const live = this.lives.get(id);
      if (!live || channel !== live.channel) return;
      live.stopped = true;
      // Upstream emits this locally as soon as STOP is sent. Wait for device ACK.
      if (live.acknowledged) this.finishLive(id, { confirmed: true, reason: 'device' });
    });
    station.on('livestream error', () => {
      this.finishLive(id, { confirmed: false, reason: 'connection_lost' });
    });
    station.on('push notification', (_s, message) => this.emit('push', message));
  }
  /** An admitted camera of this station with snapshot media, whose rows are read and counted. */
  private refreshable(id: string, stationId: string): boolean {
    return (
      this.cameras.has(id) &&
      this.ownerOf(this.raw.get(id)) === stationId &&
      this.hasMedia(id, 'snapshot')
    );
  }
  private latest(
    stationId: string,
    rows: DatabaseQueryLatestInfo[],
    trigger: SnapshotQueryTrigger,
  ): void {
    const seen = new Set<string>();
    for (const row of rows) {
      if (!this.refreshable(row.device_sn, stationId)) continue;
      const id = row.device_sn,
        model = this.raw.get(id)?.device_model;
      seen.add(id);
      // ha-eufy-cam#293: counted, never acted on. Only a HomeBase path is fetched.
      const change = eventCountChange(this.eventCounts.get(id), row.event_count);
      if (change !== 'unavailable') this.eventCounts.set(id, row.event_count);
      if (!('crop_local_path' in row)) {
        const cloud = typeof row.crop_cloud_path === 'string' && row.crop_cloud_path !== '';
        this.snapshotRefresh.row(model, trigger, cloud ? 'cloud_path_only' : 'no_path', change);
        continue;
      }
      const path = row.crop_local_path as unknown;
      // The protocol layer makes a row without a crop_hb3_path field a HomeBase
      // row without a path, and drops its cloud path.
      if (path === undefined || path === null) {
        this.snapshotRefresh.row(model, trigger, 'path_absent', change);
        continue;
      }
      if (typeof path !== 'string' || !path || path.length > 2048) {
        this.snapshotRefresh.row(model, trigger, 'invalid_path', change);
        continue;
      }
      if (this.covers.get(id) === path && this.snapshots.has(id)) {
        this.snapshotRefresh.row(model, trigger, 'unchanged_path', change);
        continue;
      }
      this.snapshotRefresh.row(model, trigger, 'homebase_path', change);
      this.covers.set(id, path);
      // Before the request, because a reply may arrive while it is sent.
      this.expectImage(id, path);
      try {
        this.station(stationId).downloadImage(path);
      } catch (error) {
        this.forgetImage(id);
        throw error;
      }
    }
    for (const id of this.cameras.keys())
      if (!seen.has(id) && this.refreshable(id, stationId))
        this.snapshotRefresh.row(this.raw.get(id)?.device_model, trigger, 'no_row', 'unavailable');
  }
  /** ha-eufy-cam#293: count the camera's picture download once, by reply or after 15 seconds. */
  private expectImage(id: string, path: string): void {
    const model = this.raw.get(id)?.device_model;
    const current = this.pendingImages.get(id);
    if (current && current.path !== path) {
      this.forgetImage(id);
      this.snapshotRefresh.download(model, 'superseded');
    }
    // A repeated request for the same path waits for one reply, 15 seconds from the last request.
    const pending: { path: string; timer?: NodeJS.Timeout } =
      current?.path === path ? current : { path };
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      if (this.pendingImages.get(id) !== pending || this.lifetime.signal.aborted) return;
      this.pendingImages.delete(id);
      this.snapshotRefresh.download(model, 'no_reply');
    }, IMAGE_REPLY_MS);
    pending.timer.unref();
    this.pendingImages.set(id, pending);
  }
  private forgetImage(id: string): void {
    const pending = this.pendingImages.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingImages.delete(id);
  }
  /** ha-eufy-cam#293: the outcome of each requested download this reply answers. Counts only. */
  private settleImages(stationId: string, path: unknown, data: unknown): void {
    for (const [id, pending] of this.pendingImages) {
      if (pending.path !== path || this.ownerOf(this.raw.get(id)) !== stationId) continue;
      this.forgetImage(id);
      const image = Buffer.isBuffer(data) ? data : undefined;
      let outcome: SnapshotDownloadOutcome;
      if (!image || image.length < 3 || image[0] !== 255 || image[1] !== 216 || image[2] !== 255)
        outcome = 'not_jpeg';
      else if (image.length > 5_000_000) outcome = 'too_large';
      else outcome = this.covers.get(id) === path ? 'kept' : 'superseded';
      this.snapshotRefresh.download(this.raw.get(id)?.device_model, outcome);
    }
  }
  /** ha-eufy-cam#293: synchronous, no I/O. Counts since this transport was created. */
  snapshotRefreshStatus(): SnapshotRefreshObservation {
    return this.snapshotRefresh.snapshot();
  }
  /**
   * ha-eufy-cam#360: counts a parameter 1400 per report. Since ha-eufy-cam#388
   * the last on or off value per light camera in one update sets its state, as
   * the Station merges a reply, so an encoded entry overrides a plain one. A
   * report never settles a light command, which waits for its own result.
   */
  private countLightReports(stationId: string, route: LightReportRoute, reports: ParamReport[]) {
    const latest = new Map<string, boolean>();
    for (const report of reports)
      if (report.type === CommandType.CMD_SET_FLOODLIGHT_MANUAL_SWITCH) {
        const value = lightValue(report.value);
        const camera = this.countLightReport(stationId, route, report.channel, value);
        if (camera !== undefined && value !== undefined) latest.set(camera, value);
      }
    for (const [camera, on] of latest) this.reportLight(camera, on, route !== 'camera_info');
  }
  /**
   * Counts one report and returns the light camera whose state it sets: the
   * only camera of this HomeBase on that channel, with the light profile.
   */
  private countLightReport(
    stationId: string,
    route: LightReportRoute,
    channel: unknown,
    value: boolean | undefined,
  ): string | undefined {
    if (!Number.isSafeInteger(channel)) return undefined;
    // By the exact profile, not the current admission, so a report still names
    // the T8425 while its owner firmware or session keeps the switch unavailable.
    let target: LightReportTarget = 'no_camera';
    const named: string[] = [];
    for (const [id, camera] of this.cameras) {
      if (camera.getStationSerial() !== stationId || camera.getChannel() !== channel) continue;
      named.push(id);
      const raw = this.raw.get(id);
      if (target !== 'light_camera')
        target = raw && exactDeviceProfile(raw)?.light === true ? 'light_camera' : 'other_camera';
    }
    this.lightReports.record(route, target, channel as number, value);
    // Two cameras on one channel leave the report without an owner.
    return target === 'light_camera' && named.length === 1 ? named[0] : undefined;
  }
  /** ha-eufy-cam#388: a HomeBase report of a light camera's state. */
  private reportLight(id: string, on: boolean, unsolicited: boolean): void {
    if (unsolicited) this.lightReportedAt.set(id, ++this.lightSequence);
    // A reply that changes the value may predate a pending send, so the value
    // no longer comes from a newer report.
    else if ((this.lights.get(id) ?? null) !== on) this.lightReportedAt.delete(id);
    this.lightState(id, on);
  }
  /** ha-eufy-cam#388: sets a light camera's state and emits its device row on a change. */
  private lightState(id: string, on: boolean | null): void {
    // An absent entry is unknown, like null.
    if ((this.lights.get(id) ?? null) === on) return;
    this.lights.set(id, on);
    let device: Device;
    try {
      device = this.device(id);
    } catch {
      return;
    }
    this.emit('device', device);
  }
  /**
   * ha-eufy-cam#396: the enabled parameter of a camera with the camera switch
   * in its connection owner's device information. Every reply carries it, also
   * without a change, so a change made elsewhere shows with the next reply. A
   * value that reads as neither on nor off makes the state unknown, because
   * the camera's state may have changed in a form this client cannot read. A
   * reply without the parameter changes nothing. The vendored
   * Station names the first camera on the reply's channel, so a channel that
   * two cameras of this owner share leaves the report without a camera, as for
   * the light (ha-eufy-cam#388).
   */
  private reportEnabled(stationId: string, id: string, params: RawValues): void {
    const form = this.switchForm(id);
    if (!form) return;
    const row = this.raw.get(id);
    if (
      row &&
      exactDeviceProfile(row)?.reportedEnable &&
      (!this.settingSession(stationId) ||
        this.staleSettingRoutes.has(id) ||
        this.settingChannelConflicts.has(id))
    )
      return;
    const channel = this.cameras.get(id)!.getChannel();
    let named = 0;
    for (const camera of this.cameras.values())
      if (camera.getStationSerial() === stationId && camera.getChannel() === channel) named++;
    if (named !== 1) return;
    const param = params[enableParameters[form]];
    if (param?.source !== 'p2p') return;
    this.observeEnabled(id, enabledValue(form, param.value));
  }
  private observeEnabled(id: string, enabled: boolean | null): void {
    const pending = this.pendingCameraSwitches.get(id);
    if (pending) pending.reported = true;
    this.enableState(id, enabled);
  }
  /** ha-eufy-cam#360: synchronous, no I/O. Counts since this transport was created. */
  lightReportStatus(): LightReportObservation {
    return this.lightReports.snapshot();
  }
  /** Ask a station for its latest event rows and remember why, for the reply's counts. */
  private queryLatest(id: string, station: Station, trigger: SnapshotQueryTrigger): void {
    const entry = this.rememberQuery(id, trigger);
    try {
      station.databaseQueryLatestInfo();
    } catch (error) {
      const queue = this.latestQueries.get(id);
      queue?.splice(queue.indexOf(entry) >>> 0, 1);
      throw error;
    }
  }
  private rememberQuery(id: string, trigger: SnapshotQueryTrigger) {
    const queue = this.latestQueries.get(id) ?? [];
    const entry = { trigger, at: performance.now() };
    queue.push(entry);
    if (queue.length > LATEST_QUERIES) queue.shift();
    this.latestQueries.set(id, queue);
    return entry;
  }
  /** The oldest query still waiting for its reply. Queries without a reply after 15 seconds are dropped. */
  private replyTrigger(id: string): SnapshotQueryTrigger {
    const queue = this.latestQueries.get(id) ?? [];
    const now = performance.now();
    for (let head = queue[0]; head && now - head.at > LATEST_REPLY_MS; head = queue[0])
      queue.shift();
    return queue.shift()?.trigger ?? 'connect';
  }
  async connect(
    id: string,
    signal?: AbortSignal,
    onProgress?: (progress: StationConnectionProgress) => void,
    onLookup?: (observation: StationLookupObservation) => void,
    onKeySetup?: (observation: StationKeySetupObservation) => void,
  ): Promise<void> {
    if (this.state(id).connected) return;
    if (this.connecting.has(id)) throw new EufyError('connection_busy');
    const station = this.station(id);
    // Each stage is reported once, in the order observed. A consumer's failure
    // never alters the connection.
    const started = performance.now();
    const seen = new Set<StationConnectionStage>();
    const mark = (stage: StationConnectionStage) => {
      if (!onProgress || seen.has(stage)) return;
      seen.add(stage);
      try {
        const progress: StationConnectionProgress = {
          stage,
          elapsedMs: Math.min(3_600_000, Math.max(0, Math.round(performance.now() - started))),
        };
        if (stage === 'lookup') progress.inventoryAddress = this.stationAddresses.get(id) === true;
        onProgress(progress);
      } catch {
        // Ignored by contract. Progress never alters the connection.
      }
    };
    // An attempt that reached its lookup reads the session's lookup observation
    // once, when it ends and before a failed attempt closes the session.
    let lookup: 'reached' | 'started' | undefined;
    // Every other account row counts, also one that discovery or load did not admit.
    const others = this.accountRows.filter((row) => row.device_sn !== id);
    const observe = () => {
      if (!lookup || !onLookup) return;
      try {
        // An attempt cancelled before its session started observed nothing.
        const observed = lookup === 'started' ? station.getLookupObservation() : undefined;
        onLookup(this.lookupObservation(id, others, observed));
      } catch {
        // Ignored by contract. The observation never alters the connection.
      }
    };
    // An attempt whose session opened reads the session's key setup observation
    // once, when it ends and before a failed attempt closes the session.
    let sessionOpened = false;
    const keySetup = () => {
      if (!sessionOpened || !onKeySetup) return;
      try {
        const observed = station.getKeySetupObservation();
        if (observed) onKeySetup({ ...observed });
      } catch {
        // Ignored by contract. The observation never alters the connection.
      }
    };
    const found = () => mark('station_found');
    const opened = () => {
      sessionOpened = true;
      mark('session_open');
    };
    let sessionError: unknown;
    try {
      station.on('station found', found);
      station.on('connect', opened);
      const operation = this.wait(
        station,
        'encryption ready',
        () => {
          lookup = 'reached';
          mark('lookup');
          // A consumer may cancel from its lookup callback. Then no session
          // starts that the close below would race.
          if (signal?.aborted || this.lifetime.signal.aborted) return;
          lookup = 'started';
          try {
            // The session compares each lookup reply with the other rows' DIDs
            // as it arrives and keeps only counts.
            station.setLookupAccountDids(
              new Set(
                others.flatMap((row) =>
                  typeof row.p2p_did === 'string' && row.p2p_did ? [row.p2p_did] : [],
                ),
              ),
            );
          } catch {
            // Observation only. It never alters the connection.
          }
          void station.connect().catch((error) => {
            sessionError = error;
            station.emit('connection error', station, new Error('Connection failed'));
          });
        },
        (_s, mode) => mode,
        signal,
        20000,
      ).then(() => mark('encryption_ready'));
      this.connecting.set(id, operation);
      try {
        await operation;
      } catch (error) {
        observe();
        keySetup();
        await station.close();
        throw sessionFailure(error, sessionError);
      }
      observe();
      keySetup();
    } finally {
      station.off('station found', found);
      station.off('connect', opened);
      this.connecting.delete(id);
    }
  }
  /** The public lookup observation of an ended attempt, without identifiers or addresses. */
  private lookupObservation(
    id: string,
    others: WireDevice[],
    observed: StationLookupObservation | undefined,
  ): StationLookupObservation {
    const observation: StationLookupObservation = observed ?? {
      rounds: 0,
      broadcastTargets: 0,
      broadcastEnabled: false,
      sendErrors: 0,
      datagrams: 0,
      otherHeaders: 0,
      ownReplies: 0,
      accountReplies: 0,
      foreignReplies: 0,
      nearReplies: 0,
      inventoryReply: 'none',
    };
    const address = this.sessionAddresses.get(id);
    if (address === undefined) return { ...observation };
    const onSubnet = hostSubnetContains(address);
    return {
      ...observation,
      ...(onSubnet === undefined ? {} : { inventoryAddressOnSubnet: onSubnet }),
      inventoryAddressShared: others.some((row) => lanAddress(row) === address),
    };
  }
  async snapshot(id: string, signal?: AbortSignal): Promise<Snapshot> {
    const camera = this.camera(id, 'snapshot');
    await this.connect(camera.getStationSerial(), signal);
    const existing = this.snapshots.get(id);
    if (existing) return { ...existing, data: Buffer.from(existing.data) };
    return this.wait(
      this,
      'snapshot',
      () => {
        const owner = camera.getStationSerial();
        this.queryLatest(owner, this.station(owner), 'request');
      },
      (snapshot) => (snapshot.deviceId === id ? snapshot : undefined),
      signal,
      15000,
    );
  }
  private wait<T>(
    source: EventEmitter,
    event: string,
    issue: () => void,
    accept: (...args: any[]) => T | undefined,
    signal?: AbortSignal,
    timeout = 15000,
  ): Promise<T> {
    const abort = AbortSignal.any([this.lifetime.signal, ...(signal ? [signal] : [])]);
    return awaitEvent(source, event, issue, accept, abort, timeout);
  }
  async startLive(
    id: string,
    signal?: AbortSignal,
    maxDurationMs?: number,
    onProgress?: (progress: LiveStartProgress) => void,
    onFrameTiming?: (timing: LiveFrameTiming) => void,
  ): Promise<LiveStream> {
    const progress = new LiveStartObserver(onProgress);
    const bound = this.liveBound(maxDurationMs);
    const camera = this.camera(id, 'live'),
      stationId = camera.getStationSerial(),
      station = this.station(stationId),
      channel = camera.getChannel(),
      key = this.liveKey(stationId, channel);
    if (this.commands.has(stationId) || this.recordings.busy(stationId))
      throw new EufyError('station_busy');
    if (this.extraLives.has(key) || this.extraStarting.has(key))
      throw new EufyError('station_busy');
    // With concurrency enabled every live stream gets its own session, so the
    // primary session stays free for control, snapshots and recordings. With
    // the default limit of 1 the single stream uses the primary session. An
    // experimental standalone camera always uses its one primary session.
    if (this.liveLimit > 1 && !this.standalone.has(stationId)) {
      if (this.liveCount(stationId) >= this.liveLimit) throw new EufyError('station_busy');
      return this.startExtraLive(id, camera, stationId, bound, progress, signal, onFrameTiming);
    }
    if (this.lives.has(stationId) || this.starting.has(stationId))
      throw new EufyError('station_busy');
    this.starting.set(stationId, channel);
    const operation = this.openLive(
      id,
      camera,
      stationId,
      station,
      bound,
      progress,
      signal,
      onFrameTiming,
    );
    this.pendingStarts.add(operation);
    try {
      return await operation;
    } finally {
      this.starting.delete(stationId);
      this.pendingStarts.delete(operation);
    }
  }
  private async openLive(
    id: string,
    camera: ProtocolDevice,
    stationId: string,
    station: Station,
    bound: number,
    progress: LiveStartObserver,
    signal?: AbortSignal,
    onFrameTiming?: (timing: LiveFrameTiming) => void,
  ): Promise<LiveStream> {
    let issued = false;
    let unwatch = () => {};
    try {
      await this.connect(stationId, signal);
      progress.mark('session_ready');
      unwatch = progress.watch(station, camera.getChannel());
      return await this.wait(
        station,
        'livestream start',
        () => {
          issued = true;
          progress.mark('start_issued');
          station.startLivestream(camera);
        },
        (_s, channel, metadata: StreamMetadata, video: Readable, audio: Readable) => {
          if (channel !== camera.getChannel()) return undefined;
          progress.mark('metadata');
          let finish!: (result: StreamStop) => void;
          const ended = new Promise<StreamStop>((resolve) => {
            finish = resolve;
          });
          const handle: LiveStream = {
            id: randomUUID(),
            deviceId: id,
            get metadata() {
              return mediaMetadata(metadata);
            },
            video,
            audio,
            ended,
            stop: () => (this.lives.get(stationId)?.handle === handle ? this.stopLive(id) : ended),
          };
          const active: ActiveLive = {
            channel,
            handle,
            finish,
            acknowledged: false,
            stopped: false,
            timer: setTimeout(() => void this.stopLive(id).catch(() => {}), bound),
          };
          const abort = () => {
            if (this.lives.get(stationId)?.handle === handle)
              void this.stopLive(id).catch(() => {});
          };
          active.abort = () => {
            signal?.removeEventListener('abort', abort);
            video.off('error', abort);
            audio.off('error', abort);
          };
          signal?.addEventListener('abort', abort, { once: true });
          video.once('error', abort);
          audio.once('error', abort);
          this.lives.set(stationId, active);
          tapLiveFrames(video, audio, onFrameTiming);
          return handle;
        },
        signal,
        20000,
      );
    } catch (error) {
      if (issued) {
        // Cancellation ends the caller's wait, but still owns device cleanup.
        // A fresh bounded signal lets STOP finish during caller cancellation
        // and shutdown. Disposal waits for this operation before closing UDP.
        try {
          await this.confirmStop(station, camera, new AbortController().signal);
          this.emit('live-stop', { deviceId: id, confirmed: true, reason: 'device' });
        } catch {
          this.emit('live-stop', { deviceId: id, confirmed: false, reason: 'connection_lost' });
          await station.close();
        }
      }
      throw error;
    } finally {
      unwatch();
    }
  }
  private async confirmStop(
    station: Station,
    camera: ProtocolDevice,
    signal: AbortSignal,
  ): Promise<void> {
    await awaitEvent(
      station,
      'command result',
      () => station.stopLivestream(camera, true),
      (_s, result: CommandResult) => {
        if (
          result.command_type !== CommandType.CMD_STOP_REALTIME_MEDIA ||
          result.channel !== camera.getChannel()
        )
          return undefined;
        if (result.return_code !== 0) throw new EufyError('stop_rejected', result.return_code);
        return true;
      },
      signal,
      8000,
    );
  }
  async stopLive(id: string): Promise<StreamStop> {
    const camera = this.camera(id),
      stationId = camera.getStationSerial(),
      station = this.station(stationId),
      live = this.lives.get(stationId);
    if (!live || live.handle.deviceId !== id) {
      const extra = this.extraLives.get(this.liveKey(stationId, camera.getChannel()));
      if (extra?.deviceId === id) return this.stopExtraLive(extra.key);
      throw new EufyError('live_session_not_found');
    }
    if (live.stop) return live.stop;
    live.stop = (async () => {
      const timeout = setTimeout(() => {
        this.finishLive(stationId, { confirmed: false, reason: 'timeout' });
        void station.close();
      }, 8000);
      try {
        station.stopLivestream(camera);
        return await live.handle.ended;
      } catch {
        clearTimeout(timeout);
        const result: StreamStop = { confirmed: false, reason: 'connection_lost' };
        await station.close().catch(() => {});
        this.finishLive(stationId, result);
        return await live.handle.ended;
      } finally {
        clearTimeout(timeout);
      }
    })();
    return live.stop;
  }
  async ensureLiveStopped(id: string, signal?: AbortSignal): Promise<StreamStop> {
    const camera = this.camera(id),
      stationId = camera.getStationSerial(),
      station = this.station(stationId);
    const live = this.lives.get(stationId);
    if (live?.handle.deviceId === id) return this.stopLive(id);
    const extra = this.extraLives.get(this.liveKey(stationId, camera.getChannel()));
    if (extra?.deviceId === id) return this.stopExtraLive(extra.key);
    if (
      live ||
      this.starting.has(stationId) ||
      this.commands.has(stationId) ||
      this.extraBusy(stationId) ||
      this.recordings.busy(stationId)
    )
      throw new EufyError('station_busy');
    this.commands.add(stationId);
    const abort = AbortSignal.any([this.lifetime.signal, ...(signal ? [signal] : [])]);
    try {
      // connect() closes its own failed attempt. connection_busy leaves the other attempt alone.
      await this.connect(stationId, abort);
      try {
        await this.confirmStop(station, camera, abort);
      } catch (error) {
        await station.close();
        throw error;
      }
      // Lost UDP packets can leave the media sequence out of sync even when
      // commands work again. End that session after its STOP acknowledgement
      // and establish a fresh encrypted connection before releasing ownership.
      await station.close();
      await this.connect(stationId, abort);
      return { confirmed: true, reason: 'device' };
    } finally {
      this.commands.delete(stationId);
    }
  }
  private finishLive(stationId: string, result: StreamStop): void {
    const live = this.lives.get(stationId);
    if (!live) return;
    this.lives.delete(stationId);
    clearTimeout(live.timer);
    live.abort?.();
    this.endTalkback(this.liveKey(stationId, live.channel), result);
    live.finish(result);
    this.emit('live-stop', { deviceId: live.handle.deviceId, ...result });
  }
  private liveKey(stationId: string, channel: number): string {
    return `${stationId}#live:${channel}`;
  }
  private extraBusy(stationId: string): boolean {
    for (const live of this.extraLives.values()) if (live.stationId === stationId) return true;
    for (const owner of this.extraStarting.values()) if (owner === stationId) return true;
    return false;
  }
  private liveCount(stationId: string): number {
    let count = this.lives.has(stationId) || this.starting.has(stationId) ? 1 : 0;
    for (const live of this.extraLives.values()) if (live.stationId === stationId) count++;
    for (const owner of this.extraStarting.values()) if (owner === stationId) count++;
    return count;
  }
  private stationWire(device: WireDevice): StationListResponse {
    return {
      ...device,
      station_sn: device.device_sn,
      station_name: device.device_name,
      station_model: device.device_model,
      devices: [
        ...[...this.raw.values()]
          .filter((d) => this.cameras.has(d.device_sn) && this.ownerOf(d) === device.device_sn)
          .map((d) => this.cameraWire(d)),
        // ha-eufy-cam#275: only an admitted keypad joins the wire, so the vendored
        // Station accepts guard mode 6. Entry sensors and chimes never do.
        ...this.accessories
          .keypads(device.device_sn)
          .map((id) => ({ ...this.accessoryRows.get(id)!.raw, station_sn: device.device_sn })),
      ],
    } as unknown as StationListResponse;
  }
  /** One additional station object gives one additional P2P session with its own socket. */
  protected async createExtraStation(stationId: string): Promise<Station> {
    const device = this.raw.get(stationId);
    if (!device) throw new EufyError('unknown_station');
    const station = await Station.getInstance(
      this.provider,
      this.stationWire(device),
      lanAddress(device),
    );
    station.setConnectionType(P2PConnectionType.ONLY_LOCAL);
    if (this.localPorts) station.setLocalPorts(this.localPorts);
    station.setKeyWithoutAnswer(this.standalone.has(stationId));
    station.initialize();
    return station;
  }
  private async startExtraLive(
    id: string,
    camera: ProtocolDevice,
    stationId: string,
    bound: number,
    progress: LiveStartObserver,
    signal?: AbortSignal,
    onFrameTiming?: (timing: LiveFrameTiming) => void,
  ): Promise<LiveStream> {
    const key = this.liveKey(stationId, camera.getChannel());
    if (this.extraLives.has(key) || this.extraStarting.has(key))
      throw new EufyError('station_busy');
    this.extraStarting.set(key, stationId);
    const operation = this.openExtraLive(
      id,
      camera,
      stationId,
      key,
      bound,
      progress,
      signal,
      onFrameTiming,
    );
    this.pendingStarts.add(operation);
    try {
      return await operation;
    } finally {
      this.extraStarting.delete(key);
      this.pendingStarts.delete(operation);
    }
  }
  private async openExtraLive(
    id: string,
    camera: ProtocolDevice,
    stationId: string,
    key: string,
    bound: number,
    progress: LiveStartObserver,
    signal?: AbortSignal,
    onFrameTiming?: (timing: LiveFrameTiming) => void,
  ): Promise<LiveStream> {
    const station = await this.createExtraStation(stationId);
    let issued = false;
    let unwatch = () => {};
    let sessionError: unknown;
    try {
      this.bindExtra(station, key);
      await this.wait(
        station,
        'encryption ready',
        () => {
          void station.connect().catch((error) => {
            sessionError = error;
            station.emit('connection error', station, new Error('Connection failed'));
          });
        },
        (_s, mode) => mode,
        signal,
        20000,
      ).catch((error) => {
        throw sessionFailure(error, sessionError);
      });
      progress.mark('session_ready');
      unwatch = progress.watch(station, camera.getChannel());
      return await this.wait(
        station,
        'livestream start',
        () => {
          issued = true;
          progress.mark('start_issued');
          station.startLivestream(camera);
        },
        (_s, channel, metadata: StreamMetadata, video: Readable, audio: Readable) => {
          if (channel !== camera.getChannel()) return undefined;
          progress.mark('metadata');
          let finish!: (result: StreamStop) => void;
          const ended = new Promise<StreamStop>((resolve) => {
            finish = resolve;
          });
          const handle: LiveStream = {
            id: randomUUID(),
            deviceId: id,
            get metadata() {
              return mediaMetadata(metadata);
            },
            video,
            audio,
            ended,
            stop: () =>
              this.extraLives.get(key)?.handle === handle ? this.stopExtraLive(key) : ended,
          };
          const active: ExtraLive = {
            key,
            stationId,
            deviceId: id,
            station,
            camera,
            channel,
            handle,
            finish,
            acknowledged: false,
            stopped: false,
            timer: setTimeout(() => void this.stopExtraLive(key).catch(() => {}), bound),
          };
          const abort = () => {
            if (this.extraLives.get(key)?.handle === handle)
              void this.stopExtraLive(key).catch(() => {});
          };
          active.abort = () => {
            signal?.removeEventListener('abort', abort);
            video.off('error', abort);
            audio.off('error', abort);
          };
          signal?.addEventListener('abort', abort, { once: true });
          video.once('error', abort);
          audio.once('error', abort);
          this.extraLives.set(key, active);
          tapLiveFrames(video, audio, onFrameTiming);
          return handle;
        },
        signal,
        20000,
      );
    } catch (error) {
      if (issued) {
        // The extra session owns its own STOP. Confirm it before releasing the socket.
        try {
          await this.confirmStop(station, camera, new AbortController().signal);
          this.emit('live-stop', { deviceId: id, confirmed: true, reason: 'device' });
        } catch {
          this.emit('live-stop', { deviceId: id, confirmed: false, reason: 'connection_lost' });
        }
      }
      await station.dispose();
      throw error;
    } finally {
      unwatch();
    }
  }
  private bindExtra(station: Station, key: string): void {
    station.on('close', () => {
      this.finishExtraLive(key, { confirmed: false, reason: 'connection_lost' });
    });
    station.on('command result', (_s, result) => {
      const live = this.extraLives.get(key);
      if (
        !live ||
        result.channel !== live.channel ||
        result.command_type !== CommandType.CMD_STOP_REALTIME_MEDIA
      )
        return;
      if (result.return_code !== 0) {
        this.finishExtraLive(key, { confirmed: false, reason: 'connection_lost' });
        void station.close();
        return;
      }
      live.acknowledged = true;
      if (live.stopped) this.finishExtraLive(key, { confirmed: true, reason: 'device' });
    });
    station.on('livestream stop', (_s, channel) => {
      const live = this.extraLives.get(key);
      if (!live || channel !== live.channel) return;
      live.stopped = true;
      if (live.acknowledged) this.finishExtraLive(key, { confirmed: true, reason: 'device' });
    });
    station.on('livestream error', () => {
      this.finishExtraLive(key, { confirmed: false, reason: 'connection_lost' });
    });
  }
  private async stopExtraLive(key: string): Promise<StreamStop> {
    const live = this.extraLives.get(key);
    if (!live) throw new EufyError('live_session_not_found');
    if (live.stop) return live.stop;
    live.stop = (async () => {
      const timeout = setTimeout(() => {
        this.finishExtraLive(key, { confirmed: false, reason: 'timeout' });
        void live.station.close();
      }, 8000);
      try {
        live.station.stopLivestream(live.camera);
        return await live.handle.ended;
      } catch {
        clearTimeout(timeout);
        const result: StreamStop = { confirmed: false, reason: 'connection_lost' };
        await live.station.close().catch(() => {});
        this.finishExtraLive(key, result);
        return await live.handle.ended;
      } finally {
        clearTimeout(timeout);
        // The extra session exists for this stream only. Release its socket.
        await live.station.dispose().catch(() => {});
      }
    })();
    return live.stop;
  }
  private finishExtraLive(key: string, result: StreamStop): void {
    const live = this.extraLives.get(key);
    if (!live) return;
    this.extraLives.delete(key);
    clearTimeout(live.timer);
    live.abort?.();
    this.endTalkback(key, result);
    live.finish(result);
    this.emit('live-stop', { deviceId: live.deviceId, ...result });
    // A lost session has no stop owner. Release it off the event path.
    if (!live.stop) setImmediate(() => void live.station.dispose().catch(() => {}));
  }
  processPush(message: PushMessage): void {
    // acceptPush refuses every standalone owner, see its comment.
    const station = this.stations.get(message.station_sn);
    if (!station || !this.acceptPush(message)) return;
    station.processPushNotification(message);
    this.cameras.get(message.device_sn)?.processPushNotification(station, message, 10);
    // On H2 only classified camera pushes schedule a refresh in filterPush.
    if (!isHomeBase2(this.raw.get(message.station_sn))) this.refreshSnapshots(station.getSerial());
  }
  private refreshSnapshots(id: string, cameras?: Set<string>): void {
    if (this.lifetime.signal.aborted) return;
    const pending = this.refreshTimers.get(id);
    if (pending) {
      // Keep every eligible H2 trigger when several cameras share a busy station.
      if (cameras) for (const camera of cameras) pending.cameras?.add(camera);
      else pending.cameras = undefined;
      return;
    }
    const timer = setTimeout(() => {
      this.refreshTimers.delete(id);
      const station = this.stations.get(id);
      if (!station?.isConnected() || this.lifetime.signal.aborted) return;
      const triggers = refresh.cameras;
      if (
        triggers &&
        ![...triggers].some(
          (camera) => this.homeBase2Detections(camera) && this.refreshable(camera, id),
        )
      )
        return;
      // Extra sessions do not occupy the primary session, so snapshots keep flowing.
      if (
        this.lives.has(id) ||
        this.starting.has(id) ||
        this.recordings.busy(id) ||
        this.commands.has(id)
      ) {
        this.refreshSnapshots(id, triggers);
        return;
      }
      this.queryLatest(id, station, 'push');
    }, 2000);
    timer.unref();
    const refresh = { timer, cameras };
    this.refreshTimers.set(id, refresh);
  }
  /**
   * ha-eufy-cam#286: one device information request per open HomeBase session
   * with an admitted accessory. A busy session waits for the next round. The
   * reply takes the same path as the one after connect.
   */
  private refreshAccessories(): void {
    if (this.lifetime.signal.aborted) return;
    // ha-eufy-cam#396: the camera switch round already asks these every minute.
    const switchOwners = this.enableOwners();
    for (const [id, station] of this.stations) {
      if (
        !this.accessories.hasStation(id) ||
        switchOwners.has(id) ||
        !station.isConnected() ||
        !this.encryption.has(id) ||
        this.lives.has(id) ||
        this.starting.has(id) ||
        this.recordings.busy(id) ||
        this.commands.has(id)
      )
        continue;
      try {
        station.getCameraInfo();
      } catch {
        /* the next round asks again */
      }
    }
  }
  /**
   * ha-eufy-cam#396: one device information request per open session of a
   * connection owner with a camera on its camera switch route, so a change
   * made elsewhere reaches `Device.enabled`. A HomeBase 3 answered it within
   * 0.1 s on the bench, which suggests it answers from its own state without
   * waking a camera. A busy session waits for the next round. The reply takes the same path as
   * the one after connect. It also serves the accessory round of that owner.
   */
  private refreshEnabled(): void {
    if (this.lifetime.signal.aborted) return;
    const owners = this.enableOwners();
    for (const [id, station] of this.stations) {
      this.refreshStorage(id, station);
      if (
        !owners.has(id) ||
        !station.isConnected() ||
        !this.encryption.has(id) ||
        this.lives.has(id) ||
        this.starting.has(id) ||
        this.recordings.busy(id) ||
        this.commands.has(id)
      )
        continue;
      try {
        station.getCameraInfo();
      } catch {
        /* the next round asks again */
      }
    }
  }
  /** ha-eufy-cam#396: the connection owners with a camera on its camera switch route. */
  private enableOwners(): Set<string> {
    const owners = new Set<string>();
    for (const [id, camera] of this.cameras)
      if (this.switchForm(id) || this.settingBindings(id).length)
        owners.add(camera.getStationSerial());
    return owners;
  }
  /**
   * ha-eufy-cam#349: every new session asks for the station's state. A HomeBase
   * session must answer within the session bound, also a session that the
   * vendored station reopened on its own after an unexpected close. Any answer
   * counts, with or without a guard mode. A session that stays silent is closed
   * with the fault station_unresponsive, so the next caller reconnects instead
   * of waiting on it. A standalone owner only gets the request.
   */
  private checkSession(id: string, station: Station): void {
    if (this.standalone.has(id)) {
      station.getCameraInfo();
      return;
    }
    const clean = () => {
      clearTimeout(timer);
      station.off('camera info params', clean);
      station.off('close', clean);
      this.lifetime.signal.removeEventListener('abort', clean);
    };
    const timer = setTimeout(() => {
      clean();
      // A station that a rediscovery disposed or replaced meanwhile is no longer checked.
      if (this.stations.get(id) !== station) return;
      this.emit('fault', new EufyError('station_unresponsive'));
      void station.close().catch(() => undefined);
    }, this.guardBounds.session);
    timer.unref();
    station.on('camera info params', clean);
    station.on('close', clean);
    this.lifetime.signal.addEventListener('abort', clean, { once: true });
    try {
      station.getCameraInfo();
    } catch (error) {
      clean();
      throw error;
    }
  }
  /** The experimental standalone route covers camera media only, never alarm state. */
  private homeBaseOnly(id: string): void {
    if (this.standalone.has(id)) throw new EufyError('operation_outside_hardware_scope');
  }
  async refreshStationState(id: string, signal?: AbortSignal): Promise<StationState> {
    this.homeBaseOnly(id);
    await this.connect(id, signal);
    const station = this.station(id),
      abort = AbortSignal.any([this.lifetime.signal, ...(signal ? [signal] : [])]);
    try {
      await readGuardMode(station, abort, this.guardBounds.read);
    } catch (error) {
      // ha-eufy-cam#349: a session that did not answer is closed, so the next
      // caller reconnects. A cancelled read leaves the session alone, and so
      // does a read while another operation holds the session.
      const busy =
        this.commands.has(id) ||
        this.lives.has(id) ||
        this.starting.has(id) ||
        this.recordings.busy(id);
      if (!abort.aborted && !busy) await station.close();
      throw error;
    }
    return this.state(id);
  }
  /**
   * ha-eufy-cam#349: a newer call for the same station replaces an older one.
   * The older call stops. When it had connected it closes the session, like
   * every failure after the connection, which drops any queued or repeated
   * copy of a command it sent. It settles before the newer call starts, so its
   * mode is never sent after the newer call arrived. Busy checks apply to the
   * newer call once it starts.
   */
  async setGuardMode(
    id: string,
    mode: number,
    signal?: AbortSignal,
  ): Promise<{ confirmed: true; commandSent: boolean; state: StationState }> {
    this.homeBaseOnly(id);
    if (!Number.isInteger(mode) || !this.guardModesFor(id).includes(mode))
      throw new EufyError('invalid_guard_mode');
    const station = this.station(id);
    const previous = this.guardRequests.get(id);
    const supersede = new AbortController();
    let settle = () => {};
    const request = {
      supersede,
      mode,
      revoked: false,
      settled: new Promise<void>((resolve) => {
        settle = resolve;
      }),
    };
    this.guardRequests.set(id, request);
    previous?.supersede.abort();
    try {
      if (previous) await previous.settled;
      if (supersede.signal.aborted) throw new EufyError('guard_mode_superseded');
      // Streams on extra sessions leave the primary session free for this command.
      if (
        this.commands.has(id) ||
        this.lives.has(id) ||
        this.starting.has(id) ||
        this.recordings.busy(id)
      )
        throw new EufyError('station_busy');
      this.commands.add(id);
      try {
        return await this.changeMode(id, station, mode, supersede.signal, signal);
      } finally {
        this.commands.delete(id);
      }
    } finally {
      if (this.guardRequests.get(id) === request) this.guardRequests.delete(id);
      settle();
    }
  }
  /**
   * ha-eufy-cam#349: one guard mode change within the total bound. Each attempt
   * reads the mode first and sends a command only when it differs. When the
   * first read fails before anything was sent, because the session stayed
   * silent or closed, the session is closed and one new attempt starts with a
   * new connection and a new read. A refusal or a sent but unconfirmed command
   * is never repeated. Every failure after the connection closes the session,
   * which drops any queued or repeated copy of a sent command.
   */
  private async changeMode(
    id: string,
    station: Station,
    mode: number,
    superseded: AbortSignal,
    signal?: AbortSignal,
  ): Promise<{ confirmed: true; commandSent: boolean; state: StationState }> {
    const bounds = this.guardBounds,
      started = performance.now(),
      deadline = AbortSignal.timeout(bounds.total),
      abort = AbortSignal.any([
        this.lifetime.signal,
        superseded,
        deadline,
        ...(signal ? [signal] : []),
      ]);
    const left = () => bounds.total - (performance.now() - started);
    // An abort before the send says why nothing was sent.
    const unsent = (error: unknown) =>
      superseded.aborted
        ? new EufyError('guard_mode_superseded')
        : deadline.aborted
          ? new EufyError('device_request_timeout')
          : error;
    for (let attempt = 1; ; attempt++) {
      try {
        // connect() closes its own failed attempt. connection_busy leaves the other attempt alone.
        await this.connect(id, abort);
      } catch (error) {
        throw unsent(error);
      }
      let read = false,
        sent = false;
      try {
        // Camera-info replies do not identify their request. A single delayed
        // diagnostic observation must neither suppress the write nor confirm it.
        const overlap = this.pendingDiagnosticReply.has(station);
        let before = await readGuardMode(station, abort, bounds.read);
        if (overlap && before === mode) before = await readGuardMode(station, abort, bounds.read);
        read = true;
        const authorize = isHomeBase2(this.raw.get(id))
          ? () => {
              const request = this.guardRequests.get(id);
              if (
                !request ||
                request.supersede.signal !== superseded ||
                request.revoked ||
                !this.guardModesFor(id).includes(mode)
              )
                throw new EufyError('invalid_guard_mode');
              const encryption = this.encryption.get(id);
              if (
                !station.isConnected() ||
                (encryption !== 'lan-derived' && encryption !== 'cipher')
              )
                throw new EufyError('device_disconnected');
            }
          : undefined;
        authorize?.();
        if (before === mode) return { confirmed: true, commandSent: false, state: this.state(id) };
        if (abort.aborted) throw new EufyError('cancelled');
        // A command is sent only with time left to confirm it.
        if (left() < bounds.confirm) throw new EufyError('device_request_timeout');
        const changeTimeout = Math.min(bounds.change, left());
        const confirmUntil = performance.now() + changeTimeout;
        const dispatch = authorize
          ? () => {
              authorize();
              // Waiting behind another packet consumes both time budgets.
              if (Math.min(left(), confirmUntil - performance.now()) < bounds.confirm)
                throw new EufyError('device_request_timeout');
              sent = true;
            }
          : undefined;
        sent = !dispatch;
        await changeGuardMode(station, mode, abort, changeTimeout, dispatch);
        if (overlap) {
          const remaining = Math.min(bounds.read, confirmUntil - performance.now());
          if (
            remaining <= 0 ||
            (await readGuardMode(station, abort, remaining).catch(() => undefined)) !== mode
          )
            throw new EufyError('guard_mode_unconfirmed');
        }
        return { confirmed: true, commandSent: true, state: this.state(id) };
      } catch (error) {
        await station.close();
        if (sent) throw superseded.aborted ? new EufyError('guard_mode_superseded') : error;
        // Only a failed read is a silent session. Nothing was sent, so one new attempt is safe.
        const silent =
          !read &&
          error instanceof EufyError &&
          (error.code === 'device_request_timeout' || error.code === 'device_disconnected');
        if (attempt === 1 && silent && !abort.aborted) continue;
        throw unsent(error);
      }
    }
  }
  /**
   * ha-eufy-cam#229: one move to a saved preset on the primary session, refused
   * rather than queued while the HomeBase is busy. Never retried.
   */
  async moveToPreset(id: string, preset: number, signal?: AbortSignal): Promise<PresetMoveResult> {
    const camera = this.presetCamera(id);
    if (!Number.isInteger(preset) || preset < 0 || preset > 3)
      throw new EufyError('invalid_preset');
    const elapsedMs = await this.cameraCommand(
      id,
      camera,
      'preset_move_unconfirmed',
      (station, abort) => movePreset(station, camera, preset, abort),
      signal,
    );
    return { preset, elapsedMs };
  }
  /**
   * ha-eufy-cam#430: one pan or tilt step on the primary session of the
   * camera's connection owner, under the same rules as a preset move. Never
   * retried.
   */
  async panTiltStep(
    id: string,
    direction: PanTiltDirection,
    signal?: AbortSignal,
  ): Promise<PanTiltStepResult> {
    const camera = this.panTiltCamera(id);
    if (!isPanTiltDirection(direction)) throw new EufyError('invalid_pan_tilt_direction');
    const elapsedMs = await this.cameraCommand(
      id,
      camera,
      'pan_tilt_step_unconfirmed',
      (station, abort) => stepPanTilt(station, camera, direction, abort),
      signal,
    );
    return { direction, elapsedMs };
  }
  /**
   * ha-eufy-cam#229, #430: one camera command on the primary session of the
   * camera's connection owner, refused rather than queued while that owner is
   * busy. A station command, a live
   * start or a recording operation always holds the session. A live stream on
   * it holds the session unless it is this camera's own running stream, which
   * the command joins as the Eufy app does. A stream that is stopping holds
   * it. Streams on extra sessions leave the primary session free.
   */
  private async cameraCommand(
    id: string,
    camera: ProtocolDevice,
    unconfirmed: string,
    send: (station: Station, abort: AbortSignal) => Promise<number>,
    signal?: AbortSignal,
  ): Promise<number> {
    const stationId = camera.getStationSerial(),
      station = this.station(stationId),
      live = this.lives.get(stationId);
    if (
      this.commands.has(stationId) ||
      (live && (live.handle.deviceId !== id || live.stop || live.stopped)) ||
      this.starting.has(stationId) ||
      this.recordings.busy(stationId)
    )
      throw new EufyError('station_busy');
    const abort = AbortSignal.any([this.lifetime.signal, ...(signal ? [signal] : [])]);
    this.commands.add(stationId);
    try {
      // connect() closes its own failed attempt. connection_busy leaves the other attempt alone.
      await this.connect(stationId, abort);
      try {
        return await send(station, abort);
      } catch (error) {
        // No result arrived for this command. Closing drops any queued copy, so
        // none is sent late. It also ends this camera's own stream on the session.
        if (
          error instanceof EufyError &&
          error.code === unconfirmed &&
          error.remoteCode === undefined
        )
          await station.close();
        throw error;
      }
    } finally {
      this.commands.delete(stationId);
    }
  }
  /**
   * ha-eufy-cam#360: one light switch command on the primary session, refused
   * rather than queued while the HomeBase is busy. Never retried. The result
   * is acceptance by the HomeBase, never proof of the light's state. Since
   * ha-eufy-cam#388 an accepted command sets the camera's assumed light state
   * and a command without a result makes it unknown.
   */
  async setLight(id: string, on: boolean, signal?: AbortSignal): Promise<LightSwitchResult> {
    const camera = this.lightCamera(id);
    if (typeof on !== 'boolean') throw new EufyError('invalid_light_value');
    const stationId = camera.getStationSerial(),
      station = this.station(stationId);
    // The rule of preset moves before ha-eufy-cam#430: every live stream on the primary
    // session holds it. Streams on extra sessions leave the primary session free.
    if (
      this.commands.has(stationId) ||
      this.lives.has(stationId) ||
      this.starting.has(stationId) ||
      this.recordings.busy(stationId)
    )
      throw new EufyError('station_busy');
    const abort = AbortSignal.any([this.lifetime.signal, ...(signal ? [signal] : [])]);
    this.commands.add(stationId);
    try {
      // connect() closes its own failed attempt. connection_busy leaves the other attempt alone.
      await this.connect(stationId, abort);
      // An unsolicited report after this point is newer than the send.
      const reported = this.lightReportedAt.get(id) ?? 0;
      try {
        const elapsedMs = await switchLight(station, camera, on, abort);
        this.lightState(id, on);
        return { on, elapsedMs };
      } catch (error) {
        if (error instanceof EufyError && error.code === 'light_switch_unconfirmed') {
          // The light may have switched (ha-eufy-cam#388). An unsolicited report
          // since the send is newer than this outcome and stays, else the next one tells.
          if ((this.lightReportedAt.get(id) ?? 0) <= reported) this.lightState(id, null);
          // No result arrived for this command. Closing drops any queued or
          // repeated copy, so an older command never lands after a newer one.
          if (error.remoteCode === undefined) await station.close();
        }
        throw error;
      }
    } finally {
      this.commands.delete(stationId);
    }
  }
  /**
   * ha-eufy-cam#396: one camera switch command on the primary session of the
   * camera's connection owner, refused rather than queued while that owner is
   * busy. Never retried. The result is acceptance, never proof of the camera's
   * state. An accepted command sets the camera's assumed enabled state, and a
   * command without a result makes it unknown until the next report.
   */
  async setEnabled(
    id: string,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<EnableSwitchResult> {
    const camera = this.enableCamera(id);
    const form = this.switchForm(id)!;
    if (typeof enabled !== 'boolean') throw new EufyError('invalid_enable_value');
    const stationId = camera.getStationSerial(),
      station = this.station(stationId);
    const row = this.raw.get(id)!;
    const guarded = exactDeviceProfile(row)?.reportedEnable === true;
    if (guarded && !this.settingSession(stationId)) throw new EufyError('device_disconnected');
    if (
      guarded &&
      (this.extraBusy(stationId) ||
        this.connecting.has(stationId) ||
        this.guardRequests.has(stationId) ||
        this.diagnosticReads.has(station))
    )
      throw new EufyError('station_busy');
    // The rule of preset moves before ha-eufy-cam#430: every live stream on the primary
    // session holds it. Streams on extra sessions leave the primary session free.
    if (
      this.commands.has(stationId) ||
      this.lives.has(stationId) ||
      this.starting.has(stationId) ||
      this.recordings.busy(stationId)
    )
      throw new EufyError('station_busy');
    const abort = AbortSignal.any([this.lifetime.signal, ...(signal ? [signal] : [])]);
    if (abort.aborted) throw new EufyError('cancelled');
    this.commands.add(stationId);
    const pending = { reported: false };
    try {
      // connect() closes its own failed attempt. connection_busy leaves the other attempt alone.
      if (!guarded) await this.connect(stationId, abort);
      try {
        const elapsedMs = guarded
          ? await switchReportedCamera(station, camera, enabled, abort, () => {
              if (
                this.raw.get(id) !== row ||
                this.stations.get(stationId) !== station ||
                !this.settingSession(stationId) ||
                this.enableCamera(id) !== camera
              )
                return false;
              this.pendingCameraSwitches.set(id, pending);
              return true;
            })
          : await switchEnabled(station, camera, enabled, form, abort);
        if (!pending.reported) this.enableState(id, enabled);
        return { enabled, elapsedMs };
      } catch (error) {
        if (error instanceof EufyError && error.code === 'enable_switch_unconfirmed') {
          // The camera may have switched. The next device information tells.
          if (!pending.reported) this.enableState(id, null);
          // No result arrived for this command. Closing drops any queued or
          // repeated copy, so an older command never lands after a newer one.
          if (error.remoteCode === undefined) await station.close();
        }
        throw error;
      }
    } finally {
      this.pendingCameraSwitches.delete(id);
      this.commands.delete(stationId);
    }
  }
  /**
   * ha-eufy-cam#434: starts talkback for a camera whose own live stream runs,
   * on that stream's session. The vendored station accepts talkback only
   * there. One talkback per client at a time. Never retried.
   */
  async startTalkback(id: string, signal?: AbortSignal): Promise<TalkbackSession> {
    const camera = this.talkbackCamera(id);
    const stationId = camera.getStationSerial(),
      primaryStation = this.station(stationId),
      key = this.liveKey(stationId, camera.getChannel());
    const primary = this.lives.get(stationId),
      extra = this.extraLives.get(key);
    let station: Station, onPrimary: boolean;
    if (primary?.handle.deviceId === id) {
      if (primary.stop || primary.stopped) throw new EufyError('live_not_running');
      [station, onPrimary] = [primaryStation, true];
    } else if (extra?.deviceId === id) {
      if (extra.stop || extra.stopped) throw new EufyError('live_not_running');
      [station, onPrimary] = [extra.station, false];
    } else throw new EufyError('live_not_running');
    // The vendored session numbers talkback frames with counters it shares across
    // every session of the process, so the client runs one talkback at a time.
    if (this.talkbacks.size) throw new EufyError('talkback_busy');
    // On the primary session the start command follows the camera command rule.
    if (onPrimary && (this.commands.has(stationId) || this.recordings.busy(stationId)))
      throw new EufyError('station_busy');
    const abort = AbortSignal.any([this.lifetime.signal, ...(signal ? [signal] : [])]);
    let resolve!: (result: TalkbackStop) => void;
    const active: ActiveTalkback = {
      id: randomUUID(),
      deviceId: id,
      key,
      station,
      camera,
      primary: onPrimary,
      // talkbackCamera admitted the camera, so its raw row exists.
      route: exactDeviceProfile(this.raw.get(id)!)?.talkbackCommand ? 'command' : 'vendored',
      done: false,
      starting: true,
      ended: new Promise<TalkbackStop>((done) => {
        resolve = done;
      }),
      finish: (result) => {
        if (active.done) return;
        active.done = true;
        this.releaseTalkback(active);
        resolve(result);
      },
    };
    this.talkbacks.set(key, active);
    if (onPrimary) this.commands.add(stationId);
    try {
      active.stream = await openTalkback(station, camera, abort, undefined, active.route);
    } catch (error) {
      active.finish({ confirmed: false, reason: 'unconfirmed' });
      if (error instanceof EufyError && error.code === 'talkback_start_unconfirmed') {
        // No result: the session may still hold the start and send or answer it
        // later. Closing it drops the start, which ends the live stream on it.
        // With the session's own timeout it already dropped the start, but the
        // camera may have taken it, so its live stream is stopped.
        if (error.remoteCode === undefined) await station.close().catch(() => {});
        else void this.stopLiveOf(active).catch(() => {});
      }
      throw error;
    } finally {
      if (onPrimary) this.commands.delete(stationId);
      active.starting = false;
      this.releaseTalkback(active);
    }
    // The live stream ended while the start was under way.
    if (active.done) {
      resetTalkback(station, camera);
      throw new EufyError('live_not_running');
    }
    return {
      id: active.id,
      deviceId: id,
      write: (frame: Buffer) => {
        if (active.done || active.stopping || !isAdtsFrame(frame)) return false;
        active.stream!.write(frame);
        return true;
      },
      stop: () => this.stopTalkback(active),
      ended: active.ended,
    };
  }
  /**
   * ha-eufy-cam#434: one stop command for a talkback session. A stop without
   * confirmation ends the camera's live stream, because the camera may still
   * be in talkback mode.
   */
  private stopTalkback(active: ActiveTalkback): Promise<TalkbackStop> {
    if (active.done) return active.ended;
    active.stopping ??= (async () => {
      try {
        await closeTalkback(
          active.station,
          active.camera,
          new AbortController().signal,
          undefined,
          active.route,
        );
        active.finish({ confirmed: true, reason: 'stopped' });
      } catch {
        if (!active.done) {
          active.finish({ confirmed: false, reason: 'unconfirmed' });
          resetTalkback(active.station, active.camera);
          void this.stopLiveOf(active).catch(() => {});
        }
      }
      return active.ended;
    })();
    return active.stopping;
  }
  /** Frees the one talkback slot once a session ended and its start settled. */
  private releaseTalkback(active: ActiveTalkback): void {
    if (active.done && !active.starting && this.talkbacks.get(active.key) === active)
      this.talkbacks.delete(active.key);
  }
  /** Stops the live stream a talkback session runs on, if it still runs. */
  private stopLiveOf(active: ActiveTalkback): Promise<StreamStop | void> {
    if (active.primary) {
      const live = this.lives.get(active.camera.getStationSerial());
      return live?.handle.deviceId === active.deviceId
        ? this.stopLive(active.deviceId)
        : Promise.resolve();
    }
    return this.extraLives.get(active.key)?.deviceId === active.deviceId
      ? this.stopExtraLive(active.key)
      : Promise.resolve();
  }
  /** ha-eufy-cam#434: the camera's live stream ended, so its talkback ends without a command. */
  private endTalkback(key: string, result: StreamStop): void {
    const active = this.talkbacks.get(key);
    if (!active) return;
    active.finish({
      confirmed: false,
      reason: result.reason === 'connection_lost' ? 'connection_lost' : 'live_ended',
    });
    resetTalkback(active.station, active.camera);
  }
  async close(): Promise<void> {
    this.lifetime.abort();
    clearInterval(this.accessoryRefresh);
    clearInterval(this.enabledRefresh);
    await this.recordings.close();
    await Promise.allSettled([...this.pendingStarts]);
    for (const { timer } of this.refreshTimers.values()) clearTimeout(timer);
    this.refreshTimers.clear();
    for (const id of [...this.pendingImages.keys()]) this.forgetImage(id);
    this.latestQueries.clear();
    await Promise.allSettled([
      ...[...this.lives.values()].map((live) => this.stopLive(live.handle.deviceId)),
      ...[...this.extraLives.keys()].map((key) => this.stopExtraLive(key)),
    ]);
    await Promise.allSettled([...this.stations.values()].map((station) => station.dispose()));
    for (const camera of this.cameras.values()) {
      camera.destroy();
      camera.removeAllListeners();
    }
    this.stations.clear();
    this.stationAddresses.clear();
    this.sessionAddresses.clear();
    this.cameras.clear();
    this.settingStates.clear();
    this.pendingSettings = undefined;
    this.storage.clear();
    this.endpoints.clear();
    this.storageRequested.clear();
    this.raw.clear();
    this.accountRows = [];
    this.accessories.clear();
    this.accessoryRows.clear();
    this.snapshots.clear();
    this.lights.clear();
    this.lightReportedAt.clear();
    this.switchReports.clear();
    this.removeAllListeners();
  }
}
