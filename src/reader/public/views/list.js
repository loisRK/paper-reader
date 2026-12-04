import { el, clear, setChildren, progressBar } from './dom.js';
import { jobView, lastLogLine, watchJob } from './digest.js';
import { obsidianSection } from './obsidian.js';

export function progressPercent(paper) {
  const total = paper?.cardsTotal ?? 0;
  return total > 0 ? Math.round(((paper.cardsRead ?? 0) / total) * 100) : 0;
}

// Pure: what a tile shows.
export function tileState(paper) {
  const zotero = paper?.linked === true;
  if (paper?.state === 'digest') return { tag: '요약 있음', tagClass: 'tag-ok', zotero };
  return { tag: '요약 대기', tagClass: 'tag-wait', zotero };
}

// Pure: everything a list row shows.
export function rowModel(p) {
  const s = tileState(p);
  const tags = [{ text: s.tag, class: s.tagClass }];
  if (s.zotero && !p.example) tags.push({ text: 'Zotero', class: 'tag-zotero', title: 'Zotero 항목과 연결됨' });
  if (p?.example) tags.push({ text: '예제', class: 'tag-example', title: '저장소에 포함된 공개 예제(CC BY) 논문' });
  const total = p?.cardsTotal ?? 0;
  return {
    title: p?.title || p?.id,
    href: `#/paper/${encodeURIComponent(p.id)}`,
    meta: [p.journal || '저널 정보 없음', p.date].filter(Boolean).join(' · '),
    count: total > 0 ? `${p.cardsRead ?? 0}/${total} 카드` : '카드 없음',
    tags,
    digest: p?.state === 'extracted' && !p?.example,
    deletable: !p?.example,
  };
}

export const DELETE_WARNING = '이 논문의 요약·추출본·하이라이트·메모·읽기 진행률이 앱에서 지워지며 되돌릴 수 없습니다. Zotero 항목, PDF, Obsidian 노트는 그대로 남습니다.';

