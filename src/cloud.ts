import { createCipheriv, createECDH, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { homeBase2Pair } from './device-profiles.js';
import {
  MEGA_PRESET_KEY,
  buildKeyExchange,
  finalizeKeyExchange,
  generateKeyIdent,
  megaEncryptBody,
  megaDecryptBody,
  sharedKeyToAesKey,
  sharedKeySigningKey,
  xSignature,
  type MegaIdentity,
} from './crypto.js';
import {
  EufyError,
  type AuthAnswer,
  type AuthState,
  type ClientOptions,
  type Session,
  type EventSession,
  type WireDevice,
} from './types.js';

interface Result {
  code: number;
  data?: unknown;
}
const LOGIN_KEY =
  '04c5c00c4f8d1197cc7c3167c52bf7acb054d722f0ef08dcd7e0883236e0d72a3868d9750cb47fa4619248f3d83f0f662671dadc6e2d31c2f41db0161651c7c076';
const object = (x: unknown): Record<string, unknown> => {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new EufyError('invalid_response');
  return x as Record<string, unknown>;
};
export { object as responseObject };
const allowedHost = (host: string): boolean =>
  /^(?:mega|app-[a-z]+)-(?:eu|us)-pr\.eufy\.com$/.test(host);
const success = (code: number) => code === 0 || code === 200;
/** The cloud no longer knows the key-exchange identity. The cached copy is unusable. */
const identityRejected = (code: unknown): boolean => code === 4404 || code === 4416;

// ha-eufy-cam#550. An explicit EU exception for a single recording, never a fallback.
// This is the app's public protocol preset for this category, not a station or user key.
const RECORDING_PRESET = '118c12c81e211149304bd70a0c071d01';
const RECORDING_HOST = 'security-app-eu.eufylife.com';
const EXCHANGE = '/v3/openapi/oauth/key/exchange';
const CIPHERS = '/v3/app/cipher/get_ciphers';

export class MegaCloud {
  private readonly lifetime = new AbortController();
  private readonly request: typeof fetch;
  private session?: Session;
  private login = 0;
  /** A local session boundary without exposing a token or account identifier. */
  get loginSequence(): number {
    return this.login;
  }
  private queue: Promise<unknown> = Promise.resolve();
  private writes: Promise<void> = Promise.resolve();
  private readonly identityPending = new Map<
    string,
    { promise: Promise<MegaIdentity>; controller: AbortController; waiters: number }
  >();
  private nextRequest = 0;
  private readonly timeout: number;
  private readonly interval: number;
  private readonly allowDeletion: boolean;
  private readonly allowRecordingKeys: boolean;
  constructor(private readonly options: ClientOptions) {
    if (!/^[a-z]{2}$/i.test(options.credentials.country)) throw new EufyError('invalid_country');
    this.allowDeletion = options.homeBase2Deletion === true;
    this.allowRecordingKeys = options.homeBase2Playback === true;
    this.request = options.fetch ?? fetch;
    this.timeout = options.requestTimeoutMs ?? 15000;
    this.interval = options.minRequestIntervalMs ?? 3000;
    if (
      !Number.isFinite(this.timeout) ||
      this.timeout < 1 ||
      !Number.isFinite(this.interval) ||
      this.interval < 0
    )
      throw new EufyError('invalid_timeout');
  }
  close(): void {
    this.lifetime.abort();
  }
  get connected(): boolean {
    const s = this.session;
    return (
      !this.lifetime.signal.aborted &&
      !!s &&
      s.phase === 'authenticated' &&
      !!s.token &&
      !!s.userId &&
      (s.expiresAt ?? 0) > Date.now() / 1000 + 60
    );
  }
  private hash(deviceId: string): string {
    const { email, password } = this.options.credentials;
    return createHash('sha256').update(`${deviceId}:${email}:${password}`).digest('hex');
  }
  private async initialize(): Promise<void> {
    if (this.session) return;
    const saved = await this.options.sessionStore.load();
    const country = this.options.credentials.country.toLowerCase();
    if (
      saved?.version === 1 &&
      saved.country === country &&
      /^[a-f0-9]{32}$/.test(saved.deviceId) &&
      saved.accountHash === this.hash(saved.deviceId)
    ) {
      if (saved.domain && !allowedHost(saved.domain)) throw new EufyError('invalid_session_domain');
      this.session = saved;
    } else {
      const deviceId = generateKeyIdent();
      this.session = {
        version: 1,
        country,
        deviceId,
        accountHash: this.hash(deviceId),
        phase: 'new',
        identities: {},
      };
    }
  }
  private async persist(): Promise<void> {
    const snapshot = structuredClone(this.session!);
    const write = this.writes.then(() => this.options.sessionStore.save(snapshot));
    this.writes = write.catch(() => {});
    await write;
  }
  async flush(): Promise<void> {
    await this.writes;
  }
  getEventSession(): EventSession | undefined {
    return this.session?.events ? structuredClone(this.session.events) : undefined;
  }
  async saveEventSession(events: EventSession): Promise<void> {
    if (!this.session) throw new EufyError('authentication_required');
    this.session.events = structuredClone(events);
    await this.persist();
  }
  private host(service: string): string {
    if (!/^[a-z]+$/.test(service)) throw new EufyError('invalid_service');
    const domain = this.session?.domain;
    if (!domain?.startsWith('mega-')) throw new EufyError('domain_unresolved');
    return domain.replace(/^mega-/, `app-${service}-`);
  }
  private async post(
    host: string,
    path: string,
    makeRequest: () => RequestInit,
    signal?: AbortSignal,
    recording = false,
  ): Promise<Result> {
    const allowed = recording
      ? this.homeBase2Playback && host === RECORDING_HOST && (path === EXCHANGE || path === CIPHERS)
      : allowedHost(host);
    if (!allowed || !path.startsWith('/') || path.includes('?') || path.includes('#'))
      throw new EufyError('endpoint_not_allowed');
    const abort = AbortSignal.any([this.lifetime.signal, ...(signal ? [signal] : [])]);
    const requestAbort = AbortSignal.any([abort, AbortSignal.timeout(this.timeout)]);
    const operation = this.queue
      .catch(() => {})
      .then(async () => {
        const started = Date.now();
        try {
          requestAbort.throwIfAborted();
          await delay(Math.max(0, this.nextRequest - Date.now()), undefined, {
            signal: requestAbort,
          });
          requestAbort.throwIfAborted();
          // Sign only after waiting for our slot. Never replay a previous signature.
          // A request that is refused before sending leaves the slot to the next one.
          const init = makeRequest();
          this.nextRequest = Date.now() + this.interval;
          const response = await this.request(`https://${host}${path}`, {
            ...init,
            method: 'POST',
            redirect: 'error',
            signal: requestAbort,
          });
          const reader = response.body?.getReader();
          const chunks: Uint8Array[] = [];
          let size = 0;
          if (reader)
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.length;
                if (size > 2 * 1024 * 1024) throw new EufyError('response_too_large');
                chunks.push(value);
              }
            } finally {
              await reader.cancel().catch(() => {});
            }
          const body = Buffer.concat(chunks).toString('utf8');
          let parsed: Record<string, unknown> | undefined;
          try {
            parsed = object(JSON.parse(body));
          } catch {
            parsed = undefined;
          }
          const code = parsed?.code;
          // Consumer diagnostics must never alter protocol or authentication behavior.
          try {
            this.options.diagnostics?.({
              operation: 'cloud_request',
              host,
              path,
              status: response.status,
              code: typeof code === 'number' ? code : undefined,
              elapsedMs: Date.now() - started,
            });
          } catch {}
          // The cloud delivers a rejected identity (4404/4416) with a non-2xx status such
          // as 463. Return that body so signed() discards the cached identity. Every other
          // non-2xx response remains an http_error.
          if (!response.ok && !identityRejected(code))
            throw new EufyError('http_error', response.status);
          if (!parsed || typeof code !== 'number') throw new EufyError('invalid_response');
          return { code, data: parsed.data };
        } catch (error) {
          if (error instanceof EufyError) throw error;
          if (requestAbort.aborted)
            throw new EufyError(abort.aborted ? 'cancelled' : 'request_timeout');
          throw new EufyError('request_failed');
        }
      });
    // The queue only needs completion. Do not retain response bodies between requests.
    this.queue = operation.then(
      () => undefined,
      () => undefined,
    );
    // Queueing also consumes the deadline. A cancelled queued request never sends.
    return new Promise<Result>((resolve, reject) => {
      const cancel = () => reject(new EufyError(abort.aborted ? 'cancelled' : 'request_timeout'));
      if (requestAbort.aborted) cancel();
      else requestAbort.addEventListener('abort', cancel, { once: true });
      operation.then(
        (result) => {
          requestAbort.removeEventListener('abort', cancel);
          resolve(result);
        },
        (error) => {
          requestAbort.removeEventListener('abort', cancel);
          reject(error);
        },
      );
    });
  }
  private headers(): Record<string, string> {
    const s = this.session!;
    const h: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      'app-name': 'eufy_mega',
      'app-version': '6.0.51_26722',
      app_version: '6.0.51_26722',
      'os-type': 'android',
      os_type: 'android',
      'os-version': '14',
      os_version: '14',
      'phone-model': 'Pixel 8',
      phone_model: 'Pixel 8',
      'model-type': 'PHONE',
      'user-agent': 'ktor-client',
      openudid: s.deviceId,
      country: s.country.toUpperCase(),
      language: s.country,
      ab_code: s.country,
      'x-encryption-info': 'algo_ecdh',
      'x-replay-info': 'replay',
      'test-flag': 'false',
    };
    if (s.userId) h.gtoken = createHash('md5').update(s.userId).digest('hex');
    if (s.token) {
      h['x-auth-token'] = s.token;
      h.authorization = s.token;
    }
    return h;
  }
  private async signed(
    host: string,
    path: string,
    payload: unknown,
    identity: MegaIdentity | undefined,
    bootstrap?: { keyIdent: string; encrypted: string },
    signal?: AbortSignal,
    token?: string,
    validateSelection?: () => void,
  ): Promise<Result> {
    const recording = validateSelection !== undefined;
    const result = await this.post(
      host,
      path,
      () => {
        // A call of a session that ended while it waited is not sent (ha-eufy-cam#417).
        if (token !== undefined && this.session?.token !== token)
          throw new EufyError('authentication_required');
        if (recording && (!token || !this.homeBase2Playback))
          throw new EufyError('recording_cipher_unavailable');
        // Recheck inside the queue, after throttling, immediately before *each* request.
        validateSelection?.();
        if (!identity && !bootstrap) throw new EufyError('identity_missing');
        const value =
          bootstrap?.encrypted ??
          megaEncryptBody(JSON.stringify(payload), sharedKeyToAesKey(identity!.sharedKey));
        const timestamp = String(Math.floor(Date.now() / 1000));
        const nonce = generateKeyIdent();
        return {
          headers: {
            ...this.headers(),
            ...(recording &&
              !bootstrap && { category: 'eufy_security', 'app-tab': 'eufy_security' }),
            'x-key-ident': bootstrap?.keyIdent ?? identity!.keyIdent,
            'x-request-ts': timestamp,
            'x-request-once': nonce,
            'x-signature': xSignature(
              bootstrap
                ? recording
                  ? RECORDING_PRESET
                  : MEGA_PRESET_KEY
                : sharedKeySigningKey(identity!.sharedKey),
              timestamp,
              nonce,
              value,
            ),
          },
          body: bootstrap ? JSON.stringify({ client_public_key: value }) : value,
        };
      },
      signal,
      recording,
    );
    if (!recording && identityRejected(result.code)) {
      this.session!.identities = {};
      await this.persist();
    }
    return result;
  }
  get homeBase2Playback(): boolean {
    return (
      this.allowRecordingKeys && this.connected && this.session?.domain === 'mega-eu-pr.eufy.com'
    );
  }

  /** Match the signed-in account locally. A shared inventory alone grants no control. */
  ownsStation(owner: WireDevice): boolean {
    const userId = this.session?.userId;
    return (
      this.connected &&
      typeof userId === 'string' &&
      !!userId.trim() &&
      owner.member?.admin_user_id === userId
    );
  }

  /** #563. A shared administrator needs the grant on the actual device and
   * its HomeBase. A guest or an ambiguous share never inherits the owner's ID. */
  canConfigure(owner: WireDevice, target: WireDevice): boolean {
    const user = this.session?.userId;
    const admin = owner.member?.admin_user_id;
    if (
      !this.connected ||
      typeof user !== 'string' ||
      !user.trim() ||
      typeof admin !== 'string' ||
      !admin.trim()
    )
      return false;
    if (this.ownsStation(owner)) return !target.member || target.member.admin_user_id === user;
    if (owner.device_model !== 'T8030') return false;
    const administrator = (row: WireDevice) =>
      row.member?.member_user_id === user &&
      row.member.member_type === 1 &&
      row.member.admin_user_id === owner.member.admin_user_id;
    return administrator(owner) && administrator(target);
  }
  canDeleteRecording(owner: WireDevice, camera: WireDevice): boolean {
    return this.allowDeletion && homeBase2Pair(camera, owner) && this.ownsStation(owner);
  }
  canPlayRecording(owner: WireDevice, camera: WireDevice): boolean {
    return this.homeBase2Playback && homeBase2Pair(camera, owner) && this.ownsStation(owner);
  }
  /** Only the selected camera, station and positive cipher ID from the local history.
   * Keep the category identity and response out of the session store. */
  async recordingKey(
    owner: WireDevice,
    camera: WireDevice,
    cipherId: number,
    signal: AbortSignal,
    validateSelection: () => void,
  ) {
    const token = this.session?.token;
    const userId = owner.member?.admin_user_id;
    if (
      !this.canPlayRecording(owner, camera) ||
      !token ||
      typeof userId !== 'string' ||
      !userId.trim() ||
      userId.length > 128 ||
      !Number.isSafeInteger(cipherId) ||
      cipherId <= 0 ||
      cipherId > 255
    )
      throw new EufyError('recording_cipher_unavailable');
    try {
      const exchange = buildKeyExchange(RECORDING_PRESET);
      const hello = await this.signed(
        RECORDING_HOST,
        EXCHANGE,
        undefined,
        undefined,
        { keyIdent: exchange.keyIdent, encrypted: exchange.clientPublicKeyBody },
        signal,
        token,
        validateSelection,
      );
      if (!success(hello.code)) throw new EufyError('recording_cipher_unavailable');
      const key = object(hello.data).server_public_key;
      if (typeof key !== 'string') throw new EufyError('recording_cipher_unavailable');
      const identity = finalizeKeyExchange(
        exchange.ecdh,
        key,
        exchange.keyIdent,
        exchange.clientPublicKey,
        RECORDING_PRESET,
      );
      const answer = await this.signed(
        RECORDING_HOST,
        CIPHERS,
        {
          cipher_ids: [cipherId],
          user_id: userId,
          station_sn: owner.device_sn,
        },
        identity,
        undefined,
        signal,
        token,
        validateSelection,
      );
      if (
        !this.homeBase2Playback ||
        this.session?.token !== token ||
        !success(answer.code) ||
        typeof answer.data !== 'string'
      )
        throw new EufyError('recording_cipher_unavailable');
      const result: unknown = JSON.parse(
        megaDecryptBody(answer.data, sharedKeyToAesKey(identity.sharedKey)),
      );
      if (!Array.isArray(result) || result.length !== 1)
        throw new EufyError('recording_cipher_unavailable');
      const row = object(result[0]);
      const ecc = row.ecc_private_key;
      if (
        row.cipher_id !== cipherId ||
        row.user_id !== userId ||
        (row.station_sn !== undefined && row.station_sn !== owner.device_sn) ||
        typeof ecc !== 'string' ||
        !/^[0-9a-f]{64}$/i.test(ecc)
      )
        throw new EufyError('recording_cipher_unavailable');
      const keyPair = createECDH('prime256v1');
      const secret = Buffer.from(ecc, 'hex');
      try {
        keyPair.setPrivateKey(secret);
      } finally {
        secret.fill(0);
      }
      return keyPair;
    } catch (error) {
      if (error instanceof EufyError && error.code === 'recording_expired')
        throw new EufyError('recording_expired');
      throw new EufyError(
        signal.aborted || this.lifetime.signal.aborted
          ? 'cancelled'
          : 'recording_cipher_unavailable',
      );
    }
  }
  private async identity(signal?: AbortSignal): Promise<MegaIdentity> {
    const host = this.host('openapi');
    const cached = this.session!.identities[host];
    if (cached) return cached;
    if (signal?.aborted) throw new EufyError('cancelled');
    let entry = this.identityPending.get(host);
    if (entry?.controller.signal.aborted) {
      this.identityPending.delete(host);
      entry = undefined;
    }
    if (!entry) {
      const controller = new AbortController();
      const promise = (async () => {
        const exchange = buildKeyExchange();
        const result = await this.signed(
          host,
          '/openapi/oauth/key/exchange',
          undefined,
          undefined,
          { keyIdent: exchange.keyIdent, encrypted: exchange.clientPublicKeyBody },
          controller.signal,
        );
        if (!success(result.code)) throw new EufyError('key_exchange_failed', result.code);
        const key = object(result.data).server_public_key;
        if (typeof key !== 'string') throw new EufyError('invalid_key_exchange');
        const identity = finalizeKeyExchange(
          exchange.ecdh,
          key,
          exchange.keyIdent,
          exchange.clientPublicKey,
        );
        this.session!.identities[host] = identity;
        await this.persist();
        return identity;
      })();
      entry = { promise, controller, waiters: 0 };
      this.identityPending.set(host, entry);
      void promise
        .finally(() => {
          if (this.identityPending.get(host) === entry) this.identityPending.delete(host);
        })
        .catch(() => {});
    }
    entry.waiters += 1;
    let released = false;
    const release = (aborted: boolean) => {
      if (released) return;
      released = true;
      entry.waiters -= 1;
      if (aborted && entry.waiters <= 0) {
        if (this.identityPending.get(host) === entry) this.identityPending.delete(host);
        entry.controller.abort();
      }
    };
    if (!signal) {
      try {
        return await entry.promise;
      } finally {
        release(false);
      }
    }
    return new Promise<MegaIdentity>((resolve, reject) => {
      const cancel = () => {
        release(true);
        reject(new EufyError('cancelled'));
      };
      if (signal.aborted) {
        cancel();
        return;
      }
      signal.addEventListener('abort', cancel, { once: true });
      entry.promise.then(
        (value) => {
          signal.removeEventListener('abort', cancel);
          release(false);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener('abort', cancel);
          release(false);
          reject(error);
        },
      );
    });
  }
  private async raw(
    service: string,
    path: string,
    payload: unknown,
    signal?: AbortSignal,
    token?: string,
  ): Promise<Result> {
    const identity = await this.identity(signal);
    const result = await this.signed(
      this.host(service),
      path,
      payload,
      identity,
      undefined,
      signal,
      token,
    );
    if (typeof result.data === 'string' && success(result.code)) {
      try {
        result.data = JSON.parse(
          megaDecryptBody(result.data, sharedKeyToAesKey(identity.sharedKey)),
        );
      } catch {
        throw new EufyError('response_decryption_failed');
      }
    }
    return result;
  }
  async call(
    service: string,
    path: string,
    payload: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this.connected) throw new EufyError('authentication_required');
    const token = this.session!.token!;
    let result: Result;
    try {
      result = await this.raw(service, path, payload, signal, token);
    } catch (error) {
      // HTTP 401 means the cloud no longer accepts the stored token, also before
      // its expiry time (ha-eufy-cam#417). End the session so that the next
      // connect() signs in with the password. Nothing is retried here.
      if (error instanceof EufyError && error.code === 'http_error' && error.remoteCode === 401) {
        await this.endSession(token);
        throw new EufyError('authentication_required', 401);
      }
      throw error;
    }
    if (!success(result.code)) throw new EufyError('request_rejected', result.code);
    return result.data;
  }
  /** Ends the authenticated session of this token. A newer login is left alone. */
  private async endSession(token: string): Promise<void> {
    const s = this.session;
    if (!s || s.phase !== 'authenticated' || s.token !== token) return;
    s.phase = 'new';
    delete s.token;
    delete s.userId;
    delete s.expiresAt;
    try {
      await this.persist();
    } catch {
      // The session has ended in memory. A stored copy that still holds the
      // token is refused and ended again after the next restart.
    }
  }
  async connect(answer?: AuthAnswer, signal?: AbortSignal): Promise<AuthState> {
    await this.initialize();
    const s = this.session!;
    if (this.connected && !answer) return { state: 'connected' };
    // Only the cloud can tell whether connect actually renews authentication.
    // The old session may have expired while initialize() yielded.
    this.login++;
    if (s.phase === 'locked') return { state: 'locked' };
    if (s.phase === 'verification' && !answer) return { state: 'verification_required' };
    if (s.phase === 'captcha' && !answer) return this.captcha(signal);
    if (!s.domain) {
      const domain = `mega-${s.country === 'us' ? 'us' : 'eu'}-pr.eufy.com`;
      const result = await this.post(
        domain,
        '/passport/estimate_domain',
        () => ({ headers: this.headers(), body: JSON.stringify({ ab: s.country, mode: 1 }) }),
        signal,
      );
      if (!success(result.code)) throw new EufyError('domain_discovery_failed', result.code);
      const resolved = object(result.data).domain;
      if (typeof resolved !== 'string' || !allowedHost(resolved) || !resolved.startsWith('mega-'))
        throw new EufyError('invalid_region');
      s.domain = resolved;
    }
    if (s.phase === 'authenticated') {
      s.phase = 'new';
      delete s.token;
      delete s.userId;
      delete s.expiresAt;
    }
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const key = ecdh.computeSecret(Buffer.from(LOGIN_KEY, 'hex'));
    const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
    const password =
      cipher.update(this.options.credentials.password, 'utf8', 'base64') + cipher.final('base64');
    const result = await this.raw(
      'passport',
      '/passport/login',
      {
        email: this.options.credentials.email,
        password,
        ab: s.country,
        client_secret_info: { public_key: ecdh.getPublicKey('hex') },
        login_id: '',
        verify_code: answer && 'verifyCode' in answer ? answer.verifyCode : '',
        captcha_id: answer && 'captchaId' in answer ? answer.captchaId : '',
        answer: answer && 'answer' in answer ? answer.answer : '',
      },
      signal,
    );
    if ([100028, 100027].includes(result.code)) {
      s.phase = 'locked';
      await this.persist();
      return { state: 'locked' };
    }
    if ([100032, 100033].includes(result.code)) {
      s.phase = 'captcha';
      await this.persist();
      return this.captcha(signal);
    }
    if (!success(result.code)) {
      await this.persist();
      throw new EufyError('authentication_rejected', result.code);
    }
    const data = object(result.data);
    const token = data.auth_token ?? data.token;
    const userId = data.user_id ?? data.userId;
    if (
      typeof token !== 'string' ||
      !token ||
      typeof userId !== 'string' ||
      !userId ||
      typeof data.token_expires_at !== 'number'
    )
      throw new EufyError('invalid_authentication');
    s.token = token;
    s.userId = userId;
    s.expiresAt = data.token_expires_at;
    if (data.fa_info && object(data.fa_info).step === 26052) {
      const send = s.phase !== 'verification';
      s.phase = 'verification';
      await this.persist();
      if (send) {
        const result = await this.raw(
          'push',
          '/app/sendmsg/verify_code',
          { message_type: 2, biz_type: 1004, transaction: String(Date.now()) },
          signal,
        );
        if (!success(result.code)) throw new EufyError('verification_send_failed', result.code);
      }
      return { state: 'verification_required' };
    }
    s.phase = 'authenticated';
    await this.persist();
    return { state: 'connected' };
  }
  private async captcha(signal?: AbortSignal): Promise<AuthState> {
    const result = await this.raw(
      'passport',
      '/passport/generate/captcha',
      { captcha_type: 'PIC', biz_type: 0 },
      signal,
    );
    if (!success(result.code)) throw new EufyError('captcha_failed', result.code);
    const data = object(result.data);
    if (typeof data.captcha_id !== 'string' || typeof data.item !== 'string')
      throw new EufyError('invalid_captcha');
    return { state: 'captcha_required', captchaId: data.captcha_id, image: data.item };
  }
}
