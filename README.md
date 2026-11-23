# 拾礼 · 微信聊天画像与送礼推荐

从双方同意提供的聊天中找到真实线索，生成可修改、可追溯的双人人物画像，再结合本次送礼动机挑选礼物。

**现在可以直接在浏览器使用。** 保留原有 Python API / CLI，新增三步界面、CSV / JSON / TXT / HTML 导入、两阶段 LLM 分析、固定报告模板和动态送礼问答。界面和运行时均不需要第三方依赖，Python **3.10+** 即可启动。

## 1. 最快开始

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

服务用于**本机个人使用和参赛演示**，仅监听 localhost。公开多人服务需要另行加入应用服务器、身份认证与部署配置。

## 2. 三屏体验

| 页面 | 用户操作 | 系统输出 |
| --- | --- | --- |
| 导入聊天 | 上传四种文件或粘贴文本，确认哪边是自己，逐条改写、删除、换角色 | 基础脱敏、消息编号、来源位置；远端分析前单独确认 |
| 确认画像 | 查看双方兴趣、愿望、已有物品、忌讳、表达与情境倾向，确认、修改、移除 | 本人表达 / 对话观察 / 模型推测 / 用户确认；原话、时间和反证 |
| 挑选礼物 | 选收礼人、场合、预算、到货日、动机、送法，回答追问或补充喜好 | 选品方向或团队目录中的真实商品，附理由、排除项、送法与链接 |

可返回修改。更改预算或偏好后点击「更新礼物建议」重新筛选，不重复调用模型。支持 Markdown / JSON 导出和浏览器打印。

## 3. 四种输入格式

UTF-8 / UTF-8 BOM 或 GB18030（兼容常见 GBK）。一次导入一个双人私聊；群聊、混合会话和不明归属会明确报错。

| 格式 | 支持结构 | 示例 |
| --- | --- | --- |
| TXT | `我：正文`，可带 `[2026-11-03 20:10]`；时间＋昵称单独一行也可 | [TXT](examples/birthday-chat.txt) |
| CSV | `sender,text,timestamp`、中文别名、WeTrace 字段；逗号 / 制表符 / 分号 | [CSV](examples/birthday-chat.csv) |
| JSON | 消息数组、`{"messages":[]}`、`{"data":[]}`、WeTrace / WeFlow 单会话导出、本程序结构化格式 | [JSON](examples/birthday-chat.json) |
| HTML / HTM | `data-sender` 消息元素、sender/content/time 消息块、带表头的聊天表格 | [HTML](examples/birthday-chat.html) |

HTML 支持明确聊天结构，**并非所有任意网页**。不执行脚本，不加载图片、iframe 或外部资源。无法识别时说明可接受结构。

发送方向优先于昵称；普通姓名不会因出现在第一条就被当作用户，需在预览确认身份。消息的 `source_row`：TXT / CSV 为起始行号，JSON 为数组序号，HTML 为消息元素序号；页面统一称「来源位置」。缺失时间保持空值。

网页上限 24 MiB / 10,000 条文本；CLI 上限 24 MiB / 60,000 条。超限请按时间拆分。

## 4. 固定报告与 LLM

固定六章：

1. **数据范围与分析方式**：消息数、真实时间范围、缺失时间、分析模式、处理覆盖。
2. **我的人物画像**：兴趣、愿望、已有物品、禁忌、情绪表达、沟通方式、行为模式、人格倾向假设、送礼表达。
3. **对方的人物画像**：同一模板，每项引用对方自己的发言。
4. **双方互动与庆祝偏好**：共同兴趣、庆祝边界、描述性统计。
5. **冲突、未知与待确认问题**：保留相反线索，不用猜测填空。
6. **送礼动机与推荐**：收礼人、条件、问答、推荐理由和入口。

流程：**规范化与身份确认 → 分人分块提取 → 核对 ID / 原话 / 角色 → 合并偏好与反证 → 基于证据归纳 → 用户确认 → 问答与选礼。**

### 分析模式

- **规则演示**：无密钥时在本机识别「喜欢、想买、已有、不喜欢」等明确表达与少量沟通线索，明确标注规则模式，不冒充 LLM 理解。
- **LLM 分析**：调用 Chat Completions 兼容端点。第一阶段提取原子线索；第二阶段只读取已核验证据摘录和结构化线索，生成固定人物归纳。

模型提取必须引用**真实消息 ID、同一发言人的逐字连续片段**。模型不能生成商品链接，不能自己确认推测。行为模式和人格倾向至少引用同一人的两条不同消息，仍标记「推测」。不输出 MBTI、依恋类型、心理诊断、爱情评分或伪精确百分比。

默认提取最近 800 条消息、最多 12 批，每批最多 12,000 字符。长消息分段，不再只取前 800 字。报告披露实际处理 / 未处理消息与字符、失败批次。第二阶段使用完整已验证证据集合（可包括较早消息的规则证据），其序列化输入超过 80,000 字符时明确跳过，不静默截断。

模型失败仍返回有依据的规则结果，并显示失败或部分覆盖，不能算作成功的完整 LLM 分析。

### 配置千问或其他模型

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
- 原始聊天只在浏览器当前页面和单次服务端请求中处理；服务端不落盘、不记录请求正文、不建聊天数据库。
- 基础脱敏覆盖手机号、邮箱、证件号、常见微信号、URL 和可识别昵称；地址、工作信息等仍需预览删改。
- 启用远程 LLM 后，所选脱敏片段和证据会发送到指定服务商；服务商数据处理取决于自己的账户与协议。
- 页面只使用内存，不用 localStorage / IndexedDB。刷新、关闭或「清除本次会话」会清除页面状态。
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

详见 [设计与 API](docs/design.md)、[验证记录](docs/validation.md)。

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

