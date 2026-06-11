#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SERVER_NAME = 'chrome-existing-profile';
const SERVER_VERSION = '0.1.0';
const MCP_PROTOCOL_VERSION = '2024-11-05';
const NATIVE_HOST_PIPE_NAME = 'chrome-existing-profile-native-host';
const NATIVE_HOST_PIPE_PATH = `\\\\.\\pipe\\${NATIVE_HOST_PIPE_NAME}`;
const NATIVE_HOST_CONNECT_WAIT_MS = 5000;
const NATIVE_HOST_TRANSPORT_SLACK_MS = 5000;
const CLI_PATH = path.resolve(__dirname, '..', '..', 'chrome-tool.ps1');
const TEMP_ROOT = path.join(os.tmpdir(), 'chrome-existing-profile');
const DEFAULT_HTML_ANALYSIS_MAX_CHARS = 120000;
const DEFAULT_HTML_PREVIEW_CHARS = 2000;
const HTML_CAPTURE_CHUNK_CHARS = 100000;
const HTML_CAPTURE_MAX_CHARS = 10000000;
const DEFAULT_SNAPSHOT_TIMEOUT_MS = 20000;
let rpcOutputFraming = 'content-length';

const TOOL_DEFS = [
  {
    name: 'bridge_status',
    description: 'Return whether the existing-profile Chrome extension bridge is connected.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'list_existing_profile_windows',
    description: 'List top-level Chrome windows without launching a fresh automation profile.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'screenshot_existing_profile_window',
    description: 'Capture an already-open Chrome window by HWND or PID.',
    inputSchema: makeWindowSchema({ out: { type: 'string', description: 'Output PNG path.' }, timeoutMs: { type: 'integer' } }),
  },
  {
    name: 'activate_existing_profile_window',
    description: 'Bring an already-open Chrome window to the foreground by HWND or PID without clicking, typing, or scrolling.',
    inputSchema: makeWindowSchema({ timeoutMs: { type: 'integer' } }),
  },
  {
    name: 'click_existing_profile_window',
    description: 'Click an already-open Chrome window at window-relative coordinates.',
    inputSchema: makeWindowSchema({
      x: { type: 'integer' },
      y: { type: 'integer' },
      timeoutMs: { type: 'integer' },
    }, ['x', 'y']),
  },
  {
    name: 'type_existing_profile_window',
    description: 'Type text into an already-open Chrome window.',
    inputSchema: makeWindowSchema({
      text: { type: 'string' },
      timeoutMs: { type: 'integer' },
    }, ['text']),
  },
  {
    name: 'key_existing_profile_window',
    description: 'Send a key or chord to an already-open Chrome window.',
    inputSchema: makeWindowSchema({
      key: { type: 'string' },
      keys: { type: 'string' },
      timeoutMs: { type: 'integer' },
    }),
  },
  {
    name: 'scroll_existing_profile_window',
    description: 'Scroll an already-open Chrome window.',
    inputSchema: makeWindowSchema({
      x: { type: 'integer' },
      y: { type: 'integer' },
      delta: { type: 'integer' },
      timeoutMs: { type: 'integer' },
    }, ['delta']),
  },
  {
    name: 'list_existing_profile_tabs',
    description: 'List tabs from the already-open Chrome profile where the bridge extension is installed.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tabId: { type: 'integer' },
        urlContains: { type: 'string' },
        titleContains: { type: 'string' },
        active: { type: 'boolean' },
        currentWindow: { type: 'boolean' },
        managedWindow: { type: 'boolean', description: 'Restrict lookup to the chrome-existing-profile managed automation window.' },
        limit: { type: 'integer' }
      }
    }
  },
  {
    name: 'open_existing_profile_tab',
    description: 'Open a new tab inside the already-open Chrome profile. By default, reuse a dedicated debug window in the current Chrome profile, not a fresh profile or the user\'s manual window.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string' },
        active: { type: 'boolean' },
        windowId: { type: 'integer', description: 'Optional explicit existing Chrome window id. When provided, this overrides windowPolicy.' },
        windowPolicy: {
          type: 'string',
          enum: ['managed', 'new', 'current'],
          description: 'managed reuses or creates one dedicated debug window inside the existing Chrome profile; current opens in Chrome\'s current manual window; new creates another separate window. Defaults to managed.'
        }
      },
      required: ['url']
    }
  },
  {
    name: 'resolve_existing_profile_tab',
    description: 'Resolve a unique existing Chrome tab by filters, or return candidates when the match is ambiguous.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tabId: { type: 'integer' },
        urlContains: { type: 'string' },
        titleContains: { type: 'string' },
        active: { type: 'boolean' },
        currentWindow: { type: 'boolean' },
        managedWindow: { type: 'boolean', description: 'Restrict lookup to the chrome-existing-profile managed automation window.' },
        limit: { type: 'integer' }
      }
    }
  },
  {
    name: 'read_existing_profile_tab_html',
    description: 'Read full HTML from an already-open Chrome tab, always returning size stats first and omitting full HTML when it exceeds the configured limit.',
    inputSchema: makeTabSchema({
        maxChars: { type: 'integer' },
        previewChars: { type: 'integer' },
        includeHtmlWhenUnderLimit: { type: 'boolean' }
      })
  },
  {
    name: 'save_existing_profile_tab_html_to_temp',
    description: 'Save full HTML from an already-open Chrome tab to a temp file, returning tab info, size stats, and a preview without inlining the full HTML.',
    inputSchema: makeTabSchema({
      maxChars: { type: 'integer', description: 'Analysis threshold used for analysisHint. Does not limit what gets written to disk.' },
      previewChars: { type: 'integer', description: 'Number of characters to include in the preview.' }
    })
  },
  {
    name: 'capture_existing_profile_tab_snapshot',
    description: 'Capture a temp snapshot for an already-open Chrome tab, saving full HTML plus a best-effort window screenshot and manifest files.',
    inputSchema: makeTabSchema({
      maxChars: { type: 'integer', description: 'Analysis threshold used for HTML size guidance.' },
      previewChars: { type: 'integer', description: 'Number of characters to include in the manifest preview.' },
      hwnd: { type: 'string', description: 'Optional HWND override for the window screenshot step.' },
      pid: { type: 'integer', description: 'Optional PID override for the window screenshot step.' },
      timeoutMs: { type: 'integer', description: 'Screenshot timeout in milliseconds.' }
    })
  },
  {
    name: 'capture_existing_profile_tab_screenshot',
    description: 'Capture a page screenshot from an already-open Chrome tab through chrome.debugger Page.captureScreenshot and return base64 data that works across remote MCP hops.',
    inputSchema: makeTabSchema({
        format: { type: 'string', enum: ['png', 'jpeg', 'webp'] },
        quality: { type: 'integer', description: 'JPEG/WebP quality from 0 to 100.' },
        fullPage: { type: 'boolean', description: 'Capture the full page content size instead of the current viewport.' },
        fromSurface: { type: 'boolean' },
        captureBeyondViewport: { type: 'boolean' },
        includeDataUrl: { type: 'boolean', description: 'Include a data URL in addition to raw base64. Defaults to true.' }
      })
  },
  {
    name: 'eval_existing_profile_tab',
    description: 'Run Runtime.evaluate in an already-open Chrome tab through the installed extension bridge.',
    inputSchema: makeTabSchema({
        expression: { type: 'string' },
        awaitPromise: { type: 'boolean' },
        returnByValue: { type: 'boolean' }
      }, ['expression'])
  },
  {
    name: 'wait_existing_profile_selector',
    description: 'Wait for a selector in an already-open Chrome tab through the installed extension bridge.',
    inputSchema: makeTabSchema({
        selector: { type: 'string' },
        timeoutMs: { type: 'integer' },
        pollIntervalMs: { type: 'integer' }
      }, ['selector'])
  },
  {
    name: 'type_existing_profile_tab',
    description: 'Insert text into focused page content in an already-open Chrome tab using chrome.debugger Input.insertText. Does not foreground Chrome, use the real keyboard, or touch the system clipboard.',
    inputSchema: makeTabSchema({
        text: { type: 'string' }
      }, ['text'])
  },
  {
    name: 'key_existing_profile_tab',
    description: 'Send a key or simple key chord to focused page content in an already-open Chrome tab using chrome.debugger Input.dispatchKeyEvent. Does not foreground Chrome or use the real keyboard.',
    inputSchema: makeTabSchema({
        key: { type: 'string' },
        keys: { type: 'string' }
      })
  },
  {
    name: 'mouse_move_existing_profile_tab',
    description: 'Move a page-level virtual mouse inside an already-open Chrome tab using viewport/client coordinates. Does not move the Windows cursor.',
    inputSchema: makeTabSchema({
        x: { type: 'number', description: 'Viewport/client X coordinate inside the page.' },
        y: { type: 'number', description: 'Viewport/client Y coordinate inside the page.' }
      }, ['x', 'y'])
  },
  {
    name: 'mouse_click_existing_profile_tab',
    description: 'Click page content in an already-open Chrome tab using chrome.debugger Input.dispatchMouseEvent and viewport/client coordinates. Does not move the Windows cursor.',
    inputSchema: makeTabSchema({
        x: { type: 'number', description: 'Viewport/client X coordinate inside the page.' },
        y: { type: 'number', description: 'Viewport/client Y coordinate inside the page.' },
        button: { type: 'string', enum: ['left', 'right', 'middle', 'back', 'forward'] },
        clickCount: { type: 'integer' }
      }, ['x', 'y'])
  },
  {
    name: 'mouse_wheel_existing_profile_tab',
    description: 'Scroll page content in an already-open Chrome tab using chrome.debugger Input.dispatchMouseEvent mouseWheel and viewport/client coordinates. Does not move the Windows cursor.',
    inputSchema: makeTabSchema({
        x: { type: 'number', description: 'Viewport/client X coordinate inside the page.' },
        y: { type: 'number', description: 'Viewport/client Y coordinate inside the page.' },
        deltaY: { type: 'number', description: 'Vertical wheel delta. Positive scrolls down in page content.' },
        deltaX: { type: 'number', description: 'Horizontal wheel delta.' },
        delta: { type: 'number', description: 'Backward-compatible alias for deltaY.' }
      }, ['x', 'y'])
  },
  {
    name: 'show_virtual_cursor_existing_profile_tab',
    description: 'Inject a visible fixed-position virtual cursor overlay into an already-open Chrome tab. Does not move the Windows cursor.',
    inputSchema: makeTabSchema({
        x: { type: 'number', description: 'Initial viewport/client X coordinate. Defaults to 0.' },
        y: { type: 'number', description: 'Initial viewport/client Y coordinate. Defaults to 0.' }
      })
  },
  {
    name: 'hide_virtual_cursor_existing_profile_tab',
    description: 'Remove the visible virtual cursor overlay from an already-open Chrome tab.',
    inputSchema: makeTabSchema({})
  }
];

