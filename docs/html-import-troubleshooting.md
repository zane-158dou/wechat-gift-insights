# HTML 聊天导入与发送者归属

识别出“候选消息”不等于识别出发言人。部分 HTML 只保存视觉布局，或把数据藏在 JavaScript 中。系统不能仅凭文件名、聊天标题、消息顺序或者正文猜测谁是“我”。

## 当前支持的 HTML 信息

- 消息元素带 `data-sender="我"` 或 `data-sender="对方"`。
- 元素带 `data-is-self="1/0"`、`data-is-send="1/0"`、`data-direction="outgoing/incoming"`、`data-role="self/partner"`。
- 常见气泡类：`message sent/received`、`message outgoing/incoming`、`message right/left` 等。不同导出工具的左右方向可能不同，预览时必须逐条核对。
- sender/content 等类名明确的消息块，或包含发送者和正文列的聊天表格。

示例（虚构）：

```html
<div class="message sent"><span class="content">我喜欢手写卡片</span></div>
<div class="message received"><span class="content">我想买便携磨豆机</span></div>
```

## 错误排查

1. 首选导出工具提供的 CSV/JSON（**包括** `sender`、`isSend` 或 `isSelf`），不要仅把 HTML 更改扩展名。
2. 仅填写聊天双方昵称不能给缺少方向信息的每条消息补上归属，程序会明确显示无归属的消息数量。
3. 只有 HTML 时，可提供两段**去掉消息正文、账号、地址等隐私**的消息 HTML 标签结构，以便按导出工具格式增加解析适配。
4. 程序不会执行网页中的脚本。若聊天都藏在 `<script>` 内，请尝试从原始导出工具获取 CSV/JSON。
5. 如果全部消息只被识别为一方，程序会停止生成双方画像，避免造成错误的报告。

修复代码合并到 GitHub 后，还需要重新发布 Sites 网站；仓库提交不意味着线上页面立即更新。
