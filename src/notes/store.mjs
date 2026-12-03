// 논문별 로컬 하이라이트 기록(notes.json)과 Zotero 전송 대기열(pending.json).
// notes.json이 기준이다. pending.json의 op는 대상 id만 담고 내용은 항상 notes.json에서 읽는다.
// 모르는 필드(예: 없어진 카드 메모 기능의 cardMemos, note)는 읽은 그대로 다시 저장한다.
//
// notes.json 추가 필드(브리프 형식의 확장):
//  - libraryVersion: { annotations: number|null }
//      annotation 목록(첨부 파일 아래)의 If-Modified-Since-Version 캐시. 예전 숫자 값은 무시(null 취급)한다.
//  - highlights[].sent: { comment, color } — Zotero가 마지막으로 가진 값(보냈거나 받아온 값).
//      Zotero에서 지워졌을 때 보내지 않은 수정이 있는지, 서버가 바뀌었을 때 어느 쪽이 바뀌었는지 판단한다.
//  - highlights[].conflict.zoteroDeleted: true — 보내지 않은 수정이 있는데 Zotero에서 지워졌거나
//      태그가 빠진 하이라이트. key를 비우고 보관한다(자동으로 다시 만들지 않음).
//  - pending op의 { error, failedAt }: Zotero가 영구적으로 거부한 op. 건너뛰고, 그 대상을 고치거나
//      서버가 바뀌면 다시 시도한다.
//  - tombstones: [하이라이트 레코드 사본]
//      로컬에서 지웠지만 Zotero 삭제가 아직 안 된 하이라이트. delete-highlight op가 이것을 읽는다
//      (지울 key가 notes.json에 남아 있어야만 Zotero 항목을 지운다). Zotero에서 그 사이 고쳐졌으면
//      지우지 않고 이 사본으로 되살린다(conflict.mine = { deleted: true }).
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { isSafeName } from '../reader/store.mjs';

export const emptyNotes = () => ({
  version: 1,
  serverId: null,
  highlights: [],
  zoteroAnnotations: [],
  libraryVersion: { annotations: null },
  tombstones: [],
});

function paperDir(outputDir, id) {
  if (!isSafeName(id)) throw new Error(`잘못된 논문 id: ${id}`);
  return path.join(outputDir, id);
}

// Missing file -> null. A corrupt file throws, so we never overwrite highlights with defaults.
async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2));
  await fs.rename(tmp, file);
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const numOrNull = (v) => (Number.isFinite(v) ? v : null);

export async function readNotes(outputDir, id) {
  const raw = await readJson(path.join(paperDir(outputDir, id), 'notes.json'));
  const base = emptyNotes();
  if (!isObj(raw)) return base;
  const lv = isObj(raw.libraryVersion) ? raw.libraryVersion : {};
  return {
    ...base,
    ...raw,
    highlights: Array.isArray(raw.highlights) ? raw.highlights : [],
    zoteroAnnotations: Array.isArray(raw.zoteroAnnotations) ? raw.zoteroAnnotations : [],
    libraryVersion: { ...lv, annotations: numOrNull(lv.annotations) },
    tombstones: Array.isArray(raw.tombstones) ? raw.tombstones : [],
  };
}

export async function writeNotes(outputDir, id, notes) {
  await writeJson(path.join(paperDir(outputDir, id), 'notes.json'), notes);
}

export async function readPending(outputDir, id) {
  const raw = await readJson(path.join(paperDir(outputDir, id), 'pending.json'));
  return { ops: Array.isArray(raw?.ops) ? raw.ops : [] };
}

export async function writePending(outputDir, id, pending) {
  await writeJson(path.join(paperDir(outputDir, id), 'pending.json'), pending);
}

// Per-paper serialization: every mutation and syncPaper run through one promise chain.
const chains = new Map();
export function withPaper(outputDir, id, fn) {
  const k = `${path.resolve(outputDir)}::${id}`;
  const prev = chains.get(k) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  chains.set(k, tail);
  tail.then(() => {
    if (chains.get(k) === tail) chains.delete(k);
  });
  return run;
}

const now = () => new Date().toISOString();

// Same target -> one op (keeps its queue position, refreshes `at`). A new edit also clears a
// permanent-failure mark ({ error, failedAt }) so the op is tried again.
export function enqueue(pending, op, targetId) {
  const found = pending.ops.find((o) => o.op === op && o.id === targetId);
  if (found) {
    found.at = now();
    delete found.error;
    delete found.failedAt;
  } else pending.ops.push({ op, id: targetId, at: now() });
}

async function mutate(outputDir, id, fn) {
  return withPaper(outputDir, id, async () => {
    const notes = await readNotes(outputDir, id);
    const pending = await readPending(outputDir, id);
    const result = fn(notes, pending);
    if (result?.changed === false) return result.value;
    await writeNotes(outputDir, id, notes);
    await writePending(outputDir, id, pending);
    return result?.value;
  });
}

function checkStyle({ color, comment }) {
  if (color !== undefined && typeof color !== 'string') throw new Error('color는 문자열이어야 합니다.');
  if (comment !== undefined && typeof comment !== 'string') throw new Error('comment는 문자열이어야 합니다.');
}

export async function addHighlight(outputDir, id, { sentenceIds, color, comment } = {}) {
  if (!Array.isArray(sentenceIds) || !sentenceIds.length || !sentenceIds.every((s) => typeof s === 'string' && s)) {
    throw new Error('sentenceIds는 비어 있지 않은 문자열 배열이어야 합니다.');
  }
  checkStyle({ color, comment });
  return mutate(outputDir, id, (notes, pending) => {
    let hid;
    do hid = `h-${crypto.randomBytes(4).toString('hex')}`;
    while (notes.highlights.some((h) => h.id === hid));
    const h = {
      id: hid,
      sentenceIds: [...sentenceIds],
      color: color || '#ffd400',
      comment: comment ?? '',
      zoteroKey: null,
      zoteroVersion: null,
      conflict: null,
      createdAt: now(),
    };
    notes.highlights.push(h);
    enqueue(pending, 'upsert-highlight', hid);
    return { value: { ...h } };
  });
}

// Returns the updated highlight, or null when it does not exist.
export async function updateHighlight(outputDir, id, hid, { color, comment } = {}) {
  checkStyle({ color, comment });
  return mutate(outputDir, id, (notes, pending) => {
    const h = notes.highlights.find((x) => x.id === hid);
    if (!h) return { changed: false, value: null };
    if (color !== undefined) h.color = color;
    if (comment !== undefined) h.comment = comment;
    h.conflict = null;
    enqueue(pending, 'upsert-highlight', hid);
    return { value: { ...h } };
  });
}

// Returns true when removed. A never-sent highlight just drops its pending op.
export async function removeHighlight(outputDir, id, hid) {
  return mutate(outputDir, id, (notes, pending) => {
    const h = notes.highlights.find((x) => x.id === hid);
    if (!h) return { changed: false, value: false };
    notes.highlights = notes.highlights.filter((x) => x.id !== hid);
    pending.ops = pending.ops.filter((o) => !(o.op === 'upsert-highlight' && o.id === hid));
    if (h.zoteroKey) {
      notes.tombstones.push({ ...h });
      enqueue(pending, 'delete-highlight', hid);
    }
    return { value: true };
  });
}
