'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const APP = require('./app-config');
const { DetectiveAuthorModel, parseJson } = require('./detective-author-model');
const { validateCasePack } = require('./detective-case-loader');
const { normalizeGenerationSpec, describeGenerationSpec } = require('./detective-generation-options');

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporary, file);
}

function authorConfigs() {
  return [
    {
      id: 'configured', label: 'Configured author model', provider: APP.DETECTIVE_AUTHOR.provider,
      config: { ...APP.DETECTIVE_AUTHOR },
    },
  ];
}

function availableAuthorModels() {
  const available = authorConfigs().filter(item => new DetectiveAuthorModel(item.config).enabled);
  return [
    { id: 'auto', label: '自动选择', provider: APP.DETECTIVE_AUTHOR.provider, model: APP.DETECTIVE_AUTHOR.model },
    ...available.map(item => ({ id: item.id, label: item.label, provider: item.provider, model: item.config.model })),
  ];
}

function resolveAuthor(spec) {
  const selected = spec.authorModel === 'auto'
    ? authorConfigs().find(item => item.config.provider === APP.DETECTIVE_AUTHOR.provider && item.config.model === APP.DETECTIVE_AUTHOR.model)
      || authorConfigs()[0]
    : authorConfigs().find(item => item.id === spec.authorModel);
  if (!selected) throw Object.assign(new Error('author_model_not_available'), { code: 'author_model_not_available' });
  const model = new DetectiveAuthorModel(selected.config);
  if (!model.enabled) throw Object.assign(new Error('author_model_not_configured'), { code: 'author_model_not_configured' });
  const fallbacks = authorConfigs()
    .filter(item => item.id !== selected.id)
    .map(item => ({ ...item, model: new DetectiveAuthorModel(item.config) }))
    .filter(item => item.model.enabled);
  const candidates = [{ ...selected, model }, ...fallbacks];
  const unavailable = new Set();
  const resilient = { current: candidates[0] };
  resilient.model = {
    async complete(messages, options = {}) {
      let lastError;
      for (const candidate of candidates.filter(item => !unavailable.has(item.id))) {
        try {
          const content = await candidate.model.complete(messages, options);
          resilient.current = candidate;
          return content;
        } catch (error) {
          unavailable.add(candidate.id);
          lastError = error;
        }
      }
      throw lastError || new Error('detective_author_not_available');
    },
  };
  Object.defineProperties(resilient, {
    provider: { get: () => resilient.current.provider },
    config: { get: () => resilient.current.config },
  });
  return resilient;
}

function difficultyInstruction(id) {
  if (id === 'light') return '轻量：4名活人、4—5个地点、一个核心矛盾和少量误导，预计8—12回合可以完成，但答案不能直接写在开场。';
  if (id === 'hard') return '困难：5—6名活人、6—8个地点、多层不在场证明或交叉矛盾，至少两条合理误导，预计18—26回合；难度来自推理关系，不来自堆字或隐瞒必要信息。';
  return '标准：4—5名活人、5—7个地点、一条完整证据链与一至两条合理误导，预计12—18回合。';
}

function compactText(value, max = 260) {
  return String(value || '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function stableShuffle(values, seed) {
  return [...values].map((value, index) => ({
    value,
    rank: crypto.createHash('sha256').update(`${seed}:${index}:${JSON.stringify(value)}`).digest('hex'),
  })).sort((a, b) => a.rank.localeCompare(b.rank)).map(item => item.value);
}

function uniqueTexts(values, correct, fallback = []) {
  const seen = new Set([correct]);
  const out = [];
  for (const value of [...values, ...fallback]) {
    const item = compactText(value, 260);
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= 4) break;
  }
  return out;
}

function existingConclusionDistractors(candidate, questionId) {
  const conclusion = candidate && candidate.conclusion;
  const questions = Array.isArray(conclusion?.questions) ? conclusion.questions : [];
  const question = questions.find(item => item && typeof item === 'object' && item.id === questionId);
  if (!question || !Array.isArray(question.options)) return [];
  const correct = conclusion?.correct && typeof conclusion.correct === 'object' ? conclusion.correct[questionId] : '';
  return question.options.filter(option => typeof option === 'string' || option?.id !== correct)
    .map(option => typeof option === 'string' ? option : option?.label || option?.text);
}

