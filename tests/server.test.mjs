import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createServer } from '../src/reader/server.mjs';
import { fullDigest } from './fixtures/digest-fixture.mjs';

let dir, server, base;
const calls = [];
const fetchImpl = async (url, init) => { calls.push({ url, init }); return { status: 201 }; };

const source = {
  id: 'p1',
  zotero: { itemKey: 'ITEM0001', attachmentKey: 'ATT00001' },
  meta: { title: 'T1', journal: 'J1', date: '2025-01-01' },
  pages: [{ page: 1 }],
  sentences: { 'p1-s1': { text: 'a', page: 1 }, 'p1-s2': { text: 'b', page: 1 } },
};
const digest = {
  version: 1, paperId: 'p1',
  takeaway: { text: 't', evidence: ['p1-s1'], why: 'w' },
  cards: [{
    id: 'c1', section: 'motivation', question: 'q', answer: 'a', bridge: '',
    items: [
      { kind: 'claim', text: 'ok', evidence: ['p1-s1'] },
      { kind: 'claim', text: 'bad', evidence: ['p9-s9'] },
    ],
  }, { id: 'c2', section: 'gap', question: 'q', answer: 'a', bridge: '', items: [{ kind: 'opinion', text: 'o', evidence: [] }] }],
  glossary: [],
};
const search = { query: 'q', papers: [{ n: 1, title: 'X', doi: '10.1/x', authors: ['A B'], journal: 'J', issn: [], publicationDate: '2025-01-01', oaPdfUrl: null }] };

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-server-'));
  await fs.mkdir(path.join(dir, 'p1'));
  await fs.writeFile(path.join(dir, 'p1', 'source.json'), JSON.stringify(source));
  await fs.writeFile(path.join(dir, 'p1', 'digest.json'), JSON.stringify(digest));
  await fs.mkdir(path.join(dir, 'p2'));
  await fs.writeFile(path.join(dir, 'p2', 'source.json'), JSON.stringify({ ...source, id: 'p2', meta: { title: 'T2' } }));
  await fs.writeFile(path.join(dir, 'p2', 'digest.json'), '{broken');
  await fs.mkdir(path.join(dir, 'p3'));
  await fs.writeFile(path.join(dir, 'p3', 'source.json'), JSON.stringify({ id: 'p3', meta: { title: 'T3' } }));
  await fs.mkdir(path.join(dir, '_search'));
  await fs.writeFile(path.join(dir, '_search', '2026-01-01-a.json'), JSON.stringify(search));
  await fs.writeFile(path.join(dir, '_search', '2026-02-01-b.json'), JSON.stringify(search));
  await fs.writeFile(path.join(dir, 'secret.json'), '{}');
  server = createServer({ outputDir: dir, reader: { port: 0 }, zotero: { baseUrl: 'http://127.0.0.1:1' } }, { fetchImpl });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await fs.rm(dir, { recursive: true, force: true }); });

const put = (p, body) => fetch(base + p, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('lists papers with read progress', async () => {
  await put('/api/papers/p1/progress', { read: ['c1', 'zzz'], mode: '3min', focus: false });
  const body = await (await fetch(`${base}/api/papers`)).json();
  assert.deepEqual(Object.keys(body), ['papers']);
  const list = body.papers;
  const p1 = list.find((p) => p.id === 'p1');
  assert.deepEqual(p1, { id: 'p1', example: false, title: 'T1', journal: 'J1', date: '2025-01-01', hasDigest: true, cardsRead: 1, cardsTotal: 2, state: 'digest', linked: true });
  assert.equal(list.find((p) => p.id === 'p3').state, 'extracted');
  assert.equal(list.find((p) => p.id === 'p3').linked, false);
  const p2 = list.find((p) => p.id === 'p2');
  assert.equal(p2.cardsTotal, 0);
  assert.ok(!list.some((p) => p.id === '_search'));
});

test('paper endpoint returns validated digest and problems', async () => {
  const body = await (await fetch(`${base}/api/papers/p1`)).json();
  assert.ok(body.problems.includes('c1: 근거 없는 claim 제거 – bad'));
  // An old digest's opinion is dropped from the cards and shown as a problem in the banner.
  assert.ok(body.problems.includes('c2: 해석·의견 항목은 쓰지 않습니다 – o'));
  // A digest written before keywords existed is not flagged for missing keywords.
  assert.ok(!body.problems.some((m) => m.startsWith('keywords:')), body.problems.join('\n'));
  assert.deepEqual(body.digest.keywords, []);
  assert.deepEqual(body.digest.cards[1].items, []);
  assert.equal(body.digest.cards.length, 2);
  assert.equal(body.links.zoteroPdf, 'zotero://open-pdf/library/items/ATT00001');
  assert.equal(body.links.zoteroItem, 'zotero://select/library/items/ITEM0001');
  assert.equal(body.source.id, 'p1');
});

test('broken digest.json still returns 200 with problem', async () => {
  const res = await fetch(`${base}/api/papers/p2`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.problems.some((m) => m.startsWith('digest.json을 읽을 수 없습니다: ')));
});

test('path traversal id is rejected with 400', async () => {
  const res = await fetch(`${base}/api/papers/..%2Fsecret`);
  assert.equal(res.status, 400);
  assert.ok((await res.json()).error);
  assert.equal((await fetch(`${base}/api/papers/nope`)).status, 404);
});

test('progress round-trips', async () => {
  const prog = { read: ['c2'], mode: '10min', focus: true };
  assert.equal((await put('/api/papers/p1/progress', prog)).status, 204);
  assert.deepEqual((await (await fetch(`${base}/api/papers/p1`)).json()).progress, prog);
  assert.equal((await put('/api/papers/p1/progress', { read: 'x', mode: '3min', focus: true })).status, 400);
  assert.equal((await put('/api/papers/p1/progress', { read: [], mode: '5min', focus: true })).status, 400);
  assert.equal((await put('/api/papers/nope/progress', prog)).status, 404);
});

test('searches list and read', async () => {
  assert.deepEqual(await (await fetch(`${base}/api/searches`)).json(), ['2026-02-01-b', '2026-01-01-a']);
  assert.equal((await (await fetch(`${base}/api/searches/2026-01-01-a`)).json()).query, 'q');
  assert.equal((await fetch(`${base}/api/searches/missing`)).status, 404);
  assert.equal((await fetch(`${base}/api/searches/..%2Fp1%2Fsource`)).status, 400);
});

test('register uses injected fetch and handles unknowns', async () => {
  const ok = await post('/api/register', { search: '2026-01-01-a', n: 1 });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).ok, true);
  assert.ok(calls[0].url.endsWith('/connector/saveItems'));
  assert.equal((await post('/api/register', { search: 'zzz', n: 1 })).status, 404);
  const bad = await post('/api/register', { search: '2026-01-01-a', n: 7 });
  assert.equal(bad.status, 404);
  assert.equal((await bad.json()).error, '7번 논문이 이 검색 결과에 없습니다.');
});

test('serves index.html at / and blocks static traversal', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.equal((await fetch(`${base}/nope.js`)).status, 404);
  const port = server.address().port;
  const rawGet = (target) => new Promise((resolve) => {
    import('node:net').then(({ default: net }) => {
      const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`));
      let buf = ''; s.on('data', (d) => { buf += d; }); s.on('end', () => resolve(buf));
    });
  });
  for (const target of ['/../../package.json', '/%2e%2e/%2e%2e/package.json', '/..%2f..%2fpackage.json', '/..%5c..%5cpackage.json']) {
    const raw = await rawGet(target);
    assert.match(raw, /^HTTP\/1.1 (400|404)/, target);
    assert.ok(!raw.includes('"name": "paper-reader"'), `${target} leaked package.json`);
  }
});

test('oversized body returns 413', async () => {
  const res = await fetch(`${base}/api/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(1024 * 1024 + 10) });
  assert.equal(res.status, 413);
});

test('rejects non-JSON content type with 415', async () => {
  const res = await fetch(`${base}/api/register`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"search":"2026-01-01-a","n":1}' });
  assert.equal(res.status, 415);
  assert.equal((await res.json()).error, 'Content-Type은 application/json이어야 합니다.');
  const ok = await post('/api/register', { search: '2026-01-01-a', n: 1 });
  assert.equal(ok.status, 200);
});

test('rejects foreign Host header with 403', async () => {
  const { default: http } = await import('node:http');
  const status = (p, host) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: p, headers: { Host: host } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject);
  });
  assert.equal(await status('/api/papers', 'evil.example'), 403);
  assert.equal(await status('/', 'evil.example'), 403);
  assert.equal(await status('/api/papers', `localhost:${server.address().port}`), 200);
});

test('missing zotero keys give null links', async () => {
  const body = await (await fetch(`${base}/api/papers/p3`)).json();
  assert.deepEqual(body.links, { zoteroPdf: null, pdf: false, zoteroItem: null });
});

