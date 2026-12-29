import type { Station } from './vendor/http/station.js';
import { Device } from './vendor/http/device.js';
import { CommandType } from './vendor/p2p/types.js';
import { ParamType, PropertyName } from './vendor/http/types.js';
import { isGreaterEqualMinVersion } from './vendor/http/utils.js';
import type { CommandRoute } from './device-profiles.js';
import { sendSwitch } from './switch-command.js';
import { EufyError, type WireDevice } from './types.js';
import { sendSetting } from './setting-command.js';

/** ha-eufy-cam#396: the route on which an exact profile offers the camera switch. */
export type EnableRoute = CommandRoute;

/**
 * ha-eufy-cam#396, #488: the form of the camera switch on a camera's route,
 * the command that the vendored `Station.enableDevice` sends there and the
 * parameter that holds the state. `h3`: `CMD_DEVS_SWITCH` under a HomeBase 3.
 * `h3-privacy`: an Indoor camera under a HomeBase 3, for which the vendored
 * send wraps `CMD_INDOOR_ENABLE_PRIVACY_MODE_S350` in `CMD_SET_PAYLOAD`.
 * `standalone`: `CMD_DEVS_SWITCH` to the standalone camera itself.
 */
export type EnableForm = 'h3' | 'h3-privacy' | 'standalone';

/**
 * ha-eufy-cam#488: the lowest Indoor camera firmware for which the vendored
 * send takes the wrapped branch under a HomeBase. Below it the vendored send
 * would use `CMD_DEVS_SWITCH` with the standalone values, which no source
 * establishes under a HomeBase 3.
 */
export const privacyMinimumFirmware = '2.3.1.0';

/**
 * ha-eufy-cam#396, #488: the form of the camera switch for a camera on this
 * route, or undefined when the client does not send it there. It follows the
 * branches of the vendored `Station.enableDevice`, which picks the command by
 * the raw device type. The client has no form for the Indoor Cam Mini envelope.
 * S350-type and outdoor pan/tilt cameras get the wrapped command on every route,
 * also standalone, where the client has no form. Under a HomeBase 3 their
 * envelope matches `h3-privacy`, but the client admits the switch for none of
 * them, so those types are refused on both routes. An Indoor camera under a
 * HomeBase 3 needs four-part numeric firmware at or above
 * `privacyMinimumFirmware`, the version the vendored send compares to. A
 * firmware that the vendored check reads differently is refused, never sent.
 */
export function enableForm(route: EnableRoute, raw: WireDevice): EnableForm | undefined {
  const type = raw.device_type;
  if (
    Device.isIndoorCamMini(type) ||
    Device.isIndoorPanAndTiltCameraS350(type) ||
    Device.isOutdoorPanAndTiltCamera(type)
  )
    return undefined;
  if (route === 'standalone' || !Device.isIndoorCamera(type)) return route;
  const firmware = raw.main_sw_version;
  return typeof firmware === 'string' &&
    /^\d+\.\d+\.\d+\.\d+$/.test(firmware) &&
    isGreaterEqualMinVersion(privacyMinimumFirmware, firmware)
    ? 'h3-privacy'
    : undefined;
}

/**
 * ha-eufy-cam#396, #488: the parameter that holds a camera's enabled state in
 * each form. Under a HomeBase 3 it is `CMD_DEVS_SWITCH`, as the HomeBase reports
 * it in its device information. For an Indoor camera it is the wrapped privacy
 * command instead. A vendored comment says the HomeBase 3 keeps the state there
 * for cameras switched only with the wrapped command and lets `CMD_DEVS_SWITCH`
 * go stale, while the vendored HomeBase metadata still binds `CMD_DEVS_SWITCH`
 * for an Indoor camera. No hardware has shown either parameter for an Indoor
 * camera to this client yet. A standalone indoor camera keeps the state as its
 * open-device parameter.
 */
export const enableParameters: Readonly<Record<EnableForm, number>> = Object.freeze({
  h3: CommandType.CMD_DEVS_SWITCH,
  'h3-privacy': CommandType.CMD_INDOOR_ENABLE_PRIVACY_MODE_S350,
  standalone: ParamType.OPEN_DEVICE,
});

