import { discover, type Inventory } from './discovery.js';
import { EventEmitter } from 'node:events';
import { EventTransport } from './event-transport.js';
import { DeviceTransport } from './device-transport.js';
import { StandalonePushCounter } from './standalone-events.js';
import { AccessoryStore } from './accessories.js';
import { SnapshotRefreshCounter } from './snapshot-refresh.js';
import { LightReportCounter } from './light-reports.js';
import { MegaCloud, responseObject } from './cloud.js';
import {
  EufyError,
  type ClientEvents,
  type AuthAnswer,
  type AuthState,
  type ClientOptions,
  type Device,
  type SettingValue,
  type DiscoveryResult,
  type WireDevice,
  type StationState,
  type Snapshot,
  type LiveStream,
  type LiveStartOptions,
  type RecordingObservation,
  type RecordingDeletionResult,
  type RecordingOperationOptions,
  type RecordingDownloadOptions,
  type StationConnectOptions,
  type StreamStop,
  type StandalonePushObservation,
  type PresetMoveResult,
  type PanTiltDirection,
  type PanTiltStepResult,
  type TalkbackSession,
  type LightSwitchResult,
  type EnableSwitchResult,
  type HomeBase2SwitchReport,
  type LightReportObservation,
  type Accessory,
  type AccessoryObservation,
  type SnapshotRefreshObservation,
  type AccessoryParameters,
  type AccessoryState,
  type LocalP2pPorts,
} from './types.js';
import { validLocalP2pPorts } from './network.js';

