# 结构化画像评估：实际主流程与契约测试分开

`eval/structured-run.mjs` 调用当前界面使用的 `generateStructuredProfiles`，通过 `createApp` 的 `/api/models/report-profile` 与 `/api/models/report-profile-audit` 端点完成提取、来源检查、语义复核和分组归纳。它不调用旧版 `eval/run.mjs` 的 events 流程。

## 默认：不消耗模型额度的契约测试

```sh
node eval/structured-run.mjs --mode contract --strict
```

使用 8 个人工编写的虚构双人聊天案例，覆盖双方归属、否定、转述中的第一人称、条件、已有物品、偏好变化、玩笑和单次性格归因。上游回复及语义复核答案均由人工金标提供，真实调用应用代码和服务端校验器。4 个故意写错但有逐字原文的候选必须经过语义复核排除。

本次契约测试：8/8 案例通过、16/16 必需标签匹配，经过 8 次提取、8 次复核、9 次归纳。`model_quality_measured` 明确为 `false`，不代表 DeepSeek 或其他模型达到 100% 准确率。结果保存在 `eval/results/structured-contract-v1.json`。

## 实际模型评估

先由 `/api/models/check` 用虚构短消息验证连接，通过后才开始案例分析。不要把密钥放进命令行参数、报告或源码。终端可以使用隐藏输入：

```sh
node eval/structured-run.mjs --mode model --provider deepseek --model deepseek-flash --key-stdin --limit 3 --output eval/results/structured-model.json
```

看到 `Ready for API key on hidden stdin.` 后输入密钥并回车。非交互自动化可使用已经由执行环境配置的 `SHILI_MODEL_API_KEY`，或者供应商变量 `DEEPSEEK_API_KEY`、`DASHSCOPE_API_KEY`、`OPENAI_API_KEY`。脚本不读取 `.env` 文件，也不输出密钥。支持的供应商与实际端点使用应用服务端同一份白名单，不接受任意接口 URL。

`--limit` 为 1 至 8，默认 8。整个运行最多允许 40 次供应商请求，包含连接检测、复核和失败重试；到达上限后停止。模型请求有费用，用量及费用以供应商账单为准。

如果密钥或模型权限被拒绝，输出类似：

```json
{
  "model_quality_measured": false,
  "evaluation_complete": false,
  "cases_completed": 0,
  "blocked": {"code": "MODEL_AUTH", "phase": "preflight"}
}
```

这表示真实语义质量尚未测量，不能把契约测试分数填入模型质量一栏。模型运行部分完成时，指标只计算成功完成的案例，并明确保留失败状态。测试中注入假网络响应也始终标记 `model_quality_measured: false`。

## 指标含义

| 字段 | 计算范围 |
| --- | --- |
| `exact_alias_precision` | 喜好、愿望、已有物品、禁忌、收礼方式五类预测中，满足人工目标的比例；按人物、类别、完整标签或列出的别名、证据编号匹配 |
| `exact_alias_recall` | 人工必需目标中，被匹配的比例 |
| `forbidden_hits` | 命中人工禁止结论的数量，例如把“不要香水”写成“喜欢香水” |
| `provenance_errors` | 原消息、逐字引文或本人证据归属不成立的数量 |
| `wrong_side_predictions` | 标签与来源匹配目标，但归到了另一个人的数量 |
| `personality_limit_violations` | 单次情境案例超出允许性格结论数量的次数 |

标签比较先做 Unicode NFKC、大小写、空白和标点归一化，然后完整匹配，不用子串命中。合乎语义但未列出的改写可能被判为未匹配；未标注的新发现也可能降低该规则的 precision。因此这些是固定狭窄规则下的回归指标，不是一般语义准确率，不评价真实用户所有可能的偏好，也不提供心理测量效度。若要建立产品质量结论，需要扩大独立标注集并人工复核差异。

`--strict` 在案例未满足规则时返回退出码 1；密钥缺失、连接阻塞、运行未完成时返回 2；完整运行且满足要求时返回 0。CI 只运行契约模式，不使用任何私人密钥。
