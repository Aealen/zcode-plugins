import { readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { commitDetail } from "./git/detail.mjs";
import { fileDiff } from "./git/diff.mjs";
import { assertRef, hideMerges, readLog, remapDecorations } from "./git/log.mjs";
import { listRefs } from "./git/refs.mjs";
import { repoInfo } from "./git/repo.mjs";

const PLUGIN_ROOT = new URL("../", import.meta.url);
const pkg = JSON.parse(await readFile(new URL("package.json", PLUGIN_ROOT), "utf8"));
const PANEL_URI = `ui://${pkg.name}/panel.html`;
const SURFACE_ID = "graph";

// 面板所在的工作区：宿主通过环境变量给出，否则用进程工作目录。
const workspace = process.env.ZCODE_WORKSPACE_ROOT || process.cwd();

const PAGE = 500;
const MAX_PAGE = 2000;
// 单个仓库最多读入的提交数，防止超大仓库把面板拖死。
const MAX_COMMITS = 50_000;

const success = (value) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
});
const failure = (error) => ({
  isError: true,
  content: [{ type: "text", text: error.message }],
  structuredContent: { error: { code: error.code ?? "GIT_FAILED", message: error.message } },
});
const guard = (run) => async (args) => {
  try {
    return await run(args);
  } catch (error) {
    return failure(error instanceof Error ? error : new Error(String(error)));
  }
};

/** 把工具参数里的路径限定在工作区内，返回绝对目录与可供页面回传的相对写法。 */
function resolveDir(input) {
  if (input === undefined || input === "") return { dir: workspace, rel: "" };
  const target = resolve(workspace, input);
  const norm = (value) => (process.platform === "win32" ? value.toLowerCase() : value);
  if (norm(target) !== norm(workspace) && !norm(target).startsWith(norm(workspace) + sep)) {
    throw Object.assign(new Error(`Path is outside the workspace: ${input}`), { code: "OUTSIDE_WORKSPACE" });
  }
  return { dir: target, rel: relative(workspace, target).split(sep).join("/") };
}

/**
 * 提交日志缓存，按（仓库、排序、选中的引用）区分。
 * 引用指纹变化（提交、切分支、拉取）后整体重读；同一键上的并发请求共用一次读取。
 */
const caches = new Map();
const inflight = new Map();

async function loadCommits(cwd, { root }, refs, { order, selected, noMerges }) {
  const key = [root, order, noMerges ? "no-merges" : "", ...selected].join("\n");
  const hit = caches.get(key);
  if (hit && hit.stamp === refs.stamp) return hit.commits;
  let pending = inflight.get(key);
  if (!pending || pending.stamp !== refs.stamp) {
    pending = {
      stamp: refs.stamp,
      promise: readLog(cwd, { order, refs: selected, limit: MAX_COMMITS })
        .then((commits) => {
          caches.set(key, { stamp: refs.stamp, commits });
          while (caches.size > 8) caches.delete(caches.keys().next().value);
          return commits;
        })
        .finally(() => inflight.delete(key)),
    };
    inflight.set(key, pending);
  }
  return pending.promise;
}

/** 选中的引用必须是已知的分支、标签、提交号或它们的范围，避免把任意参数交给 git。 */
function checkRevisions(selected, refs) {
  const known = new Set(["HEAD", ...refs.branches.map((branch) => branch.name), ...refs.tags.map((tag) => tag.name)]);
  for (const ref of selected) {
    assertRef(ref);
    const parts = ref.split("..");
    const valid =
      parts.length <= 2 &&
      parts.every((part) => part === "" || known.has(part) || /^[0-9a-f]{7,40}$/.test(part));
    if (!valid) {
      throw Object.assign(new Error(`Unknown branch, tag or revision: ${ref}`), { code: "UNKNOWN_REVISION" });
    }
  }
  return selected;
}

/**
 * 汇总一次查询：仓库信息、引用、提交列表。
 * `noMerges` 时隐藏合并提交，并把父链折叠后的引用装饰与 HEAD 位置一并调整，
 * 否则被隐藏的 HEAD（刚合并完很常见）会让"当前分支"标记凭空消失。
 */
