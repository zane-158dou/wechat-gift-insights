# 身份与引用：独立 QA

仅使用合成记录、生产导入函数和本地桌面 CLI。High 的依据是会把第三方正文、方向或引用目标作为已确定的双人画像证据，而不仅是显示错误。未证实 Critical。

| High | 红：修复前实际结果 | 绿：现有源码 |
|---|---|---|
| WDA 单聊账号矛盾 | 已声明 owner，但 foreign 的 `isSent:true` 被写进 ready 兼容文件 | `exporter.py:audit_sender` 对 WDA/WeTrace 私聊核对已知本人及联系人账号。WDA 两行仍在归档，拒发兼容文件。 |
| WeTrace 网页数字方向 | 两个账号均 `isSelf:1`（包括联系人），原包仍导入 | `normalizeWetrace` 统一 0/1 与布尔值，冲突拒绝。 |
| Python 原生 WeTrace 消息清单 | 三个 sender 账号、后两人同昵称同方向，`parse_chat` 接受为两人 | `evidence_integrity.resolve_rows` 在无 senderWxid 等强 ID 时使用原生 sender；拒绝第三方。 |
| 同 ID 的图文误连引用 | 保留图片的兼容 JSON 再读，模型 extract 收到错误 `reply_to:1`；RAW 图片被排除后标准 JSON 中也残留貌似唯一的目标 | 过滤前检查 WeTrace 源 ID；保留引用预览，不发布歧义链接。画像阶段统计所有保留记录而非只统计正文。实际 Blob 再读和 extract 请求验证。 |

`identity-red.log`：5 个反例初次均红；`identity-green.log`：Node 54、Python 27 通过（含原有数量/角色/引用/跨端契约）。现有 stage5 真 CLI 校验 JSON、JSONL、CSV 的条数及文件摘要，浏览器读取实际单聊文件；未声称所有第三方格式或未知源的完整性。Python 新回归对应有 `messages/messageCount/exportedAt` 的原生 WeTrace 清单。

`identity-binary.log`：实跑 `stage7-delivery/46796583405/windows-x64/ShiliWeChatExporter-beta-windows-x64.exe`（SHA-256 在日志首行），同一 WDA 输入仍为 ready；源码为 skipped。只对这个包实际复验，不外推 macOS 或其它历史版本。未重打包、未上传、未连接数据库/LocalAPI。

复验（项目根）：`node --test tests/identity-qa.test.mjs tests/hosted-wetrace-voip-direction.test.mjs tests/hosted-stage3-desktop-contract.test.mjs tests/hosted-stage5-export-contract.test.mjs hosted/stage3-profile-gate.test.mjs tests/hosted-wetrace-native.test.mjs`；`python -B -m unittest discover -s tests -p test_identity_qa.py`（其余 Python 文件列在 green 日志；桌面测试设置 PYTHONPATH 为 desktop-exporter）。Windows 历史对照：将 `IDENTITY_TEST_BINARY` 设为上述 exe 的绝对路径，再运行 `node --test --test-name-pattern='WDA archive' tests/identity-qa.test.mjs`，预期红。
