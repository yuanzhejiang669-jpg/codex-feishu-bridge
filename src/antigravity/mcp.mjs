import fs from 'node:fs';
import path from 'node:path';
import { feishuMcpConfiguration } from '../claude/feishu-tools.mjs';
import { applyCloakBrowserIsolationToServer, resolveCloakBrowserDirs } from '../config/cloakbrowser.mjs';

// agy 1.6.3 loads these itself in ACP sessions even when mcpServers=[]
// and --include-default-customizations=false. Never elevate a local
// .mcp.json from another engine to a trusted host configuration.
export function nativeMcpFiles({ geminiDir, appDataDir = 'antigravity-cli', cwd, additionalDirectories = [] }) {
  return [...new Set([
    ...(geminiDir ? [path.join(geminiDir, 'config', 'mcp_config.json'),
      path.join(geminiDir, appDataDir || 'antigravity-cli', 'mcp_config.json')] : []),
    ...[cwd, ...additionalDirectories].filter(Boolean).map(root => path.join(root, '.agents', 'mcp_config.json')),
  ])];
}

function definitionsAt(file) {
  if (!file) return {};
  let text;
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim(); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  return (text && JSON.parse(text).mcpServers) || {};
}

const policyError = () => Object.assign(new Error('当前 ACP 无法确保所选 MCP 限制，未启动任务。'), { code: 'NATIVE_MCP_POLICY' });

export function checkNativeMcpOff(options) {
  // Empty ACP fields cannot switch off installed native servers. Do not
  // edit the user's configs or silently create a different session/home.
  for (const file of nativeMcpFiles(options)) {
    let definitions;
    try { definitions = definitionsAt(file); } catch { throw policyError(); }
    if (Object.values(definitions).some(item => item && item.disabled !== true)) throw policyError();
  }
}

export function nativeMcpServers(config, event, environment = process.env) {
  if (config.disableMcp) return [];
  const definitions = Object.assign(Object.create(null), definitionsAt(config.antigravityMcpConfig));
  for (const file of nativeMcpFiles({ geminiDir: config.geminiDir || config.antigravityHome,
    appDataDir: config.appDataDir, cwd: config.workspace })) {
    // Let the native loader handle overrides, disabled servers and trust.
    for (const name of Object.keys(definitionsAt(file))) delete definitions[name];
  }
  if (config.larkCli && event) Object.assign(definitions, JSON.parse(feishuMcpConfiguration(config, event)).mcpServers);
  if (definitions.cloakbrowser) {
    definitions.cloakbrowser = applyCloakBrowserIsolationToServer(definitions.cloakbrowser, resolveCloakBrowserDirs(config, environment));
  }
  const expand = (value) => String(value).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, key, fallback) => {
    if (environment[key] != null) return environment[key];
    if (fallback != null) return fallback;
    throw new Error(`MCP 需要环境变量 ${key}，当前进程未加载`);
  });
  return Object.entries(definitions).filter(([, item]) => item && item.disabled !== true && item.enabled !== false).map(([name, item]) => {
    // The ACP McpServer union has no per-tool policy or working directory.
    if (['disabledTools', 'disabled_tools', 'enabledTools', 'enabled_tools', 'excludedTools', 'includeTools', 'excludeTools', 'allowedTools', 'disallowedTools', 'cwd'].some(k => item[k] != null)) throw policyError();
    if (item.command) return { name, command: expand(item.command), args: (item.args || []).map(expand), env: Object.entries(item.env || {}).map(([key, value]) => ({ name: key, value: expand(value) })) };
    if (item.type && !['http', 'sse'].includes(item.type)) throw new Error(`MCP ${name} 的传输类型不受 ACP 支持`);
    if (item.serverUrl || item.url) return { type: item.type === 'sse' ? 'sse' : 'http', name, url: item.serverUrl || item.url,
      headers: Object.entries(item.headers || {}).map(([key, value]) => ({ name: key, value: expand(value) })) };
    throw new Error(`MCP ${name} 缺少 command 或 URL`);
  });
}
