// ha-eufy-cam#535: independent expectations for the exact pairs, all under a HomeBase 3.
// The last column also exercises the experimental standalone route. See docs/API.md.
export const panTiltProfiles = [
  // Model, type, step payload includes zoom, standalone
  ['T8410', 31, false, true],
  ['T8410C', 31, false, true],
  ['T8411', 35, false],
  ['T8414', 100, false],
  ['T8416', 104, true],
  ['T8417', 105, true],
  ['T8419', 10009, true, true],
  ['T8W11C', 10008, true, true],
  ['T8W11C', 10010, true, true],
  ['T817L', 10031, true],
  ['T8170', 48, true],
  ['T8171', 88, true],
  ['T8172', 89, true],
  ['T8173', 98, true],
  ['T8425', 47, true],
  ['T8426', 87, false],
  ['T86P2', 111, true],
].map(([model, type, zoom, standalone = false]) => ({ model, type, zoom, standalone }));
