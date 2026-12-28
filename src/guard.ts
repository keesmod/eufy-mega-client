import type { Station } from './vendor/http/station.js';
import type { PropertyMetadataNumeric } from './vendor/http/interfaces.js';
import type { CommandResult } from './vendor/p2p/models.js';
import { CommandType, ErrorCode } from './vendor/p2p/types.js';
import { PropertyName } from './vendor/http/types.js';
import { awaitEvent } from './operations.js';
import { EufyError, type WireDevice } from './types.js';
import { customGuardModeNames } from './guard-mode-names.js';

/** Standard guard modes. A station can admit a subset. */
export const guardModes = new Set([0, 1, 2, 3, 4, 5, 47, 63]);
/**
 * ha-eufy-cam#275: modes read from a HomeBase. 6 is Off, which a keypad sets.
 * The client sends 6 only to a HomeBase with an admitted keypad.
 */
const observedGuardModes = new Set([...guardModes, 6]);
/** ha-eufy-cam#275: Off, accepted as a command only with an admitted keypad. */
export const KEYPAD_GUARD_MODE = 6;

/** Never interpret an empty parameter or a boolean as Away (0) or Home (1). */
export function observedGuardMode(value: unknown): number | undefined {
  const mode = typeof value === 'string' && /^(?:0|[1-9]\d?)$/.test(value) ? Number(value) : value;
  return typeof mode === 'number' && observedGuardModes.has(mode) ? mode : undefined;
}

/** #554: only configured custom slots on the verified HomeBase 2 route. */
export function homeBase2GuardModes(station: Station, owner: WireDevice): number[] {
  if (!station.hasProperty(PropertyName.StationGuardMode)) return [];
  const property = station.getPropertyMetadata(PropertyName.StationGuardMode);
  if (property.type !== 'number' || property.writeable !== true || property.readable !== true)
    return [];
  const { states } = property as PropertyMetadataNumeric;
  if (!states || typeof states !== 'object' || Array.isArray(states)) return [];
  const names = customGuardModeNames(owner).guardModeNames;
  return [...guardModes].filter(
    (mode) =>
      Object.hasOwn(states, mode) &&
      typeof states[mode] === 'string' &&
      (mode < 3 || mode > 5 || !!names?.[mode]),
  );
}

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
      return type === CommandType.CMD_SET_ARMING && source === 'p2p'
        ? observedGuardMode(value)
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
  authorize?: () => void,
): Promise<void> {
  if (signal.aborted) return Promise.reject(new EufyError('cancelled'));
  return new Promise((resolve, reject) => {
    let dispatched = !authorize,
      acknowledged = false,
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
        !dispatched ||
        result.command_type !== CommandType.CMD_SET_ARMING ||
        property?.name !== PropertyName.StationGuardMode ||
        observedGuardMode(property.value) !== mode
      )
        return;
      if (result.return_code !== 0) {
        const code = result.return_code;
        const uncertain =
          code === ErrorCode.ERROR_COMMAND_TIMEOUT ||
          code === ErrorCode.ERROR_CONNECT_TIMEOUT ||
          code === ErrorCode.ERROR_FAILED_TO_REQUEST;
        finish(new EufyError(uncertain ? 'guard_mode_unconfirmed' : 'guard_mode_rejected', code));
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
        observedGuardMode(value) === mode
      )
        observed = true;
      if (acknowledged && observed) finish();
    };
    const interrupted = (beforeSend: string) =>
      finish(new EufyError(dispatched ? 'guard_mode_unconfirmed' : beforeSend));
    const closed = () => interrupted('device_disconnected');
    const cancel = () => interrupted('cancelled');
    const timer = setTimeout(() => interrupted('device_request_timeout'), timeoutMs);
    station.on('command result', command);
    station.on('parameter observed', observation);
    station.on('close', closed);
    signal.addEventListener('abort', cancel, { once: true });
    // The local queue can outlive a discovery, a caller or the account session.
    // A one-shot command must still be authorized at its actual dispatch.
    const dispatchOnce = authorize
      ? () => {
          if (dispatched || done || signal.aborted) return false;
          try {
            authorize();
            dispatched = true;
            return true;
          } catch (error) {
            finish(error instanceof EufyError ? error : new EufyError('invalid_guard_mode'));
            return false;
          }
        }
      : undefined;
    try {
      station.setGuardMode(mode, dispatchOnce);
    } catch {
      finish(new EufyError('guard_mode_rejected'));
    }
  });
}
