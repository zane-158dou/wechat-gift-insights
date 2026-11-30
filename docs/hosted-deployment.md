# 公开版部署与模型模式（0.7.0）

> 本页为旧版部署与界面的历史说明。当前 1.0.0 工作台、Honcho 配置、报告结构与测试边界见 [1.0.0 发布说明](release-1.0.0.md)。本文关于默认规则/浏览器模型、三屏界面与阅读批次的描述不适用于当前入口；既有运行时授权和团队云模型设置仍保留。

公开版位于 `hosted/`，保留独立 Python 工具。共享的是产品逻辑与报告结构；公开网站不暴露本机 Python 服务。

## 用户怎么使用

用户打开 HTTPS 网址，在三步页面中导入聊天、确认画像、填写送礼动机并查看建议。普通用户不需安装 Python、运行终端或编辑 `.env`。

免费版预设 **Qwen2.5-0.5B-Instruct**（WebLLM 0.2.89，4 bit）。第一次点击模型分析时从官方 MLC/Hugging Face 源下载权重，显示下载进度；后续可复用浏览器的模型缓存。聊天在独立 Worker 内分析，不上传到模型供应商。浏览器需要 HTTPS / localhost 和可用 WebGPU。小模型对复杂语义的能力有限，每条输出仍要经过消息 ID、角色、逐字引文校验，用户需要确认。

预览后点击「生成基础画像」即可使用规则分析。画像页可选设备端或云端 AI。设备端首次需下载约 278 MB，模型通过短任务检测后才读取聊天。已确认的偏好、原话和送礼条件可以在暂停或重试后继续使用。

高级版在弹窗中选择通义千问（北京）、DeepSeek 或 OpenAI，填写模型名和 API Key。密钥只存在当前页面内存与单次服务端转发请求中；不会出现在报告、URL、localStorage 或日志。供应商按用户自己的账户计费。发送前要求双方同意与远程分析确认。端点由服务端固定，不允许把代理指向任意地址。

## 免费与收费的实际状态

当前上线模式为 **免费默认模型 + 高级版内测开放（暂不收费）**。没有连接收单商户、支付订单或自动续费，不显示虚构的支付成功，也不假设用户已经付款。

代码提供 `WGI_PRO_MODE=licensed` 的服务端授权模式。此时前端标记不能解锁：模型代理验证绑定登录用户、有效期和 HMAC 签名的授权；激活成功的凭据使用 HttpOnly / Secure / SameSite cookie。需要先确定真实商户与定价，再把付款回调、订单幂等、退款/撤销和权限发放连起来。当前手动授权工具只适合运营人员在**真实支付已确认**后发放，不是支付接口。

```sh
# 运营人员在服务端保管同一 WGI_LICENSE_SECRET（至少 32 字符）
node hosted/issue-license.mjs <登录用户ID> 30
```

签名密钥必须放在部署平台运行时密钥中，不写进仓库。正式收费前还应加入持久授权记录与撤销机制；目前单个已签发授权在到期或整体轮换密钥之前有效。

## 承载能力与数据流

公开版文本：每次最多 **60,000 条 / 32 MiB**。单会话 Wetrace ZIP 允许 **512 MiB**，仅读取聊天 JSON（压缩内容最多 33 MiB、解压后最多 32 MiB），不加载整个 ZIP 或媒体。其他文件以可转移 ArrayBuffer 交给后台 Worker。主页面只保留统计、当页 30 条预览和有界报告；编辑发送单条差异，不重复传输整份聊天。解析、分人、规则扫描分阶段返回进度，可取消重试。聊天原文和完整禁忌/已有物品集合保留在会话 Worker 内。

每人默认最多展示 160 条偏好，报告显示省略数量；完整排除集合仍在 Worker 推荐环节生效。导出是摘要，明确说明展示范围。清除、刷新和关闭页面会丢弃聊天与已分析内容；需要保留时由用户主动导出。

**全量规则扫描与 LLM 精读范围不同**：所有保留消息均参与规则扫描；AI 默认重点试读最多 12 段，也可以选择完整分段阅读。浏览器每批主要消息上限 1,800 字符 / 8 条，远程为 5,000 字符 / 24 条，另在有空间时保留少量前文。长消息分段，不把未处理尾部算作已处理。报告披露消息 / 字符覆盖、失败批次、未处理部分和按人归纳状态。续跑跳过成功片段；超时或截断可将失败片段拆小，最多三层。

