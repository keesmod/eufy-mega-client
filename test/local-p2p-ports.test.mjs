import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { EventEmitter } from 'node:events';
import { P2PClientProtocol } from '../dist/vendor/p2p/session.js';
import { LocalPortUnavailableError } from '../dist/vendor/p2p/error.js';
import { CommandType, P2PConnectionType } from '../dist/vendor/p2p/types.js';
import { Station } from '../dist/vendor/http/index.js';
import { DeviceTransport } from '../dist/device-transport.js';
import { discover } from '../dist/discovery.js';
import { EufyMegaClient } from '../dist/index.js';
import { LocalPortPool, validLocalP2pPorts } from '../dist/network.js';

const credentials = { email: 'owner@example.invalid', password: 'synthetic', country: 'NL' };
const sessionStore = { load: async () => undefined, save: async () => {} };

/** A free block of consecutive UDP ports on this host, found by binding them. */
async function freePorts(count) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const first = 20000 + Math.floor(Math.random() * 40000);
    const sockets = [];
    try {
      for (let port = first; port < first + count; port++) {
        const socket = createSocket('udp4');
        sockets.push(socket);
        await new Promise((resolve, reject) => {
          socket.once('error', reject);
          socket.bind(port, resolve);
        });
      }
      return { first, last: first + count - 1 };
    } catch {
      // Taken by another program, try another block.
    } finally {
      await Promise.all(sockets.map((socket) => new Promise((resolve) => socket.close(resolve))));
    }
  }
  throw new Error('no free port block');
}

/** Holds a UDP port, as another program on the host would. */
async function hold(port) {
  const socket = createSocket('udp4');
  await new Promise((resolve) => socket.bind(port, resolve));
  return () => new Promise((resolve) => socket.close(resolve));
}

/** A real session whose lookup is replaced by a counter. */
function boundSession(ports) {
  const protocol = new P2PClientProtocol(
    {
      station_sn: 'HB',
      p2p_did: 'ABCDEFG-012345-HIJKL',
      device_type: 18,
      app_conn: '',
      devices: [],
      member: { admin_user_id: 'test' },
    },
    {},
  );
  protocol.setConnectionType(P2PConnectionType.ONLY_LOCAL);
  protocol.lookups = 0;
  protocol.lookup = () => protocol.lookups++;
  protocol.setLocalPorts(ports);
  return protocol;
}

/** Ends the session's connection the way a failed or closed attempt does. */
async function closeSession(protocol) {
  const closed = protocol.socket;
  await protocol.close();
  assert.notEqual(protocol.socket, closed);
}

test('a valid local port range has whole ports from 1024 to 65535 and at least two of them', () => {
  for (const valid of [
    { first: 1024, last: 1025 },
    { first: 40100, last: 40109 },
    { first: 65534, last: 65535 },
  ])
    assert.equal(validLocalP2pPorts(valid), true, JSON.stringify(valid));
  for (const invalid of [
    undefined,
    null,
    40100,
    '40100-40109',
    {},
    { first: 40100 },
    { first: 40100, last: 40100 },
    { first: 40109, last: 40100 },
    { first: 1023, last: 1030 },
    { first: 65535, last: 65536 },
    { first: 40100.5, last: 40109 },
    { first: '40100', last: '40109' },
    { first: Number.NaN, last: 40109 },
  ])
    assert.equal(validLocalP2pPorts(invalid), false, JSON.stringify(invalid));
});

test('the client and the device transport reject an invalid local port range', () => {
  assert.throws(
    () =>
      new EufyMegaClient({
        credentials,
        sessionStore,
        localP2pPorts: { first: 40100, last: 40100 },
      }),
    { code: 'invalid_local_p2p_ports' },
  );
  assert.throws(() => new DeviceTransport({ localP2pPorts: { first: 80, last: 90 } }), {
    code: 'invalid_local_p2p_ports',
  });
  const client = new EufyMegaClient({
    credentials,
    sessionStore,
    localP2pPorts: { first: 40100, last: 40109 },
  });
  assert.ok(client);
  // Unset keeps the earlier behaviour.
  assert.ok(new EufyMegaClient({ credentials, sessionStore }));
});

test('the pool hands out the next port that no session holds and wraps around', () => {
  const pool = new LocalPortPool({ first: 40100, last: 40102 });
  assert.equal(pool.size, 3);
  assert.equal(pool.take(), 40100);
  assert.equal(pool.take(), 40101);
  pool.release(40100);
  // The next port after the last one handed out, not the lowest free one.
  assert.equal(pool.take(), 40102);
  assert.equal(pool.take(), 40100);
  assert.equal(pool.take(), undefined);
  pool.release(40101);
  assert.equal(pool.take(), 40101);
  // A released port is handed out again only after the others.
  pool.release(40101);
  pool.release(40102);
  assert.equal(pool.take(), 40102);
  assert.equal(pool.take(), 40101);
});

