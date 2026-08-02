'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DetectiveEngine, clockLabel } = require('../detective-engine');
const { validateCasePack } = require('../detective-case-loader');
const fixture = require('./detective-v2-fixture');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'detective-engine-test-'));
const approvedDir = path.join(temp, 'detective-case-packs', 'approved');
fs.mkdirSync(approvedDir, { recursive: true });
fs.writeFileSync(path.join(approvedDir, `${fixture.id}.json`), JSON.stringify(fixture));

const fakeLiveModel = {
  enabled: true,
  publicStatus: () => ({ configured: true, enabled: true, provider: 'test', model: 'test-director' }),
  async expand(context) {
    assert.strictEqual(context.privateKernel.culpritId, 'zhao');
    assert.ok(['仔细检查桌上的茶杯', '到植物档案室检查书架背后'].includes(context.intent));
    return {
      response: '你把杯子移到灯下，杯底黏着一圈极薄的糖壳；它不像普通方糖自然融化后留下的形状。',
      minutes: 20,
      facts: [{ text: '杯子被移到大厅灯下检查。', kind: 'soft' }],
      npcUpdates: [{ id: 'lin', mood: '明显紧张' }, { id: 'not-an-npc', location: 'hall' }],
      discoveries: [
        { title: '杯底糖壳', type: 'physical', text: '杯底残留一层不正常的薄糖壳。' },
        { title: '杯沿划痕', type: 'observation', text: '杯沿留有一道新鲜划痕。' },
        { title: '不应被接收的第三条', type: 'observation', text: '单回合线索数量必须受到限制。' },
      ],
      suggestedIntents: ['询问林岚是谁准备了方糖', '检查茶壶里是否也有毒物'],
    };
  },
};

