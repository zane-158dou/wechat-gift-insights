# 拾礼 · 微信聊天画像与送礼推荐

从双方同意提供的聊天中找到真实线索，生成可修改、可追溯的双人人物画像，再结合本次送礼动机挑选礼物。

**0.7.0 默认在浏览器生成基础画像。** 上传双人聊天，核对收礼人的原话，勾选愿望或喜好，即可查看选品方向并导出报告。画像页可选用设备端、站点云模型或自带密钥深入分析。

**公开入口：[拾礼 · 聊天画像与送礼](https://shili-gift-insights-zane.my-team-3593.chatgpt.site)**。

| 模式 | 用户怎么用 | 当前实际能力 |
| --- | --- | --- |
| 基础画像 | 预览聊天后点击「生成基础画像」 | 本机规则扫描，选礼页可直接确认有原话的愿望或补充新愿望 |
| 设备端模型 | 在画像页展开「用 AI 深入分析」 | WebGPU 设备首次下载约 278 MB，Qwen 在本机运行 |
| 站点云模型 | 运营方完成配置后登录，选择站点模型并同意发送片段 | 由团队承担费用，每个账号与全站均有每日请求上限 |
| 高级自定义模型 | 在弹窗选择供应商、填写模型名和 API Key | 千问（北京）/ DeepSeek / OpenAI；内测开放，平台暂不收费，供应商费用由用户账户承担 |


收费所需的服务端授权门禁已提供，但真实收款与商家尚未接入；不把试用开关或模拟付款作为付费实现。部署、权限、模型与成本边界见 [公开版说明](docs/hosted-deployment.md)。

本次反馈对应的改进与验证记录见 [0.7.0 发布说明](docs/release-0.7.0.md)、[画像分析机制](docs/semantic-pipeline.md) 与 [效果评测](docs/quality-evaluation.md)。版本历史保留 [0.5.0](docs/release-0.5.0.md)、[0.5.1](docs/release-0.5.1.md)、[0.5.2](docs/release-0.5.2.md) 和 [0.6.0](docs/release-0.6.0.md)。

## 1. 最快开始

直接打开上面的公开入口，使用「试试虚构样例」，或导入自己的文件，确认双方同意并预览。点击「生成基础画像」和「去选礼物」，勾选收礼人仍然想要的物品，再点击「确认并生成选品方向」。以下命令仅供希望在本机运行 Python 版的开发者；本机地址不能分享给别人访问。

### Windows

克隆或下载本仓库，在解压后的目录双击 **`start.bat`**，会启动程序并打开浏览器。也可以在 PowerShell / 终端执行：

```sh
git clone https://github.com/zane-158dou/wechat-gift-insights.git
cd wechat-gift-insights
python -m wechat_gift_insights serve --open
```

地址：**http://127.0.0.1:8765**。终端保持打开，按 Ctrl+C 关闭。端口被占用时使用 `--port 8766`。

首次试用不需要密钥：点击「试试虚构样例」→ 确认双方同意 → 预览并确认身份 → 生成画像 → 选择生日、预算和心意 → 查看选礼方向。

### macOS / Linux

```sh
python3 -m wechat_gift_insights serve --open
```

可选安装：

```sh
python -m pip install .
wechat-gift-insights serve --open
```

Python 服务用于**本机个人使用**，仅监听 localhost。公开网站使用独立 Worker 部署，与该本机服务分开。Python 版仍只需 Python **3.10+**，没有第三方运行时依赖。**本次新的事件引擎、浏览器免费模型与断点恢复在公开版 `hosted/` 中；Python CLI / 本机网页保留原来的可选模型提取流程，不能把两者的能力混为一谈。**

## 2. 三屏体验

| 页面 | 用户操作 | 系统输出 |
| --- | --- | --- |
| 导入聊天 | 上传聊天文件 / Wetrace ZIP 或粘贴文本，确认哪边是自己，逐条改写、删除、换角色 | 基础脱敏、消息编号、来源位置；远端分析前单独确认 |
| 确认画像 | 查看双方兴趣、愿望、已有物品、忌讳、表达与情境倾向，确认、修改、移除 | 规则候选 / 原话表达（模型识别）/ 模型推测 / 用户确认；原话、时间和反证 |
| 挑选礼物 | 选收礼人、场合、预算、到货日、动机、送法，回答追问或补充喜好 | 选品方向或团队目录中的真实商品，附理由、排除项、送法与链接 |

可返回修改。更改预算或偏好后点击「更新礼物建议」重新筛选，不重复调用模型。支持 Markdown / JSON 导出和浏览器打印。

### 只做聊天画像（公开版）

1. 可在页首配置自带模型，或直接使用无需密钥的基础画像。远程模型仍须单独同意发送脱敏片段。
2. 导入微信单聊 JSON 或 Memobase Chat JSON 并预览。系统自动整理角色、时间与内容。「下载脱敏标准 JSON」导出预览中保留的全部文本，采用 `blob_type: chat`、`blob_data.messages`，其中 `user` 是本人、`assistant` 是对方。
3. 生成画像后，不必进入选礼页：点击「下载我的画像」或「下载对方的画像」分别保存 Markdown，附有各自的原话依据及分析范围。

这条流程沿用公开版导入容量（单份文本 32 MiB、60,000 条），不依赖单独运行 Memobase，也不会把导出的 JSON 自动发送给模型或导入 Memobase。

## 3. 四种文本格式与 Wetrace ZIP

UTF-8 / UTF-8 BOM 或 GB18030（兼容常见 GBK）。一次导入一个双人私聊；群聊、混合会话和不明归属会明确报错。

| 格式 | 支持结构 | 示例 |
| --- | --- | --- |
| TXT | `我：正文`，可带 `[2026-11-03 20:10]`；时间＋昵称单独一行也可 | [TXT](examples/birthday-chat.txt) |
| CSV | `sender,text,timestamp`、中文别名、WeTrace 字段；逗号 / 制表符 / 分号 | [CSV](examples/birthday-chat.csv) |
| JSON | 消息数组、`{"messages":[]}`、`{"data":[]}`、WeTrace / WeFlow 单会话导出、本程序结构化格式 | [JSON](examples/birthday-chat.json) |
| HTML / HTM | `data-sender` 消息元素、sender/content/time 消息块、带表头的聊天表格；完整微迹 HTML 的首屏与后续消息 | [HTML](examples/birthday-chat.html) |
| Wetrace ZIP | 公开版和 Python CLI 自动读取唯一 `chats/*.json`；多个会话需分别选 JSON | [Wetrace 导入说明](docs/wetrace-json-zip-import.md) |

HTML 支持明确聊天结构，**并非所有任意网页**。不执行脚本，不加载图片、iframe 或外部资源。无法识别时说明可接受结构。

通用格式的明确发送方向优先于昵称；Wetrace 原生 JSON 和微迹 HTML 则按原始昵称确认，避免导出文件把双方全部标成 `isSelf:false` 或 `.other`。普通姓名不会因出现在第一条就被当作用户，需在预览确认身份。消息的 `source_row`：TXT / CSV 为起始行号，JSON 为数组序号，HTML 为消息元素序号；页面统一称「来源位置」。缺失时间保持空值。

公开版文本上限 **32 MiB / 60,000 条**，Wetrace ZIP 上限 **512 MiB**（只读取单个聊天 JSON，其解压后须不超过 32 MiB）；Python 网页 / CLI 上限 **64 MiB / 60,000 条**，单条消息最多 256,000 字符。超限明确报错，不静默截断。文件分线程读取、分页预览、按需传输，全部保留记录先参与规则扫描。[容量与基准验证](docs/large-input-validation.md)。

## 4. 固定报告与 LLM

固定六章：

1. **数据范围与分析方式**：消息数、真实时间范围、缺失时间、分析模式、处理覆盖。
2. **我的人物画像**：兴趣、愿望、已有物品、禁忌、情绪表达、沟通方式、行为模式、人格倾向假设、送礼表达。
3. **对方的人物画像**：同一模板，每项引用对方自己的发言。
4. **双方互动与庆祝偏好**：共同兴趣、庆祝边界、描述性统计。
5. **冲突、未知与待确认问题**：保留相反线索，不用猜测填空。
6. **送礼动机与推荐**：收礼人、条件、问答、推荐理由和入口。

公开版流程：**规范化与身份确认 → 按会话分段 → 提取事件、情境、行为与结果 → 核对 ID / 原话 / 角色 → 汇总时间变化与反证 → 分别归纳双方画像 → 用户确认 → 问答与选礼。**

### 分析模式

公开版默认使用浏览器规则。画像页可选择设备端或云端模型深入分析，模型阅读默认**重点试读（最多 12 段）**，也可选**完整分段分析**。完整分析按会话先后逐段处理，试读按线索和时间分布采样，均显示实际消息与字符覆盖。全文阅读量不是理解准确率，也不代表抽取绝无遗漏。长聊天的完整模型分析可能耗时较久，可暂停后跳过成功片段继续；刷新、关闭页面或清除会话会删除进度。

免费模型先用不含用户聊天的虚构中文小任务做实际推理预检。通过后，分片显示读取、生成、校验阶段及真实生成字符数；分别监测首个输出等待、无新输出停滞与总时限。超时、格式无效或截断会尝试拆小当前片段，最多拆三层，连续失败会暂停并保留成功结果。云端本站限流可等待后续传，供应商认证或额度错误需要用户处理。

- **公开版规则预览**：在本机检索「喜欢、想买、已有、不喜欢」等候选措辞，情绪、意图和送法也统一标记待确认。不能单凭关键词断定本人偏好或生成庆祝建议。可能已有／忌讳先提示核对并暂缓相关推荐；历史物品不自动当作当前已有物品。
- **LLM 分析**：事件包含人物、具体事实、发生情境、表达或行动、结果、明确 / 推测 / 历史立场、原话和反证。先汇总不同会话的事件，再分别生成双方画像。成功且来源校验通过的精读结果替换该段的规则预览；模型遗漏的可能已有物品和忌讳会列为购买前待核对项，不静默消失。

模型提取必须引用**真实消息 ID、同一发言人的逐字连续片段**。来源校验只能证明引用存在，不能证明模型解释正确。重复行为至少跨两个有日期的会话与两个日期；更长期的倾向假设至少跨三个会话、三个日期，时间跨度不少于七天，且始终标记「待确认」。这些是防止过度归纳的产品门槛，**不是经过心理测量验证的性格量表**。缺时间或证据不足则留空。不输出 MBTI、依恋类型、心理诊断、爱情评分或伪精确百分比。

Python 版可选远程模型默认提取最近 800 条消息、最多 12 批，每批最多 12,000 字符。长消息分段，不再只取前 800 字。报告披露实际处理 / 未处理消息与字符、失败批次。Python 第二阶段使用已验证证据集合，其序列化输入超过 80,000 字符时明确跳过。公开版浏览器模型使用有界、分人的证据归纳，优先纳入跨时段原话和反证，并用已加载模型的 tokenizer 检查 4,096 token 上下文；不把汉字数当成 token 数，也不静默截去聊天。

模型失败时保留来源可查的候选和已经通过核验的事件，显示失败或部分覆盖。结构不完整、输出截断或归纳引文被拒绝都不算完成；重试跳过已完成片段及已完成的人物归纳。高级版可先点击“检测连接”，只发送虚构短任务，不发送聊天。

### Python 开发者：配置千问或其他模型

复制 `.env.example` 为 `.env`（Windows PowerShell 使用 `Copy-Item .env.example .env`，macOS / Linux 使用 `cp .env.example .env`），编辑：

```dotenv
WGI_MODEL_NAME=<控制台中开通的模型名称>
WGI_MODEL_URL=<完整HTTPS端点，以/chat/completions结尾>
WGI_MODEL_KEY=<你的密钥>
WGI_MODEL_MAX_MESSAGES=800
WGI_MODEL_MAX_BATCHES=12
WGI_MODEL_TIMEOUT=30
```

- 千问 / 阿里云百炼：使用自己地域和业务空间的完整端点。北京示意：`https://<WorkspaceId>.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions`。密钥与端点地域应一致，实际地址和模型名以控制台为准。[官方接口说明](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope)。
- 支持 `DASHSCOPE_API_KEY` 作为 `WGI_MODEL_KEY` 后备变量。
- 本地 Ollama 等：`http://127.0.0.1:11434/v1/chat/completions`，模型名换成已下载模型。HTTP 仅允许回环地址，远程须 HTTPS。
- 保存后重启，页面显示模型与域名。远程发送需单独同意。
- 密钥只在服务端读取，不传至页面或报告。`.env` 已被 Git 忽略。
- 系统环境变量优先于 `.env`；配置文件按纯文本读取，不执行命令。

## 5. 问答会改变推荐

预算和动机保存在 `gift_request`，不会被当作收礼人性格。

- 最近明确想要什么：具体名称成为用户确认的愿望。
- 推测是否符合：符合则确认，不符合则移除。
- 现在喜欢还是不喜欢：解决相反偏好。
- 已经有了吗：已有则加入排除。
- 怎样收到礼物：补充私下送、一起体验等送法建议。
- 不清楚可选「不确定」或留空。

只有本人明确表达或用户确认的当前偏好参与选品。未确认推测、冲突和过往偏好不会作为购买依据。

## 6. 推荐方向与真实商品

**无商品目录**：提供画像驱动的方向和淘宝搜索入口，明确没有实际报价；不编造店铺、商品 ID、价格、库存或到货承诺。方向表的预算阈值是可修改的策划规则，**不是市场报价**。未知兴趣保留明确愿望作为搜索词，证据不足则追问，不凑无关推荐。

**有核验目录**：页面导入 JSON，或配置 `WGI_CATALOG=data/catalog.json`。商品价格不得超预算，明确晚到商品被排除；网页允许到货未知的商品并要求先确认。CLI 保持默认严格筛选：有截止日时排除到货未知商品。

URL 只接受淘宝 / 天猫已知 HTTPS 详情域名与数字 ID。金额、库存和核验日期来自提供的目录，结构校验不等于平台真实性核验。商品标签匹配目前为关键词规则，需团队维护适用标签。

格式见 [商品目录说明](docs/catalog.md)，空模板见 [catalog-template.json](examples/catalog-template.json)。

## 7. 会话与隐私

- 不读取微信数据库，不登录微信。
- 公开版原始文件只在当前浏览器 Worker 中处理；远程模型只收到用户授权的有界脱敏片段。Python 版在本机单次请求处理。服务端不落盘、不记录请求正文、不建聊天数据库。
- 基础脱敏覆盖手机号、邮箱、证件号、常见微信号、URL 和可识别昵称；地址、工作信息等仍需预览删改。
- 启用远程 LLM 后，所选脱敏片段和证据会发送到指定服务商；服务商数据处理取决于自己的账户与协议。
- 聊天、报告、API Key 只保存在会话内存，不写入 localStorage / IndexedDB。免费模型的程序和权重可缓存于浏览器；已明确关闭 WebLLM 的聊天持久恢复功能。刷新、关闭或「清除本次会话」会清除聊天状态。授权模式使用 HttpOnly cookie 保存授权，不包含聊天。
- 导出是主动保存，文件包含证据片段，请妥善保管。
- 取消等待不能保证撤回已发出的模型请求。

## 8. CLI / Python API

```sh
python -m wechat_gift_insights structure examples/birthday-chat.html --output structured.json
python -m wechat_gift_insights analyze examples/birthday-chat.csv --occasion "生日" --budget 300 --style "实用" --format markdown
python -m wechat_gift_insights analyze examples/birthday-chat.json --model "<模型名>" --model-url "http://127.0.0.1:11434/v1/chat/completions" --format markdown
```

远程 CLI 加 `--allow-remote`，密钥使用环境变量 `WGI_MODEL_KEY`。网页自动读 `.env`，CLI 分析使用环境变量 / 显式参数。无 `--output` 时输出到终端，已存在的输出文件不会覆盖。

```python
from wechat_gift_insights import GiftRequest, analyze, load_chat
from wechat_gift_insights.recommendations import recommend_for_report

chat = load_chat("examples/birthday-chat.html", self_name="我", partner_name="对方")
report = analyze(chat)  # 传 model=ChatModel(...) 启用 LLM
gifts = recommend_for_report(report, GiftRequest("生日", 300, style="实用"))
print(gifts["ideas"])
```

## 9. 开发与验证

```sh
python -m unittest discover -s tests -v
node --test tests/hosted-*.test.mjs
```

测试使用虚构聊天、合成商品和本机模拟模型，不请求付费 API。覆盖格式、归属、证据、模型响应校验、覆盖率、预算、已有物品、真实 HTTP 流程和导出。

| 模块 | 职责 |
| --- | --- |
| `importer.py` | 四格式解析、来源位置、角色、脱敏 |
| `analysis.py` | 原子线索、偏好变化、用户编辑、互动统计 |
| `model.py` | 有限额的两阶段模型调用及失败披露 |
| `persona.py` | 固定模板、情境归纳、动态追问 |
| `gifts.py` | 商品目录校验与硬筛选 |
| `recommendations.py` | 选品方向、搜索入口、送法 |
| `service.py` / `web.py` | 无状态操作、本机 HTTP |
| `static/` | 无第三方脚本的中文三屏界面 |
| `report.py` | 固定 Markdown 导出 |
| `hosted/core.mjs` / `analysis-worker.js` | 公开版全量解析、规则扫描、有界报告与完整约束集 |
| `hosted/model-runtime.mjs` / `model-worker.mjs` | WebLLM 免费默认模型、下载进度、终止 |
| `hosted/server.mjs` | 静态资源、同源模型代理、服务端授权 |
| `hosted/public/` | 公开版三屏界面、分段进度、取消和继续 |

详见 [公开版部署](docs/hosted-deployment.md)、[0.3 验证记录](docs/hosted-validation.md)、[大文件验证](docs/large-input-validation.md)、[Python 设计与 API](docs/design.md)、[0.2 验证记录](docs/validation.md)。

## 10. 参考项目如何落实

本次读取了实际源码 / 提示词；新增业务代码、提示词与样例独立编写。

| 项目 | 采用方法 |
| --- | --- |
| Chat2Profile | 愿望、兴趣、已有物品、禁忌的领域模型 |
| Chat Dynamics Analyzer | 分块提取 → 合并 → 固定报告 |
| Person Behavior Analysis | 事实、推断、未知、反证分层 |
| WechatVibe | 消息 ID、发言人、逐字引文的程序校验 |
| SoulCraft | 有情境、有条件的行为描述 |
| DyadicChatPsych | 分别分析双方发言，再做对照 |

实际文件、固定提交、许可观察、采用方法和避开的缺陷见 **[docs/reference-projects.md](docs/reference-projects.md)**。

