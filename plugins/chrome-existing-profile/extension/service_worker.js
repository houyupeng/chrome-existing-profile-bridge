const NATIVE_HOST_NAME = 'com.codex.chrome_existing_profile';
const BRIDGE_CLIENT_ID = 'primary';
const RECONNECT_DELAY_MS = 1500;
const MANAGED_WINDOW_STORAGE_KEY = 'chromeExistingProfileManagedWindowId';

let bridgeRunning = false;
let nativePort = null;
let reconnectTimer = null;
let managedOpenQueue = Promise.resolve();

chrome.runtime.onInstalled.addListener(() => {
  ensureBridgeLoop();
  chrome.alarms.create('chrome-existing-profile-bridge', { periodInMinutes: 1 });
});

chrome.runtime.onStartup.addListener(() => {
  ensureBridgeLoop();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === 'chrome-existing-profile-bridge') {
    ensureBridgeLoop();
  }
});

ensureBridgeLoop();

function ensureBridgeLoop() {
  if (bridgeRunning) {
    return;
  }
  bridgeRunning = true;
  runBridgeLoop().finally(() => {
    bridgeRunning = false;
  });
}

async function runBridgeLoop() {
  try {
    await connectNativeHost();
  } catch (error) {
    console.warn('chrome-existing-profile native host connect error', error);
    scheduleReconnect();
  }
}

async function connectNativeHost() {
  if (nativePort) {
    return;
  }
  nativePort = chrome.runtime.connectNative(NATIVE_HOST_NAME);
  nativePort.onMessage.addListener(handleNativeHostMessage);
  nativePort.onDisconnect.addListener(handleNativeHostDisconnect);
  nativePort.postMessage({
    type: 'hello',
    clientId: BRIDGE_CLIENT_ID,
    extensionVersion: chrome.runtime.getManifest().version,
    browser: 'chrome'
  });
}

function handleNativeHostDisconnect() {
  if (chrome.runtime.lastError) {
    console.warn('chrome-existing-profile native host disconnect', chrome.runtime.lastError.message);
  }
  nativePort = null;
  scheduleReconnect();
}

function scheduleReconnect() {
  if (reconnectTimer) {
    return;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    ensureBridgeLoop();
  }, RECONNECT_DELAY_MS);
}

async function handleNativeHostMessage(message) {
  if (!message || message.type !== 'command') {
    return;
  }

  try {
    let result;
    switch (message.commandType) {
      case 'listTabs':
        result = await listTabs(message.payload || {});
        break;
      case 'openTab':
        result = await openTab(message.payload || {});
        break;
      case 'closeTabs':
        result = await closeTabs(message.payload || {});
        break;
      case 'resolveTab':
        result = await resolveTab(message.payload || {});
        break;
      case 'readHtml':
        result = await readHtmlFromTab(message.payload || {});
        break;
      case 'saveHtmlToTemp':
        result = await readHtmlForTempSave(message.payload || {});
        break;
      case 'eval':
        result = await evalInTab(message.payload || {});
        break;
      case 'snapshot':
        result = await readSnapshotData(message.payload || {});
        break;
      case 'captureScreenshot':
        result = await captureScreenshotInTab(message.payload || {});
        break;
      case 'waitSelector':
        result = await waitSelectorInTab(message.payload || {});
        break;
      case 'typeText':
        result = await typeTextInTab(message.payload || {});
        break;
      case 'dispatchKey':
        result = await dispatchKeyInTab(message.payload || {});
        break;
      case 'mouseMove':
        result = await mouseMoveInTab(message.payload || {});
        break;
      case 'mouseClick':
        result = await mouseClickInTab(message.payload || {});
        break;
      case 'mouseWheel':
        result = await mouseWheelInTab(message.payload || {});
        break;
      case 'showVirtualCursor':
        result = await showVirtualCursorInTab(message.payload || {});
        break;
      case 'hideVirtualCursor':
        result = await hideVirtualCursorInTab(message.payload || {});
        break;
      case 'focusWindow':
        result = await focusWindowForDiagnostics(message.payload || {});
        break;
      default:
        throw new Error(`Unknown native host command: ${message.commandType}`);
    }
    nativePort && nativePort.postMessage({
      type: 'response',
      clientId: BRIDGE_CLIENT_ID,
      requestId: message.requestId,
      ok: true,
      result: result
    });
  } catch (error) {
    nativePort && nativePort.postMessage({
      type: 'response',
      clientId: BRIDGE_CLIENT_ID,
      requestId: message.requestId,
      ok: false,
      error: error && error.message ? error.message : String(error)
    });
  }
}

