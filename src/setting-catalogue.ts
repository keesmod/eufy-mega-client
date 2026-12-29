import { DeviceType } from './vendor/http/types.js';
import type { Device } from './vendor/http/device.js';
import type { Station } from './vendor/http/station.js';
import type { IndexedProperty, PropertyMetadataNumeric } from './vendor/http/interfaces.js';
import type { PropertyName } from './vendor/http/types.js';
import type { SettingBinding } from './setting-binding.js';

export function settingInteger(value: unknown): number | undefined {
  const number =
    typeof value === 'string' && /^(?:0|[1-9]\d{0,9})$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0
    ? number
    : undefined;
}

export function settingBit(raw: unknown) {
  if (raw === true || raw === 'true') return 1;
  if (raw === false || raw === 'false') return 0;
  return settingInteger(raw);
}

type Options = Readonly<Record<string, string>>;
type Parameter = number | readonly number[];

// Metadata labels are local constants. Only the fixed IDs below can cross
// the API. In particular, do not forward arbitrary device/voice labels.
export const levels = { Low: 'low', Medium: 'medium', High: 'high' };
export const quality = {
  ...levels,
  Auto: 'auto',
  'HD (720P)': 'hd_720p',
  'Full HD (1080P)': 'full_hd_1080p',
  '720P': 'hd_720p',
  '1080P': 'full_hd_1080p',
  '2K': 'hd_2k',
  '2K HD': 'hd_2k',
  '3K HD': 'hd_3k',
  'Ultra 4K': 'ultra_4k',
  'Storage Saver': 'storage_saver',
  'Full HD': 'full_hd',
  'Storage Saver (1600 * 1200)': 'storage_saver',
  'Full HD (1600 * 1200)': 'full_hd',
  '2K HD (2560 * 1920)': 'hd_2k',
  'Auto / Low Encoding': 'auto_low_encoding',
  'Auto / High Encoding': 'auto_high_encoding',
  'Low / Low Encoding': 'low_low_encoding',
  'Low / High Encoding': 'low_high_encoding',
  'Medium / Low Encoding': 'medium_low_encoding',
  'Medium / High Encoding': 'medium_high_encoding',
  'High / Low Encoding': 'high_low_encoding',
  'High / High Encoding': 'high_high_encoding',
};

/**
 * The model and connection determine the metadata. A property needs both a
 * known wire format and an actual reading. The adapter's initialized defaults
 * and its permissive string conversions are never a source of settings.
 */
export class Catalogue {
  readonly bindings: SettingBinding[] = [];
  private readonly metadata: IndexedProperty;
  constructor(
    private readonly source: Device | Station,
    /** Complete numeric group validated by its model-specific decoder. */
    private readonly group?: Partial<Record<PropertyName, number>>,
  ) {
    this.metadata = source.getPropertiesMetadata();
  }

  private field(property: PropertyName, expected: Parameter) {
    const meta = this.metadata[property];
    if (
      !meta?.readable ||
      !meta.writeable ||
      meta.name !== property ||
      typeof meta.key !== 'number' ||
      !(typeof expected === 'number' ? expected === meta.key : expected.includes(meta.key))
    )
      return;
    const parameter = meta.key;
    const raw: unknown = this.group ? this.group[property] : this.source.getRawProperty(parameter);
    if (raw === undefined || raw === null) return;
    return { parameter, meta, raw };
  }

  toggle(
    key: string,
    property: PropertyName,
    expected: Parameter,
    send: (value: boolean) => void,
    invert = false,
  ) {
    const field = this.field(property, expected);
    if (!field || field.meta.type !== 'boolean') return;
    const { parameter, raw } = field;
    const bit = settingBit(raw);
    if (bit !== 0 && bit !== 1) return;
    this.bindings.push({
      setting: { key, type: 'switch', value: (bit === 1) !== invert, writable: true },
      parameter,
      property,
      ...(this.group ? { shared: true as const } : {}),
      write: (value) => send(value === true),
    });
  }

