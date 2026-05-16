#!/usr/bin/env node

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { sendWeChatText } from './minimax-wechat-push.mjs';

const HOME = os.homedir();
const CODEX_CONFIG_PATH = path.join(HOME, '.codex', 'config.toml');
const DEFAULT_PROJECT_KEY = process.env.FEISHU_PROJECT_KEY?.trim() || '69c26db0274bfe39b02595d4';
const DEFAULT_PROJECT_NAME = process.env.FEISHU_PROJECT_NAME?.trim() || '天码智芯Saas';
const SNAPSHOT_PATH = path.join(HOME, '.mavis', 'state', 'feishu-hourly-push-snapshot.json');
const MAX_FEED_ITEMS = 12;
const TYPE_SORT = { 需求: 0, 缺陷: 1, 任务: 2 };
const PRIORITY_SORT = { P0: 0, P1: 1, P2: 2, P3: 3, P4: 4, '-': 9, '': 9 };

const WORK_ITEM_QUERIES = [
  {
    tableName: 'story',
    typeLabel: '需求',
    statusField: '需求状态',
    fields: ['工作项id', '名称', '优先级', '需求状态', '当前负责人'],
  },
  {
    tableName: 'issue',
    typeLabel: '缺陷',
    statusField: '状态',
    fields: ['工作项id', '名称', '优先级', '状态', '当前负责人'],
  },
  {
    tableName: 'sub_task',
    typeLabel: '任务',
    statusField: '状态',
    fields: ['工作项id', '名称', '状态', '当前负责人'],
  },
];

function usage() {
  console.log(`Usage:
  node scripts/feishu-hourly-wechat-push.mjs [--dry-run] [--stdout-only]

Behavior:
  - 查询与你当前账号相关的飞书需求 / 缺陷 / 任务
  - 对比上次快照，生成“新增 / 状态变化 / 其他变化 / 已移出”摘要
  - 默认通过 MiniMax 微信机器人直接推送
`);
}

function parseArgs(argv) {
  const options = {
    dryRun: false,
    stdoutOnly: false,
  };

  for (const arg of argv) {
    if (arg === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (arg === '--stdout-only') {
      options.stdoutOnly = true;
      continue;
    }
    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
  }

  return options;
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readText(filePath) {
  return fs.readFile(filePath, 'utf8');
}

function extractTomlString(content, pattern, label) {
  const match = content.match(pattern);
  if (!match?.[1]) {
    throw new Error(`未能从 ${CODEX_CONFIG_PATH} 读取 ${label}`);
  }
  return match[1];
}

async function loadFeishuConfig() {
  const configToml = await readText(CODEX_CONFIG_PATH);
  const token = process.env.MCP_USER_TOKEN?.trim()
    || extractTomlString(
      configToml,
      /\[mcp_servers\.FeishuProjectMcp\.env\][\s\S]*?MCP_USER_TOKEN\s*=\s*"([^"]+)"/,
      'MCP_USER_TOKEN',
    );
  const domain = extractTomlString(
    configToml,
    /\[mcp_servers\.FeishuProjectMcp\][\s\S]*?args\s*=\s*\[[^\]]*"--domain"\s*,\s*"([^"]+)"/,
    'FeishuProjectMcp domain',
  );
  return { token, domain };
}

async function findNodeModulePackage(packageName) {
  const npxRoot = path.join(HOME, '.npm', '_npx');
  if (!(await fileExists(npxRoot))) {
    return null;
  }

  const candidates = await fs.readdir(npxRoot, { withFileTypes: true });
  const matches = [];
  for (const entry of candidates) {
    if (!entry.isDirectory()) {
      continue;
    }
    const packageRoot = path.join(npxRoot, entry.name, 'node_modules', ...packageName.split('/'));
    const packageJsonPath = path.join(packageRoot, 'package.json');
    if (!(await fileExists(packageJsonPath))) {
      continue;
    }

    const stat = await fs.stat(packageJsonPath);
    matches.push({ packageRoot, mtimeMs: stat.mtimeMs });
  }

  matches.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matches[0]?.packageRoot || null;
}

