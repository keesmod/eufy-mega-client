import { admittedH3Owner } from './camera-media.js';
import {
  deviceProfile,
  exactAccessoryProfile,
  exactDeviceProfile,
  modelProfile,
  receivedModel,
  stationProfile,
  isHomeBase2,
  homeBase2Pair,
  homeBase2Firmware,
  stationModel,
  variantProfile,
  type AccessoryProfile,
} from './device-profiles.js';
import { observedDeviceState, observedInteger } from './device-state.js';
import { cloudEnabled, enableForm } from './enable.js';
import { customGuardModeNames } from './guard-mode-names.js';
import { lanAddress } from './network.js';
import {
  EufyError,
  type Accessory,
  type Device,
  type DiscoveryIssue,
  type DiscoveryResult,
  type DeviceRelationship,
  type StandaloneDescriptor,
  type WireDevice,
} from './types.js';

// Family selection follows the admitted profile, even when upstream predicates cover other families.
export const isSoloCamera = (raw: WireDevice): boolean => deviceProfile(raw)?.family === 'solo';
export const isIndoorCamera = (raw: WireDevice): boolean => deviceProfile(raw)?.family === 'indoor';
export const isFloodlightCamera = (raw: WireDevice): boolean =>
  deviceProfile(raw)?.family === 'floodlight';
// Called on admitted inventory. Preserve the established model-only helper behavior.
export const isStation = (raw: WireDevice): boolean =>
  isHomeBase2(raw) || modelProfile(raw.device_model)?.kind === 'station';
export const isIntegratedCamera = (raw: WireDevice): boolean =>
  exactDeviceProfile(raw)?.family === 'integrated';
/**
 * The first non-empty of the alias and the device name, as the transport state
 * uses. An empty alias must not hide a real name (ha-eufy-cam#275).
 */
export const deviceName = (row: WireDevice): string => {
  for (const value of [row.device_alias_name, row.device_name])
    if (typeof value === 'string' && value !== '') return value;
  return '';
};
export interface ConnectionOwner {
  kind: 'station' | 'standalone';
  id: string;
  transport: 'h2-lan' | 'h3-lan' | 'lan-experimental' | 'unsupported';
}
export interface DiscoveryOptions {
  /** Internal, local account check. An offline inventory cannot grant write access. */
  ownsStation?: (owner: WireDevice) => boolean;
  /** Admit standalone owners whose exact profile allows the experimental route. */
  experimentalStandalone?: boolean;
}
// Presence only. Values never leave the private inventory.
const standaloneDescriptor = (device: WireDevice): StandaloneDescriptor => {
  const member: unknown = device.member;
  return {
    did: typeof device.p2p_did === 'string' && device.p2p_did !== '',
    license: typeof device.p2p_license === 'string' && device.p2p_license !== '',
    adminUser:
      typeof member === 'object' &&
      member !== null &&
      !!(member as { admin_user_id?: unknown }).admin_user_id,
    lanAddress: lanAddress(device) !== undefined,
  };
};
/** ha-eufy-cam#275: an admitted accessory row. Never in `raw`, `owners` or `relationships`. */
export interface AccessoryRow {
  raw: WireDevice;
  /** Position in the inventory. */
  index: number;
  profile: AccessoryProfile;
  /** The admitted HomeBase 3 for `h3` accessories, `null` for a chime. */
  stationId: string | null;
}
export interface Inventory {
  result: DiscoveryResult;
  raw: Map<string, WireDevice>;
  /**
   * Every Eufy Security row with a valid unique serial, admitted or not. Read only
   * for the lookup observation, to classify lookup replies and to tell whether the
   * inventory address is shared.
   */
  accountRows: WireDevice[];
  /** A sibling with an invalid or duplicate identity can still share this channel. */
  settingConflicts: ReadonlySet<string>;
  owners: Map<string, ConnectionOwner>;
  relationships: Map<string, DeviceRelationship>;
  /** ha-eufy-cam#275: admitted accessories in inventory order. */
  accessories: Map<string, AccessoryRow>;
}
/** Reserve the channel before filtering IDs. Never retain rejected rows in the inventory. */
export function settingConflicts(rows: readonly WireDevice[]) {
  const conflicts = new Set<string>();
  for (const row of rows) {
    if (
      !identity(row.parent_sn) ||
      !identity(row.device_sn) ||
      row.device_sn === row.parent_sn ||
      !Number.isInteger(row.device_channel)
    )
      continue;
    if (
      rows.some(
        (other) =>
          other !== row &&
          other.device_sn !== row.parent_sn &&
          other.parent_sn === row.parent_sn &&
          observedInteger(other.device_channel, 254) === row.device_channel,
      )
    )
      conflicts.add(row.device_sn);
  }
  return conflicts;
}

