# chrome-tool MCP wrapper

这个目录包含一个零依赖 MCP stdio server，用来包装上层目录里的 PowerShell CLI。

## 运行

```powershell
node .\mcp\server.js
```

server 会直接使用本机 `pwsh` 和 `chrome-tool.ps1`，不需要 `npm install`。

这条 MCP wrapper 是“隔离 profile”路径：它更适合启动一个可预测的新自动化 Chrome profile。

如果 AI 需要使用你已经打开的日常 Chrome profile，包括当前 cookies、cache 和扩展状态，请使用 [plugins/chrome-existing-profile/README.md](../plugins/chrome-existing-profile/README.md) 里的 repo-local plugin。

## 暴露的工具

- `launch`
- `list`
- `screenshot`
- `click`
- `type`
- `key`
- `scroll`
- `devtools-version`
- `eval`
- `wait-selector`

## Smoke test 思路

1. 发送 MCP `initialize`。
2. 发送 `tools/list`，确认上面的工具存在。
3. 用 bundled fixture URL 调用 `launch`。
4. 使用返回的 debug port 调用 `eval` 或 `wait-selector`。

工具调用结果会把 CLI stdout 作为 text 返回；如果 stdout 是合法 JSON，也会作为 `structuredContent` 返回。

## 什么时候用哪条入口

- 想要一个可预测的新自动化 profile：用这个 MCP wrapper。
- 想让 Codex 检查或操作已经打开的日常 Chrome 标签页：用 `plugins/chrome-existing-profile`。
- 大页面捕获、保存完整 HTML、生成包含 `page.html`、`tab.json`、`snapshot.json` 和 `window.png` 的快照目录时，优先用 existing-profile plugin。
