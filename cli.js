import { addReviewItem, config, markReviewItemReviewed, registerArtifact, registry, reviewQueue } from "./server.js";

const [cmd, subcmd, ...rest] = process.argv.slice(2);
const args = cmd === "review" ? rest : [subcmd, ...rest].filter(Boolean);

function opt(name) {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? "" : args[i + 1] || "";
}

function usage(code = 0) {
  console.log(`Artifact Gateway v${config.version}

Usage:
  npm run gateway -- register <path> --title "Title" [--tags a,b] [--source-task id]
  npm run gateway -- list
  npm run gateway -- review add --title "Read this" --url https://... --source-app omnara --chat-id ...
  npm run gateway -- review list
  npm run gateway -- review done <id>`);
  process.exit(code);
}

try {
  if (!cmd || cmd === "help" || cmd === "--help") usage();
  if (cmd === "list") {
    console.log(JSON.stringify(registry(), null, 2));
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
