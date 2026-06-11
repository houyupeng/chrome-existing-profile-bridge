#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');

const serverPath = path.resolve(__dirname, '..', 'server.cjs');
const child = spawn(process.execPath, [serverPath], {
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true
});

let nextId = 1;
let stdoutBuffer = '';
let stderr = '';
let finished = false;
const pending = new Map();

child.stdout.setEncoding('utf8');
child.stderr.setEncoding('utf8');

child.stdout.on('data', (chunk) => {
  stdoutBuffer += chunk;
  while (true) {
    const newline = stdoutBuffer.indexOf('\n');
    if (newline === -1) {
      break;
    }
    const line = stdoutBuffer.slice(0, newline).trim();
    stdoutBuffer = stdoutBuffer.slice(newline + 1);
    if (!line) {
      continue;
    }
    const message = JSON.parse(line);
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      waiter.resolve(message);
    }
  }
});

child.stderr.on('data', (chunk) => {
  stderr += chunk;
});

child.on('exit', (code) => {
  if (finished) {
    return;
  }
  const error = new Error(`server exited early with code ${code}: ${stderr.trim()}`);
  for (const waiter of pending.values()) {
    waiter.reject(error);
  }
  pending.clear();
});

function request(method, params) {
  const id = nextId++;
  const payload = { jsonrpc: '2.0', id, method };
  if (params) {
    payload.params = params;
  }
  const result = new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
  });
  child.stdin.write(`${JSON.stringify(payload)}\n`);
  return withTimeout(result, 5000, method);
}

function notify(method, params) {
  const payload = { jsonrpc: '2.0', method };
  if (params) {
    payload.params = params;
  }
  child.stdin.write(`${JSON.stringify(payload)}\n`);
}

function withTimeout(promise, timeoutMs, label) {
  let timeout;
  const timer = new Promise((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  return Promise.race([promise, timer]).finally(() => clearTimeout(timeout));
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

(async () => {
  try {
    const init = await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'mcp-reliability-smoke', version: '0.1.0' }
    });
    assert(init.result && init.result.serverInfo && init.result.serverInfo.name === 'chrome-existing-profile', 'initialize returned unexpected server info');
    notify('notifications/initialized');

    const toolsList = await request('tools/list');
    const tools = toolsList.result && Array.isArray(toolsList.result.tools) ? toolsList.result.tools : [];
    const activateTool = tools.find((tool) => tool.name === 'activate_existing_profile_window');
    assert(activateTool, 'tools/list is missing activate_existing_profile_window');
    assert(activateTool.inputSchema && activateTool.inputSchema.properties && activateTool.inputSchema.properties.hwnd, 'activate tool schema is missing hwnd');
    assert(activateTool.inputSchema.properties.pid, 'activate tool schema is missing pid');
    const expectedTools = [
      'click_existing_profile_window',
      'scroll_existing_profile_window',
      'type_existing_profile_tab',
      'key_existing_profile_tab',
      'mouse_move_existing_profile_tab',
      'mouse_click_existing_profile_tab',
      'mouse_wheel_existing_profile_tab',
      'show_virtual_cursor_existing_profile_tab',
      'hide_virtual_cursor_existing_profile_tab'
    ];
    for (const name of expectedTools) {
      const tool = tools.find((candidate) => candidate.name === name);
      assert(tool, `tools/list is missing ${name}`);
      assert(tool.inputSchema && tool.inputSchema.type === 'object', `${name} is missing an object input schema`);
    }
    const virtualClickTool = tools.find((tool) => tool.name === 'mouse_click_existing_profile_tab');
    assert(virtualClickTool.inputSchema.properties.tabId, 'virtual click schema is missing tabId');
    assert(virtualClickTool.inputSchema.properties.x, 'virtual click schema is missing x');
    assert(virtualClickTool.inputSchema.properties.y, 'virtual click schema is missing y');
    const openTabTool = tools.find((tool) => tool.name === 'open_existing_profile_tab');
    assert(openTabTool, 'tools/list is missing open_existing_profile_tab');
    assert(openTabTool.inputSchema.properties.windowPolicy, 'open tab schema is missing windowPolicy');
    assert(openTabTool.inputSchema.properties.windowPolicy.enum.includes('managed'), 'open tab windowPolicy is missing managed');
    const resolveTabTool = tools.find((tool) => tool.name === 'resolve_existing_profile_tab');
    assert(resolveTabTool.inputSchema.properties.managedWindow, 'resolve tab schema is missing managedWindow');

    const missingTarget = await request('tools/call', {
      name: 'screenshot_existing_profile_window',
      arguments: {}
    });
    assert(missingTarget.error, 'missing window target should return a JSON-RPC error');
    assert(/list_existing_profile_windows/.test(missingTarget.error.message || ''), 'missing target error should mention list_existing_profile_windows');

    const missingActivateTarget = await request('tools/call', {
      name: 'activate_existing_profile_window',
      arguments: {}
    });
    assert(missingActivateTarget.error, 'missing activate target should return a JSON-RPC error');
    assert(/list_existing_profile_windows/.test(missingActivateTarget.error.message || ''), 'missing activate target error should mention list_existing_profile_windows');

    console.log(JSON.stringify({ ok: true, checked: ['tools/list activation schema', 'tools/list virtual mouse schema', 'tools/list managed open tab schema', 'tools/list managedWindow tab selector schema', 'missing window target guidance', 'missing activate target guidance'] }));
  } finally {
    finished = true;
    child.kill();
  }
})().catch((error) => {
  finished = true;
  child.kill();
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});
