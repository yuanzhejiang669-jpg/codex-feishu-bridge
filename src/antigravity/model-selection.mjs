// ACP exposes both base model + effort settings and (on some providers) flat
// ids. Use the same option ids when showing the list and applying a selection.
export function modelOptions(configOptions) {
  const options = Array.isArray(configOptions) ? configOptions : [];
  const matches = (item, pattern) => [item?.id, item?.category, item?.name].some(key => pattern.test(key || ''));
  return {
    modelOpt: options.find(item => matches(item, /^model$/i)),
    effortOpt: options.find(item => matches(item, /^(thought[_ -]?level|reasoning[_ -]?effort|thought[_ -]?intensity|effort)$/i)),
  };
}

// ACP select can contain groups. Group ids are not valid option values.
export function optionItems(option) {
  if (!Array.isArray(option?.options)) return [];
  return option.options.flatMap(item => Array.isArray(item?.options) ? optionItems(item) : [item]);
}

export function optionValues(option) {
  return optionItems(option).map(item => String(typeof item === 'string' ? item : item?.value || item?.id || '').trim()).filter(Boolean);
}

export function modelSelectionError(code, cause) {
  const message = code === 'ANTIGRAVITY_MODEL_CATALOG'
    ? 'Antigravity 未返回可用的模型列表，无法确认所选模型。'
    : 'Antigravity 未识别所选模型或思考强度。';
  return Object.assign(new Error(message, { cause }), { engine: 'antigravity', code });
}

export async function applyModelSelection(client, model, effort) {
  if (!model && !effort) return;
  const { sessionId, runtime } = client;
  const { modelOpt } = modelOptions(runtime.configOptions);
  const base = optionValues(modelOpt);
  const flat = Array.isArray(runtime.models?.availableModels)
    ? runtime.models.availableModels.map(item => item?.modelId).filter(Boolean) : [];
  const current = String(runtime.models?.currentModelId || '').trim();
  const currentBase = String(modelOpt?.currentValue || '').trim();
  const evidence = runtime.selection = { requested: { model, effort }, acknowledged: {}, observed: {} };
  const check = (field, want, received) => {
    if (received == null) return;
    const actual = String(received).trim();
    evidence.observed[field] = actual;
    if (actual !== want) throw modelSelectionError('ANTIGRAVITY_MODEL_UNAVAILABLE');
  };
  const setOption = async (configId, value, field) => {
    const prior = runtime.configOptions;
    const updated = await client.request('session/set_config_option', { sessionId, configId, value });
    evidence.acknowledged[field] = value;
    if (Array.isArray(updated?.configOptions)) runtime.configOptions = updated.configOptions;
    if (runtime.configOptions !== prior || updated?.configOptions) {
      const fresh = modelOptions(runtime.configOptions);
      const option = runtime.configOptions.find(c => c.id === configId) || (field === 'model' ? fresh.modelOpt : fresh.effortOpt);
      check(field, value, option?.currentValue);
      if (field === 'effort' && model && base.includes(model)) check('model', model, fresh.modelOpt?.currentValue);
    }
  };
  let changed = false;
  try {
    if (model && (base.includes(model) || currentBase === model)) {
      if (currentBase !== model) {
        await setOption(modelOpt.id || 'model', model, 'model');
        changed = true;
      } else check('model', model, currentBase);
    } else if (model) {
      // Never invent an id, choose another level or silently drop the effort.
      const combined = effort && model + '-' + effort;
      const exact = combined && !flat.includes(model) && flat.includes(combined);
      const modelId = exact ? combined : model;
      if (current !== modelId) {
        const updated = await client.request('session/set_model', { sessionId, modelId });
        evidence.acknowledged.modelId = modelId;
        if (updated?.models) runtime.models = updated.models;
        check('modelId', modelId, updated?.models?.currentModelId ?? updated?.currentModelId);
        changed = true;
      } else check('modelId', modelId, current);
      if (exact) return;
    }
    if (effort) {
      // Switching model can replace the supported levels and their option id.
      const { effortOpt } = modelOptions(runtime.configOptions);
      if (changed || String(effortOpt?.currentValue || '').trim() !== effort) {
        await setOption(effortOpt?.id || 'thought_level', effort, 'effort');
      } else check('effort', effort, effortOpt.currentValue);
    }
  } catch (error) {
    if (error?.code !== 'ANTIGRAVITY_RPC_ERROR' ||
        !/(?:\b(?:unknown|invalid|unsupported) (?:model(?: id)?|thought[_ ]level|reasoning[_ ]effort)\b|thinking level .*not offered for model)/i.test(error.message) ||
        /\b(?:401|403|429|unauthenticated|permission[_ ]denied|quota)\b/i.test(error.message)) throw error;
    throw modelSelectionError(base.length || flat.length || changed ? 'ANTIGRAVITY_MODEL_UNAVAILABLE' : 'ANTIGRAVITY_MODEL_CATALOG', error);
  }
}
