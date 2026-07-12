import { config, registerArtifact, registry } from "./server.js";

const [cmd, ...args] = process.argv.slice(2);

function opt(name) {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? "" : args[i + 1] || "";
}

function usage(code = 0) {
  console.log(`Artifact Gateway v${config.version}

Usage:
  npm run gateway -- register <path> --title "Title" [--tags a,b] [--source-task id]
  npm run gateway -- list`);
  process.exit(code);
}

try {
  if (!cmd || cmd === "help" || cmd === "--help") usage();
  if (cmd === "list") {
    console.log(JSON.stringify(registry(), null, 2));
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
