// Ephemeral threads only exist on the app-server which created them. Share
// that transport for compatible side chats, never the main task's client.
// Each answer owns one thread and only the current leaf can advance it.
export function createSideThreads() {
  const hosts = new Map();

  function open(binding, connect, initialize) {
    let host = hosts.get(binding);
    if (!host || host.client.closed) {
      const client = connect();
      const channels = new Map();
      client.onThreadNotification = message => channels.get(message.params?.threadId)?.receive(message);
      host = { client, channels, references: 0, ready: initialize(client) };
      hosts.set(binding, host);
      client.exitPromise?.then(() => {
        if (hosts.get(binding) === host) hosts.delete(binding);
        for (const channel of channels.values()) channel.receive(null);
        channels.clear();
      });
    }
    host.references++;
    const { client, channels } = host;
    const queue = [];
    let threadId, turnId, wait, opening, stopping;
    function receive(message) {
      if (message?.method === "turn/started") turnId = message.params.turn?.id || turnId;
      if (message?.method === "turn/completed" && message.params.turn?.id === turnId) turnId = undefined;
      if (wait) {
        const resolve = wait;
        wait = undefined;
        resolve(message);
      } else if (!stopping && message && channel.active) queue.push(message);
    }
    async function close() {
      channel.active = false;
      queue.length = 0;
      receive(null);
      if (--host.references === 0) {
        if (hosts.get(binding) === host) hosts.delete(binding);
        channels.clear();
        return client.stop();
      }
      // Abort may race thread creation or the turn/start acknowledgement.
      // Unsubscribe only this temporary thread. Never terminate a sibling.
      try { await opening; } catch {}
      if (!threadId || channels.get(threadId) !== channel) return;
      channels.delete(threadId);
      if (!client.closed && turnId) {
        try { await client.request("turn/interrupt", { threadId, turnId }, 5000); } catch {}
      }
      if (!client.closed) await client.request("thread/unsubscribe", { threadId }, 5000);
    }
    const channel = {
      binding, receive, ready: host.ready, active: true,
      get closed() { return Boolean(stopping || client.closed); },
      get nativeCliVersion() { return client.nativeCliVersion; },
      // Per-fork consent must not change a sibling's policy.
      denyServerRequests: true,
      bindRequests(id, handler) {
        if (id !== threadId || channels.get(id) !== channel || !channel.active) throw new Error("插问会话不匹配");
        return client.bindRequests(id, handler);
      },
      async request(method, params, timeout) {
        if (channel.closed) throw new Error("插问连接已结束");
        if (method === "thread/fork" || method === "thread/start") {
          if (threadId) throw new Error("插问已经绑定会话");
          opening = client.request(method, params, timeout).then(result => {
            const id = result?.thread?.id;
            if (!id || result.thread.ephemeral !== true || id === params.threadId || channels.has(id)) {
              throw new Error("临时会话身份不匹配");
            }
            threadId = id;
            channels.set(id, channel);
            const { model, modelProvider, sandbox, approvalPolicy, approvalsReviewer, activePermissionProfile, cwd, runtimeWorkspaceRoots } = result;
            channel.sideThread = { thread: { id, ephemeral: true }, model, modelProvider, sandbox, approvalPolicy,
              approvalsReviewer, activePermissionProfile, cwd, runtimeWorkspaceRoots };
            return result;
          });
          return opening;
        }
        if (method === "turn/start") {
          if (!threadId || params.threadId !== threadId) throw new Error("插问会话不匹配");
          opening = client.request(method, params, timeout).then(result => {
            turnId = result.turn?.id;
            return result;
          });
          return opening;
        }
        return client.request(method, params, timeout);
      },
      nextNotification() {
        if (queue.length) return Promise.resolve(queue.shift());
        if (channel.closed) return Promise.resolve(null);
        return new Promise(resolve => { wait = resolve; });
      },
      park() {
        channel.active = false;
        queue.length = 0;
        opening = undefined;
        turnId = undefined;
      },
      close() { return stopping ||= close(); },
    };
    return channel;
  }
  return { open };
}
