import { RecordingTracks } from './recording-tracks.js';
import { h3MediaOwner } from './device-profiles.js';
import { randomUUID, randomInt, type ECDH } from 'node:crypto';
import { recordingFrames } from './recording-frames.js';
import { previewThumbnail } from './recording-thumbnail.js';
import type { Station } from './vendor/http/station.js';
import type { Device } from './vendor/http/device.js';
import type {
  DatabaseQueryByDate,
  DatabaseCountByDate,
  DatabaseQueryHistoryMeta,
  DatabaseQueryLocal,
  DatabaseUnhandled,
  TransferCounts,
} from './vendor/p2p/interfaces.js';
import { DeleteNotSent, type CommandResult } from './vendor/p2p/models.js';
import { CommandName, TriggerType } from './vendor/http/types.js';
import { CommandType } from './vendor/p2p/types.js';
import { awaitEvent } from './operations.js';
import { downloadRecording } from './download.js';
import {
  EufyError,
  type Recording,
  type RecordingPreviewPage,
  type RecordingObservation,
  type RecordingOperation,
  type RecordingDeletionResult,
  type RecordingOperationOptions,
  type RecordingDownloadOptions,
  type RecordingOperationStage,
  type RecordingPreviewOnly,
  type RecordingRowClasses,
  type RecordingTransferObservation,
  type StationConnectionProgress,
  type StationLookupObservation,
} from './types.js';

interface PlaybackRoute {
  camera: Device;
  account: string;
  cipherId: number;
  key(signal: AbortSignal, validateSelection: () => void): Promise<ECDH>;
}
interface Connection {
  station(
    id: string,
    signal: AbortSignal,
    onProgress?: (progress: StationConnectionProgress) => void,
    onLookup?: (observation: StationLookupObservation) => void,
  ): Promise<Station>;
  camera(id: string): Device;
  /** Camera IDs and their inventory types for owners limited to a read-only page. */
  previewCameras?(id: string): ReadonlyMap<string, number> | undefined;
  deletion?(
    stationId: string,
    deviceId: string,
  ): Pick<PlaybackRoute, 'camera' | 'account'> | undefined;
  /** Only report a missing key after verifying owner, camera and playback opt-in. */
  playback?(stationId: string, deviceId: string): PlaybackRoute | 'key_missing' | undefined;
  knownCamera(id: string, stationId: string): boolean;
  busy(id: string): boolean;
  /** Whether the owner is an experimental standalone camera. */
  standalone?(id: string): boolean;
  /** Whether the owner's session is connected now. */
  connected?(id: string): boolean;
}
interface Reference {
  stationId: string;
  row: DatabaseQueryByDate;
  expires: number;
}
interface PreviewReference {
  stationId: string;
  deviceId: string;
  path?: string;
  expires: number;
}
interface PlaybackReference {
  stationId: string;
  deviceId: string;
  deviceType: number;
  recordId: number;
  startMs: number;
  endMs: number;
  expires: number;
  row: Pick<DatabaseQueryByDate, 'storage_path' | 'cipher_id' | 'storage_type'>;
}
// Admit only the observed local owner, storage, key family and camera directory.
// Unrecognised rows remain usable as previews without a security-service request.
interface DeletionReference extends PreviewReference {
  record: DatabaseQueryLocal;
  cursor: string;
  day: string;
}
// Decimal transaction echoed by the database, independent of the public handle.
const transaction = () => String(randomInt(1000000000000, 9999999999999));
const clear = (value: unknown) => value === false || value === 0;
/**
 * The first check a history row fails, undefined for a row of this owner and
 * camera. The station names the file itself, so its time need not equal the
 * start of the row (ha-eufy-cam#550). The camera directory must still match.
 */
function localBlock(
  row: DatabaseQueryLocal['history'],
  route: Pick<PlaybackRoute, 'camera' | 'account'>,
): Exclude<keyof RecordingPreviewOnly, 'key'> | undefined {
  const match = /^\/media\/mmcblk0p1\/Camera(\d{2,3})\/[A-Za-z0-9_-]+\.dat$/.exec(row.storage_path);
  if (match?.[1] !== String(route.camera.getChannel()).padStart(2, '0')) return 'path';
  if (row.account !== route.account) return 'account';
  if (row.storage_type !== 1) return 'storage';
  if (!clear(row.has_lock)) return 'locked';
  return undefined;
}
// A download addresses a file, not a row. Check every reference before filtering
// the list by camera, including references from unselected devices.
function playbackBlock(
  file: DatabaseQueryLocal[],
  route: PlaybackRoute,
  reliableList: boolean,
): keyof RecordingPreviewOnly | undefined {
  const first = file[0]!;
  for (const record of file) {
    const { station_sn, device_sn, history } = record;
    if (
      station_sn !== first.station_sn ||
      device_sn !== first.device_sn ||
      history.device_type !== first.history.device_type
    )
      return 'path';
    const reason = localBlock(history, route);
    if (reason) return reason;
    if (history.cipher_id !== 0x08000000 + route.cipherId) return 'key';
  }
  // An incomplete list may hide a conflicting reference. Keep both original
  // checks until every page has been read and every row belongs to this day.
  if (!reliableList) {
    for (const record of file) {
      if (!clear(record.history.storage_cloud)) return 'storage';
      if (
        !Number.isFinite(record.history.start_time?.valueOf()) ||
        !record.history.storage_path.endsWith('/' + stamp(record) + '.dat')
      )
        return 'path';
    }
  }
  return undefined;
}
/** A delete also requires that the station reports no cloud copy. */
const deletable = (
  row: DatabaseQueryLocal['history'],
  route: Pick<PlaybackRoute, 'camera' | 'account'>,
) => localBlock(row, route) === undefined && clear(row.storage_cloud);
const PREVIEW_LIMIT = 20;
// The local parser merges pictures by record ID. Recover history wire order
// before checking a time cursor. Never infer that order from record IDs.
const wireOrder = (rows: DatabaseQueryLocal[]) =>
  [...rows].sort((a, b) => (a.historyIndex ?? Infinity) - (b.historyIndex ?? Infinity));
const stamp = (row: DatabaseQueryLocal) => localTime(row.history.start_time).replace(/\D/g, '');
const matches = (
  a: DatabaseQueryLocal,
  b: DatabaseQueryLocal | undefined,
  admitted?: ReadonlyMap<string, number>,
) =>
  b !== undefined &&
  a.record_id === b.record_id &&
  a.station_sn === b.station_sn &&
  a.device_sn === b.device_sn &&
  ((admitted && !admitted.has(a.device_sn!)) ||
    a.history.storage_path === b.history.storage_path) &&
  sameTime(a.history.start_time, b.history.start_time) &&
  sameTime(a.history.end_time, b.history.end_time);

// Keep every version of a file or record seen on this read. Repeated
// rows agree only when their identity stays the same, even across cameras.
function indexFiles(rows: DatabaseQueryLocal[], earlier?: Map<number, DatabaseQueryLocal>) {
  const files = new Map<string, DatabaseQueryLocal[]>();
  const byId = new Map<number, DatabaseQueryLocal>();
  const conflicts = new Set<string>();
  for (const record of rows) {
    if (!record?.history) continue;
    const path = record.history.storage_path;
    const previous = byId.get(record.record_id) ?? earlier?.get(record.record_id);
    if (previous && !matches(previous, record)) {
      conflicts.add(previous.history.storage_path);
      conflicts.add(path);
    }
    byId.set(record.record_id, record);
    earlier?.set(record.record_id, record);
    const file = files.get(path);
    if (file) file.push(record);
    else files.set(path, [record]);
  }
  return { files, byId, conflicts };
}

const uniqueDelete = (
  record: DatabaseQueryLocal,
  file: DatabaseQueryLocal[],
  route: Pick<PlaybackRoute, 'camera' | 'account'>,
) =>
  file.every(
    (r) =>
      matches(record, r) &&
      r.history.device_type === record.history.device_type &&
      deletable(r.history, route),
  );

