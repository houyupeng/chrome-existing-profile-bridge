# 安全说明

这个项目是 Windows 本地 Chrome 自动化原型。请把它当成高信任工具。

## 能力边界

`chrome-existing-profile` 插件可以在安装了 unpacked extension 的 Chrome profile 内工作。根据调用的工具不同，它可以：

- 列出打开的 tabs 和 windows
- 通过 Chrome debugger API 执行 JavaScript
- 读取页面 HTML
- 捕获页面或窗口截图
- 输入、点击、滚动，或发送页面级输入事件
- 把页面快照保存到本地临时目录

如果某个 Chrome profile 里有你不愿意让本地 MCP server 检查的会话，就不要在那个 profile 中安装或启用这个扩展。

## 本地文件

以下文件只应该存在于本机，不应提交到仓库：

- `plugins/chrome-existing-profile/scripts/remote-mcp-host.local.json`
- `*.log`
- 操作系统临时目录下的 snapshot 目录

任何远程桥接配置都应该使用长随机 token。

## 远程桥接

remote bridge 不是公网服务。

它只应该用于以下环境：

- 同一台机器上的 `127.0.0.1`
- 转发 loopback 端口的 SSH tunnel
- 可信、私有、受控的局域网

不要把它绑定到公网接口，也不要放在不可信共享网络里。一旦客户端认证成功，bridge 就可以访问 existing-profile MCP server，并可能读取安装扩展的 Chrome profile 内的 tabs、页面 HTML、截图，或发送浏览器输入。

当前安全限制：

- 传输是 plain TCP，不是 TLS
- token 是 bearer secret
- 任何拿到 token 的人都可以认证，直到 token 被更换
- 没有内置爆破锁定
- 没有工具级权限模型
- bridge 信任网络边界和配置的 allowlist

最安全的远程模式是：

1. Windows 侧 bridge 绑定 `127.0.0.1`
2. 远程机器通过 SSH tunnel 转发端口
3. 使用长随机 `CHROME_EXISTING_PROFILE_REMOTE_TOKEN`

绑定到 `0.0.0.0` 应被视为高级模式，只适合可信私有网络。如果确实这样做，必须设置 `CHROME_EXISTING_PROFILE_REMOTE_ALLOWLIST`，让主机处在你控制的网络边界内，并优先使用窄 allowlist，而不是宽泛私网网段。

## 报告问题

可以通过 issue 提安全加固建议，但不要在公开报告里包含真实 token、私有页面截图或捕获到的页面 HTML。
