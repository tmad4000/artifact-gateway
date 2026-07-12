import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const port = Number(process.env.SMOKE_PORT || 9786);
let activeServer;

function get(path) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
  });
}

async function main() {
  const smokeHome = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-gateway-home-"));
  const wikiRoot = path.join(smokeHome, "llmwiki");
  const nestedDir = path.join(wikiRoot, "notes");
  fs.mkdirSync(nestedDir, { recursive: true });
  fs.writeFileSync(path.join(nestedDir, "linked.md"), "# Linked Note\n");
  fs.writeFileSync(path.join(nestedDir, "image.png"), "not really an image");
  const configPath = path.join(smokeHome, "gateway.config.json");
  fs.writeFileSync(configPath, `${JSON.stringify({
    version: "0.1.0",
    port,
    roots: [
      {
        id: "llmwiki",
        label: "LLM Wiki",
        path: "~/llmwiki",
        description: "Smoke-test wiki root."
      }
    ]
  }, null, 2)}\n`);

  const missingConfig = spawnSync(process.execPath, ["-e", "import('./server.js').catch((err) => { console.error(err.message); process.exit(1); })"], {
    cwd: process.cwd(),
    env: { ...process.env, GATEWAY_CONFIG: path.join(smokeHome, "missing.json") },
    encoding: "utf8"
  });

  process.env.HOME = smokeHome;
  process.env.GATEWAY_CONFIG = configPath;
  process.env.PORT = String(port);
  const { server, config } = await import("../server.js");
  activeServer = server;
  const root = config.roots.find((candidate) => candidate.exists);
  if (!root) throw new Error("No allowlisted roots are available for smoke checks");
  const tempDir = fs.mkdtempSync(path.join(root.realPath, "gateway-smoke-"));
  const tempFile = path.join(tempDir, "fenced-code.md");
  fs.writeFileSync(tempFile, [
    "# Smoke Report",
    "",
    "This has `inline code` and a fenced block.",
    "",
    "[Relative note](../notes/linked.md)",
    "",
    "![Relative image](../notes/image.png)",
    "",
    "```js",
    "const answer = 42;",
    "console.log(answer);",
    "```",
    ""
  ].join("\n"));
  const tempRel = path.relative(root.realPath, tempFile).split(path.sep).map(encodeURIComponent).join("/");

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const health = await get("/api/health");
  const roots = await get("/api/roots");
  const home = await get("/");
  const traversal = await get(`/root/${encodeURIComponent(root.id)}/../../../../etc/passwd`);
  const markdown = await get(`/root/${encodeURIComponent(root.id)}/${tempRel}`);

  const checks = [
    ["missing config fails clearly", missingConfig.status !== 0 && missingConfig.stderr.includes("Missing config file")],
    ["GATEWAY_CONFIG loaded", config.configPath === configPath],
    ["tilde root expanded", root.exists && root.realPath === fs.realpathSync(wikiRoot)],
    ["health", health.status === 200 && JSON.parse(health.body).version === config.version],
    ["roots", roots.status === 200 && Array.isArray(JSON.parse(roots.body))],
    ["home", home.status === 200 && home.body.includes("Artifact Gateway")],
    ["path traversal blocked", traversal.status >= 400],
    ["markdown fenced code", markdown.status === 200 && markdown.body.includes('<pre><code class="language-js">') && markdown.body.includes("const answer = 42;")],
    ["markdown inline code", markdown.status === 200 && markdown.body.includes("<code>inline code</code>")],
    ["markdown fences not paragraphs", markdown.status === 200 && !markdown.body.includes("<p>```js</p>") && !markdown.body.includes("<p>```</p>")],
    ["markdown relative links", markdown.status === 200 && markdown.body.includes('/root/llmwiki/notes/linked.md')],
    ["markdown relative images", markdown.status === 200 && markdown.body.includes('/raw/llmwiki/notes/image.png')]
  ];

  for (const [name, ok] of checks) {
    console.log(`${ok ? "ok" : "not ok"} - ${name}`);
    if (!ok) process.exitCode = 1;
  }

  fs.rmSync(tempDir, { recursive: true, force: true });
  fs.rmSync(smokeHome, { recursive: true, force: true });
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => activeServer?.close());
