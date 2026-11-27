import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { buildBranchTree, classifyRefs, filterTree, containsCurrent, flattenTree, sortTags } from "./branches.js";
import { compactLanes, computeGraph, laneColor, reachableFrom, straightenLaneChanges } from "./graph.js";
import { createT } from "./i18n.js";

const ROW = 26;
const LANE = 14;
const PAGE = 500;
const MAX_DETAILS = 60;
const OVERSCAN = 12;

// 列宽：默认值、可拖范围、持久化键。泳道列宽度按"每条泳道多少像素"存。
const COLUMN_DEFAULTS = { lane: LANE, refs: 236, author: 112, date: 126 };
const COLUMN_LIMITS = {
  lane: [8, 34],
  refs: [80, 420],
  author: [56, 260],
  date: [76, 220],
};
const COLUMN_STORAGE = "git-graph:columns";

const app = new App({ name: "git-graph", version: "0.1.3" }, {}, { autoResize: true });

const state = {
  t: createT("en"),
  locale: "en",
  loading: false,
  error: null,
  repo: null,
  order: "topo",
  noMerges: false,
  columns: { ...COLUMN_DEFAULTS },
  /** 当前打开的文件差异：{ file, data|null }；null 表示文件树视图。 */
  diff: null,
  stamp: "",
  branches: [],
  tags: [],
  decorations: {},
  commits: [],
  total: 0,
  hasMore: false,
  truncated: false,
  rawRows: [],
  viewRows: [],
  maxLanes: 1,
  filterRef: "",
  search: "",
  matchCase: false,
  regex: false,
  regexError: false,
  selectedId: "",
  detail: null,
  detailLoading: false,
  details: new Map(),
  remoteNames: new Set(),
  onBranch: null,
  itemsCache: { key: "", items: [] },
  openFolders: new Map(),
  openFiles: new Map(),
  query: "",
  displayMode: "inline",
  canFullscreen: false,
  narrow: null,
  logWidth: 4000,
  renderedLanes: 0,
  typeTimer: 0,
};

const dom = {
  app: document.getElementById("app"),
  toggleBranches: document.getElementById("toggle-branches"),
  toggleMerges: document.getElementById("toggle-merges"),
  toggleDetail: document.getElementById("toggle-detail"),
  refresh: document.getElementById("refresh"),
  fullscreen: document.getElementById("fullscreen"),
  body: document.querySelector(".body"),
  repoChip: document.getElementById("repo-chip"),
  search: document.getElementById("search"),
  toggleCase: document.getElementById("toggle-case"),
  toggleRegex: document.getElementById("toggle-regex"),
  order: document.getElementById("order"),
  branches: document.getElementById("branches"),
  branchFilter: document.getElementById("branch-filter"),
  treeScroll: document.getElementById("tree-scroll"),
  logScroll: document.getElementById("log-scroll"),
  logHead: document.getElementById("log-head"),
  logRows: document.getElementById("log-rows"),
  status: document.getElementById("status"),
  detail: document.getElementById("detail"),
  toast: document.getElementById("toast"),
};

// ---------------------------------------------------------------- 工具函数

const NS = "http://www.w3.org/2000/svg";

// "Selected" → "selected"、"onBranch" 里的 Branch 不会因为首字母大写而多出连字符。
const kebab = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "html") node.innerHTML = value;
    else if (key === "style") Object.assign(node.style, value);
    // dataKind → data-kind、ariaLabel → aria-label：这些必须落到属性上，写成 JS 属性 CSS 选不中。
    else if (/^(data|aria)[A-Z]/.test(key)) {
      node.setAttribute(`${key.startsWith("data") ? "data" : "aria"}-${kebab(key.slice(4))}`, value === true ? "true" : String(value));
    }
    // onClick → click、onPointerDown → pointerdown：DOM 事件名全小写，直接小写化即可。
    else if (/^on[A-Z]/.test(key) && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else node[key] = value;
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** replaceChildren 会把 null 变成文字 "null"，这里统一过滤掉空值。 */
const fill = (node, ...children) => {
  node.replaceChildren(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
};

const ICON_PATHS = {
  branch: "M5 3v10.5M5 7.5a2.5 2.5 0 0 0 2.5 2.5H10a2.5 2.5 0 0 1 2.5 2.5V15",
  remote: "M3 6.5a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0Zm5 6a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0Zm-2-3.5h2A2.5 2.5 0 0 1 10.5 11",
  tag: "M3 3h5.2l4.6 4.6a1.4 1.4 0 0 1 0 2L8.6 13.8a1.4 1.4 0 0 1-2 0L2 9.2V4a1 1 0 0 1 1-1Zm2.4 3.1a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8Z",
  folder: "M2 5.2c0-.7.5-1.2 1.2-1.2h3l1.3 1.5h5.3c.7 0 1.2.5 1.2 1.2v5.6c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2V5.2Z",
  chevron: "M6 3.5 10.5 8 6 12.5",
  file: "M4 2.5h5L12.5 6v7.5c0 .6-.4 1-1 1h-7c-.6 0-1-.4-1-1V3.5c0-.6.4-1 1-1Zm4.5.8V6h2.7",
  refresh: "M13 8a5 5 0 1 1-1.6-3.7M13 2.5V5h-2.5",
  sidebar: "M2.5 3.5h11v9h-11zM6.5 3.5v9",
  panel: "M2.5 3.5h11v9h-11zM10 3.5v9",
  maximize: "M6 2.5H2.5V6M10 2.5h3.5V6M6 13.5H2.5V10M10 13.5h3.5V10",
  restore: "M2.5 5.5h3v-3M13.5 5.5h-3v-3M2.5 10.5h3v3M13.5 10.5h-3v3",
  search: "M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Zm3.4 7.9L13.5 13.5",
  copy: "M5.5 5.5h6v7h-6zM9 5.5v-2h-6v7h2",
  arrowUp: "M8 12.5V4M4.5 7.5 8 4l3.5 3.5",
  arrowDown: "M8 3.5V12M4.5 8.5 8 12l3.5-3.5",
  check: "M3 8.5 6 11.5 13 4.5",
  commit: "M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5ZM1.5 8h4M10.5 8h4",
  close: "M4 4l8 8M12 4l-8 8",
  // 拓扑序：一条主干 + 向右分出的支线。
  topo: "M4.5 2.5v11M4.5 8.5h2a3.5 3.5 0 0 0 3.5-3.5V3M4.5 8.5h2a3.5 3.5 0 0 1 3.5 3.5v2",
  // 日期序：时钟。
  date: "M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 5v3.4l2.3 1.4",
  // 隐藏合并提交：一条线汇入另一条（merge），再划一道斜杠表示禁用。
  noMerge: "M4 2.5v11M12.5 2.5v3.6a4.4 4.4 0 0 1-4.4 4.4H4M2.4 13.4 13.6 2.2",
};

function icon(name, size = 14) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.3");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", ICON_PATHS[name] ?? ICON_PATHS.commit);
  svg.append(path);
  return svg;
}

