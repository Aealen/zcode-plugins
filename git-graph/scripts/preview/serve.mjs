/**
 * 本地可视化预览：起一个静态服务，把 host.html（假宿主）与最新的面板构建提供给浏览器。
 *
 * 用法：npm run preview         （默认 http://127.0.0.1:8177/host.html）
 *       PORT=9000 npm run preview
 *
 * 启动时会自动补齐两份生成物：dist/panel.html 的最新拷贝、以及真实 git 数据的 data.json，
 * 所以改完代码只要 `npm run build` 再刷新浏览器即可，不用手动跑别的脚本。
 */
import { spawn } from "node:child_process";
import { copyFile, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 8177);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

async function exists(path) {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}

// 面板构建：总是用 dist 里的最新产物覆盖预览副本。
try {
  await copyFile(join(root, "..", "..", "dist", "panel.html"), join(root, "panel.html"));
} catch {
  console.error("找不到 dist/panel.html，请先在插件目录执行 `npm install && npm run build`。");
  process.exit(1);
}

// 预览数据：缺失时现造一份（造数据要运行 git，需要几秒）。
if (!(await exists(join(root, "data.json")))) {
  console.log("生成预览数据…");
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(root, "make-data.mjs")], { stdio: "inherit" });
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`make-data 退出码 ${code}`))));
    child.on("error", reject);
  });
}

const server = createServer(async (request, response) => {
  const requested = decodeURIComponent((request.url ?? "/").split("?")[0]).replace(/^\/+/, "") || "host.html";
  const file = normalize(join(root, requested));
  if (!file.startsWith(root + sep) && file !== root) {
    response.writeHead(403).end("forbidden");
    return;
  }
  try {
    const body = await readFile(file);
    response.writeHead(200, {
      "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(body);
  } catch {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end(`not found: ${requested}`);
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`预览已启动：http://127.0.0.1:${port}/host.html`);
  console.log("改完代码后：npm run build，然后刷新页面。Ctrl+C 结束。");
});
