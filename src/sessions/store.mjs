import { lockDirectory } from "./native-lock.cjs";
import { loadJsonWithCorruptBackup, writeJsonFileAtomicSync } from "../utils/json.mjs";

export function createSessionStore({
  sessionsPath,
  createSessionData,
  normalizeSessionData,
  dedupeSessions,
  preserveSessionIdentity = false,
  log = () => {},
} = {}) {
  // The instance lock is held for the life of this process. Serialize the
  // initial read with any offline maintenance already in progress.
  const release = lockDirectory(sessionsPath + ".writer", { purpose: "initial-state" }, 2000);
  let sessions;
  try { sessions = loadSessions(sessionsPath, log); } finally { release(); }

  function saveSessions() {
    writeJsonFileAtomicSync(sessionsPath, sessions);
  }

  function getSession(chatId) {
    const chatState = getChatState(chatId);
    let session = chatState.sessions.find((item) => item.id === chatState.currentSessionId);
    if (!session) {
      session = createSessionData("默认会话");
      chatState.sessions.unshift(session);
      chatState.currentSessionId = session.id;
      saveSessions();
    }
    return session;
  }

  function resetSession(chatId, title = "") {
    const session = createSessionData(title || "新会话");
    const chatState = getChatState(chatId);
    chatState.currentSessionId = session.id;
    chatState.sessions.unshift(session);
    chatState.sessions = dedupeSessions(chatState.sessions);
    saveSessions();
    return session;
  }

  function getChatState(chatId) {
    const current = sessions.chats[chatId];
    if (!current) {
      const session = createSessionData("默认会话");
      sessions.chats[chatId] = {
        currentSessionId: session.id,
        sessions: [session],
      };
      saveSessions();
      return sessions.chats[chatId];
    }

    if (Array.isArray(current.sessions)) {
      current.sessions = dedupeSessions(current.sessions.map((item) => {
        const normalized = normalizeSessionData(item);
        if (!preserveSessionIdentity || !item || typeof item !== 'object') return normalized;
        // Permission/status messages may arrive while a native Claude turn holds this object.
        for (const key of Object.keys(item)) if (!(key in normalized)) delete item[key];
        return Object.assign(item, normalized);
      }));
      return current;
    }

    if (current.id) {
      const migrated = normalizeSessionData(current);
      sessions.chats[chatId] = {
        currentSessionId: migrated.id,
        sessions: [migrated],
      };
      saveSessions();
      return sessions.chats[chatId];
    }

    const session = createSessionData("默认会话");
    sessions.chats[chatId] = {
      currentSessionId: session.id,
      sessions: [session],
    };
    saveSessions();
    return sessions.chats[chatId];
  }

  return {
    getChatState,
    getSession,
    resetSession,
    saveSessions,
    sessions,
  };
}

function loadSessions(sessionsPath, log = () => {}) {
  return loadJsonWithCorruptBackup(
    sessionsPath,
    (parsed) => Boolean(parsed && typeof parsed === "object" && parsed.chats && typeof parsed.chats === "object" && !Array.isArray(parsed.chats)),
    () => ({ chats: {} }),
    log,
  );
}
