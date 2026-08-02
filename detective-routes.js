'use strict';

const APP = require('./app-config');
const { DetectiveEngine } = require('./detective-engine');
const { listDrafts, publicPackSchema } = require('./detective-case-loader');
const { DetectiveLiveModel } = require('./detective-live-model');
const { DetectiveGenerationManager } = require('./detective-generation-manager');

const liveModel = new DetectiveLiveModel(APP.DETECTIVE_LIVE);
const engine = new DetectiveEngine({ dataDir: APP.DATA_DIR, liveModel });
const generationManager = new DetectiveGenerationManager({ dataDir: APP.DATA_DIR });

function send(res, status, body, cors) {
  res.writeHead(status, {
    ...cors,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function tokenFrom(req) {
  const auth = String(req.headers.authorization || '');
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  return String(req.headers['x-game-token'] || '').trim();
}

function compactCursor(state, lastEventSeq) {
  if (!state) return { lastEventSeq };
  return {
    revision: state.revision,
    turn: state.turn,
    clock: state.clock,
    status: state.status,
    phase: state.phase,
    location: state.location ? { id: state.location.id, name: state.location.name } : undefined,
    lastEventSeq,
  };
}

function compactActionResponse(result) {
  const state = result && result.state;
  const cursor = compactCursor(state, result && result.lastEventSeq);
  if (!result || !result.ok) {
    const failure = result && Array.isArray(result.results) ? result.results.find(item => item && !item.ok) : null;
    return {
      ok: false,
      error: failure?.error || result?.error || 'action_failed',
      message: failure?.message || result?.message || '行动没有推进。',
      cursor,
      liveExpansion: result?.liveExpansion,
    };
  }
  const deltas = (result.results || []).map(item => ({
    response: item.response || '',
    evidence: item.evidence || [],
    events: (item.events || []).filter(event => event && event.text !== item.response),
  }));
  return {
    ok: true,
    delta: deltas.length === 1 ? deltas[0] : deltas,
    cursor,
    deduped: result.deduped === true || undefined,
  };
}

function compactPacket(packet) {
  return {
    protocol: packet.protocol,
    runId: packet.runId,
    revision: packet.revision,
    clock: packet.clock,
    turn: packet.turn,
    location: packet.scene ? { id: packet.scene.id, name: packet.scene.name } : undefined,
    events: packet.newEvents,
    evidence: packet.recentEvidence,
    phase: packet.phase,
    lastEventSeq: packet.lastEventSeq,
  };
}

function loadAuthorized(req, runId) {
  const run = engine.readRun(runId);
  engine.authorize(run, tokenFrom(req));
  return run;
}

function sameOriginGenerationRequest(req) {
  const host = String(req.headers.host || '').toLowerCase();
  if (!host) return false;
  for (const raw of [req.headers.origin, req.headers.referer]) {
    if (!raw) continue;
    try {
      if (new URL(String(raw)).host.toLowerCase() === host) return true;
    } catch (_) {}
  }
  return false;
}

async function handleDetectiveRoutes(req, res, parseBody, cors) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'GET' && pathname === '/api/detective/health') {
    send(res, 200, {
      ok: true,
      game: '未明档案',
      engine: 'detective-v2',
      cases: engine.listCases().length,
      liveExpansion: liveModel.publicStatus(),
    }, cors);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/detective/meta') {
    send(res, 200, {
      ok: true,
      game: { id: 'unresolved-archives', title: '未明档案', protocol: 'detective-turn-v2' },
      liveExpansion: liveModel.publicStatus(),
      casePack: publicPackSchema(),
      cases: engine.listCases(),
    }, cors);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/detective/cases') {
    send(res, 200, { ok: true, cases: engine.listCases() }, cors);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/detective/drafts') {
    const result = listDrafts(APP.DATA_DIR);
    send(res, 200, { ok: true, drafts: result.drafts }, cors);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/detective/generation/options') {
    send(res, 200, { ok: true, options: generationManager.options() }, cors);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/detective/generation/jobs') {
    send(res, 200, { ok: true, jobs: generationManager.list(url.searchParams.get('limit')) }, cors);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/detective/generation/jobs') {
    if (!sameOriginGenerationRequest(req)) {
      send(res, 403, { ok: false, error: 'same_origin_required' }, cors);
      return true;
    }
    const body = await parseBody(req);
    send(res, 202, { ok: true, job: generationManager.create(body) }, cors);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/detective/history') {
    send(res, 200, { ok: true, sessions: engine.history(url.searchParams.get('limit'), url.searchParams.get('player')) }, cors);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/detective/runs') {
    const body = await parseBody(req);
    const fallback = engine.listCases()[0]?.id;
    if (!fallback && !body.caseId) throw Object.assign(new Error('no_approved_cases'), { statusCode: 409 });
    const created = engine.createRun(String(body.caseId || fallback), body.player);
    send(res, 201, { ok: true, token: created.token, state: created.run }, cors);
    return true;
  }

  const match = pathname.match(/^\/api\/detective\/runs\/([a-f0-9]{24})(?:\/(packet|evidence|timeline|events|actions|theories|conclusion|conclude))?$/);
  if (!match) return false;
  const runId = match[1];
  const resource = match[2] || 'state';
  const run = loadAuthorized(req, runId);

  if (req.method === 'GET' && resource === 'state') {
    send(res, 200, { ok: true, state: engine.publicState(run) }, cors);
    return true;
  }
  if (req.method === 'GET' && resource === 'packet') {
    const packet = engine.packet(run, Number(url.searchParams.get('since')) || 0);
    send(res, 200, { ok: true, packet: url.searchParams.get('view') === 'compact' ? compactPacket(packet) : packet }, cors);
    return true;
  }
  if (req.method === 'GET' && resource === 'evidence') {
    send(res, 200, { ok: true, evidence: engine.evidenceFor(run) }, cors);
    return true;
  }
  if (req.method === 'GET' && resource === 'timeline') {
    send(res, 200, { ok: true, timeline: engine.timelineFor(run) }, cors);
    return true;
  }
  if (req.method === 'GET' && resource === 'conclusion') {
    send(res, 200, { ok: true, conclusion: engine.conclusionForm(run) }, cors);
    return true;
  }
  if (req.method === 'GET' && resource === 'events') {
    send(res, 200, { ok: true, events: engine.readEvents(run.id, Number(url.searchParams.get('since')) || 0) }, cors);
    return true;
  }
  if (req.method === 'POST' && resource === 'actions') {
    const body = await parseBody(req);
    const compact = url.searchParams.get('view') === 'compact' || body.view === 'compact';
    if (compact && body.brief === undefined) body.brief = true;
    const result = await engine.actWithExpansion(run, body);
    send(res, 200, compact ? compactActionResponse(result) : result, cors);
    return true;
  }
  if (req.method === 'POST' && resource === 'theories') {
    const body = await parseBody(req);
    send(res, 200, engine.saveTheory(run, body), cors);
    return true;
  }
  if (req.method === 'POST' && resource === 'conclude') {
    const body = await parseBody(req);
    send(res, 200, engine.conclude(run, body), cors);
    return true;
  }

  send(res, 405, { ok: false, error: 'method_not_allowed' }, cors);
  return true;
}

module.exports = { handleDetectiveRoutes, engine, generationManager };
