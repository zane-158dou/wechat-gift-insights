# Windows x64 内嵌拾礼客户端：构建与验收

## 与旧导出器的区别

本流程恢复 `integrations/wetrace-enhanced/` 下的源码覆盖层并编译新版 Windows 宿主及 Go 服务。不是 `desktop-exporter/` 的 PyInstaller/Inno Setup 工件，也不是旧网页工作台。只提供未经签名的开发 beta，不能据此宣称已完成真实账号、真实云模型或 macOS 验收。

## 前置条件

- Windows x64、Git、Python 3.11+、Node.js 22（含 npm）、Go 1.24+、可用的 x64 GCC/CGO 工具链（例如 MSYS2 UCRT64）。
- .NET Framework 4.8、NuGet CLI、微软 Edge WebView2 Runtime（运行时需已安装）。
- 构建无需私人聊天、模型密钥或本机真实账号。仅运行合成测试。
- 需要访问公共 WeTrace 基线与包管理器；不会读取或修改现有 WeTrace 工作目录。

在 **拾礼仓库根目录**的 PowerShell 执行：

```powershell
git clone https://github.com/zane-158dou/wetrace-enhanced.git wetrace-dev
git -C wetrace-dev checkout --detach f1ed2d4993ca3462fb0e07870a9b5cd4b8cb28fb
python integrations/wetrace-enhanced/restore.py wetrace-dev
& integrations/wetrace-enhanced/build-windows.ps1 -Source wetrace-dev -Output client-build
```

脚本依次运行拾礼 JS 测试、锁文件安装、React 构建、Go 回归测试、Go 服务编译、WebView2 宿主编译，保留 DPI manifest 与 .exe.config，生成独立的 Windows x64 ZIP 和 SHA-256。运行 `WeTrace-Shili-Client.exe` 时选择此前已获授权的 WeTrace 工作目录（不是微信账号目录）。新包没有合成 demo 数据、旧工作目录或账号配置；不要把任何私人工作目录复制到工件中。

## 可选 MSI 安装包

便携 ZIP 可直接解压运行，不需要 MSI。从同一次构建输出的便携目录生成 MSI（需准备 WiX Toolset 3.14 的 `candle.exe` 和 `light.exe`）：

```powershell
& integrations/wetrace-enhanced/build-installer.ps1 `
  -Package client-build/WeTrace-Shili-Client -Output installer-build `
  -WixBin 'C:\path\to\WiX\bin'
```

输出 `WeTrace-Shili-Client-beta-windows-x64.msi` 和对应的 `.sha256`。这仍是未签名的 Windows x64 beta，安装前请核对 SHA-256。MSI 不安装 .NET Framework 4.8 或 Microsoft Edge WebView2 Runtime，运行前须自行安装这两项依赖。

双击 MSI 即可为当前 Windows 用户安装到 `%LOCALAPPDATA%\WeTrace-Shili-Client-Beta`，再从开始菜单启动。退出客户端后可在 Windows「已安装的应用」中卸载；卸载不清理使用时生成的用户数据，也不会修改所选的 WeTrace 工作目录。不支持就地升级，安装另一版 beta 前请先卸载现有 beta。

## CI

[WeTrace 内嵌客户端构建](https://github.com/zane-158dou/wechat-gift-insights/actions/workflows/wetrace-client.yml) 使用 Windows 原生 x64 runner，以固定基线恢复覆盖层。工件命名为 `wetrace-shili-client-windows-x64`，与 `shili-exporter-beta-*` 严格区分。仅在全部编译和测试步骤成功后上传便携包；CI 不生成可选 MSI，Actions 工件存在保留期。

## 验收边界

- 此流程验证源代码恢复、JS/Go 回归、前后端编译和包结构，不替代真实 GUI/模型端到端验收。
- 不分发上游额外的微信接入运行时、账号数据、密钥、配置或语音模型；如相关功能需要独立组件，应按原项目许可与说明另行处理。
- 新版 macOS 宿主及安装包尚未完成；参见 [MACOS.md](MACOS.md)。
- 签名、安装升级、真实账号、真实模型、第三方许可完整核验均为正式发布前单独的门槛。详见 [客户端进展](README.md)。