async function listTabs(payload) {
  const tabs = await queryTabsForPayload(payload);
  const filtered = filterTabs(tabs, payload || {});
  const limit = normalizeNumber(payload.limit, 0, 0, 1000);
  const finalTabs = limit > 0 ? filtered.slice(0, limit) : filtered;
  const windowInfoMap = await buildWindowInfoMap(finalTabs.map((tab) => tab.windowId));
  return {
    ok: true,
    tabs: finalTabs.map((tab) => simplifyTab(tab, windowInfoMap))
  };
}

async function openTab(payload) {
  if (Number.isInteger(payload.windowId)) {
    const tab = await chrome.tabs.create({
      url: payload.url,
      active: payload.active !== false,
      windowId: payload.windowId
    });
    return { ok: true, tab: simplifyTab(tab), windowPolicy: 'explicit' };
  }

  const windowPolicy = normalizeWindowPolicy(payload.windowPolicy);
  if (windowPolicy === 'current') {
    const tab = await chrome.tabs.create({
      url: payload.url,
      active: payload.active !== false
    });
    return { ok: true, tab: simplifyTab(tab), windowPolicy };
  }

  if (windowPolicy === 'new') {
    const created = await chrome.windows.create({
      url: payload.url,
      focused: payload.active !== false
    });
    await rememberManagedWindowId(created.id);
    const [tab] = await chrome.tabs.query({ windowId: created.id, active: true });
    return { ok: true, tab: tab ? simplifyTab(tab) : null, windowPolicy, managedWindowId: created.id };
  }

  return openInManagedWindow(payload, windowPolicy);
}

async function openInManagedWindow(payload, windowPolicy) {
  const run = managedOpenQueue.then(
    () => openInManagedWindowLocked(payload, windowPolicy),
    () => openInManagedWindowLocked(payload, windowPolicy)
  );
  managedOpenQueue = run.catch(() => {});
  return run;
}

async function openInManagedWindowLocked(payload, windowPolicy) {
  const managedWindowId = await resolveManagedWindowId();
  if (managedWindowId) {
    const tab = await chrome.tabs.create({
      url: payload.url,
      active: payload.active !== false,
      windowId: managedWindowId
    });
    return { ok: true, tab: simplifyTab(tab), windowPolicy, managedWindowId };
  }

  const created = await chrome.windows.create({
    url: payload.url,
    focused: payload.active !== false
  });
  await rememberManagedWindowId(created.id);
  const [tab] = await chrome.tabs.query({ windowId: created.id, active: true });
  return {
    ok: true,
    tab: tab ? simplifyTab(tab) : null,
    windowPolicy,
    managedWindowId: created.id
  };
}

function normalizeWindowPolicy(value) {
  if (value === 'new' || value === 'current') {
    return value;
  }
  return 'managed';
}

async function resolveManagedWindowId() {
  const stored = await chrome.storage.session.get(MANAGED_WINDOW_STORAGE_KEY);
  const windowId = stored && stored[MANAGED_WINDOW_STORAGE_KEY];
  if (!Number.isInteger(windowId)) {
    return null;
  }

  try {
    await chrome.windows.get(windowId);
    return windowId;
  } catch (error) {
    await chrome.storage.session.remove(MANAGED_WINDOW_STORAGE_KEY);
    return null;
  }
}

async function rememberManagedWindowId(windowId) {
  if (Number.isInteger(windowId)) {
    await chrome.storage.session.set({ [MANAGED_WINDOW_STORAGE_KEY]: windowId });
  }
}

async function closeTabs(payload) {
  const ids = Array.isArray(payload.tabIds)
    ? payload.tabIds
    : (Number.isInteger(payload.tabId) ? [payload.tabId] : []);

  const tabIds = ids
    .map((value) => Number.parseInt(String(value), 10))
    .filter((value) => Number.isInteger(value) && value > 0);

  if (tabIds.length === 0) {
    throw new Error('Missing tabIds.');
  }

  const tabs = await chrome.tabs.query({});
  const existingTabs = tabs.filter((tab) => tabIds.includes(tab.id));
  const foundIds = existingTabs.map((tab) => tab.id);
  const missingIds = tabIds.filter((tabId) => !foundIds.includes(tabId));

  if (foundIds.length > 0) {
    await chrome.tabs.remove(foundIds);
  }

  return {
    ok: true,
    closedTabIds: foundIds,
    missingTabIds: missingIds
  };
}

