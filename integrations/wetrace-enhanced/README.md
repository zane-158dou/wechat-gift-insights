# WeTrace Enhanced 内嵌拾礼模型客户端 · 进展快照

这不是 `desktop-exporter/` 的另一个版本。独立导出器把授权文件转换成拾礼输入；本集成直接从 WeTrace 的当前私聊读取，原有聊天浏览、导出菜单仍在。在本仓库保留覆盖层，避免把完整上游、私有运行目录或安装包放进 Git。

## 当前状态

| 组件 | 已实现 / 已验证 | 不代表 |
| --- | --- | --- |
| Go + React | 聊天工具栏「拾礼选礼」，读取所选范围；群聊拒绝，身份冲突保持拦截。仅对有双方独立文本证据的特定 V4 通话结果支持用户显式排除并计数。 | 不是不加区分地忽略方向冲突 |
| 拾礼引擎 | 默认模型模式，复用结构化提取、证据复核、归纳、Markdown 和选礼函数。支持均衡／完整分析、手动愿望、收礼人、预算、场合、风格、意图、到期日、排除项；离线模式需主动选择。 | 离线规则不等于 AI 报告，方向不等于商品报价 |
| 模型网关 | loopback 同源 API 读取本机模型配置；模型／目的地址和授权版本匹配后才转发。配置变化需要重新确认，不向前端提供原始 Key。 | 未替用户验证真实云模型连通性或账单 |
| Windows x64 | WinForms + WebView2 GUI，窗口内运行聊天页，无需留着 cmd 或单开浏览器；本机服务使用动态端口，随窗口退出。150% 缩放实测旧窗口为 DPI unaware/96 DPI，新窗口为 Per-Monitor V2/144 DPI。 | 不是已签名或正式发布的安装程序 |
| macOS | **旧独立导出器**已有 ARM64/Intel 原生构建和包内自检；**本页的内嵌模型客户端**尚无已验证 macOS 宿主、APP 或 DMG。 | 不能拿旧 CI 的绿灯当作新客户端已移植 |

Windows 最近一次端到端验收使用合成会话和本机 OpenAI 兼容测试服务，实际经过 GUI → Go 网关 → extract/audit/synthesis → 报告下载 → 预算推荐；切换到没有候选的收礼人后，手动输入愿望仍能生成建议。另有取消、身份、引用及配置授权检查。未访问真实账号或使用用户的 API Key。

## 恢复源码与复验

基线：[WeTrace fork commit f1ed2d4](https://github.com/zane-158dou/wetrace-enhanced/commit/f1ed2d4993ca3462fb0e07870a9b5cd4b8cb28fb)。引擎：[拾礼 commit da60e25](https://github.com/zane-158dou/wechat-gift-insights/commit/da60e253d7d3fbf295d2dc774c1b4645ce0e51f3)。`snapshot.json` 逐文件记录 LF 源码 SHA-256；`overlay/ui/src/shili/vendor/SOURCE.txt` 列出原版引擎来源。WeTrace 派生文件保留上游 [CC BY-NC-SA 4.0 声明](LICENSE-WeTrace.md)，同步不改变权利范围。

在本目录运行，目标必须是**新建的干净 checkout**：

```sh
git clone https://github.com/zane-158dou/wetrace-enhanced.git wetrace-dev
git -C wetrace-dev checkout --detach f1ed2d4993ca3462fb0e07870a9b5cd4b8cb28fb
python restore.py wetrace-dev
cd wetrace-dev
node --test ui/src/shili/engine.test.mjs ui/src/shili/model-engine.test.mjs
# Go 及相应原生 CGO 工具链须可用
go test -count=1 ./web/export ./web/api ./web
cd ui && npm ci && npm run build
```

Go 服务通过 `go:embed ui/dist` 内嵌前端，必须先构建 UI，再编译后端。Windows 宿主源在 `desktop/windows/`，使用 WebView2 WinForms SDK 和 x64 loader；编译宿主时必须嵌入 `DesktopHost.manifest` 并保留 `.exe.config`，否则 DPI 修复可能失效。源码快照不附运行时 DLL、用户 `.env`、数据库或二进制。

[macOS 状态、验收标准与待办](MACOS.md)
