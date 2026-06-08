# Codex Route Manager

[简体中文](../README.md)

Codex Route Manager is a VS Code extension for switching Codex between an OpenAI account and relay providers, with relay health checks and an optional `image_generation` filter proxy.

## Features

- Shows the active Codex route in the status bar and dashboard.
- Switches between an OpenAI account route and relay providers.
- Adds, edits, deletes, tests, and activates relay providers from the dashboard.
- Stores relay config and API keys in VS Code extension storage, not in `~/.codex/config.toml`.
- Uses bundled wrapper/proxy scripts from the extension directory instead of installing scripts into the user's Codex home.
- Optionally enables a local tool-filter proxy for relay providers that do not support `image_generation`.
- Keeps proxy disabled by default and remembers the user's previous proxy state.
- Supports one-off and scheduled relay health checks via `GET /models`.
- Records structured proxy request summaries without logging API keys or full prompt text.

## Storage

The extension writes mutable state under VS Code global storage:

```text
<VS Code user data>/globalStorage/qianxunslimg.codex-vscode-route-manager/
```

The extension does not import from or write to Codex's own `~/.codex` provider configuration.

Local development copies of relay config, including API keys or exported legacy relay settings, can be kept under `.local/relay-config/`. That directory is ignored by Git and by the VSIX package.

## Usage

Open the command palette and run:

```text
Codex Route Manager: Open Dashboard
Codex Route Manager: Switch Mode
Codex Route Manager: Show Status
Codex Route Manager: Enable Proxy
Codex Route Manager: Disable Proxy
Codex Route Manager: Open Proxy Log
Codex Route Manager: Test All Relays
```

After switching the OpenAI account/relay route, reload VS Code so the Codex app-server restarts with the new route.

## Development

```sh
npm install
npm run check
npm run package
```

Install the generated VSIX with:

```sh
code --install-extension ./codex-vscode-route-manager-0.1.0.vsix --force
```
