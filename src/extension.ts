import * as fsSync from "node:fs";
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
  "codex-strip-tools-status"
];
const cliExecutableSetting = "chatgpt.cliExecutable";
const openAiCodexProviderId = "openai";
const managedCodexProviderPrefix = "codex-route-manager-";
const managedWrapperPathMarkers = [
  "qianxunslimg.codex-vscode-route-manager",
  "codex-vscode-route-manager",
  "codex-strip-tools-manager"
];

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
  diagnosticsLogFile: string;
}

interface CleanupCliExecutableResult {
  filePath: string;
  action: string;
  reason?: string;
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

type RelayProviderAuth =
  | { kind: "bearer"; token: string }
  | { kind: "env"; envKey: string };
type StripTool = "image_generation";
type DiagnosticLevel = "info" | "warn" | "error";
type DiagnosticFields = Record<string, unknown>;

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
    cleanupCliExecutable: "修复旧 Codex 启动配置",
    cliExecutableAlreadyClean: "旧 Codex 启动配置已清理，无需处理。",
    cliExecutableCleanupFailed: "旧 Codex 启动配置仍指向 Codex Route Manager wrapper，请手动删除 Settings JSON 里的 chatgpt.cliExecutable。",
    cliExecutableCleaned: "旧 Codex 启动配置已清理。",
    configAndPaths: "配置路径",
    codexConfigNeedsSync: "待同步",
    codexConfigStatus: "Codex 配置",
    codexConfigSyncedShort: "已同步",
    codexConfigSynced: "Codex 配置已同步。",
    credential: "凭据",
    credentialConfigured: "已配置",
    credentialEnvMissing: "当前 VS Code 进程未加载该中转站环境变量。重载前请用凭据文件启动 VS Code。",
    credentialMissing: "未配置",
    credentialNotRequired: "不需要",
    currentConfig: "当前配置",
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
    diagnosticsLogNotFound: "诊断日志不存在",
    manageRelays: "中转站管理",
    mode: "模式",
    modeSwitch: "模式切换",
    configuredMode: "配置模式",
    noProvidersFound: "没有找到可用中转站。",
    noRecentRequests: "还没有代理请求记录",
    noRelayConfigured: "还没有配置中转站",
    openLog: "打开日志",
    openDiagnosticsLog: "打开诊断日志",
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
    syncCodexConfig: "同步 Codex 配置",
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
    cleanupCliExecutable: "Repair Legacy Codex CLI Setting",
    cliExecutableAlreadyClean: "Legacy Codex CLI setting is already clean.",
    cliExecutableCleanupFailed: "Legacy Codex CLI setting still points to the Codex Route Manager wrapper. Remove chatgpt.cliExecutable from Settings JSON manually.",
    cliExecutableCleaned: "Legacy Codex CLI setting repaired.",
    configAndPaths: "Config Paths",
    codexConfigNeedsSync: "Needs Sync",
    codexConfigStatus: "Codex Config",
    codexConfigSyncedShort: "Synced",
    codexConfigSynced: "Codex config synced.",
    credential: "Credential",
    credentialConfigured: "Configured",
    credentialEnvMissing: "The current VS Code process has not loaded this relay env var. Start VS Code with the credentials file before reloading.",
    credentialMissing: "Missing",
    credentialNotRequired: "Not required",
    currentConfig: "Configured",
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
    diagnosticsLogNotFound: "Diagnostics log not found",
    manageRelays: "Relay Management",
    mode: "Mode",
    modeSwitch: "Mode Switch",
    configuredMode: "Configured Mode",
    noProvidersFound: "No relays configured.",
    noRecentRequests: "No proxy request records yet.",
    noRelayConfigured: "No relay configured yet",
    openLog: "Open Log",
    openDiagnosticsLog: "Open Diagnostics Log",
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
    syncCodexConfig: "Sync Codex Config",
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
let outputChannel: vscode.OutputChannel | undefined;
let lastRuntimeStatusSignature: string | undefined;

function commandId(name: string): string {
  return `${commandNamespace}.${name}`;
}

function extensionVersion(context: vscode.ExtensionContext): string {
  const packageJson = context.extension.packageJSON as Record<string, unknown> | undefined;
  return typeof packageJson?.version === "string" ? packageJson.version : "unknown";
}

function extensionKindLabel(context: vscode.ExtensionContext): string {
  const extensionKind = vscode.extensions.getExtension(context.extension.id)?.extensionKind;
  if (extensionKind === vscode.ExtensionKind.UI) {
    return "ui";
  }
  if (extensionKind === vscode.ExtensionKind.Workspace) {
    return "workspace";
  }
  return "unknown";
}

function diagnosticError(error: unknown): DiagnosticFields {
  if (error instanceof Error) {
    const withCode = error as Error & { code?: unknown };
    const withOutput = error as Error & { stdout?: unknown; stderr?: unknown };
    return {
      name: error.name,
      message: formatErrorMessage(error, 500),
      code: typeof withCode.code === "string" || typeof withCode.code === "number" ? withCode.code : undefined,
      stdout: typeof withOutput.stdout === "string" ? truncateText(withOutput.stdout, 500) : undefined,
      stderr: typeof withOutput.stderr === "string" ? truncateText(withOutput.stderr, 500) : undefined
    };
  }
  return { message: truncateText(String(error), 500) };
}

function isSensitiveDiagnosticKey(key: string): boolean {
  return /(?:api[_-]?key|authorization|bearer|password|secret|token)/i.test(key);
}

function sanitizeDiagnosticValue(key: string, value: unknown): unknown {
  if (isSensitiveDiagnosticKey(key)) {
    return value === undefined || value === null || value === "" ? false : "[redacted]";
  }
  if (typeof value === "string") {
    return truncateText(value, 500);
  }
  if (typeof value === "number" || typeof value === "boolean" || value === undefined || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => sanitizeDiagnosticValue(`${key}.${index}`, item));
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(record).map(([entryKey, entryValue]) => [
        entryKey,
        sanitizeDiagnosticValue(entryKey, entryValue)
      ])
    );
  }
  return truncateText(String(value), 500);
}

function sanitizeDiagnosticFields(fields: DiagnosticFields = {}): DiagnosticFields {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, sanitizeDiagnosticValue(key, value)])
  );
}

function diagnosticLog(level: DiagnosticLevel, event: string, fields: DiagnosticFields = {}): void {
  const record = {
    ts: new Date().toISOString(),
    level,
    event,
    ...sanitizeDiagnosticFields(fields)
  };
  const line = JSON.stringify(record);
  outputChannel?.appendLine(line);
  const context = activeContext;
  if (context) {
    void appendDiagnosticLogFile(context, line);
  }
}

async function appendDiagnosticLogFile(context: vscode.ExtensionContext, line: string): Promise<void> {
  try {
    const filePath = path.join(context.globalStorageUri.fsPath, "diagnostics.log");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.appendFile(filePath, `${line}\n`, "utf8");
  } catch {
    // Diagnostics must never break the extension path they are observing.
  }
}

function relayHost(relay: RelayConfig | undefined): string | undefined {
  if (!relay?.baseUrl) {
    return undefined;
  }
  try {
    return new URL(relay.baseUrl).host;
  } catch {
    return undefined;
  }
}

function relayDiagnosticSummary(relay: RelayConfig | undefined): DiagnosticFields {
  if (!relay) {
    return {};
  }
  return {
    relayId: relay.id,
    relayName: relay.name,
    relayHost: relayHost(relay),
    relayEnvKey: relay.envKey,
    relayWireApi: relay.wireApi
  };
}

