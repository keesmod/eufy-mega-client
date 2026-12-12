import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, stat, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EufyMegaClient, FileSessionStore } from '../dist/index.js';
import { MegaCloud } from '../dist/cloud.js';
import { cloudFixture as fixture } from './fixtures/mega-cloud.mjs';

test('fresh encrypted Mega login and station/camera discovery, no legacy requests', async () => {
  const f = fixture(),
    c = new EufyMegaClient(f.options);
  try {
    assert.equal((await c.connect()).state, 'connected');
    const devices = await c.listDevices();
    assert.deepEqual(
      devices.map((d) => d.model),
      ['T8030', 'T8160'],
    );
    assert.equal(devices[1].stationId, 'HBTEST');
    assert.equal(devices[0].firmware, '3.8.6.0');
    assert.equal(f.session().phase, 'authenticated');
    assert.deepEqual(
      f.calls.map((x) => x.path),
      [
        '/passport/estimate_domain',
        '/openapi/oauth/key/exchange',
        '/passport/login',
        '/app/house/get_devs_list',
      ],
    );
    assert.equal(JSON.stringify(f.diagnostics).includes('secret'), false);
    for (const x of f.diagnostics)
      assert.deepEqual(Object.keys(x).sort(), [
        'code',
        'elapsedMs',
        'host',
        'operation',
        'path',
        'status',
      ]);
  } finally {
    c.close();
  }
});
test('resume does not repeat login or discard station inventory access', async () => {
  const f = fixture();
  let c = new EufyMegaClient(f.options);
  await c.connect();
  c.close();
  const n = f.calls.length;
  c = new EufyMegaClient(f.options);
  try {
    await c.connect();
    await c.listDevices();
    assert.equal(f.calls.length, n + 1);
  } finally {
    c.close();
  }
});
test('provisional 2FA session is never considered authenticated or repeatedly emailed', async () => {
  const f = fixture({ verify: true }),
    c = new EufyMegaClient(f.options);
  try {
    assert.equal((await c.connect()).state, 'verification_required');
    assert.equal(c.connected, false);
    await assert.rejects(c.listDevices(), { code: 'authentication_required' });
    const n = f.calls.length;
    assert.equal((await c.connect()).state, 'verification_required');
    assert.equal(f.calls.length, n);
    assert.equal((await c.connect({ verifyCode: '123456' })).state, 'connected');
    assert.equal(f.calls.filter((x) => x.path === '/app/sendmsg/verify_code').length, 1);
  } finally {
    c.close();
  }
});
test('lockout persists and prevents further automatic login requests', async () => {
  const f = fixture({ lock: true });
  let c = new EufyMegaClient(f.options);
  assert.equal((await c.connect()).state, 'locked');
  c.close();
  const n = f.calls.length;
  c = new EufyMegaClient(f.options);
  assert.equal((await c.connect()).state, 'locked');
  assert.equal(f.calls.length, n);
  c.close();
});
test('inventory fails on missing data or a server cap', async () => {
  for (const options of [{ malformed: true }, { inventory: Array(100).fill({}) }]) {
    const f = fixture(options),
      c = new EufyMegaClient(f.options);
    try {
      await c.connect();
      await assert.rejects(c.listDevices());
    } finally {
      c.close();
    }
  }
});
test('changed account cannot restore an authenticated session belonging to another account', async () => {
  const f = fixture();
  const c = new EufyMegaClient(f.options);
  await c.connect();
  c.close();
  const oldId = f.session().deviceId;
  const next = new EufyMegaClient({
    ...f.options,
    credentials: { ...f.options.credentials, email: 'second@example.invalid' },
  });
  try {
    await next.connect();
    assert.notEqual(f.session().deviceId, oldId);
  } finally {
    next.close();
  }
});
test('untrusted saved domain cannot receive authentication secrets', async () => {
  const f = fixture();
  const id = '1'.repeat(32);
  let requested = false;
  const c = new EufyMegaClient({
    ...f.options,
    fetch: async () => {
      requested = true;
      throw Error();
    },
    sessionStore: {
      load: async () => ({
        version: 1,
        deviceId: id,
        country: 'nl',
        accountHash: createHash('sha256')
          .update(`${id}:${f.options.credentials.email}:${f.options.credentials.password}`)
          .digest('hex'),
        domain: 'attacker.invalid',
        phase: 'new',
        identities: {},
      }),
      save: async () => {},
    },
  });
  await assert.rejects(c.connect(), { code: 'invalid_session_domain' });
  assert.equal(requested, false);
  c.close();
});
test('timeouts and close abort the owning request and sanitize its error', async () => {
  for (const close of [false, true]) {
    const f = fixture();
    const cloud = new MegaCloud({
      ...f.options,
      requestTimeoutMs: 30,
      fetch: async (_url, init) =>
        new Promise((resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(Error('secret request dump')), {
            once: true,
          });
        }),
    });
    const p = cloud.connect();
    if (close) setTimeout(() => cloud.close(), 5);
    await assert.rejects(p, { code: close ? 'cancelled' : 'request_timeout' });
    cloud.close();
  }
});
test('file session writes are atomic and private', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mega-session-test-'));
  try {
    const store = new FileSessionStore(join(dir, 'auth.session.json'));
    assert.equal(await store.load(), undefined);
    const value = {
      version: 1,
      country: 'nl',
      deviceId: 'a'.repeat(32),
      phase: 'new',
      identities: {},
      accountHash: 'fixture',
    };
    await store.save(value);
    assert.deepEqual(await store.load(), value);
    assert.equal((await stat(join(dir, 'auth.session.json'))).mode & 0o777, 0o600);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('expired Mega session recovers through a fresh Mega login', async () => {
  const f = fixture();
  let c = new EufyMegaClient(f.options);
  await c.connect();
  c.close();
  f.session().expiresAt = Math.floor(Date.now() / 1000) - 1;
  c = new EufyMegaClient(f.options);
  try {
    assert.equal((await c.connect()).state, 'connected');
    await c.listDevices();
    assert.equal(f.calls.filter((x) => x.path === '/passport/login').length, 2);
  } finally {
    c.close();
  }
});
/**
 * A client that restores the fixture's saved session as a copy, so the fixture
 * sees only what is saved, and whose first `refusals` inventory requests get 401.
 */
async function refusingClient(f, refusals = 1, store = f.options.sessionStore) {
  const login = new EufyMegaClient(f.options);
  await login.connect();
  login.close();
  const state = { refused: 0 };
  const client = new EufyMegaClient({
    ...f.options,
    sessionStore: {
      load: async () => structuredClone(await store.load()),
      save: (session) => store.save(session),
    },
    fetch: async (url, init) => {
      // The fixture still records the call and verifies its token and signature.
      const response = await f.options.fetch(url, init);
      if (state.refused < refusals && new URL(url).pathname === '/app/house/get_devs_list') {
        state.refused++;
        return new Response(JSON.stringify({ code: 401, msg: 'fixture' }), { status: 401 });
      }
      return response;
    },
  });
  return { client, state };
}
test('a stored token that the cloud refuses with HTTP 401 ends the session, and the next connect signs in again', async () => {
  const f = fixture();
  const { client: c, state } = await refusingClient(f);
  try {
    // The saved session is restored without a login, as before.
    assert.equal((await c.connect()).state, 'connected');
    assert.equal(f.calls.filter((x) => x.path === '/passport/login').length, 1);
    const identities = structuredClone(f.session().identities);
    let failure;
    await assert.rejects(c.listDevices(), (error) => {
      failure = error;
      return error.code === 'authentication_required' && error.remoteCode === 401;
    });
    assert.equal(failure.message, 'authentication_required (401)');
    assert.equal(c.connected, false);
    assert.equal(f.session().phase, 'new');
    for (const key of ['token', 'userId', 'expiresAt']) assert.equal(key in f.session(), false);
    assert.deepEqual(f.session().identities, identities);
    assert.equal(f.diagnostics.at(-1).status, 401);
    // Nothing is retried: a call before connect fails without a request.
    const sent = f.calls.length;
    await assert.rejects(c.listDevices(), {
      code: 'authentication_required',
      remoteCode: undefined,
    });
    assert.equal(f.calls.length, sent);
    assert.equal((await c.connect()).state, 'connected');
    assert.deepEqual(
      (await c.listDevices()).map((d) => d.model),
      ['T8030', 'T8160'],
    );
    assert.deepEqual(
      f.calls.slice(sent).map((x) => x.path),
      ['/passport/login', '/app/house/get_devs_list'],
    );
    assert.equal(f.session().phase, 'authenticated');
    assert.equal(state.refused, 1);
  } finally {
    c.close();
  }
});
test('a call that waits behind a refused one is not sent once the session has ended', async () => {
  const f = fixture();
  const { client: c, state } = await refusingClient(f);
  try {
    assert.equal((await c.connect()).state, 'connected');
    const sent = f.calls.length;
    const [first, second] = await Promise.allSettled([c.listDevices(), c.listDevices()]);
    assert.equal(first.reason.code, 'authentication_required');
    assert.equal(first.reason.remoteCode, 401);
    assert.equal(second.reason.code, 'authentication_required');
    assert.equal(second.reason.remoteCode, undefined);
    // Only the refused request reached the cloud, never one without its token.
    assert.deepEqual(
      f.calls.slice(sent).map((x) => x.path),
      ['/app/house/get_devs_list'],
    );
    assert.equal(state.refused, 1);
    assert.equal(f.session().phase, 'new');
  } finally {
    c.close();
  }
});
test('a call refused before sending leaves its request slot to the next request', async () => {
  const f = fixture();
  const interval = 300;
  const login = new EufyMegaClient(f.options);
  await login.connect();
  login.close();
  const sent = [];
  const timed = new EufyMegaClient({
    ...f.options,
    minRequestIntervalMs: interval,
    sessionStore: {
      load: async () => structuredClone(await f.options.sessionStore.load()),
      save: (session) => f.options.sessionStore.save(session),
    },
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      sent.push({ path, at: Date.now() });
      const response = await f.options.fetch(url, init);
      if (path === '/app/house/get_devs_list' && sent.length === 1)
        return new Response(JSON.stringify({ code: 401 }), { status: 401 });
      return response;
    },
  });
  try {
    assert.equal((await timed.connect()).state, 'connected');
    const calls = [timed.listDevices(), timed.listDevices(), timed.listDevices()];
    await Promise.allSettled(calls);
    assert.equal((await timed.connect()).state, 'connected');
    assert.deepEqual(
      sent.map((x) => x.path),
      ['/app/house/get_devs_list', '/passport/login'],
    );
    // One interval after the refused request, not one more per refused call.
    const gap = sent[1].at - sent[0].at;
    assert.ok(gap >= interval - 20 && gap < 2 * interval, `gap ${gap} ms`);
  } finally {
    timed.close();
  }
});
test('a refused session that cannot be saved still ends with authentication_required', async () => {
  const f = fixture();
  let failing = false;
  const store = {
    load: () => f.options.sessionStore.load(),
    save: async (session) => {
      if (failing) throw new Error('EACCES /private/session.json');
      await f.options.sessionStore.save(session);
    },
  };
  const { client: c } = await refusingClient(f, 1, store);
  try {
    assert.equal((await c.connect()).state, 'connected');
    failing = true;
    await assert.rejects(c.listDevices(), { code: 'authentication_required', remoteCode: 401 });
    assert.equal(c.connected, false);
    // The stored copy still holds the token and is ended again after a restart.
    assert.equal(f.session().phase, 'authenticated');
  } finally {
    c.close();
  }
});
test('HTTP errors other than 401 keep the stored session', async () => {
  for (const status of [403, 500]) {
    const f = fixture();
    const c = new EufyMegaClient({
      ...f.options,
      fetch: async (url, init) => {
        const response = await f.options.fetch(url, init);
        if (new URL(url).pathname === '/app/house/get_devs_list')
          return new Response(JSON.stringify({ code: status }), { status });
        return response;
      },
    });
    try {
      await c.connect();
      await assert.rejects(c.listDevices(), { code: 'http_error', remoteCode: status });
      assert.equal(c.connected, true);
      assert.equal(f.session().phase, 'authenticated');
      assert.equal(f.session().token, 'secret-auth-token');
    } finally {
      c.close();
    }
  }
});
test('already cancelled requests are rejected with a sanitized library error', async () => {
  const f = fixture(),
    c = new EufyMegaClient(f.options);
  try {
    await assert.rejects(c.connect(undefined, AbortSignal.abort('sensitive reason')), {
      code: 'cancelled',
    });
    assert.equal(f.calls.length, 0);
  } finally {
    c.close();
  }
});
test('a failing diagnostic consumer cannot break login', async () => {
  const f = fixture(),
    c = new EufyMegaClient({
      ...f.options,
      diagnostics: () => {
        throw Error('consumer bug');
      },
    });
  try {
    assert.equal((await c.connect()).state, 'connected');
  } finally {
    c.close();
  }
});
test('a rejected key-exchange identity behind HTTP 463 is cleared, persisted and renewed', async () => {
  for (const code of [4404, 4416]) {
    const f = fixture();
    let rejected = 0;
    const c = new EufyMegaClient({
      ...f.options,
      fetch: async (url, init) => {
        // The fixture still records the call and verifies its signature.
        const response = await f.options.fetch(url, init);
        if (rejected === 0 && new URL(url).pathname === '/app/house/get_devs_list') {
          rejected++;
          return new Response(JSON.stringify({ code, msg: 'fixture' }), { status: 463 });
        }
        return response;
      },
    });
    try {
      assert.equal((await c.connect()).state, 'connected');
      const [host] = Object.keys(f.session().identities);
      assert.equal(host, 'app-openapi-eu-pr.eufy.com');
      const before = f.session().identities[host].keyIdent;
      let failure;
      await assert.rejects(c.listDevices(), (error) => {
        failure = error;
        return error.code === 'request_rejected' && error.remoteCode === code;
      });
      assert.equal(failure.message, `request_rejected (${code})`);
      assert.deepEqual(f.session().identities, {});
      assert.equal(f.diagnostics.at(-1).status, 463);
      assert.equal(f.diagnostics.at(-1).code, code);
      // No automatic retry: the next explicit call performs a fresh key exchange.
      const devices = await c.listDevices();
      assert.deepEqual(
        devices.map((d) => d.model),
        ['T8030', 'T8160'],
      );
      assert.deepEqual(
        f.calls.map((x) => x.path),
        [
          '/passport/estimate_domain',
          '/openapi/oauth/key/exchange',
          '/passport/login',
          '/app/house/get_devs_list',
          '/openapi/oauth/key/exchange',
          '/app/house/get_devs_list',
        ],
      );
      assert.notEqual(f.session().identities[host].keyIdent, before);
      assert.equal(f.calls.at(-1).headers['x-key-ident'], f.session().identities[host].keyIdent);
      assert.equal(rejected, 1);
    } finally {
      c.close();
    }
  }
});

for (const [model, type] of [
  ['T8142', 15],
  ['T8134', 63],
]) {
  test(`${model} S220 is discovered beside existing cameras, with its HomeBase relationship`, async () => {
    const base = {
      category: 'eufy_security',
      device_sn: 'HBTEST',
      parent_sn: '',
      device_model: 'T8030',
      device_type: 18,
    };
    const camera = {
      category: 'eufy_security',
      device_sn: 'S220TEST',
      parent_sn: 'HBTEST',
      device_model: model,
      device_type: type,
      device_name: 'S220',
      main_sw_version: 'fixture',
    };
    const f = fixture({
      inventory: [
        base,
        camera,
        { ...camera, device_sn: 'EXISTING', device_model: 'T8160', device_type: 19 },
        { ...camera, device_sn: 'UNKNOWN', device_model: 'T9999' },
        { ...camera, device_sn: 'OTHER', category: 'other' },
      ],
    });
    const c = new EufyMegaClient(f.options);
    try {
      await c.connect();
      const devices = await c.listDevices();
      assert.deepEqual(
        devices.map((d) => d.model),
        ['T8030', model, 'T8160'],
      );
      assert.equal(devices[1].kind, 'camera');
      assert.equal(devices[1].stationId, 'HBTEST');
      assert.equal(devices[1].firmware, 'fixture');
      assert.equal(f.calls.at(-1).path, '/app/house/get_devs_list');
    } finally {
      await c.close();
    }
  });
  test(`${model} reports unsupported relationships without enabling operation`, async () => {
    for (const parent of ['', 'MISSING']) {
      const f = fixture({
        inventory: [
          {
            category: 'eufy_security',
            device_sn: 'S220TEST',
            parent_sn: parent,
            device_model: model,
            device_type: type,
          },
        ],
      });
      const c = new EufyMegaClient(f.options);
      try {
        await c.connect();
        const result = await c.discoverDevices();
        const code =
          parent === 'MISSING'
            ? 'unsupported_station'
            : model === 'T8134'
              ? 'standalone_transport_unverified'
              : 'invalid_device_relationship';
        assert.equal(result.issues[0].code, code);
        assert.equal(result.devices[0].id, 'S220TEST');
        await assert.rejects(c.startLive('S220TEST'), { code });
        assert.equal(c.transport.stations.size, 0);
      } finally {
        await c.close();
      }
    }
  });
}

test('non-JSON HTTP error page classifies as http_error and records diagnostics', async () => {
  const f = fixture();
  const c = new EufyMegaClient(f.options);
  try {
    await c.connect();
    const baseFetch = f.options.fetch;
    const cloud = new MegaCloud({
      ...f.options,
      fetch: async (url, init) => {
        if (String(url).endsWith('/app/house/get_devs_list')) {
          return new Response('<html>502 Bad Gateway</html>', {
            status: 502,
            headers: { 'content-type': 'text/html' },
          });
        }
        return baseFetch(url, init);
      },
    });
    await cloud.connect();
    await assert.rejects(cloud.call('security', '/app/house/get_devs_list', {}), {
      code: 'http_error',
      remoteCode: 502,
    });
    const last = f.diagnostics.at(-1);
    assert.equal(last.path, '/app/house/get_devs_list');
    assert.equal(last.status, 502);
    assert.equal(last.code, undefined);
    cloud.close();
  } finally {
    await c.close();
  }
});

test('concurrent cold calls coalesce key exchange into one request', async () => {
  const f = fixture();
  const cloud = new MegaCloud({ ...f.options, minRequestIntervalMs: 0 });
  try {
    await cloud.connect();
    // Clear cached identities to simulate a cold cache before concurrent signed calls.
    const saved = f.session();
    saved.identities = {};
    const second = new MegaCloud({ ...f.options, minRequestIntervalMs: 0 });
    try {
      await second.connect();
      const before = f.calls.filter((x) => x.path === '/openapi/oauth/key/exchange').length;
      await Promise.all([
        second.call('security', '/app/house/get_devs_list', {}),
        second.call('security', '/app/house/get_devs_list', {}),
      ]);
      const after = f.calls.filter((x) => x.path === '/openapi/oauth/key/exchange').length;
      assert.equal(after - before, 1);
    } finally {
      second.close();
    }
  } finally {
    cloud.close();
  }
});

test('a failed session persist does not poison a later flush during shutdown', async () => {
  const f = fixture();
  let failNext = false;
  const store = {
    load: () => f.options.sessionStore.load(),
    save: async (session) => {
      if (failNext) {
        failNext = false;
        throw new Error('disk full');
      }
      return f.options.sessionStore.save(session);
    },
  };
  const cloud = new MegaCloud({ ...f.options, sessionStore: store });
  try {
    await cloud.connect();
    failNext = true;
    await assert.rejects(cloud.saveEventSession({ persistentIds: ['p1'] }), /disk full/);
    await cloud.flush();
  } finally {
    cloud.close();
  }
});

test('cancelling one coalesced key-exchange waiter leaves another waiter intact, and cancelling the sole waiter lets an immediate retry succeed', async () => {
  const f = fixture();
  const baseFetch = f.options.fetch;
  const initCloud = new MegaCloud({ ...f.options, minRequestIntervalMs: 0 });
  await initCloud.connect();
  initCloud.close();
  f.session().identities = {};

  let holdExchange = true;
  let onExchangeEntered;
  let exchangeEntered = new Promise((resolve) => {
    onExchangeEntered = resolve;
  });
  let releaseExchange;
  const gatedFetch = async (url, init) => {
    if (String(url).endsWith('/openapi/oauth/key/exchange') && holdExchange) {
      holdExchange = false;
      onExchangeEntered();
      await new Promise((resolve, reject) => {
        releaseExchange = resolve;
        init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    }
    return baseFetch(url, init);
  };

  const cloud = new MegaCloud({ ...f.options, minRequestIntervalMs: 0, fetch: gatedFetch });
  try {
    await cloud.connect();
    // Sole waiter cancels; an immediate retry inside .catch() must start a fresh exchange and succeed.
    const sole = new AbortController();
    const firstCall = cloud.call('security', '/app/house/get_devs_list', {}, sole.signal);
    const retryPromise = firstCall.catch((error) => {
      assert.equal(error.code, 'cancelled');
      return cloud.call('security', '/app/house/get_devs_list', {});
    });
    await exchangeEntered;
    sole.abort();
    const retryResult = await retryPromise;
    assert.ok(retryResult);

    // Now clear identities again and test two concurrent waiters where only the first cancels.
    f.session().identities = {};
    holdExchange = true;
    exchangeEntered = new Promise((resolve) => {
      onExchangeEntered = resolve;
    });
    const cloud2 = new MegaCloud({ ...f.options, minRequestIntervalMs: 0, fetch: gatedFetch });
    try {
      await cloud2.connect();
      const ac1 = new AbortController();
      const ac2 = new AbortController();
      const p1 = cloud2.call('security', '/app/house/get_devs_list', {}, ac1.signal);
      const p2 = cloud2.call('security', '/app/house/get_devs_list', {}, ac2.signal);
      await exchangeEntered;
      ac1.abort();
      await assert.rejects(p1, { code: 'cancelled' });
      releaseExchange();
      assert.ok(await p2);
    } finally {
      cloud2.close();
    }
  } finally {
    cloud.close();
  }
});
