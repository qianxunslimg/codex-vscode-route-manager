import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { execFile as execFileCallback } from "node:child_process";
import * as vscode from "vscode";

const execFile = promisify(execFileCallback);

const scriptNames = [
  "codex-strip-tools-proxy.py",
  "codex-strip-tools-start",
  "codex-strip-tools-stop",
  "codex-strip-tools-status",
  "codex-vscode-wrapper"
];
const cliExecutableSetting = "chatgpt.cliExecutable";
const originalCliExecutableKey = "chatgptCliExecutable.originalGlobalValue";

type Mode = "account" | "relay";
type Language = "zh-CN" | "en";

interface ExtensionPaths {
  codexConfigFile: string;
  stripToolsConfigFile: string;
  stripToolsCredentialsFile: string;
  proxyHost: string;
  proxyPort: number;
  proxyPidFile: string;
  proxyLogFile: string;
  proxyUpstreamFile: string;
  proxyStateFile: string;
  relayHealthFile: string;
}

interface StoredCliExecutable {
  value?: string;
}

interface ProxyStatus {
  ready: boolean;
  pid?: number;
  upstream?: string;
}

interface RuntimeAppServerStatus {
  running: boolean;
  processCount: number;
  pid?: number;
  providerId?: string;
  mode?: Mode;
  matchesConfig?: boolean;
}

interface RelayConfig {
  id: string;
  name: string;
  baseUrl: string;
  envKey: string;
  wireApi: string;
}

interface StripToolsProxyConfig {
  enabled: boolean;
  host: string;
  port: number;
  pidFile: string;
  logFile: string;
  upstreamFile: string;
  stateFile: string;
  stripTools: StripTool[];
}

interface StripToolsConfig {
  mode: Mode;
  activeRelay?: string;
  proxy: StripToolsProxyConfig;
  health: RelayHealthConfig;
  relays: RelayConfig[];
}

interface RelayFormPayload {
  relayId?: string;
  name?: string;
  baseUrl?: string;
  envKey?: string;
  wireApi?: string;
  apiKey?: string;
}

interface RelayHealthFormPayload {
  enabled?: boolean;
  intervalMinutes?: number;
}

interface RecentProxyRequest {
  requestId: string;
  title?: string;
  model?: string;
  status?: number;
  durationMs?: number;
  totalTokens?: number;
  removedTools: string[];
  path?: string;
  timestamp?: string;
}

interface RelayHealthConfig {
  enabled: boolean;
  intervalMinutes: number;
}

interface RelayHealthStatus {
  relayId: string;
  ok: boolean;
  checkedAt: string;
  durationMs: number;
  status?: number;
  error?: string;
}

type StripTool = "image_generation";

const stripToolOptions: StripTool[] = ["image_generation"];
const defaultStripTools: StripTool[] = ["image_generation"];
const defaultRelayHealthConfig: RelayHealthConfig = {
  enabled: false,
  intervalMinutes: 30
};
const relayHealthTimeoutMs = 10_000;
const extensionDisplayName = "Codex Route Manager";
const repositoryUrl = "https://github.com/qianxunslimg/codex-vscode-route-manager";
const commandNamespace = "codexRouteManager";
const configurationNamespace = "codexRouteManager";

const messages = {
  "zh-CN": {
    active: "当前",
    accountMode: "OpenAI 账号",
    accountModeMeta: "直连 OpenAI 账号",
    accountModeStartWarning: "当前正在使用 OpenAI 账号。请先启用中转站，再启动代理。",
    accountModeEnabled: "OpenAI 账号已启用。",
    accountProvider: "OpenAI 账号",
    actions: "操作",
    addRelay: "添加中转站",
    activeRelay: "当前中转站",
    chooseRelayProvider: "选择 Codex 中转站 provider",
    configAndPaths: "配置路径",
    credential: "凭据",
    credentialConfigured: "已配置",
    credentialMissing: "未配置",
    credentialNotRequired: "不需要",
    dashboardTitle: "Codex 模式管理",
    dashboardCredit: "by qianxunslimg",
    deleteRelay: "删除中转站",
    editRelay: "编辑中转站",
    apiKey: "API Key",
    cancel: "取消",
    envKey: "环境变量",
    runtimePrepareFailed: "Codex Route Manager 插件运行时准备失败",
    relaySaved: "中转站已保存。",
    saveRelay: "保存中转站",
    logNotFound: "代理日志不存在",
    manageRelays: "中转站管理",
    mode: "模式",
    modeSwitch: "模式切换",
    configuredMode: "配置模式",
    noProvidersFound: "没有找到可用中转站。",
    noRecentRequests: "还没有代理请求记录",
    noRelayConfigured: "还没有配置中转站",
    openLog: "打开日志",
    openPanel: "点击打开控制台",
    panelTitle: "Codex Route Manager",
    pid: "PID",
    provider: "Provider",
    proxy: "代理",
    proxyAddress: "代理地址",
    proxyAddressInactive: "未启用",
    proxyAdvancedSubtitle: "通常保持关闭；仅在中转站不兼容 image_generation 时启用。",
    proxyAdvancedTitle: "高级代理设置",
    proxyDisabled: "直连",
    proxyDisabledMessage: "代理已关闭，将直连当前中转站。",
    proxyEnabledMessage: "代理已启用。",
    proxyActiveFilters: "当前过滤",
    proxyHelpBody: "VS Code Codex 当前可能忽略关闭 image_generation 的配置。有些中转站不支持这个工具时，请求会失败。本地代理只在中转站模式下拦截请求并移除不兼容工具，其他时候建议保持关闭。",
    proxyHelpTitle: "代理的作用",
    proxyFilterPreset: "过滤预设",
    proxyFilterPresetHint: "仅在启用代理后生效",
    proxyFilters: "过滤工具",
    proxyFiltersInactive: "未生效",
    proxyNativePath: "关闭后直连当前中转站",
    proxyFiltersSaved: "过滤工具已保存。",
    proxyOff: "未运行",
    proxyOn: "运行中",
    proxyRequestLog: "代理请求",
    proxyStarted: "Codex Route Manager 代理已启动。",
    proxyStopped: "Codex Route Manager 代理已停止。",
    proxyWhenNeeded: "中转站报 image_generation 相关错误时再启用",
    refresh: "刷新",
    relayHealth: "连通性",
    relayHealthAuto: "定时测试",
    relayHealthCheckedAt: "上次",
    relayHealthDisabled: "未开启",
    relayHealthEnabled: "已开启",
    relayHealthFailed: "异常",
    relayHealthInterval: "间隔分钟",
    relayHealthOk: "正常",
    relayHealthRunning: "正在测试中转站...",
    relayHealthSave: "保存设置",
    relayHealthSaved: "自动测试设置已保存。",
    relayHealthSettings: "自动测试",
    relayHealthUnknown: "未测试",
    relayMode: "中转站",
    relayModeEnabled: "中转站模式已启用",
    relayDirectMeta: "直连当前中转站",
    relayModeMeta: "使用当前中转站",
    relayName: "名称",
    relayUrl: "Base URL",
    recentRequests: "最近代理请求",
    reloadPrompt: "重载 VS Code 后 Codex app-server 会重新启动。",
    reloadWindow: "重载窗口",
    repository: "GitHub 仓库",
    runtimeMatchesConfig: "已同步",
    runtimeNeedsReload: "待重载",
    runtimeNotRunning: "未运行",
    runtimeStatus: "运行中 app-server",
    runtimeUnknown: "未知",
    selectAccountDescription: "直连 OpenAI 账号，并停止本地代理",
    selectRelayDescription: "选择 provider",
    saveProxyFilters: "保存过滤",
    showStatus: "查看状态",
    startProxy: "启用代理",
    status: "状态",
    statusBarName: "Codex Route Manager",
    stopProxy: "关闭代理",
    stripToolsConfig: "插件配置",
    stripToolsCredentials: "凭据文件",
    testAllRelays: "测试全部",
    testRelay: "测试",
    testRelaysFinished: "中转站测试完成。",
    toolImageGeneration: "image_generation",
    totalTokens: "总 token",
    upstream: "Upstream",
    useAccountMode: "使用 OpenAI 账号",
    useRelay: "使用",
    useRelayMode: "使用中转站"
  },
  en: {
    active: "Active",
    accountMode: "OpenAI Account",
    accountModeMeta: "Direct OpenAI account",
    accountModeStartWarning: "OpenAI Account is active. Enable a relay before starting the proxy.",
    accountModeEnabled: "OpenAI Account enabled.",
    accountProvider: "OpenAI Account",
    actions: "Actions",
    addRelay: "Add Relay",
    activeRelay: "Active Relay",
    chooseRelayProvider: "Choose Codex relay provider",
    configAndPaths: "Config Paths",
    credential: "Credential",
    credentialConfigured: "Configured",
    credentialMissing: "Missing",
    credentialNotRequired: "Not required",
    dashboardTitle: "Codex Mode Manager",
    dashboardCredit: "by qianxunslimg",
    deleteRelay: "Delete Relay",
    editRelay: "Edit Relay",
    apiKey: "API Key",
    cancel: "Cancel",
    envKey: "Env Key",
    runtimePrepareFailed: "Codex Route Manager runtime preparation failed",
    relaySaved: "Relay saved.",
    saveRelay: "Save Relay",
    logNotFound: "Proxy log not found",
    manageRelays: "Relay Management",
    mode: "Mode",
    modeSwitch: "Mode Switch",
    configuredMode: "Configured Mode",
    noProvidersFound: "No relays configured.",
    noRecentRequests: "No proxy request records yet.",
    noRelayConfigured: "No relay configured yet",
    openLog: "Open Log",
    openPanel: "Click to open dashboard",
    panelTitle: "Codex Route Manager",
    pid: "PID",
    provider: "Provider",
    proxy: "Proxy",
    proxyAddress: "Proxy Address",
    proxyAddressInactive: "Not enabled",
    proxyAdvancedSubtitle: "Usually keep this off; enable it only when a relay is incompatible with image_generation.",
    proxyAdvancedTitle: "Advanced Proxy Settings",
    proxyDisabled: "Direct",
    proxyDisabledMessage: "Proxy disabled. The active relay will be used directly.",
    proxyEnabledMessage: "Proxy enabled.",
    proxyActiveFilters: "Active Filters",
    proxyHelpBody: "VS Code Codex may ignore the setting that disables image_generation. Some relays reject requests containing that tool. The local proxy only intercepts relay-mode requests and removes incompatible tools; otherwise it should stay off.",
    proxyHelpTitle: "What the proxy does",
    proxyFilterPreset: "Filter Preset",
    proxyFilterPresetHint: "Only applies when the proxy is enabled.",
    proxyFilters: "Filtered Tools",
    proxyFiltersInactive: "Inactive",
    proxyNativePath: "When off, requests go directly to the active relay.",
    proxyFiltersSaved: "Filtered tools saved.",
    proxyOff: "Stopped",
    proxyOn: "Running",
    proxyRequestLog: "Proxy Requests",
    proxyStarted: "Codex Route Manager proxy started.",
    proxyStopped: "Codex Route Manager proxy stopped.",
    proxyWhenNeeded: "Enable only after image_generation errors from a relay",
    refresh: "Refresh",
    relayHealth: "Health",
    relayHealthAuto: "Scheduled Test",
    relayHealthCheckedAt: "Last",
    relayHealthDisabled: "Off",
    relayHealthEnabled: "On",
    relayHealthFailed: "Failed",
    relayHealthInterval: "Interval Minutes",
    relayHealthOk: "OK",
    relayHealthRunning: "Testing relays...",
    relayHealthSave: "Save Settings",
    relayHealthSaved: "Health check settings saved.",
    relayHealthSettings: "Auto Test",
    relayHealthUnknown: "Not tested",
    relayMode: "Relay Mode",
    relayModeEnabled: "Relay mode enabled",
    relayDirectMeta: "Direct active relay",
    relayModeMeta: "Use the active relay",
    relayName: "Name",
    relayUrl: "Base URL",
    recentRequests: "Recent Proxy Requests",
    reloadPrompt: "Reload VS Code to restart Codex app-server.",
    reloadWindow: "Reload Window",
    repository: "GitHub Repository",
    runtimeMatchesConfig: "Synced",
    runtimeNeedsReload: "Reload Pending",
    runtimeNotRunning: "Not running",
    runtimeStatus: "Running app-server",
    runtimeUnknown: "Unknown",
    selectAccountDescription: "Use OpenAI account directly and stop the local proxy",
    selectRelayDescription: "Choose a provider",
    saveProxyFilters: "Save Filters",
    showStatus: "Show Status",
    startProxy: "Enable Proxy",
    status: "Status",
    statusBarName: "Codex Route Manager",
    stopProxy: "Disable Proxy",
    stripToolsConfig: "Plugin Config",
    stripToolsCredentials: "Credentials File",
    testAllRelays: "Test All",
    testRelay: "Test",
    testRelaysFinished: "Relay test finished.",
    toolImageGeneration: "image_generation",
    totalTokens: "Total tokens",
    upstream: "Upstream",
    useAccountMode: "Use OpenAI Account",
    useRelay: "Use",
    useRelayMode: "Use Relay Mode"
  }
} as const;

