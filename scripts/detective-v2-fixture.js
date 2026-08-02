'use strict';

module.exports = {
  format: 'detective-novel-v2', mode: 'dynamic-novel', version: 1,
  id: 'garden-test-case', title: '温室测试案', subtitle: '只用于自动测试的动态案件。',
  genre: ['公平推理'], estimated: { decisions: '10-20' }, startTime: '21:30',
  opening: '你以私人侦探的身份走进封闭温室。园主倒在桌旁，四名在场者都说没有碰过那杯茶。',
  openingPrompts: ['检查桌上的茶杯', '询问温室管理员', '查看通往花园的门'],
  startLocation: 'hall',
  locations: {
    hall: { name: '温室大厅', description: '潮湿玻璃下摆着一张长桌。' },
    library: { name: '植物档案室', description: '登记簿与药剂目录都在这里。' },
    garden: { name: '夜间花园', description: '泥土保留着晚间所有脚步。' },
  },
  npcs: {
    lin: { name: '林岚', role: '温室管理员', location: 'hall', publicBio: '负责温室药剂。', goal: '保护工作资格。', secret: '错记过一次药剂用量。', knowledge: ['知道药剂柜的使用记录'] },
    zhao: { name: '赵原', role: '园主合伙人', location: 'library', publicBio: '与园主共同经营。', goal: '隐藏亏损。', secret: '为骗保制造了账面亏损并实施杀人。', knowledge: ['知道园主喝茶习惯', '知道旧账本位置'] },
    wu: { name: '吴澄', role: '记者', location: 'garden', publicBio: '正在调查温室经营。', goal: '取得独家报道。', secret: '偷拍过账本。', knowledge: ['看见赵原进入档案室'] },
    qin: { name: '秦禾', role: '园丁', location: 'garden', publicBio: '照料夜间植物。', goal: '保住弟弟的工作。', secret: '替弟弟隐瞒过迟到。', knowledge: ['知道花园泥地的脚印变化'] },
  },
  core: {
    victim: '园主周衡', culpritId: 'zhao',
    motive: '赵原为掩盖骗保账目并阻止园主报警。',
    method: '赵原把只在热茶中快速溶解的植物碱装入糖夹层，借园主固定的加糖习惯下毒。',
    objectiveTimeline: [
      { at: '20:40', actors: ['zhao'], location: 'library', fact: '赵原取出夹层糖块。' },
      { at: '21:00', actors: ['lin'], location: 'hall', fact: '林岚按惯例泡茶后离开。' },
      { at: '21:05', actors: ['zhao'], location: 'hall', fact: '赵原替换糖块。' },
      { at: '21:16', actors: ['zhao', 'wu'], location: 'library', fact: '吴澄远处看见赵原回到档案室。' },
    ],
    immutableFacts: ['凶手始终是赵原', '毒物藏在糖块夹层', '林岚泡茶时茶中无毒', '园主因植物碱中毒死亡'],
    forbiddenLateAdditions: ['新嫌疑人', '隐藏通道', '遗书或录音', '双胞胎或替身'],
  },
  deductions: {
    delivery: { fact: '毒物通过糖块而不是茶壶进入杯中。', question: '毒物如何进入茶杯？', essential: true, evidenceIds: ['cup_sugar', 'pot_clean', 'alkaloid_heat'] },
    access: { fact: '赵原有机会替换糖块。', question: '谁有替换糖块的机会？', essential: true, evidenceIds: ['ledger_gap', 'mud_route', 'wu_photo'] },
    motive: { fact: '赵原需要阻止园主揭露骗保。', question: '杀人动机是什么？', essential: true, evidenceIds: ['insurance_draft', 'victim_note'] },
  },
  evidence: {
    cup_sugar: { title: '杯底糖壳', type: 'physical', text: '杯底残留一层不正常的薄糖壳。', sourceGroup: 'scene', deductionId: 'delivery', availableFrom: 'opening', locations: ['hall'] },
    pot_clean: { title: '无毒茶壶', type: 'chemical', text: '茶壶与剩余茶水没有检出植物碱。', sourceGroup: 'lab', deductionId: 'delivery', availableFrom: 'investigation', locations: ['hall'] },
    alkaloid_heat: { title: '溶解记录', type: 'document', text: '这种植物碱只会在高温液体中迅速溶解。', sourceGroup: 'archive', deductionId: 'delivery', availableFrom: 'investigation', locations: ['library'] },
    ledger_gap: { title: '空白十分钟', type: 'document', text: '赵原的登记在21:00至21:10之间空白。', sourceGroup: 'log', deductionId: 'access', availableFrom: 'opening', locations: ['library'] },
    mud_route: { title: '折返脚印', type: 'physical', text: '一组鞋印由档案室折返大厅。', sourceGroup: 'ground', deductionId: 'access', availableFrom: 'investigation', locations: ['garden'] },
    wu_photo: { title: '玻璃倒影照片', type: 'digital', text: '照片倒影记录赵原在21:06经过大厅。', sourceGroup: 'witness-camera', deductionId: 'access', availableFrom: 'pressure', locations: ['garden'] },
    insurance_draft: { title: '骗保草案', type: 'document', text: '草案显示赵原伪造温室亏损。', sourceGroup: 'finance', deductionId: 'motive', availableFrom: 'investigation', locations: ['library'] },
    victim_note: { title: '报警预约', type: 'digital', text: '园主预约次日向保险调查员提交材料。', sourceGroup: 'victim-device', deductionId: 'motive', availableFrom: 'pressure', locations: ['hall'] },
  },
  timedEvents: [{ id: 'rain', at: 20, text: '雨势加重，花园表层脚印开始变淡。' }],
  conclusion: {
    questions: [
      { id: 'actor', prompt: '谁杀害了园主？', options: [{ id: 'zhao', label: '赵原' }, { id: 'lin', label: '林岚' }, { id: 'unknown', label: '尚不确定' }] },
      { id: 'method', prompt: '毒物如何进入茶杯？', options: [{ id: 'sugar', label: '藏在糖块夹层' }, { id: 'pot', label: '加入茶壶' }, { id: 'unknown', label: '尚不确定' }] },
      { id: 'motive', prompt: '主要动机是什么？', options: [{ id: 'insurance', label: '掩盖骗保' }, { id: 'jealousy', label: '嫉妒' }, { id: 'unknown', label: '尚不确定' }] },
    ],
    correct: { actor: 'zhao', method: 'sugar', motive: 'insurance' },
    support: { actor: ['ledger_gap', 'wu_photo'], method: ['cup_sugar', 'pot_clean'], motive: ['insurance_draft', 'victim_note'] },
    solutionSummary: '赵原为了掩盖骗保，用夹层糖块向园主的茶中投放植物碱。',
  },
};
