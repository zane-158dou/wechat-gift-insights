# 版本记录

每个版本一到两行摘要。详细说明见对应的发布文档。版本号同时用于 Python 包、公开网站和 git 标签（`v<版本号>`）；发布步骤见 [docs/release-process.md](docs/release-process.md)。

## 未发布

- 新增本版本记录、发布流程说明和版本号一致性测试。

## [0.5.0] - 2026-11-23

公开网站的人物画像改为从「事件」开始归纳，并加入反证与待核实限制；免费模型先做短任务预检，分析时流式显示进度，失败片段可拆小重试；新增 25 个虚构标准场景的效果评测。Python 本地版只同步了版本号和说明。合并了 PR #1 的导入修复。详见 [docs/release-0.5.0.md](docs/release-0.5.0.md)。

提交：`21efc20`

## [0.4.0] - 2026-11-23

支持 Wetrace ZIP / JSON 和完整的微迹 HTML 导入，提升大文件稳定性；改进模型失败后的恢复；免费入口和自定义入口分开。详见 [docs/release-0.4.0.md](docs/release-0.4.0.md)。

提交：`778fd5d`

## 0.4.0 之后、0.5.0 之前

- PR #1（`6d69799`）：修复混合时间格式导致消息被静默并入、昵称脱敏误伤正文、不补零时间被丢弃、「奶茶」被匹配为茶类方向，以及 CLI 文案和版本号问题。

[0.5.0]: https://github.com/zane-158dou/wechat-gift-insights/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/zane-158dou/wechat-gift-insights/releases/tag/v0.4.0