main().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});

async function main() {
  startMcpServer();
}

function makeWindowSchema(extraProperties, required) {
  const properties = {
    hwnd: { type: 'string' },
    pid: { type: 'integer' },
    ...extraProperties,
  };
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    required: required || []
  };
}

function makeTabSchema(extraProperties, required) {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      tabId: { type: 'integer' },
      urlContains: { type: 'string' },
      titleContains: { type: 'string' },
      active: { type: 'boolean' },
      currentWindow: { type: 'boolean' },
      managedWindow: { type: 'boolean', description: 'Restrict lookup to the chrome-existing-profile managed automation window.' },
      limit: { type: 'integer' },
      ...extraProperties,
    },
    required: required || []
  };
}

async function waitForNativeHost(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await getBridgeStatus();
    if (status.connected) {
      return true;
    }
    await sleep(200);
  }
  return false;
}

async function enqueueBridgeCommand(type, payload, timeoutMs) {
  const status = await getBridgeStatus();
  if (!status.connected) {
    const reconnected = await waitForNativeHost(Math.min(timeoutMs, NATIVE_HOST_CONNECT_WAIT_MS));
    if (!reconnected) {
      throw new Error('Chrome existing-profile native host is not connected. Reload the extension after installing the native host.');
    }
  }

  const response = await callNativeHost({
    type: 'call',
    commandType: type,
    payload: payload || {},
    timeoutMs
  }, timeoutMs + NATIVE_HOST_TRANSPORT_SLACK_MS);

  if (!response || response.ok !== true) {
    throw shapeBridgeError(type, payload, response && response.error ? response.error : 'Native host call failed.');
  }

  return response.result;
}

