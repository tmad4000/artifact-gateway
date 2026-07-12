# Artifact Gateway

Private-first local web gateway for browsing an allowlisted folder of Markdown notes, reports, HTML artifacts, images, PDFs, text files, source files, and arbitrary raw files from another device. It is designed for small LLM Wiki folders on a private machine, with optional access through an existing Tailscale tailnet.

Version: `v0.1.0`

## Quickstart: LLM Wiki Over Tailscale

On the machine that has the LLM Wiki folder:

```bash
git clone <repo-url> artifact-gateway
cd artifact-gateway
npm install
cp gateway.config.example.json gateway.config.json
$EDITOR gateway.config.json
npm start
```

Set one root in `gateway.config.json` to the exact wiki folder you want to browse, for example `~/llmwiki`, `~/LLMWiki`, or `/srv/llmwiki`. Do not allowlist your whole home directory.

Then expose the local server privately through Tailscale Serve:

```bash
tailscale serve --bg --https=9476 http://127.0.0.1:9476
```

Open it from another device on the same tailnet:

```text
https://<machine>.<tailnet>.ts.net:9476/
```

## Local Start

```bash
npm start
```

Default local URL:

```text
http://127.0.0.1:9476/
```

The server binds to `127.0.0.1` and only reads files under roots in your local config.

## Config

Tracked config is an example only:

```bash
cp gateway.config.example.json gateway.config.json
```

`gateway.config.json` is ignored by git so each machine can keep private local paths. You can also point the server at any config file:

```bash
GATEWAY_CONFIG=/path/to/gateway.config.json npm start
```

Root paths may use `~`, such as `~/llmwiki`. Missing roots are shown as unavailable instead of failing startup. If no config exists, startup fails with setup instructions rather than exposing a broad default.

Minimal config:

```json
{
  "version": "0.1.0",
  "port": 9476,
  "privacyMode": "local-private",
  "roots": [
    {
      "id": "llmwiki",
      "label": "LLM Wiki",
      "path": "~/llmwiki",
      "description": "Local LLM Wiki notes and generated reports."
    }
  ]
}
```

Root IDs are used in URLs. Keep them stable if you bookmark pages.

## Tailscale

Tailscale is optional. To expose the local server privately to your tailnet:

```bash
tailscale serve --bg --https=9476 http://127.0.0.1:9476
```

The private URL usually looks like:

```text
https://<machine>.<tailnet>.ts.net:9476/
```

## Artifact CLI

Artifacts are recorded in `.gateway/artifacts.json`. Review queue items are recorded in `.gateway/review-queue.json`. The whole `.gateway/` directory is ignored by git and should stay local/private.

```bash
npm run gateway -- register /path/under/allowlisted/root.md --title "Report title"
npm run gateway -- register /path/file.html --title "Preview" --tags agent,html --source-task task-id --source-agent fable
npm run gateway -- list
```

Registry fields: `title`, `path`, `root_id`, `rel_path`, `kind`, `created_at`, `tags`, `source_project`, `source_task`, `source_agent`, `notes`.

Review queue CLI:

```bash
npm run gateway -- review add --title "Read session report" --url "https://m5-jacobs-laptop.tailb2a35c.ts.net:9476/root/llmwiki/report.md" --source-app omnara --chat-id chat-123 --session-id session-456 --project artifact-gateway --source-agent fable
npm run gateway -- review list
npm run gateway -- review done <id>
```

Queue fields: `title`, `url`, `status`, `created_at`, `reviewed_at`, `source_app`, `chat_id`, `session_id`, `project`, `source_agent`, `source_url`, `notes`.

## Review Queue API

The review queue is a local inbox for agent outputs, reading items, and session links that should not disappear in chat scrollback.

```bash
curl -s -X POST "https://<machine>.<tailnet>.ts.net:9476/api/review" \
  -H "content-type: application/json" \
  -d '{
    "title": "Review Omnara session summary",
    "url": "https://omnara.example/session/abc",
    "source_app": "omnara",
    "chat_id": "chat-abc",
    "session_id": "session-abc",
    "project": "artifact-gateway",
    "source_agent": "fable",
    "source_url": "https://omnara.example/session/abc",
    "notes": "Queued from phone after agent run."
  }'
```

