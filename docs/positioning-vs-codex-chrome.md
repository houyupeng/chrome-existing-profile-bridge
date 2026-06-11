# 和 Codex Chrome 的定位差异

这个项目和 Codex Chrome 有一个重要重叠点：两者都希望使用用户真实 Chrome 状态。区别在于抽象层。

Codex Chrome 是产品化的浏览器控制面。这个项目是更底层的本地自动化桥，由 MCP、Chrome 扩展、Native Messaging、Windows 窗口句柄和 Chrome Debugger Protocol 组成。

## 简短版本

Codex Chrome 是更完整、更产品化的浏览器操作入口。

Chrome Existing Profile Bridge 是更本地、更可检查、更底层的自动化底座。

它们不是直接竞争关系，而是位于不同层级。

## Codex Chrome 更适合什么

Codex Chrome 面向 Codex 产品里的日常浏览器任务。它可以使用现有浏览器状态、接管已打开 tab、创建 tab、和页面交互、截图、处理文件上传流程，并在任务结束时清理浏览器标签。

它的优势是产品集成：

- 浏览器会话管理
- tab claim 和 finalization
- 高层页面交互 API
- 视觉和 DOM 操作
- 面向用户的安全策略和确认流程
- 安装、排障和运行时集成
- 和 Codex browser-use runtime 的结合

如果任务是“帮我操作这个网站”，Codex Chrome 通常是更合适的一层。

## Chrome Existing Profile Bridge 更适合什么

这个项目通过 MCP 暴露更底层的工具。它没有把自动化底座隐藏起来，而是把组成部分摊开：

- 真实 Chrome profile 中的 tab listing 和 tab resolution
- 通过 Chrome Debugger Protocol 做 DOM evaluation
- selector wait
- HTML capture 和临时文件导出
- debugger API 页面截图
- 包含 HTML、tab metadata、manifest 和窗口图像的 snapshot directory
- Windows 顶层 Chrome 窗口发现
- 按窗口目标截图、激活、点击、输入、按键、滚动 fallback
- 带 token 和 allowlist 的可选 remote MCP bridge

如果任务是“构建、调试或展示一个 agent 浏览器自动化系统”，这个项目更能体现底层工程能力。

## 主要差异

| 维度 | Codex Chrome | Chrome Existing Profile Bridge |
|---|---|---|
| 主要受众 | 使用 Codex 完成浏览器任务的用户 | 构建本地浏览器自动化的开发者 |
| 抽象层 | 产品化浏览器 runtime | 底层 MCP 和 native bridge |
| 真实 profile | 支持 | 核心设计目标 |
| Tab 生命周期 | claim、control、finalize | list、resolve、open、inspect |
| 页面交互 | 高层 runtime、Playwright 风格 API、视觉能力 | Chrome Debugger Protocol 和显式 MCP 工具 |
| 窗口级控制 | 不是重点 | Windows `HWND` 定位、截图、激活和 native fallback |
| HTML / snapshot | 浏览器内容访问 | 显式 HTML 保存、snapshot manifest、临时 artifact workflow |
| 远程使用 | 产品托管的浏览器控制面 | 面向可信场景的可选 TCP MCP bridge |
| 安全模型 | Codex 产品策略内置 | 由操作者配置并在文档中明确边界 |
| 最适合 | 操作网站 | 构建、检查和展示自动化桥 |

## 这个项目独特在哪里

独特点不只是“能使用现有 Chrome profile”。Codex Chrome 也能使用现有浏览器状态。

更独特的是：这个项目暴露了机器本身。

它展示了：

- Chrome 扩展如何和 native host 通信
- native host 如何桥接到本地工具
- MCP tool 如何包装浏览器和桌面能力
- debugger 级页面输入如何避免移动真实鼠标
- DOM 访问受限时如何退回窗口级 fallback
- live page artifact 如何保存给离线分析

这使它更像一个作品集项目、研究原型和本地自动化参考实现。

## 公开时怎么描述

一句话描述：

> 一个本地优先的 MCP bridge，通过 Chrome 扩展、Native Messaging、Windows 窗口句柄和 Chrome Debugger Protocol 自动化现有 Chrome profile，支持 tab 检查、HTML 捕获、页面快照、截图和可信远程访问。

不建议把它说成 Codex Chrome 的替代品。更好的表述是：

> Codex Chrome 是产品化浏览器界面；这个项目是底层自动化桥，展示如何从本地浏览器、native 和 MCP 原语组合出类似能力。

## 安全含义

因为这个桥可以检查已登录页面、截图、保存 HTML 和发送输入，所以它应该被当作高信任本地工具。

默认叙事应该是 local-first 和 loopback-first。远程模式是高级选项，需要长随机 token、allowlist 或 SSH tunnel，以及可信网络边界。
