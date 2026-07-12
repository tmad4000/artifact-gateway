import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";

const ROOT = process.cwd();
const DEFAULT_CONFIG_PATH = path.join(ROOT, "gateway.config.json");
const REGISTRY_DIR = path.join(ROOT, ".gateway");
const REGISTRY_PATH = path.join(REGISTRY_DIR, "artifacts.json");
const REVIEW_QUEUE_PATH = path.join(REGISTRY_DIR, "review-queue.json");
const PUBLIC_SHARES_PATH = path.join(REGISTRY_DIR, "public-shares.json");
const PUBLIC_DIR = path.join(ROOT, "public");
const WALK_LIMIT = 1200;
const DEFAULT_VERSION = "0.2.0";

const EXCLUDED_ENTRY_NAMES = new Set([".git", ".gateway", "node_modules", ".DS_Store", "__pycache__", ".venv", ".cache"]);

function isExcludedEntry(name) {
  const n = String(name || "");
  if (EXCLUDED_ENTRY_NAMES.has(n)) return true;
  if (n.startsWith(".")) return true;
  if (/^(id_rsa|id_ed25519|id_ecdsa)(\..*)?$/i.test(n)) return true;
  if (/\.(pem|key|p8|p12|keychain)$/i.test(n)) return true;
  return false;
}

function relContainsExcluded(rel) {
  return String(rel || "").split("/").filter(Boolean).some(isExcludedEntry);
}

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
    return {
      configPath,
      port: Number(process.env.PORT || 9476),
      version: DEFAULT_VERSION,
      privacyMode: "setup-only",
      setupRequired: true,
      roots: []
    };
  }
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.configPath = configPath;
  config.port = Number(process.env.PORT || config.port || 9476);
  config.version = config.version || DEFAULT_VERSION;
  config.setupRequired = false;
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

function readJsonFile(file, fallback) {
  fs.mkdirSync(REGISTRY_DIR, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file)) fs.writeFileSync(file, `${JSON.stringify(fallback, null, 2)}\n`, { mode: 0o600 });
  return JSON.parse(fs.readFileSync(file, "utf8") || JSON.stringify(fallback));
}

function reviewQueue() {
  return readJsonFile(REVIEW_QUEUE_PATH, []);
}

function writeReviewQueue(items) {
  fs.mkdirSync(REGISTRY_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(REVIEW_QUEUE_PATH, `${JSON.stringify(items, null, 2)}\n`, { mode: 0o600 });
}

function publicShares() {
  return readJsonFile(PUBLIC_SHARES_PATH, []);
}

function writePublicShares(items) {
  fs.mkdirSync(REGISTRY_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(PUBLIC_SHARES_PATH, `${JSON.stringify(items, null, 2)}\n`, { mode: 0o600 });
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

function shareSubUrl(token, section, subRel = "") {
  return `/share/${encodeURIComponent(token)}/${section}${subRel ? `/${encodeRel(subRel)}` : ""}`;
}

function withinBase(base, rel) {
  const inside = base ? path.posix.relative(base, rel) : rel;
  if (inside.startsWith("..") || path.posix.isAbsolute(inside)) return null;
  return inside;
}

function markdownRoute(target, env, prefix = "root") {
  if (!target) return target;
  if (env.folderShare) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) return target;
    const { pathname, query, hash } = splitUrlRef(target);
    if (!pathname || pathname.startsWith("/")) return "#";
    const base = env.rel ? path.posix.dirname(env.rel.split(path.sep).join("/")) : "";
    const normalized = path.posix.normalize(path.posix.join(base === "." ? "" : base, pathname));
    const inside = withinBase(env.folderShare.base, normalized);
    if (inside === null || relContainsExcluded(inside)) return "#";
    return `${shareSubUrl(env.folderShare.token, prefix === "raw" ? "raw" : "browse", inside)}${query}${hash}`;
  }
  if (env.publicShare) return /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target) ? target : "#";
  if (isExternalOrAbsolute(target)) return target;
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

const defaultHeadingOpen = md.renderer.rules.heading_open || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
  const inline = tokens[idx + 1];
  if (inline?.type === "inline") tokens[idx].attrSet("id", slugify(inline.content));
  return defaultHeadingOpen(tokens, idx, options, env, self);
};

function markdown(src, rootId, rel, opts = {}) {
  let body;
  if (opts.folderShare) {
    body = rewriteWikiLinks(src, rootId, rel, (resolvedRel) => {
      const inside = withinBase(opts.folderShare.base, resolvedRel.split(path.sep).join("/"));
      if (inside === null || relContainsExcluded(inside)) return "";
      return shareSubUrl(opts.folderShare.token, "browse", inside);
    });
  } else if (opts.publicShare) {
    body = String(src).replace(/\[\[([^\]\n]+)\]\]/g, (whole, inner) => esc(String(inner).split("|")[1] || String(inner).split("|")[0]));
  } else {
    body = rewriteWikiLinks(src, rootId, rel);
  }
  return md.render(body, { rootId, rel, publicShare: Boolean(opts.publicShare), folderShare: opts.folderShare || null });
}

function slugify(value) {
  return String(value || "").trim().toLowerCase().replace(/[^\w\s-]/g, "").replace(/\s+/g, "-").slice(0, 80) || "section";
}

