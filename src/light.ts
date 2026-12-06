import type { Station } from './vendor/http/station.js';
import type { Device } from './vendor/http/device.js';
import { CommandType } from './vendor/p2p/types.js';
import { PropertyName } from './vendor/http/types.js';
import { sendSwitch } from './switch-command.js';

/**
 * ha-eufy-cam#360: one light switch command and its HomeBase result. Resolves
 * with the time from the send to that result. A result is acceptance by the
 * HomeBase, never proof that the light is on or off. Sends once and never
 * retries.
 */
export function switchLight(
  station: Station,
  camera: Device,
  on: boolean,
  signal: AbortSignal,
  timeoutMs = 40000,
): Promise<number> {
  return sendSwitch(
    station,
    camera,
    on,
    {
      commandType: CommandType.CMD_SET_FLOODLIGHT_MANUAL_SWITCH,
      property: PropertyName.DeviceLight,
      unconfirmed: 'light_switch_unconfirmed',
      rejected: 'light_switch_rejected',
      failed: 'light_switch_failed',
      send: () => station.switchLight(camera, on),
    },
    signal,
    timeoutMs,
  );
}
