import type { Station } from './vendor/http/station.js';
import type { Device } from './vendor/http/device.js';
import { CommandType } from './vendor/p2p/types.js';
import { ParamType, PropertyName } from './vendor/http/types.js';
import { sendSwitch } from './switch-command.js';
import type { WireDevice } from './types.js';

/** ha-eufy-cam#396: the route on which an exact profile offers the camera switch. */
export type EnableRoute = 'h3' | 'standalone';

/**
 * ha-eufy-cam#396: the parameter that holds a camera's enabled state on each
 * route, the key of the vendored enabled property there. Under a HomeBase 3
 * it is the switch command's own type, as the HomeBase reports it in its
 * device information. A standalone indoor camera keeps it as its open-device
 * parameter.
 */
export const enableParameters: Readonly<Record<EnableRoute, number>> = Object.freeze({
  h3: CommandType.CMD_DEVS_SWITCH,
  standalone: ParamType.OPEN_DEVICE,
});

/**
 * ha-eufy-cam#396: reads an enabled parameter strictly. Under a HomeBase 3 the
 * value is inverted: 0 is on and 1 is off, as a HomeBase 3 with a T8160
 * reported it on 2026-12-06. A standalone indoor camera reads only true as on
 * and false as off, the form the vendored property reads. No hardware has
 * shown that parameter, so a number there stays unknown rather than guessed.
 * Anything else is unknown.
 */
export function enabledValue(route: EnableRoute, value: unknown): boolean | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (route === 'h3') return text === '0' ? true : text === '1' ? false : null;
  return text === 'true' ? true : text === 'false' ? false : null;
}

/** ha-eufy-cam#396: the enabled parameter of a cloud inventory row, read as above. */
export function cloudEnabled(route: EnableRoute, row: WireDevice | undefined): boolean | null {
  const params = Array.isArray(row?.params) ? row.params : [];
  const key = enableParameters[route];
  return enabledValue(route, params.findLast((p) => p?.param_type === key)?.param_value);
}

/**
 * ha-eufy-cam#396: one camera switch command and its result from the
 * connection owner, a HomeBase 3 or the standalone camera itself. Resolves
 * with the time from the send to that result. A result is acceptance, never
 * proof that the camera is on or off. Sends once and never retries.
 */
export function switchEnabled(
  station: Station,
  camera: Device,
  enabled: boolean,
  signal: AbortSignal,
  timeoutMs = 40000,
): Promise<number> {
  return sendSwitch(
    station,
    camera,
    enabled,
    {
      commandType: CommandType.CMD_DEVS_SWITCH,
      property: PropertyName.DeviceEnabled,
      unconfirmed: 'enable_switch_unconfirmed',
      rejected: 'enable_switch_rejected',
      failed: 'enable_switch_failed',
      send: () => station.enableDevice(camera, enabled),
    },
    signal,
    timeoutMs,
  );
}