test('Korean search-results file (no sections, e.g. a briefing) round-trips: list → read → register', async () => {
  const kdir = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-ko-'));
  const name = '2026-11-18-이상-탐지';
  await fs.mkdir(path.join(kdir, '_search'));
  const briefing = { papers: [{ n: 1, title: 'K', doi: '10.1/k', authors: ['A B'], journal: 'J', publicationDate: '2026-01-10', summaryKo: '한 줄 요약' }] };
  await fs.writeFile(path.join(kdir, '_search', `${name}.json`), JSON.stringify(briefing));
  await fs.writeFile(path.join(kdir, '_search', 'bad name!.json'), '{}');
  const kcalls = [];
  const ks = createServer({ outputDir: kdir, reader: { port: 0 }, zotero: { baseUrl: 'http://127.0.0.1:1' } }, { fetchImpl: async (url) => { kcalls.push(url); return { status: 201 }; } });
  await new Promise((res) => ks.listen(0, '127.0.0.1', res));
  const kbase = `http://127.0.0.1:${ks.address().port}`;
  try {
    assert.deepEqual(await (await fetch(`${kbase}/api/searches`)).json(), [name]);
    const got = await fetch(`${kbase}/api/searches/${encodeURIComponent(name)}`);
    assert.equal(got.status, 200);
    assert.deepEqual(await got.json(), briefing);
    const reg = await fetch(`${kbase}/api/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ search: name, n: 1 }) });
    assert.equal(reg.status, 200);
    assert.equal(kcalls.length, 1);
  } finally {
    ks.close();
    await fs.rm(kdir, { recursive: true, force: true });
  }
});

test('Codex briefing folder (briefingDir): listed with _search, read normalized, registrable; bad JSON → 422', async () => {
  const kdir = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-brief-'));
  const bdir = path.join(kdir, 'codex', 'briefings');
  await fs.mkdir(bdir, { recursive: true });
  await fs.mkdir(path.join(kdir, '_search'));
  await fs.writeFile(path.join(kdir, '_search', '2026-01-01-a.json'), JSON.stringify({ query: 'q', papers: [] }));
  await fs.copyFile(new URL('./fixtures/codex-briefing.json', import.meta.url), path.join(bdir, '2026-12-05-codex-briefing.json'));
  await fs.writeFile(path.join(bdir, '2026-12-03-codex-briefing.json'), '{"kind":"codex-bri');
  await fs.writeFile(path.join(bdir, 'notes.txt'), 'x');
  const kcalls = [];
  const ks = createServer({ outputDir: kdir, briefingDir: bdir, reader: { port: 0 }, zotero: { baseUrl: 'http://127.0.0.1:1' } },
    { fetchImpl: async (url, init) => { kcalls.push(JSON.parse(init.body)); return { status: 201 }; } });
  await new Promise((res) => ks.listen(0, '127.0.0.1', res));
  const kbase = `http://127.0.0.1:${ks.address().port}`;
  try {
    assert.deepEqual(await (await fetch(`${kbase}/api/searches`)).json(), ['2026-12-05-codex-briefing', '2026-12-03-codex-briefing', '2026-01-01-a']);
    const b = await (await fetch(`${kbase}/api/searches/2026-12-05-codex-briefing`)).json();
    assert.equal(b.kind, 'codex-briefing');
    assert.equal(b.note, '조건을 만족한 저널 논문이 2편뿐이라 2편만 선정했습니다.');
    assert.equal(b.questions.length, 1);
    assert.deepEqual(b.papers.map((p) => p.n), [1, 2]); // the untitled paper is skipped
    assert.equal(b.papers[0].title, 'GPU-aware autoscaling for LLM inference on Kubernetes');
    assert.equal(b.papers[0].doi, '10.1016/j.future.2026.01.001');
    assert.equal(b.papers[0].indexing, 'SCIE · Q1');
    assert.ok(!('extra' in b.papers[0]));
    assert.equal(b.papers[1].oaPdfUrl, null); // only http(s) URLs
    const bad = await fetch(`${kbase}/api/searches/2026-12-03-codex-briefing`);
    assert.equal(bad.status, 422);
    assert.match((await bad.json()).error, /JSON 형식/);
    const reg = await fetch(`${kbase}/api/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ search: '2026-12-05-codex-briefing', n: 1 }) });
    assert.equal(reg.status, 200);
    const item = kcalls[0].items[0];
    assert.equal(item.DOI, '10.1016/j.future.2026.01.001');
    assert.deepEqual(item.attachments, [{ title: 'Full Text PDF', url: 'https://example.org/paper.pdf', mimeType: 'application/pdf' }]);
    assert.deepEqual(item.creators[1], { firstName: 'Min', lastName: 'Kim', creatorType: 'author' });
  } finally {
    ks.close();
    await fs.rm(kdir, { recursive: true, force: true });
  }
  // a missing briefing folder just lists nothing from it
  const ms = createServer({ outputDir: path.join(os.tmpdir(), 'pr-none-x'), briefingDir: path.join(os.tmpdir(), 'pr-none-y'), reader: { port: 0 }, zotero: { baseUrl: 'http://127.0.0.1:1' } });
  await new Promise((res) => ms.listen(0, '127.0.0.1', res));
  try {
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${ms.address().port}/api/searches`)).json(), []);
  } finally {
    ms.close();
  }
});

test('server entry point prints a one-line Korean error and exits 1 on bad config', async () => {
  const { execFile } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-entry-'));
  await fs.writeFile(path.join(cwd, 'paper-reader.config.json'), '{ broken');
  const entry = fileURLToPath(new URL('../src/reader/server.mjs', import.meta.url));
  const r = await new Promise((resolve) => execFile(process.execPath, [entry], { cwd }, (err, stdout, stderr) => resolve({ code: err?.code ?? 0, stderr })));
  assert.equal(r.code, 1);
  assert.match(r.stderr, /^설정 파일을 읽지 못했습니다: /);
  assert.equal(r.stderr.trim().split('\n').length, 1);
  await fs.rm(cwd, { recursive: true, force: true });
});

// ---- notes / highlights routes (fake Zotero injected; never hits a real one) ----
const rect = [[10, 10, 50, 20]];
const nsource = {
  id: 'n1',
  zotero: { itemKey: 'ITEM0001', attachmentKey: 'ATT00001' },
  meta: { title: 'N1' },
  pages: [{ page: 1 }, { page: 2 }],
  sentences: {
    'n1-s1': { text: 'a', page: 1, rects: rect, pdfRects: rect },
    'n1-s2': { text: 'b', page: 1, rects: rect, pdfRects: rect },
    'n1-s10': { text: 'c', page: 1, rects: rect, pdfRects: rect },
    'n1-s11': { text: 'd', page: 2, rects: rect, pdfRects: rect },
    'n1-s12': { text: 'e', page: 2 },
  },
};

