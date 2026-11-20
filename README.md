# 微信聊天画像与送礼推荐

这是一个本地 Python 项目。它把用户提供的微信聊天导出转成结构化消息，分别整理本人和对方的偏好、情绪表达与沟通风格，再结合生日、节日、预算等条件匹配淘宝、天猫商品。每条自动提取的线索可通过消息编号和引文追溯。

## 快速运行

在仓库目录使用 Python 3.10 或更新版本。运行合成示例无需依赖或 API 密钥。

```sh
python -m wechat_gift_insights analyze examples/birthday-chat.txt --occasion "生日" --budget 300 --style "实用" --format markdown
python -m wechat_gift_insights structure examples/birthday-chat.txt --output structured.json
python -m unittest discover -s tests -v
```

示例中，对方想买便携磨豆机，已经有手冲壶，并明确不喜欢浓香香薰。报告优先给出「便携磨豆机」的选品词，并附上对应聊天片段。默认输出 JSON，供应用读取。加上 `--format markdown` 可生成阅读报告。

也可以通过 `python -m pip install .` 安装，再用 `wechat-gift-insights` 命令或从 Python 导入。运行时只有标准库依赖。

## 导入和确认画像

一次输入一个双人私聊。支持以下 UTF-8 格式。

| 来源 | 支持的格式 |
| --- | --- |
| 粘贴文本 | `我: 正文`、`小满：正文`，可带 `[2026-11-03 20:10]`，也支持「时间＋昵称」单独一行后跟正文 |
| WeTrace 网页归档 | 单会话导出的 JSON 或 CSV |
| WeTrace 本机导出 | 单会话 TXT、JSON、CSV |
| WeFlow | 单会话 JSON，识别 `isSend` 和 `formattedTime` |
| 本工具的输出 | `structure` 产生的 JSON 可再次传给 `analyze` |

带发送方向的导出使用文件里的标记。其他格式默认把「我」视为本人。姓名不同可设置 `--self-name "阿禾" --partner-name "小满"`。带时间的 TXT 使用统一的消息头，可用空的 `[]` 表示某一条时间缺失。时间缺失时保持空值，保留输入顺序。JSON 中的 `source_row` 是消息在原列表中的位置，TXT / CSV 中则是起始行号。

报告将偏好标记为本人表达、待确认或用户确认。彼此冲突且无法判断顺序的线索会保留两边的依据。沟通意图、情绪与表达风格基于所选文字，表示在该样本中观察到的线索。互动统计记录各周消息量、发言切换和八小时内相邻跨角色消息的时间间隔。

可用 `--edits data/profile-edits.json` 更正偏好。角色为 `self` 或 `partner`，类型为 `want`、`like`、`avoid`、`owns`。对同一线索先移除旧判断，再添加确认后的条目。

```json
[
  {"role": "partner", "action": "remove", "kind": "like", "label": "手冲咖啡"},
  {"role": "partner", "action": "add", "kind": "want", "label": "陶瓷咖啡杯"}
]
```

## 匹配淘宝与天猫商品

将团队人工核验、或由获授权商品接口取得的商品保存为 `data/catalog.json`。下方只示范格式，ID 和价格均为虚构。使用时换成实际详情页、参考价和可核验的信息。

```json
{
  "products": [
    {
      "name": "旅行便携磨豆机",
      "platform": "天猫",
      "url": "https://detail.tmall.com/item.htm?id=1001",
      "price_cny": 198,
      "shop": "示例店铺",
      "tags": ["便携磨豆机", "手冲咖啡"],
      "occasions": ["生日", "纪念日"],
      "styles": ["实用", "庆祝"],
      "available": true,
      "estimated_delivery": "2026-11-24",
      "verified_on": "2026-11-20"
    }
  ]
}
```

```sh
python -m wechat_gift_insights analyze examples/birthday-chat.txt --occasion "生日" --budget 300 --deliver-by 2026-11-26 --style "实用" --intent "庆祝" --exclude "二手" --catalog data/catalog.json --format markdown
```

商品链接从目录取得。系统识别淘宝、天猫的 HTTPS 详情页及数字商品 ID。预算、送达日期、用户排除词、明确不喜欢和已拥有的商品会参与过滤。已有送达要求时，仅纳入目录中有预计送达日期且满足条件的商品。场合标签非空时按场合匹配。送礼方式和想表达的心意用于匹配目录的 `styles` 标签。目录没有可匹配商品时，报告给出可复制的选品词。下单前请在商品页核对最终价格、库存和配送信息。

## 可选模型与数据处理

默认在本机运行，使用中文规则提取日常表达。模型模式在该结果上补充可核验的语义线索，支持 Chat Completions 兼容端点。例子使用已在本机启动的模型服务，替换成你的模型名。

```sh
python -m wechat_gift_insights analyze examples/birthday-chat.txt --model "your-local-model" --model-url http://127.0.0.1:11434/v1/chat/completions
```

远程模型需要 HTTPS 和 `--allow-remote`，使用 `WGI_MODEL_KEY` 环境变量传递密钥。启用后会把最近分批选择的脱敏消息发到指定服务。模型线索必须引用本批次的原文，且保持待确认状态。需要将其中一条用于选品时，可通过 `--edits` 确认。结果注明语义分析覆盖量及失败批次数。

导入会移除可识别的手机号、邮箱、证件号码、网址、常见微信号和可匹配昵称。脱敏是基础处理，调用远端模型前应确认聊天参与方同意，并从输入中去掉不必要的地址及其他敏感内容。可先运行 `structure` 预览。结果含证据片段，保存请使用本地 `data/` 或 `reports/` 目录。CLI 默认为终端输出，须显式指定 `--output` 才保存文件。

## Python 接口

```python
from wechat_gift_insights import GiftRequest, analyze, load_catalog, load_chat

chat = load_chat("data/wechat.csv", self_name="阿禾", partner_name="小满")
report = analyze(chat, gift=GiftRequest("生日", 300, style="实用"),
                 catalog=load_catalog("data/catalog.json"))
for product in report["gifts"]["products"]:
    print(product["name"], product["url"])
```

## 上游参考

本仓库的代码、测试和样例独立编写。功能梳理参考了以下上游的对应版本。

| 项目 | 参考思路 | 查阅版本的许可状态 |
| --- | --- | --- |
| Chat2Profile | 偏好和愿望提取、证据追溯、偏好变化以及选礼信号 | README 标注 MIT，查阅提交未见独立 LICENSE。[源仓库](https://github.com/shuweiran/chat2profile/tree/f6cac87a170f83ae8129f666df88f29c149ba444) |
| Chat Dynamics Analyzer | 时间分段、对话统计和模型分批分析 | MIT。[源仓库](https://github.com/Farhan-ux/chat-dynamics-analyzer/tree/b67d2640653e12eb2bc902b4ed7cd195a827ca9b) |
| WechatVibe | 基于消息证据的情绪、意图和表达样式观察 | Apache-2.0。[源仓库](https://github.com/tswawa/WechatVibe/tree/010cede96ada9ab396236811ddcb6c64b751849b) |
