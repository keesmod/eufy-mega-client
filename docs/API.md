# API guide

All imports below come from `@keesmod/eufy-mega-client`. Public results and events
use library-owned types. Protocol SDK objects are private implementation details.

## HomeBase 2 local media

Discovery advertises `h2-lan` for a T8010/type 0 root on firmware 3.4.2.6
with at least one T8140-R/type 14 on a unique channel. Other roots remain
inventory-only. Use the same `connectStation`, `refreshStationState`,
`snapshot` and bounded `startLive` calls as for HomeBase 3. Check each
camera's capabilities. [Guard Mode](#events-and-guard-mode) is experimental
for owners. [Recording previews](#recording-previews) have their own
capability. [Playback](#homebase-2-playback) requires a separate opt-in.
[Single recording deletion](#homebase-2-deletion) has its own opt-in.
Accessory controls remain unavailable on this route.

When `getCameraCapabilities(id).homeBase2Detections?.available` is true,
`startEvents()` accepts Mega cloud security pushes for this pair with camera
firmware 3.0.8.6. A valid event time and a session or unique ID are required.
An unusable unique ID falls back to the session ID for both admission and
deduplication. Two copies of the same detection can produce two notifications
when only one has a usable `unique_id`. A positive safe integer fetch ID, numeric or digit text,
indicates a person. Null and empty fetch IDs are rejected as `empty_fetch_id`. Motion requires both an absent
fetch ID and no person name. Conflicting codes and malformed IDs are rejected.
Copies with different classifications can produce another event after the
two-second companion window, even with the same session ID. Each detection retains vendor code 1. This is
experimental and not yet confirmed on hardware. As on HomeBase 3, a push
schedules a stored snapshot check after two seconds on a connected station.
Live video on the primary session and busy recording operations defer the
check. Live video on an extra session does not delay it. A new picture is not guaranteed.
No local station detection
format has been verified. See the [evidence](MODEL_MATRIX.md#homebase-2-inventory).

The synchronous `homeBase2SwitchReports(stationId)` returns anonymous rows
for that admitted HomeBase 2. The result is `not_loaded` while the station or current inventory is unavailable.
An empty list means no eligible pairs in a loaded station. Each channel has `no_reply`, `other_firmware` or `observed`
status. Only firmware 3.0.8.6 gets observations. Each reply has a client-local
`sample` and `receivedAt` in Unix milliseconds. Closing a session clears them.
The independent scan of the full reply retains only 99904 (PRIVATE_MODE),
1035 (CMD_DEVS_SWITCH) and 2001 (OPEN_DEVICE). In an observed row, 0 and 1
are literal values, `other` is present but unusable and null means absent.
Encoded entries follow plain ones and the last entry wins.

For an explicit support download, `refreshStationState(id, signal,
{ diagnosticsOnly: true })` requests camera information once on an idle,
connected HomeBase 2 with an eligible camera. It bypasses connection setup,
waits up to 2.5 seconds for camera information and never closes the session
on failure. The read holds no command slot. Guard Mode corroborates a matching
observation with another read when a diagnostic reply may still arrive. The ordinary guard-mode read can close an unresponsive session,
which would discard the evidence. Neither camera switching nor Talk is enabled.

## Camera quick start

Use Node.js 24 and install the compiled package as described in the
[README](../README.md#install-and-upgrade).

```typescript
import { EufyMegaClient, FileSessionStore } from '@keesmod/eufy-mega-client';

const client = new EufyMegaClient({
  credentials: {
    email: process.env.EUFY_EMAIL!,
    password: process.env.EUFY_PASSWORD!,
    country: 'NL',
  },
  sessionStore: new FileSessionStore('/private/eufy/mega-session.json'),
});

try {
  const auth = await client.connect();
  if (auth.state === 'connected') {
    const devices = await client.listDevices();
    const station = devices.find((device) => device.kind === 'station');
    if (station) await client.connectStation(station.id);
    // Select devices by their stable IDs. See the operations below.
  }
  // Return authentication challenges to your UI. Do not retry them in a loop.
} finally {
  await client.shutdown();
}
```

Run on the HomeBase LAN with one controlling bridge per installation. The tested
Home Assistant deployment uses host networking and binds its bridge API to
loopback. Routed/VLAN and Docker bridge discovery have not passed acceptance.

The library uses Eufy's cloud and local device protocols, with no legacy cloud
fallback. It returns device operations and raw media streams. FFmpeg, playback,
viewer leases and Home Assistant entities belong in the consuming bridge.

## Modular clients

`EufyClient` adds optional `security` and `mowers` modules. Existing
`EufyMegaClient` imports, constructor options, methods and events remain valid.
Omitting a module or setting it to `false` leaves its property `undefined` and
requires no credentials or session store for that purpose. An empty client is
inert. Construction does not authenticate or start network activity.

Each bridge constructs its own library client. For the camera bridge:

```ts
import { EufyClient, FileSessionStore } from '@keesmod/eufy-mega-client';

const camera = new EufyClient({
  security: {
    credentials: cameraCredentials,
    sessionStore: new FileSessionStore('/private/camera/session.json'),
  },
});
await camera.security!.connect();
const devices = await camera.security!.listDevices();
await camera.shutdown();
```

The security module retains the complete camera API below, including typed
events. Both modules expose `authState`, `connected`, `lifecycle`,
`connect(answer?, signal?)`, `shutdown()` and `close()`. `lifecycle` moves from
`open` to `closing` to `closed`. Authentication state describes the individual
module, with no shared authenticated flag. `connected` accounts for session
expiry reported by the owner. Auth-state results are copied and exclude extra
adapter fields.

Call authentication explicitly on the desired module. A failure in one module
does not authenticate, close or invalidate the other. Closing one module is
terminal for that module. To reopen it, create a new client with its own store.
`EufyClient.shutdown()` closes every configured module, awaits their cleanup and
reports `shutdown_incomplete` if any cleanup fails. Repeated shutdown calls reuse
the same result. There is no automatic retry of authentication or physical work.

### Mower adapter boundary

A mower-only client can be constructed without camera credentials. Since 0.3.0
the mower module uses the independent Home/Tuya adapter by default. Existing
custom lifecycle adapters remain supported. A custom adapter without discovery
reports `mower_protocol_unavailable` when discovery is requested.

```ts
const mower = new EufyClient({
  mowers: {
    credentials: mowerCredentials,
    sessionStore: mowerSessionStore,
    adapter: createMowerAdapter,
  },
});
await mower.mowers!.connect();
await mower.shutdown();
```

`createMowerAdapter` is an implementation of the exported `MowerAdapter` contract,
not a bundled protocol factory. The module calls the factory lazily, once after
its first login request, with only its credentials and `MowerSessionStore`.
Return a fresh adapter for each client. Adapters expose library-owned `AuthState`
results and a current `connected` getter. They must bind restored sessions to the
account, report expiry, honor the supplied `AbortSignal`, and cancel activity and
flush persistence in `shutdown()`. Adapter failures expose known error codes or
`mower_authentication_failed`, without upstream messages, causes or objects.

A `MowerSessionStore` implements `load()` and `save(session)` for
`MowerSession`, an opaque `{ version: 1, data: string }` secret. Its data encoding
belongs to the adapter. It is deliberately separate from the existing security
`Session` and `FileSessionStore` formats. Protect the whole value with private
storage permissions. Session values are persistence inputs only, never device
identifiers, API results or diagnostics.

Use distinct credentials, stores and backing files for camera and mower
installations. A combined library client rejects the same store object assigned
to both modules with `shared_session_store`. Custom stores and different store
objects can still target the same file, so the caller must keep backing storage
separate. There is no shared service, HTTP server or dependency on the other
bridge. Neither module shuts down the other installation.

The default Home/Tuya authentication and discovery profile is described in
[Mower authentication](MOWER_AUTH_PROVENANCE.md). The EU E15 binding has a [live validation receipt](research/E15_AUTH_VALIDATION_2026-09-10.md).
Telemetry, commands, settings and maps are described in the mower sections below.
The adapter contract adds no physical control methods. Dated E15 hardware results
per feature are in the [model matrix](MODEL_MATRIX.md#e15-local-telemetry-2026-09-16).

## Authentication and sessions

Construct `EufyMegaClient` with `credentials` and a `SessionStore`. A custom store
implements `load()` and `save(session)`. Treat the entire session as secret.
`FileSessionStore` writes atomically with private directory/file permissions.
Its session format is independent of legacy eufy-security-client sessions.

`connect(answer?, signal?)` returns an `AuthState`:

| State                   | Caller action                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `connected`             | Discover devices and use operations.                                                          |
| `verification_required` | Ask the user for the code; call `connect({verifyCode})`.                                      |
| `captcha_required`      | Present `image` to the user; submit `connect({captchaId, answer})`.                           |
| `locked`                | Pause login attempts. Resolve the lock through Eufy before explicitly starting a new session. |
| `disconnected`          | No authenticated session is available.                                                        |

Restart with the same store to reuse a valid session. `connected` becomes false
before the stored token expires; call `connect()` to authenticate again. Since
0.31.15 a request of the authenticated session that the cloud refuses with HTTP
401 also ends that session, for example when the cloud no longer accepts a
restored token. The session is saved without its token when the store accepts
the save. That request fails with `authentication_required` and `remoteCode`
401, and a request of that session still waiting in the queue fails with
`authentication_required` without being sent. Push registration reports it as
`event_registration_failed`. `connected` becomes false, so, as before an expiry,
device operations fail with `authentication_required` until `connect()` signs
in with the password. Nothing is retried automatically. A 401 on a request of
`connect()` itself stays `http_error`. Other HTTP errors keep the session. No
device command is automatically replayed after authentication or transport loss.
Account changes do not restore another account's session. Concurrent login
attempts fail with `authentication_busy`.

Cloud requests have a 15-second deadline, including queue time, and three-second
spacing by default. `requestTimeoutMs` and `minRequestIntervalMs` configure these.
CAPTCHA, verification and lockout states pause automatic login attempts.

## Discovery, state and snapshots

- `listDevices(signal?)` returns supported stations and cameras with stable
  `id`, `stationId`, model, name, firmware, hardware and optional battery value.
  Unknown hardware is excluded; a supported camera with an unsupported parent
  causes an error. Inventory at the server's 100-device boundary is unconfirmed.
- `connectStation(id, signal?)` establishes the explicit LAN connection.
  `connectStation(id, { signal?, onProgress?, onLookup?, onKeySetup? })` also
  reports its [stages](#station-connection-stages-0260), its
  [lookup observation](#station-lookup-observation-0300) and its
  [key setup observation](#station-key-setup-observation-0302).
- `getStationState(id)` returns the last observed state. Mode values can be
  `null` before device telemetry arrives. Since 0.31.0 `availableModes` lists
  the modes `setGuardMode` accepts for that owner.
- `refreshStationState(id, signal?)` requests a fresh device observation.
  Since 0.31.8 a read that fails closes the session, unless it was cancelled
  or another operation holds the session, see
  [silent HomeBase sessions](#silent-homebase-sessions-0318).
- `snapshot(cameraId, signal?)` returns the latest HomeBase cover JPEG with its
  receipt time. It does not wake a camera for a new live capture.

### Station connection stages, 0.26.0

The library looks for the station on the LAN before it opens a session. The
first lookup goes to the private LAN address the inventory had when the
station's session was created. Without one, it goes to the private address the
station last completed a session handshake from, if any. When the first lookup
stays silent for a second, every retry also goes to the directed broadcast
address of each external IPv4 interface, at most 16 and skipping /31 and /32
interfaces. Without any address the first lookup already goes to those
broadcasts. Without any address and without a broadcast address, the earlier
guess applies, the /24 broadcast of the first external IPv4 address if there is
one. Without an interface list at all, only a known address is asked. Only the
station's answer with its own DID ends the lookup. A connection attempt fails
with `device_request_timeout` after 20 seconds, or earlier with
`device_disconnected` when it joins a reconnect the library started itself and
that reconnect gives up first. With [local P2P ports](#local-p2p-ports-0317) it
fails at once with `local_port_unavailable` when no port of the range is free.

`connectStation(id, { onProgress })` reports each stage of that attempt once,
in the order observed, with `elapsedMs` since the attempt started:

| Stage              | Meaning                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lookup`           | The attempt started and its local lookup is about to begin. `inventoryAddress` says whether the station's session was created with a LAN address from the inventory |
| `station_found`    | The station answered the lookup with its own DID                                                                                                                    |
| `session_open`     | The station answered the session handshake                                                                                                                          |
| `encryption_ready` | The command key is in place, or an experimental standalone camera goes on without one, and the connection resolves                                                  |

An already connected station resolves without stages. The callback runs
synchronously until the attempt resolves, fails or is cancelled. Errors it
throws are ignored, and it cannot change or retry the connection. A stage
carries no identifiers or addresses. A failure after `lookup` alone means no
reply with the station's own DID arrived, after `station_found` the station did
not complete the handshake, and after `session_open` the command key was not
established. The [lookup observation](#station-lookup-observation-0300) shows
whether anything else answered the lookup. The
[key setup observation](#station-key-setup-observation-0302) shows how far the
command key got after `session_open`.

### Station lookup observation, 0.30.0

`connectStation(id, { onLookup })` reports what the local lookup of an attempt
saw, so a failure at the `lookup` stage can tell a lookup that received nothing
from one whose replies arrived and were dropped. It is called synchronously at
most once per attempt that reached `lookup`, when that attempt resolves, fails
or is cancelled, and before a failed attempt closes its session. An already
connected station, an attempt refused with `connection_busy` and an attempt that
ended before `lookup` report nothing. Errors it throws are ignored, and it
cannot change the connection. The lookup's targets, timing, retries, socket and
the DID it accepts are the same with and without `onLookup`.

| Field                      | Meaning                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rounds`                   | Lookup rounds sent, 0 to 99. A round with no target is not counted                                                                                                          |
| `broadcastTargets`         | Directed broadcast targets of the latest round, 0 to 16. The first round to a known address has none                                                                        |
| `broadcastEnabled`         | Whether the session's UDP socket accepted broadcasts when it was bound                                                                                                      |
| `sendErrors`               | Lookup sends that failed                                                                                                                                                    |
| `datagrams`                | Datagrams the session's socket received while the lookup ran                                                                                                                |
| `otherHeaders`             | Of those, datagrams that are not lookup replies                                                                                                                             |
| `ownReplies`               | Replies with the station's own DID, by the exact comparison the lookup uses. The first one ends the lookup                                                                  |
| `ownRound`                 | Only with an own reply: the latest round sent when the first one arrived, counted from 0, at most 99                                                                        |
| `accountReplies`           | Replies with the DID of another device or station in the inventory the client loaded                                                                                        |
| `foreignReplies`           | Replies with a DID that is not in that inventory                                                                                                                            |
| `nearReplies`              | Replies that are not own but match the own DID once each part is cut at its first NUL byte, trimmed and upper-cased, with the middle number compared as an integer          |
| `inventoryReply`           | `own`, `account`, `foreign` or `near`: the class of the first classified reply from the inventory address the session was created with. `none` without one                  |
| `inventoryAddressOnSubnet` | Only with an inventory address: whether it lies inside the address and netmask of one of the host's external IPv4 interfaces. Absent when the interface list cannot be read |
| `inventoryAddressShared`   | Only with an inventory address: whether another device or station in the inventory has the same private LAN address                                                         |

Counts without a bound in the table saturate at 999. A lookup reply shorter
than 16 bytes has no complete DID and counts only in `datagrams`. An attempt
whose session ran no lookup, such as one cancelled from its `lookup` stage
callback, reports zero counts, `broadcastEnabled: false` and
`inventoryReply: 'none'`, whatever an earlier lookup of the session saw. An
attempt that joins a reconnect the library started itself reports that lookup
from its start. A close the attempt did not make, after a rejected command key
or by another operation, keeps the counts for its report.

The observation carries no DID, address, port, serial or interface name. Before
an attempt starts its session, the client hands the session the DIDs of the
other devices and stations in the inventory. The session keeps its own copy of
them, which never leaves the process. It compares the DID of each lookup reply
with the station's own DID and with that copy when the reply arrives, and then
only counts the reply. The DID of a replying device is never stored or
reported. Only the counters are kept, also across a close, until the session
starts its next connection.

`rounds: 0` means no lookup left the session. `datagrams: 0` means nothing
reached the session's socket during the lookup. `sendErrors` and
`broadcastEnabled` then show whether the lookups could leave the host. Account
or foreign replies without an own reply show that other devices answered.
`nearReplies` points to a reply that the exact DID comparison rejects.
`inventoryAddressOnSubnet: false` says the inventory address is outside every
local subnet of the host. None of these values proves a cause on its own.

### Station key setup observation, 0.30.2

After the handshake the session asks the station for its command key, resends
that request about every 100 ms until the station acknowledges it, and waits 5 seconds
for the answer after the acknowledgement. `connectStation(id, { onKeySetup })`
reports what the session saw in that phase, so a failure at the `session_open`
stage can tell a station that never acknowledged the request from one that
acknowledged it and never answered, and from one whose answer did not arrive as
a key answer. It is called synchronously at most once per attempt whose session
opened, when that attempt resolves, fails or is cancelled, after `onLookup` and
before a failed attempt closes its session. An already connected station, an
attempt refused with `connection_busy` and an attempt that ended before
`session_open` report nothing. Errors it throws are ignored, and it cannot
change the connection. The request, its resends, timing and key are the same
with and without `onKeySetup`. Only `connectStation` reports it.

| Field                 | Meaning                                                                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requestSends`        | Command key requests sent, the first send and every resend                                                                                                                                        |
| `requestAcknowledged` | Whether the station acknowledged a key request                                                                                                                                                    |
| `resultWaitExpired`   | Whether an acknowledged key request waited 5 seconds without an answer. The session does not ask again                                                                                            |
| `answers`             | Key answers the session received                                                                                                                                                                  |
| `dataDatagrams`       | DATA datagrams the session received                                                                                                                                                               |
| `otherMessages`       | Complete messages the session received that are not a key answer                                                                                                                                  |
| `heartbeats`          | PING and PONG datagrams the session received                                                                                                                                                      |
| `ended`               | Whether the station ended the session                                                                                                                                                             |
| `results`             | Command results on the DATA channel matched to the key request. They carry no key and end the answer wait. After return code 503 the session resends the request instead of waiting for an answer |
| `resultCode`          | Return code of the latest unencrypted result, absent when none arrived                                                                                                                            |
| `resultEncrypted`     | Whether a result arrived encrypted, so its return code was not readable                                                                                                                           |
| `controlMessages`     | Messages of `otherMessages` on the CONTROL channel. The rest came on the DATA channel                                                                                                             |
| `otherCommands`       | The first three distinct command IDs among `otherMessages`, in arrival order                                                                                                                      |
| `mediaDatagrams`      | VIDEO and BINARY datagrams, which are not parsed before a stream starts                                                                                                                           |
| `repeatedDatagrams`   | DATA datagrams already processed, resent by the station                                                                                                                                           |
| `signedMessages`      | Messages of `otherMessages` that arrived signed, which means encrypted                                                                                                                            |
| `keyWithoutAnswer`    | Whether the session went on without a command key after a successful result without a key answer, see below                                                                                       |

Counts saturate at 999. `requestSends` covers the key request of camera and
HomeBase sessions. Smart safe and lock sessions send it another way and count
only some or none of those sends. `otherCommands` holds protocol command
numbers. `resultCode` is the result's protocol return code. The fields from
`results` on are in 0.30.2 and later. A repeated VIDEO or BINARY
datagram counts in both `mediaDatagrams` and `repeatedDatagrams`. A resend of a
datagram that still waits for an earlier one does not count in
`repeatedDatagrams`. Counting starts with the handshake and stops once the
command key is in place, the session went on without one, or the session closes.
A later answer still sets the key after the 5-second wait, unless the session
already went on without a key. The counters stay until the session starts its
next connection. The observation carries no identifier, address, port, cipher
ID, key or payload.

`requestAcknowledged: false` with `heartbeats` above zero means the station keeps
the session alive but does not take the request. `resultWaitExpired: true` with
`answers: 0` means it took the request and did not answer. `answers` above zero
on a failed attempt means the answer arrived and the key could not be set, which
normally fails with `device_disconnected`. `otherMessages` above zero means the
station sent something else instead. `results` above zero with
`resultWaitExpired: false` means the station answered the key request as a
command result instead of a key answer. `resultCode` then shows what it
returned, unless `resultEncrypted` is true. None of these values proves a cause on its own.

An experimental standalone camera may answer the key request with a successful
command result and no key answer, as a standalone T8424 on firmware 2.1.1.5 was
[reported](MODEL_MATRIX.md#reported-standalone-t8424-attempt-2026-10-24) to do.
Its session then waits the usual 5 seconds for a key answer and holds its queued
commands meanwhile. Without an answer it asks the caller for credentials, with
cipher ID -1 because no cipher was offered. Only when they are LAN-derived on
local transport does it go on without a command key, set `keyWithoutAnswer`,
reach `encryption_ready` and release the held commands.
`StationState.commandEncryption` is then `none`. Those commands are not
encrypted, so the account ID they carry and the public key of a
live stream request cross the LAN readable, as in an upstream session without a
key answer. A later key answer on that connection is ignored. Otherwise the
session releases the held commands as before. A HomeBase session and every other result keep waiting for the key answer as
before, and a cipher always needs the answer. Whether the camera answers shows
only in its first command or media result.

### Local P2P ports, 0.31.7

By default each P2P session binds a UDP port that the system picks, and each
new connection binds a new one. A stateful firewall or NAT between the host and
the station can then drop the station's answer to the lookup
([ha-eufy-cam#323](https://github.com/keesmod/ha-eufy-cam/issues/323)). The
lookup goes to UDP port 32108 of the station, and the station answers from
another port, so the firewall has no state for the answer.

The client option `localP2pPorts: { first, last }` makes every session bind a
port from that range instead. A firewall rule or port forward can then let UDP
from the station's address reach those ports on the host. The range holds
whole ports from 1024 to 65535, both ends included, and at least two ports.
Otherwise the constructor fails with `invalid_local_p2p_ports`.

The sessions of one client share the range. Each new socket binds the next
port after the last one handed out that no other session of the client holds.
A session that connects again after its socket closed therefore moves to
another port while one is free, as it does without the option. A port that another program holds is
skipped. When no port of the range can be bound, the connection attempt fails
at once with `local_port_unavailable`. It then reports the `lookup` stage and
a lookup observation without rounds.

A session keeps its port while it retries a lookup that timed out, also when
the library reconnects a station by itself. Count one port for each station and
experimental standalone camera in the inventory. With
`maxLiveStreamsPerStation` above 1, add one for each concurrent live camera on
a station. Give the range at least one port more than that. When the library
reconnects a station by itself and finds no free port, the station emits a
connection error and tries again later, as after a timeout. The lookup itself,
its targets and its timing do not change. Broadcasts do not cross a router, so a station on
another subnet needs its private LAN address in the inventory. A reporter had
a HomeBase 3 connect this way behind pfSense, see the
[model matrix](MODEL_MATRIX.md#reported-homebase-3-behind-pfsense-with-local-p2p-ports-2026-11-30).

## Live media

`startLive(cameraId, signal?)` returns a `LiveStream`: `metadata`, separate raw
`video`/`audio` readable streams, `ended` and `stop()`. Metadata identifies H.264
or H.265 and supported AAC variants. Consume both streams, or call `resume()` on
an unused audio stream. The library does not transcode or package browser video.

One station carries one live stream by default. `maxLiveStreamsPerStation`
(1 to 4, default 1) lets that many cameras on the same station stream at the
same time. With the default of 1 the stream uses the station's primary session,
which also carries control, snapshots and recordings, and while it runs
recording transfers and mode commands fail with `station_busy`. Above 1, every
live stream gets its own P2P session, keyed by station and channel, opened by
`startLive` and released when that stream ends, and the primary session stays
free: mode commands, state refreshes and snapshots work while cameras stream.
Recording transfers still fail with `station_busy` while any live stream runs.
The same camera cannot stream twice. A start beyond the limit, during a
recording transfer or during a station command fails with `station_busy`. A
lost session ends only the streams it carried, and station state reports the
primary session.

Each stream has its own upper bound, 120 seconds by default.
`startLive(cameraId, { signal?, maxDurationMs? })` may set a bound between one
second and the client's `liveUpperBoundMs` ceiling (120000 to 3600000 ms,
default 120000), so a longer stream needs both a raised ceiling and an explicit
per-start value. Values outside that range fail with `invalid_live_bound`. At
the bound the library sends STOP and the stream ends with the device's
acknowledgement like any other stop. The caller's abort signal also stops an
established stream.

### Live start stages, 0.21.0

`startLive(cameraId, { onProgress })` reports each stage of that start once, in
the order observed, with `elapsedMs` since the call:

| Stage           | Meaning                                                                                                                                 |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `session_ready` | The P2P session that carries the stream is connected, encrypted unless an experimental standalone camera went on without a command key  |
| `start_issued`  | START was handed to that session                                                                                                        |
| `start_result`  | The station answered START, with its numeric `returnCode`, 0 for success                                                                |
| `no_data_end`   | The P2P library ended the stream because no media followed: 5 seconds after the station's answer, or 20 seconds after START without one |
| `metadata`      | The stream's metadata arrived and the start resolves                                                                                    |

The callback runs synchronously from the call until the start resolves, fails
or is cancelled, also while an issued start awaits its STOP. Errors it throws
are ignored, and it cannot change, end or retry the start. A stage carries no
identifiers. `elapsedMs` is bounded to one hour and `returnCode` to a 32-bit
integer, and a code outside that range is omitted. Only the first answer to
START counts. A start that ends after `start_issued` got no answer from the
station, a non-zero `returnCode` is a refusal, and `start_result` 0 followed
by `no_data_end` or by the caller's cancellation is a start the station
accepted without sending media.

Two concurrent streams are verified on one HomeBase 3 with two eufyCam 3
cameras, see the [research note](research/CONCURRENT_LIVE_2026-09-18.md).
Three or four streams are permitted by the option but unverified on hardware. A
ten-minute stream and control on an idle primary session are verified on the
same bench, see [the live bound note](research/LIVE_BOUND_2026-09-19.md).

Always await `stop()` or `ended`. `confirmed: true` requires the device's STOP
acknowledgement; a local EOF, socket close or timeout does not establish success.
Cancelling an issued start retains its cleanup owner while awaiting STOP, even
if no stream handle was returned. Subscribe to `live-stop` for that result.

### Live frame timing, 0.30.3

`startLive(cameraId, { onFrameTiming })` passes on the camera's own timing of
each frame, so a consumer can play the stream on the camera's clock instead of
the arrival time. Each call carries `kind` (`video` or `audio`), `offset`, the
position of the frame's first byte in that stream counted from 0, its length in
`bytes`, `timestampMs`, the camera's clock in milliseconds from the frame
header, and `keyFrame`, which the header sets for a video key frame and which is
always false for audio. The offsets pair the timing with the bytes however a
consumer chunks the stream. Bytes before the first offset a consumer received
have no timing.

The frames already pushed when the stream starts come first, then each new frame
right before its bytes are pushed. These first calls can run before `startLive`
resolves, so the callback cannot use the returned `LiveStream`. A video frame leaves the library when the next frame
starts, so its timing arrives one frame after the camera sent it. Every ADTS
frame of one audio message carries that message's timestamp. The callback runs
synchronously in the P2P receive path and carries no identifiers. Slow work in
it delays that frame and every later P2P message, so keep it short or queue the
work. Errors it throws are ignored and cannot change or end the stream.

A camera key frame can take half a second to arrive over P2P while its
timestamps stay even, see [ha-eufy-cam#230](https://github.com/keesmod/ha-eufy-cam/issues/230).
On 2026-10-31 a `T8213` and a `T8160` behind a HomeBase 3 stamped video and
audio with Unix time in milliseconds on one clock, which stayed within 0.05
percent of the arrival time. Video steps were even. Audio steps came in
multiples of 40 ms and averaged one AAC frame, 64 ms at 16 kHz. Audio arrived
0.15 s (`T8160`) to 1.2 s (`T8213`) after video with the same timestamp.

`stopLive(cameraId)` stops an owned stream on whichever session carries it.
`ensureLiveStopped(cameraId, signal?)` does the same for a camera's own stream.
For an uncertain previous session it sends an explicit STOP, checks its
acknowledgement and renews the primary session, which needs an idle station: it
rejects with `station_busy` while any camera streams or another operation owns
the station. A failure after the connection was requested closes the session,
except `connection_busy`, which leaves another caller's attempt alone. From the
renewal it follows a confirmed STOP, while another caller opens the fresh
session. An old stream handle cannot stop a newer stream.

## HomeBase 2 playback

Since 0.31.18, an owner using the EU Mega service can opt in at construction
with `new EufyMegaClient({ ...options, homeBase2Playback: true })`. The
default is off. Recreate the client without the option to disable it.

1. Check `recordingPreviews?.available` and `recordingPlayback?.available`
   on the paired camera. Read the [bounded day page](#recording-previews).
2. Let the user select one row. Only a local, unlocked type-8 recording
   matching the station's current key number, owner and camera channel
   gets a separate `playbackId`. When paging ends with `end_reached` and all
   rows have history for that day, a cloud copy or a different file time is
   allowed. Conflicting references or a refused row block the file even on
   overlapping or discarded pages. A conflicting reply, including a change
   to the selected record's start or end time, revokes earlier grants for
   that file. An oversized page invalidates the station's playback and
   deletion grants. Never substitute `id`.
3. Call `await client.downloadRecording(row.playbackId, { signal })` for
   that selection. Consume both streams and check `completed` as for a
   full-history download. Await `cancel()` if the player closes early.
   Discovery changes and the same expiry rules as for previews revoke
   access. Neither reference permits a delete.

Only that call contacts `security-app-eu.eufylife.com`. The signed category
exchange uses the active EU session and requests one key for the specified
station and owner. No second login, region fallback, key cache or session
store entry is created. The client verifies the response and authenticated
media envelopes in memory. The station supplies the video and audio over
the existing LAN connection. A refused key or an invalid frame fails this
download. See [diagnostics](DIAGNOSTICS.md) and [hardware evidence](MODEL_MATRIX.md#homebase-2-inventory).

## HomeBase 2 deletion

Experimental, off by default and [confirmed for one recording](MODEL_MATRIX.md#t8010-recording-deletion-2026-12-28).
With `homeBase2Deletion: true`, an authenticated owner may receive a separate
`deletionId` for an unlocked local T8140-R row on camera firmware 3.0.8.6. Playback is independent.
A file time different from the row start is allowed. A cloud copy or duplicate
storage path disqualifies the affected row. A picture without history or an
adjacent-day row prevents deletion from the affected list.
Deletion is offered only when paging ends with `end_reached`. A timeout
or page limit can leave a second row with the same storage path unseen.
Even `end_reached` does not establish full-day coverage.
Only after explicit confirmation call `deleteHomeBase2Recording(deletionId, signal?)`
once. Deletion is irreversible. The handle expires within 15 minutes.
The client reads the page again and checks identity and ownership before
sending one database delete. Conflicting replies revoke earlier grants.
Issuing a delete also retires playback grants for the file. The client
never retries the command.

The result contains `outcome`, a fixed `reason`, `sends` (0 or 1) and the
numeric delete `resultCode` when available. Interpret the outcome as follows.

- `confirmed` requires a matching success reply with an explicit empty failure
  list and a fresh read of the same page. The target must be gone and every
  other original row on that page must remain. Other pages of the day are
  not checked. Refresh the list.
- `rejected` indicates a failed precondition, a definite non-send or a failure
  naming only the selected ID.
- `unknown` includes a success reply followed by a list that still shows the row.
  The station may update its list later. Check the app and do not retry.

## Recording previews

Since 0.31.18, check the camera's optional `recordingPreviews` capability
for the experimental, read-only HomeBase 2 route. Use the existing
[`recordings` workflow](#recordings) for HomeBase 3. Older clients omit
`recordingPreviews`. Treat a missing field as unavailable.

```ts
const caps = await client.getCameraCapabilities(cameraId);
if (caps.recordingPreviews?.available) {
  const days = await client.recordingCalendar(stationId, month);
  if (days.includes(day)) {
    const page = await client.listRecordingPreviews(stationId, day, [cameraId]);
    const preview = page.recordings.find((row) => row.thumbnail);
    if (preview) await client.recordingThumbnail(preview.id);
    // When page.truncated is true, tell the user earlier clips may be missing.
  }
}
```

- Supply a local month (`YYYY-MM`) and day (`YYYY-MM-DD`) in the installation's
  time zone. The calendar indicates days with activity across the station.
  Its values cannot tell how many clips a particular camera recorded.
- `listRecordingPreviews(stationId, day, cameraIds?, options?)` reads up to
  64 station pages of 20 rows, with a 20-second continuation budget inside
  the 60-second operation. Omit camera IDs for all admitted cameras of that
  station. A foreign camera fails with `invalid_camera_filter`.
- `RecordingPreviewPage` contains `recordings` sorted by descending local start
  time and `returned` before filtering. Only starts on the requested day qualify.
  HomeBase 2 always returns `complete: false` and `truncated: true`. The client
  keeps contiguous rows through the last valid overlap, including groups with
  equal local seconds. Rows from removed or unsupported cameras can establish
  station order and overlap but cannot grant a preview. A change of owner or cancellation rejects the request.
- `paging.rows` lists answered page sizes and `paging.advances` counts extensions.
  `paging.end` is `end_reached` for a short page, even an empty marked day.
  This does not establish completeness. For `changed`, `rejected`, `timeout`
  or `limit`, the observation also reports a non-null code, except for an
  intentional single-page summary. A disconnect keeps `device_disconnected`. Non-zero cursors
  are experimental, not yet confirmed on hardware.
- `previewFirstPageOnly` skips continuation for summaries. `previewDeadline`
  can shorten the budget using the local `performance.now()` clock. Each
  continuation requires five seconds remaining. After a cursor timeout the
  client skips continuation for this station for 15 minutes. A subsequent
  day read retries automatically without a new login.
- Each result has the fields of a `Recording`. Its opaque ID is for
  `recordingThumbnail` only and expires after 15 minutes or earlier on
  eviction, camera removal, a change of owner or client close. Each discovery
  revokes affected previews and cancels pending reads, even if the device
  reappears before the next request. A selected history row must match the
  admitted camera type and station.
  `downloadRecording` and `deleteRecordings` reject preview IDs with
  `recording_expired` before contacting the station. Only local JPEG paths under
  `/media/` with plain directory and file names qualify. A missing or rejected path
  returns `thumbnail_unavailable`. The client checks that the response is a
  buffer of 3 to 5,000,000 bytes starting with the JPEG signature `FF D8 FF`.
  Failure returns `invalid_thumbnail`. For T8010 previews and camera snapshots only,
  the client corrects a JPEG of at most 256,000 bytes marked 288×176 when
  its baseline scan fits the verified 640×360 layout exactly. It preserves
  the compressed data.
  Other layouts pass through unchanged. No video or recording key is needed.
- Use the same abort signal or observation options as for a list. A preview
  request owns the station until it ends, including cancellation. Its
  observation reports a `list` with command 10017 and limit 20.

## Recordings

If discovery replaces the inventory while the transport loads, the recording
operation fails with `devices_busy` before sending a request. Start again with
the current inventory.

- `recordingCalendar(stationId, 'YYYY-MM', signal?)` returns presence dates for
  the HomeBase. Calendar markers are not camera-specific counts.
- `listRecordings(stationId, 'YYYY-MM-DD', cameraIds?, signal?)` returns
  `{recordings, returned, complete: true}` only after completeness checks.
  Dates use the process's local timezone. Configure it to match the installation.
  Camera filters do not change the underlying full-day completeness query, also
  when a capped HomeBase 3 day is read page by page, see
  [HomeBase 3 history pages](#homebase-3-history-pages-03110).
- `recordingThumbnail(recordingId, signal?)` returns the referenced JPEG.
- `downloadRecording(recordingId, signal?)` returns a `RecordingDownload` with
  metadata, raw video/audio streams, `completed` and `cancel()`.
- `deleteRecordings(recordingIds, signal?)` deletes listed recordings of one
  HomeBase from its storage, since 0.31.17, see
  [deleting recordings](#deleting-recordings-03117).

Each of the five also accepts `{ signal?, onObservation?, onProgress?, onLookup? }`
in place of the signal, to [observe the operation](#recording-operation-observation-0301)
and its connection. `downloadRecording` also accepts `onFrameTiming` and
`onVideoFrameTiming`, see
[recording download frame timing](#recording-download-frame-timing-0305).

Each recording has `id`, `deviceId`, `stationId`, `start` and `end` in local
time, `bytes`, `thumbnail` and, since 0.31.11, `ring`. `ring` is true when the
HomeBase recorded the clip for a doorbell press: its row carries exactly the
ring, missed ring or answered ring trigger type 8, 64 or 128. Any other value
gives `false`. It needs no Eufy notification
([ha-eufy-cam#400](https://github.com/keesmod/ha-eufy-cam/issues/400)). On the
maintainer's HomeBase 3 both doorbell rings of one day carried 64 and every
person or pet recording 4, see
[ha-eufy-cam#354](https://github.com/keesmod/ha-eufy-cam/pull/354). Client
0.31.11 marked ten recordings of that `T8213` in 17 days and none of the 693
others, see [T8213 doorbell ring mark](MODEL_MATRIX.md#t8213-doorbell-ring-mark-2026-12-06).
The owner of a `T8214` reported the mark working, see
[reported T8214 doorbell ring mark](MODEL_MATRIX.md#reported-t8214-doorbell-ring-mark-2026-12-06).
8 and 128 and other models are not yet confirmed on hardware.

Since 0.31.21, `listRecordings` includes `linked: true` on a HomeBase 3
(`T8030`) recording when its row has both trigger type 1 and a positive
safe-integer automation ID. This marks the recording started by the
automation. It does not identify which device or condition triggered the rule.
All other rows omit `linked`. The client discards the rule ID in the parser.
The mark needs no push notification, extra query or `tracking` option.
`trackNextId` independently describes the playback sequence.
See [hardware evidence](MODEL_MATRIX.md#homebase-3-linked-events-03121).

Recording IDs are opaque, bound to this client and expire after 15 minutes.
Refresh the list when they expire. Device paths and cipher identifiers are never
public API inputs. Queries widen beyond 100 rows through 500, 2,000 and 10,000.
A fixed cap and the 10,000-row bound fail with
`history_completeness_unconfirmed`. A day of exactly 100, 500 or 2,000 rows
looks like a fixed cap and fails the same way. Duplicate IDs, and rows of a
smaller answer that a larger one lacks, fail with `history_changed`. A
HomeBase 3 (`T8030`) owner tries a capped day again page by page, which can
still fail as described in
[HomeBase 3 history pages](#homebase-3-history-pages-03110). An empty or
partial result is not substituted.

Consume both media streams and inspect `completed.complete`. Completion requires
the HomeBase's finish message and drained source streams. Transfers are bounded
to 32 MiB and 40 seconds, with a further five seconds for cancel acknowledgement.
Failure results include a reason and `stopConfirmed`. Keep a failed transfer out
of a playback cache. `cancel()` is idempotent and does not retry the download.

A recording operation that fails or is cancelled after it reached the owner's
connection closes the owner's session, as before. So does a download whose
transfer ends incomplete. On a HomeBase that session is shared by all its
cameras, and the next operation connects again.

### Deleting recordings, 0.31.17

`deleteRecordings(recordingIds, options?)` deletes 1 to 100 recordings from the
storage of their HomeBase and resolves with `{ deleted }`, the number of records
deleted ([ha-eufy-cam#499](https://github.com/keesmod/ha-eufy-cam/issues/499)).
Every ID must come from `listRecordings` of the same owner and be unexpired.
Before any connection, an expired or unknown ID fails with `recording_expired`.
A value that is no array, an empty, longer, repeated or sparse list, an entry
that is not a string and IDs of more than one owner fail with
`invalid_recording_selection`. An experimental
standalone owner fails with `operation_outside_hardware_scope`, a camera the
client no longer admits with its admission code, such as `unknown_camera`, and a
row whose record ID is no safe integer with `invalid_recording`.

After the connection, an owner whose vendored station has no delete command
fails with `operation_outside_hardware_scope` before any command. The delete
then reads each day of the IDs again, with the same 10006 and, on a capped
HomeBase 3, 10011 pages as a list. A record ID names a row only while that row
exists, and a HomeBase may give a freed ID to a new recording. When a listed row
is gone, or its camera, owner, start, end or storage path changed, the delete
fails with `recording_expired` before any delete command and drops the IDs of
those rows. Each day costs its own query, so IDs of many days can reach the
operation bound. All days are read before the first delete command, so the last
command can follow its day's read by up to that bound.

The HomeBase then receives the record IDs in database delete commands 10001 of
at most 20 records each, one after the other. Two IDs of the same row, from two
lists, send that record once. A command counts as confirmed only when its
answer has result 0 and names no failed record. An answer without data names
none. A non-zero result, failed records or failed records that cannot be read
end the delete with `recording_delete_failed`, with the result as `remoteCode`.
A command without an answer within 15 seconds ends it with
`device_request_timeout`, a cancel with `cancelled` and a closed session with
`device_disconnected`.

After each sent command, confirmed or not, the client drops the IDs of its
records, also those of other lists. A later thumbnail, download or delete of
them fails with `recording_expired`. A command the client never tried to send
keeps its IDs. A failure can therefore leave the records of earlier commands
deleted, and perhaps those of the last one, and the error does not say how
many. List the day again to see what remains.

The client sends each delete command once and never replays it. The vendored
session below can still send it again, as for a
[preset move](#preset-moves-0303): until the HomeBase acknowledges it, and after
a 503 answer, until a result arrives, 10 re-sends are spent or the client's
15-second wait closes the session. A repeat carries the same record IDs. The
first database delete answer after a command is taken as its answer. The client
does not wait for the command's own result, because the result and the answer
arrive as separate messages in no fixed order. On a HomeBase 3 with firmware
3.8.9.4 the result of a single command came first, see the
[model matrix](MODEL_MATRIX.md#t8030-recording-delete-2026-12-17). Other
commands and devices are not seen yet. The page's `ackCode` records that result
when it arrives before the delete ends, for the last command only before its
answer.
So a late repeated answer to one command could be taken as the answer to the
next, and `deleted` would then count a command whose own answer never arrived.
A confirmed delete keeps the session open, so the vendored session can still
repeat a command that the HomeBase did not acknowledge.

A delete is a recording operation like the others: it fails with
`station_busy` while another one or a live stream runs on the owner. A failure
after the connection closes the owner's session, except `recording_expired`
from the day read, which keeps it open. The 60-second operation bound covers
the connection, the day reads and all delete commands. Deleting is experimental and not yet
confirmed on hardware.

### HomeBase 3 history pages, 0.31.10

Some HomeBase 3 firmware answers the day query 10006 with at most 100 rows
across all its devices
([ha-eufy-cam#380](https://github.com/keesmod/ha-eufy-cam/issues/380)). When
the answer for a `T8030` owner keeps the same full set of rows at a larger count,
which ends a list with `history_completeness_unconfirmed`, the list reads the
same day again with the history query 10011. It asks for pages of 50 rows of
all the HomeBase's devices, newest first, within the same operation, with the
page and operation bounds named below. Every page after the first starts at the
oldest row of the page before and must repeat that row first. A page of fewer
than 50 rows ends the day.

The day is still only returned when it is complete. A page of more than 50 rows,
or with record IDs that are not strictly descending safe integers, fails the
list with `invalid_history_page`. A page that does not start with the row it was
asked from, a reply whose `end_id` is not its oldest row, and any capped 10006
row that the pages lack fail with `history_changed`. A non-zero
result fails with `history_rejected`, and a day of more than 200 pages with
`history_completeness_unconfirmed`. A page without an answer within 15 seconds
fails with `device_request_timeout`. The 60-second operation bound covers the
connection, the 10006 pages and all 10011 pages together. When it runs out first
the list ends with `cancelled`, as for any operation, which on a slow HomeBase
can come before page 200. A day that fills every 10006 count up to 10,000 rows
is not capped and still fails with `history_completeness_unconfirmed`, without
any 10011 page. The rows of a complete day pass the same checks as 10006 rows,
and `returned` counts them.

By default, a day under the cap, every other owner and every other outcome of 10006 send
exactly the 10006 pages they sent before 0.31.10. A 10011 reply also carries
other tables, among them person, face and re-identification data. The vendored
session drops them unread. One owner reported a day of more than 100 rows
loading on firmware 3.8.8.0, not reproduced on the bench, see the
[report](MODEL_MATRIX.md#reported-homebase-3-day-above-100-rows-2026-12-05)
and the [bench evidence](MODEL_MATRIX.md#homebase-3-history-pages-2026-12-04).

Since 0.31.20, passing `{ tracking: true }` to `listRecordings` also requests
10011 on a T8030 for a day with at least two rows under the cap. The same
bounds and completeness checks apply. On failure request an ordinary list.
A recording's optional `trackNextId` points only to another returned ID in
this list, never across days, owners or a camera filter. It means tracking,
not the cause of the recording. Only reciprocal links with unique crop
references and increasing start times qualify. Missing or ambiguous links
leave individual recordings playable. The parser compares private references
from the crop and cross-camera tables without exposing paths or identities.
See [hardware evidence](MODEL_MATRIX.md#homebase-3-tracking-03120).

### Recording download frame timing, 0.30.5

`downloadRecording(recordingId, { onFrameTiming })` passes on the camera's
timing of each audio frame of the download, so a consumer can split audio that
has no framing of its own, such as audio type 7 (`aac-eld`) without ADTS headers
or a decoder config
([ha-eufy-cam#264](https://github.com/keesmod/ha-eufy-cam/issues/264)). Each
call carries `kind`, always `audio`, `offset`, the position of the frame's first
byte in the download's `audio` counted from 0, its length in `bytes` and
`timestampMs`, the camera's clock in milliseconds from the frame header. The
client passes each audio message on unchanged as one frame, except AAC and
AAC-LC, where every ADTS frame of one message is a frame with that message's
timestamp. For type 7,
[mega-yfue/eufy-sdk#317](https://github.com/mega-yfue/eufy-sdk/issues/317)
reports one raw AAC-ELD access unit per message in the live view of a `T8410C`.
On 2026-11-18 the camera bridge decoded the downloads of a `T8215` unit by
unit on that framing, as
[reported](https://github.com/keesmod/ha-eufy-cam/issues/252#issuecomment-6972373625)
on ha-eufy-cam#252.

The frames pushed before the transfer starts come first (up to a pre-start
backlog of 8,192 frames per track, so bytes before the first delivered `offset`
carry no timing if exceeded), then each new frame right before its bytes are
pushed, so these calls can run before `downloadRecording` resolves. Since
0.31.16, `downloadRecording(recordingId, { onVideoFrameTiming })` also passes
on the camera's timing of each video frame of the download (each video message
that starts with an Annex B start code, carrying `kind: 'video'`, `offset`,
`bytes`, `timestampMs` and `keyFrame`), so a consumer can align audio and video
timestamps when muxing without altering `onFrameTiming` for audio-only callers.
For a video frame split across multiple messages, `bytes` is only the initial
chunk's length and continuation chunks without a start code advance `offset`
without emitting a second timing, so the complete frame spans from `offset` to
the next timing's `offset` (or the end of `video`). Both callbacks run
synchronously in the P2P receive path and carry no identifiers. Slow work in
them delays that frame and every later P2P message of the session, and counts
against the transfer's 40 seconds, so keep them short or queue the work. Errors
they throw are ignored and cannot change the transfer. When a download ends
incomplete, bytes still buffered in the session's stream are dropped, so the
last timings can point past the end of `audio` or `video`. No call follows the
settlement of `completed`.

### Recording operation observation, 0.30.1

`listRecordings`, `listRecordingPreviews`, `recordingCalendar`, `recordingThumbnail`,
`downloadRecording` and `deleteRecordings` accept `RecordingOperationOptions`
in place of the signal:
`{ signal?, onObservation?, onProgress?, onLookup? }`. A plain signal works as
before. When the operation has to connect the owner, `onProgress` and `onLookup`
are passed to that connection and report its
[stages](#station-connection-stages-0260) and its
[lookup observation](#station-lookup-observation-0300) as with
`connectStation`. An owner that is already connected reports neither.

`onObservation` is called synchronously exactly once per operation, before its
promise settles: on success, on failure, on a refusal before any connection and
on cancellation. Errors it throws are ignored, and it cannot change the
operation. A call that fails before the client's device transport is ready,
such as with `authentication_required` or `client_closed`, reports nothing. A
download reports the start of its transfer when the `RecordingDownload` is
returned, not its `completed` result. Without `onObservation` the operation
attaches no listener.

| Field                 | Meaning                                                                                                                                                                                                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `operation`           | `list`, `calendar`, `thumbnail`, `download`, `probe`, the [standalone recording probe](#standalone-recording-probe-0301), or since 0.31.17 `delete`                                                                                                                                                                                  |
| `owner`               | `standalone` for an [experimental standalone](#experimental-standalone-cameras) owner, whose recordings capability is unavailable, see below. Else `station`. Also `station` for an unknown or expired recording ID, whose owner is unknown                                                                                          |
| `sessionOpen`         | Whether the owner's session was connected when the operation started. `false` for an unknown or expired recording ID                                                                                                                                                                                                                 |
| `stage`               | The last stage reached, see below                                                                                                                                                                                                                                                                                                    |
| `code`                | The `EufyError` code on failure, `unexpected_error` for any other error, `null` on success                                                                                                                                                                                                                                           |
| `remoteCode`          | The error's numeric `remoteCode`, such as the database result of `history_rejected`, else `null`                                                                                                                                                                                                                                     |
| `elapsedMs`           | Milliseconds since the operation started                                                                                                                                                                                                                                                                                             |
| `pages`               | A list: one entry per query page sent, at most 4, the first two and the last two when more were sent. A calendar: one entry with `limit: 0`. A probe: one entry with `limit: 20`. A delete: one entry per page of the days it read again, then one per delete command, with the same bound as a list. A thumbnail or download: empty |
| `historyPages`        | Since 0.31.10. The 10011 pages sent for tracking or after a capped 10006 answer on a HomeBase 3, see [HomeBase 3 history pages](#homebase-3-history-pages-03110), 0 to 200. 0 when that did not happen and for every other operation                                                                                                 |
| `unhandledReplies`    | Database replies the owner's session could not dispatch during the operation, 0 to 99. Preview lists and probes ignore inner command 10013                                                                                                                                                                                           |
| `unhandledReason`     | Of the latest such reply: `unknown_cmd` when it has no inner command the session handles, `parse_error` when the session could not parse it. `null` without one                                                                                                                                                                      |
| `unhandledResultCode` | The database result code (mIntRet) of the latest such reply, `null` when it has none                                                                                                                                                                                                                                                 |
| `rowClasses`          | A list, probe or, since 0.31.17, the day read of a delete: counts over the rows of the latest answered page, once an answer with a row array arrived. Otherwise `null`                                                                                                                                                               |
| `previewOnly`         | Since 0.31.18, only on a HomeBase 2 preview list with playback enabled: why rows got no `playbackId`, see below                                                                                                                                                                                                                      |
| `transfer`            | Since 0.31.12. A download that reached the `transfer` stage: what it saw of its transfer, see below. Otherwise `null`                                                                                                                                                                                                                |

| Stage       | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admission` | Input, recording reference and busy checks before any connection. `station_busy`, invalid input, an expired ID and, on a standalone owner, `recording_cipher_unavailable` and `standalone_recordings_unverified` end here. A delete also ends here with `invalid_recording`, the admission code of a camera, such as `unknown_camera`, and `operation_outside_hardware_scope` on a standalone owner. A delete's `recording_expired` for a changed or gone row ends at `validate` |
| `connect`   | The owner's connection was requested. `connection_busy` and a failed connection end here                                                                                                                                                                                                                                                                                                                                                                                         |
| `query`     | The query, image request or delete command was sent on the owner's session and no answer arrived. `device_request_failed` ends here without a page when the request could not be sent, and so does a delete's `operation_outside_hardware_scope` on a station without the delete command                                                                                                                                                                                         |
| `validate`  | An answer arrived and was checked. `history_rejected`, `calendar_rejected`, `recording_delete_failed`, a delete's `recording_expired` for a changed or gone row, the completeness codes and a list's `invalid_recording` end here                                                                                                                                                                                                                                                |
| `transfer`  | A download was started on the owner's session                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Each entry of `pages`:

| Field        | Meaning                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `command`    | Since 0.31.10. The page's inner database command: 10006 for a list, or 10011 for a list page of the HomeBase 3 history pages, 10008 for a calendar, 10017 for a preview list or probe and 10001 for a delete command                                                                                                                                                                       |
| `limit`      | Rows requested: 100, 500, 2000 or 10000 for a 10006 list page, 50 for a 10011 list page, 0 for a calendar, 20 for a preview list or probe and the records of a delete command, 1 to 20                                                                                                                                                                                                     |
| `elapsedMs`  | From sending the page until its answer, or until the operation ended without one                                                                                                                                                                                                                                                                                                           |
| `answered`   | Whether the answer for this page arrived                                                                                                                                                                                                                                                                                                                                                   |
| `ackCode`    | The return code of the command result for this query, matched by the query's command name and in send order. A 10006 result never counts for a 10011 page, nor the other way round. Results of commands that were still pending when the operation began are not counted. A result that arrives after the operation ended is not counted. A probe ends with its answer. `null` without one |
| `resultCode` | The answer's database result code (mIntRet). `null` without an answer                                                                                                                                                                                                                                                                                                                      |
| `rows`       | Rows in the answer, 0 to 10000. For a delete command the failed records its answer named. `null` without an answer, or for a delete answer whose failed records cannot be read                                                                                                                                                                                                             |

`rowClasses` counts the rows the way the list checks them. `own`,
`otherDevice` and `stationMismatch` divide the rows. The other three count
across them. A preview list or probe counts each merged 10017 record by its device and station
IDs and its history row's storage path, cipher ID and times. A record with crop
pictures only has no history row, so one of the owner's cameras counts as
`stationMismatch` and `invalidTime`.

`previewOnly` counts the rows of a preview list that got no `playbackId`, each
once by the first check that it or another row of the same file fails. `path`
covers an invalid recording path, conflicting references, an oversized page
or a file time mismatch on an unreliable list. `account` indicates another
owner, `storage` a recording outside local storage or a cloud copy on an
unreliable list, `locked` a lock and `key` a missing or mismatched station key.
Interrupted paging, missing history or adjacent-day rows make a list unreliable.

| Field             | Meaning                                                                                                                                                                                                                                                          |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `own`             | A camera of this owner, with the owner's station ID and a valid storage path                                                                                                                                                                                     |
| `otherDevice`     | A device that is not a camera of this owner. The list skips it                                                                                                                                                                                                   |
| `stationMismatch` | A camera of this owner with another station ID or an invalid storage path. The list fails with `invalid_recording`                                                                                                                                               |
| `invalidTime`     | A start or end time that is not a valid date. For a camera of this owner the list fails with `invalid_recording_date`                                                                                                                                            |
| `otherDay`        | A valid start time on another day than the requested one. The list skips it                                                                                                                                                                                      |
| `cipherId`        | A row with a cipher ID of any value, also 0 or `null`. A standalone owner refuses its download with `recording_cipher_unavailable`, before `standalone_recordings_unverified`. A probe creates no recording ID and counts the cipher ID of the 10017 history row |

`transfer` covers a download from the start of its `transfer` stage, which sends
the download command, until its media started or the operation ended. Each time
counts from that start.

| Field                 | Meaning                                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storageType`         | The recording's storage type from its list row, 0 to 99. The vendored names are 1 eMMC, 2 hard drive and 3 SD card. `null` without one                                                      |
| `resultCode`          | The return code of the command result for the download command, matched by its command name. A download command still pending from earlier is not counted. `null` when none arrived in time |
| `resultMs`            | Milliseconds until that command result. `null` without one                                                                                                                                  |
| `announcedMs`         | Milliseconds until the owner announced the file, as a HomeBase 3 does before its media. Only the first announcement counts. `null` without one                                              |
| `announcedBytes`      | The file size in that announcement, 0 to 4294967295. `null` without one                                                                                                                     |
| `startedMs`           | Milliseconds until the media started and the `RecordingDownload` was returned. `null` when it did not start                                                                                 |
| `endedMs`             | Milliseconds until the operation ended, at its media start, failure or cancellation. Unlike `elapsedMs` it leaves out the connect stage                                                     |
| `binaryDatagrams`     | Since 0.31.12, BINARY datagrams that reached the session, repeats and out-of-order ones included. `null` without counts                                                                     |
| `videoDatagrams`      | VIDEO datagrams that reached the session. A transfer sends its media as BINARY                                                                                                              |
| `staleDatagrams`      | BINARY datagrams dropped because their sequence number counted as already processed                                                                                                         |
| `queuedDatagrams`     | The largest number of BINARY datagrams that waited for an earlier sequence number                                                                                                           |
| `idleDatagrams`       | BINARY datagrams in sequence order that arrived while the session did not count the transfer as streaming                                                                                   |
| `unframedDatagrams`   | BINARY data that did not start with a message header, discarded by the parser                                                                                                               |
| `messageHeaders`      | BINARY message headers the parser read. Each above `binaryMessages` had not completed when the counts ended                                                                                 |
| `binaryMessages`      | Complete BINARY messages that reached media handling                                                                                                                                        |
| `videoFrames`         | BINARY video frames among those                                                                                                                                                             |
| `otherCommand`        | The command of the first BINARY message that media handling does not handle, 0 to 65535                                                                                                     |
| `discarded`           | `key_undecryptable` or `key_missing` when the session dropped the BINARY stream for its AES key                                                                                             |
| `signCode`            | The sign code of the first BINARY video frame, 0 to 255. Redacted to `null` on the opt-in recording route                                                                                   |
| `finishedBeforeStart` | Since 0.31.12. Whether the owner finished the transfer while the session still waited for audio, so the session started it with its video then. `null` without counts                       |
| `channelMoved`        | Since 0.31.12. Whether the announcement moved the transfer to another channel than the camera's. The download follows such a move. `null` without an announcement                           |

Some transfer readings. A `download_timeout` with `resultCode: null` got no
command result within the transfer's 40 s. A command that the owner
acknowledged without a result ends 30 s after the acknowledgement with -133 and
`download_rejected`, so this owner acknowledged the command late or not at all.
`endedMs` narrows that. The session sends no other command while one waits for
its acknowledgement, the cancel after 40 s included. A timeout that ended at
about 40 s most likely had its cancel answered, which shows the download
command was acknowledged. A session that closed at that moment for another
reason, such as a lost heartbeat, ends the same way without that proof. One
that ended at about 45 s reached the 5 s bound after the cancel: the download
command was never acknowledged, or the cancel got no answer.
With `resultCode: 0` and `announcedMs: null` the owner accepted the command but
did not announce the file. With an announcement and `startedMs: null` the file
was announced but its media did not start for the camera.

The counts tell where such media stopped. Each count is 0 to 99999.

- `binaryDatagrams: 0`: the owner sent no media as BINARY. `videoDatagrams`
  above 0 means media arrived as VIDEO instead.
- `staleDatagrams` or `queuedDatagrams` above 0: datagrams counted as already
  processed, or waited for an earlier sequence number.
- `idleDatagrams` above 0: datagrams arrived while the session did not count the
  transfer as streaming, and were dropped. Sending a cancel, such as the one at
  the deadline, ends that state, so datagrams after it count here too.
- `unframedDatagrams` above 0: data that did not start with a message header,
  discarded.
- `messageHeaders` above `binaryMessages` without a start: a message that had
  not completed when the transfer ended.
- `videoFrames: 0` with an `otherCommand`: the media came as another command.
- `videoFrames` above 0 with `discarded`: the session dropped the stream for its
  AES key. Such a frame does not start the transfer.
- `videoFrames` above 0 without `discarded` and without a start: the first frame
  came within about 3 s of the deadline, or the operation ended during the
  session's wait for audio. Before 0.31.12 a finish within that wait, or a
  start on a channel the announcement moved the transfer to, also left it
  unstarted.

A transfer without audio waits up to about 3 s for audio before it starts. Since
0.31.12 one that the owner finishes within that wait starts at the
finish with the video it received, with `finishedBeforeStart: true`. Before, it
ended unstarted and the download failed with `download_timeout`. With
`channelMoved: true` the session reported the transfer on the announced
channel, which the download follows since 0.31.12.

Every number is an integer. Times are bounded to one hour, counts of rows to
10000, a storage type to 99 and an announced size to 4294967295, and codes are
clamped to -999999 to 999999. The observation carries no
serial, DID, path, name or address. The vendored P2P session reports a database
reply it cannot dispatch with its inner command and result code only, never the
payload.

Some readings. A list that ends with `device_request_timeout` at `query` and
`answered: false` received no usable answer within 15 seconds. With
`ackCode: null` and no unhandled reply, no command result arrived for the query
within the page bound, so the device stayed silent. On a probe's answered page
`ackCode: null` says only that the session reported no command result before
the answer, which ends the probe. The command result and the answer arrive as
separate messages in no fixed order. A non-zero `ackCode` other
than -133 is the device's refusal. -133 is the session's own result. It reports
a device that kept answering 503 (failed to request) until the session gave up,
or a query without a command result 30 seconds after the device acknowledged
it, which is longer than a page bound.
`unknown_cmd` with an `unhandledResultCode` such as -6006 is an answer without
an inner command, and `parse_error` an answer the session could not parse.
Results of commands that were still pending when the operation began, such as
a late result of an earlier query on the same open session, are not counted.
Within one list, a page without a command result lets the next result of the
same command count for it, because results are matched in send order.
`history_rejected` at `validate` carries the database result in `remoteCode`
and `resultCode`.
`device_disconnected` at `query` is a session that closed while the query
waited. None of these values proves a cause on its own.

On an [experimental standalone](#experimental-standalone-cameras) owner the
recordings capability is unavailable with the reason
`standalone_recordings_unverified`. A thumbnail or download of one of its
records ends at `admission` with that code, with `owner: 'standalone'`, no pages
and no connection or device command. A download of a record with a cipher ID
ends with `recording_cipher_unavailable` first. `listRecordings` and
`recordingCalendar` stay owner-wide library calls without that gate. A consumer
that ignores the capability and calls them on a standalone owner still sends
10006 or 10008 to the camera, can wait 15 seconds for each page, and gets the
observation as for any other owner.

Observation only. Query payloads, page sizes, timeouts, error codes and the
session close after a failure are the same with and without these options.

## Events and Guard Mode

Call `startEvents(signal?)` after discovery. Events use Google FCM and Mega push
registration, plus device messages. Reconnect restores the push registration and
stored delivery IDs. `eventStatus` reports connectivity and delivery counters.
`standalonePushStatus` counts the pushes for experimental standalone cameras,
see [standalone events and push observation](#standalone-events-and-push-observation-0301).

Typed events are `auth`, `device`, `station`, `snapshot`, `event`,
`events-connection`, `live-stop`, `fault`, since 0.31.0 `accessory`, see
[HomeBase accessories](#homebase-accessories-0310), and since 0.31.3
`push-unrouted`, see [unrouted pushes](#unrouted-pushes-0313). A `station` event follows a
connection change, a station property change or a change of an observed mode. Detection events preserve supported
motion/person/ring semantics and recognized names when supplied by the device.
Deduplication correlates device/push copies and persists recent delivery hashes;
it does not manufacture missing names or detections. A detection is delivered
0.5 s after its first copy. Since 0.30.5
([ha-eufy-cam#252](https://github.com/keesmod/ha-eufy-cam/issues/252)) a push
copy is the same occurrence when it has the same type and either arrives over
another transport or carries the same identity (the `unique_id`, else the
event session), and both
event times, when present, agree within a second. A transport is the push
source, `local` or `cloud`, with the payload `type` and, since 0.31.3, whether
the client routed the push, see [unrouted pushes](#unrouted-pushes-0313). This holds while the first
copy is pending and up to 2 s after the first copy arrived. A copy with the
same key or identity is matched before a copy linked only by its transport.
When only the transport links a copy to an earlier copy without event time,
the copy must have occurred between 2 s before and 1 s after the earlier copy
arrived. That check compares the device's event time with the host clock. A
late copy that adds a person name, or a stronger recognition than every match,
is delivered as its own event. Distinct unmapped event codes stay distinct. Two
copies over the same transport with neither an identity nor a valid event time
merge while the first is pending.

For HomeBase 2, require `device.guardModeControl === true` and check
`(await client.getStationState(stationId)).availableModes` for the selected mode.
Only the signed-in owner on the admitted `h2-lan` route can change modes.
Shared accounts remain read-only. Discovery alone cannot authorize a command.
An expired Eufy account session prevents a change even if the HomeBase
is still connected locally. The session check returns `authentication_required`.
If the call shares an operation already in progress or waits in the queue,
the mode permission check can instead return `invalid_guard_mode`. Both
refusals happen before transmission and neither starts a new login.
After a send, a missing confirmation is still `guard_mode_unconfirmed`
and the station may have changed mode.

The client uses the station profile's writable modes, omits Off and includes
only named custom modes. Configure schedules, geofencing and custom rules in
the Eufy app first. Selecting a mode changes the station's security behavior.
This operation is independent of the playback opt-in and uses the existing
encrypted local session. The T8010 queue checks permission again directly
before sending one packet. It never retransmits the write. A timeout or a
failed request leaves the outcome unconfirmed. Read the actual state before
deciding what to do next. Home and Disarmed are
[confirmed on one T8010](MODEL_MATRIX.md#homebase-2-inventory).

`setGuardMode(stationId, mode, signal?)` accepts 0 (Away), 1 (Home), 2 (Schedule),
3–5 (Custom), 47 (Geofencing) or 63 (Disarmed). Since 0.31.0 it also accepts 6
(Off) on a HomeBase with an admitted keypad, see
[guard mode Off](ACCESSORIES.md#guard-mode-off). Every HomeBase now reads 6. Its result requires a matching
command acknowledgement and fresh device-reported Guard Mode. `commandSent`
is false if a fresh read already matches. A rejection, or a sent command
without confirmation, never causes an automatic retry. Read the device again
before deciding what to do next. A failure after the connection was requested
closes the session, except `connection_busy`, which leaves another caller's
attempt alone. Since 0.31.8 a read that fails before anything was sent gets one
new attempt, and a newer call replaces an older one, see
[silent HomeBase sessions](#silent-homebase-sessions-0318).

### Silent HomeBase sessions, 0.31.8

A HomeBase session can stay open, with heartbeats answered, while the HomeBase
answers no command ([ha-eufy-cam#349](https://github.com/keesmod/ha-eufy-cam/issues/349)).
Since 0.31.8 the client handles such a session as follows:

- Every new HomeBase session, also one that the vendored station reopens on its
  own after an unexpected close, asks for the station's state. Without any
  answer within 10 seconds the client closes the session and emits the `fault`
  `station_unresponsive`. A standalone owner gets the request without this check.
- `refreshStationState` closes the session when its read fails, so the next
  caller reconnects. A cancelled read leaves it open, and so does a read while a
  live view, a live start, a recording or a command holds the session.
- `setGuardMode` is bounded at 45 seconds in total. Each attempt reads the mode
  first (10 seconds) and sends a command only when the mode differs and at least
  5 seconds are left to confirm it (at most 20 seconds). When the first read
  times out or the session closes during it, nothing was sent. The client then
  closes the session, reconnects and starts one new attempt with a new read.
- A newer `setGuardMode` call for the same HomeBase replaces an older one,
  whatever its mode. The older call stops at once and fails with
  `guard_mode_superseded`. If it had sent its command, it closes the session
  first, which drops every queued or repeated copy. The newer call starts after
  the older one settled, so the older mode is never sent after the newer call
  arrived. A call refused as invalid replaces nothing.

| Code                                     | Sent | Meaning                                                                                    |
| ---------------------------------------- | ---- | ------------------------------------------------------------------------------------------ |
| `invalid_guard_mode`                     | No   | The HomeBase does not accept this mode.                                                    |
| `station_busy` or `connection_busy`      | No   | Another operation holds the session, or another caller is opening it.                      |
| `device_request_timeout`                 | No   | No answer, also after the one new attempt, or the 45-second bound left no time to confirm. |
| Another connection error, or `cancelled` | No   | The connection failed, or the caller's signal was aborted before the send.                 |
| `guard_mode_superseded`                  | Both | A newer call replaced this one. It may have sent its command before.                       |
| `guard_mode_rejected`                    | Yes  | The HomeBase refused the command with the code in `remoteCode`.                            |
| `guard_mode_unconfirmed`                 | Yes  | No acknowledgement and fresh read within the bound. The mode may still have changed.       |

A repeat after a sent but unconfirmed command is left out on purpose. The
45-second bound has no room for a reconnect, a read and a confirmed command
after the confirmation wait, and a repeat could undo a change made meanwhile in
the Eufy app, on a keypad or by a schedule.

### Unrouted pushes, 0.31.3

Since 0.31.3 ([ha-eufy-cam#283](https://github.com/keesmod/ha-eufy-cam/issues/283))
the client emits `push-unrouted` for every push that produced no detection event,
because the event filter refused it or it named no known camera. It leaves out
pushes for HomeBase accessories and experimental standalone owners, which
`accessoryObservation` and `standalonePushStatus` count, and a station push
without a camera detection code, such as a Guard Mode change. The record carries
no serial, DID, address, name, URL, path, timestamp or image:

| Field                  | Meaning                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `reason`               | `no_serial`, `unknown_device`, `camera_unavailable`, `owner_mismatch`, `unsupported_event` or `station_detection`, see `UnroutedPushReason` |
| `source`               | `cloud` for the Eufy push service, `local` for a push over an open device session                                                           |
| `model`                | the model code of the admitted camera that `device_sn` names, else null                                                                     |
| `station`              | how `station_sn` relates: `owner` of that camera, `device` when it equals `device_sn`, another admitted `station`, `unknown` or `missing`   |
| `pushType`             | the push `type`: the device type on a cloud push, the `msg_type` on a local push                                                            |
| `eventCode`, `msgType` | the push's `event_type` and `msg_type`                                                                                                      |

For HomeBase 2 cameras, optional `fields` lists only recognized normalized
field names for routing, timing and classification. It contains no values.
`rejection` identifies the first failed check. A security or camera push
naming only the T8010 yields `missing_camera`, never a camera detection.

Each integer is null when absent, not an integer or outside -1..99999. The client
emits one record per push without a rate limit, so a consumer that logs them
should bound that. An exception in a listener never changes how the push is
handled. Before the filters, a camera detection push that names an admitted
`T8404` as its own station goes to that camera's HomeBase 3 owner, as
[INDOOR.md](INDOOR.md#e10-events-0313) describes. The record shows the push
after that routing.

### Snapshot refresh observation, 0.31.3

The stored snapshot of a HomeBase camera comes from the HomeBase's latest event
rows. The client asks for them when `snapshot()` has no stored picture, 2
seconds after an accepted push, and the protocol layer asks once when a session
opens. For each row of an admitted camera with snapshot media, the client
downloads the picture at the row's HomeBase path, unless it already shows that
path. It never fetches a cloud path. A reply that is a JPEG of at most 5 MB for
the camera's current path becomes its snapshot. On a HomeBase 2 the client first applies
the size correction described under [recording previews](#recording-previews).

Since 0.31.3 ([ha-eufy-cam#293](https://github.com/keesmod/ha-eufy-cam/issues/293))
`client.snapshotRefreshStatus` counts each step, by the camera's inventory
model. It is synchronous, does no I/O, counts since the device transport was
created and is zero before. It carries no serial, DID, address, name, path,
timestamp or image. Counting never changes what the client queries, fetches or
shows.

| Field                                | Meaning                                                                                                                                                                                                              |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `replies`                            | Replies with result 0, by the query that asked: `push`, `request` (`snapshot()`) or `connect` (the session's own query, and any reply the client did not ask for)                                                    |
| `failedReplies`                      | Replies with another result. Their rows are not read                                                                                                                                                                 |
| `models[model].rows[trigger]`        | Per reply and camera: `no_row`, `homebase_path` (fetched), `unchanged_path`, `cloud_path_only`, `no_path`, `path_absent` (no HomeBase path field, so the protocol layer also drops the cloud path) or `invalid_path` |
| `models[model].eventCounts[trigger]` | Per row other than `no_row`, its `event_count` against the camera's previous row: `first`, `increased`, `unchanged`, `decreased` or `unavailable`                                                                    |
| `models[model].downloads`            | Per fetched path: `kept`, `not_jpeg`, `too_large`, `superseded` (a newer path was fetched first) or `no_reply` (nothing within 15 seconds)                                                                           |

Every key is always present. `models` has at most 16 models, then `other`, and
names an absent model `unknown`. Replies are matched to queries in the order
sent, the session's own query on connect included, at most four per station. A
query without a reply after 15 seconds is dropped, and a closed session forgets
its queries. A repeated request for the same path waits for one reply, 15
seconds from the last request.

## Preset moves, 0.30.3

`moveToPreset(cameraId, preset, signal?)` moves a camera to one of the four
presets saved in the Eufy app, for
[ha-eufy-cam#229](https://github.com/keesmod/ha-eufy-cam/issues/229). `preset`
is the wire index 0 to 3. The app labels its presets 1 to 4, so app preset 1 is
index 0. That mapping is not yet confirmed on hardware. The result is a
`PresetMoveResult` with `preset` and `elapsedMs`, the time from the send to the
HomeBase result.

Only the exact SoloCam S340 `T8170`, type 48, and since 0.31.14 the exact
Floodlight Cam E340 `T8425`, type 47, under a HomeBase 3 have this operation,
the `T8425` for
[ha-eufy-cam#431](https://github.com/keesmod/ha-eufy-cam/issues/431). It needs the same owner
admission as camera media: the actual `T8030` parent, the `T8030` serial prefix
and owner firmware at or above 2.0.9.7. The `presets` field of
[`getCameraCapabilities`](CAMERA_CAPABILITIES.md) reports it. Other pan/tilt
models, the standalone route, 360° rotation, saving, deleting or renaming
presets, preset names, the current position and move completion are not
provided. Since 0.31.13 both cameras have
[pan and tilt steps](#pan-and-tilt-steps-03113). A user reported moves working
on a `T8170`, see the
[model matrix](MODEL_MATRIX.md#reported-s340-preset-moves-2026-11-07). The
`T8425` has no hardware result yet.

The client sends one `CMD_DOORBELL_SET_PAYLOAD` with the nested preset command
6035 on the HomeBase's primary session, for both cameras the envelope that the
vendored code sends. A move fails with `station_busy` and is
never queued while a station command, a recording operation, a live start,
another camera's live stream or a stream that is stopping holds that session.
With the default `maxLiveStreamsPerStation` of 1, live view runs on the primary
session. Since 0.31.13 a move during the camera's own running live view goes on
that session next to the stream, as the Eufy app does, for
[ha-eufy-cam#430](https://github.com/keesmod/ha-eufy-cam/issues/430). Before it
failed with `station_busy`. No hardware result exists for a move during live
view. Above 1, every live stream runs on its own extra session and the primary
session stays free for a move.

| Code                                                    | Phase           | Meaning                                                            |
| ------------------------------------------------------- | --------------- | ------------------------------------------------------------------ |
| `operation_outside_hardware_scope`                      | Before the send | The camera is not admitted for preset moves.                       |
| `unknown_camera`, `unknown_station` or a stored failure | Before the send | As for other camera operations.                                    |
| `invalid_preset`                                        | Before the send | `preset` is not an integer from 0 to 3.                            |
| `station_busy`                                          | Before the send | Another operation holds the primary session.                       |
| `connection_busy` or another connection error           | Before the send | Another caller is opening the session, or the connection failed.   |
| `cancelled`                                             | Before the send | The signal was aborted before the send.                            |
| `preset_move_failed`                                    | Before the send | The protocol layer refused the command. Nothing was sent.          |
| `preset_move_rejected`                                  | After the send  | The HomeBase answered with the non-zero code in `remoteCode`.      |
| `preset_move_unconfirmed`                               | After the send  | No acceptance arrived. The camera may still have moved or move on. |

`preset_move_unconfirmed` carries `remoteCode` -133 or -134 when the session
itself gave up on the move. -133 means that no result arrived 30 seconds after
the HomeBase acknowledged the move, or that the session stopped after 10
re-sends. After a 503 (failed to request) answer only the limit of 10 re-sends
applies, as described below. -134 means that the move aged out of the session's
send queue. The session has then already dropped the move. Without
`remoteCode`, the client's own 40-second bound ran out, the session closed or
failed, or the signal was aborted after the send. The client then closes the
session, so no queued copy can be sent later. That also ends the camera's own
live stream on the session. The 40-second bound is longer than the session's
own 30-second wait for a result.

A failure before the send moved nothing. `connection_busy` leaves the other
caller's connection attempt as it is. The client sends a move once and never
replays it. The vendored session below can still send it again, as it does for
HomeBase 3 guard mode. Until the HomeBase acknowledges the move, the session retransmits
it about every 100 milliseconds and sends it again every 5 seconds. After a 503
answer it sends the move again at once, as a new command with a new sequence
number. It keeps the move marked as acknowledged, so it ignores the
acknowledgements of these re-sends. It retransmits about every 100
milliseconds and sends the move again as a new command every 5 seconds. Each
further 503 answer starts another re-send at once. This goes on until a result
arrives or the session gives up after 10 re-sends with -133, unless the
client's 40-second bound closes the session first. One call can therefore send
up to 10 more move commands. A preset is an absolute target, so a duplicate
sends the camera to the same position.

A result means that the HomeBase accepted the move. It never means that the
camera finished moving or reached the position. There is no position read and
no completion signal. A move creates no guarantee about motion events or
recordings.

## Pan and tilt steps, 0.31.13

`panTiltStep(cameraId, direction, signal?)` turns a camera one step `left`,
`right`, `up` or `down`, for
[ha-eufy-cam#430](https://github.com/keesmod/ha-eufy-cam/issues/430). The result
is a `PanTiltStepResult` with `direction` and `elapsedMs`, the time from the
send to the result of the camera's connection owner.

Only these exact profiles have the operation, on the routes below. The
`panTilt` field of [`getCameraCapabilities`](CAMERA_CAPABILITIES.md) reports it.

| Route                                                                      | Exact models and types                                                                      |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| HomeBase 3 and [experimental standalone](#experimental-standalone-cameras) | `T8410`/31, `T8410C`/31, `T8419`/10009, `T8W11C`/10008 or 10010                             |
| HomeBase 3 only, indoor and wired                                          | `T8411`/35, `T8414`/100, `T8416`/104, `T8417`/105, `T817L`/10031                            |
| HomeBase 3 only, outdoor and floodlight                                    | `T8170`/48, `T8171`/88, `T8172`/89, `T8173`/98, `T8425`/47, `T8426`/87, `T86P2`/111 (Wi-Fi) |

The HomeBase 3 must pass the [preset move owner checks](#preset-moves-0303).
Standalone requires `experimentalStandalone` and the camera as its own connection
owner. Other model/type pairs and routes, including unlisted model variants,
have no steps. The `T8410` gained HomeBase 3 steps in 0.31.15
([#488](https://github.com/keesmod/ha-eufy-cam/issues/488)). Version 0.31.18
adds the thirteen models beyond `T8410`, `T8170` and `T8425`
([#535](https://github.com/keesmod/ha-eufy-cam/issues/535)). These additions
have [software coverage](MODEL_MATRIX.md#pan-and-tilt-coverage-03118) only.

360° rotation, continuous movement, the step size, the current position and
move completion are not provided. Users reported steps working on a `T8170`,
see the
[model matrix](MODEL_MATRIX.md#reported-s340-steps-and-talkback-2026-12-07),
and on a `T8425` and a standalone `T8410`, see
[reported T8425 and standalone T8410 steps](MODEL_MATRIX.md#reported-t8425-and-standalone-t8410-steps-2026-12-08).

The command uses the adapted `Station.panAndTilt` from
bropat/eufy-security-client 4.1.1-1, commit
`d75e7996d4cbce3839a6075bed95b752ccc3ee43`, under the MIT license in
[NOTICE.md](../NOTICE.md), with its default command value. It sends one
`CMD_DOORBELL_SET_PAYLOAD` (1700) on the camera's channel, with `rotate_type` 1
for left, 2 for right, 3 for up and 4 for down. Most models use the same
payload as the T8170:

```text
{"commandType":6030,"data":{"cmd_type":1,"rotate_type":1,"zoom":1}}
```

The T8410, T8410C, T8411, T8414 and T8426 use the default payload without
`zoom` on their admitted routes:

```text
{"commandType":6030,"data":{"cmd_type":1,"rotate_type":1}}
```

6030 is `CMD_INDOOR_ROTATE`. The session records the nested type, so the
result arrives as command 6030 on the camera's channel. On the standalone route
the camera is its own station, so the step goes on the camera's own channel and
the camera answers it itself. With a HomeBase 3, the HomeBase answers on
the camera's channel. Both payloads use the upstream step values. Rotate type 0, a 360° rotation, is never sent.

A step follows the session rules of a [preset move](#preset-moves-0303) on the
primary session of the camera's connection owner, including the camera's own
live view: it goes on the primary session next to that stream, and every other
holder of the session refuses it with `station_busy`. Another step or move for
the same owner is such a holder, so steps never queue behind each other.

| Code                                                    | Phase           | Meaning                                                             |
| ------------------------------------------------------- | --------------- | ------------------------------------------------------------------- |
| `operation_outside_hardware_scope`                      | Before the send | The camera is not admitted for pan and tilt steps on its route.     |
| `unknown_camera`, `unknown_station` or a stored failure | Before the send | As for other camera operations.                                     |
| `invalid_pan_tilt_direction`                            | Before the send | `direction` is not `left`, `right`, `up` or `down`.                 |
| `station_busy`                                          | Before the send | Another operation holds the primary session.                        |
| `connection_busy` or another connection error           | Before the send | Another caller is opening the session, or the connection failed.    |
| `cancelled`                                             | Before the send | The signal was aborted before the send.                             |
| `pan_tilt_step_failed`                                  | Before the send | The protocol layer refused the command. Nothing was sent.           |
| `pan_tilt_step_rejected`                                | After the send  | The owner answered with the non-zero code in `remoteCode`.          |
| `pan_tilt_step_unconfirmed`                             | After the send  | No acceptance arrived. The camera may still have turned or turn on. |

`pan_tilt_step_unconfirmed` carries `remoteCode` -133 or -134 when the session
itself gave up on the step, as described for preset moves. Without
`remoteCode`, the client closes the session, as after an unconfirmed move.

The client sends a step once and never replays it. The vendored session can
still send it again, with the same re-sends as a preset move, up to 10 more
copies of one call. Unlike a preset, a step is relative, so each copy can turn
the camera one more step in the same direction.

A result means that the connection owner accepted the step. It never means
that the camera finished turning. A user reported that the camera turns back to its
default view by itself some seconds after a preset move, see the
[model matrix](MODEL_MATRIX.md#reported-s340-preset-moves-2026-11-07). Whether
a step turns back the same way, and whether running live view keeps the camera
in place, is not known.

## Talkback, 0.31.13

`startTalkback(cameraId, signal?)` starts talkback through a camera's speaker,
for [ha-eufy-cam#434](https://github.com/keesmod/ha-eufy-cam/issues/434) and,
for the doorbells, the floodlight and the C220,
[ha-eufy-cam#431](https://github.com/keesmod/ha-eufy-cam/issues/431).
It resolves with a `TalkbackSession`. `write(frame)` sends one AAC ADTS frame to
the camera, `stop()` ends talkback, and `ended` resolves with a
`TalkbackStop`. A session takes AAC LC frames of 1024 samples, 16 kHz mono,
one frame per `write`. The vendored session numbers the frames and adds 64
milliseconds per frame to their timestamp, so the caller sends them in real
time. `write` returns false, and sends nothing, for anything that is not one
whole ADTS frame of at most 2048 bytes with AAC LC, 16 kHz, one channel and one
raw data block, and once the session ended.

Only the exact SoloCam S340 `T8170`, type 48, eufyCam 3 `T8160`, type 19, Video
Doorbell Dual `T8213`, type 91, Video Doorbell E340 `T8214`, type 94,
Floodlight Cam E340 `T8425`, type 47, and Indoor Cam C220 `T8W11C`, type 10010
or 10008, under a HomeBase 3 have this operation,
with the owner admission of [preset moves](#preset-moves-0303). The `talkback`
field of [`getCameraCapabilities`](CAMERA_CAPABILITIES.md) reports it. The
`T8160` is admitted so the maintainer bench can test the path. Other models, the
standalone route and talkback without live view are not provided. Talkback
through the bridge played speech on hardware for a `T8160` with 0.31.13-beta.4,
see the [model matrix](MODEL_MATRIX.md#t8160-talkback-on-the-maintainer-bench-2026-12-07),
and for a `T8213` with 0.31.13-beta.7, see
[T8213 talkback](MODEL_MATRIX.md#t8213-talkback-on-the-maintainer-bench-2026-12-09).
A user reported talkback from the companion card working on a `T8170`, see the
[model matrix](MODEL_MATRIX.md#reported-s340-steps-and-talkback-2026-12-07),
and another reported two-way talk working on a `T8214`, see
[reported T8214 talkback](MODEL_MATRIX.md#reported-t8214-talkback-2026-12-08).
The `T8425` and `T8W11C` have no hardware result yet.

Talkback needs the camera's own running live stream. The vendored station
refuses it otherwise, and so does the client, with `live_not_running`. It runs
on the session of that stream: the primary session with the default
`maxLiveStreamsPerStation` of 1, else the camera's extra session. One talkback
runs per client at a time, because the vendored session numbers the frames
with counters that every session of the process shares: a second start fails
with `talkback_busy`, also for another camera. The rule holds per client, so a
process that uses talkback runs one client. On the primary session
the start follows the camera command rule of [preset moves](#preset-moves-0303)
and fails with `station_busy` while another command or a recording holds it.
Commands, such as a pan or tilt step, can run during talkback.

For every model except the `T8160` the commands are the unchanged vendored
`Station.startTalkback` and `Station.stopTalkback` from
bropat/eufy-security-client 4.1.1-1, commit
`d75e7996d4cbce3839a6075bed95b752ccc3ee43`, under the MIT license in
[NOTICE.md](../NOTICE.md). For a `T8170` and a `T8214` they send one
`CMD_DOORBELL_SET_PAYLOAD` (1700) on the camera's channel with
`{"commandType":1001}` to start and `{"commandType":1002}` to stop, and the
session starts or stops talkback when the HomeBase answers. Upstream selects
that branch for the `T8214` through `isBatteryDoorbellDualE340`, before its
branch for other battery doorbells. For a `T8213`, `T8425` and `T8W11C` under a
HomeBase 3 they send `CMD_START_TALKBACK` (1005) to start and
`CMD_STOP_TALKBACK` (1006) to stop, each with the value 0 on the camera's
channel, and the session starts or stops talkback when the HomeBase answers.

For a `T8160` upstream sends no command: its session starts and stops talkback
by itself. On the maintainer bench a HomeBase 3 then acknowledged every audio
frame, but the camera played nothing. Since 0.31.13-beta.4 the client therefore
sends a `T8160` the same `CMD_START_TALKBACK` and `CMD_STOP_TALKBACK` as a
`T8425`, through the vendored session's own `sendCommandWithInt`. With these
commands a probe with its own client session made the bench camera play the
audio, see the
[model matrix](MODEL_MATRIX.md#t8160-talkback-on-the-maintainer-bench-2026-12-07). Every other model keeps the
vendored station's choice.

Each frame goes to the HomeBase as `CMD_AUDIO_FRAME` (1301) on the session's
video data channel. Upstream code is the only source for the other paths. A
start the HomeBase answers with 0 and acknowledged frames do not prove that
the camera plays the audio.

| Code                                                    | Phase           | Meaning                                                                              |
| ------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------ |
| `operation_outside_hardware_scope`                      | Before the send | The camera is not admitted for talkback.                                             |
| `unknown_camera`, `unknown_station` or a stored failure | Before the send | As for other camera operations.                                                      |
| `live_not_running`                                      | Before the send | The camera's own live stream does not run or is stopping.                            |
| `talkback_busy`                                         | Before the send | A talkback session runs on this client, or its start is still settling.              |
| `station_busy`                                          | Before the send | A command or a recording holds the primary session.                                  |
| `cancelled`                                             | Before the send | The signal was aborted before the send.                                              |
| `talkback_start_failed`                                 | Before the send | The protocol layer refused the start. Nothing was sent.                              |
| `talkback_start_rejected`                               | After the send  | The start's result carried the non-zero code in `remoteCode`.                        |
| `talkback_start_unconfirmed`                            | After the send  | No start within 10 seconds, the session's own timeout, a closed session or an abort. |
| `live_not_running`                                      | After the send  | The live stream ended during a start that still succeeded.                           |

The start's own result decides a refusal, never a talkback error event: the
session also reports a dropped audio frame that way. A live stream that ends on
an extra session closes that session, so the start then ends as
`talkback_start_unconfirmed`. After `talkback_start_unconfirmed` the camera may
still start talkback later. Without `remoteCode` the client closes the session,
which drops a start it still holds and ends the live stream on it. With -133 or
-134 the session already dropped the start, and the client stops the camera's
live stream. A new talkback can start only after the previous start settled. The
client sends the start and the stop once. The vendored session can repeat them
as it repeats a preset move, see [preset moves](#preset-moves-0303).

`stop()` waits up to 5 seconds for the stop's zero result. `ended` then resolves
with `{ confirmed: true, reason: 'stopped' }`. A refused stop, no result or a
failed session resolve it with `reason: 'unconfirmed'`, and the client stops the
camera's live stream, because the camera may still be in talkback mode. A
session that closes during the stop ends the live stream, so `ended` resolves
with `connection_lost`. When the live stream ends first, talkback ends without a
command, with `live_ended`, or `connection_lost` when its session was lost, and
the client clears the session's own talkback state. A session never outlives the
live stream, which has its own bound. The client sends every frame once. The
vendored session sends a frame up to 10 times, every 5 seconds until the
HomeBase acknowledges it, and then drops it with a talkback error, which ends
nothing.

## Floodlight light, 0.31.9

`setLight(cameraId, on, signal?)` switches the floodlight light of a camera on
(`true`) or off (`false`), for
[ha-eufy-cam#360](https://github.com/keesmod/ha-eufy-cam/issues/360). The result
is a `LightSwitchResult` with `on`, the state the HomeBase accepted, and
`elapsedMs`, the time from the send to the HomeBase result.

Only the exact Floodlight Cam E340 `T8425`, type 47, under a HomeBase 3 has this
operation. Since 0.31.14 the exact eufyCam E330 Professional `T8600`, type 24,
has it there too, for its spotlight
([ha-eufy-cam#475](https://github.com/keesmod/ha-eufy-cam/issues/475)). Both
need the same owner admission as camera media: the actual `T8030`
parent, the `T8030` serial prefix and owner firmware at or above 2.0.9.7. The
`light` field of [`getCameraCapabilities`](CAMERA_CAPABILITIES.md) reports it.
Other floodlight and spotlight models, the standalone route, brightness,
motion-activated light, light schedules and the light enable setting are not
provided. Since 0.31.10 `Device.light` shows the light's last known state, see
[light state](#light-state-03110). A user reported on and off working on
hardware, see the
[model matrix](MODEL_MATRIX.md#reported-t8425-light-switch-2026-12-04). The
same user later reported the light state working, see
[reported light state](MODEL_MATRIX.md#reported-t8425-light-state-2026-12-05).
A `T8600` owner reported on and off working on hardware, see the
[model matrix](MODEL_MATRIX.md#reported-t8600-light-switch-2026-12-11).

The command is the unchanged vendored `Station.switchLight` from
bropat/eufy-security-client 4.1.1-1, commit
`d75e7996d4cbce3839a6075bed95b752ccc3ee43`, under the MIT license in
[NOTICE.md](../NOTICE.md). For a T8425 it sends one `CMD_DOORBELL_SET_PAYLOAD`
(1700) on the camera's channel with this payload, with `value` 1 for on and 0
for off:

```text
{"commandType":1400,"data":{"time":0,"type":2,"value":1}}
```

1400 is
`CMD_SET_FLOODLIGHT_MANUAL_SWITCH`. The session records the nested type, so the
HomeBase result arrives as command 1400 on the camera's channel. Upstream code
is the only source for `time` 0 and `type` 2. Whether the light stays on or
turns itself off after a while is unknown.

For a T8600 the same vendored method sends one `CMD_SET_FLOODLIGHT_MANUAL_SWITCH`
(1400) int-string command on the camera's channel, with value 1 for on and 0 for
off, the channel as sub value and the HomeBase's admin user id as text. That is
the form of the [camera switch](#camera-switch-03111) command. The HomeBase
result arrives as command 1400 on the camera's channel.

The client sends the command once on the HomeBase's primary session, under the
same rules as a [preset move](#preset-moves-0303), except that every live stream
on that session holds it. It fails with
`station_busy` and is never queued while a station command, a recording
operation, or a live start or stream on the primary session holds that session.
Another light command for the same HomeBase is such a station command, so a
newer command never waits behind an older one. With the default
`maxLiveStreamsPerStation` of 1, live view runs on the primary session, so a
light command during live view fails with `station_busy`. Above 1, every live
stream runs on its own extra session and the primary session stays free.

| Code                                                    | Phase           | Meaning                                                                   |
| ------------------------------------------------------- | --------------- | ------------------------------------------------------------------------- |
| `operation_outside_hardware_scope`                      | Before the send | The camera is not admitted for the light switch.                          |
| `unknown_camera`, `unknown_station` or a stored failure | Before the send | As for other camera operations.                                           |
| `invalid_light_value`                                   | Before the send | `on` is not a boolean.                                                    |
| `station_busy`                                          | Before the send | Another operation holds the primary session.                              |
| `connection_busy` or another connection error           | Before the send | Another caller is opening the session, or the connection failed.          |
| `cancelled`                                             | Before the send | The signal was aborted before the send.                                   |
| `light_switch_failed`                                   | Before the send | The protocol layer refused the command. Nothing was sent.                 |
| `light_switch_rejected`                                 | After the send  | The HomeBase answered with the non-zero code in `remoteCode`.             |
| `light_switch_unconfirmed`                              | After the send  | No acceptance arrived. The light may still have switched or switch later. |

`light_switch_unconfirmed` carries `remoteCode` -133 or -134 when the session
itself gave up on the command, as described for preset moves. The session has
then already dropped the command. Without `remoteCode`, the client's own
40-second bound ran out, the session closed or failed, or the signal was
aborted after the send. The client then closes the session, so no queued or
repeated copy can be sent later. A failure before the send switched nothing.

The client sends a command once and never replays it. The vendored session
can still send it again, with the same re-sends as a preset move, up to
10 more copies of one call. On and off are absolute values, so a copy sets the
same state. A light command holds the station until it settles, and an
unconfirmed command closes the session. A copy of an older command can
therefore never arrive after a newer one.

A result means that the HomeBase accepted the command. It never proves that the
light is on or off. Since 0.31.10 the accepted value becomes the camera's
`Device.light` until the HomeBase reports otherwise, see
[light state](#light-state-03110).

### Light report observation, 0.31.9

`client.lightReportStatus` counts the light reports that arrive on the primary
sessions, as a `LightReportObservation`. Extra live sessions are not counted. It
is synchronous, does no I/O, counts since the device transport was created and
is zero before that. It stores no serial. The counts only show whether and where
a HomeBase reports the light. They never settle a light command, which waits for
its own command result. Since 0.31.10 a report whose HomeBase and channel name
exactly one camera, a light camera, also sets its `Device.light`, see
[light state](#light-state-03110).

`routes` has one entry per route. `data` is the light message (P2P 1400),
`camera_info` a parameter 1400 in the HomeBase's device information
(`CMD_CAMERA_INFO`) and `hub_notify` a parameter 1400 in a hub notify update (P2P
1829). Each route has these counts:

| Field      | Meaning                                                                                                                                                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `targets`  | By the device that the report's HomeBase and channel name: `light_camera` (a camera whose exact profile has the light switch, also while it is unavailable), `other_camera` (another camera of that HomeBase) or `no_camera` |
| `values`   | By the reported value: `on`, `off`, or `other` for a value that reads as neither                                                                                                                                             |
| `channels` | By channel number. At most 16 channels per route, then `other`                                                                                                                                                               |

A parameter reads as on for 1 or true and as off for 0 or false. On the `data`
route the session already reads the first byte as on when it is 1 and as off
otherwise, so `other` stays 0 there. The client requests the device information
when a session opens, when it reads the guard mode, in the accessory round and,
since 0.31.11, every minute for an owner with a camera on its
[camera switch](#camera-switch-03111) route. A `camera_info` count therefore shows that a reply carried the parameter, not
that the light changed.

On 2026-12-05 a user reported that a T8425's `Device.light` follows a change
made in the Eufy app and by motion, see the
[model matrix](MODEL_MATRIX.md#reported-t8425-light-state-2026-12-05). That
needs a report on the camera's own channel. Which route carries it is unknown.
The route counts show it.

### Light state, 0.31.10

`Device.light` is the floodlight light's last known state, `true` for on and
`false` for off, for
[ha-eufy-cam#388](https://github.com/keesmod/ha-eufy-cam/issues/388). Only a
camera whose exact profile has the light switch, the T8425 and since 0.31.14 the
T8600, has the field, also while its switch is unavailable. Every other device leaves it out.
Discovery rows, from `discoverDevices` and `listDevices`, always give `null`,
because the client never reads the parameter 1400 of the cloud inventory as the
state. Only `getDeviceState` and the `device` event carry a known state. A
consumer that replaces its rows after a new discovery reads `getDeviceState`
for each light camera, so a known state does not turn unknown.

Whichever of these comes last sets it:

| Source                                                                                                                                                                                    | Value                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| A light report on a primary session, on any route of the [observation](#light-report-observation-0319)                                                                                    | The reported on or off                      |
| A `setLight` the HomeBase accepted                                                                                                                                                        | The accepted value                          |
| A `setLight` that ends with `light_switch_unconfirmed`, unless a light message or hub notify came after its send and no device information reply changed the value after the last of them | `null`, because the light may have switched |

A report sets the state only when its HomeBase and channel name exactly one
camera, and that camera has the light profile. A report on another channel, on a
channel that two cameras share, or with a value that reads as neither on nor
off changes nothing. When one update carries several values for the camera, the
last one wins, as the vendored Station merges a reply. The client emits a
`device` event when the value changes. On the device information route the
vendored camera can emit a `device` event with the previous value just before
that one, so use the latest event. A rejected or refused command leaves the
value. So does a session that closes while no light command waits for its
result, so after a long disconnection the value can be older than the light. A
close during a command ends it unconfirmed, see above. Only a light message or a
hub notify after the send keeps the value then. A device information reply after
the send can still answer a request from before it, so it does not, and when it
changes the value it ends what an earlier light message or hub notify kept. The
client requests the device information when a session opens, so a HomeBase that
includes the parameter there sets the state soon after a restart. A camera that a new
discovery replaces, for example because its owner or channel changed, starts
unknown again.

Reading the state sends nothing. Upstream bropat/eufy-security-client 4.1.1-1,
the source of the vendored code, maps the light message and the parameter to the
camera on that channel in the same way. It leaves this out for the battery
doorbell type 94, the Video Doorbell E340 `T8214` in the
[model matrix](MODEL_MATRIX.md), because on a HomeBase its light message names
channel 0 instead of its own channel. A light camera on channel 0 of such a
HomeBase could therefore take that message as its own. On 2026-12-05 a user
reported that the state follows a change made in the Eufy app and by motion on
a HomeBase 3, see the
[model matrix](MODEL_MATRIX.md#reported-t8425-light-state-2026-12-05). Which
route carries it is unknown.

## Device settings, 0.31.19

Read `(await client.getDeviceState(cameraId)).settings` or
`(await client.getStationState(stationId)).settings` and follow subsequent
device and station events. The optional array belongs to that state only.
Discovery rows do not include it. Replace it on every update. Settings are
experimental on [eligible models](MODEL_MATRIX.md#device-settings-03119).

Each `DeviceSetting` has a stable `key`, a `type`, a `value` and a boolean
`writable`. Use a boolean for a `switch`, an integer within the inclusive
`min` and `max` at the reported `step` for a `number`, or one of the exact
string IDs in `options` for a `select`. A `time` uses the device's local
24-hour clock, with exactly two digits each for hours and minutes, such as
`"08:05"`. A `sensor` is read-only. Missing or
unrecognized readings do not have a default. A `null` value is unknown.

```ts
const { settings } = await client.getDeviceState(cameraId);
const clip = settings?.find((row) => row.key === 'recording_clip_length');
if (clip?.type === 'number' && clip.writable && clip.min <= 30 && clip.max >= 30) {
  await client.setDeviceSetting(cameraId, clip.key, 30);
}
```

`setDeviceSetting(id, key, value, signal?)` resolves after the HomeBase
accepts every part, or immediately for an unchanged setting. This is not a
physical read-back. The next local report takes precedence, even if it
repeats the previous reading. The client requests fresh camera information
after acceptance. In custom recording mode the clip length, retrigger
interval and early stop controls unlock after the camera reports that mode.
Editing a shared value such as a radar sector or a detection category needs
a complete local reading on this connection. Wait for a new report before
editing another member of that group. Keep at least one detection category.
If a channel is ambiguous or a notification is truncated, wait for a fresh
report. Only a result for the addressed channel acknowledges a command.

On the T8213, `package_guarding` requires its own switch reading (2709).
A full camera report can supply a boolean, 0 or 1, or the exact text
`true`, `false`, `0` or `1`. Short HomeBase notifications (1829) accept
the same numbers and strings. A JSON boolean in a short notification
makes the reading unavailable. A fresh valid report restores it.
Neither `delivery_guard` (2723) nor the two times (2711) sets this switch.

Writes require a current owner account, or an explicit matching administrator
grant on both the T8030 and target. After signing in again, refresh discovery
before changing settings or switching a T8213. The settings of a camera
reported offline or disabled are read-only. You can still turn a supported
camera back on with `setEnabled`. Use an open encrypted LAN connection.
An active stream or recording operation can yield `station_busy`. A missing
grant or unsupported control yields `unsupported_setting`, an invalid choice
or range yields `invalid_setting`, and an explicit refusal yields
`setting_rejected`. A cancellation, lost connection or
`device_request_timeout` can leave a change uncertain. Do not retry
automatically. Check the next device report. A two-part LED change can have
partially succeeded.

Storage sensors `storage_total`, `storage_used` and `storage_free` describe
internal media in MiB. The corresponding `disk_*` keys describe a separate
SATA disk. An eligible T8030 or T8010 gets a storage query on an idle
encrypted session at most once per ten minutes per connection.

A local `rtspEndpoint` can appear on the camera while `rtsp_stream` is
enabled if the camera reports a matching private LAN host. Its only fields
are `host`, `port` and `path`. It does not contain credentials. Treat the
address as private and discard it on disconnect.

## Camera switch, 0.31.11

`setEnabled(cameraId, enabled, signal?)` switches a camera itself on (`true`) or
off (`false`), as the camera switch in the Eufy app does, for
[ha-eufy-cam#396](https://github.com/keesmod/ha-eufy-cam/issues/396). The result is an
`EnableSwitchResult` with `enabled`, the state its connection owner accepted,
and `elapsedMs`, the time from the send to that result.

Only these exact profiles have the operation, on the routes below. The
`enable` field of [`getCameraCapabilities`](CAMERA_CAPABILITIES.md) reports it.

| Route                                          | Models and types                                            | Admission                                                                                                               |
| ---------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| HomeBase 3                                     | `T8114-Z`/9, `T8160`/19, `T8213`/91, `T8214`/94, `T8425`/47 | The same owner admission as camera media: the actual `T8030` parent, its serial prefix and firmware at or above 2.0.9.7 |
| HomeBase 3                                     | `T8400`/30, `T8410`/31                                      | The same owner admission, and four-part numeric camera firmware at or above 2.3.1.0                                     |
| [Standalone](#experimental-standalone-cameras) | `T8400`/30, `T8410`/31                                      | The camera on the experimental standalone route, with `experimentalStandalone`                                          |

For the battery Video Doorbell Dual `T8213`, 0.31.19 requires a switch
reading, a unique camera channel and the same account privileges as device
settings. The command needs an open encrypted HomeBase 3 connection and
checks the grant again before sending. A new connection must confirm the
previous switch state, even if it is unchanged. An ambiguous switch
reading keeps settings read-only until a valid report arrives. A newer
device report takes precedence over the acknowledgement. This path is
software-tested only.

The `T8400` and `T8410` under a HomeBase 3 are admitted since 0.31.15, for
[ha-eufy-cam#488](https://github.com/keesmod/ha-eufy-cam/issues/488), whose
reporter moved both from the standalone route to a HomeBase 3. Below camera
firmware 2.3.1.0 the vendored command would send `CMD_DEVS_SWITCH` with the
standalone values, where 1 means on, while a HomeBase 3 reads 1 as off, so such
a camera is refused. A HomeBase 3 profile on the standalone route and every
other model are refused with `operation_outside_hardware_scope` too.

The command is the unchanged vendored `Station.enableDevice` from
bropat/eufy-security-client 4.1.1-1, commit
`d75e7996d4cbce3839a6075bed95b752ccc3ee43`, under the MIT license in
[NOTICE.md](../NOTICE.md). For the `T8114-Z`, `T8160`, `T8213`, `T8214` and `T8425`, and
on the standalone route, it sends one `CMD_DEVS_SWITCH` (1035) with the camera's
channel and the account's administrator user ID, and the result arrives as
command 1035 on the camera's channel. Under a HomeBase 3 the value is inverted: 1
switches the camera off and 0 switches it on. On a standalone indoor camera 1
switches it on and 0 off. A standalone session that continued without a command
key sends it unencrypted, see
[experimental standalone cameras](#experimental-standalone-cameras).

For a `T8400` or `T8410` under a HomeBase 3 the vendored command wraps the
privacy command `CMD_INDOOR_ENABLE_PRIVACY_MODE_S350` (6250) in one
`CMD_SET_PAYLOAD` (1350) on the camera's channel, with the same inverted value:

```text
{"account_id":"<admin user id>","cmd":6250,"mChannel":2,"mValue3":0,"payload":{"switch":1}}
```

`switch` 1 switches the camera off and 0 switches it on. The session records the
nested type, so the result arrives as command 6250 on the camera's channel.
Upstream code is the only source for this envelope. No hardware has answered it
through this client.

The command follows the rules of the [floodlight light](#floodlight-light-0319)
on the primary session of the camera's connection owner, which is the camera
itself on the standalone route. It fails with `station_busy` and is never queued
while a station command, a recording operation, or a live start or stream on
that session holds it, so with the default `maxLiveStreamsPerStation` of 1 it
fails during live view. The client sends it once and never replays it. The
vendored session can repeat it, but on and off are absolute values. An
unconfirmed command without `remoteCode` closes the session, so a copy of an
older command never arrives after a newer one.

| Code                                                    | Phase           | Meaning                                                                    |
| ------------------------------------------------------- | --------------- | -------------------------------------------------------------------------- |
| `operation_outside_hardware_scope`                      | Before the send | The camera is not admitted for the camera switch on its route.             |
| `unknown_camera`, `unknown_station` or a stored failure | Before the send | As for other camera operations.                                            |
| `invalid_enable_value`                                  | Before the send | `enabled` is not a boolean.                                                |
| `station_busy`                                          | Before the send | Another operation holds the primary session.                               |
| `connection_busy` or another connection error           | Before the send | Another caller is opening the session, or the connection failed.           |
| `cancelled`                                             | Before the send | The signal was aborted before the send.                                    |
| `enable_switch_failed`                                  | Before the send | The protocol layer refused the command. Nothing was sent.                  |
| `enable_switch_rejected`                                | After the send  | The connection owner answered with the non-zero code in `remoteCode`.      |
| `enable_switch_unconfirmed`                             | After the send  | No acceptance arrived. The camera may still have switched or switch later. |

### Camera state, 0.31.11

`Device.enabled` is whether the camera is on, `true`, or off, `false`. Only a
camera whose exact profile has the camera switch has the field, also while the
switch is unavailable. It is `null` while unknown and when the camera is not on
its profile's route. Every other device leaves it out. The availability field
does not show it: a HomeBase 3 keeps reporting a camera that is off as online.

The state is the camera's enabled parameter: 1035 under a HomeBase 3, where 0
reads as on and 1 as off, and the open-device parameter 2001 on the standalone
route, where true reads as on and false as off, the form the vendored property
reads. No hardware has shown that parameter, so a number there stays unknown.
For a `T8400` or `T8410` under a HomeBase 3 it is the privacy parameter 6250,
read like 1035. A vendored comment says a HomeBase 3 keeps the state there for a
camera switched only with the wrapped command and leaves 1035 stale, while the
vendored property of these cameras still reads 1035. No hardware has shown either
parameter for these cameras to this client. Any other value is unknown too.
Whichever of these comes last sets it:

| Source                                                                                  | Value                       |
| --------------------------------------------------------------------------------------- | --------------------------- |
| The parameter in a device information reply (`CMD_CAMERA_INFO`) of the connection owner | The reported on or off      |
| A `setEnabled` that the connection owner accepted                                       | The accepted value          |
| A `setEnabled` that ends with `enable_switch_unconfirmed`                               | `null` until the next reply |

Discovery rows from `discoverDevices` and `listDevices` carry the cloud
value. For the T8213, `getDeviceState` and device events give `null`
until the HomeBase confirms the switch on this connection. The other
models use the cloud value until their first local reading or command.
A HomeBase 3 sends no report of its own after a switch, also
not to its other sessions when another client, such as the Eufy app, switches
the camera. Its device information carries the parameter for every camera on
every reply, also without a change. The client requests it when a session
opens, when it reads the guard mode and in the accessory round. Since
0.31.11 it also requests it every 60 seconds on each open session of a
connection owner with a camera on its camera switch route, except while a
command, a recording operation, or a live start or stream on that session holds
it. On the bench a HomeBase 3 answered within 0.1 s, which suggests that it
answers from its own state without waking a camera, see the
[model matrix](MODEL_MATRIX.md#t8160-camera-switch-2026-12-06). A change made elsewhere, such as in the Eufy app,
should therefore show within about a minute. On the bench a `T8160` followed a
change made through a second HomeBase session after 12 and 31 seconds, see the
[model matrix](MODEL_MATRIX.md#t8160-camera-switch-follow-up-2026-12-06). A
change in the Eufy app itself was not tested on the bench. The owner of the six
models reported that the state follows the Eufy app, without models or a delay,
see the [model matrix](MODEL_MATRIX.md#reported-camera-switch-follow-up-2026-12-06). A rejected or refused command leaves the
state. A reply whose parameter reads as neither on nor off makes it `null`,
because the camera may have changed in a form the client cannot read. A reply
on a channel that two cameras of one owner share sets neither of them, as for
the light. A camera that a new discovery replaces, for example
because its owner or channel changed, starts again from its cloud parameter.
Reading the state sends nothing.

On 2026-12-06 a HomeBase 3 on firmware 3.8.9.4 accepted the vendored command
for a T8160 off in 0.8 s and on in 3.2 s, and its device information and the
cloud inventory then showed the parameter 1035 as 1 and 0, see the
[model matrix](MODEL_MATRIX.md#t8160-camera-switch-2026-12-06). The same day
`setEnabled` itself switched that camera off and on through the bridge and Home
Assistant, see
[through Home Assistant](MODEL_MATRIX.md#t8160-camera-switch-through-home-assistant-2026-12-06).
The other profiles send the same command but have no hardware result. Whether a
standalone indoor camera accepts the command and reports the parameter 2001 is
unknown.

## Errors and shutdown

Catch `EufyError` and use its stable `code`; `remoteCode` is an optional numeric
device/service result. Do not log session contents or upstream objects.

Await `shutdown()` (alias `close()`) to stop owned media, close device and event
transports and flush sessions. Shutdown is idempotent. A closed client cannot
be reopened; construct another client with the same session store.

## Home/Tuya mower profile, 0.3.1

`EufyClient({ mowers: { credentials, sessionStore } })` now uses the independent
Home/Tuya adapter. `home.requestTimeoutMs` bounds each request, default 15000 ms.
`home.fetch` injects a trusted private HTTP transport for synthetic tests. Existing
custom `adapter` factories retain precedence. Omitting the mower module makes
no Home/Tuya request.

Call `await client.mowers.connect()` explicitly, then
`await client.mowers.discover(signal)`. Results are copied `MowerDevice` values:
`{ id, kind: 'mower', model: 'E15', productCode: 'T2880' }`. The ID is opaque and
account-scoped. It is stable only while the same private identity salt is kept.
No local key, real device identifier, user name, token or SDK object is returned.

Discovery does not log in, refresh or replay a failed request. On
`authentication_required`, the caller decides when to call `connect()` again.
Unknown regions or unapproved regional hosts report `mower_region_unsupported`.
A mismatched cloud/device binding reports `mower_binding_unavailable`.
Concurrent discovery reports `mower_discovery_busy`. Neither operation issues
physical commands. The EU E15 authentication, discovery and private key binding are independently
validated. This does not establish command, telemetry or map support. Other
regions have synthetic coverage only.

## Portable map acquisition

`PortableMapAcquisition` owns one bounded read-only acquisition session for one
verified mower binding. It accepts private `MapSessionProvisioning`, exposes
copied `lastComplete` transport files and supports `acquire`, `disconnect`,
`shutdown` and `clearLastComplete`. This independent adapter uses Node built-ins
and preserves the existing camera and mower module interfaces. See the
[full contract, bounds and feature evidence](MAP_ACQUISITION.md).

## Decoded mower map geometry, 0.18.0

`decodeMowerMapSnapshot` turns one `lastComplete` snapshot into read-only
geometry: `map` with identity, grid, bounds, station pose, region boundaries,
obstacles, forbidden zones, walls, tunnels, required and pass-through zones,
`cleaningPath` with point kinds and end pose, and the display-only
`navigationPose`. `decodeMowerMapFile`, `decodeMowerPathFile` and
`decodeMowerPoseFile` decode one file each. Every file decodes independently,
none of the functions throws on malformed input, faults name the reason, byte
offset and message path, unknown enumeration values keep their code and
undecoded field numbers are listed. Integers stay integers and nothing is
selectable or editable. See the
[field semantics, confirmation levels and provenance](MAP_GEOMETRY.md).

## Accumulated cleaning-path history, 0.18.0

`MowerPathAccumulator` merges the decoded cleaning paths of successive
acquisition snapshots into one ordered `MowerPathHistory` per map identity and
generation. `merge` takes the `MowerMapGeometry` of each snapshot in receipt
order and reports `started`, `extended`, `unchanged`, `empty` or `rejected`
with a reason. Every segment records the acquisition revision and `receivedAt`
it came from, the end pose and the path kind follow the latest history or
complete path, point kinds stay unchanged, a `realtime` path never replaces
established points, and empty, malformed, duplicate and out-of-order inputs
leave the history untouched. A changed identity or generation and a diverging
history path start a new history and return the previous one. Histories are
frozen plain data, `history` returns the current one and `clear` drops it.
See the [merge rules and confirmation levels](MAP_GEOMETRY.md#accumulated-cleaning-path-history).

## Read-only local mower session, 0.13.0

`client.mowers.openLocalSession(id, { host, port?, timeoutMs? }, signal?)` opens one
authenticated Tuya LAN protocol 3.5 session to one discovered E15 and returns a
`MowerLocalSession`. `id` is the opaque ID from `discover()`. The private local key
is borrowed from the verified cloud binding only while the session key is
negotiated and is erased afterwards. Consumers never receive or store the local
key. Discovery must have succeeded on the same connected module, otherwise the
call reports `authentication_required` or `mower_binding_unavailable`. A custom
adapter without the private binding capability reports `mower_protocol_unavailable`.

```ts
const [mower] = await client.mowers.discover();
const session = await client.mowers.openLocalSession(mower.id, { host: '192.0.2.10' });
try {
  const snapshot = await session.queryStatus();
  // snapshot.dps holds raw data points exactly as reported. Do not log them.
} finally {
  await session.disconnect();
}
```

The session is read-only. `queryStatus(signal?)` sends one status query and
returns a copied `MowerDpSnapshot` with `source: 'local-tuya-3.5'`, `observedAt`
as the local ISO 8601 receipt time and `dps`, the raw data points as the device
reported them. No data point is interpreted, written or refreshed, and this API
has no command or setting. `queryTelemetry()` decodes that same query response. Snapshot
values can contain private data, so consumers must not log them.

`connected` reports whether the negotiated socket is still open. `closed`
resolves with a `MowerLocalSessionEnd` once the socket has closed and all owned
resources are released. `disconnect()` is idempotent and resolves after actual
closure. Module `shutdown()` closes every open session with `shutdown` and awaits
that closure. An open session no longer depends on the cloud session, so it
survives cloud expiry and a later `discover()`. Opening a new session requires a
connected module with current discovery bindings.

One session runs one operation at a time, without retry, reconnect or automatic
polling. `timeoutMs` bounds connecting plus key negotiation, and separately each
query, default 5000 ms and at most 60000 ms. The device closes a connection that
stays silent for about 30 seconds, so poll one open session at a shorter interval
or open a session per poll. Errors are `EufyError` codes: `mower_invalid_options`,
`mower_local_key_invalid`, `mower_local_unreachable`, `mower_local_authentication_failed`,
`mower_local_protocol_error`, `mower_local_rejected`, `mower_local_binding_mismatch`,
`mower_local_disconnected` and `mower_local_busy`, plus the existing
`request_timeout`, `request_aborted` and `client_closed`. A wrong local key usually
appears as `request_timeout` or `mower_local_disconnected` while opening, because
the device cannot authenticate the first frame. After any failure other than a
device rejection the session is closed and must be opened again.

The protocol facts, their public sources and the independent reproduction are in
[Mower transport provenance](MOWER_TRANSPORT_PROVENANCE.md). The
[2026-09-16 E15 receipt](research/E15_TELEMETRY_OBSERVATION_2026-09-16.md)
adds live query and cleanup evidence on firmware 6.9.28 to the synthetic tests.

## Spontaneous mower reports, 0.13.0

`session.receiveReport(signal?)` waits for one authenticated command-8 device
report. It returns `MowerDpReport`, a snapshot with `kind: 'device-report'` and
the frame's `sequence`. It never substitutes a query response, cloud cache or
previously merged data points. Report counters may be zero or independent of
request counters, so they are not request acknowledgements.

```ts
const session = await client.mowers.openLocalSession(mower.id, {
  host: '192.0.2.10',
  timeoutMs: 20_000,
});
try {
  const report = await session.receiveReport(signal);
  // This is full-frame arrival time, even if the report waited before consumption.
  const ageMs = Date.now() - Date.parse(report.observedAt);
  if (ageMs >= 0 && ageMs < 5_000) {
    const telemetry = decodeMowerTelemetry(report, { schema: session.schema });
    // Only this report's data points are decoded. Missing values remain missing.
  }
} finally {
  await session.disconnect();
}
```

The session timeout bounds each read. Cancellation, timeout and client shutdown
close the connection. A command-9 transport heartbeat is sent every 10 seconds
only while a report read is pending. It changes no data point and does not
request a refresh. There is no reconnect, report replay or background poll.
One read or query owns the session at a time.

Incoming complete frames retain their arrival time in a queue bounded to 32
frames and 128 KiB including partial input. A slow consumer that exceeds either
bound loses the session with a protocol error instead of silently losing data.
`observedAt` proves receipt, not when the device measured a field. A report can
be partial. Do not mark an older absent field fresh by merging it into a newer
report. A status query can discard intervening reports while waiting for its
reply, so use successive `receiveReport()` calls when observing transitions.

The permitted protocol sources and owned-device observations are recorded in
[the report receipt](research/E15_ACTIVITY_REPORTS_2026-09-16.md).

## Typed mower telemetry, 0.13.0

`session.queryTelemetry(signal?)` runs one status query and returns a
`MowerTelemetry`: `source`, `observedAt`, the four typed fields `status`,
`battery`, `progress` and `network`, `fields` with every reported data point
typed by the device's own declared schema, and the raw `dps` copy.
`decodeMowerTelemetry(snapshot, { schema?, definitions? })` is the same pure
decoder for a snapshot you already hold. `session.schema` is a copy of the
declared data points from discovery, or `undefined` when the cloud supplied none.

```ts
const telemetry = await session.queryTelemetry();
if (telemetry.battery.state === 'reported') console.log(telemetry.battery.value.percent);
// telemetry.fields['8'] carries the E15 battery's declared code, type, unit and validity.
```

A typed field is `reported` only from a `confirmed` definition and a value that
conforms to both the definition and the device declaration. Otherwise it is
`missing`, `invalid` or `unconfirmed`. Nothing is inferred from age or absence.
The E15 defaults report battery percentage, the observed `Wifi` network kind
and `network.value.signalPercent` from independently observed definitions.
`signalPercent` is a 0 to 100 percentage and is not converted to dBm. Status
reports `mowing`, `paused` or `returning` from the confirmed DP 107 payloads,
and since 0.22.0 from the mission status, which adds the app's other mowing
missions and `idle` for a message without a mission,
mowing progress remains `unconfirmed`, and unobserved network enum values are
rejected. Consumers with their own confirmed evidence pass `definitions`,
or `[]` to disable the defaults. See
[typed mower telemetry](MOWER_TELEMETRY.md) for the definition format, levels,
schema provenance and remaining acceptance.

### Raw wire payloads, 0.13.0

`parseMowerWirePayload(value)` decodes one raw data-point value from base64 into
wire records without assigning meaning. It returns `shape: 'fields'` with
`number`, `wire` and `value` per record, `shape: 'default'` for the observed
empty or single-zero-byte payload, or `shape: 'malformed'` with a `reason`. It
is bounded to 256 bytes and 32 records and never throws. The decoder attaches
the same result as `fields[dp].wire` for data points named by a `wire`
definition, today DP 107 `robot_status` on the E15.

```ts
const telemetry = decodeMowerTelemetry(report, { schema: session.schema });
const wire = telemetry.fields['107']?.wire;
if (wire?.shape === 'fields') {
  // Structural values only, for example [{ number: 1, wire: 'varint', value: 2 }, ...].
  // telemetry.status reports 'mowing' for this payload from the confirmed E15 registry.
}
```

The shipped DP 107 definitions are `confirmed` for `mowing`, `paused` and
`returning`. A `wire` definition reports its activity only when every listed
field matches, so the transitional first frame after a control and the
map-saving payload leave `status` `invalid` for that report. Since 0.22.0 the
mission status reports field 6 = 1 and the default payload as `idle`. See the
[DP 107 contract receipt](research/E15_ROBOT_STATUS_CONTRACT_2026-09-16.md),
the [reproduction receipt](research/E15_ROBOT_STATUS_REPRODUCTION_2026-09-19.md)
and the [mission status receipt](research/E15_MISSION_STATUS_SCHEMA_2026-09-25.md).

## Opt-in mower commands, 0.16.0 and 0.17.0

Physical control is off unless the client is constructed with
`mowers.commands`. The opt-in must be explicit and must name the consumer's
own stop route. An invalid opt-in fails construction with
`mower_invalid_options`. Without it `session.sendCommand()` reports
`mower_commands_disabled` before any frame is written.

```ts
const client = new EufyClient({
  mowers: {
    credentials,
    sessionStore,
    commands: {
      enabled: true,
      stopRoute: 'pause then return through this session, official app at hand',
      readBackMs: 10_000,
    },
  },
});
const session = await client.mowers.openLocalSession(mower.id, { host: '192.0.2.10' });
const outcome = await session.sendCommand({ kind: 'pause' });
if (outcome.end === 'reflected') {
  // A fresh DP 107 report decoded to `paused`. Nothing else counts as success.
}
```

`sendCommand({ kind, readBackMs? })` accepts `start`, `pause`, `resume`,
`stop` and `return`. It runs one fresh status query, returned as `before`,
decides the typed refusals on it, writes one declared boolean point, then
reads fresh reports back within the bound, default 10 seconds and at most 60.
The result carries `write`, `sentAt`, the device's frame `reply` when one
arrived, the first `acknowledgement` by a control-point or echo report, the
first matching `activity` from the confirmed DP 107 definitions or, for
`stop`, the first `payload` whose DP 107 records are exactly the map-saving
payload, every report received in `reports`, and `stage` with `end`. `stage` is `sent`, `acknowledged` or
`reflected`. `end` is `reflected`, `rejected`, `timed_out` or `report_limit`.
A timeout resolves rather than throws because the write already happened, and
the library never resends it. There is no `completed` and dock arrival is
never inferred.

An optional `onProgress` callback receives fresh observations while the
read-back runs: `{ kind: 'acknowledged', observedAt, sequence, dp }` once, as
in the outcome, and `{ kind: 'activity', observedAt, sequence, value }` for
every fresh DP 107 report that decodes to a confirmed activity. After a `stop`
on the owned E15 that is `returning` within a second, about 30 seconds before
the map-saving reflection ends the read-back. The callback is called
synchronously with frozen copies. Errors it throws are ignored. It cannot
change, end, retry or replay the command, and the outcome stays the only
result. A non-function `onProgress` is refused with `mower_command_invalid`.

Refusals before any write are `mower_command_invalid`,
`mower_command_undeclared`, `mower_command_evidence_missing`,
`mower_command_map_saving`, `mower_command_task_active` and
`mower_command_already_set`. `return` is written only from the stopped task,
DP 1 `switch_go` false with DP 118 at 100, the state in which the official app
offers Charge. On the owned E15 `stop` over DP 1 false ends the task and the
mower returns to the dock by itself, and `return` over DP 3 was ignored from
`paused` and from the stopped task, see the hardware acceptance in
[Opt-in mower commands](MOWER_COMMANDS.md). One
command owns the session, so a concurrent read reports `mower_local_busy`. Peer loss during
the read-back reports `mower_local_disconnected` and closes the session, which
the consumer must reopen deliberately. `client.mowers.commandsEnabled` and
`session.commandsEnabled` report the opt-in. The written points, their public
sources, the frame format and the remaining hardware acceptance are in
[Opt-in mower commands](MOWER_COMMANDS.md).

## Opt-in mower settings, 0.20.0

Setting writes are off unless the client is constructed with
`mowers.settings`, an opt-in separate from `commands`. An invalid opt-in fails
construction with `mower_invalid_options`. Without it `session.setSetting()`
reports `mower_settings_disabled` before any frame is written. Reading needs
no opt-in.

```ts
const client = new EufyClient({
  mowers: { credentials, sessionStore, settings: { enabled: true, readBackMs: 10_000 } },
});
const session = await client.mowers.openLocalSession(mower.id, { host: '192.0.2.10' });
const { settings } = await session.querySettings();
if (settings.mowHeight.state === 'reported' && settings.mowHeight.writable) {
  const outcome = await session.setSetting({ name: 'mowHeight', value: 45 });
  if (outcome.end === 'reflected') {
    // A fresh report carried DP 110 at 45. A restore is a second, deliberate call:
    await session.setSetting({ name: 'mowHeight', value: outcome.previous });
  }
}
```

`querySettings()` runs one status query and `decodeMowerSettings(snapshot,
{ schema })` decodes an existing snapshot without I/O. Each of `mowHeight`,
`volume`, `smartNoGoZones`, `sparseLawnOptimization`, `rainAutoReturn`,
`childLock` and `birdViewCapture` is `reported` with `dp`, `type`, `value` and
`writable`, plus `min`, `max`, `step` and `unit` for the two value settings,
or `missing` or `invalid`. `writable` requires the library's table and the
session schema, not the opt-in.

`setSetting({ name, value, readBackMs? })` writes only `mowHeight` (25 to 75
mm), `volume` (0 to 100 %), `smartNoGoZones` and `sparseLawnOptimization`. It
runs one fresh status query, returned as `before` with the current value as
`previous`, decides the typed refusals on it, writes one declared point in the
control frame of the commands, then reads fresh reports back within the
bound, default 10 seconds and at most 60. `stage` is `sent` or `reflected`.
`end` is `reflected`, `rejected`, `timed_out` or `report_limit`. The first
fresh report with the written value is `reflection`, the latest fresh report
with another value is `other`. A timeout resolves because the write already
happened, and the library never resends or restores it.

Refusals before any write are `mower_setting_invalid`,
`mower_setting_read_only`, `mower_setting_undeclared`,
`mower_setting_evidence_missing`, `mower_setting_map_saving` and
`mower_setting_already_set`. Rain and child protection, `rainAutoReturn` and
`childLock`, are read only in either direction, as is `birdViewCapture`. One
write owns the session like a command. `client.mowers.settingsEnabled` and
`session.settingsEnabled` report the opt-in. The data points, their permitted
sources and the pending hardware acceptance are in
[Opt-in mower settings](MOWER_SETTINGS.md).

Upgrade note: `MowerLocalSession` gains `settingsEnabled`, `querySettings()`
and `setSetting()`, and `MowerModule` gains `settingsEnabled`. A consumer that
implements these interfaces itself, for example in a test double, adds them.

## Mower cloud state

`client.mowers.queryCloudState(id, signal?)` reads DP 107 activity, the DP 108
charger contact and DP 155 work parameters from one discovered E15's
authenticated cloud device record. It makes one `tuya.m.device.get` request and
returns `MowerCloudStateReading`:

```ts
const reading = await client.mowers.queryCloudState(mower.id);
// source is 'cloud'. observedAt is receipt time, not device time.
if (reading.status.state === 'reported') {
  const activity = reading.status.value;
}
if (reading.charger.state === 'reported') {
  const atStation = reading.charger.connected;
}
if (reading.workParameters.state === 'reported') {
  const parameters = reading.workParameters.parameters;
}
```

`status` is `{ state: 'reported', value: MowerActivity }`, `{ state: 'missing' }`
or `{ state: 'invalid' }`. It shares the confirmed DP 107 decoder with local
telemetry. No activity is inferred from a task flag, battery value or absent
point. `idle` does not prove that the mower is docked.

`charger` is `{ state: 'reported', connected: boolean }`, `{ state: 'missing' }`
or `{ state: 'invalid' }`, since 0.27.0. It reads field 2 of DP 108, the
battery status message, which the official app decodes as its charger
connection. `connected` is true while the mower stands on its charging
station's contacts and false once it has left them. On the owned E15 it held
through a 29-minute rest in hibernation and through 20-minute stops on the
lawn, so it is the confirmed reading that separates a rest at the station from
a stop on the lawn. It does not replace `status`:
while the mower defogs in the station after a start, `status` is already
`mowing` and `charger` still connected, and on arrival `charger` connects
before `status` leaves `returning`. See the
[charger contact receipt](research/E15_CHARGER_CONTACT_2026-09-29.md).

`workParameters` retains the `MowerWorkParametersReading` contract below and has
the same `observedAt`. Each field keeps its own missing or invalid result.

All three fields are cloud cache values. The library knows when the response arrived,
not when the device last changed any value. Consumers own refresh policy and
expiry. Keep this source separate from local telemetry and never use it to
confirm a command or setting write. The reading exposes no raw data points,
device identifiers or credentials. No control opt-in is needed.

The module must be connected and the mower must have a current discovery binding.
The read uses the existing mower session, never logs in, retries, polls or writes.
Cancellation, shutdown, binding revocation and session expiry prevent a late
result. Authentication, binding, request and lifecycle errors match
`queryWorkParameters()` below. Custom adapters without the internal read
capability report `mower_protocol_unavailable`. Existing `queryWorkParameters()`
callers retain their return contract and still make one request per call.

## Mower work parameters, 0.23.0

`client.mowers.queryWorkParameters(id, signal?)` reads DP 155, the work
parameters of one discovered E15, from the Tuya cloud's device record through
the request discovery already makes. The E15's local status replies do not
carry DP 155. The result is a `MowerWorkParametersReading` with
`source: 'cloud'` and `observedAt`, the library's receipt time of the cloud
response. The cloud value is a cache, so it can be older than that time.

```ts
const [mower] = await client.mowers.discover();
const reading = await client.mowers.queryWorkParameters(mower.id);
if (reading.state === 'reported') {
  const { mowSpeed, bladeSpeed, direction } = reading.parameters;
  // Each field exists only when the value carried it. Nothing was written.
}
```

`state` is `reported` with `parameters` and `undecodedFields`, `missing` when
the record carries no DP 155, or `invalid` when its value does not decode. The
parameters are `mowHeight`, `mowSpeed`, `edgeDistance`, `direction`,
`mowSpacing`, `bladeSpeed` and `currentMowSpacing`, as the device's integers
and the app's enumeration names, with `{ unknown: number }` for an unnamed
enumeration value. `decodeMowerWorkParameters(value)` is the same pure decoder
for a base64 value you already hold. It returns `shape: 'decoded'` or
`shape: 'malformed'` with a `reason`, is bounded to 256 bytes, 64 records and
three nested messages, and never throws. Only DP 155 leaves the adapter. No
identifier, key or other data point of the record is returned.

Discovery must have succeeded on the same connected module, otherwise the
call reports `authentication_required` or `mower_binding_unavailable`. A
custom adapter without the capability reports `mower_protocol_unavailable`.
Cloud errors are `mower_request_failed`, `mower_invalid_response`,
`request_timeout`, `request_aborted` and `client_closed`. Each call makes one
request, without retry or caching. The numbering, its source and the decoding
rules are in [Mower work parameters](MOWER_WORK_PARAMETERS.md).

Behind the settings opt-in, `session.setWorkParameter({ name, value,
readBackMs? })` writes the mow speed or the blade speed as one partial DP 155
message on an open local session:

```ts
const outcome = await session.setWorkParameter({ name: 'bladeSpeed', value: 'high' });
if (outcome.end === 'reflected') {
  // A fresh report carried DP 155 with the blade speed at high. A restore is a second call:
  await session.setWorkParameter({ name: 'bladeSpeed', value: outcome.previous });
}
```

`mowSpeed` takes `low`, `medium` or `adaptive_high`, and `bladeSpeed` takes
`low`, `medium` or `high`, as the exported frozen `WRITABLE_WORK_PARAMETERS`
table lists them. Edge distance, mow spacing, the direction, the mow
height and the current mow spacing are refused as read only. One cloud
reading, like `queryWorkParameters()`, supplies `previous`, because the LAN
status query does not carry DP 155, and one fresh status query decides the
map-save refusal. The write sends only the parameter's field, then reads fresh
reports back like `setSetting()`. `reflection` carries every parameter the
reflecting report decoded to. The outcome also carries `cloud`, the reading
the write was decided on, and `write.encoded`, the base64 message sent.

Refusals before any write are the settings refusals: `mower_settings_disabled`,
`mower_setting_invalid`, `mower_setting_read_only`,
`mower_setting_undeclared`, `mower_setting_evidence_missing`, which includes a
failed or late cloud reading, `mower_setting_map_saving` and
`mower_setting_already_set`. They leave the session open. The written values
and their sources are in [Mower work parameters](MOWER_WORK_PARAMETERS.md).

Upgrade note: `MowerModule` gains `queryWorkParameters()` and
`MowerLocalSession` gains `setWorkParameter()`. A consumer that implements
these interfaces itself, for example in a test double, adds them. The
settings opt-in now also allows the two work parameter writes, and only
through this new call.

## HomeBase accessories, 0.31.0

[ha-eufy-cam#275](https://github.com/keesmod/ha-eufy-cam/issues/275) adds the
Entry Sensor T8900 and the Keypad T8960 under a HomeBase 3, and recognizes the
doorbell chime T8026. They are read-only and not yet confirmed on hardware.

- `discoverDevices()` returns them as `accessories`, never as `devices`.
  `listAccessories(signal?)` returns the same list.
- `getAccessoryState(id)` returns `{ id, stationId, category, readings }`
  without I/O. An entry sensor has `open` and `batteryLow`, a keypad
  `batteryLow` and `charging`, a chime none. Each reading is `null` or
  `{ value, source, observedAt, live }` with `source` `p2p`, `push` or `cloud`.
  Since 0.31.4 an entry sensor whose inventory row has no battery state reads
  `batteryLow` `false` with source `cloud`, the vendored default.
- The `accessory` event carries the new state when a reading changes its value,
  source or `live`.
- `accessoryObservation` counts how the state arrived, numbers only.
- `accessoryParameters(id)` lists the parameters a keypad or an entry sensor
  reported by route, with the raw values of its battery keys only. Since
  0.31.3.
- Since 0.31.3 an open session of a HomeBase with an admitted accessory reads
  the HomeBase's device information about every 5 minutes, skipped while that
  session is busy, so a keypad's charging state follows while it stays open.
  Since 0.31.11 that is every minute when the HomeBase also has a camera
  on its [camera switch](#camera-switch-03111) route.

See [HomeBase accessories](ACCESSORIES.md) for admission, delivery and the
observation keys.

## Discovery relationships

`discoverDevices(signal?)` returns typed `DiscoveryResult` data with devices,
relationships and per-device issues, and since 0.31.0 admitted `accessories`. `listDevices(signal?)` retains `Device[]`
and stable identifier fields. Recognized unsupported identities remain visible.
Since 0.31.18 `Device.variant` is `true` on a camera that was admitted by its known
device type under a HomeBase 3 while its model code is not listed, and absent
otherwise. See [model variants](DISCOVERY.md#model-variants-03118).
Since 0.31.18 `Device.guardModeNames` holds the names of a HomeBase's custom guard
modes. See [custom guard mode names](DISCOVERY.md#custom-guard-mode-names-03118).
See [the discovery contract](DISCOVERY.md) for operation gates and software evidence.

## Experimental standalone cameras

Version 0.29.0 adds the client option `experimentalStandalone`. It is off by
default. Without it, standalone results only gain the `descriptor` described
below. With it, a standalone camera whose
exact profile allows it becomes its own P2P owner on the existing local route.
Six profiles allow it. `T84A1`/151, the Wall Light Cam S100, has it since 0.29.0 for
[#142](https://github.com/keesmod/eufy-mega-client/issues/142) and
[ha-eufy-cam#66](https://github.com/keesmod/ha-eufy-cam/issues/66). `T8410`/31,
the Indoor Cam E220, which Eufy's comparison page calls Indoor Cam 2K Pan & Tilt,
has it since 0.29.1 for
[ha-eufy-cam#152](https://github.com/keesmod/ha-eufy-cam/issues/152).
`T8410C`/31, the Indoor Cam Pan&Tilt 2K admitted in 0.29.2, has it since 0.30.0
for [ha-eufy-cam#168](https://github.com/keesmod/ha-eufy-cam/issues/168).
`T8424`/39, the Floodlight Cam 2K, has it since 0.30.2 for
[#142](https://github.com/keesmod/eufy-mega-client/issues/142). The reported
camera on firmware 2.1.1.5 answers the key request with a successful result and
no key, so its session goes on without command encryption, see the
[key setup observation](#station-key-setup-observation-0302). `T8419`/10009,
the Indoor Cam C210, has it since 0.31.6 for
[ha-eufy-cam#319](https://github.com/keesmod/ha-eufy-cam/issues/319). Its live
start uses the vendored S350-family branch, see
[INDOOR.md](INDOOR.md#indoor-cam-c210-t8419-0316). `T8400`/30, the Indoor Cam
2K, has it since 0.31.8 for
[ha-eufy-cam#352](https://github.com/keesmod/ha-eufy-cam/issues/352), see
[INDOOR.md](INDOOR.md#experimental-standalone-t8400-0318). `T8W11C` with type
10010 or 10008, the Indoor Cam C220, has it since 0.31.11 for
[ha-eufy-cam#403](https://github.com/keesmod/ha-eufy-cam/issues/403). Its live
start uses the same S350-family branch as the T8419, see
[INDOOR.md](INDOOR.md#indoor-cam-c220-t8w11c-03111).

- Discovery returns `{ kind: 'standalone', ownerId, transport: 'experimental', descriptor }`
  without an issue. Every other standalone row keeps
  `reason: 'standalone_transport_unverified'` and its issue. Under a HomeBase
  the T84A1, T8400, T8410, T8410C, T8419 and T8W11C keep their H3 relationship and table
  media policy, blocked for the T84A1 and H3 for the others. A T8424 under an H3
  parent keeps `unsupported_station`.
- The camera's `stationId` is its own ID. `connectStation(id, { onProgress })`
  connects to the camera itself with the same lookup, [stages](#station-connection-stages-0260)
  and LAN-derived command key as a HomeBase, or without a command key after a
  successful key request result without a key answer. No cloud DSK, cipher or
  legacy security-cloud call is made.
- Snapshot and live report `available: true` with status `experimental`. They
  use the camera's own session and the vendor command set of its device type.
  Live always uses that one session, also when `maxLiveStreamsPerStation` is
  above 1.
- Since 0.30.1 recordings report `available: false` with status `unsupported`
  and the reason `standalone_recordings_unverified`, for
  [ha-eufy-cam#175](https://github.com/keesmod/ha-eufy-cam/issues/175). No
  request has enough evidence to list and play recordings on this route, as
  recorded in the [model matrix](MODEL_MATRIX.md#standalone-recordings-outcome-0301).
  `recordingThumbnail` and `downloadRecording` fail with that code at stage
  `admission`, before any connection or device command. A download of a record
  with a cipher ID fails with `recording_cipher_unavailable` first, because it
  would need a cloud cipher. This decision leaves HomeBase owners and their
  cameras as they are.
- Since 0.30.1 `probeStandaloneRecordings` sends one diagnostic 10017 query to
  the camera when a consumer calls it, see the
  [standalone recording probe](#standalone-recording-probe-0301). It leaves the
  recordings capability unavailable.
- `listRecordings` and `recordingCalendar` stay owner-wide library calls, as the
  [capability contract](CAMERA_CAPABILITIES.md) allows for owner-wide metadata.
  They query the camera's own database with the unchanged 10006 and 10008
  requests. A consumer that ignores the capability and calls them still sends
  those requests, can wait 15 seconds for an answer, and gets the
  [recording operation observation](#recording-operation-observation-0301) as
  for any other owner. Consumers should follow the capability and not start them.
- Guard mode and `refreshStationState` fail with
  `operation_outside_hardware_scope`. `getStationState` and `station` events
  report its session only, with null modes and no alarm.
- Since 0.30.1 a standalone T84A1 delivers motion and person events from its
  pushes, for [ha-eufy-cam#185](https://github.com/keesmod/ha-eufy-cam/issues/185).
  T8400, T8410, T8410C, T8419, T8W11C and T8424 pushes are counted but refused. Guard mode, alarm and microSD
  pushes stay out of the route, and no event opens or wakes a connection or
  refreshes a snapshot. See
  [standalone events and push observation](#standalone-events-and-push-observation-0301).
- A row without a P2P device ID or administrator user fails with
  `invalid_connection_credentials` for every operation.

No standalone result on this route has been independently reproduced. On
2026-10-13 a T8410 on firmware 2.3.2.4 was reported with working live video, and
on 2026-10-15 one on firmware 2.3.1.6, as recorded in the
[model matrix](MODEL_MATRIX.md#reported-standalone-t8410-result-2026-10-13).
On 2026-10-16 a standalone T8410C on firmware 3.3.4.4 was
[reported](https://github.com/keesmod/ha-eufy-cam/issues/152#issuecomment-6208097780)
with working live video and snapshot. Its firmware is on the 3.3.x line, so the
T8410 results do not transfer to it. In the same report no recording list worked
on this route. Both T8410 cameras acknowledged the query with `ackCode: 0` and
never answered it, and the T8410C, which has no microSD card, rejected it with
`history_rejected` and database result -1100, as recorded in the
[model matrix](MODEL_MATRIX.md#reported-standalone-t8410-and-t8410c-results-2026-10-16).
No other request had enough evidence, so 0.30.1 reports recordings as
unavailable on this route. On 2026-10-17 a standalone T84A1 on firmware 1.1.0.4
was [reported](https://github.com/keesmod/eufy-mega-client/issues/142#issuecomment-6236984885)
with a working snapshot and live video with audio, as recorded in the
[model matrix](MODEL_MATRIX.md#reported-standalone-t84a1-result-2026-10-17).
On 2026-12-04 the
[reporter of ha-eufy-cam#352](https://github.com/keesmod/ha-eufy-cam/issues/352#issuecomment-7401950253)
reported a standalone T8400 and a standalone T8410 working, firmware not given.
That T8410 belongs to another reporter than the T8410 results above. The
[model matrix](MODEL_MATRIX.md#reported-standalone-t8400-result-2026-12-04)
records both as snapshot and live view working.
A failure is still useful evidence for the next step, not a regression. The
stage a failed connection reached says whether the camera answered the lookup
with its own DID, completed the session handshake, or opened the session without
a command key being established. The
[lookup observation](#station-lookup-observation-0300) from `onLookup` shows
whether anything else answered the lookup.
A connected session sets the LAN-derived key locally, or uses no command key
after a successful key request result without a key answer, so the first
answered command or media result is what shows the camera accepts it.

Every standalone relationship carries `descriptor`: whether the inventory row
has a P2P device ID (`did`), a P2P license (`license`), an administrator user
(`adminUser`) and a private IPv4 LAN address (`lanAddress`). The values never
leave the library. A present field proves neither validity nor authentication.

### Standalone recording probe, 0.30.1

For [ha-eufy-cam#178](https://github.com/keesmod/ha-eufy-cam/issues/178),
`probeStandaloneRecordings(id, options?)` sends one read-only recording query to
an experimental standalone camera and resolves with a
[recording operation observation](#recording-operation-observation-0301) with
`operation: 'probe'`. It is a diagnostic. It shows whether the camera answers
the app-shaped `CMD_DATABASE_QUERY_LOCAL` 10017 query, which is candidate 1 in
the [model matrix](MODEL_MATRIX.md#standalone-recordings-outcome-0301). It does
not open recordings. Its first hardware results, on standalone T8410 and
T8410C cameras, were reported on 2026-10-23, not independently reproduced, and
are recorded in the
[model matrix](MODEL_MATRIX.md#reported-standalone-recording-probe-results-2026-10-23).

- `options` is `{ signal?, onProgress?, onLookup? }`, the recording operation
  options without `onObservation`, because the observation is the result.
- Only an experimental standalone owner is admitted. A HomeBase, a camera
  behind a HomeBase, an unknown ID and a standalone camera without
  `experimentalStandalone` fail with `operation_outside_hardware_scope` before
  any connection, observation or request. `authentication_required` and
  `client_closed` reject as for every device call.
- After admission the promise resolves for every outcome, with the error code
  in `code`.
- One call sends at most one 10017 request. When the owner is not connected,
  its connection first sends the vendored latest-info query 10013, as at every
  connect. A latest-info answer that names a camera's crop picture then makes
  that connection request the picture as a snapshot cover, unless it is already
  the cached cover. The probe uses the bounds of the other
  recording operations: the per-owner busy check, the owner's connection with
  `onProgress` and `onLookup` when it is not connected, 15 seconds for the
  answer and 60 seconds overall.
- The day is today in the process's local timezone. The request asks for the
  newest page of at most 20 records from that day to the next.
- It creates no recording ID and itself sends no 10006, 10008, image or
  download request. The recordings capability stays unavailable with
  `standalone_recordings_unverified`.

The request is command 1350 (`CMD_SET_PAYLOAD`) on frame channel 0, sealed like
every other command on the camera's session, with this JSON. `account_id` is
the row's administrator user, `transaction` the send time in milliseconds, and
the dates are today and the next day. Key order carries no meaning.

```json
{
  "account_id": "<administrator user>",
  "cmd": 1306,
  "mChannel": 0,
  "mValue3": 0,
  "payload": {
    "cmd": 10017,
    "payload": {
      "ai_type": 0,
      "count": 20,
      "detection_type": 0,
      "end_date": "20261017",
      "event_type": 0,
      "flag": 0,
      "start_date": "20261016",
      "start_time": "0",
      "storage_cloud": -1,
      "trigger_type": 0
    },
    "table": "history_record_info",
    "transaction": "1792140000000"
  }
}
```

`start_time` `"0"` asks for the newest records. The request names no device and
asks for no unzipped result. It is built by `databaseQueryLocalNewest`, a client
addition to the vendored Station, see [NOTICE.md](../NOTICE.md). The vendored
`databaseQueryLocal` builder is unchanged and unused. It sends `device_info`,
`res_unzip: 1`, `start_time` as the day at midnight and no `trigger_type`, the
shape a standalone E30 answered with an empty page in
[bropat/eufy-security-client#963](https://github.com/bropat/eufy-security-client/issues/963).
The shared 10017 parser merges history and crop picture rows by record ID.
Since 0.31.18 the history row supplies its own camera and station even if a
picture arrived first. An unsafe or duplicate history ID is a parse error
and cannot produce a page. Each source of the request and its
kind of claim is listed in the model matrix. Nothing is copied from the
unlicensed public report.

| `code`                             | `stage`     | Meaning                                                                                                                                                                                                |
| ---------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `null`                             | `validate`  | Answered with database result 0. `pages[0].rows` is the number of records, 0 for an empty page, and `rowClasses` counts them                                                                           |
| `history_rejected`                 | `validate`  | Answered with another database result or none. `remoteCode` and `pages[0].resultCode` carry it when it is an integer                                                                                   |
| `device_request_timeout`           | `query`     | No answer within 15 seconds. `ackCode` is the camera's command result for the request, and `unhandledReplies` counts the replies the session could not dispatch, except those with inner command 10013 |
| `cancelled`, `device_disconnected` | `query`     | The signal or the client aborted the probe, or the session closed while it waited                                                                                                                      |
| `device_request_failed`            | `query`     | The request could not be sent, for example a `NotSupportedError` from a station without the query command. No page                                                                                     |
| a connection code                  | `connect`   | The owner's connection failed, such as `device_request_timeout` or `connection_busy`. No request was sent                                                                                              |
| `station_busy`                     | `admission` | A recording operation, a live stream or its start, or a command holds the owner. No request was sent                                                                                                   |

A probe that fails after its connection was requested closes the owner's
session, as the other recording operations do, except with `connection_busy`,
which leaves the other attempt's session as it is. An answer keeps the session open,
also one with a non-zero database result. That differs from `listRecordings`,
which closes the session after `history_rejected`. `unhandledReplies` counts
every unhandled reply except one with inner command 10013. The vendored Station
sends the latest-info query 10013 at every connect, and a reply that names it is
not counted during the probe, also when it fails to parse. A reply without a
readable inner command counts, whichever query it answers. Both admitted types, 31 and 151,
list the query command in their vendored command set. How a bridge records and
reads the outcome is described in its own documentation. Each model's result,
a failure included, is recorded in the
[model matrix](MODEL_MATRIX.md#standalone-recording-probe-ha-eufy-cam178).

### Standalone events and push observation, 0.30.1

For [ha-eufy-cam#185](https://github.com/keesmod/ha-eufy-cam/issues/185), a
push that names an experimental standalone owner as `device_sn` or `station_sn`
is decided by five rules, in this order. The first rule that fails is the
refusal reason.

| Rule                                                                                      | Refusal reason       |
| ----------------------------------------------------------------------------------------- | -------------------- |
| The exact profile allows standalone events. Only `T84A1`/151 does                         | `events_not_enabled` |
| The camera is initialised, and neither it nor its session failed                          | `owner_unavailable`  |
| `device_sn` and `station_sn` both name this camera                                        | `serial_mismatch`    |
| The push `type` is the number of the camera's inventory device type                       | `type_mismatch`      |
| `event_type` is the number 3101 (motion) or 3102 (person), and the camera has that sensor | `unsupported_event`  |

An admitted push becomes a `motion` or `person` detection event with `source:
'push'`, as for a HomeBase camera, and `startEvents` must be running. Guard
mode, alarm, microSD, undecoded and every other push stay refused, as does every
T8400, T8410, T8410C, T8419, T8W11C and T8424 push. No standalone push reaches the vendored station or camera
push handler, so the camera gets no guard mode, alarm or microSD state from it,
and no event image is loaded. No event sends the latest-info query 10013, issues
a command or opens or wakes a connection, also when the camera's session is
already open. The event therefore carries no new image, and person recognition
stays `unidentified` because the decoded push carries no name. A standalone
camera emits no device-sourced detection, so its events are push-only. The
standalone push filter leaves HomeBase pushes and cameras unchanged and never
counts them.

`standalonePushStatus` is a synchronous getter without I/O. It returns a fresh
`StandalonePushObservation`, summed over all standalone owners:

```ts
interface StandalonePushObservation {
  arrived: number; // deliveries naming a standalone owner
  admitted: number; // passed on as motion or person
  refused: Record<StandalonePushRefusal, number>; // all five keys, always present
  sources: { cloud: number; local: number };
  eventCodes: Record<string, number>; // by event_type
  pushTypes: Record<string, number>; // by the push type field
}
```

- `arrived` equals `admitted` plus every refusal, the sum of `sources`, the sum
  of `eventCodes` and the sum of `pushTypes`. Every value is a non-negative
  integer.
- `cloud` is a push from the Eufy push service. `local` is a camera push
  notification over an already open session, where `type` is the payload's
  `msg_type`, so `pushTypes` holds that value for local pushes. The type rule
  applies to both sources, so a local push is admitted only when its `msg_type`
  is 151. HomeBase local pushes carry the station's device type 18 there. No
  standalone local push has been captured, so whether a T84A1 sends 151 is
  unknown.
- A histogram key is the decimal value 0 to 99999, `none` when the field is
  absent, and `other` for any other value or once 16 numeric keys exist.
- It carries no serial, DID, address, name, URL, path, timestamp or image.
- A push is counted only while events run, after `startEvents`. Without
  running events a push over an open session, for example during live view, is
  neither counted nor admitted. The counts are zero before the client's device
  transport exists. They survive `startEvents` restarts and device reloads,
  unlike `eventStatus.received` and `eventStatus.duplicates`. Admitted events
  still count in `eventStatus` as well.
- `arrived` counts deliveries, not detections. A detection that arrives over
  both sources counts twice. Before 0.30.5 two admitted copies became one event
  only when both parts of the detection key matched: the identity, which is the
  `unique_id`, else the session, else none, and the valid event time or none.
  Since 0.30.5 a local and a cloud copy are different transports, and copies
  become one event as described under
  [Events and Guard Mode](#events-and-guard-mode). Two copies over the same
  transport with neither an identity nor a valid event time still merge only
  while the first is pending. A shared `unique_id` where the event times differ
  by more than a second still gives two events. No standalone capture has shown
  whether its local and cloud copies share an identity or an event time.

Reading the counts:

- `arrived` stays 0 while events run: no delivery named the camera's serial in
  its decoded `device_sn` or `station_sn`. Either Eufy sent no push for the
  camera to the account, or the vendored parser did not map the serials of its
  payload shape. Such a push is neither counted nor admitted, so 0 alone does
  not show that Eufy sends nothing.
- `serial_mismatch`: the payload names other serials than the camera's own.
- `type_mismatch`: the push type differs from the inventory device type.
  `pushTypes` shows the value, and with it the parser branch that decoded the
  push. With `sources.local` above 0 the value may be the `msg_type` of local
  pushes rather than a cloud push shape.
- `eventCodes` with `none`: a push without a decoded event code.

This is synthetic coverage only. No standalone T84A1 push has been captured on
hardware yet, so the admission rule follows the vendored type 151 decoding. A
result is recorded in the
[model matrix](MODEL_MATRIX.md#standalone-t84a1-events-0301).

## Observed camera state

`getDeviceState(id)` returns the latest available `Device` state without opening
a P2P connection. `Device.availability` is an additive optional field, returned
as `online`, `offline`, `disabled` or null from the model's reported status.
`listDevices()` and `discoverDevices()` also include validated cloud battery and
availability observations. See [the eufyCam state contract](EUFYCAM.md) for missing
values, unsupported properties, source priority and unchanged identity fields.

## SoloCam discovery, 0.11.0

The [SoloCam evidence guide](SOLOCAM.md) lists ten exact model/type pairs with
H3 discovery, observed state and motion/person routing. Public identifiers and
API signatures are unchanged. Standalone descriptors identify their own owner
but retain `standalone_transport_unverified`. Existing T8134 media admission is
preserved. Version 0.12.0 enables the nine additional models on the existing
[H3 media profile](SOLOCAM.md#h3-core-media-0120), with unchanged API methods.
Unsupported owner/firmware combinations retain `camera_media_unverified`.

### Audio discovered after live startup

`LiveStream.metadata` returns the current observed metadata. Video-only startup
remains bounded to the existing audio discovery deadline. A later first audio
packet updates `audioCodec` before its bytes reach `LiveStream.audio`, without
a second start event or camera command. Read the handle metadata again when
consuming first audio data. A cached metadata object remains a snapshot.

This does not renegotiate consumer transports. A consumer that started a
video-only mux or SDP session must handle late track admission separately.
No actual audio packet is inferred from expiration of the startup timer.
