import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const port = Number(process.env.SMOKE_PORT || 9786);
const setupPort = port + 1;
let activeServer;

function get(path, targetPort = port) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port: targetPort, path }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
  });
}

function post(path, data = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(data);
    const req = http.request({ host: "127.0.0.1", port, path, method: "POST", headers: { "content-type": "application/json", "accept": "application/json", "content-length": Buffer.byteLength(body) } }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

function routeRel(rootPath, filePath) {
  return path.relative(rootPath, filePath).split(path.sep).map(encodeURIComponent).join("/");
}

async function waitFor(path, targetPort) {
  const deadline = Date.now() + 5000;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      return await get(path, targetPort);
    } catch (err) {
      lastErr = err;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw lastErr || new Error(`Timed out waiting for ${path}`);
}

async function main() {
  const sharesPath = path.join(process.cwd(), ".gateway", "public-shares.json");
  const previousShares = fs.existsSync(sharesPath) ? fs.readFileSync(sharesPath, "utf8") : "";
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

  const setupImport = spawnSync(process.execPath, ["-e", "import('./server.js').then((m) => { console.log(JSON.stringify({ setupRequired: m.config.setupRequired, roots: m.config.roots.length })); })"], {
    cwd: process.cwd(),
    env: { ...process.env, GATEWAY_CONFIG: path.join(smokeHome, "missing.json") },
    encoding: "utf8"
  });
  const setupServer = spawn(process.execPath, ["server.js"], {
    cwd: process.cwd(),
    env: { ...process.env, GATEWAY_CONFIG: path.join(smokeHome, "missing.json"), PORT: String(setupPort) },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let setupHome;
  let setupBlocked;
  let setupApiBlocked;
  let setupShareBlocked;
  try {
    setupHome = await waitFor("/setup", setupPort);
    setupBlocked = await get("/root/llmwiki", setupPort);
    setupApiBlocked = await get("/api/review", setupPort);
    setupShareBlocked = await get("/share/not-a-token", setupPort);
  } finally {
    setupServer.kill();
  }
  const initHome = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-gateway-init-"));
  const initConfigPath = path.join(initHome, "gateway.config.json");
  const initResult = spawnSync(process.execPath, [path.join(process.cwd(), "cli.js"), "init", "--root", "~/llmwiki", "--label", "LLM Wiki"], {
    cwd: initHome,
    env: { ...process.env, HOME: initHome, PORT: String(port) },
    encoding: "utf8"
  });
  const broadRoot = spawnSync(process.execPath, [path.join(process.cwd(), "cli.js"), "init", "--root", "~", "--label", "Home"], {
    cwd: fs.mkdtempSync(path.join(os.tmpdir(), "artifact-gateway-broad-")),
    env: { ...process.env, HOME: initHome, PORT: String(port) },
    encoding: "utf8"
  });

  process.env.HOME = smokeHome;
  process.env.GATEWAY_CONFIG = configPath;
  process.env.PORT = String(port);
  const { createPublicShare, disablePublicShare, publicShares, server, config } = await import("../server.js");
  activeServer = server;
  const root = config.roots.find((candidate) => candidate.exists);
  if (!root) throw new Error("No allowlisted roots are available for smoke checks");
  const tempDir = fs.mkdtempSync(path.join(root.realPath, "gateway-smoke-"));
  const tempFile = path.join(tempDir, "fenced-code.md");
  fs.writeFileSync(tempFile, [
    "---",
    "title: Captain Smoke Report",
    "---",
    "# Smoke Report",
    "",
    "This has `inline code` and a fenced block.",
    "",
    "[[Linked|Wiki label]]",
    "",
    "[Relative note](../notes/linked.md)",
    "",
    "[Private root](/root/llmwiki/private.md)",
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
  const alphaFile = path.join(tempDir, "alpha.md");
  const zuluFile = path.join(tempDir, "zulu.md");
  fs.writeFileSync(alphaFile, "# Alpha\nold file\n");
  fs.writeFileSync(zuluFile, "# Zulu\nnew file with SearchNeedle\n");
  fs.utimesSync(alphaFile, new Date("2024-01-01T00:00:00Z"), new Date("2024-01-01T00:00:00Z"));
  fs.utimesSync(zuluFile, new Date("2025-01-01T00:00:00Z"), new Date("2025-01-01T00:00:00Z"));
  const noExtFile = path.join(tempDir, "llm-wiki-note");
  fs.writeFileSync(noExtFile, "No extension, but clearly UTF-8 text.\n");
  const binaryFile = path.join(tempDir, "artifact.bin");
  fs.writeFileSync(binaryFile, Buffer.from([0x00, 0x01, 0x02, 0x48, 0x65, 0x6c, 0x6c, 0x6f, 0xff]));
  fs.writeFileSync(path.join(tempDir, "README.md"), "# Folder Readme\n\nWelcome to the smoke folder. See [[Zulu]].\n");
  fs.writeFileSync(path.join(tempDir, ".hidden-secret"), "should never be public\n");
  fs.mkdirSync(path.join(wikiRoot, ".private-internal"), { recursive: true });

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const health = await get("/api/health");
  const roots = await get("/api/roots");
  const home = await get("/");
  const traversal = await get(`/root/${encodeURIComponent(root.id)}/../../../../etc/passwd`);
  const markdown = await get(`/root/${encodeURIComponent(root.id)}/${tempRel}`);
  const dirByName = await get(`/root/${encodeURIComponent(root.id)}/${routeRel(root.realPath, tempDir)}?sort=name&order=asc`);
  const dirByDate = await get(`/root/${encodeURIComponent(root.id)}/${routeRel(root.realPath, tempDir)}?sort=date&order=desc`);
  const recent = await get(`/recent?root=${encodeURIComponent(root.id)}`);
  const search = await get(`/search?root=${encodeURIComponent(root.id)}&q=SearchNeedle`);
  const text = await get(`/root/${encodeURIComponent(root.id)}/${routeRel(root.realPath, textFile)}`);
  const noExt = await get(`/root/${encodeURIComponent(root.id)}/${routeRel(root.realPath, noExtFile)}`);
  const binary = await get(`/root/${encodeURIComponent(root.id)}/${routeRel(root.realPath, binaryFile)}`);
  const rawText = await get(`/raw/${encodeURIComponent(root.id)}/${routeRel(root.realPath, textFile)}`);
  const download = await get(`/download/${encodeURIComponent(root.id)}/${routeRel(root.realPath, textFile)}`);
  const createdShare = await post("/api/shares", {
    root: root.id,
    path: path.relative(root.realPath, tempFile),
    title: "Smoke Share",
    note: "Share note"
  });
  const share = JSON.parse(createdShare.body);
  const shareList = await get("/api/shares");
  const sharePage = await get(`/share/${share.token}`);
  const shareRaw = await get(`/share/${share.token}/raw`);
  const shareDownload = await get(`/share/${share.token}/download`);
  const invalidShare = await get("/share/not-a-real-token");
  const disabledShare = createPublicShare({ root: root.id, path: path.relative(root.realPath, tempFile), title: "Disabled Smoke Share" });
  disablePublicShare(disabledShare.token);
  const disabledSharePage = await get(`/share/${disabledShare.token}`);
  const expiredShare = createPublicShare({ root: root.id, path: path.relative(root.realPath, tempFile), title: "Expired Smoke Share", expires: "2000-01-01" });
  const expiredSharePage = await get(`/share/${expiredShare.token}`);
  let traversalShareBlocked = false;
  try {
    createPublicShare({ root: root.id, path: "../../../../etc/passwd", title: "Traversal Smoke Share" });
  } catch {
    traversalShareBlocked = true;
  }
  const tempDirRel = path.relative(root.realPath, tempDir).split(path.sep).join("/");
  const createdFolderShare = await post("/api/shares", { root: root.id, path: tempDirRel, title: "Smoke Folder", note: "Folder note" });
  const folderShare = JSON.parse(createdFolderShare.body);
  const folderLanding = await get(`/share/${folderShare.token}`);
  const folderNestedMd = await get(`/share/${folderShare.token}/browse/fenced-code.md`);
  const folderNestedRaw = await get(`/share/${folderShare.token}/raw/captain.txt`);
  const folderTraversal = await get(`/share/${folderShare.token}/browse/%2e%2e/%2e%2e/etc/passwd`);
  const folderHiddenFetch = await get(`/share/${folderShare.token}/browse/.hidden-secret`);
  const disabledFolderShare = createPublicShare({ root: root.id, path: tempDirRel, title: "Disabled Folder" });
  disablePublicShare(disabledFolderShare.token);
  const disabledFolderPage = await get(`/share/${disabledFolderShare.token}`);
  let excludedFolderShareBlocked = false;
  try {
    createPublicShare({ root: root.id, path: ".private-internal", title: "Excluded Folder Share" });
  } catch {
    excludedFolderShareBlocked = true;
  }
  const privateFolderPage = await get(`/root/${encodeURIComponent(root.id)}/${routeRel(root.realPath, tempDir)}`);
  const privateRootLanding = await get(`/root/${encodeURIComponent(root.id)}`);
  const createdReview = await post("/api/review", {
    title: "Smoke review item",
    url: "https://example.com/review",
    source_app: "omnara",
    chat_id: "chat-smoke",
    session_id: "session-smoke",
    project: "artifact-gateway",
    source_agent: "fable"
  });
  const reviewItem = JSON.parse(createdReview.body);
  const reviewList = await get("/api/review?status=pending");
  const reviewPage = await get("/review");
  const reviewed = await post(`/api/review/${reviewItem.id}/reviewed`);
  const reviewedList = await get("/api/review?status=reviewed");

  const checks = [
    ["missing config imports setup mode", setupImport.status === 0 && JSON.parse(setupImport.stdout).setupRequired === true],
    ["setup route explains init", setupHome.status === 200 && setupHome.body.includes("Setup mode does not expose files") && setupHome.body.includes("npm run gateway -- init --root ~/llmwiki")],
    ["setup mode blocks file routes", setupBlocked.status === 404 && setupBlocked.body.includes("Setup required")],
    ["setup mode blocks app APIs", setupApiBlocked.status === 503 && JSON.parse(setupApiBlocked.body).setupRequired === true],
    ["setup mode blocks share routes", setupShareBlocked.status === 404],
    ["cli init writes narrow config", initResult.status === 0 && fs.existsSync(initConfigPath) && JSON.parse(fs.readFileSync(initConfigPath, "utf8")).roots[0].path === "~/llmwiki"],
    ["cli init refuses broad root", broadRoot.status !== 0 && broadRoot.stderr.includes("Refusing to configure a broad root")],
    ["GATEWAY_CONFIG loaded", config.configPath === configPath],
    ["tilde root expanded", root.exists && root.realPath === fs.realpathSync(wikiRoot)],
    ["health", health.status === 200 && JSON.parse(health.body).version === config.version],
    ["roots", roots.status === 200 && Array.isArray(JSON.parse(roots.body))],
    ["home", home.status === 200 && home.body.includes("Artifact Gateway")],
    ["path traversal blocked", traversal.status >= 400],
    ["markdown fenced code", markdown.status === 200 && markdown.body.includes('<pre><code class="language-js">') && markdown.body.includes("const answer = 42;")],
    ["markdown inline code", markdown.status === 200 && markdown.body.includes("<code>inline code</code>")],
    ["markdown frontmatter title", markdown.status === 200 && markdown.body.includes("<h1>Captain Smoke Report</h1>")],
    ["markdown table of contents", markdown.status === 200 && markdown.body.includes('class="toc"') && markdown.body.includes('href="#smoke-report"')],
    ["markdown wiki links", markdown.status === 200 && markdown.body.includes('/root/llmwiki/notes/linked.md') && markdown.body.includes("Wiki label")],
    ["markdown fences not paragraphs", markdown.status === 200 && !markdown.body.includes("<p>```js</p>") && !markdown.body.includes("<p>```</p>")],
    ["markdown relative links", markdown.status === 200 && markdown.body.includes('/root/llmwiki/notes/linked.md')],
    ["markdown relative images", markdown.status === 200 && markdown.body.includes('/raw/llmwiki/notes/image.png')],
    ["directory sort by name", dirByName.status === 200 && dirByName.body.indexOf("alpha.md") < dirByName.body.indexOf("zulu.md")],
    ["directory sort by date", dirByDate.status === 200 && dirByDate.body.indexOf("zulu.md") < dirByDate.body.indexOf("alpha.md")],
    ["recent files view", recent.status === 200 && recent.body.includes("Recent Files") && recent.body.indexOf("zulu.md") < recent.body.indexOf("alpha.md")],
    ["search finds text content", search.status === 200 && search.body.includes("zulu.md") && search.body.includes("content")],
    ["txt renders inline detail page", text.status === 200 && text.headers["content-type"].includes("text/html") && text.body.includes("<pre>") && text.body.includes("Plain text should render inline") && text.body.includes(">Download<")],
    ["no-extension text renders via heuristic", noExt.status === 200 && noExt.headers["content-type"].includes("text/html") && noExt.body.includes("looks like UTF-8 text") && noExt.body.includes("No extension, but clearly UTF-8 text.")],
    ["binary root route renders html hex preview", binary.status === 200 && binary.headers["content-type"].includes("text/html") && binary.body.includes("hex/ascii preview") && binary.body.includes("00000000")],
    ["raw route is not forced attachment", rawText.status === 200 && !rawText.headers["content-disposition"] && rawText.body.includes("Plain text should render inline")],
    ["download route is attachment", download.status === 200 && String(download.headers["content-disposition"] || "").startsWith("attachment;") && download.body.includes("Plain text should render inline")],
    ["share create API", createdShare.status === 201 && share.title === "Smoke Share" && share.rootId === root.id && share.token.length >= 32],
    ["share list API", shareList.status === 200 && JSON.parse(shareList.body).some((item) => item.token === share.token)],
    ["share registry", publicShares().some((item) => item.token === share.token && item.path === path.relative(root.realPath, tempFile))],
    ["share page", sharePage.status === 200 && sharePage.body.includes("Smoke Share") && sharePage.body.includes("Public unlisted link") && !sharePage.body.includes('href="/root/') && !sharePage.body.includes('src="/raw/')],
    ["share raw", shareRaw.status === 200 && shareRaw.body.includes("# Smoke Report")],
    ["share download", shareDownload.status === 200 && String(shareDownload.headers["content-disposition"] || "").startsWith("attachment;")],
    ["invalid share 404", invalidShare.status === 404],
    ["disabled share 404", disabledSharePage.status === 404],
    ["expired share 404", expiredSharePage.status === 404],
    ["share traversal blocked", traversalShareBlocked],
    ["folder share create API", createdFolderShare.status === 201 && folderShare.type === "folder" && folderShare.token.length >= 32],
    ["folder share landing browses", folderLanding.status === 200 && folderLanding.body.includes("Smoke Folder") && folderLanding.body.includes("captain.txt") && folderLanding.body.includes("Folder Readme") && !folderLanding.body.includes('href="/root/')],
    ["folder share hides excluded entries", folderLanding.status === 200 && !folderLanding.body.includes(".hidden-secret")],
    ["folder share nested markdown view", folderNestedMd.status === 200 && folderNestedMd.body.includes("Captain Smoke Report") && folderNestedMd.body.includes(`/share/${folderShare.token}/`) && !folderNestedMd.body.includes('href="/root/') && !folderNestedMd.body.includes('src="/raw/')],
    ["folder share nested raw", folderNestedRaw.status === 200 && folderNestedRaw.body.includes("Plain text should render inline")],
    ["folder share traversal blocked", folderTraversal.status >= 400],
    ["folder share excluded fetch 404", folderHiddenFetch.status === 404],
    ["disabled folder share 404", disabledFolderPage.status === 404],
    ["excluded folder share creation refused", excludedFolderShareBlocked],
    ["private folder page has share + breadcrumbs", privateFolderPage.status === 200 && privateFolderPage.body.includes("Share folder unlisted") && privateFolderPage.body.includes('class="crumb"') && privateFolderPage.body.includes("Folder Readme")],
    ["private root landing shows folder facts", privateRootLanding.status === 200 && privateRootLanding.body.includes("Folder facts") && privateRootLanding.body.includes("Mounted Folder")],
    ["review enqueue API", createdReview.status === 201 && reviewItem.title === "Smoke review item" && reviewItem.source_app === "omnara"],
    ["review list API", reviewList.status === 200 && JSON.parse(reviewList.body).some((item) => item.id === reviewItem.id && item.status === "pending")],
    ["review page renders", reviewPage.status === 200 && reviewPage.body.includes("Review Queue") && reviewPage.body.includes("Smoke review item") && reviewPage.body.includes("chat:chat-smoke")],
    ["review mark reviewed API", reviewed.status === 200 && JSON.parse(reviewed.body).status === "reviewed" && JSON.parse(reviewedList.body).some((item) => item.id === reviewItem.id && item.status === "reviewed")]
  ];

  for (const [name, ok] of checks) {
    console.log(`${ok ? "ok" : "not ok"} - ${name}`);
    if (!ok) process.exitCode = 1;
  }

  fs.rmSync(tempDir, { recursive: true, force: true });
  fs.rmSync(initHome, { recursive: true, force: true });
  fs.rmSync(smokeHome, { recursive: true, force: true });
  if (previousShares) fs.writeFileSync(sharesPath, previousShares, { mode: 0o600 });
  else fs.rmSync(sharesPath, { force: true });
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => activeServer?.close());
