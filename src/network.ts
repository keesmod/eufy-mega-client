import os from 'node:os';
import { isIP } from 'node:net';
import type { LocalP2pPorts, WireDevice } from './types.js';
import type { LocalPortSource } from './vendor/p2p/interfaces.js';
/** Use only the documented LAN-IP parameter or an explicitly private device IP. */
export function lanAddress(device: WireDevice): string | undefined {
  const local = (value: unknown): value is string =>
    typeof value === 'string' &&
    isIP(value) === 4 &&
    (/^(10\.|192\.168\.)/.test(value) || /^172\.(1[6-9]|2\d|3[01])\./.test(value));
  // Discovery also reads unvalidated rows, so a malformed params value means no address.
  const parameter = Array.isArray(device.params)
    ? device.params.find(
        (p: unknown) => (p as { param_type?: unknown } | null)?.param_type === 1176,
      )?.param_value
    : undefined;
  if (local(parameter)) return parameter;
  return local(device.ip_addr) ? device.ip_addr : undefined;
}
const ipv4 = (value: unknown): number | undefined =>
  typeof value === 'string' && isIP(value) === 4
    ? value.split('.').reduce((result, part) => result * 256 + Number(part), 0)
    : undefined;
/**
 * Whether an IPv4 address lies inside the address and netmask of one of the
 * host's external IPv4 interfaces. Undefined when that cannot be determined.
 */
export function hostSubnetContains(address: string): boolean | undefined {
  try {
    const target = ipv4(address);
    if (target === undefined) return undefined;
    for (const details of Object.values(os.networkInterfaces()).flat()) {
      if (!details || details.family !== 'IPv4' || details.internal) continue;
      const own = ipv4(details.address);
      const mask = ipv4(details.netmask);
      if (own === undefined || mask === undefined) continue;
      if ((own & mask) === (target & mask)) return true;
    }
    return false;
  } catch {
    return undefined;
  }
}
/** Whether a value is a valid local P2P port range: whole ports from 1024 to 65535, at least two. */
export function validLocalP2pPorts(value: unknown): value is LocalP2pPorts {
  if (typeof value !== 'object' || value === null) return false;
  const { first, last } = value as { first?: unknown; last?: unknown };
  return (
    Number.isInteger(first) &&
    Number.isInteger(last) &&
    (first as number) >= 1024 &&
    (last as number) <= 65535 &&
    (first as number) < (last as number)
  );
}
/**
 * ha-eufy-cam#323: the configured local UDP ports, shared by every P2P session
 * of one client. `take` hands out the next port after the last one it handed
 * out that no session holds, so a session that connects again gets another
 * port while one is free.
 */
export class LocalPortPool implements LocalPortSource {
  readonly size: number;
  private readonly held = new Set<number>();
  private next: number;
  constructor(private readonly range: LocalP2pPorts) {
    this.size = range.last - range.first + 1;
    this.next = range.first;
  }
  take(): number | undefined {
    for (let offset = 0; offset < this.size; offset++) {
      const port = this.range.first + ((this.next - this.range.first + offset) % this.size);
      if (this.held.has(port)) continue;
      this.held.add(port);
      this.next = port === this.range.last ? this.range.first : port + 1;
      return port;
    }
    return undefined;
  }
  release(port: number): void {
    this.held.delete(port);
  }
}
