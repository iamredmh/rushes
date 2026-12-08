#!/usr/bin/env node
// A stand-in for rushes-link (link/main.go) in the server and browser tests: the same arguments, control.json and
// control API, with Tailscale replaced by <dir>/fake.json, which a test writes:
//   { "peers": [{ "id", "host", "online", "lastSeen"? }], "desks": { "<peer id>": { "computer": {...}, "desks": [...] } },
//     "startPort": 4599, "forwardTo": 4580 }
// It starts signed out; GET /signin (the auth URL, opened in a browser) signs it in. /forward answers forwardTo, so a
// test can point a "remote" desk at one running here. With "proxyTo" instead, /forward opens a real forward on a port
// of its own that passes bytes untouched to that desk, as the real helper's does: the browser then sees another port.
import { createServer } from "node:http";
import { createServer as createTcpServer, connect } from "node:net";
import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
};
if (process.argv.includes("--version")) {
  console.log("fake");
  process.exit(0);
}
const dir = arg("--dir");
const name = arg("--name");
if (!dir || !name) process.exit(2);
mkdirSync(dir, { recursive: true });
const token = randomBytes(24).toString("hex");
let signedIn = false;
const fake = () => {
  try {
    return JSON.parse(readFileSync(join(dir, "fake.json"), "utf8"));
  } catch {
    return {};
  }
};
const proxies = new Map();
const proxy = (to) =>
  proxies.get(to) ??
  proxies.set(to, new Promise((ok) => {
    const p = createTcpServer((c) => {
      const d = connect(to, "127.0.0.1");
      c.pipe(d).pipe(c);
      const end = () => { c.destroy(); d.destroy(); };
      c.on("error", end);
      d.on("error", end);
    });
    p.listen(0, "127.0.0.1", () => ok(p.address().port));
  })).get(to);
const log = (line) => {
  try {
    writeFileSync(join(dir, "fake-calls.log"), `${line}\n`, { flag: "a" });
  } catch {}
};

const server = createServer((req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const url = new URL(req.url, "http://x");
  if (req.method === "GET" && url.pathname === "/signin") {
    signedIn = true;
    res.writeHead(200, { "content-type": "text/html" });
    return res.end("<h1>Signed in</h1>");
  }
  if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: "link", message: "wrong token" });
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    log(`${req.method} ${url.pathname} ${body}`);
    const f = fake();
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/status") {
      return send(200, signedIn
        ? { state: "Running", authURL: "", version: "fake", self: { host: name, dns: `${name}.tail.ts.net`, login: "someone@example.com", user: "Someone" } }
        : { state: "NeedsLogin", authURL: `http://127.0.0.1:${server.address().port}/signin`, version: "fake" });
    }
    if (url.pathname === "/peers") return send(200, { peers: signedIn ? (f.peers ?? []) : [] });
    if (parts[0] === "remote" && parts[2] === "desks" && parts.length === 3) {
      const d = f.desks?.[decodeURIComponent(parts[1])];
      return d ? send(200, d) : send(502, { error: "link", message: "that computer didn't answer" });
    }
    if (parts[0] === "remote" && parts[2] === "desks" && parts[4] === "start") return send(200, { id: parts[3], port: f.startPort ?? 4599 });
    if (parts[0] === "remote" && parts[2] === "desks" && parts[4] === "stop") return send(200, { id: parts[3], stopped: true });
    if (url.pathname === "/forward") {
      const b = JSON.parse(body || "{}");
      if (f.proxyTo) return void proxy(f.proxyTo).then((port) => send(200, { port }));
      return send(200, { port: f.forwardTo ?? b.port });
    }
    if (url.pathname === "/logout") {
      signedIn = false;
      return send(200, { ok: true });
    }
    if (url.pathname === "/quit") {
      send(200, { ok: true });
      setTimeout(() => {
        rmSync(join(dir, "control.json"), { force: true });
        process.exit(0);
      }, 50);
      return;
    }
    send(404, { error: "link", message: "not here" });
  });
});

server.listen(0, "127.0.0.1", () => {
  const tmp = join(dir, "control.json.tmp");
  writeFileSync(tmp, JSON.stringify({ pid: process.pid, port: server.address().port, token, version: "fake", name }), { mode: 0o600 });
  renameSync(tmp, join(dir, "control.json"));
});
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => {
  rmSync(join(dir, "control.json"), { force: true });
  process.exit(0);
});
