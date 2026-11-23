# 参考项目、源码审阅与实现取舍

核对日期：2026-11-23。本程序在阅读下列项目的实际源码、提示词、结构定义后独立实现；没有把它们作为运行依赖，也没有复制其业务代码或整段提示词。

这份说明区分“借鉴的方法”与“上游实现已经做到什么”。项目自述不等同于人格判断准确率的独立验证。

## 1. 参考快照

| 项目 | 已核对的提交 | 许可证观察 |
|---|---|---|
| [Chat2Profile](https://github.com/shuweiran/chat2profile) | `f6cac87a170f83ae8129f666df88f29c149ba444` | README 写 MIT；该快照没有单独的 LICENSE 文件 |
| [Chat Dynamics Analyzer](https://github.com/Farhan-ux/chat-dynamics-analyzer) | `b67d2640653e12eb2bc902b4ed7cd195a827ca9b` | 完整 MIT LICENSE，Copyright (c) 2026 Farhan Ch |
| [Person Behavior Analysis](https://github.com/wangguofeng728/person-behavior-analysis-skill) | `c5508dd930c216a689dba84d0847c93f8928ec59` | 完整 MIT LICENSE，Copyright (c) 2026 person-behavior-analysis contributors |
| [SoulCraft](https://github.com/Losii-L/SoulCraft) | `ffab2f19d2ab99c5598c4439ba698ad4c8240e7e` | README 写 MIT；该快照没有单独的 LICENSE 文件 |
| [DyadicChatPsych](https://github.com/MarshCurrant/DyadicChatPsych) | `1dcac2e23be7357b21643de5974a4aa8b9c1fdae` | README 写 MIT；该快照没有单独的 LICENSE 文件 |
| [WechatVibe](https://github.com/tswawa/WechatVibe) | `010cede96ada9ab396236811ddcb6c64b751849b` | 完整 Apache-2.0 LICENSE |

## 2. 每个项目具体学到了什么

### Chat2Profile：直接影响选礼的数据模型

实际审阅：[schemas.py](https://github.com/shuweiran/chat2profile/blob/f6cac87a170f83ae8129f666df88f29c149ba444/src/schemas.py)、[extractor_llm.py](https://github.com/shuweiran/chat2profile/blob/f6cac87a170f83ae8129f666df88f29c149ba444/src/extractor_llm.py)、[pipeline.py](https://github.com/shuweiran/chat2profile/blob/f6cac87a170f83ae8129f666df88f29c149ba444/src/pipeline.py)、[gift_ranker.py](https://github.com/shuweiran/chat2profile/blob/f6cac87a170f83ae8129f666df88f29c149ba444/src/gift_ranker.py)、[importer.py](https://github.com/shuweiran/chat2profile/blob/f6cac87a170f83ae8129f666df88f29c149ba444/src/importer.py)。

它将消息、证据、偏好、愿望、已有物品、行为模式和推荐分开建模；偏好有极性、有效状态、正反证据；管线包含规则抽取、会话切分、LLM 抽取、合并、冲突处理和排序。

本程序对应实现：`importer.py` 的统一消息结构、`analysis.py` 的 `Observation`、`preferences` 与 `counter_evidence`，以及独立的商品过滤和礼物方向模块。

源码审阅后主动修正的地方：

- 上游 LLM 引文被赋成 `llm_1` 等合成消息编号和当前时间，没有真正回查消息。本程序只接受实际存在的消息 ID，并检查引文是对应原文的连续片段；时间来自源记录。
- 上游礼物排序函数接收预算参数，但没有据此筛选；其价格范围是品类估计。本程序把商品预算作为硬约束，方向规划与真实商品报价分开展示。
- 上游只格式化会话前 8,000 字并忽略部分短会话。本程序不会逐条静默截断；长消息分段，模型调用限额及遗漏字数在结果中明确披露。
- 上游所谓 `calibrated_probability` 使用人工加减分。本程序不把人工启发式包装成校准概率，不生成心理分数。

### Chat Dynamics Analyzer：分阶段分析与固定结构

实际审阅：[chunking.ts](https://github.com/Farhan-ux/chat-dynamics-analyzer/blob/b67d2640653e12eb2bc902b4ed7cd195a827ca9b/src/lib/chunking.ts)、[prompts.ts](https://github.com/Farhan-ux/chat-dynamics-analyzer/blob/b67d2640653e12eb2bc902b4ed7cd195a827ca9b/src/lib/prompts.ts)、[report-types.ts](https://github.com/Farhan-ux/chat-dynamics-analyzer/blob/b67d2640653e12eb2bc902b4ed7cd195a827ca9b/src/lib/report-types.ts)。

其流程是按周分块、必要时按月汇总、生成有类型定义的最终 JSON 报告。两个人的画像与共同互动单独存储。

本程序的适配：`model.py` 先分块抽取原子线索，程序验证并合并后，再让 LLM 仅阅读已验证的证据库归纳画像；`persona.py` 和 `report.py` 固定报告章节。模型归纳失败、证据不足、超出限额都有显式状态。

本程序不照搬其 13 部分心理分析、爱情预测或精确关系分数。上游单条消息截断和“字符数除以四”的 token 估算也未照搬；本程序的限额明确以字符计量，不宣称是精确 token 预算。

### Person Behavior Analysis：先证据，后模式，再说明不确定性

实际审阅：[SKILL.md](https://github.com/wangguofeng728/person-behavior-analysis-skill/blob/c5508dd930c216a689dba84d0847c93f8928ec59/skill/person-behavior-analysis/SKILL.md)、[evidence-framework.md](https://github.com/wangguofeng728/person-behavior-analysis-skill/blob/c5508dd930c216a689dba84d0847c93f8928ec59/skill/person-behavior-analysis/references/evidence-framework.md)。

借鉴其事实、推断、假设、未知的区分，以及时间、情境、重复证据、反证和替代解释的要求。稳定模式不能来自单条消息，记录多也不自动意味着判断可靠。

本程序对应实现：

- `direct`、`observed`、`inferred`、`user_confirmed` 分开标记。
- `behavior_patterns` 与 `personality_hypotheses` 的模型归纳至少引用两条不同的本人的消息；这仍不构成人格测量验证。
- 缺少信息时为空数组和明确的 `unknowns`，不补齐看似完整的性格描述。
- `questions` 根据冲突、愿望、已有物品和庆祝方式动态生成，用户可以修改画像。

### SoulCraft：把性格描述落到具体情境

实际审阅：[distill-standard/SKILL.md](https://github.com/Losii-L/SoulCraft/blob/ffab2f19d2ab99c5598c4439ba698ad4c8240e7e/skills/distill-standard/SKILL.md)。

借鉴其 if–then 情境化行为、证据库与矛盾记录的组织方式。例如记录“讨论庆祝时表达希望安静进行”，而不是把它升级成笼统的“内向人格”。

本程序不做人设复刻、冒充或关系预测；不采纳其还原率数字、回复速度与依恋类型映射、创伤推断等内容。

### DyadicChatPsych：按发言人拆分，再做双方对照

实际审阅：[personality_analyzer.py](https://github.com/MarshCurrant/DyadicChatPsych/blob/1dcac2e23be7357b21643de5974a4aa8b9c1fdae/src/personality_analyzer.py)。

借鉴“每个人的画像以自己说过的话为主”的拆分方式。原项目对消息抽样后分别评估两人，本程序分别保留 `self` 与 `partner` 的来源。

没有照搬其 Big Five 分数。该文件提示词要求 0–10，但错误回退和说明使用 50／0–100；本程序不让调用失败变成虚假的中性人格结果。

### WechatVibe：程序校验原话证据

实际审阅：[api-portrait-evidence.ts](https://github.com/tswawa/WechatVibe/blob/010cede96ada9ab396236811ddcb6c64b751849b/electron/api-portrait-evidence.ts)、[portrait_contracts.py](https://github.com/tswawa/WechatVibe/blob/010cede96ada9ab396236811ddcb6c64b751849b/bridge/portrait_contracts.py)。

它的证据账本分开存观察和来源，并逐项核对消息 ID、目标发言人、原文连续片段。压缩时保留没有被摘要覆盖的事实，防止罕见边界和反例消失。

本程序对应实现：`model._checked()` 检查真实消息与引文；`persona.validate_synthesis()` 只允许引用该角色已经核对的证据；归纳结果中的证据对象由程序恢复，模型不能重写引文。输入聊天被明确当作数据，模型没有执行工具、下单或支付权限。

## 3. 当前管线与固定模板

1. CSV／JSON／TXT／HTML 解析，统一消息编号、发言人、时间和原始位置。
2. 用户预览、删改消息，确认身份与允许用于分析的范围。
3. 本地规则提取明确线索；启用 LLM 时进行有限额的分块语义提取。
4. 核验 ID、逐字引文和来源；按偏好极性、时间与反证合并。
5. 可选第二次 LLM 调用：只从核验后的证据库归纳行为模式、人格假设与送礼表达偏好。
6. 固定输出：数据范围、我的画像、对方画像、双方互动与庆祝偏好、冲突与未知、送礼动机与推荐。
7. 用户修正画像，补充场合、预算、送达日、心意和已知偏好。
8. 根据被确认的收礼人偏好筛选商品或提供搜索方向；保留理由、证据和注意事项。

## 4. 可核验与仍有边界的部分

程序可以验证某句话是否来自某条消息、是否属于该发言人、预算是否超限、商品 URL 是否来自允许的目录格式。这些校验不能证明所有语义判断正确，所以 LLM 输出继续标记为推测，未经确认不直接作为已确认的选品偏好。

规则分析覆盖本次导入的文本。LLM 覆盖受 `max_messages`、`max_batches` 和每批字符上限约束。JSON 报告列出尝试消息数、端点响应消息数、完整处理消息数、处理字符数、遗漏字符数、失败批次以及第二阶段状态。没有请求模型时界面和报告均标明“规则演示”。

画像报告本身含有来源引文。服务端不保存原始聊天不等于导出的报告不含私人内容；用户应在导出前完成预览和编辑。商品模块只使用确认后的偏好和限制，不读取原始会话。

## 5. 验证用例

`tests/test_persona.py` 覆盖：固定模板、未知信息、冲突双方证据、用户修正后追问更新、跨发言人误引用、单条消息不能生成稳定人格、虚构标签和分数拒绝、长消息尾部愿望不丢失、成本限额遗漏统计、模型失败不能伪装为成功、第二阶段只收到核验过的证据、Markdown 导出转义。

上游项目仍可能继续更新。以上描述对应本页固定的提交，不保证它们之后的实现保持一致。