async function getBridgeStatus() {
  try {
    const response = await callNativeHost({ type: 'status' }, 2000);
    return {
      ok: true,
      transport: 'native_host',
      hostName: response && response.hostName ? response.hostName : 'com.codex.chrome_existing_profile',
      pipeName: response && response.pipeName ? response.pipeName : NATIVE_HOST_PIPE_NAME,
      connected: Boolean(response && response.connected),
      client: response && response.client ? response.client : null
    };
  } catch (error) {
    if (isNativeHostUnavailable(error)) {
      return {
        ok: true,
        transport: 'native_host',
        hostName: 'com.codex.chrome_existing_profile',
        pipeName: NATIVE_HOST_PIPE_NAME,
        connected: false,
        client: null
      };
    }
    throw error;
  }
}

function callNativeHost(payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(NATIVE_HOST_PIPE_PATH);
    let settled = false;
    let responseText = '';

    socket.setEncoding('utf8');
    socket.setTimeout(timeoutMs);

    socket.on('connect', () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });

    socket.on('data', (chunk) => {
      responseText += chunk;
    });

    socket.on('end', () => {
      if (settled) {
        return;
      }
      settled = true;
      try {
        const parsed = JSON.parse(responseText.trim() || '{}');
        resolve(parsed);
      } catch (error) {
        reject(error);
      }
    });

    socket.on('timeout', () => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      reject(new Error(`Native host pipe timed out after ${timeoutMs} ms.`));
    });

    socket.on('error', (error) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(error);
    });
  });
}

function isNativeHostUnavailable(error) {
  return Boolean(error && (error.code === 'ENOENT' || error.code === 'ECONNREFUSED'));
}

function startMcpServer() {
  process.stdin.resume();
  let buffer = Buffer.alloc(0);

  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    buffer = drainMessages(buffer);
  });
}

