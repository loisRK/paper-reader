import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config.mjs';
import { validateDigest } from '../digest/validate.mjs';
import { registerPaper, resolveItem as defaultResolveItem } from '../zotero/local.mjs';
import { extractZoteroItem as defaultExtractZoteroItem } from '../digest/extract-cli.mjs';
import { createNotesRoutes } from './notes-routes.mjs';
import { readSettings, writeSettings, recordLastModel } from '../library/settings.mjs';
import { configuredModel } from '../agent/models.mjs';
import { claudeProfiles, profileView, lastModelKey } from '../agent/accounts.mjs';
import { detectAgents as defaultDetectAgents } from '../agent/detect.mjs';
import { createDigestJobs } from '../agent/digest-job.mjs';
import { readMyStyle, writeMyStyle, effectiveMyStyle, MyStyleError, DEFAULT_MY_STYLE } from '../agent/my-style.mjs';
import { readNotes } from '../notes/store.mjs';
import {
  buildPaperNote, buildSummaryNote, noteNames, PAPER_OWNED_KEYS, SUMMARY_OWNED_KEYS,
} from '../obsidian/note.mjs';
import { writeNotes, noteOwners, resolveVault } from '../obsidian/write.mjs';
import { validateObsidianSettings, DEFAULT_FOLDER, DEFAULT_SUMMARY_FOLDER } from '../obsidian/settings.mjs';
import { isSafeName, resolvePaperDir, listPaperBundles, readPaper, writeProgress, listSearches, readSearch, SearchFileError } from './store.mjs';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const MAX_BODY = 1024 * 1024;
const MAX_KEY = 500;
const EXTRACT_BUSY_MESSAGE = '다른 논문을 추출하고 있습니다. 끝난 뒤 다시 시도하세요.';
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'Content-Type은 application/json이어야 합니다.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, '요청 본문이 너무 큽니다 (최대 1MB).');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, '요청 본문이 올바른 JSON이 아닙니다.');
  }
}

function checkName(name, label) {
  if (!isSafeName(name)) throw new HttpError(400, `잘못된 ${label}입니다.`);
  return name;
}

function validProgress(b) {
  return b && typeof b === 'object' && Array.isArray(b.read) && b.read.every((x) => typeof x === 'string')
    && (b.mode === '3min' || b.mode === '10min') && typeof b.focus === 'boolean';
}

function validated(bundle) {
  if (bundle.rawDigest === null) {
    const problems = bundle.digestError ? [`digest.json을 읽을 수 없습니다: ${bundle.digestError}`] : [];
    return bundle.digestError
      ? { digest: validateDigest(null, bundle.source, { requireKeywords: false }).digest, problems }
      : { digest: null, problems };
  }
  // Digests written before keywords existed still open without a warning banner.
  return validateDigest(bundle.rawDigest, bundle.source, { requireKeywords: false });
}

async function serveStatic(res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, '잘못된 경로입니다.');
  }
  if (rel === '/') rel = '/index.html';
  if (rel.includes('\0')) throw new HttpError(400, '잘못된 경로입니다.');
  const file = path.resolve(PUBLIC_DIR, `.${rel}`);
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, '찾을 수 없습니다.');
  const base = path.basename(file);
  const type = TYPES[path.extname(file)] ?? (/^(VERSION|LICENSE(_[A-Z0-9_]+)?)$/.test(base) ? 'text/plain; charset=utf-8' : undefined);
  if (!type) throw new HttpError(404, '찾을 수 없습니다.');
  let data;
  try {
    data = await fs.readFile(file);
  } catch {
    throw new HttpError(404, '찾을 수 없습니다.');
  }
  res.writeHead(200, { 'Content-Type': type });
  res.end(data);
}

