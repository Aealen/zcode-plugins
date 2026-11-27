/**
 * 提交图的泳道布局。
 *
 * 移植自 OpenIDEA 的 src/features/vcs/graph.ts（l0ng-ai/openidea，Apache-2.0）；
 * 其中 graphLayout 改编自 IntelliJ 的 GraphLayoutBuilder（JetBrains contributors，Apache-2.0）。
 *
 * 约定：提交按拓扑序给出（子在前、父在后），只需每条提交的父提交。
 * 输出每一行的上下两个半段：上半段是从上一行进入本行节点的线，下半段是离开节点流向下一行的线。
 */

/** 一条线段：从泳道 `from` 到泳道 `to`，`color` 是这条线所属分支的颜色号。 */
export function seg(from, to, color, dashed) {
  return dashed ? { from, to, color, dashed: true } : { from, to, color };
}

const laneOf = (id, color, dashed) => (dashed ? { id, color, dashed: true } : { id, color });

/** 把 `value` 按升序插入 `list`，已存在则不动。 */
function insertSorted(list, value) {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  if (list[lo] !== value) list.splice(lo, 0, value);
}

function removeSorted(list, value) {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  if (list[lo] === value) list.splice(lo, 1);
}

/**
 * 泳道槽位。一条线的首选槽位可能很靠后（按分支布局给出，随日志增长），
 * 所以槽位按需记录：一行的开销取决于活着的线数，而不是最大的槽位号。
 * 槽位可以是一条线、`null`（刚空出来，可优先复用）或不存在（未被占用，但不作为首选空位）。
 */
class LaneSlots {
  constructor(initial) {
    this.length = initial.length;
    this.slots = new Map();
    this.live = [];
    this.vacated = [];
    initial.forEach((lane, i) => {
      if (lane === undefined) return;
      this.slots.set(i, lane);
      (lane ? this.live : this.vacated).push(i);
    });
  }

  get(i) {
    return this.slots.get(i);
  }

  /** 按槽位顺序遍历活着的线。 */
  forEachLane(fn) {
    for (const i of this.live) fn(this.slots.get(i), i);
  }

  /** 通向 `id` 的线所在的槽位，按槽位顺序。 */
  slotsOf(id) {
    return this.live.filter((i) => this.slots.get(i).id === id);
  }

  /** 第一个空出来的槽位，没有则接在末尾。 */
  firstFree() {
    return this.vacated.length ? this.vacated[0] : this.length;
  }

  vacate(i) {
    if (i >= this.length) this.length = i + 1;
    removeSorted(this.live, i);
    this.slots.set(i, null);
    insertSorted(this.vacated, i);
  }

  set(i, lane) {
    if (i >= this.length) this.length = i + 1;
    removeSorted(this.vacated, i);
    insertSorted(this.live, i);
    this.slots.set(i, lane);
  }

  /** 去掉末尾空出来的槽位。 */
  trim() {
    while (this.length && this.slots.get(this.length - 1) === null) {
      this.vacated.pop();
      this.slots.delete(this.length - 1);
      this.length--;
    }
  }

  toArray() {
    const out = new Array(this.length);
    for (const [i, lane] of this.slots) out[i] = lane;
    return out;
  }
}

/**
 * 按引用优先级（HEAD、main/master、其它本地分支、远程分支、标签）做深度优先布局，
 * 给每条提交一个“分支布局号”。同一条分支上的提交拿到相同的号，用作首选泳道和稳定配色。
 */
export function graphLayout(commits) {
  const positions = new Map(commits.map((c, i) => [c.id, i]));
  const parents = commits.map((c) =>
    c.parents.flatMap((id) => {
      const i = positions.get(id);
      return i == null ? [] : [i];
    }),
  );
  const children = commits.map(() => []);
  parents.forEach((ps, i) => ps.forEach((p) => children[p].push(i)));
  const rankOf = (ref) =>
    ref === "HEAD" ? 0 : ref === "main" || ref === "master" ? 1 : ref.startsWith("tag: ") ? 4 : null;
  const refRank = (c, ref) => {
    const rank = rankOf(ref) ?? (c.remoteNames?.includes(ref) ? 3 : 2);
    return `${rank}${ref}`;
  };
  const priority = (i) =>
    commits[i].refs?.length
      ? commits[i].refs.map((r) => refRank(commits[i], r)).sort()[0]
      : `5${commits[i].id}`;
  const heads = commits
    .flatMap((c, i) => (!children[i].length || c.refs?.length ? [i] : []))
    .sort((a, b) => priority(a).localeCompare(priority(b)));
  const layout = commits.map(() => 0);
  const owners = commits.map(() => "");
  let next = 1;
  for (const head of heads) {
    if (layout[head]) continue;
    const refs = commits[head].refs ?? [];
    const owner =
      refs
        .filter((r) => r !== "HEAD")
        .sort((a, b) => refRank(commits[head], a).localeCompare(refRank(commits[head], b)))[0] ??
      (refs.includes("HEAD") ? "HEAD" : commits[head].id);
    const startLayout = next;
    const stack = [head];
    while (stack.length) {
      const node = stack.at(-1);
      const first = !layout[node];
      if (first) {
        layout[node] = next;
        owners[node] = `${owner}\0${next - startLayout}`;
      }
      const parent = parents[node].find((p) => !layout[p]);
      if (parent != null) stack.push(parent);
      else {
        if (first) next++;
        stack.pop();
      }
    }
  }
  return { layout, owners, parents, children };
}