function iconButton(name, label, onClick, pressed) {
  const button = el("button", { class: "icon-button", type: "button", title: label, ariaLabel: label }, icon(name));
  if (pressed !== undefined) button.setAttribute("aria-pressed", String(pressed));
  button.addEventListener("click", onClick);
  return button;
}

let toastTimer;
function toast(message) {
  dom.toast.textContent = message;
  dom.toast.dataset.show = "true";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (dom.toast.dataset.show = "false"), 1600);
}

function formatDate(ms, t, locale) {
  if (!ms) return "";
  const date = new Date(ms);
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  const pad = (n) => String(n).padStart(2, "0");
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (sameYear) return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function fullDate(iso, locale) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
  } catch {
    return date.toISOString();
  }
}

// ---------------------------------------------------------------- 宿主连接

await app.connect();
applyTheme(app.getHostContext());

function applyTheme(context) {
  if (!context) return;
  if (context.theme) applyDocumentTheme(context.theme);
  const styles = context.styles?.variables;
  if (styles) applyHostStyleVariables(styles);
  const fonts = context.styles?.css?.fonts;
  if (fonts) applyHostFonts(fonts);
  if (context.locale) {
    state.locale = context.locale;
    state.t = createT(context.locale);
    document.documentElement.lang = context.locale;
    labelEverything();
  }
  const modes = context.availableDisplayModes ?? [];
  state.canFullscreen = modes.includes("fullscreen");
  state.displayMode = context.displayMode ?? "inline";
  dom.fullscreen.hidden = !state.canFullscreen;
  dom.fullscreen.title = state.displayMode === "fullscreen" ? state.t("exitFullscreen") : state.t("fullscreen");
  dom.fullscreen.replaceChildren(icon(state.displayMode === "fullscreen" ? "restore" : "maximize"));
}

app.onhostcontextchanged = (context) => {
  applyTheme(context);
  renderToolbar();
  renderStatus();
};

async function callTool(name, args) {
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError) {
    const text = (result.content ?? []).map((block) => block.text).filter(Boolean).join("\n");
    const error = new Error(text || "Tool failed");
    error.code = result.structuredContent?.error?.code;
    throw error;
  }
  return result.structuredContent;
}

// ---------------------------------------------------------------- 数据加载

async function loadFirstPage() {
  state.loading = true;
  state.error = null;
  renderStatus();
  renderLog();
  try {
    const args = { order: state.order, noMerges: state.noMerges, offset: 0, limit: PAGE };
    if (state.repo?.relCwd) args.cwd = state.repo.relCwd;
    if (state.filterRef) args.refs = [state.filterRef];
    const page = await callTool("load_graph", args);
    resetData(page);
    state.loading = false;
    renderAll();
  } catch (error) {
    state.loading = false;
    state.error = error;
    renderAll();
  }
}

function resetData(page) {
  state.repo = page.repo;
  state.stamp = page.stamp;
  state.branches = page.branches;
  state.tags = page.tags;
  state.decorations = page.decorations ?? {};
  state.total = page.total;
  state.truncated = page.truncated;
  state.remoteNames = new Set(page.branches.filter((branch) => branch.remote).map((branch) => branch.name));
  state.rawRows = [];
  state.viewRows = [];
  state.maxLanes = 1;
  state.commits = [];
  state.hasMore = false;
  state.itemsCache = { key: "", items: [] };
  appendPage(page);
  state.selectedId = page.commits[0]?.id ?? "";
  state.detail = state.selectedId ? state.details.get(state.selectedId) ?? null : null;
  if (state.selectedId) void loadDetail(state.selectedId);
  computeOnBranch();
}

function appendPage(page) {
  const first = page.commits.map((commit) => ({
    ...commit,
    refs: state.decorations[commit.id] ?? [],
  }));
  state.commits = state.commits.concat(first);
  // 整段重算泳道：分页追加后，上一页末尾的“未加载”边要改成真正的连线，
  // 而紧凑排列与斜线汇入也依赖相邻行。线性开销，每页一次。
  const { rows } = computeGraph(state.commits);
  state.rawRows = rows;
  state.viewRows = straightenLaneChanges(compactLanes(rows));
  state.maxLanes = state.viewRows.reduce((max, row) => Math.max(max, row.width), 1);
  dom.app.style.setProperty("--lanes", String(state.maxLanes));
  state.total = page.total;
  state.hasMore = page.hasMore;
  state.truncated = page.truncated;
  state.itemsCache = { key: "", items: [] };
  computeOnBranch();
}

function computeOnBranch() {
  const heads = state.commits.filter((commit) => commit.refs.includes("HEAD")).map((commit) => commit.id);
  state.onBranch =
    heads.length > 0
      ? reachableFrom(
          state.commits.map((commit) => ({ id: commit.id, parents: commit.parents })),
          heads,
        )
      : null;
}

async function loadMore() {
  if (state.loading || !state.hasMore) return;
  state.loading = true;
  renderStatus();
  try {
    const args = { order: state.order, noMerges: state.noMerges, offset: state.commits.length, limit: PAGE };
    if (state.repo?.relCwd) args.cwd = state.repo.relCwd;
    if (state.filterRef) args.refs = [state.filterRef];
    const page = await callTool("load_graph", args);
    if (page.stamp !== state.stamp) {
      // 两页之间引用变了（新提交、切分支），从头重读，避免图谱错位。
      resetData(page);
      state.loading = false;
      renderAll();
      return;
    }
    appendPage(page);
    state.loading = false;
    renderLog();
    renderStatus();
  } catch (error) {
    state.loading = false;
    state.error = error;
    renderStatus();
  }
}

async function loadDetail(id) {
  if (!id) return;
  const cached = state.details.get(id);
  if (cached) {
    state.detail = cached;
    renderDetail();
    return;
  }
  state.detailLoading = true;
  state.detail = null;
  renderDetail();
  try {
    const args = { id };
    if (state.repo?.relCwd) args.cwd = state.repo.relCwd;
    const detail = await callTool("load_commit", args);
    if (state.details.size >= MAX_DETAILS) state.details.delete(state.details.keys().next().value);
    state.details.set(detail.id, detail);
    if (state.selectedId === id || state.selectedId.startsWith(id)) {
      state.detail = detail;
    }
  } catch (error) {
    if (state.selectedId === id) state.detail = { error: error.message };
  } finally {
    state.detailLoading = false;
    renderDetail();
  }
}

// ---------------------------------------------------------------- 过滤与派生数据

/**
 * 当前要显示的提交行（含各自的泳道行）。滚动与状态栏都会读取它，所以按输入缓存：
 * 只有提交、搜索条件或引用变化时才重新计算。
 */