免费模型下载后先做一个不含聊天的实际短任务预检，正式阶段显示实时生成字符数与真实耗时。来源不合法、截断或非正常结束的模型输出不能算成功。具体分析机制与时限见 [semantic-pipeline.md](semantic-pipeline.md)。

没有聊天数据库，也没有后台保存的可恢复任务。浏览器关闭后不能继续服务器任务。超过上限需要按日期拆分；单个文件大小并不等于模型上下文大小。

## 本地开发公开版

要求 Node.js 22+：

```sh
cd hosted
npm ci
npm run build -- --dev
npm run check:build -- --dev
npm run dev
```

开发服务器监听 `0.0.0.0:3000`，用于开发，不是公网部署。它会剥离模拟登录头；可信身份只由部署平台注入。

`npm run build` 生成独立 `dist/server/index.js` Worker 模块，含静态资源与代理 API。`dist/assets.json` 只供开发预览。构建使用固定版本 WebLLM 和 esbuild，依赖锁定在 package-lock.json。生产部署需提供标准 Worker `fetch(request, env)` 运行环境和 HTTPS。

## 运行时变量（仅运营人员）

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `WGI_PRO_MODE` | `trial` | `licensed` 启用服务端付费授权门禁 |
| `WGI_LICENSE_SECRET` | 未配置 | HMAC 签名密钥，至少 32 字符；作为密钥管理 |
| `WGI_FREE_CLOUD_ENABLED` | 未配置 | `1` 才允许已登录用户使用运营方默认云模型 |
| `WGI_MODEL_API_KEY` | 未配置 | 运营方默认云模型密钥；匿名用户仍使用浏览器模型 |
| `WGI_MODEL_PROVIDER` | `qwen` | 默认云模型供应商，只能选预设 ID |
| `WGI_MODEL_NAME` | 供应商默认 | 默认云模型名称 |
| `WGI_TEAM_USER_DAILY_LIMIT` | `24` | 每位登录用户的每日请求数，范围 0 至 10000 |
| `WGI_TEAM_SITE_DAILY_LIMIT` | `200` | 全站每日请求数，范围 0 至 100000 |

在站点生产环境中把 `WGI_MODEL_API_KEY` 保存为 Secret，填写供应商和模型名，并在供应商账户设置预算上限。部署后，`/api/config` 的 `free.cloud_configured` 显示配置状态。访客登录并授权发送脱敏片段后可以使用团队模型。

D1 绑定 `DB`。建表迁移位于 `hosted/drizzle/`，Sites 发布时应用。每次远程提取或归纳在调用供应商之前占用一次请求额度，包括供应商返回错误的请求。数据库只记录 UTC 日期、当日账户哈希和请求数。全站和用户两个上限在同一条 SQL 中核验，每日北京时间 08:00 重置。自带 Key 的调用使用各自供应商额度。

从干净的 GitHub 检出目录运行 `npm run build` 及 `npm run check:build` 生成发布包。若通过独立的 Sites 源码仓库发布，把被复制的 GitHub 完整 SHA 传入 `SOURCE_COMMIT`。检查线上 `/release.json` 的 `source_commit` 与 GitHub 发布标签一致。

## 验证与依赖

- 公开版逻辑：`node --test tests/hosted-*.test.mjs`。
- Python：`python -m unittest discover -s tests -v`。
- 大文件数据与方法：[large-input-validation.md](large-input-validation.md)。合成数据运行成绩不是所有设备的性能保证。
- WebLLM 官方：[入门要求](https://webllm.mlc.ai/docs/user/get_started.html)、[基本 API](https://webllm.mlc.ai/docs/user/basic_usage.html)、[源码](https://github.com/mlc-ai/web-llm)。
- Qwen MLC 权重：[官方转换模型](https://huggingface.co/mlc-ai/Qwen2.5-0.5B-Instruct-q4f16_1-MLC)。
- 千问端点：[官方地域与 Base URL](https://www.alibabacloud.com/help/en/model-studio/base-url)。北京共享端点仍可使用，API Key 须属于相同地域；Coding Plan / Token Plan 密钥不能用于此通用后台服务。

生产依赖许可在网页 `/third-party-licenses.txt` 中提供。基础研究项目与独立实现记录仍见 [reference-projects.md](reference-projects.md)。

0.4.0 的导入与实际样本验证保留在 [历史记录](release-0.4.0.md)；本次人物分析、模型恢复和效果评测见 [0.5.0 记录](release-0.5.0.md)。发布前运行 `validate-build.mjs`，确认 `/release.json`、API 版本与所有浏览器资源一致。

