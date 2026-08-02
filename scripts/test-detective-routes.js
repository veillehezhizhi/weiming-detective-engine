'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'detective-routes-test-'));
const fixture = require('./detective-v2-fixture');
const approved = path.join(temp, 'detective-case-packs', 'approved');
const drafts = path.join(temp, 'detective-case-packs', 'drafts');
fs.mkdirSync(approved, { recursive: true });
fs.mkdirSync(drafts, { recursive: true });
fs.writeFileSync(path.join(approved, `${fixture.id}.json`), JSON.stringify(fixture));
fs.writeFileSync(path.join(drafts, 'future-case.json'), JSON.stringify({ ...fixture, id: 'future-case', title: '下一宗案件', generatedAt: '2026-08-02T00:00:00.000Z' }));
process.env.DETECTIVE_DATA_DIR = temp;

const { handleDetectiveRoutes } = require('../detective-routes');
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Game-Token',
};

function parseBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    if (await handleDetectiveRoutes(req, res, parseBody, cors)) return;
    res.writeHead(404); res.end();
  } catch (error) {
    res.writeHead(error.statusCode || 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: error.message }));
  }
});

async function main() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let response = await fetch(`${base}/api/detective/cases`);
  const cases = await response.json();
  assert.strictEqual(response.status, 200);
  assert.strictEqual(cases.cases[0].id, fixture.id);
  assert.ok(!JSON.stringify(cases).includes('culpritId'));

  response = await fetch(`${base}/api/detective/drafts`);
  const pending = await response.json();
  assert.strictEqual(response.status, 200);
  assert.strictEqual(pending.drafts[0].title, '下一宗案件');
  assert.ok(!JSON.stringify(pending).includes('culpritId'));

  response = await fetch(`${base}/api/detective/meta`);
  const meta = await response.json();
  assert.strictEqual(meta.game.protocol, 'detective-turn-v2');
  assert.ok(meta.casePack.commonApi.includes('GET /api/detective/drafts'));

  response = await fetch(`${base}/api/detective/generation/options`);
  const generationOptions = await response.json();
  assert.strictEqual(response.status, 200);
  assert.ok(generationOptions.options.difficulties.some(item => item.id === 'standard'));

  response = await fetch(`${base}/api/detective/generation/jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ difficulty: 'standard' }),
  });
  assert.strictEqual(response.status, 403);

  response = await fetch(`${base}/api/detective/runs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ caseId: fixture.id, player: 'detective' }),
  });
  assert.strictEqual(response.status, 201);
  const created = await response.json();
  const runId = created.state.id;
  assert.strictEqual(created.state.clock, '21:30');
  assert.ok(created.token);
  assert.ok(!JSON.stringify(created).includes('culpritId'));

  response = await fetch(`${base}/api/detective/runs/${runId}/packet`, {
    headers: { Authorization: `Bearer ${created.token}` },
  });
  const packet = await response.json();
  assert.strictEqual(response.status, 200);
  assert.strictEqual(packet.packet.suggestedIntents.length, 3);

  response = await fetch(`${base}/api/detective/runs/${runId}/actions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Game-Token': created.token },
    body: JSON.stringify({ actionId: 'move:library', clientActionId: 'route-test-1' }),
  });
  const moved = await response.json();
  assert.strictEqual(response.status, 200);
  assert.strictEqual(moved.state.location.id, 'library');

  response = await fetch(`${base}/api/detective/runs/${runId}/actions?view=compact`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Game-Token': created.token },
    body: JSON.stringify({ intent: '完全无法匹配的自由检查', clientActionId: 'route-test-compact', revision: moved.state.revision }),
  });
  const compact = await response.json();
  assert.strictEqual(response.status, 200);
  assert.strictEqual(compact.ok, false);
  assert.ok(compact.cursor);
  assert.ok(!('suggestions' in compact));
  assert.ok(!('state' in compact));

  response = await fetch(`${base}/api/detective/runs/${runId}/packet?view=compact`, {
    headers: { Authorization: `Bearer ${created.token}` },
  });
  const compactPacket = await response.json();
  assert.strictEqual(response.status, 200);
  assert.ok(compactPacket.packet.location);
  assert.ok(!('actions' in compactPacket.packet));

  response = await fetch(`${base}/api/detective/history?player=detective`);
  const history = await response.json();
  assert.strictEqual(response.status, 200);
  assert.strictEqual(history.sessions[0].current.suggestedIntents.length, 3);
  console.log('detective-routes tests: PASS');
}

main().finally(() => {
  server.close();
  fs.rmSync(temp, { recursive: true, force: true });
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
