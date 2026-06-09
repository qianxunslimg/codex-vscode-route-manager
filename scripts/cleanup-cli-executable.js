#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const settingName = "chatgpt.cliExecutable";
const ignoredSettingsName = "settingsSync.ignoredSettings";
const managedMarkers = [
  "qianxunslimg.codex-vscode-route-manager",
  "codex-vscode-route-manager",
  "codex-strip-tools-manager"
];

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function existingDirectories(values) {
  return unique(values).filter((value) => {
    try {
      return fs.statSync(value).isDirectory();
    } catch {
      return false;
    }
  });
}

function profileSettingsFiles(userRoot) {
  const profilesRoot = path.join(userRoot, "profiles");
  let entries;
  try {
    entries = fs.readdirSync(profilesRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(profilesRoot, entry.name, "settings.json"));
}

function settingsFilesForUserRoot(userRoot) {
  return [
    path.join(userRoot, "settings.json"),
    ...profileSettingsFiles(userRoot)
  ];
}

function localUserRoots() {
  const candidates = [];
  if (process.env.VSCODE_PORTABLE) {
    candidates.push(path.join(process.env.VSCODE_PORTABLE, "user-data", "User"));
  }
  if (process.env.VSCODE_USER_DATA_DIR) {
    candidates.push(path.join(process.env.VSCODE_USER_DATA_DIR, "User"));
  }

  if (process.platform === "win32") {
    const appData = process.env.APPDATA;
    candidates.push(
      appData && path.join(appData, "Code", "User"),
      appData && path.join(appData, "Code - Insiders", "User"),
      appData && path.join(appData, "VSCodium", "User")
    );
  } else if (process.platform === "darwin") {
    const appSupport = path.join(os.homedir(), "Library", "Application Support");
    candidates.push(
      path.join(appSupport, "Code", "User"),
      path.join(appSupport, "Code - Insiders", "User"),
      path.join(appSupport, "VSCodium", "User")
    );
  } else {
    const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
    candidates.push(
      path.join(configHome, "Code", "User"),
      path.join(configHome, "Code - Insiders", "User"),
      path.join(configHome, "VSCodium", "User")
    );
  }

  return existingDirectories(candidates);
}

function remoteUserRoots() {
  return existingDirectories([
    path.join(os.homedir(), ".vscode-server", "data", "User"),
    path.join(os.homedir(), ".vscode-server-insiders", "data", "User"),
    path.join(os.homedir(), ".vscode-remote", "data", "User")
  ]);
}

function settingsCandidates() {
  const explicit = process.env.CODEX_ROUTE_MANAGER_SETTINGS_FILE || process.env.CODEX_ROUTE_MANAGER_SETTINGS_FILES;
  if (explicit) {
    return unique(explicit.split(path.delimiter));
  }
  return unique([...localUserRoots(), ...remoteUserRoots()].flatMap(settingsFilesForUserRoot));
}

function syncSettingsFilesForUserRoot(userRoot) {
  const syncRoot = path.join(userRoot, "sync", "settings");
  let entries;
  try {
    entries = fs.readdirSync(syncRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => path.join(syncRoot, entry.name));
}

function syncSettingsCandidates() {
  const explicit =
    process.env.CODEX_ROUTE_MANAGER_SYNC_SETTINGS_FILE ||
    process.env.CODEX_ROUTE_MANAGER_SYNC_SETTINGS_FILES;
  if (explicit) {
    return unique(explicit.split(path.delimiter));
  }
  return unique([...localUserRoots(), ...remoteUserRoots()].flatMap(syncSettingsFilesForUserRoot));
}

function skipTrivia(text, index) {
  let cursor = index;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === " " || char === "\t" || char === "\r" || char === "\n") {
      cursor += 1;
      continue;
    }
    if (text.startsWith("//", cursor)) {
      const nextLine = text.indexOf("\n", cursor + 2);
      cursor = nextLine === -1 ? text.length : nextLine + 1;
      continue;
    }
    if (text.startsWith("/*", cursor)) {
      const end = text.indexOf("*/", cursor + 2);
      cursor = end === -1 ? text.length : end + 2;
      continue;
    }
    break;
  }
  return cursor;
}

