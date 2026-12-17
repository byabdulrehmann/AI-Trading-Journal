# Deploying

How the journal runs in production, how to ship a change, and how to recover. Every setting is described in
`.env.example`; this page says which ones each environment needs and in what order things happen.

## Environments

| | Where | Database | Files | Purpose |
|---|---|---|---|---|
| **Development** | GitHub Codespaces (`.devcontainer/`) | PGlite in `~/.trading-journal-dev` | Local folder | Writing and testing code |
| **Staging** | A second copy of production, on its own domain | Its own Postgres | Its own bucket | Trying a release with real services before users see it |
| **Production** | One server with Docker (e.g. Oracle Cloud Always Free) | Managed Postgres (e.g. Neon) | S3-compatible bucket (e.g. Cloudflare R2) | Real users |

Staging and production never share a database, a bucket or keys.

## What production needs

The server refuses to start when any of these is missing, so a bad configuration stops the deploy instead of the
first user who needs it:

| Variable | What |
|---|---|
| `DATABASE_URL` | Postgres connection string. The database needs the **pgvector** extension (Neon has it; the compose file's `pgvector/pgvector:pg17` image has it). The first start runs `CREATE EXTENSION vector`, which needs a role allowed to create extensions (Neon's default owner role is). |
| `ENCRYPTION_KEY` | 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts the API keys users store. **Keep a copy in your password manager**: losing it makes those keys unreadable. Moving the old journal over: use the contents of its old `master.key`. |
| `S3_BUCKET`, `S3_ENDPOINT`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION` | Uploads and imported statements (R2: region `auto`) |
| `SITE_URL` | The public address, e.g. `https://app.example.com` |
| `RESEND_API_KEY`, `EMAIL_FROM` | Account emails |
| `MARKET_DATA_API_KEY` | Prices and the calendar. **FMP's standard plans are personal-use only: get its commercial licence first.** |

Also set `ADMIN_EMAILS`, and behind the `https` service: `APP_HTTPS=1`, `APP_TRUST_PROXY=1`, `SITE_DOMAIN`
(the bare host name, e.g. `app.example.com`) and `APP_ALLOWED_HOSTS` (the same host name). Optional:
`ANTHROPIC_API_KEY`, `VOICE_SERVICE_URL` with `VOICE_SERVICE_TOKEN`, `NEXT_PUBLIC_BRAND_NAME`.

Secrets live only in the server's `.env` (readable by its owner alone: `chmod 600 .env`), in Codespaces secrets and in
GitHub Actions secrets. Never in git, chat, tickets or screenshots.

## First deploy

1. **Accounts** (yours): Neon (database), Cloudflare R2 (bucket + an API token scoped to that bucket), Resend (verify
   the sending domain), Oracle Cloud (an Always Free Ampere VM, Ubuntu), a domain, and the market-data licence.
2. **DNS**: point the domain's `A` record at the server's public IP. Open ports 80 and 443 in the cloud firewall
   (Oracle: the subnet's security list *and* the VM's own firewall).
3. **Server**: install Docker, then
   ```sh
   git clone https://github.com/<you>/AI-Trading-Journal.git journal && cd journal
   cp .env.example .env && chmod 600 .env   # fill it in
   docker compose --profile https up -d --build      # add --profile voice for the coach's voice
   ```
