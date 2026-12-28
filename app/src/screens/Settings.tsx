import { useEffect, useState } from 'react';
import type { Backend } from '../data/types.ts';
import { type PushState, pushState, turnOffPush, turnOnPush } from '../push.ts';
import { TopBar, useAction } from '../ui.tsx';

export function Settings({ backend, email }: { backend: Backend; email: string }) {
  const [push, setPush] = useState<PushState>();
  const change = useAction();
  const leave = useAction();

  useEffect(() => {
    document.title = 'Settings · Loopy';
    void change.go(async () => setPush(await pushState()));
  }, []);

  return (
    <main className="page narrow">
      <TopBar title="Settings" />
      <section className="group">
        <h2>Notifications</h2>
        {push === 'on' && <p>On. This device gets a message when a run ends.</p>}
        {push === 'off' && <p>Get a message on this device when a run ends.</p>}
        {push === 'needs-install' && (
          <>
            <p>On iPhone and iPad this works only from the Home Screen. Do this once, in Safari:</p>
            <ol>
              <li>Tap the Share button.</li>
              <li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
              <li>Open Loopy from its new icon and come back to this page.</li>
            </ol>
          </>
        )}
        {push === 'blocked' && <p>Notifications for Loopy are blocked. Allow them in this device's settings, then come back.</p>}
        {push === 'unsupported' && <p>Notifications don't work in this browser.</p>}
        {(push === 'off' || push === 'on') && (
          <button type="button" className={push === 'on' ? 'button quiet' : 'button'} disabled={change.busy}
            onClick={() => change.go(async () => setPush(await (push === 'on' ? turnOffPush() : turnOnPush())))}>
            {push === 'on' ? 'Turn off' : 'Turn on'}
          </button>
        )}
        {change.error && <p className="error" role="alert">{change.error}</p>}
      </section>
      <section className="group">
        <h2>Account</h2>
        <p className="account">{email}</p>
        <button type="button" className="button quiet" disabled={leave.busy} onClick={() => leave.go(async () => {
          await turnOffPush().catch(console.error); // a signed-out phone should stay quiet
          await backend.signOut();
          location.hash = '#/';
        })}>Sign out</button>
        <p className="soft">Your laptop stays signed in, and runs keep going.</p>
        {leave.error && <p className="error" role="alert">{leave.error}</p>}
      </section>
    </main>
  );
}