test('a session binds its socket to the first port of the range and starts its lookup', async () => {
  const range = await freePorts(3);
  const pool = new LocalPortPool(range);
  const protocol = boundSession(pool);
  try {
    await protocol.connect('192.168.1.20');
    assert.equal(protocol.socket.address().port, range.first);
    assert.equal(protocol.binded, true);
    assert.equal(protocol.broadcastEnabled, true);
    assert.equal(protocol.lookups, 1);
  } finally {
    await protocol.dispose();
  }
  // Disposal returns the port.
  assert.equal(pool.take(), range.first + 1);
  assert.equal(pool.take(), range.first + 2);
  assert.equal(pool.take(), range.first);
});

test('a new connection of the session binds the next port and returns the closed one', async () => {
  const range = await freePorts(2);
  const pool = new LocalPortPool(range);
  const protocol = boundSession(pool);
  try {
    await protocol.connect();
    assert.equal(protocol.socket.address().port, range.first);
    await closeSession(protocol);
    await protocol.connect();
    assert.equal(protocol.socket.address().port, range.last);
    await closeSession(protocol);
    // The first port was returned when its socket closed.
    await protocol.connect();
    assert.equal(protocol.socket.address().port, range.first);
    assert.equal(protocol.lookups, 3);
  } finally {
    await protocol.dispose();
  }
});

test('sessions of one client share the range and never bind the same port', async () => {
  const range = await freePorts(3);
  const pool = new LocalPortPool(range);
  const sessions = [boundSession(pool), boundSession(pool), boundSession(pool)];
  try {
    for (const session of sessions) await session.connect();
    assert.deepEqual(
      sessions.map((session) => session.socket.address().port),
      [range.first, range.first + 1, range.last],
    );
  } finally {
    for (const session of sessions) await session.dispose();
  }
});

test('a port that another program holds is skipped', async () => {
  const range = await freePorts(3);
  const release = await hold(range.first);
  const pool = new LocalPortPool(range);
  const protocol = boundSession(pool);
  try {
    await protocol.connect();
    assert.equal(protocol.socket.address().port, range.first + 1);
    assert.equal(protocol.lookups, 1);
  } finally {
    await protocol.dispose();
    await release();
  }
  // The skipped port was not kept as held.
  assert.equal(pool.take(), range.last);
  assert.equal(pool.take(), range.first);
});

test('without a free port the connection fails and the session holds no port', async () => {
  const range = await freePorts(2);
  const releases = [await hold(range.first), await hold(range.last)];
  const pool = new LocalPortPool(range);
  const protocol = boundSession(pool);
  try {
    await assert.rejects(protocol.connect(), LocalPortUnavailableError);
    assert.equal(protocol.binded, false);
    assert.equal(protocol.lookups, 0);
    // Every port the attempt took is back in the pool.
    assert.equal(pool.take(), range.first);
    assert.equal(pool.take(), range.last);
    pool.release(range.first);
    pool.release(range.last);
    // Once a port is free again, the next attempt binds it on the same socket.
    // The failed attempt ended, so the next connect binds without a close.
    assert.equal(protocol.isConnecting(), false);
    await releases.shift()();
    await protocol.connect();
    assert.equal(protocol.socket.address().port, range.first);
  } finally {
    await protocol.dispose();
    for (const release of releases) await release();
  }
});

test('when every port is held by the client the connection fails without binding', async () => {
  const pool = new LocalPortPool({ first: 40100, last: 40101 });
  pool.take();
  pool.take();
  const protocol = boundSession(pool);
  try {
    await assert.rejects(protocol.connect(), LocalPortUnavailableError);
    assert.equal(protocol.binded, false);
  } finally {
    await protocol.dispose();
  }
});

test('a queued command that finds no free port is kept without an unhandled rejection', async () => {
  const pool = new LocalPortPool({ first: 40100, last: 40101 });
  pool.take();
  pool.take();
  const protocol = boundSession(pool);
  const rejections = [];
  const record = (reason) => rejections.push(reason);
  process.on('unhandledRejection', record);
  try {
    protocol.sendQueue.push({
      p2pCommand: { commandType: CommandType.CMD_SET_ARMING, channel: 0 },
    });
    protocol.sendQueuedMessage();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(rejections, []);
    assert.equal(protocol.isConnecting(), false);
    assert.equal(protocol.sendQueue.length, 1);
  } finally {
    process.off('unhandledRejection', record);
    await protocol.dispose();
  }
});

test('a station reconnect that finds no free port reports a connection error and tries again later', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const station = Object.create(Station.prototype);
  EventEmitter.call(station);
  station.currentDelay = 0;
  station.reconnectTimeout = undefined;
  station.getSerial = () => 'HB';
  let connects = 0;
  station.connect = async () => {
    connects++;
    throw new LocalPortUnavailableError('synthetic');
  };
  const errors = [];
  station.on('connection error', (_station, error) => errors.push(error));
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  try {
    station.scheduleReconnect();
    t.mock.timers.tick(5000);
    await flush();
    assert.equal(connects, 1);
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof LocalPortUnavailableError);
    // The next attempt follows the usual backoff.
    assert.notEqual(station.reconnectTimeout, undefined);
    t.mock.timers.tick(15000);
    await flush();
    assert.equal(connects, 2);
    assert.equal(errors.length, 2);
  } finally {
    clearTimeout(station.reconnectTimeout);
    t.mock.timers.reset();
  }
});

