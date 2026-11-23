# 发布流程

目的：每个正式版本都能在 git 里找到确切的代码，线上网站出问题时可以对应到具体提交，需要时也能回到上一个版本。

## 每次发布

1. **统一改版本号**（4 处，`tests/test_version.py` 会检查是否一致）：
   - `pyproject.toml` 的 `version`
   - `wechat_gift_insights/__init__.py` 的 `__version__`
   - `hosted/package.json` 的 `version`
   - `hosted/server.mjs` 的 `APP_VERSION`
2. **写发布说明**：新增 `docs/release-<版本号>.md`，并在 `CHANGELOG.md` 顶部加一段摘要（把「未发布」里的内容移进去）。
3. **验证**：
   ```sh
   python -m unittest discover -s tests
   cd hosted && npm ci && npm test && npm run build && npm run check:build
   ```
4. **合并到 `main` 后打标签**（带说明的标签，名字统一为 `v<版本号>`）：
   ```sh
   git checkout main && git pull
   git tag -a v0.6.0 -m "v0.6.0：一句话摘要"
   git push origin v0.6.0
   ```
5. **（可选）在 GitHub 发布页创建 Release**：选择刚推送的标签，正文粘贴 `CHANGELOG.md` 中这一版的摘要。
6. **部署公开网站**：用标签对应的代码构建，确认 `/api/health` 返回的版本与标签一致。

## 补打已有版本的标签

目前仓库还没有任何标签。已发布的两个版本对应的提交如下，补打一次即可：

```sh
git tag -a v0.4.0 778fd5d -m "v0.4.0：Wetrace 导入稳定性与免费/自定义模型入口"
git tag -a v0.5.0 21efc20 -m "v0.5.0：事件驱动画像、可恢复推理与效果评测"
git push origin v0.4.0 v0.5.0
```

## 版本号怎么定

沿用当前的 `0.x.y`：

- 新功能或行为变化：增加中间位，例如 0.5.0 → 0.6.0；
- 只修 bug、不改功能：增加末位，例如 0.5.0 → 0.5.1。
