# Architecture

The whole product on one page: who uses it, every part that runs, where data lives, the outside services it
depends on, and who keeps it running. Solid boxes exist in the code today; **dashed boxes are missing** and are
listed under "Gaps" below.

```mermaid
flowchart TB
  %% ---------- People ----------
  trader(("Trader"))
  admin(("Administrator<br/>(emails in ADMIN_EMAILS)"))

  %% ---------- Trader's own devices ----------
  subgraph DEVICES["Trader's devices"]
    browser["Web app in any browser<br/>PC, phone, tablet"]
    webllm["In-browser model (optional)<br/>browser-model.ts, WebGPU"]
    ea["MetaTrader 4/5 add-on<br/>JournalSync.mq5 / .mq4<br/>read-only: trades + daily prices"]
  end

  %% ---------- Edge ----------
  caddy["HTTPS proxy<br/>Caddy"]
  proxy["Request guard<br/>proxy.ts: session check, CSP"]

  %% ---------- App server ----------
  subgraph APP["App server (Next.js, Docker)"]
    direction TB

    subgraph JOURNAL["Trade journal"]
      journalUI["Journal, trade editor, day view<br/>journal/, TradeForm.tsx"]
      importUI["Import dialog<br/>ImportDialog.tsx"]
      tradesAPI["Trades API<br/>trades/: edit, bulk, delete, export"]
      importAPI["Import API + processing<br/>imports/, import/service.ts"]
      csv["CSV mapping<br/>csv.ts"]
      ingest["MT5 ingest API<br/>ingest/mt5, mt5/connector.ts"]
      accountsUI["Accounts + MT5 status<br/>accounts/, mt5/"]
      journalRepo["Journal repository<br/>repo/journal.ts"]
      attach["Attachments<br/>attachments.ts, storage.ts"]
    end

    subgraph ANALYSIS["Analysis and planning"]
      analytics["Analytics + patterns<br/>analytics/, patterns/"]
      metrics["Performance metrics<br/>metrics.ts"]
      calendar["P&L calendar<br/>calendar/"]
      replay["Trade replay + backtests<br/>replay/, backtest/"]
      progress["Goals and challenges<br/>progress.ts"]
      playbooks["Playbooks, routine, reviews<br/>playbooks/, routine/, reviews/"]
      notebook["Notebook<br/>notes/"]
      extras["Expenses, missed trades,<br/>tag rules, reconcile"]
    end

    subgraph MARKET["Market context"]
      marketUI["Market page<br/>market/, Positioning.tsx"]
      scores["Scores: COT, macro, carry,<br/>seasonality, trend, top setups<br/>positioning.ts, macro.ts, carry.ts"]
      history["Score history<br/>score-history.ts"]
      prices["Prices<br/>prices.ts, user-bars.ts, ecb.ts"]
      news["News + economic calendar<br/>news/, news.ts, events/"]
      tv["Live chart (TradingView frame)"]
    end

    subgraph COACH["AI Coach"]
      coachUI["Coach chat, memory, model<br/>jarvis/, useJarvisChat.ts"]
      chatAPI["Chat API<br/>jarvis/chat/route.ts<br/>limits: 30/min, 500/day"]
      pipeline["Coach pipeline<br/>pipeline.ts: guard → mask →<br/>retrieve → cache → gateway →<br/>output checks → trace"]
      guard["Input guard, PII masking,<br/>output checks<br/>guard/"]
      rag["Retrieval (RAG)<br/>rag.ts: chunks, MiniLM, pgvector,<br/>help + guides, daily re-index"]
      cache["Answer cache<br/>cache.ts: exact + similar"]
      gateway["Model gateway<br/>gateway.ts: timeout, retry,<br/>breaker, fallback"]
      traces["Traces<br/>trace.ts → Admin → AI cost"]
      context["Coach context<br/>context.ts, prompt.ts"]
      registry["AI providers + keys<br/>registry.ts, key.ts"]
      voiceAPI["Voice API<br/>voice/, voice.ts"]
    end

    subgraph PLATFORM["Shared platform"]
      auth["Sign-in, sessions, recovery<br/>auth.ts"]
      http["Input checks<br/>http.ts"]
      settings["User settings<br/>repo/settings.ts"]
      crypto["Key encryption<br/>crypto.ts"]
      email["Email<br/>email.ts"]
      audit["Audit log<br/>repo/audit.ts,<br/>Admin → Admin activity"]
      activity["Activity + notifications<br/>activity/, notifications/"]
      yourdata["Your data: export + delete account<br/>data/, auth/account"]
      health["Health check<br/>api/health"]
      errlog["Error log lines<br/>instrumentation.ts"]
    end

    subgraph ADMINUI["Admin (Settings tabs, admins only)"]
      adminSignups["New accounts on/off<br/>signups/"]
      adminKey["Share site AI key on/off"]
      adminMarket["Market data key (FRED)"]
      adminVoice["Coach voice approval"]
      adminEarly["Early-access requests"]
      adminUsers["Users list: suspend, delete,<br/>reset, usage per user"]
      adminStatus["System status: database, email,<br/>voice, AI key, market feeds<br/>status.ts, checked every 15 min,<br/>emails admins on change"]
      adminCost["AI cost: shared-key spend<br/>by day, account, model,<br/>message limits, monthly<br/>budget that pauses the key<br/>ai/usage.ts"]
    end
  end

  %% ---------- Other workers ----------
  voice["Voice service (Python)<br/>services/voice/app.py"]
  db[("Postgres<br/>db.ts, migrations")]
  bucket[("File bucket (S3 / R2)<br/>uploads, attachments")]

  subgraph OPS["Operations (GitHub)"]
    ci["CI: lint, types, tests,<br/>image, browser tests<br/>ci.yml"]
    backup["Nightly encrypted DB backup<br/>+ restore test, 30 days<br/>backup.yml"]
    voiceci["Voice service build<br/>voice.yml"]
    uptime["Uptime: UptimeRobot every 5 min<br/>+ monitor.yml every 6 h<br/>(pings /api/health)"]
    errors["Error tracking: server + signed-in<br/>browsers, grouped, counted,<br/>emailed when new or growing<br/>errors.ts, Admin → Errors"]
      end

  %% ---------- Outside services ----------
  subgraph EXT["Outside services"]
    ai["AI: Anthropic, Gemini, Groq"]
    data["Market data: CFTC, FRED,<br/>DBnomics, ECB/Frankfurter, FMP"]
    resend["Resend (email)"]
    hf["Hugging Face<br/>(in-browser model files)"]
    tvx["TradingView"]
  end

  %% ---------- Flows ----------
  trader --> browser
  trader --> ea
  admin --> browser
  browser --> caddy --> proxy
  ea -->|"posts trades + bars"| caddy
  proxy --> journalUI & importUI & accountsUI & analytics & calendar & replay & progress & playbooks & notebook & extras & marketUI & news & coachUI & ADMINUI
  proxy --> ingest

  importUI --> importAPI --> csv
  importAPI --> journalRepo
  importAPI --> attach
  journalUI --> tradesAPI --> journalRepo
  ingest --> journalRepo
  ingest --> prices
  attach --> bucket

  analytics --> metrics --> journalRepo
  calendar --> journalRepo
  replay --> journalRepo
  replay --> prices

  marketUI --> scores --> prices
  scores --> history
  marketUI --> tv --> tvx
  scores -->|"fetched at most daily"| data
  news --> data

  coachUI --> chatAPI
  chatAPI --> pipeline
  pipeline --> guard & cache & traces
  pipeline --> rag --> journalRepo
  pipeline --> context --> metrics
  pipeline --> gateway --> registry --> ai
  coachUI -.->|"if chosen"| webllm -.-> hf
  coachUI --> voiceAPI --> voice

  journalRepo --> db
  history --> db
  settings --> db
  auth --> db
  audit --> db
  registry --> crypto
  auth --> email --> resend
  yourdata --> db
  yourdata --> bucket

  ADMINUI --> settings
  adminStatus -.-> health
  adminStatus -->|"reads last run (GitHub API)"| backup

  ci -->|"builds image"| APP
  backup --> db
  voiceci --> voice
  uptime --> health
  errors --> errlog

  classDef missing stroke-dasharray: 5 5,stroke:#b4232a,color:#b4232a;
```