async function loadMcpSdkModules() {
  const larkPackageRoot = await findNodeModulePackage('@lark-project/mcp');
  const sdkPackageRoot = await findNodeModulePackage('@modelcontextprotocol/sdk');
  if (!larkPackageRoot || !sdkPackageRoot) {
    throw new Error('本机未找到已缓存的 Feishu MCP / MCP SDK 包，请先执行一次 `npx -y @lark-project/mcp --help` 预热');
  }

  const sdkClientModule = await import(
    pathToFileURL(path.join(sdkPackageRoot, 'dist', 'esm', 'client', 'index.js')).href,
  );
  const sdkStdioModule = await import(
    pathToFileURL(path.join(sdkPackageRoot, 'dist', 'esm', 'client', 'stdio.js')).href,
  );
  const sdkTypesModule = await import(
    pathToFileURL(path.join(sdkPackageRoot, 'dist', 'esm', 'types.js')).href,
  );

  return {
    larkEntry: path.join(larkPackageRoot, 'dist', 'index.js'),
    Client: sdkClientModule.Client,
    StdioClientTransport: sdkStdioModule.StdioClientTransport,
    CallToolResultSchema: sdkTypesModule.CallToolResultSchema,
  };
}

function getToolText(result) {
  const textBlock = result?.content?.find((item) => item?.type === 'text');
  return textBlock?.text?.trim() || '';
}

async function withMcpClient(callback) {
  const { token, domain } = await loadFeishuConfig();
  const { larkEntry, Client, StdioClientTransport, CallToolResultSchema } = await loadMcpSdkModules();
  const client = new Client({ name: 'codex-feishu-hourly-push', version: '1.0.0' }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: 'node',
    args: [larkEntry, '--domain', domain],
    env: { MCP_USER_TOKEN: token },
    cwd: HOME,
    stderr: 'pipe',
  });

  client.onerror = () => {};

  await client.connect(transport);
  const callTool = async (name, args) => {
    const result = await client.request(
      {
        method: 'tools/call',
        params: {
          name,
          arguments: args,
        },
      },
      CallToolResultSchema,
    );

    if (result.isError) {
      throw new Error(getToolText(result) || `${name} 调用失败`);
    }

    const payloadText = getToolText(result);
    if (!payloadText) {
      return null;
    }

    try {
      return JSON.parse(payloadText);
    } catch {
      return payloadText;
    }
  };

  try {
    return await callback({ callTool });
  } finally {
    await transport.close();
  }
}

function normalizeFieldValue(field) {
  const valueType = field?.value_type;
  const value = field?.value || {};
  if (valueType === 'long_value') {
    return value.long_value;
  }
  if (valueType === 'string_value') {
    return value.string_value || '';
  }
  if (valueType === 'key_label_value') {
    return value.key_label_value?.label || value.key_label_value?.key || '';
  }
  if (valueType === 'key_label_value_list') {
    return (value.key_label_value_list || []).map((item) => item.label || item.key).filter(Boolean);
  }
  if (valueType === 'user_value_list') {
    return (value.user_value_list || [])
      .map((item) => item.name_cn || item.name_en || item.email || item.user_key)
      .filter(Boolean);
  }
  return value;
}

function parseMqlRows(payload, query) {
  const rows = payload?.data?.['1'] || [];
  return rows
    .map((row) => {
      const record = {};
      for (const field of row.moql_field_list || []) {
        record[field.name] = normalizeFieldValue(field);
      }

      return {
        id: String(record['工作项id']),
        title: String(record['名称'] || '').trim(),
        typeLabel: query.typeLabel,
        priority: String(record['优先级'] || '-').trim() || '-',
        status: Array.isArray(record[query.statusField])
          ? String(record[query.statusField][0] || '').trim()
          : String(record[query.statusField] || '').trim(),
        assignees: Array.isArray(record['当前负责人']) ? record['当前负责人'] : [],
      };
    })
    .filter((item) => item.id && item.title);
}

