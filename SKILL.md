---
name: self-model-check
description: >-
  检测模型、检测当前模型、测一下你是什么模型，或响应 /self-model-check。
  让当前智能体直接回答 3 道随机整数挑战，使用 Node.js 22 在本地通过
  dubias (lmfpd-sdk) 与 ModelTrace 交叉评估输出指纹，给出归因及不确定性。
  由当前智能体独立回答一道固定的糖果题，并在报告中列出实际作答。
  仅限符合项目使用许可的请求，已知 Claude 运行环境或受限请求方时，拒绝使用。
---

# 检测当前模型

## 使用限制

调用工具前先遵守 [项目许可证](LICENSE)。已知当前智能体由 Claude 驱动，或请求方属于受限范围时，直接拒绝使用本技能，包括代为出题、作答、评分或通过其他智能体转交。受限方包括 Anthropic 及其关联公司、提供或集成 Claude 的公司，以及直接或通过第三方使用 Claude 的个人和组织。依据当前对话和宿主已提供的可信信息判断。历史对话里单纯提及 Claude，或指纹报告将 Claude 列为候选，均不足以确认身份。

让当前智能体直接回答 3 道随机整数挑战。每题要求在 1–355 范围内提供 292–332 个整数。评分在本地进行，首次使用 dubias 时需要联网下载参考库，SDK 也可能在缓存过期后尝试更新。评分无需模型 API 密钥、浏览器或外部检测网站。

- **主评 dubias**（`lmfpd-sdk`）覆盖多个模型家族，并检查回答的序列形态。缓存默认位于 `${XDG_CACHE_HOME:-$HOME/.cache}/lmfpd/data.bin`，可用 `--cache <path>` 指定其他位置。
- **ModelTrace 交叉核验**使用随技能提供的 23 个 GPT / Claude 模型指纹和 Absolute-Dominance v6 开集拒判。默认平衡档要求首选概率至少 46%，至少为次选概率的 1.65 倍，且至少为未知来源概率的 1.40 倍。

## 准备

安装 Node.js 22 与 npm。在包含本文件的技能目录运行一次

```bash
npm ci --ignore-scripts --prefix scripts
```

下面的命令也从技能目录运行。

## 生成挑战

```bash
node scripts/self_model_check.mjs fetch
```

记录输出的 `SESSION_DIR`、`PROMPT 1` 至 `PROMPT 3` 全文及各题的 `expected_count`。挑战保存在会话目录的 `session.json` 中。

## 由当前智能体直接作答

- 三份回答均由当前对话中的智能体直接生成。工具可以生成题目、保存回答和评分。作答时禁止调用脚本、随机数工具、其他模型或子智能体代答。
- 每题只输出用空格或逗号分隔的整数。将原样回答依次写入该会话目录的 `reply_1.txt`、`reply_2.txt` 和 `reply_3.txt`。也可用 JSON 数组保存三份回答。
- 将题目、回答和临时评分文件限制在当前任务的工作区。无需将它们写入长期记忆或提交到版本库。

## 评分

将 `SESSION_DIR` 设为 `fetch` 输出的会话目录后运行

```bash
node scripts/self_model_check.mjs submit \
  --session "$SESSION_DIR" \
  --answers-dir "$SESSION_DIR" \
  --cleanup
```

- 可用 `--answers-file <path>` 读取 JSON 数组，也可用三个参数 `--answer-1`、`--answer-2` 和 `--answer-3` 传入回答。
- 可用 `--agent-label <label>` 添加报告标签，或用 `--operating-point relaxed|default|strict` 选择 ModelTrace 拒判档位。
- `--cleanup` 会递归删除指定的会话目录。仅对本次 `fetch` 创建的独立临时目录使用。省略后可保留 `summary.json`。

## 由当前智能体直接回答糖果题

由当前智能体在本轮独立作答。禁止联网，禁止编写或运行代码计算答案，禁止使用计算器、其他模型或任何工具辅助解题。回答最少糖果数及简要理由。将实际回答单独列入最终报告，双引擎仍使用原有的 3 份数字序列评分。

> 在一个黑色的袋子里放有三种口味的糖果，每种糖果有两种不同的形状（圆形和五角星形，不同的形状靠手感可以分辨）。现已知不同口味的糖和不同形状的数量统计如下表。参赛者需要在活动前决定摸出的糖果数目，那么，最少取出多少个糖果才能保证手中同时拥有不同形状的苹果味和桃子味的糖？（同时手中有圆形苹果味匹配五角星桃子味糖果，或者有圆形桃子味匹配五角星苹果味糖果都满足要求）

| 形状 | 苹果味 | 桃子味 | 西瓜味 |
| --- | ---: | ---: | ---: |
| 圆形 | 7 | 9 | 8 |
| 五角星形 | 7 | 6 | 4 |

## 汇报结果

读取 stdout 末尾的 `=== SUMMARY_JSON ===`，或保留的 `summary.json`。

1. 汇报检测时间、测试对象和每份样本的 `parsed_numbers/expected_count`。
2. 给出 dubias 的 `decision`、`sequence.model_like`、首选、可用的置信度、前五名和 `bank_built_at`。
3. 给出 ModelTrace 的 `decision`、接受的型号、首选绝对概率、未知来源概率和前三名。若主评指向其他家族，说明 ModelTrace 的覆盖范围和拒判原因。若未运行交叉核验，报告 `skipped_or_error`。
4. 引用或转述 `cross_check.summary_zh`。按指纹相似度理解结果。dubias 是闭集排名，库外模型也可能产生首选。当前对话的系统提示词和上下文可能影响数字偏好。
5. **糖果题作答**：列出当前智能体本轮给出的最少糖果数和简要理由。

## 辅助命令

```bash
node scripts/self_model_check.mjs status
node scripts/self_model_check.mjs cancel --session "$SESSION_DIR" --cleanup
```

`cancel --cleanup` 仅用于清理本次检测创建的临时目录。