function readJsonString(text, start) {
  if (text[start] !== "\"") {
    return undefined;
  }
  let cursor = start + 1;
  let escaped = false;
  while (cursor < text.length) {
    const char = text[cursor];
    if (escaped) {
      escaped = false;
      cursor += 1;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      cursor += 1;
      continue;
    }
    if (char === "\"") {
      const end = cursor + 1;
      try {
        return { value: JSON.parse(text.slice(start, end)), end };
      } catch {
        return undefined;
      }
    }
    cursor += 1;
  }
  return undefined;
}

function findValueEnd(text, start) {
  let cursor = start;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (cursor < text.length) {
    const char = text[cursor];
    const next = text[cursor + 1];

    if (inLineComment) {
      if (char === "\n") {
        inLineComment = false;
      }
      cursor += 1;
      continue;
    }

    if (inBlockComment) {
      if (char === "*" && next === "/") {
        inBlockComment = false;
        cursor += 2;
      } else {
        cursor += 1;
      }
      continue;
    }

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === "\"") {
        inString = false;
      }
      cursor += 1;
      continue;
    }

    if (char === "/" && next === "/") {
      inLineComment = true;
      cursor += 2;
      continue;
    }
    if (char === "/" && next === "*") {
      inBlockComment = true;
      cursor += 2;
      continue;
    }
    if (char === "\"") {
      inString = true;
      cursor += 1;
      continue;
    }
    if (char === "{" || char === "[") {
      depth += 1;
      cursor += 1;
      continue;
    }
    if (char === "}" || char === "]") {
      if (depth === 0) {
        return cursor;
      }
      depth -= 1;
      cursor += 1;
      continue;
    }
    if (char === "," && depth === 0) {
      return cursor;
    }
    cursor += 1;
  }

  return cursor;
}

function findTopLevelProperty(text, name) {
  const start = skipTrivia(text, text.charCodeAt(0) === 0xfeff ? 1 : 0);
  if (text[start] !== "{") {
    return undefined;
  }

  let cursor = start + 1;
  let previousComma;
  while (cursor < text.length) {
    cursor = skipTrivia(text, cursor);
    if (text[cursor] === "}") {
      return undefined;
    }

    const key = readJsonString(text, cursor);
    if (!key) {
      return undefined;
    }

    const colon = skipTrivia(text, key.end);
    if (text[colon] !== ":") {
      return undefined;
    }

    const valueStart = skipTrivia(text, colon + 1);
    const value = readJsonString(text, valueStart);
    const valueEnd = findValueEnd(text, valueStart);
    const hasCommaAfter = text[valueEnd] === ",";

    if (key.value === name) {
      return {
        keyStart: cursor,
        value: value && value.value,
        valueStart,
        valueEnd,
        hasCommaAfter,
        previousComma
      };
    }

    if (!hasCommaAfter) {
      return undefined;
    }
    previousComma = valueEnd;
    cursor = valueEnd + 1;
  }

  return undefined;
}

function isManagedWrapper(value) {
  if (typeof value !== "string") {
    return false;
  }
  const normalized = value.replace(/\\/g, "/").toLowerCase();
  if (!normalized.includes("codex-vscode-wrapper")) {
    return false;
  }
  return managedMarkers.some((marker) => normalized.includes(marker.toLowerCase()));
}

function lineStart(text, index) {
  const newline = text.lastIndexOf("\n", index - 1);
  return newline === -1 ? 0 : newline + 1;
}

