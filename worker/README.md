# The laptop worker

This program runs on your laptop. It waits until you press Start on your phone, reviews a **copy** of the project, and sends the results to your phone. Your real project is only read, never changed.

## Set up (once)

You need Node 24.2 or newer, Docker Desktop, and Ollama with the model.

1. In the Loopy folder, run `npm install`.
2. Copy `loopy.config.example.json` to `loopy.config.json` and fill it in (see below).
3. Run `npm run worker:login` and type the email and password of your Loopy account. The password is not saved. The sign-in is kept in the `.loopy` folder in your user folder; don't share that file.

## Use

    npm run worker

Leave the window open. To stop the laptop from falling asleep in the meantime:

    npm run worker -- --keep-awake

This changes no Windows settings and ends together with the worker. Closing the lid can still put the laptop to sleep. Plug the charger in for long runs.

Press Ctrl+C to quit. A review that is busy is stopped and marked as stopped. Press Ctrl+C twice to quit at once.

## What goes in `loopy.config.json`

| Setting | What it is |
| --- | --- |
| `supabase.url` | Your Supabase project's address. |
| `supabase.publishableKey` | The **publishable** key. The worker refuses the secret one. |
| `worker.name` | The laptop's name on your phone. A new name shows up as a new laptop. |
| `projects` | One line per project: the name on your phone, then its folder. Use forward slashes: `C:/Users/me/my-app`. |
| `model.url`, `model.name` | Where the AI model runs and what it is called. |
| `model.huntEffort` | How long the model thinks while reading files. `none` is fastest. |
| `model.proveEffort` | The same, while writing the tests that prove a bug. |
| `model.maxTokens` | The longest answer the model may give. |
| `push` | The keys for notifications. Make them once with `npx web-push generate-vapid-keys`. The public key also goes in the phone page's settings. `subject` is `mailto:` plus your email. Leave `push` out if you don't want notifications. |

Restart the worker after changing this file. A project you take out disappears from the start list, but its old reports stay.

## If something is wrong

- **"Signed out"**: run `npm run worker:login` in a second window. The worker carries on by itself.
- **"Already running"**: a worker is open in another window. Only one can run at a time.
- **Bad wifi**: nothing to do. The review goes on and the results are sent when the connection is back.
- **The laptop crashed**: start the worker again. It marks the unfinished run as failed and deletes the leftover copy.

## Tests

`npm run test:worker` takes a few seconds and needs no Docker, model or internet.
