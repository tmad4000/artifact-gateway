# Artifact Gateway Agent Notes

## Startup

```bash
npm start
```

Default port: `9476`. Use a high alternate port with `PORT=<port> npm start` if occupied.

## Smoke Checks

```bash
npm run smoke
curl -s http://127.0.0.1:9476/api/health
curl -I http://127.0.0.1:9476/
```

Optional private device access:

```bash
tailscale serve --bg --https=9476 http://127.0.0.1:9476
```

## Folder Shares (agent quick reference)

```bash
# create an unlisted folder share (path may be a subfolder or "." for the whole root)
npm run gateway -- share create --root <rootId> --path <subfolder> --title "Title"
# or over the private API
curl -s -X POST http://127.0.0.1:9476/api/shares -H 'content-type: application/json' -H 'accept: application/json' \
  -d '{"root":"<rootId>","path":"<subfolder>","title":"Title"}'
```

Public folder-share routes: `/share/<token>` (landing), `/share/<token>/browse/<sub>`, `/share/<token>/raw/<sub>`, `/share/<token>/download/<sub>`. Folder shares hide dotfiles, `.git`, `.gateway`, `node_modules`, and key/cert files on both listing and fetch, and are bounded to the shared folder after realpath resolution.

## Boundaries

- Keep this project standalone and local-only unless explicitly asked to publish it.
- Do not mutate browsed roots. The server should only write `.gateway/*.json` registry files.
- All filesystem reads must pass through allowlisted root resolution.
- HTML previews must stay isolated/sandboxed.
- This is not Wikihub, OpenMarkdownReader, or live Session Bridge. Future links to those systems should be integration points, not hidden coupling.

## UI Direction

Quiet operational tool: dense, phone-friendly, root list first, recent artifacts, quick registration commands, visible privacy status, and visible `v0.2.0`.
