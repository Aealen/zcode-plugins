import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertRef, hideMerges, readLog, remapDecorations } from "../src/git/log.mjs";
import { parseNameStatus, commitDetail } from "../src/git/detail.mjs";
import { listRefs } from "../src/git/refs.mjs";
import { repoInfo } from "../src/git/repo.mjs";

const dir = mkdtempSync(join(tmpdir(), "gg-test-"));
let base = "";
let merge = "";
let feature = "";

function git(args, env = {}) {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", ...env },
  }).trim();
}

function commit(file, message, time) {
  writeFileSync(join(dir, file), `${message}\n`);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", message], {
    GIT_AUTHOR_DATE: time,
    GIT_COMMITTER_DATE: time,
  });
  return git(["rev-parse", "HEAD"]);
}

test.before(() => {
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "Test User"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "commit.gpgsign", "false"]);
  base = commit("base.txt", "base commit", "2026-01-01T10:00:00+08:00");
  git(["tag", "v1.0.0", base]);
  git(["tag", "-a", "v1.1.0", "-m", "annotated", base]);
  git(["checkout", "-q", "-b", "feat/login"]);
  feature = commit("login.txt", "feat: add login", "2026-01-02T10:00:00+08:00");
  git(["checkout", "-q", "main"]);
  commit("main.txt", "fix: main work", "2026-01-03T10:00:00+08:00");
  git(["merge", "-q", "--no-ff", "feat/login", "-m", "Merge branch 'feat/login'"]);
  merge = git(["rev-parse", "HEAD"]);
  git(["branch", "release", base]);
});

test.after(() => rmSync(dir, { recursive: true, force: true }));

test("识别仓库信息、当前分支与浅克隆状态", async () => {
  const info = await repoInfo(dir);
  assert.equal(info.name, dir.split(/[\\/]/).at(-1));
  assert.equal(info.branch, "main");
  assert.equal(info.detached, false);
  assert.equal(info.headId, merge);
  assert.equal(info.isShallow, false);
  assert.equal(info.userEmail, "test@example.com");
});

