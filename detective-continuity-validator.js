'use strict';

const { PHASES } = require('./detective-case-loader');

function clean(value, max) {
  return String(value || '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function phaseIndex(value) {
  const index = PHASES.indexOf(value);
  return index < 0 ? 0 : index;
}

function currentPhase(item, run) {
  if (run.status !== 'investigating') return 'closure';
  if (run.turn >= 12) return 'closure';
  if (run.turn >= 8) return 'pressure';
  if (run.turn >= 3) return 'investigation';
  return 'opening';
}

function sanitizeExpansion(raw, item, run) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('live_model_invalid_payload');
  const response = clean(raw.response || raw.narrative, 2400);
  if (!response) throw new Error('live_model_empty_response');
  const phase = currentPhase(item, run);
  const locationIds = new Set(Object.keys(item.locations || {}));
  const npcIds = new Set(Object.keys(item.npcs || {}));
  const npcUpdates = [];
  for (const update of Array.isArray(raw.npcUpdates) ? raw.npcUpdates.slice(0, 6) : []) {
    const id = clean(update && update.id, 80);
    if (!npcIds.has(id)) continue;
    const normalized = { id };
    const location = clean(update.location, 80);
    if (location && locationIds.has(location)) normalized.location = location;
    const mood = clean(update.mood, 160);
    const goal = clean(update.goal, 300);
    if (mood) normalized.mood = mood;
    if (goal) normalized.goal = goal;
    const knowledgeAdd = (Array.isArray(update.knowledgeAdd) ? update.knowledgeAdd : [])
      .slice(0, 3).map(value => clean(value, 300)).filter(Boolean);
    if (knowledgeAdd.length) normalized.knowledgeAdd = knowledgeAdd;
    npcUpdates.push(normalized);
  }

  const facts = [];
  for (const fact of Array.isArray(raw.facts) ? raw.facts.slice(0, 6) : []) {
    const value = typeof fact === 'string' ? { text: fact, kind: 'soft' } : fact;
    const factText = clean(value && value.text, 500);
    if (!factText) continue;
    const kind = ['soft', 'character', 'supporting'].includes(value.kind) ? value.kind : 'soft';
    facts.push({ text: factText, kind });
  }

  const discoveries = [];
  const discoveryLimit = phase === 'opening' || phase === 'investigation' ? 2 : 1;
  for (const discovery of Array.isArray(raw.discoveries) ? raw.discoveries.slice(0, discoveryLimit) : []) {
    if (!discovery || typeof discovery !== 'object') continue;
    const title = clean(discovery.title, 120);
    const textValue = clean(discovery.text, 1200);
    if (!title || !textValue) continue;
    discoveries.push({
      title,
      text: textValue,
      type: clean(discovery.type, 60) || 'observation',
    });
  }

  const suggestedIntents = (Array.isArray(raw.suggestedIntents) ? raw.suggestedIntents : [])
    .slice(0, 5).map(value => clean(value, 180)).filter(Boolean);
  return {
    response,
    minutes: Math.min(20, Math.max(1, Number(raw.minutes) || 3)),
    phase,
    playerLocation: locationIds.has(clean(raw.playerLocation, 80)) ? clean(raw.playerLocation, 80) : '',
    discoveries,
    npcUpdates,
    facts,
    suggestedIntents,
  };
}

function applyNpcUpdates(run, item, updates) {
  if (!run.npcStates || typeof run.npcStates !== 'object') run.npcStates = {};
  for (const id of Object.keys(item.npcs || {})) {
    if (!run.npcStates[id]) {
      const npc = item.npcs[id];
      run.npcStates[id] = { location: npc.location, mood: '克制', goal: npc.goal || '', knowledge: [...(npc.knowledge || [])] };
    }
  }
  for (const update of updates || []) {
    const state = run.npcStates[update.id];
    if (!state) continue;
    if (update.location) state.location = update.location;
    if (update.mood) state.mood = update.mood;
    if (update.goal) state.goal = update.goal;
    if (update.knowledgeAdd) state.knowledge = [...new Set([...(state.knowledge || []), ...update.knowledgeAdd])].slice(-40);
  }
}

module.exports = { sanitizeExpansion, applyNpcUpdates, currentPhase, phaseIndex };
