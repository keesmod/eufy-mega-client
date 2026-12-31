# Attribution

MIT-licensed protocol code and research are reused from bropat/eufy-security-client
4.1.1-1, commit `d75e7996d4cbce3839a6075bed95b752ccc3ee43`.

- `vendor/src/` contains adapted device, station, P2P, image and FCM protocol
  modules from the same commit. Its HTTP module is an injected interface; the
  upstream HTTP client and orchestrator are excluded. Raw logging is disabled.
- `src/detections.ts` adapts the notification correlation logic from
  keesmod/ha-eufy-cam commit `2dd8639dc28ba34f6539c4f3999e07f55e295d40` (MIT), preserving its supported event types.
- `src/crypto.ts` derives from `src/http/megaCrypto.ts`.
- Mega request signing, login encryption, authentication payloads and discovery
  are based on `src/http/megaApi.ts`, `megaInterfaces.ts` and `http/utils.ts`.
- Original copyright: Copyright (c) 2021-2024 bropat.
- Mega protocol implementation and research: lenoxys, with upstream review and
  integration by martijnpoppen. See upstream PR #939 and its follow-up fixes.

Source: https://github.com/bropat/eufy-security-client/tree/d75e7996d4cbce3839a6075bed95b752ccc3ee43

The device settings adapter uses the vendored property definitions and
synchronous Station methods. Local changes stage commands, retain the Dual
doorbell's numeric LED mode and restrict RTSP data to the connected LAN peer.
Storage units and share roles use the MIT protocol notes from
alaraun/python-eufy-home-security at commit
`ebeaa0b7d5820a8ea22f2e3316275be6ea00957f`
([storage](https://github.com/alaraun/python-eufy-home-security/blob/ebeaa0b7d5820a8ea22f2e3316275be6ea00957f/docs/protocol/commands.md#storage-1307-verified)
and [roles](https://github.com/alaraun/python-eufy-home-security/blob/ebeaa0b7d5820a8ea22f2e3316275be6ea00957f/docs/protocol/cloud.md#L336-L348)).

The HomeBase 2 single-record delete adapts the vendored type 0 station
database method. Local changes preserve reply transactions and explicit data
status and prevent queuing or retransmitting this opt-in delete. See the
[evidence and limits](docs/MODEL_MATRIX.md#t8010-recording-deletion-2026-12-28).

The independent HomeBase 2 playback implementation used the public
[media](https://github.com/alaraun/python-eufy-home-security/blob/main/docs/protocol/media.md),
[session](https://github.com/alaraun/python-eufy-home-security/blob/main/docs/protocol/session-crypto.md)
and [cloud](https://github.com/alaraun/python-eufy-home-security/blob/main/docs/protocol/cloud.md)
protocol notes of alaraun/python-eufy-home-security (MIT) and an authorized
hardware interoperability test. No recordings or account keys are distributed.

HomeBase 2 switch diagnostics use the three parameter identifiers from the
MIT bropat source above (ParamType in http/types and CommandType in p2p/types).
A separate T8010 scan leaves the shared parameter parser unchanged.

The inherited Firebase client API key used by the FCM transport is documented
in [Firebase key provenance and security assessment](docs/FIREBASE_KEY.md).

The original MIT notice is preserved in LICENSE. New implementation copyright
2026 keesmod, also under the MIT license. This project is independent of Eufy,
Anker, and the community's separate Mega successor effort.

The adapted transport changes are maintained here: explicit LAN-derived command
credentials; no cloud DSK lookup in local mode; bounded UDP disposal; explicit
STOP recovery; repeated P2P parameter observations; a distinct device download
completion event; native Node AES; verified FCM TLS with bounded login/parsing;
push listener/timer cleanup across reconnect and shutdown; and cancellation of
old media timers before a P2P state reset; closing the actual UDP socket on
device END; renewing the UDP endpoint after confirmed STOP recovery; and
sharing concurrent transport-close operations; and a separate startup deadline
that preserves the shorter timeout for stalled media; and a three-second
audio-discovery window for delayed first AAC packets. A `livestream no data`
event reports a video stream that the library ends before it started. Version
0.28.0 adds the Wired Cam C31 as `DeviceType.WIRED_CAM_C31` (10031, T817L), with
detection states, four media commands, camera push normalization and the
existing HomeBase-controlled S350 live branch, as described in [INDOOR.md](docs/INDOOR.md#wired-cam-c31-0280). Version
0.29.0 decodes no cloud addresses for a P2P session whose row has no `app_conn`,
so a local session can start without them. Version 0.30.0 adds a lookup
observation to the P2P session: bounded counts of its local lookup rounds,
failed lookup sends, received datagrams and lookup replies by DID class, which
the client reads at most once per connection attempt. The session classifies each reply
when it arrives, against the station's own DID and a copy of the other inventory
DIDs that the client sets before the attempt, and stores no DID of a replying
device. Its counters last, also across a close, until the session starts its
next connection. The observation does not change the lookup. Version 0.30.1
makes the P2P session emit `database unhandled` for a CMD_DATABASE reply that
it drops, either because no handler takes its inner command or because parsing
it fails. The event carries the reply's inner command and result code when they
are integers and the reason, never payload text, and the Station forwards it.
The reply is still dropped. The session and Station also list the custom data of
sent commands of one name whose result is still pending, read-only.
The Station also gains `databaseQueryLocalNewest`, a client-written builder for
one read-only CMD_DATABASE_QUERY_LOCAL request for the newest 20 records of a
day on channel 0, next to the unchanged upstream `databaseQueryLocal`. Version
0.30.2 adds a key setup observation to the P2P session: bounded counts and
protocol numbers of what the session receives between its handshake and its
command key, without identifiers or payload, which the client reads at most once
per connection attempt. It also adds `setKeyWithoutAnswer` to the session and
the Station. When the owner enables it, a session whose key request gets a
successful command result holds its queued commands. Without a key answer within
5 seconds it asks the caller for credentials and, only for LAN-derived
credentials on local transport, goes on without a command key, reports the mode
`none` and sends its commands unencrypted. Otherwise it releases the commands
unchanged, or closes when the credentials fail. After it goes on without a key, a later key
answer on that connection is ignored. Version 0.30.3 records the timing of
each frame that the P2P session pushes to a live video stream and to the audio
stream of a live view or a download: the frame's byte offset in its stream, its
length, its camera timestamp and, for video, whether it is a key frame. Each
live video frame carries the timing of its own header. The client-written
`vendor/src/p2p/frame-timing.ts` holds these records per stream, keeps at most
the newest 256 until a listener attaches and ignores listener errors. The pushed
bytes are unchanged. Version 0.30.4 adds the Video Doorbell S4 as
`DeviceType.VIDEO_DOORBELL_S4` (97, T8215), with battery, availability and
detection states, four media commands and camera push normalization, as described
in [BATTERY_DOORBELLS.md](docs/BATTERY_DOORBELLS.md#reported-video-doorbell-s4-type-97-0304).
Version 0.31.0 makes the P2P session also emit `param report` for a
CMD_HUB_NOTIFY_UPDATE (1829) notification, with the notification's parameters
as channel, key and text value, at most 32. The client-written
`vendor/src/p2p/param-report.ts` parses them and drops malformed entries. The
Station forwards the event. The existing `hub notify update` event is
unchanged, as described in [ACCESSORIES.md](docs/ACCESSORIES.md#delivery).
Version 0.31.1 makes the Station also emit `camera info params` for a
CMD_CAMERA_INFO reply, with every channel's parameters in the same shape, at
most 2048, parsed by the same client-written file. The existing
`raw device property changed` events are unchanged. Version 0.31.2 adds the
Window Camera E10 as `DeviceType.WINDOW_CAMERA_E10` (314, T8404), with
detection states, four media commands and camera push normalization, as
described in [INDOOR.md](docs/INDOOR.md#window-camera-e10-0312). Version 0.31.3
adds the CMD_CAMERA_INFO reply's encoded entries (`db_bypass_str`) to
`camera info params`, decoded as the Station decodes them, after the plain ones
and within the same bound. Version 0.31.10 adds `databaseQueryHistory` to the
Station, a client-written builder for one read-only
CMD_DATABASE_QUERY_COMBINATION_WITH_AI (10011) history page of one day, and the
command name `StationDatabaseQueryHistory`, which no device type lists. The P2P
session emits `database query history` for a 10011 reply, with the rows of its
`history_record_info` table in the 10006 row shape and the reply's `start_id`
and `end_id`. Since 0.31.20 the client-written recording-links helper also matches
crop and tracking references for a recording using the observed HomeBase 3
response. The person, face and re-identification libraries remain unread. The Station forwards the event. The
source of the request and the reply layout is named below. Version 0.31.12
extends the P2P download transfer start wait to 40 seconds, starts a transfer
without audio when the owner finishes within the audio wait, follows an
announced channel move, and adds `beginTransferCounts` and `endTransferCounts`
for bounded download transfer diagnostics. Version 0.31.13 caps
`PushClient.persistentIds` to the newest 2048 entries and guards push payload
decoding when `appData` is absent. Version 0.31.18 registers `DevicePanAndTilt`
for the SoloCam E30 and Wired Cam C31 and selects the existing SoloCam step
payload for the C31 in `Station.panAndTilt`. See the
[model matrix](docs/MODEL_MATRIX.md#pan-and-tilt-coverage-03118) for sources.
Version 0.31.18 also adds an optional one-shot dispatch check for HomeBase 2
Guard Mode writes in the Station and P2P session. Command result and session
cleanup cancel outstanding retransmission timers.
Version 0.31.18 also preserves validation failures before the existing
`vendor/src/push/service.ts` decoder normalizes T8010 type 14 messages.
This local adaptation uses the vendored CusPushData fields and synthetic tests.
The same decoder locally treats a missing station as an empty owner before
station prefix checks. Synthetic MCS messages exercise the parser and socket handler.
Those changes must not be attributed to the original upstream release.

## Pan and tilt steps

The [HomeBase 3 command table in python-eufy-home-security](https://github.com/alaraun/python-eufy-home-security/blob/1ac6d282e862c9b26e6953e4a6b9278a05e6ed21/src/eufy_home_security/devices/_ptz_data.py)
groups the T817L and T8171 with the T8170 for directional steps. We use our
existing T8170 payload for both. The table is from commit
`1ac6d282e862c9b26e6953e4a6b9278a05e6ed21` of that MIT project, copyright
(c) 2026 Alar Aun. See the [MIT notice](docs/licenses/python-eufy-home-security-MIT.txt).
No code from that project was added.

We use this grouping to fill the missing C31 command registration only.
The projects differ on some models. Our type 31 adapter uses the T8410 payload
without `zoom` for both the T8410 and T8410C. The C210 and C220 adapters use
the S350 payload with `zoom`. The table above groups the T8410C with the
T8170 and the C210 and C220 with the T8410. We retain the existing command
selection by type because these groupings alone do not predict which fields
a camera requires. For instance, the table groups the T8425 with the T8410,
and a [T8425 owner](https://github.com/keesmod/ha-eufy-cam/issues/430#issuecomment-7524276096)
reported success with our T8170 payload. The added models still need hardware
confirmation. A step never tries a second payload after an uncertain result.

## HomeBase 2 history previews

Version 0.31.18 takes the camera and station for a local history record
from its own history row even when a picture with the same record number
arrives first. The adapted session rejects duplicate or unsafe history IDs
before they can collapse into a shorter page.

Version 0.31.18 accepts a start cursor in `databaseQueryLocalNewest` and records the history
row order before merging picture rows. The overlap checks are original client
work using the compact local date format of the vendored MIT Station builder.
Non-zero cursor behavior is not yet confirmed on hardware.

## HomeBase 3 history query

The field set of the 10011 history request that `databaseQueryHistory` in
`vendor/src/http/station.ts` sends, and the reply layout that the P2P session
reads, follow MIT-licensed alaraun/python-eufy-home-security, commit
`0fbbfcc16e95426b59ed2086a44c56840b89d884`: `docs/protocol/commands.md` and
`history_query_payload` in `src/eufy_home_security/p2p/messages.py`. The reply
holds one `table_name` and `payload` wrapper per table and the page bounds in
`start_id` and `end_id`. Copyright (c) 2026 Alar Aun. Its
[MIT notice](docs/licenses/python-eufy-home-security-MIT.txt) is distributed
with this package. No code of that project is included. A HomeBase 3 answered
this request on 2026-12-04, see
[MODEL_MATRIX.md](docs/MODEL_MATRIX.md#homebase-3-history-pages-2026-12-04).

Source: https://github.com/alaraun/python-eufy-home-security/tree/0fbbfcc16e95426b59ed2086a44c56840b89d884

## Home and Tuya adapter

`src/mowers/home.ts` and `src/mowers/protocol.ts` adapt Apache-2.0 protocol work
from 8none1/robovac, commit `2e3280609e469f37a7b7d312b587841213367a9c`.
Copyright 2022 Brendan McCluskey. The source credits original work by Andre Borie.
Modified 2026 by keesmod for bounded, private, independent module ownership.
The app profile also uses MIT-licensed 8none1/eufy-x8, commit
`98e0d6506f457a2e2119e09a12cb7824d945804b`. Copyright 2026 Will Cooke.

The complete [Apache-2.0 licence](docs/licenses/Apache-2.0.txt) and
[x8 MIT notice](docs/licenses/eufy-x8-MIT.txt) are distributed with this package.
The adapted files retain Apache-2.0 terms. Other existing files retain their
MIT terms. See [component provenance and validation limits](docs/MOWER_AUTH_PROVENANCE.md).

## Local mower transport

`src/mowers/local/` is a new MIT implementation of the publicly documented Tuya
LAN protocol 3.5, copyright 2026 keesmod. Its protocol facts were established from
Tuya's Apache-2.0 TuyaOpen device SDK and cross-checked with the MIT tinytuya and
tuyapi clients. No code from those projects is included. Pinned revisions, file
digests and the reproduction record are in
[Mower transport provenance](docs/MOWER_TRANSPORT_PROVENANCE.md).
