import { isDeepStrictEqual } from 'node:util';
import { ParameterHelper } from './vendor/http/parameter.js';
import { settingInteger } from './setting-catalogue.js';
import type { RawValues } from './vendor/http/interfaces.js';
import type { SettingBinding } from './setting-binding.js';
import type { DeviceSetting, SettingValue, WireDevice } from './types.js';

/**
 * Keep accepted values separate from the protocol's readings. Never synthesize
 * raw parameters. An ambiguous command leaves the value unknown until another
 * device report. A grouped command needs all siblings from the current session.
 */
interface SettingWrite {
  parameter: number;
  dispatched: boolean;
  reported: boolean;
}

interface Pending {
  key: string;
  value: SettingValue | null;
}

const customRecording = new Set([
  'recording_clip_length',
  'recording_retrigger_interval',
  'recording_end_clip_motion_stops',
]);

export class SettingState {
  private readonly pending = new Map<number, Pending>();
  private readonly invalid = new Set<number>();
  private readonly observed = new Map<number, unknown>();
  private inFlight?: SettingWrite;

  begin(parameter: number): SettingWrite {
    return (this.inFlight = { parameter, dispatched: false, reported: false });
  }

  finish(binding: SettingBinding, value: SettingValue | null | undefined) {
    if (value !== undefined && (value === null || !this.inFlight?.reported)) {
      this.pending.set(binding.parameter, { key: binding.setting.key, value });
    }
    this.inFlight = undefined;
  }

  /** A repeated reading also supersedes any accepted value. */
  report(parameter: number): boolean {
    if (parameter < 0 || !Number.isSafeInteger(parameter) || parameter > 65535) return false;
    if (this.inFlight?.parameter === parameter) this.inFlight.reported = true;
    this.observed.delete(parameter);
    const invalid = this.invalid.delete(parameter);
    return this.pending.delete(parameter) || invalid;
  }

  invalidate(parameter: number) {
    this.report(parameter);
    this.invalid.add(parameter);
  }

  /** Retain a reference only for recognized grouped readings. An inventory
   * update or push cannot inherit a grant for a different group value. */
  observeGroups(rows: SettingBinding[], reports: RawValues) {
    for (const { shared, parameter } of rows) {
      const reading = reports[parameter];
      if (shared && reading?.source === 'p2p') this.observed.set(parameter, reading.value);
    }
  }

  /** The device adapter prefers P2P over cloud readings. A conflicting
   * inventory still disqualifies a read-modify-write until the next complete
   * local report. Parse only the observed groups, without logging any fields. */
  reconcileGroups(row: WireDevice) {
    if (!this.observed.size || !Array.isArray(row.params)) return;
    for (const p of row.params) {
      const type = settingInteger(p?.param_type);
      if (type === undefined || !this.observed.has(type)) continue;
      try {
        const reported = ParameterHelper.readValue(row.parent_sn, type, p.param_value, {
          debug() {},
        });
        if (isDeepStrictEqual(this.observed.get(type), reported)) continue;
      } catch {
        // An unreadable update cannot confirm the group either.
      }
      this.invalidate(type);
    }
  }

  disconnect() {
    this.observed.clear();
  }

  apply(
    rows: SettingBinding[],
    control: boolean,
    read?: (parameter: number) => unknown,
  ): SettingBinding[] {
    for (const { setting, parameter, shared } of rows) {
      const current = this.pending.get(parameter);
      if (current?.key === setting.key) setting.value = current.value;
      if (this.invalid.has(parameter)) setting.value = null;
      if (
        !control ||
        setting.value === null ||
        (shared &&
          (current ||
            !this.observed.has(parameter) ||
            this.observed.get(parameter) !== read?.(parameter)))
      ) {
        setting.writable = false;
      }
    }
    const mode = rows.find((row) => row.setting.key === 'power_working_mode');
    if (mode?.setting.value !== 'custom_recording' || this.pending.has(mode.parameter)) {
      for (const { setting } of rows)
        if (customRecording.has(setting.key)) setting.writable = false;
    }
    return rows;
  }
}

export function asSettings(rows: SettingBinding[], storage?: readonly DeviceSetting[]) {
  const settings = rows.map((row) => row.setting);
  if (storage) settings.push(...storage.map((s) => ({ ...s })));
  return settings.length ? { settings } : {};
}