test("非仓库目录给出 NOT_A_REPOSITORY", async () => {
  const empty = mkdtempSync(join(tmpdir(), "gg-empty-"));
  try {
    await assert.rejects(repoInfo(empty), (error) => error.code === "NOT_A_REPOSITORY");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("引用装饰：HEAD、本地分支、远程与标签都挂在正确的提交上", async () => {
  const refs = await listRefs(dir, { headId: merge });
  assert.deepEqual(refs.decorations[merge], ["HEAD", "main"]);
  assert.ok(refs.decorations[feature].includes("feat/login"));
  assert.ok(refs.decorations[base].includes("release"));
  // 附注标签剥离到提交，与轻量标签一样挂在提交上。
  assert.ok(refs.decorations[base].includes("tag: v1.1.0"));
  assert.ok(refs.decorations[base].includes("tag: v1.0.0"));
  const names = refs.branches.map((item) => item.name);
  assert.ok(names.includes("main"));
  assert.ok(names.includes("feat/login"));
  assert.ok(names.includes("release"));
  assert.match(refs.stamp, /^[0-9a-f]{40}$/);
});

test("当前分支带 ahead/behind 与上游信息字段", async () => {
  const refs = await listRefs(dir, { headId: merge });
  const main = refs.branches.find((item) => item.name === "main");
  assert.equal(main.current, true);
  assert.equal(main.upstream, null);
  assert.equal(main.ahead, 0);
  assert.equal(main.behind, 0);
  assert.equal(main.tip, merge);
});

test("拓扑序日志：子提交排在父提交之前，合并提交有两个父提交", async () => {
  const commits = await readLog(dir, { order: "topo" });
  assert.equal(commits.length, 4);
  assert.equal(commits[0].id, merge);
  assert.equal(commits[0].parents.length, 2);
  // 父提交一定排在子提交之后。
  const positions = new Map(commits.map((commit_, index) => [commit_.id, index]));
  for (const commit_ of commits) {
    for (const parent of commit_.parents) assert.ok(positions.get(parent) > positions.get(commit_.id));
  }
  assert.ok(commits.every((commit_) => commit_.author === "Test User" && commit_.email === "test@example.com"));
});

test("限定引用范围时只包含该分支可达的提交", async () => {
  const commits = await readLog(dir, { refs: ["feat/login"] });
  assert.deepEqual(
    commits.map((commit_) => commit_.summary),
    ["feat: add login", "base commit"],
  );
});

test("拒绝以横线开头的引用，避免被当成选项", async () => {
  assert.throws(() => assertRef("--output=/tmp/x"), (error) => error.code === "INVALID_ARGUMENT");
  assert.throws(() => assertRef("main branch"), (error) => error.code === "INVALID_ARGUMENT");
  assert.equal(assertRef("origin/main"), "origin/main");
});

test("提交详情：合并提交相对第一父提交的文件变更", async () => {
  const detail = await commitDetail(dir, merge);
  assert.equal(detail.id, merge);
  assert.equal(detail.summary, "Merge branch 'feat/login'");
  assert.deepEqual(
    detail.files.map((file) => `${file.status}:${file.path}`),
    ["A:login.txt"],
  );
});

test("提交详情：普通提交含完整说明与作者信息", async () => {
  const detail = await commitDetail(dir, feature);
  assert.equal(detail.summary, "feat: add login");
  assert.equal(detail.author, "Test User");
  assert.equal(detail.email, "test@example.com");
  assert.ok(detail.authorDate.startsWith("2026-01-02"));
  assert.deepEqual(detail.files.map((file) => file.path), ["login.txt"]);
});

test("缩写哈希也能解析，非法输入报错", async () => {
  const detail = await commitDetail(dir, base.slice(0, 8));
  assert.equal(detail.id, base);
  await assert.rejects(commitDetail(dir, "zzzz"), (error) => error.code === "INVALID_ARGUMENT");
  await assert.rejects(commitDetail(dir, "deadbeef"), (error) => error.code === "NOT_FOUND");
});

test("--name-status 解析重命名与普通状态", () => {
  const parsed = parseNameStatus("M\u0000a.txt\u0000R100\u0000old.txt\u0000new.txt\u0000A\u0000b.txt\u0000");
  assert.deepEqual(parsed, [
    { status: "M", kind: "M", path: "a.txt", oldPath: null },
    { status: "R100", kind: "R", path: "new.txt", oldPath: "old.txt" },
    { status: "A", kind: "A", path: "b.txt", oldPath: null },
  ]);
});

test("隐藏合并提交：父链折叠到合并的第一个父提交", () => {
  const commits = [
    { id: "c", parents: ["m"] },
    { id: "m", parents: ["a", "b"] },
    { id: "a", parents: ["base"] },
    { id: "b", parents: ["base"] },
    { id: "base", parents: [] },
  ];
  const { commits: visible, resolve } = hideMerges(commits);
  assert.deepEqual(
    visible.map((commit) => commit.id),
    ["c", "a", "b", "base"],
  );
  // c 原本指向被隐藏的 m，折叠后指向 m 的第一个父提交。
  assert.deepEqual(visible[0].parents, ["a"]);
  assert.equal(resolve("m"), "a");
  assert.equal(resolve("a"), "a");
  // 每个父指针都落在仍然显示的提交上，泳道不会画出断线。
  const ids = new Set(visible.map((commit) => commit.id));
  for (const commit of visible) for (const parent of commit.parents) assert.ok(ids.has(parent));
});

test("隐藏合并提交：引用装饰转移到折叠后的提交上", () => {
  const commits = [
    { id: "m", parents: ["a", "b"] },
    { id: "a", parents: [] },
    { id: "b", parents: [] },
  ];
  const { resolve } = hideMerges(commits);
  const decorations = remapDecorations({ m: ["HEAD", "main"], b: ["tag: v1"] }, resolve);
  assert.deepEqual(decorations.a, ["HEAD", "main"]);
  assert.deepEqual(decorations.b, ["tag: v1"]);
  assert.equal(decorations.m, undefined);
});

test("没有合并提交时原样返回", () => {
  const commits = [
    { id: "b", parents: ["a"] },
    { id: "a", parents: [] },
  ];
  const { commits: visible, resolve } = hideMerges(commits);
  assert.deepEqual(
    visible.map((commit) => commit.id),
    ["b", "a"],
  );
  assert.deepEqual(visible[0].parents, ["a"]);
  assert.equal(resolve("b"), "b");
});
