'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWriteFileSync } = require('./jsonl-tail-store');
const { loadCases } = require('./detective-case-loader');
const { sanitizeExpansion, applyNpcUpdates, currentPhase } = require('./detective-continuity-validator');
const RUN_ID_RE = /^[a-f0-9]{24}$/;
const MAX_THEORIES = 80;
const MAX_TEXT = 1200;

function cleanText(value, max = MAX_TEXT) {
  return String(value || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function safeEqualHex(a, b) {
  if (!/^[a-f0-9]{64}$/.test(a || '') || !/^[a-f0-9]{64}$/.test(b || '')) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function clockLabel(minutes, startTime = '03:17') {
  const match = String(startTime || '').match(/^(\d{2}):(\d{2})$/);
  const start = match ? Number(match[1]) * 60 + Number(match[2]) : 3 * 60 + 17;
  const total = start + Math.max(0, Number(minutes) || 0);
  return `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function publicCase(item) {
  const generated = item.generation && item.generation.public;
  return {
    id: item.id,
    title: item.title,
    subtitle: item.subtitle,
    genre: Array.isArray(generated?.genre) ? generated.genre.slice(0, 6) : item.genre,
    estimated: item.estimated,
    mode: item.mode || 'static',
    version: item.version || 1,
    available: true,
    generation: generated ? {
      difficulty: String(generated.difficulty || ''),
      setting: String(generated.setting || ''),
      atmosphere: String(generated.atmosphere || ''),
    } : undefined,
  };
}

function directorySignature(directory) {
  try {
    return fs.readdirSync(directory).filter(name => name.endsWith('.json')).sort().map(name => {
      const stat = fs.statSync(path.join(directory, name));
      return `${name}:${stat.size}:${stat.mtimeMs}`;
    }).join('|');
  } catch (_) {
    return '';
  }
}

class DetectiveEngine {
  constructor(options = {}) {
    if (!options.dataDir) throw new Error('detective dataDir required');
    this.root = path.resolve(options.dataDir, 'detective-game');
    this.runsDir = path.join(this.root, 'runs');
    this.eventsDir = path.join(this.root, 'events');
    fs.mkdirSync(this.runsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.eventsDir, { recursive: true, mode: 0o700 });
    const loaded = loadCases(options.dataDir);
    this.cases = loaded.cases;
    this.caseDiagnostics = loaded.diagnostics;
    this.approvedCaseDir = loaded.approvedDir;
    this.draftCaseDir = loaded.draftsDir;
    this.rejectedCaseDir = loaded.rejectedDir;
    this.caseSignature = directorySignature(this.approvedCaseDir);
    this.liveModel = options.liveModel || null;
  }

  refreshCases(force = false) {
    const nextSignature = directorySignature(this.approvedCaseDir);
    if (!force && nextSignature === this.caseSignature) return false;
    const loaded = loadCases(path.dirname(path.dirname(this.approvedCaseDir)));
    this.cases = loaded.cases;
    this.caseDiagnostics = loaded.diagnostics;
    this.approvedCaseDir = loaded.approvedDir;
    this.draftCaseDir = loaded.draftsDir;
    this.rejectedCaseDir = loaded.rejectedDir;
    this.caseSignature = directorySignature(this.approvedCaseDir);
    return true;
  }

  listCases() {
    this.refreshCases();
    return [...this.cases.values()].map(publicCase);
  }

  history(limit = 30, player = '') {
    this.refreshCases();
    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 30));
    const playerFilter = cleanText(player, 48).toLowerCase();
    let files = [];
    try {
      files = fs.readdirSync(this.runsDir).filter(name => /^[a-f0-9]{24}\.json$/.test(name));
    } catch (_) {}
    const runs = files.map(name => {
      try { return this.readRun(name.slice(0, -5)); } catch (_) { return null; }
    }).filter(run => run && this.cases.has(run.caseId) && (!playerFilter || String(run.player || '').toLowerCase() === playerFilter))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, safeLimit);
    return runs.map(run => {
      const item = this.caseFor(run.caseId);
      const location = item.locations[run.location];
      return {
        id: run.id,
        case_id: item.id,
        title: item.title,
        subtitle: item.subtitle,
        genre: item.genre,
        player: run.player,
        is_current: run.status === 'investigating',
        status: run.status,
        revision: run.revision,
        game_time: clockLabel(run.elapsedMinutes, item.startTime),
        turn: run.turn,
        started_at: run.createdAt,
        updated_at: run.updatedAt,
        ended_at: run.conclusion && run.conclusion.submittedAt,
        story_summary: item.opening,
        progress: {
          evidence: run.discoveredEvidence.length,
          theories: run.theories.length,
          locations: run.unlockedLocations.length,
        },
        current: run.status === 'investigating' ? {
          location: { id: run.location, name: location.name, description: location.description },
          actions: this.availableActions(run),
          suggestedIntents: run.suggestedIntents || [],
        } : null,
        evidence: this.evidenceFor(run),
        theories: run.theories.map(theory => ({
          id: theory.id,
          text: theory.text,
          stance: theory.stance,
          evidenceIds: theory.evidenceIds || [],
          updatedAt: theory.updatedAt,
        })),
        scenes: this.timelineFor(run).map(event => ({
          seq: event.seq,
          game_time: event.at,
          kind: event.kind,
          action_taken: event.kind,
          scene_content: event.text,
        })),
        result: run.conclusion ? {
          score: run.conclusion.score,
          ending: run.conclusion.ending,
          report: run.conclusion.report,
          story: item.conclusion.solutionSummary,
        } : null,
      };
    });
  }

  caseFor(id) {
    this.refreshCases();
    const item = this.cases.get(String(id || ''));
    if (!item) throw Object.assign(new Error('case_not_found'), { statusCode: 404 });
    return item;
  }

  runPath(id) {
    if (!RUN_ID_RE.test(String(id || ''))) throw Object.assign(new Error('invalid_run_id'), { statusCode: 400 });
    return path.join(this.runsDir, `${id}.json`);
  }

  eventPath(id) {
    if (!RUN_ID_RE.test(String(id || ''))) throw Object.assign(new Error('invalid_run_id'), { statusCode: 400 });
    return path.join(this.eventsDir, `${id}.jsonl`);
  }

  readRun(id) {
    try {
      const run = JSON.parse(fs.readFileSync(this.runPath(id), 'utf8'));
      if (!run || run.id !== id || ![1, 2].includes(run.schemaVersion)) throw new Error('invalid_save');
      return run;
    } catch (error) {
      if (error.code === 'ENOENT') throw Object.assign(new Error('run_not_found'), { statusCode: 404 });
      if (error.statusCode) throw error;
      throw Object.assign(new Error('save_unreadable'), { statusCode: 500 });
    }
  }

  writeRun(run) {
    run.updatedAt = new Date().toISOString();
    run.revision = (Number(run.revision) || 0) + 1;
    atomicWriteFileSync(this.runPath(run.id), JSON.stringify(run, null, 2), { mode: 0o600 });
  }

  appendEvent(run, kind, text, extra = {}) {
    const item = this.caseFor(run.caseId);
    const event = {
      seq: ++run.eventSeq,
      at: clockLabel(run.elapsedMinutes, item.startTime),
      turn: run.turn,
      kind,
      text: cleanText(text, 3000),
      ...extra,
    };
    fs.appendFileSync(this.eventPath(run.id), `${JSON.stringify(event)}\n`, { encoding: 'utf8', mode: 0o600 });
    return event;
  }

  createRun(caseId, player = 'detective') {
    const item = this.caseFor(caseId);
    const dynamic = item.mode === 'dynamic-novel';
    const id = crypto.randomBytes(12).toString('hex');
    const token = crypto.randomBytes(24).toString('base64url');
    const run = {
      schemaVersion: dynamic ? 2 : 1,
      id,
      caseId: item.id,
      caseVersion: item.version || 1,
      caseSnapshot: { title: item.title, subtitle: item.subtitle, startTime: item.startTime || '03:17', mode: item.mode || 'static' },
      player: cleanText(player, 48) || 'detective',
      tokenHash: sha256(token),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      revision: 0,
      status: 'investigating',
      turn: 0,
      elapsedMinutes: 0,
      location: item.startLocation,
      unlockedLocations: [...item.initialLocations],
      discoveredEvidence: [...item.initialEvidence],
      completedActions: [],
      flags: {},
      firedEvents: [],
      eventSeq: 0,
      theories: [],
      notes: [],
      processed: {},
      conclusion: null,
    };
    if (dynamic) {
      run.phase = 'opening';
      run.canonFacts = [];
      run.dynamicEvidence = {};
      run.npcStates = Object.fromEntries(Object.entries(item.npcs).map(([npcId, npc]) => [npcId, {
        location: npc.location,
        mood: '克制',
        goal: npc.goal || '',
        knowledge: [...(npc.knowledge || [])],
      }]));
      run.suggestedIntents = [...item.openingPrompts];
    }
    this.writeRun(run);
    this.appendEvent(run, 'opening', item.opening, { location: run.location });
    this.writeRun(run);
    return { token, run: this.publicState(run) };
  }

  authorize(run, token) {
    if (!safeEqualHex(run.tokenHash, sha256(token || ''))) {
      throw Object.assign(new Error('invalid_game_token'), { statusCode: 401 });
    }
  }

  publicState(run) {
    const item = this.caseFor(run.caseId);
    const loc = item.locations[run.location];
    return {
      id: run.id,
      case: publicCase(item),
      player: run.player,
      status: run.status,
      revision: run.revision,
      turn: run.turn,
      elapsedMinutes: run.elapsedMinutes,
      clock: clockLabel(run.elapsedMinutes, item.startTime),
      location: { id: run.location, name: loc.name, description: loc.description },
      progress: {
        evidence: run.discoveredEvidence.length,
        theories: run.theories.length,
        locations: run.unlockedLocations.length,
      },
      conclusion: run.conclusion ? {
        submittedAt: run.conclusion.submittedAt,
        score: run.conclusion.score,
        ending: run.conclusion.ending,
      } : null,
      phase: item.mode === 'dynamic-novel' ? currentPhase(item, run) : undefined,
      suggestedIntents: run.suggestedIntents || [],
      updatedAt: run.updatedAt,
    };
  }

  hasRequirements(run, action) {
    const done = new Set(run.completedActions);
    const found = new Set(run.discoveredEvidence);
    if (action.requiresAction && !action.requiresAction.every(id => done.has(id))) return false;
    if (action.requiresEvidence && !action.requiresEvidence.every(id => found.has(id))) return false;
    if (action.requiresAnyEvidence && !action.requiresAnyEvidence.some(id => found.has(id))) return false;
    if (action.requiresFlags && !action.requiresFlags.every(id => run.flags[id])) return false;
    return true;
  }

  availableActions(run) {
    const item = this.caseFor(run.caseId);
    const out = [];
    for (const locationId of run.unlockedLocations) {
      if (locationId === run.location) continue;
      const loc = item.locations[locationId];
      if (loc) out.push({ id: `move:${locationId}`, type: 'move', label: `前往${loc.name}` });
    }
    for (const [id, action] of Object.entries(item.actions)) {
      if (action.location !== run.location) continue;
      if (run.completedActions.includes(id)) continue;
      if (!this.hasRequirements(run, action)) continue;
      out.push({ id, type: 'investigate', label: action.label });
    }
    return out;
  }

  evidenceFor(run) {
    const item = this.caseFor(run.caseId);
    return run.discoveredEvidence
      .map(id => item.evidence[id]
        ? ({ id, ...item.evidence[id] })
        : run.dynamicEvidence?.[id]
          ? ({ id, ...run.dynamicEvidence[id] })
          : null)
      .filter(Boolean);
  }

  timelineFor(run) {
    const events = this.readEvents(run.id, 0);
    return events.map(e => ({ seq: e.seq, at: e.at, kind: e.kind, text: e.text }));
  }

  conclusionForm(run) {
    const item = this.caseFor(run.caseId);
    return {
      questions: item.conclusion.questions,
      instructions: '每题提交一个 option id，并用 evidenceIds 引用已发现证据。提交后本存档结案，不能继续调查。',
    };
  }

  readEvents(runId, since = 0) {
    const file = this.eventPath(runId);
    try {
      return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).reduce((out, line) => {
        try {
          const item = JSON.parse(line);
          if ((Number(item.seq) || 0) > (Number(since) || 0)) out.push(item);
        } catch (_) {}
        return out;
      }, []);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  packet(run, since = 0) {
    const item = this.caseFor(run.caseId);
    const loc = item.locations[run.location];
    const presentNpcs = Object.entries(item.npcs)
      .filter(([id, npc]) => !npc.hidden && (run.npcStates?.[id]?.location || npc.location) === run.location)
      .map(([id, npc]) => ({ id, name: npc.name, role: npc.role, mood: run.npcStates?.[id]?.mood }));
    const recent = this.readEvents(run.id, since).slice(-8);
    const evidence = this.evidenceFor(run).slice(-8);
    return {
      protocol: 'detective-turn-v1',
      runId: run.id,
      revision: run.revision,
      clock: clockLabel(run.elapsedMinutes, item.startTime),
      turn: run.turn,
      scene: { id: run.location, name: loc.name, description: loc.description, npcs: presentNpcs },
      newEvents: recent,
      recentEvidence: evidence,
      activeQuestions: item.initialQuestions,
      theories: run.theories.slice(-8),
      actions: this.availableActions(run),
      suggestedIntents: run.suggestedIntents || [],
      phase: item.mode === 'dynamic-novel' ? currentPhase(item, run) : undefined,
      guidance: '可提交actionId，也可提交自然语言intent；后端只返回新发现，完整案卷可按需查询。',
      conclusionEndpoint: `/api/detective/runs/${run.id}/conclusion`,
      lastEventSeq: run.eventSeq,
    };
  }

  modelPacket(run) {
    const item = this.caseFor(run.caseId);
    const loc = item.locations[run.location];
    const presentNpcs = Object.entries(item.npcs)
      .filter(([id, npc]) => !npc.hidden && (run.npcStates?.[id]?.location || npc.location) === run.location)
      .map(([id, npc]) => ({ id, name: npc.name, mood: run.npcStates?.[id]?.mood }));
    return {
      revision: run.revision,
      clock: clockLabel(run.elapsedMinutes, item.startTime),
      turn: run.turn,
      scene: { id: run.location, name: loc.name, npcs: presentNpcs },
      recentEvents: this.readEvents(run.id, Math.max(0, run.eventSeq - 4)).slice(-4).map(event => ({
        seq: event.seq,
        turn: event.turn,
        kind: event.kind,
        text: cleanText(event.text, 260),
      })),
      phase: item.mode === 'dynamic-novel' ? currentPhase(item, run) : undefined,
    };
  }

  reveal(run, ids) {
    const item = this.caseFor(run.caseId);
    const added = [];
    for (const id of ids || []) {
      if (!item.evidence[id] || run.discoveredEvidence.includes(id)) continue;
      run.discoveredEvidence.push(id);
      added.push({ id, ...item.evidence[id] });
    }
    return added;
  }

  processTimedEvents(run) {
    const item = this.caseFor(run.caseId);
    const fired = [];
    for (const event of item.timedEvents || []) {
      if (run.firedEvents.includes(event.id) || run.elapsedMinutes < event.at) continue;
      run.firedEvents.push(event.id);
      if (event.unlessFlag && run.flags[event.unlessFlag]) continue;
      for (const flag of event.flags || []) run.flags[flag] = true;
      fired.push(this.appendEvent(run, 'world', event.text, { eventId: event.id }));
    }
    return fired;
  }

  resolveIntent(run, intent) {
    const query = cleanText(intent, 500).toLowerCase();
    if (!query) return null;
    if (/(?:前往|去往|去到|回到|返回|来到|上到|下到)/.test(query)) {
      const item = this.caseFor(run.caseId);
      for (const locationId of run.unlockedLocations) {
        if (locationId === run.location) continue;
        const locationName = String(item.locations[locationId]?.name || '').toLowerCase();
        if (locationName && query.includes(locationName)) return `move:${locationId}`;
      }
    }
    let best = null;
    for (const action of this.availableActions(run)) {
      const data = action.id.startsWith('move:') ? null : this.caseFor(run.caseId).actions[action.id];
      const phrases = [action.label, ...(data && data.aliases || [])].map(v => String(v).toLowerCase());
      let score = 0;
      for (const phrase of phrases) {
        if (query.includes(phrase)) score = Math.max(score, 100 + phrase.length);
        for (const token of phrase.split(/[\s，。、：；]+/).filter(v => v.length >= 2)) {
          if (query.includes(token)) score += Math.min(token.length, 6);
        }
      }
      if (!best || score > best.score) best = { id: action.id, score };
    }
    return best && best.score >= 4 ? best.id : null;
  }

  performOne(run, request) {
    const item = this.caseFor(run.caseId);
    const requested = cleanText(request && request.actionId, 120);
    const actionId = requested || this.resolveIntent(run, request && request.intent);
    if (!actionId) {
      return {
        ok: false,
        error: 'intent_not_resolved',
        message: '这个意图还无法由规则引擎可靠判定，因此没有推进时间。',
        suggestions: this.availableActions(run).slice(0, 8),
      };
    }

    if (actionId.startsWith('move:')) {
      const target = actionId.slice(5);
      if (!run.unlockedLocations.includes(target) || !item.locations[target]) {
        return { ok: false, error: 'location_locked', message: '这个地点尚未被发现。' };
      }
      run.location = target;
      run.turn += 1;
      run.elapsedMinutes += 1;
      const event = this.appendEvent(run, 'move', `前往${item.locations[target].name}。`, { location: target });
      const worldEvents = this.processTimedEvents(run);
      return { ok: true, actionId, response: item.locations[target].description, evidence: [], events: [event, ...worldEvents] };
    }

    const action = item.actions[actionId];
    if (!action) return { ok: false, error: 'action_not_found', message: '没有这项行动。' };
    if (run.completedActions.includes(actionId)) {
      return { ok: false, error: 'action_already_completed', message: '这项调查已经完成，案卷中保留着结果。' };
    }
    if (action.location !== run.location) {
      return { ok: false, error: 'wrong_location', message: `需要先前往${item.locations[action.location].name}。` };
    }
    if (!this.hasRequirements(run, action)) {
      return { ok: false, error: 'requirements_not_met', message: '目前还缺少支持这项行动的信息或前置调查。' };
    }

    run.completedActions.push(actionId);
    run.turn += 1;
    run.elapsedMinutes += Math.max(0, Number(action.minutes) || 0);
    for (const flag of action.flags || []) run.flags[flag] = true;
    if (action.moveTo) {
      run.location = action.moveTo;
      if (!run.unlockedLocations.includes(action.moveTo)) run.unlockedLocations.push(action.moveTo);
    }
    const added = this.reveal(run, action.reveal);
    const event = this.appendEvent(run, 'action', action.response, { actionId, location: run.location, evidenceIds: added.map(e => e.id) });
    const worldEvents = this.processTimedEvents(run);
    return { ok: true, actionId, response: action.response, evidence: added, events: [event, ...worldEvents] };
  }

  act(run, body = {}) {
    if (run.status !== 'investigating') throw Object.assign(new Error('run_not_investigating'), { statusCode: 409 });
    const key = cleanText(body.clientActionId, 100);
    if (key && run.processed[key]) {
      return { ...run.processed[key], state: this.publicState(run), deduped: true };
    }
    const expected = Number(body.revision);
    if (Number.isFinite(expected) && expected !== run.revision) {
      throw Object.assign(new Error('revision_conflict'), { statusCode: 409, currentRevision: run.revision });
    }
    const requests = Array.isArray(body.actions) ? body.actions.slice(0, 3) : [body];
    const results = [];
    for (const request of requests) {
      const result = this.performOne(run, request || {});
      results.push(result);
      if (!result.ok) break;
    }
    const changed = results.some(r => r.ok);
    if (changed) this.writeRun(run);
    const storedResponse = { ok: results.every(r => r.ok), results, lastEventSeq: run.eventSeq };
    if (key && changed) {
      run.processed[key] = storedResponse;
      const keys = Object.keys(run.processed);
      for (const old of keys.slice(0, Math.max(0, keys.length - 80))) delete run.processed[old];
      this.writeRun(run);
    }
    return { ...storedResponse, state: this.publicState(run) };
  }

  async actWithExpansion(run, body = {}) {
    const requestedLocation = cleanText(body.locationId, 80);
    const combinedIntent = requestedLocation && cleanText(body.intent, 500);
    let targetLocation = '';
    if (combinedIntent) {
      const item = this.caseFor(run.caseId);
      if (!run.unlockedLocations.includes(requestedLocation) || !item.locations[requestedLocation]) {
        return {
          ok: false,
          error: 'location_locked',
          message: '这个地点尚未被发现。',
          state: this.publicState(run),
          lastEventSeq: run.eventSeq,
        };
      }
      targetLocation = requestedLocation;
    }
    const deterministic = this.act(run, targetLocation ? { ...body, intent: '', actions: undefined } : body);
    if (deterministic.ok || !this.liveModel || !this.liveModel.enabled) return deterministic;
    const requests = Array.isArray(body.actions) ? body.actions : [body];
    if (requests.length !== 1 || deterministic.results[0]?.error !== 'intent_not_resolved') return deterministic;
    const intent = cleanText(requests[0] && requests[0].intent, 500);
    if (!intent) return deterministic;

    const item = this.caseFor(run.caseId);
    const dynamic = item.mode === 'dynamic-novel';
    const expectedRevision = run.revision;
    const phase = dynamic ? currentPhase(item, run) : null;
    const contextRun = targetLocation ? { ...run, location: targetLocation } : run;
    let expansion;
    try {
      expansion = await this.liveModel.expand({
        caseInfo: publicCase(item),
        state: this.publicState(contextRun),
        packet: this.modelPacket(contextRun),
        knownEvidence: this.evidenceFor(run).slice(-12),
        dynamicFacts: (run.dynamicFacts || []).slice(-30),
        privateKernel: dynamic ? item.core : null,
        locations: dynamic ? item.locations : null,
        cast: dynamic ? item.npcs : null,
        npcStates: dynamic ? run.npcStates : null,
        phase,
        canonFacts: dynamic ? (run.canonFacts || []).slice(-60) : null,
        intent,
        brief: body.brief === true || body.narrativeMode === 'brief',
      });
    } catch (error) {
      return {
        ...deterministic,
        liveExpansion: { attempted: true, ok: false, error: cleanText(error.message, 160) || 'live_model_failed' },
      };
    }

    const latest = this.readRun(run.id);
    if (latest.revision !== expectedRevision) {
      throw Object.assign(new Error('revision_conflict_after_model'), { statusCode: 409, currentRevision: latest.revision });
    }
    run = latest;
    if (targetLocation) run.location = targetLocation;

    if (dynamic) {
      const accepted = sanitizeExpansion(expansion, item, run);
      run.turn += 1;
      run.elapsedMinutes += accepted.minutes;
      if (!targetLocation && accepted.playerLocation && run.unlockedLocations.includes(accepted.playerLocation)) {
        run.location = accepted.playerLocation;
      }
      if (!Array.isArray(run.canonFacts)) run.canonFacts = [];
      for (const fact of accepted.facts) {
        if (run.canonFacts.length >= 800) break;
        if (!run.canonFacts.some(existing => existing.text === fact.text)) {
          run.canonFacts.push({ ...fact, turn: run.turn, at: clockLabel(run.elapsedMinutes, item.startTime) });
        }
      }
      applyNpcUpdates(run, item, accepted.npcUpdates);
      if (!run.dynamicEvidence || typeof run.dynamicEvidence !== 'object') run.dynamicEvidence = {};
      const added = [];
      for (const discovery of accepted.discoveries) {
        const duplicate = Object.entries(run.dynamicEvidence).find(([, value]) => value.title === discovery.title && value.text === discovery.text);
        if (duplicate) continue;
        const id = `dynamic_${run.turn}_${crypto.randomBytes(3).toString('hex')}`;
        run.dynamicEvidence[id] = { ...discovery, discoveredAt: clockLabel(run.elapsedMinutes, item.startTime), turn: run.turn };
        run.discoveredEvidence.push(id);
        added.push({ id, ...run.dynamicEvidence[id] });
      }
      run.phase = currentPhase(item, run);
      run.suggestedIntents = accepted.suggestedIntents;
      const event = this.appendEvent(run, 'improvised', accepted.response, {
        intent,
        location: run.location,
        evidenceIds: added.map(value => value.id),
        suggestedIntents: accepted.suggestedIntents,
        liveModel: this.liveModel.publicStatus().model,
      });
      const worldEvents = this.processTimedEvents(run);
      const result = {
        ok: true,
        actionId: null,
        improvised: true,
        response: accepted.response,
        evidence: added,
        events: [event, ...worldEvents],
        suggestedIntents: accepted.suggestedIntents,
      };
      const storedResponse = { ok: true, results: [result], lastEventSeq: run.eventSeq };
      const key = cleanText(body.clientActionId, 100);
      if (key) {
        run.processed[key] = storedResponse;
        const keys = Object.keys(run.processed);
        for (const old of keys.slice(0, Math.max(0, keys.length - 80))) delete run.processed[old];
      }
      this.writeRun(run);
      return { ...storedResponse, state: this.publicState(run), liveExpansion: { attempted: true, ok: true } };
    }

    run.turn += 1;
    run.elapsedMinutes += Math.min(20, Math.max(0, Number(expansion.minutes) || 1));
    if (!Array.isArray(run.dynamicFacts)) run.dynamicFacts = [];
    for (const fact of expansion.facts || []) {
      const cleaned = cleanText(fact, 400);
      if (cleaned && !run.dynamicFacts.includes(cleaned)) run.dynamicFacts.push(cleaned);
    }
    run.dynamicFacts = run.dynamicFacts.slice(-80);
    const event = this.appendEvent(run, 'improvised', expansion.response, {
      intent,
      suggestedIntents: expansion.suggestedIntents,
      liveModel: this.liveModel.publicStatus().model,
    });
    const worldEvents = this.processTimedEvents(run);
    this.writeRun(run);

    const result = {
      ok: true,
      actionId: null,
      improvised: true,
      response: expansion.response,
      evidence: [],
      events: [event, ...worldEvents],
      suggestedIntents: expansion.suggestedIntents,
    };
    const storedResponse = { ok: true, results: [result], lastEventSeq: run.eventSeq };
    const key = cleanText(body.clientActionId, 100);
    if (key) {
      run.processed[key] = storedResponse;
      const keys = Object.keys(run.processed);
      for (const old of keys.slice(0, Math.max(0, keys.length - 80))) delete run.processed[old];
      this.writeRun(run);
    }
    return { ...storedResponse, state: this.publicState(run), liveExpansion: { attempted: true, ok: true } };
  }

  saveTheory(run, body = {}) {
    if (run.status !== 'investigating') throw Object.assign(new Error('run_not_investigating'), { statusCode: 409 });
    const text = cleanText(body.text, 1200);
    if (!text) throw Object.assign(new Error('theory_text_required'), { statusCode: 400 });
    const known = new Set(run.discoveredEvidence);
    const evidenceIds = [...new Set((Array.isArray(body.evidenceIds) ? body.evidenceIds : []).map(String))];
    if (evidenceIds.some(id => !known.has(id))) throw Object.assign(new Error('undiscovered_evidence'), { statusCode: 400 });
    const stance = ['possible', 'favored', 'rejected', 'unresolved'].includes(body.stance) ? body.stance : 'possible';
    const existingId = cleanText(body.id, 48);
    let theory = existingId ? run.theories.find(t => t.id === existingId) : null;
    if (existingId && !theory) throw Object.assign(new Error('theory_not_found'), { statusCode: 404 });
    if (!theory) {
      if (run.theories.length >= MAX_THEORIES) throw Object.assign(new Error('theory_limit_reached'), { statusCode: 409 });
      theory = { id: crypto.randomBytes(6).toString('hex'), createdAt: new Date().toISOString() };
      run.theories.push(theory);
    }
    theory.text = text;
    theory.stance = stance;
    theory.evidenceIds = evidenceIds;
    theory.updatedAt = new Date().toISOString();
    this.appendEvent(run, 'theory', `推理板更新：${text.slice(0, 180)}`, { theoryId: theory.id });
    this.writeRun(run);
    return { ok: true, theory, revision: run.revision };
  }

  conclude(run, body = {}) {
    if (run.status !== 'investigating') throw Object.assign(new Error('run_already_concluded'), { statusCode: 409 });
    const item = this.caseFor(run.caseId);
    const answers = body.answers && typeof body.answers === 'object' ? body.answers : {};
    const cited = [...new Set((Array.isArray(body.evidenceIds) ? body.evidenceIds : []).map(String))];
    const known = new Set(run.discoveredEvidence);
    if (cited.some(id => !known.has(id))) throw Object.assign(new Error('undiscovered_evidence'), { statusCode: 400 });

    const details = [];
    let answerPoints = 0;
    let supportPoints = 0;
    for (const question of item.conclusion.questions) {
      const answer = cleanText(answers[question.id], 80) || 'unknown';
      const allowed = new Set(question.options.map(option => typeof option === 'string' ? option : option.id));
      if (!allowed.has(answer)) throw Object.assign(new Error(`invalid_conclusion_answer:${question.id}`), { statusCode: 400 });
      const correct = answer === item.conclusion.correct[question.id];
      const supports = item.conclusion.support[question.id] || [];
      const supportCount = supports.filter(id => cited.includes(id)).length;
      if (correct) answerPoints += 1;
      const supportNeeded = item.mode === 'dynamic-novel' ? 0 : 2;
      if (supportNeeded === 0 || supportCount >= supportNeeded) supportPoints += 1;
      details.push({ id: question.id, answer, correct, supportCount, supportNeeded });
    }
    const score = Math.round(((answerPoints + supportPoints) / (item.conclusion.questions.length * 2)) * 100);
    let ending = score >= 90 ? 'full_case' : score >= 70 ? 'substantial_truth' : score >= 45 ? 'partial_truth' : 'wrong_accusation';
    for (const rule of item.conclusion.endings || []) {
      const minScore = Number(rule.minScore) || 0;
      const flags = Array.isArray(rule.requiresFlags) ? rule.requiresFlags : [];
      const requiredEvidence = Array.isArray(rule.requiresEvidence) ? rule.requiresEvidence : [];
      if (score >= minScore && flags.every(id => run.flags[id]) && requiredEvidence.every(id => known.has(id))) {
        ending = cleanText(rule.id, 80) || ending;
        break;
      }
    }
    run.status = 'concluded';
    run.conclusion = {
      submittedAt: new Date().toISOString(),
      report: cleanText(body.report, 5000),
      answers,
      evidenceIds: cited,
      score,
      ending,
      details,
    };
    this.appendEvent(run, 'conclusion', `案卷已提交，结案评估 ${score}%。`, { ending });
    this.writeRun(run);
    return {
      ok: true,
      score,
      ending,
      details,
      solution: body.revealSolution === true ? item.conclusion.solutionSummary : undefined,
      state: this.publicState(run),
    };
  }
}

module.exports = { DetectiveEngine, clockLabel };