type MessageKey = keyof (typeof messages)["zh-CN"];

let statusBar: vscode.StatusBarItem;
let dashboardPanel: vscode.WebviewPanel | undefined;
let activeContext: vscode.ExtensionContext | undefined;
let relayHealthRunInFlight = false;

function commandId(name: string): string {
  return `${commandNamespace}.${name}`;
}

export function activate(context: vscode.ExtensionContext) {
  activeContext = context;
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, -10000);
  statusBar.command = commandId("openDashboard");
  statusBar.tooltip = extensionDisplayName;
  statusBar.name = extensionDisplayName;
  context.subscriptions.push(statusBar);

  context.subscriptions.push(
    vscode.commands.registerCommand(commandId("openDashboard"), () => openDashboard(context)),
    vscode.commands.registerCommand(commandId("showStatus"), () => showStatus(context)),
    vscode.commands.registerCommand(commandId("quickSwitchMode"), () => quickSwitchMode(context)),
    vscode.commands.registerCommand(commandId("setAccountMode"), () => setAccountMode(context)),
    vscode.commands.registerCommand(commandId("setRelayMode"), () => setRelayMode(context)),
    vscode.commands.registerCommand(commandId("startProxy"), () => startProxy(context)),
    vscode.commands.registerCommand(commandId("stopProxy"), () => stopProxy(context)),
    vscode.commands.registerCommand(commandId("openLog"), () => openLog(context)),
    vscode.commands.registerCommand(commandId("testAllRelays"), () => runRelayHealthChecks(context, undefined, true))
  );

  void preparePluginRuntime(context)
    .catch((error: unknown) => {
      vscode.window.showWarningMessage(`${tr("runtimePrepareFailed")}: ${String(error)}`);
    })
    .finally(() => void refreshStatusBar(context));
  const timer = setInterval(() => void refreshStatusBar(context), 30_000);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
  const healthTimer = setInterval(() => void maybeRunScheduledRelayHealthChecks(context), 60_000);
  context.subscriptions.push({ dispose: () => clearInterval(healthTimer) });
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(configurationNamespace)) {
        void refreshStatusBar(context);
        void refreshDashboard(context);
      }
    })
  );
}

export function deactivate() {
  return activeContext ? releasePluginRuntime(activeContext) : undefined;
}

function expandHome(filePath: string): string {
  if (filePath === "~") {
    return os.homedir();
  }
  if (filePath.startsWith("~/")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function configurationValue<T>(key: string, defaultValue: T): T {
  return vscode.workspace.getConfiguration(configurationNamespace).get<T>(key, defaultValue);
}

function getPaths(): ExtensionPaths {
  const storageRoot = getStorageRoot();
  return {
    codexConfigFile: expandHome(configurationValue("codexConfigFile", "~/.codex/config.toml")),
    stripToolsConfigFile: path.join(storageRoot, "config.toml"),
    stripToolsCredentialsFile: path.join(storageRoot, "credentials.env"),
    proxyHost: configurationValue("proxyHost", "127.0.0.1"),
    proxyPort: configurationValue("proxyPort", 18765),
    proxyPidFile: path.join(storageRoot, "proxy.pid"),
    proxyLogFile: path.join(storageRoot, "proxy.log"),
    proxyUpstreamFile: path.join(storageRoot, "proxy.upstream"),
    proxyStateFile: path.join(storageRoot, "proxy.state"),
    relayHealthFile: path.join(storageRoot, "relay-health.json")
  };
}

function getStorageRoot(): string {
  if (!activeContext) {
    throw new Error(`${extensionDisplayName} extension context is not ready.`);
  }
  return activeContext.globalStorageUri.fsPath;
}

function runtimeEnvPath(context: vscode.ExtensionContext): string {
  return resourceScriptPath(context, "codex-strip-tools-runtime.env");
}

function managerCliExecutable(context: vscode.ExtensionContext): string {
  return resourceScriptPath(context, "codex-vscode-wrapper");
}

function normalizeExecutablePath(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  return path.normalize(expandHome(value));
}

function isManagedCliExecutable(value: string | undefined, context: vscode.ExtensionContext): boolean {
  const normalized = normalizeExecutablePath(value);
  if (!normalized) {
    return false;
  }
  if (normalized === normalizeExecutablePath(managerCliExecutable(context))) {
    return true;
  }
  return false;
}

function currentGlobalCliExecutable(): string | undefined {
  return vscode.workspace.getConfiguration().inspect<string>(cliExecutableSetting)?.globalValue;
}

async function claimCliExecutable(context: vscode.ExtensionContext): Promise<void> {
  const currentGlobalValue = currentGlobalCliExecutable();
  if (!isManagedCliExecutable(currentGlobalValue, context)) {
    const stored = context.globalState.get<StoredCliExecutable>(originalCliExecutableKey);
    if (!stored) {
      await context.globalState.update(originalCliExecutableKey, { value: currentGlobalValue });
    }
  }

  if (normalizeExecutablePath(currentGlobalValue) !== normalizeExecutablePath(managerCliExecutable(context))) {
    await vscode.workspace
      .getConfiguration()
      .update(cliExecutableSetting, managerCliExecutable(context), vscode.ConfigurationTarget.Global);
  }
}

async function restoreCliExecutable(context: vscode.ExtensionContext): Promise<void> {
  const currentGlobalValue = currentGlobalCliExecutable();
  if (isManagedCliExecutable(currentGlobalValue, context)) {
    const stored = context.globalState.get<StoredCliExecutable>(originalCliExecutableKey);
    await vscode.workspace
      .getConfiguration()
      .update(cliExecutableSetting, stored?.value, vscode.ConfigurationTarget.Global);
  }
  await context.globalState.update(originalCliExecutableKey, undefined);
}

function getLanguage(): Language {
  return configurationValue<string>("language", "zh-CN") === "en" ? "en" : "zh-CN";
}

function tr(key: MessageKey, language: Language = getLanguage()): string {
  return messages[language][key];
}

function modeLabel(mode: Mode, language: Language = getLanguage()): string {
  return mode === "relay" ? tr("relayMode", language) : tr("accountMode", language);
}

function proxyLabel(enabled: boolean, ready: boolean, language: Language = getLanguage()): string {
  if (!enabled) {
    return tr("proxyDisabled", language);
  }
  return ready ? tr("proxyOn", language) : tr("proxyOff", language);
}

function runtimeStatusLabel(status: RuntimeAppServerStatus, language: Language = getLanguage()): string {
  if (!status.running) {
    return tr("runtimeNotRunning", language);
  }
  const provider = status.providerId ?? tr("runtimeUnknown", language);
  const countSuffix =
    status.processCount > 1
      ? ` / ${language === "zh-CN" ? `${status.processCount} 个 VS Code 窗口` : `${status.processCount} VS Code windows`}`
      : "";
  const stateSuffix = status.matchesConfig === false ? ` / ${tr("runtimeNeedsReload", language)}` : "";
  return `${provider}${countSuffix}${stateSuffix}`;
}

function stripToolLabel(tool: StripTool, language: Language = getLanguage()): string {
  switch (tool) {
    case "image_generation":
      return tr("toolImageGeneration", language);
  }
}

function resourceScriptPath(context: vscode.ExtensionContext, name: string): string {
  return path.join(context.extensionPath, "resources", "scripts", name);
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readTextIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

function stripComment(line: string): string {
  let quote: string | undefined;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote === "\"" && char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "\"" || char === "'") {
      if (quote === char) {
        quote = undefined;
      } else if (!quote) {
        quote = char;
      }
      continue;
    }
    if (char === "#" && !quote) {
      return line.slice(0, index);
    }
  }
  return line;
}

function htmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function pickNonce(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let nonce = "";
  for (let index = 0; index < 32; index += 1) {
    nonce += chars[Math.floor(Math.random() * chars.length)];
  }
  return nonce;
}

function ensureTrailingNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

function defaultProxyConfig(paths: ExtensionPaths): StripToolsProxyConfig {
  return {
    enabled: false,
    host: paths.proxyHost,
    port: paths.proxyPort,
    pidFile: paths.proxyPidFile,
    logFile: paths.proxyLogFile,
    upstreamFile: paths.proxyUpstreamFile,
    stateFile: paths.proxyStateFile,
    stripTools: [...defaultStripTools]
  };
}

function defaultStripToolsConfig(paths: ExtensionPaths): StripToolsConfig {
  return {
    mode: "account",
    proxy: defaultProxyConfig(paths),
    health: { ...defaultRelayHealthConfig },
    relays: []
  };
}

function parseTomlValue(rawValue: string): string | number | boolean | string[] {
  const value = rawValue.trim();
  if (value.startsWith("\"")) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, value.endsWith("\"") ? -1 : undefined);
    }
  }
  if (value.startsWith("'")) {
    return value.slice(1, value.endsWith("'") ? -1 : undefined);
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  if (value.startsWith("[")) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
        return parsed;
      }
    } catch {
      return value;
    }
  }
  const numberValue = Number(value);
  if (Number.isFinite(numberValue) && /^-?\d+(\.\d+)?$/.test(value)) {
    return numberValue;
  }
  return value;
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function normalizeRelayId(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "relay"
  );
}

function nextRelayId(baseName: string, relays: RelayConfig[]): string {
  const used = new Set(relays.map((relay) => relay.id));
  const base = normalizeRelayId(baseName);
  if (!used.has(base)) {
    return base;
  }
  for (let index = 2; ; index += 1) {
    const candidate = `${base}-${index}`;
    if (!used.has(candidate)) {
      return candidate;
    }
  }
}

function defaultEnvKey(relayId: string): string {
  const suffix = relayId.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "RELAY";
  return `CODEX_RELAY_${suffix}_API_KEY`;
}

function isValidEnvKey(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}

function isStripTool(value: string): value is StripTool {
  return (stripToolOptions as string[]).includes(value);
}

function normalizeStripTools(values: Iterable<string>): StripTool[] {
  const unique = new Set<StripTool>();
  for (const rawValue of values) {
    const value = rawValue.trim();
    if (isStripTool(value)) {
      unique.add(value);
    }
  }
  return stripToolOptions.filter((tool) => unique.has(tool));
}

function parseStripToolsValue(value: string | string[]): StripTool[] {
  if (Array.isArray(value)) {
    return normalizeStripTools(value);
  }
  return normalizeStripTools(value.split(","));
}

function normalizeRelayHealthInterval(value: number): number {
  if (!Number.isFinite(value)) {
    return defaultRelayHealthConfig.intervalMinutes;
  }
  return Math.min(1440, Math.max(1, Math.floor(value)));
}

