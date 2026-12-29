import type { DeviceSetting, SettingValue } from './types.js';
import type { PropertyName } from './vendor/http/types.js';

/** Internal binding. Only the data in setting can leave the client. */
export interface SettingBinding {
  setting: DeviceSetting;
  property: PropertyName;
  parameter: number;
  /** A shared parameter needs a fresh report before another edit. */
  shared?: true;
  /** Invoke only inside Station.prepareSetting, after validating value. */
  write(value: SettingValue): void;
}
