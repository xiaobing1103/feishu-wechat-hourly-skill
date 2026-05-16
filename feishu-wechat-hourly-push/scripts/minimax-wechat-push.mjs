#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_CREDENTIAL_PATH = path.join(
  os.homedir(),
  '.mavis',
  'credentials',
  'coder',
  'wechat.json',
);
const DEFAULT_BINDINGS_PATH = path.join(os.homedir(), '.mavis', 'channel-bindings.yaml');
const DEFAULT_BASE_URL = 'https://ilinkai.weixin.qq.com';
const DEFAULT_CHANNEL_VERSION = '0.9.0';
const MAX_CHUNK_LENGTH = 900;

function usage() {
  console.log(`Usage:
  node scripts/minimax-wechat-push.mjs [--chat-id <id>] [--stdin] <message>

Examples:
  node scripts/minimax-wechat-push.mjs "本小时无更新"
  printf '巡检完成' | node scripts/minimax-wechat-push.mjs --stdin
`);
}

function parseArgs(argv) {
  const args = [...argv];
  const options = {
    chatId: process.env.MINIMAX_WECHAT_CHAT_ID?.trim() || '',
    useStdin: false,
  };
  const messageParts = [];

  while (args.length > 0) {
    const current = args.shift();
    if (current === '--chat-id') {
      options.chatId = (args.shift() || '').trim();
      continue;
    }
    if (current === '--stdin') {
      options.useStdin = true;
      continue;
    }
    if (current === '-h' || current === '--help') {
      options.help = true;
      continue;
    }
    messageParts.push(current);
  }

  return {
    ...options,
    message: messageParts.join(' ').trim(),
  };
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, 'utf8'));
}

async function resolveChatId(preferredChatId = '') {
  if (preferredChatId) {
    return preferredChatId;
  }

  const bindingsText = await fs.readFile(DEFAULT_BINDINGS_PATH, 'utf8');
  const match = bindingsText.match(/^\s*wechat:coder:([^:]+):/m);
  if (!match) {
    throw new Error(`未在 ${DEFAULT_BINDINGS_PATH} 里找到微信 chatId`);
  }
  return match[1];
}

function generateClientId() {
  return `codex-wx-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

function randomWechatUin() {
  const intValue = crypto.randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(intValue), 'utf8').toString('base64');
}

function buildHeaders(body, token) {
  return {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    Authorization: `Bearer ${token}`,
    'Content-Length': String(Buffer.byteLength(body, 'utf8')),
    'X-WECHAT-UIN': randomWechatUin(),
  };
}

function chunkText(message, chunkLength = MAX_CHUNK_LENGTH) {
  const normalized = message.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return [];
  }

  const chunks = [];
  let remaining = normalized;
  while (remaining.length > chunkLength) {
    let splitAt = remaining.lastIndexOf('\n', chunkLength);
    if (splitAt < Math.floor(chunkLength / 2)) {
      splitAt = chunkLength;
    }
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) {
    chunks.push(remaining);
  }
  return chunks;
}

export async function loadWeChatConfig() {
  const credentialJson = await readJson(DEFAULT_CREDENTIAL_PATH);
  const botToken = credentialJson?.credentials?.botToken?.trim();
  const baseUrl = credentialJson?.credentials?.baseUrl?.trim() || DEFAULT_BASE_URL;
  if (!botToken) {
    throw new Error(`未在 ${DEFAULT_CREDENTIAL_PATH} 里找到 botToken`);
  }
  return { botToken, baseUrl };
}

export async function sendWeChatText(message, options = {}) {
  const text = String(message || '').trim();
  if (!text) {
    throw new Error('发送内容不能为空');
  }

  const { botToken, baseUrl } = await loadWeChatConfig();
  const chatId = await resolveChatId(options.chatId || '');
  const chunks = chunkText(text);
  if (chunks.length === 0) {
    throw new Error('发送内容不能为空');
  }

  const results = [];
  for (const chunk of chunks) {
    const payload = {
      msg: {
        from_user_id: '',
        to_user_id: chatId,
        client_id: generateClientId(),
        message_type: 2,
        message_state: 2,
        item_list: [{ type: 1, text_item: { text: chunk } }],
      },
      base_info: {
        channel_version: DEFAULT_CHANNEL_VERSION,
      },
    };

    const body = JSON.stringify(payload);
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/ilink/bot/sendmessage`, {
      method: 'POST',
      headers: buildHeaders(body, botToken),
      body,
    });
    const rawText = await response.text();
    if (!response.ok) {
      throw new Error(`微信发送失败: HTTP ${response.status} ${rawText}`);
    }

    let parsed = {};
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { rawText };
      }
    }

    results.push({
      chatId,
      clientId: payload.msg.client_id,
      response: parsed,
    });
  }

  return {
    ok: true,
    chatId,
    sent: results.length,
    results,
  };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }

  const stdinMessage = args.useStdin ? await readStdin() : '';
  const message = (args.message || stdinMessage).trim();
  if (!message) {
    usage();
    process.exitCode = 1;
    return;
  }

  const result = await sendWeChatText(message, { chatId: args.chatId });
  console.log(
    JSON.stringify(
      {
        ok: true,
        chatId: result.chatId,
        sent: result.sent,
      },
      null,
      2,
    ),
  );
}

const isCliEntry = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCliEntry) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