interface PreviewReply {
  code: unknown;
  records: DatabaseQueryLocal[];
}
const continuationTimeout = 5000;
async function previewHistory(
  stationId: string,
  day: string,
  first: DatabaseQueryLocal[],
  read: (cursor: string, timeout: number) => Promise<PreviewReply>,
  abort: AbortSignal,
  close: () => Promise<void>,
  admitted: ReadonlyMap<string, number>,
  firstOnly: boolean,
  deadline: number,
) {
  const paging: RecordingPreviewPage['paging'] = {
    rows: [first.length],
    advances: 0,
    end: 'end_reached',
  };
  const records = wireOrder(first);
  // Only accepted rows can grant a reference. All bounded answers can veto
  // one, including repeated overlap and rows after a broken cursor.
  const observed = [...first];
  const seen = new Set(records.map((r) => r.record_id));
  const result = (end: RecordingPreviewPage['paging']['end'], failure?: EufyError) => {
    paging.end = end;
    return {
      records,
      observed,
      failure,
      complete: false as const,
      truncated: true as const,
      paging,
    };
  };
  const valid = (r: DatabaseQueryLocal, index: number) =>
    r.station_sn === stationId &&
    !!r.device_sn &&
    r.historyIndex === index &&
    !!r.history &&
    Number.isSafeInteger(r.record_id) &&
    // Removed or unsupported siblings witness station order only.
    (!admitted.has(r.device_sn) ||
      (admitted.get(r.device_sn) === r.history.device_type && validPath(r.history.storage_path))) &&
    Number.isFinite(r.history.start_time?.valueOf()) &&
    Number.isFinite(r.history.end_time?.valueOf()) &&
    r.history.end_time >= r.history.start_time &&
    localTime(r.history.start_time).startsWith(day + 'T');
  if (first.length < PREVIEW_LIMIT) return result('end_reached');
  if (firstOnly) return result('limit');
  if (!records.every((r, i) => valid(r, i) && (!i || stamp(records[i - 1]!) >= stamp(r))))
    return result('changed');
  let inclusive: boolean | undefined;
  let previous = '';
  while (paging.rows.length < 64 && deadline - performance.now() >= continuationTimeout) {
    // Pivot one whole second-group before the oldest. Require all known
    // members of the boundary group, even when it straddles two pages.
    let boundary = records.length - 1;
    while (boundary > 0 && stamp(records[boundary - 1]!) === stamp(records[boundary]!)) boundary--;
    if (!boundary) return result('changed');
    let pivot = boundary - 1;
    const cursor = stamp(records[pivot]!);
    while (pivot > 0 && stamp(records[pivot - 1]!) === cursor) pivot--;
    if (cursor === previous) return result('changed');
    previous = cursor;
    let next: DatabaseQueryLocal[];
    try {
      const reply = await read(cursor, continuationTimeout);
      if (Array.isArray(reply.records)) {
        if (reply.records.length > PREVIEW_LIMIT) throw new EufyError('invalid_history_page');
        observed.push(...reply.records);
      }
      if (reply.code !== 0 || !Array.isArray(reply.records))
        throw new EufyError('history_rejected', databaseCode(reply.code));
      next = wireOrder(reply.records);
    } catch (error) {
      const code = error instanceof EufyError ? error.code : '';
      if (
        abort.aborted ||
        [
          'cancelled',
          'camera_media_unverified',
          'invalid_camera_filter',
          'devices_busy',
          'client_closed',
          'authentication_required',
        ].includes(code)
      )
        throw error;
      if (code !== 'history_rejected' && code !== 'invalid_history_page')
        await close().catch(() => {});
      return result(
        code === 'device_request_timeout' ? 'timeout' : 'rejected',
        error instanceof EufyError ? error : undefined,
      );
    }
    paging.rows.push(next.length);
    const repeats = !!next[0]?.history && matches(records[pivot]!, next[0], admitted);
    const overlap = records.slice(repeats ? pivot : boundary);
    if (
      (inclusive !== undefined && inclusive !== repeats) ||
      !overlap.every((r, i) => next[i] && valid(next[i]!, i) && matches(r, next[i], admitted))
    )
      return result('changed');
    inclusive = repeats;
    for (let i = overlap.length; i < next.length; i++) {
      const row = next[i]!;
      if (!valid(row, i)) return result('rejected');
      if (seen.has(row.record_id) || stamp(row) > stamp(records.at(-1)!)) return result('changed');
      if (i === overlap.length) paging.advances++;
      seen.add(row.record_id);
      records.push(row);
    }
    if (next.length < PREVIEW_LIMIT) return result('end_reached');
    if (next.length === overlap.length) return result('changed');
  }
  return result('limit');
}
function remember<T extends { expires: number }>(cache: Map<string, T>, additions: Map<string, T>) {
  const now = Date.now();
  for (const [id, ref] of cache) if (ref.expires <= now) cache.delete(id);
  for (const [id, ref] of additions) cache.set(id, ref);
  while (cache.size > 20000) cache.delete(cache.keys().next().value!);
}
const LIMITS = [100, 500, 2000, 10000];
/**
 * ha-eufy-cam#400: the trigger types of a doorbell press in a recording row. On a
 * HomeBase 3 both doorbell rings of one day carried 64 and every person or pet
 * recording 4 (ha-eufy-cam#353). The vendored type also numbers three motion
 * triggers 0, 1 and 2, so it is no set of flags and only an exact value counts.
 */
const RING_TRIGGERS: readonly unknown[] = [
  TriggerType.RING,
  TriggerType.MISSED_RING,
  TriggerType.ANSWER_RING,
];
const localTime = (date: Date): string => {
  if (!(date instanceof Date) || !Number.isFinite(date.valueOf()))
    throw new EufyError('invalid_recording_date');
  const p = (v: number) => String(v).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
};
const sameTime = (a: unknown, b: unknown): boolean =>
  a instanceof Date && b instanceof Date && a.valueOf() === b.valueOf();
/** ha-eufy-cam#499: whether a row read again is still the listed recording. */
const sameRow = (row: DatabaseQueryByDate | undefined, listed: DatabaseQueryByDate): boolean =>
  row !== undefined &&
  row.device_sn === listed.device_sn &&
  row.station_sn === listed.station_sn &&
  row.storage_path === listed.storage_path &&
  sameTime(row.start_time, listed.start_time) &&
  sameTime(row.end_time, listed.end_time);
export function calendarDate(day: string): Date {
  const date = new Date(`${day}T12:00:00`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    !Number.isFinite(date.valueOf()) ||
    localTime(date).slice(0, 10) !== day
  )
    throw new EufyError('invalid_recording_date');
  return date;
}
export async function completeHistory(
  read: (limit: number) => Promise<DatabaseQueryByDate[]>,
): Promise<DatabaseQueryByDate[]> {
  let previous = new Set<number>();
  for (const limit of LIMITS) {
    const rows = await read(limit);
    if (
      !Array.isArray(rows) ||
      rows.length > limit ||
      rows.some((r) => !Number.isSafeInteger(r.record_id))
    )
      throw new EufyError('invalid_history_page');
    const ids = new Set(rows.map((r) => r.record_id));
    if (ids.size !== rows.length || [...previous].some((id) => !ids.has(id)))
      throw new EufyError('history_changed');
    if (previous.size && ids.size === previous.size)
      throw new EufyError('history_completeness_unconfirmed');
    if (rows.length < limit) return rows;
    previous = ids;
  }
  throw new EufyError('history_completeness_unconfirmed');
}

/** ha-eufy-cam#380: the rows of one 10011 history page and the reply's oldest record ID. */
export interface HistoryPage {
  rows: DatabaseQueryByDate[];
  endId?: number;
}
/** Rows asked for per 10011 page, and the most pages one day may take. */
export const HISTORY_COUNT = 50;
export const HISTORY_PAGES = 200;
/** The only owner model whose capped 10006 day is read again with 10011. */
const HISTORY_OWNER_MODEL = h3MediaOwner.model;
/**
 * ha-eufy-cam#380: reads one day whose 10006 answer stayed capped page by page with
 * the 10011 history verb, newest first, and returns it only when it is complete.
 * Page 1 starts at record ID 0. Every later page starts at the oldest record ID of
 * the page before, which it must repeat as its first row. Each page has at most
 * HISTORY_COUNT safe-integer record IDs in strictly descending order, so every row
 * after the repeated one is older than it and was not seen before. A reply's
 * `end_id` must name its oldest row. A page shorter than HISTORY_COUNT is the last.
 * Every row of the capped 10006 answer must be in the result. The pages are read
 * after it for the same day, so a missing row, even one newer than the newest
 * history row, means the day changed or a reply answered another window. More
 * than HISTORY_PAGES pages are never called complete.
 */
export async function pagedHistory(
  read: (startId: number) => Promise<HistoryPage>,
  capped: readonly DatabaseQueryByDate[],
  verifyBoundary = false,
): Promise<DatabaseQueryByDate[]> {
  const result: DatabaseQueryByDate[] = [];
  let cursor: number | undefined;
  for (let page = 0; page < HISTORY_PAGES; page++) {
    const { rows, endId } = await read(cursor ?? 0);
    if (
      !Array.isArray(rows) ||
      rows.length > HISTORY_COUNT ||
      rows.some(
        (row, i) =>
          !Number.isSafeInteger(row?.record_id) ||
          (i > 0 && row.record_id >= rows[i - 1]!.record_id),
      )
    )
      throw new EufyError('invalid_history_page');
    const oldest = rows.at(-1)?.record_id;
    if (endId !== undefined && oldest !== undefined && endId !== oldest)
      throw new EufyError('history_changed');
    if (
      cursor !== undefined &&
      (rows[0]?.record_id !== cursor || (verifyBoundary && !sameRow(result.at(-1), rows[0])))
    )
      throw new EufyError('history_changed');
    result.push(...(cursor === undefined ? rows : rows.slice(1)));
    if (rows.length < HISTORY_COUNT) {
      const ids = new Set(result.map((row) => row.record_id));
      if (capped.some((row) => !ids.has(row.record_id))) throw new EufyError('history_changed');
      return result;
    }
    cursor = oldest;
  }
  throw new EufyError('history_completeness_unconfirmed');
}

