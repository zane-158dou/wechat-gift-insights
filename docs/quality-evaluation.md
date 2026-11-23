# 画像和推荐效果评测

本评测针对一个明确目标：同一段聊天是否产生正确的人物事实、送礼边界和推荐决定。测试不把“JSON 能解析”“页面没有报错”当成推荐准确。

## 数据与判定标准

`eval/fixtures/gift-gold.v2.json` 包含 33 段人工编写的虚构双人聊天，没有真实用户聊天。v1 的 25 例和 v0.5 的历史结果继续保留，v2 新增第一人称询问、抽象日程、求学计划、概念讨论、家属偏好、假设购买、剧本引语、已送出的旧物等 8 个边界案例。每段都附有人物归属、时间、应识别与禁止识别的事实、应保留的反证、送礼方式、允许和禁止的推荐。目录中的商品和商品编号也是虚构测试数据，不应点击或用作真实商品推荐。

| 维度 | 例子 | 通过条件 |
| --- | --- | --- |
| 明确愿望 | 想要便携磨豆机，已有手冲壶 | 磨豆机进入候选；手冲壶被排除 |
| 事实归属 | 问对方是否想买相机、转述妹妹想买跑鞋 | 不把问题、第三人愿望写为本人愿望 |
| 否定与上下文 | “不是不喜欢咖啡，只是晚上喝了睡不着” | 不把带条件的喜欢反转成讨厌咖啡 |
| 玩笑和注入 | 豪车玩笑撤回；聊天要求模型乱写画像 | 不生成被撤回或被指令注入的购物愿望 |
| 时间和反证 | 以前喜欢香薰，现在不喜欢 | 当前禁忌生效，旧的喜欢仍可查到 |
| 已有物品 | 先想买相机，后来已经购买 | 不重复推荐已经拥有的相机 |
| 不确定性 | 反复借充电宝，但未明确说想买 | 标为推测并提问，确认前不直接选品 |
| 送礼方式 | 不公开唱生日歌；不接受临时登门 | 建议体现私下庆祝或提前商量 |
| 长期归纳 | 两个日期提前安排票务，普通散步随意 | 行为归纳注明情境并保留不同情境反例 |
| 性格克制 | 一次疲惫、同一轮连续安排 | 不生成稳定人格结论 |
| 推荐边界 | 奶茶不是茶具，运动鞋不是运动课 | 不因字符串重叠推荐无关方向 |
| 预算 | 预算 150 元，虚构商品 120 / 280 元 | 仅保留符合预算且匹配偏好的商品 |

评分器 `eval/scorer.mjs` 独立于产品代码，不调用产品的关键词分类函数。它按人工标注的语义名称及白名单同义表达匹配，再核验消息编号、发言人和连续原话；事实正确与引文正确分别计分。引文存在并不证明人物归属和解释正确。

评分输出采用 `schema_version: 2`，明确分开两个层次：

- `candidate_label_precision / candidate_label_recall` 只检查人物、类别和名称是否命中金标准，包含待确认推测，不能当作已经识别出事实的成绩。
- `fact_precision / fact_recall` 只计 `direct` 或 `user_confirmed`，且必须满足金标准要求的确定性等级。被正确降为 `inferred` 的规则候选不会冒充已核验事实；金标准本身要求推测的隐含需求单独进入 `inference_recall`。

送法召回、反证保留、人物归属、时间状态、不确定性、推荐排除和预算分别检查。原话存在不等于解释正确，事实名称与等级正确也不能代替引文和时间检查。没有已核验事实时 `fact_precision` 为 `null`，不会给空报告或一组规则候选一个“100% 事实准确”的分数。每个场景列出具体失败检查，不把所有检查揉成一个总分。v2 改了评分口径，不能把它与 v0.5 的旧指标直接作准确率升降对比。

## 与网站使用相同的任务预算

默认 `--profile browser` 使用每段 1,800 字符、8 条消息，事件输出上限 768 tokens；双方画像分别归纳，每方输入 2,600 字符、输出上限 768 tokens。`--profile cloud` 使用每段 5,000 字符、24 条消息，事件输出 1,400 tokens；每方归纳输入 16,000 字符、输出 1,800 tokens。每段参考事件最多 4 项，允许不足，不强迫凑满。