function frontmatter(src) {
  const match = String(src).match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { body: src, data: {} };
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = line.match(/^([A-Za-z0-9_-]+):\s*(.+?)\s*$/);
    if (pair) data[pair[1].toLowerCase()] = pair[2].replace(/^["']|["']$/g, "");
  }
  return { body: src.slice(match[0].length), data };
}

function headings(src) {
  return String(src).split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!match) return [];
    const title = match[2].replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`]/g, "");
    return [{ level: match[1].length, title, id: slugify(title) }];
  }).slice(0, 40);
}

function tocMarkup(items) {
  if (!items.length) return "";
  return `<nav class="toc"><b>Contents</b>${items.map((h) => `<a style="--depth:${h.level - 1}" href="#${esc(h.id)}">${esc(h.title)}</a>`).join("")}</nav>`;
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

function walkRoot(root, opts = {}) {
  const limit = opts.limit || WALK_LIMIT;
  const results = [];
  const stack = [root.realPath];
  while (stack.length && results.length < limit) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name.startsWith(".DS_Store")) continue;
      const abs = path.join(dir, entry.name);
      let st;
      try {
        st = fs.statSync(abs);
      } catch {
        continue;
      }
      const rel = path.relative(root.realPath, abs);
      if (entry.isDirectory()) stack.push(abs);
      if (opts.filesOnly && !st.isFile()) continue;
      results.push({ root, abs, rel, name: entry.name, isDirectory: st.isDirectory(), kind: st.isDirectory() ? "directory" : kind(abs), size: st.size, mtimeMs: st.mtimeMs, mtime: st.mtime });
      if (results.length >= limit) break;
    }
  }
  return results;
}

function recentFiles(rootId = "") {
  const roots = config.roots.filter((root) => root.exists && (!rootId || root.id === rootId));
  return roots.flatMap((root) => walkRoot(root, { filesOnly: true, limit: WALK_LIMIT }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 100);
}

function searchFiles(query, rootId = "") {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const roots = config.roots.filter((root) => root.exists && (!rootId || root.id === rootId));
  const matches = [];
  for (const root of roots) {
    for (const item of walkRoot(root, { filesOnly: true, limit: WALK_LIMIT })) {
      const pathMatch = item.rel.toLowerCase().includes(q);
      let contentMatch = false;
      if (!pathMatch && ["markdown", "text"].includes(item.kind) && item.size <= 512 * 1024) {
        try {
          contentMatch = readPreview(item.abs, 512 * 1024).text.toLowerCase().includes(q);
        } catch {
          contentMatch = false;
        }
      }
      if (pathMatch || contentMatch) matches.push({ ...item, match: pathMatch ? "path" : "content" });
      if (matches.length >= 100) return matches;
    }
  }
  return matches;
}

function resolveWikiLink(rootId, currentRel, target) {
  const root = rootById(rootId);
  if (!root?.exists) return "";
  const raw = String(target || "").trim();
  if (!raw || raw.includes("\0") || raw.startsWith("#")) return "";
  const normalizedTarget = raw.replace(/\\/g, "/").replace(/\.md$/i, "");
  const base = currentRel ? path.posix.dirname(currentRel.split(path.sep).join("/")) : "";
  const attempts = [];
  if (normalizedTarget.includes("/")) {
    attempts.push(normalizedTarget, `${normalizedTarget}.md`, path.posix.join(base, normalizedTarget), path.posix.join(base, `${normalizedTarget}.md`));
  } else {
    attempts.push(path.posix.join(base, normalizedTarget), path.posix.join(base, `${normalizedTarget}.md`), normalizedTarget, `${normalizedTarget}.md`);
  }
  for (const attempt of attempts) {
    const clean = path.posix.normalize(attempt);
    if (clean.startsWith("../")) continue;
    try {
      const found = resolveSafe(rootId, clean);
      if (fs.statSync(found.abs).isFile()) return found.rel;
    } catch {
      // Keep trying conservative candidates.
    }
  }
  const wanted = `${normalizedTarget.toLowerCase()}.md`;
  const found = walkRoot(root, { filesOnly: true, limit: WALK_LIMIT }).find((item) => item.kind === "markdown" && path.basename(item.rel).toLowerCase() === wanted);
  return found?.rel || "";
}

function rewriteWikiLinks(src, rootId, rel, linkFor = null) {
  return String(src).replace(/\[\[([^\]\n]+)\]\]/g, (whole, inner) => {
    const [target, label] = String(inner).split("|");
    const resolved = resolveWikiLink(rootId, rel, target);
    if (!resolved) return esc(label || target);
    const href = linkFor ? linkFor(resolved) : fileUrl("root", rootId, resolved);
    if (!href) return esc(label || target);
    return `[${label || target}](${href})`;
  });
}

function markdownTitle(abs) {
  try {
    const text = decodeUtf8(readBytes(abs, 4096).buffer);
    const fm = frontmatter(text);
    if (fm.data.title) return fm.data.title;
    const heading = fm.body.match(/^#\s+(.+?)\s*#*\s*$/m);
    return heading ? heading[1].replace(/[*_`]/g, "") : "";
  } catch {
    return "";
  }
}

function findReadme(dirAbs) {
  try {
    const entries = fs.readdirSync(dirAbs);
    for (const candidate of ["README.md", "readme.md", "Readme.md", "index.md", "INDEX.md"]) {
      if (entries.includes(candidate)) return candidate;
    }
  } catch {
    // Directory may be unreadable; treat as no README.
  }
  return "";
}

function directoryEntries(r, sort, order, opts = {}) {
  const selectedSort = ["name", "date", "type", "size"].includes(sort) ? sort : "name";
  const selectedOrder = order === "desc" ? "desc" : "asc";
  const direction = selectedOrder === "desc" ? -1 : 1;
  return fs.readdirSync(r.abs, { withFileTypes: true })
    .filter((e) => (opts.publicShare ? !isExcludedEntry(e.name) : !e.name.startsWith(".git")))
    .map((e) => {
      const child = r.rel ? `${r.rel}/${e.name}` : e.name;
      const abs = path.join(r.abs, e.name);
      const st = fs.statSync(abs);
      const isDirectory = e.isDirectory();
      const entryKind = isDirectory ? "directory" : kind(abs);
      return { child, name: e.name, isDirectory, kind: entryKind, title: entryKind === "markdown" ? markdownTitle(abs) : "", size: st.size, mtime: st.mtime, mtimeMs: st.mtimeMs };
    })
    .sort((a, b) => {
      const dirFirst = Number(b.isDirectory) - Number(a.isDirectory);
      if (dirFirst) return dirFirst;
      let result = 0;
      if (selectedSort === "date") result = a.mtimeMs - b.mtimeMs;
      else if (selectedSort === "type") result = a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name);
      else if (selectedSort === "size") result = a.size - b.size;
      else result = a.name.localeCompare(b.name);
      return result * direction;
    })
    .slice(0, 500);
}

function addReviewItem(data = {}) {
  const now = new Date().toISOString();
  const item = {
    id: data.id || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    title: String(data.title || data.url || data.source_url || "Untitled review item"),
    url: String(data.url || data.source_url || ""),
    status: data.status === "reviewed" ? "reviewed" : "pending",
    created_at: data.created_at || now,
    reviewed_at: data.status === "reviewed" ? data.reviewed_at || now : data.reviewed_at || "",
    source_app: String(data.source_app || data.sourceApp || ""),
    chat_id: String(data.chat_id || data.chatId || ""),
    session_id: String(data.session_id || data.sessionId || ""),
    project: String(data.project || ""),
    source_agent: String(data.source_agent || data.sourceAgent || ""),
    source_url: String(data.source_url || data.sourceUrl || data.url || ""),
    notes: String(data.notes || "")
  };
  const items = reviewQueue();
  items.unshift(item);
  writeReviewQueue(items);
  return item;
}

function markReviewItemReviewed(id) {
  const items = reviewQueue();
  const item = items.find((candidate) => candidate.id === id);
  if (!item) throw Object.assign(new Error("Review item not found"), { status: 404 });
  item.status = "reviewed";
  item.reviewed_at = new Date().toISOString();
  writeReviewQueue(items);
  return item;
}

function shareToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function normalizeExpiresAt(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw Object.assign(new Error("Invalid expiration date"), { status: 400 });
  return date.toISOString();
}

