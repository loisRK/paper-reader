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
    ),
  );
}

// data: { name, search } ; actions: { register(searchName, n) → Promise<boolean> }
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