export const emptyGraphState = () => ({ lanes: [], nextColor: 0 });

/**
 * 为 `commits` 排布泳道。可以从上一次的 `state` 续算，返回的新状态用于下一页。
 *
 * 每条线在存活期间保持自己的槽位，空出来的槽位优先给新线复用；
 * 提交的第一个父提交延续它所在的泳道，其余父提交并入已有的线或另开一条。
 */
export function computeGraph(commits, state = emptyGraphState()) {
  const lanes = new LaneSlots(state.lanes);
  const track = commits.some((c) => c.refs !== undefined);
  const positions = new Map(commits.map((c, i) => [c.id, i]));
  const layout = graphLayout(commits);
  const refAware = commits.some((c) => c.refs?.length);
  // 有引用时颜色由所在分支决定，分页追加后同一条线的颜色不变。
  const stableColor = (id, fallback) => {
    if (!refAware) return fallback;
    const index = positions.get(id);
    const owner = index == null ? id : layout.owners[index];
    let hash = 2166136261;
    for (const char of owner) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    return hash >>> 0;
  };
  const describe = (s, lane) =>
    track ? { ...s, edge: `${lane.source ?? ""}\0${lane.id}`, source: lane.source, kind: lane.kind } : s;
  // 一条线在到达目标前一直占着槽位，经过的行共用同一个直线段对象，省下重复创建。
  const straight = new Map();
  const straightOf = (l, i, ends = false) => {
    let s = straight.get(l);
    if (!s) {
      s = describe(seg(i, i, l.color, l.dashed), l);
      if (!ends) straight.set(l, s);
    }
    return s;
  };

  let nextColor = state.nextColor;
  const rows = [];

  for (const c of commits) {
    const matching = lanes.slotsOf(c.id);
    let lane;
    let color;
    if (matching.length) {
      lane = matching[0];
      color = lanes.get(lane).color;
    } else {
      const preferred = refAware ? Math.max(0, layout.layout[positions.get(c.id)] - 1) : lanes.firstFree();
      lane = !lanes.get(preferred) ? preferred : lanes.firstFree();
      color = stableColor(c.id, nextColor++);
    }
    const widthBefore = lanes.length;

    const up = [];
    const upTargets = [];
    lanes.forEachLane((l, i) => {
      up.push(
        track && (l.id !== c.id || lane === i)
          ? straightOf(l, i, l.id === c.id)
          : describe(seg(i, l.id === c.id ? lane : i, l.color, l.dashed), l),
      );
      upTargets.push(l.id);
    });
    for (const m of matching) lanes.vacate(m);
    lanes.vacate(lane);

    const down = [];
    const downTargets = [];
    lanes.forEachLane((l, i) => {
      down.push(track ? straightOf(l, i) : seg(i, i, l.color, l.dashed));
      downTargets.push(l.id);
    });

    c.parents.forEach((p, k) => {
      const dashed = !!c.dashed?.[k];
      const kind = c.edgeTypes?.[k] ?? (dashed ? "filtered" : "normal");
      const info = {
        id: p,
        source: c.id,
        kind: !positions.has(p) && kind !== "shallow" ? "unloaded" : kind,
      };
      // 第一个父提交延续本泳道，即使另有一条线也通向它（两条线在父提交的节点汇合）。
      if (k === 0) {
        lanes.set(lane, { ...laneOf(p, color, dashed), ...info });
        down.push(describe(seg(lane, lane, color, dashed), { ...info, color }));
        downTargets.push(p);
        return;
      }
      const existing = lanes.slotsOf(p)[0] ?? -1;
      if (existing >= 0) {
        down.push(
          describe(seg(lane, existing, lanes.get(existing).color, dashed), {
            ...info,
            color: lanes.get(existing).color,
          }),
        );
        downTargets.push(p);
        return;
      }
      const slot = lanes.firstFree();
      const col = stableColor(p, nextColor++);
      lanes.set(slot, { ...laneOf(p, col, dashed), ...info });
      down.push(describe(seg(lane, slot, col, dashed), { ...info, color: col }));
      downTargets.push(p);
    });

    lanes.trim();
    const widthAfter = down.reduce((width, segment) => Math.max(width, segment.to + 1), 0);
    rows.push({
      ...(track ? { id: c.id } : {}),
      lane,
      color,
      up,
      down,
      upTargets,
      downTargets,
      width: Math.max(widthBefore, widthAfter, lane + 1),
    });
  }
  if (track && rows.length) {
    const last = rows.at(-1);
    last.down = last.down.map((s) => (s.kind === "unloaded" ? { ...s, arrow: "down", targetRow: -1 } : s));
  }
  return { rows, state: { lanes: lanes.toArray(), nextColor } };
}