function filteredCommits() {
  const key = [
    state.commits.length,
    state.commits.at(-1)?.id ?? "",
    state.query,
    state.matchCase ? 1 : 0,
    state.regex ? 1 : 0,
    state.stamp,
  ].join("\n");
  if (state.itemsCache.key === key) return state.itemsCache.items;

  let items;
  const query = state.query.trim();
  if (!query) {
    // 用紧凑排列后的行：原始行按分支布局号占位，可能留下很宽的空槽。
    items = state.viewRows.map((row, index) => ({ commit: state.commits[index], row, index }));
  } else {
    let test;
    if (state.regex) {
      try {
        const re = new RegExp(query, state.matchCase ? "" : "i");
        test = (value) => re.test(value);
        state.regexError = false;
      } catch {
        state.regexError = true;
        test = () => false;
      }
    } else {
      state.regexError = false;
      const needle = state.matchCase ? query : query.toLowerCase();
      test = (value) => (state.matchCase ? value : value.toLowerCase()).includes(needle);
    }
    const matched = state.commits.filter(
      (commit) =>
        test(commit.summary) ||
        test(commit.id) ||
        test(commit.author) ||
        test(commit.email) ||
        commit.refs.some((ref) => test(ref)),
    );
    // 过滤后行号不再连续，泳道按过滤后的顺序重排一次，保证线连得上。
    const { rows } = computeGraph(matched);
    const view = straightenLaneChanges(compactLanes(rows));
    items = matched.map((commit, index) => ({ commit, row: view[index], index }));
  }
  state.itemsCache = { key, items };
  return items;
}

function myEmail() {
  return (state.repo?.userEmail ?? "").toLowerCase();
}

// ---------------------------------------------------------------- 渲染：工具栏

function labelEverything() {
  dom.search.placeholder = state.t("search");
  dom.toggleBranches.title = state.t("toggleBranches");
  dom.toggleMerges.title = state.t("hideMerges");
  dom.toggleDetail.title = state.t("toggleDetail");
  dom.refresh.title = state.t("refresh");
  dom.toggleCase.title = state.t("matchCase");
  dom.toggleRegex.title = state.t("regex");
  renderToolbar();
  renderTree();
  renderLog();
  renderStatus();
  renderDetail();
}

function renderToolbar() {
  const t = state.t;
  dom.toggleBranches.replaceChildren(icon("sidebar"));
  dom.toggleDetail.replaceChildren(icon("panel"));
  dom.refresh.replaceChildren(icon("refresh"));
  dom.toggleCase.replaceChildren(document.createTextNode("Aa"));
  dom.toggleRegex.replaceChildren(document.createTextNode(".*"));
  dom.toggleCase.setAttribute("aria-pressed", String(state.matchCase));
  dom.toggleRegex.setAttribute("aria-pressed", String(state.regex));
  dom.toggleBranches.setAttribute("aria-pressed", String(dom.app.dataset.branches !== "off"));
  dom.toggleDetail.setAttribute("aria-pressed", String(dom.app.dataset.detail !== "off"));

  const chip = [];
  if (state.repo) {
    chip.push(el("span", { class: "repo-name", text: state.repo.name, title: state.repo.root }));
    if (state.repo.headId) {
      const current = state.branches.find((branch) => branch.current);
      const label = state.repo.detached
        ? t("detachedAt", { id: state.repo.headId.slice(0, 7) })
        : state.repo.branch;
      chip.push(
        el(
          "span",
          { class: "repo-branch", title: current?.upstream ?? t("noUpstream") },
          icon("branch", 12),
          document.createTextNode(label),
          current && (current.ahead || current.behind)
            ? el(
                "span",
                { class: "meta" },
                current.ahead ? `↑${current.ahead}` : "",
                current.behind ? ` ↓${current.behind}` : "",
              )
            : null,
        ),
      );
    }
  }
  dom.repoChip.replaceChildren(...chip);
  dom.repoChip.hidden = !state.repo;

  // 排序方式用图标表示：拓扑序是一条主干分叉，日期序是时钟。
  const orders = [
    { id: "topo", icon: "topo", label: t("orderTopo") },
    { id: "date", icon: "date", label: t("orderDate") },
  ];
  dom.order.replaceChildren(
    ...orders.map((order) =>
      iconButton(
        order.icon,
        order.label,
        () => {
          if (state.order === order.id) return;
          state.order = order.id;
          renderToolbar();
          void loadFirstPage();
        },
        state.order === order.id,
      ),
    ),
  );

  const mergeButton = dom.toggleMerges;
  mergeButton.replaceChildren(icon("noMerge"));
  mergeButton.title = t("hideMerges");
  mergeButton.setAttribute("aria-pressed", String(state.noMerges));
  mergeButton.setAttribute("aria-label", t("hideMerges"));
}

// ---------------------------------------------------------------- 渲染：分支树