function parseStripToolsConfig(text: string, paths: ExtensionPaths): StripToolsConfig {
  const config = defaultStripToolsConfig(paths);
  const relays = new Map<string, RelayConfig>();
  let section: "root" | "proxy" | "health" | "relay" | "other" = "root";
  let currentRelayId = "";

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripComment(rawLine).trim();
    if (!line) {
      continue;
    }

    const relaySection = /^\[relays\.([A-Za-z0-9_-]+)\]$/.exec(line);
    if (relaySection) {
      section = "relay";
      currentRelayId = relaySection[1];
      relays.set(currentRelayId, {
        id: currentRelayId,
        name: currentRelayId,
        baseUrl: "",
        envKey: defaultEnvKey(currentRelayId),
        wireApi: "responses"
      });
      continue;
    }

    if (line === "[proxy]") {
      section = "proxy";
      currentRelayId = "";
      continue;
    }

    if (line === "[health]") {
      section = "health";
      currentRelayId = "";
      continue;
    }

    if (/^\[[^\]]+\]$/.test(line)) {
      section = "other";
      currentRelayId = "";
      continue;
    }

    const match = /^([A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(line);
    if (!match) {
      continue;
    }

    const key = match[1];
    const value = parseTomlValue(match[2]);
    const stringValue = String(value);

    if (section === "root") {
      if (key === "mode" && (stringValue === "account" || stringValue === "relay")) {
        config.mode = stringValue;
      } else if (key === "active_relay") {
        config.activeRelay = stringValue || undefined;
      }
      continue;
    }

    if (section === "proxy") {
      if (key === "enabled" && typeof value === "boolean") {
        config.proxy.enabled = value;
      } else if (key === "host") {
        config.proxy.host = stringValue;
      } else if (key === "port" && typeof value === "number") {
        config.proxy.port = value;
      } else if (key === "pid_file") {
        config.proxy.pidFile = expandHome(stringValue);
      } else if (key === "log_file") {
        config.proxy.logFile = expandHome(stringValue);
      } else if (key === "upstream_file") {
        config.proxy.upstreamFile = expandHome(stringValue);
      } else if (key === "state_file") {
        config.proxy.stateFile = expandHome(stringValue);
      } else if (key === "strip_tools" && (typeof value === "string" || Array.isArray(value))) {
        config.proxy.stripTools = parseStripToolsValue(value);
      }
      continue;
    }

    if (section === "health") {
      if (key === "enabled" && typeof value === "boolean") {
        config.health.enabled = value;
      } else if (key === "interval_minutes" && typeof value === "number") {
        config.health.intervalMinutes = normalizeRelayHealthInterval(value);
      }
      continue;
    }

    if (section === "relay" && currentRelayId) {
      const relay = relays.get(currentRelayId);
      if (!relay) {
        continue;
      }
      if (key === "name") {
        relay.name = stringValue;
      } else if (key === "base_url") {
        relay.baseUrl = stringValue.replace(/\/+$/, "");
      } else if (key === "env_key") {
        relay.envKey = stringValue;
      } else if (key === "wire_api") {
        relay.wireApi = stringValue || "responses";
      }
    }
  }

  config.relays = [...relays.values()]
    .filter((relay) => relay.baseUrl && isValidEnvKey(relay.envKey))
    .sort((left, right) => left.id.localeCompare(right.id));

  if (config.activeRelay && !config.relays.some((relay) => relay.id === config.activeRelay)) {
    config.activeRelay = config.relays[0]?.id;
  }
  if (config.mode === "relay" && !config.activeRelay) {
    config.mode = "account";
  }
  config.proxy.pidFile = paths.proxyPidFile;
  config.proxy.logFile = paths.proxyLogFile;
  config.proxy.upstreamFile = paths.proxyUpstreamFile;
  config.proxy.stateFile = paths.proxyStateFile;
  return config;
}

async function readStripToolsConfig(paths: ExtensionPaths): Promise<StripToolsConfig> {
  const text = await readTextIfExists(paths.stripToolsConfigFile);
  if (!text) {
    return defaultStripToolsConfig(paths);
  }
  return parseStripToolsConfig(text, paths);
}

function serializeStripToolsConfig(config: StripToolsConfig): string {
  const activeRelay = config.activeRelay ?? "";
  const lines = [
    `mode = ${tomlString(config.mode)}`,
    `active_relay = ${tomlString(activeRelay)}`,
    "",
    "[proxy]",
    `enabled = ${config.proxy.enabled ? "true" : "false"}`,
    `host = ${tomlString(config.proxy.host)}`,
    `port = ${config.proxy.port}`,
    `pid_file = ${tomlString(config.proxy.pidFile)}`,
    `log_file = ${tomlString(config.proxy.logFile)}`,
    `upstream_file = ${tomlString(config.proxy.upstreamFile)}`,
    `state_file = ${tomlString(config.proxy.stateFile)}`,
    `strip_tools = ${tomlString(config.proxy.stripTools.join(","))}`,
    "",
    "[health]",
    `enabled = ${config.health.enabled ? "true" : "false"}`,
    `interval_minutes = ${normalizeRelayHealthInterval(config.health.intervalMinutes)}`
  ];

  for (const relay of config.relays) {
    lines.push(
      "",
      `[relays.${relay.id}]`,
      `name = ${tomlString(relay.name)}`,
      `base_url = ${tomlString(relay.baseUrl.replace(/\/+$/, ""))}`,
      `env_key = ${tomlString(relay.envKey)}`,
      `wire_api = ${tomlString(relay.wireApi || "responses")}`
    );
  }

  return `${lines.join("\n")}\n`;
}

async function writeStripToolsConfig(paths: ExtensionPaths, config: StripToolsConfig): Promise<void> {
  await fs.mkdir(path.dirname(paths.stripToolsConfigFile), { recursive: true });
  await fs.writeFile(paths.stripToolsConfigFile, serializeStripToolsConfig(config), "utf8");
}

function parseCredentialValue(rawValue: string): string {
  const value = rawValue.trim();
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1);
  }
  if (value.startsWith("\"") && value.endsWith("\"")) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  return value;
}

async function readCredentials(paths: ExtensionPaths): Promise<Map<string, string>> {
  const credentials = new Map<string, string>();
  const text = await readTextIfExists(paths.stripToolsCredentialsFile);
  if (!text) {
    return credentials;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match) {
      credentials.set(match[1], parseCredentialValue(match[2]));
    }
  }
  return credentials;
}

function shellString(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

async function writeCredentials(paths: ExtensionPaths, credentials: Map<string, string>): Promise<void> {
  await fs.mkdir(path.dirname(paths.stripToolsCredentialsFile), { recursive: true });
  const lines = [...credentials.entries()]
    .filter(([, value]) => value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `export ${key}=${shellString(value)}`);
  await fs.writeFile(paths.stripToolsCredentialsFile, ensureTrailingNewline(lines.join("\n")), "utf8");
  await fs.chmod(paths.stripToolsCredentialsFile, 0o600);
}

function relayHealthStatusFromValue(value: unknown): RelayHealthStatus | undefined {
  const record = asRecord(value);
  const relayId = asString(record?.relayId);
  const checkedAt = asString(record?.checkedAt);
  const durationMs = asNumber(record?.durationMs);
  if (!relayId || !checkedAt || durationMs === undefined || typeof record?.ok !== "boolean") {
    return undefined;
  }
  return {
    relayId,
    ok: record.ok,
    checkedAt,
    durationMs,
    status: asNumber(record.status),
    error: asString(record.error)
  };
}

async function readRelayHealthStatuses(filePath: string): Promise<Map<string, RelayHealthStatus>> {
  const statuses = new Map<string, RelayHealthStatus>();
  const text = await readTextIfExists(filePath);
  if (!text) {
    return statuses;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    const values = Array.isArray(parsed) ? parsed : Object.values(asRecord(parsed) ?? {});
    for (const value of values) {
      const status = relayHealthStatusFromValue(value);
      if (status) {
        statuses.set(status.relayId, status);
      }
    }
  } catch {
    return statuses;
  }
  return statuses;
}

async function writeRelayHealthStatuses(filePath: string, statuses: Map<string, RelayHealthStatus>): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const sorted = [...statuses.values()].sort((left, right) => left.relayId.localeCompare(right.relayId));
  await fs.writeFile(filePath, `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
}

function truncateText(value: string, maxLength = 180): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;
}

function relayModelsUrl(relay: RelayConfig): URL {
  return new URL(`${relay.baseUrl.replace(/\/+$/, "")}/models`);
}

async function testRelayHealth(relay: RelayConfig, apiKey: string | undefined): Promise<RelayHealthStatus> {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();
  if (!apiKey) {
    return {
      relayId: relay.id,
      ok: false,
      checkedAt,
      durationMs: 0,
      error: "API key is missing"
    };
  }

  try {
    const url = relayModelsUrl(relay);
    const client = url.protocol === "http:" ? http : https;
    return await new Promise<RelayHealthStatus>((resolve) => {
      const request = client.request(
        url,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${apiKey}`
          },
          timeout: relayHealthTimeoutMs
        },
        (response) => {
          response.resume();
          response.on("end", () => {
            const status = response.statusCode;
            const ok = status !== undefined && status >= 200 && status < 400;
            resolve({
              relayId: relay.id,
              ok,
              checkedAt,
              durationMs: Date.now() - startedAt,
              status,
              error: ok ? undefined : `HTTP ${status ?? "-"}`
            });
          });
        }
      );
      request.on("timeout", () => request.destroy(new Error("timeout")));
      request.on("error", (error) => {
        resolve({
          relayId: relay.id,
          ok: false,
          checkedAt,
          durationMs: Date.now() - startedAt,
          error: truncateText(error.message || String(error))
        });
      });
      request.end();
    });
  } catch (error) {
    return {
      relayId: relay.id,
      ok: false,
      checkedAt,
      durationMs: Date.now() - startedAt,
      error: truncateText(error instanceof Error ? error.message : String(error))
    };
  }
}

async function runRelayHealthChecks(
  context: vscode.ExtensionContext,
  relayId?: string,
  showProgress = false
): Promise<void> {
  if (relayHealthRunInFlight) {
    return;
  }

  relayHealthRunInFlight = true;
  try {
    await preparePluginRuntime(context);
    const paths = getPaths();
    const config = await readStripToolsConfig(paths);
    const credentials = await readCredentials(paths);
    const statuses = await readRelayHealthStatuses(paths.relayHealthFile);
    const relays = relayId
      ? config.relays.filter((relay) => relay.id === relayId)
      : config.relays;

    if (!relays.length) {
      if (showProgress) {
        vscode.window.showWarningMessage(tr("noProvidersFound"));
      }
      return;
    }

    const run = async () => {
      const results = await Promise.all(
        relays.map((relay) => testRelayHealth(relay, credentials.get(relay.envKey)))
      );
      for (const result of results) {
        statuses.set(result.relayId, result);
      }
      await writeRelayHealthStatuses(paths.relayHealthFile, statuses);
      await refreshDashboard(context);
      const passed = results.filter((result) => result.ok).length;
      return { passed, total: results.length };
    };

    const summary = showProgress
      ? await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: tr("relayHealthRunning")
          },
          run
        )
      : await run();

    if (showProgress) {
      vscode.window.showInformationMessage(`${tr("testRelaysFinished")} ${summary.passed}/${summary.total}`);
    }
  } finally {
    relayHealthRunInFlight = false;
  }
}

async function maybeRunScheduledRelayHealthChecks(context: vscode.ExtensionContext): Promise<void> {
  if (relayHealthRunInFlight) {
    return;
  }
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  if (!config.health.enabled || !config.relays.length) {
    return;
  }

  const statuses = await readRelayHealthStatuses(paths.relayHealthFile);
  const intervalMs = normalizeRelayHealthInterval(config.health.intervalMinutes) * 60 * 1000;
  const now = Date.now();
  const shouldRun = config.relays.some((relay) => {
    const status = statuses.get(relay.id);
    if (!status) {
      return true;
    }
    const checkedAt = Date.parse(status.checkedAt);
    return !Number.isFinite(checkedAt) || now - checkedAt >= intervalMs;
  });

  if (shouldRun) {
    await runRelayHealthChecks(context, undefined, false);
  }
}

async function ensureStripToolsConfig(paths: ExtensionPaths): Promise<void> {
  const existing = await readTextIfExists(paths.stripToolsConfigFile);
  if (!existing) {
    await writeStripToolsConfig(paths, defaultStripToolsConfig(paths));
    return;
  }

  const config = parseStripToolsConfig(existing, paths);
  const normalized = serializeStripToolsConfig(config);
  if (normalized !== existing) {
    await writeStripToolsConfig(paths, config);
  }
}