function drainMessages(buffer) {
  while (true) {
    if (!looksLikeContentLengthFrame(buffer)) {
      const newlineIndex = buffer.indexOf('\n');
      if (newlineIndex === -1) {
        return buffer;
      }
      const line = buffer.slice(0, newlineIndex).toString('utf8').trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (!line) {
        continue;
      }
      rpcOutputFraming = 'newline';
      const message = JSON.parse(line);
      dispatchRpcMessage(message);
      continue;
    }

    const headerEnd = buffer.indexOf('\r\n\r\n');
    if (headerEnd === -1) {
      return buffer;
    }
    const headerText = buffer.slice(0, headerEnd).toString('utf8');
    const headers = Object.create(null);
    for (const line of headerText.split('\r\n')) {
      const colon = line.indexOf(':');
      if (colon === -1) {
        continue;
      }
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
    const contentLength = Number(headers['content-length']);
    if (!Number.isInteger(contentLength) || contentLength < 0) {
      throw new Error('Invalid Content-Length header.');
    }
    const messageEnd = headerEnd + 4 + contentLength;
    if (buffer.length < messageEnd) {
      return buffer;
    }
    const body = buffer.slice(headerEnd + 4, messageEnd).toString('utf8');
    buffer = buffer.slice(messageEnd);
    const message = JSON.parse(body);
    rpcOutputFraming = 'content-length';
    dispatchRpcMessage(message);
  }
}

function looksLikeContentLengthFrame(buffer) {
  if (buffer.length === 0) {
    return true;
  }
  const prefix = buffer.slice(0, Math.min(buffer.length, 32)).toString('utf8').toLowerCase();
  return 'content-length:'.startsWith(prefix) || prefix.startsWith('content-length:');
}

function dispatchRpcMessage(message) {
  handleRpcMessage(message).catch((error) => {
    const id = Object.prototype.hasOwnProperty.call(message, 'id') ? message.id : null;
    if (id !== null) {
      writeRpc({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32000,
          message: error.message || String(error),
        }
      });
    }
  });
}

async function handleRpcMessage(message) {
  if (message.method === 'initialize') {
    return writeRpc({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        serverInfo: {
          name: SERVER_NAME,
          version: SERVER_VERSION
        },
        capabilities: {
          tools: {}
        }
      }
    });
  }

  if (message.method === 'notifications/initialized') {
    return;
  }

  if (message.method === 'tools/list') {
    return writeRpc({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        tools: TOOL_DEFS
      }
    });
  }

  if (message.method === 'tools/call') {
    const name = message.params && message.params.name;
    const input = (message.params && message.params.arguments) || {};
    const result = await callTool(name, input);
    return writeRpc({
      jsonrpc: '2.0',
      id: message.id,
      result
    });
  }

  if (Object.prototype.hasOwnProperty.call(message, 'id')) {
    return writeRpc({
      jsonrpc: '2.0',
      id: message.id,
      error: {
        code: -32601,
        message: `Method not found: ${message.method}`
      }
    });
  }
}