function compileCandidate(candidate, generatedId) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new Error('generated_candidate_must_be_object');
  candidate.id = /^[a-z0-9][a-z0-9-]{2,63}$/.test(String(candidate.id || '')) ? candidate.id : generatedId;
  candidate.format = 'detective-novel-v2';
  candidate.mode = 'dynamic-novel';
  candidate.version = Number.isInteger(candidate.version) && candidate.version > 0 ? candidate.version : 1;
  candidate.genre = Array.isArray(candidate.genre) ? candidate.genre : ['推理', '悬疑'];
  candidate.estimated = candidate.estimated && typeof candidate.estimated === 'object' && !Array.isArray(candidate.estimated)
    ? candidate.estimated : { time: compactText(candidate.estimated, 80) || '约2小时' };
  candidate.openingPrompts = Array.isArray(candidate.openingPrompts) ? candidate.openingPrompts.slice(0, 5) : [];
  candidate.deductions = {};
  candidate.evidence = {};
  candidate.timedEvents = [];
  candidate.actions = {};
  candidate.initialEvidence = [];
  candidate.initialQuestions = [];

  const core = candidate.core && typeof candidate.core === 'object' ? candidate.core : {};
  const npcs = candidate.npcs && typeof candidate.npcs === 'object' && !Array.isArray(candidate.npcs) ? candidate.npcs : {};
  const oldConclusion = candidate.conclusion && typeof candidate.conclusion === 'object' && !Array.isArray(candidate.conclusion)
    ? candidate.conclusion : {};
  const seedData = candidate.conclusionSeed && typeof candidate.conclusionSeed === 'object' ? candidate.conclusionSeed : oldConclusion;
  const decoys = seedData.decoys && typeof seedData.decoys === 'object' ? seedData.decoys : {};

  const responsibleOptions = stableShuffle(Object.entries(npcs).map(([id, npc]) => ({
    id: `responsible_${id}`,
    label: compactText(npc?.name, 100) || id,
  })), `${candidate.id}:responsible`);
  const responsibleCorrect = `responsible_${core.culpritId}`;

  const correctMethod = compactText(core.method, 260);
  const methodSources = [
    ...(Array.isArray(seedData.methodDistractors) ? seedData.methodDistractors : []),
    ...(Array.isArray(decoys.method) ? decoys.method : []),
    ...existingConclusionDistractors(candidate, 'method'),
  ];
  const methodAlternatives = uniqueTexts(methodSources, correctMethod);
  const methodOptions = stableShuffle([
    { id: 'method_correct', label: correctMethod },
    ...methodAlternatives.map((label, index) => ({ id: `method_alt_${index + 1}`, label })),
  ], `${candidate.id}:method`);

  const correctMotive = compactText(core.motive, 260);
  const motiveSources = [
    ...(Array.isArray(seedData.motiveDistractors) ? seedData.motiveDistractors : []),
    ...(Array.isArray(decoys.motive) ? decoys.motive : []),
    ...existingConclusionDistractors(candidate, 'motive'),
  ];
  const motiveAlternatives = uniqueTexts(motiveSources, correctMotive);
  const motiveOptions = stableShuffle([
    { id: 'motive_correct', label: correctMotive },
    ...motiveAlternatives.map((label, index) => ({ id: `motive_alt_${index + 1}`, label })),
  ], `${candidate.id}:motive`);

  const solutionSummary = compactText(oldConclusion.solutionSummary || seedData.solutionSummary, 12000);
  if (!methodAlternatives.length) throw new Error('generated_candidate_missing_method_distractors');
  if (!motiveAlternatives.length) throw new Error('generated_candidate_missing_motive_distractors');
  if (!solutionSummary) throw new Error('generated_candidate_missing_solution_summary');

  candidate.conclusion = {
    questions: [
      { id: 'responsible', prompt: '谁应为这起案件负责？', options: responsibleOptions },
      { id: 'method', prompt: '死亡是如何发生的？', options: methodOptions },
      { id: 'motive', prompt: '凶手的核心动机是什么？', options: motiveOptions },
    ],
    correct: { responsible: responsibleCorrect, method: 'method_correct', motive: 'motive_correct' },
    support: { responsible: [], method: [], motive: [] },
    solutionSummary,
  };
  delete candidate.conclusionSeed;
  return candidate;
}

