export function normalizeUserContent(content) {
  // A leading @, indentation and trailing newlines can be part of the prompt.
  return String(content ?? "");
}

const CODEX_BRIDGE_COMMANDS = new Set([
  '/approve', '/deny', '/help', '/status', '/new', '/how', '/now', '/context', '/goal', '/provider',
  '/model', '/effort', '/fast', '/compact', '/steer', '/stop', '/stopall',
  '/queue', '/clearqueue', '/clearqueueall', '/sessions', '/list',
  '/delete', '/del', '/rm', '/confirm', '/switch', '/rename', '/reset', '/cron',
]);
const CLAUDE_BRIDGE_COMMANDS = new Set(['/help', '/new', '/list', '/sessions', '/switch', '/rename', '/reset',
  '/status', '/context', '/how', '/now', '/provider', '/model', '/effort', '/stop', '/stopall', '/queue',
  '/clearqueue', '/clearqueueall', '/approve', '/deny', '/fast', '/compact', '/delete', '/del', '/rm', '/confirm', '/steer', '/cron']);
const ANTIGRAVITY_BRIDGE_COMMANDS = new Set(['/help', '/new', '/list', '/sessions', '/switch', '/rename', '/reset',
  '/status', '/context', '/how', '/now', '/provider', '/model', '/effort', '/mode', '/stop', '/stopall', '/queue',
  '/clearqueue', '/clearqueueall', '/approve', '/deny', '/delete', '/del', '/rm', '/confirm',
  '/steer', '/fast', '/cron']);

// Local, cross-engine controls. Anything else stays on the native skill path.
export const INTERACTIVE_COMMANDS = new Set([
  '/btw', '/side', '/plan', '/fork', '/branch', '/diff', '/review',
  '/recap', '/resume', '/usage', '/actions',
]);

// A planning question or cancellation must be handled even while its original
// request is waiting on the engine. Keep session mutations on the serial lane.
export const LEVEL_A_COMMANDS = new Set([
  "/help", "/status", "/now", "/how", "/queue", "/clearqueue", "/clearqueueall",
  "/stop", "/stopall", "/approve", "/deny",
  "/btw", "/side", "/plan", "/recap", "/actions", "/usage", "/review", "/diff",
]);

export function needsEngineQueue(engine, command) {
  if (!command?.name || !["codex", "claude"].includes(engine)) return false;
  if (command.name === "/compact") return true;
  const subcommand = String(command.rest || "").trim().split(/\s+/)[0].toLowerCase();
  return command.name === "/model" && (subcommand === "test" || (engine === "codex" && subcommand === "check"));
}

const promptCommands = new Set(["/approve", "/goal", "/steer", "/plan", "/btw", "/side", "/cron", "/compact", "/review"]);

function groupCommandText(raw, mentions, botOpenId) {
  if (!Array.isArray(mentions)) return raw.replace(/^@\S+\s+/u, "").trimStart();
  const source = raw.trimStart();
  const prefixes = [];
  for (const m of mentions) {
    const id = m?.id?.open_id || m?.open_id || m?.id;
    if (botOpenId && id !== botOpenId) continue;
    if (m?.name) prefixes.push("@" + m.name);
    if (typeof m?.key === "string" && m.key.startsWith("@")) prefixes.push(m.key);
  }
  const match = prefixes.sort((a, b) => b.length - a.length)
    .find(p => source.startsWith(p) && /\s/u.test(source[p.length] || ""));
  return match ? source.slice(match.length).trimStart() : source;
}

export function parseCommand(content, { extractText = null, engine = 'codex', group = false, mentions, botOpenId } = {}) {
  const raw = typeof extractText === "function" ? extractText(content) : normalizeUserContent(content);
  // Only group routing has a leading mention. Never interpret an @ in a DM
  // or an indented code example as a Bridge command.
  const text = group ? groupCommandText(raw, mentions, botOpenId) : raw;
  if (!text.startsWith("/")) return null;
  const nameRaw = text.match(/^\S+/u)[0];
  const name = nameRaw.toLowerCase();
  // Claude owns its own /fast command. Leave the exact message on the
  // native input path. Group routing still handles the reserved name locally.
  if (engine === "claude" && name === "/fast" && !group) return null;
  // Preserve native /approve and /deny unless this is a Bridge ticket.
  if (!group && ["/approve", "/deny"].includes(name) &&
      !/^\s+[a-f0-9]{16}(?:\s|$)/u.test(text.slice(nameRaw.length))) return null;
  if (!INTERACTIVE_COMMANDS.has(name)) {
    // Anything outside the Bridge grammar stays on the native skill path.
    if (engine === 'claude' && !CLAUDE_BRIDGE_COMMANDS.has(name)) return null;
    if (engine === 'antigravity' && !ANTIGRAVITY_BRIDGE_COMMANDS.has(name)) return null;
    if (engine === 'codex' && !CODEX_BRIDGE_COMMANDS.has(name)) return null;
  }
  // One separator (including CRLF) belongs to the command. The rest belongs
  // to the user. Do not split and reconstruct a potentially very long prompt.
  const rest = text.slice(nameRaw.length).replace(/^(?:\r\n|\s)/u, "");
  return { name, rest: promptCommands.has(name) ? rest : rest.trim(), text };
}
