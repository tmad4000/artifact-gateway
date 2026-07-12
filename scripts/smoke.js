import http from "node:http";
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
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const health = await get("/api/health");
  const roots = await get("/api/roots");
  const home = await get("/");
  const traversal = await get("/root/firstmate-reports/../../../../etc/passwd");

  const checks = [
    ["health", health.status === 200 && JSON.parse(health.body).version === config.version],
    ["roots", roots.status === 200 && Array.isArray(JSON.parse(roots.body))],
    ["home", home.status === 200 && home.body.includes("Artifact Gateway")],
    ["path traversal blocked", traversal.status >= 400]
  ];

  for (const [name, ok] of checks) {
    console.log(`${ok ? "ok" : "not ok"} - ${name}`);
    if (!ok) process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => server.close());
