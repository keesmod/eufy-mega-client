import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { format } from 'prettier';
import {
  accessoryEvidence,
  accessoryProfiles,
  deviceProfiles,
  h3MediaOwner,
  profileEvidence,
  variantTypes,
} from '../dist/device-profiles.js';
import { enableForm, privacyMinimumFirmware } from '../dist/enable.js';

const document = new URL('../docs/DEVICE_PROFILES.md', import.meta.url);
const start = '<!-- generated device profiles: start -->';
const end = '<!-- generated device profiles: end -->';

// ha-eufy-cam#430, #488: the lines for a command on one or both routes. `h3` is the
// HomeBase 3 sentence as it broke before ha-eufy-cam#488, so one-route lines stay unchanged.
// `note` is an extra condition line placed before the link.
const routeLines = (model, offer, routes, anchor, h3, note) => {
  const link = `See [API.md](API.md#${anchor}).`;
  const tail = note ? [note, link] : [link];
  if (routes.length > 1)
    return [
      `${model} also offers ${offer}, with the H3 media owner`,
      'admission above and on the experimental standalone route.',
      ...tail,
    ];
  const [first, second] =
    routes[0] === 'h3' ? h3 : ['only on the experimental', 'standalone route.'];
  if (note) return [`${model} also offers ${offer}, ${first}`, second, ...tail];
  return [`${model} also offers ${offer}, ${first}`, `${second} ${link}`];
};

