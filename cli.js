import fs from "node:fs";
import path from "node:path";
import { addReviewItem, config, createPublicShare, deletePublicShare, disablePublicShare, markReviewItemReviewed, publicShares, registerArtifact, registry, reviewQueue } from "./server.js";

const [cmd, subcmd, ...rest] = process.argv.slice(2);
const args = ["review", "share"].includes(cmd) ? rest : [subcmd, ...rest].filter(Boolean);

function opt(name) {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? "" : args[i + 1] || "";
}

function expandHome(value) {
  const input = String(value || "");
  if (input === "~") return process.env.HOME || input;
  if (input.startsWith("~/")) return path.join(process.env.HOME || "", input.slice(2));
  return input;
}

function slug(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "root";
}

function isBroadRoot(rootPath) {
  const resolved = path.resolve(expandHome(rootPath));
  const home = process.env.HOME ? path.resolve(process.env.HOME) : "";
  return resolved === "/" || (home && resolved === home);
}

function initConfig() {
  const rootPath = opt("root");
  const label = opt("label") || path.basename(expandHome(rootPath || "")) || "LLM Wiki";
  const configPath = process.env.GATEWAY_CONFIG ? path.resolve(expandHome(process.env.GATEWAY_CONFIG)) : path.join(process.cwd(), "gateway.config.json");
  const force = args.includes("--force");
  if (!rootPath) throw new Error('Missing required --root, for example: npm run gateway -- init --root ~/llmwiki --label "LLM Wiki"');
  if (isBroadRoot(rootPath)) throw new Error("Refusing to configure a broad root. Use a narrow folder like ~/llmwiki, not ~ or /.");
  if (fs.existsSync(configPath) && !force) throw new Error(`Config already exists: ${configPath}\nRe-run with --force to replace it.`);
  const rootId = slug(opt("id") || label || path.basename(rootPath));
  const configured = {
    version: config.version,
    port: config.port,
    privacyMode: "local-private",
    roots: [
      {
        id: rootId,
        label,
        path: rootPath,
        description: `${label} files and generated artifacts.`
      }
    ]
  };
  fs.writeFileSync(configPath, `${JSON.stringify(configured, null, 2)}\n`, { mode: 0o600 });
  const exists = fs.existsSync(path.resolve(expandHome(rootPath)));
  console.log(`Wrote ${configPath}`);
  console.log(`Root: ${rootPath}${exists ? "" : " (folder does not exist yet)"}`);
  console.log("Next:");
  console.log("  npm start");
  console.log(`  tailscale serve --bg --https=${config.port} http://127.0.0.1:${config.port}`);
}

function usage(code = 0) {
  console.log(`Artifact Gateway v${config.version}

Usage:
  npm run gateway -- init --root ~/llmwiki --label "LLM Wiki" [--id llmwiki]
  npm run gateway -- register <path> --title "Title" [--tags a,b] [--source-task id]
  npm run gateway -- list
  npm run gateway -- share create --root llmwiki --path relative/file.md [--title "Title"] [--expires 2026-08-01]
  npm run gateway -- share create --root llmwiki --path notes/subfolder   (folder share; use --path . for the whole root)
  npm run gateway -- share list
  npm run gateway -- share disable <token>
  npm run gateway -- share delete <token>
  npm run gateway -- review add --title "Read this" --url https://... --source-app omnara --chat-id ...
  npm run gateway -- review list
  npm run gateway -- review done <id>`);
  process.exit(code);
}

try {
  if (!cmd || cmd === "help" || cmd === "--help") usage();
  if (cmd === "init") {
    initConfig();
  } else if (cmd === "list") {
    console.log(JSON.stringify(registry(), null, 2));
  } else if (cmd === "share" && subcmd === "list") {
    console.log(JSON.stringify(publicShares(), null, 2));
  } else if (cmd === "share" && subcmd === "create") {
    console.log(JSON.stringify(createPublicShare({
      root: opt("root"),
      path: opt("path"),
      title: opt("title"),
      expires: opt("expires"),
      note: opt("note")
    }), null, 2));
  } else if (cmd === "share" && subcmd === "disable") {
    const token = args[0];
    if (!token) usage(1);
    console.log(JSON.stringify(disablePublicShare(token), null, 2));
  } else if (cmd === "share" && subcmd === "delete") {
    const token = args[0];
    if (!token) usage(1);
    console.log(JSON.stringify(deletePublicShare(token), null, 2));
  } else if (cmd === "review" && subcmd === "list") {
    console.log(JSON.stringify(reviewQueue(), null, 2));
  } else if (cmd === "review" && subcmd === "add") {
    console.log(JSON.stringify(addReviewItem({
      title: opt("title"),
      url: opt("url"),
      source_url: opt("source-url"),
      source_app: opt("source-app"),
      chat_id: opt("chat-id"),
      session_id: opt("session-id"),
      project: opt("project"),
      source_agent: opt("source-agent"),
      notes: opt("notes")
    }), null, 2));
  } else if (cmd === "review" && ["done", "reviewed"].includes(subcmd)) {
    const id = args[0];
    if (!id) usage(1);
    console.log(JSON.stringify(markReviewItemReviewed(id), null, 2));
  } else if (cmd === "register") {
    const file = args[0];
    if (!file) usage(1);
    console.log(JSON.stringify(registerArtifact(file, {
      title: opt("title"),
      tags: opt("tags"),
      source_project: opt("source-project"),
      source_task: opt("source-task"),
      source_agent: opt("source-agent"),
      notes: opt("notes")
    }), null, 2));
  } else {
    usage(1);
  }
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