function createPublicShare(data = {}) {
  const rootId = String(data.rootId || data.root_id || data.root || "");
  const relPath = String(data.path || data.relPath || data.rel_path || "");
  if (!rootId || !relPath) throw Object.assign(new Error("Missing rootId or path"), { status: 400 });
  const resolved = resolveSafe(rootId, relPath);
  const st = fs.statSync(resolved.abs);
  if (!st.isFile() && !st.isDirectory()) throw Object.assign(new Error("Only files and folders can be shared"), { status: 400 });
  if (relContainsExcluded(resolved.rel.split(path.sep).join("/"))) throw Object.assign(new Error("Refusing to share an excluded internal path"), { status: 400 });
  const share = {
    token: shareToken(),
    rootId: resolved.root.id,
    path: resolved.rel,
    type: st.isDirectory() ? "folder" : "file",
    title: String(data.title || path.basename(resolved.abs) || resolved.root.label || resolved.root.id),
    createdAt: new Date().toISOString(),
    expiresAt: normalizeExpiresAt(data.expiresAt || data.expires || ""),
    enabled: data.enabled === false ? false : true,
    note: String(data.note || data.description || "")
  };
  const items = publicShares();
  items.unshift(share);
  writePublicShares(items);
  return share;
}

function publicShareByToken(token) {
  const share = publicShares().find((item) => item.token === token || item.id === token);
  if (!share || share.enabled === false) throw Object.assign(new Error("Not found"), { status: 404 });
  if (share.expiresAt && Date.parse(share.expiresAt) <= Date.now()) throw Object.assign(new Error("Not found"), { status: 404 });
  const resolved = resolveSafe(share.rootId || share.root_id, share.path || share.rel_path);
  const st = fs.statSync(resolved.abs);
  const isFolder = st.isDirectory();
  if (!st.isFile() && !isFolder) throw Object.assign(new Error("Not found"), { status: 404 });
  if (isFolder && share.type !== "folder") throw Object.assign(new Error("Not found"), { status: 404 });
  return { share, resolved, st, isFolder };
}

function resolveShareSub(token, subRel = "") {
  const entry = publicShareByToken(token);
  const cleanSub = String(subRel || "").split(path.sep).join("/");
  if (!entry.isFolder) {
    if (cleanSub) throw Object.assign(new Error("Not found"), { status: 404 });
    return { ...entry, sub: "", target: entry.resolved, targetStat: entry.st };
  }
  if (cleanSub.includes("\0") || relContainsExcluded(cleanSub)) throw Object.assign(new Error("Not found"), { status: 404 });
  const base = entry.resolved.rel.split(path.sep).join("/");
  const target = resolveSafe(entry.share.rootId || entry.share.root_id, base ? `${base}/${cleanSub}` : cleanSub);
  const inside = path.relative(entry.resolved.abs, target.abs);
  if (inside.startsWith("..") || path.isAbsolute(inside)) throw Object.assign(new Error("Not found"), { status: 404 });
  const normalizedInside = inside.split(path.sep).join("/");
  if (relContainsExcluded(normalizedInside)) throw Object.assign(new Error("Not found"), { status: 404 });
  return { ...entry, sub: normalizedInside, target, targetStat: fs.statSync(target.abs) };
}

function disablePublicShare(token) {
  const items = publicShares();
  const share = items.find((item) => item.token === token || item.id === token);
  if (!share) throw Object.assign(new Error("Share not found"), { status: 404 });
  share.enabled = false;
  writePublicShares(items);
  return share;
}