export async function renderDeviceProfiles(text) {
  const rows = Object.entries(deviceProfiles).map(([model, profile]) => {
    const { type, kind, family, topology, features } = profile;
    return `| ${model} | ${type} | ${kind} | ${family} | ${topology} | ${features.snapshot} | ${features.live} | ${features.recordings} | [Evidence](${profileEvidence[family]}) |`;
  });
  const table = [
    `H3 media requires the actual ${h3MediaOwner.model}/type ${deviceProfiles[h3MediaOwner.model].type} owner,`,
    `a matching parent and ${h3MediaOwner.model} serial prefix, and four-part numeric`,
    `owner firmware at or above ${h3MediaOwner.minimumFirmware.join('.')}.`,
    '',
    '| Model | Type | Kind | Family | Discovery topology | Snapshot | Live | Recordings | Software evidence |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    ...Object.entries(deviceProfiles)
      .filter(([, profile]) => profile.reportedTypes)
      .flatMap(([model, profile]) => [
        '',
        `${model} also admits the reported type ${profile.reportedTypes.join(', ')} with the same policy.`,
        'See [MODEL_MATRIX.md](MODEL_MATRIX.md) for the report.',
      ]),
    ...Object.entries(deviceProfiles)
      .filter(([, profile]) => profile.presets)
      .flatMap(([model]) => [
        '',
        `${model} also offers experimental moves to a saved preset, only with the H3 media owner`,
        'admission above. See [API.md](API.md#preset-moves-0303).',
      ]),
    ...Object.entries(deviceProfiles)
      .filter(([, profile]) => profile.panTilt)
      .flatMap(([model, profile]) => [
        '',
        ...routeLines(
          model,
          'experimental pan and tilt steps',
          profile.panTilt,
          'pan-and-tilt-steps-03113',
          ['only with the H3 media owner', 'admission above.'],
        ),
      ]),
    ...Object.entries(deviceProfiles)
      .filter(([, profile]) => profile.talkback)
      .flatMap(([model]) => [
        '',
        `${model} also offers experimental talkback during its own live view, only with the H3`,
        'media owner admission above. See [API.md](API.md#talkback-03113).',
      ]),
    ...Object.entries(deviceProfiles)
      .filter(([, profile]) => profile.light)
      .flatMap(([model]) => [
        '',
        `${model} also offers an experimental light switch, on and off, only with the H3 media`,
        'owner admission above. See [API.md](API.md#floodlight-light-0319).',
      ]),
    ...Object.entries(deviceProfiles)
      .filter(([, profile]) => profile.enable)
      .flatMap(([model, profile]) => [
        '',
        ...routeLines(
          model,
          'an experimental camera switch, on and off',
          profile.enable,
          'camera-switch-03111',
          ['only with the H3 media', 'owner admission above.'],
          profile.reportedEnable
            ? 'It requires a reported switch value, a unique channel and configuration rights.'
            : profile.enable.includes('h3') &&
                [profile.type, ...(profile.reportedTypes ?? [])].some(
                  (t) =>
                    enableForm('h3', {
                      device_type: t,
                      main_sw_version: privacyMinimumFirmware,
                    }) === 'h3-privacy',
                )
              ? `Under a HomeBase 3 it needs four-part numeric camera firmware ${privacyMinimumFirmware} or later.`
              : undefined,
        ),
      ]),
    ...Object.entries(deviceProfiles)
      .filter(([, profile]) => profile.selfNamedPushes)
      .flatMap(([model]) => [
        '',
        `${model} detection pushes that name the camera as its own station go to its HomeBase 3.`,
        'See [INDOOR.md](INDOOR.md#e10-events-0313).',
      ]),
    ...Object.entries(deviceProfiles)
      .filter(([, profile]) => profile.experimentalStandalone)
      .flatMap(([model, { features, standaloneEvents }]) => {
        // Blocked cells apply without the option. H3 cells apply only under a HomeBase.
        const [cells, scope] = Object.values(features).every((policy) => policy === 'blocked')
          ? ['blocked', 'without that option']
          : ['H3', 'only under a HomeBase'];
        return [
          '',
          `With the client option \`experimentalStandalone\`, a standalone ${model} becomes its own`,
          `local owner with experimental snapshot and live, and recordings unavailable with`,
          `\`standalone_recordings_unverified\`. Its ${cells} cells above apply ${scope}.`,
          ...(standaloneEvents
            ? [
                'Its motion and person pushes become detection events. Guard mode, alarm and',
                'other pushes stay refused.',
              ]
            : []),
          'See [API.md](API.md#experimental-standalone-cameras).',
        ];
      }),
    '',
    `A camera whose model code is not listed is admitted as a variant when its type is`,
    `${variantTypes.join(', ')}`,
    `and its parent is an admitted ${h3MediaOwner.model} with that owner firmware. It gets the family of that`,
    'type and H3 snapshot, live and recordings, and no command feature or standalone route.',
    'See [DISCOVERY.md](DISCOVERY.md#model-variants-03118).',
    // ha-eufy-cam#275: accessories are listed apart, they are no camera or station profile.
    '',
    'HomeBase accessories are not devices of the table above. They never offer media, never own',
    'a connection and accept no command. Topology `h3` admits them only under an admitted',
    `${h3MediaOwner.model} HomeBase 3, \`self\` only as their own parent.`,
    '',
    '| Model | Type | Category | Discovery topology | Software evidence |',
    '| --- | --- | --- | --- | --- |',
    ...Object.entries(accessoryProfiles).map(
      ([model, { type, category, topology }]) =>
        `| ${model} | ${type} | ${category} | ${topology} | [Evidence](${accessoryEvidence}) |`,
    ),
  ].join('\n');
  const sections = text.split(start);
  if (sections.length !== 2 || sections[1].split(end).length !== 2)
    throw new Error('Expected one device-profile generation block');
  return format(`${sections[0]}${start}\n\n${table}\n\n${end}${sections[1].split(end)[1]}`, {
    parser: 'markdown',
    printWidth: 100,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const text = await readFile(document, 'utf8');
  const rendered = await renderDeviceProfiles(text);
  if (process.argv.includes('--write')) await writeFile(document, rendered);
  else if (text !== rendered)
    throw new Error('Run node scripts/device-profiles.mjs --write after building');
}