async function collect(dir, { order = "topo", selected = [], noMerges = false } = {}) {
  const repo = await repoInfo(dir);
  const refs = await listRefs(dir, { headId: repo.headId });
  checkRevisions(selected, refs);
  const all = repo.headId || refs.branches.length || refs.tags.length
    ? await loadCommits(dir, repo, refs, { order, selected, noMerges })
    : [];
  if (!noMerges) return { repo, refs, commits: all };
  const { commits, resolve } = hideMerges(all);
  return {
    repo: { ...repo, headId: resolve(repo.headId) },
    refs: { ...refs, decorations: remapDecorations(refs.decorations, resolve) },
    commits,
  };
}

const branchSummary = ({ name, remote, current, upstream, ahead, behind }) => ({
  name,
  remote,
  current,
  upstream,
  ahead,
  behind,
});

const server = new McpServer({ name: pkg.name, version: pkg.version }, { capabilities: { resources: {}, tools: {} } });

registerAppResource(
  server,
  "Git Graph",
  PANEL_URI,
  { mimeType: "text/html;profile=mcp-app", _meta: { ui: { prefersBorder: false } } },
  async () => ({
    contents: [
      {
        uri: PANEL_URI,
        mimeType: "text/html;profile=mcp-app",
        text: await readFile(new URL("panel.html", import.meta.url), "utf8"),
      },
    ],
  }),
);

// 面板入口：模型调用后在侧栏打开图谱，也可以从侧栏的插件启动器直接手动打开。
registerAppTool(
  server,
  "open_git_graph",
  {
    title: "打开 Git 图谱",
    description:
      "在侧栏打开当前仓库的 Git 图谱面板：带泳道的提交图，显示分支、标签、合并与变基结构，左侧是分支树，点选提交可看变更文件与完整说明。只读，不改动仓库。",
    inputSchema: z.object({
      path: z.string().max(4096).optional().describe("工作区内的仓库路径，省略时使用工作区本身"),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: PANEL_URI, surface: SURFACE_ID, visibility: ["model", "app"] } },
  },
  guard(async ({ path }) => {
    const { rel } = resolveDir(path);
    let repo = null;
    let problem = null;
    try {
      const info = await repoInfo(resolve(workspace, rel));
      repo = { name: info.name, branch: info.branch, detached: info.detached };
    } catch (error) {
      problem = error.code ?? "GIT_FAILED";
    }
    const text = repo
      ? `已在侧栏打开 ${repo.name} 的 Git 图谱${repo.detached ? "" : `（当前分支 ${repo.branch}）`}。`
      : "已打开 Git 图谱面板，但当前目录不是 Git 仓库，面板中会给出提示。";
    return { ...success({ opened: true, repo, problem }), content: [{ type: "text", text }] };
  }),
);