## The coach pipeline

Every coach message goes through `src/lib/server/ai/pipeline.ts`, in this order:

1. **Input guard** (`guard/input.ts`): strips hidden characters, blocks prompt injection (scored rules), and answers
   out-of-scope questions (trade calls, price predictions, medical, legal, other accounts) with a polite refusal in the
   question's language, without calling a model.
2. **Masking** (`guard/pii.ts`): emails, phone numbers, cards, IBANs, ID numbers, IPs, account logins and secrets in
   the question, the records and the history become placeholders like `[EMAIL_1]` before anything reaches a model.
   Placeholders are never filled back in.
3. **Retrieval** (`rag.ts`): the account's records plus the shared help pages (`content/help`) and guides
   (`content/kb`), split into chunks, embedded with MiniLM on the server and searched with pgvector and full-text
   search together. Changed chunks are re-embedded on each question and by a daily job.
4. **Cache** (`cache.ts`): the same question, or one with nearly the same meaning (cosine ≥ 0.96), over the same
   records, prompt version and model, gets the stored answer. Per account, 7 days, 200 answers each.
5. **Gateway** (`gateway.ts`): first-token timeout, up to 2 retries with backoff before the first token, a circuit
   breaker per model kept in the database (5 failures in 60 s opens it for 30 s), then a cheaper model of the same
   provider and the other configured providers. The user is told when a fallback answered.