List and mark reviewed:

```bash
curl -s "http://127.0.0.1:9476/api/review?status=pending"
curl -s -X POST "http://127.0.0.1:9476/api/review/<id>/reviewed" -H "accept: application/json"
```

Open `/review` for the compact inbox. It sorts pending items first, shows timestamps and source/chat/session fields, and inserts visual dividers across substantial time gaps or day boundaries.

## Wiki Browsing

Gateway now includes a small personal wiki browser slice:

- Directory pages support sorting by name, modified date, file type, and size while keeping directories grouped first.
- `/recent` shows recent files globally or filtered to one root.
- `/search` searches filenames/paths and bounded Markdown/text content under allowlisted roots.
- Markdown frontmatter `title:` is used as the page title when present.
- Markdown headings get anchors and a generated table of contents.
- Simple wiki links like `[[Page]]` and `[[Page|Label]]` are rewritten to same-root Markdown browse routes when a conservative matching `.md` file is found.

Wiki-link resolution is intentionally conservative: it checks same-directory/root path candidates, then a bounded same-root Markdown basename search. It does not build a persistent index, resolve aliases, support backlinks, or detect ambiguous duplicate page names yet.

## Renderers

Every file opened through `/root/:rootId/...` gets a browser detail page first. Raw browser-native file responses and forced downloads are explicit secondary actions.

- Markdown renders through `markdown-it` with raw HTML disabled, linkify enabled, readable fenced code blocks, inline code, frontmatter title support, heading anchors, a table of contents, simple same-root wiki links, and a source toggle. Relative Markdown links are rewritten to gateway browse routes, and relative image sources are rewritten to gateway raw-file routes when they stay within the same allowlisted root.
- HTML renders in a sandboxed iframe through an isolated route with a CSP sandbox.
- Images render inline.
- PDFs render through browser embed.
- Text/log/diff/json/jsonl/csv/tsv/yaml/source files render as monospace previews.
- Unknown files show metadata and use a universal fallback: UTF-8/text-like first chunks render in a `<pre>` preview, while binary files show a small hex/ascii preview.
- `/raw/...` returns the browser-native raw response without forcing attachment.
- `/download/...` sets `Content-Disposition: attachment` so downloading is deliberate.

Current wiki-browser limitation: backlinks, graph navigation, saved search, tag pages, alias resolution, embeds/transclusion, block references, daily-note navigation, durable indexing, and richer Wikihub publishing flows are not implemented. This is a safe folder browser with useful wiki affordances, not a full Obsidian clone.

## Dependencies

- `markdown-it@14.2.0` powers Markdown previews. New dependency versions should respect the project dependency policy and avoid releases less than one month old.

## Safety Model

- Read-only access to configured roots.
- Path traversal is rejected after realpath resolution.
- Files outside allowlisted roots cannot be browsed, previewed, downloaded, or registered.
- The app writes only to `.gateway/artifacts.json` and `.gateway/review-queue.json`.
- Local-only by default. Tailscale Serve is private tailnet transport; public internet publishing is a separate hardening project.
- Anyone who can access the Tailscale Serve URL can read files under the configured roots. Keep roots narrow and use tailnet/device access controls appropriate for the machine.

## Smoke

```bash
npm run smoke
curl -s http://127.0.0.1:9476/api/health
curl -s http://127.0.0.1:9476/api/roots
```

The smoke test creates a temporary config and LLM Wiki folder, so it does not depend on machine-local private paths.

## Future Integrations

- Wikihub: publish curated artifacts or selected rendered pages into the public knowledge layer.
- OpenMarkdownReader: use as a richer local renderer/client for markdown-heavy flows.
- Session Bridge: attach live agent/session controls after an explicit design pass. This v1 only stores provenance fields.