// One table row (+ a hidden note row for failures). ctx: { onDigest, onCancel, onDismiss, onDelete }.
// Columns: 제목·진행·상태·작업. Returns { nodes, update(job) } — update() keeps the cancel button (and its focus) while a job runs.
function paperRow(p, ctx) {
  const m = rowModel(p);
  const tr = el('tr', { class: 'paper-row', dataset: { id: p.id } });
  const logLine = el('span', { class: 'row-log', hidden: true });
  const titleCell = el('td', { class: 'cell-title', 'data-label': '제목' },
    el('a', { class: 'row-title', href: m.href, title: m.title, text: m.title }),
    m.meta ? el('span', { class: 'row-meta', title: m.meta, text: m.meta }) : null,
    logLine,
  );
  const progressCell = el('td', { class: 'cell-progress', 'data-label': '진행' },
    el('div', { class: 'row-progress' },
      progressBar(p.cardsRead ?? 0, p.cardsTotal ?? 0, '읽은 카드 비율'),
      el('span', { class: 'row-count', text: m.count }),
    ));
  const tagCell = el('td', { class: 'cell-tags', 'data-label': '상태' },
    el('div', { class: 'row-tags' }, m.tags.map((t) => el('span', { class: `tag ${t.class}`, title: t.title, text: t.text }))));
  const actionsBox = el('div', { class: 'row-actions' });
  const actionCell = el('td', { class: 'cell-actions', 'data-label': '작업' }, actionsBox);
  tr.append(titleCell, progressCell, tagCell, actionCell);
  const noteCell = el('td', { colspan: 4 });
  const noteTr = el('tr', { class: 'row-note', hidden: true }, noteCell);

  let status = null; // live status span while busy
  const idle = () => {
    status = null;
    const btns = [];
    if (m.digest) {
      const b = el('button', { type: 'button', class: 'btn btn-small digest-btn', text: '요약 만들기' });
      b.addEventListener('click', () => ctx.onDigest(p, b));
      btns.push(b);
    }
    if (m.deletable && ctx.onDelete) {
      const b = el('button', { type: 'button', class: 'btn btn-quiet btn-small delete-btn', 'aria-label': `${m.title} 삭제`, text: '삭제' });
      b.addEventListener('click', confirmDelete);
      btns.push(b);
    }
    setChildren(actionsBox, btns);
    actionCell.classList.toggle('is-empty', btns.length === 0);
  };
  // Second step in the row itself (no browser dialog): what goes, then 삭제 / 취소.
  function confirmDelete() {
    const yes = el('button', { type: 'button', class: 'btn btn-small btn-danger confirm-delete-btn', text: '삭제' });
    const no = el('button', { type: 'button', class: 'btn btn-quiet btn-small', text: '취소' });
    no.addEventListener('click', () => { noteTr.hidden = true; idle(); actionsBox.querySelector('.delete-btn')?.focus(); });
    yes.addEventListener('click', async () => {
      yes.disabled = true;
      no.disabled = true;
      if (!(await ctx.onDelete(p))) { yes.disabled = false; no.disabled = false; }
    });
    setChildren(actionsBox, yes, no);
    setChildren(noteCell, el('span', { text: DELETE_WARNING }));
    noteTr.hidden = false;
    no.focus();
  }
  const update = (job) => {
    const v = jobView(job);
    if (v?.busy) {
      if (!status) {
        status = el('span', { class: 'row-status', role: 'status' });
        const cancel = el('button', { type: 'button', class: 'btn btn-quiet btn-small cancel-btn', text: '취소' });
        cancel.addEventListener('click', () => ctx.onCancel(p, cancel));
        setChildren(actionsBox, status, cancel);
        actionCell.classList.remove('is-empty');
      }
      status.textContent = v.text;
      status.title = v.text;
      const last = lastLogLine(job);
      logLine.textContent = last;
      logLine.title = last;
      logLine.hidden = !last;
      noteTr.hidden = true;
      tr.classList.add('is-busy');
      return;
    }
    tr.classList.remove('is-busy');
    logLine.hidden = true;
    idle();
    if (v?.tone === 'error') {
      const close = el('button', { type: 'button', class: 'link-btn', text: '닫기' });
      close.addEventListener('click', () => { noteTr.hidden = true; ctx.onDismiss(p); });
      setChildren(noteCell, el('span', { text: v.text }), ' ', close);
      noteTr.hidden = false;
    } else {
      noteTr.hidden = true;
    }
  };
  idle();
  return { nodes: [tr, noteTr], update };
}

// Pure: the server's `{ key }` for what was typed (a citekey, an item key or a zotero://select link), or null.
export function zoteroAddBody(value) {
  const key = String(value ?? '').trim();
  return key ? { key } : null;
}

// Pure: the toast after "Zotero에서 추가".
export function zoteroAddMessage(r) {
  return r?.existing ? `이미 추가된 논문입니다 (${r.id}).` : `추출했습니다 (${r?.id ?? ''}). 이제 요약을 만들 수 있습니다.`;
}

// "Zotero에서 추가": one Zotero item (citekey, item key or zotero://select link) → extracted paper.
function zoteroSection(actions) {
  const input = el('input', {
    type: 'text', class: 'folder-input', id: 'zotero-key', name: 'zotero-key',
    placeholder: 'citekey 또는 zotero://select/… 링크', autocomplete: 'off', spellcheck: 'false',
  });
  const addBtn = el('button', { type: 'submit', class: 'btn btn-small', text: '추가' });
  const status = el('p', { class: 'folder-note', role: 'status', hidden: true });
  const form = el('form', { class: 'folder-form' },
    el('label', { class: 'sr-only', for: 'zotero-key', text: 'Zotero 항목' }),
    input, addBtn,
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = zoteroAddBody(input.value);
    if (!body) { input.focus(); return; }
    addBtn.disabled = true;
    input.disabled = true;
    status.textContent = 'PDF를 추출하는 중… (1분쯤 걸릴 수 있습니다)';
    status.hidden = false;
    try {
      const r = await actions.addFromZotero(body.key);
      actions.toast(zoteroAddMessage(r));
      input.value = '';
      await actions.refreshList();
    } catch (err) {
      actions.toast(err.message);
    } finally {
      addBtn.disabled = false;
      input.disabled = false;
      status.hidden = true;
      if (input.isConnected) input.focus();
    }
  });
  return el('section', { class: 'side-section', 'aria-labelledby': 'h-zotero-add' },
    el('h2', { class: 'side-label', id: 'h-zotero-add', text: 'Zotero에서 추가' }),
    el('p', { class: 'side-empty', text: 'Zotero 항목의 citekey, 항목 key 또는 zotero://select 링크를 넣으면 PDF를 추출합니다. Zotero가 켜져 있어야 합니다.' }),
    form,
    status,
  );
}

