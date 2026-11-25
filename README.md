# 食刻 · SHIKE

**把用餐计划变成食材清单，再用高德地图找到附近的采购地点。**

食刻是面向家庭日常采购的独立 Web 应用，也是「阿里黑客 song」项目的高德地图首版。它提供可直接使用的本地菜谱规划、食材汇总与采购勾选，并可选连接 AI 模型、Mealie 和高德 Web 服务。

- **已部署 Site：** <https://shike-amap-zane.my-team-3593.chatgpt.site>（私人访问，需要所有者登录）
- **GitHub 源码：** <https://github.com/zane-158dou/wechat-gift-insights/tree/shike-amap-v1>
- **版本：** v1.0.0。此分支存放食刻的独立应用源码，可单独检出运行；原仓库 main 分支保持原项目。
- **验证：** 35 项自动化测试、TypeScript 类型检查和生产构建通过；浏览器已验证规划与采购保存。高德嵌入地图在云测试环境可能出现安全验证，可使用外部高德入口。真实模型、高德 REST 和 Mealie 实例调用需配置有效密钥后进一步验证。

## 先用起来

1. 在「用餐计划」选择人数、天数、餐次、备餐时间和不想吃的食材，点击「生成用餐计划」。
2. 点击菜名查看做法；使用「换一道」调整某一餐。
3. 打开「采购清单」，查看合并后的食材用量，勾选已买到或家中已有的食材。
4. 打开「附近超市」，设置采购位置，选择超市、菜市场或其他搜索关键词。
5. 在高德地图中选择门店、查看详情或路线；也可以点击「在高德打开」。

基础流程不要求配置 AI 或高德开发者 Key。首次进入时地图使用**明确标记的示例城区**；请先切换为自己的位置，再做出采购决定。

## 已实现的功能

| 模块 | 当前能力 | 数据与适用边界 |
| --- | --- | --- |
| 用餐计划 | 1–8 人、1–7 天，支持早餐、午餐、晚餐；按备餐时间、偏好和排除食材筛选 | 默认使用本地菜谱规则，不会展示为 AI 调用结果 |
| 菜谱库 | 24 份内置中文菜谱；菜名、食材搜索；分类筛选；详细做法 | 内置菜谱为本项目编写的家常做法，时间与备料量为参考 |
| 换菜与自选 | 替换单个餐次，从菜谱详情中手动加入计划 | 手动选择需核对整体搭配与备餐条件 |
| 食材汇总 | 按实际用餐人数缩放，合并重复食材与兼容单位，保留菜谱来源 | 西红柿/番茄等别名统一；kg/g、L/ml、斤可换算；水不进入采购单 |
| 采购清单 | 按类别查看、勾选、隐藏已购、追加与删除自定义食材、复制或下载文本 | 勾选表示用户自己的采购进度，不代表商家已确认库存 |
| 计划保存 | 在当前浏览器保存计划、导入菜谱与勾选；导出和恢复 JSON 备份 | 使用 `localStorage`，没有跨设备云同步 |
| 高德采购地图 | 官方嵌入式周边搜索，设置关键词与半径，打开高德地图 | 直接展示高德结果；不编造商家、库存、价格或到达时间 |
| 定位 | 用户点击后申请浏览器定位；选择示例城区；手动输入高德坐标 | 浏览器 GPS 坐标在境内做近似 WGS84→GCJ-02 转换；也可直接使用高德坐标 |
| 高德增强查询 | 配置 Web 服务 Key 后，查询结构化门店列表、解析地址、生成步行/驾车/公交路线链接 | 门店距离是周边搜索返回距离，不能当作实际步行距离 |
| 可选 AI 定制 | 连接 DeepSeek 或通义千问，按自然语言说明生成结构化餐次和菜谱 | 只在用户点击 AI 按钮时调用；模型失败会报错，不用本地规则冒充成功 |
| Mealie 互通 | 导入 Mealie JSON，或连接自己已有实例读取菜谱 | 是独立伴随应用，不是完整部署或 fork 的 Mealie |

### 预算、偏好与实际商品的区别

预算是**选材参考**。本地规划在预算较低时优先选择带「实惠」标签的菜谱，并不计算门店实际售价，也不承诺最终采购金额。AI 生成同样不会提供编造的库存、实时价格或最低价。

排除食材按明确名称和常见别名检查；「素食」偏好允许蛋奶，内置的素食菜谱以纯植物搭配为主。导入菜谱保留原有标签。菜谱标签、估计备餐时间和用户提供的食材说明都不是商家或营养机构的测量数据。

没有合适的本地菜谱时，系统提示调整条件或导入更多菜谱，不会悄悄忽略排除食材。

## 为什么没有 Key 也能使用高德

高德官方 URI API 提供**无需申请 Key 的嵌入地图**。本项目使用以下官方搜索页嵌入地图：

```text
https://www.amap.com/ssr/embed/search
```

搜索参数包括 `keyword`、`lng`、`lat`、`radius`、`city`、`name`、`platform=pc` 与 `src`。高德地图自己负责展示 POI、门店详情和路线入口，应用不会跨域读取 iframe 内的数据。