async function notesServer(t, extra = {}) {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-notes-'));
  const ex = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-notes-ex-'));
  for (const [root, id, src] of [[d, 'n1', nsource], [ex, 'exa', { ...nsource, id: 'exa' }]]) {
    await fs.mkdir(path.join(root, id));
    await fs.writeFile(path.join(root, id, 'source.json'), JSON.stringify(src));
  }
  await fs.writeFile(path.join(d, 'n1', 'digest.json'), JSON.stringify({ ...digest, paperId: 'n1', takeaway: { text: 't', evidence: ['n1-s1'], why: 'w' }, cards: [{ id: 'c1', section: 'motivation', question: 'q', answer: 'a', bridge: '', items: [] }] }));
  const zcalls = { info: 0, reset: 0, authorize: 0 };
  const zotero = {
    getServerInfo: async () => { zcalls.info += 1; return { running: false, serverId: null, version: null, writable: false }; },
    writer: {
      resetInfo: () => { zcalls.reset += 1; },
      authorize: async () => { zcalls.authorize += 1; if (extra.authorizeError) throw Object.assign(new Error('x'), { code: extra.authorizeError }); return { remember: true }; },
    },
  };
  const s = createServer({ outputDir: d, reader: { port: 0 }, zotero: { baseUrl: 'http://127.0.0.1:1' } }, { examplesDir: ex, zotero });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const b = `http://127.0.0.1:${s.address().port}`;
  t.after(async () => { s.close(); await fs.rm(d, { recursive: true, force: true }); await fs.rm(ex, { recursive: true, force: true }); });
  const req = (method, p, body) => fetch(b + p, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { b, req, zcalls, dir: d, server: s };
}

test('GET notes returns status and runs sync once', async (t) => {
  const { req, zcalls } = await notesServer(t);
  const r = await req('GET', '/api/papers/n1/notes');
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual(body.highlights, []);
  assert.deepEqual(body.zoteroAnnotations, []);
  assert.equal(body.status, 'offline');
  assert.equal(body.pending, 0);
  assert.equal(body.failed, 0);
  assert.equal(body.failedMessage, null);
  assert.equal(body.needsReextract, true);
  assert.ok('pending' in body && 'message' in body);
  assert.ok(!('cardMemos' in body) && !('note' in body));
  assert.equal(zcalls.info, 1);
  assert.equal(zcalls.reset, 1);
  assert.equal((await req('GET', '/api/papers/nope/notes')).status, 404);
  assert.equal((await req('GET', '/api/papers/..%2Fx/notes')).status, 400);
});

test('POST highlights validates sentenceIds exist and color is a Zotero color', async (t) => {
  const { req } = await notesServer(t);
  const url = '/api/papers/n1/highlights';
  assert.equal((await req('POST', url, { sentenceIds: [] })).status, 400);
  assert.equal((await req('POST', url, { sentenceIds: 'n1-s1' })).status, 400);
  assert.equal((await req('POST', url, { sentenceIds: ['zzz'] })).status, 400);
  assert.equal((await req('POST', url, { sentenceIds: Array.from({ length: 21 }, () => 'n1-s1') })).status, 400);
  assert.equal((await req('POST', url, { sentenceIds: ['n1-s1'], color: '#123456' })).status, 400);
  assert.equal((await req('POST', url, { sentenceIds: ['n1-s1'], comment: 'x'.repeat(2001) })).status, 400);
  assert.equal((await req('POST', url, { sentenceIds: ['n1-s1'], comment: 5 })).status, 400);
  const ok = await req('POST', url, { sentenceIds: ['n1-s10', 'n1-s2', 'n1-s1', 'n1-s2'], color: '#ff6666', comment: 'hi' });
  assert.equal(ok.status, 201);
  const h = await ok.json();
  assert.deepEqual(h.sentenceIds, ['n1-s1', 'n1-s2', 'n1-s10']); // document order, deduped
  assert.equal(h.color, '#ff6666');
  const notes = await (await req('GET', '/api/papers/n1/notes')).json();
  assert.equal(notes.highlights.length, 1);
});

test('POST highlights pre-validates against Zotero conversion (409 re-extract / 400 multi-page)', async (t) => {
  const { req, dir } = await notesServer(t);
  const url = '/api/papers/n1/highlights';
  const multi = await req('POST', url, { sentenceIds: ['n1-s1', 'n1-s11'] });
  assert.equal(multi.status, 400);
  assert.match((await multi.json()).error, /한 페이지/);
  const re = await req('POST', url, { sentenceIds: ['n1-s12'] });
  assert.equal(re.status, 409);
  assert.equal((await re.json()).error, '원문을 다시 추출해야 Zotero에 보낼 수 있습니다: npm run extract -- n1');
  await assert.rejects(fs.access(path.join(dir, 'n1', 'notes.json'))); // nothing stored
});

test('GET notes on example paper → status example, no Zotero calls', async (t) => {
  const { req, zcalls } = await notesServer(t);
  const body = await (await req('GET', '/api/papers/exa/notes')).json();
  assert.equal(body.status, 'example');
  assert.equal(body.pending, 0);
  assert.equal(body.message, null);
  assert.equal(zcalls.info, 0);
});

test('POST highlights on example paper → 403', async (t) => {
  const { req } = await notesServer(t);
  const r = await req('POST', '/api/papers/exa/highlights', { sentenceIds: ['exa-s1'] });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, '예제 논문에는 메모를 저장하지 않습니다.');
});

test('PUT/DELETE highlight, unknown hid → 404', async (t) => {
  const { req } = await notesServer(t);
  const h = await (await req('POST', '/api/papers/n1/highlights', { sentenceIds: ['n1-s1'] })).json();
  const up = await req('PUT', `/api/papers/n1/highlights/${h.id}`, { color: '#5fb236', comment: 'c' });
  assert.equal(up.status, 200);
  assert.equal((await up.json()).comment, 'c');
  assert.equal((await req('PUT', `/api/papers/n1/highlights/${h.id}`, { color: 'red' })).status, 400);
  assert.equal((await req('PUT', '/api/papers/n1/highlights/h-nope', { comment: 'c' })).status, 404);
  assert.equal((await req('DELETE', '/api/papers/n1/highlights/h-nope')).status, 404);
  assert.equal((await req('DELETE', `/api/papers/n1/highlights/${h.id}`)).status, 204);
  assert.equal((await (await req('GET', '/api/papers/n1/notes')).json()).highlights.length, 0);
});

test('DELETE without allowed Host → 403', async (t) => {
  const { server } = await notesServer(t);
  const { default: http } = await import('node:http');
  const status = await new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port: server.address().port, path: '/api/papers/n1/highlights/h-x', method: 'DELETE', headers: { Host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject).end();
  });
  assert.equal(status, 403);
});

test('POST /api/zotero/authorize maps outcomes to 200 JSON', async (t) => {
  const a = await notesServer(t);
  assert.deepEqual(await (await a.req('POST', '/api/zotero/authorize', {})).json(), { ok: true, remember: true });
  const d = await notesServer(t, { authorizeError: 'denied' });
  const dr = await d.req('POST', '/api/zotero/authorize', {});
  assert.equal(dr.status, 200);
  assert.deepEqual(await dr.json(), { ok: false, status: 'denied' });
  const u = await notesServer(t, { authorizeError: 'weird' });
  assert.deepEqual(await (await u.req('POST', '/api/zotero/authorize', {})).json(), { ok: false, status: 'offline' });
});

test('paper endpoint and readPaper expose needsReextract', async (t) => {
  const { req } = await notesServer(t);
  assert.equal((await (await req('GET', '/api/papers/n1')).json()).needsReextract, true);
  const { readPaper } = await import('../src/reader/store.mjs');
  const ok = { ...nsource, sentences: { a: nsource.sentences['n1-s1'] } };
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-re-'));
  t.after(() => fs.rm(d, { recursive: true, force: true }));
  await fs.mkdir(path.join(d, 'q'));
  await fs.writeFile(path.join(d, 'q', 'source.json'), JSON.stringify(ok));
  assert.equal((await readPaper(d, 'q', { examplesDir: null })).needsReextract, false);
  assert.equal((await readPaper(path.join(d, 'none'), 'n1', { examplesDir: null })), null);
});

test('authorize requires application/json (415 for text/plain, no dialog)', async (t) => {
  const { b, req, zcalls } = await notesServer(t);
  const bad = await fetch(`${b}/api/zotero/authorize`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(bad.status, 415);
  assert.equal(zcalls.authorize, 0);
  assert.equal((await req('POST', '/api/zotero/authorize', {})).status, 200);
  assert.equal(zcalls.authorize, 1);
});

test('removed card-memo and note-conflict routes are gone (404); an old cardMemos field stays on disk', async (t) => {
  const { req, dir } = await notesServer(t);
  await fs.writeFile(path.join(dir, 'n1', 'notes.json'), JSON.stringify({ highlights: [], cardMemos: { c1: '옛 메모' } }));
  assert.equal((await req('PUT', '/api/papers/n1/card-memos/c1', { text: 'x' })).status, 404);
  assert.equal((await req('POST', '/api/papers/n1/note-conflict', { choice: 'overwrite' })).status, 404);
  assert.equal((await req('POST', '/api/papers/n1/highlights', { sentenceIds: ['n1-s1'] })).status, 201);
  const saved = JSON.parse(await fs.readFile(path.join(dir, 'n1', 'notes.json'), 'utf8'));
  assert.equal(saved.highlights.length, 1);
  assert.deepEqual(saved.cardMemos, { c1: '옛 메모' });
});

test('serves figure images from paper dir, then examples dir', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const png2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]);
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-fig-'));
  const ex = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-figex-'));
  try {
    for (const [root, id] of [[d, 'f1'], [ex, 'e1']]) {
      await fs.mkdir(path.join(root, id, 'figures'), { recursive: true });
      await fs.writeFile(path.join(root, id, 'source.json'), JSON.stringify({ id, meta: { title: id } }));
    }
    await fs.writeFile(path.join(d, 'f1', 'figures', 'fig-1-1.png'), png);
    await fs.writeFile(path.join(ex, 'e1', 'figures', 'fig-2-1.png'), png2);
    await fs.writeFile(path.join(d, 'secret.png'), png);
    await fs.symlink(path.join(d, 'secret.png'), path.join(d, 'f1', 'figures', 'fig-9-9.png'));
    // id collision: own dir has source.json but no figure; example has one -> must 404
    await fs.mkdir(path.join(d, 'e1'));
    await fs.writeFile(path.join(d, 'e1', 'source.json'), JSON.stringify({ id: 'e1', meta: { title: 'own' } }));
    // figures dir symlinked outside
    await fs.mkdir(path.join(d, 'f2'));
    await fs.writeFile(path.join(d, 'f2', 'source.json'), JSON.stringify({ id: 'f2', meta: { title: 'f2' } }));
    await fs.mkdir(path.join(d, 'outside'));
    await fs.writeFile(path.join(d, 'outside', 'fig-1-1.png'), png);
    await fs.symlink(path.join(d, 'outside'), path.join(d, 'f2', 'figures'));
    await fs.mkdir(path.join(ex, 'e2', 'figures'), { recursive: true });
    await fs.writeFile(path.join(ex, 'e2', 'source.json'), JSON.stringify({ id: 'e2', meta: { title: 'e2' } }));
    await fs.writeFile(path.join(ex, 'e2', 'figures', 'fig-2-1.png'), png2);
    const s = createServer({ outputDir: d, reader: { port: 0 }, zotero: { baseUrl: 'http://127.0.0.1:1' } }, { examplesDir: ex });
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const b = `http://127.0.0.1:${s.address().port}`;
    try {
      const ok = await fetch(`${b}/api/papers/f1/figures/fig-1-1.png`);
      assert.equal(ok.status, 200);
      assert.equal(ok.headers.get('content-type'), 'image/png');
      assert.equal(ok.headers.get('cache-control'), 'no-cache');
      assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(ok.headers.get('content-length'), String(png.length));
      assert.deepEqual(Buffer.from(await ok.arrayBuffer()), png);
      const exr = await fetch(`${b}/api/papers/e2/figures/fig-2-1.png`);
      assert.equal(exr.status, 200);
      assert.deepEqual(Buffer.from(await exr.arrayBuffer()), png2);
      assert.equal((await fetch(`${b}/api/papers/e1/figures/fig-2-1.png`)).status, 404);
      assert.equal((await fetch(`${b}/api/papers/f2/figures/fig-1-1.png`)).status, 404);
      assert.equal((await fetch(`${b}/api/papers/f1/figures/..%2Fsource.json`)).status, 400);
      assert.equal((await fetch(`${b}/api/papers/f1/figures/fig-1-1.jpg`)).status, 400);
      assert.equal((await fetch(`${b}/api/papers/..%2Ff1/figures/fig-1-1.png`)).status, 400);
      const nf = await fetch(`${b}/api/papers/f1/figures/fig-5-5.png`);
      assert.equal(nf.status, 404);
      assert.equal((await nf.json()).error, '그림 파일을 찾을 수 없습니다.');
      assert.equal((await fetch(`${b}/api/papers/nope/figures/fig-1-1.png`)).status, 404);
      assert.equal((await fetch(`${b}/api/papers/f1/figures/fig-9-9.png`)).status, 404);
      assert.equal((await fetch(`${b}/api/papers/f1/figures/fig-1-1.png`, { method: 'POST' })).status, 404);
    } finally { s.close(); }
  } finally {
    await fs.rm(d, { recursive: true, force: true });
    await fs.rm(ex, { recursive: true, force: true });
  }
});

