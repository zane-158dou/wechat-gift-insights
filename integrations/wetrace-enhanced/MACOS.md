# macOS 交接：独立导出器 ≠ WeTrace 内嵌模型客户端

## 已完成：独立导出器（Python/Tk）

- [x] macOS 15 Apple Silicon 与 Intel runner 真机构建，分别产出 `.app.zip` 及 `.dmg`；在各自原生架构解压 APP／只读挂载 DMG 后运行包内自检。工件与日志见 [QA 后构建 #46803468862](https://github.com/zane-158dou/wechat-gift-insights/actions/runs/46803468862)，[QA PR #21](https://github.com/zane-158dou/wechat-gift-insights/pull/21) 已合并。
- [x] [早期阶段 7 构建 #46796583405](https://github.com/zane-158dou/wechat-gift-insights/actions/runs/46796583405) 仅作历史证据，不作为 QA 修复版或内嵌客户端。旧包为 beta，没有 Developer ID 签名／Apple 公证证据。Actions 工件有保留期，链接不保证永久下载。

## 未完成：WeTrace 内嵌拾礼模型客户端

可复用的是 React 聊天面板、拾礼 JS 引擎、Go 模型网关和合成测试。当前宿主是 Windows WinForms/WebView2，不能改后缀作为 macOS APP。本轮未在 Mac 上构建或启动新客户端。

| 优先级 | 待办 | 完成的可验证条件 |
| --- | --- | --- |
| P0 | 梳理 WeTrace fork 的 Darwin/CGO 可编译边界 | ARM64 和 x86_64 分别编译；区分 Windows 专属依赖与可移植功能。无上游支持的能力在界面明确不可用，不假设可访问真实账号。 |
| P0 | 增加 macOS 原生宿主（例如 AppKit + WKWebView） | 双击出现独立窗口；启动自己的 127.0.0.1 动态端口服务，就绪后加载；关闭回收子进程；旧实例不受影响。正确处理 macOS 工作目录、权限及 Retina/跨屏缩放。 |
| P0 | 移植配置、授权、报告下载 | Key 不写日志、不嵌入包；未同意发送时模型调用数为零；模型或端点变化后重新确认；支持取消与 Markdown 下载。 |
| P1 | 双架构端到端回归 | 两台原生 runner 以合成数据库从会话列表点击到选礼；覆盖提取／审计／综合、引用隔离、手填愿望、预算/避开筛选、配置未启用和失败状态。测试服务与真实云模型联调单列。 |
| P1 | 为**新客户端**配置原生打包 CI | 同一提交分别产出 ARM64、Intel 的 `.app.zip`、DMG；检查 `lipo -archs`、运行解压和挂载副本、自检、SHA-256 与第三方通知；公开对应 commit/run/job 证据。不复用旧导出器工件名。 |
| 发布门槛 | 签名、公证、授权与真机验收 | 未完成 Developer ID 签名和公证前标记 beta；独立验证首次启动/升级/授权提示。商业分发前确认 WeTrace 派生源码、运行时与工具的许可。真实账号验收需另行授权。 |

**判定原则：**只有新客户端的两个原生架构均有产物和上述验收证据，才能标为“macOS 内嵌模型客户端已交付”。
