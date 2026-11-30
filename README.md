# instagram-watch-history

[![CI](https://github.com/PierreRtec/instagram-watch-history/actions/workflows/ci.yml/badge.svg)](https://github.com/PierreRtec/instagram-watch-history/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/instagram-watch-history.svg)](https://www.npmjs.com/package/instagram-watch-history)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Turn your Instagram data export into a clean list of every reel and post you watched**: link, date, caption, creator and hashtags. A library and a command-line tool. Nothing leaves your machine.

```bash
npx instagram-watch-history instagram-export.zip --csv > watched.csv
```

## Why

Instagram lets you export your data ("Export your information"), but the watch history comes as nested, localised JSON with broken accents, split across several files. This package turns it into rows you can search, sort, or load into a spreadsheet or a database.

It was extracted from [Déjà Vu](https://github.com/PierreRtec/deja-vu), an app that finds a reel you watched from a vague description, where it parses real exports every day.

## Get your export

In Instagram: **Accounts Center → Your information and permissions → Export your information → Create export**. Choose **JSON** (not HTML). The history lives in `videos_watched.json` and `posts_viewed.json`.

Instagram keeps the viewing history for only a few days, so an old export will not contain your full past. To keep everything, schedule a recurring export to Google Drive, and point this tool at the Drive folder.

## Command line

```bash
npx instagram-watch-history <export.zip | file.json | folder>... [--csv] [--all]
```

- Inputs can be export ZIPs, single JSON files, or folders (searched recursively, which matches Meta's daily Google Drive deliveries).
- Output is JSON by default, `--csv` for a spreadsheet. Newest first.
- By default each reel or post appears once, with its first view, last view and view count. `--all` prints one row per view.

CSV columns: `type, url, watched_at, owner_username, owner_name, title, caption, hashtags, first_seen, seen_count`.

## Library

```bash
npm install instagram-watch-history
```

```ts
import { readFileSync } from 'node:fs';
import { readExportZip, dedupeByUrl } from 'instagram-watch-history';

const { items } = readExportZip(new Uint8Array(readFileSync('instagram-export.zip')));
const history = dedupeByUrl(items);

const byCreator = history.filter((i) => i.owner?.username === 'some.creator');
```

| Function | What it does |
|---|---|
| `readExportZip(bytes)` | Reads every watch history file in an export ZIP, merged copies included. Returns `{ items, rawCount, files }`. |
| `parseWatchHistory(json, type)` | Parses one `videos_watched.json` (`'reel'`) or `posts_viewed.json` (`'post'`), as text or parsed value. |
| `sourceType(fileName)` | `'reel'`, `'post'` or `null`, from a file name or path. |
| `dedupeByUrl(items)` | Merges repeated views: `firstSeen`, `lastSeen`, `seenCount`, and the richest title, caption, creator and hashtags. |
| `fixMojibake(text)` | Repairs UTF-8 text that the export decoded as Latin-1 (`LÃ©gende` → `Légende`). |

Each item:

```ts
{
  url: string;                 // https://www.instagram.com/reel/... or /p/...
  type: 'reel' | 'post';
  watchedAt: Date;
  title?: string;
  caption?: string;
  owner?: { name?: string; username?: string; url?: string };
  hashtags: string[];
}
```

Pure functions, one dependency ([`fflate`](https://github.com/101arrowz/fflate) for ZIP), no network. The library also runs in the browser.

## Languages

The export's labels are localised. **French exports are verified on real data** (100 % of entries with their creator on a 1,075-entry export). English labels are handled from the expected names; other languages fall back to URL and date. If your export uses other labels, please [open an issue](https://github.com/PierreRtec/instagram-watch-history/issues) with the label names (never the values).

## Contributing

Issues and pull requests are welcome. Run `npm test` before opening a pull request, and only ever use synthetic data in tests.

## License

[MIT](LICENSE) © Pierre Rondeau
