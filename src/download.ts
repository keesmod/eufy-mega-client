import { randomUUID } from 'node:crypto';
import { PassThrough, type Readable } from 'node:stream';
import type { Station } from './vendor/http/station.js';
import type { Device } from './vendor/http/device.js';
import type { CommandResult } from './vendor/p2p/models.js';
import type {
  StreamMetadata,
  DatabaseQueryByDate,
  RecordingDecoder,
} from './vendor/p2p/interfaces.js';
import { CommandType } from './vendor/p2p/types.js';
import { listenFrameTiming } from './vendor/p2p/frame-timing.js';
import { mediaMetadata } from './media.js';
import {
  EufyError,
  type RecordingDownload,
  type DownloadResult,
  type RecordingFrameTiming,
  type RecordingVideoFrameTiming,
} from './types.js';

/**
 * The bound of one transfer from its request to its finish. The session's own
 * start bound for a transfer is longer, so a late first frame within this bound
 * still starts it (ha-eufy-cam#403).
 */
export const TRANSFER_DEADLINE_MS = 40000;

/** Owns one device transfer until its real finish or cancel acknowledgement. */
export function downloadRecording(
  station: Station,
  device: Device,
  record: Pick<DatabaseQueryByDate, 'storage_path' | 'cipher_id'>,
  signal: AbortSignal,
  onFrameTiming?: (timing: RecordingFrameTiming) => void,
  onVideoFrameTiming?: (timing: RecordingVideoFrameTiming) => void,
  decode?: RecordingDecoder['decode'],
): Promise<RecordingDownload> {
  if (signal.aborted) return Promise.reject(new EufyError('cancelled'));
  return new Promise((resolve, reject) => {
    let handle: RecordingDownload | undefined;
    let bytes = 0,
      videoBytes = 0,
      done = false,
      deviceComplete = false,
      localFinished = false,
      drained = false;
    let stopping: Exclude<DownloadResult, { complete: true }>['reason'] | undefined;
    // The transfer's channel. A HomeBase 3 announcement can move it to another
    // channel than the camera's, and the session reports its start, finish and
    // completion there (ha-eufy-cam#403). One transfer runs per owner at a time.
    let transferChannel = device.getChannel();
    const ours = (channel: number) =>
      channel === device.getChannel() || channel === transferChannel;
    let stopTimer: NodeJS.Timeout | undefined;
    const source: Readable[] = [];
    const counters = new Map<Readable, (chunk: Buffer) => void>();
    const drainListeners = new Map<Readable, () => void>();
    const video = new PassThrough(),
      audio = new PassThrough();
    let finish!: (result: DownloadResult) => void;
    const completed = new Promise<DownloadResult>((res) => {
      finish = res;
    });
    const clean = () => {
      if (decode) station.clearRecordingDecoder();
      clearTimeout(timer);
      clearTimeout(stopTimer);
      clearInterval(bufferCheck);
      signal.removeEventListener('abort', cancelled);
      station.off('download start', started);
      station.off('download finish', ended);
      station.off('download complete', confirmed);
      station.off('command result', command);
      station.off('download announced', announced);
      station.off('close', closed);
      for (const [stream, drained] of drainListeners) stream.off('end', drained);
      drainListeners.clear();
      for (const stream of source) {
        stream.off('error', closed);
        stream.off('data', counters.get(stream)!);
        stream.unpipe();
        stream.resume();
      }
    };
    const settle = (result: DownloadResult) => {
      if (done) return;
      done = true;
      clean();
      video.end();
      audio.end();
      finish(result);
      if (!handle)
        reject(new EufyError(result.complete ? 'empty_download' : `download_${result.reason}`));
    };
    const closed = () =>
      settle({
        complete: false,
        bytes,
        reason: stopping ?? 'connection_lost',
        stopConfirmed: false,
      });
    const stop = (reason: Exclude<DownloadResult, { complete: true }>['reason']) => {
      if (done || stopping) return completed;
      stopping = reason;
      stopTimer = setTimeout(() => {
        settle({ complete: false, bytes, reason, stopConfirmed: false });
        void station.close();
      }, 5000);
      try {
        station.cancelDownload(device);
      } catch {
        closed();
        void station.close();
      }
      return completed;
    };
    const cancelled = () => {
      void stop('cancelled');
    };
    const maybeComplete = () => {
      if (
        !done &&
        !stopping &&
        deviceComplete &&
        localFinished &&
        drained &&
        handle &&
        videoBytes > 0
      )
        settle({ complete: true, bytes });
    };
    const started = (
      _station: Station,
      channel: number,
      metadata: StreamMetadata,
      v: Readable,
      a: Readable,
    ) => {
      if (!ours(channel)) return;
      if (handle || stopping) {
        v.resume();
        a.resume();
        void stop('rejected');
        return;
      }
      source.push(v, a);
      // The session records each audio frame before pushing it, and keeps the
      // frames pushed before this start, so the first offset is 0 (#264). The
      // tap cannot be removed, so the wrapper goes quiet once the transfer settles.
      if (onFrameTiming)
        try {
          listenFrameTiming(a, (timing) => {
            if (done) return;
            onFrameTiming({
              kind: 'audio',
              offset: timing.offset,
              bytes: timing.bytes,
              timestampMs: timing.timestampMs,
            });
          });
        } catch {
          // A stream that already has a listener keeps it. Timing is optional.
        }
      if (onVideoFrameTiming)
        try {
          listenFrameTiming(v, (timing) => {
            if (done) return;
            onVideoFrameTiming({
              kind: 'video',
              offset: timing.offset,
              bytes: timing.bytes,
              timestampMs: timing.timestampMs,
              keyFrame: timing.keyFrame,
            });
          });
        } catch {
          // A stream that already has a listener keeps it. Timing is optional.
        }
      const count = (chunk: Buffer, isVideo: boolean) => {
        bytes += chunk.length;
        if (isVideo) videoBytes += chunk.length;
        if (bytes > 32 * 1024 * 1024) void stop('too_large');
      };
      counters.set(v, (chunk) => count(chunk, true));
      counters.set(a, (chunk) => count(chunk, false));
      v.on('data', counters.get(v)!);
      a.on('data', counters.get(a)!);
      for (const stream of source) stream.once('error', closed);
      v.pipe(video, { end: false });
      a.pipe(audio, { end: false });
      handle = {
        id: randomUUID(),
        deviceId: device.getSerial(),
        metadata: mediaMetadata(metadata),
        video,
        audio,
        completed,
        cancel: () => stop('cancelled'),
      };
      resolve(handle);
    };
    const ended = (_station: Station, channel: number) => {
      if (!ours(channel)) return;
      if (localFinished) return;
      localFinished = true;
      // Track EOF listeners so cancellation can remove them even if a source never ends.
      if (source.length) {
        let remaining = source.filter((s) => !s.readableEnded).length;
        const check = () => {
          if (remaining === 0) {
            drained = true;
            maybeComplete();
          }
        };
        for (const stream of source) {
          if (stream.readableEnded) continue;
          const onEnd = () => {
            drainListeners.delete(stream);
            remaining--;
            check();
          };
          drainListeners.set(stream, onEnd);
          stream.once('end', onEnd);
        }
        check();
      } else if (!stopping) void stop('rejected');
    };

    const confirmed = (_station: Station, channel: number) => {
      if (ours(channel)) {
        deviceComplete = true;
        maybeComplete();
      }
    };
    const command = (_station: Station, result: CommandResult) => {
      if (result.channel !== device.getChannel()) return;
      if (result.command_type === CommandType.CMD_DOWNLOAD_CANCEL && stopping) {
        settle({
          complete: false,
          bytes,
          reason: stopping,
          stopConfirmed: result.return_code === 0,
        });
        // Reset binary sequencing before admitting another transfer.
        void station.close();
      } else if (
        result.command_type === CommandType.CMD_DOWNLOAD_VIDEO &&
        result.return_code !== 0
      ) {
        settle({ complete: false, bytes, reason: 'rejected', stopConfirmed: true });
      }
    };
    const announced = (_station: Station, _totalBytes: number, channel: number) => {
      if (decode && channel !== device.getChannel() && channel !== 255) void stop('rejected');
      else if (Number.isInteger(channel) && channel >= 0 && channel !== 255)
        transferChannel = channel;
    };
    const timer = setTimeout(() => void stop('timeout'), TRANSFER_DEADLINE_MS);
    const bufferCheck = setInterval(() => {
      if (
        source.reduce((n, s) => n + s.readableLength, video.readableLength + audio.readableLength) >
        32 * 1024 * 1024
      )
        void stop('too_large');
    }, 250);
    station.on('download start', started);
    station.on('download finish', ended);
    station.on('download complete', confirmed);
    station.on('command result', command);
    station.on('download announced', announced);
    station.on('close', closed);
    signal.addEventListener('abort', cancelled, { once: true });
    const key = decode
      ? {
          channel: device.getChannel(),
          decode,
          failed: () => {
            void stop('rejected');
          },
        }
      : record.cipher_id;
    void station.startDownload(device, record.storage_path, key).catch(() => {
      void stop('rejected');
    });
  });
}
