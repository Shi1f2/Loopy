import type { FormEvent } from 'react';
import { DEMO } from '../data/index.ts';
import type { Backend } from '../data/types.ts';
import { Logo, Track, useAction } from '../ui.tsx';

export function SignIn({ backend }: { backend: Backend }) {
  const { busy, error, go } = useAction();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void go(() => backend.signIn(String(form.get('email')).trim(), String(form.get('password'))));
  };
  return (
    <main className="page narrow signin">
      <div className="hero"><Track part={0.3} runner><Logo /></Track></div>
      <h1>Sign in</h1>
      {DEMO && <p className="soft">This is a demo with made-up data. Any email and password work.</p>}
      <form onSubmit={submit}>
        <label>Email<input name="email" type="email" autoComplete="username" autoCapitalize="none" required /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button" disabled={busy}>{busy ? 'Signing in' : 'Sign in'}</button>
      </form>
    </main>
  );
}
