import { type FormEvent, useEffect, useState } from 'react';
import type { Backend, Home as HomeData, Project, Run } from '../data/types.ts';
import { ago, count, duration, endingOf, isActive, laptopState, newestFirst, plural } from '../logic.ts';
import { type PushState, pushState } from '../push.ts';
import { ActiveRun, Logo, NotLoaded, Track, useAction } from '../ui.tsx';
import type { Loopy } from '../useLoopy.ts';

// More time leaves room to test more findings.
const TIMES = [{ minutes: 30, max_proofs: 10 }, { minutes: 60, max_proofs: 20 }, { minutes: 180, max_proofs: 40 }, { minutes: 480, max_proofs: 100 }];

export function Home({ backend, loopy }: { backend: Backend; loopy: Loopy }) {
  const { home } = loopy;
  useEffect(() => { document.title = 'Loopy'; }, []);
  return (
    <main className="page">
      <header className="top">
        <h1 tabIndex={-1}><Logo /></h1>
        <a className="settings-link" href="#/settings">Settings</a>
      </header>
      {home ? <Loaded home={home} backend={backend} loopy={loopy} /> : <NotLoaded loopy={loopy} />}
    </main>
  );
}

function Loaded({ home, backend, loopy }: { home: HomeData; backend: Backend; loopy: Loopy }) {
  const { now, checkedAt } = loopy;
  const project = (run: Run) => home.projects.find((p) => p.id === run.project_id);
  const name = (run: Run) => project(run)?.name ?? 'Project';
  const workerOf = (p: Project | undefined) => home.workers.find((w) => w.id === p?.worker_id);

  const runs = newestFirst(home.runs);
  // Oldest first, the order the laptop takes them in; the one already running leads.
  const active = runs.filter(isActive).reverse().sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running'));
  const past = runs.filter((r) => !isActive(r));
  const free = home.projects.filter((p) => p.available && !active.some((r) => r.project_id === p.id));

  if (!home.workers.length) {
    return (
      <section className="empty">
        <h2>No laptop yet</h2>
        <p>Start Loopy on your laptop and sign in there with this same account. It shows up here by itself.</p>
      </section>
    );
  }

  return (
    <div className="columns">
      <div>
        <ul className="laptops">
          {home.workers.map((w) => {
            const state = laptopState(w, now, checkedAt);
            return (
              <li key={w.id} className={state}>
                <span><b>{w.name}</b> {state === 'on' ? 'is on' : state === 'off' ? `is off. Last seen ${ago(w.last_seen, now)}` : ': checking'}</span>
              </li>
            );
          })}
        </ul>
        {active.map((run) => (
          <ActiveRun key={run.id} run={run} name={name(run)} worker={workerOf(project(run))} link loopy={loopy} backend={backend}
            busyWith={active[0] !== run && project(active[0]!)?.worker_id === project(run)?.worker_id ? name(active[0]!) : undefined} />
        ))}
        {active.length > 0 && <PushNudge />}
        {free.length > 0 && (active.length ? (
          <details className="another">
            <summary>Start another run</summary>
            <StartForm projects={free} home={home} backend={backend} loopy={loopy} />
          </details>
        ) : <StartForm projects={free} home={home} backend={backend} loopy={loopy} />)}
        {!free.length && !active.length && (
          <section className="empty">
            <h2>No projects yet</h2>
            <p>Add a project folder to Loopy on your laptop. It shows up here by itself.</p>
          </section>
        )}
      </div>
      <section className="past">
        <h2>Past runs</h2>
        {past.length ? <ul>{past.map((run) => <PastRun key={run.id} run={run} name={name(run)} now={now} />)}</ul>
          : <p className="soft">Nothing yet. Reports land here when a run ends.</p>}
      </section>
    </div>
  );
}

function StartForm({ projects, home, backend, loopy }: { projects: Project[]; home: HomeData; backend: Backend; loopy: Loopy }) {
  const [picked, setPicked] = useState('');
  const [time, setTime] = useState(TIMES[1]!);
  const { busy, error, go } = useAction();
  const project = projects.find((p) => p.id === picked) ?? projects[0]!;
  const off = laptopState(home.workers.find((w) => w.id === project.worker_id), loopy.now, loopy.checkedAt) === 'off';

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void go(async () => {
      try {
        await backend.startRun({ project_id: project.id, ...time });
      } finally {
        await loopy.refresh(); // also after "already running", to show that run
      }
    });
  };
  return (
    <form className="hero" onSubmit={submit}>
      <Track part={time.minutes / 480}>
        <strong>{duration(time.minutes)}</strong>
        <span>at most</span>
      </Track>
      <label className="pick">Project
        <select value={project.id} onChange={(e) => setPicked(e.target.value)}>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <fieldset>
        <legend>Time</legend>
        <div className="times">
          {TIMES.map((t) => (
            <label key={t.minutes}>
              <input type="radio" name="time" checked={t === time} onChange={() => setTime(t)} />
              <span>{duration(t.minutes)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {off && <p className="hero-note">Your laptop is off or asleep. You can still press Start: the run waits and starts when the laptop is back.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button big" disabled={busy}>{busy ? 'Starting' : 'Start'}</button>
    </form>
  );
}

function PushNudge() {
  const [state, setState] = useState<PushState>();
  useEffect(() => { pushState().then(setState, () => {}); }, []);
  if (state !== 'off' && state !== 'needs-install') return null;
  return <a className="nudge" href="#/settings">Get a notification when it ends <span aria-hidden="true">›</span></a>;
}

function PastRun({ run, name, now }: { run: Run; name: string; now: number }) {
  const proven = count(run, 'proven');
  const fakes = count(run, 'fake-test');
  const how = { finished: '', 'time-up': 'Time was up', 'you-stopped': 'Stopped', 'laptop-closed': 'Closed on the laptop', failed: 'Failed' }[endingOf(run)];
  return (
    <li>
      <a href={`#/run/${run.id}`}>
        <span className="past-name">{name}</span>
        <span className={proven || fakes ? 'proven-count' : 'soft'}>{proven ? `${proven} proven` : fakes ? plural(fakes, 'fake test') : run.findings.length ? '0 proven' : run.status === 'failed' ? 'No results' : 'Nothing found'}</span>
        <span className="soft past-when">{ago(run.finished_at ?? run.requested_at, now)}{how && ` · ${how}`}</span>
      </a>
    </li>
  );
}
