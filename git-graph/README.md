# Git 图谱（git-graph）

ZCode 侧栏里的 Git 图谱面板：带泳道的提交图，显示分支、标签、合并与变基结构；左侧分支树，右侧是选中提交的变更文件与完整说明。**只读**，不会改写仓库。

![宽屏](scripts/preview/screenshot.png)

## 功能

- **提交图**：泳道布局按拓扑序计算，第一个父提交延续本泳道、其余父提交另开或并入泳道，跨泳道的线画成穿过行边界的斜线；分支颜色稳定（同一分支同色）。整列画在一张 SVG 上，125%/150% 这类分数缩放下竖线不会有半像素接缝；非当前分支的线用降饱和（而不是半透明）区分，交叉处不会叠加发黑。布局移植自 OpenIDEA 的 `src/features/vcs/graph.ts`，其 `graphLayout` 改编自 IntelliJ 的 `GraphLayoutBuilder`（均 Apache-2.0，见文末）。
- **分支树**：本地分支、各远程、标签三组；分支名按 `/` 折叠成文件夹；显示当前分支标记与相对上游的领先/落后（`↑n ↓m`）；点分支只看它的提交，再点一次恢复全部分支。
- **提交列表**：头部徽标（HEAD / 本地分支 / 远程分支 / 标签）、作者、日期；当前分支历史正常显示、其它分支略暗；作者列按 `user.email` 标出自己的提交；合并提交加粗。
- **搜索**：提交信息、哈希、作者、引用标签；支持区分大小写与正则；正则写错时状态栏提示而不是崩掉。
- **详情**：完整说明、作者/提交者与时间、父提交（可点击跳转）、按目录折叠的变更文件树与状态字母；合并提交与第一父提交比较。
- **文件差异**：点击变更文件弹出全面板的 unified diff——双列行号、增删行着色、hunk 分隔；重命名显示 old→new；二进制文件与超大差异（>2000 行）有明确提示；Esc 或右上角 × 关闭。
- **分页**：每页 500 条，滚动自动续读；两页之间引用有变化（新提交、切分支）会自动从头重读，避免图谱错位。
- **只看真实提交**：工具栏的「隐藏合并提交」开关（图标按钮）把 merge 从列表里去掉，子提交的父链自动折叠到 merge 的父提交、引用标签一并转移——泳道不会断线，HEAD 标记也不会消失。
- **交互**：`↑/↓/PageUp/PageDown/Home/End` 移动选中并联动详情；工具栏可收起分支树/详情；`Aa`、`.*` 切换匹配方式；**排序方式用图标切换**（拓扑序＝主干分叉，日期序＝时钟，悬停有提示）；刷新；宿主支持时提供全屏。
- **列宽拖动**：表头每列右边缘有一条细线，拖动即可调整该列宽度（泳道列按每条泳道的宽度缩放）；双击恢复默认；列宽保存在浏览器本地，重开面板仍生效。
- **自适应**：面板宽度 < 900px 时分支树改为覆盖层，< 640px 时详情也改为覆盖层（点选提交才展开），工具栏自动精简——侧栏窄宽度下是主要使用场景。

## 安装

这是本地开发市场的插件，通过 ZCode 的“插件市场”安装：

1. 打开 **插件市场 → 添加 → 添加插件市场**，粘贴市场根目录：
   `C:\Users\15927\.zcode\workspace\draft-633ee6d3-7464-47b7-92a8-3560370a4def\plugins`
2. 在 **个人 → dev-draft-633ee6d3-7464-47b7-92a8-3560370a4def-709b0709** 里找到 **Git 图谱**，点安装。
3. 新建任务后：
   - 侧栏的插件启动器里可以直接打开“Git 图谱”；
   - 或者让模型执行工具 `open_git_graph` 打开。
4. 面板以当前工作区为仓库根目录；工作区不在 Git 仓库里时会给出提示。想改看子目录里的仓库，可调用 `open_git_graph` 并传 `path`。

## 模型可用的工具

| 工具 | 用途 |
| --- | --- |
| `open_git_graph` | 在侧栏打开图谱面板（模型与页面都可调用） |
| `git_overview` | 只读概览：当前分支与领先/落后、各分支状态、标签数、最近提交 |
| `load_graph` | 面板专用：分页读取提交、引用装饰、分支列表 |
| `load_commit` | 面板专用：读取单条提交的说明与变更文件 |

`load_graph` / `load_commit` 声明为 `visibility: ["app"]`，对模型隐藏，避免污染工具列表。

## 开发

```bash
npm install          # 只在需要重新构建/跑完整冒烟时安装；dist 里的服务端是自包含的
npm run build        # 产出 dist/server.mjs 与 dist/panel.html
npm test             # 泳道算法、分支树、真实临时仓库的取数测试（无需依赖）
npm run smoke        # 用 stdio 起真实 MCP 服务，走 initialize → tools → resources（需依赖）
npm run smoke:bundle # 不引入任何依赖，直接验证 dist/server.mjs 自包含可用
npm run preview      # 可视化预览：http://127.0.0.1:8177/host.html（可用 PORT 换端口）
```

插件目录里**不带 `node_modules`**：`dist/server.mjs` 已经把 SDK 打包进去，安装后的插件只需 `node dist/server.mjs`。

可视化预览（不需要 ZCode）：`npm run preview` 会自动把 `dist/panel.html` 的最新构建拷进预览目录，并在缺少 `data.json` 时用真实 git 造一份数据（分支/合并/标签齐全）。预览宿主 `scripts/preview/host.html` 按 MCP Apps 协议扮演宿主，所以看到的就是 ZCode 里那个面板的真实渲染；改完代码 `npm run build` 后刷新浏览器即可。

目录结构：

```
.zcode-plugin/plugin.json   清单：mcpServers + ui.surfaces（会话面板，id=graph）
src/server.mjs              MCP 入口：四个工具 + ui://git-graph/panel.html 资源
src/git/                    取数层：exec（调 git）/ repo / refs / log / detail
ui/                         面板页面：app.js（主逻辑）/ graph.js（泳道）/ branches.js / style.css
dist/                       构建产物，安装后实际运行的文件
test/ scripts/              测试、构建、冒烟、预览
```

## 已知限制

- **形态是会话侧栏面板**（`availability: "session"`）：ZCode 当前版本的插件只支持会话面板，没有 IDE 那种脱离会话常驻的全局工具窗口；面板在侧栏以标签页打开，随会话存在。
- **无写操作**：不做提交/检出/合并/推送，纯查看。需要改动仓库请用 git 命令或别的工具。
- **搜索只在前端已加载的提交里进行**：状态栏会显示“已显示 X / Y”，继续滚动加载更多后搜索范围随之扩大。
- 单个仓库最多读入 5 万条提交；超出时状态栏提示只显示前 5 万条。
- 需要本机有 `git`；PATH 里找不到时会尝试 `C:/Program Files/Git/cmd/git.exe` 等常见位置。
- 面板 HTML 约 640 KiB（SDK 与页面代码内联，宿主对单个 HTML 资源上限 4 MiB）。

## 参考与许可

- 泳道布局与部分图形细节移植自 [OpenIDEA](https://github.com/l0ng-ai/openidea)（Apache-2.0）的 `src/features/vcs/graph.ts`、`log/GraphCell.tsx` 与 `lib.rs` 的日志字段设计；其中 `graphLayout` 改编自 IntelliJ 的 `GraphLayoutBuilder`（JetBrains，Apache-2.0）。
- 本插件以 Apache-2.0 发布。