/**
 * ha-eufy-cam#499: the most recordings one delete takes, and the most record IDs
 * one HomeBase delete command carries. A delete of more sends one command after
 * the other, each after the answer to the one before.
 */
export const DELETE_LIMIT = 100;
export const DELETE_BATCH = 20;

/** Whether a capped day of this owner is read again with 10011, see pagedHistory. */
const historyOwner = (station: Station): boolean => {
  try {
    return station.getModel() === HISTORY_OWNER_MODEL;
  } catch {
    return false;
  }
};

const operationOptions = (
  options: AbortSignal | RecordingOperationOptions | undefined,
): RecordingOperationOptions =>
  options instanceof AbortSignal ? { signal: options } : (options ?? {});
const elapsed = (from: number, to = performance.now()) =>
  Math.min(3_600_000, Math.max(0, Math.round(to - from)));
const databaseCode = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
const bounded = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value)
    ? Math.min(999_999, Math.max(-999_999, value))
    : null;
const validPath = (value: unknown) =>
  typeof value === 'string' && value.length > 0 && value.length <= 2048;
// Only send the observed local JPEG form back to a preview-only owner.
const previewImage = (value: string) =>
  validPath(value) && /^\/media\/(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_-]+\.jpg$/.test(value);
interface Page {
  /** The inner database command, such as 10006 or 10011. */
  command: number;
  /** The vendor command name its command result carries. */
  name: CommandName;
  limit: number;
  sent: number;
  ended?: number;
  answered: boolean;
  acked: boolean;
  ackCode: number | null;
  resultCode: number | null;
  rows: number | null;
}
/** A download's transfer as its observation records it. Times are performance.now() values. */
interface Transfer {
  sent: number;
  storageType: number | null;
  resultAt?: number;
  resultCode: number | null;
  announcedAt?: number;
  announcedBytes: number | null;
  startedAt?: number;
}
/**
 * Counts the rows of one list or probe answer by the checks the list applies,
 * without throwing. A row that is not an object counts as another device.
 */
function rowClasses(
  rows: unknown[],
  known: (deviceId: string) => boolean,
  ownerId: string,
  day: string,
): RecordingRowClasses {
  const classes = {
    own: 0,
    otherDevice: 0,
    stationMismatch: 0,
    invalidTime: 0,
    otherDay: 0,
    cipherId: 0,
  };
  for (const item of rows) {
    const row = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    if (typeof row.device_sn !== 'string' || !known(row.device_sn)) classes.otherDevice++;
    else if (row.station_sn !== ownerId || !validPath(row.storage_path)) classes.stationMismatch++;
    else classes.own++;
    if (row.cipher_id !== undefined) classes.cipherId++;
    let start: string | undefined;
    try {
      start = localTime(row.start_time as Date);
      localTime(row.end_time as Date);
    } catch {
      start = undefined;
    }
    if (start === undefined) classes.invalidTime++;
    else if (start.slice(0, 10) !== day) classes.otherDay++;
  }
  for (const key of Object.keys(classes) as (keyof RecordingRowClasses)[])
    classes[key] = Math.min(10000, classes[key]);
  return classes;
}
/**
 * The records of a 10017 answer in the row shape rowClasses reads. The vendored
 * session merges each record's history row and crop pictures by record ID. A
 * record without a history row has no storage path and no valid time.
 */
function probeRows(records: unknown): unknown {
  if (!Array.isArray(records)) return records;
  return records.map((item) => {
    const record = (
      typeof item === 'object' && item !== null ? item : {}
    ) as Partial<DatabaseQueryLocal>;
    const history = (
      typeof record.history === 'object' && record.history !== null ? record.history : {}
    ) as Partial<DatabaseQueryLocal['history']>;
    return {
      device_sn: record.device_sn,
      station_sn: record.station_sn,
      storage_path: history.storage_path,
      cipher_id: history.cipher_id,
      start_time: history.start_time,
      end_time: history.end_time,
    };
  });
}

const count = (value: unknown, max = 99999): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : null;
/** The reported fields of a transfer. A time not reached by `now` is `null`. */
function transferFields(
  transfer: Transfer,
  now: number,
  received: TransferCounts | undefined,
): RecordingTransferObservation {
  const since = (at: number | undefined) =>
    at === undefined || at > now ? null : elapsed(transfer.sent, at);
  const discarded = received?.discarded;
  return {
    storageType: transfer.storageType,
    resultCode: transfer.resultCode,
    resultMs: since(transfer.resultAt),
    announcedMs: since(transfer.announcedAt),
    announcedBytes: transfer.announcedBytes,
    startedMs: since(transfer.startedAt),
    endedMs: elapsed(transfer.sent, now),
    binaryDatagrams: count(received?.binaryDatagrams),
    videoDatagrams: count(received?.videoDatagrams),
    staleDatagrams: count(received?.staleDatagrams),
    queuedDatagrams: count(received?.queuedDatagrams),
    idleDatagrams: count(received?.idleDatagrams),
    unframedDatagrams: count(received?.unframedDatagrams),
    messageHeaders: count(received?.messageHeaders),
    binaryMessages: count(received?.binaryMessages),
    videoFrames: count(received?.videoFrames),
    otherCommand: count(received?.otherCommand, 65535),
    discarded: discarded === 'key_undecryptable' || discarded === 'key_missing' ? discarded : null,
    signCode: count(received?.signCode, 255),
    finishedBeforeStart:
      typeof received?.finishedBeforeStart === 'boolean' ? received.finishedBeforeStart : null,
    channelMoved: typeof received?.channelMoved === 'boolean' ? received.channelMoved : null,
  };
}
/**
 * Records one recording operation for its consumer's onObservation. Without that
 * callback it attaches no listener and reports nothing. It never throws into the
 * operation and never changes what the operation sends, waits for or returns.
 */
