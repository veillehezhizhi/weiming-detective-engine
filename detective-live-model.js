'use strict';

function clean(value, max) {
  return String(value || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
}

function endpoint(baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
}

function parseJson(content) {
  const source = String(content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let value;
  try {
    value = JSON.parse(source);
  } catch (firstError) {
    let repaired = '';
    let inString = false;
    let escaped = false;
    for (const char of source) {
      if (escaped) {
        repaired += char;
        escaped = false;
        continue;
      }
      if (char === '\\' && inString) {
        repaired += char;
        escaped = true;
        continue;
      }
      if (char === '"') {
        inString = !inString;
        repaired += char;
        continue;
      }
      if (inString && char === '\n') repaired += '\\n';
      else if (inString && char === '\r') repaired += '\\r';
      else if (inString && char === '\t') repaired += '\\t';
      else if (inString && char.charCodeAt(0) < 0x20) repaired += ' ';
      else repaired += char;
    }
    value = JSON.parse(repaired);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('live_model_invalid_json');
  return value;
}

class DetectiveLiveModel {
  constructor(config = {}) {
    this.config = { ...config };
    this.apiKey = String(process.env[this.config.apiKeyEnv || 'DETECTIVE_LIVE_API_KEY'] || '').trim();
    this.enabled = Boolean(this.config.enabled && this.apiKey && this.config.baseUrl && this.config.model);
  }

  publicStatus() {
    return {
      configured: Boolean(this.apiKey),
      enabled: this.enabled,
      provider: this.config.provider || 'openai-compatible',
      model: this.config.model || '',
    };
  }

  async expand(context) {
    if (!this.enabled) throw new Error('live_model_not_configured');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs || 20000);
    const dynamic = Boolean(context.privateKernel);
    const brief = context.brief === true;
    const system = dynamic ? [
      '你正在续写一部由玩家亲自调查的公平推理小说，同时担任受约束的场景导演。',
      '玩家是唯一的私人侦探。叙事必须使用第二人称“你”，绝不能另设探长替玩家发现、推理、选择或结案。',
      '只回应玩家本回合明确提出的行动；写成自然的侦探小说场景，不列规则、不显示后台字段。',
      'privateKernel 只固定凶手、动机、致死手法和其中明确列出的底线；它不是预写剧情，也不存在后台证据表、固定路线、固定谎言或完整人物轨迹。',
      '你可以根据玩家的行动自由生成调查所得、NPC反应与行动、谎言、次要秘密、场景细节和线索的具体表现。新生成且已经公开的客观事实必须写入 facts，之后与 canonFacts 保持一致。',
      '人物池在开案时已经锁定：只能使用 cast 中的人物。不得创造新的有名或能说话的人物、证人、店员、工人、亲属、帮凶或嫌疑人。无名人群只能作为没有信息和行动的环境背景。',
      '人物可以移动、撒谎、回避、观察玩家并改变眼前目标，但不能瞬移，也不能凭空知道没有机会获知的本回合信息。',
      '玩家通过本回合行动真正获得的线索写入 discoveries；线索由你在运行时自然创造，不得假装它来自预制列表。',
      '即使你知道真相，也不能主动告诉玩家凶手或替他完成推理。进入 pressure/closure 后，只能深化、解释或交叉验证已经出现的人物、物品与矛盾，不得新增未解决支线。',
      '写完前自行核对 response、facts、discoveries 是否互相一致，并且没有否定 canonFacts。人物供认也必须与同一段中叙述的行动顺序一致。',
      '如果玩家明确前往或回到 locations 中的地点，在 playerLocation 返回那个既有地点 id；否则省略或返回当前地点。',
      '返回 JSON：{"response":"第二人称场景正文","minutes":3,"playerLocation":"既有地点id","facts":[{"text":"公开后必须保持一致的事实","kind":"soft|character|supporting"}],"npcUpdates":[{"id":"既有npc id","location":"既有地点id","mood":"当前状态","goal":"眼前目标","knowledgeAdd":["本回合实际获知的信息"]}],"discoveries":[{"title":"线索名称","type":"physical|testimony|document|observation","text":"玩家本回合实际发现的内容"}],"suggestedIntents":["玩家可以考虑但不强迫的行动"]}。',
      brief
        ? '这是 brief 模式：response 控制在 120—220 个中文字，关键对质最多320字。先写调查结果、可观察事实和人物反应；氛围只留一两笔，不重复已知内容。facts 最多3条，npcUpdates最多4条，discoveries 和 suggestedIntents 仍遵守上述限制。务必保证 JSON 完整闭合。'
        : 'response 控制在 350—650 个中文字，关键对质最多750字，不能为了气氛重复已知内容；facts 最多4条，npcUpdates最多5条，opening/investigation 的 discoveries 最多2条，pressure/closure 最多1条，suggestedIntents最多4条。务必保证 JSON 完整闭合。',
    ].join('\n') : [
      '你是侦探游戏中负责即时回应玩家自由行动的场景导演。',
      '只展开玩家刚提出的行动，保持已发生事实和已知证据一致。',
      '可以创造氛围、人物反应、日常细节和后续可追查的小钩子。',
      '不得替玩家做决定，不得直接宣告真凶或案件真相，不得伪造已经获得的正式证物。',
      '语气是自然的游戏叙事，不讲解规则。',
      '只返回 JSON：{"response":"本次叙事","minutes":1,"facts":["为后续保持一致的新事实"],"suggestedIntents":["可选的后续行动"]}。',
    ].join('\n');
    const payload = dynamic ? {
      case: context.caseInfo,
      privateKernel: context.privateKernel,
      locations: context.locations,
      cast: context.cast,
      npcStates: context.npcStates,
      phase: context.phase,
      currentPacket: context.packet,
      knownEvidence: context.knownEvidence,
      canonFacts: context.canonFacts,
      playerIntent: context.intent,
    } : {
      case: context.caseInfo,
      state: context.state,
      currentPacket: context.packet,
      knownEvidence: context.knownEvidence,
      establishedDynamicFacts: context.dynamicFacts,
      playerIntent: context.intent,
    };
    try {
      const response = await fetch(endpoint(this.config.baseUrl), {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.config.model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: JSON.stringify(payload) },
          ],
          response_format: { type: 'json_object' },
          thinking: { type: 'disabled' },
          max_tokens: brief ? Math.min(this.config.maxTokens || 900, 900) : (this.config.maxTokens || (dynamic ? 1800 : 1200)),
          temperature: dynamic ? 0.82 : 0.75,
        }),
      });
      if (!response.ok) throw new Error(`live_model_http_${response.status}`);
      const body = await response.json();
      const parsed = parseJson(body.choices && body.choices[0] && body.choices[0].message && body.choices[0].message.content);
      const result = dynamic ? parsed : {
        response: clean(parsed.response, 1600),
        minutes: Math.min(20, Math.max(0, Number(parsed.minutes) || 1)),
        facts: (Array.isArray(parsed.facts) ? parsed.facts : []).slice(0, 4).map(v => clean(v, 400)).filter(Boolean),
        suggestedIntents: (Array.isArray(parsed.suggestedIntents) ? parsed.suggestedIntents : []).slice(0, 4).map(v => clean(v, 160)).filter(Boolean),
      };
      if (!result.response) throw new Error('live_model_empty_response');
      return result;
    } catch (error) {
      if (error && error.name === 'AbortError') throw new Error('live_model_timeout');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

module.exports = { DetectiveLiveModel, parseJson };
