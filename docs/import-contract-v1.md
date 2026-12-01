# 结构化聊天导入契约 v1

此模块是拾礼现有解析器的独立扩展，没有复制 ChatLab / WeFlow 的实现代码。浏览器通过 `importChatInWorker` 在独立模块 Worker 中解析文件；单个任务完成、失败或取消后会终止 Worker。无 Worker 的环境使用同一纯本地适配器，并返回明确的兼容模式提示。

## 支持范围

| 文件 | 处理方式与边界 |
| --- | --- |
| WeTrace JSON / `success:true,data:[]` | 保留发送者账号、原始导出位置、超长消息 ID、引用关系；按类型读取正文、引用回复正文、已有语音转写 |
| Memobase Chat JSON / 消息数组 | `user`/`assistant` 仅用于区分 A/B；验证角色、稳定发送者和方向的一致性 |
| ChatLab 0.0.1 / 0.0.2 JSON | 仅 `meta.type=private`；文本类型 `0`、回复类型 `25`；成员账号、`ownerId`、原生消息与回复 ID 独立处理 |
| WeFlow HTTP JSON | 识别 `localType`、`senderUsername`、`isSend`；也支持 WeFlow 的 ChatLab 格式 |
| CSV / TXT / HTML | 复用已有解析器，并将记录转换为同一结构；HTML 不执行脚本，仅支持已定义的聊天元素及微迹静态导出结构 |
| WeTrace ZIP | `chats/*.json` 或精确匹配的根目录 `data.js`，在两类候选中必须唯一；重复项或两类共存一律拒绝。仅接受 `window.CHAT_DATA = JSON数组;`（允许 ASCII 空白），不执行 JS，不解压附件。 |

不把 ChatLab 的图片类型 `1` 当作 WeTrace 的文本类型 `1`。遇到群聊、第三名成员、互相冲突的方向、无法识别的发送者、`hasMore:true` 的分页文件或未知 ChatLab 版本时停止导入，不给出不完整的双人报告。

TXT 混合有时间与无时间的发言时，如果无时间行的冒号前与已知发送者匹配，或只有一人能被辨认，则要求先补全时间（未知时间可使用 `[] 姓名: 正文`）。不能把另一人的愿望悄悄并入上一人的原话；正常的多行属性描述（如 `颜色: 蓝色`）仍保留在同一条消息中。

通用 TXT/CSV/HTML 只能报告已经识别到的消息记录数量，无法证明任意第三方导出页面没有隐藏的未识别记录。已知微迹导出另行校验其声明数量；需要更严格的完整性保证时优先选 JSON。

## 容量和编码

- 聊天文件最大 32 MiB，最多 60,000 条原始消息，单条正文最大 256,000 UTF-16 代码单元。超限明确拒绝，不截断。
- JSON 按 256 KiB 块读取；单个 JSON token 最大 2 Mi 字符、嵌套最多 64 层，避免忽略字段携带无限大的头像或附件字符串。
- 普通 ZIP 最大 512 MiB；仅唯一根目录 `data.js` 的归档可至 1 GiB。只对本地 File 作有界 slice：尾部最多 65,557 字节，中央目录最多 4 MiB / 10,000 项，选中条目压缩数据最多 33 MiB，解压后（含包装）最多 32 MiB。校验局部头、描述符、声明长度及完整条目 CRC，再解析 JSON；不支持 ZIP64、分卷或加密聊天条目。
- 优先严格 UTF-8（含 BOM），遇到非法 UTF-8 字节后重新按 GB18030 解码，并在导入信息中提示。UTF-16 要求先另存为 UTF-8。
- JSON 流式读取；TXT/CSV/HTML 在 Worker 内使用有上限的完整字符串解析。容量测试是解析性能验证，不是模型语义质量验证。

## 公共结果

`importChat(file,{signal,onProgress})` 与 `importChatInWorker` 返回相同的数据：

```js
{
  names: ['A 的称呼', 'B 的称呼'],
  counts: [0, 0],           // 保留的各方记录数，可能包括 eligible:false
  total: 0,                // 原文件消息记录总数
  eligibleCount: 0,        // 可进入语义分析的文字数
  omitted: 0,              // 完全排除的记录数
  omittedByReason: {system:0,empty:0,non_text:0,unknown_sender:0,ambiguous_sender:0},
  rows: [{id:1, side:0, text:'原文', date:'', eligible:true}],
  standard: Blob,          // 可下载的 Memobase Chat JSON
  source: 'chatlab',
  encoding: 'utf-8',
  fingerprint: 'sha256-tree-v1:...',
  warnings: [],
  importInfo: {schema_version:'shili-chat/1', /* 文件、数量和运行方式信息 */}
}
```

计数满足 `total = rows.length + omitted`、`sum(omittedByReason) = omitted`。`importInfo.ineligible` 是保留但不可分析的非正文记录，与 `omitted` 分开计算。证据 `id` 指向原始消息位置；CSV/TXT 对应来源行号，HTML 对应消息元素序号。原生消息 ID 以字符串另存为 `serverId`，引用指向 `replyToServerId`，不使用 JavaScript 浮点数承载 64 位 ID。

下载的标准 JSON 始终带 `source_row`；保留的非文字记录带 `type:non_text`，重新导入不会被提升为可分析文字。`rebuildStandardChat(parsed)` 可在用户修改称呼或交换 A/B 后重建 Blob，不改变证据位置。双方名称不应被当成不可变账号。

## 文件校验与恢复

指纹算法为固定 256 KiB 分块的 SHA-256，再对 `{bytes,chunk_bytes,sha256:[...chunkHashes]}` 的 JSON UTF-8 字节执行 SHA-256，前缀 `sha256-tree-v1:`。分块过程不会一次复制整个文件，文件改名不影响指纹。ZIP 指纹只覆盖所选聊天 JSON 字节，`fingerprint_scope=selected_chat_bytes` 明示范围，不为无关图片扫描整个压缩包。此值用于恢复匹配，不用于证明文件作者或来源真实性。
对于 `data.js`，`chat_bytes` 及指纹覆盖从 `[` 到 `]` 的原始数组字节，不含赋值包装；`file_bytes` 是整个归档的大小。

取消 Worker 任务会立即终止解析线程；直接调用模式在读取边界和标准化前后检查 AbortSignal。文件内容、密钥、原始聊天和指纹均不自动写入本地持久存储，也不在导入步骤发送到服务器。

## 上游格式依据

- [ChatLab 官方格式规范](https://docs.chatlab.fun/standard/chatlab-format)：验证于 2026-11-30，规范版本 0.0.2。消息类型、成员、私聊与 JSON 结构。
- [ChatLab 官方导入协议](https://docs.chatlab.fun/standard/chatlab-import)：原生消息 ID、回复 ID、SYSTEM 保留发送者。
- [WeFlow 官方 HTTP API](https://github.com/hicccc77/WeFlow/blob/main/docs/HTTP-API.md)：验证于 2026-11-30，原始 JSON 字段和 ChatLab 导出格式。

JSONL 和自动连接微信数据库暂不包含在本版本的支持范围内。单聊只出现一方发言时保留可辨认身份；是否能形成双方结论由报告的证据覆盖决定。
