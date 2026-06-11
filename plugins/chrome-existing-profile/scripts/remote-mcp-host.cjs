#!/usr/bin/env node
'use strict';

const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 37676;
const SERVER_PATH = path.resolve(__dirname, '..', 'server.cjs');

const host = process.env.CHROME_EXISTING_PROFILE_REMOTE_HOST || DEFAULT_HOST;
const port = parsePort(process.env.CHROME_EXISTING_PROFILE_REMOTE_PORT || String(DEFAULT_PORT));
const token = process.env.CHROME_EXISTING_PROFILE_REMOTE_TOKEN || '';
const allowlist = parseAllowlist(process.env.CHROME_EXISTING_PROFILE_REMOTE_ALLOWLIST || '');
const nodePath = process.execPath;

if (!token) {
  console.error('Set CHROME_EXISTING_PROFILE_REMOTE_TOKEN before starting the remote MCP host.');
  process.exit(1);
}

if (!isLoopbackHost(host) && allowlist.length === 0) {
  console.error('Set CHROME_EXISTING_PROFILE_REMOTE_ALLOWLIST when binding to a non-loopback host.');
  process.exit(1);
}

const server = net.createServer((socket) => {
  const remoteAddress = normalizeAddress(socket.remoteAddress || '');
  if (!isAllowed(remoteAddress, allowlist)) {
    console.error(`Rejected remote MCP client from ${remoteAddress || 'unknown'}.`);
    socket.destroy();
    return;
  }

  authenticateThenProxy(socket).catch((error) => {
    if (error && error.message === 'Remote MCP client disconnected before auth.') {
      return;
    }
    console.error(error && error.stack ? error.stack : String(error));
    socket.destroy();
  });
});

server.on('error', (error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});

server.listen(port, host, () => {
  const address = server.address();
  console.error(`chrome-existing-profile remote MCP host listening on ${address.address}:${address.port}`);
});

async function authenticateThenProxy(socket) {
  socket.setTimeout(10000);

  const firstLine = await readFirstLine(socket);
  let auth;
  try {
    auth = JSON.parse(firstLine);
  } catch {
    throw new Error('Remote MCP client sent invalid auth JSON.');
  }

  if (!auth || auth.protocol !== 'chrome-existing-profile-remote-mcp-v1' || auth.token !== token) {
    throw new Error('Remote MCP client authentication failed.');
  }

  socket.setTimeout(0);
  socket.write(`${JSON.stringify({ ok: true })}\n`);

  const child = spawn(nodePath, [SERVER_PATH], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true
  });

  child.on('error', (error) => {
    console.error(error && error.stack ? error.stack : String(error));
    socket.destroy();
  });

  child.on('exit', () => {
    socket.end();
  });

  socket.on('close', () => {
    child.kill();
  });

  socket.pipe(child.stdin);
  child.stdout.pipe(socket);
}

function readFirstLine(socket) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);

    function cleanup() {
      socket.off('data', onData);
      socket.off('timeout', onTimeout);
      socket.off('error', onError);
      socket.off('close', onClose);
    }

    function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 8192) {
        cleanup();
        reject(new Error('Remote MCP auth line is too large.'));
        return;
      }

      const newlineIndex = buffer.indexOf(0x0a);
      if (newlineIndex === -1) {
        return;
      }

      const line = buffer.slice(0, newlineIndex).toString('utf8').trim();
      const rest = buffer.slice(newlineIndex + 1);
      cleanup();
      if (rest.length > 0) {
        socket.unshift(rest);
      }
      resolve(line);
    }

    function onTimeout() {
      cleanup();
      reject(new Error('Remote MCP client did not authenticate before timeout.'));
    }

    function onError(error) {
      cleanup();
      reject(error);
    }

    function onClose() {
      cleanup();
      reject(new Error('Remote MCP client disconnected before auth.'));
    }

    socket.on('data', onData);
    socket.on('timeout', onTimeout);
    socket.on('error', onError);
    socket.on('close', onClose);
  });
}

function parsePort(value) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid port: ${value}`);
  }
  return parsed;
}

function parseAllowlist(value) {
  return value.split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((entry) => {
      if (entry.includes('/')) {
        const [address, bits] = entry.split('/');
        return { type: 'cidr', address: normalizeAddress(address), bits: Number.parseInt(bits, 10) };
      }
      return { type: 'exact', address: normalizeAddress(entry) };
    });
}

function isAllowed(address, entries) {
  if (isLoopbackAddress(address)) {
    return true;
  }
  return entries.some((entry) => {
    if (entry.type === 'exact') {
      return entry.address === address;
    }
    return isIpv4CidrMatch(address, entry.address, entry.bits);
  });
}

function normalizeAddress(address) {
  if (address.startsWith('::ffff:')) {
    return address.slice('::ffff:'.length);
  }
  return address;
}

function isLoopbackHost(value) {
  return value === 'localhost' || isLoopbackAddress(normalizeAddress(value));
}

function isLoopbackAddress(address) {
  return address === '127.0.0.1' || address === '::1';
}

function isIpv4CidrMatch(address, baseAddress, bits) {
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) {
    return false;
  }
  const addressInt = ipv4ToInt(address);
  const baseInt = ipv4ToInt(baseAddress);
  if (addressInt === null || baseInt === null) {
    return false;
  }
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (addressInt & mask) === (baseInt & mask);
}

function ipv4ToInt(address) {
  const parts = address.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}
