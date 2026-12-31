import type { Recording } from './types.js';
import type { DatabaseQueryByDate } from './vendor/p2p/interfaces.js';
import type { RecordingLink, RecordingLinks } from './vendor/p2p/recording-links.js';

/** Scoped to one list operation on one HomeBase. Only public IDs of listed clips escape. */
export class RecordingTracks {
  private readonly links = new Map<number, RecordingLink | null>();
  private readonly owners = new Map<string, number | null>();

  private incomplete = false;

  page(rows: DatabaseQueryByDate[], page?: RecordingLinks) {
    if (!page || this.incomplete) {
      this.incomplete = true;
      return;
    }
    // A conflicting crop can belong to a row with no relation, even on a different page.
    for (const [key, id] of page.crops) {
      const owner = this.owners.get(key);
      this.owners.set(key, owner === undefined || owner === id ? id : null);
    }
    for (const { record_id: id } of rows) {
      const link = page.links.get(id) ?? null;
      const earlier = this.links.get(id);
      // The repeated page boundary must agree in both replies.
      this.links.set(
        id,
        earlier !== undefined &&
          (earlier?.current !== link?.current ||
            earlier?.previous !== link?.previous ||
            earlier?.next !== link?.next)
          ? null
          : link,
      );
    }
  }

  apply(visible: ReadonlyMap<number, Recording>) {
    if (this.incomplete) return;
    for (const [id, clip] of visible) {
      const link = this.links.get(id);
      if (!link?.next || this.owners.get(link.current) !== id) continue;
      const other = this.owners.get(link.next);
      if (other == null) continue;
      const back = this.links.get(other);
      if (back?.current !== link.next || back.previous !== link.current) continue;
      const next = visible.get(other);
      // Strict chronology also rules out self-links and cycles.
      if (next && clip.start < next.start) clip.trackNextId = next.id;
    }
  }
}
