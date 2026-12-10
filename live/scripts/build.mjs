import fs from 'node:fs/promises';
import { buildApp, buildHTML } from './frontend-build.mjs';
import { schoolArtworkPath } from '../../dist/school-artwork.mjs';

const publicDir = new URL('../public/', import.meta.url);
const read = (path) => fs.readFile(new URL(path, import.meta.url), 'utf8');

// Validate composition before writing assets; a missing adapter must stop the build.
const app = buildApp(await read('../../dist/app.js'), {
  state: await read('../frontend/state.js'),
  notes: await read('../frontend/notes.js'),
  forms: await read('../frontend/character-forms.js'),
  motion: await read('../frontend/motion.js'),
});
const html = buildHTML(await read('../../dist/index.html'));
const artworkSource = new URL('../../dist/school-art/', import.meta.url);
const artworkNames = await fs.readdir(artworkSource, { withFileTypes: true }).catch((error) => {
  if (error.code === 'ENOENT') return [];
  throw error;
});
const artworkFiles = [];
for (const entry of artworkNames) {
  if (!entry.isFile() || !schoolArtworkPath(entry.name))
    throw Error(`Invalid school artwork asset name: ${entry.name}`);
  const image = await fs.readFile(new URL(entry.name, artworkSource));
  const validHeader =
    image.length >= 33 &&
    image.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    image.readUInt32BE(8) === 13 &&
    image.toString('ascii', 12, 16) === 'IHDR';
  if (!validHeader || image.length > 4 * 1024 * 1024)
    throw Error(`School artwork must be a PNG up to 4 MiB: ${entry.name}`);
  const width = image.readUInt32BE(16),
    height = image.readUInt32BE(20);
  if (width < 640 || height < 360 || width <= height || width > 4096 || height > 4096)
    throw Error(
      `School artwork must be landscape, at least 640 × 360 and at most 4096 px per side: ${entry.name}`,
    );
  artworkFiles.push([entry.name, image]);
}

await fs.mkdir(publicDir, { recursive: true });
await fs.writeFile(new URL('app.js', publicDir), app);
await fs.writeFile(new URL('index.html', publicDir), html);

const assets = {
  'style.css': '../../dist/style.css',
  'lore-colours.mjs': '../../dist/lore-colours.mjs',
  'rules.mjs': '../../dist/rules.mjs',
  'school-artwork.mjs': '../../dist/school-artwork.mjs',
  'info-markdown.mjs': '../../dist/info-markdown.mjs',
  'boot.js': '../frontend/boot.js',
  'api.js': '../frontend/api.js',
  'battle.js': '../frontend/battle.js',
  'battle-history.js': '../frontend/battle-history.js',
  'battle-analysis.js': '../frontend/battle-analysis.js',
  'live.css': '../frontend/live.css',
  'owner-console.js': '../frontend/owner-console.js',
  'owner-console.css': '../frontend/owner-console.css',
};
for (const [name, source] of Object.entries(assets)) {
  await fs.copyFile(new URL(source, import.meta.url), new URL(name, publicDir));
}
await fs.cp(new URL('../../dist/patterns/', import.meta.url), new URL('patterns/', publicDir), {
  recursive: true,
});
await fs.cp(new URL('../../dist/oria/', import.meta.url), new URL('oria/', publicDir), {
  recursive: true,
});
const artworkOutput = new URL('school-art/', publicDir);
await fs.rm(artworkOutput, { recursive: true, force: true });
if (artworkFiles.length) {
  await fs.mkdir(artworkOutput);
  for (const [name, image] of artworkFiles) await fs.writeFile(new URL(name, artworkOutput), image);
}

// Explicit allowlist: never ship snapshots, ownership emails or deployment credentials.
const allowed = new Set([
  'app.js',
  'index.html',
  'patterns',
  'oria',
  'school-art',
  ...Object.keys(assets),
]);
for (const file of await fs.readdir(publicDir)) {
  if (!allowed.has(file)) {
    await fs.rm(new URL(file, publicDir), { recursive: true, force: true });
  }
}
console.log('Built protected frontend without source snapshots.');