async function resolveTab(payload) {
  const tabs = await queryTabsForPayload(payload);
  const selection = selectTargetTab(tabs, payload || {});
  if (selection.kind === 'resolved') {
    return {
      ok: true,
      resolved: true,
      tab: simplifyTab(selection.tab)
    };
  }
  if (selection.kind === 'ambiguous') {
    const limit = normalizeNumber(payload.limit, 5, 1, 50);
    return {
      ok: true,
      resolved: false,
      reason: 'ambiguous_tab_match',
      candidates: selection.candidates.slice(0, limit).map(simplifyTab),
      totalCandidates: selection.candidates.length
    };
  }
  return {
    ok: true,
    resolved: false,
    reason: 'no_matching_tab',
    candidates: []
  };
}

async function readHtmlFromTab(payload) {
  const capture = await captureTabHtml(payload);
  const maxChars = normalizeNumber(payload.maxChars, 120000, 1000, 2000000);
  const previewChars = normalizeNumber(payload.previewChars, 2000, 200, 20000);
  const includeHtmlWhenUnderLimit = payload.includeHtmlWhenUnderLimit !== false;
  const exceedsLimit = capture.stats.charCount > maxChars;

  return {
    ok: true,
    tab: capture.tab,
    stats: {
      charCount: capture.stats.charCount,
      lineCount: capture.stats.lineCount,
      byteCount: capture.stats.byteCount,
      maxChars,
      exceedsLimit
    },
    analysisHint: exceedsLimit ? 'html_too_large_consider_separate_thread' : 'html_within_limit',
    htmlIncluded: includeHtmlWhenUnderLimit && !exceedsLimit,
    preview: capture.html.slice(0, previewChars),
    html: includeHtmlWhenUnderLimit && !exceedsLimit ? capture.html : null
  };
}

async function readHtmlForTempSave(payload) {
  const capture = await captureTabHtml(payload);
  const previewChars = normalizeNumber(payload.previewChars, 4000, 200, 50000);
  return {
    ok: true,
    tab: capture.tab,
    capturedAt: capture.capturedAt,
    stats: capture.stats,
    preview: capture.html.slice(0, previewChars),
    analysisHint: capture.stats.charCount > 120000 ? 'html_saved_to_temp_recommended' : 'html_ready_for_inline_processing',
    html: capture.html
  };
}

async function readSnapshotData(payload) {
  const capture = await captureTabHtml(payload);
  const previewChars = normalizeNumber(payload.previewChars, 4000, 200, 50000);
  return {
    ok: true,
    tab: capture.tab,
    capturedAt: capture.capturedAt,
    stats: capture.stats,
    preview: capture.html.slice(0, previewChars),
    html: capture.html,
    snapshotContext: {
      windowId: capture.tab.windowId,
      tabActive: capture.tab.active,
      screenshotScope: 'active_window'
    }
  };
}

async function evalInTab(payload) {
  if (!payload.expression) {
    throw new Error('Missing expression.');
  }
  const tabs = await queryTabsForPayload(payload);
  const tab = resolveTargetTab(tabs, payload);
  const evaluation = await withDebugger(tab.id, async (debuggee) => {
    return chrome.debugger.sendCommand(debuggee, 'Runtime.evaluate', {
      expression: String(payload.expression),
      awaitPromise: payload.awaitPromise !== false,
      returnByValue: payload.returnByValue !== false
    });
  });
  if (evaluation && evaluation.exceptionDetails) {
    const text = extractExceptionText(evaluation.exceptionDetails);
    throw new Error(text || 'Runtime.evaluate failed.');
  }
  return {
    ok: true,
    tab: simplifyTab(tab),
    result: simplifyRuntimeResult(evaluation.result)
  };
}

