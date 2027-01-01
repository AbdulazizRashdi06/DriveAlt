# DriveAlt

The Year 2 batch drive (CS / CYS / AI, GUtech) as a web app. Students ask a bot for slides, past papers, quizzes, exercises and labs, and get back **screenshots of the real pages**: never typed-out content, and never typed-out answers (answers come as screenshots from the file).

- **Chat:** ask in plain words ("past paper questions on queue rear counting in DS", "Quiz 3 from last year", "where did we cover AVL trees?").
  - The bot figures out course, type and year itself. It only asks when something is truly ambiguous.
  - Results are question crops or full slides, each with its source (course, file, year, page, question number) and tags. A question crop shows the question as it is on the paper, including any answer written there.
  - Requests for whole files or full past papers can return distinct full-file cards with open and download actions. Topic-question requests can return crops instead.
  - Ask it for an answer, hint or check and it won't type anything: it blames Abdulaziz and shows the question crop or page from the file instead.
- **Viewer:** zoom, flip through results with ← / →, open the full page or the original file at that page, save.
- **Browse:** the Drive's Year 2 tree:
  - Semester 1 is grouped into AI / ALL / CS & CYS, then course → type → folders → files → pages.
  - It also has keyword search and tag filters.
- **Sign-in is optional:** students sign in with a 6-digit code sent to their uni email, or press **Continue as a guest**. Guests can browse, open files and chat; saving and reporting need a uni ID. Guest chat is limited per IP (`Auth:GuestChatPerHour`, default 30) and for all guests together (`Auth:GuestChatPerDay`, default 1000). `Auth:GuestAccess=false` turns guest mode off (and ends guest sessions); `Auth:GuestChat=false` keeps guests to browsing. Signing in from a guest session keeps the guest's chats.
- **Saved:** bookmarked crops grouped by course, downloadable one by one or as a ZIP.
- **Student conversations** is a read-only page under Account and People & reports. Only uploaders listed in the server's `Auth:Uploaders` configuration (`UPLOADERS` on deploy) can open it. Promoting an uploader in the app does not grant this access. Search by university ID, select a student and switch between their chats. Today and the date picker use each message's time in Muscat. All dates shows the full saved thread. Guest and uploader accounts are excluded. Guest chats that transfer to a student account on sign-in become part of that account's history.
- **Report a problem:** students can flag a clipped crop, wrong course/label, missing or unreadable page, or irrelevant result from the viewer or original page, with an optional note. Uploaders review open/resolved reports in Account → People & reports and jump straight to Inspect to fix them. Reports stay separate from searchable material and are never sent to AI.
- **Upload** (uploaders):
  - PDF / PPTX / PPT / DOCX / photos, several at once, with an option to combine photos of one paper.
  - The course and type are pre-filled (from the file name, then an AI look at page 1). Uploaders confirm them, then a live 5-step pipeline runs.
- **Inspect** (uploaders): the original page next to what the AI understood (summary, text, tags, labelled regions). Uploaders can:
  - redraw, add or delete regions and relabel them;
  - edit text and tags.

  There is no approval step: everything is searchable once processed.

Design: the "Candy pop" handoff (Lilita One + Nunito, candy buttons, mascot, Emil Kowalski motion rules), on both desktop and phone.

## Answers: screenshots yes, typing no

**The rule: answers can be shown, never written.**

1. The page-reading model boxes each question on a page. The box covers everything that belongs to the question on the paper: stem, sub-parts, figures, code, **and any answer, solution or handwriting with it**. Each box is padded by 1.5% of the page on every side (`MaterialAi.BoxPadding`), so a tight box never clips anything. Pages themselves are shown exactly as they are.
2. Crops and pages are never edited: nothing is blacked out, blurred or hidden.
3. The chat model is instructed not to write answers, explain solutions, provide hints or check work. It may show the original page or crop, including answers as they appear on the paper, and writes its own conversational reply.
4. The page-reading model is instructed to leave answers out of page and question text. Historical PDF-text imports may have included solution text; the extent of that historical risk is unverified and is tracked in `HANDOFF.md`.
5. The bot picks results by reference, and the server renders them from the database. It only accepts references its own searches (or earlier messages) returned.
6. The server does not replace or rewrite the chat model's conversational text. The no-written-answers rule is in the model instructions; original paper images are kept intact.
7. The model prepares follow-up lines for held-back results and clarification options with its initial response, so button clicks can use those lines without another model call. Older conversations without prepared lines may require one call the first time.

## Stack

