# Artifact Gateway

Private-first local web gateway for browsing and rendering allowlisted personal artifacts without mounting a filesystem on another device.

Version: `v0.1.0`

## Start

```bash
npm start
```

Default local URL:

```text
http://127.0.0.1:9476/
```

The server binds to `127.0.0.1` and only reads files under roots in `gateway.config.json`.

## Config

Allowlisted roots live in `gateway.config.json`. Built-in roots:

- Firstmate reports: `/Users/jacobcole/.omnara/worktrees/firstmate/sacrament-masses/data`
- Project docs: `/Users/jacobcole/.omnara/worktrees/firstmate/sacrament-masses/projects`
- Memory: `/Users/jacobcole/memory`

Missing roots are shown as unavailable instead of failing startup.

## Tailscale

Tailscale is optional. To expose the local server privately to Jacob's tailnet:

```bash
tailscale serve --bg --https=9476 http://127.0.0.1:9476
```

Expected private URL on this machine:

```text
https://m5-jacobs-laptop.tailb2a35c.ts.net:9476/
```

## Artifact CLI

Artifacts are recorded in `.gateway/artifacts.json`.

```bash
npm run gateway -- register /path/under/allowlisted/root.md --title "Report title"
npm run gateway -- register /path/file.html --title "Preview" --tags agent,html --source-task task-id --source-agent fable
npm run gateway -- list
```

Registry fields: `title`, `path`, `root_id`, `rel_path`, `kind`, `created_at`, `tags`, `source_project`, `source_task`, `source_agent`, `notes`.

## Renderers

- Markdown renders through `markdown-it` with raw HTML disabled, linkify enabled, readable fenced code blocks, inline code, and a source toggle.
- HTML renders in a sandboxed iframe through an isolated route with a CSP sandbox.
- Images render inline.
- PDFs render through browser embed.
- Text/log/diff/json/code render as monospace previews.
- Unknown or binary files show metadata with raw view/download.

## Dependencies

- `markdown-it@14.2.0` powers Markdown previews. New dependency versions should respect the project dependency policy and avoid releases less than one month old.

## Safety Model

- Read-only access to configured roots.
- Path traversal is rejected after realpath resolution.
- Files outside allowlisted roots cannot be browsed, previewed, downloaded, or registered.
- The app writes only to `.gateway/artifacts.json`.
- Local-only by default. Tailscale Serve is private tailnet transport; public/GCP publishing is a later explicit step.

## Smoke

```bash
npm run smoke
curl -s http://127.0.0.1:9476/api/health
curl -s http://127.0.0.1:9476/api/roots
```

## Future Integrations

- Wikihub: publish curated artifacts or selected rendered pages into the public knowledge layer.
- OpenMarkdownReader: use as a richer local renderer/client for markdown-heavy flows.
- Session Bridge: attach live agent/session controls after an explicit design pass. This v1 only stores provenance fields.
