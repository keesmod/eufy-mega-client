import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import {
  completeHistory,
  calendarDate,
  pagedHistory,
  HISTORY_COUNT,
  HISTORY_PAGES,
} from '../dist/recordings.js';
import { downloadRecording } from '../dist/download.js';
import {
  advanceFrameTiming,
  listenFrameTiming,
  recordFrameTiming,
} from '../dist/vendor/p2p/frame-timing.js';

test('days exceeding 100 records are widened without losing any prefix records', async () => {
  const rows = Array.from({ length: 371 }, (_, record_id) => ({ record_id })),
    limits = [];
  const result = await completeHistory(async (limit) => {
    limits.push(limit);
    return rows.slice(0, limit);
  });
  assert.equal(result.length, 371);
  assert.deepEqual(limits, [100, 500]);
});
test('server caps, changing history, duplicate IDs and maximum size are never called complete', async () => {
  for (const read of [
    (limit) => Array.from({ length: 100 }, (_, record_id) => ({ record_id })),
    (limit) =>
      Array.from({ length: limit === 100 ? 100 : 120 }, (_, i) => ({
        record_id: i + (limit === 100 ? 0 : 1),
      })),
    (limit) => [{ record_id: 1 }, { record_id: 1 }],
    (limit) => Array.from({ length: limit }, (_, record_id) => ({ record_id })),
  ])
    await assert.rejects(completeHistory(async (limit) => read(limit)));
});
// ha-eufy-cam#380: a HomeBase 3 day read page by page with 10011 after a capped 10006.
const ids = (from, to) =>
  Array.from({ length: from - to + 1 }, (_, i) => ({ record_id: from - i }));