function writeRpc(message) {
  const json = JSON.stringify(message);
  if (rpcOutputFraming === 'newline') {
    process.stdout.write(`${json}\n`);
    return;
  }
  const body = Buffer.from(json, 'utf8');
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

async function callTool(name, input) {
  switch (name) {
    case 'bridge_status':
      return toToolResult(await getBridgeStatus());
    case 'list_existing_profile_windows':
      return toToolResult(await callCli('list', {}));
    case 'screenshot_existing_profile_window':
      return toToolResult(await callCli('screenshot', input));
    case 'activate_existing_profile_window':
      return toToolResult(await callCli('activate', input));
    case 'click_existing_profile_window':
      return toToolResult(await callCli('click', input));
    case 'type_existing_profile_window':
      return toToolResult(await callCli('type', input));
    case 'key_existing_profile_window':
      return toToolResult(await callCli('key', input));
    case 'scroll_existing_profile_window':
      return toToolResult(await callCli('scroll', input));
    case 'list_existing_profile_tabs':
      return toToolResult(await enqueueBridgeCommand('listTabs', input, 15000));
    case 'open_existing_profile_tab':
      return toToolResult(await enqueueBridgeCommand('openTab', input, 15000));
    case 'resolve_existing_profile_tab':
      return toToolResult(await enqueueBridgeCommand('resolveTab', input, 15000));
    case 'read_existing_profile_tab_html':
      return toToolResult(await enqueueBridgeCommand('readHtml', input, 30000));
    case 'save_existing_profile_tab_html_to_temp':
      return toToolResult(await saveExistingProfileTabHtmlToTemp(input));
    case 'capture_existing_profile_tab_snapshot':
      return toToolResult(await captureExistingProfileTabSnapshot(input));
    case 'capture_existing_profile_tab_screenshot':
      return toToolResult(await enqueueBridgeCommand('captureScreenshot', input, 30000));
    case 'eval_existing_profile_tab':
      return toToolResult(await enqueueBridgeCommand('eval', input, 20000));
    case 'wait_existing_profile_selector':
      return toToolResult(await enqueueBridgeCommand('waitSelector', input, Math.max(5000, Number.parseInt(String(input.timeoutMs || 30000), 10) + 5000)));
    case 'type_existing_profile_tab':
      return toToolResult(await enqueueBridgeCommand('typeText', input, 15000));
    case 'key_existing_profile_tab':
      return toToolResult(await enqueueBridgeCommand('dispatchKey', input, 15000));
    case 'mouse_move_existing_profile_tab':
      return toToolResult(await enqueueBridgeCommand('mouseMove', input, 15000));
    case 'mouse_click_existing_profile_tab':
      return toToolResult(await enqueueBridgeCommand('mouseClick', input, 15000));
    case 'mouse_wheel_existing_profile_tab':
      return toToolResult(await enqueueBridgeCommand('mouseWheel', input, 15000));
    case 'show_virtual_cursor_existing_profile_tab':
      return toToolResult(await enqueueBridgeCommand('showVirtualCursor', input, 15000));
    case 'hide_virtual_cursor_existing_profile_tab':
      return toToolResult(await enqueueBridgeCommand('hideVirtualCursor', input, 15000));
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function saveExistingProfileTabHtmlToTemp(input) {
  const resolvedTab = await resolveUniqueTab(input);
  const htmlCapture = await captureFullHtmlFromTab(resolvedTab.id);
  const savedAt = new Date().toISOString();
  const previewChars = normalizeInteger(input.previewChars, DEFAULT_HTML_PREVIEW_CHARS, 200, 20000);
  const analysisMaxChars = normalizeInteger(input.maxChars, DEFAULT_HTML_ANALYSIS_MAX_CHARS, 1000, HTML_CAPTURE_MAX_CHARS);
  const htmlInfo = buildHtmlArtifacts('html', savedAt, resolvedTab);

  await fs.mkdir(htmlInfo.dirPath, { recursive: true });
  await fs.writeFile(htmlInfo.htmlPath, htmlCapture.html, 'utf8');

  return {
    ok: true,
    tab: resolvedTab,
    stats: buildHtmlStats(htmlCapture.html, analysisMaxChars),
    htmlPath: htmlInfo.htmlPath,
    savedAt,
    preview: htmlCapture.html.slice(0, previewChars),
    analysisHint: htmlCapture.html.length > analysisMaxChars ? 'html_too_large_consider_separate_thread' : 'html_within_limit'
  };
}

async function captureExistingProfileTabSnapshot(input) {
  const resolvedTab = await resolveUniqueTab(input);
  const htmlCapture = await captureFullHtmlFromTab(resolvedTab.id);
  const savedAt = new Date().toISOString();
  const previewChars = normalizeInteger(input.previewChars, DEFAULT_HTML_PREVIEW_CHARS, 200, 20000);
  const analysisMaxChars = normalizeInteger(input.maxChars, DEFAULT_HTML_ANALYSIS_MAX_CHARS, 1000, HTML_CAPTURE_MAX_CHARS);
  const snapshotInfo = buildHtmlArtifacts('snap', savedAt, resolvedTab);
  const warnings = [];
  const htmlStats = buildHtmlStats(htmlCapture.html, analysisMaxChars);
  const screenshot = {
    saved: false,
    path: path.join(snapshotInfo.dirPath, 'window.png'),
    scope: 'active_window',
  };

  await fs.mkdir(snapshotInfo.dirPath, { recursive: true });
  await fs.writeFile(snapshotInfo.htmlPath, htmlCapture.html, 'utf8');

  const screenshotTarget = input.hwnd || input.pid
    ? { hwnd: input.hwnd || null, pid: input.pid || null }
    : await findScreenshotTargetForTab(resolvedTab);

  if (input.hwnd || input.pid) {
    screenshot.source = 'explicit_override';
  } else if (screenshotTarget && screenshotTarget.source) {
    screenshot.source = screenshotTarget.source;
  }

  if (screenshotTarget && (screenshotTarget.hwnd || screenshotTarget.pid)) {
    const cliTarget = toCliWindowTarget(screenshotTarget);
    try {
      const captureResult = await callCli('screenshot', {
        hwnd: cliTarget.hwnd,
        pid: cliTarget.pid,
        out: screenshot.path,
        timeoutMs: normalizeInteger(input.timeoutMs, DEFAULT_SNAPSHOT_TIMEOUT_MS, 1000, 120000)
      });
      screenshot.saved = true;
      screenshot.path = captureResult.imagePath || screenshot.path;
      if (captureResult.pid) {
        screenshot.pid = captureResult.pid;
      }
      if (captureResult.hwndHex) {
        screenshot.hwndHex = captureResult.hwndHex;
      }
      if (captureResult.hwndDec) {
        screenshot.hwndDec = captureResult.hwndDec;
      }
      if (captureResult.rect) {
        screenshot.rect = captureResult.rect;
      }
    } catch (error) {
      screenshot.error = error.message || String(error);
      warnings.push(`Window screenshot failed: ${screenshot.error}`);
    }
  } else {
    screenshot.path = null;
    if (screenshotTarget && screenshotTarget.warning) {
      warnings.push(screenshotTarget.warning);
    } else {
      warnings.push('Window screenshot skipped because no Chrome top-level window could be matched to the selected tab.');
    }
  }

  const tabPath = path.join(snapshotInfo.dirPath, 'tab.json');
  await writeJsonFile(tabPath, resolvedTab);

  const manifest = {
    ok: true,
    snapshotId: snapshotInfo.id,
    savedAt,
    snapshotDir: snapshotInfo.dirPath,
    tab: resolvedTab,
    html: {
      saved: true,
      path: snapshotInfo.htmlPath,
      charCount: htmlStats.charCount,
      lineCount: htmlStats.lineCount,
      byteCount: htmlStats.byteCount,
      previewChars,
      analysisHint: htmlStats.exceedsLimit ? 'html_too_large_consider_separate_thread' : 'html_within_limit'
    },
    screenshot,
    manifestPath: snapshotInfo.manifestPath,
    preview: htmlCapture.html.slice(0, previewChars),
    warnings
  };

  await writeJsonFile(snapshotInfo.manifestPath, manifest);

  return manifest;
}

async function callCli(commandName, input) {
  validateWindowTarget(commandName, input || {});
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', CLI_PATH, commandName];
  appendOption(args, 'hwnd', input.hwnd);
  appendOption(args, 'pid', input.pid);
  appendOption(args, 'out', input.out);
  appendOption(args, 'x', input.x);
  appendOption(args, 'y', input.y);
  appendOption(args, 'text', input.text);
  appendOption(args, 'key', input.key);
  appendOption(args, 'keys', input.keys);
  appendOption(args, 'delta', input.delta);
  appendOption(args, 'timeout-ms', input.timeoutMs);

  try {
    const stdout = await runCli(args);
    return parseMaybeJson(stdout.trim());
  } catch (error) {
    throw await shapeCliError(commandName, input || {}, error);
  }
}

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('pwsh', args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error((stderr || stdout || `CLI exited with code ${code}`).trim()));
      }
      resolve(stdout);
    });
  });
}