function deletePublicShare(token) {
  const items = publicShares();
  const next = items.filter((item) => item.token !== token && item.id !== token);
  if (next.length === items.length) throw Object.assign(new Error("Share not found"), { status: 404 });
  writePublicShares(next);
  return { token, deleted: true };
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

export { registry, registerArtifact, kind, reviewQueue, addReviewItem, markReviewItemReviewed, recentFiles, searchFiles, publicShares, createPublicShare, disablePublicShare, deletePublicShare, resolveShareSub };

function send(res, status, body, type = "text/html; charset=utf-8", headers = {}) {
  res.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff", ...headers });
  res.end(body);
}

function tailscaleNote() {
  return `tailscale serve --bg --https=${config.port} http://127.0.0.1:${config.port}`;
}

function shell(req, title, body, active = "", opts = {}) {
  // Two shells for one server: `public` is the project homepage surface that is
  // safe to serve through the public tunnel (setup/docs/share links only, never
  // links into the private console, whose routes the public ingress blocks).
  // The default private shell is "My Gateway" — the personal console reached
  // via localhost or the tailnet URL.
  const isPublic = opts.variant === "public";
  const local = `http://${req.headers.host || `127.0.0.1:${config.port}`}`;
  const setupLink = `<a class="${active === "/setup" ? "on" : ""}" href="/setup">Setup</a>`;
  const appLinks = isPublic || config.setupRequired ? "" : `<a class="${active === "/roots" ? "on" : ""}" href="/roots">My Gateway</a><a class="${active === "/recent" ? "on" : ""}" href="/recent">Recent</a><a class="${active === "/search" ? "on" : ""}" href="/search">Search</a><a class="${active === "/review" ? "on" : ""}" href="/review">Review</a><a class="${active === "/artifacts" ? "on" : ""}" href="/artifacts">Artifacts</a><a class="${active === "/shares" ? "on" : ""}" href="/shares">Shares</a>`;
  const status = isPublic
    ? `<div class="status"><span>Project homepage — setup, docs, and unlisted share links</span><span>Your private gateway: <code>http://127.0.0.1:${esc(config.port)}/roots</code> (localhost or tailnet, not this public domain)</span></div>`
    : `<div class="status"><span>${config.setupRequired ? "Setup-only mode" : "Private local mode"}</span><span>Local: <code>${esc(local)}</code></span><span>Tailnet: <code>${esc(tailscaleNote())}</code></span></div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Artifact Gateway</title><link rel="stylesheet" href="/public/styles.css"></head><body>
  <header><a class="brand" href="/">Artifact Gateway <small>v${esc(config.version)}</small></a><nav>${appLinks}${setupLink}<a class="${active === "/about" ? "on" : ""}" href="/about">About</a><a href="/help">Help</a></nav></header>
  <main>${status}${body}</main></body></html>`;
}

function publicShell(title, body, scope = "One file exposed by token") {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Artifact Gateway Share</title><link rel="stylesheet" href="/public/styles.css"></head><body class="share-shell">
  <header><a class="brand" href="/">Artifact Gateway <small>v${esc(config.version)}</small></a><nav><span class="badge">unlisted share</span></nav></header>
  <main><div class="status"><span>Public unlisted link</span><span>${esc(scope)}</span><span>No private roots exposed</span></div>${body}</main></body></html>`;
}

function homepageBody() {
  return `<section class="landing">
    <div class="landing-main">
      <p class="eyebrow">Private artifact observatory</p>
      <h1>Inspect agent output without moving the archive.</h1>
      <p>Artifact Gateway runs on your machine, opens only the folders you allow, and gives you a calm console for Markdown, reports, logs, PDFs, images, code, review queues, and tokenized public shares.</p>
      <div class="actions"><a class="primary" href="/setup">Setup path</a><a href="/about">Safety model</a></div>
      <p class="muted">This is the project homepage: setup, docs, and unlisted share links. Your own files live in <b>My Gateway</b>, the private console at <code>/roots</code> — open it via <code>http://127.0.0.1:${esc(config.port)}/roots</code> or your tailnet URL. The private console is intentionally unreachable through the public domain.</p>
    </div>
    <aside class="terminal-card"><p class="eyebrow">Field Notes</p><b>Three deliberate zones</b><p class="scope">Local roots stay private. Tailnet browsing is opt-in. Public shares reveal one selected file by unguessable token.</p><code>npm install</code><code>npm run gateway -- init --root ~/llmwiki --label "LLM Wiki"</code><code>npm start</code></aside>
  </section>
  <section class="workflow">
    <article><h2>1. Choose roots locally</h2><p>Point the gateway at narrow folders such as <code>~/llmwiki</code> or a project artifact directory. Broad roots are refused by setup.</p></article>
    <article><h2>2. Browse on tailnet</h2><p>Use the private app for roots, recent files, search, review items, and share management from trusted devices.</p></article>
    <article><h2>3. Publish one artifact</h2><p>When something should leave the tailnet, create an unlisted share for that file only. Directory traversal and private links stay closed.</p></article>
  </section>
  <section class="feature-grid">
    <article><b>Wiki-grade reading</b><p>Markdown headings, source toggles, wiki links, and readable text previews for notes and generated reports.</p></article>
    <article><b>Artifact viewers</b><p>HTML, PDF, image, log, JSON, diff, and code previews stay inside allowlisted roots and sandboxed frames.</p></article>
    <article><b>Review queue</b><p>Agents and shortcuts can enqueue links or tasks locally, then you clear them from one operational surface.</p></article>
    <article><b>Share console</b><p>Public pages are unlisted, tokenized, and scoped to one file, with raw and download controls kept explicit.</p></article>
  </section>
  <section class="panel"><p class="eyebrow">Safety Model</p><h2>Small surface, visible boundaries.</h2><div class="compact-list"><span>Allowlisted roots only</span><span>No <code>~</code> or <code>/</code> default</span><span>Localhost bind by default</span><span>Tailscale Serve optional</span><span>Public tunnel needs only homepage/setup/help/static and <code>/share/&lt;token&gt;</code></span><span>Writes only <code>.gateway/*.json</code></span></div></section>`;
}

function setupBody() {
  const command = `npm run gateway -- init --root ~/llmwiki --label "LLM Wiki"`;
  const configStatus = config.setupRequired
    ? `<span class="warn">Missing config: <code>${esc(config.configPath)}</code></span>`
    : `<span class="ok">Config loaded: <code>${esc(config.configPath)}</code></span>`;
  const roots = config.roots.length
    ? config.roots.map((root) => `<a class="row ${root.exists ? "" : "disabled"}" href="${root.exists ? `/root/${encodeURIComponent(root.id)}` : "#"}"><b>${esc(root.label || root.id)}</b><span>${root.exists ? "available" : "missing"} · <code>${esc(root.path)}</code></span></a>`).join("")
    : `<p class="empty">No roots configured yet. Setup mode does not expose files.</p>`;
  return `<section class="hero"><div class="hero-copy"><p class="eyebrow">Setup Console</p><h1>Give the gateway one narrow shelf to watch.</h1><p>${configStatus}</p><p class="muted">Setup mode does not expose files. Once a config exists, the private app can browse only roots listed in that config.</p></div><aside class="terminal-card"><b>Access model</b><p class="scope">Localhost is the control surface. Tailscale Serve makes the same private app reachable to your devices. Public shares are separate token pages for individual files.</p><span class="badge">${config.setupRequired ? "not configured" : "configured"}</span></aside></section>
  <section class="panel"><p class="eyebrow">Copy-Paste Path</p><div class="setup-steps">
    <div><b>1. Install</b><code>npm install</code></div>
    <div><b>2. Create config</b><code>${esc(command)}</code></div>
    <div><b>3. Start locally</b><code>npm start</code></div>
    <div><b>4. Optional tailnet access</b><code>${esc(tailscaleNote())}</code></div>
  </div><p class="muted">Use a project folder such as <code>~/llmwiki</code>, <code>~/LLMWiki</code>, or <code>/srv/llmwiki</code>. The init command refuses broad roots like <code>~</code> and <code>/</code>.</p></section>
  <section class="grid"><div class="panel"><h2>Configured Roots</h2>${roots}</div><div class="panel"><h2>Copy-Paste Review API</h2><pre>curl -s -X POST http://127.0.0.1:${esc(config.port)}/api/review \\
  -H 'content-type: application/json' \\
  -d '{"title":"Review latest report","url":"https://example.invalid/report","source_app":"agent"}'</pre></div></section>`;
}

function setupOnly(req, res, url) {
  if (req.method === "GET" && url.pathname === "/") return send(res, 200, shell(req, "Artifact Gateway", homepageBody(), "", { variant: "public" }));
  if (req.method === "GET" && url.pathname === "/setup") return send(res, 200, shell(req, "Setup", setupBody(), "/setup", { variant: "public" }));
  if (req.method === "GET" && url.pathname === "/about") return send(res, 200, shell(req, "About", homepageBody(), "/about", { variant: "public" }));
  if (req.method === "GET" && url.pathname === "/help") return send(res, 200, shell(req, "Help", `<section class="panel"><h1>Help</h1><p>Setup mode is active because no config file exists.</p><p>Create one with <code>npm run gateway -- init --root ~/llmwiki --label "LLM Wiki"</code>, then restart with <code>npm start</code>.</p></section>`, "", { variant: "public" }));
  if (url.pathname.startsWith("/api/")) return send(res, 503, JSON.stringify({ ok: false, setupRequired: true, configPath: config.configPath }), "application/json; charset=utf-8");
  return send(res, 404, "Setup required", "text/plain");
}

function artifactRow(a) {
  return `<a class="row" href="${fileUrl("root", a.root_id, a.rel_path)}"><b>${esc(a.title || a.rel_path)}</b><span>${esc(a.kind)} · ${esc(a.source_task || a.root_id || "")}</span></a>`;
}

function fileRow(item, suffix = "") {
  return `<a class="row" href="${fileUrl("root", item.root.id, item.rel)}"><b>${esc(item.name || path.basename(item.rel))}</b><span>${esc(item.root.label || item.root.id)} · ${esc(item.rel)} · ${esc(item.kind)} · ${new Date(item.mtimeMs).toLocaleString()}${suffix}</span></a>`;
}

function rootOptions(selected = "") {
  return `<option value="">All roots</option>${config.roots.filter((root) => root.exists).map((root) => `<option value="${esc(root.id)}" ${selected === root.id ? "selected" : ""}>${esc(root.label || root.id)}</option>`).join("")}`;
}

function sortControls(url, sort, order) {
  return `<form class="toolbar" method="get" action="${esc(url.pathname)}">
    ${Array.from(url.searchParams.entries()).filter(([key]) => !["sort", "order"].includes(key)).map(([key, value]) => `<input type="hidden" name="${esc(key)}" value="${esc(value)}">`).join("")}
    <label>Sort <select name="sort"><option value="name" ${sort === "name" ? "selected" : ""}>Name</option><option value="date" ${sort === "date" ? "selected" : ""}>Date</option><option value="type" ${sort === "type" ? "selected" : ""}>Type</option><option value="size" ${sort === "size" ? "selected" : ""}>Size</option></select></label>
    <label>Order <select name="order"><option value="asc" ${order !== "desc" ? "selected" : ""}>Asc</option><option value="desc" ${order === "desc" ? "selected" : ""}>Desc</option></select></label>
    <button>Apply</button>
  </form>`;
}

function reviewRows(items) {
  let previous;
  return items.map((item) => {
    const created = new Date(item.created_at);
    const gap = previous && (previous - created > 30 * 60 * 1000 || previous.toDateString() !== created.toDateString())
      ? `<div class="divider">${esc(created.toDateString())}</div>`
      : "";
    previous = created;
    const meta = [
      item.status,
      item.source_app && `app:${item.source_app}`,
      item.chat_id && `chat:${item.chat_id}`,
      item.session_id && `session:${item.session_id}`,
      item.project && `project:${item.project}`,
      item.source_agent && `agent:${item.source_agent}`
    ].filter(Boolean).join(" · ");
    const href = item.url || item.source_url;
    const title = href ? `<a href="${esc(href)}">${esc(item.title)}</a>` : esc(item.title);
    const done = item.status === "pending" ? `<form method="post" action="/api/review/${encodeURIComponent(item.id)}/reviewed"><button>Reviewed</button></form>` : `<span class="badge">reviewed</span>`;
    return `${gap}<article class="queue-item"><div><b>${title}</b><span>${esc(created.toLocaleString())}</span><span>${esc(meta)}</span>${item.notes ? `<p>${esc(item.notes)}</p>` : ""}</div>${done}</article>`;
  }).join("") || `<p class="empty">No review items match this filter.</p>`;
}

function shareUrl(req, token) {
  const host = req.headers.host || `127.0.0.1:${config.port}`;
  return `http://${host}/share/${encodeURIComponent(token)}`;
}

function shareRows(req, items) {
  return items.map((share) => {
    const token = share.token || share.id;
    const active = share.enabled !== false && (!share.expiresAt || Date.parse(share.expiresAt) > Date.now());
    const url = shareUrl(req, token);
    return `<article class="queue-item"><div><b>${esc(share.title || path.basename(share.path || ""))}</b><span>${active ? "active" : "inactive"} · ${share.type === "folder" ? "folder · " : ""}${esc(share.rootId || share.root_id || "")} · <code>${esc(share.path || share.rel_path || "")}</code></span><span>created ${esc(new Date(share.createdAt || share.created_at || "").toLocaleString())}${share.expiresAt ? ` · expires ${esc(new Date(share.expiresAt).toLocaleString())}` : ""}</span><code>${esc(url)}</code>${share.note ? `<p>${esc(share.note)}</p>` : ""}</div><div class="actions"><a href="/share/${encodeURIComponent(token)}">Open</a><form method="post" action="/api/shares/${encodeURIComponent(token)}/disable"><button>Disable</button></form><form method="post" action="/api/shares/${encodeURIComponent(token)}/delete"><button>Delete</button></form></div></article>`;
  }).join("") || `<p class="empty">No public shares yet.</p>`;
}

function shareMeta(share, st, k, type) {
  const created = share.createdAt || share.created_at ? new Date(share.createdAt || share.created_at).toLocaleString() : "";
  const expires = share.expiresAt ? new Date(share.expiresAt).toLocaleString() : "";
  const scopeCopy = share.type === "folder"
    ? "Anyone with this link can browse this one shared folder. Files outside it, hidden internals, and private gateway routes stay closed."
    : "Anyone with this link can view this one artifact. Private gateway routes and relative file links are not exposed here.";
  return `<aside class="share-aside"><p class="eyebrow">Share Scope</p><p><span class="badge">unlisted ${share.type === "folder" ? "folder" : "file"}</span></p><p class="muted">${scopeCopy}</p><dl class="meta"><div><dt>Kind</dt><dd>${esc(k)}</dd></div><div><dt>Size</dt><dd>${st.size.toLocaleString()} bytes</dd></div><div><dt>MIME</dt><dd>${esc(type)}</dd></div><div><dt>${expires ? "Expires" : "Created"}</dt><dd>${esc(expires || created || "active")}</dd></div></dl></aside>`;
}

function shareCrumbs(token, share, sub) {
  const rootLabel = share.title || path.basename(share.path || "") || "shared folder";
  const segments = String(sub || "").split("/").filter(Boolean);
  const crumbs = [`<a href="/share/${encodeURIComponent(token)}">${esc(rootLabel)}</a>`];
  let acc = "";
  for (const segment of segments) {
    acc = acc ? `${acc}/${segment}` : segment;
    crumbs.push(`<a href="${shareSubUrl(token, "browse", acc)}">${esc(segment)}</a>`);
  }
  return `<p class="crumb">${crumbs.join(" / ")}</p>`;
}

function folderShareDirBody(token, entry, url) {
  const { share, target, sub } = entry;
  const sort = url.searchParams.get("sort") || "name";
  const order = url.searchParams.get("order") || "asc";
  const entries = directoryEntries(target, sort, order, { publicShare: true });
  const rows = entries.map((e) => {
    const childSub = sub ? `${sub}/${e.name}` : e.name;
    return `<a class="row" href="${shareSubUrl(token, "browse", childSub)}"><b>${e.title ? esc(e.title) : esc(e.name)}</b><span>${e.title ? `${esc(e.name)} · ` : ""}${esc(e.kind)} · ${e.size.toLocaleString()} bytes · ${esc(e.mtime.toLocaleString())}</span></a>`;
  }).join("");
  const parent = sub ? `<a class="row" href="${sub.includes("/") ? shareSubUrl(token, "browse", sub.split("/").slice(0, -1).join("/")) : `/share/${encodeURIComponent(token)}`}"><b>..</b><span>Up one folder</span></a>` : "";
  const readmeName = findReadme(target.abs);
  let readme = "";
  if (readmeName && !isExcludedEntry(readmeName)) {
    const readmeAbs = path.join(target.abs, readmeName);
    const p = readPreview(readmeAbs);
    const fm = frontmatter(p.text);
    const fullRel = target.rel ? `${target.rel.split(path.sep).join("/")}/${readmeName}` : readmeName;
    readme = `<section class="reading-frame"><p class="eyebrow">${esc(readmeName)}</p><article class="markdown">${markdown(fm.body, entry.resolved.root.id, fullRel, { folderShare: { token, base: entry.resolved.rel.split(path.sep).join("/") } })}</article></section>`;
  }
  const heading = sub ? sub.split("/").pop() : (share.title || path.basename(target.abs));
  return `<section class="panel">${shareCrumbs(token, share, sub)}<h1>${esc(heading)}</h1>${sortControls(url, sort, order)}${parent}${rows || `<p class="empty">This shared folder is empty (or contains only excluded internal files).</p>`}</section>${readme}`;
}

function publicSharePage(token, subRel = "", url = new URL("http://localhost/")) {
  const entry = resolveShareSub(token, subRel);
  const { share, target, targetStat: st, sub, isFolder } = entry;
  if (isFolder && st.isDirectory()) {
    const pageTitle = sub ? `${sub.split("/").pop()} · ${share.title || ""}` : (share.title || path.basename(target.abs));
    const hero = sub ? "" : `<section class="share-hero"><div class="share-title"><p class="eyebrow">Public Folder</p><h1>${esc(share.title || path.basename(target.abs))}</h1>${share.note ? `<p>${esc(share.note)}</p>` : ""}</div>${shareMeta(share, st, "folder", "directory")}</section>`;
    return publicShell(pageTitle, `${hero}${folderShareDirBody(token, entry, url)}`, "One folder exposed by token");
  }
  const k = kind(target.abs);
  const type = contentType(target.abs);
  const title = sub ? path.basename(target.abs) : (share.title || path.basename(target.abs));
  const raw = isFolder ? shareSubUrl(token, "raw", sub) : `/share/${encodeURIComponent(token)}/raw`;
  const download = isFolder ? shareSubUrl(token, "download", sub) : `/share/${encodeURIComponent(token)}/download`;
  const scope = isFolder ? "One folder exposed by token" : "One file exposed by token";
  const crumbs = isFolder ? shareCrumbs(token, share, sub) : "";
  const hero = (pageTitle) => `<section class="share-hero"><div class="share-title"><p class="eyebrow">${isFolder ? "Shared Folder File" : "Public Artifact"}</p>${crumbs}<h1>${esc(pageTitle)}</h1>${!sub && share.note ? `<p>${esc(share.note)}</p>` : ""}<div class="actions"><a class="primary" href="${raw}">Raw</a><a href="${download}">Download</a></div></div>${shareMeta(share, st, k, type)}</section>`;
  let preview = fallbackPreview(target.abs, st, k, type, path.basename(target.rel));
  if (k === "markdown") {
    const p = readPreview(target.abs);
    const fm = frontmatter(p.text);
    const pageTitle = isFolder ? (fm.data.title || title) : (share.title || fm.data.title || title);
    const mdOpts = isFolder
      ? { folderShare: { token, base: entry.resolved.rel.split(path.sep).join("/") } }
      : { publicShare: true };
    preview = `${tocMarkup(headings(fm.body))}<article class="markdown">${markdown(fm.body, target.root.id, target.rel, mdOpts)}</article><details><summary>Source</summary><pre>${esc(p.text)}</pre></details>`;
    return publicShell(pageTitle, `${hero(pageTitle)}<section class="reading-frame">${preview}</section>`, scope);
  }
  if (k === "html") preview = `<iframe sandbox src="${raw}"></iframe>`;
  else if (k === "image") preview = `<img class="preview" src="${raw}" alt="">`;
  else if (k === "pdf") preview = `<embed src="${raw}" type="application/pdf">`;
  else if (k === "text") preview = `<pre>${esc(readPreview(target.abs).text)}</pre>`;
  return publicShell(title, `${hero(title)}<section class="reading-frame">${preview}</section>`, scope);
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
    if (config.setupRequired) return setupOnly(req, res, url);
    if (req.method === "GET" && parts[0] === "share" && parts[1]) {
      const token = parts[1];
      const section = parts[2] || "";
      if (!section) return send(res, 200, publicSharePage(token, "", url));
      if (section === "browse") return send(res, 200, publicSharePage(token, parts.slice(3).join("/"), url));
      if (["raw", "download"].includes(section)) {
        const { target, targetStat: st } = resolveShareSub(token, parts.slice(3).join("/"));
        if (!st.isFile()) return send(res, 404, "Not found", "text/plain");
        const type = contentType(target.abs);
        const headers = {
          ...(section === "download" ? { "Content-Disposition": attachmentHeader(target.abs) } : {}),
          ...(["text/html; charset=utf-8", "image/svg+xml"].includes(type) ? { "Content-Security-Policy": "sandbox", "Referrer-Policy": "no-referrer" } : {})
        };
        res.writeHead(200, { "Content-Type": type, "Content-Length": st.size, "X-Content-Type-Options": "nosniff", ...headers });
        return fs.createReadStream(target.abs).pipe(res);
      }
      return send(res, 404, "Not found", "text/plain");
    }
    if (req.method === "GET" && url.pathname === "/api/recent") return send(res, 200, JSON.stringify(recentFiles(url.searchParams.get("root") || ""), null, 2), "application/json; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/api/search") return send(res, 200, JSON.stringify(searchFiles(url.searchParams.get("q") || "", url.searchParams.get("root") || ""), null, 2), "application/json; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/api/shares") return send(res, 200, JSON.stringify(publicShares(), null, 2), "application/json; charset=utf-8");
    if (req.method === "POST" && url.pathname === "/api/shares") {
      const share = createPublicShare(await body(req));
      if ((req.headers.accept || "").includes("json")) return send(res, 201, JSON.stringify(share, null, 2), "application/json; charset=utf-8");
      res.writeHead(303, { Location: "/shares" });
      return res.end();
    }
    if (req.method === "POST" && parts[0] === "api" && parts[1] === "shares" && parts[3] === "disable") {
      const share = disablePublicShare(parts[2]);
      if ((req.headers.accept || "").includes("json")) return send(res, 200, JSON.stringify(share, null, 2), "application/json; charset=utf-8");
      res.writeHead(303, { Location: "/shares" });
      return res.end();
    }
    if (req.method === "POST" && parts[0] === "api" && parts[1] === "shares" && parts[3] === "delete") {
      const result = deletePublicShare(parts[2]);
      if ((req.headers.accept || "").includes("json")) return send(res, 200, JSON.stringify(result, null, 2), "application/json; charset=utf-8");
      res.writeHead(303, { Location: "/shares" });
      return res.end();
    }
    if (req.method === "GET" && url.pathname === "/api/review") {
      const status = url.searchParams.get("status") || "";
      const source = url.searchParams.get("source_app") || "";
      const items = reviewQueue()
        .filter((item) => !status || item.status === status)
        .filter((item) => !source || item.source_app === source)
        .sort((a, b) => (a.status === b.status ? Date.parse(b.created_at) - Date.parse(a.created_at) : a.status === "pending" ? -1 : 1));
      return send(res, 200, JSON.stringify(items, null, 2), "application/json; charset=utf-8");
    }
    if (req.method === "POST" && url.pathname === "/api/review") {
      const item = addReviewItem(await body(req));
      return send(res, 201, JSON.stringify(item, null, 2), "application/json; charset=utf-8");
    }
    if (req.method === "POST" && parts[0] === "api" && parts[1] === "review" && parts[3] === "reviewed") {
      const item = markReviewItemReviewed(parts[2]);
      if ((req.headers.accept || "").includes("json")) return send(res, 200, JSON.stringify(item, null, 2), "application/json; charset=utf-8");
      res.writeHead(303, { Location: "/review" });
      return res.end();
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
      return send(res, 200, shell(req, "Artifact Gateway", homepageBody(), "", { variant: "public" }));
    }
    if (req.method === "GET" && url.pathname === "/roots") {
      const roots = config.roots.map((r) => `<a class="card ${r.exists ? "" : "disabled"}" href="${r.exists ? `/root/${encodeURIComponent(r.id)}` : "#"}"><b>${esc(r.label || r.id)}</b><code>${esc(r.path)}</code><span>${r.exists ? "available" : "missing"} · ${esc(r.description || "")}</span></a>`).join("");
      const recent = registry().slice(0, 8).map(artifactRow).join("") || `<p class="empty">No registered artifacts yet.</p>`;
      return send(res, 200, shell(req, "Roots", `<section class="hero"><div class="hero-copy"><p class="eyebrow">My Gateway · Private Console</p><h1>Browse the shelves you explicitly opened.</h1><p class="muted">This is your personal gateway — reachable only via localhost or your tailnet URL, never through the public domain.</p><p>Roots are resolved through the allowlist before any file is read. Use this private surface for browsing, search, review, registration, and share management.</p></div><aside class="terminal-card"><b>Quick register</b><p class="scope">Register a generated file under an allowlisted root, then reopen it from the artifact list.</p><code>npm run gateway -- register &lt;path&gt; --title "..."</code></aside></section><section class="grid"><div><h2>Roots</h2>${roots}</div><div><h2>Recent Artifacts</h2>${recent}</div></section>`, "/roots"));
    }
    if (req.method === "GET" && url.pathname === "/about") {
      return send(res, 200, shell(req, "About", homepageBody(), "/about", { variant: "public" }));
    }
    if (req.method === "GET" && url.pathname === "/setup") {
      return send(res, 200, shell(req, "Setup", setupBody(), "/setup", { variant: "public" }));
    }
    if (req.method === "GET" && url.pathname === "/recent") {
      const rootId = url.searchParams.get("root") || "";
      const rows = recentFiles(rootId).map((item) => fileRow(item)).join("") || `<p class="empty">No files found.</p>`;
      const form = `<form class="toolbar" method="get" action="/recent"><label>Root <select name="root">${rootOptions(rootId)}</select></label><button>Filter</button></form>`;
      return send(res, 200, shell(req, "Recent Files", `<section class="panel"><p class="eyebrow">Time Ordered</p><h1>Recent Files</h1><p class="muted">Newest files across allowlisted roots, capped for quick inspection.</p>${form}${rows}</section>`, "/recent"));
    }
    if (req.method === "GET" && url.pathname === "/search") {
      const q = url.searchParams.get("q") || "";
      const rootId = url.searchParams.get("root") || "";
      const results = q ? searchFiles(q, rootId) : [];
      const rows = results.map((item) => fileRow(item, ` · ${item.match}`)).join("") || `<p class="empty">${q ? "No matches found." : "Search filenames, paths, and bounded Markdown/text contents."}</p>`;
      const form = `<form class="toolbar" method="get" action="/search"><input name="q" value="${esc(q)}" placeholder="Search files"><select name="root">${rootOptions(rootId)}</select><button>Search</button></form>`;
      return send(res, 200, shell(req, "Search", `<section class="panel"><p class="eyebrow">Path + Text</p><h1>Search</h1><p class="muted">Search is bounded to filenames, paths, and readable Markdown/text content under configured roots.</p>${form}${rows}</section>`, "/search"));
    }
    if (req.method === "GET" && url.pathname === "/review") {
      const status = url.searchParams.get("status") || "pending";
      const source = url.searchParams.get("source_app") || "";
      const all = reviewQueue();
      const sources = [...new Set(all.map((item) => item.source_app).filter(Boolean))].sort();
      const items = all
        .filter((item) => status === "all" || item.status === status)
        .filter((item) => !source || item.source_app === source)
        .sort((a, b) => (a.status === b.status ? Date.parse(b.created_at) - Date.parse(a.created_at) : a.status === "pending" ? -1 : 1));
      const form = `<form class="toolbar" method="get" action="/review"><select name="status"><option value="pending" ${status === "pending" ? "selected" : ""}>Pending</option><option value="reviewed" ${status === "reviewed" ? "selected" : ""}>Reviewed</option><option value="all" ${status === "all" ? "selected" : ""}>All</option></select><select name="source_app"><option value="">All sources</option>${sources.map((name) => `<option value="${esc(name)}" ${source === name ? "selected" : ""}>${esc(name)}</option>`).join("")}</select><button>Filter</button></form>`;
      return send(res, 200, shell(req, "Review Queue", `<section class="panel"><p class="eyebrow">Incoming Work</p><h1>Review Queue</h1><p class="muted">Local agents and shortcuts can drop links here without opening filesystem access beyond the configured gateway.</p>${form}${reviewRows(items)}</section>`, "/review"));
    }
    if (req.method === "GET" && url.pathname === "/artifacts") {
      const rows = registry().map(artifactRow).join("") || `<p class="empty">No registered artifacts yet.</p>`;
      return send(res, 200, shell(req, "Artifacts", `<section class="panel"><p class="eyebrow">Pinned Output</p><h1>Registered Artifacts</h1>${rows}</section>`, "/artifacts"));
    }
    if (req.method === "GET" && url.pathname === "/shares") {
      const rows = shareRows(req, publicShares());
      const form = `<form class="toolbar" method="post" action="/api/shares"><label>Root <select name="root">${rootOptions("")}</select></label><input name="path" placeholder="relative/path.md"><input name="title" placeholder="Title"><input name="expires" placeholder="Expires YYYY-MM-DD"><input name="note" placeholder="Note"><button>Share unlisted</button></form>`;
      return send(res, 200, shell(req, "Public Shares", `<section class="panel"><p class="eyebrow">Tokenized Public Artifacts</p><h1>Unlisted Public Shares</h1><p class="muted">Shares expose only one file by unguessable token. Manage this page only through the private gateway, not the public tunnel.</p>${form}${rows}</section>`, "/shares"));
    }
    if (req.method === "GET" && url.pathname === "/help") {
      return send(res, 200, shell(req, "Help", `<section class="panel"><h1>Help</h1><p>Start: <code>npm start</code></p><p>Tailscale: <code>${esc(tailscaleNote())}</code></p><p>Only paths under <code>gateway.config.json</code> roots are served.</p><p>Public domain = project homepage, setup docs, and <code>/share/&lt;token&gt;</code> pages. Your personal console ("My Gateway") is at <code>/roots</code> via localhost or your tailnet URL only.</p></section>`, "", { variant: "public" }));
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
        const sort = url.searchParams.get("sort") || "name";
        const order = url.searchParams.get("order") || "asc";
        const currentParams = url.search;
        const parentPath = path.dirname(r.rel) === "." ? "" : path.dirname(r.rel);
        const parent = r.rel ? `<a class="row" href="${fileUrl("root", rootId, parentPath)}${esc(currentParams)}"><b>..</b><span>Parent</span></a>` : "";
        const rows = directoryEntries(r, sort, order).map((e) => {
          const href = `${fileUrl("root", rootId, e.child)}${currentParams}`;
          return `<a class="row" href="${href}"><b>${e.title ? esc(e.title) : esc(e.name)}</b><span>${e.title ? `${esc(e.name)} · ` : ""}${esc(e.kind)} · ${e.size.toLocaleString()} bytes · ${esc(e.mtime.toLocaleString())}</span></a>`;
        }).join("");
        const relSegments = r.rel ? r.rel.split(path.sep) : [];
        let crumbAcc = "";
        const crumbs = [`<a href="${fileUrl("root", rootId)}">${esc(r.root.label || rootId)}</a>`]
          .concat(relSegments.map((segment) => {
            crumbAcc = crumbAcc ? `${crumbAcc}/${segment}` : segment;
            return `<a href="${fileUrl("root", rootId, crumbAcc)}">${esc(segment)}</a>`;
          }));
        const crumbLine = `<p class="crumb">${crumbs.join(" / ")}</p>`;
        const shareFolderForm = `<form method="post" action="/api/shares"><input type="hidden" name="root" value="${esc(rootId)}"><input type="hidden" name="path" value="${esc(r.rel || ".")}"><input type="hidden" name="title" value="${esc(r.rel ? path.basename(r.rel) : r.root.label || rootId)}"><button>Share folder unlisted</button></form>`;
        const rootActions = `<div class="actions"><a href="/recent?root=${encodeURIComponent(rootId)}">Recent in root</a><a href="/search?root=${encodeURIComponent(rootId)}">Search in root</a>${shareFolderForm}</div>`;
        let landing = "";
        if (!r.rel) {
          const files = walkRoot(r.root, { filesOnly: true, limit: WALK_LIMIT });
          const latest = files.reduce((max, item) => Math.max(max, item.mtimeMs), 0);
          landing = `<section class="hero"><div class="hero-copy"><p class="eyebrow">Mounted Folder</p><h1>${esc(r.root.label || rootId)}</h1><p>${esc(r.root.description || "Allowlisted folder exposed through the private gateway.")}</p><p class="muted"><code>${esc(r.root.path)}</code></p></div><aside class="terminal-card"><b>Folder facts</b><dl class="meta"><div><dt>Files</dt><dd>${files.length.toLocaleString()}${files.length >= WALK_LIMIT ? "+" : ""}</dd></div><div><dt>Last updated</dt><dd>${latest ? esc(new Date(latest).toLocaleString()) : "—"}</dd></div></dl></aside></section>`;
        }
        const readmeName = findReadme(r.abs);
        let readme = "";
        if (readmeName) {
          const p = readPreview(path.join(r.abs, readmeName));
          const fm = frontmatter(p.text);
          const readmeRel = r.rel ? `${r.rel}/${readmeName}` : readmeName;
          readme = `<section class="panel"><p class="eyebrow"><a href="${fileUrl("root", rootId, readmeRel)}">${esc(readmeName)}</a></p><article class="markdown">${markdown(fm.body, rootId, readmeRel)}</article></section>`;
        }
        return send(res, 200, shell(req, r.root.label, `${landing}<section class="panel">${crumbLine}<h1>${esc(r.rel ? path.basename(r.rel) : r.root.label)}</h1>${rootActions}${sortControls(url, sort, order)}${parent}${rows || `<p class="empty">This folder is empty. Drop Markdown or artifacts here and they appear immediately — no re-index step.</p>`}</section>${readme}`));
      }
      const k = kind(r.abs);
      const type = contentType(r.abs);
      const raw = fileUrl("raw", rootId, r.rel);
      const download = fileUrl("download", rootId, r.rel);
      let preview = fallbackPreview(r.abs, st, k, type, r.rel);
      if (k === "markdown") {
        const p = readPreview(r.abs);
        const fm = frontmatter(p.text);
        const pageTitle = fm.data.title || path.basename(r.abs);
        preview = `${tocMarkup(headings(fm.body))}<article class="markdown">${markdown(fm.body, rootId, r.rel)}</article><details><summary>Source</summary><pre>${esc(p.text)}</pre></details>`;
        return send(res, 200, shell(req, pageTitle, `<section class="panel"><p class="crumb">/${esc(rootId)}/${esc(r.rel)}</p><h1>${esc(pageTitle)}</h1><p>${esc(k)} · ${esc(type)} · ${st.size.toLocaleString()} bytes</p><div class="actions"><a href="${raw}">Raw</a><a href="${download}">Download</a><form method="post" action="/api/register"><input type="hidden" name="path" value="${esc(r.abs)}"><input type="hidden" name="title" value="${esc(pageTitle)}"><button>Register</button></form><form method="post" action="/api/shares"><input type="hidden" name="root" value="${esc(rootId)}"><input type="hidden" name="path" value="${esc(r.rel)}"><input type="hidden" name="title" value="${esc(pageTitle)}"><button>Share unlisted</button></form></div>${preview}</section>`));
      } else if (k === "html") preview = `<iframe sandbox src="${fileUrl("isolated", rootId, r.rel)}"></iframe>`;
      else if (k === "image") preview = `<img class="preview" src="${raw}" alt="">`;
      else if (k === "pdf") preview = `<embed src="${raw}" type="application/pdf">`;
      else if (k === "text") preview = `<pre>${esc(readPreview(r.abs).text)}</pre>`;
      return send(res, 200, shell(req, path.basename(r.abs), `<section class="panel"><p class="crumb">/${esc(rootId)}/${esc(r.rel)}</p><h1>${esc(path.basename(r.abs))}</h1><p>${esc(k)} · ${esc(type)} · ${st.size.toLocaleString()} bytes</p><div class="actions"><a href="${raw}">Raw</a><a href="${download}">Download</a><form method="post" action="/api/register"><input type="hidden" name="path" value="${esc(r.abs)}"><input type="hidden" name="title" value="${esc(path.basename(r.abs))}"><button>Register</button></form><form method="post" action="/api/shares"><input type="hidden" name="root" value="${esc(rootId)}"><input type="hidden" name="path" value="${esc(r.rel)}"><input type="hidden" name="title" value="${esc(path.basename(r.abs))}"><button>Share unlisted</button></form></div>${preview}</section>`));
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
    if (config.setupRequired) console.log(`Setup required: run npm run gateway -- init --root ~/llmwiki --label "LLM Wiki"`);
    console.log(`Tailscale: ${tailscaleNote()}`);
    execFile("tailscale", ["ip", "-4"], { timeout: 1000 }, () => {});
  });
}
