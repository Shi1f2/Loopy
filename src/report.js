// Turns a result into one self-contained web page that reads well on a phone.
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// A proven workaround is always a test that Loopy showed can't fail.
const groupOf = (f) => (f.status === 'proven' && f.kind === 'workaround' ? 'fake-test' : f.status);

const SECTIONS = [
  ['fake-test', "Tests that can't fail", 'Loopy changed something that must make the test fail, and it still passed.'],
  ['proven', 'Proven bugs', 'A test failed 3 times on your code and passed 3 times with the fix.'],
  ['opinion', 'Silly workarounds', "These look like shortcuts. They are an opinion, not proven."],
  ['unproven', 'Not proven', 'Suspected, but no proof. May be wrong.'],
  ['waiting', 'Still to check', 'The run has not got to these yet.'],
];

const fold = (title, text) => (text ? `<details><summary>${title}</summary><pre>${esc(text)}</pre></details>` : '');
const fix = (edits) => edits?.map((e) => `${e.find.replace(/^/gm, '- ')}\n${e.replace.replace(/^/gm, '+ ')}`).join('\n\n');

const card = (f) => `<article class="${esc(f.status)}">
<h3>${esc(f.title)}</h3>
<p class="where">${esc(f.file)}${f.line ? `, line ${esc(f.line)}` : ''} · ${esc(f.severity)}</p>
<p>${esc(f.why)}</p>
${f.reason ? `<p><b>Why not proven:</b> ${esc(f.reason)}</p>` : ''}
${!f.edits && f.suggestion ? `<p><b>Idea:</b> ${esc(f.suggestion)}</p>` : ''}
${fold('Suggested fix', fix(f.edits))}${fold(groupOf(f) === 'fake-test' ? 'The line' : 'The test', f.test)}${fold('What happened when it ran', f.evidence)}
</article>`;

export function toHtml(result) {
  const amount = result.testsOnly
    ? `examined ${result.checksExamined ?? 0} checks in tests, did not look for bugs`
    : `read ${result.filesRead} of ${result.filesTotal} files`;
  const sections = SECTIONS.map(([status, title, note]) => {
    const items = result.findings.filter((f) => groupOf(f) === status);
    if (!items.length && (status !== 'proven' || result.testsOnly)) return '';
    return `<section><h2>${title} (${items.length})</h2><p class="note">${note}</p>${items.map(card).join('') || '<p>None.</p>'}</section>`;
  }).join('');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Loopy: ${esc(result.project)}</title>
<style>
:root{color-scheme:light dark;--line:light-dark(#d5d8dd,#3a3f47);--soft:light-dark(#5b626c,#a5acb6)}
body{font:16px/1.5 system-ui,sans-serif;max-width:44rem;margin:0 auto;padding:1rem;overflow-wrap:anywhere}
h1{font-size:1.5rem;margin-bottom:0}h2{font-size:1.2rem;margin:2rem 0 0}h3{font-size:1rem;margin:0}
.note,.where{color:var(--soft);font-size:.875rem;margin:.25rem 0}
article{border:1px solid var(--line);border-radius:8px;padding:1rem;margin:.75rem 0}
article.proven{border-color:light-dark(#c4322b,#f0716a)}
summary{padding:.6rem 0;cursor:pointer}pre{overflow-x:auto;font-size:.8rem;margin:0}
</style></head><body>
<h1>${esc(result.project)}</h1>
<p class="note">${esc(result.state)} · ${amount} · ${esc(result.model)} · ${esc(result.updatedAt?.slice(0, 16).replace('T', ' '))} UTC</p>
${sections}
${result.problems.length ? `<section><h2>Problems during the run</h2><ul>${result.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></section>` : ''}
</body></html>`;
}
