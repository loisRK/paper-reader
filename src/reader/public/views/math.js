// $…$ / $$…$$ math in the cards' AI 해설, drawn with the vendored KaTeX (vendor/katex, loaded on first use).
// mathSegments() is pure (tested); renderMath() never uses innerHTML: KaTeX builds the DOM itself, with
// trust off, and a formula it cannot parse is shown as the raw text.

/**
 * Splits text into [{ type: 'text', value } | { type: 'math', value, display }].
 * $$…$$ is display math (may span lines). $…$ is inline math when it closes on the same line, is not empty
 * and has no space just inside either $ — so "$5 and $10" stays text. \$ is a literal dollar.
 */
export function mathSegments(text) {
  const s = typeof text === 'string' ? text : '';
  const out = [];
  let buf = '';
  const flush = () => { if (buf) out.push({ type: 'text', value: buf }); buf = ''; };
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '$') { buf += '$'; i += 2; continue; }
    if (ch === '$' && s[i + 1] === '$') {
      const end = s.indexOf('$$', i + 2);
      const body = end > 0 ? s.slice(i + 2, end).trim() : '';
      if (body) { flush(); out.push({ type: 'math', value: body, display: true }); i = end + 2; continue; }
      buf += '$$'; i += 2; continue;
    }
    if (ch === '$') {
      let j = i + 1;
      while (j < s.length && s[j] !== '\n' && !(s[j] === '$' && s[j - 1] !== '\\')) j += 1;
      const body = s.slice(i + 1, j);
      if (s[j] === '$' && body && !/^\s|\s$/.test(body) && !/^\d/.test(s[j + 1] ?? '')) {
        flush(); out.push({ type: 'math', value: body, display: false }); i = j + 1; continue;
      }
    }
    buf += ch; i += 1;
  }
  flush();
  return out;
}

export const hasMath = (text) => mathSegments(text).some((x) => x.type === 'math');

const BASE = new URL('../vendor/katex/', import.meta.url);
let katexPromise = null;
function loadKatex() {
  if (!katexPromise) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('katex.min.css', BASE).href;
    document.head.append(link);
    katexPromise = import(new URL('katex.mjs', BASE).href).then((m) => m.default ?? m).catch((err) => { katexPromise = null; throw err; });
  }
  return katexPromise;
}

/**
 * Appends `text` to `node`: plain text as text nodes, math as spans holding the raw $…$ until KaTeX draws them.
 * If KaTeX cannot load, the raw text stays.
 */
export function appendWithMath(node, text) {
  const pending = [];
  for (const seg of mathSegments(text)) {
    if (seg.type === 'text') { node.append(document.createTextNode(seg.value)); continue; }
    const span = document.createElement('span');
    span.className = seg.display ? 'math math-display' : 'math';
    span.textContent = seg.display ? `$$${seg.value}$$` : `$${seg.value}$`;
    node.append(span);
    pending.push({ span, seg });
  }
  if (!pending.length) return;
  loadKatex().then((katex) => {
    for (const { span, seg } of pending) {
      try {
        katex.render(seg.value, span, { displayMode: seg.display, throwOnError: false, trust: false, strict: 'ignore', maxSize: 20, maxExpand: 200, output: 'htmlAndMathml' });
      } catch { /* keep the raw text */ }
    }
  }, () => {});
}