async function isPdfFile(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.pdf') return false;
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

const FIGURE_RE = /^fig-\d+-\d+\.png$/;

async function readFigure(paperDir, name) {
  if (!paperDir) return null;
  try {
    const figDir = await fs.realpath(path.join(paperDir, 'figures'));
    if (figDir !== path.join(await fs.realpath(paperDir), 'figures')) return null;
    const file = path.join(figDir, name);
    if (!(await fs.lstat(file)).isFile()) return null;
    const real = await fs.realpath(file);
    if (!real.startsWith(figDir + path.sep)) return null;
    return await fs.readFile(real);
  } catch {
    return null;
  }
}

export function createServer(cfg, deps = {}) {
  const { fetchImpl, examplesDir, resolveItem = defaultResolveItem } = deps;
  const dataDir = cfg.dataDir ?? (cfg.zotero?.authFile ? path.dirname(cfg.zotero.authFile) : null);
  const out = cfg.outputDir;
  const detectAgents = deps.detectAgents ?? defaultDetectAgents;
  const extractZoteroItem = deps.extractZoteroItem ?? defaultExtractZoteroItem;
  const opts = { examplesDir };
  // "Zotero에서 추가": one extraction at a time. An item already in the app is not extracted again.
  let extracting = false;
  async function addFromZotero(key) {
    if (extracting) throw new HttpError(409, EXTRACT_BUSY_MESSAGE);
    extracting = true;
    try {
      const r = await extractZoteroItem({
        cfg, key, skipExisting: true, resolveItem, fetchImpl,
        ...(deps.pythonPath ? { pythonPath: deps.pythonPath } : {}),
        ...(deps.runPython ? { runPython: deps.runPython } : {}),
      });
      return { id: r.id, existing: r.existing === true };
    } catch (err) {
      if (err.status) throw new HttpError(err.status, String(err.message).split('\n')[0]);
      throw new HttpError(500, `추출하지 못했습니다: ${String(err?.message ?? err).split('\n')[0]}`);
    } finally {
      extracting = false;
    }
  }
  // Each tool's configured model (read-only from its own config) and the model it last reported in a run.
  // Claude also lists its accounts (config dirs from shell aliases); dirs never leave the server.
  const home = deps.home ?? os.homedir();
  const agentEnv = deps.env ?? process.env;
  const savedSettings = async () => (dataDir ? readSettings(dataDir) : {});
  async function claudeAccount(saved) {
    const profiles = await claudeProfiles({ home });
    const want = saved.agentProfile?.claude;
    return { profiles, selected: profiles.find((p) => p.label === want) ?? profiles[0] };
  }
  async function withModels(agents) {
    const saved = await savedSettings();
    const lastModels = saved.lastModels ?? {};
    return Promise.all(agents.map(async (a) => {
      if (a.id === 'claude') {
        const { profiles, selected } = await claudeAccount(saved);
        const views = await Promise.all(profiles.map((p) => profileView(p, { home, env: agentEnv, lastModels })));
        const cur = views.find((v) => v.label === selected.label);
        return { ...a, configuredModel: cur.configuredModel, lastModel: cur.lastModel, profiles: views, selectedProfile: cur.label };
      }
      return { ...a, configuredModel: await configuredModel(a.id, { home, env: agentEnv }), lastModel: lastModels[a.id] ?? null };
    }));
  }
  const selectedOf = (agents, saved) => (agents.find((a) => a.id === saved && a.available) ?? agents.find((a) => a.available))?.id ?? null;
  // One digest job at a time.
  const digestJobs = createDigestJobs({
    cfg,
    deps: {
      examplesDir,
      ...(deps.runAgent ? { runAgent: deps.runAgent } : {}),
      selectAgent: async () => {
        const saved = await savedSettings();
        const id = selectedOf(await detectAgents(), saved.agent);
        if (id !== 'claude') return id;
        const { selected } = await claudeAccount(saved);
        return { agent: 'claude', profile: selected.label, configDir: selected.dir };
      },
      recordModel: async ({ agent, profile, model }) => { if (dataDir) await recordLastModel(dataDir, lastModelKey(agent, profile), model); },
      readMyStyle: async () => (dataDir ? effectiveMyStyle(await readMyStyle(dataDir)) : ''),
    },
  });
  // Obsidian: errors from src/obsidian carry { status, message } without the vault's absolute path.
  const obsidianCall = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      if (err.status) throw new HttpError(err.status, err.message);
      throw new HttpError(500, 'Obsidian 작업 중 오류가 났습니다.');
    }
  };
  async function obsidianView() {
    const o = (await savedSettings()).obsidian;
    let vaultOk = false;
    if (o?.vault) { try { await resolveVault(o.vault); vaultOk = true; } catch { vaultOk = false; } }
    return {
      vault: o?.vault ?? '', folder: o?.folder ?? DEFAULT_FOLDER, summaryFolder: o?.summaryFolder || DEFAULT_SUMMARY_FOLDER, vaultOk,
    };
  }
  async function exportToObsidian(id) {
    const o = (await savedSettings()).obsidian;
    if (!o?.vault) throw new HttpError(400, 'Obsidian 설정에서 vault 폴더를 먼저 지정하세요.');
    const b = await readPaper(out, id, opts);
    if (!b) throw new HttpError(404, '논문을 찾을 수 없습니다.');
    const digest = b.rawDigest === null ? null : validated(b).digest;
    // A missing notes.json reads as empty; any other read/parse error stops the export (never rewrite highlights as "none").
    let notes = null;
    if (!b.example) {
      try { notes = await readNotes(out, id); } catch { throw new HttpError(500, '메모 파일을 읽지 못해 보내지 않았습니다.'); }
    }
    const citekey = b.source.zotero?.itemKey ? b.source.id : null;
    const owner = citekey ?? b.source.id; // the frontmatter `citekey` both notes carry
    const now = new Date();
    const folder = o.folder || DEFAULT_FOLDER;
    const summaryFolder = o.summaryFolder || DEFAULT_SUMMARY_FOLDER;
    // Notes are named after the paper's title. When another paper's notes already use that name (same title),
    // this paper's notes become `<title> (<id>)`.
    let names = noteNames(b.source);
    const taken = async (n) => (await obsidianCall(() => noteOwners({
      vault: o.vault, notes: [{ folder, fileName: `${n.paper}.md` }, { folder: summaryFolder, fileName: `${n.summary}.md` }],
    }))).some((c) => c !== null && c !== owner);
    if (await taken(names)) {
      names = noteNames(b.source, { disambiguate: true });
      if (await taken(names)) throw new HttpError(409, `다른 논문의 노트가 이미 "${names.paper}" 이름을 쓰고 있어 보내지 않았습니다.`);
    }
    // Two notes per paper: what I marked/wrote (paper note) and what the AI made (summary note, only with a digest).
    // Notes sent before titles were used (`@citekey.md`) move to the new name, the user's writing included.
    const list = [{
      folder, fileName: `${names.paper}.md`, renameFrom: `${names.legacyPaper}.md`, citekey: owner, ownedKeys: PAPER_OWNED_KEYS,
      managed: buildPaperNote({ source: b.source, notes, citekey, now, hasSummary: Boolean(digest), names }),
    }];
    if (digest) {
      list.push({
        folder: summaryFolder, fileName: `${names.summary}.md`, renameFrom: `${names.legacySummary}.md`, citekey: owner,
        userSection: '', ownedKeys: SUMMARY_OWNED_KEYS,
        managed: buildSummaryNote({ source: b.source, digest, citekey, now, names }),
      });
    }
    const written = await obsidianCall(() => writeNotes({ vault: o.vault, notes: list }));
    const renamed = written.filter((w) => w.renamed).map((w) => ({ from: w.renamed, to: w.relPath }));
    return { paperNote: written[0].relPath, summaryNote: written[1]?.relPath ?? null, ...(renamed.length ? { renamed } : {}) };
  }
  const notesRoutes = createNotesRoutes(cfg, { out, opts, fetchImpl, zotero: deps.zotero }, { HttpError, checkName, readBody, sendJson });

  // Saved search results (<outputDir>/_search) and, read-only, the Codex briefing folder (cfg.briefingDir).
  const searchOpts = { briefingDir: typeof cfg.briefingDir === 'string' && cfg.briefingDir ? cfg.briefingDir : null };
  const searchFile = async (name) => {
    try {
      return await readSearch(out, name, searchOpts);
    } catch (err) {
      if (err instanceof SearchFileError) throw new HttpError(422, err.message);
      throw err;
    }
  };

  async function route(req, res) {
    const port = server.address()?.port;
    if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) {
      throw new HttpError(403, '허용되지 않은 Host입니다.');
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const parts = url.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { throw new HttpError(400, '잘못된 경로입니다.'); } });
    const { method } = req;

    if (parts[0] !== 'api') {
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, '허용되지 않는 메서드입니다.');
      return serveStatic(res, url.pathname);
    }

    if (await notesRoutes(req, res, parts, method)) return;

    if (parts[1] === 'agents' && (parts.length === 2 || (parts.length === 3 && parts[2] === 'selected'))) {
      if (!dataDir) throw new HttpError(500, '데이터 폴더가 설정되지 않았습니다.');
      if (parts.length === 2) {
        if (method !== 'GET') throw new HttpError(405, '허용되지 않는 메서드입니다.');
        const agents = await detectAgents();
        return sendJson(res, 200, { agents: await withModels(agents), selected: selectedOf(agents, (await readSettings(dataDir)).agent) });
      }
      if (method !== 'PUT') throw new HttpError(405, '허용되지 않는 메서드입니다.');
      const body = await readBody(req);
      const agents = await detectAgents();
      if (!agents.some((a) => a.id === body?.agent && a.available)) throw new HttpError(400, '이 AI 도구는 지금 쓸 수 없습니다.');
      let agentProfile;
      if (body.profile !== undefined) {
        const known = body.agent === 'claude' ? (await claudeProfiles({ home })).map((p) => p.label) : [];
        if (typeof body.profile !== 'string' || !known.includes(body.profile)) throw new HttpError(400, '이 계정을 찾을 수 없습니다.');
        agentProfile = { claude: body.profile };
      }
      await writeSettings(dataDir, { agent: body.agent, ...(agentProfile ? { agentProfile } : {}) });
      return sendJson(res, 200, { agents: await withModels(agents), selected: body.agent });
    }

    // 마이 스타일: { text } — the whole my-style.md. `active` says whether anything outside comments reaches the AI.
    if (parts[1] === 'my-style' && parts.length === 2) {
      if (!dataDir) throw new HttpError(500, '데이터 폴더가 설정되지 않았습니다.');
      let text;
      if (method === 'PUT') {
        const body = await readBody(req);
        try {
          text = await writeMyStyle(dataDir, body?.text);
        } catch (err) {
          if (err instanceof MyStyleError) throw new HttpError(400, err.message);
          throw new HttpError(500, '마이 스타일을 저장하지 못했습니다.');
        }
      } else if (method === 'GET') {
        text = await readMyStyle(dataDir);
      } else {
        throw new HttpError(405, '허용되지 않는 메서드입니다.');
      }
      return sendJson(res, 200, { text, active: effectiveMyStyle(text) !== '', template: DEFAULT_MY_STYLE });
    }

    if (parts[1] === 'obsidian' && parts.length === 3 && parts[2] === 'settings') {
      if (!dataDir) throw new HttpError(500, '데이터 폴더가 설정되지 않았습니다.');
      if (method === 'PUT') {
        const body = await readBody(req);
        const obsidian = await obsidianCall(() => validateObsidianSettings(body ?? {}));
        await writeSettings(dataDir, { obsidian });
      } else if (method !== 'GET') {
        throw new HttpError(405, '허용되지 않는 메서드입니다.');
      }
      return sendJson(res, 200, await obsidianView());
    }

    if (parts[1] === 'papers' && parts.length === 4 && parts[3] === 'obsidian' && method === 'POST') {
      const id = checkName(parts[2], 'id');
      await readBody(req);
      if (!dataDir) throw new HttpError(500, '데이터 폴더가 설정되지 않았습니다.');
      return sendJson(res, 200, await exportToObsidian(id));
    }

    // "Zotero에서 추가": { key } is a citekey, an item key, a DOI or a zotero://select/...items/<KEY> link.
    if (parts[1] === 'library' && parts[2] === 'zotero' && parts.length === 3) {
      if (method !== 'POST') throw new HttpError(405, '허용되지 않는 메서드입니다.');
      const body = await readBody(req);
      const key = typeof body?.key === 'string' ? body.key.trim() : '';
      if (!key || key.length > MAX_KEY) throw new HttpError(400, 'Zotero citekey, 항목 key 또는 zotero:// 링크를 입력하세요.');
      return sendJson(res, 200, await addFromZotero(key));
    }

    if (parts[1] === 'papers' && parts.length === 2 && method === 'GET') {
      const list = (await listPaperBundles(out, opts)).map((b) => {
        const { digest } = validated(b);
        const cards = digest?.cards ?? [];
        const ids = new Set(cards.map((c) => c.id));
        const hasDigest = b.rawDigest !== null;
        return {
          id: b.id,
          example: b.example,
          title: b.source.meta?.title ?? b.id,
          journal: b.source.meta?.journal ?? '',
          date: b.source.meta?.date ?? '',
          hasDigest,
          cardsRead: new Set(b.progress.read.filter((r) => ids.has(r))).size,
          cardsTotal: cards.length,
          state: hasDigest ? 'digest' : 'extracted',
          linked: Boolean(b.source.zotero),
        };
      });
      return sendJson(res, 200, { papers: list });
    }

    // Deletes the app's copy of a paper (outputDir/<id>: summary, extracted text, figures, highlights, memos,
    // progress). Zotero items, PDFs and Obsidian notes are left alone. Bundled examples cannot be deleted.
    if (parts[1] === 'papers' && parts.length === 3 && method === 'DELETE') {
      const id = checkName(parts[2], 'id');
      if (digestJobs.busy(id)) throw new HttpError(409, '이 논문의 요약을 만드는 중입니다. 끝나거나 취소한 뒤 삭제하세요.');
      const b = await readPaper(out, id, opts);
      if (!b) throw new HttpError(404, '논문을 찾을 수 없습니다.');
      if (b.example) throw new HttpError(400, '예제 논문은 삭제할 수 없습니다.');
      const dir = path.join(out, id);
      const st = await fs.lstat(dir).catch(() => null);
      if (!st?.isDirectory()) throw new HttpError(404, '논문을 찾을 수 없습니다.');
      try {
        await fs.rm(dir, { recursive: true });
      } catch (err) {
        throw new HttpError(500, `논문을 삭제하지 못했습니다 (${err.code ?? 'error'}).`);
      }
      return sendJson(res, 200, { deleted: id });
    }

    if (parts[1] === 'papers' && parts.length === 3 && method === 'GET') {
      const id = checkName(parts[2], 'id');
      const b = await readPaper(out, id, opts);
      if (!b) throw new HttpError(404, '논문을 찾을 수 없습니다.');
      const { digest, problems } = validated(b);
      const z = b.source.zotero ?? {};
      // links.pdf never calls Zotero: recorded path first, else assume a lookup by itemKey can work.
      const hasPdf = !b.example && ((await isPdfFile(b.source.pdf?.path)) || Boolean(z.itemKey));
      return sendJson(res, 200, {
        source: b.source, digest, problems, progress: b.progress, needsReextract: b.needsReextract, example: b.example === true,
        links: {
          zoteroPdf: z.attachmentKey ? `zotero://open-pdf/library/items/${z.attachmentKey}` : null,
          pdf: hasPdf,
          zoteroItem: z.itemKey ? `zotero://select/library/items/${z.itemKey}` : null,
        },
      });
    }

    if (parts[1] === 'papers' && parts.length === 4 && parts[3] === 'progress' && method === 'PUT') {
      const id = checkName(parts[2], 'id');
      const body = await readBody(req);
      if (!validProgress(body)) throw new HttpError(400, 'progress 형식이 올바르지 않습니다: { read: string[], mode: "3min"|"10min", focus: boolean }');
      if (!(await readPaper(out, id, opts))) throw new HttpError(404, '논문을 찾을 수 없습니다.');
      await writeProgress(out, id, { read: body.read, mode: body.mode, focus: body.focus });
      res.writeHead(204);
      return res.end();
    }

    if (parts[1] === 'papers' && parts.length === 4 && parts[3] === 'digest' && method === 'POST') {
      const id = checkName(parts[2], 'id');
      await readBody(req);
      try {
        return sendJson(res, 202, await digestJobs.start(id));
      } catch (err) {
        if (err.status) throw new HttpError(err.status, err.message);
        throw err;
      }
    }

    if (parts[1] === 'papers' && parts.length === 4 && parts[3] === 'digest-job' && method === 'GET') {
      const job = digestJobs.get(checkName(parts[2], 'id'));
      if (!job) throw new HttpError(404, '요약 작업이 없습니다.');
      return sendJson(res, 200, job);
    }

    if (parts[1] === 'papers' && parts.length === 5 && parts[3] === 'digest-job' && parts[4] === 'cancel' && method === 'POST') {
      const id = checkName(parts[2], 'id');
      await readBody(req);
      if (!digestJobs.cancel(id)) throw new HttpError(404, '진행 중인 요약 작업이 없습니다.');
      return sendJson(res, 200, digestJobs.get(id));
    }

    if (parts[1] === 'papers' && parts.length === 5 && parts[3] === 'figures' && method === 'GET') {
      const id = checkName(parts[2], 'id');
      if (!FIGURE_RE.test(parts[4])) throw new HttpError(400, '잘못된 그림 이름입니다.');
      const data = await readFigure(await resolvePaperDir(out, id, opts), parts[4]);
      if (!data) throw new HttpError(404, '그림 파일을 찾을 수 없습니다.');
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Length': data.length });
      return res.end(data);
    }

    if (parts[1] === 'papers' && parts.length === 4 && parts[3] === 'pdf' && method === 'GET') {
      const id = checkName(parts[2], 'id');
      const b = await readPaper(out, id, opts);
      if (!b) throw new HttpError(404, '논문을 찾을 수 없습니다.');
      let file = !b.example && (await isPdfFile(b.source.pdf?.path)) ? b.source.pdf.path : null;
      if (!file && !b.example && b.source.zotero?.itemKey) {
        try {
          const item = await resolveItem(b.source.zotero.itemKey, cfg, { fetchImpl });
          if (await isPdfFile(item?.pdfPath)) file = item.pdfPath;
        } catch { /* Zotero not running or item gone: treated as not found */ }
      }
      let data = null;
      if (file) {
        try { data = await fs.readFile(file); } catch { data = null; }
      }
      if (!data) throw new HttpError(404, 'PDF 파일을 찾을 수 없습니다. 파일이 옮겨졌다면 다시 추출하세요.');
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Length': data.length });
      return res.end(data);
    }

    if (parts[1] === 'searches' && parts.length === 2 && method === 'GET') {
      return sendJson(res, 200, await listSearches(out, searchOpts));
    }

    if (parts[1] === 'searches' && parts.length === 3 && method === 'GET') {
      const name = checkName(parts[2], '검색 이름');
      const data = await searchFile(name);
      if (!data) throw new HttpError(404, '검색 결과를 찾을 수 없습니다.');
      return sendJson(res, 200, data);
    }

    if (parts[1] === 'register' && parts.length === 2 && method === 'POST') {
      const body = await readBody(req);
      const name = checkName(body?.search, '검색 이름');
      const data = await searchFile(name);
      if (!data) throw new HttpError(404, '검색 결과를 찾을 수 없습니다.');
      const paper = (data.papers ?? []).find((p) => p.n === body.n);
      if (!paper) throw new HttpError(404, `${body.n}번 논문이 이 검색 결과에 없습니다.`);
      return sendJson(res, 200, await registerPaper(paper, cfg, { fetchImpl }));
    }

    throw new HttpError(404, '찾을 수 없습니다.');
  }

  const server = http.createServer(async (req, res) => {
    try {
      await route(req, res);
    } catch (err) {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) {
        if (err.status === 413) res.setHeader('Connection', 'close');
        return sendJson(res, err.status, { error: err.message });
      }
      sendJson(res, 500, { error: `서버 오류: ${err.message}` });
    }
  });
  server.digestJobs = digestJobs;
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let cfg;
  try {
    cfg = await loadConfig();
  } catch (err) {
    console.error(`설정 파일을 읽지 못했습니다: ${String(err.message).split('\n')[0]}`);
    process.exit(1);
  }
  let server;
  try {
    server = createServer(cfg);
  } catch (err) {
    console.error(`읽기 앱을 시작하지 못했습니다: ${String(err.message).split('\n')[0]}`);
    process.exit(1);
  }
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') console.error(`포트 ${cfg.reader.port}가 사용 중입니다. 설정 reader.port를 바꾸세요.`);
    else console.error(err.message);
    process.exit(1);
  });
  server.listen(cfg.reader.port, '127.0.0.1', () => {
    console.log(`Paper Reader: http://127.0.0.1:${cfg.reader.port}`);
  });
  // Leave no AI tool process or temp workdir behind: cancel the running digest job, then exit.
  let stopping = false;
  const stop = async () => {
    if (stopping) return process.exit(1);
    stopping = true;
    try { await server.digestJobs.shutdown(); } catch { /* exit anyway */ }
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
