import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isBriefing, normalizeBriefing } from './briefing.mjs';

// Bundled public examples (CC BY papers). Listed alongside own papers with `example: true`;
// their reading progress is stored under outputDir so the repository stays untouched.
export const EXAMPLES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'examples');

// One name rule for paper ids and search names (folder/file names): letters (incl. Korean), digits, _ . -
export const NAME_RE = /^[\p{L}\p{N}_.\-]+$/u;
export const isSafeName = (s) => typeof s === 'string' && NAME_RE.test(s) && s !== '.' && s !== '..';

export const DEFAULT_PROGRESS = { read: [], mode: '10min', focus: false };

async function readJsonFile(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function readOptional(file) {
  try {
    return { value: await readJsonFile(file) };
  } catch (err) {
    if (err.code === 'ENOENT') return { missing: true };
    return { error: err.message };
  }
}

async function bundleIds(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return entries.filter((e) => e.isDirectory() && !e.name.startsWith('_') && isSafeName(e.name)).map((e) => e.name);
}

export async function listPaperBundles(outputDir, { examplesDir = EXAMPLES_DIR } = {}) {
  const ids = new Set([...(await bundleIds(outputDir)), ...(await bundleIds(examplesDir))]);
  const out = [];
  for (const id of ids) {
    const bundle = await readPaper(outputDir, id, { examplesDir });
    if (bundle) out.push(bundle);
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

// Own papers in outputDir take precedence over an example with the same id.
// Returns null when the paper (source.json) does not exist or is unreadable in either place.
// True when any sentence lacks PDF-coordinate rects (needs `npm run extract` again for Zotero sync).
export function needsReextract(source) {
  const sentences = Object.values(source?.sentences ?? {});
  return sentences.some((s) => !Array.isArray(s?.pdfRects) || !s.pdfRects.length);
}

// Picks the single directory a paper lives in: own dir if its source.json exists, else the example dir.
async function choosePaperDir(outputDir, id, examplesDir) {
  let dir = path.join(outputDir, id);
  let example = false;
  let src = await readOptional(path.join(dir, 'source.json'));
  if (src.missing && examplesDir) {
    dir = path.join(examplesDir, id);
    example = true;
    src = await readOptional(path.join(dir, 'source.json'));
  }
  return { dir, example, src };
}

export async function resolvePaperDir(outputDir, id, { examplesDir = EXAMPLES_DIR } = {}) {
  const { dir, src } = await choosePaperDir(outputDir, id, examplesDir);
  return src.value === undefined ? null : dir;
}

export async function readPaper(outputDir, id, { examplesDir = EXAMPLES_DIR } = {}) {
  const { dir, example, src } = await choosePaperDir(outputDir, id, examplesDir);
  if (src.value === undefined) return null;
  const dig = await readOptional(path.join(dir, 'digest.json'));
  const prog = await readOptional(path.join(outputDir, id, 'progress.json'));
  return {
    id,
    example,
    source: src.value,
    rawDigest: dig.value ?? null,
    digestError: dig.error ?? null,
    progress: prog.value ?? { ...DEFAULT_PROGRESS },
    needsReextract: needsReextract(src.value),
  };
}

export async function writeProgress(outputDir, id, progress) {
  const dir = path.join(outputDir, id);
  const file = path.join(dir, 'progress.json');
  await fs.mkdir(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(progress, null, 2));
  await fs.rename(tmp, file);
}

async function jsonNames(dir) {
  if (!dir) return [];
  try {
    return (await fs.readdir(dir)).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter(isSafeName);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return []; // e.g. the Codex folder does not exist yet
    throw err;
  }
}

/**
 * Names of saved search results (<outputDir>/_search/*.json) and Codex briefings (<briefingDir>/*.json), newest
 * first (names start with a date). A name in both places is listed once; _search wins when reading.
 */
export async function listSearches(outputDir, { briefingDir = null } = {}) {
  const names = new Set([...(await jsonNames(path.join(outputDir, '_search'))), ...(await jsonNames(briefingDir))]);
  return [...names].sort().reverse();
}

export class SearchFileError extends Error {}

// Returns null when the file does not exist. A Codex briefing comes back normalized (see briefing.mjs).
// An unreadable briefing (e.g. still being written) throws SearchFileError.
export async function readSearch(outputDir, name, { briefingDir = null } = {}) {
  for (const dir of [path.join(outputDir, '_search'), briefingDir]) {
    if (!dir) continue;
    let raw;
    try {
      raw = await readJsonFile(path.join(dir, `${name}.json`));
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      if (err instanceof SyntaxError) throw new SearchFileError('파일의 JSON 형식이 올바르지 않습니다. Codex가 아직 쓰는 중이면 잠시 뒤 다시 여세요.');
      throw err;
    }
    return isBriefing(raw) ? normalizeBriefing(raw) : raw;
  }
  return null;
}