需要独立展示可排序的门店数据时，才通过服务端可选调用高德 Web 服务 API：

| 用途 | 官方接口 |
| --- | --- |
| 地址转坐标 | `GET https://restapi.amap.com/v3/geocode/geo` |
| 周边门店搜索 | `GET https://restapi.amap.com/v3/place/around` |
| 官方 GPS 坐标转换 | `GET https://restapi.amap.com/v3/assistant/coordinate/convert` |

浏览器界面的无 Key 定位使用本地近似转换。导航链接使用高德经纬度；预设位置和手动输入位置均按 GCJ-02 处理。高德地图主要服务中国境内采购场景，境外地点的 POI 与导航覆盖需以高德实际结果为准。

地图页始终保留「在高德打开」入口，便于嵌入页因网络或浏览器限制无法加载时继续使用。高德 PC 网页搜索与移动端对 `center` 参数的支持不同，因此电脑外链按城市检索；精确周边范围以嵌入地图或 Web 服务返回为准。

官方参考：

- [高德嵌入地图概述](https://developer.amap.com/api/uri-api/guide/embedded-map/summarize)
- [嵌入搜索结果及参数](https://developer.amap.com/api/uri-api/guide/embedded-map/search-result)
- [URI API 文档](https://developer.amap.com/api/uri-api/summary)
- [Web 服务地点搜索](https://developer.amap.com/api/webservice/guide/api/search)
- [高德坐标拾取器](https://lbs.amap.com/tools/picker)

## AI 是可选能力

不配置模型 Key 时，点击「生成用餐计划」仍然可用，来源明确显示为本地菜谱规划。自由文本只有在「AI 定制计划」中才交给大模型理解，本地规则不会假装完成语义分析。

可选方式：

- **单次浏览会话：** 在「连接与设置 → AI 模型」填入自己的 Key。Key 保留在当前页面内存，刷新后需要重新填写。
- **部署者配置：** 将模型 Key 设置为服务端运行时秘密，页面只读取是否已配置，不获取具体 Key。

目前支持：

| 服务商 | 默认模型 | 服务端调用地址 |
| --- | --- | --- |
| DeepSeek | `deepseek-flash` | `https://api.deepseek.com/chat/completions` |
| 通义千问 | `qwen-plus` | `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions` |

模型名称可以在设置中更改。模型调用可能产生对应服务商的费用，结果受账号权限、模型可用性和配额影响。

服务端检查返回 JSON、餐次数量、食材格式、份数、备餐时间和明确排除项。失败、超时或返回结构不完整时会显示错误，并保留原来的计划。AI 接口不会查询门店库存或购买商品。

官方参考：[DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/)、[阿里云百炼 OpenAI 兼容接口](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope)。

## 与 Mealie 的关系

食刻实现独立的规划和采购界面，**没有在 Sites 上运行完整的 Mealie Python 服务端，也没有复制 Mealie 的服务端代码**。

有两种接入方式：

### 1. 导入 JSON

在「我的食谱」选择 Mealie JSON 文件。支持：

- 单份 Mealie Recipe 对象；
- Recipe 对象数组；
- `{ "data": [...] }` 或 `{ "recipes": [...] }` 包装。

会读取 `recipeIngredient` 中的 `food.name`、`unit.name`、`quantity` 与 `note`，以及 `recipeInstructions`、份数和时长。一次最多导入 100 份菜谱，文件不超过 2 MB，当前设备保留最多 120 份自定义菜谱。

无法结构化的食材原文会保留，数量明确显示为待确认，避免把「盐适量」等内容错误换算为克重。

### 2. 连接自己的 Mealie 实例

在设置中填写 Mealie HTTPS 地址和 API Token，或配置服务端环境变量。当前版本读取列表并拉取前 20 份可访问菜谱的详情，不修改原始 Mealie 数据。

地址需是云端能够访问的 HTTPS 域名；本机地址、局域网 IP、带账号密码的 URL 和重定向不接受。服务器保存的 Mealie Token 只会发送到与其配置匹配的实例地址。

Mealie Token 的创建方式及完整数据协议，以 [Mealie 官方 API 使用说明](https://mealie.io/documentation/getting-started/api-usage/) 和各实例的 `/docs` 为准。

## 本地开发

需要 Node.js **22.13 或更新版本**、npm 和 Git。Windows、macOS 与 Linux 均可使用便携执行配置。

```bash
npm install
npm run dev
```

使用终端打印的本地地址打开网站。便携配置默认从 5173 端口启动，需要指定端口时：

```bash
npm run dev -- --port 5174
```

生产构建与本地预览：

```bash
npm run build
npm start
```

`npm run build` 通过保留的 Sites/Vinext 构建集成输出 Cloudflare Worker 和客户端资源；`npm start` 使用 Wrangler 在本机预览已构建 Worker，不会执行发布。

### 环境变量

基础功能无需任何环境变量。使用服务端集成时，可在本地开发环境中设置下列变量；发布到 Sites 时应通过 Sites 的运行时环境变量管理配置秘密。

| 变量 | 用途 |
| --- | --- |
| `DEEPSEEK_API_KEY` | DeepSeek 模型服务 Key |
| `DASHSCOPE_API_KEY` | 阿里云百炼 / 通义千问服务 Key |
| `AMAP_WEB_KEY` | 高德「Web 服务」类型 Key |
| `MEALIE_BASE_URL` | 已有 Mealie 实例 HTTPS 基址 |
| `MEALIE_API_TOKEN` | 与该 Mealie 实例匹配的 API Token |

Key 不应写入源码、`NEXT_PUBLIC_*`、GitHub 或 `.openai/hosting.json`。本地 `.env*` / `.dev.vars*` 已列入 Git 忽略规则。配置的存在不等于凭据已验证，需要实际发起对应操作才能确认服务可用。

### 测试

```bash
npm test
```

测试覆盖规划约束、份数缩放、重复食材与单位合并、Mealie 导入、地图链接编码和坐标等核心逻辑。可进行额外类型检查：

```bash
npx tsc --noEmit
```

测试文件通过 Node 直接执行 TypeScript，因此项目的 `noEmit` 类型检查需允许 `.ts` 扩展名导入，即 `allowImportingTsExtensions: true`。

## 代码结构

| 路径 | 作用 |
| --- | --- |
| `components/shike-app.tsx` | 计划、清单、地图、食谱库和设置界面 |
| `components/food-art.tsx` | 原创菜品与采购主题 SVG 插画 |
| `app/globals.css` | 响应式视觉样式 |
| `lib/meal-engine.ts` | 内置菜谱、本地筛选、换菜、食材合并与 Mealie JSON 导入 |
| `lib/amap.ts` | 高德链接、示例位置、采购类别建议与坐标转换 |
| `app/api/config/route.ts` | 仅返回服务是否配置，不返回 Key |
| `app/api/plan/route.ts` | 可选模型规划请求和返回数据验证 |
| `app/api/places/route.ts` | 可选高德地址解析、周边查询与坐标转换 |
| `app/api/mealie/route.ts` | 只读获取 Mealie 菜谱 |
| `lib/server-helpers.ts` | 请求大小、超时、同源检查、错误与秘密读取边界 |
| `worker/index.ts` | Cloudflare Worker 入口 |
| `tests/` | 核心逻辑测试 |
| `.openai/hosting.json` | 当前 Site 的部署身份与配置 |
| `scripts/` | Vinext/Sites 的安装、执行配置和构建支持 |

## 部署与执行配置

项目保留 Sites 提供的 Vinext 构建集成。需要服务端 API，因此部署产物不是只有 `index.html` 的静态站点。

- 执行环境分为 `portable` 与 `managed-linux`；后者只在 `SITES_MANAGED_LINUX_CONTAINER=1` 时选择。
- `.sites-runtime/`、`.wrangler/`、`.vinext/`、`dist/` 与依赖目录是本机生成状态，不进入源码仓库。
- `.openai/hosting.json` 的 `project_id` 对应当前 Site，更新同一站点应保留它。新建另一个 Site 时应由部署流程登记新身份，不复用别人的站点 ID。
- Sites 自己处理托管访问权限和登录；代码没有新增一套 OAuth。部署后能否访问取决于站点的当前受众设置。
- 当前计划数据保存在浏览器，未启用 D1/R2 保存用户计划。
- 如果后续开放公共访问且配置共享模型 Key，应同步设计服务调用额度与访问控制；本首版不提供计费或滥用额度管理。

在受管理的开发环境里，浏览器预览应通过平台 `sites-preview` 工作流启动。普通本机开发使用上面的 npm 命令即可。不要将 `.sites-runtime` 中的机器执行配置或凭据上传到仓库。

## 数据处理说明

- 默认计划与采购勾选保留在当前浏览器；清理浏览器数据会删除本机保存内容，可先导出备份。
- AI 提示与偏好仅在点击 AI 定制时发往所选模型；模型 Key 通过本站服务端转发到固定服务商地址。
- 定位需要用户主动点击并授权；加载高德地图或发起高德查询时，搜索位置会传给高德。
- 会话中填写的 API Key、Mealie Token 和位置不进入计划导出文件，也不写入本地计划存储。
- 应用没有实现盒马/淘宝闪购下单、Agent Pay、自动扣款、库存跟踪或真实商品比价。

## 第三方与内容来源

- 界面、原创菜谱和 SVG 插画为本项目编写，不使用 Mealie 的截图充当自己的界面。
- Mealie 是独立项目，协议与版权信息见 [官方仓库](https://github.com/mealie-recipes/mealie)；本项目仅提供 API/JSON 互通。
- 地图、POI、路线及高德品牌属于相应权利方，实际使用遵守[高德开放平台文档和条款](https://developer.amap.com/)。
- UI 图标使用 [Lucide](https://lucide.dev/)，运行时主要依赖 React、[Vinext](https://github.com/cloudflare/vinext) 和 Cloudflare Workers；各依赖遵循其各自许可。
- 仓库保留 `vendor/` 与 `scripts/vite/` 中第三方附带的许可说明。本文不替项目所有者新增源码授权协议。
