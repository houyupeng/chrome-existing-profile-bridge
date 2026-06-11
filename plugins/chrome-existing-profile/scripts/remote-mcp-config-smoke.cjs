#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const configPath = process.env.CHROME_EXISTING_PROFILE_REMOTE_CONFIG ||
  path.resolve(__dirname, 'remote-mcp-host.local.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const host = config.host === '0.0.0.0' ? '127.0.0.1' : (config.host || '127.0.0.1');
const port = Number.parseInt(String(config.port || 37676), 10);
const token = config.token;

if (!token) {
  throw new Error(`Missing token in ${configPath}`);
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});

async function main() {
  const socket = net.createConnection({ host, port });
  const response = await new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for configured remote MCP smoke response.'));
    }, 5000);

    function cleanup() {
      clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    }

    function onConnect() {
      socket.write(`${JSON.stringify({
        protocol: 'chrome-existing-profile-remote-mcp-v1',
        token
      })}\n`);
    }

    function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      const authEnd = buffer.indexOf(0x0a);
      if (authEnd === -1) {
        return;
      }

      const auth = JSON.parse(buffer.slice(0, authEnd).toString('utf8'));
      if (!auth || auth.ok !== true) {
        cleanup();
        reject(new Error(`Auth failed: ${JSON.stringify(auth)}`));
        return;
      }

      const rest = buffer.slice(authEnd + 1);
      socket.off('data', onData);
      socket.on('data', onMcpData);
      buffer = rest;
      writeInitialize(socket);
      if (buffer.length > 0) {
        onMcpData(Buffer.alloc(0));
      }
    }

    function onMcpData(chunk) {
      if (chunk.length > 0) {
        buffer = Buffer.concat([buffer, chunk]);
      }
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        return;
      }
      const header = buffer.slice(0, headerEnd).toString('utf8');
      const match = /^Content-Length:\s*(\d+)/im.exec(header);
      if (!match) {
        cleanup();
        reject(new Error(`Missing Content-Length in response: ${header}`));
        return;
      }
      const length = Number.parseInt(match[1], 10);
      const bodyStart = headerEnd + 4;
      const bodyEnd = bodyStart + length;
      if (buffer.length < bodyEnd) {
        return;
      }
      cleanup();
      resolve(JSON.parse(buffer.slice(bodyStart, bodyEnd).toString('utf8')));
    }

    function onError(error) {
      cleanup();
      reject(error);
    }

    function onClose() {
      cleanup();
      reject(new Error('Remote MCP socket closed before response.'));
    }

    socket.on('connect', onConnect);
    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
  });

  socket.end();
  if (!response.result || !response.result.serverInfo) {
    throw new Error(`Unexpected initialize response: ${JSON.stringify(response)}`);
  }
  console.log(JSON.stringify({ ok: true, serverInfo: response.result.serverInfo }, null, 2));
}

function writeInitialize(socket) {
  const message = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'remote-mcp-config-smoke', version: '0.1.0' }
    }
  });
  socket.write(`Content-Length: ${Buffer.byteLength(message, 'utf8')}\r\n\r\n${message}`);
}
