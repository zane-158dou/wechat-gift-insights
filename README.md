# 拾礼 Shili · 微信聊天画像与送礼助手

> Desktop-first · 以双方授权的聊天为依据，从聊天中的愿望、喜好和限制出发，为收礼人提供可解释的送礼建议。

**当前主产品：WeTrace Enhanced 内嵌拾礼客户端（Windows x64 beta）。** 原网页工作台、独立文件导出器和 Python CLI 保留作为兼容工具，而不是新版客户端的替代品。

[客户端源码与恢复说明](integrations/wetrace-enhanced/README.md) · [Windows 构建说明](integrations/wetrace-enhanced/WINDOWS.md) · [macOS 移植状态](integrations/wetrace-enhanced/MACOS.md) · [构建与下载](https://github.com/zane-158dou/wechat-gift-insights/actions) · [历史版本](CHANGELOG.md)

## 产品体验

1. 在本机打开已获授权的双人聊天，确认双方身份和需要分析的时间范围。
2. 选择均衡或完整阅读；使用模型前明确确认服务商、端点、模型及数据发送范围。
3. 分别生成两个人的画像：愿望、兴趣、已有物品、禁忌、沟通与行为倾向。区分明确表达、推断、过往状态、冲突和未知，保留原话与反证。
4. 选择收礼人，补充场合、预算、风格、截止日期、送礼动机和排除项；根据已核对的线索给出推荐方向。真实商品价格、库存与订单必须另行核实。
5. 在同一客户端查看报告并主动导出。修改送礼条件不必重新分析整段聊天。

模型输出不是心理诊断；关键词规则仅用于待确认线索，不能当作已验证的个人偏好。

## 当前平台与交付状态

| 组件 | 状态 | 如何取得 |
| --- | --- | --- |
| Windows x64 内嵌客户端 | 已有本地 GUI 与合成端到端验收记录；新版自动编译、打包仍须以对应 CI 结果为准 | [构建说明](integrations/wetrace-enhanced/WINDOWS.md) |
| macOS ARM64 / Intel 内嵌客户端 | 移植未完成，暂无已验证 APP / DMG | [移植计划](integrations/wetrace-enhanced/MACOS.md) |
| Windows / macOS 独立导出器 | 历史 beta，独立程序，不含新版内嵌工作台 | [导出器](desktop-exporter/README.md) |
| 网页工作台及 Python CLI | 兼容入口 | [旧版完整说明](README-legacy.md) |

新版 Windows 源码恢复采用固定的 WeTrace 基线提交及 SHA-256 覆盖层清单；不将私人运行目录、聊天文件、模型密钥或数据库放入 Git。

## 技术架构

```text
Windows 桌面窗口（WinForms / WebView2）
    │
    └─ 127.0.0.1 动态端口（Go 服务）
         ├─ 已授权的本机会话浏览
         ├─ React 拾礼选礼面板
         ├─ 双人事件提取 → 证据审计 → 结构化归纳
         ├─ 模型网关（用户明确授权后调用）
         └─ 报告与选礼：条件过滤、证据追踪、手动补充
```

| 目录 | 职责 |
| --- | --- |
| `integrations/wetrace-enhanced/overlay/` | 新客户端 Go / React / Windows 宿主源码覆盖层 |
| `integrations/wetrace-enhanced/snapshot.json` | 上游基线和逐文件 SHA-256 |
| `integrations/wetrace-enhanced/restore.py` | 在干净的固定 checkout 上恢复覆盖层 |
| `integrations/wetrace-enhanced/build-windows.ps1` | Windows x64 可复现构建脚本 |
| `desktop-exporter/` | 兼容的独立授权文件导出器 |
| `hosted/` | 原网页工作台和结构化分析引擎 |
| `wechat_gift_insights/` | 原 Python CLI / 本机服务 |
| `tests/`、`eval/` | 历史实现和共享引擎回归、合成评测 |
| `.github/workflows/` | 分离的新版客户端、旧导出器和共享引擎验证流程 |

## 开发、构建与验证

新版 Windows 客户端以 Go、Node.js 和 .NET Framework 4.8 为构建依赖，遵循[独立构建说明](integrations/wetrace-enhanced/WINDOWS.md)。GitHub Actions 编译产物应与提交、目标架构、测试结果一一对应；未成功运行的工作流不算交付，旧导出器工件也不算新客户端安装包。

如需运行旧网页或 Python 版本，请查阅 [README-legacy.md](README-legacy.md)。当前网页站点仅为旧版体验入口，不能代表新客户端进度。

## 隐私、授权与许可

- 仅处理本人账号或已获得明确授权的聊天；不将真实聊天、数据库密钥或 API Key 提交至仓库、测试工件或日志。
- 模型分析不是完全离线：用户明确选择并授权远程模型后，所选数据将发送给对应服务商；离线规则模式须主动选择。
- 现有 Windows 客户端 beta 未证明已经签名、公证或适用于商业分发。WeTrace 派生部分遵循 [CC BY-NC-SA 4.0](integrations/wetrace-enhanced/LICENSE-WeTrace.md)，商业使用前需确认授权；第三方 SDK 和运行时各自适用相应许可。

