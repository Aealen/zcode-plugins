import assert from "node:assert/strict";
import test from "node:test";
import { compactLanes, computeGraph, laneColor, reachableFrom, straightenLaneChanges } from "../ui/graph.js";

const c = (id, parents, refs = []) => ({ id, parents, refs });
const lanesOf = (rows) => rows.map((row) => row.lane);

test("线性历史的泳道始终是 0 号，宽度为 1", () => {
  const commits = [c("a", ["b"]), c("b", ["c"]), c("c", [])];
  const { rows } = computeGraph(commits);
  assert.deepEqual(lanesOf(rows), [0, 0, 0]);
  assert.deepEqual(rows.map((row) => row.width), [1, 1, 1]);
  // 第一行上半段没有进入的线，下半段只有本泳道一条。
  assert.equal(rows[0].up.length, 0);
  assert.equal(rows[0].down.length, 1);
  const [segment] = rows[0].down;
  assert.equal(segment.from, 0);
  assert.equal(segment.to, 0);
  assert.equal(segment.color, rows[0].color);
});

test("合并提交：第二个父提交另开一条线，两条线在共同祖先处汇合", () => {
  const commits = [c("m", ["a", "b"]), c("a", ["base"]), c("b", ["base"]), c("base", [])];
  const { rows } = computeGraph(commits);
  // m 与 a 在 0 号泳道，b 在 1 号泳道，base 回到 0 号。
  assert.deepEqual(lanesOf(rows), [0, 0, 1, 0]);
  // 第二条线由 b 所在泳道向下延续，在共同祖先 base 的上半段斜向汇入 0 号泳道。
  assert.ok(rows[2].down.every((segment) => segment.from === segment.to || segment.to === 0));
  assert.ok(rows[3].up.some((segment) => segment.from === 1 && segment.to === 0));
});

test("只有真正没有后续数据的行才画长边箭头", () => {
  const commits = [c("a", ["b"]), c("b", ["c"]), c("c", [])];
  const { rows } = computeGraph(commits);
  assert.ok(rows.at(-1).down.every((segment) => segment.arrow === undefined), "最后一行没有未加载的父提交");
  // 截断读取时（缺失父提交），最后一行才标注箭头。
  const truncated = computeGraph([c("a", ["b"]), c("b", ["missing"])]);
  assert.equal(truncated.rows.at(-1).down.find((segment) => segment.kind === "unloaded")?.arrow, "down");
  assert.ok(truncated.rows[0].down.every((segment) => segment.arrow === undefined), "中间行不画箭头");
});

test("同一个分支上的提交拿到相同的颜色号，不同分支不同", () => {
  const commits = [c("m", ["a", "b"], ["HEAD", "main"]), c("a", ["base"], ["main"]), c("b", ["base"], ["feat"]), c("base", [])];
  const { rows } = computeGraph(commits);
  assert.equal(rows[0].color, rows[1].color, "m 与 a 同属 main");
  assert.notEqual(rows[1].color, rows[2].color, "b 属于 feat，颜色不同");
});

test("未加载的父提交在最后一行被标记为向下的长边", () => {
  const commits = [c("a", ["b"]), c("b", ["c"])];
  const { rows } = computeGraph(commits);
  const last = rows.at(-1);
  assert.equal(last.down[0].arrow, "down");
  assert.equal(last.down[0].targetRow, -1);
});

test("紧凑排列后线仍然首尾相接，且宽度收紧", () => {
  const commits = [c("m", ["a", "b"]), c("a", ["base"]), c("b", ["base"]), c("base", [])];
  const { rows } = computeGraph(commits);
  const packed = compactLanes(rows);
  for (let r = 0; r < packed.length; r++) {
    const row = packed[r];
    for (const segment of row.up) {
      // 上半段要么汇入本行节点，要么是别的泳道笔直穿过。
      assert.ok(segment.to === row.lane || segment.from === segment.to, `第 ${r} 行上半段的线不合法`);
      assert.ok(segment.from < row.width && segment.to < row.width);
    }
    for (const segment of row.down) assert.ok(segment.from < row.width && segment.to < row.width);
    if (r + 1 < packed.length) {
      // 本行流出的每条线，都要在下一行的上半段找到从同一泳道进入的线。
      const starts = new Set(packed[r + 1].up.map((segment) => segment.from));
      for (const segment of row.down) {
        assert.ok(starts.has(segment.to), `第 ${r} 行向下到泳道 ${segment.to} 的线没有接上`);
      }
    }
  }
  assert.ok(packed.every((row) => row.width >= 1 && row.width <= 2));
});

test("跨泳道的线画成穿过行边界的斜线", () => {
  const commits = [c("a", ["b"]), c("b", ["c", "d"]), c("c", ["e"]), c("d", ["e"]), c("e", [])];
  const { rows } = computeGraph(commits);
  const packed = compactLanes(rows);
  const straightened = straightenLaneChanges(packed);
  const changed = straightened.some((row) =>
    [...row.up, ...row.down].some((segment) => segment.fromX !== undefined || segment.toX !== undefined),
  );
  assert.ok(changed, "存在换道的线，应产生 fromX / toX");
});

test("可达集合从 HEAD 沿父提交展开", () => {
  const commits = [c("m", ["a", "b"]), c("a", ["base"]), c("b", ["base"]), c("base", [])];
  const reach = reachableFrom(commits, ["m"]);
  assert.deepEqual([...reach].sort(), ["a", "b", "base", "m"]);
  const onlyA = reachableFrom(commits, ["a"]);
  assert.deepEqual([...onlyA].sort(), ["a", "base"]);
});

test("泳道颜色循环取用主题变量", () => {
  assert.equal(laneColor(0), "var(--gg-lane-0)");
  assert.equal(laneColor(8), "var(--gg-lane-0)");
});