function renderTree() {
  const t = state.t;
  const current = state.branches.find((branch) => branch.current);
  fill(
    dom.branchFilter,
    el("span", { class: "kind-icon" }, icon("commit", 13)),
    el("span", { class: "name", text: t("allBranches") }),
    state.filterRef ? el("span", { class: "meta" }, el("span", { text: state.filterRef })) : null,
  );
  dom.branchFilter.dataset.active = String(!state.filterRef);
  dom.branchFilter.title = t("allBranches");
  dom.branchFilter.style.paddingLeft = "8px";

  const tree = filterTree(buildBranchTree(state.branches, state.tags), state.query);
  const searching = state.query.trim() !== "";
  const rows = [];
  const walk = (nodes, depth) => {
    for (const node of nodes) {
      const key = node.key;
      const hasChildren = !!node.children?.length;
      const open = searching
        ? true
        : state.openFolders.has(key)
          ? state.openFolders.get(key)
          : node.kind === "group" || (node.children && containsCurrent(node));
      const twisty = hasChildren
        ? el(
            "button",
            {
              class: "twisty",
              type: "button",
              ariaLabel: open ? "Collapse" : "Expand",
              dataOpen: String(open),
              onClick: (event) => {
                event.stopPropagation();
                state.openFolders.set(key, !open);
                renderTree();
              },
            },
            icon("chevron", 12),
          )
        : el("span", { style: { width: "16px", flex: "none" } });

      if (node.kind === "group") {
        rows.push(
          el(
            "div",
            {
              class: "tree-row",
              role: "treeitem",
              dataKind: "group",
              ariaExpanded: String(open),
              style: { paddingLeft: `${8 + depth * 10}px` },
              onClick: () => {
                state.openFolders.set(key, !open);
                renderTree();
              },
            },
            twisty,
            el("span", { class: "kind-icon" }, icon(node.key === "g:tags" ? "tag" : "folder", 13)),
            el("span", { class: "name", text: node.label }),
            el("span", { class: "meta", text: String(countLeaves(node)) }),
          ),
        );
      } else if (node.kind === "folder") {
        rows.push(
          el(
            "div",
            {
              class: "tree-row",
              role: "treeitem",
              dataKind: "folder",
              ariaExpanded: String(open),
              style: { paddingLeft: `${8 + depth * 10}px` },
              onClick: () => {
                state.openFolders.set(key, !open);
                renderTree();
              },
            },
            twisty,
            el("span", { class: "kind-icon" }, icon(node.remote ? "remote" : "folder", 13)),
            el("span", { class: "name", text: node.label }),
          ),
        );
      } else if (node.kind === "tag") {
        const active = state.filterRef === node.tag.name;
        rows.push(
          el(
            "div",
            {
              class: "tree-row",
              role: "treeitem",
              tabIndex: 0,
              dataKind: "tag",
              dataActive: String(active),
              style: { paddingLeft: `${8 + depth * 10}px` },
              title: node.tag.name,
              onClick: () => setFilter(active ? "" : node.tag.name),
            },
            twisty,
            el("span", { class: "kind-icon" }, icon("tag", 13)),
            el("span", { class: "name", text: node.label }),
          ),
        );
      } else {
        const branch = node.branch;
        const active = state.filterRef === branch.name;
        const meta = [];
        if (branch.current) meta.push(el("span", { class: "current", text: t("current") }));
        if (branch.ahead || branch.behind) {
          meta.push(
            el(
              "span",
              { class: "sync", title: branch.upstream ? t("upstream", { name: branch.upstream }) : t("noUpstream") },
              branch.ahead ? `↑${branch.ahead}` : "",
              branch.behind ? `↓${branch.behind}` : "",
            ),
          );
        }
        rows.push(
          el(
            "div",
            {
              class: "tree-row",
              role: "treeitem",
              tabIndex: 0,
              dataKind: "branch",
              dataCurrent: String(branch.current),
              dataActive: String(active),
              style: { paddingLeft: `${8 + depth * 10}px` },
              title: `${branch.name}${branch.upstream ? ` → ${branch.upstream}` : ""}`,
              onClick: () => setFilter(active ? "" : branch.name),
            },
            twisty,
            el("span", { class: "kind-icon" }, icon(branch.remote ? "remote" : "branch", 13)),
            el("span", { class: "name", text: node.label }),
            meta.length ? el("span", { class: "meta" }, ...meta) : null,
          ),
        );
      }
      if (hasChildren && open) walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);

  if (!rows.length) {
    dom.treeScroll.replaceChildren(el("div", { class: "tree-empty", text: t("noMatches") }));
    return;
  }
  const scrollTop = dom.treeScroll.scrollTop;
  dom.treeScroll.replaceChildren(...rows);
  dom.treeScroll.scrollTop = scrollTop;
}

function countLeaves(node) {
  if (node.kind === "branch" || node.kind === "tag") return 1;
  return (node.children ?? []).reduce((sum, child) => sum + countLeaves(child), 0);
}

function setFilter(ref) {
  if (state.filterRef === ref) return;
  state.filterRef = ref;
  renderTree();
  // 分支树处于覆盖层时，选完就收起，把位置还给提交图。
  if (state.narrow?.tree) setPane("branches", false);
  void loadFirstPage();
}

// ---------------------------------------------------------------- 列宽

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** 把列宽写进 CSS 变量：表头与数据行共用同一套变量，所以两边始终对齐。 */
function applyColumns() {
  dom.app.style.setProperty("--lane-w", `${state.columns.lane}px`);
  dom.app.style.setProperty("--refs-w", `${state.columns.refs}px`);
  dom.app.style.setProperty("--author-w", `${state.columns.author}px`);
  dom.app.style.setProperty("--date-w", `${state.columns.date}px`);
}

function loadColumns() {
  try {
    const saved = JSON.parse(localStorage.getItem(COLUMN_STORAGE) ?? "null");
    if (saved && typeof saved === "object") {
      for (const key of Object.keys(COLUMN_DEFAULTS)) {
        const value = Number(saved[key]);
        if (Number.isFinite(value)) {
          const [min, max] = COLUMN_LIMITS[key];
          state.columns[key] = clamp(Math.round(value), min, max);
        }
      }
    }
  } catch {
    // 沙箱里可能没有可用的 localStorage，那就用默认列宽。
  }
  applyColumns();
}

function saveColumns() {
  try {
    localStorage.setItem(COLUMN_STORAGE, JSON.stringify(state.columns));
  } catch {
    // 存不下就只在本次会话生效。
  }
}

function resetColumn(column) {
  state.columns[column] = COLUMN_DEFAULTS[column];
  applyColumns();
  saveColumns();
  if (column === "lane") {
    windowSignature = "";
    renderWindow(filteredCommits(), myEmail());
  }
}

/**
 * 拖动表头分隔条调整列宽。
 * `invert` 给提交信息列的右边界用：那条边界就是引用列的左边界，往右拖应当让引用列变窄。
 */
function startResize(event, column, invert = false) {
  if (event.button !== 0) return;
  event.preventDefault();
  const handle = event.currentTarget;
  const startX = event.clientX;
  const start = state.columns[column];
  const [min, max] = COLUMN_LIMITS[column];
  const pointerId = event.pointerId;
  handle.dataset.dragging = "true";
  document.body.dataset.resizing = "true";

  // 监听挂在 window 上：指针一旦离开那条 7px 的细线，拖动仍然有效。
  const move = (moveEvent) => {
    if (moveEvent.pointerId !== pointerId) return;
    const delta = moveEvent.clientX - startX;
    // 泳道列按每条泳道的宽度调整：拖同样的距离，泳道多时每条变化更小。
    const value =
      column === "lane"
        ? clamp(Math.round(start + delta / Math.max(1, state.maxLanes)), min, max)
        : clamp(Math.round(start + (invert ? -delta : delta)), min, max);
    if (value === state.columns[column]) return;
    state.columns[column] = value;
    applyColumns();
    if (column === "lane") {
      windowSignature = "";
      renderWindow(filteredCommits(), myEmail());
    }
  };
  const finish = (upEvent) => {
    if (upEvent?.pointerId !== undefined && upEvent.pointerId !== pointerId) return;
    handle.dataset.dragging = "false";
    delete document.body.dataset.resizing;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    saveColumns();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", finish);
  window.addEventListener("pointercancel", finish);
}

function resizeHandle(column, invert = false) {
  return el("span", {
    class: "resizer",
    title: state.t("resizeColumn"),
    ariaLabel: state.t("resizeColumn"),
    dataColumn: column,
    onPointerDown: (event) => startResize(event, column, invert),
    onDblclick: () => resetColumn(column),
  });
}

// ---------------------------------------------------------------- 渲染：提交图

/** 泳道区域的总宽度：每条泳道当前宽度，两侧各留 7px。 */
function graphWidth(lanes) {
  return lanes * state.columns.lane + 14;
}

/**
 * 整列一次绘制的泳道图层。
 *
 * 早先的做法是每行一个 SVG。行高 26px 在 125%/150% 这类分数缩放下会落到半像素上，
 * 相邻两行的 SVG 边界把同一段竖线各画一次或漏一次，于是竖线上出现"一段亮一段暗"的接缝。
 * 现在把可见窗口里的所有线段与节点画进同一个 SVG，接缝自然消失；
 * "非当前分支"的线改用降饱和而不是半透明，交叉处就不会因为透明度叠加而发黑。
 */
function graphLayerSvg(items, first, last) {
  const width = graphWidth(state.maxLanes);
  const total = items.length * ROW;
  const half = ROW / 2;
  const laneWidth = state.columns.lane;
  const x = (lane) => laneWidth / 2 + lane * laneWidth;
  const parts = [];
  const segment = (s, y, up, dim) => {
    const fromX = x(s.fromX ?? s.from);
    const toX = x(s.toX ?? s.to);
    const d = `M${fromX} ${up ? y : y + half}L${toX} ${up ? y + half : y + ROW}`;
    const attrs = [`d="${d}"`, `stroke="${laneColor(s.color)}"`];
    if (s.dashed) attrs.push('data-dashed="true"');
    if (dim) attrs.push('data-dim="true"');
    return `<path class="graph-segment" ${attrs.join(" ")}/>`;
  };
  for (let i = first; i < last; i++) {
    const item = items[i];
    if (!item?.row) continue;
    const y = i * ROW;
    const dim = state.onBranch ? !state.onBranch.has(item.commit.id) : false;
    for (const s of item.row.up) parts.push(segment(s, y, true, dim));
    for (const s of item.row.down) parts.push(segment(s, y, false, dim));
    const color = laneColor(item.row.color);
    const cx = x(item.row.lane);
    if (item.commit.refs.includes("HEAD")) {
      // HEAD 画成空心圆，中间一个实心点。
      parts.push(
        `<circle class="graph-node" cx="${cx}" cy="${y + half}" r="4.6" fill="var(--bg)" stroke="${color}"/>`,
        `<circle cx="${cx}" cy="${y + half}" r="2" fill="${color}"/>`,
      );
    } else {
      parts.push(
        `<circle class="graph-node" cx="${cx}" cy="${y + half}" r="3.6" fill="${color}"${dim ? ' data-dim="true"' : ""}/>`,
      );
    }
  }
  return `<svg width="${width}" height="${total}" viewBox="0 0 ${width} ${total}" aria-hidden="true">${parts.join("")}</svg>`;
}

function refChips(refs) {
  const { head, local, remote, tags } = classifyRefs(refs, state.remoteNames);
  const chips = [];
  if (head) chips.push(el("span", { class: "ref", dataKind: "head", title: "HEAD" }, el("span", { text: "HEAD" })));
  for (const name of local) {
    chips.push(el("span", { class: "ref", dataKind: "local", title: name }, icon("branch", 11), el("span", { text: name })));
  }
  for (const name of remote) {
    chips.push(el("span", { class: "ref", dataKind: "remote", title: name }, icon("remote", 11), el("span", { text: name })));
  }
  for (const name of tags) {
    chips.push(el("span", { class: "ref", dataKind: "tag", title: `tag: ${name}` }, icon("tag", 11), el("span", { text: name })));
  }
  return chips;
}

function renderHead() {
  const t = state.t;
  dom.logHead.replaceChildren(
    el("div", { class: "cell-graph" }, resizeHandle("lane")),
    // 提交信息列的右边界等于引用列的左边界：往右拖让引用列变窄，所以取反。
    el("div", { class: "cell-msg" }, el("span", { text: t("commit") }), resizeHandle("refs", true)),
    el("div", { class: "cell-refs" }, resizeHandle("refs")),
    el("div", { class: "cell-author", text: t("author") }, resizeHandle("author")),
    el("div", { class: "cell-date", text: t("date") }, resizeHandle("date")),
  );
}

function renderLog() {
  renderHead();
  const items = filteredCommits();
  const t = state.t;
  const mine = myEmail();

  if (state.error) {
    dom.logRows.style.height = "auto";
    dom.logRows.replaceChildren(
      el(
        "div",
        { class: "log-empty" },
        el(
          "div",
          { class: "box", dataTone: "error" },
          el("strong", { text: t("loadFailed") }),
          el("span", { text: state.error.code === "NOT_A_REPOSITORY" ? t("notRepo") : state.error.message }),
          state.error.code === "NOT_A_REPOSITORY" ? el("span", { text: t("notRepoHint") }) : null,
          el("button", { class: "link-button", type: "button", text: t("refresh"), onClick: () => void loadFirstPage() }),
        ),
      ),
    );
    return;
  }
  if (state.loading && !state.commits.length) {
    dom.logRows.style.height = "auto";
    dom.logRows.replaceChildren(el("div", { class: "log-empty" }, el("div", { class: "box" }, el("span", { class: "spinner" }), el("span", { text: t("loading") }))));
    return;
  }
  if (state.repo && !state.repo.headId) {
    dom.logRows.style.height = "auto";
    dom.logRows.replaceChildren(el("div", { class: "log-empty" }, el("div", { class: "box" }, el("strong", { text: t("emptyRepo") }))));
    return;
  }
  if (!items.length) {
    dom.logRows.style.height = "auto";
    dom.logRows.replaceChildren(
      el("div", { class: "log-empty" }, el("div", { class: "box" }, el("strong", { text: state.query || state.filterRef ? t("noMatches") : t("noCommits") }))),
    );
    return;
  }
  dom.logRows.style.height = `${items.length * ROW}px`;
  renderWindow(items, mine);
}

let windowSignature = "";
function renderWindow(items, mine) {
  const scrollTop = dom.logScroll.scrollTop;
  const height = dom.logScroll.clientHeight;
  const first = Math.max(0, Math.floor(scrollTop / ROW) - OVERSCAN);
  const last = Math.min(items.length, Math.ceil((scrollTop + height) / ROW) + OVERSCAN);
  // 日志列放不下固定列时，引用标签移进提交信息列，避免把提交信息挤成 0 宽。
  const inlineRefs = state.logWidth < 600;
  const signature = `${items.length}:${first}:${last}:${state.selectedId}:${state.query}:${state.matchCase}:${state.regex}:${state.order}:${state.noMerges ? "nm" : ""}:${state.stamp}:${inlineRefs ? "i" : "c"}`;
  if (signature === windowSignature) return;
  windowSignature = signature;

  // 过滤后泳道数可能变化，图层与列宽都按当前可见行重算。
  const lanes = items.reduce((max, item) => Math.max(max, item.row?.width ?? 1), 1);
  if (lanes !== state.renderedLanes) {
    state.renderedLanes = lanes;
    state.maxLanes = lanes;
    dom.app.style.setProperty("--lanes", String(lanes));
  }

  const nodes = [];
  for (let i = first; i < last; i++) {
    const { commit } = items[i];
    const dim = state.onBranch ? !state.onBranch.has(commit.id) : false;
    const selected = commit.id === state.selectedId || (state.selectedId.length >= 7 && commit.id.startsWith(state.selectedId));
    const chips = refChips(commit.refs);
    // 窄列里标签放在提交信息后面；宽列里标签单独成列（与 IDEA 一致）。
    const message = el(
      "div",
      { class: "cell-msg" },
      el("span", { class: "subject", text: commit.summary || "(no message)", title: commit.summary }),
      inlineRefs && chips.length ? el("span", { class: "refs-inline" }, ...chips) : null,
    );
    const row_ = el(
      "div",
      {
        class: "row",
        role: "option",
        ariaSelected: String(selected),
        dataSelected: String(selected),
        dataMerge: String(commit.parents.length > 1),
        dataMine: String(mine !== "" && commit.email.toLowerCase() === mine),
        dataOnBranch: String(!dim),
        style: { top: `${i * ROW}px` },
        onClick: () => selectCommit(commit.id),
      },
      el("div", { class: "cell-graph" }),
      message,
      el("div", { class: "cell-refs" }, ...(inlineRefs ? [] : chips)),
      el("div", { class: "cell-author", text: commit.author, title: `${commit.author} <${commit.email}>` }),
      el("div", { class: "cell-date", text: formatDate(commit.timeMs, state.t, state.locale) }),
    );
    nodes.push(row_);
  }
  // 泳道整列画在一张 SVG 上（见 graphLayerSvg 的注释），叠在行背景之上、表头之下。
  nodes.push(el("div", { class: "graph-layer", html: graphLayerSvg(items, first, last) }));
  dom.logRows.replaceChildren(...nodes);
}

dom.logScroll.addEventListener("scroll", () => {
  const items = filteredCommits();
  const mine = myEmail();
  renderWindow(items, mine);
  if (state.hasMore && !state.loading) {
    const nearBottom = dom.logScroll.scrollTop + dom.logScroll.clientHeight >= dom.logRows.offsetHeight - ROW * 60;
    if (nearBottom) void loadMore();
  }
});

// ---------------------------------------------------------------- 渲染：状态栏

function renderStatus() {
  const t = state.t;
  const shown = filteredCommits().length;
  const parts = [];
  if (state.loading) parts.push(el("span", { class: "spinner" }), el("span", { text: t("loading") }));
  else if (state.regexError) parts.push(el("span", { style: { color: "var(--danger)" }, text: t("badRegex") }));
  else if (state.query) parts.push(el("span", { text: t("filtered", { shown }) }));
  else if (state.truncated) parts.push(el("span", { text: t("truncated", { total: state.total }) }));
  else if (state.hasMore) parts.push(el("span", { text: t("shown", { shown: state.commits.length, total: state.total }) }));
  else if (state.total) parts.push(el("span", { text: t("allLoaded", { total: state.total }) }));
  if (state.filterRef) {
    parts.push(
      el(
        "button",
        {
          class: "filter-chip",
          type: "button",
          title: t("branchFilterHint"),
          onClick: () => setFilter(""),
        },
        icon("branch", 11),
        el("span", { text: state.filterRef }),
        el("span", { text: "×" }),
      ),
    );
  }
  parts.push(el("span", { class: "spacer" }));
  if (state.hasMore) {
    parts.push(
      el("button", {
        class: "link-button",
        type: "button",
        text: t("loadMore"),
        onClick: () => void loadMore(),
      }),
    );
  }
  dom.status.replaceChildren(...parts);
}

// ---------------------------------------------------------------- 渲染：提交详情

function fileKindLabel(status) {
  const t = state.t;
  const kind = status[0];
  if (kind === "M") return t("statusModified");
  if (kind === "A") return t("statusAdded");
  if (kind === "D") return t("statusDeleted");
  if (kind === "R") return t("statusRenamed");
  if (kind === "C") return t("statusCopied");
  if (kind === "T") return t("statusTypeChanged");
  if (kind === "U") return t("statusUnmerged");
  return t("statusUnknown");
}

/** 把变更文件按目录折叠成树：文件夹在前、文件在后，各自按名称排序。 */
function buildFileTree(files) {
  const root = { children: new Map() };
  for (const file of files) {
    const segments = file.path.split("/");
    let node = root;
    segments.forEach((segment, index) => {
      const isLeaf = index === segments.length - 1;
      if (!node.children.has(segment)) {
        node.children.set(segment, { name: segment, path: segments.slice(0, index + 1).join("/"), children: new Map(), file: null });
      }
      const child = node.children.get(segment);
      if (isLeaf) child.file = file;
      node = child;
    });
  }
  const toArray = (node) =>
    [...node.children.values()]
      .map((child) => ({
        ...child,
        children: toArray(child),
      }))
      .sort((a, b) => {
        const aDir = a.children.length > 0;
        const bDir = b.children.length > 0;
        if (aDir !== bDir) return aDir ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { numeric: true });
      });
  return toArray(root);
}

function renderDetail() {
  const t = state.t;
  if (state.detailLoading) {
    dom.detail.replaceChildren(el("div", { class: "detail-empty" }, el("span", { class: "spinner" })));
    return;
  }
  const detail = state.detail;
  if (!detail) {
    dom.detail.replaceChildren(el("div", { class: "detail-empty", text: t("selectCommit") }));
    return;
  }
  if (detail.error) {
    dom.detail.replaceChildren(el("div", { class: "detail-empty", text: detail.error }));
    return;
  }
  const inner = el("div", { class: "detail-inner" });
  // 窄面板里详情是覆盖层，需要一个明确的关闭按钮。
  inner.append(
    el(
      "button",
      {
        class: "icon-button detail-close",
        type: "button",
        title: t("close"),
        onClick: () => setPane("detail", false),
      },
      icon("close", 13),
    ),
  );
  inner.append(el("h3", { text: detail.summary || "(no message)" }));

  const copy = el(
    "button",
    {
      class: "icon-button",
      type: "button",
      title: t("copyHash"),
      style: { width: "20px", height: "20px" },
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(detail.id);
          toast(t("copied"));
        } catch {
          toast(t("copyFailed"));
        }
      },
    },
    icon("copy", 12),
  );
  inner.append(
    el(
      "div",
      { class: "hash-line" },
      el("span", { class: "hash", text: detail.id.slice(0, 8), title: detail.id }),
      copy,
      el("span", { class: "meta", text: `${detail.author} <${detail.email}>` }),
    ),
  );
  if (detail.refs?.length) {
    inner.append(el("div", { class: "hash-line", style: { marginTop: "6px", flexWrap: "wrap" } }, ...refChips(detail.refs)));
  }

  const bodyText = (detail.body ?? "").trim();
  if (bodyText) inner.append(el("pre", { class: "commit-body", text: bodyText }));

  const meta = el("div", { class: "section" });
  meta.append(
    el(
      "div",
      { class: "section-title" },
      el("span", { text: t("author") }),
      el("span", { class: "count", text: `${detail.author} · ${fullDate(detail.authorDate, state.locale)}` }),
    ),
  );
  if (detail.committer && detail.committer !== detail.author) {
    meta.append(
      el(
        "div",
        { class: "section-title" },
        el("span", { text: t("committer") }),
        el("span", { class: "count", text: `${detail.committer} · ${fullDate(detail.commitDate, state.locale)}` }),
      ),
    );
  }
  inner.append(meta);

  if (detail.parents.length) {
    const parents = el("div", { class: "section" });
    parents.append(
      el("div", { class: "section-title" }, el("span", { text: t("parents") }), el("span", { class: "count", text: String(detail.parents.length) })),
    );
    const list = el("div", { class: "parent-list" });
    for (const parent of detail.parents) {
      list.append(
        el("a", {
          class: "hash",
          href: "#",
          text: parent.slice(0, 8),
          title: parent,
          onClick: (event) => {
            event.preventDefault();
            selectCommit(parent, true);
          },
        }),
      );
    }
    parents.append(list);
    inner.append(parents);
  }

  const files = el("div", { class: "section" });
  // el() 会过滤掉条件为 null 的子节点，直接 append 则会把 null 渲染成文字。
  files.append(
    el(
      "div",
      { class: "section-title" },
      el("span", { text: t("changes", { n: detail.files.length }) }),
      detail.parents.length > 1 ? el("span", { class: "count", text: t("comparedWithFirstParent") }) : null,
    ),
  );
  if (!detail.files.length) {
    files.append(el("div", { class: "detail-empty", style: { height: "auto", padding: "8px 0" }, text: t("noChanges") }));
  } else {
    files.append(renderFileTree(buildFileTree(detail.files), 0));
  }
  inner.append(files);
  dom.detail.replaceChildren(inner);
}