test('figure endpoint rejects bad Host', async () => {
  const res = await new Promise((resolve, reject) => {
    const u = new URL(`${base}/api/papers/p1/figures/fig-1-1.png`);
    http.get({ host: u.hostname, port: u.port, path: u.pathname, headers: { host: 'evil.example' } }, resolve).on('error', reject);
  });
  assert.equal(res.statusCode, 403);
  res.resume();
});

// ---- PDF route ----
async function pdfServer(t, { deps = {}, papers }) {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-pdf-'));
  const ex = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-pdf-ex-'));
  for (const [id, src] of Object.entries(papers(d))) {
    await fs.mkdir(path.join(d, id));
    await fs.writeFile(path.join(d, id, 'source.json'), JSON.stringify({ id, meta: { title: id }, pages: [], sentences: {}, ...src }));
  }
  await fs.mkdir(path.join(ex, 'exp'));
  await fs.writeFile(path.join(ex, 'exp', 'source.json'), JSON.stringify({ id: 'exp', pdf: { path: path.join(d, 'a.pdf'), md5: 'x' }, meta: {}, pages: [], sentences: {} }));
  const s = createServer({ outputDir: d, reader: { port: 0 }, zotero: { baseUrl: 'http://127.0.0.1:1' } }, { examplesDir: ex, ...deps });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(async () => { s.close(); await fs.rm(d, { recursive: true, force: true }); await fs.rm(ex, { recursive: true, force: true }); });
  return { dir: d, base: `http://127.0.0.1:${s.address().port}` };
}

const PDF_BYTES = Buffer.from('%PDF-1.4\n%fake\n');

test('pdf route serves the recorded file byte for byte', async (t) => {
  let dirRef;
  const { dir: d, base: b } = await pdfServer(t, { papers: (d) => { dirRef = d; return { a: { pdf: { path: path.join(d, 'a.pdf'), md5: 'x' } } }; } });
  await fs.writeFile(path.join(dirRef, 'a.pdf'), PDF_BYTES);
  const res = await fetch(`${b}/api/papers/a/pdf`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  assert.equal(res.headers.get('content-length'), String(PDF_BYTES.length));
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), PDF_BYTES);
  const body = await (await fetch(`${b}/api/papers/a`)).json();
  assert.equal(body.links.pdf, true);
  assert.ok(d);
});

test('pdf route rejects non-pdf extension, missing record, directories, bad host', async (t) => {
  let dirRef;
  const { base: b } = await pdfServer(t, {
    papers: (d) => { dirRef = d; return {
      txt: { pdf: { path: path.join(d, 'x.txt'), md5: 'x' } },
      none: {},
      gone: { pdf: { path: path.join(d, 'gone.pdf'), md5: 'x' } },
      dirp: { pdf: { path: path.join(d, 'dir.pdf'), md5: 'x' } },
      upper: { pdf: { path: path.join(d, 'U.PDF'), md5: 'x' } },
    }; },
  });
  await fs.writeFile(path.join(dirRef, 'x.txt'), PDF_BYTES);
  await fs.mkdir(path.join(dirRef, 'dir.pdf'));
  await fs.writeFile(path.join(dirRef, 'U.PDF'), PDF_BYTES);
  for (const id of ['txt', 'none', 'gone', 'dirp']) {
    const res = await fetch(`${b}/api/papers/${id}/pdf`);
    assert.equal(res.status, 404, id);
    assert.match((await res.json()).error, /PDF 파일을 찾을 수 없습니다/);
  }
  assert.equal((await fetch(`${b}/api/papers/upper/pdf`)).status, 200);
  assert.equal((await fetch(`${b}/api/papers/none`).then((r) => r.json())).links.pdf, false);
  const bad = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: new URL(b).port, path: '/api/papers/upper/pdf', headers: { host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); });
  });
  assert.equal(bad, 403);
});

test('pdf route falls back to injected resolveItem via itemKey; Zotero errors give 404', async (t) => {
  let dirRef;
  const calls2 = [];
  const resolveItem = async (key) => {
    calls2.push(key);
    if (key === 'DOWN0001') throw new Error('Zotero가 실행 중이 아닙니다');
    return { pdfPath: path.join(dirRef, 'z.pdf') };
  };
  const { base: b } = await pdfServer(t, {
    deps: { resolveItem },
    papers: (d) => { dirRef = d; return {
      viaz: { zotero: { itemKey: 'ITEM0001', attachmentKey: 'A' } },
      stale: { zotero: { itemKey: 'ITEM0001' }, pdf: { path: path.join(d, 'moved.pdf'), md5: 'x' } },
      down: { zotero: { itemKey: 'DOWN0001' } },
    }; },
  });
  await fs.writeFile(path.join(dirRef, 'z.pdf'), PDF_BYTES);
  for (const id of ['viaz', 'stale']) {
    const res = await fetch(`${b}/api/papers/${id}/pdf`);
    assert.equal(res.status, 200, id);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PDF_BYTES);
  }
  assert.equal((await fetch(`${b}/api/papers/viaz`).then((r) => r.json())).links.pdf, true);
  assert.equal(calls2.length, 2);
  assert.equal((await fetch(`${b}/api/papers/down/pdf`)).status, 404);
});

test('example papers report links.pdf false and never serve a PDF', async (t) => {
  const { base: b } = await pdfServer(t, { papers: () => ({}) });
  assert.equal((await fetch(`${b}/api/papers/exp`).then((r) => r.json())).links.pdf, false);
  assert.equal((await fetch(`${b}/api/papers/exp/pdf`)).status, 404);
});

