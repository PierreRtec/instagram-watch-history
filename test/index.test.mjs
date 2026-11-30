// Tests on synthetic data that mirrors the real export structure
// (French labels, Latin-1 mojibake, nested dict blocks). No real data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import {
  dedupeByUrl,
  fixMojibake,
  parseWatchHistory,
  readExportZip,
  sourceType,
} from '../dist/index.js';

// UTF-8 bytes read as Latin-1, as Instagram sometimes exports them.
const mojibake = (s) => String.fromCharCode(...new TextEncoder().encode(s));

const frEntry = (url, ts, { title, caption, owner, hashtags = [] } = {}) => ({
  timestamp: ts,
  media: [],
  label_values: [
    { label: 'URL', value: url, href: url },
    ...(title ? [{ label: 'Titre', value: title }] : []),
    ...(caption ? [{ label: mojibake('Légende'), value: mojibake(caption) }] : []),
    {
      title: mojibake('Propriétaire'),
      dict: [
        {
          dict: owner
            ? [
                { label: 'URL', value: `https://www.instagram.com/${owner.username}` },
                { label: 'Nom', value: owner.name },
                { label: 'Nom de profil', value: owner.username },
              ]
            : [],
        },
      ],
    },
    { title: 'Hashtags', dict: hashtags.map((h) => ({ dict: [{ label: 'Nom', value: h }] })) },
    { label: 'Partenaire de marque', value: '' },
  ],
});

test('sourceType recognises nested, flat and merged file names', () => {
  assert.equal(sourceType('ads_information/ads_and_topics/videos_watched.json'), 'reel');
  assert.equal(sourceType('posts_viewed.json'), 'post');
  assert.equal(sourceType('videos_watched(2).json'), 'reel');
  assert.equal(sourceType('C:\\export\\posts_viewed(1).json'), 'post');
  assert.equal(sourceType('liked_posts.json'), null);
  assert.equal(sourceType('videos_watched.json.bak'), null);
});

test('fixMojibake repairs Latin-1 decoded UTF-8 and leaves clean text alone', () => {
  assert.equal(fixMojibake(mojibake('Légende à côté')), 'Légende à côté');
  assert.equal(fixMojibake('déjà propre'), 'déjà propre');
  assert.equal(fixMojibake('plain ascii'), 'plain ascii');
});

test('parseWatchHistory reads url, date, title, caption, creator and hashtags', () => {
  const json = JSON.stringify([
    frEntry('https://www.instagram.com/reel/AAA/', 1_764_000_000, {
      title: 'Squat bulgare',
      caption: 'La progression qui a débloqué mes jambes',
      owner: { name: 'Coach Demo', username: 'coach.demo' },
      hashtags: ['#jambes', '#musculation'],
    }),
  ]);
  const [item] = parseWatchHistory(json, 'reel');
  assert.equal(item.url, 'https://www.instagram.com/reel/AAA/');
  assert.equal(item.type, 'reel');
  assert.equal(item.watchedAt.getTime(), 1_764_000_000_000);
  assert.equal(item.title, 'Squat bulgare');
  assert.equal(item.caption, 'La progression qui a débloqué mes jambes');
  assert.deepEqual(item.owner, {
    url: 'https://www.instagram.com/coach.demo',
    name: 'Coach Demo',
    username: 'coach.demo',
  });
  assert.deepEqual(item.hashtags, ['#jambes', '#musculation']);
});

test('parseWatchHistory handles English labels', () => {
  const json = JSON.stringify([
    {
      timestamp: 10,
      label_values: [
        { label: 'URL', value: 'https://www.instagram.com/p/EN/' },
        { label: 'Caption', value: 'Pasta in ten minutes' },
        {
          title: 'Owner',
          dict: [{ dict: [{ label: 'Name', value: 'Chef' }, { label: 'Username', value: 'chef' }] }],
        },
      ],
    },
  ]);
  const [item] = parseWatchHistory(json, 'post');
  assert.equal(item.caption, 'Pasta in ten minutes');
  assert.deepEqual(item.owner, { name: 'Chef', username: 'chef' });
  assert.deepEqual(item.hashtags, []);
});