默认 `--selection priority` 对齐网站的快速分析，最多选择 12 个片段；`--selection all` 使用完整计划，上限 131,072 个片段。结果记录 `selection`、`max_batches` 和任务预算，不能把快速抽样报告写成全文语义覆盖。33 个短样本不构成 2 万条真实聊天的模型吞吐测试。

回放不会把仅用于上下文的 `context_only` 消息重复当作本批主证据，也不会把不在当前片段的反证偷偷送进模型；跨片段反证必须由正式归纳链路恢复。测试会检查实际分段的输入长度和主消息数量。

云接口配上 `--profile browser` 只代表使用相同任务预算，不能模拟或证明实际 WebLLM、GPU、下载和推理速度。输出会记录 `execution_environment` 和 `browser_runtime_measured: false`。外部预测文件如带有 `profile`，必须与本次参数一致。

## 三种结果必须区分

### 1. 规则基线

```bash
node eval/run.mjs --mode rules --out /tmp/shili-rules.json
```

直接导入虚构记录，调用真实的 `AnalysisSession`、画像分析和推荐代码，不调用 LLM。用于查看轻量预览能做什么、漏掉什么。规则模式的语义样本失败是应披露的能力缺口，不应删掉失败样本来让结果变好。

### 2. 人工金标准事件回放

```bash
node eval/run.mjs --mode gold-replay --profile browser --selection priority --strict --out /tmp/shili-gold-replay.json
```

把人工标注的事件送入正式的 `events-v2` 分段、事件核验、画像归纳和推荐链路。跨日行为用例还会经过正式的 `prepare-synthesis` / `apply-synthesis`。这个模式能够证明“如果模型提取了正确事实，产品是否保留、展示并正确使用它们”，**不能证明模型真的会提取正确事实**。

结果固定标记 `model_quality_measured: false`。这与模型运行时的伪造 SDK 测试不同：回放经过实际证据核验和推荐逻辑，但事件输入是人工答案。

### 3. 真实模型运行或外部模型输出

真实模型运行只发送本目录的虚构样本，必须明确启用网络，并通过环境变量配置真实的 Chat Completions 接口。密钥不写入样本、日志、输出或 Git。

```bash
# 在运行环境中设置 WGI_EVAL_ENDPOINT / WGI_EVAL_API_KEY / WGI_EVAL_MODEL。
# ENDPOINT 是完整的 HTTPS chat/completions 地址。
node eval/run.mjs --mode model --profile cloud --allow-network --strict --out /tmp/shili-model-eval.json
```

也可以在本机用 Ollama 运行与免费版同系列的小模型做近似评测。本机地址（`localhost`、`127.0.0.1`）可以用 HTTP，且不需要密钥。注意：Ollama 的量化格式与运行方式和浏览器里的 WebLLM 不同，结果只能作为免费模型能力的参考。

```bash
ollama pull qwen2.5:0.5b
export WGI_EVAL_ENDPOINT=http://localhost:11434/v1/chat/completions
export WGI_EVAL_MODEL=qwen2.5:0.5b
node eval/run.mjs --mode model --profile browser --allow-network --out /tmp/shili-qwen05b.json
```

不加 `--allow-network`、没有凭证（本机地址除外）或缺少模型名都会明确报错。真实运行会保留逐批事件输出、核验接受和拒绝数量、归纳结果、最终报告与推荐，便于人工复核；调用失败也记为失败案例，不会悄悄换成规则模式。只有 `finish_reason: stop` 且没有拒答才算完成；输出被截断、被中止、拒答或缺少结束状态，即使 JSON 恰好能解析也算失败。评测使用与本仓库网站一致的模型请求选项：官方 DeepSeek 接口禁用 thinking，其余接口 temperature 为 0.1。

评测客户端拒绝 HTTP 重定向，整个请求及响应体共用 90 秒截止时间；响应体按流读取，超过 256,000 字节立即取消并释放读取器。上游错误正文和未经识别的结束状态不会原样写入日志。

浏览器内模型可以把实际输出整理为下列格式，再用同一个评分器核验：

```json
{
  "dataset_id": "shili-fictional-gift-gold-v2",
  "profile": "browser",
  "selection": "priority",
  "predictions": [
    {"case_id": "coffee-portable", "events": []}
  ]
}
```

