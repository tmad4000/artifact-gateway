import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";

const ROOT = process.cwd();
const DEFAULT_CONFIG_PATH = path.join(ROOT, "gateway.config.json");
const REGISTRY_DIR = path.join(ROOT, ".gateway");
const REGISTRY_PATH = path.join(REGISTRY_DIR, "artifacts.json");
const PUBLIC_DIR = path.join(ROOT, "public");

function esc(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: false,
  highlight(src, lang) {
    const language = String(lang || "").trim();
    const className = language ? ` class="language-${esc(language)}"` : "";
    return `<pre><code${className}>${esc(src)}</code></pre>`;
  }
});

const TEXT_EXTENSIONS = new Set([
  ".txt", ".log", ".diff", ".patch", ".json", ".jsonl", ".csv", ".tsv", ".yaml", ".yml",
  ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".css", ".scss", ".sass", ".less",
  ".sh", ".bash", ".zsh", ".fish", ".py", ".rb", ".php", ".java", ".c", ".cc", ".cpp",
  ".h", ".hpp", ".cs", ".go", ".rs", ".swift", ".kt", ".kts", ".sql", ".xml", ".toml",
  ".ini", ".conf", ".cfg", ".env", ".gitignore", ".dockerignore"
]);

export function loadConfig() {
  const configPath = process.env.GATEWAY_CONFIG
    ? path.resolve(expandHome(process.env.GATEWAY_CONFIG))
    : DEFAULT_CONFIG_PATH;
  if (!fs.existsSync(configPath)) {
    throw new Error([
      `Missing config file: ${configPath}`,
      "Copy gateway.config.example.json to gateway.config.json, edit roots to only the folders you want to expose, then restart.",
      "Or set GATEWAY_CONFIG=/path/to/config.json."
    ].join("\n"));
  }
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.configPath = configPath;
  config.port = Number(process.env.PORT || config.port || 9476);
  config.version = config.version || "0.1.0";
  config.roots = (config.roots || []).map((root) => {
    const configuredPath = expandHome(root.path);
    const resolvedPath = path.resolve(configuredPath);
    const exists = fs.existsSync(resolvedPath);
    return { ...root, path: configuredPath, exists, realPath: exists ? fs.realpathSync(resolvedPath) : resolvedPath };
  });
  return config;
}

function expandHome(value) {
  const input = String(value || "");
  if (input === "~") return process.env.HOME || input;
  if (input.startsWith("~/")) return path.join(process.env.HOME || "", input.slice(2));
  return input;
}

const config = loadConfig();

function registry() {
  fs.mkdirSync(REGISTRY_DIR, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(REGISTRY_PATH)) fs.writeFileSync(REGISTRY_PATH, "[]\n", { mode: 0o600 });
  return JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8") || "[]");
}