test('parseWatchHistory skips entries without url or date, and tolerates bad input', () => {
  const json = JSON.stringify([
    { timestamp: 1, label_values: [{ label: 'Titre', value: 'no url' }] },
    { timestamp: 'nope', label_values: [{ label: 'URL', value: 'https://x/p/1' }] },
    null,
    frEntry('https://www.instagram.com/p/OK/', 2),
  ]);
  const items = parseWatchHistory(json, 'post');
  assert.equal(items.length, 1);
  assert.equal(items[0].owner, undefined);
  assert.deepEqual(parseWatchHistory('{not json', 'post'), []);
  assert.deepEqual(parseWatchHistory('{"not":"an array"}', 'post'), []);
  assert.deepEqual(parseWatchHistory([frEntry('https://www.instagram.com/p/X/', 3)], 'post').length, 1);
});

test('readExportZip reads every window, including merged copies', () => {
  const zip = zipSync({
    'ads_information/ads_and_topics/videos_watched.json': strToU8(
      JSON.stringify([frEntry('https://www.instagram.com/reel/A/', 100)]),
    ),
    'ads_information/ads_and_topics/videos_watched(1).json': strToU8(
      JSON.stringify([frEntry('https://www.instagram.com/reel/A/', 200), frEntry('https://www.instagram.com/reel/B/', 150)]),
    ),
    'ads_information/ads_and_topics/posts_viewed.json': strToU8(
      JSON.stringify([frEntry('https://www.instagram.com/p/C/', 120), { timestamp: 1, label_values: [] }]),
    ),
    'your_instagram_activity/likes/liked_posts.json': strToU8('[]'),
  });
  const r = readExportZip(zip);
  assert.equal(r.files.length, 3);
  assert.equal(r.rawCount, 5);
  assert.equal(r.items.length, 4);
  assert.equal(r.items.filter((i) => i.type === 'post').length, 1);
});

test('dedupeByUrl merges views and keeps the richest data', () => {
  const items = [
    ...parseWatchHistory([frEntry('https://www.instagram.com/reel/A/', 200, { hashtags: ['#a'] })], 'reel'),
    ...parseWatchHistory(
      [frEntry('https://www.instagram.com/reel/A/', 100, { title: 'T', owner: { name: 'N', username: 'u' }, hashtags: ['#a', '#b'] })],
      'reel',
    ),
    ...parseWatchHistory([frEntry('https://www.instagram.com/reel/A/', 300)], 'reel'),
  ];
  const [a] = dedupeByUrl(items);
  assert.equal(a.seenCount, 3);
  assert.equal(a.firstSeen.getTime(), 100_000);
  assert.equal(a.lastSeen.getTime(), 300_000);
  assert.equal(a.watchedAt.getTime(), 300_000);
  assert.equal(a.title, 'T');
  assert.equal(a.owner.username, 'u');
  assert.deepEqual(a.hashtags, ['#a', '#b']);
});

test('CLI reads a Drive-style folder and prints CSV, newest first', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iwh-'));
  try {
    for (const [day, ts] of [['2026-11-27', 100], ['2026-11-28', 200]]) {
      const d = join(dir, `instagram-demo-${day}-x`, 'ads_information', 'ads_and_topics');
      mkdirSync(d, { recursive: true });
      writeFileSync(
        join(d, 'videos_watched.json'),
        JSON.stringify([
          frEntry('https://www.instagram.com/reel/A/', ts, { caption: 'Hello, "world"', owner: { name: 'N', username: 'u' } }),
        ]),
      );
    }
    writeFileSync(join(dir, 'notes.txt'), 'ignored');
    const out = execFileSync(process.execPath, ['dist/cli.js', dir, '--csv'], { encoding: 'utf8' });
    const lines = out.trim().split('\n');
    assert.equal(lines[0], 'type,url,watched_at,owner_username,owner_name,title,caption,hashtags,first_seen,seen_count');
    assert.equal(lines.length, 2);
    assert.match(lines[1], /^reel,https:\/\/www\.instagram\.com\/reel\/A\/,.*,u,N,,"Hello, ""world""",,.*,2$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI exits with code 2 when nothing is found', () => {
  const dir = mkdtempSync(join(tmpdir(), 'iwh-'));
  try {
    assert.throws(
      () => execFileSync(process.execPath, ['dist/cli.js', dir], { stdio: 'pipe' }),
      (e) => e.status === 2,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
