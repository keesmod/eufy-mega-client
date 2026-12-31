// eufy-mega-client addition, ha-eufy-cam#584. No paths or identity data leave this parser.
import { createHash } from "node:crypto";

export type RecordingLink = { current: string; previous?: string; next?: string };
type Row = Record<string, unknown>;
const object = (v: unknown): v is Row => typeof v === "object" && v !== null;
const key = (v: unknown) =>
  typeof v === "string" && v.length > 0 && v.length <= 2048 ? createHash("sha256").update(v, "utf16le").digest("hex") : undefined;

export interface RecordingLinks {
  crops: ReadonlyMap<string, number | null>;
  links: ReadonlyMap<number, RecordingLink | null>;
}

/** At most one track per recording. A crop must belong to this same record on the page. */
export function recordingLinks(data: unknown, ids: Set<number>): RecordingLinks | undefined {
  const links = new Map<number, RecordingLink | null>();
  const crops = new Map<string, number | null>();
  // Reject the whole enrichment on overflow. A truncated page could hide duplicate owners.
  if (!Array.isArray(data) || data.length > 64 || ids.size > 50) return;
  let budget = 1024;
  for (const table of data) {
    if (!object(table) || (table.table_name !== "record_crop_picture_info" && table.table_name !== "cross_mirror_relation_info")) continue;
    if (table.payload === "[]") continue;
    if (!Array.isArray(table.payload) || (budget -= table.payload.length) < 0) return;
  }
  for (const table of data) {
    if (!object(table) || table.table_name !== "record_crop_picture_info" || !Array.isArray(table.payload)) continue;
    for (const row of table.payload) {
      if (!object(row)) continue;
      const ref = key(row.crop_path);
      const id = row.record_id;
      if (ref) crops.set(ref, !crops.has(ref) && typeof id === "number" && ids.has(id) ? id : null);
    }
  }
  for (const table of data) {
    if (!object(table) || table.table_name !== "cross_mirror_relation_info" || !Array.isArray(table.payload)) continue;
    for (const row of table.payload) {
      if (!object(row)) continue;
      const id = row.record_id;
      if (typeof id !== "number" || !ids.has(id)) continue;
      const current = key(row.cur_crop_path);
      links.set(id, current && !links.has(id) && crops.get(current) === id
        ? { current, previous: key(row.pre_crop_path), next: key(row.next_crop_path) }
        : null);
    }
  }
  return { crops, links };
}
