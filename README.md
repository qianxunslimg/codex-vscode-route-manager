# Codex Route Manager

[English](docs/README.en.md)

Codex Route Manager 是一个面向 Linux 下 VS Code 的 Codex 路由管理扩展。它帮你在 OpenAI 账号模式和自定义中转站之间切换，并提供中转站连通性测试和可选的 `image_generation` 过滤代理。

## 支持环境

- Linux
- VS Code 1.90+
- 已安装 OpenAI Codex VS Code 扩展
- 本机可运行 `python3` 和 `bash`

## 主要功能

- 在 dashboard 和状态栏显示当前配置的 Codex 模式。
- 在 OpenAI 账号和中转站之间切换。
- 添加、编辑、删除、测试和启用中转站。
- 保存中转站 API Key 到 VS Code 扩展自己的存储目录。
- 将当前模式同步到 `~/.codex/config.toml`。
- 可选启动本地过滤代理，用于兼容不支持 `image_generation` 的中转站。
- 清理旧版本留下的 `chatgpt.cliExecutable` wrapper 配置。

## 安装

在仓库目录运行：

```sh
npm install
npm run package
code --install-extension ./codex-vscode-route-manager-0.1.1.vsix --force
```

安装后重载 VS Code。

## 使用

打开命令面板，运行：

```text
Codex Route Manager: Open Dashboard
```

在 dashboard 里可以：

- 选择 `OpenAI 账号` 或 `中转站`
- 添加中转站名称、Base URL 和 API Key
- 点击 `使用` 启用某个中转站
- 点击 `测试` 或 `测试全部` 检查中转站连通性
- 在需要时启用高级代理过滤 `image_generation`

切换模式或中转站后，需要重载 VS Code，让 Codex app-server 读取新的 `~/.codex/config.toml`。

## 配置位置

扩展自己的配置和密钥保存在 VS Code global storage：

```text
<VS Code user data>/globalStorage/qianxunslimg.codex-vscode-route-manager/
```

Codex 的生效配置写入：

```text
~/.codex/config.toml
```

扩展只管理这些内容：

- 顶层 `model_provider`
- `[model_providers.codex-route-manager-<中转站 id>]`

扩展不会自动导入、重命名或删除你原本自己维护的裸 provider。

## 实现简介

扩展本身只做 UI、配置写入和脚本生命周期管理。普通中转站模式会直接把 Codex provider 指到中转站 Base URL；只有启用工具过滤时，才会启动本地 Python 代理，并把当前 provider 临时指向本地代理地址。

为了避免 VS Code 进程没有继承环境变量，当前启用中转站的 API Key 会写入插件管理的 provider section 中的 `experimental_bearer_token`。其它未启用中转站不会保留明文 bearer token。

旧版如果写过 `chatgpt.cliExecutable` wrapper，可以运行：

```text
Codex Route Manager: Repair Codex CLI Setting
```

或在仓库目录运行：

```sh
npm run cleanup:cli-executable
```

## 开发

```sh
npm run check
npm run test:cleanup
npm run package
```
