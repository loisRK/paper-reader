import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const AGENT_IDS = ['claude', 'codex'];

export class SettingsError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

const settingsFile = (dataDir) => path.join(dataDir, 'settings.json');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// lastModels: { <key>: { model, at } } — the model a tool last reported when it ran.
function cleanLastModels(v) {
  if (!isObj(v)) return undefined;
  const out = {};
  for (const [k, e] of Object.entries(v)) {
    if (isObj(e) && typeof e.model === 'string' && typeof e.at === 'string') out[k] = { model: e.model, at: e.at };
  }
  return Object.keys(out).length ? out : undefined;
}

// agentProfile: { claude: '<account label>' } — which account (config dir) of a tool to run.
const PROFILE_AGENTS = ['claude'];
const LABEL_RE = /^[A-Za-z0-9_.-]{1,64}$/;
function cleanProfiles(v) {
  if (!isObj(v)) return undefined;
  const out = {};
  for (const a of PROFILE_AGENTS) if (typeof v[a] === 'string' && LABEL_RE.test(v[a])) out[a] = v[a];
  return Object.keys(out).length ? out : undefined;
}

// obsidian: { vault, folder, summaryFolder? } — validated by src/obsidian/settings.mjs before saving.
// Settings saved before summaryFolder existed read without it (the server falls back to the default).
// Keys of removed features (e.g. `researchNote`) are dropped.
function cleanObsidian(v) {
  if (!isObj(v) || typeof v.vault !== 'string' || !v.vault || typeof v.folder !== 'string') return undefined;
  if (v.summaryFolder !== undefined && typeof v.summaryFolder !== 'string') return undefined;
  return { vault: v.vault, folder: v.folder, ...(v.summaryFolder ? { summaryFolder: v.summaryFolder } : {}) };
}

// Unknown keys (e.g. `folders` from the removed paper-folder feature) are ignored and dropped on the next write.
export async function readSettings(dataDir) {
  try {
    const v = JSON.parse(await fs.readFile(settingsFile(dataDir), 'utf8'));
    const out = {};
    if (AGENT_IDS.includes(v?.agent)) out.agent = v.agent;
    const agentProfile = cleanProfiles(v?.agentProfile);
    if (agentProfile) out.agentProfile = agentProfile;
    const lastModels = cleanLastModels(v?.lastModels);
    if (lastModels) out.lastModels = lastModels;
    const obsidian = cleanObsidian(v?.obsidian);
    if (obsidian) out.obsidian = obsidian;
    return out;
  } catch {
    return {};
  }
}

// Every read-modify-write of settings.json goes through one queue per file, so concurrent updates
// (tool choice vs. recording a run's model) never overwrite each other.
const queues = new Map();
function serialized(dataDir, fn) {
  const key = path.resolve(settingsFile(dataDir));
  const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

async function writeAtomic(dataDir, next) {
  const file = settingsFile(dataDir);
  await fs.mkdir(dataDir, { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(next, null, 2));
  await fs.rename(tmp, file);
}

export function recordLastModel(dataDir, key, model, at = new Date().toISOString()) {
  return serialized(dataDir, () => recordLastModelNow(dataDir, key, model, at));
}

async function recordLastModelNow(dataDir, key, model, at) {
  const saved = await readSettings(dataDir);
  saved.lastModels = { ...(saved.lastModels ?? {}), [key]: { model: String(model).slice(0, 100), at } };
  await writeAtomic(dataDir, saved);
}

// Fields left undefined keep their saved value, so saving the Obsidian settings never drops `agent` and vice versa.
export function writeSettings(dataDir, changes = {}) {
  return serialized(dataDir, () => writeSettingsNow(dataDir, changes));
}

async function writeSettingsNow(dataDir, { agent, agentProfile, obsidian } = {}) {
  const saved = await readSettings(dataDir);
  const next = {};
  if (agent !== undefined) {
    if (!AGENT_IDS.includes(agent)) throw new SettingsError('알 수 없는 AI 도구입니다.');
    next.agent = agent;
  } else if (saved.agent) next.agent = saved.agent;
  if (agentProfile !== undefined) {
    if (!isObj(agentProfile) || Object.entries(agentProfile).some(([k, v]) => !PROFILE_AGENTS.includes(k) || typeof v !== 'string' || !LABEL_RE.test(v))) {
      throw new SettingsError('알 수 없는 계정입니다.');
    }
    next.agentProfile = { ...(saved.agentProfile ?? {}), ...agentProfile };
  } else if (saved.agentProfile) next.agentProfile = saved.agentProfile;
  if (saved.lastModels) next.lastModels = saved.lastModels;
  if (obsidian !== undefined) {
    const clean = cleanObsidian(obsidian);
    if (!clean) throw new SettingsError('Obsidian 설정 형식이 올바르지 않습니다.');
    next.obsidian = clean;
  } else if (saved.obsidian) next.obsidian = saved.obsidian;
  await writeAtomic(dataDir, next);
}
