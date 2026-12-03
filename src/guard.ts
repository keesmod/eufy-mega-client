import type { Station } from './vendor/http/station.js';
import type { CommandResult } from './vendor/p2p/models.js';
import { CommandType } from './vendor/p2p/types.js';
import { PropertyName } from './vendor/http/types.js';
import { awaitEvent } from './operations.js';
import { EufyError } from './types.js';

/** Modes every HomeBase accepts as a command. */
export const guardModes = new Set([0, 1, 2, 3, 4, 5, 47, 63]);
/**
 * ha-eufy-cam#275: modes read from a HomeBase. 6 is Off, which a keypad sets.
 * The client sends 6 only to a HomeBase with an admitted keypad.
 */
export const observedGuardModes = new Set([...guardModes, 6]);
/** ha-eufy-cam#275: Off, accepted as a command only with an admitted keypad. */
export const KEYPAD_GUARD_MODE = 6;

/** Repeated P2P values count as observations; cached cloud values never do. */
export async function readGuardMode(
  station: Station,
  signal: AbortSignal,
  timeoutMs = 10000,
): Promise<number> {
  return awaitEvent(
    station,
    'parameter observed',
    () => station.getCameraInfo(),
    (_s, type, value, source) => {
      const mode = Number(value);
      return type === CommandType.CMD_SET_ARMING && source === 'p2p' && observedGuardModes.has(mode)
        ? mode
        : undefined;
    },
    signal,
    timeoutMs,
  );
}

/** One write, followed by a device read. An ACK alone cannot complete this. */
export function changeGuardMode(
  station: Station,
  mode: number,
  signal: AbortSignal,
  timeoutMs = 20000,
): Promise<void> {
  if (signal.aborted) return Promise.reject(new EufyError('cancelled'));
  return new Promise((resolve, reject) => {
    let acknowledged = false,
      observed = false,
      done = false;
    const clean = () => {
      clearTimeout(timer);
      station.off('command result', command);
      station.off('parameter observed', observation);
      station.off('close', closed);
      signal.removeEventListener('abort', cancel);
    };
    const finish = (error?: EufyError) => {
      if (done) return;
      done = true;
      clean();
      error ? reject(error) : resolve();
    };
    const command = (_s: Station, result: CommandResult) => {
      const property = result.customData?.property;
      if (
        result.command_type !== CommandType.CMD_SET_ARMING ||
        property?.name !== PropertyName.StationGuardMode ||
        Number(property.value) !== mode
      )
        return;
      if (result.return_code !== 0) {
        finish(new EufyError('guard_mode_rejected', result.return_code));
        return;
      }
      acknowledged = true;
      // Confirm with telemetry obtained after the command was acknowledged.
      try {
        station.getCameraInfo();
      } catch {
        finish(new EufyError('guard_mode_unconfirmed'));
      }
    };
    const observation = (_s: Station, type: number, value: string, source: string) => {
      if (
        acknowledged &&
        type === CommandType.CMD_SET_ARMING &&
        source === 'p2p' &&
        Number(value) === mode
      )
        observed = true;
      if (acknowledged && observed) finish();
    };
    const closed = () => finish(new EufyError('guard_mode_unconfirmed'));
    const cancel = () => finish(new EufyError('guard_mode_unconfirmed'));
    const timer = setTimeout(closed, timeoutMs);
    station.on('command result', command);
    station.on('parameter observed', observation);
    station.on('close', closed);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      station.setGuardMode(mode);
    } catch {
      finish(new EufyError('guard_mode_rejected'));
    }
  });
}
