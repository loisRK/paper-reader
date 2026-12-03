// Codex paper briefings: JSON files an external Codex automation writes next to its email briefing
// (format: docs/codex-briefing.md). The app only reads them, from cfg.briefingDir.
// normalizeBriefing() turns whatever is in a file into the shape the search view and POST /api/register use:
// unknown fields are dropped, strings are trimmed, a DOI URL becomes a bare DOI, papers without a title are skipped.

const MAX_PAPERS = 50;
const MAX_TEXT = 2000;

const text = (v, max = MAX_TEXT) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const list = (v, max) => (Array.isArray(v) ? v.map((x) => text(x, 300)).filter(Boolean).slice(0, max) : []);

/** "https://doi.org/10.1/x", "doi:10.1/x" or "10.1/x" → "10.1/x"; anything else → ''. */
export function bareDoi(v) {
  const s = text(v, 300).replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '');
  return /^10\.\d{4,9}\/\S+$/.test(s) ? s : '';
}

const httpUrl = (v) => {
  const s = text(v, 1000);
  try { return ['http:', 'https:'].includes(new URL(s).protocol) ? s : null; } catch { return null; }
};

/** A file is a briefing when it says so (`kind: "codex-briefing"`). */
export const isBriefing = (raw) => raw?.kind === 'codex-briefing';

/**
 * → { kind, version, createdAt, query, note, questions[], papers[] } with papers
 * { n, title, authors[], journal, publicationDate, doi, issn[], oaPdfUrl, summaryKo, methodsResults, implications,
 *   topic, indexing, access }. Numbers (`n`) are kept when they are unique positive integers, else renumbered 1…N.
 */
export function normalizeBriefing(raw) {
  const src = Array.isArray(raw?.papers) ? raw.papers.filter((p) => p && typeof p === 'object') : [];
  const papers = src.map((p) => ({
    n: p.n,
    title: text(p.title, 500),
    authors: list(p.authors, 50),
    journal: text(p.journal, 300),
    publicationDate: text(p.publicationDate, 40),
    doi: bareDoi(p.doi),
    issn: list(p.issn, 4),
    oaPdfUrl: httpUrl(p.oaPdfUrl),
    summaryKo: text(p.summaryKo),
    methodsResults: text(p.methodsResults),
    implications: text(p.implications),
    topic: text(p.topic, 100),
    indexing: text(p.indexing, 200),
    access: text(p.access, 100),
  })).filter((p) => p.title).slice(0, MAX_PAPERS);
  const ns = papers.map((p) => p.n);
  const keep = ns.every((n) => Number.isInteger(n) && n > 0) && new Set(ns).size === ns.length;
  if (!keep) papers.forEach((p, i) => { p.n = i + 1; });
  return {
    kind: 'codex-briefing',
    version: 1,
    createdAt: text(raw?.createdAt, 60),
    query: text(raw?.query, 300) || 'Codex 논문 브리핑',
    note: text(raw?.note),
    questions: list(raw?.questions, 10),
    papers,
  };
}
