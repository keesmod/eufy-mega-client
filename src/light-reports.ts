import type {
  LightReportCounts,
  LightReportObservation,
  LightReportRoute,
  LightReportTarget,
} from './types.js';

const routes: readonly LightReportRoute[] = ['data', 'camera_info', 'hub_notify'];
const targets: readonly LightReportTarget[] = ['light_camera', 'other_camera', 'no_camera'];
/** Channel keys per route before `other`. */
const CHANNELS = 16;

const emptyCounts = (): LightReportCounts => ({
  targets: Object.fromEntries(targets.map((target) => [target, 0])) as LightReportCounts['targets'],
  values: { on: 0, off: 0, other: 0 },
  channels: {},
});

/**
 * A reported value, strictly: 1 or true is on, 0 or false is off, after
 * trimming and ignoring case. Anything else is undefined and counts as other.
 */
export function lightValue(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return undefined;
  const text = value.trim().toLowerCase();
  return text === '1' || text === 'true'
    ? true
    : text === '0' || text === 'false'
      ? false
      : undefined;
}

/**
 * ha-eufy-cam#360: numbers-only counts of the P2P light reports, by route,
 * target, value and channel. It never stores a serial. The counter itself
 * changes no device state and never settles a light command.
 */
export class LightReportCounter {
  private readonly routes = Object.fromEntries(
    routes.map((route) => [route, emptyCounts()]),
  ) as Record<LightReportRoute, LightReportCounts>;
  record(
    route: LightReportRoute,
    target: LightReportTarget,
    channel: number,
    value: boolean | undefined,
  ): void {
    const counts = this.routes[route];
    counts.targets[target]++;
    counts.values[value === true ? 'on' : value === false ? 'off' : 'other']++;
    // A channel is a number, so its key is never an inherited property name.
    let key = String(channel);
    if (!Object.hasOwn(counts.channels, key) && Object.keys(counts.channels).length >= CHANNELS)
      key = 'other';
    counts.channels[key] = (counts.channels[key] ?? 0) + 1;
  }
  snapshot(): LightReportObservation {
    return {
      routes: Object.fromEntries(
        routes.map((route) => {
          const counts = this.routes[route];
          return [
            route,
            {
              targets: { ...counts.targets },
              values: { ...counts.values },
              channels: { ...counts.channels },
            },
          ];
        }),
      ) as Record<LightReportRoute, LightReportCounts>,
    };
  }
}