function renderFileTree(nodes, depth) {
  const t = state.t;
  const container = el("div", { class: "file-tree" });
  const limitDepth = 2;
  for (const node of nodes) {
    const isDir = node.children.length > 0;
    if (isDir) {
      const key = `d:${node.path}`;
      const open = state.openFiles.has(key) ? state.openFiles.get(key) : depth < limitDepth;
      container.append(
        el(
          "div",
          {
            class: "file-row",
            dataKind: "dir",
            style: { paddingLeft: `${depth * 10}px` },
            onClick: () => {
              state.openFiles.set(key, !open);
              renderDetail();
            },
          },
          el("button", { class: "twisty", type: "button", dataOpen: String(open) }, icon("chevron", 11)),
          el("span", { class: "kind-icon" }, icon("folder", 12)),
          el("span", { class: "name", text: node.name }),
          el("span", { class: "change", text: "" }),
        ),
      );
      if (open) container.append(renderFileTree(node.children, depth + 1));
    } else if (node.file) {
      const status = node.file.status;
      const change = status[0];
      const renamed = node.file.oldPath ? el("span", { class: "old-path", text: `← ${node.file.oldPath}`, title: t("renamedFrom", { path: node.file.oldPath }) }) : null;
      container.append(
        el(
          "div",
          {
            class: "file-row",
            dataKind: "file",
            style: { paddingLeft: `${depth * 10 + 16}px` },
            title: `${fileKindLabel(status)} · ${node.file.path} · ${t("viewDiff")}`,
            onClick: () => openDiff(node.file),
          },
          el("span", { class: "kind-icon" }, icon("file", 12)),
          el("span", { class: "name", text: node.name }),
          renamed,
          el("span", { class: "change", dataChange: change, text: change }),
        ),
      );
    }
  }
  return container;
}

