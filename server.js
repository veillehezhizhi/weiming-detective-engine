'use strict';

const http = require('http');
const APP = require('./app-config');
const { handleDetectiveRoutes } = require('./detective-routes');

function corsHeaders(req) {
  if (!APP.CORS_ORIGIN) return {};
  const origin = String(req.headers.origin || '');
  if (APP.CORS_ORIGIN !== '*' && origin !== APP.CORS_ORIGIN) return {};
  return {
    'Access-Control-Allow-Origin': APP.CORS_ORIGIN === '*' ? '*' : origin,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Game-Token',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
}

async function parseBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw Object.assign(new Error('body_too_large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (_) {
    throw Object.assign(new Error('invalid_json'), { statusCode: 400 });
  }
}

function createServer() {
  return http.createServer(async (req, res) => {
    const cors = corsHeaders(req);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    try {
      if (await handleDetectiveRoutes(req, res, parseBody, cors)) return;
      res.writeHead(404, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'not_found' }));
    } catch (error) {
      const status = Number(error && error.statusCode) || 500;
      res.writeHead(status, { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: status >= 500 ? 'server_error' : String(error.message || error) }));
    }
  });
}

if (require.main === module) {
  createServer().listen(APP.PORT, APP.HOST, () => {
    console.log(`[weiming-detective] listening on http://${APP.HOST}:${APP.PORT}`);
  });
}

module.exports = { createServer, parseBody };
