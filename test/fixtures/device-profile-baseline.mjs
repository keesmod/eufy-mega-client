// Frozen characterization of main 5d20d8c, before profile consolidation.
// Independent expectations, not a runtime source or new hardware evidence.
// model, type, kind, adapter family, standalone descriptor, H3 relationship, media policy
export const profileBaseline = [
  ['T8400', 30, 'camera', 'indoor', true, true, 'h3'],
  ['T8410', 31, 'camera', 'indoor', true, true, 'h3'],
  ['T8401', 34, 'camera', 'indoor', true, true, 'h3'],
  ['T8411', 35, 'camera', 'indoor', true, true, 'h3'],
  ['T8441', 45, 'camera', 'indoor', true, true, 'h3'],
  ['T8442', 46, 'camera', 'indoor', true, true, 'h3'],
  ['T8414', 100, 'camera', 'indoor', true, true, 'h3'],
  ['T8416', 104, 'camera', 'indoor', true, true, 'h3'],
  ['T8417', 105, 'camera', 'indoor', true, true, 'h3'],
  ['T8030', 18, 'station', '', false, true, 'blocked'],
  ['T86P2', 111, 'camera', '', true, true, 'h3'],
  ['T8111', 1, 'camera', '', false, true, 'h3'],
  ['T8110', 10035, 'camera', '', true, true, 'h3'],
  ['T8112', 4, 'camera', '', false, true, 'h3'],
  ['T8113', 8, 'camera', '', false, true, 'h3'],
  ['T8114', 9, 'camera', '', false, true, 'h3'],
  ['T8140', 14, 'camera', '', false, true, 'h3'],
  ['T8161', 23, 'camera', '', false, true, 'h3'],
  ['T8600', 24, 'camera', '', false, true, 'h3'],
  ['T8162', 26, 'camera', '', false, true, 'h3'],
  ['T8144', 49, 'camera', '', false, true, 'h3'],
  ['T8172', 89, 'camera', '', false, true, 'h3'],
  ['T8160', 19, 'camera', '', false, true, 'established'],
  ['T8200', 5, 'camera', '', true, false, 'blocked'],
  ['T8201', 5, 'camera', '', true, false, 'blocked'],
  ['T8202', 5, 'camera', '', true, false, 'blocked'],
  ['T8203', 93, 'camera', '', true, false, 'blocked'],
  ['T8213', 91, 'camera', '', false, true, 'established'],
  ['T8214', 94, 'camera', '', false, true, 'h3'],
  ['T8224', 95, 'camera', '', false, true, 'h3'],
  ['T8223', 96, 'camera', '', false, true, 'h3'],
  ['T8142', 15, 'camera', '', false, true, 'established'],
  ['T8130', 32, 'camera', 'solo', true, true, 'h3'],
  ['T8131', 33, 'camera', 'solo', true, true, 'h3'],
  ['T8170', 48, 'camera', 'solo', true, true, 'h3'],
  ['T8122', 60, 'camera', 'solo', true, true, 'h3'],
  ['T8123', 61, 'camera', 'solo', true, true, 'h3'],
  ['T8124', 62, 'camera', 'solo', true, true, 'h3'],
  ['T8134', 63, 'camera', 'solo', true, true, 'established'],
  ['T8B00', 64, 'camera', 'solo', true, true, 'h3'],
  ['T8171', 88, 'camera', 'solo', true, true, 'h3'],
  ['T8173', 98, 'camera', 'solo', true, true, 'h3'],
  ['T8452', 132, 'camera', '', true, false, 'blocked'],
  ['T8453', 133, 'camera', '', true, false, 'blocked'],
  ['T84A1', 151, 'camera', '', true, true, 'blocked'],
  ['T81A0', 10005, 'camera', '', true, true, 'h3'],
  ['T8425', 47, 'camera', 'floodlight', true, true, 'h3'],
  ['T8426', 87, 'camera', 'floodlight', true, true, 'h3'],
  ['T8530', 55, 'camera', 'integrated', true, true, 'h3'],
  ['T8790', 90, 'camera', 'integrated', true, true, 'h3'],
  ['T85V0', 203, 'camera', 'integrated', true, true, 'h3'],
  // Added after the characterization for ha-eufy-cam#129.
  ['T8113-Z', 8, 'camera', '', false, true, 'h3'],
  // Reported in ha-eufy-cam#66 on 2026-10-09.
  ['T8113-V', 8, 'camera', '', false, true, 'h3'],
  ['T8424', 39, 'camera', 'floodlight', true, false, 'blocked'],
  // Added for ha-eufy-cam#136.
  ['T817L', 10031, 'camera', 'indoor', true, true, 'h3'],
  // Reported in ha-eufy-cam#149 on 2026-10-09. Additional-H3 media, not established.
  ['T8160-C', 19, 'camera', '', false, true, 'h3'],
  // Added on 2026-10-12 for ha-eufy-cam#149 from public T8410C type 31 evidence.
  ['T8410C', 31, 'camera', 'indoor', true, true, 'h3'],
  // Added on 2026-10-22 for ha-eufy-cam#198 from public T8210 and T8210C type 7 evidence.
  ['T8210', 7, 'camera', '', false, true, 'h3'],
  ['T8210C', 7, 'camera', '', false, true, 'h3'],
  // Reported in ha-eufy-cam#236 on 2026-10-31. Additional-H3 media, not established.
  ['T8142-Z', 15, 'camera', '', false, true, 'h3'],
  // Reported in ha-eufy-cam#315 on 2026-11-24. Additional-H3 media, not established.
  ['T8142-R', 15, 'camera', '', false, true, 'h3'],
  // Reported in ha-eufy-cam#252 on 2026-11-10. Type 97 added to the vendored catalogue.
  ['T8215', 97, 'camera', '', false, true, 'h3'],
  // Reported in ha-eufy-cam#283 on 2026-11-21. Type 314 added to the vendored catalogue.
  ['T8404', 314, 'camera', 'indoor', true, true, 'h3'],
  // Reported standalone in ha-eufy-cam#319 on 2026-11-29. Type 10009 is in the vendored catalogue.
  ['T8419', 10009, 'camera', 'indoor', true, true, 'h3'],
  // ha-eufy-cam#403, from public reports. Types 10010 and 10008 are in the vendored catalogue.
  ['T8W11C', 10010, 'camera', 'indoor', true, true, 'h3'],
  // Reported in ha-eufy-cam#327 on 2026-11-30. A copy of the T8140 policy.
  ['T8140-Z', 14, 'camera', '', false, true, 'h3'],
  // Reported in ha-eufy-cam#352 on 2026-12-04. A copy of the T8114 policy.
  ['T8114-Z', 9, 'camera', '', false, true, 'h3'],
];
