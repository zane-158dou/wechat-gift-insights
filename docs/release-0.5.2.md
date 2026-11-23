# v0.5.2 DeepSeek 云模型连接诊断与稳定性修复

此前使用自定义 DeepSeek `deepseek-flash` 时出现“模型服务连接中断或当前片段响应超时”，0 个片段完成。服务端对所有模型使用 75 秒硬超时，并将上游连接故障与真实超时混为一个错误。

## 本次变更
- 将 DeepSeek 的默认 API ID 更新为官方 `deepseek-flash`。
- 对 DeepSeek Chat Completions 的聊天证据提取与画像归纳显式传递 `thinking:{"type":"disabled"}`，避免默认高强度推理拖慢短 JSON 提取；其他提供商不改变参数。
- 在分析版本弹窗新增“测试连接（不发送聊天）”，以固定虚构提示词发起一次小 JSON 请求，测试模型、网络和密钥是否可以共同工作。真实聊天正文不会参与测试，服务端只发固定提示。测试仍可能产生少量模型费用。
- 区分连接失败 `MODEL_PROVIDER_CONNECT` 与达到请求时限 `MODEL_TASK_TIMEOUT`；不返回上游原始错误或 API Key。
- 保留已经成功的分段结果与有界调用，未增加长时间、不受控的自动重试。

## 已知限制
- 连接测试成功不意味着 3000+ 聊天的所有片段都能在服务端 75 秒时限内完成，也不代表语义结果准确。
- 本次没有使用用户 API Key；仅以模拟服务响应验证参数、状态码和请求分离。
- 提交 GitHub 后，必须重新构建并部署到原 Sites 网站。GitHub 提交本身不代表线上版本已改变。

技术参考：https://api-docs.deepseek.com/guides/thinking_mode/