| | |
|---|---|
| API | ASP.NET Core 10, EF Core + Npgsql, background job workers (Postgres `SKIP LOCKED` queue) |
| DB | PostgreSQL 17 + pgvector: full-text search + vector embeddings, merged with reciprocal-rank fusion |
| Files | Originals on disk (`/data`, never modified), LibreOffice (Office → PDF), poppler (PDF → page images, text layer), libheif (HEIC), SkiaSharp (crops, thumbnails) |
| AI | Page reading: batches of up to eight pages with Codex `gpt-6.1-terra` on low through the Zarqa gateway (`Codex:BaseUrl`). Without that gateway, development retains the single-page DeepSeek/Gemini/offline path. Chat bot: DeepSeek (`deepseek-chat`), else Gemini. Search: `gemini-embedding-001` (768-d). |
| Email | Resend: `{uniId}@student.gutech.edu.om` gets a 6-digit code |
| Web | React 19 + Vite + TanStack Query + React Router, pdf.js, react-zoom-pan-pinch; served by the API from `wwwroot` |

**Without configured AI:** page processing can fall back to the PDF text layer and whole-page assessment regions, and search is keyword-only. Chat requires DeepSeek or Gemini; if neither is configured, the UI reports that the AI reply could not be completed.

Useful for development; set the key for real use.

## Terra batch extraction

New uploads and new Drive imports use the same batched visual workflow as the external Terra run when `Codex__BaseUrl` is configured: render originals, extract each PDF text layer as an aid, send up to eight images in page order to `gpt-6.1-terra` on low, validate page IDs/order, actual image dimensions and pixel boxes, then checkpoint each batch in Postgres. Readable slide/notes content is retained even when there are no question regions. Question wording is returned only once by the model and composed into page text by the server. Original images and answers inside crops stay intact; answers are forbidden in every generated text field.

Completed and manually edited pages are reused on retry. A quota/login/configuration error pauses the job; other batch errors retry without marking pages extracted or falling back to offline text. A producer review flag or empty content page is held unread, exposes its original in Inspect and stops automatic retries. Correct the page in Inspect, then use Retry on the upload; corrections are marked extracted so no new model call is needed for those pages. This does not reprocess historical files or release held jobs. Gemini embeddings and the chat model stay unchanged.

Configuration: `Codex__BatchModel=gpt-6.1-terra`, `Codex__BatchReasoningEffort=low`, `Codex__BatchSize=8` (1–8). The deployment workflow uses matching optional GitHub variables `CODEX_BATCH_MODEL`, `CODEX_BATCH_REASONING_EFFORT`, `CODEX_BATCH_SIZE`; defaults are Terra/low/8, independent of the old `CODEX_MODEL` variable.

**Deployment prerequisite:** the shared Zarqa gateway currently accepts four images and forces medium effort. The reviewable [gateway patch](deploy/codex-terra-batches.patch) adds Terra to the default allow-list, accepts eight images, validates request-specific low/medium/high effort, and keeps medium as the default for other callers. It was checked against gateway SHA256 `5da0c724e36f45626f438728030eb357e02c7a45163425c8ad9562bbcc3f607f`. If `CODEX_MODELS` is explicitly set in the gateway container, append `gpt-6.1-terra` while preserving its existing models. First check the live source matches, run `git apply --check` against the Zarqa checkout, apply/review the patch, test with `node --test deploy/codex/gateway.test.mjs`, and rebuild **only** its `codex` service after owner approval. Never use Zarqa's whole deployment script or read the login files/volume. Recheck the gateway health, then deploy DriveAlt. If the live source differs, reconcile it before applying; do not overwrite other changes. Actual live Terra access/performance must be checked after approval; local tests use scripted inference and make no model calls.

## Run locally

Needs .NET 10 SDK, Node 22, PostgreSQL with pgvector, `libreoffice`, `poppler-utils`, and (for HEIC) `libheif-examples`.

```bash
createdb drivealt && psql -d drivealt -c 'CREATE EXTENSION vector'
cd web && npm ci && npm run build          # builds into src/DriveAlt.Api/wwwroot
cd ../src/DriveAlt.Api && dotnet run       # http://localhost:5257 (migrates + seeds courses)
```

In Development:
- the sign-in code is printed in the API log, and also readable at `GET /api/dev/otp/{uniId}`;
- `24-0161` is an uploader (`appsettings.Development.json`).

For frontend work, run `npm run dev` in `web/` (proxies `/api` to :5257).

## Deploy on the Zarqa VPS

### With GitHub Actions (recommended)

`.github/workflows/deploy.yml` runs the tests on every push and pull request. On a push to `main` (or **Run workflow** in the Actions tab) it:
1. builds the Docker image;
2. copies the image to the VPS over SSH;
3. writes the server's `.env` from GitHub Secrets;
4. runs `docker compose up`;
5. waits for `/api/health`.

No keys are stored in the repo or typed on the server.