function extensionHostDiagnosticSummary(context: vscode.ExtensionContext): DiagnosticFields {
  return {
    remoteName: vscode.env.remoteName,
    extensionPath: context.extensionPath,
    storageRoot: context.globalStorageUri.fsPath,
    vscodeAgentFolder: process.env.VSCODE_AGENT_FOLDER
  };
}

export function activate(context: vscode.ExtensionContext) {
  activeContext = context;
  outputChannel = vscode.window.createOutputChannel(extensionDisplayName);
  context.subscriptions.push(outputChannel);
  const earlyCredentialSync = syncRelayCredentialEnvFromStorage(context);
  diagnosticLog("info", "activate_start", {
    extensionVersion: extensionVersion(context),
    extensionPath: context.extensionPath,
    storageRoot: context.globalStorageUri.fsPath,
    vscodeVersion: vscode.version,
    appName: vscode.env.appName,
    extensionKind: extensionKindLabel(context),
    remoteName: vscode.env.remoteName,
    uriScheme: vscode.env.uriScheme,
    platform: process.platform,
    arch: process.arch,
    earlyCredentialSync,
    ...extensionHostDiagnosticSummary(context)
  });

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
    vscode.commands.registerCommand(commandId("openDiagnosticsLog"), () => openDiagnosticsLog(context)),
    vscode.commands.registerCommand(commandId("cleanupCliExecutable"), () => cleanupCliExecutable(context)),
    vscode.commands.registerCommand(commandId("syncCodexConfig"), () => syncCodexConfigCommand(context)),
    vscode.commands.registerCommand(commandId("testAllRelays"), () => runRelayHealthChecks(context, undefined, true))
  );

  void preparePluginRuntime(context)
    .then(() => restoreCliExecutable(context))
    .then(() => diagnosticLog("info", "activate_ready"))
    .catch((error: unknown) => {
      diagnosticLog("error", "activate_runtime_prepare_failed", { error: diagnosticError(error) });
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
        void refreshDashboard();
      }
    })
  );
}

export function deactivate() {
  if (!activeContext) {
    return undefined;
  }
  diagnosticLog("info", "deactivate_start");
  return releasePluginRuntime(activeContext)
    .then(() => diagnosticLog("info", "deactivate_done"))
    .catch((error: unknown) => {
      diagnosticLog("error", "deactivate_failed", { error: diagnosticError(error) });
      throw error;
    });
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
    relayHealthFile: path.join(storageRoot, "relay-health.json"),
    diagnosticsLogFile: path.join(storageRoot, "diagnostics.log")
  };
}

function getStorageRoot(): string {
  if (!activeContext) {
    throw new Error(`${extensionDisplayName} extension context is not ready.`);
  }
  return activeContext.globalStorageUri.fsPath;
}

function runtimeScriptDir(): string {
  return path.join(getStorageRoot(), "runtime");
}

function runtimeScriptPath(name: string): string {
  return path.join(runtimeScriptDir(), name);
}

function runtimeEnvPath(): string {
  return runtimeScriptPath("codex-strip-tools-runtime.env");
}

function normalizeExecutablePath(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  return path.normalize(expandHome(value));
}

function isManagedWrapperExecutable(value: string | undefined): boolean {
  const normalized = normalizeExecutablePath(value);
  if (!normalized || path.basename(normalized) !== "codex-vscode-wrapper") {
    return false;
  }
  const normalizedForMatch = process.platform === "win32" ? normalized.toLowerCase() : normalized;
  return managedWrapperPathMarkers.some((marker) => {
    const markerForMatch = process.platform === "win32" ? marker.toLowerCase() : marker;
    return normalizedForMatch.includes(markerForMatch);
  });
}

function isManagedCliExecutable(value: string | undefined, _context?: vscode.ExtensionContext): boolean {
  return isManagedWrapperExecutable(value);
}

