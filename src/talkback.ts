import type { Writable } from 'node:stream';
import type { Station } from './vendor/http/station.js';
import type { Device } from './vendor/http/device.js';
import type { CommandResult } from './vendor/p2p/models.js';
import { CommandType, ErrorCode } from './vendor/p2p/types.js';
import { CommandName } from './vendor/http/types.js';
import { EufyError } from './types.js';

/**
 * ha-eufy-cam#434: sends one talkback command and waits for its outcome on the
 * camera's channel. The command's own result decides a refusal: a non-zero
 * code rejects, -133 and -134, the session's own timeouts, as unconfirmed. A
 * start succeeds with the session's `talkback started` and its stream, a stop
 * with a zero result. A dropped audio frame, which the session also reports as
 * a talkback error, decides nothing. A closed or failed session, the abort
 * signal and the bound end the wait unconfirmed.
 */
function talkbackCommand<T>(
  station: Station,
  camera: Device,
  name: CommandName.DeviceStartTalkback | CommandName.DeviceStopTalkback,
  issue: () => void,
  failure: 'talkback_start' | 'talkback_stop',
  signal: AbortSignal,
  timeoutMs: number,
): Promise<T> {
  if (signal.aborted) return Promise.reject(new EufyError('cancelled'));
  const channel = camera.getChannel();
  return new Promise((resolve, reject) => {
    let done = false;
    const clean = () => {
      clearTimeout(timer);
      station.off('talkback started', started);
      station.off('command result', result);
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
    const started = (_s: Station, eventChannel: number, stream: Writable) => {
      if (name === CommandName.DeviceStartTalkback && eventChannel === channel)
        finish(undefined, stream as T);
    };
    const result = (_s: Station, outcome: CommandResult) => {
      if (outcome.channel !== channel || outcome.customData?.command?.name !== name) return;
      const code = outcome.return_code;
      if (code === 0) {
        // A start succeeds with its stream, which the session reports right after the result.
        if (name === CommandName.DeviceStopTalkback) finish(undefined);
      } else if (
        code === ErrorCode.ERROR_COMMAND_TIMEOUT ||
        code === ErrorCode.ERROR_CONNECT_TIMEOUT
      )
        finish(new EufyError(`${failure}_unconfirmed`, code));
      else finish(new EufyError(`${failure}_rejected`, code));
    };
    const unconfirmed = () => finish(new EufyError(`${failure}_unconfirmed`));
    const timer = setTimeout(unconfirmed, timeoutMs);
    station.on('talkback started', started);
    station.on('command result', result);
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
 * How a camera's talkback starts and stops. `vendored` is the vendored
 * station's own choice per model. `command` sends `CMD_START_TALKBACK` (1005)
 * and `CMD_STOP_TALKBACK` (1006) with value 0, the vendored station's own
 * command for cameras such as a SoloCam under a HomeBase. ha-eufy-cam#434: the
 * vendored station starts a T8160 locally without any command, and its HomeBase
 * 3 then played nothing on the maintainer bench, while this command played the
 * audio.
 */
export type TalkbackRoute = 'vendored' | 'command';

/** The vendored station's int command for a talkback start or stop on the camera's channel. */
function talkbackInt(
  station: Station,
  camera: Device,
  commandType: CommandType.CMD_START_TALKBACK | CommandType.CMD_STOP_TALKBACK,
  name: CommandName.DeviceStartTalkback | CommandName.DeviceStopTalkback,
): void {
  // The vendored station refuses talkback without the camera's live stream on its session too.
  if (!station.isLiveStreaming(camera)) throw new EufyError('live_not_running');
  station['p2pSession'].sendCommandWithInt(
    { commandType, value: 0, channel: camera.getChannel() },
    { command: { name } },
  );
}

/**
 * ha-eufy-cam#434: starts talkback for a camera whose live stream runs on this
 * station's session, on the camera's route. Resolves with the session's
 * talkback stream once the session reports it started. The client sends it
 * once and never retries it.
 */
export function openTalkback(
  station: Station,
  camera: Device,
  signal: AbortSignal,
  timeoutMs = 10000,
  route: TalkbackRoute = 'vendored',
): Promise<Writable> {
  return talkbackCommand(
    station,
    camera,
    CommandName.DeviceStartTalkback,
    route === 'command'
      ? () =>
          talkbackInt(
            station,
            camera,
            CommandType.CMD_START_TALKBACK,
            CommandName.DeviceStartTalkback,
          )
      : () => station.startTalkback(camera),
    'talkback_start',
    signal,
    timeoutMs,
  );
}

/**
 * ha-eufy-cam#434: stops talkback on the camera's route and waits for its zero
 * result. A refused stop rejects. The client sends it once and never retries
 * it.
 */
export function closeTalkback(
  station: Station,
  camera: Device,
  signal: AbortSignal,
  timeoutMs = 5000,
  route: TalkbackRoute = 'vendored',
): Promise<void> {
  return talkbackCommand(
    station,
    camera,
    CommandName.DeviceStopTalkback,
    route === 'command'
      ? () =>
          talkbackInt(
            station,
            camera,
            CommandType.CMD_STOP_TALKBACK,
            CommandName.DeviceStopTalkback,
          )
      : () => station.stopTalkback(camera),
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

/**
 * One AAC ADTS frame as the camera's talkback takes it: AAC LC, 16 kHz, mono,
 * one raw data block, with or without CRC, at most 2048 bytes, and a length
 * field that matches the buffer.
 */
export function isAdtsFrame(frame: unknown): frame is Buffer {
  if (!Buffer.isBuffer(frame) || frame.length < 7 || frame.length > 2048) return false;
  if (frame[0] !== 0xff || (frame[1]! & 0xf6) !== 0xf0) return false;
  const profile = frame[2]! >> 6,
    rate = (frame[2]! >> 2) & 0x0f,
    channels = ((frame[2]! & 0x01) << 2) | (frame[3]! >> 6),
    blocks = frame[6]! & 0x03;
  if (profile !== 1 || rate !== 8 || channels !== 1 || blocks !== 0) return false;
  const length = ((frame[3]! & 0x03) << 11) | (frame[4]! << 3) | (frame[5]! >> 5);
  return length === frame.length;
}