  number(
    key: string,
    property: PropertyName,
    expected: Parameter,
    send: (value: number) => void,
    decode?: (value: number) => number,
  ) {
    const field = this.field(property, expected);
    if (!field || field.meta.type !== 'number') return;
    const { min, max, steps: step = 1, states } = field.meta as PropertyMetadataNumeric;
    const levels = states && Object.keys(states).map(Number);
    const lower = levels?.[0] ?? min,
      upper = levels?.at(-1) ?? max;
    if (
      lower === undefined ||
      upper === undefined ||
      !Number.isSafeInteger(lower) ||
      !Number.isSafeInteger(upper) ||
      !Number.isSafeInteger(step) ||
      step !== 1 ||
      lower < 0 ||
      upper <= lower ||
      (levels && levels.some((n, i) => n !== lower + i * step))
    )
      return;
    const wire = settingInteger(field.raw);
    if (wire === undefined) return;
    const value = decode ? decode(wire) : wire;
    if (
      !Number.isSafeInteger(value) ||
      value < lower ||
      value > upper ||
      (value - lower) % step !== 0
    )
      return;
    this.bindings.push({
      setting: { key, type: 'number', min: lower, max: upper, step, value, writable: true },
      parameter: field.parameter,
      property,
      ...(this.group ? { shared: true as const } : {}),
      write: (input) => send(input as number),
    });
  }

  select(
    key: string,
    property: PropertyName,
    expected: Parameter,
    labels: Options | ((code: number) => string),
    send: (value: number) => void,
    member?: string,
  ) {
    const field = this.field(property, expected);
    if (!field || field.meta.type !== 'number') return;
    const { states } = field.meta as PropertyMetadataNumeric;
    if (!states) return;
    let raw: unknown = field.raw;
    const dualQuality = field.parameter === 2730 || field.parameter === 2731;
    if (dualQuality) {
      // The E340's -1 selectors preserve both dimensions. Other encoders
      // choose the primary view of mode zero. Never overwrite another mode.
      if (
        !raw ||
        typeof raw !== 'object' ||
        !('cur_mode' in raw) ||
        (raw.cur_mode !== 0 && raw.cur_mode !== 1)
      )
        return;
      const active: unknown = (raw as Record<string, unknown>)[
        raw.cur_mode === 0 ? 'mode_0' : 'mode_1'
      ];
      if (!active || typeof active !== 'object' || !('quality' in active)) return;
      if (
        this.source.getDeviceType() !== DeviceType.BATTERY_DOORBELL_PLUS_E340 &&
        (raw.cur_mode !== 0 || ('primary_view' in active && active.primary_view !== 0))
      )
        return;
      raw = active.quality;
    }
    if (member) {
      // The writer replaces the whole loitering parameter with this one field.
      if (
        !raw ||
        typeof raw !== 'object' ||
        !Object.hasOwn(raw, member) ||
        Object.keys(raw).length !== 1
      )
        return;
      raw = (raw as Record<string, unknown>)[member];
    }
    const code = settingInteger(raw);
    if (code === undefined) return;
    const options = new Map<string, number>();
    let value: string | undefined;
    for (const [k, label] of Object.entries(states)) {
      const n = settingInteger(k);
      if (n === undefined) return;
      const name =
        typeof labels === 'function'
          ? labels(n)
          : Object.hasOwn(labels, label)
            ? labels[label]
            : undefined;
      if (!name || options.has(name)) return;
      options.set(name, n);
      if (n === code) value = name;
    }
    if (!value || options.size < 2) return;
    this.bindings.push({
      setting: { key, type: 'select', options: [...options.keys()], value, writable: true },
      ...(this.group || dualQuality || member ? { shared: true as const } : {}),
      parameter: field.parameter,
      property,
      write: (input) => send(options.get(input as string)!),
    });
  }
}
