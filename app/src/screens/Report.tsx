import { useEffect } from 'react';
import type { Backend, Finding, Run } from '../data/types.ts';
import { diffLines, duration, endingOf, type Group, groupOf, isActive, plural, sortFindings } from '../logic.ts';
import { ActiveRun, NotLoaded, TopBar } from '../ui.tsx';
import type { Loopy } from '../useLoopy.ts';

const SECTIONS: { status: Group; title: string; note: string; closed?: boolean }[] = [
  { status: 'fake-test', title: "Tests that can't fail", note: 'Loopy changed something that must make the test fail, and it still passed.' },
  { status: 'proven', title: 'Proven bugs', note: 'A test failed on your code and passed with the fix.' },
  { status: 'opinion', title: 'Workarounds', note: 'These look like shortcuts. They are an opinion, not proven.' },
  { status: 'unproven', title: 'Not proven', note: 'The AI suspected these but has no proof. They may be wrong.', closed: true },
  { status: 'waiting', title: 'Not tested yet', note: 'The run has not got to these yet.' },
];

export function Report({ backend, loopy }: { backend: Backend; loopy: Loopy }) {
  const { open, home } = loopy;
  const run = open?.run;
  const project = home?.projects.find((p) => p.id === run?.project_id);
  const name = project?.name ?? (open && !run ? 'Not found' : 'Run');
  useEffect(() => { document.title = `${name} · Loopy`; }, [name]);

  if (!open) return <main className="page narrow"><TopBar title={name} /><NotLoaded loopy={loopy} /></main>;
  if (!run) return <main className="page narrow"><TopBar title={name} /><p className="empty">This run is not there any more.</p></main>;

  const by = (group: Group) => sortFindings(open.findings.filter((f) => groupOf(f) === group));
  const problems = run.problems.length > 0 && (
    <section className="group">
      <h2>Problems during the run</h2>
      <ul className="problems">{run.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
    </section>
  );

  return (
    <main className="page narrow">
      <TopBar title={name} />
      {isActive(run)
        ? <ActiveRun run={run} name={name} worker={home?.workers.find((w) => w.id === project?.worker_id)} loopy={loopy} backend={backend} />
        : <Outcome run={run} proven={by('proven').length} fakes={by('fake-test').length} />}
      {run.status === 'failed' && problems}
      {SECTIONS.map(({ status, title, note, closed }) => {
        const items = by(status);
        if (!items.length) return null;
        const list = <><p className="soft">{note}</p>{items.map((f) => <Item key={f.id} finding={f} />)}</>;
        return closed
          ? <details key={status} className="group folded"><summary><h2>{title} <span className="n">{items.length}</span></h2></summary>{list}</details>
          : <section key={status} className={`group ${status}`}><h2>{title} <span className="n">{items.length}</span></h2>{list}</section>;
      })}
      {run.status !== 'failed' && problems}
    </main>
  );
}

function Outcome({ run, proven, fakes }: { run: Run; proven: number; fakes: number }) {
  const ended = {
    failed: 'The run broke off early',
    'you-stopped': 'You stopped it',
    'laptop-closed': 'Loopy was closed on the laptop',
    'time-up': 'Time was up',
    finished: 'Finished',
  }[endingOf(run)];
  const took = run.started_at && run.finished_at ? Math.max(1, Math.round((Date.parse(run.finished_at) - Date.parse(run.started_at)) / 60_000)) : 0;
  const day = new Date(run.finished_at ?? run.requested_at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="outcome">
      <p className="headline">{proven ? plural(proven, 'proven bug') : fakes ? plural(fakes, 'fake test') : run.status === 'failed' ? 'No results' : 'No proven bugs'}</p>
      <p className="soft">{ended}, {day}.{took > 0 && ` Ran for ${duration(took)}.`}{run.files_total > 0 && ` Read ${run.files_read} of ${run.files_total} files.`}</p>
    </div>
  );
}

function Item({ finding: f }: { finding: Finding }) {
  return (
    <details className={`finding ${f.status}`}>
      <summary>
        <span className="title">{f.title}</span>
        <span className="soft">{{ high: 'Serious', medium: 'Medium', low: 'Small' }[f.severity]} {f.line !== null && `· line ${f.line} `}· {f.file.split('/').at(-1)}</span>
      </summary>
      <div className="body">
        <p>{f.why}</p>
        <Code label="File" text={f.line === null ? f.file : `${f.file}:${f.line}`} />
        {f.reason && <><h3>Why there is no proof</h3><p className="reason">{f.reason}</p></>}
        {f.status !== 'proven' && f.suggestion && <><h3>Idea</h3><p>{f.suggestion}</p></>}
        {f.edits && f.edits.length > 0 && (
          <>
            <h3>Suggested fix</h3>
            {f.explanation && <p>{f.explanation}</p>}
            {f.edits.map((edit, i) => (
              <pre key={i} className="diff" tabIndex={0} role="region" aria-label="Suggested fix"><code>
                {diffLines(edit).map((line, n) => (
                  <span key={n} className={line.sign === '+' ? 'add' : line.sign === '-' ? 'cut' : undefined}>{line.sign} {line.text}{'\n'}</span>
                ))}
              </code></pre>
            ))}
          </>
        )}
        {f.test && <details className="fold"><summary>The test</summary><Code label="The test" text={f.test} /></details>}
        {f.evidence && <details className="fold"><summary>What happened on your code</summary><Code label="Test output" text={f.evidence} /></details>}
      </div>
    </details>
  );
}

/** Focusable, so the keyboard can scroll it sideways. */
const Code = ({ label, text }: { label: string; text: string }) => (
  <pre tabIndex={0} role="region" aria-label={label}><code>{text}</code></pre>
);
