import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileDiff } from "../src/git/diff.mjs";

// 独立的小仓库：根提交、一次修改、一次重命名、一次二进制变更。
const dir = mkdtempSync(join(tmpdir(), "gg-diff-"));
let root = "";
let second = "";
let renamed = "";
let binary = "";

function git(args, env = {}) {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", ...env },
  }).trim();
}

function commit(message, time) {
  git(["add", "-A"]);
  git(["commit", "-q", "-m", message], {
    GIT_AUTHOR_DATE: time,
    GIT_COMMITTER_DATE: time,
  });
  return git(["rev-parse", "HEAD"]);
}

test.before(() => {
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "Diff Test"]);
  git(["config", "user.email", "diff@example.com"]);
  git(["config", "commit.gpgsign", "false"]);
  writeFileSync(join(dir, "a.txt"), "first line\n");
  root = commit("root commit", "2026-03-01T10:00:00+08:00");
  writeFileSync(join(dir, "a.txt"), "first line\nsecond line\n");
  second = commit("add a line", "2026-03-02T10:00:00+08:00");
  git(["mv", "a.txt", "b.txt"]);
  renamed = commit("rename a.txt", "2026-03-03T10:00:00+08:00");
  writeFileSync(join(dir, "b.txt"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a]));
  binary = commit("binary content", "2026-03-04T10:00:00+08:00");
});

test.after(() => rmSync(dir, { recursive: true, force: true }));

test("根提交与空树比较", async () => {
  const diff = await fileDiff(dir, root, "a.txt");
  assert.equal(diff.parent, null);
  assert.match(diff.patch, /\+first line/);
  assert.equal(diff.truncated, false);
  assert.equal(diff.isBinary, false);
});

test("普通提交：行级增删与 hunk 头", async () => {
  const diff = await fileDiff(dir, second, "a.txt");
  assert.equal(diff.parent, root);
  assert.match(diff.patch, /^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/m);
  assert.match(diff.patch, /^\+second line$/m);
  assert.match(diff.patch, /^ first line$/m);
});

test("重命名提交：按新路径可取，patch 带 rename 头", async () => {
  const diff = await fileDiff(dir, renamed, "b.txt");
  assert.match(diff.patch, /rename from a\.txt/);
  assert.match(diff.patch, /rename to b\.txt/);
  assert.equal(diff.isBinary, false);
});

test("二进制文件不给文本差异", async () => {
  const diff = await fileDiff(dir, binary, "b.txt");
  assert.equal(diff.isBinary, true);
  assert.doesNotMatch(diff.patch, /^\+second line$/m);
});

test("非法路径与未知提交分别报错", async () => {
  await assert.rejects(fileDiff(dir, second, "-o/dev/null"), (error) => error.code === "INVALID_ARGUMENT");
  await assert.rejects(fileDiff(dir, "deadbeef", "a.txt"), (error) => error.code === "NOT_FOUND");
});