// ---------------------------------------------------------------- 文件差异

const escapeHtml = (text) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 把 unified patch 解析成带行号的行：hunk 头、增、删、上下文与元信息。 */
function parsePatch(patch) {
  const rows = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[3]);
      inHunk = true;
      rows.push({ type: "hunk", text: line, oldNo: "", newNo: "" });
      continue;
    }
    // 第一个 hunk 之前全是文件头元信息（diff --git、index、rename from…），不显示行号。
    if (!inHunk) {
      rows.push({ type: "meta", text: line, oldNo: "", newNo: "" });
      continue;
    }
    if (line.startsWith("+")) {
      rows.push({ type: "add", text: line, oldNo: "", newNo });
      newNo++;
    } else if (line.startsWith("-")) {
      rows.push({ type: "del", text: line, oldNo, newNo: "" });
      oldNo++;
    } else {
      // "\ No newline at end of file" 属于元信息，不消耗行号。
      const noNewline = line.startsWith("\\");
      rows.push({ type: noNewline ? "meta" : "ctx", text: line, oldNo, newNo });
      if (!noNewline) {
        oldNo++;
        newNo++;
      }
    }
  }
  return rows;
}

async function openDiff(file) {
  const id = state.detail?.id;
  if (!id || state.diff?.file.path === file.path) return;
  state.diff = { file, data: null };
  renderDiffOverlay();
  try {
    const args = { id, path: file.path };
    if (state.repo?.relCwd) args.cwd = state.repo.relCwd;
    const data = await callTool("load_diff", args);
    if (state.diff?.file.path === file.path) {
      state.diff = { file, data };
      renderDiffOverlay();
    }
  } catch (error) {
    if (state.diff?.file.path === file.path) {
      state.diff = { file, data: { error: error.message } };
      renderDiffOverlay();
    }
  }
}