export class EufyMegaClient extends EventEmitter<ClientEvents> {
  private readonly cloud: MegaCloud;
  private authOperation?: Promise<AuthState>;
  private transport?: DeviceTransport;
  private transportLoading?: Promise<DeviceTransport>;
  private events?: EventTransport;
  private eventsOperation?: Promise<void>;
  private closed = false;
  private closing?: Promise<void>;
  private inventory?: Inventory;
  // A renewed login may be the same user with different device permissions.
  // Never reuse a grant or an in-flight discovery across that boundary.
  private discoverySession = { verified: false };
  private loaded?: Map<string, WireDevice>;
  private devices = new Map<string, WireDevice>();
  private readonly liveLimit: number;
  private readonly liveUpperBound: number;
  private readonly experimentalStandalone: boolean;
  private readonly localP2pPorts?: LocalP2pPorts;
  constructor(options: ClientOptions) {
    super();
    this.cloud = new MegaCloud(options);
    const limit = options.maxLiveStreamsPerStation ?? 1;
    if (!Number.isInteger(limit) || limit < 1 || limit > 4)
      throw new EufyError('invalid_live_stream_limit');
    this.liveLimit = limit;
    const bound = options.liveUpperBoundMs ?? 120000;
    if (!Number.isInteger(bound) || bound < 120000 || bound > 3_600_000)
      throw new EufyError('invalid_live_bound');
    this.liveUpperBound = bound;
    this.experimentalStandalone = options.experimentalStandalone === true;
    if (options.localP2pPorts !== undefined) {
      if (!validLocalP2pPorts(options.localP2pPorts))
        throw new EufyError('invalid_local_p2p_ports');
      this.localP2pPorts = { first: options.localP2pPorts.first, last: options.localP2pPorts.last };
    }
  }
  get connected(): boolean {
    return this.cloud.connected;
  }
  get eventStatus() {
    return (
      this.events?.status ?? { connected: false, received: 0, duplicates: 0, lastReceivedAt: null }
    );
  }
  /**
   * ha-eufy-cam#185: numbers-only counts of the pushes that name an experimental
   * standalone owner. Synchronous, no I/O. Counts only pushes that reach running
   * events, kept across startEvents restarts, and zero before the device
   * transport exists. See docs/API.md, standalone events.
   */
  get standalonePushStatus(): StandalonePushObservation {
    return this.transport?.standalonePushStatus() ?? new StandalonePushCounter().snapshot();
  }
  /**
   * ha-eufy-cam#275: numbers-only counts of how accessory state arrived.
   * Synchronous, no I/O, zero before the device transport exists. See
   * docs/ACCESSORIES.md, delivery observation.
   */
  get accessoryObservation(): AccessoryObservation {
    return this.transport?.accessoryObservation() ?? new AccessoryStore().snapshot();
  }
  /**
   * ha-eufy-cam#293: numbers-only counts of how stored snapshots are refreshed
   * from a HomeBase's latest event rows, by camera model. Synchronous, no I/O,
   * zero before the device transport exists. See docs/API.md, snapshot refresh.
   */
  get snapshotRefreshStatus(): SnapshotRefreshObservation {
    return this.transport?.snapshotRefreshStatus() ?? new SnapshotRefreshCounter().snapshot();
  }
  /**
   * ha-eufy-cam#360: numbers-only counts of the light reports that primary
   * sessions received, by route, target, value and channel. Since 0.31.10 a
   * report whose HomeBase and channel name exactly one camera, a light
   * camera, also sets its `Device.light`.
   * Synchronous, no I/O, zero before the device transport exists. See
   * docs/API.md, floodlight light. Since 0.31.9.
   */
  get lightReportStatus(): LightReportObservation {
    return this.transport?.lightReportStatus() ?? new LightReportCounter().snapshot();
  }
  /** Current anonymous camera rows for one HomeBase 2, without I/O. */
  homeBase2SwitchReports(id: string): HomeBase2SwitchReport[] | 'not_loaded' {
    if (this.closed || this.loaded !== this.devices) return 'not_loaded';
    return this.transport?.homeBase2SwitchReports(id) ?? 'not_loaded';
  }
  /**
   * ha-eufy-cam#286, #306: which parameters an admitted keypad or entry sensor
   * reported, by route, with the raw values of its battery keys only.
   * Synchronous, no I/O. Null for any other ID and before the device transport
   * exists. See docs/ACCESSORIES.md, accessory parameters. Since 0.31.3.
   */
  accessoryParameters(id: string): AccessoryParameters | null {
    return this.transport?.accessoryParameters(id) ?? null;
  }
  connect(answer?: AuthAnswer, signal?: AbortSignal): Promise<AuthState> {
    if (this.closed) return Promise.reject(new EufyError('client_closed'));
    if (this.authOperation) return Promise.reject(new EufyError('authentication_busy'));
    if (!this.connected || answer) this.discoverySession = { verified: false };
    const operation = this.cloud.connect(answer, signal).then((state) => {
      this.emit('auth', state);
      return state;
    });
    this.authOperation = operation;
    return operation.finally(() => {
      if (this.authOperation === operation) this.authOperation = undefined;
    });
  }
  async listDevices(signal?: AbortSignal): Promise<Device[]> {
    return (await this.discoverDevices(signal)).devices;
  }
  /**
   * ha-eufy-cam#275: the admitted HomeBase accessories of a new discovery, in
   * inventory order. `listDevices` never contains them. Since 0.31.0.
   */
  async listAccessories(signal?: AbortSignal): Promise<Accessory[]> {
    return (await this.discoverDevices(signal)).accessories ?? [];
  }
  async discoverDevices(signal?: AbortSignal): Promise<DiscoveryResult> {
    const session = this.discoverySession;
    const result = responseObject(
      await this.cloud.call(
        'house',
        '/app/house/get_devs_list',
        { device_sn: '', num: 100, orderby: '' },
        signal,
      ),
    );
    if (session !== this.discoverySession) throw new EufyError('authentication_required');
    const inventory = discover(result.devices, {
      ownsStation: (owner) => this.cloud.ownsStation(owner),
      experimentalStandalone: this.experimentalStandalone,
    });
    if (this.closed) throw new EufyError('client_closed');
    this.transport?.reconcileDetections(inventory, (id) => this.events?.discard(id));
    this.transport?.reconcileRecordingPreviews(inventory);
    this.transport?.reconcileSettings(inventory);
    this.inventory = inventory;
    session.verified = true;
    this.devices = inventory.raw;
    this.transport?.reconcileGuardModes();
    return structuredClone(inventory.result);
  }
  private deviceTransport(): Promise<DeviceTransport> {
    if (this.closed) return Promise.reject(new EufyError('client_closed'));
    if (this.transportLoading) return this.transportLoading;
    const load = this.loadDeviceTransport();
    this.transportLoading = load;
    void load.then(
      () => {
        if (this.transportLoading === load) this.transportLoading = undefined;
      },
      () => {
        if (this.transportLoading === load) this.transportLoading = undefined;
      },
    );
    return load;
  }
  private async loadDeviceTransport(): Promise<DeviceTransport> {
    if (!this.connected) throw new EufyError('authentication_required');
    if (!this.inventory) await this.listDevices();
    if (this.closed) throw new EufyError('client_closed');
    if (!this.transport) {
      this.transport = new DeviceTransport({
        // Recheck the live account and current discovery even while a command
        // is waiting for its initial device read on an older inventory.
        guardOwner: (id) => {
          const current = this.inventory?.raw.get(id);
          return current &&
            this.inventory?.owners.get(id)?.transport === 'h2-lan' &&
            this.cloud.ownsStation(current)
            ? current
            : undefined;
        },
        canConfigure: (owner, target) => {
          const inventory = this.inventory;
          const link = inventory?.relationships.get(target.device_sn);
          return (
            this.discoverySession.verified &&
            inventory?.raw.get(owner.device_sn) === owner &&
            inventory?.raw.get(target.device_sn) === target &&
            link?.kind === 'station' &&
            link.ownerId === owner.device_sn &&
            this.cloud.canConfigure(owner, target)
          );
        },
        deletionCamera: (id, stationId) => {
          const relationship = this.inventory?.relationships.get(id);
          return relationship?.kind === 'station' && relationship.ownerId === stationId
            ? this.inventory?.raw.get(id)
            : undefined;
        },
        recordingService: this.cloud,
        maxLiveStreamsPerStation: this.liveLimit,
        liveUpperBoundMs: this.liveUpperBound,
        ...(this.localP2pPorts ? { localP2pPorts: this.localP2pPorts } : {}),
      });
      this.transport.on('detection', (d) => this.events?.device(d.id, d.type, d.name, d.stranger));
      // Camera push notifications over an open device session.
      this.transport.on('push', (message) => this.events?.push(message, 'local'));
      for (const event of [
        'device',
        'station',
        'snapshot',
        'live-stop',
        'fault',
        'accessory',
      ] as const)
        this.transport.on(event, (value) => this.emit(event, value));
    }
    if (this.loaded !== this.devices) {
      const devices = this.devices,
        inventory = this.inventory;
      await this.transport.load(devices, inventory);
      this.loaded = devices;
    }
    return this.transport;
  }
  async startEvents(signal?: AbortSignal): Promise<void> {
    if (this.eventsOperation) throw new EufyError('events_busy');
    const operation = this.openEvents(signal);
    this.eventsOperation = operation;
    try {
      await operation;
    } finally {
      if (this.eventsOperation === operation) this.eventsOperation = undefined;
    }
  }
  private async openEvents(signal?: AbortSignal): Promise<void> {
    const transport = await this.deviceTransport();
    if (this.closed) throw new EufyError('client_closed');
    if (this.events?.active) return;
    if (this.events) await this.events.close();
    const events = (this.events = new EventTransport(
      this.cloud,
      (id) => {
        const relationship = this.inventory?.relationships.get(id);
        // ha-eufy-cam#185: a standalone owner whose exact profile allows events.
        return (
          ((relationship?.kind === 'station' &&
            this.devices.get(id)?.parent_sn === relationship.ownerId) ||
            transport.standaloneEvents(id)) &&
          transport.supportsEvent(id, 'notification')
        );
      },
      (message) => transport.processPush(message),
      (message, source) => transport.filterPush(message, source),
      (message) => transport.routePush(message),
      (message, source) => {
        const push = transport.unroutedPush(message, source);
        if (push) this.emit('push-unrouted', push);
      },
    ));
    for (const name of ['event', 'fault'] as const)
      events.on(name, (value) => this.emit(name, value));
    events.on('connection', (connected) => this.emit('events-connection', connected));
    await events.open(signal);
  }
  async connectStation(
    id: string,
    options?: AbortSignal | StationConnectOptions,
  ): Promise<StationState> {
    const { signal, onProgress, onLookup, onKeySetup } =
      options instanceof AbortSignal ? { signal: options } : (options ?? {});
    const t = await this.deviceTransport();
    await t.connect(id, signal, onProgress, onLookup, onKeySetup);
    return t.state(id);
  }
  async getDeviceState(id: string): Promise<Device> {
    return (await this.deviceTransport()).device(id);
  }
  /** Inspect the current software guards without opening a device connection. */
  async getCameraCapabilities(id: string) {
    return (await this.deviceTransport()).cameraCapabilities(id);
  }
  /**
   * ha-eufy-cam#275: the readings of an admitted accessory, without I/O. Fails
   * with the row's discovery code for a rejected accessory, else
   * `unknown_device` for an ID that is no accessory. Since 0.31.0.
   */
  async getAccessoryState(id: string): Promise<AccessoryState> {
    return (await this.deviceTransport()).accessoryState(id);
  }
  async getStationState(id: string): Promise<StationState> {
    return (await this.deviceTransport()).state(id);
  }
  async refreshStationState(
    id: string,
    signal?: AbortSignal,
    options?: { diagnosticsOnly?: boolean },
  ): Promise<StationState> {
    if (options?.diagnosticsOnly) {
      if (!this.connected || this.closed || !this.transport || this.loaded !== this.devices)
        throw new EufyError('device_disconnected');
      return this.transport.refreshHomeBase2Diagnostics(id, signal);
    }
    return (await this.deviceTransport()).refreshStationState(id, signal);
  }
  async setGuardMode(id: string, mode: number, signal?: AbortSignal) {
    return (await this.deviceTransport()).setGuardMode(id, mode, signal);
  }
  /**
   * ha-eufy-cam#229, #431: moves an admitted T8170 or T8425 under a HomeBase 3 to saved preset
   * 0..3, the app's preset 1..4. Resolves when the HomeBase accepts the move,
   * not when the camera stops. Never retried. See docs/API.md, preset moves.
   */
  async moveToPreset(
    cameraId: string,
    preset: number,
    signal?: AbortSignal,
  ): Promise<PresetMoveResult> {
    return (await this.deviceTransport()).moveToPreset(cameraId, preset, signal);
  }
  /**
   * Turns a camera with an available panTilt capability one step `left`,
   * `right`, `up` or `down` on its admitted route. Resolves when
   * the connection owner accepts the step, not when the camera stops. Never
   * retried. See docs/API.md, pan and tilt steps. Since 0.31.13.
   */
  async panTiltStep(
    cameraId: string,
    direction: PanTiltDirection,
    signal?: AbortSignal,
  ): Promise<PanTiltStepResult> {
    return (await this.deviceTransport()).panTiltStep(cameraId, direction, signal);
  }
  /**
   * ha-eufy-cam#434 and #431: starts talkback through the speaker of an
   * admitted T8170, T8160, T8213, T8214, T8425 or T8W11C under a HomeBase 3,
   * while the camera's own live stream runs. The session takes AAC ADTS frames
   * and ends with the live stream at the latest. Never retried. See
   * docs/API.md, talkback. Since 0.31.13.
   */
  async startTalkback(cameraId: string, signal?: AbortSignal): Promise<TalkbackSession> {
    return (await this.deviceTransport()).startTalkback(cameraId, signal);
  }
  /**
   * ha-eufy-cam#360: switches the light of an admitted T8425 floodlight or,
   * since 0.31.14 (ha-eufy-cam#475), T8600 spotlight under a HomeBase 3 on
   * (`true`) or off (`false`). Resolves when the HomeBase
   * accepts the command, which is not proof of the light's state. Since
   * 0.31.10 the accepted value becomes the camera's `Device.light`. Never
   * retried. See docs/API.md, floodlight light. Since 0.31.9.
   */
  async setLight(cameraId: string, on: boolean, signal?: AbortSignal): Promise<LightSwitchResult> {
    return (await this.deviceTransport()).setLight(cameraId, on, signal);
  }
  /**
   * ha-eufy-cam#396: switches an admitted camera itself on (`true`) or off
   * (`false`): a T8114-Z, T8160, T8214 or T8425 under a HomeBase 3, a T8400 or
   * T8410 on the experimental standalone route or, since 0.31.15
   * (ha-eufy-cam#488) and with camera firmware 2.3.1.0 or later, under a
   * HomeBase 3. Resolves when the connection owner accepts the command, which
   * is not proof of the camera's state. The accepted value becomes the
   * camera's `Device.enabled`. Never retried. See docs/API.md, camera switch.
   * Since 0.31.11.
   */
  async setEnabled(
    cameraId: string,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<EnableSwitchResult> {
    return (await this.deviceTransport()).setEnabled(cameraId, enabled, signal);
  }
  /**
   * Change one advertised setting on the current camera or HomeBase. The
   * connection owner must accept every part of the command. No retries.
   * Since 0.31.19.
   */
  async setDeviceSetting(
    id: string,
    key: string,
    value: SettingValue,
    signal?: AbortSignal,
  ): Promise<void> {
    const transport = await this.deviceTransport();
    const inventory = this.inventory;
    return transport.setDeviceSetting(
      id,
      key,
      value,
      signal,
      () =>
        !this.closed &&
        this.connected &&
        this.inventory === inventory &&
        this.loaded === this.devices,
    );
  }
  /** Discovery can replace the inventory while the transport loads. Admit synchronously
   * after the freshness check, before another discovery can invalidate the selection. */
  private async useRecordings<T>(
    start: (access: DeviceTransport['recordings']) => Promise<T>,
  ): Promise<T> {
    const transport = await this.deviceTransport();
    if (this.closed) throw new EufyError('client_closed');
    if (this.loaded !== this.devices) throw new EufyError('devices_busy');
    return start(transport.recordings);
  }
  /**
   * `options` is an abort signal or {@link RecordingOperationOptions}, which can
   * also observe the operation and its connection. The same holds for the
   * calendar, thumbnail and download below. See docs/API.md, recordings.
   */
  async listRecordings(
    stationId: string,
    day: string,
    cameraIds?: string[],
    options?: AbortSignal | RecordingOperationOptions,
  ) {
    return this.useRecordings((access) => access.list(stationId, day, cameraIds, options));
  }
  /**
   * Read bounded station history for cameras with recordingPreviews. The
   * id is for thumbnails. Only a separate playbackId grants playback. Since 0.31.18, see docs/API.md.
   */
  async listRecordingPreviews(
    stationId: string,
    day: string,
    cameraIds?: string[],
    options?: AbortSignal | RecordingOperationOptions,
  ) {
    return this.useRecordings((access) => access.previews(stationId, day, cameraIds, options));
  }
  async recordingCalendar(
    stationId: string,
    month: string,
    options?: AbortSignal | RecordingOperationOptions,
  ): Promise<string[]> {
    return this.useRecordings((access) => access.calendar(stationId, month, options));
  }
  async recordingThumbnail(
    id: string,
    options?: AbortSignal | RecordingOperationOptions,
  ): Promise<Buffer> {
    return this.useRecordings((access) => access.thumbnail(id, options));
  }
  async downloadRecording(id: string, options?: AbortSignal | RecordingDownloadOptions) {
    return this.useRecordings((access) => access.download(id, options));
  }
  /**
   * ha-eufy-cam#499: deletes 1 to 100 listed recordings of one HomeBase from its
   * storage and resolves with the number of records deleted, once the HomeBase
   * confirmed each of its delete commands. It reads the days again first and
   * refuses a row that changed since its list. The client sends each command
   * once, the vendored session can still repeat it. A failure can leave some of
   * the recordings deleted, so list the day again. See docs/API.md, deleting
   * recordings. Since 0.31.17.
   */
  async deleteRecordings(
    ids: string[],
    options?: AbortSignal | RecordingOperationOptions,
  ): Promise<{ deleted: number }> {
    return this.useRecordings((access) => access.delete(ids, options));
  }
  async deleteHomeBase2Recording(
    deletionId: string,
    signal?: AbortSignal,
  ): Promise<RecordingDeletionResult> {
    let started = false;
    try {
      return await this.useRecordings((access) => {
        started = true;
        return access.deleteSelected(deletionId, signal);
      });
    } catch (error) {
      if (started) throw error;
      return { outcome: 'rejected', reason: 'disconnected', sends: 0, resultCode: null };
    }
  }
  /**
   * ha-eufy-cam#178, diagnostic only: sends one read-only 10017 request for the
   * newest page of today's records to an experimental standalone camera and
   * resolves with what it saw, for every outcome after admission. Any other ID
   * fails with `operation_outside_hardware_scope` before any connection. It
   * creates no recording ID and leaves the recordings capability unavailable.
   * See docs/API.md, standalone recording probe.
   */
  async probeStandaloneRecordings(
    id: string,
    options?: Omit<RecordingOperationOptions, 'onObservation'>,
  ): Promise<RecordingObservation> {
    return this.useRecordings((access) => access.probe(id, options));
  }
  async snapshot(id: string, signal?: AbortSignal): Promise<Snapshot> {
    return (await this.deviceTransport()).snapshot(id, signal);
  }
  async startLive(id: string, options?: AbortSignal | LiveStartOptions): Promise<LiveStream> {
    const { signal, maxDurationMs, onProgress, onFrameTiming } =
      options instanceof AbortSignal ? { signal: options } : (options ?? {});
    return (await this.deviceTransport()).startLive(
      id,
      signal,
      maxDurationMs,
      onProgress,
      onFrameTiming,
    );
  }
  async stopLive(id: string): Promise<StreamStop> {
    if (!this.transport) throw new EufyError('live_session_not_found');
    return this.transport.stopLive(id);
  }
  async ensureLiveStopped(id: string, signal?: AbortSignal): Promise<StreamStop> {
    return (this.transport ?? (await this.deviceTransport())).ensureLiveStopped(id, signal);
  }
  shutdown(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.closing = this.finishShutdown();
    return this.closing;
  }
  private async finishShutdown(): Promise<void> {
    this.cloud.close();
    const eventClose = Promise.allSettled([this.events?.close()]);
    // Cancel owners before waiting. Initialization cannot create new transports
    // after closed is set, and UDP stays available for pending device STOPs.
    await Promise.allSettled([this.authOperation, this.transportLoading, this.eventsOperation]);
    const results = [
      ...(await eventClose),
      ...(await Promise.allSettled([this.transport?.close()])),
    ];
    try {
      await this.cloud.flush();
    } finally {
      this.devices.clear();
      this.removeAllListeners();
    }
    if (results.some((result) => result.status === 'rejected'))
      throw new EufyError('shutdown_incomplete');
  }
  async close(): Promise<void> {
    await this.shutdown();
  }
}
