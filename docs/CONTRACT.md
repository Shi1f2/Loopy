# How the parts fit together

    phone page (app/)  <-->  Supabase (supabase/)  <-->  worker (worker/)  -->  review engine (src/)

The database schema in `supabase/migrations/0001_init.sql` is the contract. The page and the worker never talk directly, and the worker opens no ports: it only makes outgoing connections.

## Sign-in
One account, made by hand in Supabase; public sign-up is off. Page and worker both sign in with email + password and use only the public (publishable) key. The service-role key is never used anywhere. (Magic links are avoided: on iPhone they open in Safari, not the installed app.)

## Starting and stopping
1. Page inserts a `runs` row: `project_id`, `minutes`, `max_proofs`. It starts as `queued`. A second active run for the same project is refused by the database (error code 23505).
2. Worker claims it: update to `running`, `started_at`, only where `status = 'queued'`. One run at a time, oldest first, only for its own projects.
3. To stop, the page sets `stop_requested = true`. A queued run becomes `stopped` by whichever side handles it first; a running one is aborted by the worker, which then writes `stopped`.
4. Worker ends every run as `finished`, `stopped` or `failed`, with `finished_at`. Reaching the time limit counts as `finished`, with a problem line. `stopped` without `stop_requested` means the worker was closed on the laptop.
5. While running, the worker sets `heartbeat_at` every 20 s, and `workers.last_seen` every 20 s even when idle. The page calls a worker offline after 60 s without `last_seen`.
6. On start, the worker marks its own leftover `running` runs as `failed` with a problem line saying the worker restarted.

## Findings
Upserted on `(run_id, position)`; position is the index in the engine's `findings` array. All text in a finding was written by an AI that read untrusted code: always show it as plain text, never as HTML or a live link.

## Notifications
Web Push. Payload JSON: `{ "title": string, "body": string, "runId": uuid }`. Sent by the worker when a run ends. No code or finding titles in the payload, only counts and the project name. Subscriptions answering 404 or 410 are deleted.

## Settings
Page (build time): `VITE_SUPABASE_URL`, `VITE_SUPABASE_KEY`, `VITE_VAPID_PUBLIC_KEY`, and `VITE_DEMO=1` for made-up data with no server.
Worker: `loopy.config.json` (git-ignored) in the repo root.
