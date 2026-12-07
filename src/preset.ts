import type { Station } from './vendor/http/station.js';
import type { Device } from './vendor/http/device.js';
import { CommandType } from './vendor/p2p/types.js';
import { CommandName } from './vendor/http/types.js';
import { sendCameraCommand } from './camera-command.js';

/**
 * ha-eufy-cam#229: one preset move and its HomeBase result. Resolves with the
 * time from the send to that result. A result is acceptance by the HomeBase,
 * never proof that the camera finished moving. Sends once and never retries.
 */
export function movePreset(
  station: Station,
  camera: Device,
  preset: number,
  signal: AbortSignal,
  timeoutMs = 40000,
): Promise<number> {
  return sendCameraCommand(
    station,
    camera,
    {
      commandType: CommandType.CMD_FLOODLIGHT_SET_MOTION_PRESET_POSITION,
      name: CommandName.DevicePresetPosition,
      value: preset,
      unconfirmed: 'preset_move_unconfirmed',
      rejected: 'preset_move_rejected',
      failed: 'preset_move_failed',
      send: () => station.presetPosition(camera, preset),
    },
    signal,
    timeoutMs,
  );
}
