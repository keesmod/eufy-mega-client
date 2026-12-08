import type { Station } from './vendor/http/station.js';
import type { Device } from './vendor/http/device.js';
import { CommandType, PanTiltDirection as WireDirection } from './vendor/p2p/types.js';
import { CommandName } from './vendor/http/types.js';
import { sendCameraCommand } from './camera-command.js';
import type { PanTiltDirection } from './types.js';

/** ha-eufy-cam#430: the vendored rotate type of each step direction. 360° rotation is not offered. */
export const panTiltDirections: Readonly<Record<PanTiltDirection, WireDirection>> = Object.freeze({
  left: WireDirection.LEFT,
  right: WireDirection.RIGHT,
  up: WireDirection.UP,
  down: WireDirection.DOWN,
});

/** True only for one of the four step directions, never for an inherited key. */
export function isPanTiltDirection(value: unknown): value is PanTiltDirection {
  return typeof value === 'string' && Object.hasOwn(panTiltDirections, value);
}

/**
 * ha-eufy-cam#430: one pan or tilt step and the result of its connection
 * owner, a HomeBase 3 or the standalone camera itself. Resolves with the time
 * from the send to that result. A result is acceptance, never proof that the
 * camera finished moving. Sends once and never retries.
 */
export function stepPanTilt(
  station: Station,
  camera: Device,
  direction: PanTiltDirection,
  signal: AbortSignal,
  timeoutMs = 40000,
): Promise<number> {
  const wire = panTiltDirections[direction];
  return sendCameraCommand(
    station,
    camera,
    {
      commandType: CommandType.CMD_INDOOR_ROTATE,
      name: CommandName.DevicePanAndTilt,
      value: wire,
      unconfirmed: 'pan_tilt_step_unconfirmed',
      rejected: 'pan_tilt_step_rejected',
      failed: 'pan_tilt_step_failed',
      send: () => station.panAndTilt(camera, wire),
    },
    signal,
    timeoutMs,
  );
}
