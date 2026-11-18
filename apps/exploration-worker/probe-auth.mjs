import { ExplorationWorker } from "./dist/index.js";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/login" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const f = new URLSearchParams(body);
      if (f.get("username") === "ada" && f.get("password") === "pw12345") {
        res.writeHead(302, { Location: "/", "Set-Cookie": "sid=ok; Path=/; HttpOnly" });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end('<form method="POST" action="/login"><input type="text" name="username"><input type="password" name="password"><button type="submit">Sign in</button></form>');
    });
    return;
  }
  if (url.pathname === "/login") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end('<form method="POST" action="/login"><input type="text" name="username"><input type="password" name="password"><button type="submit">Sign in</button></form>');
    return;
  }
  if (url.pathname === "/private") {
    res.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": "seen=1; Path=/" });
    res.end("<html><head><title>Dashboard</title></head><body><h1>Private</h1></body></html>");
    return;
  }
  res.writeHead(404); res.end("nope");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;
const dir = mkdtempSync(join(tmpdir(), "probe-"));
const worker = new ExplorationWorker({ headless: true });
const out = await worker.explore({
  startUrl: `${origin}/private`,
  scope: { allowedDomains: ["127.0.0.1"], includeSubdomains: false },
  limits: { maxPages: 1, maxDepth: 1, settleTimeoutMs: 300, pageTimeoutMs: 10000 },
  artifactDir: dir,
  auth: { credentials: { username: "ada", password: "pw12345" }, loginUrl: `${origin}/login` },
  saveStorageStatePath: join(dir, "session.json"),
  logger: { info: (...a) => console.log("[info]", ...a), warn: (...a) => console.warn("[warn]", ...a), debug: () => {} },
});
console.log("dir", dir);
console.log("auth", JSON.stringify(out.run.summary.authentication));
const { existsSync, readdirSync } = await import("node:fs");
console.log("files", readdirSync(dir));
console.log("session exists", existsSync(join(dir, "session.json")));
await worker.dispose();
server.close();
