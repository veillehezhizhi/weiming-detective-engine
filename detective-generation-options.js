'use strict';

const OPTIONS = Object.freeze({
  difficulties: [
    { id: 'light', label: '轻量', description: '8—12轮，线索较清晰，误导较少。' },
    { id: 'standard', label: '标准', description: '12—18轮，完整证据链与一至两层合理误导。' },
    { id: 'hard', label: '困难', description: '18—26轮，多层不在场证明与交叉矛盾。' },
  ],
  mysteryTypes: [
    { id: 'classic', label: '古典推理' },
    { id: 'impossible_crime', label: '不可能犯罪' },
    { id: 'alibi', label: '不在场证明' },
    { id: 'closed_circle', label: '封闭空间群像' },
    { id: 'serial_events', label: '连续事件' },
    { id: 'identity', label: '身份错置' },
    { id: 'disappearance', label: '失踪与无尸体' },
    { id: 'cold_case', label: '旧案重查' },
    { id: 'dying_message', label: '死亡留言与密码' },
    { id: 'psychological', label: '动机与心理推理' },
  ],
  structureTags: [
    { id: 'dual_timeline', label: '双重时间线' },
    { id: 'case_within_case', label: '案中案' },
    { id: 'staged_accident', label: '伪装事故' },
    { id: 'accomplice_doubt', label: '共犯疑云' },
    { id: 'false_witness', label: '错误目击' },
    { id: 'testimony_conflict', label: '证词矛盾' },
    { id: 'physical_mechanism', label: '物理机关' },
    { id: 'identity_swap', label: '身份替换' },
    { id: 'deadline', label: '限时阻止事件' },
    { id: 'multiple_endings', label: '多层结局' },
    { id: 'rational_explanation', label: '无超自然真相' },
  ],
  settings: [
    { id: 'model_choice', label: '由模型自行生成' },
    { id: 'old_hotel', label: '老旧旅馆' },
    { id: 'snowbound_villa', label: '暴雪山庄' },
    { id: 'night_train', label: '深夜列车' },
    { id: 'island', label: '孤岛' },
    { id: 'seaside_town', label: '海边小镇' },
    { id: 'abandoned_theatre', label: '废弃剧场' },
    { id: 'rainy_city', label: '雨夜都市' },
    { id: 'research_facility', label: '封闭研究设施' },
    { id: 'mountain_temple', label: '山中古寺' },
    { id: 'private_museum', label: '私人博物馆' },
  ],
  atmospheres: [
    { id: 'japanese_eerie', label: '日式诡异' },
    { id: 'classic_honkaku', label: '古典本格' },
    { id: 'gothic', label: '哥特阴影' },
    { id: 'quiet_dread', label: '安静压迫' },
    { id: 'urban_noir', label: '都市暗色' },
    { id: 'folk_mystery', label: '民俗谜影' },
  ],
  violenceLevels: [
    { id: 'restrained', label: '克制', description: '不描写尸体细节与伤势。' },
    { id: 'dark', label: '阴暗', description: '允许血迹、异常现场与危险感，不写露骨伤口或虐杀。' },
  ],
  revealModes: [
    { id: 'preview', label: '明牌组合' },
    { id: 'blind', label: '盲盒案卷' },
  ],
});

function ids(key) {
  return new Set((OPTIONS[key] || []).map(item => item.id));
}

function normalizeGenerationSpec(input = {}, authorModels = []) {
  const modelIds = new Set(authorModels.map(item => item.id));
  const value = {
    selectionMode: input.selectionMode === 'roulette' ? 'roulette' : 'custom',
    revealMode: ids('revealModes').has(input.revealMode) ? input.revealMode : 'preview',
    difficulty: ids('difficulties').has(input.difficulty) ? input.difficulty : 'standard',
    mysteryType: ids('mysteryTypes').has(input.mysteryType) ? input.mysteryType : 'classic',
    setting: ids('settings').has(input.setting) ? input.setting : 'old_hotel',
    atmosphere: ids('atmospheres').has(input.atmosphere) ? input.atmosphere : 'japanese_eerie',
    violence: ids('violenceLevels').has(input.violence) ? input.violence : 'dark',
    structureTags: [...new Set((Array.isArray(input.structureTags) ? input.structureTags : [])
      .filter(id => ids('structureTags').has(id)))].slice(0, 2),
    authorModel: modelIds.has(input.authorModel) ? input.authorModel : 'auto',
    seed: String(input.seed || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48),
  };
  if (!value.structureTags.length) value.structureTags = ['testimony_conflict'];
  if (value.mysteryType === 'disappearance' && value.structureTags.includes('staged_accident')) {
    value.structureTags = value.structureTags.filter(id => id !== 'staged_accident');
  }
  return value;
}

function labelFor(key, id) {
  return (OPTIONS[key] || []).find(item => item.id === id)?.label || id;
}

function describeGenerationSpec(spec) {
  return {
    difficulty: labelFor('difficulties', spec.difficulty),
    mysteryType: labelFor('mysteryTypes', spec.mysteryType),
    setting: labelFor('settings', spec.setting),
    atmosphere: labelFor('atmospheres', spec.atmosphere),
    violence: labelFor('violenceLevels', spec.violence),
    structureTags: spec.structureTags.map(id => labelFor('structureTags', id)),
  };
}

module.exports = { OPTIONS, normalizeGenerationSpec, describeGenerationSpec, labelFor };