class Observation {
  stage: RecordingOperationStage = 'admission';
  private readonly started = performance.now();
  private readonly enabled: boolean;
  private owner: RecordingObservation['owner'] = 'station';
  private sessionOpen = false;
  private readonly pages: Page[] = [];
  private historyPages = 0;
  private unhandled = 0;
  private unhandledReason: RecordingObservation['unhandledReason'] = null;
  private unhandledResultCode: number | null = null;
  private classes: RecordingRowClasses | null = null;
  private transfer: Transfer | null = null;
  private blocks: RecordingPreviewOnly | undefined;
  private station: Station | undefined;
  private release = () => {};
  private reported = false;
  constructor(
    private readonly operation: RecordingOperation,
    private readonly callback: RecordingOperationOptions['onObservation'],
    /** The vendor commands whose session results belong to this operation's pages. */
    private readonly commands: readonly CommandName[] = [],
    /**
     * An inner command whose unhandled database replies belong to something else
     * and are not counted. Every other unhandled reply is.
     */
    private readonly ignoredReplyCommand?: number,
  ) {
    this.enabled = typeof callback === 'function';
  }
  /** The operation's owner, read once it is known. */
  bind(connection: Connection, id: string): void {
    if (!this.enabled) return;
    try {
      this.owner = connection.standalone?.(id) ? 'standalone' : 'station';
      this.sessionOpen = connection.connected?.(id) === true;
    } catch {
      // Observation only.
    }
  }
  /** Listens on the owner's session until the operation ends. */
  watch(station: Station): void {
    if (!this.enabled) return;
    this.station = station;
    // Commands with a query's name that were still waiting for their result when
    // this operation began belong to an earlier one. The session reports each with
    // the same custom data object it was sent with, so their results are skipped.
    // Other results are matched in send order to the pages sent with their name, so
    // a 10006 result never counts for a 10011 page and the other way round.
    // A download's command result is matched the same way, by its command name.
    const names =
      this.operation === 'download'
        ? [...this.commands, CommandName.DeviceStartDownload]
        : this.commands;
    const earlier: Set<unknown> = new Set();
    try {
      for (const name of names)
        for (const data of station.pendingCommandData(name)) earlier.add(data);
    } catch {
      // Observation only.
    }
    const result = (_station: Station, command: CommandResult) => {
      const name = command?.customData?.command?.name;
      if (name === undefined || !names.includes(name)) return;
      if (earlier.has(command.customData)) return;
      if (name === CommandName.DeviceStartDownload) {
        const transfer = this.transfer;
        if (!transfer || transfer.resultAt !== undefined) return;
        transfer.resultAt = performance.now();
        transfer.resultCode = bounded(command.return_code);
        return;
      }
      const page = this.pages.find((p) => !p.acked && p.name === name);
      if (!page) return;
      page.acked = true;
      page.ackCode = bounded(command.return_code);
    };
    const unhandled = (_station: Station, info: DatabaseUnhandled) => {
      if (this.ignoredReplyCommand !== undefined && info?.innerCmd === this.ignoredReplyCommand)
        return;
      this.unhandled = Math.min(99, this.unhandled + 1);
      this.unhandledReason =
        info?.reason === 'unknown_cmd' || info?.reason === 'parse_error' ? info.reason : null;
      this.unhandledResultCode = bounded(info?.resultCode);
    };
    // One transfer runs per owner at a time, so an announcement belongs to it.
    // A HomeBase 3 sends it on channel 255, not the camera's.
    const announced = (_station: Station, totalBytes: number) => {
      const transfer = this.transfer;
      if (!transfer || transfer.announcedAt !== undefined) return;
      transfer.announcedAt = performance.now();
      transfer.announcedBytes =
        Number.isInteger(totalBytes) && totalBytes >= 0 && totalBytes <= 0xffffffff
          ? totalBytes
          : null;
    };
    station.on('command result', result);
    station.on('database unhandled', unhandled);
    station.on('download announced', announced);
    this.release = () => {
      station.off('command result', result);
      station.off('database unhandled', unhandled);
      station.off('download announced', announced);
    };
  }
  /** A download is about to send its download command for a row with this storage type. */
  transferSend(storageType: unknown): void {
    if (!this.enabled) return;
    this.transfer = {
      sent: performance.now(),
      storageType:
        typeof storageType === 'number' &&
        Number.isInteger(storageType) &&
        storageType >= 0 &&
        storageType <= 99
          ? storageType
          : null,
      resultCode: null,
      announcedBytes: null,
    };
    // What the session receives during the transfer, observation only.
    try {
      this.station?.beginTransferCounts();
    } catch {
      // Observation only.
    }
  }
  /** The download's media started. */
  transferStarted(): void {
    if (this.transfer && this.transfer.startedAt === undefined)
      this.transfer.startedAt = performance.now();
  }
  /** Sends one query page. Pages are sequential. A send that throws leaves no page. */
  send(command: number, name: CommandName, limit: number, issue: () => void): void {
    this.stage = 'query';
    const page: Page | undefined = this.enabled
      ? {
          command,
          name,
          limit,
          sent: performance.now(),
          answered: false,
          acked: false,
          ackCode: null,
          resultCode: null,
          rows: null,
        }
      : undefined;
    if (page) this.pages.push(page);
    try {
      issue();
    } catch (error) {
      if (page) this.pages.splice(this.pages.indexOf(page), 1);
      throw error;
    }
    if (page && command === CommandType.CMD_DATABASE_QUERY_COMBINATION_WITH_AI)
      this.historyPages = Math.min(HISTORY_PAGES, this.historyPages + 1);
  }
  /** The answer to the latest page arrived. */
  answer(resultCode: unknown, rows: unknown): void {
    this.stage = 'validate';
    const page = this.pages.at(-1);
    if (!page || page.answered) return;
    page.answered = true;
    page.ended = performance.now();
    page.resultCode = bounded(resultCode);
    page.rows = Array.isArray(rows) ? Math.min(10000, rows.length) : null;
  }
  /** Counts the rows of the latest list or probe answer that carried a row array. */
  classify(rows: unknown, known: (deviceId: string) => boolean, ownerId: string, day: string) {
    if (!this.enabled || !Array.isArray(rows)) return;
    try {
      this.classes = rowClasses(rows, known, ownerId, day);
    } catch {
      // Observation only.
    }
  }
  /** Counts why a preview row has no playback. Without a reason the row is playable. */
  previewOnly(reason: keyof RecordingPreviewOnly | undefined): void {
    if (!this.enabled) return;
    this.blocks ??= { path: 0, account: 0, storage: 0, locked: 0, key: 0 };
    if (reason) this.blocks[reason] = Math.min(10000, this.blocks[reason] + 1);
  }
  /** Reports the operation once, with the error it failed with, if any. */
  finish(failure?: { error: unknown }): void {
    if (this.reported) return;
    this.reported = true;
    let received: TransferCounts | undefined;
    if (this.transfer)
      try {
        received = this.station?.endTransferCounts();
      } catch {
        // Observation only.
      }
    this.release();
    this.release = () => {};
    if (!this.enabled) return;
    const now = performance.now();
    const error = failure?.error;
    const code =
      error instanceof EufyError && /^[a-z][a-z0-9_]{0,63}$/.test(error.code)
        ? error.code
        : 'unexpected_error';
    const observation: RecordingObservation = {
      operation: this.operation,
      owner: this.owner,
      sessionOpen: this.sessionOpen,
      stage: this.stage,
      code: failure ? code : null,
      remoteCode: error instanceof EufyError ? bounded(error.remoteCode) : null,
      elapsedMs: elapsed(this.started, now),
      // The first two and the last two pages when more were sent.
      pages: (this.pages.length > 4
        ? [...this.pages.slice(0, 2), ...this.pages.slice(-2)]
        : this.pages
      ).map((page) => ({
        command: page.command,
        limit: page.limit,
        elapsedMs: elapsed(page.sent, page.ended ?? now),
        answered: page.answered,
        ackCode: page.ackCode,
        resultCode: page.resultCode,
        rows: page.rows,
      })),
      historyPages: this.historyPages,
      unhandledReplies: this.unhandled,
      unhandledReason: this.unhandledReason,
      unhandledResultCode: this.unhandledResultCode,
      rowClasses: this.classes && { ...this.classes },
      ...(this.blocks ? { previewOnly: { ...this.blocks } } : {}),
      transfer: this.transfer && transferFields(this.transfer, now, received),
    };
    try {
      this.callback!(observation);
    } catch {
      // Ignored by contract. The observation never alters the operation.
    }
  }
}