/** 从 `heads` 出发、沿父提交可达的提交 id（提交按子在前父在后给出）。 */
export function reachableFrom(commits, heads) {
  const out = new Set(heads);
  if (!out.size) return out;
  for (const c of commits) {
    if (out.has(c.id)) for (const p of c.parents) out.add(p);
  }
  return out;
}

/**
 * 把每一行的泳道紧凑排列：按分支布局会留下空槽，长边隐藏后也会空出槽位。
 * 每个行边界和每个节点层各自压缩，相邻两行共用同一个边界，所以线始终连得上。
 */
export function compactLanes(rows) {
  const ranks = (lanes) =>
    new Map(
      [...new Set(lanes)]
        .sort((a, b) => a - b)
        .map((l, i) => [l, i]),
    );
  const boundaries = Array.from({ length: rows.length + 1 }, (_, r) =>
    ranks([...(rows[r]?.up.map((s) => s.from) ?? []), ...(rows[r - 1]?.down.map((s) => s.to) ?? [])]),
  );
  return rows.map((row, r) => {
    const node = ranks([row.lane, ...row.up.map((s) => s.to), ...row.down.map((s) => s.from)]);
    const top = boundaries[r];
    const bottom = boundaries[r + 1];
    return {
      ...row,
      lane: node.get(row.lane),
      up: row.up.map((s) => ({ ...s, from: top.get(s.from), to: node.get(s.to) })),
      down: row.down.map((s) => ({ ...s, from: node.get(s.from), to: bottom.get(s.to) })),
      width: Math.max(node.size, top.size, bottom.size),
    };
  });
}

/**
 * 换泳道的线画成一条穿过行边界的斜线（IDEA 的做法）：
 * 本行的换道半段与下一行接续它的竖直半段，在两条泳道的正中间相接。
 * 只改绘制位置，`from` / `to` 仍然是泳道号。
 */
export function straightenLaneChanges(rows) {
  const out = rows.map((r) => ({ ...r, up: [...r.up], down: [...r.down] }));
  const vertical = (s, lane) => s.from === lane && s.to === lane && !s.arrow;
  for (let r = 0; r < out.length; r++) {
    const row = out[r];
    const next = out[r + 1];
    // 多条线汇到同一泳道（并入一条还在延续的线）时保持原位。
    const shared = (list, lane, end) => list.filter((x) => x[end] === lane).length > 1;
    row.down.forEach((s, i) => {
      if (s.from === s.to || s.arrow || !next || shared(row.down, s.to, "to")) return;
      const j = next.up.findIndex((u) => vertical(u, s.to) && u.edge === s.edge && u.fromX === undefined);
      if (j < 0) return;
      const mid = (s.from + s.to) / 2;
      row.down[i] = { ...s, toX: mid };
      next.up[j] = { ...next.up[j], fromX: mid };
    });
    const prev = out[r - 1];
    row.up.forEach((s, i) => {
      if (s.from === s.to || s.arrow || !prev || shared(prev.down, s.from, "to")) return;
      const j = prev.down.findIndex((d) => vertical(d, s.from) && d.edge === s.edge && d.toX === undefined);
      if (j < 0) return;
      const mid = (s.from + s.to) / 2;
      row.up[i] = { ...s, fromX: mid };
      prev.down[j] = { ...prev.down[j], toX: mid };
    });
  }
  return out;
}

/** 泳道颜色（主题变量），按颜色号循环。 */
export const LANE_COLORS = [
  "var(--gg-lane-0)",
  "var(--gg-lane-1)",
  "var(--gg-lane-2)",
  "var(--gg-lane-3)",
  "var(--gg-lane-4)",
  "var(--gg-lane-5)",
  "var(--gg-lane-6)",
  "var(--gg-lane-7)",
];

export const laneColor = (i) => LANE_COLORS[i % LANE_COLORS.length];
