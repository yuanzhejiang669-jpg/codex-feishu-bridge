import {
  OWNER_OPEN_ID_PATTERN,
  OWNER_UNION_ID_PATTERN,
  readPrimaryOwnerRecord,
} from "../sessions/access-control.mjs";

// Read-only mirror of readOrBindPrimaryOwnerIdentity() precedence.
// It NEVER writes owner.json: card clicks, doc comments, menus and cron jobs must not bind an owner.
export function readOwnerIdentity({ configuredOwnerOpenId = "", configuredOwnerUnionId = "", ownerFile = "" } = {}) {
  const configured = String(configuredOwnerOpenId || "").trim();
  const configuredUnion = String(configuredOwnerUnionId || "").trim();
  if (OWNER_UNION_ID_PATTERN.test(configured)) return { openId: "", unionId: configured };
  if (configured) {
    return {
      openId: configured,
      unionId: OWNER_UNION_ID_PATTERN.test(configuredUnion) ? configuredUnion : "",
    };
  }
  if (OWNER_UNION_ID_PATTERN.test(configuredUnion)) return { openId: "", unionId: configuredUnion };
  const record = readPrimaryOwnerRecord(ownerFile);
  return { openId: record.primaryOwnerOpenId || "", unionId: record.primaryOwnerUnionId || "" };
}

// Same comparison order as isOwnerDmContext(): union_id first, then open_id.
export function matchesOwner(owner, sender) {
  const ownerOpenId = String(owner?.openId || "");
  const ownerUnionId = String(owner?.unionId || "");
  const senderOpenId = String(sender?.openId || "");
  const senderUnionId = String(sender?.unionId || "");
  if (!ownerOpenId && !ownerUnionId) return false;
  if (ownerUnionId && senderUnionId) return senderUnionId === ownerUnionId;
  if (ownerOpenId && senderOpenId) return senderOpenId === ownerOpenId;
  return false;
}

export function createOwnerGuard({ CONFIG = {}, activeOwnerFile = () => "", resolveUserUnionId = null, log = () => {} } = {}) {
  return async function isOwner({ openId = "", unionId = "" } = {}) {
    const owner = readOwnerIdentity({
      configuredOwnerOpenId: CONFIG.ownerOpenId,
      configuredOwnerUnionId: CONFIG.ownerUnionId,
      ownerFile: typeof activeOwnerFile === "function" ? activeOwnerFile() : "",
    });
    if (!owner.openId && !owner.unionId) {
      log("WARN", "interaction rejected: bot has no bound owner yet (send the bot one direct message first)", { openId });
      return false;
    }
    const senderOpenId = String(openId || "").trim();
    let senderUnionId = OWNER_UNION_ID_PATTERN.test(String(unionId || "")) ? String(unionId) : "";
    if (!senderUnionId && owner.unionId && OWNER_OPEN_ID_PATTERN.test(senderOpenId) && typeof resolveUserUnionId === "function") {
      const resolved = String(await Promise.resolve(resolveUserUnionId(senderOpenId)).catch(() => "") || "");
      senderUnionId = OWNER_UNION_ID_PATTERN.test(resolved) ? resolved : "";
    }
    return matchesOwner(owner, { openId: senderOpenId, unionId: senderUnionId });
  };
}
