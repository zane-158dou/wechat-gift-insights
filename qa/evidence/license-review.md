# 发布许可核查（工程检查，不代替法律意见）

检查阶段 7 Intel APP ZIP 的文件目录，没有找到按 LICENSE、LICENCE、NOTICE 或 COPYING 命名的文件；原打包脚本不收集匹配运行时的独立通知。本地查看旧 Windows PyInstaller CArchive，实际包含 CPython、Tcl/Tk、SQLite、OpenSSL、libffi、Microsoft VC 和一组 Universal CRT/API-set 模块。本项目源码、构建工具和随包运行时的授权是三个不同问题。仓库顶层未见项目级 LICENSE，不能据此认定可商业再分发。

修复：构建期收集匹配解释器、Tcl/Tk 和运行时的声明；核对嵌入副本与 release/THIRD-PARTY-NOTICES.txt 逐字节相同；单独分发的未知动态库触发失败。原生 CI 首轮 Windows 冻结因未审核的 API-set DLL 主动失败（[job](https://github.com/zane-158dou/wechat-gift-insights/actions/runs/46802399363/job/143191869727)）。Windows 10/11 x64 修复使用 OS 自带 Universal CRT，不把 SDK 的转发 DLL 混入包。Inno 编译器日志的 non-commercial 标识与 Python/VC 运行时条款不是同一授权；正式商业分发仍需权利人确认。未声称实现了所有静态链接组件的完整 SBOM 或法律审计。
