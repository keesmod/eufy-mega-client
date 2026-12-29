# Device profiles and feature policy

[device-profiles.ts](../src/device-profiles.ts) owns the exact recognized
model/type pairs, family, discovery topology and separate snapshot, live and
recording admission. Discovery and media evaluation consume this source. The
public API and private protocol adapters remain unchanged.

## Reading the policy

Recognition only means the exact model/type pair has a descriptor, or since 0.31.18
that the camera is a [variant](DISCOVERY.md#model-variants-03118) of a listed type. Discovery
validates the actual inventory relationship. `h3` requires an admitted HomeBase
owner, `h3-or-standalone` also retains an empty/self-parent descriptor, and
`standalone` rejects an H3 command relationship. A standalone descriptor reports
`standalone_transport_unverified` and does not enable a connection, unless the
client option `experimentalStandalone` admits its profile as noted below the table.
`owner` denotes the station itself.

Each media feature selects one of three existing rules:

- `h3` uses the exact owner and firmware policy printed below.
- `established` preserves the original model-only media check for T8160,
  T8142, T8134 and T8213. The normal discovery and transport path still enforces
  model/type, topology and initialization. This exception is not a template for
  adding devices.
- `blocked` returns `camera_media_unverified` when a camera exists on a usable
  transport. A station has no camera media.

All admitted media remains `experimental` in `CameraCapabilities`. Each feature
is evaluated separately. Camera initialization or relationship failures precede
media admission, then owner initialization is checked. For example, a supported
camera with invalid owner credentials retains `invalid_connection_credentials`.
If its media policy also rejects the tuple, `camera_media_unverified` keeps its
existing precedence. Reading capabilities sends no device commands.

Availability, battery and events retain their existing observed-property and
adapter checks. Live policy includes the existing video/audio path and does not
promise audible sound. Recording policy covers download and thumbnail media.
Calendar/list access and its independent permissions remain unchanged.

The table is generated from the runtime registry and checked during `npm test`.
It describes software policy. [MODEL_MATRIX.md](MODEL_MATRIX.md), family evidence
and linked hardware reports retain dated observations, failed features and
unresolved tuples. Refactoring the registry supplies no new hardware evidence.

<!-- generated device profiles: start -->

H3 media requires the actual T8030/type 18 owner,
a matching parent and T8030 serial prefix, and four-part numeric
owner firmware at or above 2.0.9.7.

| Model   | Type  | Kind    | Family           | Discovery topology | Snapshot    | Live        | Recordings  | Software evidence                 |
| ------- | ----- | ------- | ---------------- | ------------------ | ----------- | ----------- | ----------- | --------------------------------- |
| T8400   | 30    | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8410   | 31    | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8410C  | 31    | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8401   | 34    | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8411   | 35    | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8441   | 45    | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8442   | 46    | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8414   | 100   | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8416   | 104   | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8417   | 105   | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8419   | 10009 | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8W11C  | 10010 | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T817L   | 10031 | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8404   | 314   | camera  | indoor           | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INDOOR.md)             |
| T8030   | 18    | station | homebase         | owner              | blocked     | blocked     | blocked     | [Evidence](DISCOVERY.md)          |
| T86P2   | 111   | camera  | lte              | h3-or-standalone   | h3          | h3          | h3          | [Evidence](LTE.md)                |
| T8111   | 1     | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8110   | 10035 | camera  | eufycam          | h3-or-standalone   | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8112   | 4     | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8113   | 8     | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8113-Z | 8     | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8113-V | 8     | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8114   | 9     | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8114-Z | 9     | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8140   | 14    | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8140-Z | 14    | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8161   | 23    | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8600   | 24    | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8162   | 26    | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8144   | 49    | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8172   | 89    | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8160   | 19    | camera  | eufycam          | h3                 | established | established | established | [Evidence](EUFYCAM.md)            |
| T8160-C | 19    | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8200   | 5     | camera  | wired-doorbell   | standalone         | blocked     | blocked     | blocked     | [Evidence](WIRED_DOORBELLS.md)    |
| T8201   | 5     | camera  | wired-doorbell   | standalone         | blocked     | blocked     | blocked     | [Evidence](WIRED_DOORBELLS.md)    |
| T8202   | 5     | camera  | wired-doorbell   | standalone         | blocked     | blocked     | blocked     | [Evidence](WIRED_DOORBELLS.md)    |
| T8203   | 93    | camera  | wired-doorbell   | standalone         | blocked     | blocked     | blocked     | [Evidence](WIRED_DOORBELLS.md)    |
| T8210   | 7     | camera  | battery-doorbell | h3                 | h3          | h3          | h3          | [Evidence](BATTERY_DOORBELLS.md)  |
| T8210C  | 7     | camera  | battery-doorbell | h3                 | h3          | h3          | h3          | [Evidence](BATTERY_DOORBELLS.md)  |
| T8213   | 91    | camera  | battery-doorbell | h3                 | established | established | established | [Evidence](BATTERY_DOORBELLS.md)  |
| T8214   | 94    | camera  | battery-doorbell | h3                 | h3          | h3          | h3          | [Evidence](BATTERY_DOORBELLS.md)  |
| T8224   | 95    | camera  | battery-doorbell | h3                 | h3          | h3          | h3          | [Evidence](BATTERY_DOORBELLS.md)  |
| T8223   | 96    | camera  | battery-doorbell | h3                 | h3          | h3          | h3          | [Evidence](BATTERY_DOORBELLS.md)  |
| T8215   | 97    | camera  | battery-doorbell | h3                 | h3          | h3          | h3          | [Evidence](BATTERY_DOORBELLS.md)  |
| T8142   | 15    | camera  | eufycam          | h3                 | established | established | established | [Evidence](EUFYCAM.md)            |
| T8142-Z | 15    | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8142-R | 15    | camera  | eufycam          | h3                 | h3          | h3          | h3          | [Evidence](EUFYCAM.md)            |
| T8130   | 32    | camera  | solo             | h3-or-standalone   | h3          | h3          | h3          | [Evidence](SOLOCAM.md)            |
| T8131   | 33    | camera  | solo             | h3-or-standalone   | h3          | h3          | h3          | [Evidence](SOLOCAM.md)            |
| T8170   | 48    | camera  | solo             | h3-or-standalone   | h3          | h3          | h3          | [Evidence](SOLOCAM.md)            |
| T8122   | 60    | camera  | solo             | h3-or-standalone   | h3          | h3          | h3          | [Evidence](SOLOCAM.md)            |
| T8123   | 61    | camera  | solo             | h3-or-standalone   | h3          | h3          | h3          | [Evidence](SOLOCAM.md)            |
| T8124   | 62    | camera  | solo             | h3-or-standalone   | h3          | h3          | h3          | [Evidence](SOLOCAM.md)            |
| T8134   | 63    | camera  | solo             | h3-or-standalone   | established | established | established | [Evidence](SOLOCAM.md)            |
| T8B00   | 64    | camera  | solo             | h3-or-standalone   | h3          | h3          | h3          | [Evidence](SOLOCAM.md)            |
| T8171   | 88    | camera  | solo             | h3-or-standalone   | h3          | h3          | h3          | [Evidence](SOLOCAM.md)            |
| T8173   | 98    | camera  | solo             | h3-or-standalone   | h3          | h3          | h3          | [Evidence](SOLOCAM.md)            |
| T8452   | 132   | camera  | garage           | standalone         | blocked     | blocked     | blocked     | [Evidence](GARAGE.md)             |
| T8453   | 133   | camera  | garage           | standalone         | blocked     | blocked     | blocked     | [Evidence](GARAGE.md)             |
| T84A1   | 151   | camera  | walllight        | h3-or-standalone   | blocked     | blocked     | blocked     | [Evidence](WALLLIGHT.md)          |
| T81A0   | 10005 | camera  | walllight        | h3-or-standalone   | h3          | h3          | h3          | [Evidence](WALLLIGHT.md)          |
| T8425   | 47    | camera  | floodlight       | h3-or-standalone   | h3          | h3          | h3          | [Evidence](FLOODLIGHT.md)         |
| T8426   | 87    | camera  | floodlight       | h3-or-standalone   | h3          | h3          | h3          | [Evidence](FLOODLIGHT.md)         |
| T8424   | 39    | camera  | floodlight       | standalone         | blocked     | blocked     | blocked     | [Evidence](FLOODLIGHT.md)         |
| T8530   | 55    | camera  | integrated       | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INTEGRATED_CAMERAS.md) |
| T8790   | 90    | camera  | integrated       | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INTEGRATED_CAMERAS.md) |
| T85V0   | 203   | camera  | integrated       | h3-or-standalone   | h3          | h3          | h3          | [Evidence](INTEGRATED_CAMERAS.md) |

