# Chrome Existing Profile Bridge

这是一个 **Windows + Google Chrome only** 的本地自动化原型。它的目标不是启动一个干净的新浏览器，而是在用户已经日常使用的 Chrome profile 里，给 AI / agent 提供可检查、可操作、可回放的本地自动化接口。

它适合展示一种能力：把 Chrome 扩展、Native Messaging、本地 native host、MCP server、Chrome Debugger Protocol、Windows 窗口句柄和截图能力组合成一个可工作的浏览器自动化底座。

## 这个项目解决什么问题

很多真实网页任务不能靠新 profile 解决，因为真正有价值的状态已经在日常 Chrome 里：

- 已登录账号
- cookies 和 local storage
- 已打开的标签页
- 密码管理器、广告拦截器、企业扩展等扩展状态
- 需要人工保持的浏览器窗口和页面上下文

`plugins/chrome-existing-profile` 这条路径就是为这种场景准备的。它通过安装在真实 Chrome profile 里的扩展和本地 native host，让 MCP 工具可以列出标签页、执行 DOM 检查、等待 selector、读取 HTML、截图、保存页面快照，并在必要时退回到 Windows 窗口级操作。

## 仓库结构

- `plugins/chrome-existing-profile/`：核心插件。复用当前 Chrome profile，不创建新的 `--user-data-dir`。
- `chrome-tool.ps1`：Windows 窗口级 Chrome 自动化 CLI，可启动隔离 profile、列窗口、截图、点击、输入、滚动和执行基础 CDP 操作。
- `mcp/`：隔离 profile 路径的 MCP wrapper。
- `native/`：Windows Graphics Capture 相关原生截图代码。
- `fixtures/`：本地测试页面。
- `docs/install-and-usage.md`：安装和使用手册。
- `docs/mcp-client-config.md`：MCP client 配置示例。
- `docs/tool-reference.md`：工具分组和能力参考。
- `docs/use-cases.md`：适用场景。
- `docs/positioning-vs-codex-chrome.md`：和 Codex Chrome 的定位差异。
- `SECURITY.md`：安全边界和远程桥接风险。

## 平台边界

当前版本只面向：

- Windows
- Google Chrome
- 本机当前用户的 Chrome profile
- 本地 MCP / Codex 类 agent 工具链

当前不支持或未验证：

- macOS / Linux 桌面
- Edge / Firefox / Safari
- Chrome Web Store 分发
- signed native binary
- 普通用户一键 installer

## 主要能力

- 复用已经打开的日常 Chrome profile。
- 列出和解析真实 profile 中的标签页。
- 默认把自动化标签放进同一个 managed debug window，避免混入用户正在手动浏览的窗口。
- 通过 Chrome Debugger Protocol 做页面级 `eval`、selector wait、虚拟点击、滚动、输入和截图。
- 保存完整 HTML 到临时目录，避免把大页面直接塞进 MCP 返回值。
- 生成包含 `page.html`、`tab.json`、`snapshot.json` 和窗口截图的快照目录。
- 通过 Windows `HWND` 做窗口发现、截图、激活和坐标级 fallback。
- 可选远程 MCP bridge，用于可信局域网或 SSH tunnel 场景。

## 快速开始

安装步骤见 [docs/install-and-usage.md](docs/install-and-usage.md)。

源码包含 Chrome 扩展、native host、安装脚本、MCP server、本机窗口级 fallback CLI 和远程桥接脚本。也就是说，它是完整的原型源码；但它不是打包好的产品，没有预编译 release binary、Chrome Web Store package 或一键 installer。

这个项目更适合由具备本机文件和命令执行权限的 AI agent 阅读文档并辅助部署；人工使用者主要负责审阅安全边界、确认授权和理解它会接触真实 Chrome profile。

MCP client 配置示例见 [docs/mcp-client-config.md](docs/mcp-client-config.md)。

工具分组和能力清单见 [docs/tool-reference.md](docs/tool-reference.md)。

## 常见使用场景

更完整的说明见 [docs/use-cases.md](docs/use-cases.md)。

几个典型例子：

- 检查一个已经登录的网页，不重新登录。
- 读取当前打开标签页的 DOM 状态。
- 把大页面 HTML 保存到临时文件，再交给后续分析流程。
- 生成页面快照，用于复现 UI 问题或 agent 调试。
- 对普通网页使用 debugger 级虚拟鼠标和键盘，不移动真实系统鼠标。
- 当 DOM/debugger 路径被浏览器或扩展页面限制时，退回 Windows 窗口级截图和坐标操作。

## 和 Codex Chrome 的关系

更完整的定位见 [docs/positioning-vs-codex-chrome.md](docs/positioning-vs-codex-chrome.md)。

简短说：

- Codex Chrome 是产品化的浏览器控制面。
- 这个项目是更底层、可检查、可拆解的本地自动化桥。

它们不是直接竞争关系。这个项目更像一个作品集和研究原型：展示如何从本地浏览器、native host、MCP 和 Windows 桌面能力拼出一个 agent 可用的浏览器自动化底座。

## 安全边界

请先读 [SECURITY.md](SECURITY.md)。

这个项目可以接触真实 Chrome profile 中的页面、登录态、HTML、截图和输入操作。它应该被当作高信任本地工具。

远程桥接不是公网服务。推荐只在以下场景使用：

- 本机 `127.0.0.1`
- SSH tunnel
- 可信、私有、受控的局域网

不要把它裸露到公网或不可信共享网络。

## 当前状态

这是一个可运行的原型，不是面向普通用户的一键安装产品。它更适合作为：

- 个人能力展示
- 本地自动化研究样例
- MCP / Chrome extension / Native Messaging 的组合参考
- agent 浏览器工具链实验底座

这个仓库更像一个公开快照，而不是承诺长期稳定维护的产品线。后续是否更新、什么时候更新，主要取决于作者自己的使用需求和兴趣。

公开版本已经移除了本地路径、个人机器名、历史现场记录和本地运行配置。真正使用时，请自己创建本地配置文件并使用长随机 token。

## License

这个公开快照没有附带单独的开源 license 文件。你可以随便下载、阅读、修改和改造成自己的版本。
