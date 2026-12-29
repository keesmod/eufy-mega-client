import { EufyError, type DeviceSetting, type SettingValue } from './types.js';
import type { Station } from './vendor/http/station.js';
import type { CommandResult } from './vendor/p2p/models.js';
import type { PreparedSettingCommand } from './vendor/p2p/session.js';
import { CommandType, ErrorCode } from './vendor/p2p/types.js';
import type { SettingBinding } from './setting-binding.js';

export function checkSetting(setting: DeviceSetting | undefined, value: SettingValue): void {
  if (!setting || !setting.writable || setting.value === null)
    throw new EufyError('unsupported_setting');
  switch (setting.type) {
    case 'switch':
      if (typeof value === 'boolean') return;
      break;
    case 'number':
      if (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= setting.min &&
        value <= setting.max &&
        (value - setting.min) % setting.step === 0
      )
        return;
      break;
    case 'time':
      if (typeof value === 'string' && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value)) return;
      break;
    case 'select':
      if (typeof value === 'string' && setting.options.includes(value)) return;
      break;
  }
  throw new EufyError('invalid_setting');
}

/** Match a synchronous property encoder before any command can enter the queue. */
export function prepareSetting(
  station: Station,
  channel: number,
  binding: SettingBinding,
  value: SettingValue,
): PreparedSettingCommand[] {
  checkSetting(binding.setting, value);
  let parts: PreparedSettingCommand[];
  try {
    parts = station.prepareSetting(() => binding.write(value));
  } catch (error) {
    if (error instanceof EufyError) throw error;
    throw new EufyError('unsupported_setting');
  }
  const bothLeds =
    binding.setting.key === 'status_led' &&
    parts.length === 2 &&
    parts[0]?.commandType === CommandType.CMD_DEV_LED_SWITCH &&
    parts[1]?.commandType === CommandType.CMD_LIVEVIEW_LED_SWITCH;
  if (
    (!bothLeds && parts.length !== 1) ||
    parts.some(
      (part) =>
        part.channel !== channel ||
        part.data.property?.name !== binding.property ||
        !Number.isSafeInteger(part.commandType),
    )
  )
    throw new EufyError('unsupported_setting');
  return parts;
}

/**
 * Send each part once. The result must belong to this exact queued operation,
 * including its channel and nested command. A queued write loses its grant
 * if discovery, the connection or a shared report changes before dispatch.
 */
export function sendSetting(
  station: Station,
  parts: PreparedSettingCommand[],
  signal: AbortSignal,
  authorize: () => boolean,
  timeoutMs = 40000,
): Promise<void> {
  if (signal.aborted) return Promise.reject(new EufyError('cancelled'));
  return new Promise((resolve, reject) => {
    let index = 0,
      sent = false,
      done = false;
    const finish = (error?: EufyError) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      station.off('command result', result);
      station.off('close', disconnect);
      station.off('connection error', disconnect);
      signal.removeEventListener('abort', cancel);
      if (error) reject(error);
      else resolve();
    };
    const disconnect = () => finish(new EufyError('device_disconnected'));
    const cancel = () => finish(new EufyError('cancelled'));
    const send = () => {
      const current = parts[index]!;
      sent = false;
      try {
        current.send(() => {
          if (done || sent || current !== parts[index]) return false;
          try {
            if (!signal.aborted && authorize()) return (sent = true);
          } catch {
            /* a missing binding revokes the grant */
          }
          finish(new EufyError(index === 0 ? 'unsupported_setting' : 'device_disconnected'));
          return false;
        });
      } catch {
        disconnect();
      }
    };
    const result = (owner: Station, outcome: CommandResult) => {
      const current = parts[index];
      if (
        !current ||
        !sent ||
        owner !== station ||
        outcome.customData !== current.data ||
        outcome.channel !== current.channel ||
        outcome.command_type !== current.commandType
      )
        return;
      const code = outcome.return_code;
      if (code !== 0) {
        const uncertain =
          index > 0 ||
          !Number.isInteger(code) ||
          code === ErrorCode.ERROR_COMMAND_TIMEOUT ||
          code === ErrorCode.ERROR_CONNECT_TIMEOUT ||
          code === ErrorCode.ERROR_FAILED_TO_REQUEST;
        finish(new EufyError(uncertain ? 'device_request_timeout' : 'setting_rejected', code));
      } else if (++index === parts.length) finish();
      else send();
    };
    const timer = setTimeout(() => finish(new EufyError('device_request_timeout')), timeoutMs);
    station.on('command result', result);
    station.on('close', disconnect);
    station.on('connection error', disconnect);
    signal.addEventListener('abort', cancel, { once: true });
    send();
  });
}
