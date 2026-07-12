# Artifact Gateway

Private-first browser for LLM Wiki folders, agent artifacts, and review queues.

Artifact Gateway runs on your own machine, reads only the folders you allowlist, and gives you a compact browser UI for Markdown, HTML, PDFs, images, logs, code, reports, recent files, search results, and queued review items. It is useful when the files live on a laptop, mini, or server and you want to review them from another device through a private Tailscale tailnet.

Version: `v0.2.0`

## Who It Is For

- People keeping an LLM Wiki or generated reports on a private machine.
- Agents that produce HTML previews, Markdown plans, PDFs, logs, diffs, code, or image artifacts.
- Phone, Omnara, Paseo, and local-agent workflows that need a small review queue.
- Tailnet users who want private device-to-device access instead of uploading work to a hosted SaaS.

Artifact Gateway is not a broad public hosting layer. By default it binds to `127.0.0.1`, has no public internet exposure, and serves only configured roots. Public access, when configured separately, should be limited to homepage/setup/help/static routes plus explicit unlisted `/share/*` artifact URLs.

## Quick Start

Prerequisites:

- Node.js 20+
- Tailscale, optional, for private access from another device

On the machine that has the folder you want to browse:

```bash
git clone https://github.com/tmad4000/artifact-gateway.git
cd artifact-gateway
npm install
npm run gateway -- init --root ~/llmwiki --label "LLM Wiki"
npm start
```

Open locally:

```text
http://127.0.0.1:9476/
```

The setup command writes `gateway.config.json` with one narrow allowlisted root. It refuses broad roots such as `~` or `/`.

## Tailnet Access

To reach the gateway from another device on your tailnet:

```bash
tailscale serve --bg --https=9476 http://127.0.0.1:9476
```

Then open:

```text
https://<machine>.<tailnet>.ts.net:9476/
```

Do not expose private app routes such as `/root/*`, `/raw/*`, `/download/*`, `/api/*`, `/review`, `/recent`, `/search`, `/artifacts`, or `/shares` through a public tunnel. Anyone who can access those private routes can read files under the configured roots.

## Setup Details

Create or replace config with:

```bash
npm run gateway -- init --root ~/llmwiki --label "LLM Wiki"
```

Optional stable root ID:

```bash
npm run gateway -- init --root /srv/llmwiki --label "Server Wiki" --id server-wiki
```

Use `--force` only when you intentionally want to replace an existing local config:

```bash
npm run gateway -- init --root ~/LLMWiki --label "LLM Wiki" --force
```

If no config file exists, `npm start` runs in safe setup-only mode. Setup-only mode shows `/setup` and `/about`, but it does not expose file routes. After creating `gateway.config.json`, restart the server.

`gateway.config.json` is ignored by git. You can also point the server at another config file:

```bash
GATEWAY_CONFIG=/path/to/gateway.config.json npm start
```

Minimal config:

```json
{
  "version": "0.2.0",
  "port": 9476,
  "privacyMode": "local-private",
  "roots": [
    {
      "id": "llmwiki",
      "label": "LLM Wiki",
      "path": "~/llmwiki",
      "description": "LLM Wiki files and generated artifacts."
    }
  ]
}
```

Keep root IDs stable if you bookmark pages.

## Two Surfaces: Project Homepage vs My Gateway

One server presents two distinct surfaces:

- **Project homepage** (`/`, `/about`, `/setup`, `/help`) — the generic public-safe surface: what the project is, setup docs, and unlisted `/share/<token>` links. These pages never link into the private console, because a public tunnel intentionally blocks those routes. This is what visitors see on a public domain such as `artifact-gateway.jacobcole.net`.
- **My Gateway** (`/roots` and the private console: `/root/*`, `/recent`, `/search`, `/review`, `/artifacts`, `/shares`) — your personal gateway to your own files. Reach it via `http://127.0.0.1:<port>/roots` on the machine itself or via your tailnet URL from other devices. It is deliberately unreachable through the public domain; to browse your roots from a phone, use the tailnet URL, not the public one.