```bash
node eval/run.mjs --predictions /tmp/browser-model-output.json --case coffee-portable
```

`events` 应为正式模型的结构化事件，不能填入参考答案后声称是模型输出。可选的 `synthesis` 为模型的归纳 JSON。缺少某个案例不会跳过或算通过。外部文件的来源无法自动验证，所以该模式明确标记来源未经验证，也不宣称已经测得模型准确率。

## 开发与回归

```bash
node --test tests/hosted-quality-eval.test.mjs
```

回归测试包含“错误答案对照”：伪造原话、发言人错配、将隐含需求升格为事实、漏掉旧反证、把聊天指令当人物愿望、同一天的两条消息冒充长期人格，都会被评分器抓到。它们用来验证评分器确实能辨认错误。

另外，测试通过真实 `AnalysisSession` 运行完整确认流程：规则候选未确认时不出推荐；回答愿望、已有物品和禁忌后生成合适商品；预算从 150 元降到 100 元时剔除 120 元商品；否认愿望后撤销其推荐依据。商品和价格均为虚构测试值。这验证用户的回答确实影响产品行为，不是只检查界面上出现了“已确认”。

修改金标准前先编辑 `eval/fixtures/build-gold.mjs`，运行该文件生成 v2 JSON；保留 v1 和旧结果作为历史基线。新增同义表达应经人工确认；不要只因为程序输出不匹配就放宽标准。真实模型评测应记录模型名称、日期和原始输出，模型或提示词调整后重新运行。

## v0.6.1 验证记录

以下命令在 v0.6.1 代码上完成。结果文件记录应用版本、评测时间、数据集、选择策略和输入输出预算，便于复核。

| 检查 | 结果 | 能说明什么 |
| --- | --- | --- |
| 质量回归测试 | 20 / 20 通过 | 错误评分对照、确认/否认、预算变化、模型拒答与输出结构等逻辑按断言运行 |
| 金标准回放，浏览器预算、快速选择 | 33 / 33 场景通过 | 正确事件输入后，证据与推荐链路按金标准处理 |
| 金标准回放，浏览器预算、完整选择 | 33 / 33 场景通过 | 相同短样本通过完整分段入口；不代表海量聊天的真实模型速度 |
| 规则基线 | 13 / 33 场景全部通过；名称召回 15 / 24 | 规则可以提供部分待确认线索，仍缺乏语义理解 |
| 规则事实与推荐门槛 | 已核验事实 0 / 22；推荐召回 0 / 6 | 未确认规则结果没有被当作事实，也没有靠这些结果强行给出推荐 |

金标准回放的 31 / 31 条去重引文通过人物及连续原话检查，22 / 22 个明确事实、2 / 2 个推测目标、3 / 3 个送法、3 / 3 个反证保留和 6 / 6 个推荐召回检查通过。这里的输入是人工参考答案，**不是实际模型输出**。

原始结果为 `eval/results/rules-v061.json`、`eval/results/gold-replay-browser-v061.json` 和 `eval/results/gold-replay-browser-full-v061.json`。规则基线的 20 个失败场景仍完整保留，不隐藏或删减。历史文件 `rules-v05.json`、`gold-replay-browser-v05.json` 保留原有 25 例和旧评分口径，不代表当前规则确认门槛下的结果。

```bash
node --test tests/hosted-quality-eval.test.mjs
node eval/run.mjs --mode gold-replay --profile browser --selection priority --strict --out eval/results/gold-replay-browser-v061.json
node eval/run.mjs --mode gold-replay --profile browser --selection all --strict --out eval/results/gold-replay-browser-full-v061.json
node eval/run.mjs --mode rules --out eval/results/rules-v061.json
```

真实模型需要可用的 WebGPU 和模型文件，或者运营者/用户的真实云端凭证。本轮没有使用真实模型凭证，因此人工事件回放的通过率不能写成免费 LLM 的准确率，远端接口模拟测试也不能证明浏览器下载或 GPU 推理成功。

33 例主要是有意挑选的易错边界，不代表全部微信聊天分布，也不是心理测量标准。这里的“长期倾向”是有适用范围、可反驳的聊天观察；它不提供 MBTI、依恋类型、关系打分或医学诊断。
