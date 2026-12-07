import type { Writable } from 'node:stream';
import type { Station } from './vendor/http/station.js';
import type { Device } from './vendor/http/device.js';
import { EufyError } from './types.js';

/**
 * ha-eufy-cam#434: waits for one of the station's channel events after `issue`.
 * `talkback error` for the channel rejects with `failure`, and so do a closed or
 * failed session, the abort signal and the timeout. Sends once.
 */
function talkbackEvent<T>(
  station: Station,
  channel: number,
  event: 'talkback started' | 'talkback stopped',
  issue: () => void,
  accept: (...args: any[]) => T,
  failure: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<T> {
  if (signal.aborted) return Promise.reject(new EufyError('cancelled'));
  return new Promise((resolve, reject) => {
    let done = false;
    const clean = () => {
      clearTimeout(timer);
      station.off(event, receive);
      station.off('talkback error', refused);
      station.off('close', unconfirmed);
      station.off('connection error', unconfirmed);
      signal.removeEventListener('abort', unconfirmed);
    };
    const finish = (error: EufyError | undefined, value?: T) => {
      if (done) return;
      done = true;
      clean();
      if (error) reject(error);
      else resolve(value as T);
    };
    const receive = (_s: Station, eventChannel: number, ...rest: unknown[]) => {
      if (eventChannel === channel) finish(undefined, accept(...rest));
    };
    const refused = (_s: Station, eventChannel: number) => {
      if (eventChannel === channel) finish(new EufyError(`${failure}_rejected`));
    };
    const unconfirmed = () => finish(new EufyError(`${failure}_unconfirmed`));
    const timer = setTimeout(unconfirmed, timeoutMs);
    station.on(event, receive);
    station.on('talkback error', refused);
    station.on('close', unconfirmed);
    station.on('connection error', unconfirmed);
    signal.addEventListener('abort', unconfirmed, { once: true });
    try {
      issue();
    } catch {
      finish(new EufyError(`${failure}_failed`));
    }
  });
}

/**
 * ha-eufy-cam#434: starts talkback for a camera whose live stream runs on this
 * station's session, with the unchanged vendored command. Resolves with the
 * session's talkback stream once the session reports it started. Sends once
 * and never retries.
 */
export function openTalkback(
  station: Station,
  camera: Device,
  signal: AbortSignal,
  timeoutMs = 10000,
): Promise<Writable> {
  return talkbackEvent(
    station,
    camera.getChannel(),
    'talkback started',
    () => station.startTalkback(camera),
    (stream: Writable) => stream,
    'talkback_start',
    signal,
    timeoutMs,
  );
}

/**
 * ha-eufy-cam#434: stops talkback with the unchanged vendored command and
 * waits until the session reports it stopped. Sends once and never retries.
 */
export function closeTalkback(
  station: Station,
  camera: Device,
  signal: AbortSignal,
  timeoutMs = 5000,
): Promise<void> {
  return talkbackEvent(
    station,
    camera.getChannel(),
    'talkback stopped',
    () => station.stopTalkback(camera),
    () => undefined,
    'talkback_stop',
    signal,
    timeoutMs,
  );
}

/**
 * Ends the session's local talkback state for a channel without a command,
 * after the camera's live stream ended. The vendored station refuses its own
 * stop then, and a session left in talkback state counts as streaming.
 */
export function resetTalkback(station: Station, camera: Device): void {
  try {
    if (!station.isTalkbackOngoing(camera)) return;
    station['p2pSession'].stopTalkback(camera.getChannel());
  } catch {
    // A closed or replaced session holds no talkback state.
  }
}

/** One AAC ADTS frame: the sync word, no CRC or with it, and a length that matches. */
export function isAdtsFrame(frame: unknown): frame is Buffer {
  if (!Buffer.isBuffer(frame) || frame.length < 7 || frame.length > 2048) return false;
  if (frame[0] !== 0xff || (frame[1]! & 0xf6) !== 0xf0) return false;
  const length = ((frame[3]! & 0x03) << 11) | (frame[4]! << 3) | (frame[5]! >> 5);
  return length === frame.length;
}
