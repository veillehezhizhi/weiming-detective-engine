'use strict';

const fs = require('fs');
const path = require('path');

const CASE_ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const PHASES = ['opening', 'investigation', 'pressure', 'closure'];

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value;
}

function text(value, label, max = 5000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${label} must be non-empty text <= ${max}`);
  return value;
}

function list(value, label, min = 0, max = 100) {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw new Error(`${label} must contain ${min}-${max} items`);
  return value;
}

function unique(values, label) {
  if (new Set(values).size !== values.length) throw new Error(`${label} contains duplicates`);
}

function validateConclusion(item, evidence, source) {
  const conclusion = object(item.conclusion, `${source}.conclusion`);
  list(conclusion.questions, `${source}.conclusion.questions`, 1, 12);
  object(conclusion.correct, `${source}.conclusion.correct`);
  object(conclusion.support, `${source}.conclusion.support`);
  conclusion.questions.forEach((question, index) => object(question, `${source}.conclusion.questions.${index}`));
  unique(conclusion.questions.map(question => question.id), `${source}.conclusion.questions`);
  for (const question of conclusion.questions) {
    text(question.id, `${source}.conclusion.question.id`, 80);
    text(question.prompt, `${source}.conclusion.question.prompt`, 500);
    list(question.options, `${source}.conclusion.${question.id}.options`, 2, 12);
    question.options = question.options.map((option, index) => {
      if (typeof option === 'string') return { id: `${question.id}_o${index}`, label: option };
      object(option, `${source}.conclusion.${question.id}.options.${index}`);
      return option;
    });
    const optionIds = question.options.map(option => option.id);
    const rawCorrect = conclusion.correct[question.id];
    if (Number.isInteger(rawCorrect) && question.options[rawCorrect]) {
      conclusion.correct[question.id] = question.options[rawCorrect].id;
    } else if (typeof rawCorrect === 'string' && !optionIds.includes(rawCorrect)) {
      const byLabel = question.options.find(option => option.label === rawCorrect);
      if (byLabel) conclusion.correct[question.id] = byLabel.id;
    }
    if (!Array.isArray(conclusion.support[question.id])) conclusion.support[question.id] = [];
    unique(optionIds, `${source}.conclusion.${question.id}.options`);
    if (!optionIds.includes(conclusion.correct[question.id])) throw new Error(`${source}: correct answer missing from options for ${question.id}`);
    for (const evidenceId of conclusion.support[question.id] || []) {
      if (!evidence[evidenceId]) throw new Error(`${source}: conclusion references unknown evidence ${evidenceId}`);
    }
  }
  text(conclusion.solutionSummary, `${source}.conclusion.solutionSummary`, 12000);
  return conclusion;
}

function validateStaticPack(item, source) {
  text(item.opening, `${source}.opening`, 12000);
  const locations = object(item.locations, `${source}.locations`);
  const evidence = object(item.evidence, `${source}.evidence`);
  const actions = object(item.actions, `${source}.actions`);
  const npcs = object(item.npcs, `${source}.npcs`);
  if (!locations[item.startLocation]) throw new Error(`${source}: startLocation not found`);
  list(item.initialLocations, `${source}.initialLocations`, 1, 80);
  unique(item.initialLocations, `${source}.initialLocations`);
  for (const id of item.initialLocations) if (!locations[id]) throw new Error(`${source}: unknown initial location ${id}`);
  if (!Array.isArray(item.initialEvidence)) item.initialEvidence = [];
  for (const id of item.initialEvidence) if (!evidence[id]) throw new Error(`${source}: unknown initial evidence ${id}`);
  if (!Array.isArray(item.initialQuestions)) item.initialQuestions = [];
  if (Object.keys(locations).length > 80 || Object.keys(evidence).length > 300 || Object.keys(actions).length > 600 || Object.keys(npcs).length > 120) {
    throw new Error(`${source}: pack exceeds safety limits`);
  }
  for (const [id, location] of Object.entries(locations)) {
    text(location.name, `${source}.locations.${id}.name`, 100);
    text(location.description, `${source}.locations.${id}.description`, 3000);
  }
  for (const [id, clue] of Object.entries(evidence)) {
    text(clue.title, `${source}.evidence.${id}.title`, 120);
    text(clue.type, `${source}.evidence.${id}.type`, 60);
    text(clue.text, `${source}.evidence.${id}.text`, 5000);
  }
  for (const [id, npc] of Object.entries(npcs)) {
    text(npc.name, `${source}.npcs.${id}.name`, 100);
    text(npc.role, `${source}.npcs.${id}.role`, 200);
    if (!locations[npc.location]) throw new Error(`${source}: npc ${id} has unknown location`);
  }
  for (const [id, action] of Object.entries(actions)) {
    text(action.label, `${source}.actions.${id}.label`, 240);
    text(action.response, `${source}.actions.${id}.response`, 8000);
    if (!locations[action.location]) throw new Error(`${source}: action ${id} has unknown location`);
    if (action.moveTo && !locations[action.moveTo]) throw new Error(`${source}: action ${id} has unknown moveTo`);
    for (const evidenceId of action.reveal || []) if (!evidence[evidenceId]) throw new Error(`${source}: action ${id} reveals unknown evidence ${evidenceId}`);
  }
  if (!Array.isArray(item.timedEvents)) item.timedEvents = [];
  validateConclusion(item, evidence, source);
  return item;
}

function validateDynamicPack(item, source) {
  item.format = 'detective-novel-v2';
  item.mode = 'dynamic-novel';
  if (!Number.isInteger(item.version) || item.version < 1) throw new Error(`${source}: version must be a positive integer`);
  text(item.startTime, `${source}.startTime`, 5);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(item.startTime)) throw new Error(`${source}: startTime must be HH:MM`);
  text(item.opening, `${source}.opening`, 8000);
  if (!Array.isArray(item.openingPrompts)) item.openingPrompts = [];
  list(item.openingPrompts, `${source}.openingPrompts`, 0, 8).forEach((value, index) => text(value, `${source}.openingPrompts.${index}`, 240));

  const locations = object(item.locations, `${source}.locations`);
  const npcs = object(item.npcs, `${source}.npcs`);
  const evidence = item.evidence && typeof item.evidence === 'object' && !Array.isArray(item.evidence) ? item.evidence : {};
  const deductions = item.deductions && typeof item.deductions === 'object' && !Array.isArray(item.deductions) ? item.deductions : {};
  item.evidence = evidence;
  item.deductions = deductions;
  const core = object(item.core, `${source}.core`);
  const locationIds = Object.keys(locations);
  const npcIds = Object.keys(npcs);
  if (locationIds.length < 1 || locationIds.length > 24) throw new Error(`${source}: dynamic case needs 1-24 starting locations`);
  if (npcIds.length < 4 || npcIds.length > 6) throw new Error(`${source}: dynamic case needs 4-6 active characters`);
  if (!locations[item.startLocation]) throw new Error(`${source}: startLocation not found`);

  for (const [id, location] of Object.entries(locations)) {
    text(location.name, `${source}.locations.${id}.name`, 100);
    text(location.description, `${source}.locations.${id}.description`, 1800);
  }
  for (const [id, npc] of Object.entries(npcs)) {
    text(npc.name, `${source}.npcs.${id}.name`, 100);
    text(npc.role, `${source}.npcs.${id}.role`, 180);
    text(npc.publicBio, `${source}.npcs.${id}.publicBio`, 800);
    if (npc.goal) text(npc.goal, `${source}.npcs.${id}.goal`, 800);
    if (npc.secret) text(npc.secret, `${source}.npcs.${id}.secret`, 1200);
    if (!Array.isArray(npc.knowledge)) npc.knowledge = [];
    list(npc.knowledge, `${source}.npcs.${id}.knowledge`, 0, 20).forEach((value, index) => text(value, `${source}.npcs.${id}.knowledge.${index}`, 500));
    if (!locations[npc.location]) throw new Error(`${source}: npc ${id} has unknown location`);
  }

  text(core.victim, `${source}.core.victim`, 40);
  if (/[，。；：！？“”"'（）()]/.test(core.victim)) {
    throw new Error(`${source}: core.victim must be a name, not a description`);
  }
  if (Object.values(npcs).some(npc => String(npc.name || '').trim() === core.victim.trim())) {
    throw new Error(`${source}: victim must stay in core.victim and must not be an active npc`);
  }
  if (!npcs[core.culpritId]) throw new Error(`${source}: culpritId must reference an npc`);
  text(core.motive, `${source}.core.motive`, 2000);
  text(core.method, `${source}.core.method`, 3000);
  if (!Array.isArray(core.immutableFacts)) core.immutableFacts = [];
  if (!Array.isArray(core.forbiddenLateAdditions)) core.forbiddenLateAdditions = [];
  list(core.immutableFacts, `${source}.core.immutableFacts`, 0, 12).forEach((value, index) => text(value, `${source}.core.immutableFacts.${index}`, 1000));
  list(core.forbiddenLateAdditions, `${source}.core.forbiddenLateAdditions`, 0, 12).forEach((value, index) => text(value, `${source}.core.forbiddenLateAdditions.${index}`, 500));

  item.initialLocations = locationIds;
  item.initialEvidence = [];
  item.initialQuestions = Array.isArray(item.initialQuestions) ? item.initialQuestions.slice(0, 12) : [];
  item.actions = {};
  item.timedEvents = Array.isArray(item.timedEvents) ? item.timedEvents : [];
  validateConclusion(item, evidence, source);
  return item;
}

function validateCasePack(item, source = 'case-pack') {
  object(item, source);
  if (!CASE_ID_RE.test(String(item.id || ''))) throw new Error(`${source}: invalid id`);
  text(item.title, `${source}.title`, 120);
  text(item.subtitle, `${source}.subtitle`, 300);
  if (typeof item.genre === 'string') item.genre = [item.genre];
  if (!Array.isArray(item.genre)) item.genre = [];
  item.genre = item.genre.slice(0, 8).map(value => String(value || '').trim().slice(0, 80)).filter(Boolean);
  if (!item.estimated || typeof item.estimated !== 'object' || Array.isArray(item.estimated)) {
    item.estimated = item.estimated ? { minutes: item.estimated } : {};
  }
  return item.mode === 'dynamic-novel' || item.format === 'detective-novel-v2'
    ? validateDynamicPack(item, source)
    : validateStaticPack(item, source);
}

function loadJsonDirectory(directory, diagnostics, validate = true) {
  const loaded = [];
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const name of fs.readdirSync(directory).filter(name => name.endsWith('.json')).sort()) {
    const file = path.join(directory, name);
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('file is not a regular JSON pack or exceeds 2 MiB');
      const item = JSON.parse(fs.readFileSync(file, 'utf8'));
      loaded.push(validate ? validateCasePack(item, name) : item);
      diagnostics.push({ file: name, ok: true });
    } catch (error) {
      diagnostics.push({ file: name, ok: false, error: String(error.message || error).slice(0, 300) });
    }
  }
  return loaded;
}

function loadCases(dataDir) {
  const diagnostics = [];
  const root = path.join(path.resolve(dataDir), 'detective-case-packs');
  const approvedDir = path.join(root, 'approved');
  const draftsDir = path.join(root, 'drafts');
  const rejectedDir = path.join(root, 'rejected');
  fs.mkdirSync(draftsDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(rejectedDir, { recursive: true, mode: 0o700 });
  const cases = new Map();
  for (const item of loadJsonDirectory(approvedDir, diagnostics, true)) {
    if (cases.has(item.id)) diagnostics.push({ file: item.id, ok: false, error: `duplicate case id: ${item.id}` });
    else cases.set(item.id, item);
  }
  return { cases, diagnostics, approvedDir, draftsDir, rejectedDir };
}

function listDrafts(dataDir) {
  const root = path.join(path.resolve(dataDir), 'detective-case-packs', 'drafts');
  const diagnostics = [];
  const drafts = loadJsonDirectory(root, diagnostics, false).map(item => ({
    id: String(item.id || ''),
    title: String(item.title || '未命名案件'),
    subtitle: String(item.subtitle || ''),
    genre: Array.isArray(item.genre) ? item.genre.slice(0, 8) : [],
    status: 'pending_review',
    generatedAt: item.generatedAt || null,
  })).filter(item => CASE_ID_RE.test(item.id));
  return { drafts, diagnostics };
}

function publicPackSchema() {
  return {
    format: 'detective-novel-v2',
    publication: '由宿主应用或 CLI 手动发起；只通过结构与硬矛盾校验的案件会进入 approved。',
    immutable: ['core.culpritId', 'core.motive', 'core.method'],
    commonApi: [
      'GET /api/detective/cases', 'GET /api/detective/drafts', 'POST /api/detective/runs',
      'GET /api/detective/runs/:id/packet', 'POST /api/detective/runs/:id/actions',
      'GET /api/detective/runs/:id/evidence', 'POST /api/detective/runs/:id/theories',
      'GET /api/detective/runs/:id/conclusion', 'POST /api/detective/runs/:id/conclude',
    ],
  };
}

module.exports = { loadCases, listDrafts, validateCasePack, publicPackSchema, PHASES };
