import { git } from "./exec.mjs";

const FIELD = "\u0001";
const NUL = "\u0000";
// 同 log.mjs：NUL 由 git 用 %x00 输出，不能直接出现在参数里（Windows 会拒绝）。
const FORMAT = ["%H", "%P", "%an", "%ae", "%aI", "%cn", "%ce", "%cI", "%s"].join(FIELD) + FIELD + "%b%x00";
const HASH = /^[0-9a-f]{4,64}$/;

function notFound(id) {
  return Object.assign(new Error(`No such commit: ${id}`), { code: "NOT_FOUND" });
}

/** 解析 `--name-status -z` 的输出：`状态\\0路径\\0`，重命名/复制时路径是两个。 */
export function parseNameStatus(out) {
  const tokens = out.split(NUL);
  const files = [];
  for (let i = 0; i < tokens.length && tokens[i]; ) {
    const status = tokens[i++];
    const kind = status[0];
    if (kind === "R" || kind === "C") {
      const oldPath = tokens[i++];
      const path = tokens[i++];
      files.push({ status, kind, path, oldPath });
    } else {
      const path = tokens[i++];
      files.push({ status, kind, path, oldPath: null });
    }
  }
  return files;
}

/**
 * 单条提交的详情：作者、提交者、完整说明，以及相对第一父提交的文件变更。
 *
 * 合并提交没有单一的父提交，这里与第一父比较（IDEA 的默认口径），
 * 这样合并带进主线的改动一目了然。根提交与空树比较。
 */
export async function commitDetail(cwd, id) {
  if (typeof id !== "string" || !HASH.test(id)) {
    throw Object.assign(new Error(`Invalid commit id: ${id}`), { code: "INVALID_ARGUMENT" });
  }
  const full = await git(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${id}^{commit}`]).then(
    (value) => value.trim(),
    () => "",
  );
  if (!full) throw notFound(id);

  const out = await git(cwd, [
    "show",
    "--encoding=UTF-8",
    "--no-patch",
    `--format=${FORMAT}`,
    "--end-of-options",
    full,
  ]);
  const [record = ""] = out.split(NUL);
  const parts = record.split(FIELD);
  const [, parents, author, email, authorDate, committer, committerEmail, commitDate, summary] =
    parts.slice(0, 9);
  // 说明正文里理论上可能有 \\u0001，拼回去。
  const body = parts.slice(9).join(FIELD);

  const diff = ["diff-tree", "--no-commit-id", "--name-status", "-r", "-M", "-z"];
  if (parents.length === 0) diff.push("--root", "--end-of-options", full);
  else if (parents.includes(" ")) diff.push("--end-of-options", ...parents.split(" ").slice(0, 1), full);
  else diff.push("--end-of-options", full);
  const files = parseNameStatus(await git(cwd, diff));

  return {
    id: full,
    parents: parents ? parents.split(" ") : [],
    author,
    email,
    authorDate,
    committer,
    committerEmail,
    commitDate,
    summary,
    body: body.replace(/\s+$/, ""),
    message: body ? `${summary}\n\n${body.replace(/\s+$/, "")}` : summary,
    files,
  };
}
