import { CommandType } from './vendor/p2p/types.js';
import type { Device, WireDevice } from './types.js';

/** The modes a user creates and names in the Eufy app. */
const customGuardModes: readonly unknown[] = [3, 4, 5];
/** Longer names are cut, so a consumer can show every name. */
const MAX_NAME_LENGTH = 64;
/** Bounds the parsed text and rows. The observed list is a few hundred bytes. */
const MAX_LIST_LENGTH = 65536;
const MAX_LIST_ROWS = 64;

/**
 * ha-eufy-cam#538: the names of the custom guard modes from the HomeBase's
 * cloud row. Parameter 1256 holds base64 JSON whose `modes` list has a `mode`
 * number and a `title`. The title is empty for Home and Away, and a mode that
 * was never created has no row. Anything else yields no name, never an error.
 */
export function customGuardModeNames(raw: WireDevice): Pick<Device, 'guardModeNames'> {
  const params = Array.isArray(raw.params) ? raw.params : [];
  const value: unknown = params.findLast(
    (p) => p?.param_type === CommandType.CMD_SET_CUSTOM_MODE,
  )?.param_value;
  if (typeof value !== 'string' || value.length > MAX_LIST_LENGTH) return {};
  let modes: unknown;
  try {
    modes = JSON.parse(Buffer.from(value, 'base64').toString('utf8'))?.modes;
  } catch {
    return {};
  }
  if (!Array.isArray(modes)) return {};
  const names: Record<number, string> = {};
  for (const row of modes.slice(0, MAX_LIST_ROWS)) {
    if (!customGuardModes.includes(row?.mode) || typeof row.title !== 'string') continue;
    // Control characters and lone surrogates would break a consumer's JSON or display.
    const text = row.title.replace(/[\s\p{Cc}\p{Cs}]+/gu, ' ').trim();
    const name = [...text].slice(0, MAX_NAME_LENGTH).join('').trim();
    if (name) names[row.mode] = name;
  }
  return Object.keys(names).length ? { guardModeNames: names } : {};
}