4. **Check**: `curl https://<domain>/api/health` answers `{"ok":true}`. Sign up with an address in `ADMIN_EMAILS`, then click the confirmation email: admin rights start only once the address is confirmed, so nobody can claim them by signing up first.
5. **Uptime and alerts**:
   - The app checks itself every 15 minutes: database, email, voice, AI key and every market-data feed (refreshing
     the feeds as it goes). It emails everyone in `ADMIN_EMAILS` once when a part stops working and once when it works
     again. Every check is under *Admin → System status*. Nothing to set up beyond `ADMIN_EMAILS` and email.
   - Whether the whole site is up has to be watched from outside, because a stopped server can't send email. Make a
     free [UptimeRobot](https://uptimerobot.com) account (its free plan allows commercial use) and add one monitor:
     type **HTTP(s)**, URL `https://<domain>/api/health`, every **5 minutes**, alert by email to every administrator.
     `/api/health` answers 503 when the database is unreachable, so that counts as down too.
   - As a backstop in case the uptime service itself stops, add the repository secret `MONITOR_URL`
     (`https://<domain>`): the *Monitor* workflow pings the site every 6 hours, and GitHub emails you if it fails.
6. **Backups**: add `BACKUP_DATABASE_URL` and `BACKUP_PASSPHRASE` as repository secrets, run
   *Actions → Database backup → Run workflow* once, and confirm it ends green with your row counts.
   To see each night's result under *Admin → System status*, and be emailed when one fails or none ran for 36
   hours: on GitHub, *Settings → Developer settings → Fine-grained tokens*, make a token for this repository only with
   **Actions: Read-only** and nothing else, and put it in `.env` as `GITHUB_STATUS_TOKEN`, with
   `GITHUB_REPOSITORY=<owner>/<repository>`. Restart the app.

## Shipping a change

1. Work on a branch; push. **CI** (`.github/workflows/ci.yml`) runs lint, types, unit tests, every browser test against
   Postgres, and builds the image and checks it starts. Merge only when it's green.
2. Deploy to staging, try the change there, then production:
   ```sh
   git pull && docker compose --profile https up -d --build
   ```
3. **Migrations run themselves** when the new version starts, before it takes requests, under a database lock, so two
   servers starting at once can't both run them. They only move forward: before a release that adds one, run the
   backup workflow by hand.
4. **Rolling back**: `git checkout <previous tag> && docker compose --profile https up -d --build`. If the release
   had a migration, the old code may not understand the new schema: restore the backup taken before it instead.

**Coach evals before a ship**: run *Actions → Evals (live model) → Run workflow*. It needs the repository secret
`ANTHROPIC_API_KEY` (a key for the evals, kept apart from production's), costs a few cents a run, and fails below a
90% pass rate. The scripted evals already ran in CI.

**Coach guides**: put Markdown files in `content/kb/` (see its README) and deploy. The daily job indexes new and
changed pages; nothing else to do.

Tag each production release (`git tag v1.2.0 && git push --tags`) so there's always a known version to return to.

## Logs and errors

- Server errors are one JSON line each on the app's output (`docker compose logs app`): time, route, error and the
  digest shown on the user's error page. They never contain query strings, headers, cookies or bodies.
- `/api/health` answers 503 when the database is unreachable; the uptime service and the Monitor workflow use it.
- The scheduled status check logs `[status] scheduled check failed: …` when a round fails; the next round tries again.
- Sentry or another error service can be added later through `onRequestError` in `src/instrumentation.ts`.

## Backups and restoring

- **Neon** keeps its own short history (point-in-time restore; the window depends on the plan).
- **The backup workflow** (`.github/workflows/backup.yml`) runs daily: dumps the database, **restores it into a
  scratch Postgres and counts users and trades** (a backup is only trusted once restored), encrypts it with
  `BACKUP_PASSPHRASE` and keeps it 30 days as an artifact of this private repository.
- **Restore** (to a new database first, never straight over production):
  ```sh
  gpg --decrypt journal-YYYY-MM-DD.dump.gpg > journal.dump
  pg_restore --no-owner --exit-on-error -d "<new DATABASE_URL>" journal.dump
  ```
  Point a staging copy at it, check it, then switch production's `DATABASE_URL`.
- **Drill**: once a quarter, do the restore above for real and time it.
- **A self-hosted database** (for example Postgres in Docker on one computer) has no backup workflow. Set
  `LOCAL_BACKUP_DIR` to a folder outside the project, and `PG_BIN` to the folder holding `pg_dump` and `pg_restore`
  when they aren't on `PATH`. The server then dumps the database there once a day, reads each dump back with
  `pg_restore --list` before it counts, keeps the newest 14, and shows the result as the backup row on System status.
  Restore one into a new database, never over the live one:
  ```sh
  docker exec journal-db psql -U journal -d postgres -c "CREATE DATABASE restored"
  docker exec -i journal-db pg_restore --no-owner --exit-on-error -U journal -d restored < journal-YYYY-MM-DDTHH-MM.dump
  ```
  Check it, then point `DATABASE_URL` at `restored`.

## Rotating keys

| Key | How | Effect |
|---|---|---|
| Database password | New password in Neon → `.env` + `BACKUP_DATABASE_URL` → restart | None |
| R2 token, Resend key, market-data key, `VOICE_SERVICE_TOKEN` | Create the new one, update `.env`, restart, delete the old one | None |
| `ENCRYPTION_KEY` | Only if it leaked: new key in `.env`, restart | Every stored user API key becomes unreadable: users enter theirs again |
| `BACKUP_PASSPHRASE` | New secret | Older backups still need the old passphrase: keep it until they expire |
| `GITHUB_STATUS_TOKEN` | Make a new fine-grained token, update `.env`, restart, delete the old one. It expires: GitHub emails you first | Until then the backup row says GitHub refused the token |

After a suspected leak: rotate first, then look for how it happened.

## Moving the old local journal (once)

The old SQLite journal (`data/kestrel.db`) moves into Postgres with a script that only reads it:

```sh
DATABASE_URL=<target> ENCRYPTION_KEY=<contents of the old master.key> \
  node --import ./scripts/ts-resolve.mjs scripts/move-to-postgres.ts --from data/kestrel.db
```

The target must have no users yet. Compare the counts it prints with the old file's, sign in, and check your trades
before deleting anything local.