function currentGlobalCliExecutable(): string | undefined {
  return vscode.workspace.getConfiguration().inspect<string>(cliExecutableSetting)?.globalValue;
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
  const stateSuffix = status.matchesConfig === false ? ` / ${tr("runtimeNeedsReload", language)}` : "";
  return `${provider}${stateSuffix}`;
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

function cleanupCliExecutableScriptPath(context: vscode.ExtensionContext): string {
  return path.join(context.extensionPath, "scripts", "cleanup-cli-executable.js");
}

async function runCliExecutableFileCleanup(context: vscode.ExtensionContext): Promise<CleanupCliExecutableResult[]> {
  const scriptPath = cleanupCliExecutableScriptPath(context);
  if (!(await fileExists(scriptPath))) {
    diagnosticLog("warn", "cleanup_cli_executable_script_missing", { scriptPath });
    return [];
  }

  try {
    const cleanupModule = require(scriptPath) as {
      runCleanup?: (options?: { dryRun?: boolean }) => CleanupCliExecutableResult[];
    };
    if (typeof cleanupModule.runCleanup !== "function") {
      throw new Error("cleanup script does not export runCleanup");
    }
    const results = cleanupModule.runCleanup({ dryRun: false });
    diagnosticLog("info", "cleanup_cli_executable_file_cleanup_done", {
      scriptPath,
      results
    });
    return results;
  } catch (error) {
    diagnosticLog("warn", "cleanup_cli_executable_file_cleanup_failed", {
      scriptPath,
      error: diagnosticError(error)
    });
    return [];
  }
}

async function restoreCliExecutable(
  context: vscode.ExtensionContext,
  options: { includeFileCleanup?: boolean } = {}
): Promise<boolean> {
  const currentGlobalValue = currentGlobalCliExecutable();
  if (isManagedCliExecutable(currentGlobalValue, context)) {
    try {
      await vscode.workspace
        .getConfiguration()
        .update(cliExecutableSetting, undefined, vscode.ConfigurationTarget.Global);
    } catch (error) {
      diagnosticLog("warn", "restore_cli_executable_setting_update_failed", {
        error: diagnosticError(error)
      });
    }
  }
  const cleanupResults = options.includeFileCleanup ? await runCliExecutableFileCleanup(context) : [];
  const restored = !isManagedCliExecutable(currentGlobalCliExecutable(), context);
  diagnosticLog(restored ? "info" : "warn", "restore_cli_executable_done", {
    restored,
    includeFileCleanup: Boolean(options.includeFileCleanup),
    legacyCliExecutableManaged: isManagedCliExecutable(currentGlobalCliExecutable(), context),
    cleanupResults
  });
  return restored;
}

async function copyRuntimeScripts(context: vscode.ExtensionContext): Promise<void> {
  await fs.mkdir(runtimeScriptDir(), { recursive: true });
  for (const name of scriptNames) {
    const source = resourceScriptPath(context, name);
    const target = runtimeScriptPath(name);
    if (!(await fileExists(source))) {
      throw new Error(`Missing bundled script: ${source}`);
    }
    const sourceContent = await fs.readFile(source);
    const targetContent = await readBufferIfExists(target);
    if (!targetContent || !sourceContent.equals(targetContent)) {
      await fs.copyFile(source, target);
    }
    await fs.chmod(target, 0o755);
  }
}

async function readBufferIfExists(filePath: string): Promise<Buffer | undefined> {
  try {
    return await fs.readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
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

function readTextIfExistsSync(filePath: string): string | undefined {
  try {
    return fsSync.readFileSync(filePath, "utf8");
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

function codexProviderIdForRelay(relay: RelayConfig | string): string {
  const relayId = typeof relay === "string" ? relay : relay.id;
  return `${managedCodexProviderPrefix}${relayId}`;
}

function isManagedCodexProviderId(providerId: string): boolean {
  return providerId.startsWith(managedCodexProviderPrefix);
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

function proxyBaseUrl(proxy: StripToolsProxyConfig): string {
  return `http://${proxy.host}:${proxy.port}/v1`;
}

function proxyFilteringEnabled(config: StripToolsConfig): boolean {
  return config.proxy.enabled && config.proxy.stripTools.length > 0;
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

function readCredentialsSync(paths: ExtensionPaths): Map<string, string> {
  const credentials = new Map<string, string>();
  const text = readTextIfExistsSync(paths.stripToolsCredentialsFile);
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

function splitTomlLines(text: string): { lines: string[]; eol: string; hadTrailingNewline: boolean } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const hadTrailingNewline = text.endsWith("\n");
  const lines = text.split(/\r?\n/);
  if (hadTrailingNewline) {
    lines.pop();
  }
  return { lines, eol, hadTrailingNewline };
}

function joinTomlLines(lines: string[], eol: string, trailingNewline = true): string {
  return `${lines.join(eol)}${trailingNewline ? eol : ""}`;
}

function tomlLineSection(line: string): string | undefined {
  const content = stripComment(line).trim();
  const match = /^\[([^\]]+)\]$/.exec(content);
  return match?.[1];
}

function tomlLineKey(line: string): string | undefined {
  const content = stripComment(line).trim();
  const match = /^([A-Za-z0-9_-]+)\s*=/.exec(content);
  return match?.[1];
}

function replaceTomlLineValue(line: string, key: string, value: string): string {
  const indent = /^\s*/.exec(line)?.[0] ?? "";
  const commentMatch = /(\s+#.*)$/.exec(line);
  return `${indent}${key} = ${tomlString(value)}${commentMatch?.[1] ?? ""}`;
}

function rootTomlStringValue(text: string, key: string): string | undefined {
  for (const rawLine of text.split(/\r?\n/)) {
    if (tomlLineSection(rawLine) !== undefined) {
      return undefined;
    }
    if (tomlLineKey(rawLine) !== key) {
      continue;
    }
    const match = /^[A-Za-z0-9_-]+\s*=\s*(.+)$/.exec(stripComment(rawLine).trim());
    if (!match) {
      return undefined;
    }
    const value = parseTomlValue(match[1]);
    return typeof value === "string" ? value : undefined;
  }
  return undefined;
}

function upsertRootTomlString(text: string, key: string, value: string): string {
  const { lines, eol, hadTrailingNewline } = splitTomlLines(text);
  let firstSectionIndex = lines.length;
  for (let index = 0; index < lines.length; index += 1) {
    if (tomlLineSection(lines[index]) !== undefined) {
      firstSectionIndex = index;
      break;
    }
    if (tomlLineKey(lines[index]) === key) {
      lines[index] = replaceTomlLineValue(lines[index], key, value);
      return joinTomlLines(lines, eol, hadTrailingNewline || true);
    }
  }

  const nextLine = `${key} = ${tomlString(value)}`;
  if (!lines.length || (lines.length === 1 && lines[0] === "")) {
    return joinTomlLines([nextLine], eol);
  }
  lines.splice(firstSectionIndex, 0, nextLine);
  if (firstSectionIndex < lines.length - 1 && lines[firstSectionIndex + 1] !== "") {
    lines.splice(firstSectionIndex + 1, 0, "");
  }
  return joinTomlLines(lines, eol);
}

function findTomlSection(lines: string[], sectionName: string): { start: number; end: number } | undefined {
  const start = lines.findIndex((line) => tomlLineSection(line) === sectionName);
  if (start < 0) {
    return undefined;
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (tomlLineSection(lines[index]) !== undefined) {
      end = index;
      break;
    }
  }
  return { start, end };
}

function removeTomlSectionKeys(text: string, sectionNames: Set<string>, keys: Set<string>): string {
  const { lines, eol } = splitTomlLines(text);
  let activeSection = "";
  for (let index = 0; index < lines.length; index += 1) {
    const section = tomlLineSection(lines[index]);
    if (section !== undefined) {
      activeSection = section;
      continue;
    }
    const key = tomlLineKey(lines[index]);
    if (sectionNames.has(activeSection) && key && keys.has(key)) {
      lines.splice(index, 1);
      index -= 1;
    }
  }
  return joinTomlLines(lines, eol);
}

function removeTomlSections(text: string, sectionNames: Set<string>): string {
  if (!sectionNames.size) {
    return text;
  }
  const { lines, eol } = splitTomlLines(text);
  for (let index = 0; index < lines.length; index += 1) {
    const section = tomlLineSection(lines[index]);
    if (!section || !sectionNames.has(section)) {
      continue;
    }
    const found = findTomlSection(lines, section);
    if (!found) {
      continue;
    }
    let deleteStart = found.start;
    let deleteEnd = found.end;
    if (deleteStart > 0 && lines[deleteStart - 1] === "") {
      deleteStart -= 1;
    } else if (deleteEnd < lines.length && lines[deleteEnd] === "") {
      deleteEnd += 1;
    }
    lines.splice(deleteStart, deleteEnd - deleteStart);
    index = deleteStart - 1;
  }
  return joinTomlLines(lines, eol);
}

function removeStaleManagedProviderSections(text: string, relays: RelayConfig[]): string {
  const keepSections = new Set(relays.map((relay) => `model_providers.${codexProviderIdForRelay(relay)}`));
  const { lines } = splitTomlLines(text);
  const staleSections = new Set<string>();
  for (const line of lines) {
    const section = tomlLineSection(line);
    if (section?.startsWith(`model_providers.${managedCodexProviderPrefix}`) && !keepSections.has(section)) {
      staleSections.add(section);
    }
  }
  return removeTomlSections(text, staleSections);
}

function removeInactiveRelayProviderSecrets(
  text: string,
  relays: RelayConfig[],
  activeProviderId: string
): string {
  const inactiveSections = new Set(
    relays
      .map((relay) => codexProviderIdForRelay(relay))
      .filter((providerId) => providerId !== activeProviderId)
      .map((providerId) => `model_providers.${providerId}`)
  );
  return inactiveSections.size
    ? removeTomlSectionKeys(text, inactiveSections, new Set(["experimental_bearer_token"]))
    : text;
}

function relayProviderAuth(relay: RelayConfig, credentials: Map<string, string>): RelayProviderAuth {
  const token = credentials.get(relay.envKey);
  return token ? { kind: "bearer", token } : { kind: "env", envKey: relay.envKey };
}

function upsertProviderSection(
  text: string,
  providerId: string,
  relay: RelayConfig,
  baseUrl: string,
  auth: RelayProviderAuth
): string {
  const { lines, eol } = splitTomlLines(text);
  const sectionName = `model_providers.${providerId}`;
  const entries = new Map([
    ["name", relay.name],
    ["base_url", baseUrl.replace(/\/+$/, "")],
    ["wire_api", relay.wireApi || "responses"]
  ]);
  if (auth.kind === "bearer") {
    entries.set("experimental_bearer_token", auth.token);
  } else {
    entries.set("env_key", auth.envKey);
  }
  const removeKeys = new Set(auth.kind === "bearer" ? ["env_key"] : ["experimental_bearer_token"]);
  const section = findTomlSection(lines, sectionName);
  if (!section) {
    if (lines.length && lines[lines.length - 1] !== "") {
      lines.push("");
    }
    lines.push(`[${sectionName}]`);
    for (const [key, value] of entries) {
      lines.push(`${key} = ${tomlString(value)}`);
    }
    return joinTomlLines(lines, eol);
  }

  const pending = new Map(entries);
  let sectionEnd = section.end;
  for (let index = section.start + 1; index < sectionEnd; index += 1) {
    const key = tomlLineKey(lines[index]);
    if (key && removeKeys.has(key)) {
      lines.splice(index, 1);
      index -= 1;
      sectionEnd -= 1;
      continue;
    }
    if (key && entries.has(key)) {
      if (pending.has(key)) {
        const value = pending.get(key);
        if (value === undefined) {
          continue;
        }
        lines[index] = replaceTomlLineValue(lines[index], key, value);
        pending.delete(key);
      } else {
        lines.splice(index, 1);
        index -= 1;
        sectionEnd -= 1;
      }
    }
  }
  if (pending.size) {
    const insertAt = sectionEnd;
    lines.splice(insertAt, 0, ...[...pending.entries()].map(([key, value]) => `${key} = ${tomlString(value)}`));
  }
  return joinTomlLines(lines, eol);
}

function syncManagedProviderSections(
  text: string,
  config: StripToolsConfig,
  credentials: Map<string, string>,
  activeProviderId?: string
): string {
  let nextText = removeStaleManagedProviderSections(text, config.relays);
  for (const relay of config.relays) {
    const relayProviderId = codexProviderIdForRelay(relay);
    const isActiveRelayProvider = relayProviderId === activeProviderId;
    const baseUrl = isActiveRelayProvider && config.mode === "relay" && proxyFilteringEnabled(config)
      ? proxyBaseUrl(config.proxy)
      : relay.baseUrl;
    const auth = isActiveRelayProvider && isManagedCodexProviderId(relayProviderId)
      ? relayProviderAuth(relay, credentials)
      : { kind: "env" as const, envKey: relay.envKey };
    nextText = upsertProviderSection(nextText, relayProviderId, relay, baseUrl, auth);
  }
  return activeProviderId
    ? removeInactiveRelayProviderSecrets(nextText, config.relays, activeProviderId)
    : removeInactiveRelayProviderSecrets(nextText, config.relays, "");
}

async function syncCodexManagedProviderSections(
  paths: ExtensionPaths,
  config: StripToolsConfig,
  credentials: Map<string, string>
): Promise<void> {
  const previousText = await readTextIfExists(paths.codexConfigFile) ?? "";
  const activeProviderId = rootTomlStringValue(previousText, "model_provider");
  const managedProviderIds = new Set(config.relays.map((relay) => codexProviderIdForRelay(relay)));
  const nextActiveProviderId =
    activeProviderId && isManagedCodexProviderId(activeProviderId) && !managedProviderIds.has(activeProviderId)
      ? openAiCodexProviderId
      : activeProviderId;
  let text = previousText;
  if (nextActiveProviderId && nextActiveProviderId !== activeProviderId) {
    text = upsertRootTomlString(text, "model_provider", nextActiveProviderId);
  }
  const nextText = ensureTrailingNewline(syncManagedProviderSections(text, config, credentials, nextActiveProviderId));
  if (nextText !== previousText) {
    await fs.mkdir(path.dirname(paths.codexConfigFile), { recursive: true });
    await fs.writeFile(paths.codexConfigFile, nextText, "utf8");
  }
  diagnosticLog("info", "codex_managed_providers_synced", {
    codexConfigFile: paths.codexConfigFile,
    activeProviderId,
    nextActiveProviderId,
    managedProviderCount: config.relays.length
  });
}

async function writeCodexProviderConfig(
  paths: ExtensionPaths,
  config: StripToolsConfig,
  credentials: Map<string, string>
): Promise<void> {
  const activeRelay = config.relays.find((relay) => relay.id === config.activeRelay);
  const providerId =
    config.mode === "relay" && activeRelay ? codexProviderIdForRelay(activeRelay) : openAiCodexProviderId;
  let text = await readTextIfExists(paths.codexConfigFile) ?? "";
  text = upsertRootTomlString(text, "model_provider", providerId);
  text = syncManagedProviderSections(text, config, credentials, providerId);
  const nextText = ensureTrailingNewline(text);
  if (nextText !== (await readTextIfExists(paths.codexConfigFile) ?? "")) {
    await fs.mkdir(path.dirname(paths.codexConfigFile), { recursive: true });
    await fs.writeFile(paths.codexConfigFile, nextText, "utf8");
  }
  diagnosticLog("info", "codex_config_written", {
    codexConfigFile: paths.codexConfigFile,
    mode: config.mode,
    providerId,
    managedProviderCount: config.relays.length,
    proxyEnabled: proxyFilteringEnabled(config),
    relayAuth: activeRelay && credentials.get(activeRelay.envKey) ? "bearer" : activeRelay ? "env" : undefined,
    relayHost: relayHost(activeRelay)
  });
}

function injectRelayCredentialEnv(config: StripToolsConfig, credentials: Map<string, string>): void {
  for (const relay of config.relays) {
    const value = credentials.get(relay.envKey);
    if (value) {
      process.env[relay.envKey] = value;
    }
  }
}

function configWithProxyDisabled(config: StripToolsConfig): StripToolsConfig {
  return {
    ...config,
    proxy: {
      ...config.proxy,
      enabled: false
    }
  };
}

function readStripToolsConfigSync(paths: ExtensionPaths): StripToolsConfig {
  const text = readTextIfExistsSync(paths.stripToolsConfigFile);
  if (!text) {
    return defaultStripToolsConfig(paths);
  }
  return parseStripToolsConfig(text, paths);
}

function syncRelayCredentialEnvFromStorage(_context: vscode.ExtensionContext): DiagnosticFields {
  const paths = getPaths();
  try {
    const config = readStripToolsConfigSync(paths);
    const credentials = readCredentialsSync(paths);
    injectRelayCredentialEnv(config, credentials);
    const activeRelay = config.relays.find((relay) => relay.id === config.activeRelay);
    return {
      mode: config.mode,
      activeRelay: config.activeRelay,
      relayCount: config.relays.length,
      credentialCount: credentials.size,
      activeRelayEnvKey: activeRelay?.envKey,
      activeRelayCredentialConfigured: activeRelay ? Boolean(credentials.get(activeRelay.envKey)) : undefined,
      activeRelayEnvLoaded: activeRelay ? Boolean(process.env[activeRelay.envKey]) : undefined
    };
  } catch (error) {
    return {
      configFile: paths.stripToolsConfigFile,
      credentialsFile: paths.stripToolsCredentialsFile,
      error: diagnosticError(error)
    };
  }
}

async function ensureManagedProxyRunningForCodex(
  context: vscode.ExtensionContext,
  config: StripToolsConfig,
  activeRelay: RelayConfig,
  credentials: Map<string, string>
): Promise<boolean> {
  if (!credentials.get(activeRelay.envKey)) {
    diagnosticLog("warn", "proxy_route_blocked_missing_credential", relayDiagnosticSummary(activeRelay));
    return false;
  }

  try {
    const output = await runScript(context, "codex-strip-tools-start");
    const proxyStatus = await readProxyStatus(config.proxy);
    diagnosticLog(proxyStatus.ready ? "info" : "warn", "proxy_route_ready_check", {
      proxyReady: proxyStatus.ready,
      proxyPid: proxyStatus.pid,
      proxyUpstream: proxyStatus.upstream,
      output,
      ...relayDiagnosticSummary(activeRelay)
    });
    return proxyStatus.ready;
  } catch (error) {
    diagnosticLog("warn", "proxy_route_start_failed_using_direct_relay", {
      error: diagnosticError(error),
      ...relayDiagnosticSummary(activeRelay)
    });
    return false;
  }
}

async function stopManagedProxyIfNotNeeded(
  context: vscode.ExtensionContext,
  config: StripToolsConfig,
  reason: string
): Promise<void> {
  const proxyStatus = await readProxyStatus(config.proxy);
  if (!proxyStatus.ready && !proxyStatus.pid) {
    return;
  }

  try {
    const output = await runScript(context, "codex-strip-tools-stop");
    await fs.rm(config.proxy.upstreamFile, { force: true });
    await fs.rm(config.proxy.stateFile, { force: true });
    diagnosticLog("info", "proxy_stopped_not_needed", {
      reason,
      output,
      proxyPid: proxyStatus.pid,
      proxyUpstream: proxyStatus.upstream
    });
  } catch (error) {
    diagnosticLog("warn", "proxy_stop_not_needed_failed", {
      reason,
      error: diagnosticError(error),
      proxyPid: proxyStatus.pid,
      proxyUpstream: proxyStatus.upstream
    });
  }
}

async function syncCodexRuntimeForConfiguredMode(
  context: vscode.ExtensionContext,
  config?: StripToolsConfig
): Promise<void> {
  const paths = getPaths();
  const currentConfig = config ?? (await readStripToolsConfig(paths));
  const credentials = await readCredentials(paths);
  injectRelayCredentialEnv(currentConfig, credentials);
  const activeRelay = currentConfig.relays.find((relay) => relay.id === currentConfig.activeRelay);
  const useProxyRoute =
    currentConfig.mode === "relay" &&
    proxyFilteringEnabled(currentConfig) &&
    activeRelay
      ? await ensureManagedProxyRunningForCodex(context, currentConfig, activeRelay, credentials)
      : false;
  const codexConfig = useProxyRoute ? currentConfig : configWithProxyDisabled(currentConfig);
  if (!useProxyRoute) {
    await stopManagedProxyIfNotNeeded(context, codexConfig, "direct-route");
  }
  await writeCodexProviderConfig(paths, codexConfig, credentials);
  await restoreCliExecutable(context);
  diagnosticLog("info", "codex_runtime_synced", {
    mode: currentConfig.mode,
    activeRelay: currentConfig.activeRelay,
    proxyEnabled: proxyFilteringEnabled(currentConfig),
    proxyRouteEnabled: useProxyRoute,
    credentialConfigured: activeRelay ? Boolean(credentials.get(activeRelay.envKey)) : undefined,
    activeRelayEnvLoaded: activeRelay ? Boolean(process.env[activeRelay.envKey]) : undefined,
    legacyCliExecutableManaged: isManagedCliExecutable(currentGlobalCliExecutable(), context)
  });
}

async function syncCodexConfigCommand(context: vscode.ExtensionContext): Promise<void> {
  await preparePluginRuntime(context);
  await syncCodexRuntimeForConfiguredMode(context);
  await refreshStatusBar(context);
  await refreshDashboard();
  await showReloadMessage(tr("codexConfigSynced"));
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

function formatErrorMessage(error: unknown, maxLength = 180): string {
  if (!(error instanceof Error)) {
    return truncateText(String(error), maxLength);
  }

  const aggregateErrors = aggregateErrorItems(error);
  if (aggregateErrors.length) {
    const details = aggregateErrors.map((item) => formatSingleErrorMessage(item)).join("; ");
    return truncateText(`${error.name}: ${details}`, maxLength);
  }

  return truncateText(formatSingleErrorMessage(error), maxLength);
}

function aggregateErrorItems(error: Error): unknown[] {
  const maybeAggregate = error as Error & { errors?: unknown };
  return Array.isArray(maybeAggregate.errors) ? maybeAggregate.errors : [];
}

function formatSingleErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }

  const details = error as Error & {
    code?: unknown;
    address?: unknown;
    port?: unknown;
    syscall?: unknown;
  };
  const parts = [
    typeof details.code === "string" || typeof details.code === "number" ? String(details.code) : undefined,
    typeof details.syscall === "string" ? details.syscall : undefined,
    typeof details.address === "string" ? details.address : undefined,
    typeof details.port === "number" || typeof details.port === "string" ? String(details.port) : undefined,
    error.message || error.name || String(error)
  ].filter(Boolean);
  return [...new Set(parts)].join(" ");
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
          error: formatErrorMessage(error)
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
      error: formatErrorMessage(error)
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
        diagnosticLog(result.ok ? "info" : "warn", "relay_health_checked", {
          relayId: result.relayId,
          ok: result.ok,
          status: result.status,
          durationMs: result.durationMs,
          error: result.error
        });
      }
      await writeRelayHealthStatuses(paths.relayHealthFile, statuses);
      await refreshDashboard();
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
    diagnosticLog("info", "config_created", {
      configFile: paths.stripToolsConfigFile,
      mode: "account"
    });
    return;
  }

  const config = parseStripToolsConfig(existing, paths);
  const normalized = serializeStripToolsConfig(config);
  if (normalized !== existing) {
    await writeStripToolsConfig(paths, config);
    diagnosticLog("info", "config_normalized", {
      configFile: paths.stripToolsConfigFile,
      mode: config.mode,
      activeRelay: config.activeRelay,
      relayCount: config.relays.length,
      proxyEnabled: config.proxy.enabled
    });
  }
}

async function writeRuntimeEnv(paths: ExtensionPaths): Promise<void> {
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
    ["CODEX_STRIP_TOOLS_PROXY_STATE_FILE", paths.proxyStateFile],
    ["CODEX_ROUTE_MANAGER_DIAGNOSTICS_LOG_FILE", paths.diagnosticsLogFile]
  ]);
  const lines = [...values.entries()].map(([key, value]) => `export ${key}=${shellString(value)}`);
  await fs.writeFile(runtimeEnvPath(), ensureTrailingNewline(lines.join("\n")), "utf8");
  await fs.chmod(runtimeEnvPath(), 0o600);
  diagnosticLog("info", "runtime_env_written", {
    runtimeEnvPath: runtimeEnvPath(),
    diagnosticsLogFile: paths.diagnosticsLogFile
  });
}

async function preparePluginRuntime(context: vscode.ExtensionContext): Promise<void> {
  const paths = getPaths();
  diagnosticLog("info", "prepare_runtime_start", {
    storageRoot: getStorageRoot(),
    runtimeScriptDir: runtimeScriptDir(),
    configFile: paths.stripToolsConfigFile,
    credentialsFile: paths.stripToolsCredentialsFile,
    diagnosticsLogFile: paths.diagnosticsLogFile,
    platform: process.platform
  });
  await fs.mkdir(getStorageRoot(), { recursive: true });
  await ensureStripToolsConfig(paths);
  await copyRuntimeScripts(context);
  await writeRuntimeEnv(paths);
  const config = await readStripToolsConfig(paths);
  diagnosticLog("info", "prepare_runtime_done", {
    mode: config.mode,
    activeRelay: config.activeRelay,
    relayCount: config.relays.length,
    proxyEnabled: config.proxy.enabled,
    legacyCliExecutableManaged: isManagedCliExecutable(currentGlobalCliExecutable(), context)
  });
}

async function removeFileIfExists(filePath: string): Promise<void> {
  try {
    await fs.rm(filePath, { force: true });
  } catch {
    // Best effort cleanup for shutdown paths.
  }
}

async function releasePluginRuntime(context: vscode.ExtensionContext): Promise<void> {
  diagnosticLog("info", "release_runtime_start", {
    runtimeEnvPath: runtimeEnvPath(),
    legacyCliExecutableManaged: isManagedCliExecutable(currentGlobalCliExecutable(), context)
  });
  await removeFileIfExists(runtimeEnvPath());
  await restoreCliExecutable(context, { includeFileCleanup: true });
  diagnosticLog("info", "release_runtime_done", {
    legacyCliExecutableManaged: isManagedCliExecutable(currentGlobalCliExecutable(), context)
  });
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
    CODEX_STRIP_TOOLS_PROXY_STATE_FILE: paths.proxyStateFile,
    CODEX_ROUTE_MANAGER_DIAGNOSTICS_LOG_FILE: paths.diagnosticsLogFile
  };
}

async function runScript(context: vscode.ExtensionContext, name: string, args: string[] = []): Promise<string> {
  await preparePluginRuntime(context);
  const paths = getPaths();
  const script = runtimeScriptPath(name);
  const startedAt = Date.now();
  diagnosticLog("info", "script_start", {
    scriptName: name,
    script,
    argsCount: args.length
  });
  try {
    const { stdout, stderr } = await execFile(script, args, {
      env: envForScripts(paths),
      timeout: 10_000
    });
    const output = [stdout, stderr].filter(Boolean).join("\n").trim();
    diagnosticLog("info", "script_done", {
      scriptName: name,
      durationMs: Date.now() - startedAt,
      stdout,
      stderr
    });
    return output;
  } catch (error) {
    diagnosticLog("error", "script_failed", {
      scriptName: name,
      durationMs: Date.now() - startedAt,
      error: diagnosticError(error)
    });
    throw error;
  }
}

async function stopProxy(context: vscode.ExtensionContext): Promise<void> {
  await preparePluginRuntime(context);
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  diagnosticLog("info", "stop_proxy_requested", {
    mode: config.mode,
    activeRelay: config.activeRelay,
    proxyEnabled: config.proxy.enabled
  });
  config.proxy.enabled = false;
  await writeStripToolsConfig(paths, config);
  const output = await runScript(context, "codex-strip-tools-stop");
  await fs.rm(config.proxy.upstreamFile, { force: true });
  await fs.rm(config.proxy.stateFile, { force: true });
  await syncCodexRuntimeForConfiguredMode(context, config);
  await refreshStatusBar(context);
  await refreshDashboard();
  await showReloadMessage(output || tr("proxyDisabledMessage"));
}

async function startProxy(context: vscode.ExtensionContext, promptReload = true): Promise<void> {
  await preparePluginRuntime(context);
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  const activeRelay = config.relays.find((relay) => relay.id === config.activeRelay);
  diagnosticLog("info", "start_proxy_requested", {
    mode: config.mode,
    proxyHost: config.proxy.host,
    proxyPort: config.proxy.port,
    ...relayDiagnosticSummary(activeRelay)
  });
  if (config.mode !== "relay" || !activeRelay) {
    diagnosticLog("warn", "start_proxy_blocked_not_relay_mode", {
      mode: config.mode,
      activeRelay: config.activeRelay
    });
    vscode.window.showWarningMessage(tr("accountModeStartWarning"));
    return;
  }
  const credentials = await readCredentials(paths);
  if (!credentials.get(activeRelay.envKey)) {
    diagnosticLog("warn", "start_proxy_blocked_missing_credential", relayDiagnosticSummary(activeRelay));
    vscode.window.showWarningMessage(`${tr("credentialMissing")}: ${activeRelay.name}`);
    return;
  }
  config.proxy.enabled = true;
  if (!config.proxy.stripTools.length) {
    config.proxy.stripTools = [...defaultStripTools];
  }
  await writeStripToolsConfig(paths, config);
  await syncCodexRuntimeForConfiguredMode(context, config);
  const proxyStatus = await readProxyStatus(config.proxy);
  if (proxyStatus.ready && proxyStatus.upstream && proxyStatus.upstream !== activeRelay.baseUrl) {
    diagnosticLog("warn", "start_proxy_stopping_mismatched_upstream", {
      proxyUpstream: proxyStatus.upstream,
      activeRelayHost: relayHost(activeRelay),
      ...relayDiagnosticSummary(activeRelay)
    });
    try {
      await runScript(context, "codex-strip-tools-stop");
    } catch (error) {
      diagnosticLog("warn", "start_proxy_stop_mismatched_upstream_failed", { error: diagnosticError(error) });
      // The start script also recovers mismatched upstreams; this keeps the UI path eager.
    }
  }
  const output = await runScript(context, "codex-strip-tools-start");
  const nextProxyStatus = await readProxyStatus(config.proxy);
  diagnosticLog(nextProxyStatus.ready ? "info" : "warn", "start_proxy_done", {
    proxyReady: nextProxyStatus.ready,
    proxyPid: nextProxyStatus.pid,
    proxyUpstream: nextProxyStatus.upstream,
    proxyHost: config.proxy.host,
    proxyPort: config.proxy.port,
    ...relayDiagnosticSummary(activeRelay)
  });
  await refreshStatusBar(context);
  await refreshDashboard();
  if (promptReload) {
    await showReloadMessage(output || tr("proxyEnabledMessage"));
  }
}

async function saveProxyFilters(context: vscode.ExtensionContext, stripTools: string[] = []): Promise<void> {
  await preparePluginRuntime(context);
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  config.proxy.stripTools = normalizeStripTools(stripTools);
  if (!config.proxy.stripTools.length) {
    config.proxy.enabled = false;
  }
  await writeStripToolsConfig(paths, config);
  if (config.mode === "relay" && proxyFilteringEnabled(config)) {
    await startProxy(context, false);
    await showReloadMessage(tr("proxyFiltersSaved"));
    return;
  }
  await syncCodexRuntimeForConfiguredMode(context, config);
  await refreshStatusBar(context);
  await refreshDashboard();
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
  await refreshDashboard();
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

function expectedCodexProviderId(config: StripToolsConfig): string {
  const activeRelay = config.relays.find((relay) => relay.id === config.activeRelay);
  return config.mode === "relay" && activeRelay ? codexProviderIdForRelay(activeRelay) : openAiCodexProviderId;
}

function modeFromRuntimeProvider(providerId: string | undefined): Mode | undefined {
  if (!providerId) {
    return undefined;
  }
  return providerId === openAiCodexProviderId ? "account" : "relay";
}

function providerMatchesConfig(providerId: string | undefined, config: StripToolsConfig): boolean | undefined {
  return providerId ? providerId === expectedCodexProviderId(config) : undefined;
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
      const status = { running: false, processCount: 0 };
      logRuntimeStatusIfChanged(status);
      return status;
    }
    const providerId = providerFromAppServerArgs(current.args);
    const status = {
      running: true,
      processCount: processes.length,
      pid: current.pid,
      providerId,
      mode: modeFromRuntimeProvider(providerId),
      matchesConfig: providerMatchesConfig(providerId, config)
    };
    logRuntimeStatusIfChanged(status);
    return status;
  } catch (error) {
    diagnosticLog("warn", "runtime_status_failed", { error: diagnosticError(error) });
    const status = { running: false, processCount: 0 };
    logRuntimeStatusIfChanged(status);
    return status;
  }
}