/** Only a complete query creates references eligible for deletion. */
export class RecordingAccess {
  private readonly operations = new Set<string>();
  private references = new Map<string, Reference>();
  // Separate namespace. Never retain video paths, record IDs or ciphers for previews.
  private readonly cursorTimeouts = new Map<string, number>();
  private readonly previewReferences = new Map<string, PreviewReference>();
  private readonly deletions = new Map<string, DeletionReference>();
  private readonly playbackReferences = new Map<string, PlaybackReference>();
  private readonly previewReads = new Map<
    string,
    { ids: ReadonlySet<string>; controller: AbortController }
  >();
  invalidatePreviews(changed: (id: string) => boolean): void {
    for (const id of this.cursorTimeouts.keys()) if (changed(id)) this.cursorTimeouts.delete(id);
    for (const [owner, { ids, controller }] of this.previewReads)
      if (changed(owner) || [...ids].some(changed)) controller.abort();
    for (const cache of [this.previewReferences, this.playbackReferences, this.deletions])
      for (const [id, ref] of cache)
        if (changed(ref.stationId) || changed(ref.deviceId)) cache.delete(id);
  }
  // Cards can keep a previous list open. A later reply (even one discarded
  // during paging) can revoke its grants, never create them. A different
  // camera can refer to the same file, so consider rows before filtering.
  private revokeConflicts(
    stationId: string,
    rows: DatabaseQueryLocal[],
    earlier?: Map<number, DatabaseQueryLocal>,
  ): void {
    if (
      !Array.isArray(rows) ||
      !rows.length ||
      (!this.playbackReferences.size && !this.deletions.size)
    )
      return;
    // The rejected page may name any file. Don't index an unbounded reply.
    if (rows.length > PREVIEW_LIMIT) {
      for (const cache of [this.playbackReferences, this.deletions])
        for (const [id, ref] of cache) if (ref.stationId === stationId) cache.delete(id);
      return;
    }
    const { files, byId, conflicts } = indexFiles(rows, earlier);
    // One file can be selected under different record IDs in different
    // lists. Collect both paths of any changed identity before removing
    // grants so that the result does not depend on insertion order.
    for (const ref of this.playbackReferences.values()) {
      if (ref.stationId !== stationId) continue;
      const current = byId.get(ref.recordId);
      if (
        current &&
        (current.history.storage_path !== ref.row.storage_path ||
          current.history.start_time?.valueOf() !== ref.startMs ||
          current.history.end_time?.valueOf() !== ref.endMs ||
          current.station_sn !== ref.stationId ||
          current.device_sn !== ref.deviceId ||
          current.history.device_type !== ref.deviceType)
      ) {
        conflicts.add(ref.row.storage_path);
        conflicts.add(current.history.storage_path);
      }
    }
    for (const ref of this.deletions.values()) {
      if (ref.stationId !== stationId) continue;
      const current = byId.get(ref.record.record_id);
      if (
        current &&
        (!matches(ref.record, current) ||
          current.history.device_type !== ref.record.history.device_type)
      ) {
        conflicts.add(ref.record.history.storage_path);
        conflicts.add(current.history.storage_path);
      }
    }
    for (const [id, ref] of this.playbackReferences) {
      if (ref.stationId !== stationId) continue;
      const path = ref.row.storage_path;
      const file = files.get(path);
      if (!file && !conflicts.has(path)) continue;
      const route = this.connection.playback?.(stationId, ref.deviceId);
      if (
        !file ||
        conflicts.has(path) ||
        file[0]!.station_sn !== stationId ||
        file[0]!.device_sn !== ref.deviceId ||
        file[0]!.history.device_type !== ref.deviceType ||
        !route ||
        route === 'key_missing' ||
        route.cipherId !== ref.row.cipher_id ||
        playbackBlock(file, route, true)
      )
        this.playbackReferences.delete(id);
    }
    for (const [id, ref] of this.deletions) {
      if (ref.stationId !== stationId) continue;
      const path = ref.record.history.storage_path;
      const file = files.get(path);
      if (!file && !conflicts.has(path)) continue;
      const route = this.connection.deletion?.(stationId, ref.deviceId);
      if (!file || conflicts.has(path) || !route || !uniqueDelete(ref.record, file, route))
        this.deletions.delete(id);
    }
  }
  private transfers = new Set<Promise<unknown>>();
  constructor(
    private readonly connection: Connection,
    private readonly lifetime: AbortSignal,
  ) {}
  busy(id: string): boolean {
    return this.operations.has(id);
  }
  get active(): boolean {
    return this.operations.size > 0;
  }
  /** Reports the operation exactly once, before its promise settles. */
  private async observed<T>(observation: Observation, operation: () => Promise<T>): Promise<T> {
    try {
      const result = await operation();
      observation.finish();
      return result;
    } catch (error) {
      observation.finish({ error });
      throw error;
    }
  }
  private async run<T>(
    id: string,
    options: RecordingOperationOptions,
    observation: Observation,
    action: (station: Station, abort: AbortSignal) => Promise<T>,
    previewIds?: ReadonlySet<string>,
  ): Promise<T> {
    if (this.operations.has(id) || this.connection.busy(id)) throw new EufyError('station_busy');
    this.operations.add(id);
    const controller = previewIds && new AbortController();
    if (previewIds && controller) this.previewReads.set(id, { ids: previewIds, controller });
    const abort = AbortSignal.any([
      ...(controller ? [controller.signal] : []),
      this.lifetime,
      AbortSignal.timeout(60000),
      ...(options.signal ? [options.signal] : []),
    ]);
    let station: Station | undefined;
    try {
      observation.stage = 'connect';
      station = await this.connection.station(id, abort, options.onProgress, options.onLookup);
      observation.watch(station);
      observation.stage = 'query';
      return await action(station, abort);
    } catch (error) {
      await station?.close();
      throw error;
    } finally {
      this.previewReads.delete(id);
      this.operations.delete(id);
    }
  }
  private page(
    station: Station,
    start: Date,
    end: Date,
    limit: number,
    abort: AbortSignal,
    observation: Observation,
    classify: (rows: unknown) => void,
  ): Promise<DatabaseQueryByDate[]> {
    return awaitEvent(
      station,
      'database query by date',
      () =>
        observation.send(
          CommandType.CMD_DATABASE_QUERY_BY_DATE,
          CommandName.StationDatabaseQueryByDate,
          limit,
          () => station.databaseQueryByDate([], start, end, 0, 0, 0, limit),
        ),
      (_s, code, rows) => {
        observation.answer(code, rows);
        classify(rows);
        if (code !== 0 || !Array.isArray(rows))
          throw new EufyError('history_rejected', databaseCode(code));
        return rows;
      },
      abort,
    );
  }
  /** ha-eufy-cam#380: one 10011 history page of the day, with the usual page bound. */
  private historyPage(
    station: Station,
    start: Date,
    end: Date,
    startId: number,
    abort: AbortSignal,
    observation: Observation,
    classify: (rows: unknown) => void,
    tracks?: RecordingTracks,
  ): Promise<HistoryPage> {
    return awaitEvent(
      station,
      'database query history',
      () =>
        observation.send(
          CommandType.CMD_DATABASE_QUERY_COMBINATION_WITH_AI,
          CommandName.StationDatabaseQueryHistory,
          HISTORY_COUNT,
          () => station.databaseQueryHistory(start, end, startId, HISTORY_COUNT),
        ),
      (_s, code, rows, meta: DatabaseQueryHistoryMeta | undefined) => {
        observation.answer(code, rows);
        classify(rows);
        if (code !== 0 || !Array.isArray(rows))
          throw new EufyError('history_rejected', databaseCode(code));
        tracks?.page(rows, meta?.links);
        return { rows, endId: meta?.endId };
      },
      abort,
    );
  }
  /** Every row of one local day of the owner, from complete 10006 pages or, on a capped HomeBase 3, 10011 pages. */
  private async dayRows(
    station: Station,
    stationId: string,
    day: string,
    abort: AbortSignal,
    observation: Observation,
    tracks?: RecordingTracks,
  ): Promise<DatabaseQueryByDate[]> {
    const start = calendarDate(day),
      end = new Date(start);
    end.setDate(end.getDate() + 1);
    const classify = (rows: unknown) =>
      observation.classify(
        rows,
        (id) => this.connection.knownCamera(id, stationId),
        stationId,
        day,
      );
    let capped: DatabaseQueryByDate[] = [];
    let cappedLimit = 0;
    let primary: DatabaseQueryByDate[] | undefined;
    try {
      const complete = await completeHistory(async (limit) => {
        cappedLimit = limit;
        return (capped = await this.page(station, start, end, limit, abort, observation, classify));
      });
      if (!tracks || complete.length < 2) return complete;
      primary = complete;
    } catch (error) {
      // ha-eufy-cam#380: a HomeBase 3 caps one 10006 answer at 100 rows on some
      // firmware, so a larger count returns the same rows, fewer than it asked
      // for. Only that outcome reads the same day again with 10011. A day that
      // fills every count still fails at the 10,000-row bound.
      if (
        !(error instanceof EufyError && error.code === 'history_completeness_unconfirmed') ||
        capped.length >= cappedLimit ||
        !historyOwner(station)
      )
        throw error;
    }
    const history = await pagedHistory(
      (startId) =>
        this.historyPage(station, start, end, startId, abort, observation, classify, tracks),
      capped,
      !!tracks,
    );
    if (tracks) {
      const index = new Map(history.map((row) => [row.record_id, row]));
      if (capped.some((row) => !sameRow(index.get(row.record_id), row)))
        throw new EufyError('history_changed');
    }
    // The second read may enrich a complete list, never replace its fields or membership.
    return primary ?? history;
  }
  async list(
    stationId: string,
    day: string,
    cameraIds?: string[],
    options?: AbortSignal | RecordingOperationOptions,
  ): Promise<{ recordings: Recording[]; complete: true; returned: number }> {
    const settings = operationOptions(options);
    const observation = new Observation('list', settings.onObservation, [
      CommandName.StationDatabaseQueryByDate,
      CommandName.StationDatabaseQueryHistory,
    ]);
    observation.bind(this.connection, stationId);
    return this.observed(observation, () =>
      this.queryList(stationId, day, cameraIds, settings, observation),
    );
  }
  private async queryList(
    stationId: string,
    day: string,
    cameraIds: string[] | undefined,
    settings: RecordingOperationOptions,
    observation: Observation,
  ): Promise<{ recordings: Recording[]; complete: true; returned: number }> {
    calendarDate(day);
    if (this.connection.previewCameras?.(stationId)) throw new EufyError('camera_media_unverified');
    if (cameraIds?.some((id) => !this.connection.knownCamera(id, stationId)))
      throw new EufyError('invalid_camera_filter');
    return this.run(stationId, settings, observation, async (station, abort) => {
      const homeBase3 = historyOwner(station);
      const tracks = settings.tracking === true && homeBase3 ? new RecordingTracks() : undefined;
      const rows = await this.dayRows(station, stationId, day, abort, observation, tracks);
      const visible = new Map<number, Recording>();
      const recordings: Recording[] = [];
      const references = new Map<string, Reference>();
      for (const row of rows) {
        if (!this.connection.knownCamera(row.device_sn, stationId)) continue;
        if (
          row.station_sn !== stationId ||
          typeof row.storage_path !== 'string' ||
          !row.storage_path ||
          row.storage_path.length > 2048
        )
          throw new EufyError('invalid_recording');
        const start = localTime(row.start_time),
          end = localTime(row.end_time);
        if (start.slice(0, 10) !== day || (cameraIds && !cameraIds.includes(row.device_sn)))
          continue;
        const id = randomUUID();
        references.set(id, { stationId, row, expires: Date.now() + 15 * 60000 });
        recordings.push({
          id,
          stationId,
          deviceId: row.device_sn,
          start,
          end,
          bytes: row.folder_size || 0,
          thumbnail:
            typeof row.thumb_path === 'string' &&
            row.thumb_path.length > 0 &&
            row.thumb_path.length <= 2048,
          ring: RING_TRIGGERS.includes(row.trigger_type),
          // ha-eufy-cam#583: trigger 1 alone is also a motion code.
          ...(homeBase3 && row.trigger_type === TriggerType.MOTION2 && row.hasAutomationId === true
            ? { linked: true }
            : {}),
        });
        if (tracks) visible.set(row.record_id, recordings.at(-1)!);
      }
      tracks?.apply(visible);
      remember(this.references, references);
      return {
        recordings: recordings.sort((a, b) => b.start.localeCompare(a.start)),
        complete: true,
        returned: rows.length,
      };
    });
  }
  async calendar(
    stationId: string,
    month: string,
    options?: AbortSignal | RecordingOperationOptions,
  ): Promise<string[]> {
    const settings = operationOptions(options);
    const observation = new Observation('calendar', settings.onObservation, [
      CommandName.StationDatabaseCountByDate,
    ]);
    observation.bind(this.connection, stationId);
    return this.observed(observation, () =>
      this.queryCalendar(stationId, month, settings, observation),
    );
  }
  private async queryCalendar(
    stationId: string,
    month: string,
    settings: RecordingOperationOptions,
    observation: Observation,
  ): Promise<string[]> {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new EufyError('invalid_recording_date');
    const cameras = this.connection.previewCameras?.(stationId);
    if (cameras?.size === 0) throw new EufyError('camera_media_unverified');
    const start = calendarDate(month + '-01'),
      end = new Date(start);
    end.setMonth(end.getMonth() + 1);
    return this.run(
      stationId,
      settings,
      observation,
      async (station, abort) => {
        const rows = await awaitEvent<DatabaseCountByDate[]>(
          station,
          'database count by date',
          () =>
            observation.send(
              CommandType.CMD_DATABASE_COUNT_BY_DATE,
              CommandName.StationDatabaseCountByDate,
              0,
              () => station.databaseCountByDate(start, end),
            ),
          (_s, code, rows) => {
            observation.answer(code, rows);
            if (code !== 0 || !Array.isArray(rows))
              throw new EufyError('calendar_rejected', databaseCode(code));
            return rows;
          },
          abort,
        );
        return [
          ...new Set(
            rows
              .filter((r) => r.count > 0)
              .map((r) => localTime(r.day).slice(0, 10))
              .filter((day) => day.startsWith(month + '-')),
          ),
        ].sort();
      },
      cameras && new Set(cameras.keys()),
    );
  }
  /** Shared wire request for the standalone diagnostic and the read-only preview page. */
  private newestPage<T>(
    id: string,
    day: string,
    settings: RecordingOperationOptions,
    observation: Observation,
    accept: (
      code: unknown,
      records: DatabaseQueryLocal[],
      read: (cursor: string, timeout: number) => Promise<PreviewReply>,
      abort: AbortSignal,
      close: () => Promise<void>,
    ) => T,
    previewIds?: ReadonlySet<string>,
  ) {
    const start = calendarDate(day),
      end = new Date(start);
    end.setDate(end.getDate() + 1);
    return this.run(
      id,
      settings,
      observation,
      async (station, abort) => {
        // Preserve the record identities across replies even if paging is
        // interrupted before the caller can process the completed list.
        const earlier = new Map<number, DatabaseQueryLocal>();
        const request = (cursor: string, timeout?: number) =>
          awaitEvent<PreviewReply>(
            station,
            'database query local',
            () =>
              observation.send(
                CommandType.CMD_DATABASE_QUERY_LOCAL,
                CommandName.StationDatabaseQueryLocal,
                PREVIEW_LIMIT,
                () => station.databaseQueryLocalNewest(start, end, cursor),
              ),
            (_s, code: unknown, records: DatabaseQueryLocal[]) => {
              this.revokeConflicts(id, records, earlier);
              observation.answer(code, records);
              observation.classify(
                probeRows(records),
                (deviceId) => this.connection.knownCamera(deviceId, id),
                id,
                day,
              );
              return { code, records };
            },
            abort,
            timeout,
          );
        const first = await request('0');
        if (abort.aborted) throw new EufyError('cancelled');
        return accept(first.code, first.records, request, abort, async () => {
          await station.close();
        });
      },
      previewIds,
    );
  }
  async previews(
    stationId: string,
    day: string,
    cameraIds?: string[],
    options?: AbortSignal | RecordingOperationOptions,
  ): Promise<RecordingPreviewPage> {
    const settings = operationOptions(options);
    const observation = new Observation(
      'list',
      settings.onObservation,
      [CommandName.StationDatabaseQueryLocal],
      CommandType.CMD_DATABASE_QUERY_LATEST_INFO,
    );
    observation.bind(this.connection, stationId);
    return this.observed(observation, async () => {
      const admitted = this.connection.previewCameras?.(stationId);
      if (!admitted?.size) throw new EufyError('camera_media_unverified');
      if (cameraIds !== undefined && !Array.isArray(cameraIds))
        throw new EufyError('invalid_camera_filter');
      const selected = new Set(cameraIds ?? admitted.keys());
      for (const id of selected)
        if (!admitted.has(id)) throw new EufyError('invalid_camera_filter');
      return this.newestPage(
        stationId,
        day,
        settings,
        observation,
        async (code, first, read, abort, close) => {
          if (code !== 0 || !Array.isArray(first))
            throw new EufyError('history_rejected', databaseCode(code));
          if (first.length > PREVIEW_LIMIT) throw new EufyError('invalid_history_page');
          const { records, observed, failure, ...coverage } = await previewHistory(
            stationId,
            day,
            first,
            read,
            abort,
            close,
            admitted,
            settings.previewFirstPageOnly === true ||
              (this.cursorTimeouts.get(stationId) ?? 0) > Date.now(),
            Math.min(performance.now() + 20000, settings.previewDeadline ?? Infinity),
          );
          if (abort.aborted) throw new EufyError('cancelled');
          const current = this.connection.previewCameras?.(stationId);
          if (!current || [...selected].some((id) => current.get(id) !== admitted.get(id)))
            throw new EufyError('camera_media_unverified');
          if (coverage.paging.end === 'timeout')
            this.cursorTimeouts.set(stationId, Date.now() + 15 * 60000);
          const recordings: Recording[] = [];
          const references = new Map<string, PreviewReference>();
          const playback = new Map<string, PlaybackReference>();
          const deletions = new Map<string, DeletionReference>();
          // Check all cameras before filtering. Picture-only and adjacent-day
          // rows cannot participate in a reliable before/after comparison.
          const { files, conflicts } = indexFiles(observed);
          const eligible =
            coverage.paging.end === 'end_reached' &&
            observed.every(
              (r) =>
                r?.history &&
                Number.isFinite(r.history.start_time?.valueOf()) &&
                localTime(r.history.start_time).slice(0, 10) === day,
            );
          const expires = Date.now() + 15 * 60000;
          for (const [index, record] of records.entries()) {
            const deviceId = record?.device_sn;
            // A picture-only row or an unselected sibling cannot grant a thumbnail.
            if (!deviceId || !selected.has(deviceId) || !record.history) continue;
            const row = record.history;
            if (
              record.station_sn !== stationId ||
              row.device_type !== admitted.get(deviceId) ||
              !validPath(row.storage_path)
            )
              throw new EufyError('invalid_recording');
            const start = localTime(row.start_time),
              end = localTime(row.end_time);
            if (row.end_time < row.start_time) throw new EufyError('invalid_recording_date');
            if (start.slice(0, 10) !== day) continue;
            const id = randomUUID();
            const path = previewImage(row.thumb_path) ? row.thumb_path : undefined;
            references.set(id, { stationId, deviceId, path, expires });
            const access = this.connection.playback?.(stationId, deviceId);
            const route = access === 'key_missing' ? undefined : access;
            let playbackId: string | undefined;
            const file = files.get(row.storage_path)!;
            const conflict =
              failure?.code === 'invalid_history_page' || conflicts.has(row.storage_path);
            const block = route && (conflict ? 'path' : playbackBlock(file, route, eligible));
            if (access) observation.previewOnly(access === 'key_missing' ? 'key' : block);
            if (route && !block) {
              playbackId = randomUUID();
              playback.set(playbackId, {
                stationId,
                deviceId,
                deviceType: row.device_type,
                recordId: record.record_id,
                startMs: row.start_time.valueOf(),
                endMs: row.end_time.valueOf(),
                expires,
                row: {
                  storage_path: row.storage_path,
                  storage_type: row.storage_type,
                  cipher_id: route.cipherId,
                },
              });
            }
            const deletion = this.connection.deletion?.(stationId, deviceId);
            let deletionId: string | undefined;
            if (
              eligible &&
              deletion &&
              !conflict &&
              Number.isSafeInteger(record.record_id) &&
              record.record_id > 0 &&
              uniqueDelete(record, file, deletion)
            ) {
              const cursor = index < PREVIEW_LIMIT ? '0' : stamp(records[index - 1]!);
              deletionId = randomUUID();
              deletions.set(deletionId, { stationId, deviceId, day, record, cursor, expires });
            }
            recordings.push({
              id,
              ...(deletionId ? { deletionId } : {}),
              ...(playbackId ? { playbackId } : {}),
              stationId,
              deviceId,
              start,
              end,
              bytes:
                Number.isSafeInteger(row.folder_size) && row.folder_size > 0 ? row.folder_size : 0,
              thumbnail: path !== undefined,
              ring: RING_TRIGGERS.includes(row.trigger_type),
            });
          }
          remember(this.previewReferences, references);
          remember(this.playbackReferences, playback);
          const reason = coverage.paging.end;
          if (reason !== 'end_reached' && !(reason === 'limit' && settings.previewFirstPageOnly))
            observation.finish({
              error:
                failure ??
                new EufyError(
                  {
                    timeout: 'device_request_timeout',
                    limit: 'history_completeness_unconfirmed',
                    changed: 'history_changed',
                    rejected: 'history_rejected',
                  }[reason],
                ),
            });
          remember(this.deletions, deletions);
          return {
            recordings: recordings.sort((a, b) => b.start.localeCompare(a.start)),
            returned: records.length,
            ...coverage,
          };
        },
        selected,
      );
    });
  }
  /**
   * ha-eufy-cam#178: sends one read-only 10017 request for the newest page of at
   * most 20 records of today, the process's local date, to an experimental
   * standalone owner, and resolves with its observation for every outcome after
   * admission. Anything but a standalone owner is refused before any connection.
   * It creates no recording reference and never changes a capability. A failure
   * after the connection was requested closes the owner's session as for the
   * other operations, except `connection_busy`, which leaves the other attempt's
   * session alone. An answer, also one with a non-zero database result, keeps it
   * open.
   */
  async probe(
    id: string,
    options?: Omit<RecordingOperationOptions, 'onObservation'>,
  ): Promise<RecordingObservation> {
    if (!this.connection.standalone?.(id)) throw new EufyError('operation_outside_hardware_scope');
    const settings = operationOptions(options);
    let result: RecordingObservation | undefined;
    const observation = new Observation(
      'probe',
      (reported) => (result = reported),
      [CommandName.StationDatabaseQueryLocal],
      // The vendored Station sends the latest-info query 10013 at every connect.
      CommandType.CMD_DATABASE_QUERY_LATEST_INFO,
    );
    observation.bind(this.connection, id);
    try {
      const day = localTime(new Date()).slice(0, 10);
      const answer = await this.newestPage(id, day, settings, observation, (code) => ({ code }));
      observation.finish(
        answer.code === 0
          ? undefined
          : {
              error: new EufyError('history_rejected', databaseCode(answer.code)),
            },
      );
    } catch (error) {
      observation.finish({ error });
    }
    return result!;
  }
  async deleteSelected(id: string, signal?: AbortSignal): Promise<RecordingDeletionResult> {
    const ref = this.deletions.get(id);
    this.deletions.delete(id);
    const transmission: { sends: number } = { sends: 0 };
    let issued = false;
    let resultCode: number | null = null;
    const rejected = (reason: RecordingDeletionResult['reason']): RecordingDeletionResult => ({
      outcome: 'rejected',
      reason,
      sends: transmission.sends,
      resultCode,
    });
    const unknown = (): RecordingDeletionResult => ({
      outcome: 'unknown',
      reason: 'uncertain',
      sends: transmission.sends,
      resultCode,
    });
    if (!ref || ref.expires <= Date.now()) return rejected('expired');
    const { stationId, deviceId, day, record, cursor } = ref;
    const start = calendarDate(day),
      end = new Date(start);
    end.setDate(end.getDate() + 1);
    const observation = new Observation('delete', undefined, [
      CommandName.StationDatabaseQueryLocal,
      CommandName.StationDatabaseDelete,
    ]);
    let notSent: 'busy' | 'disconnected' | 'changed' | 'expired' | undefined;
    try {
      return await this.run<RecordingDeletionResult>(
        stationId,
        { signal },
        observation,
        async (station, abort) => {
          // The selected deletion handle was already consumed at admission.
          const earlier = new Map([[record.record_id, record]]);
          const read = async () => {
            const tx = transaction();
            return awaitEvent<DatabaseQueryLocal[]>(
              station,
              'database query local',
              () => station.databaseQueryLocalNewest(start, end, cursor, tx),
              (_s, code, rows: DatabaseQueryLocal[], reply, explicit) => {
                if (reply !== tx) return;
                this.revokeConflicts(stationId, rows, earlier);
                if (
                  code !== 0 ||
                  !explicit ||
                  !Array.isArray(rows) ||
                  rows.length > PREVIEW_LIMIT ||
                  new Set(rows.map((r) => r.record_id)).size !== rows.length ||
                  rows.some(
                    (r) =>
                      !Number.isSafeInteger(r.record_id) ||
                      !r.history ||
                      r.station_sn !== stationId ||
                      !r.device_sn ||
                      !validPath(r.history.storage_path) ||
                      localTime(r.history.start_time).slice(0, 10) !== day,
                  )
                )
                  throw new EufyError('invalid_history_page');
                return rows;
              },
              abort,
            );
          };
          const before = await read();
          const current = before.find((r) => r.record_id === record.record_id);
          const authorized = () => {
            const route = this.connection.deletion?.(stationId, deviceId);
            return (
              !!current &&
              !!route &&
              !abort.aborted &&
              ref.expires > Date.now() &&
              current.history.account === record.history.account &&
              deletable(current.history, route)
            );
          };
          const route = this.connection.deletion?.(stationId, deviceId);
          if (
            !route ||
            !authorized() ||
            !current ||
            before.some(
              (r) => r !== current && r.history.storage_path === record.history.storage_path,
            ) ||
            !matches(record, current) ||
            current.history.device_type !== record.history.device_type
          )
            return rejected(ref.expires <= Date.now() ? 'expired' : 'changed');
          const tx = transaction();
          const result = await awaitEvent<'accepted' | 'rejected' | 'unknown'>(
            station,
            'database delete',
            () => {
              issued = true;
              for (const [key, value] of this.playbackReferences)
                if (
                  value.stationId === stationId &&
                  value.row.storage_path === record.history.storage_path
                )
                  this.playbackReferences.delete(key);
              for (const [key, value] of this.deletions)
                if (value.stationId === stationId && value.record.record_id === record.record_id)
                  this.deletions.delete(key);
              try {
                station.databaseDelete([record.record_id], tx, transmission, () => {
                  if (authorized()) return true;
                  notSent = ref.expires <= Date.now() ? 'expired' : 'changed';
                  return false;
                });
                if (notSent) throw new EufyError('recording_expired');
              } catch (error) {
                if (error instanceof DeleteNotSent) {
                  notSent = error.reason;
                }
                throw error;
              }
            },
            (_s, code, failed, reply, explicit) => {
              if (reply !== tx) return;
              resultCode = Number.isSafeInteger(code) ? code : null;
              if (!explicit || !Number.isInteger(code) || !Array.isArray(failed)) return 'unknown';
              if (failed.length === 1 && failed[0] === record.record_id) return 'rejected';
              return code === 0 && failed.length === 0 ? 'accepted' : 'unknown';
            },
            abort,
          );
          if (result === 'rejected') return rejected('station');
          if (result === 'unknown') return unknown();
          const after = await read();
          if (
            abort.aborted ||
            // A full page of newer clips can hide the target without deleting it.
            (after.length === PREVIEW_LIMIT && !after.some((row) => stamp(row) < stamp(record))) ||
            after.some(
              (r) =>
                r.record_id === record.record_id ||
                r.history.storage_path === record.history.storage_path,
            ) ||
            before.some(
              (r) =>
                r !== current &&
                !after.some((a) => matches(r, a) && r.history.account === a.history.account),
            )
          )
            return unknown();
          return {
            outcome: 'confirmed',
            reason: 'confirmed',
            sends: transmission.sends,
            resultCode,
          };
        },
        new Set([deviceId]),
      );
    } catch (error) {
      if (notSent) return rejected(notSent);
      if (issued) return unknown();
      const code = error instanceof EufyError ? error.code : '';
      if (['station_busy', 'connection_busy'].includes(code)) return rejected('busy');
      if (
        [
          'device_connection_failed',
          'device_disconnected',
          'device_request_timeout',
          'station_unresponsive',
          'device_request_failed',
          'local_port_unavailable',
          'connection_failed',
        ].includes(code) ||
        (code === 'cancelled' && !signal?.aborted && observation.stage === 'connect')
      )
        return rejected('disconnected');
      return rejected('changed');
    } finally {
      observation.finish();
    }
  }
  private reference(id: string): Reference {
    const ref = this.references.get(id);
    if (!ref || ref.expires <= Date.now()) throw new EufyError('recording_expired');
    return ref;
  }
  /**
   * ha-eufy-cam#499: deletes recordings of one HomeBase owner from its storage.
   * Every ID must come from a list of that owner and be unexpired. The days of
   * the IDs are read again first, and a row that changed or went fails the
   * delete before any delete command. The HomeBase then receives the record IDs
   * in commands of at most DELETE_BATCH, one after the other. A command counts
   * as confirmed only when its answer has result 0 and names no failed record.
   * The IDs of every sent command's records, also those of other lists, are
   * dropped after it, confirmed or not. The client sends each command once.
   * The vendored session can still send it again (docs/API.md).
   */
  async delete(
    ids: string[],
    options?: AbortSignal | RecordingOperationOptions,
  ): Promise<{ deleted: number }> {
    const settings = operationOptions(options);
    const observation = new Observation('delete', settings.onObservation, [
      CommandName.StationDatabaseQueryByDate,
      CommandName.StationDatabaseQueryHistory,
      CommandName.StationDatabaseDelete,
    ]);
    return this.observed(observation, () => this.deleteRecords(ids, settings, observation));
  }
  private async deleteRecords(
    ids: string[],
    settings: RecordingOperationOptions,
    observation: Observation,
  ): Promise<{ deleted: number }> {
    // The length is read once. A copy by index ignores a custom iterator and
    // turns the holes of a sparse array into undefined, which fails the string check.
    const count = Array.isArray(ids) ? ids.length : 0;
    if (!Number.isSafeInteger(count) || count < 1 || count > DELETE_LIMIT)
      throw new EufyError('invalid_recording_selection');
    const list: unknown[] = Array.from({ length: count }, (_, i) => ids[i]);
    if (list.some((id) => typeof id !== 'string') || new Set(list).size !== list.length)
      throw new EufyError('invalid_recording_selection');
    const refs = (list as string[]).map((id) => this.reference(id));
    const stationId = refs[0]!.stationId;
    observation.bind(this.connection, stationId);
    if (refs.some((ref) => ref.stationId !== stationId))
      throw new EufyError('invalid_recording_selection');
    if (this.connection.standalone?.(stationId))
      throw new EufyError('operation_outside_hardware_scope');
    for (const ref of refs) this.connection.camera(ref.row.device_sn);
    if (refs.some((ref) => !Number.isSafeInteger(ref.row.record_id)))
      throw new EufyError('invalid_recording');
    // A list only returns rows whose local start falls on its day.
    const days = new Map<string, Reference[]>();
    for (const ref of refs) {
      const day = localTime(ref.row.start_time).slice(0, 10);
      days.set(day, [...(days.get(day) ?? []), ref]);
    }
    // Two lists give the same row two IDs. The HomeBase receives each record once.
    const records = [...new Set(refs.map((ref) => ref.row.record_id))];
    const result = await this.run(stationId, settings, observation, async (station, abort) => {
      if (!station.hasCommand(CommandName.StationDatabaseDelete))
        throw new EufyError('operation_outside_hardware_scope');
      // A record ID names a row only while that row exists, and the HomeBase may
      // give a freed ID to a new recording. Only rows read unchanged in this
      // operation are deleted. Every day is read before the first delete command.
      for (const [day, listed] of days) {
        const rows = new Map(
          (await this.dayRows(station, stationId, day, abort, observation)).map((row) => [
            row.record_id,
            row,
          ]),
        );
        const stale = listed.filter((ref) => !sameRow(rows.get(ref.row.record_id), ref.row));
        if (stale.length > 0) {
          this.drop(
            stationId,
            stale.map((ref) => ref.row.record_id),
          );
          // Outside the session's failure path, which would close a sound session.
          return undefined;
        }
      }
      let deleted = 0;
      for (let i = 0; i < records.length; i += DELETE_BATCH) {
        const batch = records.slice(i, i + DELETE_BATCH);
        let issued = false;
        try {
          await awaitEvent(
            station,
            'database delete',
            () =>
              observation.send(
                CommandType.CMD_DATABASE_DELETE,
                CommandName.StationDatabaseDelete,
                batch.length,
                () => {
                  issued = true;
                  station.databaseDelete(batch);
                },
              ),
            (_s, code: unknown, failed: unknown) => {
              observation.answer(code, failed);
              if (code !== 0 || !Array.isArray(failed) || failed.length > 0)
                throw new EufyError('recording_delete_failed', databaseCode(code));
              return true;
            },
            abort,
          );
        } finally {
          // A confirmed record is gone and an unconfirmed one may be. Either way
          // its IDs go, so only a new list names what remains.
          if (issued) this.drop(stationId, batch);
        }
        deleted += batch.length;
      }
      return { deleted };
    });
    if (!result) throw new EufyError('recording_expired');
    return result;
  }
  /** Drops every reference of the owner to these records, also those of other lists. */
  private drop(stationId: string, records: readonly number[]): void {
    const gone = new Set(records);
    for (const [id, ref] of this.references)
      if (ref.stationId === stationId && gone.has(ref.row.record_id)) this.references.delete(id);
  }
  async thumbnail(id: string, options?: AbortSignal | RecordingOperationOptions): Promise<Buffer> {
    const settings = operationOptions(options);
    const observation = new Observation('thumbnail', settings.onObservation);
    return this.observed(observation, () => this.readThumbnail(id, settings, observation));
  }
  private async readThumbnail(
    id: string,
    settings: RecordingOperationOptions,
    observation: Observation,
  ): Promise<Buffer> {
    const ref = this.previewReferences.get(id) ?? this.reference(id);
    if (
      !('row' in ref) &&
      (ref.expires <= Date.now() ||
        !this.connection.previewCameras?.(ref.stationId)?.has(ref.deviceId))
    )
      throw new EufyError('recording_expired');
    const path = 'row' in ref ? ref.row.thumb_path : ref.path;
    observation.bind(this.connection, ref.stationId);
    if (typeof path !== 'string' || !path || path.length > 2048)
      throw new EufyError('thumbnail_unavailable');
    if ('row' in ref) this.connection.camera(ref.row.device_sn);
    return this.run(
      ref.stationId,
      settings,
      observation,
      (station, abort) =>
        awaitEvent(
          station,
          'image download',
          () => station.downloadImage(path),
          (_s, file, data) => {
            if (file !== path) return undefined;
            observation.stage = 'validate';
            if (
              !Buffer.isBuffer(data) ||
              data.length < 3 ||
              data.length > 5_000_000 ||
              data[0] !== 255 ||
              data[1] !== 216 ||
              data[2] !== 255
            )
              throw new EufyError('invalid_thumbnail');
            return 'row' in ref ? data : previewThumbnail(data);
          },
          abort,
        ),
      'row' in ref ? undefined : new Set([ref.deviceId]),
    );
  }
  async download(id: string, options?: AbortSignal | RecordingDownloadOptions) {
    const settings: RecordingDownloadOptions = operationOptions(options);
    const observation = new Observation('download', settings.onObservation);
    return this.observed(observation, () => this.startDownload(id, settings, observation));
  }
  private async startDownload(
    id: string,
    settings: RecordingDownloadOptions,
    observation: Observation,
  ) {
    const ref = this.playbackReferences.get(id) ?? this.reference(id);
    const stationId = ref.stationId;
    if (ref.expires <= Date.now()) throw new EufyError('recording_expired');
    observation.bind(this.connection, stationId);
    if (this.operations.has(stationId) || this.connection.busy(stationId))
      throw new EufyError('station_busy');
    // A standalone owner needs a cloud cipher for a record with any cipher ID, as
    // the vendor download checks. The client never fetches one, so refuse before
    // any connection or device command.
    if (
      this.connection.standalone?.(stationId) &&
      (ref.row.cipher_id as number | null | undefined) !== undefined
    )
      throw new EufyError('recording_cipher_unavailable');
    const controller = 'deviceId' in ref ? new AbortController() : undefined;
    const fullCamera = 'deviceId' in ref ? undefined : this.connection.camera(ref.row.device_sn);
    this.operations.add(stationId);
    if (controller && 'deviceId' in ref)
      this.previewReads.set(stationId, { ids: new Set([ref.deviceId]), controller });
    const abort = AbortSignal.any([
      ...(controller ? [controller.signal] : []),
      this.lifetime,
      AbortSignal.timeout(60000),
      ...(settings.signal ? [settings.signal] : []),
    ]);
    let station: Station | undefined;
    let frames: ReturnType<typeof recordingFrames> | undefined;
    const release = () => {
      frames?.close();
      this.previewReads.delete(stationId);
      this.operations.delete(stationId);
    };
    try {
      observation.stage = 'connect';
      station = await this.connection.station(
        stationId,
        abort,
        settings.onProgress,
        settings.onLookup,
      );
      observation.watch(station);
      let camera = fullCamera;
      if ('deviceId' in ref) {
        const current = () => {
          if (abort.aborted) throw new EufyError('cancelled');
          const route = this.connection.playback?.(stationId, ref.deviceId);
          if (
            !route ||
            route === 'key_missing' ||
            route.cipherId !== ref.row.cipher_id ||
            route.camera.getStationSerial() !== stationId ||
            this.playbackReferences.get(id) !== ref ||
            ref.expires <= Date.now()
          )
            throw new EufyError('recording_expired');
          return route;
        };
        const route = current();
        const disconnected = () => controller?.abort();
        station.once('close', disconnected);
        try {
          const key = await route.key(abort, current);
          camera = current().camera;
          frames = recordingFrames(key, route.cipherId);
        } finally {
          station.off('close', disconnected);
        }
      }
      if (!camera) throw new EufyError('recording_expired');
      observation.stage = 'transfer';
      observation.transferSend(ref.row.storage_type);
      const transfer = await downloadRecording(
        station,
        camera,
        ref.row,
        abort,
        settings.onFrameTiming,
        settings.onVideoFrameTiming,
        frames?.decode,
      );
      observation.transferStarted();
      const cleanup = transfer.completed
        .then(async (result) => {
          if (!result.complete) await station?.close();
          release();
        })
        .catch(release);
      this.transfers.add(cleanup);
      void cleanup.then(() => this.transfers.delete(cleanup));
      return transfer;
    } catch (error) {
      try {
        await station?.close();
      } finally {
        release();
      }
      throw error;
    }
  }
  async close(): Promise<void> {
    this.references.clear();
    this.previewReferences.clear();
    this.playbackReferences.clear();
    this.deletions.clear();
    await Promise.allSettled(this.transfers);
  }
}