// 给模型看的仓库概览：当前分支与领先落后、各分支状态、最近的提交。
// 它不打开任何界面，所以用普通的 registerTool，不需要 _meta.ui。
server.registerTool(
  "git_overview",
  {
    title: "Git 仓库概览",
    description:
      "只读地概览仓库：当前分支及其相对上游的领先/落后数、全部分支与远程跟踪分支的状态、标签数量、最近的提交。用于回答“我在哪个分支”“有哪些分支”“最近提交了什么”。",
    inputSchema: z.object({
      path: z.string().max(4096).optional().describe("工作区内的仓库路径，省略时使用工作区本身"),
      limit: z.number().int().min(1).max(100).default(10).describe("列出的最近提交数"),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  guard(async ({ path, limit }) => {
    const { dir } = resolveDir(path);
    const { repo, refs, commits } = await collect(dir);
    const recent = commits.slice(0, limit).map((commit) => ({
      id: commit.id.slice(0, 8),
      summary: commit.summary,
      author: commit.author,
      date: new Date(commit.timeMs).toISOString(),
    }));
    const lines = [
      `${repo.name}：${repo.detached ? "游离 HEAD" : `分支 ${repo.branch}`}，共 ${commits.length} 条提交`,
      ...refs.branches
        .filter((branch) => !branch.remote)
        .map((branch) => {
          const track = branch.upstream
            ? `${branch.gone ? "上游已丢失" : `相对 ${branch.upstream} 领先 ${branch.ahead}、落后 ${branch.behind}`}`
            : "无上游";
          return `- ${branch.current ? "* " : ""}${branch.name}（${track}）`;
        }),
      ...recent.map((commit) => `- ${commit.id} ${commit.summary}（${commit.author}）`),
    ];
    return {
      ...success({
        repo: { root: repo.root, name: repo.name, branch: repo.branch, detached: repo.detached },
        branches: refs.branches.map(branchSummary),
        tags: refs.tags.map((tag) => tag.name),
        total: commits.length,
        recent,
      }),
      content: [{ type: "text", text: lines.join("\n") }],
    };
  }),
);

// 以下两个工具只供面板页面调用，对模型隐藏。
const pageOnly = { _meta: { ui: { visibility: ["app"] } } };

registerAppTool(
  server,
  "load_graph",
  {
    ...pageOnly,
    title: "加载提交图谱",
    description: "分页读取提交、引用装饰与分支列表。引用有变化时缓存自动失效。",
    inputSchema: z.object({
      cwd: z.string().max(4096).optional(),
      refs: z.array(z.string().max(256)).max(32).default([]).describe("限定范围的分支或标签，空数组表示整个仓库"),
      order: z.enum(["topo", "date"]).default("topo").describe("拓扑序或日期序"),
      noMerges: z.boolean().default(false).describe("隐藏合并提交，父链折叠到它们的父提交"),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(MAX_PAGE).default(PAGE),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  guard(async ({ cwd, refs, order, noMerges, offset, limit }) => {
    const { dir, rel } = resolveDir(cwd);
    const selected = [...new Set(refs)];
    const { repo, refs: all, commits } = await collect(dir, { order, selected, noMerges });
    const start = Math.min(offset, commits.length);
    const page = commits.slice(start, start + limit);
    return success({
      repo: {
        root: repo.root,
        name: repo.name,
        branch: repo.branch,
        detached: repo.detached,
        headId: repo.headId,
        isShallow: repo.isShallow,
        userEmail: repo.userEmail,
        relCwd: rel,
      },
      order,
      noMerges,
      // 引用指纹：页面追加下一页时据此判断两页之间有没有新的提交或分支切换。
      stamp: all.stamp,
      branches: all.branches,
      tags: all.tags,
      decorations: all.decorations,
      total: commits.length,
      truncated: commits.length >= MAX_COMMITS,
      offset: start,
      hasMore: start + page.length < commits.length,
      commits: page,
    });
  }),
);

registerAppTool(
  server,
  "load_commit",
  {
    ...pageOnly,
    title: "加载提交详情",
    description: "读取一条提交的作者、提交者、完整说明与变更文件。",
    inputSchema: z.object({
      id: z.string().regex(/^[0-9a-f]{4,64}$/).describe("提交哈希，完整或缩写均可"),
      cwd: z.string().max(4096).optional(),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  guard(async ({ id, cwd }) => {
    const { dir } = resolveDir(cwd);
    const [detail, refs] = await Promise.all([
      commitDetail(dir, id),
      listRefs(dir).catch(() => ({ decorations: {} })),
    ]);
    return success({ ...detail, refs: refs.decorations[detail.id] ?? [] });
  }),
);

registerAppTool(
  server,
  "load_diff",
  {
    ...pageOnly,
    title: "加载文件差异",
    description:
      "读取单个文件在某次提交里的 unified diff。与详情面板同一口径：合并提交与第一父提交比较，根提交与空树比较；重命名以 old→new 形式输出。",
    inputSchema: z.object({
      id: z.string().regex(/^[0-9a-f]{4,64}$/).describe("提交哈希"),
      path: z.string().max(4096).describe("文件路径（重命名后的新路径）"),
      cwd: z.string().max(4096).optional(),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  guard(async ({ id, path, cwd }) => {
    const { dir } = resolveDir(cwd);
    return success(await fileDiff(dir, id, path));
  }),
);

await server.connect(new StdioServerTransport());
