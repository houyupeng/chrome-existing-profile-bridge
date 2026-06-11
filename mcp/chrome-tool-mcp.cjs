#!/usr/bin/env node
'use strict';

const { spawn } = require('child_process');
const path = require('path');

const MCP_PROTOCOL_VERSION = '2024-11-05';
const SERVER_NAME = 'chrome-tool-mcp';
const SERVER_VERSION = '0.1.0';
const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'chrome-tool.ps1');

const TOOL_SCHEMAS = [
  {
    name: 'launch',
    description: 'Launch Chrome through the repo CLI.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', description: 'Initial URL to open.' },
        chromePath: { type: 'string', description: 'Explicit chrome.exe path.' },
        port: { type: 'integer', description: 'Remote debugging port. Use 0 for auto.' },
        timeoutMs: { type: 'integer', description: 'Launch timeout in milliseconds.' },
        useDefaultProfile: {
          type: 'boolean',
          description: 'Use the machine default Chrome user data directory.'
        },
        userDataDir: {
          type: 'string',
          description: 'Explicit user data directory for an isolated profile.'
        }
      }
    }
  },
  {
    name: 'list',
    description: 'List Chrome top-level windows.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} }
  },
  {
    name: 'screenshot',
    description: 'Capture a Chrome window directly by HWND or PID.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hwnd: { type: 'string', description: 'Target HWND, decimal or hex.' },
        pid: { type: 'integer', description: 'Target process ID.' },
        out: { type: 'string', description: 'Output PNG path.' }
      }
    }
  },
  {
    name: 'click',
    description: 'Click a window-relative coordinate by HWND or PID.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hwnd: { type: 'string', description: 'Target HWND, decimal or hex.' },
        pid: { type: 'integer', description: 'Target process ID.' },
        x: { type: 'integer', description: 'X coordinate relative to the window top-left.' },
        y: { type: 'integer', description: 'Y coordinate relative to the window top-left.' }
      },
      required: ['x', 'y']
    }
  },
  {
    name: 'devtools-version',
    description: 'Read the DevTools /json/version endpoint for a port.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        port: { type: 'integer', description: 'Remote debugging port.' }
      },
      required: ['port']
    }
  },
  {
    name: 'eval',
    description: 'Evaluate JavaScript in the first page target on a DevTools port.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        port: { type: 'integer', description: 'Remote debugging port.' },
        js: { type: 'string', description: 'JavaScript expression to evaluate.' },
        timeoutMs: { type: 'integer', description: 'DevTools timeout in milliseconds.' }
      },
      required: ['port', 'js']
    }
  },
  {
    name: 'wait-selector',
    description: 'Wait for a DOM selector to appear on the first page target.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        port: { type: 'integer', description: 'Remote debugging port.' },
        selector: { type: 'string', description: 'CSS selector to wait for.' },
        timeoutMs: { type: 'integer', description: 'Wait timeout in milliseconds.' }
      },
      required: ['port', 'selector']
    }
  },
  {
    name: 'type',
    description: 'Type text into a Chrome window by HWND or PID.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hwnd: { type: 'string', description: 'Target HWND, decimal or hex.' },
        pid: { type: 'integer', description: 'Target process ID.' },
        text: { type: 'string', description: 'Text to type.' }
      },
      required: ['text']
    }
  },
  {
    name: 'key',
    description: 'Send a key or chord to a Chrome window by HWND or PID.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hwnd: { type: 'string', description: 'Target HWND, decimal or hex.' },
        pid: { type: 'integer', description: 'Target process ID.' },
        key: { type: 'string', description: 'Single key name, such as Enter.' },
        keys: { type: 'string', description: 'Key chord, such as Ctrl+L.' }
      }
    }
  },
  {
    name: 'scroll',
    description: 'Scroll the mouse wheel over a Chrome window by HWND or PID.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hwnd: { type: 'string', description: 'Target HWND, decimal or hex.' },
        pid: { type: 'integer', description: 'Target process ID.' },
        delta: { type: 'integer', description: 'Wheel delta, such as -360 or 360.' },
        x: { type: 'integer', description: 'Optional X coordinate relative to the window top-left.' },
        y: { type: 'integer', description: 'Optional Y coordinate relative to the window top-left.' }
      },
      required: ['delta']
    }
  }
];

const TOOL_BY_NAME = new Map(TOOL_SCHEMAS.map((tool) => [tool.name, tool]));

if (require.main === module) {
  if (path.resolve(CLI_PATH).toLowerCase() === path.resolve(__filename).toLowerCase()) {
    console.error('Refusing to bootstrap from the wrapper file itself.');
    process.exit(1);
  }
  if (!path.isAbsolute(CLI_PATH)) {
    console.error(`Unable to resolve CLI path: ${CLI_PATH}`);
    process.exit(1);
  }
  startServer();
}

