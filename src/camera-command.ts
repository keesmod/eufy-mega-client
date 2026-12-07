import type { Station } from './vendor/http/station.js';
import type { Device } from './vendor/http/device.js';
import type { CommandResult } from './vendor/p2p/models.js';
import type { CommandType } from './vendor/p2p/types.js';
import type { CommandName } from './vendor/http/types.js';
import { ErrorCode } from './vendor/p2p/types.js';
import { EufyError } from './types.js';

/** One camera command that names a vendored command, and the error codes of its outcomes. */
export interface CameraCommand {
  /** The command type of the result that settles it. */
  readonly commandType: CommandType;
  /** The vendored command that the send names in its custom data. */
  readonly name: CommandName;
  /** The value that the send names in its custom data. */
  readonly value: number;
  /** The HomeBase gave no result, or its session gave up on the command. */
  readonly unconfirmed: string;
  /** The HomeBase answered with another code. */
  readonly rejected: string;
  /** The vendored send threw, so the command never left. */
  readonly failed: string;
  /** Sends the command once. */
  send(): void;
}

/**
 * ha-eufy-cam#229, #430: sends one camera command and waits for its own
 * HomeBase result. Resolves with the time from the send to that result. A
 * result is acceptance by the HomeBase, never proof that the camera finished
 * moving. Sends once and never retries.
 */
export function sendCameraCommand(
  station: Station,
  camera: Device,
  command: CameraCommand,
  signal: AbortSignal,
  timeoutMs = 40000,
): Promise<number> {
  if (signal.aborted) return Promise.reject(new EufyError('cancelled'));
  return new Promise((resolve, reject) => {
    const channel = camera.getChannel();
    let done = false,
      sentAt = 0;
    const clean = () => {
      clearTimeout(timer);
      station.off('command result', result);
      station.off('close', unconfirmed);
      station.off('connection error', unconfirmed);
      signal.removeEventListener('abort', unconfirmed);
    };
    const finish = (error?: EufyError) => {
      if (done) return;
      done = true;
      clean();
      if (error) reject(error);
      else resolve(Math.max(0, Math.round(performance.now() - sentAt)));
    };
    const result = (_s: Station, outcome: CommandResult) => {
      const sent = outcome.customData?.command;
      if (
        outcome.command_type !== command.commandType ||
        outcome.channel !== channel ||
        sent?.name !== command.name ||
        sent.value !== command.value
      )
        return;
      const code = outcome.return_code;
      if (code === 0) finish();
      // The session's own results: it gave up on the command, or the command aged out of its queue.
      else if (code === ErrorCode.ERROR_COMMAND_TIMEOUT || code === ErrorCode.ERROR_CONNECT_TIMEOUT)
        finish(new EufyError(command.unconfirmed, code));
      else finish(new EufyError(command.rejected, code));
    };
    const unconfirmed = () => finish(new EufyError(command.unconfirmed));
    const timer = setTimeout(unconfirmed, timeoutMs);
    station.on('command result', result);
    station.on('close', unconfirmed);
    station.on('connection error', unconfirmed);
    signal.addEventListener('abort', unconfirmed, { once: true });
    sentAt = performance.now();
    try {
      command.send();
    } catch {
      finish(new EufyError(command.failed));
    }
  });
}