T8W11C also admits the reported type 10008 with the same policy.
See [MODEL_MATRIX.md](MODEL_MATRIX.md) for the report.

T8224 also admits the reported type 96 with the same policy.
See [MODEL_MATRIX.md](MODEL_MATRIX.md) for the report.

T8223 also admits the reported type 95 with the same policy.
See [MODEL_MATRIX.md](MODEL_MATRIX.md) for the report.

T8170 also offers experimental moves to a saved preset, only with the H3 media owner
admission above. See [API.md](API.md#preset-moves-0303).

T8425 also offers experimental moves to a saved preset, only with the H3 media owner
admission above. See [API.md](API.md#preset-moves-0303).

T8410 also offers experimental pan and tilt steps, with the H3 media owner
admission above and on the experimental standalone route.
See [API.md](API.md#pan-and-tilt-steps-03113).

T8410C also offers experimental pan and tilt steps, with the H3 media owner
admission above and on the experimental standalone route.
See [API.md](API.md#pan-and-tilt-steps-03113).

T8411 also offers experimental pan and tilt steps, only with the H3 media owner
admission above. See [API.md](API.md#pan-and-tilt-steps-03113).

T8414 also offers experimental pan and tilt steps, only with the H3 media owner
admission above. See [API.md](API.md#pan-and-tilt-steps-03113).

T8416 also offers experimental pan and tilt steps, only with the H3 media owner
admission above. See [API.md](API.md#pan-and-tilt-steps-03113).

T8417 also offers experimental pan and tilt steps, only with the H3 media owner
admission above. See [API.md](API.md#pan-and-tilt-steps-03113).

T8419 also offers experimental pan and tilt steps, with the H3 media owner
admission above and on the experimental standalone route.
See [API.md](API.md#pan-and-tilt-steps-03113).

T8W11C also offers experimental pan and tilt steps, with the H3 media owner
admission above and on the experimental standalone route.
See [API.md](API.md#pan-and-tilt-steps-03113).

T817L also offers experimental pan and tilt steps, only with the H3 media owner
admission above. See [API.md](API.md#pan-and-tilt-steps-03113).

T86P2 also offers experimental pan and tilt steps, only with the H3 media owner
admission above. See [API.md](API.md#pan-and-tilt-steps-03113).

T8172 also offers experimental pan and tilt steps, only with the H3 media owner
admission above. See [API.md](API.md#pan-and-tilt-steps-03113).

T8170 also offers experimental pan and tilt steps, only with the H3 media owner
admission above. See [API.md](API.md#pan-and-tilt-steps-03113).

T8171 also offers experimental pan and tilt steps, only with the H3 media owner
admission above. See [API.md](API.md#pan-and-tilt-steps-03113).

T8173 also offers experimental pan and tilt steps, only with the H3 media owner
admission above. See [API.md](API.md#pan-and-tilt-steps-03113).

T8425 also offers experimental pan and tilt steps, only with the H3 media owner
admission above. See [API.md](API.md#pan-and-tilt-steps-03113).

T8426 also offers experimental pan and tilt steps, only with the H3 media owner
admission above. See [API.md](API.md#pan-and-tilt-steps-03113).

T8W11C also offers experimental talkback during its own live view, only with the H3
media owner admission above. See [API.md](API.md#talkback-03113).

T8160 also offers experimental talkback during its own live view, only with the H3
media owner admission above. See [API.md](API.md#talkback-03113).

T8213 also offers experimental talkback during its own live view, only with the H3
media owner admission above. See [API.md](API.md#talkback-03113).

T8214 also offers experimental talkback during its own live view, only with the H3
media owner admission above. See [API.md](API.md#talkback-03113).

T8170 also offers experimental talkback during its own live view, only with the H3
media owner admission above. See [API.md](API.md#talkback-03113).

T8425 also offers experimental talkback during its own live view, only with the H3
media owner admission above. See [API.md](API.md#talkback-03113).

T8600 also offers an experimental light switch, on and off, only with the H3 media
owner admission above. See [API.md](API.md#floodlight-light-0319).

T8425 also offers an experimental light switch, on and off, only with the H3 media
owner admission above. See [API.md](API.md#floodlight-light-0319).

T8400 also offers an experimental camera switch, on and off, with the H3 media owner
admission above and on the experimental standalone route.
Under a HomeBase 3 it needs four-part numeric camera firmware 2.3.1.0 or later.
See [API.md](API.md#camera-switch-03111).

T8410 also offers an experimental camera switch, on and off, with the H3 media owner
admission above and on the experimental standalone route.
Under a HomeBase 3 it needs four-part numeric camera firmware 2.3.1.0 or later.
See [API.md](API.md#camera-switch-03111).

T8114-Z also offers an experimental camera switch, on and off, only with the H3 media
owner admission above. See [API.md](API.md#camera-switch-03111).

T8160 also offers an experimental camera switch, on and off, only with the H3 media
owner admission above. See [API.md](API.md#camera-switch-03111).

T8213 also offers an experimental camera switch, on and off, only with the H3 media
owner admission above.
It requires a reported switch value, a unique channel and configuration rights.
See [API.md](API.md#camera-switch-03111).

T8214 also offers an experimental camera switch, on and off, only with the H3 media
owner admission above. See [API.md](API.md#camera-switch-03111).

T8425 also offers an experimental camera switch, on and off, only with the H3 media
owner admission above. See [API.md](API.md#camera-switch-03111).

T8404 detection pushes that name the camera as its own station go to its HomeBase 3.
See [INDOOR.md](INDOOR.md#e10-events-0313).

With the client option `experimentalStandalone`, a standalone T8400 becomes its own
local owner with experimental snapshot and live, and recordings unavailable with
`standalone_recordings_unverified`. Its H3 cells above apply only under a HomeBase.
See [API.md](API.md#experimental-standalone-cameras).

With the client option `experimentalStandalone`, a standalone T8410 becomes its own
local owner with experimental snapshot and live, and recordings unavailable with
`standalone_recordings_unverified`. Its H3 cells above apply only under a HomeBase.
See [API.md](API.md#experimental-standalone-cameras).

With the client option `experimentalStandalone`, a standalone T8410C becomes its own
local owner with experimental snapshot and live, and recordings unavailable with
`standalone_recordings_unverified`. Its H3 cells above apply only under a HomeBase.
See [API.md](API.md#experimental-standalone-cameras).

With the client option `experimentalStandalone`, a standalone T8419 becomes its own
local owner with experimental snapshot and live, and recordings unavailable with
`standalone_recordings_unverified`. Its H3 cells above apply only under a HomeBase.
See [API.md](API.md#experimental-standalone-cameras).

With the client option `experimentalStandalone`, a standalone T8W11C becomes its own
local owner with experimental snapshot and live, and recordings unavailable with
`standalone_recordings_unverified`. Its H3 cells above apply only under a HomeBase.
See [API.md](API.md#experimental-standalone-cameras).

With the client option `experimentalStandalone`, a standalone T84A1 becomes its own
local owner with experimental snapshot and live, and recordings unavailable with
`standalone_recordings_unverified`. Its blocked cells above apply without that option.
Its motion and person pushes become detection events. Guard mode, alarm and
other pushes stay refused.
See [API.md](API.md#experimental-standalone-cameras).

With the client option `experimentalStandalone`, a standalone T8424 becomes its own
local owner with experimental snapshot and live, and recordings unavailable with
`standalone_recordings_unverified`. Its blocked cells above apply without that option.
See [API.md](API.md#experimental-standalone-cameras).

A camera whose model code is not listed is admitted as a variant when its type is
1, 4, 7, 8, 9, 14, 15, 19, 23, 24, 26, 30, 31, 32, 33, 34, 35, 45, 46, 47, 48, 49, 60, 61, 62, 63, 64, 87, 88, 89, 91, 94, 95, 96, 97, 98, 100, 104, 105, 111, 314, 10005, 10008, 10009, 10010, 10031, 10035
and its parent is an admitted T8030 with that owner firmware. It gets the family of that
type and H3 snapshot, live and recordings, and no command feature or standalone route.
See [DISCOVERY.md](DISCOVERY.md#model-variants-03118).

HomeBase accessories are not devices of the table above. They never offer media, never own
a connection and accept no command. Topology `h3` admits them only under an admitted
T8030 HomeBase 3, `self` only as their own parent.

| Model | Type | Category     | Discovery topology | Software evidence          |
| ----- | ---- | ------------ | ------------------ | -------------------------- |
| T8900 | 2    | entry_sensor | h3                 | [Evidence](ACCESSORIES.md) |
| T8960 | 11   | keypad       | h3                 | [Evidence](ACCESSORIES.md) |
| T8026 | 600  | chime        | self               | [Evidence](ACCESSORIES.md) |

<!-- generated device profiles: end -->

## Reviewing a known-family addition

1. Start a bounded engineering story with permitted identity evidence and the
   actual command-owner topology. Review the applicable family protocol tests.
2. Add one exact row in `device-profiles.ts`. A reviewed Indoor profile following
   the existing H3 route would use `camera(type, 'indoor', 'h3-or-standalone',
h3Media)`. Use the actual proven model and numeric type. No wildcard, guessed
   type, model-prefix matching or firmware expansion is implied.
3. Select snapshot, live and recording policy explicitly. If only some features
   have software evidence, provide a complete policy such as
   `{ snapshot: 'h3', live: 'blocked', recordings: 'blocked' }`. Extend the actual
   family tests for the commands that are admitted and negative owner/firmware
   cases. Recognition does not establish command support.
4. Keep the frozen pre-refactor characterization intact for existing models.
   Add independent expectations for a deliberately admitted new model and update
   the registry completeness test in the same reviewed change.
5. Run `npm run build`, `node scripts/device-profiles.mjs --write`, `npm test`
   and the repository checks. The generated table needs no separate model list.
   Link scoped hardware observations separately before claiming physical support.

## Unknown-device evidence

An `unsupported_device` report already carries a received model code of at most
eight characters, bounded to `T[A-Z0-9]{4}` optionally followed by `-` and one or
two characters from `[A-Z0-9]`, or by one to three such characters without a
hyphen. It also carries an integer type from 0 through 65535 and bounded
firmware/topology context when available. Since 0.29.2 unhyphenated catalogue
codes such as `T8410C`, `T8W11C` and `T8419N` are shown as received instead of
being omitted. Serial numbers and free text still never match, and nothing is
trimmed to fit the bound. Use the received pair, parent status/model and owner
firmware to identify a candidate family and the missing evidence. A product
name or serial prefix cannot substitute for the received model field.

Missing, malformed or conflicting evidence remains an explicit gap. Retain mixed
inventory results and redact identifiers in the consumer diagnostic projection.
Unknown reports never add a profile at runtime or trigger protocol probing.
Other-owner, standalone, LTE and NVR research stays in its selected stories.

## Consumer handoff

No session migration, new export, reason code or `CameraCapabilities` field is
required. The combined batch coordinator builds the immutable client candidate
and validates the bridge against it. Preserve its dependency and version
ownership. Existing media, late-audio, ICE, recording permissions and cleanup
tests remain required. Hardware observations remain scoped to the actual device,
firmware, owner and feature tested.