test('serves vendored pdf.js assets with correct MIME types', async () => {
  const mjs = await fetch(`${base}/vendor/pdfjs/pdf.min.mjs`);
  assert.equal(mjs.status, 200);
  assert.equal(mjs.headers.get('content-type'), 'text/javascript; charset=utf-8');
  const worker = await fetch(`${base}/vendor/pdfjs/pdf.worker.min.mjs`);
  assert.equal(worker.status, 200);
  assert.equal(worker.headers.get('content-type'), 'text/javascript; charset=utf-8');
  const css = await fetch(`${base}/vendor/pdfjs/pdf_viewer.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /^text\/css/);
  const cmap = await fetch(`${base}/vendor/pdfjs/cmaps/Adobe-Korea1-UCS2.bcmap`);
  assert.equal(cmap.status, 200);
  assert.equal(cmap.headers.get('content-type'), 'application/octet-stream');
  const pfb = await fetch(`${base}/vendor/pdfjs/standard_fonts/FoxitSerif.pfb`);
  assert.equal(pfb.status, 200);
  assert.equal(pfb.headers.get('content-type'), 'application/octet-stream');
  const ver = await fetch(`${base}/vendor/pdfjs/VERSION`);
  assert.equal(ver.status, 200);
  assert.equal((await ver.text()).trim(), '6.5.438');
  assert.equal((await fetch(`${base}/vendor/pdfjs/nope.bin`)).status, 404);
});


// ---- POST /api/library/zotero ("Zotero에서 추가") ----
const zsource = { extractorVersion: 1, pymupdfVersion: '1', pages: [{ page: 1 }], blocks: [], sentences: { 'p1-s1': { text: 'a', page: 1 } }, figures: [] };
const zitem = { id: 'kim2025z', itemKey: 'H9RA4VSE', attachmentKey: 'IG8JQQUI', pdfPath: '/x/paper.pdf', meta: { title: 'Z Paper', journal: 'J', date: '2025' } };

async function zoteroAddServer(t, deps = {}) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pr-zadd-')));
  const out = path.join(tmp, 'out');
  await fs.mkdir(out, { recursive: true });
  const python = path.join(tmp, 'python');
  await fs.writeFile(python, '');
  const s = createServer({ outputDir: out, dataDir: path.join(tmp, 'data'), reader: { port: 0 }, zotero: { baseUrl: 'http://127.0.0.1:1' } },
    { examplesDir: path.join(tmp, 'none'), pythonPath: python, ...deps });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(async () => { s.close(); await fs.rm(tmp, { recursive: true, force: true }); });
  const b = `http://127.0.0.1:${s.address().port}`;
  const add = (body, headers = { 'content-type': 'application/json' }) => fetch(`${b}/api/library/zotero`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { b, out, tmp, add };
}

test('zotero add: 415 for non-JSON, 400 for a missing key, 405 for GET', async (t) => {
  let resolved = 0;
  const ctx = await zoteroAddServer(t, { resolveItem: async () => { resolved += 1; return zitem; } });
  assert.equal((await ctx.add({ key: 'kim2025z' }, { 'content-type': 'text/plain' })).status, 415);
  for (const body of [{}, { key: '' }, { key: '   ' }, { key: 3 }, { key: 'x'.repeat(501) }]) {
    const r = await ctx.add(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match((await r.json()).error, /citekey/);
  }
  assert.equal((await fetch(`${ctx.b}/api/library/zotero`)).status, 405);
  assert.equal(resolved, 0);
});

test('zotero add: resolves the item, extracts it with Python, then lists it as a Zotero-linked paper', async (t) => {
  const keys = [];
  const runs = [];
  const ctx = await zoteroAddServer(t, {
    resolveItem: async (key) => { keys.push(key); return zitem; },
    runPython: async (_py, args) => { runs.push(args); await fs.writeFile(args[2], JSON.stringify(zsource)); return { code: 0, stderr: '' }; },
  });
  const r = await ctx.add({ key: ' zotero://select/library/items/H9RA4VSE ' });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { id: 'kim2025z', existing: false });
  assert.deepEqual(keys, ['zotero://select/library/items/H9RA4VSE']);
  assert.equal(runs.length, 1);
  assert.equal(runs[0][1], '/x/paper.pdf');
  const saved = JSON.parse(await fs.readFile(path.join(ctx.out, 'kim2025z', 'source.json'), 'utf8'));
  assert.deepEqual(saved.zotero, { itemKey: 'H9RA4VSE', attachmentKey: 'IG8JQQUI' });
  assert.equal(saved.meta.title, 'Z Paper');
  const listed = (await (await fetch(`${ctx.b}/api/papers`)).json()).papers.find((p) => p.id === 'kim2025z');
  assert.equal(listed.state, 'extracted');
  assert.equal(listed.linked, true);
});

test('zotero add: an item already in the app is not extracted again (existing: true)', async (t) => {
  let runs = 0;
  const ctx = await zoteroAddServer(t, {
    resolveItem: async () => zitem,
    runPython: async () => { runs += 1; return { code: 1, stderr: 'must not run' }; },
  });
  await fs.mkdir(path.join(ctx.out, 'kim2025z'));
  const existing = JSON.stringify({ id: 'kim2025z', meta: { title: 'old' }, pages: [], sentences: {} });
  await fs.writeFile(path.join(ctx.out, 'kim2025z', 'source.json'), existing);
  const r = await ctx.add({ key: 'kim2025z' });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { id: 'kim2025z', existing: true });
  assert.equal(runs, 0);
  assert.equal(await fs.readFile(path.join(ctx.out, 'kim2025z', 'source.json'), 'utf8'), existing);
});

test('zotero add: Zotero errors come back as Korean messages with a status; nothing is written', async (t) => {
  const { NOT_RUNNING_MESSAGE, NO_PDF_MESSAGE_READ } = await import('../src/zotero/local.mjs');
  let fail = "Zotero에서 'nope' 항목을 찾지 못했습니다.";
  const ctx = await zoteroAddServer(t, { resolveItem: async () => { throw new Error(fail); } });
  const nf = await ctx.add({ key: 'nope' });
  assert.equal(nf.status, 404);
  assert.equal((await nf.json()).error, "Zotero에서 'nope' 항목을 찾지 못했습니다.");
  fail = NOT_RUNNING_MESSAGE;
  const off = await ctx.add({ key: 'nope' });
  assert.equal(off.status, 503);
  assert.equal((await off.json()).error, NOT_RUNNING_MESSAGE);
  fail = NO_PDF_MESSAGE_READ;
  assert.equal((await ctx.add({ key: 'nope' })).status, 422);
  assert.deepEqual(await fs.readdir(ctx.out), []);
});

test('zotero add: missing Python venv → 500 with the install hint (first line only)', async (t) => {
  const ctx = await zoteroAddServer(t, { resolveItem: async () => zitem, pythonPath: '/nonexistent/python' });
  const r = await ctx.add({ key: 'kim2025z' });
  assert.equal(r.status, 500);
  assert.match((await r.json()).error, /Python 추출기 환경\(\.venv\)이 없습니다/);
});

test('zotero add: one extraction at a time (409 while busy), free again afterwards', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const calls = [];
  const extractZoteroItem = async ({ key, skipExisting }) => {
    calls.push({ key, skipExisting });
    if (calls.length === 1) await gate;
    return { id: key, existing: false };
  };
  const ctx = await zoteroAddServer(t, { extractZoteroItem });
  const first = ctx.add({ key: 'a1' });
  for (let i = 0; i < 200 && !calls.length; i += 1) await new Promise((r) => setTimeout(r, 5));
  const busy = await ctx.add({ key: 'b2' });
  assert.equal(busy.status, 409);
  assert.equal((await busy.json()).error, '다른 논문을 추출하고 있습니다. 끝난 뒤 다시 시도하세요.');
  release();
  assert.deepEqual(await (await first).json(), { id: 'a1', existing: false });
  assert.equal((await ctx.add({ key: 'b2' })).status, 200);
  assert.deepEqual(calls, [{ key: 'a1', skipExisting: true }, { key: 'b2', skipExisting: true }]);
});

test('removed folder routes are gone (404)', async (t) => {
  const ctx = await zoteroAddServer(t);
  const send = (method, p, body) => fetch(ctx.b + p, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await send('PUT', '/api/library/folders', { folders: [] })).status, 404);
  assert.equal((await fetch(`${ctx.b}/api/library/folders`)).status, 404);
  assert.equal((await send('POST', '/api/library/extract', { id: 'x' })).status, 404);
  assert.equal((await fetch(`${ctx.b}/api/obsidian/notes`)).status, 404);
});

test('agents API: list with selection, default first available, PUT validation and 415', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-agents-'));
  const dataDir = path.join(tmp, 'data');
  const detectAgents = async () => [
    { id: 'claude', name: 'Claude Code', available: true, version: '2.1.0' },
    { id: 'codex', name: 'Codex', available: false, message: '설치되어 있지 않습니다' },
  ];
  const home = path.join(tmp, 'home');
  await fs.mkdir(path.join(home, '.claude'), { recursive: true });
  await fs.writeFile(path.join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus', env: { SECRET: 'x' } }));
  const s = createServer({ outputDir: tmp, dataDir, reader: { port: 0 }, zotero: { baseUrl: 'http://127.0.0.1:1' } }, { detectAgents, home, env: {} });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(async () => { s.close(); await fs.rm(tmp, { recursive: true, force: true }); });
  const b = `http://127.0.0.1:${s.address().port}`;
  const pj = (body, headers = { 'content-type': 'application/json' }) => fetch(`${b}/api/agents/selected`, { method: 'PUT', headers, body: JSON.stringify(body) });
  const g = await (await fetch(`${b}/api/agents`)).json();
  assert.equal(g.agents.length, 2);
  assert.equal(g.selected, 'claude');
  assert.equal(g.agents[0].configuredModel, 'opus');
  assert.equal(g.agents[0].lastModel, null);
  assert.equal(g.agents[1].configuredModel, '기본값 (계정 플랜에 따라 정해짐)');
  assert.doesNotMatch(JSON.stringify(g), /SECRET/);
  assert.equal((await pj({ agent: 'claude' }, { 'content-type': 'text/plain' })).status, 415);
  const bad = await pj({ agent: 'codex' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, '이 AI 도구는 지금 쓸 수 없습니다.');
  assert.equal((await pj({ agent: 'gpt' })).status, 400);
  assert.equal((await pj({ agent: 'claude' })).status, 200);
  assert.equal((await (await fetch(`${b}/api/agents`)).json()).selected, 'claude');
  assert.equal((await fetch(`${b}/api/agents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 405);
  // Obsidian settings PUT keeps the agent
  const f = await fetch(`${b}/api/obsidian/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ vault: tmp }) });
  assert.equal(f.status, 200);
  assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8')).agent, 'claude');
  // a saved selection that became unavailable falls back to the first available tool (an old `folders` key is ignored)
  await fs.writeFile(path.join(dataDir, 'settings.json'), JSON.stringify({ folders: ['/gone'], agent: 'codex' }));
  assert.equal((await (await fetch(`${b}/api/agents`)).json()).selected, 'claude');
});

