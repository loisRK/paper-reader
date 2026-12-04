import { el, clear } from './dom.js';

// Pure: the papers of a search-results file (<outputDir>/_search/<name>.json), numbered and safe to show.
// Files only need `papers: [{ n, title, journal?, publicationDate?, doi?, summaryKo? }]`; Codex briefings (normalized
// by the server) add authors, topic, indexing, access, methodsResults, implications, plus top-level note and questions.
export function resultItems(search) {
  const list = Array.isArray(search?.papers) ? search.papers : [];
  return list.filter((p) => p && typeof p === 'object' && Number.isInteger(p.n));
}

// Pure: the one-line meta under a result's title (briefings add index status and access).
export const resultMeta = (p) => [p?.journal || '저널 정보 없음', p?.publicationDate, p?.indexing, p?.access].filter(Boolean).join(' · ');

// Pure: the labelled paragraphs of a briefing paper (only the ones it has).
export function resultDetails(p) {
  return [['방법·결과', p?.methodsResults], ['시사점', p?.implications]]
    .filter(([, v]) => typeof v === 'string' && v.trim())
    .map(([label, value]) => ({ label, value }));
}

// Pure: the toast after "paper-reader로 가져오기" (same request as the list's "Zotero에서 추가", keyed by DOI).
export const importMessage = (r) => (r?.existing
  ? `이미 paper-reader에 있는 논문입니다 (${r.id}).`
  : `가져왔습니다 (${r?.id ?? ''}). 첫 화면 논문 목록에서 요약을 만들 수 있습니다.`);

// Pure: why an import failed, with the likely next step when Zotero has no such item or PDF yet.
export function importErrorMessage(err) {
  const msg = String(err?.message ?? '가져오지 못했습니다.');
  if (err?.status === 404) return `${msg} 먼저 [Zotero에 등록]을 누른 뒤 다시 시도하세요.`;
  if (err?.status === 422) return `${msg} Zotero에서 항목을 우클릭해 [Find Full Text]로 PDF를 받은 뒤 다시 시도하세요.`;
  return msg;
}

// Pure: page title of a results file.
export const resultTitle = (s, name) => (s?.kind === 'codex-briefing' ? `논문 브리핑: ${s.query}` : s?.query ? `검색: ${s.query}` : name);

function paperCard(p, searchName, actions) {
  const btn = el('button', { type: 'button', class: 'btn', text: 'Zotero에 등록' });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    let ok = false;
    try {
      ok = (await actions.register(searchName, p.n)) === true;
    } finally {
      if (ok) btn.textContent = '등록됨';
      else btn.disabled = false;
    }
  });
  // One click from a briefing to the reader: extracts the Zotero item found by this DOI (POST /api/library/zotero).
  const imp = el('button', { type: 'button', class: 'btn btn-quiet', text: 'paper-reader로 가져오기' });
  imp.addEventListener('click', async () => {
    imp.disabled = true;
    imp.textContent = '가져오는 중…';
    try {
      const r = await actions.addFromZotero(p.doi);
      actions.toast(importMessage(r));
      imp.replaceWith(el('a', { class: 'btn btn-quiet', href: '#/', text: '논문 목록에서 보기 →' }));
    } catch (err) {
      actions.toast(importErrorMessage(err));
      imp.textContent = 'paper-reader로 가져오기';
      imp.disabled = false;
    }
  });
  return el('li', { class: 'result' },
    el('div', { class: 'result-head' },
      el('span', { class: 'result-num', text: String(p.n) }),
      el('h3', { class: 'result-title', text: p.title || '(제목 없음)' }),
    ),
    p.topic ? el('p', { class: 'result-meta', text: `주제: ${p.topic}` }) : null,
    p.summaryKo ? el('p', { class: 'result-summary', text: p.summaryKo }) : null,
    resultDetails(p).map((d) => el('p', { class: 'result-summary' }, el('strong', { text: `${d.label}: ` }), d.value)),
    el('p', { class: 'result-meta', text: [Array.isArray(p.authors) ? p.authors.slice(0, 3).join(', ') + (p.authors.length > 3 ? ' 외' : '') : '', resultMeta(p)].filter(Boolean).join(' · ') }),
    el('div', { class: 'result-actions' },
      p.doi ? el('a', { href: `https://doi.org/${p.doi}`, target: '_blank', rel: 'noopener noreferrer', text: `DOI ${p.doi}` }) : null,
      p.doi ? btn : null,
      p.doi && actions.addFromZotero ? imp : null,
    ),
    p.doi && actions.addFromZotero ? el('p', { class: 'result-hint muted', text: 'Zotero에 등록한 뒤 PDF가 없으면 Zotero에서 항목 우클릭 → [Find Full Text]로 받고, [paper-reader로 가져오기]를 누르세요.' }) : null,
  );
}

// data: { name, search } ; actions: { register(searchName, n) → Promise<boolean>, addFromZotero(key), toast(msg) }
export function render(container, data, actions) {
  clear(container);
  const s = data.search ?? {};
  const items = resultItems(s);
  container.append(
    el('p', { class: 'crumb' }, el('a', { href: '#/', text: '← 목록' })),
    el('h1', { class: 'page-title', tabindex: -1, text: resultTitle(s, data.name) }),
    s.createdAt ? el('p', { class: 'muted', text: `만든 시각 ${s.createdAt}` }) : null,
    s.note ? el('p', { class: 'muted', text: s.note }) : null,
    items.length
      ? el('ol', { class: 'result-list' }, items.map((p) => paperCard(p, data.name, actions)))
      : el('p', { class: 'empty', text: '이 파일에 논문이 없습니다.' }),
    Array.isArray(s.questions) && s.questions.length
      ? el('section', { class: 'result-questions' },
        el('h2', { text: '연구 질문·가설 후보 (AI 제안)' }),
        el('ul', {}, s.questions.map((q) => el('li', { text: q }))))
      : null,
  );
}
