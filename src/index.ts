// Parse the reels and posts you watched from Instagram's data export
// ("Export your information" / "Download your information").
// Pure functions, no network. Works in Node and in the browser.
import { strFromU8, unzipSync } from 'fflate';

export type ItemType = 'reel' | 'post';

/** The account that published the reel or post. */
export interface Owner {
  name?: string;
  username?: string;
  url?: string;
}

export interface WatchItem {
  url: string;
  type: ItemType;
  watchedAt: Date;
  title?: string;
  caption?: string;
  owner?: Owner;
  hashtags: string[];
}

export interface DedupedItem extends WatchItem {
  firstSeen: Date;
  lastSeen: Date;
  seenCount: number;
}

// Labels are localised in the export. French ones are verified on real
// exports; others are best effort. Unknown languages still yield url and date.
const LABELS = {
  url: ['url'],
  title: ['titre', 'title', 'titel', 'título', 'titolo'],
  caption: ['légende', 'caption', 'beschriftung', 'leyenda', 'didascalia'],
  owner: ['propriétaire', 'owner', 'inhaber', 'propietario', 'proprietario'],
  hashtags: ['hashtags'],
  name: ['nom', 'name', 'nombre', 'nome'],
  username: ['nom de profil', 'username', 'user name', 'profile name', 'nombre de usuario', 'nome utente'],
};

const SOURCES: { base: string; type: ItemType }[] = [
  { base: 'videos_watched', type: 'reel' },
  { base: 'posts_viewed', type: 'post' },
];

/**
 * The item type a file holds, from its name, or null if it is not a watch
 * history file. Matches the basename, with an optional `(n)` suffix, so it
 * covers the nested ZIP layout (`ads_information/ads_and_topics/videos_watched.json`),
 * flat Drive deliveries and merged copies (`videos_watched(1).json`).
 */
export function sourceType(fileName: string): ItemType | null {
  const basename = fileName.split(/[\\/]/).pop() ?? fileName;
  for (const { base, type } of SOURCES) {
    if (new RegExp(`^${base}(\\(\\d+\\))?\\.json$`).test(basename)) return type;
  }
  return null;
}

/**
 * Instagram exports sometimes contain UTF-8 text decoded as Latin-1
 * ("LÃ©gende" instead of "Légende"). Repairs it when it is the case, and
 * returns the string unchanged otherwise.
 */
export function fixMojibake(s: string): string {
  if (!/[Â-ô][\u0080-¿]/.test(s)) return s;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 255) return s;
  const bytes = Uint8Array.from(s, (c) => c.charCodeAt(0));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return s;
  }
}

interface RawLabel {
  label?: unknown;
  title?: unknown;
  value?: unknown;
  dict?: unknown;
}

const norm = (v: unknown): string =>
  typeof v === 'string' ? fixMojibake(v).trim().toLowerCase() : '';

const is = (label: string, kind: keyof typeof LABELS) => LABELS[kind].includes(label);

function text(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = fixMojibake(v).trim();
  return t === '' ? undefined : t;
}

/** Flattens `dict` blocks: `[{ dict: [{ label, value }] }]` into `[{ label, value }]`. */
function children(dict: unknown): RawLabel[] {
  if (!Array.isArray(dict)) return [];
  const out: RawLabel[] = [];
  for (const d of dict as RawLabel[]) {
    if (d && Array.isArray(d.dict)) out.push(...(d.dict as RawLabel[]));
    else if (d) out.push(d);
  }
  return out;
}

function parseEntry(raw: unknown, type: ItemType): WatchItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as { timestamp?: unknown; label_values?: unknown };
  const labels = Array.isArray(entry.label_values) ? (entry.label_values as RawLabel[]) : [];
  const item: Partial<WatchItem> & { hashtags: string[] } = { hashtags: [] };

  for (const lv of labels) {
    if (!lv) continue;
    if (lv.dict !== undefined) {
      const block = norm(lv.title);
      const kids = children(lv.dict);
      if (is(block, 'owner')) {
        const owner: Owner = {};
        for (const k of kids) {
          const l = norm(k.label);
          if (is(l, 'url')) owner.url = text(k.value);
          else if (is(l, 'username')) owner.username = text(k.value);
          else if (is(l, 'name')) owner.name = text(k.value);
        }
        if (owner.url || owner.username || owner.name) item.owner = owner;
      } else if (is(block, 'hashtags')) {
        for (const k of kids) {
          const h = text(k.value);
          if (h) item.hashtags.push(h);
        }
      }
      continue;
    }
    const l = norm(lv.label);
    if (is(l, 'url')) item.url = text(lv.value);
    else if (is(l, 'title')) item.title = text(lv.value);
    else if (is(l, 'caption')) item.caption = text(lv.value);
  }

  if (!item.url) return null;
  const ts = typeof entry.timestamp === 'number' ? entry.timestamp : Number(entry.timestamp);
  if (!Number.isFinite(ts)) return null;
  return { ...item, url: item.url, type, watchedAt: new Date(ts * 1000) } as WatchItem;
}

/**
 * Parses one watch history file (`videos_watched.json` or `posts_viewed.json`),
 * given as JSON text or as an already parsed value. Entries without a URL or a
 * valid timestamp are skipped. Invalid JSON returns an empty list.
 */
export function parseWatchHistory(json: string | unknown, type: ItemType): WatchItem[] {
  let parsed: unknown = json;
  if (typeof json === 'string') {
    try {
      parsed = JSON.parse(json);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const items: WatchItem[] = [];
  for (const raw of parsed) {
    const item = parseEntry(raw, type);
    if (item) items.push(item);
  }
  return items;
}

export interface ExportResult {
  items: WatchItem[];
  /** Entries found in the files, including the ones that could not be parsed. */
  rawCount: number;
  /** Watch history files read inside the archive. */
  files: string[];
}

/**
 * Reads every watch history file in an export ZIP, including merged copies
 * (`videos_watched(1).json`): each export window adds its entries.
 */
export function readExportZip(zip: Uint8Array): ExportResult {
  const entries = unzipSync(zip, { filter: (f) => sourceType(f.name) !== null });
  const result: ExportResult = { items: [], rawCount: 0, files: [] };
  for (const [name, bytes] of Object.entries(entries)) {
    const type = sourceType(name);
    if (!type) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(strFromU8(bytes));
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    result.files.push(name);
    result.rawCount += parsed.length;
    result.items.push(...parseWatchHistory(parsed, type));
  }
  return result;
}

/**
 * Merges repeated views of the same URL: earliest and latest view, view count.
 * Missing title, caption or owner are filled from any view that has them.
 */
export function dedupeByUrl(items: WatchItem[]): DedupedItem[] {
  const map = new Map<string, DedupedItem>();
  for (const it of items) {
    const cur = map.get(it.url);
    if (!cur) {
      map.set(it.url, {
        ...it,
        hashtags: [...it.hashtags],
        firstSeen: it.watchedAt,
        lastSeen: it.watchedAt,
        seenCount: 1,
      });
      continue;
    }
    cur.seenCount++;
    if (it.watchedAt < cur.firstSeen) cur.firstSeen = it.watchedAt;
    if (it.watchedAt > cur.lastSeen) {
      cur.lastSeen = it.watchedAt;
      cur.watchedAt = it.watchedAt;
    }
    cur.title ??= it.title;
    cur.caption ??= it.caption;
    cur.owner ??= it.owner;
    for (const h of it.hashtags) if (!cur.hashtags.includes(h)) cur.hashtags.push(h);
  }
  return [...map.values()];
}
