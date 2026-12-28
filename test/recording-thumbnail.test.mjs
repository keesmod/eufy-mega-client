import test from 'node:test';
import assert from 'node:assert/strict';
import { previewThumbnail } from '../dist/recording-thumbnail.js';
import { grayPreview } from './fixtures/recording-thumbnail.mjs';

test('preview size correction preserves all compressed data and is idempotent', () => {
  for (const detail of [false, true]) {
    const input = grayPreview({ detail });
    if (detail) assert.ok(input.includes(Buffer.of(255, 0)));
    const output = previewThumbnail(input);
    assert.deepEqual(output, grayPreview({ detail, width: 640, height: 360 }));
    assert.deepEqual(input, grayPreview({ detail }));
    assert.equal(previewThumbnail(output), output);
  }
});

test('real small JPEGs, other frame sizes and incomplete or oversized scans are unchanged', () => {
  const source = grayPreview();
  for (const input of [
    grayPreview({ units: 18 * 11 }),
    grayPreview({ units: 40 * 23 - 1 }),
    grayPreview({ units: 40 * 23 + 1 }),
    grayPreview({ width: 320, height: 180 }),
    grayPreview({ width: 640, height: 360 }),
    source.subarray(0, -2),
    Buffer.concat([source, Buffer.of(0)]),
    Buffer.from([255, 216, 255]),
  ])
    assert.equal(previewThumbnail(input), input);
});

test('only complete scans of at most 256,000 bytes qualify for size correction', () => {
  const extraBytes = 256_000 - grayPreview().length;
  const atLimit = grayPreview({ extraBytes });
  const aboveLimit = grayPreview({ extraBytes: extraBytes + 1 });
  assert.equal(atLimit.length, 256_000);
  assert.equal(aboveLimit.length, 256_001);
  assert.deepEqual(previewThumbnail(atLimit), grayPreview({ width: 640, height: 360, extraBytes }));
  assert.equal(previewThumbnail(aboveLimit) === aboveLimit, true);
});

test('invalid unused DC and AC symbols disqualify an otherwise matching JPEG', () => {
  const source = grayPreview();
  const dc = source.indexOf(Buffer.of(255, 0xc4));
  const ac = source.indexOf(Buffer.of(255, 0xc4), dc + 2);
  for (const [pos, value] of [
    [dc + 22, 255],
    [ac + 22, 0x20],
    [ac + 23, 0x0b],
  ]) {
    const input = Buffer.from(source);
    input[pos] = value;
    assert.equal(previewThumbnail(input) === input, true);
  }
});

test('unrecognized markers, malformed tables, padding and interrupted scans pass through', () => {
  const source = grayPreview({ detail: true });
  const marker = (id) => source.indexOf(Buffer.of(255, id));
  for (const [pos, value] of [
    [0, 0],
    [marker(0xe0) + 2, 255],
    [marker(0xe0) + 4, 0],
    [marker(0xc0) + 1, 0xc2],
    [marker(0xc0) + 11, 0x11],
    [marker(0xc4) + 5, 2],
    [marker(0xc4) + 4, 3],
    [marker(0xda) + 5, 3],
    [marker(0xda) + 14, 255],
    [marker(0x00) + 1, 0xd0],
    [source.length - 3, 0],
    [source.length - 1, 0],
  ]) {
    const input = Buffer.from(source);
    assert.notEqual(input[pos], value);
    input[pos] = value;
    assert.equal(previewThumbnail(input), input);
  }
});
