import { createDecipheriv, createHmac, timingSafeEqual, type ECDH } from 'node:crypto';
import { decryptPayloadData, eufyKDF } from './vendor/p2p/utils.js';
import type { RecordingDecoder } from './vendor/p2p/interfaces.js';
import { EufyError } from './types.js';

const aad = Buffer.from('eufy security');
const reject = (): never => {
  throw new EufyError('invalid_recording_frame');
};

/** The signed type-8 envelope from the selected recording. Verify before opening. */
function frameKey(owner: ECDH, envelope: Buffer): Buffer {
  if (envelope.length !== 129 || ![2, 3].includes(envelope[0]!)) return reject();
  const secret = owner.computeSecret(envelope.subarray(0, 33));
  const keys = eufyKDF(secret);
  secret.fill(0);
  try {
    const tag = createHmac('sha256', keys.subarray(16)).update(envelope.subarray(33, 97)).digest();
    if (!timingSafeEqual(tag, envelope.subarray(97))) return reject();
    const key = decryptPayloadData(
      envelope.subarray(49, 97),
      keys.subarray(0, 16),
      envelope.subarray(33, 49),
    );
    if (key.length !== 32) return reject();
    return key;
  } finally {
    keys.fill(0);
  }
}

/** ha-eufy-cam#550: state belongs to one local download. Never use it on live or HB3. */
export function recordingFrames(owner: ECDH | undefined, cipherId: number) {
  let key: Buffer | undefined;
  const decode: RecordingDecoder['decode'] = (kind, version, sign, data) => {
    const video = kind === 'video';
    const header = video ? 22 : 16;
    if (!owner || data.length < header) return reject();
    const length = data.readUInt32LE(0);
    if (!length || length > 32 * 1024 * 1024) return reject();
    if (version !== 8) {
      // A clear continuation follows a verified keyframe. The station can
      // align its payload to four bytes, which are outside the declared size.
      const size = header + length;
      if (
        video &&
        key &&
        sign === 0 &&
        data[4] === 0 &&
        version === 1 &&
        (data.length === size || data.length === header + Math.ceil(length / 4) * 4)
      )
        return data.subarray(0, size);
      return reject();
    }
    const offset = video ? header + 129 : header;
    if (sign !== cipherId || data.length !== offset + 28 + length) return reject();
    if (video) {
      if (data[4] !== 1) return reject();
      key?.fill(0);
      key = frameKey(owner, data.subarray(header, offset));
    }
    if (!key) return undefined;
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(offset + 16, offset + 28));
    decipher.setAAD(aad);
    decipher.setAuthTag(data.subarray(offset, offset + 16));
    return Buffer.concat([
      data.subarray(0, header),
      decipher.update(data.subarray(offset + 28)),
      decipher.final(),
    ]);
  };
  return {
    decode,
    close: () => {
      // A caller can keep a completed download handle and its cancel closure.
      owner = undefined;
      key?.fill(0);
      key = undefined;
    },
  };
}
