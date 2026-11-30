#!/usr/bin/env node
// instagram-watch-history <export.zip | file.json | folder>... [--csv] [--all]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  dedupeByUrl,
  parseWatchHistory,
  readExportZip,
  sourceType,
  type DedupedItem,
  type WatchItem,
} from './index.js';

const HELP = `Usage: instagram-watch-history <export.zip | file.json | folder>... [options]

Reads the reels and posts you watched from Instagram's data export
(JSON format) and prints them, newest first. Nothing leaves your machine.

Inputs can be export ZIPs, videos_watched.json / posts_viewed.json files,
or folders (searched recursively, e.g. Meta's daily Google Drive deliveries).

Options:
  --csv     CSV output instead of JSON
  --all     one row per view, instead of one row per reel or post
  -h, --help`;

const args = process.argv.slice(2);
if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
  console.log(HELP);
  process.exit(args.length === 0 ? 1 : 0);
}
const csv = args.includes('--csv');
const all = args.includes('--all');
const inputs = args.filter((a) => !a.startsWith('-'));

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

const items: WatchItem[] = [];
for (const input of inputs) {
  const paths = statSync(input).isDirectory() ? [...walk(input)] : [input];
  for (const p of paths) {
    if (p.toLowerCase().endsWith('.zip')) {
      items.push(...readExportZip(new Uint8Array(readFileSync(p))).items);
      continue;
    }
    const type = sourceType(p);
    if (type) items.push(...parseWatchHistory(readFileSync(p, 'utf8'), type));
  }
}

if (items.length === 0) {
  console.error(
    'No watch history found. Export your information in JSON format: the history lives in videos_watched.json and posts_viewed.json.',
  );
  process.exit(2);
}

const rows: (WatchItem | DedupedItem)[] = (all ? items : dedupeByUrl(items)).sort(
  (a, b) => b.watchedAt.getTime() - a.watchedAt.getTime(),
);

if (!csv) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  const cell = (v: unknown) => {
    const s = v === undefined || v === null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['type', 'url', 'watched_at', 'owner_username', 'owner_name', 'title', 'caption', 'hashtags'];
  if (!all) head.push('first_seen', 'seen_count');
  console.log(head.join(','));
  for (const r of rows) {
    const line: unknown[] = [
      r.type,
      r.url,
      r.watchedAt.toISOString(),
      r.owner?.username,
      r.owner?.name,
      r.title,
      r.caption,
      r.hashtags.join(' '),
    ];
    if ('seenCount' in r) line.push(r.firstSeen.toISOString(), r.seenCount);
    console.log(line.map(cell).join(','));
  }
}
console.error(`${rows.length} ${all ? 'views' : 'reels and posts'} from ${items.length} views`);
