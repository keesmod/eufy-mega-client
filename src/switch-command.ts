import type { Station } from './vendor/http/station.js';
import type { Device } from './vendor/http/device.js';
import type { CommandResult } from './vendor/p2p/models.js';
import type { CommandType } from './vendor/p2p/types.js';
import type { PropertyName } from './vendor/http/types.js';
import { ErrorCode } from './vendor/p2p/types.js';
import { EufyError } from './types.js';

/** One on or off command for a camera property, and the error codes of its outcomes. */
export interface SwitchCommand {
  /** The command type of the result that settles it. */
  readonly commandType: CommandType;
  /** The vendored property that the send names in its custom data. */
  readonly property: PropertyName;
  /** The connection owner gave no result, or its session gave up on the command. */
  readonly unconfirmed: string;
  /** The connection owner answered with another code. */
  readonly rejected: string;
  /** The vendored send threw, so the command never left. */
  readonly failed: string;
  /** Sends the command once. */
  send(): void;
}

/**
 * ha-eufy-cam#360, #396: sends one switch command and waits for its own result
 * from the connection owner. Resolves with the time from the send to that
 * result. A result is acceptance by the connection owner, never proof of the
 * switched state. Sends once and never retries.
 */
export function sendSwitch(
  station: Station,
  camera: Device,
  value: boolean,
  command: SwitchCommand,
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
      const sent = outcome.customData?.property;
      if (
        outcome.command_type !== command.commandType ||
        outcome.channel !== channel ||
        sent?.name !== command.property ||
        sent.value !== value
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
