'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DetectiveGenerationManager } = require('../detective-generation-manager');
const { normalizeConclusionShape, compileCandidate } = require('../detective-case-generator');
const { validateCasePack } = require('../detective-case-loader');
const fixture = require('./detective-v2-fixture');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'detective-generation-test-'));

function waitFor(check, timeoutMs = 2000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      const value = check();
      if (value) return resolve(value);
      if (Date.now() - started > timeoutMs) return reject(new Error('wait_timeout'));
      setTimeout(poll, 10);
    };
    poll();
  });
}

async function main() {
  try {
    const shaped = normalizeConclusionShape({ conclusion: {
      questions: [{ id: 'responsible' }, { id: 'method' }, { id: 'motive' }],
      correct: ['a', 'b', 'c'], support: [[], [], []],
    } });
    assert.deepStrictEqual(shaped.conclusion.support, { responsible: [], method: [], motive: [] });
    assert.deepStrictEqual(shaped.conclusion.correct, { responsible: 'a', method: 'b', motive: 'c' });

    const loose = JSON.parse(JSON.stringify(fixture));
    delete loose.conclusion;
    delete loose.format;
    delete loose.mode;
    loose.id = '无效 ID';
    loose.conclusionSeed = {
      solutionSummary: '责任人利用既有条件完成案件，并试图用现场假象转移视线。',
      methodDistractors: ['死者因现场意外自行死亡', '外部人员进入后直接行凶'],
      motiveDistractors: ['为了独占经济利益', '为了保护另一名在场人物'],
    };
    const compiled = compileCandidate(loose, 'case-compiled-test');
    validateCasePack(compiled, 'compiled-test');
    assert.strictEqual(compiled.id, 'case-compiled-test');
    assert.deepStrictEqual(compiled.conclusion.support, { responsible: [], method: [], motive: [] });
    assert.ok(compiled.conclusion.questions.every(question => question.options.length >= 2));
    assert.ok(compiled.conclusion.questions.every(question => question.options.some(option => option.id === compiled.conclusion.correct[question.id])));
    let shouldReject = false;
    const manager = new DetectiveGenerationManager({
      dataDir: temp,
      cooldownMs: 0,
      generator: async (spec, options) => {
        options.onStage('validating');
        if (shouldReject) throw Object.assign(new Error('draft_rejected'), { code: 'draft_rejected', reasons: ['物理手法无法成立'] });
        return { id: 'case-test', title: '测试案', subtitle: '无真相泄露', author: { provider: 'test', model: 'test' }, selection: spec };
      },
    });
    assert.ok(manager.options().mysteryTypes.some(item => item.id === 'closed_circle'));
    const queued = manager.create({
      selectionMode: 'roulette', revealMode: 'blind', difficulty: 'hard', mysteryType: 'identity',
      setting: 'old_hotel', atmosphere: 'japanese_eerie', structureTags: ['identity_swap'], violence: 'dark',
    });
    assert.strictEqual(queued.status, 'queued');
    assert.ok(!('mysteryType' in queued.selection), 'blind job leaked mystery type');
    assert.throws(() => manager.create({}), /generation_already_running/);
    const published = await waitFor(() => manager.list(1)[0]?.status === 'published' && manager.list(1)[0]);
    assert.strictEqual(published.result.title, '测试案');

    shouldReject = true;
    const rejectedQueued = manager.create({ difficulty: 'standard' });
    const rejected = await waitFor(() => {
      const item = manager.list(4).find(job => job.id === rejectedQueued.id);
      return item?.status === 'rejected' && item;
    });
    assert.deepStrictEqual(rejected.reasons, ['物理手法无法成立']);
    console.log('detective-generation-manager tests: PASS');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
