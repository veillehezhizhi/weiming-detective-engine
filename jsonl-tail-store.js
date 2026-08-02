'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');

function atomicWriteFileSync(file, content, options = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const fd = fs.openSync(tmp, 'w', options.mode == null ? 0o600 : options.mode);
  try {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
    let written = 0;
    while (written < data.length) written += fs.writeSync(fd, data, written, data.length - written);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function parseJsonLines(buffer, discardFirstPartial) {
  let start = 0;
  if (discardFirstPartial) {
    const firstNl = buffer.indexOf(0x0a);
    if (firstNl < 0) return { records: [], remainder: buffer };
    start = firstNl + 1;
  }
  const lastNl = buffer.lastIndexOf(0x0a);
  if (lastNl < start) return { records: [], remainder: buffer.slice(start) };
  const records = [];
  const text = buffer.slice(start, lastNl).toString('utf8');
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { records.push(JSON.parse(line)); } catch (_) {}
  }
  return { records, remainder: buffer.slice(lastNl + 1) };
}

class JsonlTailStore {
  constructor(file, options = {}) {
    this.file = file;
    this.cacheMax = Math.max(100, Number(options.cacheMax) || 4000);
    this.tailBytes = Math.max(64 * 1024, Number(options.tailBytes) || 8 * 1024 * 1024);
    this.records = [];
    this.offset = 0;
    this.remainder = Buffer.alloc(0);
    this.identity = '';
    this.maxSeq = 0;
    this.init();
  }

  init() {
    let st;
    try { st = fs.statSync(this.file); } catch (_) {
      this.records = [];
      this.offset = 0;
      this.remainder = Buffer.alloc(0);
      this.identity = '';
      this.maxSeq = 0;
      return;
    }
    const start = Math.max(0, st.size - this.tailBytes);
    const length = st.size - start;
    const buf = Buffer.alloc(length);
    if (length) {
      const fd = fs.openSync(this.file, 'r');
      try { fs.readSync(fd, buf, 0, length, start); } finally { fs.closeSync(fd); }
    }
    const parsed = parseJsonLines(buf, start > 0);
    this.records = parsed.records.slice(-this.cacheMax);
    this.remainder = parsed.remainder;
    this.offset = st.size;
    this.identity = `${st.dev}:${st.ino}`;
    this.maxSeq = this.records.reduce((m, r) => Math.max(m, Number(r && r.seq) || 0), 0);
  }

  refresh() {
    let st;
    try { st = fs.statSync(this.file); } catch (_) { this.init(); return; }
    const identity = `${st.dev}:${st.ino}`;
    if (identity !== this.identity || st.size < this.offset) { this.init(); return; }
    if (st.size === this.offset) return;
    const length = st.size - this.offset;
    const buf = Buffer.alloc(length);
    const fd = fs.openSync(this.file, 'r');
    try { fs.readSync(fd, buf, 0, length, this.offset); } finally { fs.closeSync(fd); }
    this.offset = st.size;
    const parsed = parseJsonLines(this.remainder.length ? Buffer.concat([this.remainder, buf]) : buf, false);
    this.remainder = parsed.remainder;
    if (parsed.records.length) {
      this.records.push(...parsed.records);
      if (this.records.length > this.cacheMax) this.records.splice(0, this.records.length - this.cacheMax);
      for (const r of parsed.records) this.maxSeq = Math.max(this.maxSeq, Number(r && r.seq) || 0);
    }
  }

  noteAppended(record, byteLength) {
    this.records.push(record);
    if (this.records.length > this.cacheMax) this.records.splice(0, this.records.length - this.cacheMax);
    this.maxSeq = Math.max(this.maxSeq, Number(record && record.seq) || 0);
    this.offset += Number(byteLength) || 0;
    this.remainder = Buffer.alloc(0);
  }

  findBySourceId(sourceId) {
    if (!sourceId) return null;
    this.refresh();
    for (let i = this.records.length - 1; i >= 0; i--) {
      if (this.records[i] && this.records[i].source_id === sourceId) return this.records[i];
    }
    return null;
  }

  _fromCache(sinceSeq, limit) {
    if (!this.records.length) return [];
    const firstSeq = Number(this.records[0].seq) || 0;
    if (sinceSeq < firstSeq - 1) return null;
    const out = [];
    let boundarySeq = null;
    for (const r of this.records) {
      const seq = Number(r && r.seq) || 0;
      if (seq <= sinceSeq) continue;
      if (boundarySeq != null && seq !== boundarySeq) break;
      out.push(r);
      if (out.length >= limit && boundarySeq == null) boundarySeq = seq;
    }
    return out;
  }

  async readSince(sinceSeq, limit = Infinity) {
    sinceSeq = Number(sinceSeq) || 0;
    limit = Number.isFinite(limit) ? Math.max(1, limit) : Infinity;
    this.refresh();
    const cached = this._fromCache(sinceSeq, limit);
    if (cached) return cached;

    const out = [];
    let boundarySeq = null;
    const input = fs.createReadStream(this.file);
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const line of rl) {
        if (!line.trim()) continue;
        let r;
        try { r = JSON.parse(line); } catch (_) { continue; }
        const seq = Number(r && r.seq) || 0;
        if (seq <= sinceSeq) continue;
        if (boundarySeq != null && seq !== boundarySeq) break;
        out.push(r);
        if (out.length >= limit && boundarySeq == null) boundarySeq = seq;
      }
    } finally {
      rl.close();
      input.destroy();
    }
    return out;
  }
}

module.exports = { JsonlTailStore, atomicWriteFileSync };