// ---- digest job API ----
async function digestServer(t, { runs = [], agents, home: homeDir } = {}) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pr-dj-')));
  const root = path.join(tmp, 'pdfs');
  const dataDir = path.join(tmp, 'data');
  const out = path.join(tmp, 'out');
  const examples = path.join(tmp, 'examples');
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(path.join(out, 'd1'), { recursive: true });
  await fs.mkdir(path.join(examples, 'ex1'), { recursive: true });
  await fs.writeFile(path.join(root, 'a.pdf'), Buffer.from('%PDF-1.1\n%%EOF\n'));
  const src = { id: 'd1', meta: { title: 'D' }, pages: [{ page: 1 }], sentences: { 'p1-s1': { text: 'a', page: 1 } }, pdf: { path: path.join(root, 'a.pdf') } };
  await fs.writeFile(path.join(out, 'd1', 'source.json'), JSON.stringify(src));
  await fs.writeFile(path.join(examples, 'ex1', 'source.json'), JSON.stringify({ ...src, id: 'ex1' }));
  const calls = [];
  const runAgent = ({ id, workdir, prompt, configDir }) => {
    let cancel;
    const cancelled = new Promise((r) => { cancel = () => r({ code: null, signal: 'SIGTERM', timedOut: false }); });
    calls.push({ id, workdir, prompt, configDir });
    const fn = runs[calls.length - 1] ?? (() => new Promise(() => {}));
    return { done: Promise.race([Promise.resolve().then(() => fn(workdir)), cancelled]), cancel: () => cancel() };
  };
  const detectAgents = async () => agents ?? [{ id: 'codex', name: 'Codex', available: true }, { id: 'claude', name: 'Claude Code', available: false }];
  const s = createServer({ outputDir: out, dataDir, reader: { port: 0 }, zotero: { baseUrl: 'http://127.0.0.1:1' } },
    { examplesDir: examples, detectAgents, runAgent, home: homeDir ?? path.join(tmp, 'home'), env: {} });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(async () => { s.close(); await s.digestJobs?.shutdown(); await fs.rm(tmp, { recursive: true, force: true }); });
  const b = `http://127.0.0.1:${s.address().port}`;
  const jpost = (p, body = {}, headers = { 'content-type': 'application/json' }) => fetch(b + p, { method: 'POST', headers, body: JSON.stringify(body) });
  const job = async (id) => (await fetch(`${b}/api/papers/${id}/digest-job`)).json();
  const settle = async (id) => {
    for (let i = 0; i < 400; i += 1) {
      const j = await job(id);
      if (['done', 'failed', 'cancelled'].includes(j.state)) return j;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('job did not settle');
  };
  return { s, b, out, root, jpost, job, settle, calls, dataDir };
}
const goodDigest = (id) => fullDigest({ paperId: id, evidence: 'p1-s1', cards: 12 });

test('digest API: 415 guard, 202 start with selected tool, GET job, done replaces digest', async (t) => {
  const ctx = await digestServer(t, { runs: [async (w) => { await fs.writeFile(path.join(w, 'digest.json'), JSON.stringify(goodDigest('d1'))); return { code: 0 }; }] });
  assert.equal((await fetch(`${ctx.b}/api/papers/d1/digest-job`)).status, 404);
  assert.equal((await ctx.jpost('/api/papers/d1/digest', {}, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await ctx.jpost('/api/papers/d1/digest-job/cancel', {}, { 'content-type': 'text/plain' })).status, 415);
  assert.equal(ctx.calls.length, 0);
  const res = await ctx.jpost('/api/papers/d1/digest');
  assert.equal(res.status, 202);
  const j = await res.json();
  assert.equal(j.paperId, 'd1');
  assert.equal(j.agent, 'codex');
  assert.equal(j.maxAttempts, 3);
  const done = await ctx.settle('d1');
  assert.equal(done.state, 'done');
  assert.equal(ctx.calls[0].id, 'codex');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(ctx.out, 'd1', 'digest.json'), 'utf8')), goodDigest('d1'));
  assert.equal((await (await fetch(`${ctx.b}/api/papers/d1`)).json()).digest.takeaway.text, 't');
});

