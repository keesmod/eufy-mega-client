# Discovery identities and connection owners

[Story #17](https://github.com/keesmod/eufy-mega-client/issues/17) adds
`discoverDevices()` in 0.5.0. It returns `devices`, `relationships` and `issues`.
`listDevices()` retains its `Device[]` contract and returns the same discovered
identities. Existing camera IDs, station IDs and device kinds remain unchanged.
The modular `security` client exposes both methods.

## Result contract

Each recognized device has a relationship with one of these kinds:

- `station` names the actual connection owner by `ownerId`. The HomeBase itself
  has its own ID as owner. Only the existing H3 LAN profile can open transport,
  apart from the opt-in standalone route below.
- `standalone` names the camera itself as owner. For an exact T8134/type 63
  inventory with an empty or self parent, the client retains a private standalone
  owner record. The public device remains a camera with its own `stationId`.
  No HomeBase entity, alarm state, SDK station or command session is fabricated.
  Operations fail with `standalone_transport_unverified`. Since 0.29.0 the
  relationship also carries `descriptor`, presence booleans for the row's P2P
  device ID, license, administrator user and private LAN address. With the
  client option `experimentalStandalone`, a profile that allows it, T84A1, since
  0.29.1 T8410, since 0.30.0 T8410C, since 0.30.2 T8424, since 0.31.6 T8419,
  since 0.31.8 T8400 and since 0.31.11 T8W11C, instead returns
  `transport: 'experimental'`
  without an issue. Its
  camera then gets its own SDK station and can open its own local session for
  media, never for alarm state. See
  [experimental standalone cameras](API.md#experimental-standalone-cameras).
- `unsupported` records `unsupported_station` or `invalid_device_relationship`.
  The recognized identity remains visible, but cannot inherit another route.

`issues` contains the zero-based inventory row `index`, a validated `deviceId`
when available, and a fixed `code`. Unknown model/type pairs, apart from
[model variants](#model-variants-03118), produce `unsupported_device` and no public Device. Malformed identities or relationships
produce explicit errors without removing unrelated usable devices. Duplicate IDs
are rejected for every affected security row, including a collision with an
unknown model or another category. A duplicated or malformed parent cannot own
another device. Cycles, camera-as-parent chains and dangling parents are rejected.

Since 0.31.0 `accessories` lists admitted HomeBase accessories: the Entry
Sensor T8900 and the Keypad T8960 under an admitted HomeBase 3, and the doorbell
chime T8026 as its own parent. They have no relationship and no Device, never
own a connection and keep the existing issue codes when rejected. See
[HomeBase accessories](ACCESSORIES.md).

Non-security categories are outside this inventory. Invalid envelopes still
throw `invalid_inventory`. A response with at least 100 rows throws
`inventory_completeness_unconfirmed`, so a server cap never looks complete.
These whole-response errors leave the last accepted inventory intact.

Consumers that need admission reasons should use `discoverDevices()`. A listed
identity alone does not establish operational support. Returned results are
copies containing no raw wire data, credentials or protocol objects. The exact
model/type registry preserves T8030/18, T8160/19, T8213/91, T8142/15 and T8134/63.
It does not infer new types from catalogue labels.

## Model variants, 0.31.18

Until 0.31.17 only listed model/type pairs were admitted, so every new regional
suffix such as `T8142-R` needed its own release, although it uses the type and
protocol of a listed model. On 2026-12-22 the owner decided to admit such
variants. A camera whose model code is not in
[the profile table](DEVICE_PROFILES.md) is admitted when all of these hold:

- Its device type is a listed HomeBase 3 camera type. The type selects the
  protocol adapter and every media command. The model code selects nothing there.
- Its parent is a T8030 HomeBase 3 in the same inventory, with the owner
  firmware that H3 media needs.
- Its model code has the catalogue shape: `T`, four uppercase letters or digits,
  then optionally one to three more, or a hyphen and one or two more. It is not
  the code of a listed accessory.

A listed model code keeps its exact types. With any other type it stays
`unsupported_device`.

A variant gets snapshots, live view, recordings and events like the listed model
of its type, and `Device.variant` is `true`. It gets no presets, pan and tilt,
talkback, light or camera switch, which stay with exact pairs. Locks and parcel
boxes with a camera, standalone cameras, older HomeBases, NVRs and unknown types
stay refused with the received model and type in the issue.

This is recognition with [software evidence](../test/variants.test.mjs). No
variant is confirmed on hardware by it. A reported variant can still get its own
row, which removes the mark and allows command features. Sections elsewhere that
say a suffix or alias stays `unsupported_device` describe the release they name.

## Custom guard mode names, 0.31.18

A HomeBase row can carry `guardModeNames`, for example `{ 3: 'Night' }`, the
names a user gave the custom guard modes 3, 4 and 5 in the Eufy app
([ha-eufy-cam#538](https://github.com/keesmod/ha-eufy-cam/issues/538)).
`discoverDevices`, `listDevices` and `getDeviceState` return it. The commands
keep using the mode number.

The names come from parameter 1256 of the HomeBase in the cloud inventory, base64
JSON with a list `modes` of rows with `mode` and `title`. This was read on
2026-12-23 on the maintainer's `T8030` with firmware 3.8.9.4. Its list had rows for
Home and Away with an empty title, one named custom mode 3 and no row for modes 4
and 5. The device information that the HomeBase sent over P2P had no parameter 1256. Other HomeBase models are not checked.

- A name follows a change in the Eufy app only with a new discovery.
- Only modes 3, 4 and 5 get a name. White space and control characters become one
  space, and a name is cut at 64 characters. Names are not checked for duplicates
  or for names of other modes.
- A missing, malformed or oversized list gives no `guardModeNames` and no issue.
- Names are private text. Keep them out of logs and shared diagnostics.

On HomeBase 2, discovery returns `guardModeControl` for the station. A true
value means the signed-in owner and local route qualify for further checks.
Only offer modes in that station's [available modes](API.md#events-and-guard-mode).
Without a name the corresponding custom slot is unavailable for selection.
HomeBase 3 keeps its existing mode list and omits the flag.

## Transport and lifecycle

The adapter loads admitted relationships independently. Camera initialization
failure reports `device_initialization_failed` when that camera is used. Missing
owner credentials report `invalid_connection_credentials` when the owner or its
camera is used. Another owner remains usable. Errors contain no upstream payload.
Discovery itself does not require connection secrets or open device sockets.

Refreshing a relationship removes its old camera, snapshots and owner binding.
Changing owner identity/type or credentials disposes the old owner session.
Active connection, command, live or recording operations reject a transport reload
with `devices_busy`. Existing stop/cancel ownership rules remain in force.

## Software evidence and remaining work

[Discovery tests](../test/discovery.test.mjs) cover mixed inventories, stable
identifiers, copied results, empty/self standalone parents, duplicate collisions,
malformed relationships, cycles, completeness caps, isolated owner failures and
relationship refresh. [Cloud tests](../test/cloud.test.mjs) retain encrypted Mega
request validation and both S220 identities. [Family tests](../test/family-compatibility.test.mjs)
retain explicit unsupported-family and unsupported-owner operation gates.
The compiled TypeScript consumer checks both public discovery APIs.

All data and mocked owner events are synthetic. There is no new physical support
claim, firmware validation, live test, release publication or deployment.
At 0.5.0, [standalone research #36](https://github.com/keesmod/eufy-mega-client/issues/36)
owned wire/auth evidence and [older-owner research #35](https://github.com/keesmod/eufy-mega-client/issues/35)
other HomeBases. The matrix family stories owned model expansion, and
[camera integration #19](https://github.com/keesmod/ha-eufy-cam/issues/19) owned
consumer capability presentation. Legacy removal was separate work.
[#142](https://github.com/keesmod/eufy-mega-client/issues/142) and
[#143](https://github.com/keesmod/eufy-mega-client/issues/143) now track the
standalone and older-owner gaps.

No session-store migration is required. Retain the previous package and private
session store for rollback. The existing `Device` shape is unchanged, but callers
must account for recognized identities with unavailable transport instead of
expecting one unsupported parent to reject the entire inventory.