test('a close during the bind starts no lookup and the next connection uses the bound socket', async () => {
  const range = await freePorts(2);
  const pool = new LocalPortPool(range);
  const protocol = boundSession(pool);
  try {
    const connecting = protocol.connect();
    // close() resets the attempt before the bind completes.
    protocol.connecting = false;
    protocol.terminating = true;
    await connecting;
    assert.equal(protocol.lookups, 0);
    assert.equal(protocol.binded, true);
    await protocol.connect();
    assert.equal(protocol.lookups, 1);
    assert.equal(protocol.socket.address().port, range.first);
  } finally {
    await protocol.dispose();
  }
});

test('a disposal during the bind closes the socket and releases its port', async () => {
  const range = await freePorts(2);
  const pool = new LocalPortPool(range);
  const protocol = boundSession(pool);
  const connecting = protocol.connect();
  await protocol.dispose();
  await connecting;
  assert.equal(protocol.lookups, 0);
  assert.equal(protocol.binded, false);
  // The port is free on the host and in the pool again.
  const release = await hold(range.first);
  await release();
  assert.equal(pool.take(), range.last);
  assert.equal(pool.take(), range.first);
});

test('without a range the session binds the port it was created with, as before', async () => {
  const protocol = boundSession(undefined);
  const real = protocol.socket;
  let port;
  protocol.socket = {
    bind: (value, callback) => {
      port = value;
      callback();
    },
    setRecvBufferSize() {},
    setBroadcast() {},
    getRecvBufferSize: () => 0,
  };
  try {
    await protocol.connect();
    assert.equal(port, 0);
    assert.equal(protocol.lookups, 1);
  } finally {
    protocol.socket = real;
    protocol.binded = false;
    await protocol.dispose();
  }
});

/** A device transport whose stations are stubs that record the port source they get. */
function stubStations(t, connect) {
  const sources = [];
  t.mock.method(Station, 'getInstance', async (_provider, wire) => {
    const station = Object.assign(new EventEmitter(), {
      getSerial: () => wire.station_sn,
      setConnectionType() {},
      setKeyWithoutAnswer() {},
      setLocalPorts: (source) => sources.push(source),
      setLookupAccountDids() {},
      getLookupObservation: () => undefined,
      getKeySetupObservation: () => undefined,
      initialize() {},
      update() {},
      dispose: async () => {},
      hasProperty: () => false,
      hasCommand: () => false,
      isConnected: () => false,
      getCameraInfo() {},
      connect: async () => connect(station),
      close: async () => {},
    });
    return station;
  });
  return sources;
}
const homeBase = {
  category: 'eufy_security',
  device_sn: 'T8030_OWNER',
  parent_sn: '',
  device_model: 'T8030',
  device_type: 18,
  main_sw_version: '3.8.8.0',
  p2p_did: 'synthetic',
  member: { admin_user_id: 'synthetic' },
  params: [{ param_type: 1176, param_value: '192.168.1.20' }],
};

test('every station session of the transport gets the one configured pool', async (t) => {
  const sources = stubStations(t, async () => {});
  const transport = new DeviceTransport({ localP2pPorts: { first: 40100, last: 40109 } });
  try {
    const inventory = discover([homeBase]);
    await transport.load(inventory.raw, inventory);
    const extra = await transport.createExtraStation('T8030_OWNER');
    await extra.dispose();
    assert.equal(sources.length, 2);
    assert.ok(sources[0] instanceof LocalPortPool);
    assert.equal(sources[0], sources[1]);
    assert.equal(sources[0].size, 10);
  } finally {
    await transport.close();
  }
});

test('without a range the transport sets no port source', async (t) => {
  const sources = stubStations(t, async () => {});
  const transport = new DeviceTransport();
  try {
    const inventory = discover([homeBase]);
    await transport.load(inventory.raw, inventory);
    assert.deepEqual(sources, []);
  } finally {
    await transport.close();
  }
});

test('a connection whose session binds no port of the range fails with local_port_unavailable', async (t) => {
  stubStations(t, async () => {
    throw new LocalPortUnavailableError('synthetic');
  });
  const transport = new DeviceTransport({ localP2pPorts: { first: 40100, last: 40109 } });
  try {
    const inventory = discover([homeBase]);
    await transport.load(inventory.raw, inventory);
    await assert.rejects(transport.connect('T8030_OWNER'), { code: 'local_port_unavailable' });
  } finally {
    await transport.close();
  }
});

test('any other session failure keeps device_disconnected', async (t) => {
  stubStations(t, async () => {
    throw new Error('synthetic');
  });
  const transport = new DeviceTransport({ localP2pPorts: { first: 40100, last: 40109 } });
  try {
    const inventory = discover([homeBase]);
    await transport.load(inventory.raw, inventory);
    await assert.rejects(transport.connect('T8030_OWNER'), { code: 'device_disconnected' });
  } finally {
    await transport.close();
  }
});
