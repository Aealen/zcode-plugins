/**
 * 端到端冒烟：打包后的 dist/server.mjs 用 stdio 起一个真实的 MCP 服务，
 * 走完整的 initialize → tools/list → tools/call → resources/read 流程。
 *
 * 用法：node scripts/smoke.mjs [仓库目录]
 * 省略目录时在临时目录里造一个带有合并与标签的小仓库。
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = join(here, "..", "dist", "server.mjs");

const madeTemp = !process.argv[2];
const repo = process.argv[2] ?? makeRepo();
if (madeTemp) console.log("临时仓库:", repo);

function git(args, env = {}) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, ...env } }).trim();
}

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "gg-smoke-"));
  const run = (args, env) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, ...env } }).trim();
  run(["init", "-q", "-b", "main"]);
  run(["config", "user.name", "Smoke"]);
  run(["config", "user.email", "smoke@example.com"]);
  run(["config", "commit.gpgsign", "false"]);
  const commit = (file, message, time) => {
    writeFileSync(join(dir, file), message);
    run(["add", "-A"]);
    run(["commit", "-q", "-m", message], { GIT_AUTHOR_DATE: time, GIT_COMMITTER_DATE: time });
  };
  commit("a.txt", "first", "2026-01-01T10:00:00+08:00");
  run(["tag", "v1"]);
  run(["checkout", "-q", "-b", "feat/x"]);
  commit("b.txt", "feat: x", "2026-01-02T10:00:00+08:00");
  run(["checkout", "-q", "main"]);
  commit("c.txt", "fix: y", "2026-01-03T10:00:00+08:00");
  run(["merge", "-q", "--no-ff", "feat/x", "-m", "Merge feat/x"]);
  return dir;
}

const child = spawn(process.execPath, [serverPath], {
  cwd: repo,
  env: { ...process.env, ZCODE_WORKSPACE_ROOT: repo },
  stdio: ["pipe", "pipe", "pipe"],
});
child.stderr.on("data", (chunk) => process.stderr.write(`[server] ${chunk}`));

let buffer = "";
const pending = new Map();
const notifications = [];
child.stdout.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      console.error("无法解析的输出:", line.slice(0, 200));
      continue;
    }
    if (message.id !== undefined && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(`${message.error.code}: ${message.error.message}`));
      else resolve(message.result);
    } else {
      notifications.push(message);
    }
  }
});

let nextId = 1;
function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`超时：${method}`));
    }, 20_000).unref();
  });
}
function notify(method, params) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
}

const checks = [];
function check(name, condition, detail = "") {
  checks.push({ name, ok: !!condition, detail });
  console.log(`${condition ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
}

try {
  const init = await request("initialize", {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "git-graph-smoke", version: "0.0.0" },
  });
  check("initialize 握手成功", init?.serverInfo?.name === "git-graph", JSON.stringify(init?.serverInfo));
  notify("notifications/initialized", {});

  const tools = await request("tools/list", {});
  const names = (tools?.tools ?? []).map((tool) => tool.name).sort();
  check(
    "注册五个工具",
    names.join(",") === "git_overview,load_commit,load_diff,load_graph,open_git_graph",
    names.join(","),
  );
  const openTool = tools.tools.find((tool) => tool.name === "open_git_graph");
  check(
    "open_git_graph 声明了面板资源与侧栏位置",
    openTool?._meta?.ui?.resourceUri === "ui://git-graph/panel.html" && openTool?._meta?.ui?.surface === "graph",
    JSON.stringify(openTool?._meta?.ui),
  );
  const loadGraph = tools.tools.find((tool) => tool.name === "load_graph");
  check("load_graph 仅对页面可见", JSON.stringify(loadGraph?._meta?.ui?.visibility) === '["app"]');
  const loadDiff = tools.tools.find((tool) => tool.name === "load_diff");
  check("load_diff 仅对页面可见", JSON.stringify(loadDiff?._meta?.ui?.visibility) === '["app"]');

  const resources = await request("resources/list", {});
  const panel = (resources?.resources ?? []).find((item) => item.uri === "ui://git-graph/panel.html");
  check("注册了面板 HTML 资源", !!panel, panel?.mimeType);

  const read = await request("resources/read", { uri: "ui://git-graph/panel.html" });
  const html = read?.contents?.[0]?.text ?? "";
  check("面板 HTML 可读取且带内联样式与脚本", html.includes("<title>Git Graph</title>") && html.includes("--gg-lane-0"));

  const graph = await request("tools/call", { name: "load_graph", arguments: { offset: 0, limit: 50 } });
  const page = graph?.structuredContent;
  check("load_graph 返回提交", page?.commits?.length === 4, `commits=${page?.commits?.length} total=${page?.total}`);
  check("分支与标签装饰齐全", page?.branches?.some((branch) => branch.name === "feat/x") && page?.tags?.some((tag) => tag.name === "v1"));
  const merge = page.commits.find((commit) => commit.parents.length === 2);
  check("能读到合并提交", !!merge, merge?.summary);
  const decorated = page.commits.filter((commit) => (page.decorations?.[commit.id] ?? []).length > 0);
  check("HEAD 与标签挂在提交上", decorated.length >= 2, decorated.map((commit) => page.decorations[commit.id].join("+")).join(" | "));

  // 隐藏合并提交：数量减少、结果里没有合并提交、且 HEAD 标记转移到折叠后的提交上。
  const hidden = await request("tools/call", {
    name: "load_graph",
    arguments: { offset: 0, limit: 50, noMerges: true },
  });
  const hiddenPage = hidden?.structuredContent;
  const hiddenIds = new Set((hiddenPage?.commits ?? []).map((commit) => commit.id));
  check(
    "noMerges 隐藏合并提交",
    hiddenPage?.commits?.length === 3 && hiddenPage.commits.every((commit) => commit.parents.length <= 1),
    `commits=${hiddenPage?.commits?.length} total=${hiddenPage?.total}`,
  );
  check(
    "noMerges 保留 HEAD 装饰与父子连通",
    (hiddenPage?.decorations?.[hiddenPage.repo.headId] ?? []).includes("HEAD") &&
      hiddenPage.commits.every((commit) => commit.parents.every((parent) => hiddenIds.has(parent))),
    `headId=${hiddenPage?.repo?.headId?.slice(0, 8)}`,
  );

  const detail = await request("tools/call", { name: "load_commit", arguments: { id: merge.id } });
  check(
    "load_commit 返回变更文件",
    detail?.structuredContent?.files?.length === 1,
    detail?.structuredContent?.files?.map((file) => `${file.status}:${file.path}`).join(","),
  );

  const diff = await request("tools/call", {
    name: "load_diff",
    arguments: { id: merge.id, path: "b.txt" },
  });
  check(
    "load_diff 返回该文件的行级差异",
    (diff?.structuredContent?.patch ?? "").includes("+feat: x"),
    diff?.structuredContent?.patch?.split("\n").length + " 行",
  );

  const opened = await request("tools/call", { name: "open_git_graph", arguments: {} });
  check("open_git_graph 返回仓库信息", opened?.structuredContent?.repo?.branch === "main", JSON.stringify(opened?.structuredContent?.repo));

  const overview = await request("tools/call", { name: "git_overview", arguments: { limit: 3 } });
  check(
    "git_overview 的文本摘要可读",
    (overview?.content?.[0]?.text ?? "").includes("main"),
    (overview?.content?.[0]?.text ?? "").split("\n")[0],
  );
} catch (error) {
  console.error("冒烟失败:", error.message);
  checks.push({ name: "流程", ok: false });
} finally {
  child.stdin.end();
  child.kill();
  // Windows 上子进程退出前可能还占着目录，等一下再删，删不掉也不算测试失败。
  await new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", resolve);
    setTimeout(resolve, 3_000).unref();
  });
  if (madeTemp) {
    try {
      rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      console.warn("临时仓库未能删除:", repo);
    }
  }
}

const failed = checks.filter((item) => !item.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} 项通过`);
process.exit(failed.length ? 1 : 0);
