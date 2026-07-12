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
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
  });
}

function routeRel(rootPath, filePath) {
  return path.relative(rootPath, filePath).split(path.sep).map(encodeURIComponent).join("/");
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
  const textFile = path.join(tempDir, "captain.txt");
  fs.writeFileSync(textFile, "Plain text should render inline for the captain.\n");
  const noExtFile = path.join(tempDir, "llm-wiki-note");
  fs.writeFileSync(noExtFile, "No extension, but clearly UTF-8 text.\n");
  const binaryFile = path.join(tempDir, "artifact.bin");
  fs.writeFileSync(binaryFile, Buffer.from([0x00, 0x01, 0x02, 0x48, 0x65, 0x6c, 0x6c, 0x6f, 0xff]));

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const health = await get("/api/health");
  const roots = await get("/api/roots");
  const home = await get("/");
  const traversal = await get(`/root/${encodeURIComponent(root.id)}/../../../../etc/passwd`);
  const markdown = await get(`/root/${encodeURIComponent(root.id)}/${tempRel}`);
  const text = await get(`/root/${encodeURIComponent(root.id)}/${routeRel(root.realPath, textFile)}`);
  const noExt = await get(`/root/${encodeURIComponent(root.id)}/${routeRel(root.realPath, noExtFile)}`);
  const binary = await get(`/root/${encodeURIComponent(root.id)}/${routeRel(root.realPath, binaryFile)}`);
  const rawText = await get(`/raw/${encodeURIComponent(root.id)}/${routeRel(root.realPath, textFile)}`);
  const download = await get(`/download/${encodeURIComponent(root.id)}/${routeRel(root.realPath, textFile)}`);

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
    ["markdown relative images", markdown.status === 200 && markdown.body.includes('/raw/llmwiki/notes/image.png')],
    ["txt renders inline detail page", text.status === 200 && text.headers["content-type"].includes("text/html") && text.body.includes("<pre>") && text.body.includes("Plain text should render inline") && text.body.includes(">Download<")],
    ["no-extension text renders via heuristic", noExt.status === 200 && noExt.headers["content-type"].includes("text/html") && noExt.body.includes("looks like UTF-8 text") && noExt.body.includes("No extension, but clearly UTF-8 text.")],
    ["binary root route renders html hex preview", binary.status === 200 && binary.headers["content-type"].includes("text/html") && binary.body.includes("hex/ascii preview") && binary.body.includes("00000000")],
    ["raw route is not forced attachment", rawText.status === 200 && !rawText.headers["content-disposition"] && rawText.body.includes("Plain text should render inline")],
    ["download route is attachment", download.status === 200 && String(download.headers["content-disposition"] || "").startsWith("attachment;") && download.body.includes("Plain text should render inline")]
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