Add these at **Settings → Secrets and variables → Actions** (https://github.com/AbdulazizRashdi06/DriveAlt/settings/secrets/actions):

| Secret | What |
|---|---|
| `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY` | SSH access to the VPS (private key; the user must be able to run `docker`). `VPS_PORT` if not 22 |
| `RESEND_API_KEY` | Sends the sign-in codes |
| `GEMINI_API_KEY` | Page reading + bot |
| `GOOGLE_API_KEY` | Optional, for the Drive import |

Optional **Variables** (same page, Variables tab):
- `UPLOADERS`: comma-separated uni IDs
- `PUBLIC_URL`
- `APP_PORT` (default 8080)
- `DEPLOY_DIR` (default `~/drivealt`)
- `GEMINI_MODEL`
- `GUEST_ACCESS`, `GUEST_CHAT` (`true`/`false`, default `true`), `GUEST_CHAT_PER_HOUR` (default 30), `GUEST_CHAT_PER_DAY` (default 1000)

The database password and the sign-in secret are not secrets you set: the first deploy generates them on the VPS (`generated.env`) and keeps them. The VPS needs Docker with the compose plugin.

### By hand

```bash
cd deploy
cp .env.example .env        # set Resend__ApiKey, Gemini__ApiKey, uploaders
[ -f generated.env ] || (umask 077; printf 'POSTGRES_PASSWORD=%s\nAuth__OtpSecret=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > generated.env)  # once: Postgres keeps its first password
docker compose --env-file generated.env --env-file .env up -d --build
```

The app listens on `127.0.0.1:8080` and joins the Zarqa stack's `zarqa_default` Docker network as `drivealt`. On the Zarqa VPS, add a block to `/opt/zarqa/deploy/Caddyfile`:

```caddy
drivealt.tryzarqa.com {
	encode zstd gzip
	reverse_proxy drivealt:8080 {
		flush_interval -1    # chat replies stream (Server-Sent Events)
	}
}
```

Behind nginx on the host instead:

```nginx
server {
  server_name drive.tryzarqa.com;
  client_max_body_size 1g;
  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;          # chat replies stream (Server-Sent Events)
  }
}
```

Production refuses to start without `Auth__OtpSecret`. Originals, page images and crops live in the `files` volume, and the database lives in `pgdata`. Back up both.

## Import the Year 2 Google Drive

Uploaders can also use **Account → People & reports → Google Drive sync**. Press **Discover folders** while paused, select individual folders, then enable **Automatic Drive sync**. It checks the public Year 2 folder one minute after the previous check finishes and sends new material through the normal processing queue. An uploader does not need to own a publicly shared folder.

All switches start off, including newly discovered folders. Each folder switch covers only its direct files; subfolders have independent controls. Discovery while paused downloads no material. Stopping sync prevents future imports; processing already queued continues. Existing held jobs are not released. A new photo batch includes only unseen Drive IDs, so adding a photo does not duplicate an older grouped paper. This is an additive sync: source edits, moves or deletions do not replace or delete imported copies. Folder errors and last scan status appear in the panel. `GOOGLE_API_KEY` uses the Drive API when set; otherwise the existing public-folder listing fallback is used. Set `DriveSync__WorkerEnabled=false` only to disable the background scanner (for local test hosts).

The importer walks the public Year 2 folder and maps folder paths to course / type / year / subfolder. For example, `semester 1/ALL/data structures/past papers/midterm/midterm 1` becomes:
- **course:** Data Structures
- **type:** Past paper
- **folder:** `midterm/midterm 1`

Loose photos in one folder become one multi-page file. Videos, ZIPs and GoodNotes files are skipped. It's safe to re-run: files already imported are skipped.

```bash
docker compose exec app dotnet DriveAlt.Api.dll import-drive --dry-run           # preview the mapping
docker compose exec app dotnet DriveAlt.Api.dll import-drive                     # everything (~410 files)
docker compose exec app dotnet DriveAlt.Api.dll import-drive --only "semester 1/ALL/data structures"
```

Without `Google__ApiKey` it reads the public folder view. The running app's workers then process the queue; watch progress in Upload → "Your uploads" (`/api/uploads?all=true`).

## Tests

```bash
dotnet test                      # unit + integration (needs local Postgres with pgvector; DRIVEALT_TEST_PG to override)
cd web && npm test               # Vitest
cd web && node e2e/screens.mjs   # Playwright walkthrough + desktop/phone screenshots against a running dev API
cd web && node e2e/reports.mjs   # report flow against Vite on :5177 with a stand-in API; desktop/phone (no DB or AI calls)
cd web && node e2e/chat-files.mjs # whole-file cards and question viewer against Vite on :5177 with a stand-in API
```

## Layout

```
src/DriveAlt.Api/   Auth, Files, Processing (pipeline, renderer), Ai (Gemini), Search, Chat (model-directed bot),
                    Browse, Inspect, Bookmarks, Admin, Import (Drive), Data (EF, migrations, course seed)
tests/              xUnit tests
web/                React app (screens/, ui/, lib/, styles/app.css design tokens)
deploy/             Dockerfile, docker-compose.yml, .env.example
```
