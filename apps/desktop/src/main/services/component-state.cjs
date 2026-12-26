// Read-only snapshot helpers. Fallback values are for rendering only, never
// inputs to a save or a credential lookup.
function componentState(initialErrors = []) {
  const errors = initialErrors.slice();
  const blocked = [...new Set(errors.map(item => item.engine).filter(Boolean))];
  function unavailable(engine, label) {
    const message = label + "读取失败，请检查本机状态文件或访问权限。";
    errors.push({ engine, message });
    if (engine && !blocked.includes(engine)) blocked.push(engine);
    return message;
  }
  function read(engine, label, inspect, fallback) {
    try {
      const value = inspect();
      if (!value?.error) return value;
      return { ...value, error: unavailable(engine, label) };
    } catch {
      return { ...fallback, unavailable: true, error: unavailable(engine, label) };
    }
  }
  return { errors, blocked, read, unavailable };
}

function pendingByEngine(root, readClaude, readCodex) {
  const counts = {};
  for (const engine of ["claude", "antigravity", "codex"]) {
    try {
      const queue = engine === "codex" ? readCodex(root) : readClaude(root, engine);
      counts[engine] = Object.keys(queue.bots).length;
    } catch {
      // Unknown and empty have different meanings. A damaged queue must
      // not trigger a restart or be rewritten as an empty queue.
      counts[engine] = null;
    }
  }
  return counts;
}

module.exports = { componentState, pendingByEngine };
