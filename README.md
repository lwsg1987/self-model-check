# Self Model Check

供 Hermes Agent、Codex 和 Antigravity 使用的模型指纹自测技能。让当前智能体回答三道整数挑战，用 dubias 和 ModelTrace 在本地评分并报告归因、拒判结果及不确定性。

当前智能体还会离线独立回答一道糖果题，并在报告中单列答案和简要理由。双引擎使用三道整数挑战的回答评分。

## 使用限制

本版本禁止 Claude 模型和由 Claude 驱动的智能体使用，也禁止 Anthropic 及其关联公司、提供或集成 Claude 的公司，以及使用 Claude 的个人和组织使用。通过第三方平台使用 Claude 也在限制范围内。完整定义和条件见 [项目许可证](LICENSE)。

## 安装

需要 Node.js 22 与 npm。克隆仓库，并将仓库目录按宿主的技能安装方式放到技能目录中，保留顶层 `SKILL.md` 和 `scripts/`。

```bash
git clone https://github.com/lwsg1987/self-model-check.git
cd self-model-check
npm ci --ignore-scripts --prefix scripts
```

加载技能后，在对话中说「检测模型」。支持斜杠技能的宿主也可通过 `/self-model-check` 调用。完整流程见 [SKILL.md](SKILL.md)。

首次评分需要网络以获取 dubias 参考库。参考库会缓存到本地，过期后 SDK 可能尝试刷新。回答与评分使用本地文件，检测无需配置模型 API 密钥。指纹结果用于比较输出特征，实际模型身份应以服务方提供的可信身份信息为准。

## 许可证与第三方依赖

本版本的项目代码和文档适用 [Self Model Check License](LICENSE)。此前按 MIT 发布的版本适用当时的许可。ModelTrace 评分器与统计指纹库来自 [xqy2006/ModelTrace](https://github.com/xqy2006/ModelTrace/tree/3e0d96665e4597767b8d33d73f83c78642923473)，附有 [上游 MIT 许可证](scripts/vendor/LICENSE) 与 [来源记录](scripts/vendor/modeltrace-provenance.json)。dubias 通过 npm 安装，版本由 [锁文件](scripts/package-lock.json) 固定。