## App Surfaces

- `/` is the project homepage: setup, docs, and pointers to your private gateway.
- `/roots` is "My Gateway" — the private console entry point listing configured roots and recent registered artifacts.
- `/about` explains the project for new users.
- `/setup` shows config status and copy-paste setup commands.
- `/recent` lists recently modified files under allowlisted roots.
- `/search` searches filenames, paths, and bounded Markdown/text contents.
- `/review` shows queued review items.
- `/artifacts` shows explicitly registered artifacts.
- `/root/<id>` is a folder landing page: title, description, file count, last-updated, breadcrumbs, README/index rendering, sort controls, and a `Share folder unlisted` action. Deeper folders get the same breadcrumb/README treatment.
- Markdown entries in folder listings show friendly titles from frontmatter or the first heading.

## Artifact CLI

Artifacts are recorded in `.gateway/artifacts.json`.

```bash
npm run gateway -- register /path/under/allowlisted/root.md --title "Report title"
npm run gateway -- register /path/file.html --title "Preview" --tags agent,html --source-task task-id --source-agent fable
npm run gateway -- list
```

Registry fields: `title`, `path`, `root_id`, `rel_path`, `kind`, `created_at`, `tags`, `source_project`, `source_task`, `source_agent`, `notes`.

## Unlisted Public Shares

Unlisted shares are recorded separately in `.gateway/public-shares.json`. Each share exposes exactly one file **or one folder** under an allowlisted root through a high-entropy token URL:

```text
https://artifact-gateway.jacobcole.net/share/<token>              # file page, or folder landing page
https://artifact-gateway.jacobcole.net/share/<token>/raw          # file share raw bytes
https://artifact-gateway.jacobcole.net/share/<token>/download     # file share download

https://artifact-gateway.jacobcole.net/share/<token>/browse/<sub/path>    # folder share: nested folder or file view
https://artifact-gateway.jacobcole.net/share/<token>/raw/<sub/path>       # folder share: nested raw bytes
https://artifact-gateway.jacobcole.net/share/<token>/download/<sub/path>  # folder share: nested download
```

Create and manage shares from the private local or tailnet gateway:

```bash
# Single file
npm run gateway -- share create --root llmwiki --path reports/demo.md --title "Demo report"
npm run gateway -- share create --root llmwiki --path reports/demo.md --title "Demo report" --expires 2026-08-01 --note "Unlisted captain preview"

# Whole folder (auto-detected when the path is a directory)
npm run gateway -- share create --root llmwiki --path reports --title "Reports folder"
npm run gateway -- share create --root llmwiki --path . --title "Whole wiki"   # entire allowlisted root

npm run gateway -- share list
npm run gateway -- share disable <token>
npm run gateway -- share delete <token>
```

Equivalent private API (keep off the public tunnel):

```bash
curl -s -X POST http://127.0.0.1:9476/api/shares \
  -H 'content-type: application/json' -H 'accept: application/json' \
  -d '{"root":"llmwiki","path":"reports","title":"Reports folder","note":"Unlisted folder"}'
```

File detail pages have a `Share unlisted` action, folder pages have a `Share folder unlisted` action, and `/shares` lists current shares with open, disable, and delete controls. Keep `/shares` and `/api/shares*` private.

Share safety:

- Shares only resolve files and folders inside configured allowlisted roots.
- Folder shares are bounded to the selected folder after realpath resolution — sub-paths that escape the shared folder (or the allowlisted root) return 404/403.
- Folder shares exclude dangerous internals on both listing and fetch: `.git`, `.gateway`, `node_modules`, all dotfiles/hidden entries (including `.env*`), and key/cert-looking files (`*.pem`, `*.key`, `id_rsa*`, …). Sharing such a path directly is refused at creation.
- Disabled, deleted, expired, missing, or moved-outside-root shares return 404.
- Public share pages do not reveal local absolute paths.
- Markdown renders with raw HTML disabled. In single-file shares, relative links are neutralized. In folder shares, relative links and `[[wiki links]]` are rewritten to `/share/<token>/browse|raw/...` only when the target stays inside the shared folder; anything else is neutralized.
- Folder shares render a `README.md`/`index.md` as the landing body when present, and show friendly page titles from Markdown frontmatter/headings.
- No zip/download-all in this slice; individual file raw/download only.