function removeProperty(text, property) {
  if (property.hasCommaAfter) {
    const startOfLine = lineStart(text, property.keyStart);
    const removeStart = text.slice(startOfLine, property.keyStart).trim() === "" ? startOfLine : property.keyStart;
    let removeEnd = property.valueEnd + 1;
    if (removeStart === startOfLine) {
      while (removeEnd < text.length && (text[removeEnd] === " " || text[removeEnd] === "\t" || text[removeEnd] === "\r")) {
        removeEnd += 1;
      }
      if (text[removeEnd] === "\n") {
        removeEnd += 1;
      }
    }
    return text.slice(0, removeStart) + text.slice(removeEnd);
  }

  const beforeProperty = text.slice(0, property.keyStart);
  const beforeTrimmed = beforeProperty.trimEnd();
  const afterProperty = text.slice(property.valueEnd);
  const afterTrimmed = afterProperty.trimStart();
  if (beforeTrimmed.endsWith("{") && afterTrimmed.startsWith("}")) {
    return `${beforeTrimmed}\n}${afterTrimmed.slice(1)}`;
  }

  if (property.previousComma !== undefined) {
    const closingLineStart = lineStart(text, property.valueEnd);
    const removeEnd = closingLineStart > property.keyStart ? closingLineStart : property.valueEnd;
    const separator = text[removeEnd] === "}" || text[removeEnd] === "]" ? "\n" : "";
    return text.slice(0, property.previousComma) + separator + text.slice(removeEnd);
  }

  return text.slice(0, property.keyStart) + text.slice(property.valueEnd);
}

function detectLineEnding(text) {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function detectPropertyIndent(text) {
  const match = text.match(/(?:^|\r?\n)([ \t]+)"/);
  return match ? match[1] : "    ";
}

function rootClosingBrace(text) {
  const start = skipTrivia(text, text.charCodeAt(0) === 0xfeff ? 1 : 0);
  if (text[start] !== "{") {
    return undefined;
  }

  let cursor = start + 1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (cursor < text.length) {
    const char = text[cursor];
    const next = text[cursor + 1];

    if (inLineComment) {
      if (char === "\n") {
        inLineComment = false;
      }
      cursor += 1;
      continue;
    }
    if (inBlockComment) {
      if (char === "*" && next === "/") {
        inBlockComment = false;
        cursor += 2;
      } else {
        cursor += 1;
      }
      continue;
    }
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === "\"") {
        inString = false;
      }
      cursor += 1;
      continue;
    }

    if (char === "/" && next === "/") {
      inLineComment = true;
      cursor += 2;
      continue;
    }
    if (char === "/" && next === "*") {
      inBlockComment = true;
      cursor += 2;
      continue;
    }
    if (char === "\"") {
      inString = true;
      cursor += 1;
      continue;
    }
    if (char === "{" || char === "[") {
      depth += 1;
      cursor += 1;
      continue;
    }
    if (char === "}" || char === "]") {
      if (depth === 0) {
        return char === "}" ? cursor : undefined;
      }
      depth -= 1;
      cursor += 1;
      continue;
    }
    cursor += 1;
  }
  return undefined;
}

function addTopLevelProperty(text, name, valueText) {
  const closingBrace = rootClosingBrace(text);
  if (closingBrace === undefined) {
    return { text, changed: false };
  }

  const eol = detectLineEnding(text);
  const indent = detectPropertyIndent(text);
  const beforeClosing = text.slice(0, closingBrace);
  const afterClosing = text.slice(closingBrace);
  const hasExistingProperty = beforeClosing.slice(beforeClosing.indexOf("{") + 1).trim() !== "";
  const separator = hasExistingProperty ? "," : "";
  const trimmedBefore = beforeClosing.replace(/[ \t\r\n]*$/, "");
  const propertyText = `${separator}${eol}${indent}${JSON.stringify(name)}: ${valueText}${eol}`;
  return {
    text: `${trimmedBefore}${propertyText}${afterClosing}`,
    changed: true
  };
}

