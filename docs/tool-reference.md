# 工具参考

这个文档按能力分组列出 `chrome-existing-profile` MCP server 的主要工具。具体 schema 以 `server.cjs` 中注册的 MCP tool 定义为准。

## 连接状态

- `bridge_status`：检查 MCP server、native host 和 Chrome extension bridge 是否连接。

## Tab 查询和打开

- `list_existing_profile_tabs`：列出当前 Chrome profile 中的 tabs。
- `resolve_existing_profile_tab`：按 `tabId`、URL、title 等条件解析目标 tab；匹配不唯一时不强行猜测。
- `open_existing_profile_tab`：在当前 Chrome profile 中打开新 tab。默认使用 managed debug window。

## 页面检查

- `eval_existing_profile_tab`：通过 Chrome debugger API 执行页面 JavaScript。
- `wait_existing_profile_selector`：等待页面 selector 出现。
- `read_existing_profile_tab_html`：读取页面 HTML，并优先返回大小统计和 preview。

## HTML 和 snapshot

- `save_existing_profile_tab_html_to_temp`：把完整 HTML 保存到临时文件，返回路径和统计信息。
- `capture_existing_profile_tab_snapshot`：保存页面 HTML、tab metadata、manifest 和尽力而为的窗口截图。
- `capture_existing_profile_tab_screenshot`：通过 debugger API 捕获页面截图并返回 base64。

这些工具可能产生包含私有网页内容的本地文件或 MCP 返回值。不要把结果直接提交或公开。

## 页面级输入

- `mouse_move_existing_profile_tab`：在页面 viewport / client 坐标中移动虚拟鼠标。
- `mouse_click_existing_profile_tab`：在页面中发送 debugger 级点击。
- `mouse_wheel_existing_profile_tab`：在页面中发送滚轮事件。
- `show_virtual_cursor_existing_profile_tab`：注入页面内可见虚拟 cursor overlay，便于调试坐标。
- `hide_virtual_cursor_existing_profile_tab`：移除虚拟 cursor overlay。
- `type_existing_profile_tab`：向页面焦点输入文本。
- `key_existing_profile_tab`：向页面焦点发送按键。

这些工具不移动 Windows 真实鼠标，也不优先触碰系统剪贴板。

## 窗口级 fallback

- `list_existing_profile_windows`：列出可见 Chrome 顶层窗口。
- `activate_existing_profile_window`：激活指定窗口，不点击、不输入、不滚动。
- `screenshot_existing_profile_window`：按窗口目标截图。
- `click_existing_profile_window`：窗口相对坐标点击。
- `type_existing_profile_window`：窗口级输入 fallback。
- `key_existing_profile_window`：窗口级按键 fallback。
- `scroll_existing_profile_window`：窗口级滚动 fallback。

窗口级工具用于浏览器 UI、扩展 UI、受保护页面或页面级 debugger 路径不可用的情况。它们更可能影响用户当前桌面状态。

## 推荐使用顺序

1. `bridge_status`
2. `list_existing_profile_tabs`
3. `resolve_existing_profile_tab`
4. 页面级检查：`eval_existing_profile_tab` / `wait_existing_profile_selector`
5. 页面级输入：`mouse_click_existing_profile_tab` / `type_existing_profile_tab` / `key_existing_profile_tab`
6. 大页面内容：`save_existing_profile_tab_html_to_temp` / `capture_existing_profile_tab_snapshot`
7. 最后才使用窗口级 fallback
