# Codex Route Manager

[English](docs/README.en.md)

Codex Route Manager 是一个 VS Code 扩展，用来在 OpenAI 账号和中转站之间切换 Codex 路由，并提供中转站健康检查和可选的 `image_generation` 过滤代理。

## 功能

- 在状态栏和 dashboard 中显示当前 Codex 路由。
- 在 OpenAI 账号和中转站路由之间切换。
- 在 dashboard 中新增、编辑、删除、测试和启用中转站。
- 中转站配置和 API Key 保存在 VS Code 扩展自己的存储目录，不写入 `~/.codex/config.toml`。
- 使用扩展目录内置的 wrapper/proxy 脚本，不往 Codex home 里安装脚本。
- 可选启用本地工具过滤代理，兼容不支持 `image_generation` 的中转站。
- 代理默认关闭，并记住用户上一次的代理开关状态。
- 支持手动和定时通过 `GET /models` 检查中转站健康状态。
- 记录结构化代理请求摘要，不记录 API Key 或完整 prompt 文本。

## 存储

扩展的可变状态写在 VS Code global storage 下：

```text
<VS Code user data>/globalStorage/qianxunslimg.codex-vscode-route-manager/
```

扩展不会导入或写入 Codex 自己的 `~/.codex` provider 配置。

本地开发时，如果需要保存中转站配置副本或迁移导出的老配置，可以放在 `.local/relay-config/`。这个目录已经被 Git 和 VSIX 打包忽略。

## 使用

打开命令面板后可以运行：

```text
Codex Route Manager: Open Dashboard
Codex Route Manager: Switch Mode
Codex Route Manager: Show Status
Codex Route Manager: Enable Proxy
Codex Route Manager: Disable Proxy
Codex Route Manager: Open Proxy Log
Codex Route Manager: Test All Relays
```

切换 OpenAI 账号或中转站路由后，需要重载 VS Code，让 Codex app-server 使用新的路由启动。

## 开发

```sh
npm install
npm run check
npm run package
```

安装生成的 VSIX：

```sh
code --install-extension ./codex-vscode-route-manager-0.1.0.vsix --force
```
