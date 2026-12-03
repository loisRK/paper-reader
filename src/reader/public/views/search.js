import { el, clear } from './dom.js';

// Pure: the papers of a search-results file (<outputDir>/_search/<name>.json), numbered and safe to show.
// Files only need `papers: [{ n, title, journal?, publicationDate?, doi?, summaryKo? }]`; other fields are ignored.
export function resultItems(search) {
  const list = Array.isArray(search?.papers) ? search.papers : [];
  return list.filter((p) => p && typeof p === 'object' && Number.isInteger(p.n));
}

// Pure: the one-line meta under a result's title.
export const resultMeta = (p) => [p?.journal || '저널 정보 없음', p?.publicationDate].filter(Boolean).join(' · ');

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
    p.summaryKo ? el('p', { class: 'result-summary', text: p.summaryKo }) : null,
    el('p', { class: 'result-meta', text: resultMeta(p) }),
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
    el('h1', { class: 'page-title', tabindex: -1, text: s.query ? `검색: ${s.query}` : data.name }),
    s.createdAt ? el('p', { class: 'muted', text: `만든 시각 ${s.createdAt}` }) : null,
    items.length
      ? el('ol', { class: 'result-list' }, items.map((p) => paperCard(p, data.name, actions)))
      : el('p', { class: 'empty', text: '이 파일에 논문이 없습니다.' }),
  );
}