async function captureScreenshotInTab(payload) {
  const tabs = await queryTabsForPayload(payload);
  const tab = resolveTargetTab(tabs, payload);
  const format = normalizeScreenshotFormat(payload.format);
  const includeDataUrl = payload.includeDataUrl !== false;
  const command = {
    format,
    fromSurface: payload.fromSurface !== false,
    captureBeyondViewport: payload.captureBeyondViewport !== false
  };
  if ((format === 'jpeg' || format === 'webp') && payload.quality !== undefined) {
    command.quality = normalizeNumber(payload.quality, 80, 0, 100);
  }

  const result = await withDebugger(tab.id, async (debuggee) => {
    if (payload.fullPage) {
      const metrics = await chrome.debugger.sendCommand(debuggee, 'Page.getLayoutMetrics', {});
      const size = metrics && (metrics.cssContentSize || metrics.contentSize);
      if (!size) {
        throw new Error('Page.getLayoutMetrics did not return content size.');
      }
      command.clip = {
        x: 0,
        y: 0,
        width: Math.max(1, Math.ceil(size.width)),
        height: Math.max(1, Math.ceil(size.height)),
        scale: 1
      };
    }
    return chrome.debugger.sendCommand(debuggee, 'Page.captureScreenshot', command);
  });

  const data = result && result.data ? String(result.data) : '';
  if (!data) {
    throw new Error('Page.captureScreenshot returned no data.');
  }

  const mimeType = `image/${format === 'jpg' ? 'jpeg' : format}`;
  return {
    ok: true,
    tab: simplifyTab(tab),
    format,
    mimeType,
    base64: data,
    dataUrl: includeDataUrl ? `data:${mimeType};base64,${data}` : null,
    byteCount: Math.floor(data.length * 3 / 4)
  };
}

async function waitSelectorInTab(payload) {
  if (!payload.selector) {
    throw new Error('Missing selector.');
  }
  const timeoutMs = normalizeNumber(payload.timeoutMs, 30000, 1, 300000);
  const pollIntervalMs = normalizeNumber(payload.pollIntervalMs, 300, 50, 5000);
  const tabs = await queryTabsForPayload(payload);
  const tab = resolveTargetTab(tabs, payload);
  const selectorLiteral = JSON.stringify(String(payload.selector));
  const expression = `Boolean(document.querySelector(${selectorLiteral}))`;
  const deadline = Date.now() + timeoutMs;
  return withDebugger(tab.id, async (debuggee) => {
    while (Date.now() <= deadline) {
      const evaluation = await chrome.debugger.sendCommand(debuggee, 'Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true
      });
      if (evaluation && evaluation.exceptionDetails) {
        const text = extractExceptionText(evaluation.exceptionDetails);
        throw new Error(text || 'waitSelector evaluation failed.');
      }
      const matched = Boolean(evaluation && evaluation.result && evaluation.result.value);
      if (matched) {
        return {
          ok: true,
          tab: simplifyTab(tab),
          selector: payload.selector,
          matched: true
        };
      }
      await sleep(pollIntervalMs);
    }
    throw new Error(`Timed out waiting for selector: ${payload.selector}`);
  });
}

function normalizeScreenshotFormat(value) {
  const format = String(value || 'png').toLowerCase();
  if (format === 'jpg') {
    return 'jpeg';
  }
  if (format === 'png' || format === 'jpeg' || format === 'webp') {
    return format;
  }
  throw new Error(`Unsupported screenshot format: ${value}`);
}

async function typeTextInTab(payload) {
  if (typeof payload.text !== 'string') {
    throw new Error('type_existing_profile_tab requires text.');
  }
  const tabs = await queryTabsForPayload(payload);
  const tab = resolveTargetTab(tabs, payload);
  let inputMethod = 'page_cdp';
  await withDebugger(tab.id, async (debuggee) => {
    try {
      await withTimeout(
        chrome.debugger.sendCommand(debuggee, 'Input.insertText', { text: payload.text }),
        2000,
        'Input.insertText timed out'
      );
    } catch (error) {
      inputMethod = 'page_js_fallback';
      await evaluateInDebugger(debuggee, buildInsertTextFallbackExpression(payload.text));
    }
  });
  return {
    ok: true,
    tab: simplifyTab(tab),
    event: 'insertText',
    textLength: payload.text.length,
    inputMethod
  };
}

async function dispatchKeyInTab(payload) {
  const keyInfo = normalizeKeyInput(payload);
  const tabs = await queryTabsForPayload(payload);
  const tab = resolveTargetTab(tabs, payload);
  await withDebugger(tab.id, async (debuggee) => {
    await chrome.debugger.sendCommand(debuggee, 'Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: keyInfo.key,
      code: keyInfo.code,
      windowsVirtualKeyCode: keyInfo.windowsVirtualKeyCode,
      nativeVirtualKeyCode: keyInfo.windowsVirtualKeyCode,
      modifiers: keyInfo.modifiers
    });
    await chrome.debugger.sendCommand(debuggee, 'Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: keyInfo.key,
      code: keyInfo.code,
      windowsVirtualKeyCode: keyInfo.windowsVirtualKeyCode,
      nativeVirtualKeyCode: keyInfo.windowsVirtualKeyCode,
      modifiers: keyInfo.modifiers
    });
  });
  return {
    ok: true,
    tab: simplifyTab(tab),
    event: 'dispatchKey',
    key: keyInfo.key,
    code: keyInfo.code,
    modifiers: keyInfo.modifiers,
    inputMethod: 'page_cdp'
  };
}

