'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weiming-smoke-'));
const approvedDir = path.join(dataDir, 'detective-case-packs', 'approved');
fs.mkdirSync(approvedDir, { recursive: true });
fs.copyFileSync(
  path.join(__dirname, '..', 'examples', 'example-case.json'),
  path.join(approvedDir, 'garden-test-case.json'),
);
process.env.DETECTIVE_DATA_DIR = dataDir;

const { createServer } = require('../server');

async function main() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let response = await fetch(`${base}/api/detective/health`);
    let body = await response.json();
    assert.strictEqual(response.status, 200);
    assert.strictEqual(body.cases, 1);

    response = await fetch(`${base}/api/detective/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caseId: 'garden-test-case', player: 'smoke-test' }),
    });
    body = await response.json();
    assert.strictEqual(response.status, 201);
    assert.ok(body.token);

    response = await fetch(`${base}/api/detective/runs/${body.state.id}/packet?view=compact`, {
      headers: { Authorization: `Bearer ${body.token}` },
    });
    const packet = await response.json();
    assert.strictEqual(response.status, 200);
    assert.strictEqual(packet.packet.runId, body.state.id);
    console.log('standalone smoke test: PASS');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
