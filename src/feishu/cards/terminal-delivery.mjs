// The confirmed text layout owns the continuation. A later enhancement
// must not remove or duplicate any text already committed for delivery.
async function upgrade({ messageId, card, state, formulaImageService, renderRunCard, log }, blocks, overflow) {
  const start = Date.now();
  try {
    const result = await formulaImageService.enrichBlocks(blocks);
    state.formulaRenderStats = result.stats;
    if (card.closed || !result.stats?.rendered || result.stats.failed) return;
    const candidate = { ...state, blocks: result.blocks, formulaSources: result.sources, formulaRenderComplete: true };
    const view = renderRunCard(candidate);
    if (candidate.cardOverflowPages?.length || (candidate.cardOverflowText || "") !== overflow) {
      log("INFO", "keeping original formula text to preserve continuation", { messageId });
      return;
    }
    const ok = await card.flush(view);
    if (ok !== false) {
      state.blocks = result.blocks;
      state.formulaSources = result.sources;
    }
    log("INFO", "formula card upgraded asynchronously", {
      messageId, ok: ok !== false, rendered: result.stats.rendered, durationMs: Date.now() - start,
    });
  } catch (error) {
    state.formulaRenderStats = { failed: true };
    log("WARN", "formula pipeline failed; keeping original markdown", { messageId, code: error?.code });
  } finally {
    state.formulaRenderComplete = true;
    card.close();
  }
}

export async function deliverTerminalCard(options) {
  const { state, messageId, card, formulaImageService, renderRunCard, log } = options;
  try {
    const done = state.terminal === "done";
    const planned = done && !state.formulaRenderComplete && !state.formulaRenderPromise &&
      formulaImageService.hasPlannedFormulas?.(state.blocks);
    const originals = planned ? state.blocks.map(block => ({ ...block })) : null;
    if (done && !planned && !state.formulaRenderComplete && !state.formulaRenderPromise && formulaImageService.simplifyBlocks) {
      state.blocks = formulaImageService.simplifyBlocks(state.blocks);
    }
    const view = renderRunCard(state);
    const overflow = state.cardOverflowText || "";
    const ok = await card.flush(view);
    if (planned && ok !== false && !card.closed) {
      state.formulaRenderPromise = upgrade(options, originals, overflow);
    } else {
      if (done) state.formulaRenderComplete = true;
      card.close();
    }
    return ok !== false;
  } catch (error) {
    log("WARN", "terminal card delivery failed", { messageId, code: error?.code });
    card.close();
    return false;
  }
}