function authorSystem() {
  return [
    '你为一款自由调查的私人侦探游戏设计“案件种子”，不是预写整篇小说。',
    '可以借鉴经典侦探小说的悬念、误导与公平性，但不得照抄任何现成作品、人物或核心诡计。',
    '玩家是唯一私人侦探。opening 必须用第二人称“你”，不能出现另一个探长替玩家调查。',
    '不要预写证据表、推论表、人物轨迹、固定谎言、完整时间线或行动路线。运行时模型会根据玩家行动生成具体玩法。',
    '只锁死三项真相：凶手是谁、为什么、死亡如何发生。它们从开案起不可更改。',
    '开案人物池必须包含所有可能影响案件的人，游玩中不会新增证人、嫌疑人、帮凶或关键关系。',
    '作案手段必须在时间、空间、人体能力和物理规律上可行；不要使用双胞胎、失忆、梦境、真正超自然、万能变装、随机精神病或结尾新角色。',
    'npcs 必须包含4—6名活着的调查人物，只提供开场可见身份与关系；不要替运行时写死每个人将如何撒谎、何时行动或暴露什么。',
    '当前 schema 只支持一名死者。被害人只写在 core.victim，绝不能放进可行动的 npcs，也不能在运行时临时增加死者。',
    '若 opening 使用匿名信或神秘邀约，发送者或安排者必须是人物池中的既有 NPC；否则不要使用。',
    '密室或不可能犯罪必须写清门锁、尺寸、受力、操作顺序与离开路径；一句含糊的机关名称不能算手法。',
    '气氛可以诡异、压迫甚至恐怖，但最终责任人、行为、动机必须明确；不能把时间、爱情或命运说成真正凶手。',
    '只输出一个 JSON 对象，不要 Markdown 代码块和解释。',
  ].join('\n');
}

function authorUser(spec) {
  const labels = describeGenerationSpec(spec);
  return [
    '设计一宗全新案件。JSON 必须使用以下顶层字段：',
    'id, title, subtitle, genre, estimated, startTime(HH:MM), opening, openingPrompts, startLocation, locations, npcs, core, conclusionSeed。genre 必须是字符串数组；estimated 必须是对象。其余工程字段由后端本地编译，不要自行添加。',
    `本次生成要求：难度=${labels.difficulty}；核心推理类型=${labels.mysteryType}；结构倾向=${labels.structureTags.join('、')}；地点=${labels.setting}；氛围=${labels.atmosphere}；内容强度=${labels.violence}。`,
    spec.setting === 'model_choice'
      ? '地点由你自行设计：不要从固定场景列表照选，创造一个适合公平推理、具有明确空间关系的新地点。'
      : '必须使用指定地点作为主要案件舞台，但具体建筑结构与环境细节由你原创。',
    difficultyInstruction(spec.difficulty),
    spec.violence === 'dark'
      ? '允许血迹、异常现场与危险感，但禁止露骨伤口、器官、虐杀过程和以血腥替代悬疑。'
      : '不描写尸体细节或伤势，用现场异常、证词和时间压力制造悬疑。',
    '类型与标签是创作约束，不要把“身份替换”“共犯疑云”等机制词直接写进 title、subtitle、opening 或玩家可见 genre，以免剧透。',
    'locations 为对象，每项含 name、description。所有 locations、npcs 的对象键及引用 id 只能使用小写英文字母、数字和下划线。',
    'npcs 为对象，每项只含 name、role、location、publicBio；必须有4—6名活人，不包含 core.victim 指定的死者。',
    'core 只含 victim、culpritId、motive、method。victim 必须只是死者姓名（2—40字），不能写人物介绍或句子。不要加入客观时间线、证据清单或推理步骤。',
    'deductions 必须是空对象 {}；evidence 必须是空对象 {}；timedEvents 必须是空数组 []。',
    '不要编写工程化的结案题结构。只需额外给出 conclusionSeed={"solutionSummary":"完整结案真相","methodDistractors":["2—4个合理但错误的方法"],"motiveDistractors":["2—4个合理但错误的动机"]}；后端会本地生成题目、选项ID、正确答案映射和 support。',
    'opening 只呈现开场谜面，不泄露后台真相。openingPrompts 提供3—5个自然调查方向，不是固定路线。',
    '不要使用钟楼、芭蕾舞者、七楼、死者语音、隐藏夹层或古董伪造；不要重复天文台密室、复制钥匙与学术成果剽窃组合。',
  ].join('\n');
}

