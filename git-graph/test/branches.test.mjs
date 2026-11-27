import assert from "node:assert/strict";
import test from "node:test";
import { buildBranchTree, classifyRefs, containsCurrent, filterTree, flattenTree, sortTags } from "../ui/branches.js";

const branch = (name, extra = {}) => ({
  name,
  remote: extra.remote ?? null,
  current: extra.current ?? false,
  upstream: extra.upstream ?? null,
  ahead: extra.ahead ?? 0,
  behind: extra.behind ?? 0,
  tip: extra.tip ?? "0".repeat(40),
  timeMs: 0,
});

test("分支名按 / 折叠成文件夹，同一层里分支在前、文件夹在后", () => {
  const branches = [
    branch("main", { current: true }),
    branch("feat/a"),
    branch("feat/b"),
    branch("fix/x"),
    branch("zzz"),
  ];
  const tree = buildBranchTree(branches);
  const local = tree.find((node) => node.key === "g:local");
  assert.deepEqual(
    local.children.map((node) => node.label),
    ["main", "zzz", "feat", "fix"],
  );
  const feat = local.children.find((node) => node.label === "feat");
  assert.deepEqual(feat.children.map((node) => node.label), ["a", "b"]);
  assert.equal(feat.kind, "folder");
});

test("远程分支按远程名分组，origin/HEAD 不单独成项", () => {
  const branches = [
    branch("origin/main", { remote: "origin" }),
    branch("origin/feature/x", { remote: "origin" }),
    branch("upstream/dev", { remote: "upstream" }),
  ];
  const tree = buildBranchTree(branches);
  const remote = tree.find((node) => node.key === "g:remote");
  assert.deepEqual(
    remote.children.map((node) => node.label),
    ["origin", "upstream"],
  );
  const origin = remote.children.find((node) => node.label === "origin");
  assert.deepEqual(
    origin.children.map((node) => node.label),
    ["main", "feature"],
  );
});

test("标签按版本号从新到旧排序", () => {
  assert.deepEqual(sortTags([{ name: "v1.2" }, { name: "v10.0" }, { name: "v2" }]).map((tag) => tag.name), [
    "v10.0",
    "v2",
    "v1.2",
  ]);
});

test("containsCurrent 能沿文件夹找到当前分支", () => {
  const tree = buildBranchTree([branch("main"), branch("feat/a", { current: true })]);
  const local = tree.find((node) => node.key === "g:local");
  assert.equal(containsCurrent(local), true);
  const feat = local.children.find((node) => node.label === "feat");
  assert.equal(containsCurrent(feat), true);
  const other = local.children.find((node) => node.label === "main");
  assert.equal(containsCurrent(other), false);
});

test("搜索保留匹配的分支及其所在的文件夹路径", () => {
  const tree = filterTree(buildBranchTree([branch("main"), branch("feat/login"), branch("fix/x")]), "login");
  const rows = flattenTree(tree);
  assert.deepEqual(
    rows.map((node) => node.label),
    ["Local", "feat", "login"],
  );
});

test("引用标签按 HEAD、本地、远程、标签分开", () => {
  const refs = ["HEAD", "main", "origin/main", "tag: v1"];
  const classified = classifyRefs(refs, new Set(["origin/main"]));
  assert.equal(classified.head, true);
  assert.deepEqual(classified.local, ["main"]);
  assert.deepEqual(classified.remote, ["origin/main"]);
  assert.deepEqual(classified.tags, ["v1"]);
});
