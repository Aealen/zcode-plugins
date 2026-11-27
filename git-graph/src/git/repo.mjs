import { basename } from "node:path";
import { git } from "./exec.mjs";

const text = (value) => value.trim();

/**
 * 仓库基本信息：工作区根目录、HEAD 的位置、是否浅克隆、当前用户的邮箱。
 * 当前目录不属于任何仓库时抛出 `code: "NOT_A_REPOSITORY"`。
 */
export async function repoInfo(cwd) {
  let root;
  try {
    root = text(await git(cwd, ["rev-parse", "--show-toplevel"]));
  } catch (error) {
    throw Object.assign(new Error(`Not a Git repository: ${cwd}`), {
      code: "NOT_A_REPOSITORY",
      cause: error,
    });
  }
  const [branch, headId, shallow, userEmail] = await Promise.all([
    git(cwd, ["symbolic-ref", "-q", "HEAD"]).then(text, () => ""),
    git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).then(text, () => ""),
    git(cwd, ["rev-parse", "--is-shallow-repository"]).then(text, () => "false"),
    git(cwd, ["config", "user.email"]).then(text, () => ""),
  ]);
  return {
    root,
    name: basename(root) || root,
    // 空字符串表示游离 HEAD；空 id 表示还没有任何提交。
    branch: branch.startsWith("refs/heads/") ? branch.slice("refs/heads/".length) : "",
    detached: branch === "",
    headId,
    isShallow: shallow === "true",
    userEmail,
  };
}