async function mouseMoveInTab(payload) {
  const point = normalizeMousePoint(payload);
  const tabs = await queryTabsForPayload(payload);
  const tab = resolveTargetTab(tabs, payload);
  await withDebugger(tab.id, async (debuggee) => {
    await dispatchMouseMoved(debuggee, point);
    await updateVirtualCursor(debuggee, point);
  });
  return {
    ok: true,
    tab: simplifyTab(tab),
    event: 'mouseMoved',
    coordinates: point,
    coordinateSpace: 'viewport_client'
  };
}

async function mouseClickInTab(payload) {
  const point = normalizeMousePoint(payload);
  const button = normalizeMouseButton(payload.button);
  const clickCount = normalizeNumber(payload.clickCount, 1, 1, 3);
  const tabs = await queryTabsForPayload(payload);
  const tab = resolveTargetTab(tabs, payload);
  await withDebugger(tab.id, async (debuggee) => {
    await dispatchMouseMoved(debuggee, point);
    await updateVirtualCursor(debuggee, point);
    await chrome.debugger.sendCommand(debuggee, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: point.x,
      y: point.y,
      button,
      buttons: buttonToButtons(button),
      clickCount
    });
    await chrome.debugger.sendCommand(debuggee, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: point.x,
      y: point.y,
      button,
      buttons: 0,
      clickCount
    });
  });
  return {
    ok: true,
    tab: simplifyTab(tab),
    event: 'mouseClick',
    coordinates: point,
    button,
    clickCount,
    coordinateSpace: 'viewport_client'
  };
}

async function mouseWheelInTab(payload) {
  const point = normalizeMousePoint(payload);
  const deltaX = normalizeSignedNumber(payload.deltaX, 0, -10000, 10000);
  const deltaY = normalizeSignedNumber(
    typeof payload.deltaY === 'undefined' ? payload.delta : payload.deltaY,
    0,
    -10000,
    10000
  );
  if (deltaX === 0 && deltaY === 0) {
    throw new Error('mouse_wheel_existing_profile_tab requires deltaY, deltaX, or delta.');
  }
  const tabs = await queryTabsForPayload(payload);
  const tab = resolveTargetTab(tabs, payload);
  await withDebugger(tab.id, async (debuggee) => {
    await updateVirtualCursor(debuggee, point);
    await chrome.debugger.sendCommand(debuggee, 'Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: point.x,
      y: point.y,
      deltaX,
      deltaY
    });
  });
  return {
    ok: true,
    tab: simplifyTab(tab),
    event: 'mouseWheel',
    coordinates: point,
    deltaX,
    deltaY,
    coordinateSpace: 'viewport_client'
  };
}

async function showVirtualCursorInTab(payload) {
  const point = normalizeMousePointWithFallback(payload, 0, 0);
  const tabs = await queryTabsForPayload(payload);
  const tab = resolveTargetTab(tabs, payload);
  await withDebugger(tab.id, async (debuggee) => {
    await ensureVirtualCursor(debuggee, point);
  });
  return {
    ok: true,
    tab: simplifyTab(tab),
    visible: true,
    coordinates: point,
    coordinateSpace: 'viewport_client'
  };
}

async function hideVirtualCursorInTab(payload) {
  const tabs = await queryTabsForPayload(payload);
  const tab = resolveTargetTab(tabs, payload);
  await withDebugger(tab.id, async (debuggee) => {
    await evaluateInDebugger(debuggee, `(() => {
      const cursor = document.getElementById('__chrome_existing_profile_virtual_cursor');
      if (cursor) {
        cursor.remove();
      }
      return true;
    })()`);
  });
  return {
    ok: true,
    tab: simplifyTab(tab),
    visible: false
  };
}

async function focusWindowForDiagnostics(payload) {
  const windowId = normalizeNumber(payload.windowId, 0, 1, Number.MAX_SAFE_INTEGER);
  if (!windowId) {
    throw new Error('Missing windowId.');
  }

  const updated = await chrome.windows.update(windowId, { focused: true });
  const activeTabs = await chrome.tabs.query({ windowId, active: true });

  return {
    ok: true,
    window: simplifyWindow(updated),
    activeTab: activeTabs.length > 0 ? simplifyTab(activeTabs[0]) : null
  };
}