async function main() {
  try {
    const engine = new DetectiveEngine({ dataDir: temp, liveModel: fakeLiveModel });
    const cases = engine.listCases();
    assert.strictEqual(cases.length, 1);
    assert.strictEqual(cases[0].id, 'garden-test-case');
    assert.strictEqual(cases[0].mode, 'dynamic-novel');
    assert.ok(!JSON.stringify(cases).includes('culpritId'), 'case listing leaked private truth');
    assert.strictEqual(clockLabel(0, '21:30'), '21:30');

    const created = engine.createRun('garden-test-case', 'detective');
    assert.match(created.token, /^[A-Za-z0-9_-]+$/);
    let run = engine.readRun(created.run.id);
    assert.strictEqual(run.schemaVersion, 2);
    assert.strictEqual(run.location, 'hall');
    assert.strictEqual(created.run.clock, '21:30');
    assert.strictEqual(created.run.phase, 'opening');
    assert.strictEqual(run.suggestedIntents.length, 3);
    assert.throws(() => engine.authorize(run, 'wrong'), /invalid_game_token/);
    engine.authorize(run, created.token);

    const packet = engine.packet(run, 0);
    assert.ok(packet.actions.some(action => action.id === 'move:library'));
    assert.ok(packet.scene.npcs.some(npc => npc.id === 'lin'));
    assert.ok(!JSON.stringify(packet).includes('骗保账目'), 'packet leaked motive');

    const acted = await engine.actWithExpansion(run, {
      intent: '仔细检查桌上的茶杯', clientActionId: 'dynamic-1', revision: run.revision,
    });
    assert.strictEqual(acted.ok, true, JSON.stringify(acted));
    assert.strictEqual(acted.results[0].improvised, true);
    assert.strictEqual(acted.results[0].evidence.length, 2);
    assert.strictEqual(acted.results[0].evidence[0].title, '杯底糖壳');
    run = engine.readRun(run.id);
    assert.strictEqual(run.elapsedMinutes, 20);
    assert.strictEqual(run.npcStates.lin.mood, '明显紧张');
    assert.ok(run.canonFacts.some(item => item.text.includes('杯子被移到')));
    assert.ok(run.firedEvents.includes('rain'), 'free expansion did not fire timed event');
    assert.strictEqual(Object.keys(run.dynamicEvidence).length, 2);
    assert.strictEqual(engine.timelineFor(run).at(-1).kind, 'world');

    const combined = await engine.actWithExpansion(run, {
      locationId: 'library', intent: '到植物档案室检查书架背后', brief: true,
      clientActionId: 'dynamic-combined', revision: run.revision,
    });
    assert.strictEqual(combined.ok, true, JSON.stringify(combined));
    run = engine.readRun(run.id);
    assert.strictEqual(run.location, 'library');
    assert.strictEqual(run.turn, 2, 'combined move and investigation must consume one turn');

    const deduped = await engine.actWithExpansion(run, {
      intent: '仔细检查桌上的茶杯', clientActionId: 'dynamic-1', revision: run.revision,
    });
    assert.strictEqual(deduped.deduped, true);

    const moved = engine.act(engine.readRun(run.id), { intent: '返回温室大厅继续调查' });
    assert.strictEqual(moved.ok, true);
    assert.strictEqual(moved.results[0].actionId, 'move:hall');
    run = engine.readRun(run.id);
    assert.strictEqual(run.location, 'hall');

    const theory = engine.saveTheory(run, { text: '毒物可能不在茶壶，而在园主后来加入杯中的东西。', evidenceIds: [run.discoveredEvidence[0]] });
    assert.strictEqual(theory.ok, true);

    run = engine.readRun(run.id);
    run.discoveredEvidence = Object.keys(fixture.evidence);
    engine.writeRun(run);
    run = engine.readRun(run.id);
    const conclusion = engine.conclude(run, {
      answers: { actor: 'zhao', method: 'sugar', motive: 'insurance' },
      evidenceIds: Object.keys(fixture.evidence),
      report: '赵原利用园主固定加糖的习惯，以夹层糖块投毒。',
    });
    assert.strictEqual(conclusion.score, 100);
    assert.strictEqual(conclusion.ending, 'full_case');

    const second = JSON.parse(JSON.stringify(fixture));
    second.id = 'second-dynamic-case';
    second.title = '自动重载测试案';
    second.evidence = {};
    second.deductions = {};
    second.timedEvents = [];
    second.core = {
      victim: fixture.core.victim,
      culpritId: fixture.core.culpritId,
      motive: fixture.core.motive,
      method: fixture.core.method,
    };
    for (const npc of Object.values(second.npcs)) {
      delete npc.goal;
      delete npc.secret;
      delete npc.knowledge;
    }
    second.conclusion.support = { actor: [], method: [], motive: [] };
    fs.writeFileSync(path.join(approvedDir, `${second.id}.json`), JSON.stringify(second));
    assert.ok(engine.listCases().some(item => item.id === second.id), 'approved directory did not hot reload');

    const tooFew = JSON.parse(JSON.stringify(fixture));
    delete tooFew.npcs.qin;
    assert.throws(() => validateCasePack(tooFew, 'too-few-active-npcs'), /4-6 active characters/);

    const victimAsNpc = JSON.parse(JSON.stringify(fixture));
    victimAsNpc.npcs.victim = {
      name: fixture.core.victim,
      role: '被害人',
      location: 'hall',
      publicBio: '不应作为活动 NPC。',
    };
    assert.throws(() => validateCasePack(victimAsNpc, 'victim-as-active-npc'), /victim must stay in core\.victim/);

    const victimDescription = JSON.parse(JSON.stringify(fixture));
    victimDescription.core.victim = '这是一整段人物介绍，不是死者姓名。';
    assert.throws(() => validateCasePack(victimDescription, 'victim-description'), /core\.victim must be a name/);

    const indexedAnswers = JSON.parse(JSON.stringify(fixture));
    indexedAnswers.conclusion.questions[0].options = ['林岚', '赵原', '尚不确定'];
    indexedAnswers.conclusion.correct.actor = 1;
    validateCasePack(indexedAnswers, 'indexed-conclusion');
    assert.strictEqual(indexedAnswers.conclusion.correct.actor, 'actor_o1');
    assert.deepStrictEqual(indexedAnswers.conclusion.questions[0].options[1], { id: 'actor_o1', label: '赵原' });

    const orphan = { ...run, id: 'f'.repeat(24), caseId: 'removed-case-pack', player: 'detective' };
    fs.writeFileSync(path.join(temp, 'detective-game', 'runs', `${orphan.id}.json`), JSON.stringify(orphan));
    const historyWithOrphan = engine.history(30, 'detective');
    assert.ok(!historyWithOrphan.some(item => item.id === orphan.id), 'history exposed a run whose case pack was removed');

    console.log('detective-engine tests: PASS');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