function validateWindowTarget(commandName, input) {
  if (!isWindowTargetCommand(commandName)) {
    return;
  }
  if (hasWindowTarget(input)) {
    return;
  }
  throw new Error(`${commandName} requires a target hwnd or pid. Call list_existing_profile_windows first, then pass the chosen hwndHex as hwnd or the matching pid.`);
}

function isWindowTargetCommand(commandName) {
  return commandName === 'screenshot' ||
    commandName === 'activate' ||
    commandName === 'click' ||
    commandName === 'type' ||
    commandName === 'key' ||
    commandName === 'scroll';
}

function hasWindowTarget(input) {
  return Boolean(input && (
    (typeof input.hwnd !== 'undefined' && input.hwnd !== null && input.hwnd !== '') ||
    (typeof input.pid !== 'undefined' && input.pid !== null && input.pid !== '')
  ));
}

async function shapeCliError(commandName, input, error) {
  const message = error && error.message ? error.message : String(error);
  const guidance = [];

  if (isWindowTargetCommand(commandName) && !hasWindowTarget(input)) {
    guidance.push('Call list_existing_profile_windows first, then retry with hwnd set to the target window hwndHex.');
  }

  if (input && input.pid && /owns\s+\d+\s+visible Chrome top-level windows|Pass --hwnd to disambiguate/i.test(message)) {
    const candidates = await getChromeWindowCandidatesForPid(input.pid);
    if (candidates.length > 0) {
      guidance.push(`PID ${input.pid} maps to multiple visible Chrome windows. Retry with one hwnd from these candidates: ${formatWindowCandidates(candidates)}.`);
    } else {
      guidance.push('That PID may own multiple Chrome windows. Call list_existing_profile_windows and retry with the desired hwndHex as hwnd.');
    }
  }

  if (guidance.length === 0) {
    return new Error(message);
  }
  return new Error(`${message} ${guidance.join(' ')}`);
}

async function getChromeWindowCandidatesForPid(pid) {
  try {
    const windows = await callCli('list', {});
    if (!Array.isArray(windows)) {
      return [];
    }
    const targetPid = Number.parseInt(String(pid), 10);
    return windows.filter((windowInfo) => Number.parseInt(String(windowInfo && windowInfo.pid), 10) === targetPid);
  } catch {
    return [];
  }
}

