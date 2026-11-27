import { build } from "esbuild";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = `${root}dist`;

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

// 服务端：单文件 bundle，装好的插件不依赖 node_modules。
await build({
  entryPoints: [`${root}src/server.mjs`],
  outfile: `${dist}/server.mjs`,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  legalComments: "none",
  logLevel: "warning",
});

// 页面：内联进单个 HTML，SDK 与页面代码一起打包。
const script = await build({
  entryPoints: [`${root}ui/app.js`],
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: ["chrome120", "safari16", "firefox120"],
  minify: true,
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
});
const js = script.outputFiles[0].text.replaceAll("</script", "<\\/script");
const css = await readFile(`${root}ui/style.css`, "utf8");
const template = await readFile(`${root}ui/index.html`, "utf8");
const html = template.replace("/*__CSS__*/", () => css).replace("/*__JS__*/", () => js);
await writeFile(`${dist}/panel.html`, html);

const sizes = [
  ["dist/server.mjs", (await readFile(`${dist}/server.mjs`)).length],
  ["dist/panel.html", html.length],
];
for (const [name, bytes] of sizes) console.log(`${name}: ${(bytes / 1024).toFixed(1)} KiB`);
