'use strict';

const { spawn } = require('child_process');
const path = require('path');

const SERVER_PATH = path.join(__dirname, 'chrome-tool-mcp.cjs');
const EXPECTED_TOOLS = [
  'launch',
  'list',
  'screenshot',
  'click',
  'devtools-version',
  'eval',
  'wait-selector',
  'type',
  'key',
  'scroll'
];

async function main() {
  const child = spawn(process.execPath, [SERVER_PATH], {
    stdio: ['pipe', 'pipe', 'inherit']
  });

  const rpc = createRpcClient(child);

  const initResponse = await rpc.request('initialize', {
    protocolVersion: '2024-11-05',
    clientInfo: {
      name: 'chrome-tool-mcp-smoke-test',
      version: '0.0.0'
    },
    capabilities: {}
  });

  if (!initResponse.result || initResponse.result.serverInfo.name !== 'chrome-tool-mcp') {
    throw new Error('initialize did not return the expected serverInfo.');
  }

  const listResponse = await rpc.request('tools/list', {});
  const tools = Array.isArray(listResponse.result && listResponse.result.tools) ? listResponse.result.tools : [];
  const names = new Set(tools.map((tool) => tool.name));
  for (const toolName of EXPECTED_TOOLS) {
    if (!names.has(toolName)) {
      throw new Error(`Missing tool from tools/list: ${toolName}`);
    }
  }

  await rpc.notify('notifications/initialized', {});
  await rpc.close();
  console.log('MCP smoke test passed.');
}

function createRpcClient(child) {
  let nextId = 1;
  let buffer = Buffer.alloc(0);
  const pending = new Map();

  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    drain();
  });

  child.on('exit', (code) => {
    for (const pendingItem of pending.values()) {
      pendingItem.reject(new Error(`Server exited early with code ${code}.`));
    }
    pending.clear();
  });

  function drain() {
    while (true) {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        return;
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
        throw new Error('Invalid response Content-Length.');
      }

      const messageEnd = headerEnd + 4 + contentLength;
      if (buffer.length < messageEnd) {
        return;
      }

      const body = buffer.slice(headerEnd + 4, messageEnd).toString('utf8');
      buffer = buffer.slice(messageEnd);
      const message = JSON.parse(body);
      if (Object.prototype.hasOwnProperty.call(message, 'id') && pending.has(message.id)) {
        pending.get(message.id).resolve(message);
        pending.delete(message.id);
      }
    }
  }

  function writeMessage(message) {
    const json = JSON.stringify(message);
    const body = Buffer.from(json, 'utf8');
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
    child.stdin.write(Buffer.concat([header, body]));
  }

  return {
    request(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        writeMessage({
          jsonrpc: '2.0',
          id,
          method,
          params
        });
      });
    },
    notify(method, params) {
      writeMessage({
        jsonrpc: '2.0',
        method,
        params
      });
      return Promise.resolve();
    },
    close() {
      child.stdin.end();
      return new Promise((resolve) => child.once('close', resolve));
    }
  };
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exitCode = 1;
});