async function writeRuntimeEnv(context: vscode.ExtensionContext, paths: ExtensionPaths): Promise<void> {
  const values = new Map<string, string>([
    ["CODEX_CONFIG_FILE", paths.codexConfigFile],
    ["CODEX_STRIP_TOOLS_STORAGE_ROOT", getStorageRoot()],
    ["CODEX_STRIP_TOOLS_CONFIG_FILE", paths.stripToolsConfigFile],
    ["CODEX_STRIP_TOOLS_CREDENTIALS_FILE", paths.stripToolsCredentialsFile],
    ["CODEX_STRIP_TOOLS_PROXY_HOST", paths.proxyHost],
    ["CODEX_STRIP_TOOLS_PROXY_PORT", String(paths.proxyPort)],
    ["CODEX_STRIP_TOOLS_PROXY_PID_FILE", paths.proxyPidFile],
    ["CODEX_STRIP_TOOLS_PROXY_LOG_FILE", paths.proxyLogFile],
    ["CODEX_STRIP_TOOLS_PROXY_UPSTREAM_FILE", paths.proxyUpstreamFile],
    ["CODEX_STRIP_TOOLS_PROXY_STATE_FILE", paths.proxyStateFile]
  ]);
  const lines = [...values.entries()].map(([key, value]) => `export ${key}=${shellString(value)}`);
  await fs.writeFile(runtimeEnvPath(context), ensureTrailingNewline(lines.join("\n")), "utf8");
  await fs.chmod(runtimeEnvPath(context), 0o600);
}

async function preparePluginRuntime(context: vscode.ExtensionContext): Promise<void> {
  const paths = getPaths();
  await fs.mkdir(getStorageRoot(), { recursive: true });
  await ensureStripToolsConfig(paths);

  for (const name of scriptNames) {
    const script = resourceScriptPath(context, name);
    if (!(await fileExists(script))) {
      throw new Error(`Missing bundled script: ${script}`);
    }
    await fs.chmod(script, 0o755);
  }

  await claimCliExecutable(context);
  await writeRuntimeEnv(context, paths);
}

async function removeFileIfExists(filePath: string): Promise<void> {
  try {
    await fs.rm(filePath, { force: true });
  } catch {
    // Best effort cleanup for shutdown paths.
  }
}

async function stopManagedProxy(context: vscode.ExtensionContext, paths: ExtensionPaths): Promise<void> {
  const script = resourceScriptPath(context, "codex-strip-tools-stop");
  if (await fileExists(script)) {
    try {
      await fs.chmod(script, 0o755);
      await execFile(script, [], {
        env: envForScripts(paths),
        timeout: 10_000
      });
    } catch {
      // Disable/uninstall cleanup must not block VS Code shutdown.
    }
  }
  await removeFileIfExists(paths.proxyUpstreamFile);
  await removeFileIfExists(paths.proxyStateFile);
}

async function releasePluginRuntime(context: vscode.ExtensionContext): Promise<void> {
  try {
    const paths = getPaths();
    await stopManagedProxy(context, paths);
    await removeFileIfExists(runtimeEnvPath(context));
  } finally {
    await restoreCliExecutable(context);
  }
}

function envForScripts(paths: ExtensionPaths): NodeJS.ProcessEnv {
  return {
    ...process.env,
    CODEX_CONFIG_FILE: paths.codexConfigFile,
    CODEX_STRIP_TOOLS_STORAGE_ROOT: getStorageRoot(),
    CODEX_STRIP_TOOLS_CONFIG_FILE: paths.stripToolsConfigFile,
    CODEX_STRIP_TOOLS_CREDENTIALS_FILE: paths.stripToolsCredentialsFile,
    CODEX_STRIP_TOOLS_PROXY_HOST: paths.proxyHost,
    CODEX_STRIP_TOOLS_PROXY_PORT: String(paths.proxyPort),
    CODEX_STRIP_TOOLS_PROXY_PID_FILE: paths.proxyPidFile,
    CODEX_STRIP_TOOLS_PROXY_LOG_FILE: paths.proxyLogFile,
    CODEX_STRIP_TOOLS_PROXY_UPSTREAM_FILE: paths.proxyUpstreamFile,
    CODEX_STRIP_TOOLS_PROXY_STATE_FILE: paths.proxyStateFile
  };
}

async function runScript(context: vscode.ExtensionContext, name: string, args: string[] = []): Promise<string> {
  await preparePluginRuntime(context);
  const paths = getPaths();
  const script = resourceScriptPath(context, name);
  const { stdout, stderr } = await execFile(script, args, {
    env: envForScripts(paths),
    timeout: 10_000
  });
  return [stdout, stderr].filter(Boolean).join("\n").trim();
}

async function stopProxy(context: vscode.ExtensionContext): Promise<void> {
  await preparePluginRuntime(context);
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  config.proxy.enabled = false;
  await writeStripToolsConfig(paths, config);
  const output = await runScript(context, "codex-strip-tools-stop");
  await fs.rm(config.proxy.upstreamFile, { force: true });
  await fs.rm(config.proxy.stateFile, { force: true });
  await refreshStatusBar(context);
  await refreshDashboard(context);
  await showReloadMessage(output || tr("proxyDisabledMessage"));
}

async function startProxy(context: vscode.ExtensionContext, promptReload = true): Promise<void> {
  await preparePluginRuntime(context);
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  const activeRelay = config.relays.find((relay) => relay.id === config.activeRelay);
  if (config.mode !== "relay" || !activeRelay) {
    vscode.window.showWarningMessage(tr("accountModeStartWarning"));
    return;
  }
  const credentials = await readCredentials(paths);
  if (!credentials.get(activeRelay.envKey)) {
    vscode.window.showWarningMessage(`${tr("credentialMissing")}: ${activeRelay.name}`);
    return;
  }
  config.proxy.enabled = true;
  await writeStripToolsConfig(paths, config);
  const proxyStatus = await readProxyStatus(config.proxy);
  if (proxyStatus.ready && proxyStatus.upstream && proxyStatus.upstream !== activeRelay.baseUrl) {
    try {
      await runScript(context, "codex-strip-tools-stop");
    } catch {
      // The wrapper can also recover mismatched upstreams; this keeps the UI path eager.
    }
  }
  const output = await runScript(context, "codex-strip-tools-start");
  await refreshStatusBar(context);
  await refreshDashboard(context);
  if (promptReload) {
    await showReloadMessage(output || tr("proxyEnabledMessage"));
  }
}

async function saveProxyFilters(context: vscode.ExtensionContext, stripTools: string[] = []): Promise<void> {
  await preparePluginRuntime(context);
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  config.proxy.stripTools = normalizeStripTools(stripTools);
  await writeStripToolsConfig(paths, config);
  if (config.mode === "relay" && config.proxy.enabled) {
    await startProxy(context, false);
    await showReloadMessage(tr("proxyFiltersSaved"));
    return;
  }
  await refreshStatusBar(context);
  await refreshDashboard(context);
  vscode.window.showInformationMessage(tr("proxyFiltersSaved"));
}

async function saveRelayHealthSettings(
  context: vscode.ExtensionContext,
  payload: RelayHealthFormPayload = {}
): Promise<void> {
  await preparePluginRuntime(context);
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  config.health = {
    enabled: Boolean(payload.enabled),
    intervalMinutes: normalizeRelayHealthInterval(
      typeof payload.intervalMinutes === "number" ? payload.intervalMinutes : config.health.intervalMinutes
    )
  };
  await writeStripToolsConfig(paths, config);
  await refreshDashboard(context);
  vscode.window.showInformationMessage(tr("relayHealthSaved"));
}

async function portReady(host: string, port: number): Promise<boolean> {
  return await new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (ready: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ready);
    };
    socket.setTimeout(300);
    socket.on("connect", () => done(true));
    socket.on("timeout", () => done(false));
    socket.on("error", () => done(false));
  });
}

async function readProxyStatus(proxy: StripToolsProxyConfig): Promise<ProxyStatus> {
  const ready = await portReady(proxy.host, proxy.port);
  const pidText = await readTextIfExists(proxy.pidFile);
  const upstream = (await readTextIfExists(proxy.upstreamFile))?.trim();
  const pid = pidText && /^\d+$/.test(pidText.trim()) ? Number(pidText.trim()) : undefined;
  return { ready, pid, upstream };
}