function resolveTargetTab(tabs, payload) {
  const selection = selectTargetTab(tabs, payload || {});
  if (selection.kind === 'resolved') {
    return selection.tab;
  }
  if (selection.kind === 'ambiguous') {
    const candidates = selection.candidates.slice(0, 5).map((tab, index) => {
      const title = tab.title || '(no title)';
      const url = tab.url || '';
      return `[${index + 1}] ${title} - ${url}`;
    }).join('; ');
    throw new Error(`Ambiguous tab match. Refine by tabId/urlContains/titleContains/active. Candidates: ${candidates}`);
  }
  throw new Error('No matching tab found in the connected Chrome profile.');
}

function selectTargetTab(tabs, payload) {
  const effectivePayload = Object.assign({}, payload || {});
  if (typeof effectivePayload.active === 'undefined' &&
      typeof effectivePayload.tabId !== 'number' &&
      !effectivePayload.urlContains &&
      !effectivePayload.titleContains) {
    effectivePayload.active = true;
  }

  const candidates = filterTabs(tabs, effectivePayload);
  if (candidates.length === 1) {
    return { kind: 'resolved', tab: candidates[0] };
  }
  if (candidates.length === 0) {
    return { kind: 'missing' };
  }
  return { kind: 'ambiguous', candidates };
}

function filterTabs(tabs, payload) {
  let candidates = Array.isArray(tabs) ? tabs.slice() : [];
  if (typeof payload.tabId === 'number') {
    candidates = candidates.filter((tab) => tab.id === payload.tabId);
  }
  if (payload.urlContains) {
    const needle = String(payload.urlContains).toLowerCase();
    candidates = candidates.filter((tab) => (tab.url || '').toLowerCase().includes(needle));
  }
  if (payload.titleContains) {
    const needle = String(payload.titleContains).toLowerCase();
    candidates = candidates.filter((tab) => (tab.title || '').toLowerCase().includes(needle));
  }
  if (payload.active === true) {
    candidates = candidates.filter((tab) => tab.active);
  }
  return candidates;
}

function buildTabQuery(payload) {
  const effectivePayload = payload || {};

  if (effectivePayload.managedWindow === true) {
    return buildManagedTabQuery();
  }

  if (effectivePayload.currentWindow === true) {
    return { currentWindow: true };
  }

  // Treat explicit false as "do not limit to the current window" for this tool layer.
  if (effectivePayload.currentWindow === false) {
    return {};
  }

  // An exact tab id should be globally resolvable without inheriting the current-window default.
  if (Number.isInteger(effectivePayload.tabId)) {
    return {};
  }

  return { currentWindow: true };
}

async function queryTabsForPayload(payload) {
  return chrome.tabs.query(await buildTabQuery(payload));
}

async function buildManagedTabQuery() {
  const managedWindowId = await resolveManagedWindowId();
  if (!managedWindowId) {
    throw new Error('No chrome-existing-profile managed automation window is available. Open a tab with open_existing_profile_tab first, or pass tabId/currentWindow explicitly.');
  }
  return { windowId: managedWindowId };
}

async function withDebugger(tabId, callback) {
  const debuggee = { tabId };
  await chrome.debugger.attach(debuggee, '1.3');
  try {
    return await callback(debuggee);
  } finally {
    try {
      await chrome.debugger.detach(debuggee);
    } catch (error) {
      console.warn('detach failed', error);
    }
  }
}

async function dispatchMouseMoved(debuggee, point) {
  await chrome.debugger.sendCommand(debuggee, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: point.x,
    y: point.y,
    button: 'none',
    buttons: 0
  });
}

async function updateVirtualCursor(debuggee, point) {
  await evaluateInDebugger(debuggee, buildUpdateVirtualCursorExpression(point, false));
}

async function ensureVirtualCursor(debuggee, point) {
  await evaluateInDebugger(debuggee, buildUpdateVirtualCursorExpression(point, true));
}

async function evaluateInDebugger(debuggee, expression) {
  const evaluation = await chrome.debugger.sendCommand(debuggee, 'Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (evaluation && evaluation.exceptionDetails) {
    const text = extractExceptionText(evaluation.exceptionDetails);
    throw new Error(text || 'Runtime.evaluate failed.');
  }
  return evaluation;
}

