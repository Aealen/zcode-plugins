/**
 * 生成预览用数据：在临时仓库里造一段带分支、合并、标签的历史，
 * 再用插件自己的取数模块（src/git/*）读出 load_graph / load_commit 的真实响应。
 *
 * 产物：scripts/preview/data.json（由 host.html 通过 HTTP 读取）
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { commitDetail } from "../../src/git/detail.mjs";
import { readLog } from "../../src/git/log.mjs";
import { listRefs } from "../../src/git/refs.mjs";
import { repoInfo } from "../../src/git/repo.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(tmpdir(), "gg-preview-repo");
rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
mkdirSync(repo, { recursive: true });

function git(args, env = {}) {
  return execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", ...env },
  }).trim();
}

let clock = Date.parse("2026-10-20T09:00:00+08:00");
function commit(file, message, author = "Mingxuan Fang", email = "fangmingxuan@hxdi.com") {
  clock += 41 * 60 * 1000;
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), `${message}\n${clock}\n`);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", message, "--author", `${author} <${email}>`], {
    GIT_AUTHOR_DATE: new Date(clock).toISOString(),
    GIT_COMMITTER_DATE: new Date(clock).toISOString(),
  });
  return git(["rev-parse", "HEAD"]);
}

git(["init", "-q", "-b", "main"]);
git(["config", "user.name", "Mingxuan Fang"]);
git(["config", "user.email", "fangmingxuan@hxdi.com"]);
git(["config", "commit.gpgsign", "false"]);

commit("README.md", "chore: 初始化仓库", "songkun.zj", "songkun.zj@hxdi.com");
commit("src/index.ts", "feat: 项目骨架", "songkun.zj", "songkun.zj@hxdi.com");
git(["tag", "v1.0.0"]);

// develop 分支：一段线性历史
git(["checkout", "-q", "-b", "develop"]);
commit("src/app.ts", "feat: 应用入口", "songkun.zj", "songkun.zj@hxdi.com");
commit("src/router.ts", "feat: 路由注册", "songkun.zj", "songkun.zj@hxdi.com");

// feat/resource-export：从 develop 拉出，多提交后合并回去
git(["checkout", "-q", "-b", "feat/resource-export-batch2"]);
commit("src/exporter.ts", "feat(resourceLibrary): 九个导出页面统一切换异步任务模式", "Mingxuan Fang", "fangmingxuan@hxdi.com");
commit("src/exporter/queue.ts", "feat(resourceLibrary): 导出任务队列", "Mingxuan Fang", "fangmingxuan@hxdi.com");
commit("src/exporter/progress.ts", "feat(resourceLibrary): 导出进度面板与气泡交互细节打磨", "Mingxuan Fang", "fangmingxuan@hxdi.com");
git(["checkout", "-q", "develop"]);
commit("src/notice.ts", "feat: 新的通知联调", "songkun.zj", "songkun.zj@hxdi.com");
git(["merge", "-q", "--no-ff", "feat/resource-export-batch2", "-m", "Merge branch 'feat/resource-export-batch2' into develop"]);

// fix/borrow-reject-status-sync：从 develop 拉出
git(["checkout", "-q", "-b", "fix/borrow-reject-status-sync"]);
commit("src/borrow/status.ts", "fix(resource): 借用审批驳回状态同步", "Mingxuan Fang", "fangmingxuan@hxdi.com");
commit("src/borrow/reject.ts", "fix(resource): 借用审批发起接口屏蔽全局错误提示", "Mingxuan Fang", "fangmingxuan@hxdi.com");
git(["checkout", "-q", "develop"]);
commit("src/form/cert.ts", "feat: 证书列表新增「需要审批」列", "Mingxuan Fang", "fangmingxuan@hxdi.com");
git(["merge", "-q", "--no-ff", "fix/borrow-reject-status-sync", "-m", "Merge branch 'fix/borrow-reject-status-sync' into develop"]);

// feat/need-approval-column：并行开发中的分支，未合并
git(["checkout", "-q", "-b", "feat/need-approval-column"]);
commit("src/hooks/useRequiredCertNames.ts", "feat(resourceLibrary): 证书列表新增「需要审批」列", "Mingxuan Fang", "fangmingxuan@hxdi.com");
commit("src/hooks/cache.ts", "feat: 证书字典缓存 5 分钟 + in-flight 去重", "Mingxuan Fang", "fangmingxuan@hxdi.com");

// feature/dict-manage：更早的分支，合并进 develop 后再合并到 main
git(["checkout", "-q", "-b", "feature/dict-manage", "develop~2"]);
commit("src/dict/list.tsx", "feat(system): 系统管理公司下拉改字典全量名单取数", "songkun.zj", "songkun.zj@hxdi.com");
commit("src/dict/type.ts", "fix(system): 分页总数兼容字符串序列化", "songkun.zj", "songkun.zj@hxdi.com");
git(["checkout", "-q", "develop"]);
git(["merge", "-q", "--no-ff", "feature/dict-manage", "-m", "Merge branch 'feature/dict-manage' into develop"]);

// main 上发布
git(["checkout", "-q", "main"]);
commit("CHANGELOG.md", "chore: 更新发布说明");
git(["merge", "-q", "--no-ff", "develop", "-m", "Merge branch 'develop' into main"]);
git(["tag", "v1.1.0"]);
git(["tag", "-a", "v2.0.0", "-m", "release 2.0"]);

// 远程跟踪分支：模拟 origin 上的分支
const heads = git(["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads"]);
for (const line of heads.split("\n")) {
  const [name, sha] = line.split(" ");
  if (!name || !sha) continue;
  git(["update-ref", `refs/remotes/origin/${name}`, sha]);
  if (["main", "develop", "feat/need-approval-column"].includes(name)) {
    git(["update-ref", `refs/remotes/origin/${name}`, sha]);
  }
}
git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
// 让 main 看起来领先/落后一点
git(["checkout", "-q", "main"]);
git(["reset", "-q", "--soft", "HEAD~1"]);
commit("RELEASE.md", "chore: 发布前整理");
git(["restore", "CHANGELOG.md"]);

const info = await repoInfo(repo);
const refs = await listRefs(repo, { headId: info.headId });
const order = "topo";
const commits = await readLog(repo, { refs: [], order });
const withRefs = commits.map((item) => ({ ...item, refs: refs.decorations[item.id] ?? [] }));

const details = {};
for (const item of commits.slice(0, 12)) {
  const detail = await commitDetail(repo, item.id);
  details[detail.id] = { ...detail, refs: refs.decorations[detail.id] ?? [] };
}

const graph = {
  repo: {
    root: repo,
    name: "hxdi-frontend",
    branch: info.branch,
    detached: info.detached,
    headId: info.headId,
    isShallow: false,
    userEmail: info.userEmail,
    relCwd: "",
  },
  order,
  stamp: refs.stamp,
  branches: refs.branches,
  tags: refs.tags,
  decorations: refs.decorations,
  total: withRefs.length,
  truncated: false,
  offset: 0,
  hasMore: false,
  commits: withRefs,
};

writeFileSync(join(here, "data.json"), JSON.stringify({ graph, details }, null, 1));
copyFileSync(join(here, "../../dist/panel.html"), join(here, "panel.html"));
console.log(`预览数据：${withRefs.length} 条提交，${refs.branches.length} 个分支，${refs.tags.length} 个标签`);
console.log(`HEAD=${info.branch} ${info.headId.slice(0, 8)}`);
