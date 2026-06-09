# Codex Route Manager

[简体中文](../README.md)

Codex Route Manager is a VS Code extension for Linux users who want to switch Codex between the OpenAI account mode and custom relay providers. It also provides relay health checks and an optional `image_generation` filter proxy.

## Supported Environment

- Linux
- VS Code 1.90+
- OpenAI Codex VS Code extension installed
- `python3` and `bash` available locally

## Features

- Shows the configured Codex mode in the dashboard and status bar.
- Switches between the OpenAI account and relay providers.
- Adds, edits, deletes, tests, and activates relay providers.
- Stores relay API keys in VS Code extension storage.
- Syncs the active mode into `~/.codex/config.toml`.
- Optionally starts a local filter proxy for relay providers that do not support `image_generation`.
- Cleans up legacy `chatgpt.cliExecutable` wrapper settings from older versions.

## Install

From this repository:

```sh
npm install
npm run package
code --install-extension ./codex-vscode-route-manager-0.1.1.vsix --force
```

Reload VS Code after installing.

## Usage

Open the command palette and run:

```text
Codex Route Manager: Open Dashboard
```

From the dashboard you can:

- Select `OpenAI Account` or `Relay Mode`
- Add a relay name, Base URL, and API key
- Click `Use` to activate a relay
- Click `Test` or `Test All` to check relay connectivity
- Enable the advanced proxy only when a relay needs `image_generation` filtering

After switching mode or relay, reload VS Code so the Codex app-server reads the updated `~/.codex/config.toml`.

## Config Files

Extension-owned config and credentials are stored under VS Code global storage:

```text
<VS Code user data>/globalStorage/qianxunslimg.codex-vscode-route-manager/
```

The Codex runtime config is written to:

```text
~/.codex/config.toml
```

The extension only manages:

- Top-level `model_provider`
- `[model_providers.codex-route-manager-<relay id>]`

It does not auto-import, rename, or delete bare providers you maintain yourself.

## How It Works

The extension is a UI and configuration layer. Normal relay mode points Codex directly at the relay Base URL. The local Python proxy starts only when tool filtering is enabled, and then the active provider points at the local proxy.

To avoid VS Code environment inheritance issues, the active relay API key is written into the extension-managed provider section as `experimental_bearer_token`. Inactive relays do not keep plaintext bearer tokens in Codex config.

If an older version wrote a `chatgpt.cliExecutable` wrapper setting, run:

```text
Codex Route Manager: Repair Codex CLI Setting
```

Or from this repository:

```sh
npm run cleanup:cli-executable
```

## Development

```sh
npm run check
npm run test:cleanup
npm run package
```
