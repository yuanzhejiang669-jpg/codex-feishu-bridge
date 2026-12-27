// The operator can inspect this exact action in the form and /help. Standard
// forks carry a transcript but don't carry the terminal's /btw operation.
// Keep the action separate from the user's bytes, policies and attachments.
export const SIDE_FORK_ACTION = "【临时插问｜主会话仅供参考】";

export function sideForkAction() {
  // ACP may concatenate adjacent text blocks without a separator.
  return { type: "text", text: SIDE_FORK_ACTION + "\n" };
}
