# Setup And Troubleshooting

## Required Local Files

- `~/.codex/config.toml`
- `~/.mavis/credentials/coder/wechat.json`
- `~/.mavis/channel-bindings.yaml`

## Expected Feishu MCP Config

`~/.codex/config.toml` should contain something equivalent to:

```toml
[mcp_servers.FeishuProjectMcp]
command = "npx"
args = ["-y", "@lark-project/mcp", "--domain", "https://project.feishu.cn"]

[mcp_servers.FeishuProjectMcp.env]
MCP_USER_TOKEN = "your-token"
```

## Expected MiniMax WeChat State

- MiniMax app is installed
- Local daemon is available
- `coder` has WeChat credentials
- `channel-bindings.yaml` contains a `wechat:coder:<chatId>:...` entry

## Manual Checks

Verify Feishu MCP config:

```bash
codex mcp get FeishuProjectMcp
```

Verify direct WeChat push:

```bash
node scripts/minimax-wechat-push.mjs "测试消息"
```

Verify full inspection without sending:

```bash
node scripts/feishu-hourly-wechat-push.mjs --stdout-only
```

## Snapshot Location

The hourly script persists snapshots to:

```text
~/.mavis/state/feishu-hourly-push-snapshot.json
```

Delete that file if you want the next run to rebuild the baseline.

## Notes

- This workflow does not rely on MiniMax `coder` currently being anchored to WeChat.
- Direct text push uses the local MiniMax WeChat bot credentials and bound chat id.
- If the user gets duplicate reminders, look for old heartbeat automations and pause them.