function formatWindowCandidates(candidates) {
  return candidates
    .slice(0, 8)
    .map((windowInfo) => {
      const hwnd = windowInfo && (windowInfo.hwndHex || windowInfo.hwndDec || '(unknown hwnd)');
      const title = windowInfo && windowInfo.title ? String(windowInfo.title) : '(untitled)';
      return `${hwnd} "${title}"`;
    })
    .join('; ');
}

function shapeBridgeError(type, payload, errorText) {
  const message = String(errorText || 'Native host call failed.');
  if (!isExtensionPageAccessError(message, payload)) {
    return new Error(message);
  }
  return new Error(`${message} Chrome blocks cross-extension DOM/debugger access on chrome-extension:// pages. Use list_existing_profile_windows, activate_existing_profile_window, screenshot_existing_profile_window, then coordinate click/key/type fallback against the visible UI.`);
}

function isExtensionPageAccessError(message, payload) {
  const text = String(message || '').toLowerCase();
  const targetText = JSON.stringify(payload || {}).toLowerCase();
  const mentionsExtensionPage = text.includes('chrome-extension://') || targetText.includes('chrome-extension://');
  if (!mentionsExtensionPage) {
    return false;
  }
  return text.includes('cannot access') ||
    text.includes('not allowed') ||
    text.includes('permission') ||
    text.includes('restricted') ||
    text.includes('debugger') ||
    text.includes('cannot attach') ||
    text.includes('extensions gallery cannot be scripted');
}

async function resolveUniqueTab(input) {
  const result = await enqueueBridgeCommand('resolveTab', pickTabFilters(input), 15000);
  if (result && result.ok && result.resolved && result.tab) {
    return result.tab;
  }
  if (result && result.reason === 'ambiguous_tab_match') {
    throw new Error(`Ambiguous tab match. Refine by tabId/urlContains/titleContains/active. Candidates: ${JSON.stringify(result.candidates || [])}`);
  }
  throw new Error('No matching tab found in the connected Chrome profile.');
}

async function captureFullHtmlFromTab(tabId) {
  const sessionId = crypto.randomUUID();
  const initExpression = buildCaptureInitExpression(sessionId);
  const initResponse = await enqueueBridgeCommand('eval', {
    tabId,
    expression: initExpression,
    awaitPromise: true,
    returnByValue: true
  }, 30000);

  const initValue = getBridgeValue(initResponse);
  if (!initValue || typeof initValue.charCount !== 'number') {
    throw new Error('Failed to initialize HTML capture session.');
  }
  if (initValue.charCount > HTML_CAPTURE_MAX_CHARS) {
    await cleanupHtmlCaptureSession(tabId, sessionId);
    throw new Error(`Page HTML is too large to capture safely (${initValue.charCount} chars > ${HTML_CAPTURE_MAX_CHARS}).`);
  }

  const chunks = [];
  try {
    for (let start = 0; start < initValue.charCount; start += HTML_CAPTURE_CHUNK_CHARS) {
      const end = Math.min(initValue.charCount, start + HTML_CAPTURE_CHUNK_CHARS);
      const chunkResponse = await enqueueBridgeCommand('eval', {
        tabId,
        expression: buildCaptureChunkExpression(sessionId, start, end),
        awaitPromise: true,
        returnByValue: true
      }, 30000);
      const chunkValue = getBridgeValue(chunkResponse);
      if (!chunkValue || chunkValue.ok !== true || typeof chunkValue.chunk !== 'string') {
        throw new Error('HTML capture chunk retrieval failed.');
      }
      chunks.push(chunkValue.chunk);
    }
  } finally {
    await cleanupHtmlCaptureSession(tabId, sessionId);
  }

  return { html: chunks.join('') };
}

async function cleanupHtmlCaptureSession(tabId, sessionId) {
  try {
    await enqueueBridgeCommand('eval', {
      tabId,
      expression: buildCaptureCleanupExpression(sessionId),
      awaitPromise: true,
      returnByValue: true
    }, 10000);
  } catch {
    // Best effort cleanup only.
  }
}