async function askForCandidate(author, spec, generatedId, extra = '', previous = null) {
  const repairContext = previous ? `\n\n这是上一版 JSON。只修复指出的问题，保留其余设计：\n${JSON.stringify(previous)}` : '';
  const content = await author.model.complete([
    { role: 'system', content: authorSystem() },
    { role: 'user', content: `${authorUser(spec)}${extra ? `\n\n修复要求：\n${extra}` : ''}${repairContext}` },
  ], { temperature: extra ? 0.55 : 0.82 });
  const candidate = parseJson(content);
  return compileCandidate(candidate, generatedId);
}

async function critique(author, candidate, spec) {
  const prompt = [
    '你是案件种子的逻辑校对员。只检查会让案件无法运行的硬伤，不评价文风，也不要要求预写证据或路线。',
    `确认案件确实符合指定难度与类型：${JSON.stringify(describeGenerationSpec(spec))}。`,
    '只寻找：凶手不在人物池、核心动机与人物关系矛盾、致死手法物理上明显不可能、opening直接泄露答案、真相依赖人物池外的新关键人物、难度只是堆字、JSON字段不符合要求。',
    '只返回 JSON：{"approved":true或false,"fatalIssues":["具体问题"],"repairInstructions":["具体修复要求"]}。',
    JSON.stringify(candidate),
  ].join('\n');
  return parseJson(await author.model.complete([
    { role: 'system', content: '你只做案件种子的一致性与公平性校验。没有明确硬伤就批准，不把个人审美当成拒绝理由。' },
    { role: 'user', content: prompt },
  ], { temperature: 0.15, maxTokens: 2400 }));
}

function normalizeConclusionShape(candidate) {
  const conclusion = candidate && candidate.conclusion;
  if (!conclusion || typeof conclusion !== 'object' || Array.isArray(conclusion)) return candidate;
  const questions = Array.isArray(conclusion.questions) ? conclusion.questions : [];
  const objectQuestions = questions.every(question => question && typeof question === 'object' && !Array.isArray(question));
  if (objectQuestions && Array.isArray(conclusion.support)) {
    conclusion.support = Object.fromEntries(questions.map((question, index) => [question.id, Array.isArray(conclusion.support[index]) ? conclusion.support[index] : []]));
  }
  if (objectQuestions && Array.isArray(conclusion.correct)) {
    conclusion.correct = Object.fromEntries(questions.map((question, index) => [question.id, conclusion.correct[index]]));
  }
  return candidate;
}

async function repairConclusion(author, candidate) {
  const context = {
    npcs: Object.fromEntries(Object.entries(candidate.npcs || {}).map(([id, npc]) => [id, { name: npc.name, role: npc.role }])),
    core: candidate.core,
    existingConclusion: candidate.conclusion,
  };
  const prompt = [
    '只修复侦探案件的 conclusion，不要重写案件，不要输出其他顶层字段。',
    '必须只返回一个 conclusion JSON 对象，严格包含 questions、correct、support、solutionSummary。',
    'questions 必须恰好三个对象，id 固定为 responsible、method、motive；每个对象必须有 prompt 和 2—6 个 {id,label} 选项。',
    'correct 必须是对象，三个键分别指向对应题目中真实存在的 option id。',
    'support 必须严格是 {"responsible":[],"method":[],"motive":[]}，不得使用数组。',
    '责任人选项只能来自 npcs；方法与动机的错误选项要合理但不能与真相等价。',
    JSON.stringify(context),
  ].join('\n');
  const content = await author.model.complete([
    { role: 'system', content: '你是 JSON 结构修复器。只返回要求的 conclusion 对象，不要 Markdown 或解释。' },
    { role: 'user', content: prompt },
  ], { temperature: 0.2, maxTokens: 2600 });
  const repaired = parseJson(content);
  candidate.conclusion = repaired.conclusion && typeof repaired.conclusion === 'object' ? repaired.conclusion : repaired;
  return normalizeConclusionShape(candidate);
}

