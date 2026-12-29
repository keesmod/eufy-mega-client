import { isIP } from 'node:net';
import type { Device } from './types.js';

/**
 * Read only this owner's local endpoint. The station may include private
 * user information. Neither that string nor any of its login fields can
 * escape this parser. Never contact an address supplied in a report.
 */
export function rtspEndpoint(input: unknown, owner: string | undefined): Device['rtspEndpoint'] {
  if (
    typeof input !== 'string' ||
    input.length > 1024 ||
    !owner ||
    isIP(owner) !== 4 ||
    !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(owner)
  )
    return;
  const match =
    /^rtsp:\/\/(?:[^\s/?#@]+@)?([0-9.]+)(?::([1-9]\d{0,4}))?(\/live(?:[0-9]{1,3})?)$/.exec(input);
  if (!match || match[1] !== owner || !match[3]) return;
  const port = Number(match[2] ?? 554);
  if (port > 65535) return;
  return { host: owner, port, path: match[3] };
}
