#!/usr/bin/env node
'use strict';

const net = require('node:net');
const { spawn } = require('node:child_process');

const host = process.env.CHROME_EXISTING_PROFILE_REMOTE_HOST;
const port = parsePort(process.env.CHROME_EXISTING_PROFILE_REMOTE_PORT || '37676');
const token = process.env.CHROME_EXISTING_PROFILE_REMOTE_TOKEN || '';
const sshHost = process.env.CHROME_EXISTING_PROFILE_REMOTE_SSH_HOST || '';
const sshCommand = process.env.CHROME_EXISTING_PROFILE_REMOTE_SSH_START_COMMAND ||
  'pwsh -NoProfile -File ./plugins/chrome-existing-profile/scripts/start-remote-mcp-host.ps1';
const autoTunnel = process.env.CHROME_EXISTING_PROFILE_REMOTE_AUTO_TUNNEL !== '0';

if (!host) {
  console.error('Set CHROME_EXISTING_PROFILE_REMOTE_HOST to the Windows machine IP or hostname.');
  process.exit(1);
}

if (!token) {
  console.error('Set CHROME_EXISTING_PROFILE_REMOTE_TOKEN to the token configured on the Windows host.');
  process.exit(1);
}

let tunnelProcess = null;

main().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});

async function main() {
  if (sshHost) {
    await runSshStartCommand();
    if (autoTunnel && isLoopbackHost(host) && !(await canConnect(host, port, 500))) {
      tunnelProcess = startSshTunnel();
      await waitForPort(host, port, 10000);
    }
  }

  const socket = net.createConnection({ host, port });
  let authenticated = false;
  let authBuffer = Buffer.alloc(0);
  const authTimer = setTimeout(() => {
    console.error('Timed out waiting for remote MCP host auth response.');
    cleanupAndExit(1, socket);
  }, 15000);

  socket.on('connect', () => {
    socket.write(`${JSON.stringify({
      protocol: 'chrome-existing-profile-remote-mcp-v1',
      token
    })}\n`);
  });

  socket.on('data', (chunk) => {
    if (authenticated) {
      process.stdout.write(chunk);
      return;
    }

    authBuffer = Buffer.concat([authBuffer, chunk]);
    const newlineIndex = authBuffer.indexOf(0x0a);
    if (newlineIndex === -1) {
      return;
    }

    const line = authBuffer.slice(0, newlineIndex).toString('utf8').trim();
    const rest = authBuffer.slice(newlineIndex + 1);
    let auth;
    try {
      auth = JSON.parse(line);
    } catch {
      console.error('Remote MCP host sent invalid auth response.');
      cleanupAndExit(1, socket);
      return;
    }

    if (!auth || auth.ok !== true) {
      console.error('Remote MCP host rejected authentication.');
      cleanupAndExit(1, socket);
      return;
    }

    clearTimeout(authTimer);
    authenticated = true;
    if (rest.length > 0) {
      process.stdout.write(rest);
    }
    process.stdin.pipe(socket);
  });

  socket.on('error', (error) => {
    console.error(error && error.stack ? error.stack : String(error));
    cleanupAndExit(1, socket);
  });

  socket.on('close', () => {
    cleanupAndExit(0, socket);
  });

  process.stdin.on('end', () => {
    socket.end();
  });

  process.on('exit', () => {
    stopTunnel();
  });
}

function runSshStartCommand() {
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', [sshHost, sshCommand], {
      stdio: ['ignore', 'ignore', 'pipe']
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`SSH start command failed with code ${code}: ${stderr.trim()}`));
    });
  });
}

function startSshTunnel() {
  return spawn('ssh', [
    '-N',
    '-L',
    `${port}:127.0.0.1:${port}`,
    sshHost
  ], {
    stdio: ['ignore', 'ignore', 'pipe']
  });
}

async function waitForPort(hostName, portNumber, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await canConnect(hostName, portNumber, 500)) {
      return;
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for SSH tunnel on ${hostName}:${portNumber}.`);
}

function canConnect(hostName, portNumber, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: hostName, port: portNumber });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, timeoutMs);
    socket.on('connect', () => {
      clearTimeout(timer);
      socket.end();
      resolve(true);
    });
    socket.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

function isLoopbackHost(value) {
  return value === '127.0.0.1' || value === 'localhost' || value === '::1';
}

function cleanupAndExit(code, socket) {
  try {
    socket.destroy();
  } catch {}
  stopTunnel();
  process.exit(code);
}

function stopTunnel() {
  if (tunnelProcess && !tunnelProcess.killed) {
    tunnelProcess.kill();
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parsePort(value) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid port: ${value}`);
  }
  return parsed;
}
