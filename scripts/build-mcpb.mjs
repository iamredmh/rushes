#!/usr/bin/env node
// Builds rushes-<version>.mcpb: the MCP server as one file for Claude Desktop's
// "Install extension" and for Smithery, which lists local servers as bundles.
//
//   npm run build && node scripts/build-mcpb.mjs [out-dir]
//
// The bundle carries dist/, web-dist/, skills/ and the production node_modules,
// so it runs without npx or a network. The MCP server starts its desk with
// process.execPath and its own dist/cli/index.js, both inside the bundle.
// Before packing, the staged server is started and asked for its tools; the
// list goes into manifest.json and a server that won't answer fails the build.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const repo = resolve(fileURLToPath(new URL("..", import.meta.url)));
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
const outDir = resolve(process.argv[2] ?? join(repo, "dist-mcpb"));
const out = join(outDir, `rushes-${pkg.version}.mcpb`);

for (const need of ["dist/cli/index.js", "web-dist/index.html"]) {
  if (!existsSync(join(repo, need))) throw new Error(`${need} is missing: run npm run build first.`);
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status})`);
}

const stage = mkdtempSync(join(tmpdir(), "rushes-mcpb-"));
const scratch = mkdtempSync(join(tmpdir(), "rushes-mcpb-run-"));
try {
  for (const f of ["dist", "web-dist", "skills", "package.json", "package-lock.json", "README.md", "LICENSE"]) {
    cpSync(join(repo, f), join(stage, f), { recursive: true });
  }
  cpSync(join(repo, "docs/brand/app-icon-512.png"), join(stage, "icon.png"));
  run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], stage);
  rmSync(join(stage, "package-lock.json"));

  // Ask the staged server for its tools, from a folder that isn't a project.
  const client = new Client({ name: "build-mcpb", version: pkg.version });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [join(stage, "dist/cli/index.js"), "mcp"], cwd: scratch, stderr: "ignore" }),
  );
  const { tools } = await client.listTools();
  await client.close();
  if (tools.length === 0) throw new Error("The staged MCP server listed no tools.");

  const manifest = {
    manifest_version: "0.3",
    name: "rushes",
    display_name: "Rushes",
    version: pkg.version,
    description: "Review desk for AI-made video: pin a note to the exact frame and your agent fixes it.",
    long_description:
      "Rushes is a review desk for video your agent makes. Open a cut, pin notes to exact frames, edit the script, pick voice reads, music beds and sound effects, then press Send to agent. Your agent reads every note through these tools, makes the fixes and posts the next version back to the desk. It runs on your machine: the desk opens in your browser, and nothing is uploaded.",
    author: { name: "Red Morley Hewitt", email: "hello@tryrushes.com", url: "https://tryrushes.com" },
    homepage: "https://tryrushes.com",
    documentation: "https://github.com/iamredmh/rushes#readme",
    support: "https://github.com/iamredmh/rushes/issues",
    repository: { type: "git", url: "https://github.com/iamredmh/rushes" },
    license: pkg.license,
    icon: "icon.png",
    keywords: ["video", "video-review", "review", "voiceover", "music", "sound-effects", "remotion", "hyperframes"],
    server: {
      type: "node",
      entry_point: "dist/cli/index.js",
      mcp_config: { command: "node", args: ["${__dirname}/dist/cli/index.js", "mcp"] },
    },
    tools: tools.map((t) => ({ name: t.name, description: (t.description ?? "").split("\n")[0] })),
    compatibility: {
      platforms: ["darwin", "win32", "linux"],
      runtimes: { node: pkg.engines.node },
    },
  };
  writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

  mkdirSync(outDir, { recursive: true });
  rmSync(out, { force: true });
  run("npx", ["-y", "@anthropic-ai/mcpb@2.1.2", "validate", join(stage, "manifest.json")], repo);
  run("npx", ["-y", "@anthropic-ai/mcpb@2.1.2", "pack", stage, out], repo);
  console.log(`\n${out} (${tools.length} tools)`);
} finally {
  rmSync(stage, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
}
