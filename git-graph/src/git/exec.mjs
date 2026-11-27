import { execFile } from "node:child_process";
import { accessSync, constants as fsConstants } from "node:fs";

// PATH 里找不到 git 时的回退位置：桌面应用继承的环境变量未必带 Git for Windows。
const FALLBACKS =
  process.platform === "win32"
    ? [
        "C:/Program Files/Git/cmd/git.exe",
        "C:/Program Files/Git/bin/git.exe",
        "C:/Program Files (x86)/Git/cmd/git.exe",
      ]
    : ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"];

const DEFAULTS = { timeout: 60_000, maxBuffer: 512 * 1024 * 1024 };
let useFallback = false;

function fallbackGit() {
  return (
    FALLBACKS.find((candidate) => {
      try {
        accessSync(candidate, fsConstants.X_OK);
        return true;
      } catch {
        return false;
      }
    }) ?? "git"
  );
}

/**
 * 在 `cwd` 下运行 git，成功时返回 stdout（UTF-8）。
 *
 * 不经过 shell：参数原样传给 git，引用名、路径里的特殊字符不需要转义。
 * 失败时抛出的错误带 `exitCode` 与 `stderr`；PATH 里没有 git 时自动改用回退位置。
 */
export async function git(cwd, args, { timeout = DEFAULTS.timeout, maxBuffer = DEFAULTS.maxBuffer } = {}) {
  const run = (command) =>
    new Promise((resolve, reject) => {
      execFile(
        command,
        args,
        { cwd, encoding: "utf8", timeout, maxBuffer, windowsHide: true },
        (error, stdout, stderr) => {
          if (error) {
            if (error.code === "ENOENT" && command === "git" && !useFallback) {
              useFallback = true;
              resolve(run(fallbackGit()));
              return;
            }
            const failure = new Error(String(stderr || error.message).trim());
            failure.exitCode = error.code;
            failure.killed = error.killed === true;
            reject(failure);
            return;
          }
          resolve(stdout);
        },
      );
    });
  return run(useFallback ? fallbackGit() : "git");
}
