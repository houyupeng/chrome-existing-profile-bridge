# 安装和使用手册

这份手册面向愿意自己动手探索的开发者。这个仓库不是一键产品，而是一个 Windows + Chrome 的本地自动化原型。

更推荐的使用方式是：让具备本机文件和命令执行权限的 AI agent 阅读本仓库文档并辅助完成部署；人工使用者负责确认安全边界、检查命令含义，并在涉及真实 Chrome profile 或远程桥接时做授权判断。

请把它理解为一个公开快照和可改造样例，而不是有固定维护周期的稳定产品。

## 前提

当前版本只面向：

- Windows
- Google Chrome
- 当前用户的本机 Chrome profile
- 本地 MCP / Codex 类 agent 工具链

不支持或未验证：

- macOS / Linux 桌面
- Edge / Firefox / Safari
- Chrome Web Store 分发安装
- signed native binary
- 面向普通用户的一键 installer

需要本机可用：

- Chrome
- Node.js
- PowerShell 7，命令名通常是 `pwsh`
- Windows .NET Framework 编译器 `csc.exe`，安装脚本会尝试从系统路径查找

## 代码完整性

仓库包含当前原型需要的源码：

- Chrome 扩展：`plugins/chrome-existing-profile/extension`
- Native Messaging host 源码和安装脚本：`plugins/chrome-existing-profile/native-host`
- MCP server：`plugins/chrome-existing-profile/server.cjs`
- Windows 窗口级 fallback CLI：`chrome-tool.ps1`
- 远程桥接脚本：`plugins/chrome-existing-profile/scripts`
- 隔离 profile MCP wrapper：`mcp`

仓库不包含：

- 预编译 release binary
- Chrome Web Store package
- 安装包
- 真实本地配置
- token 或私有运行日志

## 安装 existing-profile 插件

### 1. 加载 Chrome 扩展

打开：

```text
chrome://extensions
```

然后：

1. 开启 Developer mode。
2. 点击 Load unpacked。
3. 选择：

```text
plugins/chrome-existing-profile/extension
```

### 2. 安装 native host

在仓库根目录运行：

```powershell
pwsh -NoProfile -File .\plugins\chrome-existing-profile\native-host\install-native-host.ps1
```

脚本会编译 native host，并把 Chrome Native Messaging manifest 注册到当前用户环境。

如果 extension id 自动识别失败，可以在 `chrome://extensions` 里复制扩展 id，然后运行：

```powershell
pwsh -NoProfile -File .\plugins\chrome-existing-profile\native-host\install-native-host.ps1 -ExtensionId YOUR_EXTENSION_ID
```

### 3. Reload 扩展

回到 `chrome://extensions`，reload 这个 unpacked extension。

### 4. 启动 MCP server

插件 MCP 配置文件：

```text
plugins/chrome-existing-profile/.mcp.json
```

对应命令：

```powershell
node .\plugins\chrome-existing-profile\server.cjs
```

具体如何挂到你的 MCP client，取决于你使用的 agent 工具。

常见 MCP client 配置示例见 [mcp-client-config.md](mcp-client-config.md)。

工具列表见 [tool-reference.md](tool-reference.md)。

## 基本使用思路

推荐顺序：

1. 用 `bridge_status` 检查扩展和 native host 是否连接。
2. 用 `list_existing_profile_tabs` 查看当前 Chrome profile 中的 tabs。
3. 用 `resolve_existing_profile_tab` 精确解析目标 tab。
4. 普通页面状态检查优先用 `eval_existing_profile_tab` 或 `wait_existing_profile_selector`。
5. 普通页面输入优先用 `mouse_click_existing_profile_tab`、`type_existing_profile_tab`、`key_existing_profile_tab`。
6. 大页面内容用 `save_existing_profile_tab_html_to_temp` 或 `capture_existing_profile_tab_snapshot`。
7. DOM/debugger 路径走不通时，再用窗口级 `list_existing_profile_windows`、`activate_existing_profile_window`、`screenshot_existing_profile_window` 和坐标 fallback。

## 远程桥接

远程桥接只适合可信环境。推荐使用 SSH tunnel，而不是裸露 TCP 端口。

Windows 侧绑定 loopback：

```powershell
$env:CHROME_EXISTING_PROFILE_REMOTE_TOKEN = 'replace-with-a-long-random-token'
$env:CHROME_EXISTING_PROFILE_REMOTE_HOST = '127.0.0.1'
$env:CHROME_EXISTING_PROFILE_REMOTE_PORT = '37676'
node .\plugins\chrome-existing-profile\scripts\remote-mcp-host.cjs
```

配置样例：

```text
plugins/chrome-existing-profile/scripts/remote-mcp-host.example.json
```

真实本地配置文件名：

```text
plugins/chrome-existing-profile/scripts/remote-mcp-host.local.json
```

这个文件被 `.gitignore` 忽略，不应该提交。

远程桥接的风险见 [SECURITY.md](../SECURITY.md)。

## 卸载提示

这个项目目前没有一键卸载脚本。手动清理通常包括：

- 在 `chrome://extensions` 删除 unpacked extension。
- 删除当前用户下注册的 Chrome Native Messaging host。
- 删除安装脚本输出到本机用户目录的 native host build 文件。

如果你不熟悉 Chrome Native Messaging 注册路径，建议先阅读 `plugins/chrome-existing-profile/native-host/install-native-host.ps1`，确认它写入了哪些位置。
