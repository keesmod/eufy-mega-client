// ha-eufy-cam#349: guard mode recovery from a silent HomeBase session, newer
// requests replacing older ones, and the check of every new session.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { DeviceTransport } from '../dist/device-transport.js';

const ARMING = 1224;

/** Waits for a condition, and fails instead of polling for ever. */
async function until(condition, ms = 2000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error('condition not reached');
    await delay(2);
  }
}

/**
 * A HomeBase whose sessions are numbered. Session 0 is open from the start, as
 * a session the vendored station reopened earlier. A silent session answers no
 * state request and no command, as on the bench on 2026-11-29 and 2026-12-03.
 */
function homeBase({ mode = 0, silent = [], bounds = {} } = {}) {
  const t = new DeviceTransport();
  t.guardBounds = {
    total: 3000,
    read: 60,
    change: 300,
    confirm: 100,
    session: 60_000,
    ...bounds,
  };
  const hb = {
    mode,
    silent: new Set(silent),
    /** The return code of each command. */
    code: 0,
    /** Whether an accepted command changes the mode, so a read confirms it. */
    apply: true,
    /** When set, a connect waits for it. An attempt closed meanwhile never continues. */
    hold: undefined,
  };
  const log = [];
  let session = 0,
    connected = true,
    closes = 0;
  const station = Object.assign(new EventEmitter(), {
    getSerial: () => 'HB',
    hasProperty: () => false,
    isConnected: () => connected,
    getCameraInfo() {
      log.push('read');
      if (hb.silent.has(session)) return;
      const current = session,
        value = hb.mode;
      setImmediate(() => {
        if (!connected || session !== current) return;
        station.emit('camera info params', station, []);
        station.emit('parameter observed', station, ARMING, String(value), 'p2p');
      });
    },
    setGuardMode(value) {
      log.push(['send', value]);
      if (hb.silent.has(session)) return;
      const current = session,
        code = hb.code;
      if (code === 0 && hb.apply) hb.mode = value;
      setImmediate(() => {
        if (!connected || session !== current) return;
        station.emit('command result', station, {
          command_type: ARMING,
          return_code: code,
          customData: { property: { name: 'guardMode', value } },
        });
      });
    },
    async connect() {
      log.push('connect');
      if (hb.hold) {
        const before = closes;
        await hb.hold;
        if (closes !== before) return new Promise(() => {});
      }
      session++;
      connected = true;
      station.emit('encryption ready', station, 'lan-derived');
    },
    async close() {
      closes++;
      log.push('close');
      if (!connected) return;
      connected = false;
      station.emit('close', station);
    },
    dispose: async () => {},
  });
  t.stations.set('HB', station);
  t.encryption.set('HB', 'lan-derived');
  t.raw.set('HB', { device_sn: 'HB', parent_sn: '', device_model: 'T8030', device_type: 18 });
  t.bind(station);
  const faults = [];
  t.on('fault', (error) => faults.push(error.code));
  return {
    t,
    hb,
    log,
    faults,
    station,
    sent: () => log.filter((entry) => Array.isArray(entry)).map((entry) => entry[1]),
    count: (name) => log.filter((entry) => entry === name).length,
  };
}

test('a silent first read recovers with one reconnect and sends the command once', async () => {
  const f = homeBase({ silent: [0] });
  try {
    const result = await f.t.setGuardMode('HB', 1);
    assert.deepEqual(
      [result.confirmed, result.commandSent, result.state.guardMode],
      [true, true, 1],
    );
    assert.deepEqual(f.sent(), [1]);
    assert.equal(f.count('connect'), 1);
    // The silent session was closed before the reconnect.
    assert.ok(f.log.indexOf('close') < f.log.indexOf('connect'));
    assert.equal(f.t.commands.size, 0);
    assert.equal(f.t.state('HB').connected, true);
  } finally {
    await f.t.close();
  }
});

test('the recovery reads first and sends nothing when the HomeBase already has the mode', async () => {
  const f = homeBase({ mode: 1, silent: [0] });
  try {
    const result = await f.t.setGuardMode('HB', 1);
    assert.deepEqual([result.confirmed, result.commandSent], [true, false]);
    assert.deepEqual(f.sent(), []);
    assert.equal(f.count('connect'), 1);
  } finally {
    await f.t.close();
  }
});

test('a session that closes during the first read also gets one fresh attempt', async () => {
  const f = homeBase({ silent: [0] });
  try {
    const result = f.t.setGuardMode('HB', 1);
    await delay(10);
    // The HomeBase ends the session, as the vendored session reports an END.
    f.station.emit('close', f.station);
    assert.equal((await result).commandSent, true);
    assert.deepEqual(f.sent(), [1]);
    assert.equal(f.count('connect'), 1);
  } finally {
    await f.t.close();
  }
});

