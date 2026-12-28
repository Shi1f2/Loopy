import { useEffect, useState } from 'react';
import { backend } from './data/index.ts';
import type { Backend } from './data/types.ts';
import { Home } from './screens/Home.tsx';
import { Report } from './screens/Report.tsx';
import { Settings } from './screens/Settings.tsx';
import { SignIn } from './screens/SignIn.tsx';
import { Logo } from './ui.tsx';
import { useLoopy } from './useLoopy.ts';

/** Addresses are #/, #/run/<id> and #/settings, so any plain file host works. */
function useRoute() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const change = () => setHash(location.hash);
    addEventListener('hashchange', change);
    return () => removeEventListener('hashchange', change);
  }, []);
  const runId = /^#\/run\/([\w-]+)$/.exec(hash)?.[1] ?? null;
  return { runId, settings: hash === '#/settings' };
}

export function App() {
  const [email, setEmail] = useState<string | null>();
  useEffect(() => backend?.onUser(setEmail), []);

  if (!backend) {
    return (
      <main className="page narrow">
        <Logo />
        <h1>Not set up yet</h1>
        <p>This copy of Loopy was built without its settings. Build it again with <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_KEY</code>.</p>
      </main>
    );
  }
  if (email === undefined) return null; // known within moments
  return email === null ? <SignIn backend={backend} /> : <SignedIn backend={backend} email={email} />;
}

function SignedIn({ backend, email }: { backend: Backend; email: string }) {
  const { runId, settings } = useRoute();
  const loopy = useLoopy(backend, runId);
  const screen = runId ?? (settings ? 'settings' : 'home');

  useEffect(() => {
    scrollTo(0, 0);
    document.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
  }, [screen]);

  return (
    <>
      {!loopy.online ? <p className="banner" role="status">No internet. {loopy.home ? 'This may be out of date.' : ''}</p>
        : loopy.error && loopy.home ? <p className="banner" role="status">{loopy.error} This may be out of date.</p> : null}
      {runId ? <Report key={runId} backend={backend} loopy={loopy} />
        : settings ? <Settings backend={backend} email={email} />
        : <Home backend={backend} loopy={loopy} />}
    </>
  );
}
