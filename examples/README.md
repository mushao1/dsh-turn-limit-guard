# 本地配置示例

这里是可选的 profile 覆盖片段。先安装本插件，再通过 DSH 的插件配置界面保存同等字段，或将对应条目合并到自己的 profile patch。不要把这里的示例当成完整 profile。

将 `your-provider-id` 替换为 DSH 中的 provider ID。若仅保护某个模型，将 `models: []` 改为具体模型 ID 数组。profile 层的 `config` 会整体替换 bundle 默认值，因此示例列出了全部配置字段。

该文件不包含密钥、会话 ID、诊断输出或真实 API 地址。
