# 拾礼 1.0：Windows、macOS 与 Linux 本地运行

本地入口现在直接运行 `hosted/` 中的界面、聊天导入器、结构化分析流程和报告导出，与线上站点共用实现。Python CLI 保留为兼容入口，不承担新画像功能。

## 启动

安装包含 npm 的 Node.js 22 或更新的受支持版本。在项目目录内：

| 系统 | 启动方法 |
| --- | --- |
| Windows | 双击 `start.bat`，或运行 `node scripts/start-local.mjs` |
| macOS | 在终端执行 `sh start.command`；具有执行权限时也可双击 |
| Linux | 执行 `sh start.sh` |

首次启动按 `hosted/package-lock.json` 安装依赖，需要网络。每次启动都会重新构建界面，以避免混用旧页面和新 Worker。默认只监听 `127.0.0.1:8765`，并尝试打开系统默认浏览器。路径包含中文或空格时不需要改名。

```sh
node scripts/start-local.mjs --port 9876 --no-open
```

端口被占用时换一个端口。依赖已安装时，可加 `--no-install` 禁止自动安装。检查本地构建而不启动服务器：

```sh
node scripts/start-local.mjs --check --no-install
```

API Key 在页面填写，不需要写进启动脚本或源码。聊天文件在浏览器中解析；点击生成并授权后才将所需片段送到所选模型。本站云模型的登录与额度不会由本地程序模拟。本地调用使用自己的 API Key。

关闭终端或按 Ctrl + C 停止服务。旧 Python 服务仍可通过 `python -m wechat_gift_insights serve --open` 启动；Windows 也提供 `start-legacy.bat`。

## HTML 与 PDF 报告

界面导出的独立 HTML 包含全部已接受结论、说话人、日期、消息编号、原文引用、上下文、反证和可用的语义复核信息。页面不依赖外部图片、字体或脚本，可以离线打开。报告是引用证据的汇总，不是聊天全文备份。

用浏览器打开 HTML 后，按 Ctrl + P；macOS 按 ⌘ + P，选择“另存为 PDF”。打印样式为 A4，人物画像另起页。JSON 与 Markdown 适合后续机器处理或编辑；PDF 的具体分页由浏览器打印引擎决定。

## 验证范围

GitHub Actions 配置 Linux、Windows、macOS 三系统，运行 Python 兼容测试、Node 回归测试、构建完整性检查、本地启动检查和 HTTP 运行时检查。运行时检查核对页面资源、健康接口及伪造登录头不能获得 Sites 身份。

CI 的通过结果验证对应系统的 Node 运行路径，并不代替每种浏览器或每台设备的实测。浏览器兼容性应另行记录 Chrome、Edge 与 Safari 的实际验证结果；此文档不宣称已经完成 Safari 实机验收。

本项目读取用户已导出的聊天文件，不直接读取微信数据库，也不需要关闭 macOS SIP 或获取系统权限。