function startServer() {
  if (!process.stdin || !process.stdout) {
    throw new Error('stdio is required.');
  }

  if (process.stdin.isTTY) {
    console.error('This server is meant to run over MCP stdio, not interactively.');
  }

  if (process.env.CHROME_TOOL_MCP_DEBUG === '1') {
    console.error(`chrome-tool CLI: ${CLI_PATH}`);
  }

  if (!process.env.PATH) {
    console.error('PATH is missing; pwsh must be discoverable to run this server.');
  }

  if (process.env.CHROME_TOOL_MCP_STRICT_PATH === '1') {
    const fs = require('fs');
    if (!fs.existsSync(CLI_PATH)) {
      console.error(`Missing CLI script: ${CLI_PATH}`);
      process.exit(1);
    }
  }

  const state = {
    buffer: Buffer.alloc(0)
  };

  process.stdin.on('data', (chunk) => {
    state.buffer = Buffer.concat([state.buffer, chunk]);
    drainMessages(state);
  });

  process.stdin.on('end', () => {
    process.exit(0);
  });

  process.stdin.resume();
}

function drainMessages(state) {
  while (true) {
    const headerEnd = state.buffer.indexOf('\r\n\r\n');
    if (headerEnd === -1) {
      return;
    }

    const headerText = state.buffer.slice(0, headerEnd).toString('utf8');
    const headers = parseHeaders(headerText);
    const contentLength = Number(headers['content-length']);
    if (!Number.isInteger(contentLength) || contentLength < 0) {
      console.error('Invalid Content-Length header.');
      state.buffer = Buffer.alloc(0);
      return;
    }

    const messageEnd = headerEnd + 4 + contentLength;
    if (state.buffer.length < messageEnd) {
      return;
    }

    const body = state.buffer.slice(headerEnd + 4, messageEnd).toString('utf8');
    state.buffer = state.buffer.slice(messageEnd);
    handleMessage(body);
  }
}

function parseHeaders(headerText) {
  const headers = Object.create(null);
  const lines = headerText.split('\r\n');
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon === -1) {
      continue;
    }
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    headers[key] = value;
  }
  return headers;
}

function handleMessage(text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch (error) {
    sendProtocolError(null, -32700, 'Parse error', { message: error.message });
    return;
  }

  if (!message || typeof message !== 'object') {
    sendProtocolError(null, -32600, 'Invalid Request');
    return;
  }

  if (message.method === 'notifications/initialized') {
    return;
  }

  if (message.method === 'initialize') {
    const protocolVersion = getPath(message, ['params', 'protocolVersion']) || MCP_PROTOCOL_VERSION;
    sendResult(message.id, {
      protocolVersion,
      capabilities: {
        tools: {}
      },
      serverInfo: {
        name: SERVER_NAME,
        version: SERVER_VERSION
      }
    });
    return;
  }

  if (message.method === 'tools/list') {
    sendResult(message.id, {
      tools: TOOL_SCHEMAS
    });
    return;
  }

  if (message.method === 'tools/call') {
    handleToolCall(message).catch((error) => {
      sendToolFailure(message.id, error);
    });
    return;
  }

  if (typeof message.id === 'undefined' || message.id === null) {
    return;
  }

  sendProtocolError(message.id, -32601, `Method not found: ${message.method}`);
}

async function handleToolCall(message) {
  const id = message.id;
  const params = message.params && typeof message.params === 'object' ? message.params : null;
  if (!params) {
    sendProtocolError(id, -32602, 'tools/call requires params.');
    return;
  }

  const toolName = typeof params.name === 'string' ? params.name : '';
  if (!toolName) {
    sendProtocolError(id, -32602, 'tools/call requires a tool name.');
    return;
  }

  if (!TOOL_BY_NAME.has(toolName)) {
    sendProtocolError(id, -32602, `Unknown tool: ${toolName}`);
    return;
  }

  const cliArgs = buildCliArgs(toolName, params.arguments);
  const cliResult = await runCli(toolName, cliArgs);
  if (!cliResult.ok) {
    const errorText = buildCliErrorText(cliResult);
    sendResult(id, {
      content: [{ type: 'text', text: errorText }],
      isError: true
    });
    return;
  }

  sendResult(id, {
    content: [{ type: 'text', text: cliResult.stdout }]
  });
}

