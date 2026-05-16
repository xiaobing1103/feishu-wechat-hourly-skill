# Feishu WeChat Hourly Skill

把“飞书项目 MCP 轮询 + MiniMax 微信直推 + Codex 每小时自动化”封装成一个可复用的 Codex skill。

## 能力

- 查询当前登录飞书项目账号名下的需求、缺陷、任务
- 对比上次快照，只推送新增项、状态变化、字段变化和移出项
- 通过本机 MiniMax 微信机器人稳定直推，不依赖 `coder` 当前会话停在哪个 IM 渠道
- 适合配合 Codex `cron` 自动化每小时执行

## 仓库结构

```text
feishu-wechat-hourly-skill/
├── README.md
└── feishu-wechat-hourly-push/
    ├── SKILL.md
    ├── agents/openai.yaml
    ├── references/setup.md
    └── scripts/
        ├── feishu-hourly-wechat-push.mjs
        └── minimax-wechat-push.mjs
```

## 安装

1. 克隆仓库到本机。
2. 把技能目录复制或软链到 `~/.codex/skills/feishu-wechat-hourly-push`。

示例：

```bash
mkdir -p ~/.codex/skills
ln -s /path/to/feishu-wechat-hourly-skill/feishu-wechat-hourly-push ~/.codex/skills/feishu-wechat-hourly-push
```

## 前置条件

1. `~/.codex/config.toml` 里已经配置 `FeishuProjectMcp`
2. 本机 MiniMax 已安装并且微信机器人已绑定
3. `~/.mavis/credentials/coder/wechat.json` 存在
4. `~/.mavis/channel-bindings.yaml` 里能找到 `wechat:coder:...`

更完整的检查项见 [feishu-wechat-hourly-push/references/setup.md](./feishu-wechat-hourly-push/references/setup.md)。

## 手动测试

直接发一条微信：

```bash
node ./feishu-wechat-hourly-push/scripts/minimax-wechat-push.mjs "本小时无更新"
```

只看飞书摘要，不推送：

```bash
node ./feishu-wechat-hourly-push/scripts/feishu-hourly-wechat-push.mjs --stdout-only
```

真正执行一次飞书查询并推微信：

```bash
node ./feishu-wechat-hourly-push/scripts/feishu-hourly-wechat-push.mjs
```

## 在 Codex 里使用

把 skill 安装好后，可以直接对 Codex 说：

```text
Use $feishu-wechat-hourly-push to set up hourly Feishu polling and WeChat push for me.
```

或者中文：

```text
使用 $feishu-wechat-hourly-push 帮我检查飞书项目任务，并创建每小时微信推送自动化。
```

## 推荐自动化

推荐使用 Codex `cron` 自动化，而不是线程 heartbeat。

建议执行命令：

```bash
node /absolute/path/to/feishu-wechat-hourly-push/scripts/feishu-hourly-wechat-push.mjs
```
