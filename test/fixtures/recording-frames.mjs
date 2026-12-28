// Independently generated, disposable test data. No recordings or account keys.
import { createCipheriv, createECDH, createHmac, randomBytes } from 'node:crypto';
import { encryptPayloadData, eufyKDF } from '../../dist/vendor/p2p/utils.js';

export function sampleFrames() {
  const owner = createECDH('prime256v1'),
    sender = createECDH('prime256v1');
  owner.generateKeys();
  sender.generateKeys();
  const keys = eufyKDF(sender.computeSecret(owner.getPublicKey()));
  const iv = randomBytes(16),
    key = randomBytes(32);
  const wrapped = Buffer.concat([iv, encryptPayloadData(key, keys.subarray(0, 16), iv)]);
  const envelope = Buffer.concat([
    sender.getPublicKey(undefined, 'compressed'),
    wrapped,
    createHmac('sha256', keys.subarray(16)).update(wrapped).digest(),
  ]);
  function seal(plain, video) {
    const header = video ? 22 : 16;
    const nonce = randomBytes(12);
    const enc = createCipheriv('aes-256-gcm', key, nonce);
    enc.setAAD(Buffer.from('eufy security'));
    const bytes = Buffer.concat([enc.update(plain.subarray(header)), enc.final()]);
    return Buffer.concat([
      plain.subarray(0, header),
      video ? envelope : Buffer.alloc(0),
      enc.getAuthTag(),
      nonce,
      bytes,
    ]);
  }
  return { owner, video: (frame) => seal(frame, true), audio: (frame) => seal(frame, false) };
}