const identity = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
export function discover(items: unknown, options: DiscoveryOptions = {}): Inventory {
  if (!Array.isArray(items)) throw new EufyError('invalid_inventory');
  if (items.length >= 100) throw new EufyError('inventory_completeness_unconfirmed');
  const raw = new Map<string, WireDevice>();
  const accessoryRows = new Map<string, number>();
  const accountRows: WireDevice[] = [];
  const issues: DiscoveryIssue[] = [];
  const identities = new Map<string, number>();
  for (const item of items) {
    if (item && typeof item === 'object' && identity(item.device_sn))
      identities.set(item.device_sn, (identities.get(item.device_sn) ?? 0) + 1);
  }
  const diagnosticVersion = (value: unknown): string | undefined =>
    typeof value === 'string' &&
    value.length <= 19 &&
    !/[^0-9.]/.test(value) &&
    /^[0-9]{1,4}(?:\.[0-9]{1,4}){0,3}$/.test(value)
      ? value
      : undefined;
  const context = (item: Record<string, unknown>): DiscoveryIssue['context'] => {
    const parent = item.parent_sn;
    const valid =
      typeof parent === 'string' && parent.length <= 64 && !/[^A-Za-z0-9_-]/.test(parent);
    const matches =
      valid && parent !== ''
        ? items.filter(
            (row) =>
              row &&
              typeof row === 'object' &&
              !Array.isArray(row) &&
              row.category === 'eufy_security' &&
              row.device_sn === parent,
          )
        : [];
    const parentStatus = !valid
      ? 'invalid'
      : parent === ''
        ? 'none'
        : parent === item.device_sn
          ? 'self'
          : matches.length > 1
            ? 'ambiguous'
            : matches.length === 1
              ? 'present'
              : 'missing';
    const owner = parentStatus === 'present' ? matches[0] : undefined;
    const parentModel = owner?.device_model;
    return {
      ...(diagnosticVersion(item.main_sw_version)
        ? { firmware: diagnosticVersion(item.main_sw_version) }
        : {}),
      ...(diagnosticVersion(item.main_hw_version)
        ? { hardware: diagnosticVersion(item.main_hw_version) }
        : {}),
      parentStatus,
      ...(owner ? { parentId: parent as string } : {}),
      ...(receivedModel(parentModel) ? { parentModel } : {}),
      ...(diagnosticVersion(owner?.main_sw_version)
        ? { parentFirmware: diagnosticVersion(owner.main_sw_version) }
        : {}),
    };
  };
  // Unsupported devices and rejected accessories also report the received model and type.
  const received = (item: Record<string, unknown>) => ({
    ...(receivedModel(item.device_model) ? { deviceModel: item.device_model } : {}),
    ...(Number.isInteger(item.device_type) &&
    (item.device_type as number) >= 0 &&
    (item.device_type as number) <= 65535
      ? { deviceType: item.device_type as number }
      : {}),
  });
  const reject = (index: number, deviceId: string | null, code: DiscoveryIssue['code']) =>
    issues.push({
      index,
      deviceId,
      code,
      ...(items[index] &&
      typeof items[index] === 'object' &&
      !Array.isArray(items[index]) &&
      items[index].category === 'eufy_security'
        ? { context: context(items[index]) }
        : {}),
    });
  // A variant needs its HomeBase 3 in the same inventory, as an admitted media owner. Without
  // it the row keeps unsupported_device with its received model and type.
  const admittedVariant = (item: WireDevice): boolean => {
    if (!variantProfile(item) || identities.get(item.parent_sn) !== 1) return false;
    const owner = items.find((row) => row?.device_sn === item.parent_sn) as WireDevice;
    return (
      owner.category === 'eufy_security' &&
      (owner.parent_sn === '' || owner.parent_sn === owner.device_sn) &&
      admittedH3Owner(item, owner)
    );
  };
  // Resolve the complete inventory before admission. Duplicate channels cannot
  // safely receive a stream or a stop command, even for an unknown sibling.
  const h2Rows = new Set<WireDevice>();
  const securityRows = items.filter(
    (row) => row && !Array.isArray(row) && row.category === 'eufy_security',
  );
  for (const owner of securityRows) {
    if (!isHomeBase2(owner) || !identity(owner.device_sn) || identities.get(owner.device_sn) !== 1)
      continue;
    const children = securityRows.filter(
      (row) => row !== owner && row.parent_sn === owner.device_sn,
    );
    for (const child of children) {
      if (
        !identity(child.device_sn) ||
        identities.get(child.device_sn) !== 1 ||
        !homeBase2Pair(child, owner) ||
        children.some(
          (other) =>
            other !== child &&
            (other.device_channel === child.device_channel ||
              (typeof other.device_channel === 'string' &&
                /^\d+$/.test(other.device_channel) &&
                Number(other.device_channel) === child.device_channel)),
        )
      )
        continue;
      h2Rows.add(owner);
      h2Rows.add(child);
    }
  }
  items.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      reject(index, null, 'invalid_device_identity');
      return;
    }
    if (item.category !== 'eufy_security') return;
    if (!identity(item.device_sn) || identities.get(item.device_sn)! > 1) {
      reject(index, identity(item.device_sn) ? item.device_sn : null, 'invalid_device_identity');
      return;
    }
    accountRows.push(item as WireDevice);
    if (
      typeof item.parent_sn !== 'string' ||
      (item.parent_sn !== '' && !identity(item.parent_sn)) ||
      !Number.isInteger(item.device_type)
    ) {
      reject(index, item.device_sn, 'invalid_device_relationship');
      return;
    }
    if (!h2Rows.has(item) && !exactDeviceProfile(item) && !admittedVariant(item as WireDevice)) {
      // ha-eufy-cam#275: an exact accessory pair is decided after the owners below.
      if (exactAccessoryProfile(item as WireDevice)) {
        accessoryRows.set(item.device_sn, index);
        return;
      }
      // These bounds restrict diagnostics only, never recognition. Do not trim,
      // truncate or coerce values: a serial prefix is not a received model code.
      issues.push({
        index,
        deviceId: item.device_sn,
        code: 'unsupported_device',
        context: context(item),
        ...received(item),
      });
      return;
    }
    raw.set(item.device_sn, item as WireDevice);
  });
  const stationInventory: NonNullable<DiscoveryResult['stationInventory']> = [];
  for (const row of accountRows) {
    const profile = stationProfile(row);
    if (!profile || (row.parent_sn !== '' && row.parent_sn !== row.device_sn)) continue;
    stationInventory.push({
      id: row.device_sn,
      index: items.indexOf(row),
      model: profile.model,
      firmware:
        diagnosticVersion(row.main_sw_version) ??
        (isHomeBase2(row) ? homeBase2Firmware(row) : undefined) ??
        null,
      transport: h2Rows.has(row) ? 'h2-lan' : profile.transport,
      childIds: accountRows
        .filter(
          (child) =>
            child !== row &&
            child.parent_sn === row.device_sn &&
            Number.isInteger(child.device_type) &&
            !stationModel(child.device_model),
        )
        .map((child) => child.device_sn),
    });
  }
  const owners = new Map<string, ConnectionOwner>();
  const relationships = new Map<string, DeviceRelationship>();
  for (const [id, device] of raw) {
    if (h2Rows.has(device)) {
      if (isHomeBase2(device)) owners.set(id, { id, kind: 'station', transport: 'h2-lan' });
      relationships.set(id, {
        kind: 'station',
        ownerId: isHomeBase2(device) ? id : device.parent_sn,
      });
      continue;
    }
    const profile = deviceProfile(device)!;
    if (profile.kind === 'station') {
      if (
        stationProfile(device)?.transport !== 'h3-lan' ||
        (device.parent_sn && device.parent_sn !== id)
      ) {
        relationships.set(id, { kind: 'unsupported', reason: 'invalid_device_relationship' });
      } else {
        owners.set(id, { id, kind: 'station', transport: 'h3-lan' });
        relationships.set(id, { kind: 'station', ownerId: id });
      }
    } else if (device.parent_sn === '' || device.parent_sn === id) {
      if (profile.topology === 'standalone' || profile.topology === 'h3-or-standalone') {
        const descriptor = standaloneDescriptor(device);
        if (options.experimentalStandalone === true && profile.experimentalStandalone === true) {
          owners.set(id, { id, kind: 'standalone', transport: 'lan-experimental' });
          relationships.set(id, {
            kind: 'standalone',
            ownerId: id,
            transport: 'experimental',
            descriptor,
          });
        } else {
          owners.set(id, { id, kind: 'standalone', transport: 'unsupported' });
          relationships.set(id, {
            kind: 'standalone',
            ownerId: id,
            reason: 'standalone_transport_unverified',
            descriptor,
          });
        }
      } else relationships.set(id, { kind: 'unsupported', reason: 'invalid_device_relationship' });
    }
  }
  for (const [id, device] of raw) {
    if (relationships.has(id)) continue;
    const owner = owners.get(device.parent_sn);
    relationships.set(
      id,
      deviceProfile(device)?.topology !== 'standalone' &&
        owner?.kind === 'station' &&
        owner.transport === 'h3-lan'
        ? { kind: 'station', ownerId: owner.id }
        : { kind: 'unsupported', reason: 'unsupported_station' },
    );
  }
  // ha-eufy-cam#275: an accessory never becomes an owner or a relationship. An
  // entry sensor or keypad needs an admitted HomeBase 3 as its parent. A chime
  // must be its own parent. Rejections keep the received model and type.
  const accessories = new Map<string, AccessoryRow>();
  for (const [id, index] of accessoryRows) {
    const row = items[index] as WireDevice;
    const profile = exactAccessoryProfile(row)!;
    const owner = owners.get(row.parent_sn);
    let stationId: string | null = null,
      code: DiscoveryIssue['code'] | undefined;
    if (profile.topology === 'self') {
      if (row.parent_sn !== id)
        code = row.parent_sn === '' ? 'invalid_device_relationship' : 'unsupported_station';
    } else if (row.parent_sn === '' || row.parent_sn === id) code = 'invalid_device_relationship';
    else if (owner?.kind === 'station' && owner.transport === 'h3-lan') stationId = owner.id;
    else code = 'unsupported_station';
    if (code) {
      issues.push({ index, deviceId: id, code, context: context(row), ...received(row) });
      continue;
    }
    accessories.set(id, { raw: row, index, profile, stationId });
  }
  const devices: Device[] = [];
  for (const [id, device] of raw) {
    const relationship = relationships.get(id)!;
    if ('reason' in relationship) reject(items.indexOf(device), id, relationship.reason);
    devices.push({
      id,
      stationId: device.parent_sn || id,
      kind: isStation(device) ? 'station' : 'camera',
      model: device.device_model,
      name: deviceName(device),
      firmware:
        typeof device.main_sw_version === 'string' && device.main_sw_version
          ? device.main_sw_version
          : null,
      hardware: typeof device.main_hw_version === 'string' ? device.main_hw_version : null,
      ...(variantProfile(device) ? { variant: true as const } : {}),
      ...(isStation(device) ? customGuardModeNames(device) : {}),
      ...(isHomeBase2(device)
        ? {
            guardModeControl:
              owners.get(id)?.transport === 'h2-lan' &&
              typeof device.p2p_did === 'string' &&
              !!device.p2p_did.trim() &&
              options.ownsStation?.(device) === true,
          }
        : {}),
      ...observedDeviceState(device),
      // ha-eufy-cam#388: unknown until the HomeBase reports, never the cloud value.
      ...(exactDeviceProfile(device)?.light === true ? { light: null } : {}),
      ...discoveredEnabled(device, relationship),
    });
  }
  return {
    result: {
      stationInventory,
      devices,
      relationships: [...relationships].map(([deviceId, relationship]) => ({
        deviceId,
        ...relationship,
      })),
      issues: issues.sort((a, b) => a.index - b.index),
      accessories: [...accessories].map(([id, { raw: row, index, profile, stationId }]) =>
        publicAccessory(id, index, row, profile, stationId),
      ),
    },
    raw,
    accountRows,
    settingConflicts: settingConflicts(securityRows),
    owners,
    relationships,
    accessories,
  };
}

