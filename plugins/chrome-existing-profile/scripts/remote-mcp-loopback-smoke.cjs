#!/usr/bin/env node
'use strict';

const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const hostScript = path.resolve(__dirname, 'remote-mcp-host.cjs');
const clientScript = path.resolve(__dirname, 'remote-mcp-client.cjs');
const token = `smoke-${Date.now()}`;

main().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});

async function main() {
  const port = await getFreePort();
  const env = {
    ...process.env,
    CHROME_EXISTING_PROFILE_REMOTE_HOST: '127.0.0.1',
    CHROME_EXISTING_PROFILE_REMOTE_PORT: String(port),
    CHROME_EXISTING_PROFILE_REMOTE_TOKEN: token
  };

  const host = spawn(process.execPath, [hostScript], {
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true
  });

  try {
    await waitForHostStderr(host, 'listening', 5000);
    const client = spawn(process.execPath, [clientScript], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });

    const message = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'remote-mcp-loopback-smoke', version: '0.1.0' }
      }
    });
    client.stdin.write(`Content-Length: ${Buffer.byteLength(message, 'utf8')}\r\n\r\n${message}`);

    const response = await readMcpResponse(client.stdout, 5000);
    client.kill();

    if (!response || !response.result || !response.result.serverInfo) {
      throw new Error(`Unexpected initialize response: ${JSON.stringify(response)}`);
    }
    if (response.result.serverInfo.name !== 'chrome-existing-profile') {
      throw new Error(`Unexpected server name: ${response.result.serverInfo.name}`);
    }

    console.log(JSON.stringify({ ok: true, port, serverInfo: response.result.serverInfo }, null, 2));
  } finally {
    host.kill();
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function waitForHostStderr(child, needle, timeoutMs) {
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for host stderr to include ${needle}. Saw: ${text}`));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      child.stderr.off('data', onData);
      child.off('exit', onExit);
    }

    function onData(chunk) {
      text += chunk.toString('utf8');
      if (text.includes(needle)) {
        cleanup();
        resolve();
      }
    }

    function onExit(code) {
      cleanup();
      reject(new Error(`Host exited before readiness with code ${code}. Stderr: ${text}`));
    }

    child.stderr.on('data', onData);
    child.on('exit', onExit);
  });
}

function readMcpResponse(stream, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for MCP response.'));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      stream.off('data', onData);
    }

    function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        return;
      }

      const header = buffer.slice(0, headerEnd).toString('utf8');
      const match = /^Content-Length:\s*(\d+)/im.exec(header);
      if (!match) {
        cleanup();
        reject(new Error(`Missing Content-Length in response header: ${header}`));
        return;
      }

      const contentLength = Number.parseInt(match[1], 10);
      const bodyStart = headerEnd + 4;
      const bodyEnd = bodyStart + contentLength;
      if (buffer.length < bodyEnd) {
        return;
      }

      cleanup();
      resolve(JSON.parse(buffer.slice(bodyStart, bodyEnd).toString('utf8')));
    }

    stream.on('data', onData);
  });
}
