import type { DeviceSetting } from './types.js';
import type { StorageInfoBodyHB3 } from './vendor/p2p/models.js';
import { TFCardStatus } from './vendor/p2p/types.js';

// ha-eufy-cam#563. T8030 storage record and T8010 SDINFO_EX units:
// https://github.com/alaraun/python-eufy-home-security/blob/ebeaa0b7d5820a8ea22f2e3316275be6ea00957f/docs/protocol/commands.md#storage-1307-verified
function size(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function readings(prefix: 'storage' | 'disk', total: unknown, used: unknown): DeviceSetting[] {
  // The HomeBases have 16 GB of eMMC. The T8030 admits a SATA disk up to 16 TB.
  const maxMiB = prefix === 'storage' ? 16 * 1024 : 16 * 1024 * 1024;
  if (!size(total) || total === 0 || total > maxMiB || !size(used) || used > total) return [];
  return [
    { key: `${prefix}_total`, type: 'sensor', writable: false, value: total },
    { key: `${prefix}_free`, type: 'sensor', writable: false, value: total - used },
    { key: `${prefix}_used`, type: 'sensor', writable: false, value: used },
  ];
}

/** The station forwards the JSON body unchanged, including fields absent from older typings. */
export function homeBase3Storage(info: StorageInfoBodyHB3): DeviceSetting[] {
  const emmc = info?.emmc_info;
  const settings =
    emmc?.work_status === 0 && emmc.health === 0
      ? readings('storage', emmc.disk_size, emmc.disk_used)
      : [];

  // SATA disk_size is the nominal GB label × 1024. The app uses disk_size_1024
  // in MiB and counts both system areas plus recordings as used space.
  const disk = info?.hdd_info;
  if (
    disk?.work_status === 0 &&
    disk.health === 0 &&
    disk.parted_status === 1 &&
    'disk_size_1024' in disk &&
    'system_size_data' in disk &&
    size(disk.system_size) &&
    size(disk.system_size_data) &&
    size(disk.video_used)
  ) {
    const used = disk.system_size + disk.system_size_data + disk.video_used;
    settings.push(...readings('disk', disk.disk_size_1024, used));
  }
  return settings;
}

/** Only the 1144 reply. The app interprets its total and free counters as decimal MB. */
export function homeBase2Storage(status: number, total?: number, free?: number): DeviceSetting[] {
  if (
    status !== TFCardStatus.NORMAL ||
    !size(total) ||
    total > 16_000 ||
    !size(free) ||
    free > total
  )
    return [];
  // Round the two reported counters down to whole MiB before deriving the balance.
  const mib = (mb: number) => Math.floor((mb * 1_000_000) / (1024 * 1024));
  const totalMiB = mib(total);
  return readings('storage', totalMiB, totalMiB - mib(free));
}
