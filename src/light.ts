import type { Station } from './vendor/http/station.js';
import type { Device } from './vendor/http/device.js';
import type { CommandResult } from './vendor/p2p/models.js';
import { CommandType, ErrorCode } from './vendor/p2p/types.js';
import { PropertyName } from './vendor/http/types.js';
import { EufyError } from './types.js';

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
  if (signal.aborted) return Promise.reject(new EufyError('cancelled'));
  return new Promise((resolve, reject) => {
    const channel = camera.getChannel();
    let done = false,
      sentAt = 0;
    const clean = () => {
      clearTimeout(timer);
      station.off('command result', command);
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
    const command = (_s: Station, result: CommandResult) => {
      const sent = result.customData?.property;
      if (
        result.command_type !== CommandType.CMD_SET_FLOODLIGHT_MANUAL_SWITCH ||
        result.channel !== channel ||
        sent?.name !== PropertyName.DeviceLight ||
        sent.value !== on
      )
        return;
      const code = result.return_code;
      if (code === 0) finish();
      // The session's own results: it gave up on the command, or the command aged out of its queue.
      else if (code === ErrorCode.ERROR_COMMAND_TIMEOUT || code === ErrorCode.ERROR_CONNECT_TIMEOUT)
        finish(new EufyError('light_switch_unconfirmed', code));
      else finish(new EufyError('light_switch_rejected', code));
    };
    const unconfirmed = () => finish(new EufyError('light_switch_unconfirmed'));
    const timer = setTimeout(unconfirmed, timeoutMs);
    station.on('command result', command);
    station.on('close', unconfirmed);
    station.on('connection error', unconfirmed);
    signal.addEventListener('abort', unconfirmed, { once: true });
    sentAt = performance.now();
    try {
      station.switchLight(camera, on);
    } catch {
      finish(new EufyError('light_switch_failed'));
    }
  });
}
