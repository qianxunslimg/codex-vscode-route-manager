#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runCleanup } = require("./cleanup-cli-executable");

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function withEnv(values, fn) {
  const previous = new Map();
  for (const key of Object.keys(values)) {
    previous.set(key, process.env[key]);
    process.env[key] = values[key];
  }
  try {
    fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "codex-route-cleanup-"));
try {
  const managedSettings = path.join(tempRoot, "managed-settings.json");
  const externalSettings = path.join(tempRoot, "external-settings.json");
  const syncSettings = path.join(tempRoot, "sync-settings.json");

  writeJson(managedSettings, {
    "editor.fontSize": 14,
    "chatgpt.cliExecutable": "/tmp/qianxunslimg.codex-vscode-route-manager/runtime/codex-vscode-wrapper"
  });
  writeJson(externalSettings, {
    "chatgpt.cliExecutable": "/usr/local/bin/codex"
  });
  writeJson(syncSettings, {
    syncData: {
      content: JSON.stringify({
        settings: JSON.stringify({
          "chatgpt.cliExecutable": "/tmp/codex-strip-tools-manager/runtime/codex-vscode-wrapper"
        })
      })
    }
  });

  withEnv(
    {
      CODEX_ROUTE_MANAGER_SETTINGS_FILES: [managedSettings, externalSettings].join(path.delimiter),
      CODEX_ROUTE_MANAGER_SYNC_SETTINGS_FILES: syncSettings
    },
    () => {
      const results = runCleanup();
      assert.equal(
        results.find((result) => result.filePath === managedSettings)?.action,
        "removed"
      );
      assert.equal(
        results.find((result) => result.filePath === externalSettings)?.reason,
        "setting-not-managed"
      );
      assert.equal(
        results.find((result) => result.filePath === syncSettings)?.action,
        "removed-sync-cache"
      );
    }
  );

  assert.equal(readJson(managedSettings)["chatgpt.cliExecutable"], undefined);
  assert.deepEqual(readJson(managedSettings)["settingsSync.ignoredSettings"], ["chatgpt.cliExecutable"]);
  assert.equal(readJson(externalSettings)["chatgpt.cliExecutable"], "/usr/local/bin/codex");

  const syncOuter = readJson(syncSettings);
  const syncContent = JSON.parse(syncOuter.syncData.content);
  const syncedSettings = JSON.parse(syncContent.settings);
  assert.equal(syncedSettings["chatgpt.cliExecutable"], undefined);
  assert.deepEqual(syncedSettings["settingsSync.ignoredSettings"], ["chatgpt.cliExecutable"]);
  console.log("cleanup-cli-executable tests passed");
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
