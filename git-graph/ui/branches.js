/**
 * 左侧分支树：把扁平的分支列表按 `/` 折叠成文件夹。
 * 做法与 OpenIDEA 的 buildBranchTree 一致：同一段前缀的分支归入一个文件夹，
 * 同一层里叶子分支排在前、文件夹排在后，各自按名称排序。
 */

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byLabel = (a, b) => collator.compare(a.label, b.label);

function level(items, keyPrefix) {
  const folders = new Map();
  const leaves = [];
  for (const item of items) {
    const i = item.rest.indexOf("/");
    if (i > 0 && i < item.rest.length - 1) {
      const segment = item.rest.slice(0, i);
      folders.set(segment, [...(folders.get(segment) ?? []), { branch: item.branch, rest: item.rest.slice(i + 1) }]);
    } else {
      leaves.push({ kind: "branch", key: `b:${item.branch.name}`, label: item.rest, branch: item.branch });
    }
  }
  const folderNodes = [...folders]
    .map(([segment, list]) => ({
      kind: "folder",
      key: `${keyPrefix}${segment}`,
      label: segment,
      children: level(list, `${keyPrefix}${segment}/`),
    }))
    .sort(byLabel);
  return [...leaves.sort(byLabel), ...folderNodes];
}

/** 标签按版本号从新到旧：v2 高于 v10，v1.2.1 高于 v1.2。 */
export function sortTags(tags) {
  return [...tags].sort((a, b) => collator.compare(b.name, a.name));
}

/**
 * 树的顶层依次是 Local、Remote（每个远程一个文件夹）、Tags。
 * 分支名去掉远程前缀后显示，与 IDEA 一致。
 */
export function buildBranchTree(branches, tags = []) {
  const local = branches.filter((branch) => !branch.remote);
  const remotes = new Map();
  for (const branch of branches) {
    if (!branch.remote) continue;
    const rest = branch.name.slice(branch.remote.length + 1);
    remotes.set(branch.remote, [...(remotes.get(branch.remote) ?? []), { branch, rest }]);
  }
  const nodes = [
    {
      kind: "group",
      key: "g:local",
      label: "Local",
      children: level(local.map((branch) => ({ branch, rest: branch.name })), ""),
    },
    {
      kind: "group",
      key: "g:remote",
      label: "Remote",
      children: [...remotes]
        .sort(([a], [b]) => collator.compare(a, b))
        .map(([remote, list]) => ({
          kind: "folder",
          key: `r:${remote}`,
          label: remote,
          remote: true,
          children: level(list, `r:${remote}/`),
        })),
    },
  ];
  if (tags.length) {
    nodes.push({
      kind: "group",
      key: "g:tags",
      label: "Tags",
      children: sortTags(tags).map((tag) => ({ kind: "tag", key: `t:${tag.name}`, label: tag.name, tag })),
    });
  }
  return nodes;
}

export function containsCurrent(node) {
  if (node.kind === "branch") return node.branch.current === true;
  return (node.children ?? []).some(containsCurrent);
}

/** 节点里的分支与标签压平成一列，深度优先。 */
export function flattenTree(nodes, out = []) {
  for (const node of nodes) {
    out.push(node);
    if (node.children) flattenTree(node.children, out);
  }
  return out;
}

/**
 * 搜索时只保留名称匹配的分支，并保留它们所在的文件夹路径。
 * 调用方把保留下来的文件夹全部展开。
 */
export function filterTree(nodes, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return nodes;
  const walk = (list) =>
    list.flatMap((node) => {
      if (node.kind === "group") {
        const children = walk(node.children ?? []);
        return children.length ? [{ ...node, children }] : [];
      }
      if (node.children) {
        const children = walk(node.children);
        return children.length ? [{ ...node, children }] : [];
      }
      const fullName = node.kind === "branch" ? node.branch.name : node.kind === "tag" ? node.tag.name : node.label;
      return fullName.toLowerCase().includes(needle) ? [node] : [];
    });
  return walk(nodes);
}

/**
 * 一条提交上的引用标签拆成几类显示：HEAD、本地分支、远程分支、标签。
 * `remoteNames` 是全部远程跟踪分支的名字（如 origin/main），用来区分本地与远程。
 */
export function classifyRefs(refs = [], remoteNames = new Set()) {
  const out = { head: false, local: [], remote: [], tags: [] };
  for (const ref of refs) {
    if (ref === "HEAD") out.head = true;
    else if (ref.startsWith("tag: ")) out.tags.push(ref.slice(5));
    else if (remoteNames.has(ref)) out.remote.push(ref);
    else out.local.push(ref);
  }
  return out;
}