Public Cloudflare Tunnel ingress should permit only:

```text
/
/about
/setup
/help
/public/*
/share/*
```

Do not permit `/root/*`, `/raw/*`, `/download/*`, `/isolated/*`, `/api/*`, `/review`, `/recent`, `/search`, `/artifacts`, or `/shares` on the public hostname.

## Review Queue API

Review items are recorded in `.gateway/review-queue.json`.

From the same machine:

```bash
curl -s -X POST http://127.0.0.1:9476/api/review \
  -H 'content-type: application/json' \
  -d '{"title":"Review latest report","url":"https://example.invalid/report","source_app":"agent","source_agent":"fable"}'
```

From a phone or another tailnet device, use the Tailscale Serve URL:

```bash
curl -s -X POST https://<machine>.<tailnet>.ts.net:9476/api/review \
  -H 'content-type: application/json' \
  -d '{"title":"Read Omnara handoff","url":"https://omnara.example/item","source_app":"omnara","chat_id":"chat-123"}'
```

Paseo or local agent example:

```bash
curl -s -X POST http://127.0.0.1:9476/api/review \
  -H 'content-type: application/json' \
  -d '{"title":"Inspect session artifact","url":"http://127.0.0.1:9476/root/llmwiki/reports/run.md","source_app":"paseo","session_id":"session-123","project":"artifact-gateway"}'
```

Mark an item reviewed:

```bash
npm run gateway -- review done <id>
```

## Renderers

- Markdown renders through `markdown-it` with raw HTML disabled, linkify enabled, headings, source toggle, and readable fenced code blocks.
- Relative Markdown links are rewritten to gateway browse routes when they stay within the same allowlisted root.
- Wiki links such as `[[Note]]` resolve conservatively within the configured root.
- HTML renders in a sandboxed iframe through an isolated route with a CSP sandbox.
- Images render inline.
- PDFs render through browser embed.
- Text/log/diff/json/code render as monospace previews.
- Unknown or binary files show metadata and a hex/ascii preview.

## Safety Model

- Read-only access to configured roots.
- No default root for `~`, `/`, or the repository.
- Path traversal is rejected after realpath resolution.
- Files outside allowlisted roots cannot be browsed, previewed, downloaded, or registered.
- The app writes only to `.gateway/artifacts.json` and `.gateway/review-queue.json`.
- Unlisted public share metadata is isolated in `.gateway/public-shares.json`.
- Localhost bind by default.
- Tailscale Serve is optional private transport; public internet publishing is a separate project.

## Development

```bash
npm install
node --check server.js && node --check cli.js && node --check scripts/smoke.js
npm run smoke
```

The smoke test creates a temporary config and LLM Wiki folder, so it does not depend on private local paths.

## Branch Stack

This work is stacked on:

1. PR #1: `artifact-gateway-universal-viewers-fable-r1`
2. PR #2: `artifact-gateway-review-wiki-fable-r1`
3. Homepage/setup branch: `artifact-gateway-homepage-setup-fable-r1`

If PR #2 has already merged, the homepage/setup branch can be rebased onto `main`.

## Dependencies

- `markdown-it@14.2.0` powers Markdown previews.

New dependency versions should respect the project dependency policy and avoid releases less than one month old.

## Future Integrations

- GitHub Pages or a static public website generated from `/about`.
- Wikihub publishing for selected public artifacts.
- OpenMarkdownReader as a richer markdown-heavy client.
- Session Bridge controls after an explicit design pass.