test('a second silent session ends the call after one reconnect without a send', async () => {
  const f = homeBase({ silent: [0, 1] });
  try {
    await assert.rejects(f.t.setGuardMode('HB', 1), { code: 'device_request_timeout' });
    assert.deepEqual(f.sent(), []);
    assert.equal(f.count('connect'), 1);
    assert.equal(f.count('close'), 2);
    assert.equal(f.t.state('HB').connected, false);
    assert.equal(f.t.commands.size, 0);
  } finally {
    await f.t.close();
  }
});

test('a refused command is never repeated', async () => {
  const f = homeBase();
  f.hb.code = -104;
  try {
    await assert.rejects(f.t.setGuardMode('HB', 1), (error) => {
      assert.equal(error.code, 'guard_mode_rejected');
      assert.equal(error.remoteCode, -104);
      return true;
    });
    assert.deepEqual(f.sent(), [1]);
    assert.equal(f.count('connect'), 0);
    assert.equal(f.count('close'), 1);
  } finally {
    await f.t.close();
  }
});

test('a sent but unconfirmed command is never repeated', async () => {
  const f = homeBase();
  f.hb.apply = false;
  try {
    await assert.rejects(f.t.setGuardMode('HB', 1), { code: 'guard_mode_unconfirmed' });
    assert.deepEqual(f.sent(), [1]);
    assert.equal(f.count('connect'), 0);
    assert.equal(f.count('close'), 1);
  } finally {
    await f.t.close();
  }
});

test('a newer request during the recovery stops the older one before it sends', async () => {
  const f = homeBase({ silent: [0] });
  let release;
  f.hb.hold = new Promise((resolve) => {
    release = resolve;
  });
  try {
    const older = f.t.setGuardMode('HB', 1);
    const olderSettled = assert.rejects(older, { code: 'guard_mode_superseded' });
    // The first read times out and the recovery waits in its reconnect.
    await until(() => f.count('connect') > 0);
    const newer = f.t.setGuardMode('HB', 63);
    await olderSettled;
    f.hb.hold = undefined;
    release();
    const result = await newer;
    assert.deepEqual([result.commandSent, result.state.guardMode], [true, 63]);
    // The older mode was never sent.
    assert.deepEqual(f.sent(), [63]);
    assert.equal(f.t.commands.size, 0);
  } finally {
    release();
    await f.t.close();
  }
});

test('a newer request after the older one sent closes the session before its own send', async () => {
  const f = homeBase();
  // The HomeBase acknowledges the first command but never reports the mode.
  f.hb.apply = false;
  try {
    const older = f.t.setGuardMode('HB', 1);
    const olderSettled = assert.rejects(older, { code: 'guard_mode_superseded' });
    await until(() => f.sent().length > 0);
    f.hb.apply = true;
    const result = await f.t.setGuardMode('HB', 63);
    await olderSettled;
    assert.deepEqual([result.commandSent, result.state.guardMode], [true, 63]);
    assert.deepEqual(f.sent(), [1, 63]);
    // The close drops every queued or repeated copy of the older command.
    const close = f.log.indexOf('close');
    assert.ok(close > f.log.findIndex((entry) => Array.isArray(entry) && entry[1] === 1));
    assert.ok(close < f.log.findIndex((entry) => Array.isArray(entry) && entry[1] === 63));
  } finally {
    await f.t.close();
  }
});

test('of three requests only the newest sends, and an invalid one replaces nothing', async () => {
  const f = homeBase({ silent: [0] });
  try {
    const first = f.t.setGuardMode('HB', 1);
    const second = f.t.setGuardMode('HB', 2);
    await assert.rejects(f.t.setGuardMode('HB', 99), { code: 'invalid_guard_mode' });
    const third = f.t.setGuardMode('HB', 63);
    await assert.rejects(first, { code: 'guard_mode_superseded' });
    await assert.rejects(second, { code: 'guard_mode_superseded' });
    assert.equal((await third).state.guardMode, 63);
    assert.deepEqual(f.sent(), [63]);
  } finally {
    await f.t.close();
  }
});

test('a command is sent only with time left to confirm it', async () => {
  // The silent first read takes 60 ms of the 140 ms bound, so less than the
  // 100 ms needed to confirm a command is left after the second read.
  const f = homeBase({ silent: [0], bounds: { total: 140, read: 60, confirm: 100 } });
  try {
    await assert.rejects(f.t.setGuardMode('HB', 1), { code: 'device_request_timeout' });
    assert.deepEqual(f.sent(), []);
    assert.equal(f.count('connect'), 1);
  } finally {
    await f.t.close();
  }
});

test('the total bound ends a call whose reconnect does not finish', async () => {
  const f = homeBase({ silent: [0], bounds: { total: 150 } });
  f.hb.hold = new Promise(() => {});
  try {
    await assert.rejects(f.t.setGuardMode('HB', 1), { code: 'device_request_timeout' });
    assert.deepEqual(f.sent(), []);
    assert.equal(f.t.commands.size, 0);
  } finally {
    await f.t.close();
  }
});

