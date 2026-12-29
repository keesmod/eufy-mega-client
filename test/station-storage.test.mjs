import test from 'node:test';
import assert from 'node:assert/strict';
import { homeBase2Storage, homeBase3Storage } from '../dist/station-storage.js';

// Synthetic T8030 storage record. Nominal, file-system and app figures differ.
const emmc = {
  disk_nominal: 0,
  disk_size: 15_900,
  disk_used: 2_900,
  system_size: 3_120,
  video_used: 42,
  data_used_percent: 19,
  work_status: 0,
  health: 0,
};
const disk = {
  disk_size: 512_000,
  disk_size_1024: 476_800,
  disk_used: 20_600,
  system_size: 8_000,
  system_size_data: 16_000,
  video_used: 20_000,
  parted_status: 1,
  work_status: 0,
  health: 0,
  serial_number: 'synthetic-serial',
  disk_path: '/synthetic/path',
  hdd_label: 'synthetic-label',
};
const sensor = (key, value) => ({ key, type: 'sensor', writable: false, value });
const internal = [
  sensor('storage_total', 15_900),
  sensor('storage_free', 13_000),
  sensor('storage_used', 2_900),
];
const sata = [
  sensor('disk_total', 476_800),
  sensor('disk_free', 432_800),
  sensor('disk_used', 44_000),
];

test('HB3 reports separate eMMC and SATA readings in MiB without private fields or USB media', () => {
  const body = {
    body_version: 1,
    format_transaction: 'synthetic-transaction',
    emmc_info: emmc,
    hdd_info: disk,
    move_disk_info: { disk_size: 50_000, disk_used: 500, disk_path: '/synthetic/usb' },
    sd_card_info: disk,
  };
  assert.deepEqual(homeBase3Storage(body), [...internal, ...sata]);
  assert.deepEqual(homeBase3Storage({ ...body, hdd_info: null }), internal);
  assert.deepEqual(homeBase3Storage({ ...body, emmc_info: null }), sata);
});

test('HB3 skips missing, faulty, busy and formatting media independently', () => {
  for (const body of [undefined, null, {}, [], 'x', { emmc_info: 1, hdd_info: 'invalid' }])
    assert.deepEqual(homeBase3Storage(body), []);
  for (const invalid of [
    { work_status: 1 },
    { health: 2 },
    { health: undefined },
    { work_status: '0' },
  ]) {
    assert.deepEqual(
      homeBase3Storage({ emmc_info: { ...emmc, ...invalid }, hdd_info: disk }),
      sata,
    );
    assert.deepEqual(
      homeBase3Storage({ emmc_info: emmc, hdd_info: { ...disk, ...invalid } }),
      internal,
    );
  }
  for (const parted_status of [undefined, 0, 2, '1'])
    assert.deepEqual(homeBase3Storage({ hdd_info: { ...disk, parted_status } }), []);
});

test('HB3 requires valid counters and never substitutes nominal capacity or file-system usage', () => {
  const { disk_size_1024, system_size_data, ...oldDisk } = disk;
  assert.deepEqual(homeBase3Storage({ hdd_info: oldDisk }), []);
  for (const value of [
    undefined,
    null,
    -1,
    0.1,
    '1',
    false,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    for (const key of ['disk_size', 'disk_used'])
      assert.deepEqual(homeBase3Storage({ emmc_info: { ...emmc, [key]: value } }), []);
    for (const key of ['disk_size_1024', 'system_size', 'system_size_data', 'video_used'])
      assert.deepEqual(homeBase3Storage({ hdd_info: { ...disk, [key]: value } }), []);
  }
  for (const invalid of [
    { disk_size: 0, disk_used: 0 },
    { disk_used: 15_901 },
    { disk_size: 0xffffffff },
  ])
    assert.deepEqual(homeBase3Storage({ emmc_info: { ...emmc, ...invalid } }), []);
  for (const invalid of [
    { disk_size_1024: 0 },
    { disk_size_1024: 0xffffffff },
    { video_used: 460_000 },
  ])
    assert.deepEqual(homeBase3Storage({ hdd_info: { ...disk, ...invalid } }), []);
});

test('HB3 accepts a full eMMC and zero recordings on a ready disk', () => {
  assert.deepEqual(
    homeBase3Storage({
      emmc_info: { ...emmc, disk_used: emmc.disk_size },
      hdd_info: { ...disk, video_used: 0 },
    }),
    [
      sensor('storage_total', 15_900),
      sensor('storage_free', 0),
      sensor('storage_used', 15_900),
      sensor('disk_total', 476_800),
      sensor('disk_free', 452_800),
      sensor('disk_used', 24_000),
    ],
  );
});

test('HB2 converts SDINFO_EX total and free from decimal MB to whole MiB', () => {
  assert.deepEqual(homeBase2Storage(0, 15_000, 4_000), [
    sensor('storage_total', 14_305),
    sensor('storage_free', 3_814),
    sensor('storage_used', 10_491),
  ]);
  for (const free of [0, 15_000])
    assert.deepEqual(homeBase2Storage(0, 15_000, free), [
      sensor('storage_total', 14_305),
      sensor('storage_free', free === 0 ? 0 : 14_305),
      sensor('storage_used', free === 0 ? 14_305 : 0),
    ]);
});

test('HB2 rejects an absent, unready or invalid response before doing arithmetic', () => {
  for (const status of [undefined, -1, 1, 4, 5, 6, 22, 99, '0', false])
    assert.deepEqual(homeBase2Storage(status, 15_000, 1_000), []);
  for (const value of [undefined, null, -1, 0.1, '1', false, NaN, Infinity, 0xffffffff]) {
    assert.deepEqual(homeBase2Storage(0, value, 0), []);
    assert.deepEqual(homeBase2Storage(0, 15_000, value), []);
  }
  assert.deepEqual(homeBase2Storage(0, 0, 0), []);
  assert.deepEqual(homeBase2Storage(0, 15_000, 15_001), []);
});