test('delete paper API: 409 while its job runs, 400 example, 404 unknown; removes only outputDir/<id>', async (t) => {
  const ctx = await digestServer(t);
  const del = (id) => fetch(`${ctx.b}/api/papers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  await fs.writeFile(path.join(ctx.out, 'd1', 'notes.json'), JSON.stringify({ highlights: [] }));
  const ex = await del('ex1');
  assert.equal(ex.status, 400);
  assert.equal((await ex.json()).error, '예제 논문은 삭제할 수 없습니다.');
  assert.equal((await del('nope')).status, 404);
  assert.equal((await del('a b')).status, 400);
  // a running digest job blocks the delete until it is cancelled
  assert.equal((await ctx.jpost('/api/papers/d1/digest')).status, 202);
  const busy = await del('d1');
  assert.equal(busy.status, 409);
  assert.match((await busy.json()).error, /끝나거나 취소한 뒤 삭제하세요/);
  await ctx.jpost('/api/papers/d1/digest-job/cancel');
  assert.equal((await ctx.settle('d1')).state, 'cancelled');
  const ok = await del('d1');
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { deleted: 'd1' });
  await assert.rejects(fs.access(path.join(ctx.out, 'd1')));
  const list = (await (await fetch(`${ctx.b}/api/papers`)).json()).papers;
  assert.ok(!list.some((p) => p.id === 'd1'));
  assert.ok(list.some((p) => p.id === 'ex1')); // the example stays
  assert.ok(await fs.readFile(path.join(ctx.root, 'a.pdf'))); // PDFs are never touched
  assert.equal((await del('d1')).status, 404);
});

test('digest API: 409 while running, cancel 200, 404 unknown, 400 example, 400 bad id', async (t) => {
  const ctx = await digestServer(t);
  assert.equal((await ctx.jpost('/api/papers/d1/digest')).status, 202);
  const busy = await ctx.jpost('/api/papers/d1/digest');
  assert.equal(busy.status, 409);
  assert.equal((await busy.json()).error, '다른 논문의 요약을 만들고 있습니다.');
  for (let i = 0; i < 200 && !ctx.calls.length; i += 1) await new Promise((r) => setTimeout(r, 5));
  const c = await ctx.jpost('/api/papers/d1/digest-job/cancel');
  assert.equal(c.status, 200);
  assert.equal((await ctx.settle('d1')).state, 'cancelled');
  assert.equal((await ctx.jpost('/api/papers/d1/digest-job/cancel')).status, 404);
  const miss = await ctx.jpost('/api/papers/ghost/digest');
  assert.equal(miss.status, 404);
  const ex = await ctx.jpost('/api/papers/ex1/digest');
  assert.equal(ex.status, 400);
  assert.equal((await ex.json()).error, '예제 논문은 요약을 다시 만들 수 없습니다.');
  assert.equal((await ctx.jpost('/api/papers/..%2Fx/digest')).status, 400);
  assert.equal((await fetch(`${ctx.b}/api/papers/d1/digest`)).status, 404);
});

test('digest API: no available tool → 400 with install hint', async (t) => {
  const ctx = await digestServer(t, { agents: [{ id: 'claude', name: 'Claude Code', available: false }, { id: 'codex', name: 'Codex', available: false }] });
  const r = await ctx.jpost('/api/papers/d1/digest');
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, '쓸 수 있는 AI 도구가 없습니다. Claude Code 또는 Codex 중 하나를 설치하고 로그인하세요.');
});

test('agents API: the model a digest run reported shows as lastModel', async (t) => {
  const ctx = await digestServer(t, { runs: [async (w) => { await fs.writeFile(path.join(w, 'digest.json'), JSON.stringify(goodDigest('d1'))); return { code: 0, model: 'gpt-5-codex' }; }] });
  assert.equal((await ctx.jpost('/api/papers/d1/digest')).status, 202);
  assert.equal((await ctx.settle('d1')).state, 'done');
  const g = await (await fetch(`${ctx.b}/api/agents`)).json();
  const codex = g.agents.find((a) => a.id === 'codex');
  assert.equal(codex.lastModel.model, 'gpt-5-codex');
  assert.ok(!Number.isNaN(Date.parse(codex.lastModel.at)));
  assert.equal(g.agents.find((a) => a.id === 'claude').lastModel, null);
  assert.equal(JSON.parse(await fs.readFile(path.join(ctx.dataDir, 'settings.json'), 'utf8')).lastModels.codex.model, 'gpt-5-codex');
});

test('agents API: Claude accounts (aliases) with email and model, chosen account drives the run env; no paths sent', async (t) => {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pr-home-')));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const yvin = path.join(home, '.claude', 'yvin');
  await fs.mkdir(yvin, { recursive: true });
  await fs.writeFile(path.join(home, '.zshrc'), "alias claude-yvin='CLAUDE_CONFIG_DIR=~/.claude/yvin claude'\n");
  await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'me@x.com' } }));
  await fs.writeFile(path.join(yvin, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'yvin@x.com' } }));
  await fs.writeFile(path.join(yvin, 'settings.json'), JSON.stringify({ model: 'sonnet' }));
  const ctx = await digestServer(t, {
    home,
    agents: [{ id: 'claude', name: 'Claude Code', available: true }, { id: 'codex', name: 'Codex', available: false }],
    runs: [async (w) => { await fs.writeFile(path.join(w, 'digest.json'), JSON.stringify(goodDigest('d1'))); return { code: 0, model: 'claude-sonnet-4-5' }; }],
  });
  const pj = (body) => fetch(`${ctx.b}/api/agents/selected`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let g = await (await fetch(`${ctx.b}/api/agents`)).json();
  const claude = () => g.agents.find((a) => a.id === 'claude');
  assert.equal(claude().selectedProfile, 'claude');
  assert.deepEqual(claude().profiles.map((p) => [p.label, p.email]), [['claude', 'me@x.com'], ['claude-yvin', 'yvin@x.com']]);
  assert.ok(!JSON.stringify(g).includes(home), 'no local paths in the response');
  assert.equal((await pj({ agent: 'claude', profile: 'nope' })).status, 400);
  assert.equal((await pj({ agent: 'codex', profile: 'claude' })).status, 400);
  const r = await pj({ agent: 'claude', profile: 'claude-yvin' });
  assert.equal(r.status, 200);
  g = await r.json();
  assert.equal(claude().selectedProfile, 'claude-yvin');
  assert.equal(claude().configuredModel, 'sonnet');
  assert.equal((await ctx.jpost('/api/papers/d1/digest')).status, 202);
  assert.equal((await ctx.settle('d1')).state, 'done');
  assert.equal(ctx.calls[0].configDir, yvin);
  g = await (await fetch(`${ctx.b}/api/agents`)).json();
  assert.equal(claude().lastModel.model, 'claude-sonnet-4-5');
  assert.equal(claude().profiles.find((p) => p.label === 'claude').lastModel, null);
  // switching back to the default account: the run gets no config dir (CLAUDE_CONFIG_DIR removed)
  assert.equal((await pj({ agent: 'claude', profile: 'claude' })).status, 200);
});

test('obsidian API: notes sent before titles were used (@citekey.md) move to the title name, keeping my writing', async (t) => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pr-obs-mv-')));
  const dataDir = path.join(tmp, 'data');
  const out = path.join(tmp, 'out');
  const vault = path.join(tmp, 'vault');
  await fs.mkdir(path.join(out, 'z1'), { recursive: true });
  await fs.mkdir(path.join(vault, 'Papers'), { recursive: true });
  await fs.mkdir(path.join(vault, 'Summaries'), { recursive: true });
  await fs.writeFile(path.join(out, 'z1', 'source.json'), JSON.stringify({ ...source, id: 'z1', meta: { ...source.meta, title: 'Agents: A Study' } }));
  await fs.writeFile(path.join(out, 'z1', 'digest.json'), JSON.stringify(fullDigest({ paperId: 'z1' })));
  const old = (body) => `---\ncitekey: "z1"\nsummary: "[[@z1 요약]]"\nstatus: reading\n---\n%% begin paper-reader %%\nOLD\n%% end paper-reader %%\n${body}`;
  await fs.writeFile(path.join(vault, 'Papers', '@z1.md'), old('\n## 내 생각\n\n내 글\n'));
  await fs.writeFile(path.join(vault, 'Summaries', '@z1 요약.md'), old(''));
  const s = createServer({ outputDir: out, dataDir, reader: { port: 0 }, zotero: { baseUrl: 'http://127.0.0.1:1' } }, { examplesDir: path.join(tmp, 'none') });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(async () => { s.close(); await fs.rm(tmp, { recursive: true, force: true }); });
  const b = `http://127.0.0.1:${s.address().port}`;
  const send = (method, p, body) => fetch(b + p, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await send('PUT', '/api/obsidian/settings', { vault })).status, 200);
  const r = await send('POST', '/api/papers/z1/obsidian', {});
  assert.deepEqual(await r.json(), {
    paperNote: 'Papers/Agents - A Study.md', summaryNote: 'Summaries/Agents - A Study 요약.md',
    renamed: [{ from: 'Papers/@z1.md', to: 'Papers/Agents - A Study.md' }, { from: 'Summaries/@z1 요약.md', to: 'Summaries/Agents - A Study 요약.md' }],
  });
  assert.deepEqual(await fs.readdir(path.join(vault, 'Papers')), ['Agents - A Study.md']);
  assert.deepEqual(await fs.readdir(path.join(vault, 'Summaries')), ['Agents - A Study 요약.md']);
  const paper = await fs.readFile(path.join(vault, 'Papers', 'Agents - A Study.md'), 'utf8');
  assert.ok(paper.includes('summary: "[[Agents - A Study 요약]]"') && paper.includes('status: reading') && paper.endsWith('## 내 생각\n\n내 글\n'), paper);
  assert.ok(!paper.includes('OLD'));
  const summary = await fs.readFile(path.join(vault, 'Summaries', 'Agents - A Study 요약.md'), 'utf8');
  assert.ok(summary.includes('paper: "[[Agents - A Study]]"') && summary.includes('논문 노트: [[Agents - A Study]]'), summary);
  // the next send just updates the title-named notes
  assert.deepEqual(await (await send('POST', '/api/papers/z1/obsidian', {})).json(), { paperNote: 'Papers/Agents - A Study.md', summaryNote: 'Summaries/Agents - A Study 요약.md' });
});

