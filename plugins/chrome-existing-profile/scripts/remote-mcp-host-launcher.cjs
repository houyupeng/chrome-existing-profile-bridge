#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const configPath = process.env.CHROME_EXISTING_PROFILE_REMOTE_CONFIG ||
  path.resolve(__dirname, 'remote-mcp-host.local.json');

if (!fs.existsSync(configPath)) {
  console.error(`Missing local config: ${configPath}`);
  process.exit(1);
}

let config;
try {
  config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} catch (error) {
  console.error(`Unable to read local config ${configPath}: ${error.message}`);
  process.exit(1);
}

setDefaultEnv('CHROME_EXISTING_PROFILE_REMOTE_TOKEN', config.token);
setDefaultEnv('CHROME_EXISTING_PROFILE_REMOTE_HOST', config.host || '127.0.0.1');
setDefaultEnv('CHROME_EXISTING_PROFILE_REMOTE_PORT', String(config.port || 37676));
setDefaultEnv('CHROME_EXISTING_PROFILE_REMOTE_ALLOWLIST', config.allowlist || '');

require('./remote-mcp-host.cjs');

function setDefaultEnv(name, value) {
  if (!process.env[name] && value) {
    process.env[name] = String(value);
  }
}