function logRuntimeStatusIfChanged(status: RuntimeAppServerStatus): void {
  const signature = JSON.stringify(status);
  if (signature === lastRuntimeStatusSignature) {
    return;
  }
  lastRuntimeStatusSignature = signature;
  diagnosticLog(status.matchesConfig === false ? "warn" : "info", "runtime_status_changed", { ...status });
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
  const proxyEnabled = config.mode === "relay" && proxyFilteringEnabled(config);
  const upstreamText =
    config.mode === "relay" ? (proxyEnabled ? proxy.upstream : undefined) ?? activeRelay?.baseUrl ?? "-" : "-";

  const message = config.mode === "relay" ? [
    `${tr("configuredMode", language)}=${modeLabel(config.mode, language)}`,
    `${tr("runtimeStatus", language)}=${runtimeStatusLabel(runtime, language)}`,
    `${tr("provider", language)}=${activeRelay?.name ?? tr("accountProvider", language)}`,
    `${tr("credential", language)}=${credentialText}`,
    `${tr("proxy", language)}=${proxyLabel(proxyEnabled, proxy.ready, language)}`,
    `${tr("proxyActiveFilters", language)}=${proxyEnabled ? config.proxy.stripTools.map((tool) => stripToolLabel(tool, language)).join(", ") || "-" : tr("proxyFiltersInactive", language)}`,
    `${tr("upstream", language)}=${upstreamText}`
  ].join("\n") : [
    `${tr("configuredMode", language)}=${modeLabel(config.mode, language)}`,
    `${tr("runtimeStatus", language)}=${runtimeStatusLabel(runtime, language)}`
  ].join("\n");

  await refreshStatusBar(context);
  await refreshDashboard();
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
  diagnosticLog("info", "activate_relay_mode_requested", {
    requestedRelayId: relay?.id,
    currentMode: config.mode,
    currentActiveRelay: config.activeRelay,
    relayCount: config.relays.length
  });
  if (!selectedRelay) {
    diagnosticLog("warn", "activate_relay_mode_blocked_no_relay", {
      currentMode: config.mode,
      relayCount: config.relays.length
    });
    vscode.window.showWarningMessage(tr("noProvidersFound"));
    return;
  }
  config.mode = "relay";
  config.activeRelay = selectedRelay.id;
  await writeStripToolsConfig(paths, config);
  await preparePluginRuntime(context);
  await syncCodexRuntimeForConfiguredMode(context, config);
  if (proxyFilteringEnabled(config)) {
    await startProxy(context, false);
  }
  await refreshStatusBar(context);
  await refreshDashboard();
  diagnosticLog("info", "activate_relay_mode_done", {
    proxyEnabled: proxyFilteringEnabled(config),
    ...relayDiagnosticSummary(selectedRelay),
    legacyCliExecutableManaged: isManagedCliExecutable(currentGlobalCliExecutable(), context)
  });
  await showReloadMessage(`${tr("relayModeEnabled")}: ${selectedRelay.name}.`);
}

