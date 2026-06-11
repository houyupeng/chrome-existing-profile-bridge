# 使用场景

这个项目是一个本地优先的 Chrome profile 自动化桥。它适合那些“浏览器状态本身就是任务上下文”的场景：已登录会话、已打开标签页、浏览器扩展、local storage、cookies、窗口可见状态，以及用户正在使用的真实 Chrome profile。

## 检查已经登录的标签页

很多真实任务不能用全新的自动化 profile 解决。页面可能已经在日常 Chrome 中打开，背后依赖登录态、扩展状态、浏览器缓存或本地存储。

这个桥可以列出现有 profile 中的标签页，解析目标 tab，并在不重新启动 Chrome、不创建新 user data dir 的情况下运行页面级检查，例如：

- `document.title`
- selector wait
- DOM evaluation
- HTML capture
- 页面截图

## 把自动化限制在 managed debug window

工具可以把自动化打开的新页面放进当前 Chrome profile 中的专用 debug window。这样自动化标签不会混进用户正在手动阅读的窗口，同时仍然复用同一套 cookies、账号和扩展。

这对 agent 很有用：既能使用已登录网页状态，又尽量少打扰用户正在看的页面。

## 保存 HTML 给离线分析

桥可以读取或保存实时标签页的完整 HTML。对于大页面，它会先返回大小统计和 preview，再把完整 `page.html` 放进临时快照目录，避免把巨大 HTML 直接塞进聊天或 MCP response。

这让复杂页面可以交给后续分析流程，而不用反复触碰真实浏览器。

## 创建可调试页面快照

针对某个标签页，snapshot workflow 可以保存：

- 完整 HTML
- tab 元数据
- manifest 文件
- 尽力而为的窗口截图

这适合复现 UI bug、比较页面状态、保存 agent 工作证据，或者排查为什么视觉动作和 DOM 状态不一致。

## 按 HWND 捕获后台 Chrome 窗口

Windows 侧工具可以按 `HWND` 或进程信息定位 Chrome 顶层窗口。即使有多个标题相似的 Chrome 窗口，也可以明确指定目标窗口做截图或 fallback 操作。

这比普通 tab 自动化更底层，但在 DOM API 无法干净触达页面、扩展 UI 或浏览器 UI 时很有价值。

## 不移动系统鼠标的页面级输入

对普通网页内容，桥可以使用 Chrome Debugger Protocol 发送虚拟鼠标移动、点击、滚轮、文本输入和按键事件。

很多页面级操作不需要前台激活 Chrome，也不需要移动 Windows 真实鼠标。

## DOM 访问受限时的 fallback

某些界面，例如受保护的扩展页面或浏览器 UI，不能通过普通 DOM evaluation 控制。这时可以从页面级工具退回窗口级工具：

- 列出 Chrome 窗口
- 激活指定窗口
- 截图
- 坐标点击
- 按键、输入和滚动

这给 agent 留了一条退路：干净的页面级路径走不通时，仍然可以基于可见窗口继续推进。

## 可信远程 MCP 客户端

可选的 remote MCP bridge 允许一台可信远程机器连接到拥有 Chrome profile 的 Windows 主机。Windows 侧仍然拥有扩展、native host、named pipe 和浏览器会话。

远程模式只适合高级本地网络或 SSH tunnel 场景。它应该使用长随机 token、loopback 或窄 allowlist，并且依赖清晰的网络信任边界。

不要把远程桥接暴露到公网或不可信共享网络。

## 作为浏览器自动化底座

这个项目也可以作为自动化系统样例，而不是单一用途脚本。它组合了：

- Chrome 扩展
- Chrome Native Messaging
- native host
- 本地 named pipe
- MCP server
- Chrome Debugger Protocol
- Windows 窗口句柄和截图

所以它适合作为作品集项目、研究原型，或本地 agent 浏览器工具链的参考实现。