// ---- Obsidian companion notes API ----
test('obsidian API: settings validation, note list, export to the vault (never outside)', async (t) => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pr-obs-')));
  const dataDir = path.join(tmp, 'data');
  const out = path.join(tmp, 'out');
  const ex = path.join(tmp, 'examples');
  const vault = path.join(tmp, 'vault');
  await fs.mkdir(path.join(vault, 'Notes'), { recursive: true });
  await fs.mkdir(path.join(out, 'z1'), { recursive: true });
  await fs.mkdir(path.join(out, 'f1'), { recursive: true });
  await fs.mkdir(path.join(ex, 'e1'), { recursive: true });
  await fs.writeFile(path.join(out, 'z1', 'source.json'), JSON.stringify({ ...source, id: 'z1' }));
  await fs.writeFile(path.join(out, 'z1', 'digest.json'), JSON.stringify(fullDigest({ paperId: 'z1' })));
  // cardMemos / connections.json: left by removed features, ignored by the export
  await fs.writeFile(path.join(out, 'z1', 'notes.json'), JSON.stringify({ highlights: [{ id: 'h1', sentenceIds: ['p1-s2'], color: '#ff6666', comment: '중요' }], cardMemos: { c1: '메모' } }));
  await fs.writeFile(path.join(out, 'z1', 'connections.json'), JSON.stringify({ version: 1, items: [{ id: 'k1', target: '축 A', text: '연결.', evidence: ['p1-s1'] }] }));
  await fs.writeFile(path.join(out, 'f1', 'source.json'), JSON.stringify({ ...source, id: 'f1', zotero: undefined }));
  await fs.writeFile(path.join(ex, 'e1', 'source.json'), JSON.stringify({ ...source, id: 'e1', zotero: undefined }));
  await fs.writeFile(path.join(ex, 'e1', 'digest.json'), JSON.stringify(fullDigest({ paperId: 'e1' })));
  const s = createServer({ outputDir: out, dataDir, reader: { port: 0 }, zotero: { baseUrl: 'http://127.0.0.1:1' } }, { examplesDir: ex });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(async () => { s.close(); await fs.rm(tmp, { recursive: true, force: true }); });
  const b = `http://127.0.0.1:${s.address().port}`;
  const send = (method, p, body, headers = { 'content-type': 'application/json' }) => fetch(b + p, { method, headers, body: JSON.stringify(body) });

  // nothing set yet
  assert.deepEqual(await (await fetch(`${b}/api/obsidian/settings`)).json(), { vault: '', folder: 'Papers', summaryFolder: 'Summaries', vaultOk: false });
  const unset = await send('POST', '/api/papers/z1/obsidian', {});
  assert.equal(unset.status, 400);
  assert.equal((await unset.json()).error, 'Obsidian 설정에서 vault 폴더를 먼저 지정하세요.');

  // PUT validation + 415 guard
  assert.equal((await send('PUT', '/api/obsidian/settings', { vault }, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await send('PUT', '/api/obsidian/settings', { vault, folder: '../x' })).status, 400);
  assert.equal((await send('PUT', '/api/obsidian/settings', { vault, summaryFolder: '../x' })).status, 400);
  // an old client still sending researchNote: ignored, not stored
  const ok = await send('PUT', '/api/obsidian/settings', { vault, researchNote: 'Notes/없음.md' });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { vault, folder: 'Papers', summaryFolder: 'Summaries', vaultOk: true });
  assert.ok(!('researchNote' in JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8')).obsidian));

  // export: Zotero paper
  assert.equal((await send('POST', '/api/papers/z1/obsidian', {}, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await fetch(`${b}/api/papers/z1/obsidian`)).status, 404);
  const r = await send('POST', '/api/papers/z1/obsidian', {});
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { paperNote: 'Papers/T1.md', summaryNote: 'Summaries/T1 요약.md' });
  const pfile = path.join(vault, 'Papers/T1.md');
  const file = path.join(vault, 'Summaries/T1 요약.md');
  const ptext = await fs.readFile(pfile, 'utf8');
  assert.ok(ptext.includes('summary: "[[T1 요약]]"'));
  assert.ok(ptext.includes('> [!paper-red] 🔴 멈춰서 생각 · p.1\n> b\n>\n> **내 메모:** 중요'));
  assert.ok(!ptext.includes('메모\n') && !ptext.includes('카드에 단 메모'), ptext);
  assert.ok(!ptext.includes('AI 연결점') && !ptext.includes('## 카드 요약'));
  assert.ok(ptext.endsWith('## 내 생각\n\n'));
  const text = await fs.readFile(file, 'utf8');
  assert.ok(text.includes('paper: "[[T1]]"'));
  assert.ok(text.includes('키워드: [[AIOps]] · [[LLM agent]] · [[benchmark]]'));
  assert.ok(!text.includes('연결 메모') && !text.includes('AI 연결점'), text);
  assert.ok(!text.includes('내 메모') && !text.includes('## 내 생각'));
  // re-send (e.g. after regenerating the summary) keeps what I wrote in both notes
  await fs.writeFile(pfile, `${ptext.replace('tags: [paper]\n', 'tags: [paper]\nstatus: reading\n')}내 글\n`);
  await fs.writeFile(file, `${text}요약 밖 메모\n`);
  await fs.writeFile(path.join(out, 'z1', 'digest.json'), JSON.stringify({ ...fullDigest({ paperId: 'z1' }), keywords: ['GPU', 'Kubernetes', 'AIOps'] }));
  assert.equal((await send('POST', '/api/papers/z1/obsidian', {})).status, 200);
  assert.ok((await fs.readFile(pfile, 'utf8')).endsWith('## 내 생각\n\n내 글\n'));
  assert.ok((await fs.readFile(pfile, 'utf8')).includes('tags: [paper]\nstatus: reading\n---\n'));
  const resent = await fs.readFile(file, 'utf8');
  assert.ok(resent.includes('키워드: [[GPU]] · [[Kubernetes]] · [[AIOps]]') && resent.endsWith('요약 밖 메모\n'), resent);
  assert.ok(resent.includes('keywords: ["GPU", "Kubernetes", "AIOps"]\n'), resent);
  // broken markers in the summary note → 409 naming it, neither note touched
  const pBefore = await fs.readFile(pfile, 'utf8');
  await fs.writeFile(file, '---\ncitekey: "z1"\n---\nbroken');
  const broken = await send('POST', '/api/papers/z1/obsidian', {});
  assert.equal(broken.status, 409);
  assert.equal((await broken.json()).error, 'Summaries/T1 요약.md의 paper-reader 표시가 깨져 있어 두 노트 모두 쓰지 않았습니다. 표시를 고치거나 파일을 옮긴 뒤 다시 보내세요.');
  assert.equal(await fs.readFile(file, 'utf8'), '---\ncitekey: "z1"\n---\nbroken');
  assert.equal(await fs.readFile(pfile, 'utf8'), pBefore);
  // a note of that name that is not this paper's (no citekey: e.g. my own note) is never touched: "T1 (z1)" instead
  await fs.writeFile(file, '내가 쓴 노트');
  assert.deepEqual(await (await send('POST', '/api/papers/z1/obsidian', {})).json(), { paperNote: 'Papers/T1 (z1).md', summaryNote: 'Summaries/T1 (z1) 요약.md' });
  assert.equal(await fs.readFile(file, 'utf8'), '내가 쓴 노트');
  assert.equal(await fs.readFile(pfile, 'utf8'), pBefore);
  await fs.rm(path.join(vault, 'Papers/T1 (z1).md'));
  await fs.rm(path.join(vault, 'Summaries/T1 (z1) 요약.md'));

  // unreadable notes.json → 500, vault file untouched (a missing file is fine: see f1 below)
  await fs.writeFile(file, `${text}`);
  const notesFile = path.join(out, 'z1', 'notes.json');
  const goodNotes = await fs.readFile(notesFile, 'utf8');
  await fs.writeFile(notesFile, '{broken');
  const badNotes = await send('POST', '/api/papers/z1/obsidian', {});
  assert.equal(badNotes.status, 500);
  assert.equal((await badNotes.json()).error, '메모 파일을 읽지 못해 보내지 않았습니다.');
  assert.equal(await fs.readFile(file, 'utf8'), text);
  await fs.writeFile(notesFile, goodNotes);
  // an unreadable connections.json (removed feature) does not matter
  await fs.writeFile(path.join(out, 'z1', 'connections.json'), '{broken');
  assert.equal((await send('POST', '/api/papers/z1/obsidian', {})).status, 200);

  // paper without Zotero and without digest → paper note only; example paper.
  // Both have z1's title "T1", whose notes belong to z1 → their notes are named "T1 (<id>)".
  assert.deepEqual(await (await send('POST', '/api/papers/f1/obsidian', {})).json(), { paperNote: 'Papers/T1 (f1).md', summaryNote: null });
  const f1 = await fs.readFile(path.join(vault, 'Papers/T1 (f1).md'), 'utf8');
  assert.ok(!f1.includes('[[@') && f1.includes('\n> 요약 없음\n') && f1.includes('citekey: "f1"'), f1);
  await assert.rejects(fs.access(path.join(vault, 'Summaries/T1 (f1) 요약.md')));
  assert.ok((await fs.readFile(pfile, 'utf8')).includes('citekey: "z1"')); // z1's note untouched
  // a custom summary folder is used for the next export
  assert.equal((await send('PUT', '/api/obsidian/settings', { vault, folder: 'Papers', summaryFolder: 'AI/Sum' })).status, 200);
  assert.deepEqual(await (await send('POST', '/api/papers/e1/obsidian', {})).json(), { paperNote: 'Papers/T1 (e1).md', summaryNote: 'AI/Sum/T1 (e1) 요약.md' });
  assert.equal((await send('POST', '/api/papers/nope/obsidian', {})).status, 404);

  // vault gone → 400 without leaking the absolute path; other settings kept
  await fs.rename(vault, `${vault}-moved`);
  const gone = await send('POST', '/api/papers/z1/obsidian', {});
  assert.equal(gone.status, 400);
  assert.ok(!(await gone.text()).includes(tmp));
  assert.equal((await (await fetch(`${b}/api/obsidian/settings`)).json()).vaultOk, false);
  // an agent PUT keeps the obsidian settings
  assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8')).obsidian.vault, vault);
});

test('마이 스타일 API: template until saved, PUT saves, next digest attempt gets my-style.md', async (t) => {
  let seen = null;
  const ctx = await digestServer(t, { runs: [async (w) => {
    seen = await fs.readFile(path.join(w, 'my-style.md'), 'utf8').catch(() => null);
    await fs.writeFile(path.join(w, 'digest.json'), JSON.stringify(goodDigest('d1')));
    return { code: 0 };
  }] });
  const put = (body, headers = { 'content-type': 'application/json' }) => fetch(`${ctx.b}/api/my-style`, { method: 'PUT', headers, body: JSON.stringify(body) });
  const first = await (await fetch(`${ctx.b}/api/my-style`)).json();
  assert.equal(first.active, false);
  assert.equal(first.text, first.template);
  assert.equal((await put({ text: 'x' }, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await put({ text: 5 })).status, 400);
  assert.equal((await fetch(`${ctx.b}/api/my-style`, { method: 'DELETE' })).status, 405);
  const saved = await put({ text: '# 마이 스타일\n<!-- 메모 -->\n- 수식은 AI 해설에 단계별로 풀어 준다.' });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).active, true);
  assert.equal((await (await fetch(`${ctx.b}/api/my-style`)).json()).text, '# 마이 스타일\n<!-- 메모 -->\n- 수식은 AI 해설에 단계별로 풀어 준다.');
  assert.equal((await ctx.jpost('/api/papers/d1/digest')).status, 202);
  assert.equal((await ctx.settle('d1')).state, 'done');
  assert.equal(seen, '# 마이 스타일\n\n- 수식은 AI 해설에 단계별로 풀어 준다.\n');
});