6. **Output checks** (`guard/output.ts`): schema, personal data, invented trade citations, trade instructions, prompt
   leaks and the reply's language. A broken reply gets one rewrite, then a safe message; the client swaps the streamed
   text for it.
7. **Trace** (`trace.ts`): one `ai_traces` row per request with stage timings, tokens, cost, cache and guard outcomes,
   never the conversation. *Admin → AI cost → AI pipeline* reads them; prompt samples (masked, 7 days) are off unless
   an admin turns them on.

**Evals** (`evals/run.ts`) run the whole pipeline against a seeded journal: answers from the trader's own rules and
the right trade, refusals, the question's language, no personal data, injection, cache, fallback. `npm run evals` uses
a scripted model and blocks every push in CI; `npm run evals:live` uses the real model with a judge, from the
*Evals (live model)* workflow.

## Who controls what

| Question | Today | Gap |
|---|---|---|
| **Who owns a trader's data?** | The trader. Every record is scoped to their account; they can export it and delete their account (`/api/data`, `/api/auth/account`). Tests check one user never sees another's data. | Nothing written down yet: a data-retention policy (how long deleted accounts stay in backups). |
| **What can an administrator do?** | Find, suspend, delete and send resets to accounts; turn new sign-ups on or off, share the site's AI key, set the FRED key, approve the coach voice, read early-access requests. Every action is in the audit log, which admins read under *Admin → Admin activity*. Admins are the emails in `ADMIN_EMAILS`, once the account has confirmed its email. Their tools are in the admin portal at `/admin`, which anyone else gets a "page not found" for. | — |
| **Can an admin read a trader's journal?** | No. There is no admin screen for it, which is intentional for private trading history. | Decide the support rule: read access only with the trader's consent, and every such access in the audit log. |
| **Who checks everything is working?** | CI on every change; nightly backup that also test-restores; the app checks every part every 15 minutes and emails admins when one breaks or recovers; UptimeRobot pings `/api/health` every 5 minutes. Errors on the server and in signed-in browsers are grouped and emailed. | Errors on signed-out pages (website, sign-in) aren't collected. |
| **Who pays for and limits AI use?** | Accounts on the shared key are held to message limits an admin sets under *Admin → AI cost* (30 a minute and 500 a day to start). The same section shows the estimated spend by day, account and model, and takes a monthly budget: admins are emailed at 80%, and at 100% the shared key pauses for everyone on it, admins included, until next month or a higher budget. Own keys and the free providers are never limited. | Spend is estimated from list prices; replies already streaming when the budget runs out still finish, so the bill can go slightly over. |

## Gaps (dashed in the diagram)

Built: the users list, the system status page (which also watches the market-data feeds), the AI cost view, and uptime
monitoring, server error tracking, the nightly backup's result on the status page, the AI budget with its pause at 100%, adjustable message limits, browser errors from signed-in users, and an admin activity log. Nothing from the original list is missing.

Known limits: errors on the signed-out pages (website, sign-in) aren't collected, so nobody can flood the
table anonymously; and the budget pause can overshoot by the replies already streaming when it's reached.