function writeRegistry(items) {
  fs.mkdirSync(REGISTRY_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(REGISTRY_PATH, `${JSON.stringify(items, null, 2)}\n`, { mode: 0o600 });
}

function rootById(id) {
  return config.roots.find((root) => root.id === id);
}

export function resolveSafe(rootId, rel = "") {
  const root = rootById(rootId);
  if (!root) throw Object.assign(new Error("Unknown root"), { status: 404 });
  if (!root.exists) throw Object.assign(new Error("Root is not present"), { status: 404 });
  if (String(rel).includes("\0")) throw Object.assign(new Error("Invalid path"), { status: 400 });
  const abs = path.resolve(root.realPath, String(rel).replace(/^\/+/, ""));
  let real;
  try {
    real = fs.realpathSync(abs);
  } catch {
    throw Object.assign(new Error("Path not found"), { status: 404 });
  }
  const safeRel = path.relative(root.realPath, real);
  if (safeRel.startsWith("..") || path.isAbsolute(safeRel)) {
    throw Object.assign(new Error("Path outside allowlisted root"), { status: 403 });
  }
  return { root, abs: real, rel: safeRel === "" ? "" : safeRel };
}

export function findRootFor(absPath) {
  const real = fs.realpathSync(path.resolve(absPath));
  for (const root of config.roots) {
    if (!root.exists) continue;
    const rel = path.relative(root.realPath, real);
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return { root, real, rel };
  }
  return null;
}

function kind(file) {
  const ext = path.extname(file).toLowerCase();
  if ([".md", ".markdown"].includes(ext)) return "markdown";
  if ([".html", ".htm"].includes(ext)) return "html";
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"].includes(ext)) return "image";
  if (ext === ".pdf") return "pdf";
  if (TEXT_EXTENSIONS.has(ext) || TEXT_EXTENSIONS.has(path.basename(file).toLowerCase())) return "text";
  return "binary";
}

function contentType(file) {
  const ext = path.extname(file).toLowerCase();
  return {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".log": "text/plain; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".jsonl": "application/x-ndjson; charset=utf-8",
    ".csv": "text/csv; charset=utf-8",
    ".tsv": "text/tab-separated-values; charset=utf-8",
    ".yaml": "application/yaml; charset=utf-8",
    ".yml": "application/yaml; charset=utf-8",
    ".diff": "text/x-diff; charset=utf-8",
    ".patch": "text/x-diff; charset=utf-8",
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".cjs": "text/javascript; charset=utf-8",
    ".ts": "text/typescript; charset=utf-8",
    ".tsx": "text/typescript; charset=utf-8",
    ".py": "text/x-python; charset=utf-8",
    ".sh": "text/x-shellscript; charset=utf-8"
  }[ext] || "application/octet-stream";
}

function encodeRel(rel) {
  return String(rel).split("/").map(encodeURIComponent).join("/");
}

function fileUrl(prefix, rootId, rel = "") {
  return `/${prefix}/${encodeURIComponent(rootId)}${rel ? `/${encodeRel(rel)}` : ""}`;
}

function splitUrlRef(target) {
  const hashAt = target.indexOf("#");
  const beforeHash = hashAt === -1 ? target : target.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : target.slice(hashAt);
  const queryAt = beforeHash.indexOf("?");
  return {
    pathname: queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt),
    query: queryAt === -1 ? "" : beforeHash.slice(queryAt),
    hash
  };
}

function isExternalOrAbsolute(target) {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(target);
}

function markdownRoute(target, env, prefix = "root") {
  if (!target || isExternalOrAbsolute(target)) return target;
  const { pathname, query, hash } = splitUrlRef(target);
  if (!pathname) return target;
  const base = env.rel ? path.posix.dirname(env.rel.split(path.sep).join("/")) : "";
  const normalized = path.posix.normalize(path.posix.join(base, pathname));
  if (normalized === ".." || normalized.startsWith("../")) return target;
  return `${fileUrl(prefix, env.rootId, normalized)}${query}${hash}`;
}

const defaultLinkOpen = md.renderer.rules.link_open || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const hrefIndex = tokens[idx].attrIndex("href");
  if (hrefIndex >= 0) tokens[idx].attrs[hrefIndex][1] = markdownRoute(tokens[idx].attrs[hrefIndex][1], env, "root");
  return defaultLinkOpen(tokens, idx, options, env, self);
};

const defaultImage = md.renderer.rules.image || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const srcIndex = tokens[idx].attrIndex("src");
  if (srcIndex >= 0) tokens[idx].attrs[srcIndex][1] = markdownRoute(tokens[idx].attrs[srcIndex][1], env, "raw");
  return defaultImage(tokens, idx, options, env, self);
};

function markdown(src, rootId, rel) {
  return md.render(src, { rootId, rel });
}

function readPreview(file, max = 512 * 1024) {
  const bytes = readBytes(file, max);
  return { ...bytes, text: decodeUtf8(bytes.buffer) };
}

function readBytes(file, max = 512 * 1024) {
  const fd = fs.openSync(file, "r");
  try {
    const st = fs.fstatSync(fd);
    const buf = Buffer.alloc(Math.min(st.size, max));
    fs.readSync(fd, buf, 0, buf.length, 0);
    return { buffer: buf, truncated: st.size > max, size: st.size };
  } finally {
    fs.closeSync(fd);
  }
}

