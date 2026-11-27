import { git } from "./exec.mjs";

const FIELD = "\u0001";
const NUL = "\u0000";
// 记录之间用 NUL 分隔。注意不能把 NUL 直接写进参数：Windows 上 Node 拒绝含 NUL 的参数，
// 所以格式串里用 %x00 让 git 自己输出 NUL。
const FORMAT = ["%H", "%P", "%an", "%ae", "%at", "%s"].join(FIELD) + "%x00";

/** 不限定范围时的起点：全部分支、远程跟踪分支、标签，再加上 HEAD。stash 不在其中。 */
const ALL_REFS = ["--branches", "--remotes", "--tags"];

const ORDERS = { topo: "--topo-order", date: "--date-order" };

/**
 * 引用只允许是 rev 表达式：不能以 `-` 开头（防止被当成选项），不能带空白或控制字符。
 * 实际传给 git 时还会放在 `--end-of-options` 之后，双保险。
 */
export function assertRef(ref) {
  const valid =
    typeof ref === "string" &&
    ref.length > 0 &&
    ref.length <= 256 &&
    !ref.startsWith("-") &&
    !/[\s\u0000-\u001f\u007f]/.test(ref);
  if (!valid) {
    throw Object.assign(new Error(`Invalid revision: ${JSON.stringify(ref)}`), {
      code: "INVALID_ARGUMENT",
    });
  }
  return ref;
}

/**
 * 按拓扑序（子在前、父在后）或日期序读取提交，附带父提交。
 *
 * `refs` 为空时读取整个仓库；否则只读这些起点可达的提交。
 * 提交之间用 NUL、字段之间用 \\u0001 分隔，作者名与标题里的换行、竖线都不会破坏解析。
 */
export async function readLog(cwd, { order = "topo", refs = [], limit = Number.MAX_SAFE_INTEGER } = {}) {
  const orderFlag = ORDERS[order] ?? ORDERS.topo;
  const revs =
    refs.length > 0
      ? ["--end-of-options", ...refs.map(assertRef)]
      : [...ALL_REFS, "--end-of-options", "HEAD"];
  let out;
  try {
    // 选项必须排在 `--end-of-options` 与修订参数之前，否则 git 把它当成路径。
    // git 的 --max-count 只接受普通的机器整数，上限不明说时干脆不传。
    const cap = Number.isSafeInteger(limit) && limit > 0 && limit < 1_000_000_000 ? [`--max-count=${limit}`] : [];
    out = await git(cwd, [
      "-c",
      "core.quotepath=false",
      "log",
      "--encoding=UTF-8",
      orderFlag,
      ...cap,
      `--format=${FORMAT}`,
      ...revs,
    ]);
  } catch (error) {
    // 还没有任何提交的仓库：HEAD 与所有引用都不存在，日志自然为空。
    if (/ambiguous argument 'HEAD'|does not have any commits yet|bad revision 'HEAD'/i.test(error.message)) {
      return [];
    }
    if (/unknown revision|bad revision|ambiguous argument/i.test(error.message)) {
      throw Object.assign(new Error(`Unknown revision in ${refs.join(", ")}`), {
        code: "UNKNOWN_REVISION",
        cause: error,
      });
    }
    throw error;
  }
  const commits = [];
  for (const record of out.split(NUL)) {
    // format 以 NUL 结尾时 git 不再追加换行，个别版本仍会留一个，这里一并去掉。
    const clean = record.replace(/^[\r\n]+/, "");
    if (!clean) continue;
    const [id, parents, author, email, time, summary] = clean.split(FIELD);
    commits.push({
      id,
      parents: parents ? parents.split(" ") : [],
      author,
      email,
      timeMs: Number(time) * 1000,
      summary,
    });
  }
  return commits;
}

/**
 * 隐藏合并提交（日志的 "No merges" 选项）。
 *
 * 不能只把合并提交从列表里删掉：它的子提交仍指向它，泳道会画出指向不存在提交的边。
 * 这里做与 `git log --no-merges` 相同的父链折叠——子提交的父指针顺着被隐藏的合并提交
 * 继续上溯，直到落到一个仍然显示的提交；然后由 {@link remapDecorations} 把挂在被隐藏
 * 提交上的引用标签（HEAD、分支、标签）转移到折叠后的提交上，避免 HEAD 标记凭空消失。
 *
 * @returns `commits`：隐藏合并提交、父指针已折叠的列表（保持原顺序）；
 *          `resolve(id)`：把任意提交 id 映射到它折叠后实际显示的提交。
 */
export function hideMerges(commits) {
  const merges = new Map();
  for (const commit of commits) if (commit.parents.length > 1) merges.set(commit.id, commit);
  const resolve = (id) => {
    let current = id;
    // seen 防御环（正常情况下父指针是 DAG）。
    const seen = new Set();
    while (merges.has(current) && !seen.has(current)) {
      seen.add(current);
      current = merges.get(current).parents[0];
      if (current === undefined) return id;
    }
    return current;
  };
  const visible = [];
  for (const commit of commits) {
    if (merges.has(commit.id)) continue;
    const parents = [];
    for (const parent of commit.parents) {
      const target = resolve(parent);
      if (target && !parents.includes(target)) parents.push(target);
    }
    visible.push({ ...commit, parents });
  }
  return { commits: visible, resolve };
}

/** 把引用装饰从被隐藏的提交转移到它折叠后实际显示的提交上。 */
export function remapDecorations(decorations, resolve) {
  const out = Object.create(null);
  for (const [id, labels] of Object.entries(decorations)) {
    const target = resolve(id);
    const list = (out[target] ??= []);
    for (const label of labels) if (!list.includes(label)) list.push(label);
  }
  return out;
}