const DEFAULT_MODEL_TEXT = '기본값 (계정 플랜에 따라 정해짐)';
const pad2 = (n) => String(n).padStart(2, '0');

/** Two short lines under the tool picker: configured model, and the model the last run reported (local time). */
export function modelLines(agent) {
  const lines = [`설정된 모델: ${agent?.configuredModel || DEFAULT_MODEL_TEXT}`];
  const last = agent?.lastModel;
  if (last?.model) {
    const d = new Date(last.at);
    const when = Number.isNaN(d.getTime()) ? '' : ` · ${d.getMonth() + 1}월 ${d.getDate()}일 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    lines.push(`최근 실행: ${last.model}${when}`);
  }
  return lines;
}

export const profileOptionText = (p) => `${p.label} · ${p.email}`;

// "AI 도구: [Claude Code ▾]" — loads asynchronously (detection runs the tools' --version).
function agentPicker(actions) {
  const box = el('div', { class: 'agent-picker' }, el('span', { class: 'folder-note', text: 'AI 도구 확인 중…' }));
  const section = el('section', { class: 'side-section', 'aria-labelledby': 'h-agent' },
    el('h2', { class: 'side-label', id: 'h-agent', text: 'AI 도구' }), box);
  if (!actions.agents) return section;
  const draw = (info) => {
    const agents = info?.agents ?? [];
    if (!agents.some((a) => a.available)) {
      setChildren(box, el('p', { class: 'folder-note', text: '쓸 수 있는 AI 도구가 없습니다. Claude Code 또는 Codex 중 하나를 설치하고 로그인하면 요약을 만들 수 있습니다.' }));
      return;
    }
    const select = el('select', { id: 'agent-select', class: 'agent-select', name: 'agent' },
      agents.map((a) => el('option', {
        value: a.id,
        disabled: !a.available,
        selected: a.id === info.selected,
        title: a.available ? (a.version ?? null) : (a.message ?? '사용할 수 없습니다'),
        text: a.available ? a.name : `${a.name} (사용 불가)`,
      })));
    // One change handler for both selects: `apply()` saves, redraws, and restores the old value on failure.
    const apply = async (target, prev, call, done) => {
      target.disabled = true;
      try {
        draw(await call());
        actions.toast(done);
      } catch (err) {
        actions.toast(err.message);
        target.value = prev ?? '';
        target.disabled = false;
      }
    };
    select.addEventListener('change', () => apply(select, info.selected, () => actions.selectAgent(select.value), 'AI 도구를 바꿨습니다.'));
    const current = agents.find((a) => a.id === info.selected);
    let account = null;
    if (current?.profiles?.length > 1) {
      const pick = el('select', { id: 'agent-profile', class: 'agent-select', name: 'agent-profile' },
        current.profiles.map((p) => el('option', { value: p.label, selected: p.label === current.selectedProfile, text: profileOptionText(p) })));
      pick.addEventListener('change', () => apply(pick, current.selectedProfile, () => actions.selectAgent(current.id, pick.value), '계정을 바꿨습니다.'));
      account = el('div', { class: 'agent-account' },
        el('label', { class: 'folder-note', for: 'agent-profile', text: '계정' }), pick);
    } else if (current?.profiles?.length === 1) {
      account = el('span', { class: 'folder-note', text: `계정: ${profileOptionText(current.profiles[0])}` });
    }
    setChildren(box,
      el('label', { class: 'sr-only', for: 'agent-select', text: 'AI 도구' }),
      select,
      el('span', { class: 'folder-note', text: '요약 만들기에 쓸 도구입니다.' }),
      account,
      current ? el('div', { class: 'agent-models' }, modelLines(current).map((t) => el('span', { class: 'folder-note', text: t }))) : null,
    );
  };
  actions.agents().then(draw, (err) => setChildren(box, el('p', { class: 'folder-note', text: `AI 도구를 확인하지 못했습니다: ${err.message}` })));
  return section;
}

const PAPER_HEAD = ['제목', '진행', '상태', '작업'];

export const PAGE_SIZE = 10;

/** One page of `items` (1-based, clamped) → { items, page, pages, total }. */
export function paginate(items, page = 1, size = PAGE_SIZE) {
  const list = Array.isArray(items) ? items : [];
  const pages = Math.max(1, Math.ceil(list.length / size));
  const p = Math.min(Math.max(1, Number.isInteger(page) ? page : 1), pages);
  return { items: list.slice((p - 1) * size, p * size), page: p, pages, total: list.length };
}

// Current page per list; survives re-renders (refreshList) within this page load.
const pageState = { papers: 1, briefings: 1 };

/** ‹ 이전 · n / N · 다음 › ; nothing when there is one page. */
function pager(view, label, onGo) {
  if (view.pages <= 1) return null;
  const go = (p) => el('button', {
    type: 'button', class: 'btn btn-quiet pager-btn', onclick: () => onGo(p), disabled: p < 1 || p > view.pages,
  });
  const prev = go(view.page - 1); prev.textContent = '‹ 이전';
  const next = go(view.page + 1); next.textContent = '다음 ›';
  prev.setAttribute('aria-label', `${label} 이전 페이지`);
  next.setAttribute('aria-label', `${label} 다음 페이지`);
  return el('nav', { class: 'pager', 'aria-label': `${label} 페이지` },
    prev, el('span', { class: 'pager-pos', text: `${view.page} / ${view.pages}` }), next);
}

/** A list section that re-renders itself in place when the page changes. */
function pagedSection(key, items, label, renderItems) {
  const holder = el('div', { class: 'paged' });
  const draw = (page) => {
    const view = paginate(items, page);
    pageState[key] = view.page;
    setChildren(holder, renderItems(view.items), pager(view, label, (p) => {
      draw(p);
      holder.scrollIntoView?.({ block: 'nearest' });
    }));
  };
  draw(pageState[key]);
  return holder;
}

function briefingList(names) {
  return el('ul', { class: 'briefing-list' }, names.map((name) =>
    el('li', {}, el('a', { class: 'briefing-link', href: `#/search/${encodeURIComponent(name)}`, text: name }))));
}

function paperTable(items, rowFor) {
  return el('div', { class: 'table-wrap' },
    el('table', { class: 'paper-table', 'aria-label': '추출된 논문' },
      el('thead', {}, el('tr', {}, PAPER_HEAD.map((h, i) => el('th', { scope: 'col', class: i === PAPER_HEAD.length - 1 ? 'th-actions' : null, text: h })))),
      el('tbody', {}, items.map((p) => rowFor(p).nodes)),
    ));
}

// data: { papers: [...], searches: string[] }
// actions: addFromZotero(key), deletePaper(id), refreshList(), toast(msg); digest: agents(), selectAgent(id),
//   startDigest(id), digestJob(id) → job|null, cancelDigest(id), digestTracker { ids, track, untrack }. Returns dispose().
export const MY_STYLE_HELP = '요약 카드를 만들 때 AI에게 덧붙일 내 취향입니다. 저장하면 다음 요약부터 Claude·Codex 모두에 반영됩니다. <!-- --> 주석 안의 글은 전달되지 않습니다. 논문에 없는 풀이는 카드의 [AI 해설] 칸에 따로 표시됩니다.';

export const myStyleStatus = (active) => (active ? '적용 중: 다음 요약부터 이 지시가 함께 전달됩니다.' : '비어 있음: 주석 밖에 쓴 지시가 없어 기본 규칙만 씁니다.');

/** Native <dialog> for editing my-style.md: loads on open, saves with PUT, closes on success. */
function myStyleDialog(actions) {
  const status = el('p', { class: 'my-style-status muted', 'aria-live': 'polite' });
  const area = el('textarea', { class: 'my-style-text', id: 'my-style-text', rows: 18, spellcheck: 'false', 'aria-describedby': 'my-style-help' });
  const save = el('button', { type: 'button', class: 'btn', text: '저장' });
  const reset = el('button', { type: 'button', class: 'btn btn-quiet', text: '예시로 채우기' });
  const close = el('button', { type: 'button', class: 'btn btn-quiet', text: '닫기' });
  let template = '';
  const dialog = el('dialog', { class: 'my-style-dialog', 'aria-labelledby': 'my-style-title' },
    el('h2', { id: 'my-style-title', class: 'my-style-title', text: '마이 스타일' }),
    el('p', { id: 'my-style-help', class: 'my-style-help muted', text: MY_STYLE_HELP }),
    area,
    status,
    el('div', { class: 'my-style-actions' }, reset, el('span', { class: 'spacer' }), close, save),
  );
  close.addEventListener('click', () => dialog.close());
  reset.addEventListener('click', () => { if (template) { area.value = template; area.focus(); } });
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const r = await actions.saveMyStyle(area.value);
      status.textContent = myStyleStatus(r.active);
      actions.toast(r.active ? '마이 스타일을 저장했습니다. 다음 요약부터 반영됩니다.' : '저장했습니다. 주석 밖에 쓴 지시가 없어 기본 규칙만 씁니다.');
      dialog.close();
    } catch (err) {
      status.textContent = `저장하지 못했습니다: ${err.message}`;
    } finally {
      save.disabled = false;
    }
  });
  return {
    dialog,
    async open() {
      area.value = '';
      area.disabled = true;
      save.disabled = true;
      status.textContent = '불러오는 중…';
      if (!dialog.open) dialog.showModal();
      try {
        const r = await actions.myStyle();
        template = r.template ?? '';
        area.value = r.text ?? '';
        status.textContent = myStyleStatus(r.active);
        area.disabled = false;
        save.disabled = false;
        area.focus();
      } catch (err) {
        status.textContent = `불러오지 못했습니다: ${err.message}`;
      }
    },
  };
}

