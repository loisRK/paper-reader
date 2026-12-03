import { test } from 'node:test';
import assert from 'node:assert/strict';
import { obsidianReady, exportMessage, settingsBody } from '../src/reader/public/views/obsidian.js';

const SET = { vault: '/v', folder: 'Notes/Papers', vaultOk: true };

test('obsidianReady: export needs a reachable vault', () => {
  assert.deepEqual(obsidianReady(SET), { export: true, exportHint: null });
  const none = obsidianReady({ vault: '', folder: 'Notes/Papers', vaultOk: false });
  assert.equal(none.export, false);
  assert.match(none.exportHint, /목록 화면.*Obsidian.*vault/);
  const gone = obsidianReady({ ...SET, vaultOk: false });
  assert.equal(gone.export, false);
  assert.match(gone.exportHint, /vault를 찾을 수 없습니다/);
  // not loaded yet / failed to load
  assert.equal(obsidianReady(null).export, false);
  assert.equal(obsidianReady(undefined).export, false);
});

test('exportMessage names the paper note and, when written, the summary note', () => {
  assert.equal(exportMessage({ paperNote: 'Papers/@k.md', summaryNote: 'Summaries/@k 요약.md' }),
    'Obsidian에 저장했습니다: Papers/@k.md · Summaries/@k 요약.md');
  assert.equal(exportMessage({ paperNote: 'Papers/f1.md', summaryNote: null }), 'Obsidian에 저장했습니다: Papers/f1.md');
  assert.equal(exportMessage({ paperNote: 'Papers/T.md', summaryNote: null, renamed: [{ from: 'Papers/@k.md', to: 'Papers/T.md' }] }),
    'Obsidian에 저장했습니다: Papers/T.md (예전 이름 Papers/@k.md에서 옮김)');
});

test('settingsBody keeps every folder when one field changes', () => {
  const s = { vault: '/v', folder: 'Papers', summaryFolder: 'AI/Sum', vaultOk: true };
  assert.deepEqual(settingsBody(s, { vault: '/v', folder: 'P2', summaryFolder: 'S2' }), { vault: '/v', folder: 'P2', summaryFolder: 'S2' });
  assert.deepEqual(settingsBody(s, { vault: '/w' }), { vault: '/w', folder: 'Papers', summaryFolder: 'AI/Sum' });
  // settings loaded before summaryFolder existed
  assert.deepEqual(settingsBody({ vault: '/v', folder: 'Papers' }, {}), { vault: '/v', folder: 'Papers', summaryFolder: 'Summaries' });
  assert.deepEqual(settingsBody({ vault: '/v' }, {}), { vault: '/v', folder: 'Papers', summaryFolder: 'Summaries' });
});

test('obsidianReady: a failed settings read says so (not "vault missing")', () => {
  assert.deepEqual(obsidianReady({ loadError: true }), { export: false, exportHint: 'Obsidian 설정을 읽지 못했습니다.' });
});
