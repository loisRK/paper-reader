import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readMyStyle, writeMyStyle, effectiveMyStyle, DEFAULT_MY_STYLE, MY_STYLE_MAX, MyStyleError, myStylePath } from '../src/agent/my-style.mjs';

test('effectiveMyStyle: comments and a lone heading carry nothing', () => {
  assert.equal(effectiveMyStyle(DEFAULT_MY_STYLE), '');
  assert.equal(effectiveMyStyle(''), '');
  assert.equal(effectiveMyStyle(null), '');
  assert.equal(effectiveMyStyle('# 마이 스타일\n\n<!-- 숨김 -->\n'), '');
  assert.equal(effectiveMyStyle('# 마이 스타일\n<!-- 숨김 -->\n- 수식을 풀어 준다.\n'), '# 마이 스타일\n\n- 수식을 풀어 준다.');
  // an unclosed comment hides the rest
  assert.equal(effectiveMyStyle('- 보임\n<!-- 안 닫힘\n- 숨김'), '- 보임');
  assert.equal(effectiveMyStyle(`${DEFAULT_MY_STYLE}\n- 결과는 표로.`), '# 마이 스타일\n\n- 결과는 표로.');
});

test('read returns the template until saved; write normalizes, replaces atomically, refuses bad input', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-style-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const dataDir = path.join(dir, 'data');
  assert.equal(await readMyStyle(dataDir), DEFAULT_MY_STYLE);
  assert.equal(await writeMyStyle(dataDir, 'a\r\nb'), 'a\nb');
  assert.equal(await readMyStyle(dataDir), 'a\nb');
  assert.equal((await fs.stat(myStylePath(dataDir))).mode & 0o777, 0o600);
  assert.deepEqual(await fs.readdir(dataDir), ['my-style.md']);
  await assert.rejects(writeMyStyle(dataDir, 3), MyStyleError);
  await assert.rejects(writeMyStyle(dataDir, 'x'.repeat(MY_STYLE_MAX + 1)), MyStyleError);
  assert.equal(await readMyStyle(dataDir), 'a\nb');
});
