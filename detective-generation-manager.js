'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const APP = require('./app-config');
const { generateDetectiveCase, availableAuthorModels, atomicWriteJson } = require('./detective-case-generator');
const { OPTIONS, normalizeGenerationSpec, describeGenerationSpec } = require('./detective-generation-options');

const ACTIVE = new Set(['queued', 'generating', 'validating', 'repairing', 'publishing']);

function clean(value, max = 300) {
  return String(value || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
}

function friendlyReason(value) {
  const raw = clean(value, 300);
  if (/conclusion\.support must be an object/.test(raw)) return '结案题目的支持字段格式错误。';
  if (/conclusion\.questions/.test(raw)) return '结案题目结构不完整。';
  if (/correct answer missing from options/.test(raw)) return '结案题目的正确答案不在候选项中。';
  if (/culpritId/.test(raw)) return '责任人与人物池的引用不一致。';
  if (/startLocation|unknown location/.test(raw)) return '案件地点引用不一致。';
  return raw;
}

class DetectiveGenerationManager {
  constructor(options = {}) {
    this.dataDir = path.resolve(options.dataDir || APP.DATA_DIR);
    this.jobsDir = path.join(this.dataDir, 'detective-generation', 'jobs');
    this.generator = options.generator || generateDetectiveCase;
    this.cooldownMs = Math.max(0, Number(options.cooldownMs ?? 15000));
    fs.mkdirSync(this.jobsDir, { recursive: true, mode: 0o700 });
    this.recoverInterrupted();
  }

  jobPath(id) {
    if (!/^[a-f0-9]{20}$/.test(String(id || ''))) throw Object.assign(new Error('invalid_generation_job_id'), { statusCode: 400 });
    return path.join(this.jobsDir, `${id}.json`);
  }

  readJob(id) {
    try { return JSON.parse(fs.readFileSync(this.jobPath(id), 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') throw Object.assign(new Error('generation_job_not_found'), { statusCode: 404 });
      throw error;
    }
  }

  writeJob(job) {
    job.updatedAt = new Date().toISOString();
    atomicWriteJson(this.jobPath(job.id), job);
  }

  allJobs() {
    let files = [];
    try { files = fs.readdirSync(this.jobsDir).filter(name => /^[a-f0-9]{20}\.json$/.test(name)); } catch (_) {}
    return files.map(name => {
      try { return JSON.parse(fs.readFileSync(path.join(this.jobsDir, name), 'utf8')); } catch (_) { return null; }
    }).filter(Boolean).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  recoverInterrupted() {
    for (const job of this.allJobs().filter(item => ACTIVE.has(item.status))) {
      job.status = 'failed';
      job.error = '服务重启打断了生成任务，请重新生成。';
      job.finishedAt = new Date().toISOString();
      this.writeJob(job);
    }
  }

  publicJob(job) {
    const blind = job.spec?.revealMode === 'blind';
    const selection = blind ? {
      difficulty: job.spec.difficulty,
      setting: job.spec.setting,
      atmosphere: job.spec.atmosphere,
      revealMode: 'blind',
    } : job.spec;
    return {
      id: job.id,
      status: job.status,
      stage: job.stage,
      selection,
      selectionLabels: blind ? {
        difficulty: describeGenerationSpec(job.spec).difficulty,
        setting: describeGenerationSpec(job.spec).setting,
        atmosphere: describeGenerationSpec(job.spec).atmosphere,
      } : describeGenerationSpec(job.spec),
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      startedAt: job.startedAt || null,
      finishedAt: job.finishedAt || null,
      result: job.result ? {
        id: job.result.id,
        title: job.result.title,
        subtitle: job.result.subtitle,
        author: job.result.author,
      } : null,
      reasons: (job.reasons || []).map(friendlyReason).slice(0, 8),
      error: clean(job.error, 300) || null,
    };
  }

  list(limit = 12) {
    const safeLimit = Math.max(1, Math.min(40, Number(limit) || 12));
    return this.allJobs().slice(0, safeLimit).map(job => this.publicJob(job));
  }

  options() {
    return {
      ...OPTIONS,
      authorModels: availableAuthorModels(),
      constraints: { maxStructureTags: 2, oneActiveJob: true, multiVictimAvailable: false },
    };
  }

  create(input = {}) {
    const jobs = this.allJobs();
    if (jobs.some(job => ACTIVE.has(job.status))) {
      throw Object.assign(new Error('generation_already_running'), { statusCode: 409 });
    }
    const latest = jobs[0];
    if (latest && Date.now() - Date.parse(latest.createdAt || 0) < this.cooldownMs) {
      throw Object.assign(new Error('generation_cooldown'), { statusCode: 429 });
    }
    const models = availableAuthorModels();
    const spec = normalizeGenerationSpec(input, models);
    const now = new Date().toISOString();
    const job = {
      schemaVersion: 1,
      id: crypto.randomBytes(10).toString('hex'),
      status: 'queued',
      stage: 'queued',
      spec,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      result: null,
      reasons: [],
      error: null,
    };
    this.writeJob(job);
    setImmediate(() => this.run(job.id));
    return this.publicJob(job);
  }

  async run(id) {
    let job;
    try { job = this.readJob(id); } catch (_) { return; }
    job.status = 'generating';
    job.stage = 'generating';
    job.startedAt = new Date().toISOString();
    this.writeJob(job);
    const onStage = stage => {
      job.status = stage;
      job.stage = stage;
      this.writeJob(job);
    };
    try {
      const result = await this.generator(job.spec, { onStage });
      job.status = 'published';
      job.stage = 'published';
      job.result = result;
      job.finishedAt = new Date().toISOString();
      this.writeJob(job);
    } catch (error) {
      job.status = error?.code === 'draft_rejected' ? 'rejected' : 'failed';
      job.stage = job.status;
      job.reasons = Array.isArray(error?.reasons) ? error.reasons : [];
      job.error = job.status === 'rejected' ? '案件未通过逻辑校验。' : clean(error?.message || error, 300);
      job.finishedAt = new Date().toISOString();
      this.writeJob(job);
    }
  }
}

module.exports = { DetectiveGenerationManager, ACTIVE };