/**
 * ha-eufy-cam#396, #488: the cloud value of the enabled parameter, only for an
 * exact camera switch profile, and null when the camera is not on one of that
 * profile's routes, under a HomeBase or standalone on the experimental route,
 * or the switch has no form there.
 */
function discoveredEnabled(
  device: WireDevice,
  relationship: DeviceRelationship,
): { enabled?: boolean | null } {
  const routes = exactDeviceProfile(device)?.enable;
  if (!routes) return {};
  const route =
    relationship.kind === 'station'
      ? 'h3'
      : relationship.kind === 'standalone' && 'transport' in relationship
        ? 'standalone'
        : undefined;
  const form = route && routes.includes(route) ? enableForm(route, device) : undefined;
  return { enabled: form ? cloudEnabled(form, device) : null };
}

const publicAccessory = (
  id: string,
  index: number,
  row: WireDevice,
  profile: AccessoryProfile,
  stationId: string | null,
): Accessory => ({
  id,
  index,
  stationId,
  category: profile.category,
  model: row.device_model,
  deviceType: profile.type,
  name: deviceName(row),
  firmware:
    typeof row.main_sw_version === 'string' && row.main_sw_version ? row.main_sw_version : null,
  hardware: typeof row.main_hw_version === 'string' ? row.main_hw_version : null,
});
