# Python 本机版设计与 API

此文记录保留的 Python CLI / 本机网页流程。0.5.0 公开网站的新会话事件引擎、分角色归纳与浏览器任务恢复，见 [semantic-pipeline.md](semantic-pipeline.md)。

## 目标

完成一次独立选礼：导入授权双人聊天，生成有证据的固定画像，允许确认与补充，再结合收礼人偏好、送礼人预算和动机生成建议。程序是本机 Python 应用，浏览器为界面，运行时仅标准库。原有 CLI / Python API 保留。

## 数据流

| 阶段 | 输入 | 输出约束 |
| --- | --- | --- |
| 识别与预览 | 四种导出文件、身份确认 | 匿名角色、消息 ID、来源位置、真实时间、基础脱敏；允许删除和修正 |
| 提取 | 用户保留的消息 | 规则事实与可选 LLM 线索；分别分析本人发言 |
| 核验与合并 | 线索、原始消息 | ID / 逐字引文 / 角色核验，按时间处理变化，未知顺序保留冲突 |
| 归纳 | 已验证证据 | 固定双方维度，重复证据不足留空；失败明确报告 |
| 确认 | 画像修改与追问 | 用户确认单独标记；同标签确认保留证据，新标签不冒充原话 |
| 选礼 | 收礼人画像 + 独立送礼条件 | 商品硬筛选、可解释方向、重复和忌讳排除 |
| 导出 | 当前报告 | Markdown / JSON，含动机、问答和证据，无后台自动保存 |

规则处理全部保留消息。模型提取有限额，优先最近片段；披露消息、字符、批次覆盖。第二阶段只使用已验证证据集合，超过归纳限额则明确跳过。

## 层次与证据

- `direct`：规则识别到本人明确表达。
- `observed`：直接观察到的沟通表达，不等于稳定人格。
- `inferred`：模型线索或归纳，需确认。
- `user_confirmed`：用户确认或补充，无原话时证据为空。

引用含 `message_id, role, source_row, quote, timestamp`。新模型归纳只能引用该人的已验证证据。格式与引用有效不等于心理解释正确，因此继续标记为推测。

行为模式和人格假设至少两条不同消息，送礼风格至少一条；允许空数组。用户修改画像后使旧的模型归纳失效。时间缺失不补成今天，回复间隔不用于爱情、依恋或人格评分。

固定六章由 `persona.SECTIONS` 定义，模板版本为 1.0。

## HTTP API

所有 POST 使用 `Content-Type: application/json` 与 `X-WGI-Request: 1`。错误形如 `{"error":"说明"}`。仅允许本机 Host，同源 Origin，不接受跨站调用。

| 方法 | 路径 | 功能与输入 |
| --- | --- | --- |
| GET | /api/config | 模型配置状态、名称 / 域名、限额、目录数量；不含密钥 |
| GET | /api/sample?format=txt | 四格式虚构样例 |
| GET | /api/health | 进程状态 |
| POST | /api/inspect | `{text,format}`：查看发送者和身份歧义 |
| POST | /api/preview | `{text,format,self_name,partner_name,consent:true}`：规范化会话 |
| POST | /api/analyze | `{conversation,consent:true,use_model,remote_consent}`：固定报告 |
| POST | /api/review | `{report,edits,recipient?}`：纯本地更新画像、派生观察和问题 |
| POST | /api/recommend | `{report,edits,gift,catalog?}`：返回 `{report,gifts}` |
| POST | /api/export | `{report,edits,format:"markdown"或"json"}`：文件名、MIME、内容 |

画像编辑格式：`{role:"self"或"partner",action:"add"或"remove",kind:"want"或"like"或"avoid"或"owns",label:"具体名称"}`。

送礼条件：`{occasion,budget,deliver_by,style,intent,exclude:[],recipient,preferences:[],answers:{}}`。预算是人民币正数，最多两位小数；日期 YYYY-MM-DD，按中国时区检查。

## 状态与隐私

服务端无会话数据库，每次请求结束后不持有原始聊天；浏览器仅使用页面内存。导出报告含来源引文，保存由用户主动触发。

模型端点、密钥由运行者配置，网页不能指定任意端点或读取密钥。模型请求不跟随重定向；远端要求 HTTPS 与明确同意。本机模型可用 HTTP。请求正文不写日志。

`http.server` 用于本机演示，仅允许回环绑定；公网多人部署应另配服务器和鉴权。[Python 官方说明](https://docs.python.org/3/library/http.server.html)。

## 商品扩展

`gifts.Product` 是商品目录边界，URL / 金额 / 日期 / 标签先校验再筛选。授权联盟接口的响应可以转换成这一结构；模型不能直接写商品 URL 与价格。

`recommendations.DIRECTIONS` 是独立选品方向规则，预算档位是策划阈值，不代表实际报价。没有核验商品时，不承诺库存、送达或支付。