async function setAccountMode(context: vscode.ExtensionContext): Promise<void> {
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  diagnosticLog("info", "activate_account_mode_requested", {
    previousMode: config.mode,
    previousActiveRelay: config.activeRelay,
    proxyEnabled: config.proxy.enabled
  });
  config.mode = "account";
  await writeStripToolsConfig(paths, config);
  try {
    await runScript(context, "codex-strip-tools-stop");
  } catch (error) {
    diagnosticLog("warn", "activate_account_mode_stop_proxy_failed", { error: diagnosticError(error) });
    // Stopping an already-stopped proxy is fine for mode switching.
  }
  await syncCodexRuntimeForConfiguredMode(context, config);
  await refreshStatusBar(context);
  await refreshDashboard();
  diagnosticLog("info", "activate_account_mode_done", {
    legacyCliExecutableManaged: isManagedCliExecutable(currentGlobalCliExecutable(), context)
  });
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

  const relayEnvKey = defaultEnvKey(id);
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
  await syncCodexManagedProviderSections(paths, config, credentials);

  await refreshStatusBar(context);
  await refreshDashboard();
  diagnosticLog("info", "relay_saved", {
    existingRelay: Boolean(existing),
    credentialUpdated: Boolean(apiKey),
    ...relayDiagnosticSummary(nextRelay)
  });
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
    config.mode = "account";
  }
  await writeStripToolsConfig(paths, config);
  diagnosticLog("info", "relay_deleted", {
    ...relayDiagnosticSummary(relay),
    nextMode: config.mode,
    nextActiveRelay: config.activeRelay
  });

  const stillUsesEnvKey = config.relays.some((candidate) => candidate.envKey === relay.envKey);
  if (!stillUsesEnvKey) {
    const credentials = await readCredentials(paths);
    credentials.delete(relay.envKey);
    await writeCredentials(paths, credentials);
  }
  await syncCodexManagedProviderSections(paths, config, await readCredentials(paths));
  await refreshStatusBar(context);
  await refreshDashboard();
}

