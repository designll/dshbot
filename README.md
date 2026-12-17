# dshbot

从 QQ 或 Telegram 私聊给 GitHub 仓库派任务，在手机上看进度、追问和收结果。

**dshbot** 是基于 [DeepSeek Superagent 原型](https://github.com/deepseek-ai/dsh-superagent-prototype) 的社区项目，作为 DeepSeek Harness（DSH）插件包运行。每个工单有自己的 worker 会话和工作目录。项目沿用上游包名 `dsh-superagent`，以便 DSH 加载插件。

**English** · Send a coding task from QQ or Telegram, follow its progress and get the result in the same chat. This community extension adds two private chat channels and a review desk to the upstream prototype. [Deployment](docs/006-deployment.md) · [QQ](docs/011-qq.md) · [Telegram](docs/009-telegram.md) · [Review Desk](docs/010-review-desk.md)

## 第一次试用

配置完成后，在 QQ 私聊里发送一条可以核对答案的请求。

> 请阅读这个仓库的 package.json，告诉我如何运行测试，并列出你依据的脚本。只读，不修改文件。

发送 `/status` 查看进行中的工单。收到结果后，可以接着问“如果只运行 QQ 相关测试呢？” 同一个 QQ 用户的消息共用一条会话线索，后续消息可能继续上一张工单。

## 消息如何变成任务

```mermaid
flowchart LR
  A[QQ / Telegram] --> B[身份与权限检查]
  B --> C[Router]
  C --> D[新建或续接工单]
  D --> E[Worker]
  E -->|进度报告| F[Review Desk]
  F -->|通过审核| G[消息发件箱]
  E -->|最终结果| G
  G --> A
```

上游提供 Router、工单、执行器和管理面板。dshbot 增加了手机私聊入口和报告审核。进度消息需要通过对应版本的审核，QQ 每张工单最多推送两次进度。最终答复沿用上游投递机制。人工反馈可以沉淀为审核规则，启用前需要人工确认。

## 安装与配置

建议在 Linux 上使用独立系统账号和测试仓库。Router 和 worker 以运行账号的完整权限执行命令，独立工作目录只隔离文件改动。当前版本需要有目标仓库写权限的 GitHub 执行账号和已配置模型的 DSH。

准备 Node.js 24、pnpm 11.7、Git 2.32+、GitHub CLI 2.48+、Python 3.8+ 和 tmux。克隆仓库后，在根目录运行以下命令。

```sh
npm install -g @deepseek-ai/dsh@0.2.1-rc.3
pnpm install --frozen-lockfile
pnpm build
```

1. 按 [部署指南](docs/006-deployment.md#install) 从创建专用 Web profile 开始，安装本地插件包。已有 `superagent` profile 时跳过创建步骤，重新创建会覆盖原配置。
2. 根据 [配置模板](examples/profile.cordis.patch.yml) 设置状态目录。用专用 GitHub CLI 登录，在面板填写仓库、CLI 路径和 worker 准备命令。面板默认仅监听本机。
3. 选择一个聊天渠道。QQ 插件默认加载，按 [QQ 指南](docs/011-qq.md) 设置环境变量，用 `/whoami` 获取 OpenID，在私聊和任务发起名单中分别授权。Telegram 默认关闭，在 profile 中启用 `dsh-superagent-telegram` 后按 [Telegram 指南](docs/009-telegram.md) 配置。
4. 在 QQ 中发送 `/help` 查看用法，再发送上面的只读任务。若没有结果，在管理面板检查来源状态、路由决定、工单和发件箱。

## 当前限制与开发

这是单仓库实验版。手机入口支持私聊文本，群聊、附件和语音暂未接入。QQ 的回复窗口和主动消息额度可能影响长任务投递。Telegram 使用长轮询，运行环境需要可以访问 Telegram Bot API。

开发时执行 `pnpm typecheck` 和 `pnpm vitest run tests/qq.spec.ts tests/telegram.spec.ts tests/docs.spec.ts`。完整检查使用 `pnpm check`。提交问题时请提供脱敏后的复现步骤、预期行为和实际结果，避免附上密钥、原始聊天记录或完整环境文件。

[架构与源码索引](docs/007-architecture.md) · [授权规则](docs/002-authorization.md) · [执行机制](docs/003-execution.md) · [部署助手指南](SETUP.md)

## 许可

采用 [MIT 许可证](LICENSE)，保留 DeepSeek Harness Team 的原始版权声明。社区维护，与 DeepSeek、腾讯官方产品无隶属关系。