function closeDiff() {
  state.diff = null;
  document.getElementById("diff-overlay")?.remove();
}

function renderDiffOverlay() {
  document.getElementById("diff-overlay")?.remove();
  if (!state.diff) return;
  const t = state.t;
  const { file, data } = state.diff;
  const overlay = el("div", { class: "diff-overlay", id: "diff-overlay", role: "dialog", ariaLabel: t("viewDiff") });

  overlay.append(
    el(
      "div",
      { class: "diff-head" },
      el(
        "button",
        { class: "icon-button", type: "button", title: t("backToFiles"), ariaLabel: t("backToFiles"), onClick: closeDiff },
        icon("chevron", 14),
      ),
      el("span", { class: "change", dataChange: file.status[0], text: file.status[0] }),
      el("span", { class: "diff-path", text: file.path, title: file.path }),
      file.oldPath ? el("span", { class: "old-path", text: `← ${file.oldPath}` }) : null,
      el("span", { class: "spacer" }),
      el(
        "button",
        { class: "icon-button", type: "button", title: t("close"), ariaLabel: t("close"), onClick: closeDiff },
        icon("close", 13),
      ),
    ),
  );

  const body = el("div", { class: "diff-body" });
  if (!data) {
    body.append(el("div", { class: "diff-state" }, el("span", { class: "spinner" }), el("span", { text: t("loadingDiff") })));
  } else if (data.error) {
    body.append(el("div", { class: "diff-state", style: { color: "var(--danger)" }, text: data.error }));
  } else if (data.isBinary) {
    body.append(el("div", { class: "diff-state", text: t("diffBinary") }));
  } else {
    if (data.truncated) {
      body.append(
        el(
          "div",
          { class: "diff-state", style: { color: "var(--ref-tag)" } },
          el("span", { text: t("diffTruncated", { n: data.patch.split("\n").length }) }),
        ),
      );
    }
    const rows = parsePatch(data.patch);
    body.innerHTML =
      `<div class="diff-rows">` +
      rows
        .map((row) => {
          const showNo = row.type === "add" || row.type === "del" || row.type === "ctx";
          return (
            `<div class="diff-row" data-type="${row.type}">` +
            `<span class="diff-no">${showNo ? row.oldNo : ""}</span>` +
            `<span class="diff-no">${showNo ? row.newNo : ""}</span>` +
            `<span class="diff-code">${escapeHtml(row.text)}</span></div>`
          );
        })
        .join("") +
      `</div>`;
  }
  overlay.append(body);
  dom.body.append(overlay);
}