async function fetchCurrentItems() {
  return withMcpClient(async ({ callTool }) => {
    const projectInfo = await callTool('search_project_info', {
      project_key: DEFAULT_PROJECT_KEY,
      page_num: 1,
    });
    const projectName = projectInfo?.projects?.[0]?.name || DEFAULT_PROJECT_NAME;

    const results = [];
    for (const query of WORK_ITEM_QUERIES) {
      const selectedFields = query.fields.map((field) => `\`${field}\``).join(', ');
      const mql = `SELECT ${selectedFields} FROM \`${projectName}\`.\`${query.tableName}\` WHERE array_contains(\`当前负责人\`, current_login_user()) LIMIT 500`;
      const response = await callTool('search_by_mql', {
        project_key: DEFAULT_PROJECT_KEY,
        mql,
      });
      results.push(...parseMqlRows(response, query));
    }

    return {
      projectName,
      items: sortItems(results),
    };
  });
}

function sortItems(items) {
  return [...items].sort((left, right) => {
    const typeDelta = (TYPE_SORT[left.typeLabel] ?? 99) - (TYPE_SORT[right.typeLabel] ?? 99);
    if (typeDelta !== 0) {
      return typeDelta;
    }
    const priorityDelta = (PRIORITY_SORT[left.priority] ?? 99) - (PRIORITY_SORT[right.priority] ?? 99);
    if (priorityDelta !== 0) {
      return priorityDelta;
    }
    return left.title.localeCompare(right.title, 'zh-Hans-CN');
  });
}

async function loadSnapshot() {
  if (!(await fileExists(SNAPSHOT_PATH))) {
    return null;
  }
  return JSON.parse(await readText(SNAPSHOT_PATH));
}

async function saveSnapshot(snapshot) {
  await fs.mkdir(path.dirname(SNAPSHOT_PATH), { recursive: true });
  await fs.writeFile(SNAPSHOT_PATH, JSON.stringify(snapshot, null, 2));
}

function buildSnapshot(items, projectName) {
  const byId = {};
  for (const item of items) {
    byId[item.id] = item;
  }
  return {
    generatedAt: new Date().toISOString(),
    projectKey: DEFAULT_PROJECT_KEY,
    projectName,
    items: byId,
  };
}

function assigneesEqual(left = [], right = []) {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((value, index) => value === right[index]);
}

function diffSnapshots(previousSnapshot, currentItems) {
  if (!previousSnapshot) {
    return {
      firstRun: true,
      added: sortItems(currentItems),
      statusChanged: [],
      otherChanged: [],
      removed: [],
    };
  }

  const previousItems = previousSnapshot.items || {};
  const currentMap = Object.fromEntries(currentItems.map((item) => [item.id, item]));
  const added = [];
  const statusChanged = [];
  const otherChanged = [];
  const removed = [];

  for (const item of currentItems) {
    const previous = previousItems[item.id];
    if (!previous) {
      added.push(item);
      continue;
    }

    const changedFields = [];
    if (previous.status !== item.status) {
      changedFields.push('status');
    }
    if (previous.priority !== item.priority) {
      changedFields.push('priority');
    }
    if (previous.title !== item.title) {
      changedFields.push('title');
    }
    if (!assigneesEqual(previous.assignees || [], item.assignees || [])) {
      changedFields.push('assignees');
    }

    if (changedFields.includes('status')) {
      statusChanged.push({ ...item, previousStatus: previous.status || '-', changedFields });
      continue;
    }
    if (changedFields.length > 0) {
      otherChanged.push({ ...item, changedFields });
    }
  }

  for (const previous of Object.values(previousItems)) {
    if (!currentMap[previous.id]) {
      removed.push(previous);
    }
  }

  return {
    firstRun: false,
    added: sortItems(added),
    statusChanged: sortItems(statusChanged),
    otherChanged: sortItems(otherChanged),
    removed: sortItems(removed),
  };
}