function decodeUtf8(buf) {
  return new TextDecoder("utf-8").decode(buf);
}

function isTextLike(buf) {
  if (buf.length === 0) return true;
  if (buf.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return false;
  }
  let suspicious = 0;
  for (const byte of buf) {
    const isControl = byte < 0x20 && ![0x09, 0x0a, 0x0d, 0x0c, 0x08].includes(byte);
    if (isControl) suspicious += 1;
  }
  return suspicious / buf.length < 0.02;
}

function hexPreview(buf, max = 256) {
  const sample = buf.subarray(0, Math.min(buf.length, max));
  const lines = [];
  for (let offset = 0; offset < sample.length; offset += 16) {
    const chunk = sample.subarray(offset, offset + 16);
    const hex = Array.from(chunk).map((byte) => byte.toString(16).padStart(2, "0")).join(" ").padEnd(47, " ");
    const ascii = Array.from(chunk).map((byte) => byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ".").join("");
    lines.push(`${offset.toString(16).padStart(8, "0")}  ${hex}  ${ascii}`);
  }
  return lines.join("\n") || "(empty file)";
}

function attachmentHeader(filename) {
  const fallback = path.basename(filename).replace(/[^\w .()[\]-]/g, "_") || "download";
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(path.basename(filename))}`;
}

function metadataList({ name, k, type, size, rel }) {
  return `<dl class="meta">
    <div><dt>Name</dt><dd>${esc(name)}</dd></div>
    <div><dt>Kind</dt><dd>${esc(k)}</dd></div>
    <div><dt>MIME</dt><dd>${esc(type)}</dd></div>
    <div><dt>Size</dt><dd>${size.toLocaleString()} bytes</dd></div>
    <div><dt>Path</dt><dd><code>${esc(rel)}</code></dd></div>
  </dl>`;
}

function fallbackPreview(file, st, k, type, rel) {
  const sample = readBytes(file, 64 * 1024);
  const meta = metadataList({ name: path.basename(file), k, type, size: st.size, rel });
  if (isTextLike(sample.buffer)) {
    const text = decodeUtf8(sample.buffer);
    const note = sample.truncated ? `<p class="muted">Showing the first ${sample.buffer.length.toLocaleString()} bytes.</p>` : "";
    return `${meta}<p class="muted">No dedicated renderer matched this file, but its first chunk looks like UTF-8 text.</p>${note}<pre>${esc(text)}</pre>`;
  }
  return `${meta}<p class="muted">No dedicated renderer matched this file, and its first bytes look binary. Showing a hex/ascii preview so the file can still be inspected in the browser.</p><pre class="hex">${esc(hexPreview(sample.buffer))}</pre>`;
}

function registerArtifact(absPath, opts = {}) {
  const match = findRootFor(absPath);
  if (!match) throw new Error(`Path is not under an allowlisted root: ${absPath}`);
  const items = registry();
  const item = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    title: opts.title || path.basename(match.real),
    path: match.real,
    root_id: match.root.id,
    rel_path: match.rel,
    kind: opts.kind || kind(match.real),
    created_at: new Date().toISOString(),
    tags: opts.tags ? String(opts.tags).split(",").map((t) => t.trim()).filter(Boolean) : [],
    source_project: opts.source_project || "",
    source_task: opts.source_task || "",
    source_agent: opts.source_agent || "",
    notes: opts.notes || ""
  };
  items.unshift(item);
  writeRegistry(items);
  return item;
}

export { registry, registerArtifact, kind };

function send(res, status, body, type = "text/html; charset=utf-8", headers = {}) {
  res.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff", ...headers });
  res.end(body);
}

function tailscaleNote() {
  return `tailscale serve --bg --https=${config.port} http://127.0.0.1:${config.port}`;
}

