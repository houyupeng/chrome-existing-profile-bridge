# Chrome Existing Profile Plugin

这个插件是仓库里最重要的入口：它让 MCP 工具工作在你已经日常使用的 Chrome profile 里，而不是启动一个干净的新 `--user-data-dir`。

当前版本只面向 Windows + Google Chrome。扩展、native host 源码、安装脚本和 MCP server 都包含在仓库里，但没有 Chrome Web Store package、signed binary 或一键 installer。

它适合那些必须复用真实浏览器状态的任务：已登录网页、已经打开的标签页、cookies、local storage、密码管理器、广告拦截器、企业扩展，以及用户当前 Chrome 中已有的页面上下文。

## 为什么需要它

普通自动化经常选择启动一个全新的 Chrome profile。这样环境干净、可控，但很多真实网页任务会立刻失去上下文：

- 用户已经登录的网站无法复用登录态。
- 页面依赖已有 cookies 或 local storage。
- 目标页面已经在日常 Chrome 里打开。
- 页面行为依赖浏览器扩展。
- 有些操作需要在真实可见窗口里 fallback。

这个插件通过 Chrome 扩展和 Native Messaging 把真实 profile 接到本地 MCP server 上。页面级操作主要通过 Chrome `debugger` API 完成，不要求 Chrome 用 `--remote-debugging-port` 重新启动。

## 架构

插件由几部分组成：

- `extension/`：安装到日常 Chrome profile 的 unpacked extension。
- `native-host/`：Chrome Native Messaging host。
- `server.cjs`：MCP stdio server。
- `scripts/`：验收、远程桥接和启动脚本。
- `chrome-tool.ps1`：仓库根目录下的 Windows 窗口级 fallback CLI。

数据流大致是：

```text
MCP client
  -> server.cjs
  -> local named pipe
  -> native host
  -> Chrome extension
  -> Chrome debugger / tabs APIs
```

窗口级截图、激活、点击、输入和滚动 fallback 会调用仓库根目录的 `chrome-tool.ps1`。

## 能力概览

页面级能力：

- `list_existing_profile_tabs`
- `resolve_existing_profile_tab`
- `open_existing_profile_tab`
- `eval_existing_profile_tab`
- `wait_existing_profile_selector`
- `read_existing_profile_tab_html`
- `save_existing_profile_tab_html_to_temp`
- `capture_existing_profile_tab_snapshot`
- `capture_existing_profile_tab_screenshot`
- `type_existing_profile_tab`
- `key_existing_profile_tab`
- `mouse_move_existing_profile_tab`
- `mouse_click_existing_profile_tab`
- `mouse_wheel_existing_profile_tab`
- `show_virtual_cursor_existing_profile_tab`
- `hide_virtual_cursor_existing_profile_tab`

窗口级能力：

- `list_existing_profile_windows`
- `activate_existing_profile_window`
- `screenshot_existing_profile_window`
- `click_existing_profile_window`
- `type_existing_profile_window`
- `key_existing_profile_window`
- `scroll_existing_profile_window`

默认推荐优先使用页面级工具。只有当 DOM/debugger 路径受限、需要浏览器 UI、扩展 UI 或真实窗口 fallback 时，再使用窗口级工具。

## Managed debug window

`open_existing_profile_tab` 默认使用 `windowPolicy: "managed"`。

这表示：在当前真实 Chrome profile 内复用或创建一个专用 debug window，用来承载自动化打开的标签页。它不是新 profile，也不是新的登录环境。

这样做的目的：

- 复用当前 profile 的 cookies、账号和扩展。
- 尽量不打扰用户正在手动使用的 Chrome 窗口。
- 让自动化标签集中在一个可识别的窗口里。

只有当用户明确希望使用当前手动窗口时，才使用 `windowPolicy: "current"`；如果用户指定了某个窗口，则传入精确 `windowId`。

## 安装

详细步骤见 [../../docs/install-and-usage.md](../../docs/install-and-usage.md)。

如果扩展和 native host 已连接，`bridge_status` 应该能返回连接状态。

## HTML 和 snapshot

对于大页面，不建议把完整 HTML 直接塞进 MCP 返回值。

推荐流程：

- 小页面：使用 `read_existing_profile_tab_html`，让工具返回统计、preview，并在未超限时内联 HTML。
- 大页面：使用 `save_existing_profile_tab_html_to_temp`，把完整 `page.html` 存到临时目录。
- 需要可回放证据：使用 `capture_existing_profile_tab_snapshot`，保存 HTML、tab metadata、manifest 和窗口截图。

这些临时产物可能包含私有页面内容，不应提交到 Git，也不应上传到公开 issue。

## 远程桥接

远程桥接是高级功能。它允许可信远程 MCP client 连接到拥有真实 Chrome profile 的 Windows 主机。

它不是公网服务。推荐顺序：

1. 本机 `127.0.0.1`
2. SSH tunnel
3. 可信、私有、受控的局域网

Windows 侧 loopback 示例：

```powershell
$env:CHROME_EXISTING_PROFILE_REMOTE_TOKEN = 'replace-with-a-long-random-token'
$env:CHROME_EXISTING_PROFILE_REMOTE_HOST = '127.0.0.1'
$env:CHROME_EXISTING_PROFILE_REMOTE_PORT = '37676'
node .\plugins\chrome-existing-profile\scripts\remote-mcp-host.cjs
```

本地配置可以参考：

```text
plugins/chrome-existing-profile/scripts/remote-mcp-host.example.json
```

真实配置文件应保存为：

```text
plugins/chrome-existing-profile/scripts/remote-mcp-host.local.json
```

这个 `.local.json` 文件已被 `.gitignore` 忽略。

如果必须绑定 `0.0.0.0`，请只在可信私有网络中使用，并设置窄范围 `CHROME_EXISTING_PROFILE_REMOTE_ALLOWLIST`。不要把它暴露到公网或不可信共享网络。

更详细的风险见仓库根目录 [SECURITY.md](../../SECURITY.md)。

## 设计取舍

这个插件刻意不做几件事：

- 不自动安装 Chrome 扩展。
- 不偷偷创建新的 Chrome profile。
- 不在 tab 匹配模糊时强行猜测目标。
- 不把窗口级真实输入作为首选路径。
- 不把远程桥接包装成默认安全的公网服务。

它更偏向可检查、可解释、可调试的本地自动化底座，而不是一键产品。

## 适合谁

这个插件适合：

- 想研究 MCP + Chrome extension + Native Messaging 的开发者。
- 想构建本地 agent 浏览器工具链的人。
- 想展示自己能把浏览器、桌面和 native 能力串起来的作品集项目。
- 需要在真实 Chrome profile 内做高级自动化实验的用户。

如果只是想让 Codex 帮忙操作普通网站，产品化的浏览器控制面通常会更合适。这个项目的价值在于把底层机制摊开。
