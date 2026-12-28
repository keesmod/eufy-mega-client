import type { WireDevice } from './types.js';
import {
  deviceProfile,
  homeBase2Pair,
  isHomeBase2,
  exactDeviceProfile,
  h3MediaOwner,
  modelProfile,
  variantProfile,
  type CameraMediaFeature,
} from './device-profiles.js';

export function hasCameraMedia(
  camera: WireDevice | undefined,
  owner?: WireDevice,
  feature: CameraMediaFeature = 'live',
): boolean {
  if (!camera) return false;
  if (isHomeBase2(owner))
    return homeBase2Pair(camera, owner) && (feature === 'snapshot' || feature === 'live');
  const profile = modelProfile(camera.device_model) ?? variantProfile(camera);
  const admission = profile?.features[feature];
  if (admission === 'established') return true;
  return admission === 'h3' && admittedH3Owner(camera, owner);
}

/** ha-eufy-cam#229: an exact preset profile under the same HomeBase 3 owner admission. */
export function hasCameraPresets(camera: WireDevice | undefined, owner?: WireDevice): boolean {
  return (
    camera !== undefined &&
    exactDeviceProfile(camera)?.presets === true &&
    admittedH3Owner(camera, owner)
  );
}

/**
 * ha-eufy-cam#430, #488: an exact pan and tilt profile for the HomeBase 3
 * route, under the same HomeBase 3 owner admission. The standalone route is
 * decided by the device transport, which knows the camera's actual route.
 */
export function hasCameraPanTilt(camera: WireDevice | undefined, owner?: WireDevice): boolean {
  return (
    camera !== undefined &&
    exactDeviceProfile(camera)?.panTilt?.includes('h3') === true &&
    admittedH3Owner(camera, owner)
  );
}

/** ha-eufy-cam#434: an exact talkback profile under the same HomeBase 3 owner admission. */
export function hasCameraTalkback(camera: WireDevice | undefined, owner?: WireDevice): boolean {
  return (
    camera !== undefined &&
    exactDeviceProfile(camera)?.talkback === true &&
    admittedH3Owner(camera, owner)
  );
}

/** ha-eufy-cam#360: an exact light profile under the same HomeBase 3 owner admission. */
export function hasCameraLight(camera: WireDevice | undefined, owner?: WireDevice): boolean {
  return (
    camera !== undefined &&
    exactDeviceProfile(camera)?.light === true &&
    admittedH3Owner(camera, owner)
  );
}

/**
 * ha-eufy-cam#396, #488: an exact camera switch profile for the HomeBase 3
 * route, under the same HomeBase 3 owner admission. The standalone route is
 * decided by the device transport, which knows the camera's actual route. The
 * switch form, such as the firmware of an Indoor camera, is decided there too.
 */
export function hasCameraEnable(camera: WireDevice | undefined, owner?: WireDevice): boolean {
  return (
    camera !== undefined &&
    exactDeviceProfile(camera)?.enable?.includes('h3') === true &&
    admittedH3Owner(camera, owner)
  );
}

/** An admitted camera, exact or variant, under its actual T8030 parent with admitted owner firmware. */
export function admittedH3Owner(camera: WireDevice, owner?: WireDevice): boolean {
  if (
    !deviceProfile(camera) ||
    owner?.device_model !== h3MediaOwner.model ||
    exactDeviceProfile(owner)?.kind !== 'station' ||
    owner.device_sn !== camera.parent_sn ||
    !owner.device_sn.startsWith(h3MediaOwner.model)
  )
    return false;
  const version = owner.main_sw_version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+\.\d+$/.test(version)) return false;
  const parts = version.split('.').map(Number);
  if (!parts.every(Number.isSafeInteger)) return false;
  const minimum = h3MediaOwner.minimumFirmware;
  for (let i = 0; i < minimum.length; i++) {
    if (parts[i] !== minimum[i]) return parts[i]! > minimum[i]!;
  }
  return true;
}