function shell(req, title, body, active = "") {
  const local = `http://${req.headers.host || `127.0.0.1:${config.port}`}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Artifact Gateway</title><link rel="stylesheet" href="/public/styles.css"></head><body>
  <header><a class="brand" href="/">Artifact Gateway <small>v${esc(config.version)}</small></a><nav><a class="${active === "/" ? "on" : ""}" href="/">Roots</a><a class="${active === "/artifacts" ? "on" : ""}" href="/artifacts">Artifacts</a><a href="/help">Help</a></nav></header>
  <main><div class="status"><span>Private local mode</span><span>Local: <code>${esc(local)}</code></span><span>Tailscale: <code>${esc(tailscaleNote())}</code></span></div>${body}</main></body></html>`;
}

function artifactRow(a) {
  return `<a class="row" href="${fileUrl("root", a.root_id, a.rel_path)}"><b>${esc(a.title || a.rel_path)}</b><span>${esc(a.kind)} · ${esc(a.source_task || a.root_id || "")}</span></a>`;
}

async function body(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  if ((req.headers["content-type"] || "").includes("json")) return JSON.parse(raw || "{}");
  return Object.fromEntries(new URLSearchParams(raw).entries());
}

async function handler(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
    const parts = decodeURIComponent(url.pathname).split("/").filter(Boolean);
    if (req.method === "GET" && url.pathname === "/api/health") return send(res, 200, JSON.stringify({ ok: true, version: config.version }), "application/json; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/api/roots") return send(res, 200, JSON.stringify(config.roots, null, 2), "application/json; charset=utf-8");
    if (req.method === "GET" && parts[0] === "public") {
      const asset = path.resolve(PUBLIC_DIR, parts.slice(1).join("/"));
      if (!asset.startsWith(PUBLIC_DIR) || !fs.existsSync(asset)) return send(res, 404, "Not found", "text/plain");
      return send(res, 200, fs.readFileSync(asset), contentType(asset));
    }
    if (req.method === "POST" && url.pathname === "/api/register") {
      const data = await body(req);
      const item = registerArtifact(data.path, {
        title: data.title,
        tags: data.tags,
        source_project: data.source_project,
        source_task: data.source_task,
        source_agent: data.source_agent,
        notes: data.notes
      });
      if ((req.headers.accept || "").includes("json")) return send(res, 201, JSON.stringify(item, null, 2), "application/json; charset=utf-8");
      res.writeHead(303, { Location: fileUrl("root", item.root_id, item.rel_path) });
      return res.end();
    }
    if (req.method === "GET" && url.pathname === "/") {
      const roots = config.roots.map((r) => `<a class="card ${r.exists ? "" : "disabled"}" href="${r.exists ? `/root/${encodeURIComponent(r.id)}` : "#"}"><b>${esc(r.label || r.id)}</b><code>${esc(r.path)}</code><span>${r.exists ? "available" : "missing"} · ${esc(r.description || "")}</span></a>`).join("");
      const recent = registry().slice(0, 8).map(artifactRow).join("") || `<p class="empty">No registered artifacts yet.</p>`;
      return send(res, 200, shell(req, "Roots", `<section class="hero"><h1>Browse allowlisted personal files and agent artifacts.</h1><div><b>Quick register</b><code>npm run gateway -- register &lt;path&gt; --title "..."</code></div></section><section class="grid"><div><h2>Roots</h2>${roots}</div><div><h2>Recent Artifacts</h2>${recent}</div></section>`, "/"));
    }
    if (req.method === "GET" && url.pathname === "/artifacts") {
      const rows = registry().map(artifactRow).join("") || `<p class="empty">No registered artifacts yet.</p>`;
      return send(res, 200, shell(req, "Artifacts", `<section class="panel"><h1>Registered Artifacts</h1>${rows}</section>`, "/artifacts"));
    }
    if (req.method === "GET" && url.pathname === "/help") {
      return send(res, 200, shell(req, "Help", `<section class="panel"><h1>Help</h1><p>Start: <code>npm start</code></p><p>Tailscale: <code>${esc(tailscaleNote())}</code></p><p>Only paths under <code>gateway.config.json</code> roots are served.</p></section>`));
    }
    if (req.method === "GET" && ["root", "raw", "isolated", "download"].includes(parts[0])) {
      const rootId = parts[1];
      const rel = parts.slice(2).join("/");
      const r = resolveSafe(rootId, rel);
      const st = fs.statSync(r.abs);
      if (parts[0] === "raw" || parts[0] === "isolated" || parts[0] === "download") {
        if (!st.isFile()) return send(res, 404, "Not found", "text/plain");
        const headers = {
          ...(parts[0] === "isolated" ? { "Content-Security-Policy": "sandbox", "Referrer-Policy": "no-referrer" } : {}),
          ...(parts[0] === "download" ? { "Content-Disposition": attachmentHeader(r.abs) } : {})
        };
        res.writeHead(200, { "Content-Type": contentType(r.abs), "Content-Length": st.size, "X-Content-Type-Options": "nosniff", ...headers });
        return fs.createReadStream(r.abs).pipe(res);
      }
      if (st.isDirectory()) {
        const parent = r.rel ? `<a class="row" href="${fileUrl("root", rootId, path.dirname(r.rel) === "." ? "" : path.dirname(r.rel))}"><b>..</b><span>Parent</span></a>` : "";
        const rows = fs.readdirSync(r.abs, { withFileTypes: true }).filter((e) => !e.name.startsWith(".git")).sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name)).slice(0, 500).map((e) => {
          const child = r.rel ? `${r.rel}/${e.name}` : e.name;
          return `<a class="row" href="${fileUrl("root", rootId, child)}"><b>${esc(e.name)}</b><span>${e.isDirectory() ? "directory" : kind(e.name)}</span></a>`;
        }).join("");
        return send(res, 200, shell(req, r.root.label, `<section class="panel"><p class="crumb">/${esc(rootId)}/${esc(r.rel)}</p><h1>${esc(r.rel || r.root.label)}</h1>${parent}${rows || `<p class="empty">Empty.</p>`}</section>`));
      }
      const k = kind(r.abs);
      const type = contentType(r.abs);
      const raw = fileUrl("raw", rootId, r.rel);
      const download = fileUrl("download", rootId, r.rel);
      let preview = fallbackPreview(r.abs, st, k, type, r.rel);
      if (k === "markdown") {
        const p = readPreview(r.abs);
        preview = `<article class="markdown">${markdown(p.text, rootId, r.rel)}</article><details><summary>Source</summary><pre>${esc(p.text)}</pre></details>`;
      } else if (k === "html") preview = `<iframe sandbox src="${fileUrl("isolated", rootId, r.rel)}"></iframe>`;
      else if (k === "image") preview = `<img class="preview" src="${raw}" alt="">`;
      else if (k === "pdf") preview = `<embed src="${raw}" type="application/pdf">`;
      else if (k === "text") preview = `<pre>${esc(readPreview(r.abs).text)}</pre>`;
      return send(res, 200, shell(req, path.basename(r.abs), `<section class="panel"><p class="crumb">/${esc(rootId)}/${esc(r.rel)}</p><h1>${esc(path.basename(r.abs))}</h1><p>${esc(k)} · ${esc(type)} · ${st.size.toLocaleString()} bytes</p><div class="actions"><a href="${raw}">Raw</a><a href="${download}">Download</a><form method="post" action="/api/register"><input type="hidden" name="path" value="${esc(r.abs)}"><input type="hidden" name="title" value="${esc(path.basename(r.abs))}"><button>Register</button></form></div>${preview}</section>`));
    }
    return send(res, 404, "Not found", "text/plain");
  } catch (err) {
    return send(res, err.status || 500, err.status ? err.message : `Server error: ${err.message}`, "text/plain");
  }
}

export const server = http.createServer(handler);
export { config };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(config.port, "127.0.0.1", () => {
    console.log(`Artifact Gateway v${config.version}: http://127.0.0.1:${config.port}/`);
    console.log(`Tailscale: ${tailscaleNote()}`);
    execFile("tailscale", ["ip", "-4"], { timeout: 1000 }, () => {});
  });
}
