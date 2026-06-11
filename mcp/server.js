#!/usr/bin/env node

const { spawn } = require("node:child_process");
const path = require("node:path");

const SERVER_INFO = {
  name: "chrome-tool-mcp",
  version: "0.1.0",
};

const CLI_PATH = path.resolve(__dirname, "..", "chrome-tool.ps1");
const POWERSHELL = "pwsh";
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";

const TOOL_SPECS = {
  launch: {
    command: "launch",
    description: "Launch Chrome for automation and return its window plus DevTools metadata.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string" },
        chromePath: { type: "string" },
        port: { type: "integer" },
        userDataDir: { type: "string" },
        useDefaultProfile: { type: "boolean" },
        timeoutMs: { type: "integer" },
      },
      additionalProperties: false,
    },
  },
  list: {
    command: "list",
    description: "List top-level Chrome windows with PID and HWND.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  screenshot: {
    command: "screenshot",
    description: "Capture a Chrome window directly by HWND or PID.",
    inputSchema: {
      type: "object",
      properties: {
        hwnd: { type: "string" },
        pid: { type: "integer" },
        out: { type: "string" },
        timeoutMs: { type: "integer" },
      },
      additionalProperties: false,
    },
  },
  click: {
    command: "click",
    description: "Click a Chrome window at window-relative coordinates.",
    inputSchema: {
      type: "object",
      properties: {
        hwnd: { type: "string" },
        pid: { type: "integer" },
        x: { type: "integer" },
        y: { type: "integer" },
        timeoutMs: { type: "integer" },
      },
      required: ["x", "y"],
      additionalProperties: false,
    },
  },
  type: {
    command: "type",
    description: "Type text into the active element of a Chrome window.",
    inputSchema: {
      type: "object",
      properties: {
        hwnd: { type: "string" },
        pid: { type: "integer" },
        text: { type: "string" },
        timeoutMs: { type: "integer" },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  key: {
    command: "key",
    description: "Send a single key or simple key chord such as Ctrl+Enter to a Chrome window.",
    inputSchema: {
      type: "object",
      properties: {
        hwnd: { type: "string" },
        pid: { type: "integer" },
        key: { type: "string" },
        keys: { type: "string" },
        timeoutMs: { type: "integer" },
      },
      additionalProperties: false,
    },
  },
  scroll: {
    command: "scroll",
    description: "Send a mouse-wheel delta to a Chrome window, optionally at explicit window-relative coordinates.",
    inputSchema: {
      type: "object",
      properties: {
        hwnd: { type: "string" },
        pid: { type: "integer" },
        x: { type: "integer" },
        y: { type: "integer" },
        delta: { type: "integer" },
        timeoutMs: { type: "integer" },
      },
      required: ["delta"],
      additionalProperties: false,
    },
  },
  "devtools-version": {
    command: "devtools-version",
    description: "Read the DevTools /json/version payload from a debug port.",
    inputSchema: {
      type: "object",
      properties: {
        port: { type: "integer" },
      },
      required: ["port"],
      additionalProperties: false,
    },
  },
  eval: {
    command: "eval",
    description: "Run Runtime.evaluate on the first page target exposed by a DevTools port.",
    inputSchema: {
      type: "object",
      properties: {
        port: { type: "integer" },
        js: { type: "string" },
        timeoutMs: { type: "integer" },
      },
      required: ["port", "js"],
      additionalProperties: false,
    },
  },
  "wait-selector": {
    command: "wait-selector",
    description: "Poll document.querySelector(selector) on the first page target until it appears.",
    inputSchema: {
      type: "object",
      properties: {
        port: { type: "integer" },
        selector: { type: "string" },
        timeoutMs: { type: "integer" },
      },
      required: ["port", "selector"],
      additionalProperties: false,
    },
  },
};

function camelToKebab(name) {
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function buildCliArgs(toolName, args = {}) {
  const spec = TOOL_SPECS[toolName];
  if (!spec) {
    throw new Error(`Unknown tool '${toolName}'.`);
  }

  const cliArgs = ["-NoProfile", "-File", CLI_PATH, spec.command];
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null || value === false) {
      continue;
    }

    const option = `--${camelToKebab(key)}`;
    if (typeof value === "boolean") {
      cliArgs.push(option);
      continue;
    }

    cliArgs.push(option, String(value));
  }

  return cliArgs;
}

function runCli(toolName, args) {
  return new Promise((resolve) => {
    const child = spawn(POWERSHELL, buildCliArgs(toolName, args), {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      stderr += error.message;
    });
    child.on("close", (code) => {
      resolve({
        code: code ?? 1,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      });
    });
  });
}

function asToolResult(execution) {
  const text = execution.stdout || execution.stderr || "";
  let structuredContent;
  try {
    structuredContent = text ? JSON.parse(text) : undefined;
  } catch {
    structuredContent = undefined;
  }

  return {
    content: [
      {
        type: "text",
        text,
      },
    ],
    structuredContent,
    isError: execution.code !== 0,
  };
}

function writeMessage(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

function writeResponse(id, result) {
  writeMessage({
    jsonrpc: "2.0",
    id,
    result,
  });
}

function writeError(id, code, message) {
  writeMessage({
    jsonrpc: "2.0",
    id,
    error: {
      code,
      message,
    },
  });
}

async function handleRequest(message) {
  const { id, method, params } = message;

  if (method === "initialize") {
    writeResponse(id, {
      protocolVersion: params?.protocolVersion || DEFAULT_PROTOCOL_VERSION,
      capabilities: {
        tools: {},
      },
      serverInfo: SERVER_INFO,
    });
    return;
  }

  if (method === "ping") {
    writeResponse(id, {});
    return;
  }

  if (method === "tools/list") {
    writeResponse(id, {
      tools: Object.entries(TOOL_SPECS).map(([name, spec]) => ({
        name,
        description: spec.description,
        inputSchema: spec.inputSchema,
      })),
    });
    return;
  }

  if (method === "tools/call") {
    const toolName = params?.name;
    if (!TOOL_SPECS[toolName]) {
      writeError(id, -32602, `Unknown tool '${toolName}'.`);
      return;
    }

    const execution = await runCli(toolName, params?.arguments || {});
    writeResponse(id, asToolResult(execution));
    return;
  }

  if (method === "shutdown") {
    writeResponse(id, null);
    return;
  }

  writeError(id, -32601, `Method '${method}' not found.`);
}

let buffer = Buffer.alloc(0);

function processBuffer() {
  while (true) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) {
      return;
    }

    const headerText = buffer.slice(0, headerEnd).toString("utf8");
    const contentLengthHeader = headerText
      .split("\r\n")
      .find((line) => line.toLowerCase().startsWith("content-length:"));
    if (!contentLengthHeader) {
      buffer = Buffer.alloc(0);
      return;
    }

    const length = Number(contentLengthHeader.split(":")[1].trim());
    const bodyStart = headerEnd + 4;
    const messageEnd = bodyStart + length;
    if (buffer.length < messageEnd) {
      return;
    }

    const body = buffer.slice(bodyStart, messageEnd).toString("utf8");
    buffer = buffer.slice(messageEnd);

    let message;
    try {
      message = JSON.parse(body);
    } catch {
      continue;
    }

    if (!Object.prototype.hasOwnProperty.call(message, "id")) {
      continue;
    }

    handleRequest(message).catch((error) => {
      writeError(message.id, -32000, error.message || String(error));
    });
  }
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  processBuffer();
});

process.stdin.on("end", () => {
  process.exit(0);
});