async function useRelay(context: vscode.ExtensionContext, relayId: string): Promise<void> {
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  const relay = config.relays.find((candidate) => candidate.id === relayId);
  diagnosticLog("info", "use_relay_requested", {
    relayId,
    currentMode: config.mode,
    currentActiveRelay: config.activeRelay
  });
  if (!relay) {
    diagnosticLog("warn", "use_relay_blocked_missing_relay", {
      relayId,
      currentActiveRelay: config.activeRelay,
      relayCount: config.relays.length
    });
    return;
  }
  config.mode = "relay";
  config.activeRelay = relay.id;
  await writeStripToolsConfig(paths, config);
  await preparePluginRuntime(context);
  await syncCodexRuntimeForConfiguredMode(context, config);
  if (proxyFilteringEnabled(config)) {
    await startProxy(context, false);
  }
  await refreshStatusBar(context);
  await refreshDashboard();
  diagnosticLog("info", "use_relay_done", {
    proxyEnabled: proxyFilteringEnabled(config),
    ...relayDiagnosticSummary(relay),
    legacyCliExecutableManaged: isManagedCliExecutable(currentGlobalCliExecutable(), context)
  });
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

async function openDiagnosticsLog(_context: vscode.ExtensionContext): Promise<void> {
  const paths = getPaths();
  if (!(await fileExists(paths.diagnosticsLogFile))) {
    vscode.window.showWarningMessage(tr("diagnosticsLogNotFound"));
    return;
  }
  const document = await vscode.workspace.openTextDocument(paths.diagnosticsLogFile);
  await vscode.window.showTextDocument(document);
}

async function cleanupCliExecutable(context: vscode.ExtensionContext): Promise<void> {
  const wasManaged = isManagedCliExecutable(currentGlobalCliExecutable(), context);
  const restored = await restoreCliExecutable(context, { includeFileCleanup: true });
  diagnosticLog(restored ? "info" : "warn", "cleanup_cli_executable_command_done", {
    wasManaged,
    restored,
    legacyCliExecutableManaged: isManagedCliExecutable(currentGlobalCliExecutable(), context)
  });
  if (!restored) {
    vscode.window.showWarningMessage(tr("cliExecutableCleanupFailed"));
    return;
  }
  vscode.window.showInformationMessage(wasManaged ? tr("cliExecutableCleaned") : tr("cliExecutableAlreadyClean"));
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

async function buildDashboardState() {
  const paths = getPaths();
  const config = await readStripToolsConfig(paths);
  const credentials = await readCredentials(paths);
  const relayHealth = await readRelayHealthStatuses(paths.relayHealthFile);
  const activeRelay = config.relays.find((relay) => relay.id === config.activeRelay);
  const displayedRelay = config.mode === "relay" ? activeRelay : undefined;
  const proxy = await readProxyStatus(config.proxy);
  const proxyEnabled = config.mode === "relay" && proxyFilteringEnabled(config);
  const codexConfigText = await readTextIfExists(paths.codexConfigFile);
  const codexProviderId = codexConfigText ? rootTomlStringValue(codexConfigText, "model_provider") : undefined;
  const recentRequests = await readRecentProxyRequests(config.proxy.logFile);
  return {
    mode: config.mode,
    codexConfigMatches: providerMatchesConfig(codexProviderId, config),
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

async function dashboardHtml(webview: vscode.Webview): Promise<string> {
  const state = await buildDashboardState();
  const nonce = pickNonce();
  const language = getLanguage();
  const valueOrDash = (value: string | number | undefined) => value === undefined || value === "" ? "-" : String(value);
  const proxyStateText = proxyLabel(state.proxyEnabled, state.proxyReady, language);
  const proxyClass = !state.proxyEnabled ? "neutral" : state.proxyReady ? "good" : "warn";
  const isRelayMode = state.mode === "relay";
  const currentConfigModeText = modeLabel(state.mode, language);
  const currentConfigProviderText = isRelayMode
    ? state.provider ?? tr("noRelayConfigured", language)
    : tr("accountProvider", language);
  const currentConfigText = isRelayMode
    ? `${currentConfigModeText} · ${currentConfigProviderText}`
    : currentConfigProviderText;
  const currentConfigDot = isRelayMode ? "info" : "neutral";
  const codexConfigStatusText = state.codexConfigMatches === false
    ? tr("codexConfigNeedsSync", language)
    : state.codexConfigMatches === true
      ? tr("codexConfigSyncedShort", language)
      : tr("runtimeUnknown", language);
  const codexConfigStatusClass =
    state.codexConfigMatches === false ? "warn" : state.codexConfigMatches === true ? "good" : "neutral";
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
    .mode-strip {
      display: flex;
      justify-content: flex-start;
      align-items: center;
      gap: 18px;
      min-height: 48px;
      padding: 10px 0 14px;
      border-bottom: 1px solid var(--vscode-panel-border);
    }
    .current-mode {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 260px;
      max-width: 100%;
    }
    .current-mode-value {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-height: 30px;
      max-width: min(360px, 100%);
      padding: 3px 11px;
      border: 1px solid var(--vscode-focusBorder);
      border-radius: 5px;
      color: var(--vscode-foreground);
      background: var(--vscode-editor-selectionBackground);
      font-weight: 650;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .config-sync-status {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 24px;
      padding: 1px 8px;
      border-radius: 999px;
      border: 1px solid var(--vscode-panel-border);
      color: var(--vscode-descriptionForeground);
      background: var(--vscode-editor-background);
      font-size: 12px;
      white-space: nowrap;
    }
    .mode-control {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .mode-label {
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
      font-weight: 650;
      white-space: nowrap;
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
      grid-template-columns: repeat(2, minmax(104px, 1fr));
      gap: 2px;
      padding: 3px;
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
      .mode-strip,
      .health-panel,
      .relay-editor,
      .request-row,
      .proxy-details summary {
        display: block;
      }
      .mode-strip {
        align-items: flex-start;
      }
      .current-mode {
        min-width: 0;
        margin-bottom: 10px;
      }
      .current-mode-value {
        max-width: 100%;
      }
      .config-sync-status {
        margin-top: 8px;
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
        <button data-command="openDiagnosticsLog" class="secondary icon-button" title="${htmlEscape(tr("openDiagnosticsLog", language))}" aria-label="${htmlEscape(tr("openDiagnosticsLog", language))}">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7.75 3A2.75 2.75 0 0 0 5 5.75v12.5A2.75 2.75 0 0 0 7.75 21h8.5A2.75 2.75 0 0 0 19 18.25V8.83c0-.73-.29-1.43-.8-1.94L15.11 3.8A2.75 2.75 0 0 0 13.17 3H7.75ZM7 5.75c0-.41.34-.75.75-.75H13v2.75A2.25 2.25 0 0 0 15.25 10H17v8.25c0 .41-.34.75-.75.75h-8.5a.75.75 0 0 1-.75-.75V5.75Zm8 2V5.41L16.59 7H15.25a.25.25 0 0 1-.25-.25ZM9 12a1 1 0 0 1 1-1h4a1 1 0 1 1 0 2h-4a1 1 0 0 1-1-1Zm0 3.5a1 1 0 0 1 1-1h4a1 1 0 1 1 0 2h-4a1 1 0 0 1-1-1Z"></path>
          </svg>
        </button>
        <button data-command="reloadWindow" class="secondary icon-button" title="${htmlEscape(tr("reloadWindow", language))}" aria-label="${htmlEscape(tr("reloadWindow", language))}">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 5.75A2.75 2.75 0 0 1 7.75 3h8.5A2.75 2.75 0 0 1 19 5.75v3.5a1 1 0 1 1-2 0V8H7v8.25c0 .41.34.75.75.75h2.5a1 1 0 1 1 0 2h-2.5A2.75 2.75 0 0 1 5 16.25v-10.5ZM7.75 5a.75.75 0 0 0-.75.75V6h10v-.25a.75.75 0 0 0-.75-.75h-8.5Zm12.42 8.12a1 1 0 0 1 .78 1.18 5.5 5.5 0 0 1-9.26 2.73v1.22a1 1 0 1 1-2 0v-4a1 1 0 0 1 1-1h4a1 1 0 1 1 0 2h-1.76a3.5 3.5 0 0 0 6.05-1.5 1 1 0 0 1 1.19-.78Z"></path>
          </svg>
        </button>
      </nav>
    </header>

    <section class="mode-strip" aria-label="${htmlEscape(tr("modeSwitch", language))}">
      <div class="current-mode">
        <span class="mode-label">${htmlEscape(tr("currentConfig", language))}</span>
        <span class="current-mode-value"><span class="dot ${currentConfigDot}"></span>${htmlEscape(currentConfigText)}</span>
        <span class="config-sync-status"><span class="dot ${codexConfigStatusClass}"></span>${htmlEscape(codexConfigStatusText)}</span>
      </div>
      <div class="mode-control">
        <div class="segmented" role="group" aria-label="${htmlEscape(tr("modeSwitch", language))}">
          <button id="account-mode-tab" class="segment${accountActiveClass}" data-view-mode="account">${htmlEscape(tr("accountMode", language))}</button>
          <button id="relay-mode-tab" class="segment${relayActiveClass}" data-view-mode="relay">${htmlEscape(tr("relayMode", language))}</button>
        </div>
        <div class="mode-actions">
          <button id="account-mode-enable" class="secondary" data-command="enableAccountMode">${htmlEscape(tr("useAccountMode", language))}</button>
          <button id="relay-mode-enable" class="secondary" data-command="enableRelayMode">${htmlEscape(tr("useRelayMode", language))}</button>
        </div>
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
        accountModeEnable.hidden = mode !== "account" || configuredMode === "account";
      }
      if (relayModeEnable) {
        relayModeEnable.hidden = mode !== "relay" || configuredMode === "relay";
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

async function refreshDashboard(): Promise<void> {
  if (!dashboardPanel) {
    return;
  }
  dashboardPanel.title = tr("panelTitle");
  dashboardPanel.webview.html = await dashboardHtml(dashboardPanel.webview);
}

async function openDashboard(context: vscode.ExtensionContext): Promise<void> {
  if (dashboardPanel) {
    dashboardPanel.reveal(vscode.ViewColumn.One);
    await refreshDashboard();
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
      case "openDiagnosticsLog":
        await openDiagnosticsLog(context);
        break;
      case "refresh":
        await refreshDashboard();
        break;
      case "reloadWindow":
        await vscode.commands.executeCommand("workbench.action.reloadWindow");
        break;
      case "openRepository":
        await vscode.env.openExternal(vscode.Uri.parse(repositoryUrl));
        break;
    }
  });

  await refreshDashboard();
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
  const proxyEnabled = config.mode === "relay" && proxyFilteringEnabled(config);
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