// ---------------------------------------------------------------- 交互

function selectCommit(id, reveal = false) {
  if (!id) return;
  const changed = state.selectedId !== id;
  state.selectedId = id;
  state.detail = state.details.get(id) ?? null;
  if (changed) windowSignature = "";
  // 详情是覆盖层时：点选提交才把它打开，避免一进来就挡住图。
  if (state.narrow?.detail) setPane("detail", true);
  renderWindow(filteredCommits(), myEmail());
  void loadDetail(id);
  if (reveal) {
    const items = filteredCommits();
    const index = items.findIndex((item) => item.commit.id === id);
    if (index >= 0) {
      const top = index * ROW;
      const view = dom.logScroll;
      if (top < view.scrollTop || top + ROW > view.scrollTop + view.clientHeight) {
        view.scrollTop = Math.max(0, top - view.clientHeight / 2);
      }
    }
  }
}

function moveSelection(delta) {
  const items = filteredCommits();
  if (!items.length) return;
  const index = items.findIndex((item) => item.commit.id === state.selectedId);
  const next = Math.min(items.length - 1, Math.max(0, (index < 0 ? 0 : index) + delta));
  const id = items[next].commit.id;
  state.selectedId = id;
  state.detail = state.details.get(id) ?? null;
  windowSignature = "";
  const top = next * ROW;
  const view = dom.logScroll;
  if (top < view.scrollTop) view.scrollTop = top;
  else if (top + ROW > view.scrollTop + view.clientHeight) view.scrollTop = top + ROW - view.clientHeight;
  renderWindow(items, myEmail());
  void loadDetail(id);
}

document.addEventListener("keydown", (event) => {
  // 差异覆盖层打开时，按键只服务于它：Esc 关闭，其余按键不作用于提交列表。
  if (state.diff) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeDiff();
    }
    return;
  }
  if (event.target instanceof HTMLInputElement) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    moveSelection(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    moveSelection(-1);
  } else if (event.key === "Home") {
    event.preventDefault();
    moveSelection(-Number.MAX_SAFE_INTEGER);
  } else if (event.key === "End") {
    event.preventDefault();
    moveSelection(Number.MAX_SAFE_INTEGER);
  } else if (event.key === "PageDown") {
    event.preventDefault();
    moveSelection(Math.floor(dom.logScroll.clientHeight / ROW));
  } else if (event.key === "PageUp") {
    event.preventDefault();
    moveSelection(-Math.floor(dom.logScroll.clientHeight / ROW));
  }
});

let searchTimer;
dom.search.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = dom.search.value;
    windowSignature = "";
    dom.logScroll.scrollTop = 0;
    renderTree();
    renderLog();
    renderStatus();
  }, 120);
});

dom.toggleCase.addEventListener("click", () => {
  state.matchCase = !state.matchCase;
  windowSignature = "";
  renderToolbar();
  renderLog();
  renderStatus();
});

dom.toggleRegex.addEventListener("click", () => {
  state.regex = !state.regex;
  windowSignature = "";
  renderToolbar();
  renderLog();
  renderStatus();
});

/**
 * 左右两栏的开合。侧栏是主要使用场景：
 * 分支树在中等宽度起就是覆盖层，各窄于此的详情也是覆盖层，覆盖层默认收起，
 * 点选提交时把详情打开，选分支时把分支树收起。
 */
function setPane(name, open) {
  dom.app.dataset[name] = open ? "on" : "off";
  renderToolbar();
}

new ResizeObserver(([entry]) => {
  const width = entry.contentRect.width;
  const treeOverlay = width < 900;
  const detailOverlay = width < 640;
  if (treeOverlay === state.narrow?.tree && detailOverlay === state.narrow?.detail) return;
  const previous = state.narrow;
  state.narrow = { tree: treeOverlay, detail: detailOverlay };
  dom.app.dataset.layout = `${treeOverlay ? "tree-overlay" : "tree-docked"} ${detailOverlay ? "detail-overlay" : "detail-docked"}`;
  // 只在跨过阈值时改默认状态，不覆盖用户在当前宽度下的手动开合。
  if (!previous || previous.tree !== treeOverlay) setPane("branches", !treeOverlay);
  if (!previous || previous.detail !== detailOverlay) setPane("detail", !detailOverlay);
}).observe(dom.app);

dom.toggleBranches.addEventListener("click", () => {
  setPane("branches", dom.app.dataset.branches !== "on");
});

dom.toggleDetail.addEventListener("click", () => {
  setPane("detail", dom.app.dataset.detail !== "on");
});

// 隐藏/显示合并提交：由服务端做父链折叠，页面只负责把开关传下去。
dom.toggleMerges.addEventListener("click", () => {
  state.noMerges = !state.noMerges;
  renderToolbar();
  void loadFirstPage();
});

// 日志列的实际宽度决定要不要把引用标签内联、要不要收起整列（与 CSS 的容器查询同阈值）。
new ResizeObserver(([entry]) => {
  const width = Math.round(entry.contentRect.width);
  if (Math.abs(state.logWidth - width) < 8) return;
  state.logWidth = width;
  windowSignature = "";
  renderWindow(filteredCommits(), myEmail());
}).observe(dom.logScroll);

dom.refresh.addEventListener("click", () => {
  state.details.clear();
  windowSignature = "";
  void loadFirstPage();
});

dom.branchFilter.addEventListener("click", () => setFilter(""));
dom.branchFilter.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    setFilter("");
  }
});

dom.fullscreen.addEventListener("click", async () => {
  const mode = state.displayMode === "fullscreen" ? "inline" : "fullscreen";
  try {
    const result = await app.requestDisplayMode({ mode });
    state.displayMode = result.mode;
    dom.fullscreen.title = state.displayMode === "fullscreen" ? state.t("exitFullscreen") : state.t("fullscreen");
    dom.fullscreen.replaceChildren(icon(state.displayMode === "fullscreen" ? "restore" : "maximize"));
  } catch (error) {
    toast(String(error.message ?? error));
  }
});

// ---------------------------------------------------------------- 首屏

function renderAll() {
  renderToolbar();
  renderTree();
  renderLog();
  renderStatus();
  renderDetail();
}

loadColumns();
labelEverything();
renderHead();
await loadFirstPage();

// 打开面板时如果页面没拿到数据（例如宿主先开了面板），10 秒后再试一次。
setTimeout(() => {
  if (!state.repo && !state.error && !state.loading) void loadFirstPage();
}, 10_000);
