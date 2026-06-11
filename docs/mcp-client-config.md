# MCP client 配置示例

这个项目提供两条 MCP 入口：

- `plugins/chrome-existing-profile/server.cjs`：使用当前日常 Chrome profile 的主入口。
- `mcp/server.js`：启动隔离 Chrome profile 的旧路径。

大多数情况下，如果你关心已登录网页、已打开 tabs、cookies 和扩展状态，应该使用 `plugins/chrome-existing-profile/server.cjs`。

## 本机 stdio 配置

在支持 MCP stdio server 的 client 中，可以配置：

```json
{
  "mcpServers": {
    "chrome-existing-profile": {
      "command": "node",
      "args": [
        "C:/path/to/chrome-existing-profile-bridge/plugins/chrome-existing-profile/server.cjs"
      ]
    }
  }
}
```

把路径替换成你实际 clone 的仓库路径。

如果 client 的配置格式使用 `servers` 而不是 `mcpServers`，只需要保留内部 server 对象含义即可：

```json
{
  "servers": {
    "chrome-existing-profile": {
      "command": "node",
      "args": [
        "C:/path/to/chrome-existing-profile-bridge/plugins/chrome-existing-profile/server.cjs"
      ]
    }
  }
}
```

## 远程 bridge 配置

远程 bridge 不是公网服务。优先使用 SSH tunnel，并让 Windows 侧 host 只绑定 `127.0.0.1`。

Windows 侧：

```powershell
$env:CHROME_EXISTING_PROFILE_REMOTE_TOKEN = 'replace-with-a-long-random-token'
$env:CHROME_EXISTING_PROFILE_REMOTE_HOST = '127.0.0.1'
$env:CHROME_EXISTING_PROFILE_REMOTE_PORT = '37676'
node .\plugins\chrome-existing-profile\scripts\remote-mcp-host.cjs
```

远程 client 侧通过 tunnel 连到本机 `127.0.0.1:37676` 后，可以运行 stdio TCP client：

```json
{
  "mcpServers": {
    "chrome-existing-profile": {
      "command": "node",
      "args": [
        "/path/to/chrome-existing-profile-bridge/plugins/chrome-existing-profile/scripts/remote-mcp-client.cjs"
      ],
      "env": {
        "CHROME_EXISTING_PROFILE_REMOTE_HOST": "127.0.0.1",
        "CHROME_EXISTING_PROFILE_REMOTE_PORT": "37676",
        "CHROME_EXISTING_PROFILE_REMOTE_TOKEN": "replace-with-the-same-long-random-token"
      }
    }
  }
}
```

## 隔离 profile 入口

如果你不需要当前日常 Chrome profile，只想启动一个独立自动化 Chrome，可以使用：

```json
{
  "mcpServers": {
    "chrome-tool": {
      "command": "node",
      "args": [
        "C:/path/to/chrome-existing-profile-bridge/mcp/server.js"
      ]
    }
  }
}
```

## 配置建议

- token、真实路径和本地 host 配置不要提交到 Git。
- 远程 bridge 使用长随机 token。
- 先用 `bridge_status` 验证扩展和 native host 是否连接。
- 普通网页优先使用页面级工具；浏览器 UI 或扩展 UI 再使用窗口级 fallback。