/**
 * ha-eufy-cam#396, #488: the command type of the result that settles a camera
 * switch in each form. The vendored session reports the nested type of a
 * wrapped command.
 */
export const enableResults: Readonly<Record<EnableForm, CommandType>> = Object.freeze({
  h3: CommandType.CMD_DEVS_SWITCH,
  'h3-privacy': CommandType.CMD_INDOOR_ENABLE_PRIVACY_MODE_S350,
  standalone: CommandType.CMD_DEVS_SWITCH,
});

/**
 * ha-eufy-cam#396, #488: reads an enabled parameter strictly. Under a HomeBase
 * 3 the value is inverted: 0 is on and 1 is off, as a HomeBase 3 with a T8160
 * reported it on 2026-12-06. The wrapped privacy parameter reads the same way,
 * as the values that the vendored send writes for on and off, which no
 * hardware has shown to this client yet. A standalone indoor camera reads only
 * true as on and false as off, the form the vendored property reads. No
 * hardware has shown that parameter, so a number there stays unknown rather
 * than guessed. Anything else is unknown.
 */
export function enabledValue(form: EnableForm, value: unknown): boolean | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (form !== 'standalone') return text === '0' ? true : text === '1' ? false : null;
  return text === 'true' ? true : text === 'false' ? false : null;
}

/** ha-eufy-cam#396: the enabled parameter of a cloud inventory row, read as above. */
export function cloudEnabled(form: EnableForm, row: WireDevice | undefined): boolean | null {
  const params = Array.isArray(row?.params) ? row.params : [];
  const key = enableParameters[form];
  return enabledValue(form, params.findLast((p) => p?.param_type === key)?.param_value);
}

/**
 * ha-eufy-cam#396, #488: one camera switch command and its result from the
 * connection owner, a HomeBase 3 or the standalone camera itself. The form
 * names the result type that settles it. Resolves with the time from the send
 * to that result. A result is acceptance, never proof that the camera is on or
 * off. Sends once and never retries.
 */
export function switchEnabled(
  station: Station,
  camera: Device,
  enabled: boolean,
  form: EnableForm,
  signal: AbortSignal,
  timeoutMs = 40000,
): Promise<number> {
  return sendSwitch(
    station,
    camera,
    enabled,
    {
      commandType: enableResults[form],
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

/** #563. Use the existing camera switch API for the battery Dual. Require
 * one exact 1035, check the grant at dequeue and match the actual reply. */
export async function switchReportedCamera(
  station: Station,
  camera: Device,
  enabled: boolean,
  signal: AbortSignal,
  authorize: () => boolean,
): Promise<number> {
  let sentAt: number | undefined;
  try {
    const parts = station.prepareSetting(() => station.enableDevice(camera, enabled));
    const [part] = parts;
    if (
      parts.length !== 1 ||
      !part ||
      part.commandType !== CommandType.CMD_DEVS_SWITCH ||
      part.channel !== camera.getChannel() ||
      part.data.property?.name !== PropertyName.DeviceEnabled ||
      part.data.property.value !== enabled
    )
      throw new EufyError('enable_switch_failed');
    await sendSetting(station, parts, signal, () => {
      if (!authorize()) return false;
      sentAt = Date.now();
      return true;
    });
    return Math.max(0, Date.now() - sentAt!);
  } catch (error) {
    if (sentAt === undefined) {
      if (error instanceof EufyError && error.code === 'cancelled') throw error;
      throw new EufyError(
        error instanceof EufyError && error.code === 'unsupported_setting'
          ? 'operation_outside_hardware_scope'
          : 'enable_switch_failed',
      );
    }
    if (error instanceof EufyError && error.code === 'setting_rejected')
      throw new EufyError('enable_switch_rejected', error.remoteCode);
    throw new EufyError(
      'enable_switch_unconfirmed',
      error instanceof EufyError ? error.remoteCode : undefined,
    );
  }
}
