#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const workerPath = path.resolve(__dirname, '..', 'extension', 'service_worker.js');
const source = fs.readFileSync(workerPath, 'utf8');

const state = {
  currentWindowId: 1,
  nextWindowId: 10,
  nextTabId: 100,
  storage: {},
  windows: new Map([[1, { id: 1, focused: true }]]),
  tabs: [],
  createdWindowIds: []
};

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function simplifyTab(tab) {
  return {
    id: tab.id,
    windowId: tab.windowId,
    active: Boolean(tab.active),
    title: tab.title || '',
    url: tab.url || ''
  };
}

function createTab({ url, active, windowId }) {
  const targetWindowId = windowId || state.currentWindowId;
  const tab = {
    id: state.nextTabId++,
    windowId: targetWindowId,
    active: active !== false,
    title: '',
    url: url || ''
  };
  if (tab.active) {
    for (const existing of state.tabs) {
      if (existing.windowId === targetWindowId) {
        existing.active = false;
      }
    }
  }
  state.tabs.push(tab);
  return Promise.resolve(simplifyTab(tab));
}

const chrome = {
  runtime: {
    getManifest() {
      return { version: '0.1.0-test' };
    },
    connectNative() {
      return {
        onMessage: { addListener() {} },
        onDisconnect: { addListener() {} },
        postMessage() {}
      };
    },
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
    lastError: null
  },
  alarms: {
    create() {},
    onAlarm: { addListener() {} }
  },
  storage: {
    session: {
      async get(key) {
        return { [key]: state.storage[key] };
      },
      async set(values) {
        Object.assign(state.storage, values);
      },
      async remove(key) {
        delete state.storage[key];
      }
    }
  },
  windows: {
    async create({ url, focused }) {
      const id = state.nextWindowId++;
      state.createdWindowIds.push(id);
      state.windows.set(id, { id, focused: Boolean(focused) });
      await createTab({ url, active: true, windowId: id });
      return { id, focused: Boolean(focused) };
    },
    async get(id) {
      if (!state.windows.has(id)) {
        throw new Error(`Missing window ${id}`);
      }
      return state.windows.get(id);
    },
    async update(id, updates) {
      const windowInfo = await this.get(id);
      Object.assign(windowInfo, updates);
      return windowInfo;
    }
  },
  tabs: {
    create: createTab,
    async query(query) {
      let result = state.tabs.slice();
      if (query && query.currentWindow) {
        result = result.filter((tab) => tab.windowId === state.currentWindowId);
      }
      if (query && Number.isInteger(query.windowId)) {
        result = result.filter((tab) => tab.windowId === query.windowId);
      }
      if (query && query.active === true) {
        result = result.filter((tab) => tab.active);
      }
      return result.map(simplifyTab);
    }
  },
  debugger: {
    async attach() {},
    async detach() {},
    async sendCommand() {
      return {};
    }
  }
};

const context = {
  chrome,
  console,
  setTimeout() {
    return 1;
  },
  clearTimeout() {}
};

vm.createContext(context);
vm.runInContext(source, context, { filename: workerPath });

(async () => {
  const [first, second] = await Promise.all([
    context.openTab({ url: 'https://example.com/first' }),
    context.openTab({ url: 'https://example.com/second' })
  ]);
  assert(state.createdWindowIds.length === 1, 'concurrent managed opens should create one window');
  assert(first.tab.windowId === second.tab.windowId, 'concurrent managed opens should share a window');

  const third = await context.openTab({ url: 'https://example.com/third' });
  assert(third.tab.windowId === first.tab.windowId, 'later managed open should reuse the managed window');

  const current = await context.openTab({ url: 'https://example.com/current', windowPolicy: 'current' });
  assert(current.tab.windowId === state.currentWindowId, 'current policy should use the current manual window');

  const fresh = await context.openTab({ url: 'https://example.com/new', windowPolicy: 'new' });
  assert(fresh.tab.windowId !== first.tab.windowId, 'new policy should create a different window');
  const afterFresh = await context.openTab({ url: 'https://example.com/after-new' });
  assert(afterFresh.tab.windowId === fresh.tab.windowId, 'managed open should reuse the latest new policy window');

  const managedTabs = await context.queryTabsForPayload({ managedWindow: true });
  assert(managedTabs.every((tab) => tab.windowId === fresh.tab.windowId), 'managedWindow query should stay in managed window');

  console.log(JSON.stringify({
    ok: true,
    checked: [
      'concurrent managed opens share one window',
      'managed opens reuse the remembered window',
      'current policy stays in current window',
      'new policy resets the managed window',
      'managedWindow query restricts tab lookup'
    ]
  }));
})().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});
