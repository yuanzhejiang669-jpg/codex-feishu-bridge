const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("bridgeDesktop", Object.freeze({
  getVersion: () => ipcRenderer.invoke("desktop:get-version"),
  addOpenAiAccount: (input) => ipcRenderer.invoke("desktop:add-openai-account", input),
  cancelOpenAiAccountLogin: () => ipcRenderer.invoke("desktop:cancel-openai-account-login"),
  setBotOpenAiAccount: (input) => ipcRenderer.invoke("desktop:set-bot-openai-account", input),
  forgetOpenAiAccount: (input) => ipcRenderer.invoke("desktop:forget-openai-account", input),
  getState: (options) => ipcRenderer.invoke("desktop:get-state", options || {}),
  antigravityListModels: (value) => ipcRenderer.invoke('desktop:antigravity-list-models', value),
  antigravityProbeProvider: (value) => ipcRenderer.invoke('desktop:antigravity-probe-provider', value),
  antigravitySaveProvider: (value) => ipcRenderer.invoke('desktop:antigravity-save-provider', value),
  antigravityCaptureAccount: (value) => ipcRenderer.invoke('desktop:antigravity-capture-account', value),
  antigravitySwitchAccount: (value) => ipcRenderer.invoke('desktop:antigravity-switch-account', value),
  antigravityOpenLogin: () => ipcRenderer.invoke('desktop:antigravity-open-login'),
  antigravitySaveMcp: (value) => ipcRenderer.invoke('desktop:antigravity-save-mcp', value),
  antigravityMigrateCapabilities: (value) => ipcRenderer.invoke('desktop:antigravity-migrate-capabilities', value),
  antigravityAssignProvider: (value) => ipcRenderer.invoke('desktop:antigravity-assign-provider', value),
  claudeListModels: (value) => ipcRenderer.invoke('desktop:claude-list-models', value),
  claudeProbeProvider: (value) => ipcRenderer.invoke('desktop:claude-probe-provider', value),
  claudeProbeCapabilities: (value) => ipcRenderer.invoke('desktop:claude-probe-capabilities', value),
  claudeAddAccount: (value) => ipcRenderer.invoke('desktop:claude-add-account', value),
  claudeOpenLoginUrl: () => ipcRenderer.invoke('desktop:claude-open-login-url'),
  claudeCopyLoginUrl: () => ipcRenderer.invoke('desktop:claude-copy-login-url'),
  claudeCancelAccountLogin: () => ipcRenderer.invoke('desktop:claude-cancel-account-login'),
  claudeSaveOAuthToken: (value) => ipcRenderer.invoke('desktop:claude-save-oauth-token', value),
  claudeForgetAccount: (value) => ipcRenderer.invoke('desktop:claude-forget-account', value),
  claudeSaveProvider: (value) => ipcRenderer.invoke('desktop:claude-save-provider', value),
  claudeReplaceKey: (value) => ipcRenderer.invoke('desktop:claude-replace-key', value),
  claudeAssignProvider: (value) => ipcRenderer.invoke('desktop:claude-assign-provider', value),
  claudeSaveMcp: (value) => ipcRenderer.invoke('desktop:claude-save-mcp', value),
  claudeMigrateCapabilities: (value) => ipcRenderer.invoke('desktop:claude-migrate-capabilities', value),
  codexProbeCapabilities: (value) => ipcRenderer.invoke('desktop:codex-probe-capabilities', value),
  checkUpdate: () => ipcRenderer.invoke("desktop:check-update"),
  installUpdate: () => ipcRenderer.invoke("desktop:install-update"),
  openPath: (value) => ipcRenderer.invoke("desktop:open-path", value),
  copyPath: (value) => ipcRenderer.invoke("desktop:copy-path", value),
  previewBot: (value) => ipcRenderer.invoke("desktop:preview-bot", value),
  createBot: (value) => ipcRenderer.invoke("desktop:create-bot", value),
  previewLegacyAdoption: (value) => ipcRenderer.invoke("desktop:preview-legacy-adoption", value),
  applyLegacyAdoption: (value) => ipcRenderer.invoke("desktop:apply-legacy-adoption", value),
  registerBotWithQr: (value) => ipcRenderer.invoke("desktop:register-bot-qr", value),
  previewWorkspaceFactory: (value) => ipcRenderer.invoke("desktop:preview-workspace-factory", value),
  createWorkspaceFactoryQueue: (value) => ipcRenderer.invoke("desktop:create-workspace-factory-queue", value),
  registerWorkspaceFactoryBot: (value) => ipcRenderer.invoke("desktop:register-workspace-factory-bot", value),
  cancelRegistration: () => ipcRenderer.invoke("desktop:cancel-registration"),
  testProvider: (value) => ipcRenderer.invoke("desktop:test-provider", value),
  listProviderModels: (value) => ipcRenderer.invoke("desktop:list-provider-models", value),
  probeProvider: (value) => ipcRenderer.invoke("desktop:probe-provider", value),
  addGlobalProvider: (value) => ipcRenderer.invoke("desktop:add-global-provider", value),
  refreshProviderCapacity: (value) => ipcRenderer.invoke("desktop:refresh-provider-capacity", value),
  replaceGlobalProviderKey: (value) => ipcRenderer.invoke("desktop:replace-global-provider-key", value),
  previewGlobalProviderRemoval: (value) => ipcRenderer.invoke("desktop:preview-global-provider-removal", value),
  applyGlobalProviderRemoval: (value) => ipcRenderer.invoke("desktop:apply-global-provider-removal", value),
  previewProviderSync: () => ipcRenderer.invoke("desktop:preview-provider-sync"),
  applyProviderSync: () => ipcRenderer.invoke("desktop:apply-provider-sync"),
  startOpenAiLogin: (codexHome) => ipcRenderer.invoke("desktop:start-openai-login", codexHome),
  trustCodexHome: (codexHome) => ipcRenderer.invoke("desktop:trust-codex-home", codexHome),
  previewModelSourceSwitch: (value) => ipcRenderer.invoke("desktop:preview-model-source-switch", value),
  applyModelSourceSwitch: (value) => ipcRenderer.invoke("desktop:apply-model-source-switch", value),
  startBot: (name) => ipcRenderer.invoke("desktop:start-bot", name),
  stopBot: (name) => ipcRenderer.invoke("desktop:stop-bot", name),
  restartBots: (value) => ipcRenderer.invoke("desktop:restart-bots", value),
  setBotAutoStart: (value) => ipcRenderer.invoke("desktop:set-bot-autostart", value),
  previewManagedRemoval: (value) => ipcRenderer.invoke("desktop:preview-managed-removal", value),
  applyManagedRemoval: (value) => ipcRenderer.invoke("desktop:apply-managed-removal", value),
  setSettings: (value) => ipcRenderer.invoke("desktop:set-settings", value),
  checkBotReadiness: (name) => ipcRenderer.invoke("desktop:check-bot-readiness", name),
  copyPermissionPolicy: (name) => ipcRenderer.invoke("desktop:copy-permission-policy", name),
  openFeishuConsole: (value) => ipcRenderer.invoke("desktop:open-feishu-console", value),
  authorizeLarkUser: (name) => ipcRenderer.invoke("desktop:authorize-lark-user", name),
  cancelLarkUserAuth: () => ipcRenderer.invoke("desktop:cancel-lark-user-auth"),
  previewCapabilityMigration: (value) => ipcRenderer.invoke("desktop:preview-capability-migration", value),
  applyCapabilityMigration: (value) => ipcRenderer.invoke("desktop:apply-capability-migration", value),
  updateBotConfig: (value) => ipcRenderer.invoke("desktop:update-bot-config", value),
  readBotLogs: (value) => ipcRenderer.invoke("desktop:read-bot-logs", value),
  retryWorkspaceFactoryBot: (value) => ipcRenderer.invoke("desktop:retry-workspace-factory-bot", value),
  discardWorkspaceFactoryQueue: () => ipcRenderer.invoke("desktop:discard-workspace-factory-queue"),
  probeMcpHealth: () => ipcRenderer.invoke("desktop:probe-mcp-health"),
  setOwnerOpenId: (value) => ipcRenderer.invoke("desktop:set-owner-open-id", value),
  inspectSafeCache: () => ipcRenderer.invoke("desktop:inspect-safe-cache"),
  clearSafeCache: (value) => ipcRenderer.invoke("desktop:clear-safe-cache", value),
  onRegistrationProgress: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("desktop:registration-progress", listener);
    return () => ipcRenderer.removeListener("desktop:registration-progress", listener);
  },
  onFactoryRegistrationProgress: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("desktop:factory-registration-progress", listener);
    return () => ipcRenderer.removeListener("desktop:factory-registration-progress", listener);
  },
  onBotRestartProgress: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("desktop:bot-restart-progress", listener);
    return () => ipcRenderer.removeListener("desktop:bot-restart-progress", listener);
  },
  onUpdateState: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("desktop:update-state", listener);
    return () => ipcRenderer.removeListener("desktop:update-state", listener);
  },
}));
