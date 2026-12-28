# Compatibility and limitations

See the [model, topology and feature matrix](MODEL_MATRIX.md) for the full pinned
camera catalogue, current reporter discussion and open implementation/hardware
obligations. The dated baseline below applies only to its stated hardware.

You can upgrade without a maintainer having tested your exact model. Missing
evidence does not establish incompatibility. Since 0.31.18 an unlisted
[variant](DISCOVERY.md#model-variants-03118) of a known camera type on a HomeBase 3
is admitted by itself. Actual missing protocol support and
the consuming bridge's migration checks still apply. See the
[community evidence policy](COMMUNITY_VALIDATION.md) and
[report your camera results](https://github.com/keesmod/ha-eufy-cam/issues/new?template=compatibility.yml).
For an existing problem, add results to its original issue. Reports are voluntary.

HomeBase 2 T8010 on firmware 3.4.2.6 with a paired T8140-R has an
experimental [read-only preview route](API.md#recording-previews) in
0.31.18. One camera returned a month marker, four local rows and the JPEG
of a known clip. Paging beyond the newest 20 station records is not yet confirmed on hardware. The separate [EU owner opt-in](API.md#homebase-2-playback) passed
a local H.264/AAC transfer and confirmed cancellation on that camera. The
[single recording deletion opt-in](API.md#homebase-2-deletion) is experimental
and not yet confirmed on hardware. Other encryption types and shared accounts
are outside this route.

Baseline acceptance for version 0.1.0, 2026-09-10. Feature tests and the agreed overnight observation
passed on the isolated HA VM. The production HA migration and feature acceptance
also passed, with the same fifteen entity identities and one controlling bridge.

| Hardware         | Firmware observed | Quantity |
| ---------------- | ----------------- | -------- |
| HomeBase 3 T8030 | 3.8.6.0           | 1        |
| T8160 camera     | 3.4.3.0           | 3        |
| T8213 doorbell   | 0.2.1.8           | 1        |

## HomeBase accessories, 0.31.0

[HomeBase accessories](ACCESSORIES.md) adds the Entry Sensor T8900, the Keypad
T8960 and Guard Mode Off with a keypad on a HomeBase 3, read-only, and recognizes
the doorbell chime T8026. It was built on software evidence. A reporter has
since seen entry sensor changes with the right polarity, an entry sensor
battery, the keypad charging state, setting Off and, with 0.31.1, the eufy app
names work on a HomeBase 3 with firmware 3.8.8.0, as recorded in the
[model matrix](MODEL_MATRIX.md). The keypad battery is not yet confirmed on
hardware. A reporter there saw every entry sensor's battery as unknown
([ha-eufy-cam#306](https://github.com/keesmod/ha-eufy-cam/issues/306)). Since
0.31.4 an entry sensor without a battery state in its inventory row reads
normal, the vendored default. With 0.31.4-beta.1 that reporter saw every entry
sensor's battery as normal. A HomeBase
without these accessories keeps its station wire, and its discovery result only
gains an empty `accessories` list.

## Combined camera candidate, 0.12.0

The [combined candidate notes](RELEASE_0_12_0.md) list the added exact H3 camera
profiles, wired/garage descriptor recognition and the remaining transport
barriers. These are experimental software results. Dated hardware evidence
retains its original versions. A listed camera is not proof of working
media, and unresolved T8134 audio remains separate.

## SoloCam media software evidence, 0.12.0

The [H3 SoloCam media profile](SOLOCAM.md#h3-core-media-0120) adds software
coverage for snapshots, live video/audio and recordings on the nine additional
exact SoloCam pairs. T8134 retains its established admission. Existing command
and lifecycle code is reused with per-model tests. This does not resolve the
reporter's audio issue or add a physical compatibility claim. The profile's
connection/firmware limits and remaining hardware obligations are documented.

## SoloCam software evidence, 0.11.0

[Exact SoloCam profiles](SOLOCAM.md) now have H3 discovery, observed state and
event-routing regression coverage. Nine profiles are newly admitted and T8134
now selects the SoloCamera adapter. This is software evidence only. Existing
T8134 community observations remain dated below. Additional media, standalone
connections, other owners and hardware confirmation retain their linked work.

## Modular API software evidence, 0.2.0

[E1-03](https://github.com/keesmod/eufy-mega-client/issues/16) adds independent
module interfaces. [API tests](../test/modular-client.test.mjs) cover existing
imports, security-only and mower-only configuration, authentication failure in
either direction, challenge states, expiry, cancellation, idempotent shutdown,
error redaction and separate bridge-consumer instances with separate persisted
sessions. A [TypeScript consumer](../test/fixtures/modular-consumer.ts) checks
existing types and rejects access to private owners and cross-module sessions.

The mower tests use a synthetic lifecycle adapter. Version 0.2.0 delivered no
mower protocol or hardware support. [E3-01](https://github.com/keesmod/eufy-mega-client/issues/40)
owned authentication and discovery. E3/E4 held the remaining mower feature
obligations, E5 held real bridge integration and E6 held hardware acceptance.
The model matrix and its hardware claims are unchanged by this API boundary.

## E15 portable-session research, 2026-09-10

The [standalone authentication receipt](research/E15_LINUX_PEER_RESPONSE_2026-09-10.md)
proves a correlated E15 peer response on Node 24 Linux. The
[#49 transfer receipt](research/E15_PORTABLE_MAP_TRANSFER_2026-09-10.md) now proves
an allowed album query and all three current map/path files, with exact private
byte equality against fresh native callbacks and the normal bundle. The peer
confirmed transfer cancellation and normal acquisition was restored afterwards.

This is isolated research for the #40-bound E15 on owner-reported firmware
6.9.28. It does not deliver a public map API or migrate the Android source.
Library lifecycle #50, decoding #51, deltas #52, consumer compatibility #53 and
architecture/shutdown acceptance #54 were open under E4 when #49 closed on
2026-09-10.

## S220 discovery, 0.1.1

Discovery now includes both cameras sold as S220 when paired with T8030:

| Camera                        | Model | Protocol device type | Validation                                |
| ----------------------------- | ----- | -------------------- | ----------------------------------------- |
| eufyCam S220 / eufyCam 2C Pro | T8142 | 15                   | Automated only. Hardware pending          |
| SoloCam S220                  | T8134 | 63                   | Partial reporter results. Live view fails |

Eufy's [camera comparison](https://support.nz.eufy.com/support/solutions/articles/154000241616-differences-between-all-add-on-eufycams)
identifies the 2C Pro as T8142. Its [SoloCam S220 documentation](https://support.nz.eufy.com/support/solutions/articles/154000242066-introducing-eufy-s220-solocam)
identifies T8134. S220 alone does not identify the reporter's camera.

The released 0.1.0 model filter silently excluded both. Version 0.1.1 retains
unknown-model exclusion and requires a discovered T8030 parent. The existing
protocol selects different livestream commands for these two device types.
Standalone SoloCam connections remain unsupported.

Before claiming hardware support, record backend, integration/bridge versions,
model and camera/HomeBase firmware. Confirm the bridge account can see the camera
in the Eufy app. With one controlling bridge, verify discovery after restart,
battery updates, stored snapshots, live video/audio and confirmed stop, recording
list/playback and cancellation, and one real motion event without duplicates.
Record pass/fail and redacted errors. No credentials or footage are needed.

The [T8134 reporter update from 2026-09-10](https://github.com/keesmod/ha-eufy-cam/issues/10#issuecomment-5619177924)
reports discovery, stored snapshots, battery, person events and recording
video/audio working after reinstallation. Live view fails. The reporter also
describes failed session recovery after an unspecified settings change. The
requested event idle-state behavior concerns event-entity semantics. These are
partial reporter observations, not full hardware acceptance. Exact installed
versions, stream stop/reopen and recovery checks still need confirmation.

The [later maintainer response](https://github.com/keesmod/ha-eufy-cam/issues/10#issuecomment-5619797793)
explains that the event entity retains the last event. It reports two reproduced
consumer defects, separately from the hardware observations. The
[0.6.3 delivery update](https://github.com/keesmod/ha-eufy-cam/issues/10#issuecomment-5620098054)
announces fixes for video-only audio conversion and session-recovery retries.
A T8134 hardware retest remains pending in the original issue.

Later evidence is more specific: on [11 September the reporter observed live
video in the iOS app but no audio](https://github.com/keesmod/ha-eufy-cam/issues/10#issuecomment-5631252411).
The exact installed versions and route of that attempt were not recorded in the
report. It does not confirm all live routes or resolve audio/recovery. The
[0.7.1 retest and local-audio diagnostic request](https://github.com/keesmod/ha-eufy-cam/issues/10#issuecomment-5631991682)
remains separate from the earlier failed Cloudflare attempt. The matrix retains
these dated results together rather than describing every T8134 live path as failed.

At the programme handover, both the [bridge manifest](https://github.com/keesmod/ha-eufy-cam/blob/5e4e82715e76667e6026bd9d7f5f27758e832c2d/bridge/package.json)
and [HA app manifest](https://github.com/keesmod/ha-eufy-cam/blob/5e4e82715e76667e6026bd9d7f5f27758e832c2d/ha_app/package.json)
pin released client 0.1.1. This records the repository dependency, not the current
state of every deployed bridge. Installing or editing this library alone does
not upgrade a bridge. Keep the previous package and lockfile for rollback, and
publish future client updates through the normal bridge release process.

## Verified on the test HA installation

The original production and test bridges were stopped. These checks used one
Mega controller, with the identified legacy Eufy cloud hosts blocked. The
candidate uses library 0.1.0-dev.8 and preserves the existing HA integration.

Production revalidation used version 0.1.0 with the subsequent audio-discovery
timing fix: all four snapshots, all four WebRTC video/audio streams, native and
converted recordings, seeking, closing/background/cancellation, complete
138-record history, camera filters and observed Guard Mode all passed. Guard
Mode was restored to Away. HA configuration checks passed; no active or
quarantined streams remained. The overnight idle result predates this
active-stream timing change; it was not repeated as a new 24-hour test.

- Fresh Mega authentication and discovery of all five devices, without importing
  legacy sessions or inventory. Persistent-session restart and controlled expiry
  recovery passed; renewal preserved client identity and obtained a new token.
- All four snapshots, without starting live video. These are existing cover
  images, not newly captured photos.
- Live JPEG playback on all four cameras. HA WebRTC decoded both video and audio
  on all four, followed by confirmed device STOP and zero remaining sessions.
  The isolated 4K test receiver needed a larger UDP receive buffer, as did the
  original bridge in preliminary comparison tests.
- Closing, background lease expiry, cancellation of an issued start and a
  recording download, and a seventeen-second simulated device-network outage.
  The first new live view after recovery delivered frames. Push reconnection
  took approximately five seconds. Fault-injection flags were removed.
- Shutdown during live HA viewing terminated the viewer, received device STOP
  confirmation, exited normally and recovered on restart.
- The same fifteen HA entity identities remain present. HA configuration checks
  passed and availability recovered after reconfiguration and restart.
- Real doorbell and person detections reached HA event entities without duplicate
  event IDs. Overnight, HA recorded eighteen unique detections: fifteen person
  events and three pet events. Three included recognized names. The bridge
  suppressed thirty-six duplicate transport messages; HA received all eighteen
  unique events. Name forwarding also has protocol and adapter tests.
  Non-person motion detection was disabled in the observed camera settings;
  those settings were preserved.
- The 2026-09-08 recording history exactly matched the original bridge: 48 camera
  clips from 50 HomeBase rows. Calendar dates, all camera filters including empty
  results, and stored thumbnails passed through HA.
- A real day with 138 clips, 2026-08-23, returned complete history. All four camera
  filters matched the combined list. The library expands the HomeBase query
  limit and rejects capped, changed or otherwise unconfirmed history.
- Native H.264/AAC and H.265/AAC recordings, H.264 compatibility conversion,
  decoding, seeking, authenticated playback, HTTP 206 ranges and deletion.
  Range requests caused no additional HomeBase download.
- Guard Mode changed through HA, was confirmed by fresh P2P state and was restored
  to the freshly observed original mode, Away (0). Invalid input was rejected.
  Rejected and unconfirmed device responses never cause automatic command retries.

## Connection and operating limits

The tested connection supplies LAN-derived command credentials explicitly,
matching the production bridge's observed encryption mode. Station connection
never requests a legacy cloud key or downgrades after a failure. Only the
explicit HomeBase 2 playback option uses the EU recording service.
Host networking reaches the HomeBase; Docker bridge discovery did not. Routed
LAN/VLAN layouts, remote P2P relay operation and stronger command encryption are
not claimed.

Initial live media has a twenty-second deadline. Once media arrives, a five-second
stall timeout remains active. A stream starts as soon as video and audio are
identified, or after a three-second audio-discovery window for video-only media.
Lost connections require confirmed STOP recovery
before the bridge admits a new viewer. Local EOF or a command-send result alone
is not treated as device-stop or download-completion confirmation.

HomeBase calendar dates describe presence across the station, not per-camera
counts. Recording handles expire. Complete history is bounded at 10,000 HomeBase
rows and fails explicitly at that limit. Some HomeBase 3 firmware, such as
3.8.8.0 in [ha-eufy-cam#380](https://github.com/keesmod/ha-eufy-cam/issues/380),
answers one day query with at most 100 rows across all its devices. Since 0.31.10
the client then reads that day of a `T8030` page by page with the history query
10011, at most 200 pages of 50 rows within the 60-second bound of a list, and
returns it only when the pages confirm it complete, see
[HomeBase 3 history pages](API.md#homebase-3-history-pages-03110).
One owner reported a day of more than 100 rows loading on firmware 3.8.8.0, not
reproduced on the bench, see the
[report](MODEL_MATRIX.md#reported-homebase-3-day-above-100-rows-2026-12-05)
and the [bench evidence](MODEL_MATRIX.md#homebase-3-history-pages-2026-12-04).
Downloads are bounded to 32 MiB. Codec
and audio availability depend on device settings and the existing HA player.
JPEG playback, including the macOS app compatibility route, has no audio.

Battery-life improvements remain unproven. Stream counters and a short stable
battery reading cannot establish battery consumption. Clean Mega startup on the
test VM took 13.4 seconds; the original bridge on production took 15.1 seconds
and had no additional stream starts in a 130-second idle comparison. The hosts
differ, so these measurements do not establish a speed improvement. The clean
observation covered 2026-09-09 at 19:34:27 UTC through 2026-09-10 at 07:00 UTC,
about 11 hours 26 minutes. The candidate issued no stream starts, recoveries or
downloads. HA recorder confirmed continuous availability after the initial
53-second integration refresh. A separate observer's HA token expired before
its renewal, leaving 213 polling gaps; HA recorder and bridge counters supplied
independent evidence for those intervals. The observer renewal was corrected.
This shortened window does not establish 24-hour reliability.

Other HomeBases, standalone cameras, locks and the wider Eufy ecosystem are
outside version 0.1.0's target. Eufy Mega authentication and Google push
infrastructure remain external dependencies. No service or FFmpeg conversion is
included in the library.

## Mower authentication and discovery evidence, 0.3.1

The independent Home/Tuya adapter has synthetic regional, authentication,
session, cancellation, privacy and discovery coverage. The exact T2880 profile
recognizes the E15 product association. The EU E15 discovery and private key
binding were independently validated on 2026-09-10, including the compiled
library and SID reuse. This is authentication/discovery evidence only. No
telemetry, local transport, commands or maps are claimed.

[Provenance and remaining #40 acceptance](MOWER_AUTH_PROVENANCE.md) record the
source revisions, tests and completed live experiment. The
[live receipt](research/E15_AUTH_VALIDATION_2026-09-10.md) bounds that evidence. #48
completed the portable session research. The read-only
[local transport](MOWER_TRANSPORT_PROVENANCE.md) of #145 and the
[typed telemetry](MOWER_TELEMETRY.md) of #147 shipped in 0.13.0.
