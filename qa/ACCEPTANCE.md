# 独立 QA：拾礼桌面 beta

结论：**不建议继续分发未经修复的 `665b842` 包**。它确实能运行且 CI 产物真实，但历史 Windows 二进制对合成的矛盾身份输入仍会发布 `ready`。本轮不读私人聊天，不连接真实微信账号，不将合成 fixture、loopback stub、模型替身称为真实联调。验收仅限所列契约和平台；`PASS` 不等于普遍无漏洞。

## 分级

- **Critical**：本轮未证实。
- **High（旧快照不通过，修复进入 QA 源码）**：① WDA 下载未绑定请求账号/任务/会话/日期；错范围 ZIP 可替换目标文件。② WDA 未核对 `messagesExported`、失败下载使用固定 `.partial` 可破坏既有旁文件。③ 双人输入未充分核对出站稳定身份；WDA 导出的账号可能是目录名而非原生 ID，不能直接认定冒名，修复为无法证明就不发画像。④ WeTrace 数值 0/1 方向失效。⑤ Python 可按重名把第三个原生 sender 并入一方。⑥ 图片和文本重号可把回复连到错误消息。⑦ 检查点后的导出清单改变仍可能完成。⑧ 新 SQLite 档案消耗无关同名 journal。⑨ 保存时 `copytree` 将未列入清单的额外文件带出。⑩ 历史分发物许可通知不充分，不能以成功构建替代分发许可审查。具体类别中的多个反例不是不同漏洞数。
- **Medium**：暂存或保存后清理仍有 `ignore_errors=True`，磁盘拒绝删除时不能承诺无明文残留。上游取消端点存在，但本工具只保证本地取消；UI 有提示，未验证上游会停止。当前无凭据/私聊授权的在线联调证据。没有把 these limitations 记作已修复。
- **Low**：旧源码“上游没有文档化取消端点”注释错误，已纠正；测试中有 `ResourceWarning`，不等同于数据丢失。`pass` 命中有异常类或不可靠时间回退，不能单凭 grep 判定为空实现。

## 逐项验收（旧包和修复源码分列在说明中）

| # | 项目 | 结论 | 独立证据与边界 |
|---|---|---|---|
|1|实际启动|PASS|`evidence/windows-launch.json`：下载的 Windows CI EXE 无参数创建可见、可响应窗口，核对映像路径后正常关闭，退出码 0；另实跑 frozen 自检。Mac 的 GUI 初始化只依据原生 CI，未人工操作 Mac。|
|2|WeTrace 原有功能|NOT TESTED|原功能全量未验收。`evidence/wetrace-go.log` 为真实 Go 导出包测试通过，API 包仅编译；`upstream-review.md` 有上游差异基线；浏览、语音和真实账号流程不能据此判 PASS。|
|3|WDA 基于真实 API 契约|PASS|固定上游 router 和 service，与本地账号/targets/创建/轮询/下载及字段逐项比对；`evidence/upstream-review.md`、`wda-red.log`、`wda-green.log`、`scope-red.log`、`scope-green.log`。真实客户端为 NOT TESTED。|
|4|发送者、引用和消息完整性|PASS|**修复源码**合成反例及真实 CLI/网页函数。`identity-findings.md`、`identity-red.log`、`identity-green.log`、`identity-binary.log`。旧 Windows 包 FAIL。上游无清单的完整子集无法判漏导。|
|5|增量、合并、恢复|PASS|修复后独立 SQL 对照、检查点后/发布事务内硬退出、恢复和冲突不覆盖；`incremental-review.md`、`incremental-red.log`、`independent-scale.log`。未模拟物理断电。|
|6|20,000 条以上|PASS|真实文件合成数据：20,000→20,500，仅新增 500；完整重放 0；60,000 行逐条核对。不是实测所有容量/耗时上限。|
|7|拾礼解析器能读|PASS|`cross-endpoint.log`，实际 `convert` 生成文件后用仓库的 production importer 读，不是上传线上或验证大模型语义。|
|8|三平台构建、自检|PASS|**指定历史交付**：`release-audit.json`、`verify_release.py`，重新下载 3 个 Actions ZIP，对 GitHub digest 及包含的本地文件逐一复核，核对 7 个分发文件与 7 条包内自检。新 QA 提交看其自己的 CI，不继承旧包结果。|
|9|模拟是否冒充真实连接|PASS|已审 README/测试/源码：模拟账号、合成数据标明；无真实账号联机成功的证据。真实账号联机本身为 NOT TESTED。|
|10|隐私、许可和授权|BLOCKED|旧版发现实际范围/保存问题，`privacy-red.log`、`scope-red.log`；修复反例见 green 日志。`credential-scan.json` 仅是签名式扫描，并非任意秘密检测。商业再分发、系统签名、公证及相应授权不能由 QA 出具法律担保。|
|11|硬编码、空实现、假进度、异常/重试|FAIL|审查命中及真实重试/取消测试见 `code-triage.txt`、`desktop-full.log`；loopback 端口可配置，进度来自上游计数/检查点，GUI 动画不等于进度完成。仍有静默清理边界（Medium）；没有用全绿断言掩盖。|
|12|Git 对象、提交、分支、PR|PASS|限约定交付：远程 commit/分支/PR 存在；`release-audit.json` 记录 PR 与 CI 的不同 SHA，PR #20 是交付提交的后继。远端未被任何 ref 引用的对象不能用 ls-remote 枚举，未证明整台服务不存在 dangling 对象。本地 dirty/untracked 不等于已上传。|

## 复核入口

原始交付：[commit 665b842](https://github.com/zane-158dou/wechat-gift-insights/commit/665b84253148d0eb5c5bc63e40b73fd40f3ff397) · [PR #20](https://github.com/zane-158dou/wechat-gift-insights/pull/20) · [原生 CI 46796583405](https://github.com/zane-158dou/wechat-gift-insights/actions/runs/46796583405)。旧构建不会因本地修复自动更新。

证据路径均相对本目录 `evidence/`。根目录 `python qa/verify_release.py` 使用只读 `gh` 权限复核原始分发，不发送聊天。安全边界测试只处理临时合成文件；源/冻结、自检/可见窗口、公开源码/真实账号分别记录。
