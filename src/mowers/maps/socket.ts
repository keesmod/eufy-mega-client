import type { MapLifetime } from './lifetime.js';
import dns from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';
import { once } from 'node:events';

export function isPublicIpv4(address: string): boolean {
  const labels = address.split('.');
  if (labels.length !== 4 || labels.some((label) => !/^(?:0|[1-9][0-9]{0,2})$/.test(label)))
    return false;
  const [a, b, c, d] = labels.map(Number) as [number, number, number, number];
  if (a > 255 || b > 255 || c > 255 || d > 255) return false;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

export function allowedRelayHost(raw: string): boolean {
  const host = raw.toLowerCase();
  if (
    !host ||
    host.length > 253 ||
    host.startsWith('.') ||
    host.endsWith('.') ||
    host.includes('..')
  )
    return false;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'home.arpa' ||
    host.endsWith('.home.arpa')
  )
    return false;
  const labels = host.split('.');
  if (labels.every((label) => /^(?:0x[0-9a-f]+|[0-9]+)$/.test(label))) return isPublicIpv4(host);
  if (labels.length < 2) return false;
  if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
  const tld = labels.at(-1)!;
  if (/^[0-9]+$/.test(tld)) return false;
  return true;
}

export type RelayLookup = (
  hostname: string,
  options: { family: 4; all: false },
  callback: (err: NodeJS.ErrnoException | null, address: string, family: number) => void,
) => void;

export function openSocket(
  owner: MapLifetime,
  options: { host: string; port: number; lookup?: RelayLookup },
  encrypted = false,
) {
  let socket: net.Socket | undefined;
  let finishClose!: (value: boolean) => void;
  const closed = new Promise<boolean>((resolve) => {
    finishClose = resolve;
  });
  owner.own({
    close: () => {
      if (socket) socket!.destroy();
      else {
        owner.signal.removeEventListener('abort', aborted);
        finishClose(true);
      }
      return closed;
    },
  });
  const aborted = () => socket?.destroy();
  owner.signal.addEventListener('abort', aborted, { once: true });
  // Queue bytes immediately, before a connect consumer can miss a fast response.
  const chunks: Buffer[] = [];
  let length = 0,
    waiter: (() => void) | undefined,
    failure: Error | undefined;
  const attach = () => {
    socket!.on('error', () => {});
    socket!.once('close', () => {
      owner.signal.removeEventListener('abort', aborted);
      for (const chunk of chunks) chunk.fill(0);
      chunks.length = 0;
      length = 0;
      finishClose(true);
    });
    socket!.on('data', (b) => {
      length += b.length;
      if (length > 65536) {
        failure = new Error('socket-buffer-limit');
        socket!.destroy();
      } else chunks.push(b);
      waiter?.();
      waiter = undefined;
    });
    socket!.on('error', () => {
      failure = new Error('socket-failed');
      waiter?.();
      waiter = undefined;
    });
    socket!.on('close', () => {
      failure ??= new Error('socket-closed');
      waiter?.();
      waiter = undefined;
    });
  };
  return {
    async connect() {
      if (socket || owner.signal.aborted) throw new Error('socket-already-consumed');
      socket = encrypted
        ? tls.connect({
            host: options.host,
            port: options.port,
            servername: options.host,
            rejectUnauthorized: true,
          })
        : new net.Socket();
      attach();
      if (encrypted) {
        await once(socket, 'secureConnect', { signal: owner.signal });
        if (!(socket as tls.TLSSocket).authorized) throw new Error('tls-unverified');
      } else {
        const resolve = options.lookup ?? dns.lookup;
        socket.connect({
          host: options.host,
          port: options.port,
          family: 4,
          autoSelectFamily: false,
          lookup: (hostname, lookupOptions, callback) => {
            resolve(hostname, { family: 4, all: false }, (error, address, family) => {
              if (error) {
                (callback as (err: NodeJS.ErrnoException | null) => void)(error);
                return;
              }
              if (family !== 4 || !isPublicIpv4(address)) {
                (callback as (err: NodeJS.ErrnoException | null) => void)(
                  new Error('relay-host-not-allowed'),
                );
                return;
              }
              if (typeof lookupOptions === 'object' && lookupOptions.all) {
                (
                  callback as (
                    err: NodeJS.ErrnoException | null,
                    addresses: dns.LookupAddress[],
                  ) => void
                )(null, [{ address, family: 4 }]);
              } else {
                (
                  callback as (
                    err: NodeJS.ErrnoException | null,
                    address: string,
                    family: number,
                  ) => void
                )(null, address, 4);
              }
            });
          },
        });
        await once(socket, 'connect', { signal: owner.signal });
      }
    },
    async read() {
      if (failure || owner.signal.aborted) throw failure ?? new Error('socket-closed');
      while (!chunks.length) {
        if (failure || owner.signal.aborted) throw failure ?? new Error('trial-aborted');
        await new Promise<void>((resolve) => {
          waiter = resolve;
        });
      }
      const b = chunks.shift()!;
      length -= b.length;
      return b;
    },
    write(bytes: Buffer) {
      if (failure || owner.signal.aborted || !socket || socket.destroyed)
        throw new Error('socket-closed');
      if (socket.writableLength + bytes.length > 65536) throw new Error('socket-write-limit');
      socket.write(bytes);
    },
  };
}
