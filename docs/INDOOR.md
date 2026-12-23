# Indoor camera software evidence

Stories [#23](https://github.com/keesmod/eufy-mega-client/issues/23) and
[#24](https://github.com/keesmod/eufy-mega-client/issues/24) contributed to
0.12.0, published on 2026-09-11. Software coverage is experimental. No physical
camera was used for these changes.

## Exact model and owner scope

| Model  | Protocol type | Product                                 |
| ------ | ------------- | --------------------------------------- |
| T8400  | 30            | Indoor Cam 2K / C120                    |
| T8410  | 31            | Indoor Cam E220                         |
| T8410C | 31            | Indoor Cam Pan&Tilt 2K, added in 0.29.2 |
| T8401  | 34            | Indoor Cam 1080p                        |
| T8411  | 35            | Indoor Cam 1080p Pan & Tilt / E210      |
| T8441  | 45            | Outdoor Cam Pro / C24                   |
| T8442  | 46            | Outdoor Cam / C22                       |
| T8414  | 100           | Indoor Cam Mini 2K / P44                |
| T8416  | 104           | Indoor Cam S350                         |
| T8417  | 105           | Indoor Cam E30                          |
| T8419  | 10009         | Indoor Cam C210, added in 0.31.6        |
| T8W11C | 10010, 10008  | Indoor Cam C220, added in 0.31.11       |
| T817L  | 10031         | Wired Cam C31, added in 0.28.0          |
| T8404  | 314           | Window Camera E10, added in 0.31.2      |

Identity and possible topology sources are recorded in the
[model matrix](MODEL_MATRIX.md). H3 compatibility alone does not establish
command ownership. The client requires the inventory to name the camera's
actual T8030/type 18 parent, and retains its channel. It never substitutes a
HomeBase merely because that HomeBase can store the camera's recordings.

An empty or self parent retains a camera descriptor and
`standalone_transport_unverified`. It creates no station or working event/media
route. The [experimental standalone T8410](#experimental-standalone-t8410-0291),
since 0.30.0 the [standalone T8410C](#experimental-standalone-t8410c-0300),
since 0.31.6 the [standalone T8419](#indoor-cam-c210-t8419-0316), since
0.31.8 the [standalone T8400](#experimental-standalone-t8400-0318) and since
0.31.11 the [standalone T8W11C](#indoor-cam-c220-t8w11c-03111) are the only
opt-in exceptions. Other owners report `unsupported_station`. T8440/44 and
T8419N/10011 remain unadmitted because their exact matrix association or relevant
topology is unresolved. Of the C210/C220 subtypes only the received pair
`T8419`/10009 and the publicly reported pairs `T8W11C`/10010 and `T8W11C`/10008
are listed. Since 0.31.18 another code with one of these types, such as T8W11P, is a
[variant](DISCOVERY.md#model-variants-03118) under a HomeBase 3. The T8410 and T8410C names
follow Eufy's [HomeBase compatibility guide][HB-guide-EU], which names T8410
"Indoor Cam E220" and T8410C "Indoor Cam Pan&Tilt 2K". Eufy's own
[Indoor Cam comparison][Indoor] still names T8410 "Indoor Cam 2K Pan & Tilt"
and lists no T8410C, so Eufy's sources disagree. Earlier versions of this
document followed the comparison page. Owners use Pan & Tilt names for both
models. The ha-eufy-cam#152 reporter calls cameras received as exactly `T8410`
Indoor Cam Pan & Tilt. The owner behind the [Mega inventory log][Mega-7] lists
two Indoor Cam Pan&Tilt, which that log shows as a T8410/31 and a T8410C/31. A
product name alone therefore does not identify the model.

## Discovery, state and events

The existing MIT-attributed `IndoorCamera` class processes native Indoor push
messages in addition to the base camera's H3 messages. Selecting it preserves
that concrete behavior. No new adapter or vendor code was introduced for the nine
original models. Source is
`vendor/src/http/device.ts` and `vendor/src/http/types.ts` at client commit
`34863d81eb3bc50dbc095ff537fe156640f7042e`, with [attribution](../NOTICE.md).

Firmware is reported when supplied. None of the nine original pinned property maps
provides a battery property or an observed numeric device-state property.
Battery and availability therefore remain null. Generic battery/status numbers,
SDK defaults and a connected HomeBase cannot establish those camera values.
Malformed or missing observations also remain unknown.

Motion and person events require corresponding properties. Native Indoor and
H3 companion pushes, local detections and replay share the existing duplicate
suppression. The actual owner must match. False resets do not produce detections
and a ring code cannot create a doorbell feature. The existing owner-aware H3 metadata adds pet, sound, crying and other H3
detection properties to the base model maps. The existing public event API
routes supported properties. Tests also exercise native Indoor pet/sound/crying
pushes for every profile, including the C31 below. The E10 below has no sound or
crying property, so only its pet push produces an event. No new event types are introduced.
Owner changes replace the private object and clean its observations/listeners.
Unsupported tuples or one failed initialization leave other families usable.

The [Indoor tests](../test/indoor.test.mjs) exercise every actual factory,
public inventory and state, native push state changes, event correlation,
standalone descriptors, unknown state, owner changes and independent failure.
The #23 phase passed 95 tests across Indoor, SoloCam, eufyCam and battery
doorbells before media admission was changed.

## Wired Cam C31, 0.28.0

[ha-eufy-cam#136](https://github.com/keesmod/ha-eufy-cam/issues/136) reports a
Wired Cam C31 received as exactly `T817L` with type 10031, camera firmware
2.1.0.3, under a T8030 owner on firmware 3.8.5.2. Earlier clients rejected it as
`unsupported_device` because the pair was not in the profile allowlist. The
pinned catalogue also had no type 10031, so a profile alone would have created a
camera without commands or detection properties. Eufy's
[product page](https://www.eufy.com/products/t817l121) describes a mains-powered
360° pan and tilt Wi-Fi camera with human, vehicle, pet, sound and cry detection,
compatible with HomeBase 3 and HomeBase Mini but not HomeBase 2. A public
[homebridge-eufy report](https://github.com/homebridge-plugins/homebridge-eufy/issues/1027)
shows the same pair as its own station. The profile is therefore
`h3-or-standalone`. As an outdoor wired camera it follows the indoor family.

0.28.0 is the first change that adds a type to the vendored catalogue. Each
addition except the one-line type label carries a 0.28.0 marker in the source.
All are listed in [NOTICE](../NOTICE.md):

- `DeviceType.WIRED_CAM_C31 = 10031` and its type label.
- A property map with `GenericDeviceProperties` and the motion, person, person
  name, pet, vehicle, sound and crying detection states. These are client-side
  `custom_` states. No setting, battery, device state or other wire parameter is
  claimed, so battery and availability stay null as for the other mains models.
- `DeviceStartLivestream`, `DeviceStopLivestream`, `DeviceStartDownload` and
  `DeviceCancelDownload` in 0.28.0. Version 0.31.18 adds `DevicePanAndTilt`
  for single steps. Presets, talkback, alarm and snooze remain unavailable.
- Type 10031 in `Device.isCamera()`. Its effective use here is push
  normalization: a push relayed by a T8030 is read by the same HomeBase camera
  branch as the other Indoor cameras, instead of the generic branch. The
  owner-aware H3 metadata does not change, because the property map has no
  detection-type setting.
- `Device.isWiredCamC31()` and its use in the existing HomeBase-controlled
  type 31/S350 live branch in `Station.startLivestream`.

Without the last addition the camera would fall through to the generic
`CMD_SET_PAYLOAD` branch, which sends no `mChannel`, `camera_type`, `entrytype` or
`accountId`. The selected branch sends the same fields as the HomeBase-attached
media start of the MIT-licensed
[eufy-mega-security](https://github.com/mscodemonkey/eufy-mega-security/blob/7980f342ac844457f92388b94ca087747e486e9c/eufy_event_gateway/src/stream/first-party-ppcs.ts#L116-L147)
gateway. Its [T817L catalogue entry](https://github.com/mscodemonkey/eufy-mega-security/blob/7980f342ac844457f92388b94ca087747e486e9c/eufy_event_gateway/device_catalogue/devices/t817l-wired-cam-c31.yaml)
records live view and snapshots through a T8030 as tested by its maintainer on
2026-09-21. No code is taken from that project. Its result is a third-party
report, not an observation through this client.

Stop, stored snapshots, recording lists, downloads and cancellation use the
unchanged H3 paths above. The cited gateway stops a HomeBase child with
`CMD_STOP_REALTIME_MEDIA` inside the same payload envelope as its start. This
client sends the plain `CMD_STOP_REALTIME_MEDIA` it uses for every H3 camera and
needs the matching acknowledgement. The reporter on #136 saw it acknowledged,
`stop_confirmed: true`, on the tuple below. Without the acknowledgement a stop
ends unconfirmed after the existing bound and closes the station session.
Motion and person pushes from a HomeBase arrive as the base camera's H3 messages. Native Indoor pet, sound and crying pushes use the
`IndoorCamera` class. The [Indoor tests](../test/indoor.test.mjs), the
[media profile](../test/fixtures/indoor-media.mjs) and a focused
[profile test](../test/device-profiles.test.mjs) cover the exact pair, rejected
variants such as `T817L121` and `t817l`, the H3 and standalone relationships, the
complete H.264 and H.265 start envelopes, stop, recordings, the four media
commands and the normalization of a relayed push. No physical C31 was used for
the change.

On 2026-10-05 the reporter on
[#136](https://github.com/keesmod/ha-eufy-cam/issues/136#issuecomment-5993196872) ran bridge
0.8.30 with client 0.28.0 and integration 0.8.38 on camera firmware 2.1.0.3
under a T8030 on firmware 3.8.5.2. They reported discovery under the HomeBase 3,
a snapshot, live video and audio, a closed live view with
`stop_confirmed: true`, recording lists and playback, and a person event working.
Motion, pet, vehicle, sound and crying events were not reported. Playback of a
recording was a native remux even with H.264 output selected, which means this
camera's recordings arrived as H.264. This is a reported result, not
independently reproduced.

## Experimental standalone T8410, 0.29.1

[ha-eufy-cam#152](https://github.com/keesmod/ha-eufy-cam/issues/152) reports two
cameras received as exactly `T8410` with type 31, which the reporter calls Indoor
Cam Pan & Tilt, on camera firmware 2.3.2.4 and 2.3.1.6. On 2026-10-10 the
reporter ran integration 0.8.43, bridge 0.8.34 and client 0.29.0 on HA OS amd64
with `experimental_standalone` on. Both cameras are standalone Wi-Fi cameras
without a HomeBase, on the same subnet as the bridge. Discovery passed with a
complete descriptor. Snapshot, live and recordings stayed
`standalone_transport_unverified` and no local session was attempted, because
0.29.0 admitted only the T84A1 profile to the opt-in route.

With the client option `experimentalStandalone`, 0.29.1 admits exactly
T8410/type 31 with an empty or self parent as its own local owner, as described
in [API.md](API.md#experimental-standalone-cameras). No other Indoor model or
type-only match is admitted to this route, apart from the exact
[T8410C](#experimental-standalone-t8410c-0300) since 0.30.0, the exact
[T8419](#indoor-cam-c210-t8419-0316) since 0.31.6, the exact
[T8400](#experimental-standalone-t8400-0318) since 0.31.8 and the exact
[T8W11C](#indoor-cam-c220-t8w11c-03111) since 0.31.11. The camera is then the
station of the reused Station operations. Its type 31 station table declares
`downloadImage`, `databaseQueryLatestInfo`, `databaseQueryByDate` and
`databaseCountByDate`, and its device table declares live start and stop and
download start and cancel. The session uses the existing local lookup and the
LAN-derived command key from the camera's own serial and P2P device ID. No
vendor source changes.

Live takes the generic Indoor branch of the [H3 media profile](#h3-media-profile)
table, not the HomeBase-controlled type 31/S350 row, because the camera's own
station is not a HomeBase. It sends `CMD_DOORBELL_SET_PAYLOAD` with
`commandType=1000`, `account_id`, public `encryptkey` and codec 0/1 on the
camera's channel. Stop is the plain `CMD_STOP_REALTIME_MEDIA`.

Before the 2026-10-13 report it was unknown whether a standalone T8410 accepts
that key and envelope, and whether it answers the gateway information request
after the handshake. The reported live video on firmware 2.3.2.4 on 2026-10-13
and on 2.3.1.6 on 2026-10-15 implies that both firmware versions do both. For
other firmware both remain unknown. Without that answer no command key is set
and the connection ends at the `session_open` stage, unless the camera returns a
successful result to the request, as described under the
[key setup observation](API.md#station-key-setup-observation-0302). Whether it
serves snapshot covers from its own storage is unknown too. With a
microSD card, firmware 2.3.2.4 and 2.3.1.6 acknowledged the recording query in
the 2026-10-16 report below but never answered it. Since 0.30.1 the camera's
recordings report `standalone_recordings_unverified` on this route, and its
thumbnail and download are refused before any connection. A download with a
cipher ID is refused first with `recording_cipher_unavailable`, because it would
need a cloud cipher. Guard mode and events stay off. Since 0.30.1 its pushes
are counted in `standalonePushStatus` but refused.

The [standalone tests](../test/standalone-experimental.test.mjs) run the
model-independent T84A1 cases for the T8410 too: discovery, credentials,
connection stages, a live start and confirmed stop on the one session, snapshot
assignment, the unavailable recordings, and the refused guard mode, pushes and
cipher downloads, with synthetic rows and a stubbed station. They also cover the
`IndoorCamera` owner
wiring, reloads between its own owner, a HomeBase and no transport, and a real
vendor Station and `IndoorCamera` for the type 31 row without a socket, with the
complete H.264 and H.265 start envelopes and the stop.

Without the option a standalone T8410 keeps `standalone_transport_unverified`.
Under a HomeBase it keeps its H3 relationship, media and live branch, also with
the option. On 2026-10-13 the reporter of ha-eufy-cam#152 reported live video
working on a standalone T8410 with firmware 2.3.2.4. The one with firmware
2.3.1.6 first ended its connection at the lookup without a reply from that
camera, and on 2026-10-15 it was reported streaming live video too, as recorded
in the
[model matrix](MODEL_MATRIX.md#reported-standalone-t8410-result-2026-10-13).
The physical result belongs
to [ha-eufy-cam#152](https://github.com/keesmod/ha-eufy-cam/issues/152) and
[#142](https://github.com/keesmod/eufy-mega-client/issues/142).

On 2026-12-04 the reporter of ha-eufy-cam#352, another reporter, reported their
own standalone T8410 working, firmware not given, as recorded in the
[model matrix](MODEL_MATRIX.md#reported-standalone-t8400-result-2026-12-04).

On 2026-10-15 the ha-eufy-cam#152 reporter's recording list failed for the
standalone
T8410 on firmware 2.3.2.4, which streams live video, with bridge
0.8.38-beta.1 and client 0.30.0-beta.1. The bridge returned only
`recording_unavailable`, so that report does not show the cause, as recorded in
the
[model matrix](MODEL_MATRIX.md#reported-standalone-t8410-result-2026-10-13).
Live video uses another command and says nothing about the database query
`databaseQueryByDate` (10006). That query is verified only on a HomeBase 3 so
far, and in the public analog
[bropat/eufy-security-client#963](https://github.com/bropat/eufy-security-client/issues/963)
a standalone E30 never answered it. Since 0.30.1 the
[recording operation observation](API.md#recording-operation-observation-0301)
reports the device's command result for the query, its answer or the lack of
one, database replies the session could not dispatch, and the classes of
returned rows, including rows with a cipher ID, whose download a standalone
owner refuses. Recording playback on the standalone route is still unconfirmed for the T84A1
and the T8410C. The 2026-10-16 report below covers the T8410.

On 2026-10-16 the [same reporter][standalone-results] used that observation,
with bridge 0.8.39-beta.1 and client 0.30.1-beta.1. Both standalone T8410
cameras, on firmware 2.3.2.4 and 2.3.1.6, acknowledged the query with command
result 0 and never answered it. With power on, each list ended with
`device_request_timeout` at stage `query` after about 16 seconds, twice per
camera, without unhandled database replies. The camera on 2.3.1.6 was
unpowered during its first list, which ended at stage `lookup`. Both cameras
have a microSD card and record continuously, as the reporter
[wrote on 2026-10-15][continuous], and the Eufy app shows only a continuous
timeline for the T8410 cameras, without separate event clips. The
reading, not a proven cause, is that firmware 2.3.x accepts 10006 without
answering it, consistent with the E30 above and with recording that is
continuous only. With no answer from either camera, recording playback on the
standalone T8410 route does not work with the current request. Which request the camera answers for its
continuous timeline is unknown. This is reported, not independently reproduced, as recorded in the
[model matrix](MODEL_MATRIX.md#reported-standalone-t8410-and-t8410c-results-2026-10-16).

Standalone recordings moved to
[ha-eufy-cam#175](https://github.com/keesmod/ha-eufy-cam/issues/175). No other
request had enough evidence for a standalone T84xx camera, so since 0.30.1 the
client reports recordings on the experimental standalone route as unavailable
with `standalone_recordings_unverified`, as described in
[API.md](API.md#experimental-standalone-cameras). Snapshot and live are
unchanged, and Indoor cameras under a HomeBase keep their recordings
capability. The ranked candidates are recorded in the
[model matrix](MODEL_MATRIX.md#standalone-recordings-outcome-0301). Since
0.30.1 `probeStandaloneRecordings` sends candidate 1 on request, as described
in [API.md](API.md#standalone-recording-probe-0301).
On 2026-10-23 the same reporter reported that both T8410 cameras answered it,
on firmware 2.3.2.4 with an empty page and on 2.3.1.6 with database result
-1100. In an earlier run on 2026-10-19 one of them listed one record of its
own. These are reported results, not independently reproduced. Recordings stay
unavailable, as recorded in the
[model matrix](MODEL_MATRIX.md#reported-standalone-recording-probe-results-2026-10-23).

### Standalone T8410 pan and tilt steps, 0.31.13

Since 0.31.13 a T8410/type 31 on the experimental standalone route turns one
step left, right, up or down, for
[ha-eufy-cam#430](https://github.com/keesmod/ha-eufy-cam/issues/430). The
vendored type 31 command list registers `DevicePanAndTilt`. Type 31 takes the
default branch of `Station.panAndTilt`, which sends the camera, as its own
station, `CMD_DOORBELL_SET_PAYLOAD` with the nested `CMD_INDOOR_ROTATE` and no
`zoom` field on its own channel, see
[pan and tilt steps](API.md#pan-and-tilt-steps-03113). At 0.31.13-beta.5 this
was a software path only. On 2026-12-08 a user reported steps working on a
standalone T8410, with firmware not given, see the
[model matrix](MODEL_MATRIX.md#reported-t8425-and-standalone-t8410-steps-2026-12-08).
Since 0.31.15 a T8410 under a HomeBase 3 steps too, see
[T8400 and T8410 under a HomeBase 3](#t8400-and-t8410-camera-switch-and-steps-under-a-homebase-3-03115).
The T8410C gains the same steps on both routes in
[0.31.18](#pan-and-tilt-steps-03118).

## Indoor Cam Pan&Tilt 2K T8410C, 0.29.2

The [2026-10-09 report on ha-eufy-cam#149][149-report] lists two cameras with
`device_type=31` and firmware 3.3.4.4 under a T8030 on firmware 3.8.7.4, which
the reporter calls Indoor Cam Pan&Tilt 2K. Bridge 0.8.33/client 0.28.2 rejected
both as `unsupported_device`. Their model showed as unavailable, because the
received string failed the diagnostic model bound of that version. T8410/31 was
already admitted, so the received string was not exactly `T8410`.

0.29.2 admits exactly `T8410C` with type 31, using the T8410 H3 policy without
the experimental standalone flag: the `IndoorCamera` adapter, `h3-or-standalone`
topology and additional-H3 media.
The admission rests on public evidence, not on a value received in this report:

- Eufy's [EU HomeBase compatibility guide][HB-guide-EU] lists "Indoor Cam
  Pan&Tilt 2K" as T8410C and "Indoor Cam E220" as T8410, both supported on
  HomeBase 3.
- A [public Mega inventory log][Mega-7] of 2026-09-14 shows model `T8410C` with
  device type 31 and a parent, next to T8030/18, T8160/19, T8213/91 and a
  separate T8410/31.
- [bropat/eufy-security-client#722][bropat-722] of 2025-12-11 reports a T8410C
  with firmware 3.3.3.2 and type 31 under a T8030. That issue reports live start
  failing with `return_code -104`. Upstream fixed it with a third-party change
  that later became the HomeBase-controlled type 31 live branch the vendored
  code carries. At 0.29.2 no T8410C had used that branch here. The result of
  2026-10-16 below reports live view on two type 31 cameras under a T8030.
- T8410C firmware is on the 3.3.x line and plain T8410 firmware on the 2.3.x
  line, as in [eufy-security-ws#486][ws-486] and [#489][ws-489]. The reporter's
  firmware 3.3.4.4 fits T8410C.

Limits of this evidence:

- At 0.29.2 it was not verified that the reporter's rows carry exactly
  `T8410C`. On 2026-10-16 both appeared on 0.29.2, which admits type 31 only as
  exactly `T8410` or `T8410C`. `T8410` was already admitted when the rows were
  rejected, so their appearance points to exactly `T8410C`. No received value
  shows it.
- The inventory and firmware sources above (the Mega log and the bropat
  reports) come from other clients. That they read the same inventory field as
  this client is not verified.
- Only the exact pair is added. `T8410-C`, `T8410P`, lower case, trailing
  spaces and other types stay `unsupported_device`. No prefix or type-only
  admission exists.
- An empty or self parent keeps `standalone_transport_unverified` in 0.29.2,
  also with `experimentalStandalone`. 0.30.0 opens the experimental standalone
  route of the [standalone T8410](#experimental-standalone-t8410-0291) to the
  T8410C, as described [below](#experimental-standalone-t8410c-0300).
- Under a HomeBase the vendored live start selects the type 31 branch by device
  type and HomeBase control, so T8410C sends the T8410 envelope below. Branch
  selection does not read the camera serial, and the P2P session's serial-prefix
  checks read the HomeBase serial.

The [Indoor tests](../test/indoor.test.mjs), the
[media profile](../test/fixtures/indoor-media.mjs) and a focused
[profile test](../test/device-profiles.test.mjs) cover the exact pair under a
T8030 with the `IndoorCamera` adapter, state and events, rejected variants, the
owner and firmware gates, empty and self parents with and without the opt-in,
the H.264 and H.265 start envelopes, stop, recordings and cancellation. No
physical T8410C was used for the change.

On 2026-10-16 the reporter of ha-eufy-cam#149 [reported][149-result] that after
updating to integration 0.8.45 and bridge 0.8.36 with client 0.29.2 all
devices, both type 31 cameras included, appeared right away and work with
snapshots, live view, recordings and events. The comment names no device,
firmware or event type separately. Audio, confirmed stop and cancellation were
not reported. This is a reported result, not independently reproduced, as
recorded in the [model matrix](MODEL_MATRIX.md#reported-issue-149-0292). The
standalone result of 2026-10-16 is in
[Experimental standalone T8410C, 0.30.0](#experimental-standalone-t8410c-0300).

[149-report]: https://github.com/keesmod/ha-eufy-cam/issues/149
[149-result]: https://github.com/keesmod/ha-eufy-cam/issues/149#issuecomment-6214980737
[HB-guide-EU]: https://service.eufy.com/eu/article-description/eufy-Security-Complete-HomeBase-Compatibility-Guide
[Indoor]: https://service.eufy.com/article-description/Differences-Between-eufy-Indoor-Cams
[Mega-7]: https://github.com/mscodemonkey/eufy-mega-security/issues/7
[bropat-722]: https://github.com/bropat/eufy-security-client/issues/722
[ws-486]: https://github.com/bropat/eufy-security-ws/issues/486
[ws-489]: https://github.com/bropat/eufy-security-ws/issues/489

## Experimental standalone T8410C, 0.30.0

[ha-eufy-cam#168][168-report] reports a camera received as exactly `T8410C` with
type 31 on firmware 3.3.4.4, from the reporter of ha-eufy-cam#152. On 2026-10-15
they ran integration 0.8.47-beta.1, bridge 0.8.38-beta.1 and client
0.30.0-beta.1 on HA OS with `experimental_standalone` on. The camera is a
standalone camera without a HomeBase, on the same LAN as their two
[standalone T8410](#experimental-standalone-t8410-0291) cameras. Discovery
passed with a complete descriptor. Snapshot, live and recordings stayed
`standalone_transport_unverified` and no local session was attempted, because
the T8410C profile did not allow the opt-in route.

With the client option `experimentalStandalone`, 0.30.0 admits exactly
T8410C/type 31 with an empty or self parent as its own local owner, as described
in [API.md](API.md#experimental-standalone-cameras). Admitting the T8410C
changes only its profile flag. The camera then uses the same local lookup, LAN-derived
command key from its own serial and P2P device ID, type 31 station and device
tables and generic Indoor live branch as the standalone T8410. The vendored code
selects the tables and the live branch by device type, and the camera's own
station is not a HomeBase. On this route the P2P session's serial-prefix checks,
which decide whether the codec and key frames are read from the packet header or
from the video data, read the camera's own serial. A serial that starts with
`T8410` takes the T8410 path there. Whether every T8410C serial does is not
verified.

The T8410 results on firmware 2.3.2.4 and 2.3.1.6 do not transfer to the T8410C,
whose firmware is on the 3.3.x line. Before the 2026-10-16 report it was unknown
whether a standalone T8410C accepts the LAN-derived key, answers the gateway
information request and accepts the `CMD_DOORBELL_SET_PAYLOAD` start. The
reported live video on firmware 3.3.4.4 implies that this firmware does all
three. For other firmware it remains unknown. Whether it serves snapshot covers
from its own storage is still unknown. Without a microSD card it answered the
recording query with database result -1100 and no rows. On 2026-10-19 and
2026-10-23 it was reported to answer the 10017 probe the same way, not
independently reproduced, see the [probe results](MODEL_MATRIX.md#reported-standalone-recording-probe-results-2026-10-23). Since 0.30.1 its
recordings report `standalone_recordings_unverified` on this route, as for the
[T8410](#experimental-standalone-t8410-0291), and a download with a cipher ID is
refused first with `recording_cipher_unavailable`. Guard mode and events stay
off, and since 0.30.1 its pushes are counted but refused. Pan and tilt and talkback are outside this change.

The [standalone tests](../test/standalone-experimental.test.mjs) run the T8410
cases for the T8410C too, with synthetic rows, a stubbed station and a real
vendor Station and `IndoorCamera` without a socket. The HomeBase T8410C cases in
the [Indoor tests](../test/indoor.test.mjs) are unchanged. Without the option a
standalone T8410C keeps `standalone_transport_unverified`. Under a HomeBase it
keeps its H3 relationship, media and HomeBase-controlled type 31 live branch,
also with the option. At 0.30.0 no physical standalone T8410C had used the
route. On 2026-10-16 the reporter of ha-eufy-cam#152
[reported][standalone-results] one on firmware 3.3.4.4 working for live view and
snapshot, and its recording list rejected with database result -1100 without a
microSD card, as recorded in the
[model matrix](MODEL_MATRIX.md#reported-standalone-t8410-and-t8410c-results-2026-10-16).
This is reported, not independently reproduced. The result belongs to
[ha-eufy-cam#168](https://github.com/keesmod/ha-eufy-cam/issues/168) and
[#142](https://github.com/keesmod/eufy-mega-client/issues/142). Standalone
recordings moved to
[ha-eufy-cam#175](https://github.com/keesmod/ha-eufy-cam/issues/175) and are
reported unavailable since 0.30.1.

[168-report]: https://github.com/keesmod/ha-eufy-cam/issues/168#issuecomment-6189829101
[standalone-results]: https://github.com/keesmod/ha-eufy-cam/issues/152#issuecomment-6208097780
[continuous]: https://github.com/keesmod/ha-eufy-cam/issues/152#issuecomment-6195646642

## Window Camera E10, 0.31.2

[ha-eufy-cam#283](https://github.com/keesmod/ha-eufy-cam/issues/283) reports a
Window Camera E10 received as exactly `T8404` with type 314, camera firmware
1.0.5.4, under a T8030 owner on firmware 3.8.8.0. Earlier clients rejected it as
`unsupported_device`. Type 314 is absent from the pinned catalogue and from
upstream eufy-security-client, so a profile alone would have created a camera
without commands or detection properties. Eufy's
[product page](https://www.eufy.com/products/t8404121) describes a plug-in
Wi-Fi camera with H.264 video and human, vehicle and pet detection. It works on
its own or with a HomeBase S380 (HomeBase 3) on firmware 3.8.8.0 or later,
HomeBase Mini or HomeBase Professional, and not with HomeBase S280. The
MIT-licensed python-eufy-home-security project lists `T8404`/314 from the eufy
app's own model data under the app category IndoorCamera, WiredCamera, the same
as the C31
([device list](https://github.com/alaraun/python-eufy-home-security/blob/4a9e9488ca11e518ce8e3ef97e2cfe0d0969be43/docs/reference/devices.md#L109),
[model data](https://github.com/alaraun/python-eufy-home-security/blob/4a9e9488ca11e518ce8e3ef97e2cfe0d0969be43/src/eufy_home_security/devices/data/models/T8404.json)).
That model data lists the same detection types and no sound or crying
detection. Standalone reports in
[fuatakgun/eufy_security#1524](https://github.com/fuatakgun/eufy_security/issues/1524)
and [eufy-mega-security#627](https://github.com/mscodemonkey/eufy-mega-security/issues/627)
show the same pair. The profile is therefore `h3-or-standalone` in the indoor
family. A standalone E10 keeps `standalone_transport_unverified`.

Each addition except the one-line type label carries a 0.31.2 marker in the
source. All are listed in [NOTICE](../NOTICE.md):

- `DeviceType.WINDOW_CAMERA_E10 = 314` and its type label.
- A property map with `GenericDeviceProperties` and the motion, person, person
  name, pet and vehicle detection states. No setting, battery, device state,
  sound or crying detection is claimed, so battery and availability stay null.
- `DeviceStartLivestream`, `DeviceStopLivestream`, `DeviceStartDownload` and
  `DeviceCancelDownload` only. Talkback and settings are not registered.
- Type 314 in `Device.isCamera()`, so a push relayed by a T8030 is read by the
  same HomeBase camera branch as the other Indoor cameras.

No vendored live predicate is added, so the E10 takes the generic HomeBase 3
`CMD_SET_PAYLOAD` branch in the [table below](#h3-media-profile). According to
the same project, the eufy app's handlers for T8404 and the Video Doorbell S4
T8215 send the same multi-camera live open
([PR #148](https://github.com/alaraun/python-eufy-home-security/pull/148)), and
the app streams both over WebRTC behind a HomeBase 3 on firmware 3.8.8.0
([routing data](https://github.com/alaraun/python-eufy-home-security/blob/4a9e9488ca11e518ce8e3ef97e2cfe0d0969be43/src/eufy_home_security/devices/_webrtc_routing_data.py#L71-L135),
[media notes](https://github.com/alaraun/python-eufy-home-security/blob/4a9e9488ca11e518ce8e3ef97e2cfe0d0969be43/docs/protocol/media.md#L414)).
This client nevertheless streamed a T8215 through the generic branch under a
T8030 on firmware 3.8.8.0,
as [reported](https://github.com/keesmod/ha-eufy-cam/issues/252#issuecomment-6946575850)
on 2026-11-17. Whether the HomeBase accepts the same start for an E10 is
unknown. No public report covers an E10 paired to a HomeBase, and standalone
reports describe live view only over eufy's WebRTC service, which this client
does not implement.

Stop, stored snapshots, recording lists, downloads and cancellation use the
unchanged H3 paths below. The [Indoor tests](../test/indoor.test.mjs), the
[media profile](../test/fixtures/indoor-media.mjs) and a focused
[profile test](../test/device-profiles.test.mjs) cover the exact pair, rejected
variants such as `T8404C`, `t8404` and type 313, the H3 and standalone
relationships, the complete H.264 and H.265 start envelopes, stop, recordings,
the four registered commands, the detection events and the normalization of a
relayed push. No physical E10 was used for the change.

### E10 events, 0.31.3

The reporter of ha-eufy-cam#283 confirmed discovery, a snapshot, live view with
and without sound, and recordings through the HomeBase 3 with client 0.31.2, as
the [model matrix](MODEL_MATRIX.md#reported-t8404-results-2026-11-21) records.
No event reached Home Assistant and the bridge log showed nothing for the E10,
while other cameras on the same HomeBase delivered events.

The bridge keeps the HomeBase session open, so a detection of a HomeBase camera
can arrive twice: as a local copy over that session and as a cloud push. This
client accepts either copy for the E10 when it names the camera as `device_sn`
and its HomeBase as `station_sn`. Neither copy produced an event. The HomeBase
apparently sent no local copy, and either eufy sent no cloud push to this client
or the push named the E10 in another way. Nothing showed which, because the
vendored protocol logger stays disabled: raw pushes carry keys and identities.

The standalone E10 reports in
[eufy-mega-security#627](https://github.com/mscodemonkey/eufy-mega-security/issues/627)
show cloud pushes with event type 3102 and `msg_type` 18. A camera that runs on
its own is its own station, so its push names the camera as both `device_sn`
and `station_sn`. An E10 that keeps doing so under a HomeBase 3 fails the owner
check without a fault or a log line. This is a candidate, not an observation.
0.31.3 therefore makes two changes:

- The exact `T8404`/314 profile sets `selfNamedPushes`. A camera detection
  push whose `device_sn` and `station_sn` both name that admitted camera is
  routed to the camera's HomeBase 3 before the existing filters, when the client
  has set that admitted HomeBase up. It is then handled like a relayed
  detection. The vendored generic camera branch already reads its event code,
  session and `unique_id`. A push without a camera detection code, such as the
  camera's own mode or microSD push, is not routed and never reaches the
  HomeBase. A routed copy counts as another transport, so a relayed copy of the
  same detection that agrees in time becomes the same event. No other profile
  sets the flag, and a push that names another station is unchanged.
- The `push-unrouted` event reports a push that produced no detection event,
  apart from the pushes [API.md](API.md#unrouted-pushes-0313) leaves out, with
  a reason, the admitted model and push numbers only. A consumer can log it, so
  a report shows which case applies.

If no push for the E10 reaches the client at all, neither change helps and no
`push-unrouted` record appears for it. The [Indoor tests](../test/indoor.test.mjs)
cover the routing, its exact scope and each reason. No physical E10 was used for
the change.

The next morning the reporter power-cycled the E10, and with client 0.31.2 its
motion and person events then reached Home Assistant, as the
[model matrix](MODEL_MATRIX.md#reported-t8404-results-2026-11-22) records. Those
events needed neither change. The route stays for a camera that names itself as
its station, which no report has shown under a HomeBase 3.

An E10 event did not bring its event picture. After a push the client asks the
HomeBase for the latest event row of each camera with `databaseQueryLatestInfo`,
and downloads the picture at the row's HomeBase path, `crop_local_path`. A row
without a HomeBase path carries only a cloud path, which the client does not
fetch, so the snapshot keeps its last picture. Nothing shows yet whether the
E10 row lacks the HomeBase path, keeps an older path or is missing, or whether
its picture download fails. Since 0.31.3 the
[snapshot refresh observation](API.md#snapshot-refresh-observation-0313) counts
each of these cases by model
([ha-eufy-cam#293](https://github.com/keesmod/ha-eufy-cam/issues/293)). No
physical E10 was used for it.

## Indoor Cam C210 T8419, 0.31.6

[ha-eufy-cam#319](https://github.com/keesmod/ha-eufy-cam/issues/319) reports an
Indoor Cam C210 received as exactly `T8419` with type 10009, camera firmware
4.0.9.4 and hardware 0.0.0.0, on bridge 0.8.49 with client 0.31.5. The row is
its own parent, so no HomeBase controls the camera. The same account has a
T8030 on firmware 3.8.9.4 that is not the camera's parent. Whether that
HomeBase stores the camera's video is unknown, and storage alone would not make
it the command owner. Earlier clients
rejected it as `unsupported_device`, because the pair was not in the profile
allowlist. Eufy's [quick start guide][C210-QSG] names `T8419` the Indoor Cam
C210. The pinned catalogue already has `INDOOR_PT_CAMERA_C210 = 10009` with the
label "Indoor Cam C210 (T8419)", a property map, device and station command
tables, and type 10009 in `isCamera`, `isIndoorCamera`, `isPanAndTiltCamera`
and `isIndoorPanAndTiltCameraS350`. No vendor source changes.

0.31.6 admits exactly `T8419`/10009 in the indoor family with
`h3-or-standalone` topology, the additional-H3 media policy and the
`experimentalStandalone` flag. The `IndoorCamera` adapter reads the motion,
person, pet, sound and crying properties of its S350-shaped property map, and
under a HomeBase 3 the owner-aware H3 metadata
[above](#discovery-state-and-events) adds vehicle and the other H3 detection
properties. Battery and availability stay null, as for the other mains models.

- Under a HomeBase 3 the camera takes the HomeBase-controlled type 31/S350 live
  branch in the [table below](#h3-media-profile), the same branch as the T8416,
  because the vendored S350 predicate includes type 10009. The
  [model matrix](MODEL_MATRIX.md#catalogue-rows) records HomeBase 3 as a
  possible C210 topology from Eufy's HomeBase guides. No report covers a C210
  paired to a HomeBase.
- With the client option `experimentalStandalone` an empty or self parent
  becomes its own local owner, as for the
  [standalone T8410C](#experimental-standalone-t8410c-0300). Its own station is
  not a HomeBase, so live takes the vendored S350-family branch without
  HomeBase control: `CMD_DOORBELL_SET_PAYLOAD` with `commandType=1000`,
  `accountId`, `camera_type=0`, `entrytype=0`, `msg_id=86`, public `encryptkey`
  and codec 0/1 on the camera's channel. Stop is the plain
  `CMD_STOP_REALTIME_MEDIA`. The type 10009 station table declares the latest
  record query and image download used for snapshots. Recordings report
  `standalone_recordings_unverified`, pushes are counted but refused, and guard
  mode stays off, as for the other standalone Indoor cameras.
- Without the option a standalone T8419 keeps `standalone_transport_unverified`.
- Pan and tilt, presets, talkback and settings stay outside this change, although
  the vendored device table declares them.

At the change it was unknown whether firmware 4.0.9.4 accepts the LAN-derived
key, answers the gateway information request and accepts this start, because no
T8419 had used either route through this client. The reporter later reported
the camera working without saying which features or route, see the
[model matrix](MODEL_MATRIX.md#reported-t8419-result-2026-11-29). A serial that
does not start with one of the vendored prefixes, such as `T8410`, takes the
codec from the video data instead of the packet header, as HomeBase sessions do.

The [Indoor tests](../test/indoor.test.mjs), the
[media profile](../test/fixtures/indoor-media.mjs), the
[standalone tests](../test/standalone-experimental.test.mjs) and a focused
[profile test](../test/device-profiles.test.mjs) cover the exact pair, rejected
variants such as `T8419N`, `T8W11P`, `t8419` and types 10008, 10010 and 10011,
the H3 and standalone relationships with and without the opt-in, the H3 and
standalone H.264 and H.265 start envelopes with a real vendor station, stop,
recordings, the refused pushes and the detection events. No physical C210 was
used for the change.

[C210-QSG]: https://service.eufy.com/article-description/T8419-Indoor-Cam-C210-EU-QSG

## Experimental standalone T8400, 0.31.8

[ha-eufy-cam#352](https://github.com/keesmod/ha-eufy-cam/issues/352) asks for
the Indoor Cam 2K `T8400` without a HomeBase. The issue names the model and says
the camera is standalone, but gives no inventory row, type, parent field or
firmware, so whether a standalone T8400 reports exactly `T8400`/30 is not
confirmed. Under a HomeBase 3
the exact pair `T8400`/30 was already admitted with the H3 media policy.

With the client option `experimentalStandalone`, 0.31.8 admits exactly
T8400/type 30 with an empty or self parent as its own local owner, as described
in [API.md](API.md#experimental-standalone-cameras). The profile flag is the
only runtime change, with no API, type or vendor change.

- Its own station is not a HomeBase, so live skips the HomeBase-controlled
  Indoor base/E30 branch that a T8400 under a HomeBase 3 takes in the
  [table below](#h3-media-profile). It takes the generic Indoor branch, the same
  envelope as a standalone T8410: `CMD_DOORBELL_SET_PAYLOAD` with
  `commandType=1000`, `account_id`, public `encryptkey` and codec 0/1 on the
  camera's channel. Stop is the plain `CMD_STOP_REALTIME_MEDIA`.
- The type 30 station table declares the latest record query and image download
  used for snapshots. Its device table declares live start and stop and
  download start and cancel.
- The P2P session's serial-prefix checks, which decide whether the codec and key
  frames are read from the packet header or from the video data, read the
  camera's own serial on this route. The vendored list includes `T8400`.
- Recordings report `standalone_recordings_unverified`, pushes are counted but
  refused with `events_not_enabled`, and guard mode stays off, as for the other
  standalone Indoor cameras.
- Without the option a standalone T8400 keeps `standalone_transport_unverified`.
  Under a HomeBase it keeps its H3 relationship, media and live branch, also
  with the option.

At the change it was unknown whether a standalone T8400 accepts the LAN-derived
key, answers the gateway information request and accepts this start. On
2026-12-04 the reporter of ha-eufy-cam#352 reported the camera working. The
option was on, because the reporter's standalone T8410 works too. The
[model matrix](MODEL_MATRIX.md#reported-standalone-t8400-result-2026-12-04)
records that as snapshot and live view working.
That implies that its firmware does all three. Which firmware it runs was not
given. The [standalone tests](../test/standalone-experimental.test.mjs) run
the standalone Indoor cases for the T8400 with synthetic rows, a stubbed station
and a real vendor Station and `IndoorCamera` without a socket. A focused
[profile test](../test/device-profiles.test.mjs) covers the exact pair and
rejected variants such as `T8400-C`, `T8400X`, `t8400`, `T8401`/30 and types 31
and 34. No physical T8400 was used for the change.

## Indoor Cam C220 T8W11C, 0.31.11

[ha-eufy-cam#403](https://github.com/keesmod/ha-eufy-cam/issues/403) asks for
two Indoor Cam C220 `T8W11C` on a HomeBase 3 `T8030`. The same reporter
recorded them in
[ha-eufy-cam#380](https://github.com/keesmod/ha-eufy-cam/issues/380) on camera
firmware 2.2.1.7, next to a HomeBase 3 on firmware 3.8.8.0. Neither issue has
a discovery row, so the numeric type of these cameras is not known. Public
reports from other clients name two types for the model, as recorded in the
[model matrix](MODEL_MATRIX.md#indoor-cam-c220-t8w11c-03111): type 10010 on
firmware 2.2.1.3 under a HomeBase 3 and on firmware 2.1.0.7, and type 10008 on
firmware 4.0.9.4 without a HomeBase. The pinned catalogue labels both,
`INDOOR_PT_CAMERA_C220 = 10008` and `INDOOR_PT_CAMERA_C220_V2 = 10010`. Both
types are in `isCamera`, `isIndoorCamera`, `isPanAndTiltCamera` and
`isIndoorPanAndTiltCameraS350`, and type 10010 shares the property map and the
device and station command tables of type 10008. No vendor source changes.

0.31.11 admits exactly `T8W11C`/10010 and `T8W11C`/10008 in the indoor family
with `h3-or-standalone` topology, the additional-H3 media policy and the
`experimentalStandalone` flag. Type 10010 is the profile type and 10008 a
reported type with the same policy. Any other type, and every other spelling
such as `T8W11P`, `T8W11`, `t8w11c` or `T8W11C-Z`, stays `unsupported_device`.
The camera behaves like the [T8419](#indoor-cam-c210-t8419-0316):

- The `IndoorCamera` adapter reads the motion, person, pet, sound and crying
  properties of the S350-shaped property map. Under a HomeBase 3 the
  owner-aware H3 metadata adds vehicle and the other H3 detection properties.
  Battery and availability stay null, as for the other mains models. A public
  report describes the camera as mains powered.
- Under a HomeBase 3 the camera takes the HomeBase-controlled type 31/S350 live
  branch in the [table below](#h3-media-profile), because the vendored S350
  predicate includes both types. Stored snapshots and recordings use the same
  HomeBase database requests as the other H3 cameras.
- With the client option `experimentalStandalone` an empty or self parent
  becomes its own local owner. Live then takes the S350-family branch without
  HomeBase control, the same envelope as a standalone T8419. Recordings report
  `standalone_recordings_unverified`, pushes are counted but refused, and guard
  mode stays off.
- Without the option a standalone T8W11C keeps `standalone_transport_unverified`.
- Pan and tilt, presets, talkback, settings and the
  [camera switch](API.md#camera-switch-03111) stay outside this change.
  Talkback under a HomeBase 3 follows in 0.31.13, see
  [C220 talkback](#indoor-cam-c220-talkback-03113). The
  vendored camera switch would send the wrapped privacy command for this type,
  and no hardware result exists for it.

At the change no T8W11C had used either route through this client. Whether the
reporter's cameras report type 10010 or 10008 is unknown. Their firmware 2.2.1.7
is close to the type 10010 reports, 2.2.1.3 and 2.1.0.7, and far from the type
10008 report, 4.0.9.4, which suggests type 10010. The [Indoor tests](../test/indoor.test.mjs), the
[media profile](../test/fixtures/indoor-media.mjs), the
[standalone tests](../test/standalone-experimental.test.mjs) and a focused
[profile test](../test/device-profiles.test.mjs) cover both pairs, rejected
variants and types, the H3 and standalone relationships with and without the
opt-in, the H3 and standalone H.264 and H.265 start envelopes with a real vendor
station, stop, the refused pushes and the detection events. No physical C220
was used for the change.

On 2026-12-06 the reporter's two cameras appeared under the HomeBase 3 as type
10010, with a snapshot, live video with audio and the recordings list working.
Recording playback failed after the first recording, as recorded in the
[model matrix](MODEL_MATRIX.md#reported-indoor-cam-c220-on-a-homebase-3-2026-12-06).
With 0.31.12-beta.1 the C220 recordings still failed after 40 s, while the
other cameras' recordings kept playing after such a failure, see the
[model matrix](MODEL_MATRIX.md#reported-c220-playback-with-client-03112-beta1-2026-12-06).
0.31.12-beta.2 reports what the HomeBase answered to the download command, see
the [recording operation observation](API.md#recording-operation-observation-0301).
With it the HomeBase accepted a C220 download and announced its file, but no
media started, see the
[model matrix](MODEL_MATRIX.md#reported-c220-transfer-with-client-03112-beta2-2026-12-06).
0.31.12-beta.3 counts what reaches the session during the transfer. With it,
the session received 849 video frames and no audio, and still the transfer did
not start, see the
[model matrix](MODEL_MATRIX.md#reported-c220-transfer-counts-with-client-03112-beta3-2026-12-06).
0.31.12-beta.4 starts a transfer without audio that finishes within the audio
wait and follows a transfer to an announced channel. Whether that makes C220
playback work is not yet confirmed on hardware.

## Indoor Cam C220 talkback, 0.31.13

Since 0.31.13 the T8W11C, type 10010 or 10008, under an admitted HomeBase 3 has
talkback during its own live view, for [ha-eufy-cam#431](https://github.com/keesmod/ha-eufy-cam/issues/431). Type 10010
takes the vendored command list of type 10008, which registers
`DeviceStartTalkback` and `DeviceStopTalkback`. Under a HomeBase 3,
`Station.startTalkback` and `stopTalkback` select `CMD_START_TALKBACK` and
`CMD_STOP_TALKBACK` with the value 0 through `isIndoorPanAndTiltCameraS350`,
see [talkback](API.md#talkback-03113). The standalone route has no talkback.
This is a software path only. No hardware has shown that the camera plays the
audio.

## T8400 and T8410 camera switch and steps under a HomeBase 3, 0.31.15

On 2026-12-13 the reporter of
[ha-eufy-cam#488](https://github.com/keesmod/ha-eufy-cam/issues/488) said they
had moved a standalone `T8400` and `T8410` to a HomeBase 3. Their
camera switch and the `T8410` pan and tilt steps were offered only on the
experimental standalone route, so both became unavailable. Since 0.31.15 the
exact `T8400`/30 and `T8410`/31 also have the
[camera switch](API.md#camera-switch-03111), and the `T8410`/31 the
[pan and tilt steps](API.md#pan-and-tilt-steps-03113), under an admitted
HomeBase 3. The standalone route is unchanged.

- The vendored `Station.panAndTilt` takes the same default branch as on the
  standalone route: `CMD_DOORBELL_SET_PAYLOAD` with the nested
  `CMD_INDOOR_ROTATE` and no `zoom`, here to the HomeBase on the camera's
  channel.
- The vendored `Station.enableDevice` sends an Indoor camera under a HomeBase on
  firmware 2.3.1.0 or later the wrapped privacy command
  `CMD_INDOOR_ENABLE_PRIVACY_MODE_S350` in `CMD_SET_PAYLOAD`, with 0 for on and 1
  for off. The client waits for that command's own result and reads the state
  from parameter 6250, where a vendored comment says a HomeBase 3 keeps it for a
  camera switched only with the wrapped command. The vendored property of these
  cameras reads 1035 instead, which the same comment says goes stale then. No
  hardware has shown either parameter for these cameras to this client.
- Below firmware 2.3.1.0 the vendored send would use `CMD_DEVS_SWITCH` with the
  standalone values, 1 for on, which a HomeBase 3 reads as off. The client
  therefore refuses the switch there with `operation_outside_hardware_scope`.
  Public reports gave two standalone T8410 firmware 2.3.2.4 and 2.3.1.6. No
  T8400 firmware has been reported.

At the change no T8400 or T8410 under a HomeBase 3 had used either command
through this client, and the reporter's firmware was not known. The
[enable tests](../test/enable.test.mjs) and
[pan and tilt tests](../test/pan-tilt.test.mjs) cover the admission, the
firmware boundary, the vendored envelopes and the nested results through a real
vendor session without a socket.

## Pan and tilt steps, 0.31.18

The T8410C, T8419 and both T8W11C types join the T8410 on the experimental
standalone route and under an admitted HomeBase 3. The T8411, T8414, T8416,
T8417 and Wired Cam C31 T817L gain steps under an admitted HomeBase 3 only.
See [pan and tilt steps](API.md#pan-and-tilt-steps-03113) for the payloads and
the [model matrix](MODEL_MATRIX.md#pan-and-tilt-coverage-03118) for evidence.
All additions are experimental and await hardware confirmation.

## Remaining obligations

[#143](https://github.com/keesmod/eufy-mega-client/issues/143) tracks other HomeBase
owners, including the HomeBase Mini for the C31, and [#142](https://github.com/keesmod/eufy-mega-client/issues/142) standalone
transport. [#57](https://github.com/keesmod/eufy-mega-client/issues/57) held
hardware confirmation and unresolved model observations until it was closed as
not planned on 2026-09-16. The [model matrix](MODEL_MATRIX.md) records hardware
evidence status per tuple. Keep evidence per model, firmware, topology and
feature. Continuous movement and settings are outside this slice. No physical
movement, live test, consumer upgrade or publication is performed.
Voluntary reports use the [community process](COMMUNITY_VALIDATION.md)
and missing hardware reports alone do not block ordinary upgrades.

## H3 media profile

The added media admission requires one of the exact pairs above, or since 0.31.18 a
[variant](DISCOVERY.md#model-variants-03118) of their types, an actual
matching T8030/type 18 inventory parent with a T8030 serial prefix, LAN-derived
credentials and numeric four-part owner firmware at or above 2.0.9.7. This is
the conservative additional-H3 profile already used by the client, not a newly
observed Indoor firmware minimum. Camera firmware 1.2.3 and owner 3.8.6.0 in
the other fixtures are synthetic. The T8410C fixture uses camera firmware 3.3.4.4
and owner firmware 3.8.7.4 from the ha-eufy-cam#149 type 31 rows, whose model is
unconfirmed. The T8404 fixture uses camera firmware 1.0.5.4 and owner firmware
3.8.8.0 from ha-eufy-cam#283. The T8419 fixture uses camera firmware 4.0.9.4
from ha-eufy-cam#319 and owner firmware 3.8.9.4 from the T8030 on the same
account, which is not that camera's parent. Both T8W11C fixtures, types 10010
and 10008, use camera firmware 2.2.1.7 and owner firmware 3.8.8.0 from
ha-eufy-cam#380. Admission is also checked at 2.0.9.7. Unknown, malformed
or earlier owner firmware returns `camera_media_unverified` before media starts.

The existing attributed `vendor/src/http/station.ts` at commit
`34863d81eb3bc50dbc095ff537fe156640f7042e` supplies all commands. No vendor source
or protocol was changed for the nine original models. The C31 joins the second
branch through the 0.28.0 addition described above. T8410C has type 31 and
selects the second branch like T8410, without a vendor change. T8419 has type
10009, which the vendored S350 predicate includes, so it selects the second
branch like T8416, without a vendor change. T8W11C has type 10010 or 10008,
which the same predicate includes, so it selects that branch too. The E10 has no
Indoor live predicate and takes the generic HomeBase 3 branch.

| Models                                     | Existing live branch                | Full envelope distinction                                                                                                                                                  |
| ------------------------------------------ | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T8400, T8417                               | HomeBase-controlled Indoor base/E30 | `CMD_DOORBELL_SET_PAYLOAD`, `commandType=1000`, `accountId`, `camera_type=0`, `entrytype=0`, public `encryptkey`, codec 0/1                                                |
| T8410, T8410C, T8416, T8419, T8W11C, T817L | HomeBase-controlled type 31/S350    | `CMD_SET_PAYLOAD`, `CMD_START_REALTIME_MEDIA`, actual `mChannel`, `mValue3`, `ClientOS`, both account fields, `camera_type=0`, `entrytype=0`, public `key`, codec 1/2      |
| T8401, T8411, T8441, T8442, T8414          | Existing generic Indoor branch      | `CMD_DOORBELL_SET_PAYLOAD`, `commandType=1000`, `account_id`, public `encryptkey`, codec 0/1                                                                               |
| T8404                                      | Generic HomeBase 3 branch           | `CMD_SET_PAYLOAD`, `CMD_START_REALTIME_MEDIA`, `mValue3`, `ClientOS`, `account_id`, public `key`, codec 1/2, without `mChannel`, `camera_type`, `entrytype` or `accountId` |

The vendor predicate `isIndoorCamC24` in the second branch means protocol type
31, T8410 and T8410C in this matrix. It does not mean marketing-name C24, T8441/type45.
Fixtures assert the exact complete envelopes for H.264 and H.265 per model, using
real Station methods and the real camera class. Each uses the actual channel.
Only the first two source branches explicitly test HomeBase control. The third
branch is generic Indoor behavior exercised with an H3 owner in software. Its
physical route remains unverified along with the other added profiles. The
fourth is the generic branch the eufyCams use under an owner on firmware 2.0.9.7
or later. For the E10 it is unverified on hardware.

Stored snapshots reuse `databaseQueryLatestInfo` and `downloadImage`, including
`CMD_DATABASE_IMAGE`. They return stored covers, not newly captured images.
Recording metadata reuses `databaseCountByDate` and `databaseQueryByDate`.
`startDownload` uses the existing H3 `CMD_SET_PAYLOAD` / `CMD_DOWNLOAD_VIDEO`
branch with path and public download key. The historical vendor H3 TODO is
retained. It is not a measured failure or proof of physical Indoor recordings.
No cloud cipher fallback or key guessing is introduced.

`stopLivestream` uses `CMD_STOP_REALTIME_MEDIA` with matching device ACK and
local stop. `cancelDownload` uses `CMD_DOWNLOAD_CANCEL`. EOF alone cannot release
recording ownership or establish complete delivery. Existing eight-second live
and five-second recording cleanup bounds, byte/duration limits and no replay
remain unchanged.

The [Indoor media profiles](../test/fixtures/indoor-media.mjs) extend shared
[H3 media](../test/eufycam-media.test.mjs), [capability](../test/capabilities.test.mjs)
and [lifecycle](../test/family-lifecycle.test.mjs) tests. Coverage includes stored
JPEG bytes, separate video/audio bytes, recording metadata/thumbnails/completion,
wrong channels, missing/rejected/late ACKs, repeated events and failed-owner
isolation. Model/type/owner/firmware rejection occurs before media commands.
Synthetic streams do not prove decodable video or audible sound on hardware.

The T8400 snapshot regression fails with `camera_media_unverified` before the
admission change. All nine real command paths and the expanded shared tests pass
after it. #23 software evidence was recorded before #24 admission. The batch
acceptance and final package evidence were tracked in #63, which closed on
2026-09-11. #57 held the separate hardware obligation until it was closed as
not planned on 2026-09-16. Version 0.12.0 needs no session-store migration.
Retain the preceding package, lockfile and private store for rollback.
