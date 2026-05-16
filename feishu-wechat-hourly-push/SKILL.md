---
name: feishu-wechat-hourly-push
description: Use this skill when the user wants Codex to turn Feishu Project MCP task polling into stable MiniMax WeChat push, especially for hourly inspections, diff-based updates, or Codex cron automation. It is for local setups where FeishuProjectMcp is already configured in ~/.codex/config.toml and MiniMax WeChat bot credentials exist under ~/.mavis.
---

# Feishu WeChat Hourly Push

This skill packages a local workflow for Feishu Project MCP polling, change snapshotting, and stable WeChat delivery through MiniMax.

## When To Use

Use this skill when the user wants any of the following:

- Query Feishu Project work items related to the current user
- Push hourly or periodic updates to WeChat
- Avoid unstable delivery caused by MiniMax `coder` switching between Feishu and WeChat session context
- Create or update a Codex cron automation that runs the local polling script

Do not use this skill for general GitHub publishing, unrelated MiniMax debugging, or generic Feishu project editing without WeChat push requirements.

## What This Skill Assumes

- `FeishuProjectMcp` is configured in `~/.codex/config.toml`
- MiniMax is installed locally
- `~/.mavis/credentials/coder/wechat.json` exists
- `~/.mavis/channel-bindings.yaml` includes a `wechat:coder:...` binding

If setup looks incomplete, read `references/setup.md` before proceeding.

## Core Workflow

1. Validate local prerequisites only as needed.
2. For a direct delivery test, run `scripts/minimax-wechat-push.mjs`.
3. For Feishu polling plus diff push, run `scripts/feishu-hourly-wechat-push.mjs`.
4. If the user wants recurring execution, create or update a Codex `cron` automation that runs the script hourly.
5. Prefer pausing duplicate heartbeat automations so the user does not get both thread replies and WeChat pushes for the same check.

## Scripts

### `scripts/minimax-wechat-push.mjs`

Use for a simple direct WeChat text push.

Examples:

```bash
node scripts/minimax-wechat-push.mjs "本小时无更新"
printf '巡检完成' | node scripts/minimax-wechat-push.mjs --stdin
```

### `scripts/feishu-hourly-wechat-push.mjs`

Use for the full inspection flow:

- query Feishu MCP
- read previous snapshot
- compute diff
- format summary
- push summary to WeChat
- persist new snapshot

Examples:

```bash
node scripts/feishu-hourly-wechat-push.mjs --stdout-only
node scripts/feishu-hourly-wechat-push.mjs
```

## Automation Guidance

When the user asks for hourly push:

- Prefer a `cron` automation
- Recommended RRULE: `FREQ=HOURLY;INTERVAL=1`
- Recommended prompt: run `node /absolute/path/to/scripts/feishu-hourly-wechat-push.mjs` inside the skill workspace

If an older heartbeat automation already handles the same Feishu check, pause it unless the user explicitly wants both channels active.

## Output Expectations

The script should produce short, actionable summaries:

- If there are no changes: `本小时无更新`
- If there are changes: include title, type, priority, current status, and a short follow-up hint

## References

- Read `references/setup.md` when you need installation or troubleshooting details.