function buildActionHint(item, changeKind) {
  if (changeKind === 'removed') {
    return '已不在“当前负责人包含我”的列表里，确认是否已转交、关闭或被移出。';
  }

  const status = item.status || '';
  if (item.typeLabel === '需求') {
    if (status.includes('待排期')) {
      return '建议先确认排期、依赖和具体交付窗口。';
    }
    if (status.includes('待上线')) {
      return '建议核对上线窗口、验收条件和回滚预案。';
    }
    if (status.includes('进行') || status.includes('开发')) {
      return '建议确认当前阻塞点，并推进到下一个明确里程碑。';
    }
  }

  if (item.typeLabel === '缺陷') {
    if (status.includes('待处理') || status.includes('待修复')) {
      return '建议先确认复现范围、影响面和修复责任人。';
    }
    if (status.includes('待验证') || status.includes('修复')) {
      return '建议补齐验证路径，确认回归结果和上线方式。';
    }
  }

  if (item.typeLabel === '任务') {
    if (status.includes('未开始') || status.includes('待处理') || status.includes('待办')) {
      return '建议尽快明确开始时间和交付物，避免继续悬空。';
    }
    if (status.includes('进行')) {
      return '建议确认当前进展和下一步交付点。';
    }
  }

  return '建议打开工作项确认下一步责任人、时间点和阻塞项。';
}

function isTerminalStatus(item) {
  const status = String(item.status || '').trim().toLowerCase();
  return ['已完成', '已关闭', '关闭', '已解决', '已结束', '已上线', 'done', 'closed', 'resolved'].includes(status);
}

function formatItemLine(index, item, changeKind) {
  const prefixMap = {
    added: '新增',
    statusChanged: '状态变化',
    otherChanged: '字段变化',
    removed: '已移出',
  };
  const header = `${index}. [${prefixMap[changeKind]}][${item.typeLabel}][${item.priority || '-'}][${item.status || '-'}] ${item.title}`;
  const statusNote = changeKind === 'statusChanged'
    ? `状态：${item.previousStatus || '-'} -> ${item.status || '-'}`
    : null;
  const hint = buildActionHint(item, changeKind);
  return [header, statusNote, `跟进：${hint}`].filter(Boolean).join('\n');
}

function countChanges(diff) {
  return diff.added.length + diff.statusChanged.length + diff.otherChanged.length + diff.removed.length;
}

function buildMessage(projectName, diff) {
  if (!diff.firstRun && countChanges(diff) === 0) {
    return '本小时无更新';
  }

  const now = new Date();
  const timestamp = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const lines = [`飞书巡检 ${timestamp}`, `项目：${projectName}`];

  const sections = [];
  if (diff.firstRun) {
    const activeItems = sortItems(diff.added.filter((item) => !isTerminalStatus(item)));
    const previewBase = activeItems.length > 0 ? activeItems : diff.added;
    sections.push(...previewBase.map((item) => ({ kind: 'added', item })));
    lines.push(`首次巡检，已建立基线，当前活跃 ${activeItems.length} 项，历史指派 ${diff.added.length} 项。`);
  } else {
    sections.push(...diff.added.map((item) => ({ kind: 'added', item })));
    sections.push(...diff.statusChanged.map((item) => ({ kind: 'statusChanged', item })));
    sections.push(...diff.otherChanged.map((item) => ({ kind: 'otherChanged', item })));
    sections.push(...diff.removed.map((item) => ({ kind: 'removed', item })));
    lines.push(
      `本小时变化 ${countChanges(diff)} 项：新增 ${diff.added.length}，状态变化 ${diff.statusChanged.length}，其他变化 ${diff.otherChanged.length}，移出 ${diff.removed.length}。`,
    );
  }

  const previewItems = sections.slice(0, MAX_FEED_ITEMS);
  previewItems.forEach((entry, index) => {
    lines.push('');
    lines.push(formatItemLine(index + 1, entry.item, entry.kind));
  });

  if (sections.length > MAX_FEED_ITEMS) {
    lines.push('');
    lines.push(`其余 ${sections.length - MAX_FEED_ITEMS} 项已省略，请直接到飞书项目查看。`);
  }

  return lines.join('\n');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }

  const { projectName, items } = await fetchCurrentItems();
  const previousSnapshot = await loadSnapshot();
  const currentSnapshot = buildSnapshot(items, projectName);
  const diff = diffSnapshots(previousSnapshot, items);
  const message = buildMessage(projectName, diff);

  if (!options.stdoutOnly) {
    if (!options.dryRun) {
      await sendWeChatText(message);
    }
    await saveSnapshot(currentSnapshot);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        projectName,
        totalCurrent: items.length,
        changeCount: countChanges(diff),
        firstRun: diff.firstRun,
        message,
        snapshotPath: SNAPSHOT_PATH,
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