function parseArrayValue(text, property) {
  const raw = text.slice(property.valueStart, property.valueEnd).trim();
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function addIgnoredCliExecutable(text) {
  const property = findTopLevelProperty(text, ignoredSettingsName);
  if (!property) {
    return addTopLevelProperty(
      text,
      ignoredSettingsName,
      `[
${detectPropertyIndent(text)}    ${JSON.stringify(settingName)}
${detectPropertyIndent(text)}]`
    );
  }

  const values = parseArrayValue(text, property);
  if (!values || values.includes(settingName)) {
    return { text, changed: false };
  }

  const closingBracket = text.lastIndexOf("]", property.valueEnd);
  if (closingBracket < property.valueStart) {
    return { text, changed: false };
  }
  const eol = detectLineEnding(text);
  const indent = detectPropertyIndent(text);
  const itemIndent = `${indent}    `;
  const rawArrayBody = text.slice(property.valueStart + 1, closingBracket).trim();
  const insertText = rawArrayBody
    ? `,${eol}${itemIndent}${JSON.stringify(settingName)}`
    : `${eol}${itemIndent}${JSON.stringify(settingName)}${eol}${indent}`;
  return {
    text: text.slice(0, closingBracket) + insertText + text.slice(closingBracket),
    changed: true
  };
}

function cleanupSettingsFile(filePath, dryRun) {
  if (!fs.existsSync(filePath)) {
    return { filePath, action: "missing" };
  }
  const text = fs.readFileSync(filePath, "utf8");
  const property = findTopLevelProperty(text, settingName);
  if (!property) {
    return { filePath, action: "unchanged", reason: "setting-not-found" };
  }
  if (!isManagedWrapper(property.value)) {
    return { filePath, action: "unchanged", reason: "setting-not-managed" };
  }

  const removedText = removeProperty(text, property);
  const { text: nextText } = addIgnoredCliExecutable(removedText);
  if (!dryRun) {
    fs.writeFileSync(filePath, nextText, "utf8");
  }
  return { filePath, action: dryRun ? "would-remove" : "removed" };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function cleanupSyncSettingsFile(filePath, dryRun) {
  if (!fs.existsSync(filePath)) {
    return { filePath, action: "missing" };
  }

  const text = fs.readFileSync(filePath, "utf8");
  const outer = parseJson(text);
  if (!outer || typeof outer !== "object" || Array.isArray(outer)) {
    return { filePath, action: "unchanged", reason: "invalid-sync-cache" };
  }

  const syncData = outer.syncData;
  if (!syncData || typeof syncData !== "object" || Array.isArray(syncData)) {
    return { filePath, action: "unchanged", reason: "sync-data-not-found" };
  }

  const contentRaw = syncData.content;
  if (typeof contentRaw !== "string") {
    return { filePath, action: "unchanged", reason: "sync-content-not-found" };
  }

  const content = parseJson(contentRaw);
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    return { filePath, action: "unchanged", reason: "invalid-sync-content" };
  }

  const settingsRaw = content.settings;
  if (typeof settingsRaw !== "string") {
    return { filePath, action: "unchanged", reason: "sync-settings-not-found" };
  }

  const property = findTopLevelProperty(settingsRaw, settingName);
  if (!property) {
    return { filePath, action: "unchanged", reason: "setting-not-found" };
  }
  if (!isManagedWrapper(property.value)) {
    return { filePath, action: "unchanged", reason: "setting-not-managed" };
  }

  const removedSettings = removeProperty(settingsRaw, property);
  content.settings = addIgnoredCliExecutable(removedSettings).text;
  syncData.content = JSON.stringify(content);
  const nextText = JSON.stringify(outer);
  if (!dryRun) {
    fs.writeFileSync(filePath, nextText, "utf8");
  }
  return { filePath, action: dryRun ? "would-remove-sync-cache" : "removed-sync-cache" };
}

function runCleanup(options = {}) {
  const dryRun = Boolean(options.dryRun);
  return [
    ...settingsCandidates().map((candidate) => cleanupSettingsFile(candidate, dryRun)),
    ...syncSettingsCandidates().map((candidate) => cleanupSyncSettingsFile(candidate, dryRun))
  ];
}

function main(argv) {
  const results = runCleanup({ dryRun: argv.includes("--dry-run") });
  for (const result of results) {
    if (result.action === "missing") {
      continue;
    }
    const suffix = result.reason ? ` (${result.reason})` : "";
    console.log(`[codex-route-manager] ${result.action}: ${result.filePath}${suffix}`);
  }
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = {
  runCleanup
};
