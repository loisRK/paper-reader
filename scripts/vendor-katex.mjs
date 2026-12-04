// katex 를 npm 레지스트리에서 받아 src/reader/public/vendor/katex/ 에 넣는다(카드의 AI 해설 수식 표시용).
// 버전과 무결성(sha512)은 여기에 고정한다. 같은 VERSION 이 이미 있으면 아무것도 하지 않는다.
// 폰트는 woff2만 넣는다(지원 브라우저는 모두 woff2를 먼저 고른다).
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { readTar } from './vendor-pdfjs.mjs';

export const KATEX_VERSION = '0.19.1';
export const TARBALL = `https://registry.npmjs.org/katex/-/katex-${KATEX_VERSION}.tgz`;
export const INTEGRITY = 'sha512-jG8uKntjSEcm2EpQOh0XturpPuuC9r3Sq5HLHdsFdWZT27E672SF19QEi+of0/YeOy15lDgRhKvr5614uRrEfA==';

const DEST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'reader', 'public', 'vendor', 'katex');

const FILES = new Map([
  ['dist/katex.mjs', 'katex.mjs'],
  ['dist/katex.min.css', 'katex.min.css'],
  ['LICENSE', 'LICENSE'],
]);

export function target(name) {
  if (!name.startsWith('package/')) return null;
  const rel = name.slice('package/'.length);
  if (FILES.has(rel)) return FILES.get(rel);
  const m = /^dist\/fonts\/([A-Za-z0-9_-]+\.woff2)$/.exec(rel);
  return m ? `fonts/${m[1]}` : null;
}

export async function vendor({ dest = DEST, fetchImpl = fetch } = {}) {
  try {
    if ((await fs.readFile(path.join(dest, 'VERSION'), 'utf8')).trim() === KATEX_VERSION) {
      console.log(`KaTeX ${KATEX_VERSION} 이(가) 이미 있습니다.`);
      return false;
    }
  } catch {}
  const res = await fetchImpl(TARBALL);
  if (!res.ok) throw new Error(`내려받기 실패: HTTP ${res.status}`);
  const tgz = Buffer.from(await res.arrayBuffer());
  const digest = `sha512-${crypto.createHash('sha512').update(tgz).digest('base64')}`;
  if (digest !== INTEGRITY) throw new Error('무결성 검증 실패: 받은 파일의 sha512가 고정값과 다릅니다.');
  const tar = zlib.gunzipSync(tgz);
  await fs.rm(dest, { recursive: true, force: true });
  let count = 0;
  for (const { name, data } of readTar(tar)) {
    const rel = target(name);
    if (!rel) continue;
    const file = path.resolve(dest, rel);
    if (!file.startsWith(path.resolve(dest) + path.sep)) throw new Error(`tar 항목이 대상 폴더 밖을 가리킵니다: ${name}`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, data);
    count += 1;
  }
  if (count === 0) throw new Error('tarball에서 파일을 찾지 못했습니다.');
  await fs.writeFile(path.join(dest, 'VERSION'), `${KATEX_VERSION}\n`);
  console.log(`KaTeX ${KATEX_VERSION}: ${count}개 파일을 ${dest} 에 넣었습니다.`);
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  vendor().catch((e) => { console.error(e.message); process.exit(1); });
}
