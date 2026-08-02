'use strict';

function endpoint(baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
}

function parseJson(content) {
  const source = String(content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return JSON.parse(source);
}

class DetectiveAuthorModel {
  constructor(config = {}) {
    this.config = { ...config };
    const apiKeyEnv = this.config.apiKeyEnv || 'DETECTIVE_AUTHOR_API_KEY';
    this.apiKey = String(process.env[apiKeyEnv] || '').trim();
    this.enabled = Boolean(this.apiKey && this.config.baseUrl && this.config.model);
  }

  async complete(messages, options = {}) {
    if (!this.enabled) throw new Error('detective_author_not_configured');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs || 90000);
    try {
      const response = await fetch(endpoint(this.config.baseUrl), {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({
          model: this.config.model,
          messages,
          temperature: options.temperature ?? 0.78,
          max_tokens: options.maxTokens || this.config.maxTokens || 7500,
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(`detective_author_http_${response.status}:${body?.error?.message || 'request_failed'}`);
      const content = body?.choices?.[0]?.message?.content;
      if (!content) throw new Error(`detective_author_empty:${body?.choices?.[0]?.finish_reason || 'unknown'}`);
      return String(content).trim();
    } catch (error) {
      if (error && error.name === 'AbortError') throw new Error('detective_author_timeout');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

module.exports = { DetectiveAuthorModel, parseJson };
