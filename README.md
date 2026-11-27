# ZCode 插件集合

我和老大在用的 ZCode 插件开发仓库。每个插件一个子目录，自带清单、构建脚本与文档；仓库根提供本地测试市场清单，添加一次就能安装/更新这里的全部插件。

## 插件

| 插件 | 说明 | 版本 |
| --- | --- | --- |
| [git-graph](git-graph/) | 侧栏 Git 图谱：带泳道的提交图，显示分支、标签、合并与变基结构；左侧分支树，右侧选中提交的变更文件。只读。 | 0.1.1 |

## 目录约定

新增插件时照这个结构放，宿主按 `.zcode-plugin/plugin.json` 识别：

```
zcode-plugins/
  marketplace.json            本地测试市场清单（每加一个插件就在 plugins 里补一条）
  README.md                   本文件
  LICENSE                     Apache-2.0
  git-graph/                  一个插件
    .zcode-plugin/plugin.json 清单：mcpServers + ui.surfaces
    src/                      服务端源码（MCP server）
    ui/                       面板页面源码
    dist/                     构建产物（已提交，安装即可运行，不需要 node_modules）
    test/ scripts/            测试、构建、冒烟、可视化预览
    README.md LICENSE NOTICE  插件自己的文档与许可声明
```

几条约定：

- **版本**：改代码就升 `patch`，并同步更新 `marketplace.json` 里同一条目的 `version`；否则已安装的副本不会提示更新。
- **dist 入库**：`dist/server.mjs` 是自包含 bundle，提交它意味着"克隆即装、装完即跑"，不需要在用户机器上装依赖。
- **依赖不进库**：`node_modules` 被忽略，重新构建前 `npm install`。
- **第三方代码**：移植或改编了别人的实现，在插件的 `NOTICE` 里写清来源与许可，并在 `README` 的参考一节标注。

## 本地安装

1. 打开 **插件市场 → 添加插件市场**，粘贴本仓库根目录：
   `M:\Maxon-Project\zcode-plugins`
2. 在 **个人 → maxon-zcode-plugins** 里选择插件安装。
3. 装完**新开任务**（插件的工具与面板在会话启动时注册，老会话不热更新）。

> 如果之前用别的本地市场装过同名插件，两个市场里的 `git-graph` 会各显示一次。建议保留本仓库市场这一份，另一个卸载掉。

## 开发某个插件

```bash
cd git-graph
npm install          # 只有重建/跑完整冒烟时需要
npm run build        # 产出 dist/server.mjs 与 dist/panel.html
npm test             # 单元 + 真实临时仓库的集成测试（无需依赖）
npm run smoke        # 走完整 MCP stdio 协议（需依赖）
npm run smoke:bundle # 不引入依赖，验证 dist 自包含可用
```

可视化预览不需要 ZCode：`cd git-graph && npm run preview`，然后打开 http://127.0.0.1:8177/host.html —— 预览宿主会按 MCP Apps 协议扮演宿主，把面板真实渲染出来；改完代码 `npm run build` 后刷新即可。

改完代码后的更新节奏：`npm run build` → 插件市场里刷新本市场 → 插件详情点「更新」→ 新开任务验证。

## 许可

Apache-2.0，见 [LICENSE](LICENSE)。各插件对第三方代码的归属声明见各自的 `NOTICE`。
