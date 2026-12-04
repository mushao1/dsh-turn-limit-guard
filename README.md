# DSH 长会话轮数保护

[English](README.en.md) · [MIT License](LICENSE)

面向 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 的本地 Host 插件。在每次模型请求前检查当前可见历史的回复数，提前压缩上下文，适配会返回 `session_turn_limit_exceeded` 的 API。

例如，某个接口在 100 次模型回复后拒绝续聊，本插件可在 85 次时先生成上下文摘要，让同一个本地会话继续使用。它不改变接口服务端的限制。摘要会使用已配置的模型并消耗 API 额度，完整聊天记录仍由 DSH 保存在本地。

## 功能

- 在每个模型步骤开始前检查轮数，覆盖一次用户输入触发多步工具调用的情况。
- 只处理明确配置的 provider；可进一步按模型 ID 限定。默认 `providers: []`，安装后先配置再启用保护。
- 对准确的 `session_turn_limit_exceeded` 错误最多尝试一次压缩恢复。只有历史确实减少且低于阈值后才重试。
- 摘要输入转成一条带角色标记的用户转写记录，不再原样带上 100 条原生 assistant 消息。
- 复用 DSH 的压缩事务、工具调用配对检查、历史替换及持久化，保留原有按 token 长度触发的压缩策略。
- 不需要填写额外密钥，也不增加第三方服务；不会在安装时自动发起模型请求。

## 兼容性

已验证 **DSH Desktop 0.2.2-rc.5**。插件复用了该版本的 `BasicCompactionEngine`，包元数据和运行时检查因此限定这一版本。其他 DSH 版本需要先复核接口兼容性。

插件运行在 DSH 自带的 Host 环境中。开发测试使用 Node.js **24.9.0 或更高版本**，没有需要单独安装的 npm 依赖。发布仓库中的 CI 测试不调用真实模型；找不到 DSH 时，本机集成测试会明确跳过。

## 安装与配置

1. 下载仓库 ZIP 并解压，或运行：

   ```sh
   git clone https://github.com/mushao1/dsh-turn-limit-guard.git
   ```

2. 在 DSH 的 **插件（Plugins）→ 添加插件（Add plugin）** 中选择仓库本地目录。
3. 配置目标 provider。可以在安装前编辑仓库的 [cordis.patch.yml](cordis.patch.yml)，也可以安装后在 DSH 配置界面修改该插件配置。例如：

   ```yaml
   - insert:
       - id: local-turn-limit-guard
         name: '@local/dsh-turn-limit-guard'
         isolate:
           compaction: true
         config:
           providers: [your-provider-id]
           models: []
           threshold: 85
           summaryMaxTokens: 8192
           statusFile: ''
   ```

`your-provider-id` 必须替换成 DSH 中配置的 provider **标识**，不是显示名称。`models: []` 表示匹配这些 provider 下的全部模型；也可以填入具体模型 ID。

本地目录安装通常采用链接方式，请保留仓库目录。使用 DSH 原有插件管理流程应用配置；修改已经加载的 JavaScript 后可能需要重启。不要在 DSH 的 profile 目录手动运行包安装命令。

若已安装同名的本地定制包，可继续保留现用版本；若要切换到本仓库版本，请先备份自定义配置，再通过 DSH 移除旧包并安装本版本，避免两份同名包冲突。

## 配置项

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `providers` | `[]` | 要保护的 provider ID；为空时不执行自动压缩和错误恢复。 |
| `models` | `[]` | 限定模型 ID；为空时匹配上述 provider 的全部模型。 |
| `threshold` | `85` | 触发压缩的可见 assistant 消息数，允许整数 `5–90`。建议给接口上限留出余量。 |
| `summaryMaxTokens` | `8192` | 摘要请求输出上限，允许整数 `2048–32768`。摘要被截断时会报错，不提交残缺摘要。 |
| `statusFile` | `''` | 可选本地诊断文件路径；默认不写文件。启用后只保留最近一次事件，包含本地会话 ID、轮数或错误摘要，请勿提交到公开仓库。 |

## 工作方式

```text
模型步骤开始
  → 匹配 provider / model
  → 当前可见 assistant 数达到阈值？
      → 是：转写旧上下文 → 调用 DSH 摘要与持久化 → 检查历史确实减少
  → 继续正常模型请求

准确的轮数超限错误
  → 本步骤是否已经尝试过压缩？
      → 是：终止该错误的恢复重试
      → 否：压缩一次，确认历史减少后重试一次
```

核心逻辑位于 [guard.js](guard.js)，DSH 生命周期接入与摘要覆盖位于 [index.js](index.js)。[runtime.js](runtime.js) 从当前 DSH 安装解析依赖，不安装第二份 Cordis，也不包含个人电脑路径。

若打开的旧会话已经超过阈值，下次发送消息时会先尝试压缩。插件不会遍历历史会话，也没有指定私人会话的启动恢复功能。

## 边界

- “轮数”按 **当前模型可见历史中的 assistant 消息**计数，不等于用户发送消息的次数，也不等于会话日志里累计的全部模型请求。
- 当前方案适用于通过压缩输入历史可解除的限制。若提供商按服务端会话标识永久累计次数，压缩不一定有效；插件不会承诺解除这种限制。
- 摘要是有损整理，不能保证保留全部细节。原始会话日志仍在，模型后续主要依赖摘要和保留的近期上下文。
- 转写摘要可能降低原多轮前缀的缓存复用率。超大上下文仍受模型容量限制；本插件不实现分段摘要。
- 普通参数错误、鉴权错误和其他 `INVALID_REQUEST` 不会被当作轮数超限恢复。
- 停用插件后，已经提交的压缩摘要仍保留在会话中；停用只停止后续轮数保护。

## 开发与测试

```sh
npm test
npm run check
```

使用 DSH Desktop 的 Electron 运行集成测试时，先设置 `ELECTRON_RUN_AS_NODE=1`，再用该可执行文件运行 Node 测试。若自动定位失败，可将 `DSH_INSTALL_DIR` 指向安装中 `@deepseek-ai/dsh/package.json` 所在目录。普通 Node 不能读取 `app.asar` 内文件，因此需要 Electron 运行时。

测试覆盖阈值、路由隔离、精确错误匹配、取消、并发去重、重试上限、失败不重试、摘要转写及运行时定位。可选 DSH 集成测试只使用模拟流，检查原生摘要包装与截断处理，不会消耗 API 额度。

欢迎提交 Issue 或 Pull Request。报告问题时请提供 DSH 版本、脱敏配置和错误代码，移除密钥、完整聊天记录、本机目录和会话标识。

## 许可证

[MIT](LICENSE)。本项目是独立社区插件，通过公开的扩展点调用 DSH 已安装模块；不是 DSH 官方插件。
