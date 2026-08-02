'use strict';

const path = require('path');

const ROOT = __dirname;

function env(name, fallback = '') {
  const value = String(process.env[name] || '').trim();
  return value || fallback;
}

function number(name, fallback, min, max) {
  const value = Number(env(name, String(fallback))) || fallback;
  return Math.min(max, Math.max(min, value));
}

function flag(name, fallback = false) {
  const value = env(name, fallback ? 'true' : 'false').toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(value);
}

module.exports = Object.freeze({
  HOST: env('DETECTIVE_HOST', '127.0.0.1'),
  PORT: number('DETECTIVE_PORT', 3001, 1, 65535),
  DATA_DIR: path.resolve(env('DETECTIVE_DATA_DIR', path.join(ROOT, 'data'))),
  CORS_ORIGIN: env('DETECTIVE_CORS_ORIGIN', ''),
  DETECTIVE_LIVE: Object.freeze({
    enabled: flag('DETECTIVE_LIVE_ENABLED', false),
    provider: env('DETECTIVE_LIVE_PROVIDER', 'openai-compatible'),
    baseUrl: env('DETECTIVE_LIVE_BASE_URL', ''),
    model: env('DETECTIVE_LIVE_MODEL', ''),
    apiKeyEnv: env('DETECTIVE_LIVE_API_KEY_ENV', 'DETECTIVE_LIVE_API_KEY'),
    timeoutMs: number('DETECTIVE_LIVE_TIMEOUT_MS', 20000, 3000, 60000),
    maxTokens: number('DETECTIVE_LIVE_MAX_TOKENS', 1200, 200, 2000),
  }),
  DETECTIVE_AUTHOR: Object.freeze({
    provider: env('DETECTIVE_AUTHOR_PROVIDER', 'openai-compatible'),
    baseUrl: env('DETECTIVE_AUTHOR_BASE_URL', ''),
    model: env('DETECTIVE_AUTHOR_MODEL', ''),
    apiKeyEnv: env('DETECTIVE_AUTHOR_API_KEY_ENV', 'DETECTIVE_AUTHOR_API_KEY'),
    timeoutMs: number('DETECTIVE_AUTHOR_TIMEOUT_MS', 90000, 10000, 180000),
    maxTokens: number('DETECTIVE_AUTHOR_MAX_TOKENS', 7500, 2000, 12000),
  }),
});
