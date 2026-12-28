// Authorized Mega inventory, 2026-12-28 (#410). Replaced IDs, retained row
// order and numeric metadata only. No validated version for the station.
export const homeBase2Inventory = () => [
  ...[0, 2, 1].map((device_channel) => ({
    category: 'eufy_security',
    device_sn: `CAM_${device_channel}`,
    device_model: 'T8140-R',
    device_type: 14,
    parent_sn: 'BASE',
    device_channel,
    main_sw_version: '3.0.8.6',
    main_hw_version: '01',
  })),
  {
    category: 'eufy_security',
    device_sn: 'BASE',
    device_model: 'T8010',
    device_type: 0,
    device_channel: 0,
    parent_sn: '',
  },
];

// #412: observed firmware and synthetic local session credentials.
export function activeHomeBase2Inventory() {
  const rows = homeBase2Inventory();
  const owner = rows.at(-1);
  Object.assign(owner, {
    device_sn: 'T8010_TEST',
    main_sw_version: '3.4.2.6',
    p2p_did: 'synthetic',
    member: { admin_user_id: 'synthetic' },
    params: [],
  });
  for (const c of rows.slice(0, 3)) {
    c.parent_sn = owner.device_sn;
    c.params = [];
  }
  return rows;
}
