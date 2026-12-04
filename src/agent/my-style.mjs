// "마이 스타일": the user's own summary preferences, kept in <dataDir>/my-style.md (git-ignored).
// The digest job reads it at the start of every attempt, so a saved change applies to the next summary.
// prompts/digest.md (format, evidence, checks) always wins over it; see prompts/agent-digest.md.
import fs from 'node:fs/promises';
import path from 'node:path';

export const MY_STYLE_FILE = 'my-style.md';
export const MY_STYLE_MAX = 20_000;

export const DEFAULT_MY_STYLE = `# 마이 스타일

<!--
요약 카드를 만들 때 AI에게 덧붙일 내 취향을 적습니다. 저장하면 다음 요약부터 반영됩니다.
이 주석 안의 글(여는 표시부터 닫는 표시까지)은 AI에게 전달되지 않습니다. 주석 밖에 쓴 글만 전달됩니다.

형식·근거·검증 규칙(prompts/digest.md)이 항상 우선합니다. 여기서는 "무엇을 강조할지"를 적습니다.
논문에 없는 풀이·직관·예시는 카드의 "AI 해설"(aiNote) 칸에 들어가고, 화면에 [AI 해설]로 따로 표시됩니다.

예시 (쓰려면 주석 밖으로 옮기세요):
- 방법(method) 카드에 수식이 있으면 AI 해설에 각 기호의 뜻과 식이 하는 일을 단계별로 풀어 준다. 수식은 $...$ 로 쓴다.
- 결과(results) 카드에는 비교 기준(baseline)과 측정 지표를 표로 정리한다.
- 관련 그림·표가 있으면 카드의 figures에 꼭 연결하고, AI 해설에서 그림의 어느 부분을 보면 되는지 알려 준다.
- Kubernetes·GPU 서빙과 이어지는 부분은 AI 해설에서 따로 짚어 준다.
-->
`;

export const myStylePath = (dataDir) => path.join(dataDir, MY_STYLE_FILE);

/** The saved text, or the template when nothing is saved yet. */
export async function readMyStyle(dataDir) {
  try {
    return await fs.readFile(myStylePath(dataDir), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return DEFAULT_MY_STYLE;
    throw err;
  }
}

/** What the AI gets: the text without HTML comments, trimmed; '' means "no preferences". */
export function effectiveMyStyle(text) {
  if (typeof text !== 'string') return '';
  const body = text.replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/\n[ \t]*(\n[ \t]*)+/g, '\n\n').trim();
  // A lone heading (the template's "# 마이 스타일") carries no instruction.
  return body.split('\n').some((l) => l.trim() && !/^#{1,6}\s/.test(l.trim())) ? body : '';
}

export class MyStyleError extends Error {}

/** Saves via a temp file + rename, so a half-written file is never read by a running job. */
export async function writeMyStyle(dataDir, text) {
  if (typeof text !== 'string') throw new MyStyleError('마이 스타일은 글이어야 합니다.');
  if (text.length > MY_STYLE_MAX) throw new MyStyleError(`마이 스타일이 너무 깁니다 (최대 ${MY_STYLE_MAX.toLocaleString()}자).`);
  const normalized = text.replace(/\r\n?/g, '\n');
  await fs.mkdir(dataDir, { recursive: true });
  const file = myStylePath(dataDir);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, normalized, { mode: 0o600 });
  await fs.rename(tmp, file);
  return normalized;
}
