# Wetrace 原始导出（JSON / ZIP）

Wetrace 导出包包含 `chats/<会话>.json`、HTML、媒体、通讯录以及汇总文件。优先用原始 JSON 解析消息；它保留每条消息的 `senderName`、`typeName`、时间及引用回复结构。

## 如何导入

- 单个聊天：直接上传 `chats/*.json`（最大 32 MiB）。
- 完整 Wetrace 文件夹：压成普通 ZIP（最大 512 MiB），在网页上传 ZIP。浏览器后台读取 ZIP 目录并定位单个 `chats/*.json`，**只展开聊天 JSON，不展开媒体和通讯录，也不会上传 ZIP**。若包内有多个会话 JSON，需单独选择要分析的 JSON。
- 安全边界：ZIP 仅支持未加密 ZIP、常见的 Stored/Deflate。先检查目录与本地文件头的名称、压缩方式、长度和数据描述符是否一致；聊天 JSON 的压缩输入独立限制在 33 MiB，解压输出限制在 32 MiB。Deflate 直接流式读取选中的本地文件区段，只分配一个有界输出缓冲；超过声明大小立即停止。解压后检查实际大小与 CRC32。不会执行 ZIP/HTML 中的脚本，不会自动分析媒体。ZIP64/分卷包请手动解压后选 JSON。

## Wetrace 结构兼容

- 某些导出的 **所有** `isSelf` 都是 `false`。此字段不可靠，必须按 `senderName` 识别两侧昵称，随后让用户确认“我”是谁。禁止将每条消息默认归为对方。
- `typeName: "text"`：使用 `content`。
- `typeName: "type_244813135921"`：引用回复，仅使用当前发送者的 `extra.replyText`；`quotedContent` 不重复计入说话人的画像。
- `typeName: "voice"`：只在有 `extra.transcription` 时使用转写。
- 图片、视频、表情和其他无法明确确认是本人文字的消息跳过。未知发送者及系统消息跳过，并报告被跳过的数量。
- 导入摘要同时显示原始记录数与可用候选文本数。排除统计按“未知发送者 → 系统 → 媒体 → 空文本或占位内容”的优先级互斥归类，避免同一条记录重复计数；四项合计等于排除总数。可用文本中的敏感信息仍在生成报告前按既有规则脱敏。
- 解析校验 `messageCount` 与 `messages` 的长度是否一致，避免只读到前半段。完整聊天先参与规则初筛，LLM 按现有分批策略只阅读部分片段；报告必须展示实际模型覆盖范围。

## 隐私

全部输入只在浏览器的本地 Worker 中解析。仅在用户选择在线模型并确认授权时，所选脱敏片段才可能发送至模型服务提供商。请勿把真实聊天 JSON 或 ZIP 添加到公开 GitHub 仓库。

源代码入口：`hosted/core.mjs`（Wetrace JSON）、`hosted/zip-reader.mjs`（ZIP 选择与完整性校验）、`hosted/analysis-worker.js`（导入），及 `tests/hosted-wetrace-native.test.mjs`（合成数据测试）。