async function findScreenshotTargetForTab(tab) {
  const windows = await callCli('list', {});
  if (!Array.isArray(windows) || windows.length === 0) {
    return {
      hwnd: null,
      pid: null,
      warning: 'Window screenshot skipped because chrome-tool list returned no top-level Chrome windows.'
    };
  }

  const scored = windows
    .map((windowInfo) => ({ windowInfo, score: scoreWindowAgainstTab(windowInfo, tab) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score);

  if (scored.length === 1) {
    return { pid: scored[0].windowInfo.pid, hwnd: scored[0].windowInfo.hwndHex || null, source: 'title_match_unique' };
  }
  if (scored.length > 1 && scored[0].score > scored[1].score) {
    return { pid: scored[0].windowInfo.pid, hwnd: scored[0].windowInfo.hwndHex || null, source: 'title_match_best' };
  }
  if (windows.length === 1) {
    return {
      pid: windows[0].pid,
      hwnd: windows[0].hwndHex || null,
      source: 'single_window_fallback',
      warning: 'Window screenshot matched the only visible Chrome top-level window because a unique title match was not available.'
    };
  }

  return {
    hwnd: null,
    pid: null,
    warning: `Window screenshot skipped because ${windows.length} Chrome top-level windows were visible and none could be matched uniquely to tab "${tab.title || '(no title)'}".`
  };
}

function scoreWindowAgainstTab(windowInfo, tab) {
  const windowTitle = normalizeForMatch(windowInfo && windowInfo.title);
  const tabTitle = normalizeForMatch(tab && tab.title);
  if (!windowTitle || !tabTitle) {
    return 0;
  }
  if (windowTitle === tabTitle) {
    return 4;
  }
  if (windowTitle.startsWith(`${tabTitle} -`)) {
    return 3;
  }
  if (windowTitle.includes(tabTitle)) {
    return 2;
  }
  return 0;
}

function normalizeForMatch(value) {
  return String(value || '').trim().toLowerCase();
}

function buildHtmlArtifacts(prefix, savedAt, tab) {
  const datePart = savedAt.slice(0, 10).replace(/-/g, '');
  const timestampPart = savedAt.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z').replace(/\.\d{3}[+-]\d{2}:\d{2}$/, 'Z');
  const titleSlug = slugify(tab.title || tab.url || `tab-${tab.id}`);
  const id = `${timestampPart}--tab-${tab.id}--${titleSlug}`;
  const dirPath = path.join(TEMP_ROOT, 'sessions', datePart, `${prefix}-${id}`);
  return {
    id,
    dirPath,
    htmlPath: path.join(dirPath, 'page.html'),
    manifestPath: path.join(dirPath, 'snapshot.json')
  };
}

function slugify(value) {
  const normalized = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'page';
}

function buildHtmlStats(html, maxChars) {
  const charCount = html.length;
  const lineCount = html === '' ? 0 : html.split(/\r\n|\r|\n/).length;
  const byteCount = Buffer.byteLength(html, 'utf8');
  return {
    charCount,
    lineCount,
    byteCount,
    maxChars,
    exceedsLimit: charCount > maxChars
  };
}

function toCliWindowTarget(target) {
  if (target && target.hwnd) {
    return { hwnd: target.hwnd, pid: undefined };
  }
  return { hwnd: undefined, pid: target && target.pid ? target.pid : undefined };
}

function normalizeInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value ?? fallback), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pickTabFilters(input) {
  return {
    tabId: input.tabId,
    urlContains: input.urlContains,
    titleContains: input.titleContains,
    active: input.active,
    currentWindow: input.currentWindow,
    managedWindow: input.managedWindow,
    limit: input.limit
  };
}

function getBridgeValue(response) {
  if (!response || !response.result) {
    return null;
  }
  return response.result.value;
}

function buildCaptureInitExpression(sessionId) {
  const sessionLiteral = JSON.stringify(sessionId);
  return `(() => {
    const key = '__chromeExistingProfileHtmlCapture';
    const doctype = document.doctype ? new XMLSerializer().serializeToString(document.doctype) + '\\n' : '';
    const doc = document.documentElement ? document.documentElement.outerHTML : '';
    const html = doctype + doc;
    globalThis[key] = { sessionId: ${sessionLiteral}, html };
    return { sessionId: ${sessionLiteral}, charCount: html.length };
  })()`;
}

function buildCaptureChunkExpression(sessionId, start, end) {
  const sessionLiteral = JSON.stringify(sessionId);
  return `(() => {
    const key = '__chromeExistingProfileHtmlCapture';
    const store = globalThis[key];
    if (!store || store.sessionId !== ${sessionLiteral} || typeof store.html !== 'string') {
      return { ok: false, error: 'capture_session_missing' };
    }
    return {
      ok: true,
      chunk: store.html.slice(${start}, ${end}),
      start: ${start},
      end: Math.min(${end}, store.html.length),
      totalChars: store.html.length
    };
  })()`;
}

function buildCaptureCleanupExpression(sessionId) {
  const sessionLiteral = JSON.stringify(sessionId);
  return `(() => {
    const key = '__chromeExistingProfileHtmlCapture';
    const store = globalThis[key];
    if (store && store.sessionId === ${sessionLiteral}) {
      delete globalThis[key];
    }
    return true;
  })()`;
}

async function writeJsonFile(filePath, payload) {
  await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
}

function appendOption(args, name, value) {
  if (typeof value === 'undefined' || value === null || value === '') {
    return;
  }
  args.push(`--${name}`, String(value));
}

function parseMaybeJson(text) {
  if (!text) {
    return { ok: true };
  }
  try {
    return JSON.parse(text);
  } catch {
    return { ok: true, raw: text };
  }
}

function toToolResult(structuredContent) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(structuredContent, null, 2)
      }
    ],
    structuredContent
  };
}
