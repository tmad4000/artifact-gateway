import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { server, config } from "../server.js";

const port = Number(process.env.SMOKE_PORT || 9786);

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
  const root = config.roots.find((candidate) => candidate.exists);
  if (!root) throw new Error("No allowlisted roots are available for smoke checks");
  const tempDir = fs.mkdtempSync(path.join(root.realPath, "gateway-smoke-"));
  const tempFile = path.join(tempDir, "fenced-code.md");
  fs.writeFileSync(tempFile, [
    "# Smoke Report",
    "",
    "This has `inline code` and a fenced block.",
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
  const traversal = await get("/root/firstmate-reports/../../../../etc/passwd");
  const markdown = await get(`/root/${encodeURIComponent(root.id)}/${tempRel}`);

  const checks = [
    ["health", health.status === 200 && JSON.parse(health.body).version === config.version],
    ["roots", roots.status === 200 && Array.isArray(JSON.parse(roots.body))],
    ["home", home.status === 200 && home.body.includes("Artifact Gateway")],
    ["path traversal blocked", traversal.status >= 400],
    ["markdown fenced code", markdown.status === 200 && markdown.body.includes('<pre><code class="language-js">') && markdown.body.includes("const answer = 42;")],
    ["markdown inline code", markdown.status === 200 && markdown.body.includes("<code>inline code</code>")],
    ["markdown fences not paragraphs", markdown.status === 200 && !markdown.body.includes("<p>```js</p>") && !markdown.body.includes("<p>```</p>")]
  ];

  for (const [name, ok] of checks) {
    console.log(`${ok ? "ok" : "not ok"} - ${name}`);
    if (!ok) process.exitCode = 1;
  }

  fs.rmSync(tempDir, { recursive: true, force: true });
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => server.close());