function providerFromAppServerArgs(args: string): string | undefined {
  return /(?:^|\s)model_provider\s*=\s*["']?([A-Za-z0-9_-]+)/.exec(args)?.[1];
}

function modeFromRuntimeProvider(providerId: string | undefined): Mode | undefined {
  if (!providerId) {
    return undefined;
  }
  return providerId === "openai" ? "account" : "relay";
}

function runtimeMatchesConfig(providerId: string | undefined, config: StripToolsConfig): boolean | undefined {
  if (!providerId) {
    return undefined;
  }
  return config.mode === "relay" ? providerId === config.activeRelay : providerId === "openai";
}

async function readRuntimeAppServerStatus(config: StripToolsConfig): Promise<RuntimeAppServerStatus> {
  try {
    const { stdout } = await execFile("ps", ["-eo", "pid=,etimes=,args="], { timeout: 3_000 });
    const processes = String(stdout)
      .split(/\r?\n/)
      .map((line) => {
        const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
        if (!match) {
          return undefined;
        }
        return {
          pid: Number(match[1]),
          elapsedSeconds: Number(match[2]),
          args: match[3]
        };
      })
      .filter((process): process is { pid: number; elapsedSeconds: number; args: string } =>
        Boolean(
          process &&
            Number.isFinite(process.pid) &&
            Number.isFinite(process.elapsedSeconds) &&
            /\bapp-server\b/.test(process.args) &&
            /(?:^|\s)(?:\S*\/)?codex(?:\s|$)/.test(process.args)
        )
      )
      .sort((left, right) => left.elapsedSeconds - right.elapsedSeconds);
    const current = processes[0];
    if (!current) {
      return { running: false, processCount: 0 };
    }
    const providerId = providerFromAppServerArgs(current.args);
    return {
      running: true,
      processCount: processes.length,
      pid: current.pid,
      providerId,
      mode: modeFromRuntimeProvider(providerId),
      matchesConfig: runtimeMatchesConfig(providerId, config)
    };
  } catch {
    return { running: false, processCount: 0 };
  }
}

async function showStatus(context: vscode.ExtensionContext): Promise<void> {
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  const activeRelay = config.mode === "relay" ? config.relays.find((relay) => relay.id === config.activeRelay) : undefined;
  const credentials = await readCredentials(paths);
  const proxy = await readProxyStatus(config.proxy);
  const runtime = await readRuntimeAppServerStatus(config);
  const language = getLanguage();
  const credentialText = activeRelay
    ? credentials.get(activeRelay.envKey)
      ? tr("credentialConfigured", language)
      : tr("credentialMissing", language)
    : tr("credentialNotRequired", language);
  const upstreamText =
    config.mode === "relay" ? proxy.upstream ?? activeRelay?.baseUrl ?? "-" : "-";

  const message = config.mode === "relay" ? [
    `${tr("configuredMode", language)}=${modeLabel(config.mode, language)}`,
    `${tr("runtimeStatus", language)}=${runtimeStatusLabel(runtime, language)}`,
    `${tr("provider", language)}=${activeRelay?.name ?? tr("accountProvider", language)}`,
    `${tr("credential", language)}=${credentialText}`,
    `${tr("proxy", language)}=${proxyLabel(config.mode === "relay" && config.proxy.enabled, proxy.ready, language)}`,
    `${tr("proxyActiveFilters", language)}=${config.mode === "relay" && config.proxy.enabled ? config.proxy.stripTools.map((tool) => stripToolLabel(tool, language)).join(", ") || "-" : tr("proxyFiltersInactive", language)}`,
    `${tr("upstream", language)}=${upstreamText}`
  ].join("\n") : [
    `${tr("configuredMode", language)}=${modeLabel(config.mode, language)}`,
    `${tr("runtimeStatus", language)}=${runtimeStatusLabel(runtime, language)}`
  ].join("\n");

  await refreshStatusBar(context);
  await refreshDashboard(context);
  vscode.window.showInformationMessage(message, { modal: true });
}

async function chooseRelay(paths: ExtensionPaths): Promise<RelayConfig | undefined> {
  const config = await readStripToolsConfig(paths);
  if (!config.relays.length) {
    vscode.window.showWarningMessage(tr("noProvidersFound"));
    return undefined;
  }
  const language = getLanguage();

  const selected = await vscode.window.showQuickPick(
    config.relays.map((relay) => ({
      label: relay.name,
      description: relay.id === config.activeRelay ? tr("active", language) : relay.id,
      detail: relay.baseUrl,
      relay
    })),
    { title: tr("chooseRelayProvider", language) }
  );
  return selected?.relay;
}

async function setRelayMode(context: vscode.ExtensionContext): Promise<void> {
  const paths = getPaths();
  const relay = await chooseRelay(paths);
  if (!relay) {
    return;
  }
  await activateRelayMode(context, relay);
}

async function activateRelayMode(context: vscode.ExtensionContext, relay?: RelayConfig): Promise<void> {
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  const selectedRelay = relay ?? config.relays.find((candidate) => candidate.id === config.activeRelay);
  if (!selectedRelay) {
    vscode.window.showWarningMessage(tr("noProvidersFound"));
    return;
  }
  config.mode = "relay";
  config.activeRelay = selectedRelay.id;
  await writeStripToolsConfig(paths, config);
  await preparePluginRuntime(context);
  if (config.proxy.enabled) {
    await startProxy(context, false);
  }
  await refreshStatusBar(context);
  await refreshDashboard(context);
  await showReloadMessage(`${tr("relayModeEnabled")}: ${selectedRelay.name}.`);
}

async function setAccountMode(context: vscode.ExtensionContext): Promise<void> {
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  config.mode = "account";
  await writeStripToolsConfig(paths, config);
  try {
    await runScript(context, "codex-strip-tools-stop");
  } catch {
    // Stopping an already-stopped proxy is fine for mode switching.
  }
  await refreshStatusBar(context);
  await refreshDashboard(context);
  await showReloadMessage(tr("accountModeEnabled"));
}

async function saveRelayFromDashboard(context: vscode.ExtensionContext, form: RelayFormPayload): Promise<void> {
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  const credentials = await readCredentials(paths);
  const existing = form.relayId ? config.relays.find((relay) => relay.id === form.relayId) : undefined;
  const relayName = (form.name ?? "").trim();
  if (!relayName) {
    vscode.window.showErrorMessage(tr("relayName"));
    return;
  }

  const id = existing?.id ?? nextRelayId(relayName, config.relays);
  const relayBaseUrl = (form.baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(relayBaseUrl)) {
    vscode.window.showErrorMessage(tr("relayUrl"));
    return;
  }

  const relayEnvKey = (form.envKey ?? existing?.envKey ?? defaultEnvKey(id)).trim();
  if (!isValidEnvKey(relayEnvKey)) {
    vscode.window.showErrorMessage(tr("envKey"));
    return;
  }

  const relayWireApi = (form.wireApi ?? existing?.wireApi ?? "responses").trim() || "responses";
  const apiKey = (form.apiKey ?? "").trim();
  const oldCredential = existing ? credentials.get(existing.envKey) : undefined;
  if (!apiKey && !oldCredential) {
    vscode.window.showErrorMessage(`${tr("credentialMissing")}: ${relayName}`);
    return;
  }
  const nextRelay = {
    id,
    name: relayName,
    baseUrl: relayBaseUrl,
    envKey: relayEnvKey,
    wireApi: relayWireApi
  };

  const relayIndex = config.relays.findIndex((relay) => relay.id === id);
  if (relayIndex >= 0) {
    config.relays[relayIndex] = nextRelay;
  } else {
    config.relays.push(nextRelay);
  }
  if (!config.activeRelay) {
    config.activeRelay = id;
  }
  if (apiKey) {
    credentials.set(relayEnvKey, apiKey);
  } else if (existing && existing.envKey !== relayEnvKey && oldCredential) {
    credentials.set(relayEnvKey, oldCredential);
  }
  const envKeyChanged = Boolean(existing && existing.envKey !== relayEnvKey);
  if (envKeyChanged && existing && !config.relays.some((relay) => relay.envKey === existing.envKey)) {
    credentials.delete(existing.envKey);
  }

  await writeStripToolsConfig(paths, config);
  if (apiKey || envKeyChanged) {
    await writeCredentials(paths, credentials);
  }

  await refreshStatusBar(context);
  await refreshDashboard(context);
  vscode.window.showInformationMessage(tr("relaySaved"));
}

async function deleteRelay(context: vscode.ExtensionContext, relayId?: string): Promise<void> {
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  const relay =
    (relayId && config.relays.find((candidate) => candidate.id === relayId)) ?? (await chooseRelay(paths));
  if (!relay) {
    return;
  }
  const confirmed = await vscode.window.showWarningMessage(
    `${tr("deleteRelay")}: ${relay.name}`,
    { modal: true },
    tr("deleteRelay")
  );
  if (confirmed !== tr("deleteRelay")) {
    return;
  }
  config.relays = config.relays.filter((candidate) => candidate.id !== relay.id);
  if (config.activeRelay === relay.id) {
    config.activeRelay = config.relays[0]?.id;
    config.mode = config.activeRelay ? config.mode : "account";
  }
  await writeStripToolsConfig(paths, config);

  const stillUsesEnvKey = config.relays.some((candidate) => candidate.envKey === relay.envKey);
  if (!stillUsesEnvKey) {
    const credentials = await readCredentials(paths);
    credentials.delete(relay.envKey);
    await writeCredentials(paths, credentials);
  }
  await refreshStatusBar(context);
  await refreshDashboard(context);
}

async function useRelay(context: vscode.ExtensionContext, relayId: string): Promise<void> {
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  const relay = config.relays.find((candidate) => candidate.id === relayId);
  if (!relay) {
    return;
  }
  config.mode = "relay";
  config.activeRelay = relay.id;
  await writeStripToolsConfig(paths, config);
  await preparePluginRuntime(context);
  if (config.proxy.enabled) {
    await startProxy(context, false);
  }
  await refreshStatusBar(context);
  await refreshDashboard(context);
  await showReloadMessage(`${tr("relayModeEnabled")}: ${relay.name}.`);
}

async function quickSwitchMode(context: vscode.ExtensionContext): Promise<void> {
  const language = getLanguage();
  const selected = await vscode.window.showQuickPick(
    [
      {
        id: "account",
        label: tr("accountMode", language),
        description: tr("selectAccountDescription", language)
      },
      {
        id: "relay",
        label: tr("relayMode", language),
        description: tr("selectRelayDescription", language)
      },
      {
        id: "status",
        label: tr("showStatus", language),
        description: tr("status", language)
      }
    ],
    { title: tr("panelTitle", language) }
  );

  if (!selected) {
    return;
  }
  if (selected.id === "account") {
    await setAccountMode(context);
  } else if (selected.id === "relay") {
    await setRelayMode(context);
  } else {
    await showStatus(context);
  }
}

async function openLog(_context: vscode.ExtensionContext): Promise<void> {
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  if (!(await fileExists(config.proxy.logFile))) {
    vscode.window.showWarningMessage(tr("logNotFound"));
    return;
  }
  const document = await vscode.workspace.openTextDocument(config.proxy.logFile);
  await vscode.window.showTextDocument(document);
}

async function readTailText(filePath: string, maxBytes = 256 * 1024): Promise<string | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(filePath, "r");
    const stat = await handle.stat();
    const length = Math.min(stat.size, maxBytes);
    const start = Math.max(0, stat.size - length);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    return buffer.toString("utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  } finally {
    await handle?.close();
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
}

function parseProxyLogJson(line: string): Record<string, unknown> | undefined {
  const jsonStart = line.indexOf("{");
  if (jsonStart < 0) {
    return undefined;
  }
  try {
    return asRecord(JSON.parse(line.slice(jsonStart)));
  } catch {
    return undefined;
  }
}

function recentRequestFromLog(record: Record<string, unknown>): RecentProxyRequest | undefined {
  const event = asString(record.event);
  if (event !== "request_finish" && event !== "request_error") {
    return undefined;
  }
  const requestId = asString(record.request_id);
  if (!requestId) {
    return undefined;
  }
  const summary = asRecord(record.summary);
  const usage = asRecord(record.usage);
  const title =
    asString(record.conversation_title) ??
    asString(summary?.conversation_title) ??
    asString(record.conversation_id) ??
    requestId;
  const model =
    asString(record.response_model) ??
    asString(summary?.model);
  const inputTokens = asNumber(usage?.input_tokens);
  const outputTokens = asNumber(usage?.output_tokens);
  const totalTokens =
    asNumber(usage?.total_tokens) ??
    (inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined);
  return {
    requestId,
    title,
    model,
    status: asNumber(record.status),
    durationMs: asNumber(record.duration_ms),
    totalTokens,
    removedTools: asStringArray(record.removed_tools),
    path: asString(record.path),
    timestamp: asString(record.ts)
  };
}

async function readRecentProxyRequests(logFile: string): Promise<RecentProxyRequest[]> {
  const text = await readTailText(logFile);
  if (!text) {
    return [];
  }
  const byRequestId = new Map<string, RecentProxyRequest>();
  for (const line of text.split(/\r?\n/)) {
    const record = parseProxyLogJson(line);
    if (!record) {
      continue;
    }
    const request = recentRequestFromLog(record);
    if (request) {
      byRequestId.set(request.requestId, request);
    }
  }
  return [...byRequestId.values()].slice(-8).reverse();
}

async function buildDashboardState(context: vscode.ExtensionContext) {
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  const credentials = await readCredentials(paths);
  const relayHealth = await readRelayHealthStatuses(paths.relayHealthFile);
  const activeRelay = config.relays.find((relay) => relay.id === config.activeRelay);
  const displayedRelay = config.mode === "relay" ? activeRelay : undefined;
  const proxy = await readProxyStatus(config.proxy);
  const proxyEnabled = config.mode === "relay" && config.proxy.enabled;
  const runtime = await readRuntimeAppServerStatus(config);
  const recentRequests = await readRecentProxyRequests(config.proxy.logFile);
  return {
    mode: config.mode,
    runtime,
    provider: displayedRelay?.name,
    providerBaseUrl: displayedRelay?.baseUrl,
    activeRelayId: config.activeRelay,
    stripTools: config.proxy.stripTools,
    health: {
      enabled: config.health.enabled,
      intervalMinutes: normalizeRelayHealthInterval(config.health.intervalMinutes)
    },
    credentialConfigured: displayedRelay ? Boolean(credentials.get(displayedRelay.envKey)) : undefined,
    relays: config.relays.map((relay) => ({
      ...relay,
      active: relay.id === config.activeRelay,
      credentialConfigured: Boolean(credentials.get(relay.envKey)),
      health: relayHealth.get(relay.id)
    })),
    proxyReady: proxy.ready,
    proxyEnabled,
    upstream: proxy.upstream,
    proxyAddress: `${config.proxy.host}:${config.proxy.port}`,
    proxyPid: proxy.pid,
    recentRequests
  };
}

async function dashboardHtml(context: vscode.ExtensionContext, webview: vscode.Webview): Promise<string> {
  const state = await buildDashboardState(context);
  const nonce = pickNonce();
  const language = getLanguage();
  const valueOrDash = (value: string | number | undefined) => value === undefined || value === "" ? "-" : String(value);
  const provider = state.provider ?? tr("accountProvider", language);
  const proxyStateText = proxyLabel(state.proxyEnabled, state.proxyReady, language);
  const proxyClass = !state.proxyEnabled ? "neutral" : state.proxyReady ? "good" : "warn";
  const runtimeText = runtimeStatusLabel(state.runtime, language);
  const runtimeClass = !state.runtime.running
    ? "neutral"
    : state.runtime.matchesConfig === false
      ? "warn"
      : state.runtime.matchesConfig === true
        ? "good"
        : "neutral";
  const isRelayMode = state.mode === "relay";
  const accountEnableHidden = isRelayMode ? " hidden" : "";
  const relayEnableHidden = isRelayMode ? "" : " hidden";
  const accountEnableDisabled = state.mode === "account" ? " disabled" : "";
  const relayEnableDisabled = state.mode === "relay" ? " disabled" : "";
  const topPillText = runtimeText;
  const topPillClass = runtimeClass;
  const credentialClass =
    state.credentialConfigured === undefined ? "neutral" : state.credentialConfigured ? "good" : "warn";
  const credentialValue =
    state.credentialConfigured === undefined
      ? tr("credentialNotRequired", language)
      : state.credentialConfigured
        ? tr("credentialConfigured", language)
        : tr("credentialMissing", language);
  const modeMeta =
    state.mode === "relay"
      ? tr("relayModeMeta", language)
      : tr("accountModeMeta", language);
  const upstreamValue = state.mode === "relay" ? valueOrDash(state.upstream ?? state.providerBaseUrl) : "-";
  const proxyAddressValue = state.proxyEnabled ? state.proxyAddress : tr("proxyAddressInactive", language);
  const accountActiveClass = state.mode === "account" ? " is-active" : "";
  const relayActiveClass = state.mode === "relay" ? " is-active" : "";
  const stripToolsSet = new Set(state.stripTools);
  const configuredProxyFilters = state.stripTools.length
    ? state.stripTools.map((tool) => stripToolLabel(tool, language)).join(", ")
    : "-";
  const activeProxyFiltersValue = state.proxyEnabled ? configuredProxyFilters : tr("proxyFiltersInactive", language);
  const healthEnabledChecked = state.health.enabled ? " checked" : "";
  const healthAutoText = state.health.enabled
    ? `${tr("relayHealthEnabled", language)} / ${state.health.intervalMinutes} min`
    : tr("relayHealthDisabled", language);
  const formatCheckedAt = (value: string | undefined) => {
    if (!value) {
      return "-";
    }
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString(language) : value;
  };
  const relayJson = JSON.stringify(
    state.relays.map((relay) => ({
      id: relay.id,
      name: relay.name,
      baseUrl: relay.baseUrl
    }))
  ).replace(/</g, "\\u003c");

  const relayStatusItems = isRelayMode
    ? `
          <div class="status-item">
            <div class="status-key">${htmlEscape(tr("provider", language))}</div>
            <div class="status-value"><span class="dot info"></span>${htmlEscape(provider)}</div>
          </div>
          <div class="status-item">
            <div class="status-key">${htmlEscape(tr("credential", language))}</div>
            <div class="status-value"><span class="dot ${credentialClass}"></span>${htmlEscape(credentialValue)}</div>
          </div>`
    : "";

  const stripToolCheckboxes = stripToolOptions
    .map((tool) => {
      const checked = stripToolsSet.has(tool) ? " checked" : "";
      return `
        <label class="check-chip">
          <input type="checkbox" name="stripTool" value="${htmlEscape(tool)}"${checked}>
          <span>${htmlEscape(stripToolLabel(tool, language))}</span>
        </label>`;
    })
    .join("");

  const overviewClass = "overview";

  const relayCards = state.relays.length
    ? state.relays
        .map((relay) => {
          const active = relay.active ? " is-active" : "";
          const credentialDot = relay.credentialConfigured ? "good" : "warn";
          const credentialText = relay.credentialConfigured
            ? tr("credentialConfigured", language)
            : tr("credentialMissing", language);
          const health = relay.health;
          const healthDot = !health ? "neutral" : health.ok ? "good" : "warn";
          const healthText = !health
            ? tr("relayHealthUnknown", language)
            : health.ok
              ? tr("relayHealthOk", language)
              : tr("relayHealthFailed", language);
          const healthDetail = health
            ? [
                `${tr("relayHealthCheckedAt", language)} ${formatCheckedAt(health.checkedAt)}`,
                `${health.durationMs} ms`,
                health.status === undefined ? undefined : `HTTP ${health.status}`,
                health.error
              ].filter(Boolean).join(" / ")
            : tr("relayHealthUnknown", language);
          return `
            <article class="relay-card${active}">
              <div class="relay-card-main">
                <div class="relay-card-top">
                  <span class="dot ${relay.active ? "info" : "neutral"}"></span>
                  <h3>${htmlEscape(relay.name)}</h3>
                  ${relay.active ? `<span class="tag">${htmlEscape(tr("active", language))}</span>` : ""}
                </div>
                <div class="mono relay-url">${htmlEscape(relay.baseUrl)}</div>
                <div class="relay-meta">
                  <span><span class="dot ${credentialDot}"></span>${htmlEscape(credentialText)}</span>
                </div>
                <div class="relay-health">
                  <div class="relay-health-title"><span class="dot ${healthDot}"></span>${htmlEscape(healthText)}</div>
                  <div class="relay-health-detail">${htmlEscape(healthDetail)}</div>
                </div>
              </div>
              <div class="relay-card-actions">
                <button class="small secondary" data-command="testRelay" data-relay-id="${htmlEscape(relay.id)}">${htmlEscape(tr("testRelay", language))}</button>
                <button class="small secondary" data-command="useRelay" data-relay-id="${htmlEscape(relay.id)}">${htmlEscape(tr("useRelay", language))}</button>
                <button class="small ghost" data-command="editRelay" data-relay-id="${htmlEscape(relay.id)}">${htmlEscape(tr("editRelay", language))}</button>
                <button class="small danger" data-command="deleteRelay" data-relay-id="${htmlEscape(relay.id)}">${htmlEscape(tr("deleteRelay", language))}</button>
              </div>
            </article>`;
        })
        .join("")
    : `<div class="empty">${htmlEscape(tr("noRelayConfigured", language))}</div>`;

  const relayManagementHidden = isRelayMode ? "" : " hidden";
  const relayManagementSection = `
    <section class="section" id="relay-management-section"${relayManagementHidden}>
      <div class="section-head">
        <h2>${htmlEscape(tr("manageRelays", language))}</h2>
        <div class="relay-tools">
          <button class="secondary small" data-command="addRelay">${htmlEscape(tr("addRelay", language))}</button>
          <button class="secondary small" data-command="testAllRelays">${htmlEscape(tr("testAllRelays", language))}</button>
        </div>
      </div>
      <form class="health-panel" id="relay-health-form">
        <div>
          <h2>${htmlEscape(tr("relayHealthSettings", language))}</h2>
          <div class="form-hint">${htmlEscape(`${tr("relayHealthAuto", language)}: ${healthAutoText}`)}</div>
        </div>
        <label class="check-chip">
          <input type="checkbox" id="relay-health-enabled"${healthEnabledChecked}>
          <span>${htmlEscape(tr("relayHealthAuto", language))}</span>
        </label>
        <div class="field">
          <label for="relay-health-interval">${htmlEscape(tr("relayHealthInterval", language))}</label>
          <input id="relay-health-interval" name="intervalMinutes" type="number" min="1" max="1440" step="1" value="${htmlEscape(String(state.health.intervalMinutes))}">
        </div>
        <button type="submit" class="secondary small">${htmlEscape(tr("relayHealthSave", language))}</button>
      </form>
      <form class="relay-editor" id="relay-form">
        <input type="hidden" id="relay-id" name="relayId">
        <div class="form-grid">
          <div class="field">
            <label for="relay-name">${htmlEscape(tr("relayName", language))}</label>
            <input id="relay-name" name="name" autocomplete="off" required>
          </div>
          <div class="field">
            <label for="relay-base-url">${htmlEscape(tr("relayUrl", language))}</label>
            <input id="relay-base-url" name="baseUrl" autocomplete="off" required>
          </div>
          <div class="field">
            <label for="relay-api-key">${htmlEscape(tr("apiKey", language))}</label>
            <input id="relay-api-key" name="apiKey" type="password" autocomplete="off">
          </div>
        </div>
        <div class="form-actions">
          <button type="button" class="secondary" id="relay-cancel">${htmlEscape(tr("cancel", language))}</button>
          <button type="submit">${htmlEscape(tr("saveRelay", language))}</button>
        </div>
      </form>
      <div class="relay-grid">${relayCards}</div>
    </section>`;

  const requestRows = state.recentRequests.length
    ? state.recentRequests
        .map((request) => {
          const status = request.status;
          const statusClass = status === undefined ? "neutral" : status >= 200 && status < 400 ? "good" : "warn";
          const tools = request.removedTools.length ? request.removedTools.join(", ") : "-";
          return `
            <div class="request-row">
              <div class="request-main">
                <div class="request-title">
                  <span class="dot ${statusClass}"></span>
                  <span>${htmlEscape(request.title ?? request.requestId)}</span>
                </div>
                <div class="request-meta">
                  <span>${htmlEscape(valueOrDash(request.model))}</span>
                  <span>${htmlEscape(valueOrDash(request.path))}</span>
                  <span>${htmlEscape(request.timestamp ?? "-")}</span>
                </div>
              </div>
              <div class="request-stats">
                <span>${htmlEscape(valueOrDash(status))}</span>
                <span>${htmlEscape(valueOrDash(request.durationMs))} ms</span>
                <span>${htmlEscape(tr("totalTokens", language))}: ${htmlEscape(valueOrDash(request.totalTokens))}</span>
                <span>${htmlEscape(tools)}</span>
              </div>
            </div>`;
        })
        .join("")
    : `<div class="empty">${htmlEscape(tr("noRecentRequests", language))}</div>`;

  const proxyRequestsBlock = state.proxyEnabled && state.recentRequests.length
    ? `
      <div class="proxy-subsection">
        <div class="section-head compact">
          <h2>${htmlEscape(tr("proxyRequestLog", language))}</h2>
          <button class="secondary small" data-command="openLog">${htmlEscape(tr("openLog", language))}</button>
        </div>
        <div class="request-list">${requestRows}</div>
      </div>`
    : "";

  const proxyAdvancedHidden = isRelayMode ? "" : " hidden";
  const proxyAdvancedSection = `
    <section class="section proxy-section" id="proxy-advanced-section"${proxyAdvancedHidden}>
      <details class="proxy-details">
        <summary>
          <div>
            <h2>${htmlEscape(tr("proxyAdvancedTitle", language))}</h2>
            <div class="form-hint">${htmlEscape(tr("proxyAdvancedSubtitle", language))}</div>
          </div>
          <span class="pill"><span class="dot ${proxyClass}"></span>${htmlEscape(proxyStateText)}</span>
        </summary>
        <div class="proxy-body">
          <div class="proxy-help">
            <h3>${htmlEscape(tr("proxyHelpTitle", language))}</h3>
            <p>${htmlEscape(tr("proxyHelpBody", language))}</p>
          </div>
          <div class="proxy-status-grid">
            <div class="status-item">
              <div class="status-key">${htmlEscape(tr("status", language))}</div>
              <div class="status-value"><span class="dot ${proxyClass}"></span>${htmlEscape(proxyStateText)}</div>
            </div>
            <div class="status-item">
              <div class="status-key">${htmlEscape(tr("proxyAddress", language))}</div>
              <div class="status-value mono">${htmlEscape(proxyAddressValue)}</div>
            </div>
            <div class="status-item">
              <div class="status-key">${htmlEscape(tr("pid", language))}</div>
              <div class="status-value mono">${htmlEscape(valueOrDash(state.proxyPid))}</div>
            </div>
            <div class="status-item">
              <div class="status-key">${htmlEscape(tr("upstream", language))}</div>
              <div class="status-value mono">${htmlEscape(upstreamValue)}</div>
            </div>
            <div class="status-item">
              <div class="status-key">${htmlEscape(tr("proxyActiveFilters", language))}</div>
              <div class="status-value">${htmlEscape(activeProxyFiltersValue)}</div>
            </div>
            <div class="status-item">
              <div class="status-key">${htmlEscape(tr("proxyNativePath", language))}</div>
              <div class="status-value">${htmlEscape(tr("proxyWhenNeeded", language))}</div>
            </div>
          </div>
          <div class="proxy-actions">
            <button class="secondary" data-command="startProxy">${htmlEscape(tr("startProxy", language))}</button>
            <button class="secondary" data-command="stopProxy">${htmlEscape(tr("stopProxy", language))}</button>
            <button class="secondary" data-command="openLog">${htmlEscape(tr("openLog", language))}</button>
          </div>
          <form class="proxy-filter-form" id="proxy-filter-form">
            <div>
              <h2>${htmlEscape(tr("proxyFilterPreset", language))}</h2>
              <div class="form-hint">${htmlEscape(tr("proxyFilterPresetHint", language))}</div>
            </div>
            <div class="filter-list">${stripToolCheckboxes}</div>
            <button type="submit" class="secondary small">${htmlEscape(tr("saveProxyFilters", language))}</button>
          </form>
          ${proxyRequestsBlock}
        </div>
      </details>
    </section>`;

  return `<!DOCTYPE html>
<html lang="${language}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${htmlEscape(tr("panelTitle", language))}</title>
  <style>
    :root {
      color-scheme: light dark;
    }
    * {
      box-sizing: border-box;
    }
    body {
      margin: 0;
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      line-height: 1.45;
    }
    .workspace {
      width: min(1180px, 100%);
      padding: 24px 28px 32px;
    }
    h1, h2, h3, p {
      margin: 0;
    }
    h1 {
      font-size: 24px;
      font-weight: 650;
      letter-spacing: 0;
    }
    h2 {
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
      font-weight: 650;
      letter-spacing: 0;
      text-transform: uppercase;
    }
    h3 {
      min-width: 0;
      font-size: 14px;
      font-weight: 650;
      overflow-wrap: anywhere;
    }
    .topbar {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      margin-bottom: 18px;
    }
    .title-line {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 8px;
      min-width: 0;
    }
    .credit {
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      font-weight: 500;
      opacity: 0.74;
    }
    .top-actions,
    .relay-tools,
    .form-actions,
    .relay-card-actions,
    .proxy-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    button {
      min-height: 30px;
      padding: 5px 10px;
      border: 1px solid transparent;
      border-radius: 4px;
      color: var(--vscode-button-foreground);
      background: var(--vscode-button-background);
      cursor: pointer;
      font: inherit;
      white-space: nowrap;
    }
    button:hover {
      background: var(--vscode-button-hoverBackground);
    }
    .secondary {
      color: var(--vscode-button-secondaryForeground);
      background: var(--vscode-button-secondaryBackground);
    }
    .secondary:hover {
      background: var(--vscode-button-secondaryHoverBackground);
    }
    .ghost,
    .danger {
      color: var(--vscode-foreground);
      background: transparent;
      border-color: var(--vscode-panel-border);
    }
    .ghost:hover,
    .danger:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .danger {
      color: var(--vscode-errorForeground, var(--vscode-foreground));
    }
    .small {
      min-height: 28px;
      padding: 4px 8px;
      font-size: 12px;
    }
    .icon-button {
      display: inline-flex;
      align-items: center;
      width: 30px;
      min-width: 30px;
      padding: 4px;
      justify-content: center;
    }
    .icon-button svg {
      width: 16px;
      height: 16px;
      display: block;
      fill: currentColor;
    }
    .overview {
      padding: 20px 0 22px;
      border-top: 1px solid var(--vscode-panel-border);
      border-bottom: 1px solid var(--vscode-panel-border);
    }
    .mode-line {
      display: flex;
      justify-content: space-between;
      gap: 16px;
      align-items: flex-start;
    }
    .mode-name {
      margin-top: 8px;
      font-size: 30px;
      font-weight: 700;
      line-height: 1.1;
      letter-spacing: 0;
    }
    .mode-meta {
      margin-top: 7px;
      color: var(--vscode-descriptionForeground);
    }
    .pill,
    .tag {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-height: 24px;
      padding: 2px 9px;
      border-radius: 999px;
      border: 1px solid var(--vscode-panel-border);
      background: var(--vscode-editor-background);
      white-space: nowrap;
    }
    .tag {
      min-height: 20px;
      padding: 1px 7px;
      font-size: 11px;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex: 0 0 auto;
      background: var(--vscode-descriptionForeground);
    }
    .dot.good {
      background: var(--vscode-testing-iconPassed, #73c991);
    }
    .dot.warn {
      background: var(--vscode-testing-iconQueued, #cca700);
    }
    .dot.info {
      background: var(--vscode-charts-blue, #3794ff);
    }
    .dot.neutral {
      background: var(--vscode-descriptionForeground);
    }
    .segmented {
      display: inline-grid;
      grid-template-columns: repeat(2, minmax(128px, 1fr));
      gap: 2px;
      padding: 3px;
      margin-top: 22px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 5px;
      background: var(--vscode-input-background);
    }
    .segment {
      color: var(--vscode-foreground);
      background: transparent;
      border: 0;
      border-radius: 3px;
    }
    .segment:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .segment.is-active {
      color: var(--vscode-list-activeSelectionForeground);
      background: var(--vscode-list-activeSelectionBackground);
    }
    .mode-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 10px;
    }
    button:disabled {
      cursor: default;
      opacity: 0.58;
    }
    .status-grid,
    .proxy-status-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0 28px;
      margin-top: 20px;
    }
    .status-item {
      min-width: 0;
      padding: 10px 0;
      border-top: 1px solid var(--vscode-panel-border);
    }
    .status-key {
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
    }
    .status-value {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      margin-top: 4px;
      font-weight: 650;
      overflow-wrap: anywhere;
    }
    .filter-list {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .form-hint {
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
    }
    .check-chip {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-height: 28px;
      padding: 3px 8px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 4px;
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      font-weight: 400;
    }
    input[type="checkbox"] {
      width: 14px;
      min-width: 14px;
      min-height: 14px;
      margin: 0;
      accent-color: var(--vscode-focusBorder);
    }
    .section {
      margin-top: 22px;
    }
    .section-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 14px;
      margin-bottom: 10px;
    }
    .section-head.compact {
      margin-bottom: 8px;
    }
    .health-panel {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto auto auto;
      align-items: end;
      gap: 10px;
      padding: 12px 14px;
      margin-bottom: 12px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 8px;
      background: var(--vscode-sideBar-background);
    }
    .health-panel .field {
      width: 112px;
    }
    .relay-editor {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 168px;
      gap: 12px;
      padding: 14px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 8px;
      background: var(--vscode-sideBar-background);
    }
    .form-grid {
      display: grid;
      grid-template-columns: 190px minmax(220px, 1fr) minmax(180px, 240px);
      gap: 12px;
      min-width: 0;
    }
    .field {
      min-width: 0;
      display: grid;
      gap: 5px;
    }
    label {
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
      font-weight: 650;
    }
    input {
      width: 100%;
      min-width: 0;
      min-height: 30px;
      padding: 5px 8px;
      color: var(--vscode-input-foreground);
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
      border-radius: 4px;
      font: inherit;
    }
    input:focus {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: -1px;
    }
    .form-actions {
      align-items: end;
      justify-content: flex-end;
    }
    .relay-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
      margin-top: 12px;
    }
    .relay-card {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 12px;
      padding: 14px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 8px;
      background: var(--vscode-editor-background);
    }
    .relay-card.is-active {
      border-color: var(--vscode-focusBorder);
      background: var(--vscode-list-activeSelectionBackground);
      color: var(--vscode-list-activeSelectionForeground);
    }
    .relay-card-top {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .relay-url {
      margin-top: 6px;
      color: var(--vscode-descriptionForeground);
      overflow-wrap: anywhere;
    }
    .relay-card.is-active .relay-url,
    .relay-card.is-active .relay-meta,
    .relay-card.is-active .relay-health {
      color: var(--vscode-list-activeSelectionForeground);
      opacity: 0.9;
    }
    .relay-meta {
      display: flex;
      gap: 10px;
      margin-top: 8px;
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
    }
    .relay-meta span {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .relay-health {
      display: grid;
      gap: 3px;
      margin-top: 10px;
      padding-top: 9px;
      border-top: 1px solid var(--vscode-panel-border);
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
    }
    .relay-health-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--vscode-foreground);
      font-weight: 650;
    }
    .relay-health-detail {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .relay-card-actions {
      justify-content: flex-end;
    }
    .proxy-details {
      border-top: 1px solid var(--vscode-panel-border);
      border-bottom: 1px solid var(--vscode-panel-border);
    }
    .proxy-details summary {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 14px;
      padding: 14px 0;
      cursor: pointer;
      list-style-position: inside;
    }
    .proxy-body {
      display: grid;
      gap: 16px;
      padding: 2px 0 18px;
    }
    .proxy-help {
      display: grid;
      gap: 5px;
      max-width: 820px;
      color: var(--vscode-descriptionForeground);
    }
    .proxy-help h3 {
      color: var(--vscode-foreground);
    }
    .proxy-actions {
      margin-top: 2px;
    }
    .proxy-filter-form {
      display: grid;
      gap: 10px;
      padding-top: 14px;
      border-top: 1px solid var(--vscode-panel-border);
    }
    .proxy-subsection {
      display: grid;
      gap: 8px;
      padding-top: 14px;
      border-top: 1px solid var(--vscode-panel-border);
    }
    .request-list {
      border: 1px solid var(--vscode-panel-border);
      border-radius: 8px;
      overflow: hidden;
      background: var(--vscode-editor-background);
    }
    .request-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(240px, auto);
      gap: 14px;
      padding: 11px 12px;
      border-top: 1px solid var(--vscode-panel-border);
    }
    .request-row:first-child {
      border-top: 0;
    }
    .request-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 650;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .request-meta,
    .request-stats {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 12px;
      margin-top: 5px;
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
    }
    .request-stats {
      justify-content: flex-end;
      margin-top: 0;
      align-content: center;
    }
    .mono {
      font-family: var(--vscode-editor-font-family);
    }
    .empty {
      padding: 18px 14px;
      color: var(--vscode-descriptionForeground);
    }
    @media (max-width: 820px) {
      .workspace {
        padding: 16px;
      }
      .topbar,
      .mode-line,
      .health-panel,
      .relay-editor,
      .request-row,
      .proxy-details summary {
        display: block;
      }
      .top-actions,
      .relay-tools {
        margin-top: 12px;
      }
      .status-grid,
      .proxy-status-grid,
      .relay-grid,
      .form-grid {
        grid-template-columns: 1fr;
      }
      .form-actions,
      .relay-card-actions,
      .request-stats {
        justify-content: flex-start;
        margin-top: 10px;
      }
      .health-panel .field {
        width: 100%;
        margin-top: 10px;
      }
      .pill {
        margin-top: 12px;
      }
    }
  </style>
</head>
<body>
  <main class="workspace">
    <header class="topbar">
      <div>
        <div class="title-line">
          <h1>${htmlEscape(tr("dashboardTitle", language))}</h1>
          <span class="credit">${htmlEscape(tr("dashboardCredit", language))}</span>
        </div>
      </div>
      <nav class="top-actions" aria-label="${htmlEscape(tr("actions", language))}">
        <button data-command="openRepository" class="secondary icon-button" title="${htmlEscape(tr("repository", language))}" aria-label="${htmlEscape(tr("repository", language))}">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.1.68-.22.68-.49 0-.24-.01-.88-.01-1.73-2.78.62-3.37-1.38-3.37-1.38-.45-1.19-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.9 1.57 2.36 1.12 2.93.85.09-.67.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.31.1-2.72 0 0 .84-.28 2.75 1.05A9.35 9.35 0 0 1 12 6.95c.85 0 1.7.12 2.5.34 1.9-1.33 2.74-1.05 2.74-1.05.55 1.41.2 2.46.1 2.72.64.72 1.03 1.64 1.03 2.76 0 3.95-2.34 4.82-4.57 5.07.36.32.68.95.68 1.92 0 1.38-.01 2.5-.01 2.84 0 .27.18.59.69.49A10.09 10.09 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z"></path>
          </svg>
        </button>
        <button data-command="refresh" class="secondary icon-button" title="${htmlEscape(tr("refresh", language))}" aria-label="${htmlEscape(tr("refresh", language))}">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M17.66 8.2A7 7 0 0 0 5.1 9.9a1 1 0 1 1-1.86-.74 9 9 0 0 1 15.82-2.02V4.75a1 1 0 1 1 2 0v5.5a1 1 0 0 1-1 1h-5.5a1 1 0 1 1 0-2h3.01Zm-13.72 4.55a1 1 0 0 1 1 1v2.39a7 7 0 0 0 12.46-1.63 1 1 0 1 1 1.9.62 9 9 0 0 1-15.36 2.72v1.4a1 1 0 1 1-2 0v-5.5a1 1 0 0 1 1-1h5.5a1 1 0 1 1 0 2H4.86a7.04 7.04 0 0 0 .36.66v-1.66a1 1 0 0 1 1-1Z"></path>
          </svg>
        </button>
        <button data-command="reloadWindow" class="secondary icon-button" title="${htmlEscape(tr("reloadWindow", language))}" aria-label="${htmlEscape(tr("reloadWindow", language))}">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 5.75A2.75 2.75 0 0 1 7.75 3h8.5A2.75 2.75 0 0 1 19 5.75v3.5a1 1 0 1 1-2 0V8H7v8.25c0 .41.34.75.75.75h2.5a1 1 0 1 1 0 2h-2.5A2.75 2.75 0 0 1 5 16.25v-10.5ZM7.75 5a.75.75 0 0 0-.75.75V6h10v-.25a.75.75 0 0 0-.75-.75h-8.5Zm12.42 8.12a1 1 0 0 1 .78 1.18 5.5 5.5 0 0 1-9.26 2.73v1.22a1 1 0 1 1-2 0v-4a1 1 0 0 1 1-1h4a1 1 0 1 1 0 2h-1.76a3.5 3.5 0 0 0 6.05-1.5 1 1 0 0 1 1.19-.78Z"></path>
          </svg>
        </button>
      </nav>
    </header>

    <section class="${overviewClass}">
      <div class="mode-line">
        <div>
          <h2>${htmlEscape(tr("configuredMode", language))}</h2>
          <div class="mode-name">${htmlEscape(modeLabel(state.mode, language))}</div>
          <div class="mode-meta">${htmlEscape(modeMeta)}</div>
        </div>
        <div class="pill"><span class="dot ${topPillClass}"></span>${htmlEscape(topPillText)}</div>
      </div>

      <div class="segmented" role="group" aria-label="${htmlEscape(tr("modeSwitch", language))}">
        <button id="account-mode-tab" class="segment${accountActiveClass}" data-view-mode="account">${htmlEscape(tr("accountMode", language))}</button>
        <button id="relay-mode-tab" class="segment${relayActiveClass}" data-view-mode="relay">${htmlEscape(tr("relayMode", language))}</button>
      </div>
      <div class="mode-actions">
        <button id="account-mode-enable" class="secondary" data-command="enableAccountMode"${accountEnableHidden}${accountEnableDisabled}>${htmlEscape(tr("useAccountMode", language))}</button>
        <button id="relay-mode-enable" class="secondary" data-command="enableRelayMode"${relayEnableHidden}${relayEnableDisabled}>${htmlEscape(tr("useRelayMode", language))}</button>
      </div>

      <div class="status-grid">
        <div class="status-item">
          <div class="status-key">${htmlEscape(tr("configuredMode", language))}</div>
          <div class="status-value">${htmlEscape(modeLabel(state.mode, language))}</div>
        </div>
        <div class="status-item">
          <div class="status-key">${htmlEscape(tr("runtimeStatus", language))}</div>
          <div class="status-value"><span class="dot ${runtimeClass}"></span>${htmlEscape(runtimeText)}</div>
        </div>
${relayStatusItems}
      </div>
    </section>

${relayManagementSection}
${proxyAdvancedSection}
  </main>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const relays = ${relayJson};
    const configuredMode = "${state.mode}";
    const relayForm = document.getElementById("relay-form");
    const relayIdInput = document.getElementById("relay-id");
    const relayNameInput = document.getElementById("relay-name");
    const relayBaseUrlInput = document.getElementById("relay-base-url");
    const relayApiKeyInput = document.getElementById("relay-api-key");
    const relayCancel = document.getElementById("relay-cancel");
    const accountModeTab = document.getElementById("account-mode-tab");
    const relayModeTab = document.getElementById("relay-mode-tab");
    const accountModeEnable = document.getElementById("account-mode-enable");
    const relayModeEnable = document.getElementById("relay-mode-enable");
    const relayManagementSection = document.getElementById("relay-management-section");
    const proxyAdvancedSection = document.getElementById("proxy-advanced-section");
    const proxyFilterForm = document.getElementById("proxy-filter-form");
    const relayHealthForm = document.getElementById("relay-health-form");
    const relayHealthEnabledInput = document.getElementById("relay-health-enabled");
    const relayHealthIntervalInput = document.getElementById("relay-health-interval");

    function savedVisibleMode() {
      const mode = vscode.getState()?.visibleMode;
      return mode === "relay" || mode === "account" ? mode : configuredMode;
    }

    function setVisibleMode(mode) {
      if (relayManagementSection) {
        relayManagementSection.hidden = mode !== "relay";
      }
      if (proxyAdvancedSection) {
        proxyAdvancedSection.hidden = mode !== "relay";
      }
      if (accountModeEnable) {
        accountModeEnable.hidden = mode !== "account";
      }
      if (relayModeEnable) {
        relayModeEnable.hidden = mode !== "relay";
      }
      accountModeTab?.classList.toggle("is-active", mode === "account");
      relayModeTab?.classList.toggle("is-active", mode === "relay");
      vscode.setState({ ...(vscode.getState() || {}), visibleMode: mode });
    }

    setVisibleMode(savedVisibleMode());

    document.querySelectorAll("button[data-view-mode]").forEach((button) => {
      button.addEventListener("click", () => {
        const mode = button.dataset.viewMode;
        if (mode === "relay" || mode === "account") {
          setVisibleMode(mode);
        }
      });
    });

    function fillRelayForm(relay) {
      if (!relayForm || !relayIdInput || !relayNameInput || !relayBaseUrlInput || !relayApiKeyInput) {
        return;
      }
      relayIdInput.value = relay?.id || "";
      relayNameInput.value = relay?.name || "";
      relayBaseUrlInput.value = relay?.baseUrl || "";
      relayApiKeyInput.value = "";
      relayForm.scrollIntoView({ block: "center", behavior: "smooth" });
      relayNameInput.focus();
    }

    relayForm?.addEventListener("submit", (event) => {
      event.preventDefault();
      vscode.postMessage({
        command: "saveRelay",
        form: {
          relayId: relayIdInput?.value || "",
          name: relayNameInput?.value || "",
          baseUrl: relayBaseUrlInput?.value || "",
          apiKey: relayApiKeyInput?.value || ""
        }
      });
    });

    relayCancel?.addEventListener("click", () => fillRelayForm(undefined));

    proxyFilterForm?.addEventListener("submit", (event) => {
      event.preventDefault();
      vscode.postMessage({
        command: "saveProxyFilters",
        stripTools: Array.from(proxyFilterForm.querySelectorAll('input[name="stripTool"]:checked')).map((input) => input.value)
      });
    });

    relayHealthForm?.addEventListener("submit", (event) => {
      event.preventDefault();
      vscode.postMessage({
        command: "saveRelayHealth",
        health: {
          enabled: Boolean(relayHealthEnabledInput?.checked),
          intervalMinutes: Number(relayHealthIntervalInput?.value || 0)
        }
      });
    });

    document.querySelectorAll("button[data-command]").forEach((button) => {
      button.addEventListener("click", () => {
        if (button.dataset.command === "addRelay") {
          fillRelayForm(undefined);
          return;
        }
        if (button.dataset.command === "editRelay") {
          fillRelayForm(relays.find((relay) => relay.id === button.dataset.relayId));
          return;
        }
        vscode.postMessage({
          command: button.dataset.command,
          relayId: button.dataset.relayId
        });
      });
    });
  </script>
</body>
</html>`;
}

async function refreshDashboard(context: vscode.ExtensionContext): Promise<void> {
  if (!dashboardPanel) {
    return;
  }
  dashboardPanel.title = tr("panelTitle");
  dashboardPanel.webview.html = await dashboardHtml(context, dashboardPanel.webview);
}

async function openDashboard(context: vscode.ExtensionContext): Promise<void> {
  if (dashboardPanel) {
    dashboardPanel.reveal(vscode.ViewColumn.One);
    await refreshDashboard(context);
    return;
  }

  dashboardPanel = vscode.window.createWebviewPanel(
    "codexRouteManagerDashboard",
    tr("panelTitle"),
    vscode.ViewColumn.One,
    { enableScripts: true }
  );
  dashboardPanel.onDidDispose(() => {
    dashboardPanel = undefined;
  });
  dashboardPanel.webview.onDidReceiveMessage(
    async (message: {
      command?: string;
      relayId?: string;
      form?: RelayFormPayload;
      health?: RelayHealthFormPayload;
      stripTools?: string[];
    }) => {
    switch (message.command) {
      case "enableRelayMode":
        await activateRelayMode(context);
        break;
      case "enableAccountMode":
        await setAccountMode(context);
        break;
      case "setRelayMode":
        await setRelayMode(context);
        break;
      case "setAccountMode":
        await setAccountMode(context);
        break;
      case "saveRelay":
        await saveRelayFromDashboard(context, message.form ?? {});
        break;
      case "saveProxyFilters":
        await saveProxyFilters(context, message.stripTools ?? []);
        break;
      case "saveRelayHealth":
        await saveRelayHealthSettings(context, message.health ?? {});
        break;
      case "deleteRelay":
        await deleteRelay(context, message.relayId);
        break;
      case "useRelay":
        if (message.relayId) {
          await useRelay(context, message.relayId);
        }
        break;
      case "testRelay":
        if (message.relayId) {
          await runRelayHealthChecks(context, message.relayId, true);
        }
        break;
      case "testAllRelays":
        await runRelayHealthChecks(context, undefined, true);
        break;
      case "startProxy":
        await startProxy(context);
        break;
      case "stopProxy":
        await stopProxy(context);
        break;
      case "openLog":
        await openLog(context);
        break;
      case "refresh":
        await refreshDashboard(context);
        break;
      case "reloadWindow":
        await vscode.commands.executeCommand("workbench.action.reloadWindow");
        break;
      case "openRepository":
        await vscode.env.openExternal(vscode.Uri.parse(repositoryUrl));
        break;
    }
  });

  await refreshDashboard(context);
}

async function showReloadMessage(message: string): Promise<void> {
  const action = await vscode.window.showInformationMessage(
    `${message} ${tr("reloadPrompt")}`,
    tr("reloadWindow")
  );
  if (action === tr("reloadWindow")) {
    await vscode.commands.executeCommand("workbench.action.reloadWindow");
  }
}

async function refreshStatusBar(_context: vscode.ExtensionContext): Promise<void> {
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  const activeRelay = config.mode === "relay" ? config.relays.find((relay) => relay.id === config.activeRelay) : undefined;
  const proxy = await readProxyStatus(config.proxy);
  const runtime = await readRuntimeAppServerStatus(config);
  const language = getLanguage();
  const proxyEnabled = config.mode === "relay" && config.proxy.enabled;
  const proxyRunning = proxyEnabled && proxy.ready;
  const providerText = config.mode === "relay" ? activeRelay?.name ?? tr("relayMode", language) : tr("accountMode", language);
  const proxyText = proxyRunning ? ` + ${tr("proxy", language)}` : "";
  statusBar.text = `$(tools) Codex ${providerText}${proxyText}`;
  statusBar.tooltip = [
    tr("statusBarName", language),
    `${tr("configuredMode", language)}: ${modeLabel(config.mode, language)}`,
    config.mode === "relay" ? `${tr("provider", language)}: ${providerText}` : undefined,
    `${tr("runtimeStatus", language)}: ${runtimeStatusLabel(runtime, language)}`,
    proxyRunning ? `${tr("proxy", language)}: ${proxyLabel(proxyEnabled, proxy.ready, language)}` : undefined,
    tr("openPanel", language)
  ].filter(Boolean).join("\n");
  statusBar.show();
}
