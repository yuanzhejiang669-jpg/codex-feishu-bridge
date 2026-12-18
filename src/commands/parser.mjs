export function normalizeUserContent(content) {
  return String(content || "")
    .replace(/^@\S+\s*/u, "")
    .trim();
}

const CODEX_BRIDGE_COMMANDS = new Set([
  '/help', '/status', '/new', '/how', '/now', '/context', '/goal', '/provider',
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

export function parseCommand(content, { extractText = null, engine = 'codex' } = {}) {
  const text = (typeof extractText === "function" ? extractText(content) : "") || normalizeUserContent(content);
  if (!text.startsWith("/")) return null;
  const [nameRaw, ...rest] = text.split(/\s+/);
  const name = nameRaw.toLowerCase();
  if (INTERACTIVE_COMMANDS.has(name)) {
    return { name, rest: text.slice(nameRaw.length).trim(), text };
  }
  // Native engine skills and slash commands travel through the regular queued turn.
  if (engine === 'claude' && !CLAUDE_BRIDGE_COMMANDS.has(nameRaw.toLowerCase())) return null;
  if (engine === 'antigravity' && !ANTIGRAVITY_BRIDGE_COMMANDS.has(nameRaw.toLowerCase())) return null;
  if (engine === 'codex' && !CODEX_BRIDGE_COMMANDS.has(nameRaw.toLowerCase())) return null;
  return {
    name: nameRaw.toLowerCase(),
    rest: rest.join(" ").trim(),
    text,
  };
}
