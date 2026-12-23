# Floodlight cameras

Version 0.12.0 adds experimental software coverage for exact **T8425/type 47
(E340)** and **T8426/type 87 (E30)**. This does not confirm operation on physical
cameras. [#29](https://github.com/keesmod/eufy-mega-client/issues/29) added discovery,
state and events. [#30](https://github.com/keesmod/eufy-mega-client/issues/30) added
media on the selected connection profile.

## Model and connection boundary

The [official HomeBase 3 table](https://service.eufy.com/article-description/S380-HomeBase-HomeBase-3-Compatibility),
checked 2026-09-11, distinguishes storage compatibility from AI, modes and
automation. Product compatibility alone is not evidence of a Mega command route.

| Model/type                  | Scope in this client                                                                                                                                                                                                                                                                         |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T8425/47, T8426/87          | Exact classification and existing commands through an actual T8030/type 18 parent. Empty or self parent remains a standalone descriptor with `standalone_transport_unverified`. Other owners return `unsupported_station`.                                                                   |
| T8420/3 and T8420X variant  | `unsupported_device`. The original model excludes H3. The X variant identifies a serial variant, not an interchangeable command profile. Its listed H3 compatibility is storage only.                                                                                                        |
| T8424/39                    | Standalone descriptor with `standalone_transport_unverified` and no media since 0.26.0, from the report on ha-eufy-cam#129. An H3 parent returns `unsupported_station`, because HomeBase 3 only stores its video. With `experimentalStandalone` its own local owner since 0.30.2, see below. |
| T8422/37                    | `unsupported_device`. Storage compatibility does not establish H3 command ownership.                                                                                                                                                                                                         |
| T8423/38                    | `unsupported_device`. H3 storage is listed, AI/modes remain under evaluation. Its existing live envelope alone does not establish the selected owner profile.                                                                                                                                |
| Unknown or mismatched pairs | `unsupported_device`, without disabling other cameras. Since 0.31.18 an unlisted code with type 47 or 87 is a [variant](DISCOVERY.md#model-variants-03118) under a HomeBase 3.                                                                                                               |

The original T8420 and X variant are not merged or inferred from their common
type. No new model alias or guessed serial discriminator is introduced.
The matrix records hardware evidence status per tuple and the remaining
Floodlight model and command-owner work.
[#143](https://github.com/keesmod/eufy-mega-client/issues/143) tracks other
HomeBases and [#142](https://github.com/keesmod/eufy-mega-client/issues/142)
standalone transport.

## Experimental standalone T8424, 0.30.2

With the client option `experimentalStandalone`, a standalone `T8424`/39 with an
empty or self parent becomes its own local owner, like the T84A1, T8410 and
T8410C. Snapshot and live are experimental, recordings report
`standalone_recordings_unverified` and standalone events are not admitted. A
HomeBase 3 that only stores its video does not change that, and an H3 parent
still returns `unsupported_station`.

The reported camera on firmware 2.1.1.5 answers the key request with a
successful result and no key. The client then goes on without command
encryption, so its commands cross the LAN readable, see the
[key setup observation](API.md#station-key-setup-observation-0302). With client
0.30.2 and no local profile entry, its reporter on
[#142](https://github.com/keesmod/eufy-mega-client/issues/142) had a snapshot
and live view with audio, as recorded in the
[model matrix](MODEL_MATRIX.md#reported-standalone-t8424-attempt-2026-10-24).
That is a reported result, not independently reproduced. Other firmware is
unknown.

## Discovery, state and events

The existing attributed `FloodlightCamera` class has its own decoder for native
motion/person pushes (3101/3102). Selecting it preserves those events that generic
`Camera` alone would not decode. It does not introduce a second connection or a
new protocol implementation. Source: `vendor/src/http/device.ts` and
`vendor/src/http/station.ts` at commit
`34863d81eb3bc50dbc095ff537fe156640f7042e`, with provenance in `NOTICE.md`.

The actual parent and channel remain authoritative. Public identifiers and
observed firmware are preserved. The pinned property tables have no battery or
device-availability property for these two models. Those values remain `null`,
even if unrelated synthetic parameters contain plausible numbers. A HomeBase
connection is not proof that a child is online.

Motion/person events use the existing supported-property checks. Ring events
are unavailable. Local callbacks, native pushes and H3 companion notifications
share the existing correlation and replay suppression. Wrong-owner events and
inactive property resets cannot create detections.

The independently authored [Floodlight tests](../test/floodlight.test.mjs) use
synthetic inventory and events with the real adapter. They check exact adapter
selection, preserved ownership, unknown state, standalone blocking, family
isolation and event correlation. Synthetic events do not prove physical delivery.
Since 0.31.9 only the T8425 under an
admitted HomeBase 3 can switch its light on and off, see
[T8425 light switch](#t8425-light-switch-0319). Since 0.31.13 it also has
talkback there, see [T8425 talkback](#t8425-talkback-03113), and pan and tilt
steps, see [T8425 pan and tilt steps](#t8425-pan-and-tilt-steps-03113). Since
0.31.14 it also moves to a saved preset there, see
[T8425 preset moves](#t8425-preset-moves-03114). Since 0.31.18 the exact
T8426 under an admitted HomeBase 3 also offers experimental
[pan and tilt steps](API.md#pan-and-tilt-steps-03113).

No physical test, consumer upgrade or publication is performed. The
[community process](COMMUNITY_VALIDATION.md) records voluntary results per model,
firmware, topology and feature. Missing hardware feedback alone does not block
ordinary upgrades. There is no session-store migration. Keep the preceding
package, lockfile and private store for rollback.

## T8425 preset moves, 0.31.14

Since 0.31.14 the exact T8425/type 47 under an admitted HomeBase 3 moves to one
of the four presets saved in the Eufy app, for
[ha-eufy-cam#431](https://github.com/keesmod/ha-eufy-cam/issues/431). The
vendored type 47 command list registers `DevicePresetPosition`. Through
`isFloodLightT8425`, `Station.presetPosition` sends the T8425 the same
`CMD_DOORBELL_SET_PAYLOAD` envelope with the nested 6035 command as the SoloCam
S340 T8170, see [preset moves](API.md#preset-moves-0303). On 2026-12-11 a
user reported the preset capability available for two T8425 and a preset move
with index 0 through another integration moving a T8425, see the
[model matrix](MODEL_MATRIX.md#reported-t8425-preset-buttons-2026-12-11). No
move through this client has been reported yet. The standalone route
and other floodlight models have no preset move.

## T8425 pan and tilt steps, 0.31.13

Since 0.31.13 the exact T8425/type 47 under an admitted HomeBase 3 turns one
step left, right, up or down, for
[ha-eufy-cam#430](https://github.com/keesmod/ha-eufy-cam/issues/430). The
vendored type 47 command list registers `DevicePanAndTilt`. Through
`isFloodLightT8425`, `Station.panAndTilt` sends the T8425 the same payload as
the SoloCam S340 T8170, see
[pan and tilt steps](API.md#pan-and-tilt-steps-03113). At 0.31.13-beta.5 this
was a software path only. On 2026-12-08 a user reported steps working on a
T8425, with firmware not given, see the
[model matrix](MODEL_MATRIX.md#reported-t8425-and-standalone-t8410-steps-2026-12-08).
From 0.31.18 the T8426/type 87 also has steps under an admitted HomeBase 3.
It uses the default step payload without `zoom`. Neither model offers
standalone steps.

## T8425 talkback, 0.31.13

Since 0.31.13 the exact T8425/type 47 under an admitted HomeBase 3 has talkback
during its own live view, for [ha-eufy-cam#431](https://github.com/keesmod/ha-eufy-cam/issues/431). The vendored type 47 command list registers
`DeviceStartTalkback` and `DeviceStopTalkback`. Through `isFloodLightT8425`,
`Station.startTalkback` and `stopTalkback` send `CMD_START_TALKBACK` and
`CMD_STOP_TALKBACK` with the value 0, see [talkback](API.md#talkback-03113).
At 0.31.13 this was a software path only. On 2026-12-11 a user reported the
floodlight playing their voice, see the
[model matrix](MODEL_MATRIX.md#reported-t8425-and-t8w11c-talkback-2026-12-11).
Other floodlight models have no talkback.

## T8425 light switch, 0.31.9

[ha-eufy-cam#360](https://github.com/keesmod/ha-eufy-cam/issues/360) adds
`setLight` for the exact T8425/type 47 under an admitted HomeBase 3, with the
same owner admission as its media. It switches the light on or off and nothing
else. See [floodlight light](API.md#floodlight-light-0319) for the API, errors
and busy rules.

The client calls the unchanged vendored `Station.switchLight`. For a T8425 it
sends `CMD_DOORBELL_SET_PAYLOAD` (1700) with the nested command 1400
(`CMD_SET_FLOODLIGHT_MANUAL_SWITCH`) and `{"time":0,"type":2,"value":1}` or
`"value":0` on the camera's channel. That is the same 1700 wrapper as its live
start. The T8426 takes another vendored branch, an integer-string command 1400
with the account's admin user ID, which does not match its own 1700 live
envelope. It has no light switch, and neither do the other floodlight models,
the standalone route or a T8425 under another owner. Brightness,
motion-activated light, schedules and the light enable setting are not
provided.

A result is acceptance by the HomeBase, never proof of the light's state. P2P
light reports, the light message 1400 and a parameter 1400, are counted per
route and channel in
[`lightReportStatus`](API.md#light-report-observation-0319). Since 0.31.10
([ha-eufy-cam#388](https://github.com/keesmod/ha-eufy-cam/issues/388)) a
report on the T8425's own channel and an accepted command set its
`Device.light`, see [light state](API.md#light-state-03110). On 2026-12-05 a
user reported that the state follows a bridge restart, a change made in the
Eufy app and motion, with two T8425 cameras on one HomeBase 3, see the
[model matrix](MODEL_MATRIX.md#reported-t8425-light-state-2026-12-05). That
needs reports on the camera's own channel. Which route carries them is still
unknown.

At 0.31.9-beta.1 this was a software path only. On 2026-12-04 the reporter of
ha-eufy-cam#360 reported switching on and off working, with several T8425
cameras on one HomeBase 3 and firmware not given, see the
[model matrix](MODEL_MATRIX.md#reported-t8425-light-switch-2026-12-04). Which
code the HomeBase returns and whether the light stays on are still unknown. The
[light tests](../test/light.test.mjs) check the exact envelope through the
vendored camera and session, the nested result, admission, the busy rule and
that reports stay separate from acceptance.

## H3 media profile

#30 adds stored snapshots, live video/audio and recordings for the two exact
pairs. Admission requires the matching T8030/type 18 parent, a T8030 owner serial
prefix, LAN-derived credentials and numeric four-part owner firmware at or above
2.0.9.7. This is the existing conservative additional-H3 profile, not a newly
measured Floodlight minimum. Unknown, malformed or earlier owner firmware keeps
`camera_media_unverified`. The tests use synthetic camera firmware 1.2.3 and owner
3.8.6.0, with a separate check at the admission boundary 2.0.9.7.

Both models reuse `Station.startLivestream`, but the existing envelopes differ:

| Model    | Existing live payload                                                                                                           |
| -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| T8425/47 | `CMD_DOORBELL_SET_PAYLOAD`, command 1000, `accountId`, `camera_type=0`, `entrytype=0`, public `encryptkey` and `streamtype` 0/1 |
| T8426/87 | `CMD_DOORBELL_SET_PAYLOAD`, command 1000, `account_id`, public `encryptkey` and `streamtype` 0/1                                |

Tests assert the complete vendor payload for H.264 and H.265 and the actual
channel. No vendor source or transport implementation changes are needed.

Stored snapshots use the latest HomeBase cover query and `CMD_DATABASE_IMAGE`.
They do not request a fresh exposure. Recordings use the existing date/count
queries and H3 `CMD_DOWNLOAD_VIDEO` payload with path and public download key.
The historical upstream H3 download TODO remains in source. Synthetic tests
establish that the branch is reachable, not that these cameras produce playable
recordings on hardware.

Live stop requires matching `CMD_STOP_REALTIME_MEDIA` acknowledgement and local
stop. Recording cancellation requires `CMD_DOWNLOAD_CANCEL` acknowledgement.
Local EOF alone is not recording completion. Existing time/byte limits,
cancellation ownership, late-event cleanup and isolation between HomeBases stay
in place. No legacy-cloud fallback or uncertain command replay is added.

[Media fixtures](../test/fixtures/floodlight-media.mjs) extend the existing
[command/media suite](../test/eufycam-media.test.mjs),
[capability suite](../test/capabilities.test.mjs) and
[lifecycle suite](../test/family-lifecycle.test.mjs). Each model gets snapshot
bytes, separate audio/video bytes, full recording metadata, thumbnail/download,
completion/cancellation and exact command checks. Missing/rejected stop or cancel
acknowledgements cannot report success. A failed stream must leave a simultaneous
second HomeBase's audio working. Unsupported firmware/model/owner is rejected
before media commands. The two snapshot regressions fail with
`camera_media_unverified` before #30 admission and pass after it.

No physical stream, decoded video, audible track, device stop or recovery has
been confirmed for either model. Those feature-specific obligations and the other
Floodlight model barriers remain open in the matrix. They are not counted as
delivered by this bounded profile.
