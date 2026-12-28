# Sanitized diagnostics

Pass a `diagnostics(event)` callback to receive allowlisted cloud operation,
host, route, HTTP status, numeric result and elapsed time. The callback receives
no headers, request/response bodies, tokens, names, serials or addresses.
Callback failures do not alter authentication or protocol behavior.

Listen for `fault` and record the library error `code`. Record model/firmware,
library and Node versions, operation, duration, whether cleanup was confirmed,
and whether the problem occurred after a reconnect. Include synthetic fixtures
and a minimal reproducer when possible.

The [synthetic family diagnostic checks](FAMILY_FIXTURES.md#diagnostics) verify
the allowlist with successful discovery, failed HTTP responses and vendor
connection errors. They do not expose a new diagnostics API.

Never upload a session file, credentials, raw push payload, recording, image,
device inventory response or unrestricted debug log. Recognized names and media
are private. Raw vendored protocol logging is deliberately disabled.

For independence tests, block identified legacy product hosts in the candidate's
environment. The tested hosts are `security-app-eu.eufylife.com`,
`security-app.eufylife.com`, `security-app-us.eufylife.com` and
`extend.eufylife.com`. The cloud transport separately restricts requests to Mega
service hosts. Google FCM and local HomeBase UDP are required transports, not
legacy Eufy cloud API fallback. Report newly observed destinations before
changing an allowlist or claiming independence.

For [opt-in T8010 playback](API.md#homebase-2-playback) alone, a separate
test may allow `security-app-eu.eufylife.com` over HTTPS. Expect one signed
`/v3/openapi/oauth/key/exchange` then `/v3/app/cipher/get_ciphers` for a
selected clip. Do not count this test as cloud-independent. With consent
off, on other models, or during discovery, listing and thumbnail reads, expect
neither request. Record status, timing, codec and confirmed completion or
cancellation only. A refusal is `recording_cipher_unavailable`. A rejected
frame stops the transfer. Never capture the request, response, identifiers,
keys or media. Recheck calendar and thumbnails after a playback failure.

## Missing devices

`discoverDevices().issues` preserves its existing `index`, `deviceId` and `code`.
Never log the whole issue: `deviceId` is private. For `unsupported_device`,
optional `deviceModel` and `deviceType` fields describe the received pair.
Only a model of at most eight characters matching
`^T[A-Z0-9]{4}(?:[A-Z0-9]{1,3}|-[A-Z0-9]{1,2})?$`, and an integer type from 0
through 65535 are included. The model is `T` and four characters from `[A-Z0-9]`,
optionally followed by `-` and one or two such characters, such as `T8113-Z`
(since 0.26.0), or by one to three such characters without a hyphen, such as
`T8410C` (since 0.29.2). A longer value, such as a typical 16-character serial
number, never matches. These are conservative diagnostic bounds, not protocol
limits or recognition rules. Values are never trimmed, truncated, coerced or
derived from serial numbers. Missing or invalid values are omitted.
`context.parentModel` uses the same model bound.

Consumers can log the fixed error code and these two fields, revalidate them
at the logging boundary, and deduplicate by code plus model plus type. Distinct
unknown pairs must remain visible. A consumer that revalidates with an older,
narrower pattern omits the unhyphenated codes until it adopts this bound. Keep
the existing code when either field is absent. Other rejection codes have no new
fields. Usable devices in a mixed inventory remain available. This does not add
device support or diagnose the reported C30 without its actual received pair.

## Rejected-device context, 0.12.2

Security discovery issues may include `context` with numeric dotted firmware and
hardware versions, each bounded to 19 characters. Missing or malformed values
are omitted. `parentStatus` describes the received relation as `none`, `self`,
`present`, `missing`, `ambiguous` or `invalid`. A unique matching security row
may supply `parentModel`, `parentFirmware` and the private `parentId` for anonymous
consumer correlation. A present row does not imply a supported or connected
HomeBase. No field is guessed from a serial. Consumers must construct an allowlist
and omit both `deviceId` and `context.parentId` from logs or shared downloads.
No extra requests, model admission changes or device commands are involved.

## Live start stages

A live start without media can be recorded with the `onProgress` callback of
`startLive`, see [live start stages](API.md#live-start-stages-0210). Each
stage carries only its name, the milliseconds since the call and, for the
station's answer to START, a numeric return code. There are no serials,
addresses, keys or device text, so a consumer can log the stages as they are.
Record how far the start got together with the model, firmware, library
version and the number of concurrent live streams on the station.