async function validateWithTargetedRepair(author, candidate, source, stage) {
  normalizeConclusionShape(candidate);
  try {
    validateCasePack(candidate, source);
    return candidate;
  } catch (error) {
    const message = String(error.message || error);
    if (!/\.conclusion|correct answer missing from options|conclusion references unknown evidence/.test(message)) throw error;
    stage('repairing');
    await repairConclusion(author, candidate);
    stage('validating');
    validateCasePack(candidate, `${source}-conclusion-repair`);
    return candidate;
  }
}

async function generateDetectiveCase(inputSpec = {}, options = {}) {
  const models = availableAuthorModels();
  const spec = normalizeGenerationSpec(inputSpec, models);
  const author = resolveAuthor(spec);
  const root = path.join(APP.DATA_DIR, 'detective-case-packs');
  const approvedDir = path.join(root, 'approved');
  const rejectedDir = path.join(root, 'rejected');
  const generatedId = `case-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}`;
  const stage = typeof options.onStage === 'function' ? options.onStage : () => {};
  let candidate;
  let review = { approved: false, fatalIssues: [], repairInstructions: [] };
  let repairNotes = [];
  const maxAttempts = 3;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    stage(attempt === 0 ? 'generating' : 'repairing');
    const previous = candidate || null;
    const extra = attempt === 0 ? '' : [
      `这是同一任务的第 ${attempt + 1} 次后端自动修复。必须直接修改案件 JSON，不要解释。`,
      ...repairNotes.slice(0, 16).map(value => `- ${value}`),
      attempt === maxAttempts - 1 ? '- 如果原手法无法修通，就保留用户选择与人物规模，重写冲突的真相和开场部分。' : '',
    ].filter(Boolean).join('\n');
    try {
      candidate = await askForCandidate(author, spec, generatedId, extra, previous);
      stage('validating');
      await validateWithTargetedRepair(author, candidate, `generated-case-attempt-${attempt + 1}`, stage);
      review = await critique(author, candidate, spec);
      if (review.approved === true) break;
      repairNotes = [...(review.fatalIssues || []), ...(review.repairInstructions || [])]
        .map(value => String(value)).filter(Boolean);
    } catch (error) {
      repairNotes = [String(error.message || error)];
      review = { approved: false, fatalIssues: repairNotes, repairInstructions: [] };
    }
  }

  if (review.approved !== true) {
    const reasons = [...(review.fatalIssues || []), ...repairNotes]
      .map(value => String(value).slice(0, 300)).filter(Boolean).slice(0, 8);
    const failed = { generatedAt: new Date().toISOString(), selection: spec, candidate, review, repairNotes };
    const failedId = candidate && candidate.id ? candidate.id : 'invalid';
    const file = path.join(rejectedDir, `${Date.now()}-${failedId}.json`);
    if (!options.dryRun) atomicWriteJson(file, failed);
    const error = Object.assign(new Error('draft_rejected'), { code: 'draft_rejected', reasons });
    throw error;
  }

  stage('publishing');
  candidate.generatedAt = new Date().toISOString();
  candidate.generation = {
    provider: author.provider,
    model: author.config.model,
    selection: spec,
    public: {
      difficulty: spec.difficulty,
      setting: spec.setting,
      atmosphere: spec.atmosphere,
      genre: ['推理', '悬疑'],
    },
    review: { approved: true, fatalIssues: [], repairInstructions: [] },
  };
  validateCasePack(candidate, 'generated-case-final');
  const file = path.join(approvedDir, `${candidate.id}.json`);
  if (!options.dryRun) atomicWriteJson(file, candidate);
  return {
    ok: true, published: !options.dryRun, dryRun: Boolean(options.dryRun),
    id: candidate.id, title: candidate.title, subtitle: candidate.subtitle,
    author: { provider: author.provider, model: author.config.model },
    selection: spec, file,
  };
}

module.exports = { generateDetectiveCase, availableAuthorModels, atomicWriteJson, normalizeConclusionShape, compileCandidate };