test('the caller can still cancel a call, and nothing is sent', async () => {
  const f = homeBase({ silent: [0] });
  const abort = new AbortController();
  try {
    const call = f.t.setGuardMode('HB', 1, abort.signal);
    await delay(10);
    abort.abort();
    await assert.rejects(call, { code: 'cancelled' });
    assert.deepEqual(f.sent(), []);
    assert.equal(f.count('connect'), 0);
  } finally {
    await f.t.close();
  }
});

test('a new HomeBase session that stays silent is closed with station_unresponsive', async () => {
  const f = homeBase({ silent: [1], bounds: { session: 40 } });
  try {
    await f.station.close();
    await f.t.connect('HB');
    assert.equal(f.t.state('HB').connected, true);
    await delay(80);
    assert.deepEqual(f.faults, ['station_unresponsive']);
    assert.equal(f.t.state('HB').connected, false);
    assert.equal(f.count('close'), 2);
  } finally {
    await f.t.close();
  }
});

test('a session the vendored station reopens on its own is checked too', async () => {
  const f = homeBase({ silent: [1], bounds: { session: 40 } });
  try {
    await f.station.close();
    // The vendored reconnect timer opens the session without the client's connect().
    await f.station.connect();
    await delay(80);
    assert.deepEqual(f.faults, ['station_unresponsive']);
    assert.equal(f.t.state('HB').connected, false);
  } finally {
    await f.t.close();
  }
});

test('a responsive session stays open and leaves no check behind', async () => {
  const f = homeBase({ bounds: { session: 40 } });
  try {
    await f.station.close();
    const listeners = ['close', 'camera info params'].map((name) => f.station.listenerCount(name));
    await f.t.connect('HB');
    await delay(80);
    assert.deepEqual(f.faults, []);
    assert.equal(f.t.state('HB').connected, true);
    assert.deepEqual(
      ['close', 'camera info params'].map((name) => f.station.listenerCount(name)),
      listeners,
    );
  } finally {
    await f.t.close();
  }
});

test('a standalone owner gets the state request without the check', async () => {
  const f = homeBase({ silent: [1], bounds: { session: 40 } });
  f.t.standalone.add('HB');
  try {
    await f.station.close();
    await f.t.connect('HB');
    await delay(80);
    assert.equal(f.count('read'), 1);
    assert.deepEqual(f.faults, []);
    assert.equal(f.t.state('HB').connected, true);
  } finally {
    await f.t.close();
  }
});

test('a state refresh closes a session that does not answer', async () => {
  const f = homeBase({ silent: [0] });
  try {
    await assert.rejects(f.t.refreshStationState('HB'), { code: 'device_request_timeout' });
    assert.equal(f.count('close'), 1);
    assert.equal(f.t.state('HB').connected, false);
  } finally {
    await f.t.close();
  }
});

test('a cancelled state refresh leaves the session open', async () => {
  const f = homeBase({ silent: [0] });
  const abort = new AbortController();
  try {
    const refresh = f.t.refreshStationState('HB', abort.signal);
    await delay(10);
    abort.abort();
    await assert.rejects(refresh, { code: 'cancelled' });
    assert.equal(f.count('close'), 0);
    assert.equal(f.t.state('HB').connected, true);
  } finally {
    await f.t.close();
  }
});

test('a station replaced before its session check ends gets no fault and no close', async () => {
  const f = homeBase({ silent: [1], bounds: { session: 40 } });
  try {
    await f.station.close();
    await f.t.connect('HB');
    // A rediscovery disposes the station and drops its listeners before the check ends.
    f.station.removeAllListeners();
    f.t.stations.delete('HB');
    await delay(80);
    assert.deepEqual(f.faults, []);
    assert.equal(f.count('close'), 1);
  } finally {
    await f.t.close();
  }
});

test('a state refresh leaves a session alone that another operation holds', async () => {
  const f = homeBase({ silent: [0] });
  try {
    // A preset move or guard command holds the session.
    f.t.commands.add('HB');
    await assert.rejects(f.t.refreshStationState('HB'), { code: 'device_request_timeout' });
    assert.equal(f.count('close'), 0);
    assert.equal(f.t.state('HB').connected, true);
  } finally {
    f.t.commands.delete('HB');
    await f.t.close();
  }
});

test('a rediscovery that replaces the station during its session check gets no fault', async () => {
  const f = homeBase({ silent: [1], bounds: { session: 40 } });
  let release;
  // The disposal of the old station is still running when the check would end.
  f.station.dispose = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  try {
    await f.station.close();
    await f.t.connect('HB');
    // The HomeBase left the inventory.
    const reload = f.t.load(new Map()).catch(() => undefined);
    await delay(80);
    assert.deepEqual(f.faults, []);
    assert.equal(f.count('close'), 1);
    release?.();
    await reload;
  } finally {
    release?.();
    await f.t.close();
  }
});
