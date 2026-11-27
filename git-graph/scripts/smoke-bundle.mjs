/**
 * 不依赖 node_modules 的冒烟：证明 dist/server.mjs 是自包含的，
 * 装好的插件直接 `node dist/server.mjs` 就能跑（宿主正是这样启动它）。
 *
 * 用法：node scripts/smoke-bundle.mjs
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = join(here, "..", "dist", "server.mjs");
// 服务端声明支持 2025-11-25 起的一系列版本；用最新的那个握手。
const PROTOCOL = "2025-11-25";

const repo = mkdtempSync(join(tmpdir(), "gg-bundle-"));
const git = (args, env) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, ...env } }).trim();
const commit = (file, message, time) => {
  writeFileSync(join(repo, file), message);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", message], { GIT_AUTHOR_DATE: time, GIT_COMMITTER_DATE: time });
};

git(["init", "-q", "-b", "main"]);
git(["config", "user.name", "Bundle"]);
git(["config", "user.email", "bundle@example.com"]);
git(["config", "commit.gpgsign", "false"]);
commit("a.txt", "first", "2026-02-01T09:00:00+08:00");
git(["tag", "v1"]);
git(["checkout", "-q", "-b", "feat/x"]);
commit("b.txt", "feat: x", "2026-02-02T09:00:00+08:00");
git(["checkout", "-q", "main"]);
commit("c.txt", "fix: y", "2026-02-03T09:00:00+08:00");
git(["merge", "-q", "--no-ff", "feat/x", "-m", "Merge feat/x"]);

const child = spawn(process.execPath, [serverPath], {
  cwd: repo,
  env: { ...process.env, ZCODE_WORKSPACE_ROOT: repo },
  stdio: ["pipe", "pipe", "pipe"],
});
child.stderr.on("data", (chunk) => process.stderr.write(`[server] ${chunk}`));

let buffer = "";
const pending = new Map();
child.stdout.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.id !== undefined && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      message.error ? reject(new Error(message.error.message)) : resolve(message.result);
    }
  }
});

let nextId = 1;
const request = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    setTimeout(() => pending.delete(id) && reject(new Error(`timeout: ${method}`)), 20_000).unref();
  });

const checks = [];
const check = (name, ok, extra = "") => {
  checks.push(ok);
  console.log(`${ok ? "  ok  " : " FAIL "}${name}${extra ? ` — ${extra}` : ""}`);
};

try {
  const init = await request("initialize", {
    protocolVersion: PROTOCOL,
    capabilities: {},
    clientInfo: { name: "bundle-smoke", version: "0.0.0" },
  });
  check("自包含 bundle 可启动并握手", init?.serverInfo?.name === "git-graph", init?.protocolVersion);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);

  const tools = await request("tools/list", {});
  check("四个工具就绪", (tools?.tools ?? []).length === 4);

  const graph = await request("tools/call", { name: "load_graph", arguments: { offset: 0, limit: 10 } });
  const page = graph?.structuredContent;
  check("真实仓库取数正常", page?.commits?.length === 4, `${page?.branches?.length} 分支 / ${page?.tags?.length} 标签`);

  const merge = page.commits.find((item) => item.parents.length === 2);
  const detail = await request("tools/call", { name: "load_commit", arguments: { id: merge.id } });
  check("提交详情正常", detail?.structuredContent?.files?.length >= 1);
} catch (error) {
  console.error("冒烟失败:", error.message);
  checks.push(false);
} finally {
  child.stdin.end();
  child.kill();
  await new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", resolve);
    setTimeout(resolve, 3_000).unref();
  });
  try {
    rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    console.warn("临时仓库未能删除:", repo);
  }
}

const passed = checks.filter(Boolean).length;
console.log(`\n${passed}/${checks.length} 项通过`);
process.exit(passed === checks.length ? 0 : 1);