/** 10011 pages of `count` rows over the record IDs `newest` down to 1, as a HomeBase 3 pages. */
const historyStation = (newest, count = HISTORY_COUNT) => {
  const starts = [];
  return {
    starts,
    read: async (startId) => {
      starts.push(startId);
      const top = startId === 0 ? newest : startId;
      const rows = ids(top, Math.max(1, top - count + 1));
      return { rows, endId: rows.at(-1)?.record_id };
    },
  };
};
test('a capped day is read page by page from the newest row, each page from the last cursor', async () => {
  const station = historyStation(130);
  const rows = await pagedHistory(station.read, ids(130, 31));
  assert.deepEqual(
    rows.map((r) => r.record_id),
    ids(130, 1).map((r) => r.record_id),
  );
  // Page 1 asks from 0, every later page from the oldest row of the one before.
  assert.deepEqual(station.starts, [0, 81, 32]);
  // A last page that holds only the cursor row ends the day too.
  const exact = historyStation(99);
  assert.equal((await pagedHistory(exact.read, ids(99, 50))).length, 99);
  assert.deepEqual(exact.starts, [0, 50, 1]);
});
test('a history page that breaks the cursor chain or the order is never called complete', async () => {
  const cases = [
    // The second page does not start with the cursor row.
    ['history_changed', (start) => (start === 0 ? ids(130, 81) : ids(80, 40))],
    // The reply's end_id names another row than its oldest.
    ['history_changed', () => ids(130, 81), { endId: 82 }],
    // A row repeats, or the rows are not newest first.
    ['invalid_history_page', () => [...ids(130, 82), { record_id: 82 }]],
    ['invalid_history_page', () => [{ record_id: 1 }, { record_id: 2 }]],
    // A record ID that is no safe integer, and more rows than asked for.
    ['invalid_history_page', () => [{ record_id: '130' }]],
    ['invalid_history_page', () => [{ record_id: 2 ** 53 }]],
    ['invalid_history_page', () => ids(200, 150)],
    ['invalid_history_page', () => 'rows'],
  ];
  for (const [code, rows, extra = {}] of cases)
    await assert.rejects(
      pagedHistory(async (start) => ({ rows: rows(start), ...extra }), []),
      (error) => error.code === code,
    );
});
test('more than 200 full history pages are never called complete', async () => {
  const station = historyStation(20000);
  await assert.rejects(
    pagedHistory(station.read, []),
    (error) => error.code === 'history_completeness_unconfirmed',
  );
  assert.equal(station.starts.length, HISTORY_PAGES);
  assert.equal(HISTORY_PAGES, 200);
});
test('every capped 10006 row must be in the history', async () => {
  const lacks = [
    // A capped row older than the newest history row that the history lacks.
    [async () => ({ rows: [...ids(130, 101), ...ids(99, 82)] }), ids(130, 82)],
    // A capped row newer than the newest history row.
    [historyStation(130).read, ids(131, 32)],
    // History pages of an older window than every capped row.
    [async () => ({ rows: [{ record_id: 1 }] }), ids(130, 31)],
    [historyStation(100).read, ids(130, 31)],
    // An empty history cannot confirm a capped answer that has rows.
    [async () => ({ rows: [] }), ids(100, 1)],
  ];
  for (const [read, capped] of lacks)
    await assert.rejects(pagedHistory(read, capped), (error) => error.code === 'history_changed');
  // Rows newer than the capped answer are recordings made since, and complete the day.
  assert.equal((await pagedHistory(historyStation(131).read, ids(130, 31))).length, 131);
  assert.deepEqual(await pagedHistory(async () => ({ rows: [] }), []), []);
});
test('calendar rejects dates that JavaScript would silently normalize', () => {
  for (const day of ['2026-02-30', '2026-13-01', '2026-00-01', '2026-2-01'])
    assert.throws(() => calendarDate(day));
  assert.equal(calendarDate('2024-02-29').getDate(), 29);
});
function fixture() {
  const device = { getSerial: () => 'CAM', getChannel: () => 1 };
  let stops = 0;
  const station = Object.assign(new EventEmitter(), {
    startDownload: async () => {},
    cancelDownload: () => {
      stops++;
      station.emit('download finish', station, 1);
    },
    close: async () => station.emit('close', station),
  });
  const begin = async () => {
    const p = downloadRecording(
      station,
      device,
      { storage_path: '/fixture' },
      new AbortController().signal,
    );
    const video = new PassThrough(),
      audio = new PassThrough();
    station.emit(
      'download start',
      station,
      1,
      { videoCodec: 0, audioCodec: 1, videoFPS: 15, videoWidth: 1920, videoHeight: 1080 },
      video,
      audio,
    );
    const handle = await p;
    handle.video.resume();
    handle.audio.resume();
    video.write(Buffer.from('fixture-video'));
    audio.write(Buffer.from('fixture-audio'));
    return { handle, video, audio };
  };
  return { station, begin, stops: () => stops };
}
test('a download passes on the timing of each audio frame, those before its start first (ha-eufy-cam#264)', async () => {
  const f = fixture(),
    seen = [],
    video = new PassThrough(),
    audio = new PassThrough();
  const p = downloadRecording(
    f.station,
    { getSerial: () => 'CAM', getChannel: () => 1 },
    { storage_path: '/fixture' },
    new AbortController().signal,
    (timing) => {
      seen.push(timing);
      // Throws for the backlog frame and for a frame from the receive path.
      throw new Error('listener failure');
    },
  );
  // The session records a frame right before pushing it.
  recordFrameTiming(audio, 71, 1000, false);
  audio.write(Buffer.alloc(71));
  f.station.emit(
    'download start',
    f.station,
    1,
    { videoCodec: 1, audioCodec: 3, videoFPS: 15, videoWidth: 1920, videoHeight: 1080 },
    video,
    audio,
  );
  assert.deepEqual(seen, [{ kind: 'audio', offset: 0, bytes: 71, timestampMs: 1000 }]);
  recordFrameTiming(audio, 142, 1030, false);
  audio.write(Buffer.alloc(142));
  const handle = await p,
    received = [];
  handle.audio.on('data', (chunk) => received.push(chunk));
  handle.video.resume();
  assert.deepEqual(seen[1], { kind: 'audio', offset: 71, bytes: 142, timestampMs: 1030 });
  video.end(Buffer.from('v'));
  audio.end();
  f.station.emit('download finish', f.station, 1);
  f.station.emit('download complete', f.station, 1);
  assert.deepEqual(await handle.completed, { complete: true, bytes: 214 });
  assert.equal(Buffer.concat(received).length, 213, 'a throwing listener changes nothing');
});
test('a download whose audio timing already has a listener still completes without it', async () => {
  const f = fixture(),
    seen = [],
    owner = [],
    video = new PassThrough(),
    audio = new PassThrough();
  listenFrameTiming(audio, (timing) => owner.push(timing.bytes));
  const p = downloadRecording(
    f.station,
    { getSerial: () => 'CAM', getChannel: () => 1 },
    { storage_path: '/fixture' },
    new AbortController().signal,
    (timing) => seen.push(timing),
  );
  f.station.emit(
    'download start',
    f.station,
    1,
    { videoCodec: 1, audioCodec: 3, videoFPS: 15, videoWidth: 1920, videoHeight: 1080 },
    video,
    audio,
  );
  const handle = await p;
  handle.video.resume();
  handle.audio.resume();
  recordFrameTiming(audio, 9, 5, false);
  video.end(Buffer.from('v'));
  audio.end(Buffer.alloc(9));
  f.station.emit('download finish', f.station, 1);
  f.station.emit('download complete', f.station, 1);
  assert.deepEqual(await handle.completed, { complete: true, bytes: 10 });
  assert.deepEqual(seen, []);
  assert.deepEqual(owner, [9], 'the earlier listener keeps the timing');
});
test('the timing of a rejected second download start never reaches onFrameTiming', async () => {
  const f = fixture(),
    seen = [],
    p = downloadRecording(
      f.station,
      { getSerial: () => 'CAM', getChannel: () => 1 },
      { storage_path: '/fixture' },
      new AbortController().signal,
      (timing) => seen.push(timing),
    );
  const start = (video, audio) =>
    f.station.emit(
      'download start',
      f.station,
      1,
      { videoCodec: 1, audioCodec: 3, videoFPS: 15, videoWidth: 1920, videoHeight: 1080 },
      video,
      audio,
    );
  const audio = new PassThrough(),
    second = new PassThrough();
  recordFrameTiming(audio, 71, 1000, false);
  start(new PassThrough(), audio);
  const handle = await p;
  recordFrameTiming(second, 50, 5000, false);
  start(new PassThrough(), second);
  recordFrameTiming(second, 60, 5030, false);
  assert.deepEqual(seen, [{ kind: 'audio', offset: 0, bytes: 71, timestampMs: 1000 }]);
  f.station.emit('command result', f.station, { command_type: 1051, channel: 1, return_code: 0 });
  assert.equal((await handle.completed).reason, 'rejected');
  // The rejected stream's timing stays free for its own owner.
  const other = [];
  listenFrameTiming(second, (timing) => other.push(timing.bytes));
  assert.deepEqual(other, [50, 60]);
});
test('no timing reaches onFrameTiming once a cancelled download has settled', async () => {
  const f = fixture(),
    seen = [],
    audio = new PassThrough();
  const p = downloadRecording(
    f.station,
    { getSerial: () => 'CAM', getChannel: () => 1 },
    { storage_path: '/fixture' },
    new AbortController().signal,
    (timing) => seen.push(timing.offset),
  );
  recordFrameTiming(audio, 10, 1000, false);
  f.station.emit(
    'download start',
    f.station,
    1,
    { videoCodec: 1, audioCodec: 3, videoFPS: 15, videoWidth: 1920, videoHeight: 1080 },
    new PassThrough(),
    audio,
  );
  const handle = await p,
    cancel = handle.cancel();
  f.station.emit('command result', f.station, { command_type: 1051, channel: 1, return_code: 0 });
  assert.equal((await cancel).reason, 'cancelled');
  // The session may still record a frame on this stream until it closes.
  recordFrameTiming(audio, 20, 1064, false);
  assert.deepEqual(seen, [0]);
});
test('a download without onFrameTiming leaves the audio timing to its owner', async () => {
  const f = fixture(),
    { handle, video, audio } = await f.begin(),
    seen = [];
  listenFrameTiming(audio, (timing) => seen.push(timing));
  recordFrameTiming(audio, 9, 5, false);
  assert.deepEqual(seen, [{ offset: 0, bytes: 9, timestampMs: 5, keyFrame: false }]);
  const videoSeen = [];
  listenFrameTiming(video, (timing) => videoSeen.push(timing));
  recordFrameTiming(video, 12, 10, true);
  assert.deepEqual(videoSeen, [{ offset: 0, bytes: 12, timestampMs: 10, keyFrame: true }]);
  video.end();
  audio.end();
  f.station.emit('download finish', f.station, 1);
  f.station.emit('download complete', f.station, 1);
  assert.equal((await handle.completed).complete, true);
});
test('onVideoFrameTiming delivers backlog and live video frame timings without altering onFrameTiming', async () => {
  const f = fixture(),
    audioSeen = [],
    videoSeen = [],
    video = new PassThrough(),
    audio = new PassThrough();
  const p = downloadRecording(
    f.station,
    { getSerial: () => 'CAM', getChannel: () => 1 },
    { storage_path: '/fixture' },
    new AbortController().signal,
    (timing) => audioSeen.push(timing),
    (timing) => {
      videoSeen.push(timing);
      throw new Error('video listener failure');
    },
  );
  recordFrameTiming(video, 40, 1000, true);
  video.write(Buffer.alloc(40));
  advanceFrameTiming(video, 15);
  video.write(Buffer.alloc(15));
  recordFrameTiming(audio, 71, 2250, false);
  audio.write(Buffer.alloc(71));
  f.station.emit(
    'download start',
    f.station,
    1,
    { videoCodec: 1, audioCodec: 3, videoFPS: 15, videoWidth: 1920, videoHeight: 1080 },
    video,
    audio,
  );
  assert.deepEqual(videoSeen, [
    { kind: 'video', offset: 0, bytes: 40, timestampMs: 1000, keyFrame: true },
  ]);
  assert.deepEqual(audioSeen, [{ kind: 'audio', offset: 0, bytes: 71, timestampMs: 2250 }]);
  recordFrameTiming(video, 20, 1067, false);
  video.write(Buffer.alloc(20));
  const handle = await p;
  handle.video.resume();
  handle.audio.resume();
  assert.deepEqual(videoSeen[1], {
    kind: 'video',
    offset: 55,
    bytes: 20,
    timestampMs: 1067,
    keyFrame: false,
  });
  video.end();
  audio.end();
  f.station.emit('download finish', f.station, 1);
  f.station.emit('download complete', f.station, 1);
  assert.deepEqual(await handle.completed, { complete: true, bytes: 146 });
  // Settled downloads forward no further video timings.
  recordFrameTiming(video, 10, 1134, false);
  assert.equal(videoSeen.length, 2);
});
test('a download whose video timing already has a listener and rejected second downloads stay isolated', async () => {
  const f = fixture(),
    owner = [],
    seen = [],
    video = new PassThrough(),
    audio = new PassThrough(),
    secondVideo = new PassThrough();
  listenFrameTiming(video, (timing) => owner.push(timing.bytes));
  const p = downloadRecording(
    f.station,
    { getSerial: () => 'CAM', getChannel: () => 1 },
    { storage_path: '/fixture' },
    new AbortController().signal,
    undefined,
    (timing) => seen.push(timing),
  );
  f.station.emit(
    'download start',
    f.station,
    1,
    { videoCodec: 1, audioCodec: 3, videoFPS: 15, videoWidth: 1920, videoHeight: 1080 },
    video,
    audio,
  );
  const handle = await p;
  recordFrameTiming(video, 30, 1000, true);
  recordFrameTiming(secondVideo, 50, 5000, true);
  f.station.emit(
    'download start',
    f.station,
    1,
    { videoCodec: 1, audioCodec: 3, videoFPS: 15, videoWidth: 1920, videoHeight: 1080 },
    secondVideo,
    new PassThrough(),
  );
  assert.deepEqual(seen, []);
  assert.deepEqual(owner, [30]);
  f.station.emit('command result', f.station, { command_type: 1051, channel: 1, return_code: 0 });
  assert.equal((await handle.completed).reason, 'rejected');
  const other = [];
  listenFrameTiming(secondVideo, (timing) => other.push(timing.bytes));
  assert.deepEqual(other, [50]);
});
test('only a device finish message can complete a download', async () => {
  const f = fixture(),
    { handle, video, audio } = await f.begin();
  video.end();
  audio.end();
  f.station.emit('download finish', f.station, 1);
  assert.equal(await Promise.race([handle.completed, delay(15, 'pending')]), 'pending');
  f.station.emit('download complete', f.station, 1);
  assert.equal((await handle.completed).complete, true);
  assert.equal(f.station.listenerCount('download finish'), 0);
});
test('download cancellation is held until its matching acknowledgement', async () => {
  const f = fixture(),
    { handle } = await f.begin(),
    cancel = handle.cancel();
  assert.equal(await Promise.race([cancel, delay(10, 'pending')]), 'pending');
  f.station.emit('command result', f.station, { command_type: 1051, channel: 2, return_code: 0 });
  assert.equal(await Promise.race([cancel, delay(10, 'pending')]), 'pending');
  f.station.emit('command result', f.station, { command_type: 1051, channel: 1, return_code: 0 });
  const result = await cancel;
  assert.equal(result.complete, false);
  assert.equal(result.stopConfirmed, true);
  assert.equal(result.reason, 'cancelled');
  await handle.cancel();
  assert.equal(f.stops(), 1);
});
test('a late device completion cannot discard source bytes still draining', async () => {
  const f = fixture(),
    { handle, video, audio } = await f.begin();
  f.station.emit('download finish', f.station, 1);
  f.station.emit('download complete', f.station, 1);
  assert.equal(await Promise.race([handle.completed, delay(15, 'pending')]), 'pending');
  video.end(Buffer.from('tail'));
  audio.end();
  assert.deepEqual(await handle.completed, { complete: true, bytes: 30 });
  assert.equal(video.listenerCount('data'), 0);
});
test('disconnect after local EOF cannot turn a truncated recording into success', async () => {
  const f = fixture(),
    { handle, video, audio } = await f.begin();
  video.end();
  audio.end();
  f.station.emit('download finish', f.station, 1);
  await f.station.close();
  const result = await handle.completed;
  assert.equal(result.complete, false);
  assert.equal(result.stopConfirmed, false);
});