export function render(container, data, actions) {
  clear(container);
  const papers = data.papers ?? [];
  const searches = data.searches ?? [];

  // ---- digest jobs: rows by paper id, one 2 s poller per tracked id while it runs ----
  const rows = new Map();
  const lastJobs = new Map();
  const watchers = new Map();
  const tracker = actions.digestTracker;
  let disposed = false;

  const showJob = (id, job) => {
    lastJobs.set(id, job);
    rows.get(id)?.update(job);
  };
  const watch = (id, seenBusy = false) => {
    if (disposed || !actions.digestJob) return;
    watchers.get(id)?.stop();
    let sawBusy = seenBusy;
    const w = watchJob({
      id,
      actions,
      onUpdate(job) {
        if (disposed || watchers.get(id) !== w) return; // stale poll from a replaced watcher
        if (!job) { tracker?.untrack(id); return; }
        showJob(id, job);
        const v = jobView(job);
        if (v?.busy) { sawBusy = true; return; }
        watchers.delete(id);
        const wasTracked = tracker?.ids().includes(id);
        if (job.state !== 'failed') tracker?.untrack(id);
        if (sawBusy) {
          // Finished while we watched: say so (failures stay as a row note) and reload the list.
          if (job.state !== 'failed') actions.toast(v.text);
          actions.refreshList();
        } else if (job.state === 'done' && wasTracked) {
          actions.refreshList(); // finished while the list was not open
        }
      },
    });
    watchers.set(id, w);
    w.start();
  };
  const digestCtx = {
    async onDigest(p, btn) {
      btn.disabled = true;
      try {
        const job = await actions.startDigest(p.id);
        tracker?.track(p.id);
        showJob(p.id, job);
        watch(p.id, true);
      } catch (err) {
        actions.toast(err.message);
        btn.disabled = false;
        // Another tab may already be making this very paper's digest: pick up its progress.
        if (err.status === 409) watch(p.id);
      }
    },
    async onCancel(p, btn) {
      btn.disabled = true;
      try {
        await actions.cancelDigest(p.id);
      } catch (err) {
        actions.toast(err.message);
        btn.disabled = false;
      }
    },
    onDismiss(p) { tracker?.untrack(p.id); lastJobs.delete(p.id); },
    // Resolves true once deleted (the list reloads), false on failure (the row stays in its confirm step).
    async onDelete(p) {
      try {
        await actions.deletePaper(p.id);
      } catch (err) {
        actions.toast(err.message);
        return false;
      }
      tracker?.untrack(p.id);
      lastJobs.delete(p.id);
      actions.toast(`"${p.title || p.id}"을(를) 삭제했습니다.`);
      actions.refreshList();
      return true;
    },
  };
  const rowFor = (p) => {
    const row = paperRow(p, digestCtx);
    rows.set(p.id, row);
    if (lastJobs.has(p.id)) row.update(lastJobs.get(p.id));
    return row;
  };

  const myStyle = myStyleDialog(actions);
  document.body.classList.add('home-mode');
  const sidebar = el('aside', { class: 'home-side', 'aria-label': '설정' },
    el('h1', { class: 'side-title', tabindex: -1, text: 'Paper Reader' }),
    zoteroSection(actions),
    agentPicker(actions),
    obsidianSection(actions),
  );
  const main = el('section', { class: 'home-main', 'aria-labelledby': 'h-papers' },
    el('div', { class: 'main-head' },
      el('h2', { id: 'h-papers', class: 'main-title', text: '논문' }),
      el('span', { class: 'main-count', text: `${papers.length}편` }),
      actions.myStyle ? el('button', {
        type: 'button', class: 'btn btn-quiet my-style-btn', text: '마이 스타일', 'aria-haspopup': 'dialog',
        onclick: () => myStyle.open(),
      }) : null,
    ),
    papers.length
      ? pagedSection('papers', papers, '논문', (page) => { rows.clear(); return paperTable(page, rowFor); })
      : el('div', { class: 'main-empty' },
        el('p', { text: '아직 추출된 논문이 없습니다.' }),
        el('p', { class: 'muted', text: '왼쪽 "Zotero에서 추가"에 Zotero 항목의 citekey나 링크를 넣어 PDF를 추출한 뒤 요약을 만드세요.' }),
      ),
    el('section', { class: 'briefing-section', 'aria-labelledby': 'h-briefings' },
      el('div', { class: 'main-head' },
        el('h2', { id: 'h-briefings', class: 'main-title', text: '논문 브리핑' }),
        el('span', { class: 'main-count', text: `${searches.length}건` }),
      ),
      searches.length
        ? pagedSection('briefings', searches, '논문 브리핑', briefingList)
        : el('div', { class: 'main-empty' },
          el('p', { class: 'muted', text: '아직 브리핑이 없습니다. 설정 파일의 briefingDir에 Codex 브리핑 폴더를 지정하세요(docs/codex-briefing.md).' }),
        ),
    ),
  );
  container.append(el('div', { class: 'home' }, sidebar, main), myStyle.dialog);

  for (const id of tracker?.ids() ?? []) watch(id);

  return () => {
    disposed = true;
    document.body.classList.remove('home-mode');
    for (const w of watchers.values()) w.stop();
    watchers.clear();
  };
}
