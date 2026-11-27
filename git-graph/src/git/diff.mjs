import { git } from "./exec.mjs";

const MAX_DIFF_LINES = 2000;
const HASH = /^[0-9a-f]{4,64}$/;

/** 路径不能被当成 git 选项：不以 "-" 开头、不含控制字符、长度有限。 */
function assertPath(path) {
  const valid =
    typeof path === "string" && path.length > 0 && path.length <= 4096 && !path.startsWith("-") && !/[\u0000-\u001f]/.test(path);
  if (!valid) {
    throw Object.assign(new Error(`Invalid path: ${path}`), { code: "INVALID_ARGUMENT" });
  }
  return path;
}

/**
 * 单个文件在某次提交里的 unified diff。
 *
 * 与详情面板同一口径：合并提交与它的第一父提交比较（文件列表就是这么算的），
 * 根提交与空树比较；`-M` 让重命名以 old→new 形式出现而不是删除+新增。
 *
 * @returns `patch`：unified 文本（超长时截断）；`truncated`：是否截断；
 *          `isBinary`：二进制文件（git 不给文本差异）；`parent`：比较基准（根提交为 null）。
 */
export async function fileDiff(cwd, id, path) {
  if (typeof id !== "string" || !HASH.test(id)) {
    throw Object.assign(new Error(`Invalid commit id: ${id}`), { code: "INVALID_ARGUMENT" });
  }
  assertPath(path);
  const full = await git(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${id}^{commit}`]).then(
    (value) => value.trim(),
    () => "",
  );
  if (!full) {
    throw Object.assign(new Error(`No such commit: ${id}`), { code: "NOT_FOUND" });
  }
  const parentsOut = await git(cwd, ["show", "-s", "--format=%P", "--end-of-options", full]);
  const firstParent = parentsOut.trim() ? parentsOut.trim().split(" ")[0] : "";
  // 重命名检测需要同时看到旧路径的删除与新路径的新增：先用 name-status 找到配对，
  // 再把两个路径都放进 pathspec，否则只查新路径会让 -M 失效、重命名被当成新增文件。
  let paths = [path];
  if (firstParent) {
    const nameStatus = await git(cwd, [
      "diff-tree",
      "-M",
      "--name-status",
      "-r",
      "--no-color",
      firstParent,
      full,
    ]);
    for (const line of nameStatus.split("\n")) {
      const parts = line.split("\t");
      if (parts.length === 3 && (parts[1] === path || parts[2] === path)) {
        paths = [parts[1], parts[2]];
        break;
      }
    }
  }
  const args = firstParent
    ? ["diff", "--no-color", "-M", firstParent, full, "--", ...paths]
    : ["diff-tree", "--root", "-p", "--no-color", "-M", full, "--", path];
  const out = await git(cwd, args);
  const isBinary = /(^|\n)(Binary files .* differ|GIT binary patch)(\n|$)/.test(out);
  const lines = out.split("\n");
  // git 的输出末尾总带一个换行，截断判断时不算在内。
  const truncated = lines.length - 1 > MAX_DIFF_LINES;
  const patch = truncated ? lines.slice(0, MAX_DIFF_LINES).join("\n") : out.replace(/\n$/, "");
  return { path, parent: firstParent || null, patch, truncated, isBinary };
}
