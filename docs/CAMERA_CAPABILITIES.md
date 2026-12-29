# Camera capability projection

`getCameraCapabilities(id)` returns `snapshot`, `live` and `recordings`, each with
`available`, `status` and `reason`. This additive API serves
[camera story #19](https://github.com/keesmod/ha-eufy-cam/issues/19).

The method initializes the private adapter as a state read does, then evaluates
its actual camera media and owner guards. It opens no device connection and
issues no media command. Unknown cameras, invalid relationships, standalone
transport, initialization failures, missing credentials and unverified firmware
profiles retain the same public error code as `reason`. It returns fresh objects.

Since 0.31.18, `homeBase2Detections?.available` admits [Mega motion and person
pushes](API.md#homebase-2-local-media) for the T8140-R (3.0.8.6) on a T8010
(3.4.2.6). This experimental capability indicates software admission only.
Event delivery and snapshot freshness are not yet confirmed on hardware.

Since 0.31.18, `recordingPreviews` identifies the bounded read-only route
for an admitted T8140-R on a T8010. It covers the [calendar, paged history
and JPEG thumbnails](API.md#recording-previews). Check this field separately
from `recordings`, which stays unavailable with `camera_media_unverified` on
that pair. The EU account owner can opt into [playback](API.md#homebase-2-playback).
Check `recordingPlayback?.available` and the selected row's `playbackId`. A
preview without that field is still a valid preview. Neither capability
authorizes deletion. [Single recording deletion](API.md#homebase-2-deletion)
requires a separate opt-in and a one-use `deletionId`. [Hardware evidence](MODEL_MATRIX.md#homebase-2-inventory)
covers one camera. On HomeBase 3, keep using `recordings` and its full-day
list. Missing optional capabilities mean unavailable.

Since 0.30.1 an [experimental standalone](API.md#experimental-standalone-cameras)
camera reports `recordings` as `{ available: false, status: 'unsupported',
reason: 'standalone_recordings_unverified' }` for
[ha-eufy-cam#175](https://github.com/keesmod/ha-eufy-cam/issues/175), because no
request has enough evidence to list and play recordings on that route. Its
thumbnail and download
fail with the same code before any connection. A download of a record with a
cipher ID fails with `recording_cipher_unavailable` first, because it would need
a cloud cipher. Its snapshot and live are unchanged, and cameras under a
HomeBase 3 keep their recordings capability. List and calendar stay owner-wide
metadata calls, as described below.

Since 0.30.3 the result also has an optional `presets` field for
[ha-eufy-cam#229](https://github.com/keesmod/ha-eufy-cam/issues/229). This
client always sets it. It is available only for the exact `T8170` and, since
0.31.14 for
[ha-eufy-cam#431](https://github.com/keesmod/ha-eufy-cam/issues/431), the exact `T8425`
under an admitted HomeBase 3, see [preset moves](API.md#preset-moves-0303). Every other
camera reports `{ available: false, status: 'unsupported', reason:
'operation_outside_hardware_scope' }`, or an earlier failure such as
`unknown_camera` as its reason. Older clients omit the field. Treat a missing
field as unavailable.

Since 0.31.13 the result also has an optional `panTilt` field for
[ha-eufy-cam#430](https://github.com/keesmod/ha-eufy-cam/issues/430). This
client always sets it. See [pan and tilt steps](API.md#pan-and-tilt-steps-03113)
for the exact models and types. Since 0.31.18 all sixteen listed models qualify
under an admitted HomeBase 3. The `T8410`, `T8410C`, `T8419` and `T8W11C` also
qualify on the experimental standalone route.
Every other camera reports `{ available: false, status: 'unsupported', reason:
'operation_outside_hardware_scope' }`, or an earlier failure such as
`unknown_camera` as its reason. Older clients omit the field. Treat a missing
field as unavailable.

Since 0.31.13 the result also has an optional `talkback` field for
[ha-eufy-cam#434](https://github.com/keesmod/ha-eufy-cam/issues/434). This
client always sets it. It is available only for the exact `T8170`, `T8160`,
`T8213`, `T8214`, `T8425` and `T8W11C` under an admitted HomeBase 3, see
[talkback](API.md#talkback-03113). The last four were added for
[ha-eufy-cam#431](https://github.com/keesmod/ha-eufy-cam/issues/431). An
available `talkback` also needs the camera's own running live stream at the
time of the start. Every other camera reports `{ available: false, status:
'unsupported', reason: 'operation_outside_hardware_scope' }`, or an earlier
failure such as `unknown_camera` as its reason. Older clients omit the field.
Treat a missing field as unavailable.

Since 0.31.9 the result also has an optional `light` field for
[ha-eufy-cam#360](https://github.com/keesmod/ha-eufy-cam/issues/360). This
client always sets it. It is available only for the exact `T8425` and, since
0.31.14, the exact `T8600` under an admitted HomeBase 3, see
[floodlight light](API.md#floodlight-light-0319). Every
other camera reports `{ available: false, status: 'unsupported', reason:
'operation_outside_hardware_scope' }`, or an earlier failure such as
`unknown_camera` as its reason. Older clients omit the field. Treat a missing
field as unavailable. An available `light` means the client can send the
command, not that the light's state is known. Since 0.31.10 that state is
`Device.light`, see [light state](API.md#light-state-03110).

Since 0.31.11 the result also has an optional `enable` field for
[ha-eufy-cam#396](https://github.com/keesmod/ha-eufy-cam/issues/396). This
client always sets it. It is available only for the exact `T8114-Z`, `T8160`,
`T8214` and `T8425` under an admitted HomeBase 3 and for the exact `T8400` and
`T8410` on the experimental standalone route or, since 0.31.15 and with camera
firmware 2.3.1.0 or later, under an admitted HomeBase 3, see
[camera switch](API.md#camera-switch-03111). Since 0.31.19, a paired `T8213`
on HomeBase 3 can also offer it with a switch reading from this encrypted
session, one unambiguous channel and configuration rights. Every other camera reports
`{ available: false, status: 'unsupported', reason:
'operation_outside_hardware_scope' }`, or an earlier failure such as
`unknown_camera` as its reason. Older clients omit the field. Treat a missing
field as unavailable. An available `enable` means the client can send the
command. The camera's state is `Device.enabled`, see
[camera state](API.md#camera-state-03111).

An available operation has status `experimental` and reason null. This describes
software admission, not reachability, idle ownership, fresh imagery or physical
support. Runtime operations still enforce authentication, concurrency, connection,
command and stop/cancel checks. Recordings here means the complete camera media
workflow. Owner-wide metadata may include cameras whose downloads are unavailable.

Consumers must tolerate unknown optional fields. They should display unsupported
operations with a reason and prevent starting them. Missing metadata from older
clients is unknown and must not become a hardware-support claim. Camera identities
and the existing discovery/state methods are unchanged. Standalone devices retain
kind camera and do not become HomeBase alarm entities.

The synthetic capability tests cover all current eufyCam and battery doorbell media
profiles, owner failure, firmware rejection, result isolation and public standalone
rejection. Existing media tests retain command and lifecycle evidence. At 0.10.0, model-specific acceptance was in client
#55/#58, SoloCam #56 and camera #10, with migration and legacy retirement in
camera #20/#24.

Version 0.10.0 was published on 2026-09-11 and needs no session migration. Retain
the previous package and private session store for rollback. Consumer package
validation must be completed separately before changing a pinned consumer
dependency.