function buildUpdateVirtualCursorExpression(point, createIfMissing) {
  return `(() => {
    const id = '__chrome_existing_profile_virtual_cursor';
    let cursor = document.getElementById(id);
    if (!cursor && ${createIfMissing ? 'true' : 'false'}) {
      cursor = document.createElement('div');
      cursor.id = id;
      cursor.setAttribute('data-chrome-existing-profile-virtual-cursor', 'true');
      Object.assign(cursor.style, {
        position: 'fixed',
        left: '0px',
        top: '0px',
        width: '18px',
        height: '18px',
        border: '2px solid #ff2d55',
        borderRadius: '999px',
        background: 'rgba(255, 45, 85, 0.18)',
        boxShadow: '0 0 0 1px rgba(255,255,255,0.85), 0 2px 8px rgba(0,0,0,0.35)',
        pointerEvents: 'none',
        zIndex: '2147483647',
        transform: 'translate3d(-9999px, -9999px, 0)',
        transition: 'transform 80ms linear'
      });
      document.documentElement.appendChild(cursor);
    }
    if (cursor) {
      cursor.style.transform = 'translate3d(${point.x - 9}px, ${point.y - 9}px, 0)';
    }
    return Boolean(cursor);
  })()`;
}

function buildInsertTextFallbackExpression(text) {
  const textLiteral = JSON.stringify(String(text));
  return `(() => {
    const text = ${textLiteral};
    const active = document.activeElement;
    if (!active) {
      throw new Error('No active element for text input.');
    }
    if (active.isContentEditable) {
      active.focus();
      document.execCommand('insertText', false, text);
      active.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      return true;
    }
    const tag = String(active.tagName || '').toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') {
      throw new Error('Active element is not an input, textarea, or contenteditable element.');
    }
    const start = typeof active.selectionStart === 'number' ? active.selectionStart : active.value.length;
    const end = typeof active.selectionEnd === 'number' ? active.selectionEnd : start;
    const before = active.value.slice(0, start);
    const after = active.value.slice(end);
    active.value = before + text + after;
    const next = start + text.length;
    if (typeof active.setSelectionRange === 'function') {
      active.setSelectionRange(next, next);
    }
    active.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    active.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`;
}

async function captureTabHtml(payload) {
  const tabs = await queryTabsForPayload(payload);
  const tab = resolveTargetTab(tabs, payload);
  const html = await readHtmlString(tab.id);
  return {
    capturedAt: new Date().toISOString(),
    tab: simplifyTab(tab),
    html,
    stats: buildHtmlStats(html)
  };
}