function buildCliArgs(toolName, rawArgs) {
  const args = [];
  const input = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  switch (toolName) {
    case 'launch': {
      if (input.useDefaultProfile && input.userDataDir) {
        throw new Error('Pass either useDefaultProfile or userDataDir, not both.');
      }

      appendOption(args, 'url', input.url);
      appendOption(args, 'chrome-path', input.chromePath);
      appendOption(args, 'port', input.port);
      appendOption(args, 'timeout-ms', input.timeoutMs);

      if (input.userDataDir) {
        appendOption(args, 'user-data-dir', input.userDataDir);
      } else if (input.useDefaultProfile) {
        appendOption(args, 'user-data-dir', getDefaultChromeUserDataDir());
      }
      break;
    }
    case 'list':
      break;
    case 'screenshot':
      appendTarget(args, input);
      appendOption(args, 'out', input.out);
      break;
    case 'click':
      appendTarget(args, input);
      appendOption(args, 'x', input.x);
      appendOption(args, 'y', input.y);
      break;
    case 'devtools-version':
      appendOption(args, 'port', input.port);
      break;
    case 'eval':
      appendOption(args, 'port', input.port);
      appendOption(args, 'js', input.js);
      appendOption(args, 'timeout-ms', input.timeoutMs);
      break;
    case 'wait-selector':
      appendOption(args, 'port', input.port);
      appendOption(args, 'selector', input.selector);
      appendOption(args, 'timeout-ms', input.timeoutMs);
      break;
    case 'type':
      appendTarget(args, input);
      appendOption(args, 'text', input.text);
      break;
    case 'key':
      appendTarget(args, input);
      if (typeof input.keys === 'string' && input.keys.length > 0) {
        appendOption(args, 'keys', input.keys);
      } else {
        appendOption(args, 'key', input.key);
      }
      break;
    case 'scroll':
      appendTarget(args, input);
      appendOption(args, 'delta', input.delta);
      if (typeof input.x !== 'undefined' || typeof input.y !== 'undefined') {
        appendOption(args, 'x', input.x);
        appendOption(args, 'y', input.y);
      }
      break;
    default:
      throw new Error(`Unsupported tool: ${toolName}`);
  }

  return args;
}

function appendTarget(args, input) {
  if (typeof input.hwnd !== 'undefined' && input.hwnd !== null && input.hwnd !== '') {
    appendOption(args, 'hwnd', input.hwnd);
    return;
  }
  if (typeof input.pid !== 'undefined' && input.pid !== null && input.pid !== '') {
    appendOption(args, 'pid', input.pid);
    return;
  }
}

function appendOption(args, name, value) {
  if (typeof value === 'undefined' || value === null) {
    return;
  }
  if (typeof value === 'boolean') {
    if (value) {
      args.push(`--${name}`);
    }
    return;
  }
  args.push(`--${name}`);
  args.push(String(value));
}

function getDefaultChromeUserDataDir() {
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData && localAppData.length > 0) {
    return path.join(localAppData, 'Google', 'Chrome', 'User Data');
  }

  const userProfile = process.env.USERPROFILE;
  if (userProfile && userProfile.length > 0) {
    return path.join(userProfile, 'AppData', 'Local', 'Google', 'Chrome', 'User Data');
  }

  throw new Error('Unable to determine the default Chrome user data directory.');
}

function buildCliErrorText(cliResult) {
  const parts = [];
  if (cliResult.stderr) {
    parts.push(cliResult.stderr.trimEnd());
  }
  if (cliResult.stdout && cliResult.stdout.trim().length > 0) {
    parts.push(cliResult.stdout.trimEnd());
  }
  if (parts.length === 0 && cliResult.error && cliResult.error.message) {
    parts.push(cliResult.error.message);
  }
  if (parts.length === 0) {
    parts.push(`Command failed with exit code ${cliResult.exitCode}.`);
  } else if (typeof cliResult.exitCode === 'number') {
    parts.push(`Exit code: ${cliResult.exitCode}.`);
  }
  return parts.join('\n');
}

function runCli(toolName, cliArgs) {
  return new Promise((resolve) => {
    const child = spawn('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', CLI_PATH, toolName, ...cliArgs], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    child.on('error', (error) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({
        ok: false,
        exitCode: null,
        stdout,
        stderr: stderr + error.message,
        error
      });
    });

    child.on('close', (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({
        ok: code === 0,
        exitCode: code,
        signal,
        stdout,
        stderr
      });
    });
  });
}

function sendResult(id, result) {
  sendMessage({
    jsonrpc: '2.0',
    id,
    result
  });
}

function sendProtocolError(id, code, message, data) {
  const error = { code, message };
  if (typeof data !== 'undefined') {
    error.data = data;
  }
  sendMessage({
    jsonrpc: '2.0',
    id,
    error
  });
}

function sendToolFailure(id, error) {
  sendResult(id, {
    content: [{
      type: 'text',
      text: error && error.stack ? error.stack : String(error)
    }],
    isError: true
  });
}

function sendMessage(message) {
  const json = JSON.stringify(message);
  const body = Buffer.from(json, 'utf8');
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
  process.stdout.write(Buffer.concat([header, body]));
}

function getPath(input, parts) {
  let current = input;
  for (const part of parts) {
    if (!current || typeof current !== 'object' || !(part in current)) {
      return undefined;
    }
    current = current[part];
  }
  return current;
}
