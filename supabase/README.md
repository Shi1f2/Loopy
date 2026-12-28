# Database setup

One Supabase project, one account. The phone page and the worker both sign in as that account.

Steps marked **(unverified)** were not found in Supabase's docs in December 2026; the wording on screen may differ.

1. **Create a project** at [supabase.com/dashboard](https://supabase.com/dashboard). Keep the database password somewhere safe; Loopy never needs it.

2. **Close sign-ups first.** Go to **Authentication > Sign In / Providers**. Turn off **Allow new users to sign up**, and check that **Allow anonymous sign-ins** is off. Leave the Email provider on. Save.
   With sign-ups on, a stranger could make an account and fill your database, though still not see your rows.

3. **Create the tables.** Open the **SQL Editor**, paste all of `migrations/0001_init.sql`, and run it once. A second run fails with "already exists"; that is harmless.
   Command-line alternative, from the repo root: `supabase login`, `supabase link`, then `supabase db push --remote` ([docs](https://supabase.com/docs/guides/deployment/database-migrations)). Older versions of the tool do not know `--remote` and may ask for `supabase init` first **(unverified)**. Use one way, not both.

4. **Create your account.** Go to **Authentication > Users > Add user**, choose **Create new user**, enter an email and a long, unique password, and tick **Auto Confirm User** **(the last two labels are unverified)**. Anyone with this password can read the findings and start reviews on your laptop.

5. **Copy the address and key.** Click **Connect** at the top of the project, or go to **Settings > API Keys**.
   - The project URL looks like `https://<id>.supabase.co`.
   - The publishable key starts with `sb_publishable_`. It is safe to have in the page.
   - Never use the secret key (`sb_secret_...`) or the old `service_role` key. They skip every rule in this database.

   The page takes them as `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY`. The worker keeps its settings in `loopy.config.json`.

6. **Check it.** Open **Database > Security Advisor**; it should not report a table without row level security. Then try to sign up with another email, using your URL and key. It must be refused:

   ```sh
   curl -X POST "$URL/auth/v1/signup" -H "apikey: $KEY" -H "Content-Type: application/json" -d '{"email":"someone@example.com","password":"a-long-test-password"}'
   ```

## Tests

They run on a small database inside Node; no Docker and no Supabase project.

```sh
cd supabase/tests
npm install
npm test
```