async function readHtmlString(tabId) {
  return withDebugger(tabId, async (debuggee) => {
    const evaluation = await chrome.debugger.sendCommand(debuggee, 'Runtime.evaluate', {
      expression: `(() => {
        const doc = document.documentElement ? document.documentElement.outerHTML : '';
        const doctype = document.doctype ? new XMLSerializer().serializeToString(document.doctype) + '\\n' : '';
        return doctype + doc;
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    if (evaluation && evaluation.exceptionDetails) {
      const text = extractExceptionText(evaluation.exceptionDetails);
      throw new Error(text || 'readHtml Runtime.evaluate failed.');
    }
    if (!evaluation || !evaluation.result || typeof evaluation.result.value !== 'string') {
      throw new Error('Failed to read page HTML as a string.');
    }
    return evaluation.result.value;
  });
}

function buildHtmlStats(html) {
  return {
    charCount: html.length,
    lineCount: countLines(html),
    byteCount: new TextEncoder().encode(html).length
  };
}

function countLines(text) {
  if (!text) {
    return 0;
  }
  let count = 1;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 10) {
      count += 1;
      continue;
    }
    if (code === 13) {
      count += 1;
      if (index + 1 < text.length && text.charCodeAt(index + 1) === 10) {
        index += 1;
      }
    }
  }
  return count;
}

async function buildWindowInfoMap(windowIds) {
  const ids = Array.from(new Set((windowIds || []).filter((id) => Number.isInteger(id))));
  const map = new Map();
  if (ids.length === 0) {
    return map;
  }

  try {
    const windows = await chrome.windows.getAll({ populate: false });
    for (const windowInfo of windows) {
      if (!ids.includes(windowInfo.id)) {
        continue;
      }
      map.set(windowInfo.id, simplifyWindow(windowInfo));
    }
  } catch (error) {
    console.warn('chrome-existing-profile failed to load window metadata', error);
  }

  return map;
}

function simplifyWindow(windowInfo) {
  return {
    id: windowInfo.id,
    focused: Boolean(windowInfo.focused),
    state: windowInfo.state || null,
    type: windowInfo.type || null,
    left: Number.isFinite(windowInfo.left) ? windowInfo.left : null,
    top: Number.isFinite(windowInfo.top) ? windowInfo.top : null,
    width: Number.isFinite(windowInfo.width) ? windowInfo.width : null,
    height: Number.isFinite(windowInfo.height) ? windowInfo.height : null
  };
}

function simplifyTab(tab, windowInfoMap) {
  const simplified = {
    id: tab.id,
    windowId: tab.windowId,
    active: Boolean(tab.active),
    title: tab.title || '',
    url: tab.url || ''
  };

  const windowInfo = windowInfoMap && windowInfoMap.get ? windowInfoMap.get(tab.windowId) : null;
  if (windowInfo) {
    simplified.window = windowInfo;
  };

  return simplified;
}

function simplifyRuntimeResult(result) {
  if (!result) {
    return null;
  }
  return {
    type: result.type || null,
    value: Object.prototype.hasOwnProperty.call(result, 'value') ? result.value : null,
    description: result.description || null,
    unserializableValue: result.unserializableValue || null
  };
}

function extractExceptionText(exceptionDetails) {
  if (!exceptionDetails) {
    return null;
  }
  if (exceptionDetails.text) {
    return exceptionDetails.text;
  }
  if (exceptionDetails.exception && exceptionDetails.exception.description) {
    return exceptionDetails.exception.description;
  }
  return null;
}

function normalizeNumber(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value ?? fallback), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

function normalizeSignedNumber(value, fallback, min, max) {
  const parsed = Number.parseFloat(String(value ?? fallback));
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

function normalizeMousePoint(payload) {
  if (!Number.isFinite(Number(payload && payload.x)) || !Number.isFinite(Number(payload && payload.y))) {
    throw new Error('Tab-level mouse tools require viewport client coordinates x and y.');
  }
  return normalizeMousePointWithFallback(payload, 0, 0);
}

function normalizeMousePointWithFallback(payload, fallbackX, fallbackY) {
  return {
    x: normalizeSignedNumber(payload && payload.x, fallbackX, 0, 100000),
    y: normalizeSignedNumber(payload && payload.y, fallbackY, 0, 100000)
  };
}

function normalizeMouseButton(value) {
  const button = String(value || 'left').toLowerCase();
  if (button === 'left' || button === 'right' || button === 'middle' || button === 'back' || button === 'forward') {
    return button;
  }
  throw new Error(`Unsupported mouse button: ${value}`);
}

function buttonToButtons(button) {
  switch (button) {
    case 'left':
      return 1;
    case 'right':
      return 2;
    case 'middle':
      return 4;
    case 'back':
      return 8;
    case 'forward':
      return 16;
    default:
      return 0;
  }
}

function normalizeKeyInput(payload) {
  const rawKey = String((payload && (payload.key || payload.keys)) || '').trim();
  if (!rawKey) {
    throw new Error('key_existing_profile_tab requires key or keys.');
  }

  const parts = rawKey.split('+').map((part) => part.trim()).filter(Boolean);
  let keyPart = parts.pop();
  let modifiers = 0;
  for (const part of parts) {
    const normalized = part.toLowerCase();
    if (normalized === 'alt') {
      modifiers |= 1;
    } else if (normalized === 'ctrl' || normalized === 'control') {
      modifiers |= 2;
    } else if (normalized === 'meta' || normalized === 'cmd' || normalized === 'command') {
      modifiers |= 4;
    } else if (normalized === 'shift') {
      modifiers |= 8;
    } else {
      throw new Error(`Unsupported key modifier: ${part}`);
    }
  }

  return keyToDispatchInfo(keyPart, modifiers);
}

function keyToDispatchInfo(value, modifiers) {
  const namedKeys = {
    enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
    tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
    escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
    esc: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
    backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
    delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
    arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
    arrowup: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
    arrowright: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
    arrowdown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
    home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
    end: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
    pageup: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
    pagedown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 }
  };

  const normalized = String(value || '').trim();
  const named = namedKeys[normalized.toLowerCase()];
  if (named) {
    return Object.assign({ modifiers }, named);
  }

  if (normalized.length === 1) {
    const upper = normalized.toUpperCase();
    const code = /[A-Z]/.test(upper) ? `Key${upper}` : (/^\d$/.test(normalized) ? `Digit${normalized}` : '');
    return {
      key: normalized,
      code,
      windowsVirtualKeyCode: upper.charCodeAt(0),
      modifiers
    };
  }

  throw new Error(`Unsupported key: ${value}`);
}

function withTimeout(promise, timeoutMs, label) {
  let timeoutId;
  const timeout = new Promise((resolve, reject) => {
    timeoutId = setTimeout(() => reject(new Error(label)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timeoutId));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
