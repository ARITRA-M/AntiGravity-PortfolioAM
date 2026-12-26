#!/usr/bin/env node
// Minimal static file server — NO auth, NO API, NO password prompt.
// Serves the app as a pure frontend (just like GitHub Pages) for local use:
//
//   npm run static      →   http://localhost:8080
//
// The data files are encrypted at rest, so serving them without a gate is
// safe: the browser decrypts them after you type the dashboard password into
// the unlock screen. Live prices come from public CORS proxies, same as the
// hosted version.
//
// Use `npm run dev` instead when you need the commit / git-push backend.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { pullFromCloud, commitAndPush } = require('./git-sync');

const ROOT = path.resolve(__dirname, '..');
const PORT = process.env.PORT || 8080;
const HOST = process.env.HOST || '127.0.0.1';

const ALLOWED_PROXY_HOSTS = new Set([
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  'www.nseindia.com',
  'groww.in',
  'api.mfapi.in',
  'www.screener.in',
  'screener.in',
  'www.google.com',
  'google.com',
]);

const PUBLIC_ROOT_FILES = new Set([
  '/index.html',
  '/utpalaa.html',
  '/style.css',
  '/app.js',
  '/auth.js',
  '/sw.js',
  '/manifest.json',
]);

const PUBLIC_DIR_PREFIXES = ['/js/', '/css/', '/vendor/', '/icons/', '/data/'];

function isLocalOrigin(origin) {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  } catch (_) {
    return false;
  }
}

function isLocalHostHeader(hostHeader) {
  const host = String(hostHeader || '').split(':')[0].toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '';
}

function isAllowedStaticPath(urlPath) {
  if (PUBLIC_ROOT_FILES.has(urlPath)) return true;
  const lower = urlPath.toLowerCase();
  if (lower.includes('/.') || lower.includes('..')) return false;
  for (const prefix of PUBLIC_DIR_PREFIXES) {
    if (lower.startsWith(prefix)) {
      if (prefix === '/data/') return lower.endsWith('.json');
      return true;
    }
  }
  return false;
}

function isAllowedProxyTarget(targetUrl) {
  let u;
  try { u = new URL(targetUrl); } catch (_) { return { ok: false, status: 400, error: 'Malformed ?url=' }; }
  if (u.protocol !== 'https:') return { ok: false, status: 403, error: 'Only https:// URLs are allowed' };
  if (!ALLOWED_PROXY_HOSTS.has(u.hostname)) {
    return { ok: false, status: 403, error: 'Host not allowed: ' + u.hostname };
  }
  if ((u.hostname === 'www.google.com' || u.hostname === 'google.com') && !u.pathname.startsWith('/finance/')) {
    return { ok: false, status: 403, error: 'Only Google Finance paths are allowed' };
  }
  return { ok: true, url: u };
}

// Handle the one-click Commit: write data files, bump versions, git add/commit/push.
// Lives here too (not just server.js) so the static dev flow can persist + sync.
function handleCommitData(req, res) {
  let body = '';
  req.on('data', (chunk) => { body += chunk; if (body.length > 50 * 1024 * 1024) req.destroy(); });
  req.on('end', () => {
    try {
      const payload = JSON.parse(body || '{}');
      const results = commitAndPush(ROOT, payload);
      console.log(`✅ ${results.join(' | ')}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, message: '✅ Committed & pushed! GitHub Pages will update shortly.', details: results }));
    } catch (e) {
      const errMsg = (e && (e.stderr ? e.stderr.toString() : (e.stdout ? e.stdout.toString() : e.message))) || 'Unknown error';
      console.error('Commit failed:', errMsg);
      const statusCode = e && e.statusCode ? e.statusCode : 500;
      res.writeHead(statusCode, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: 'Commit failed: ' + errMsg,
        networkTimeout: !!(e && e.networkTimeout),
        savedLocally: !!(e && e.savedLocally),
      }));
    }
  });
}

// Handle pulling latest changes from GitHub (for local syncing).
function handleGitPull(req, res) {
  try {
    const result = pullFromCloud(ROOT);
    console.log(`✅ git pull successful: ${result.details}`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  } catch (e) {
    const errMsg = (e && (e.stderr || e.message)) || 'Unknown error';
    console.error('Git pull failed:', errMsg);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Git pull failed: ' + errMsg }));
  }
}

// AI Portfolio Copilot chat endpoint for local server
function handleChat(req, res) {
  let body = '';
  req.on('data', chunk => { body += chunk; if (body.length > 5 * 1024 * 1024) req.destroy(); });
  req.on('end', async () => {
    try {
      const payload = JSON.parse(body || '{}');
      if (!payload.model) {
        payload.model = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
      }

      const endpoints = [
        'https://portfolio-proxy.aritra2k7.workers.dev/api/chat'
      ];

      let upstream = null;
      let lastErr = null;
      for (const workerUrl of endpoints) {
        try {
          const forwardHeaders = { 'Content-Type': 'application/json' };
          const syncSecret = req.headers['x-sync-secret'] || process.env.SYNC_SECRET;
          if (syncSecret) forwardHeaders['X-Sync-Secret'] = String(syncSecret);
          const resp = await fetch(workerUrl, {
            method: 'POST',
            headers: forwardHeaders,
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(45000)
          });
          if (resp && resp.ok) {
            upstream = resp;
            break;
          } else if (resp) {
            const errData = await resp.json().catch(() => ({}));
            lastErr = errData.error || `HTTP ${resp.status}`;
          }
        } catch (fetchErr) {
          lastErr = fetchErr.message;
        }
      }

      if (upstream && upstream.ok) {
        const data = await upstream.json();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(data));
      }

      // If remote worker returned an error:
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        success: false,
        error: 'Failed to contact Cloudflare AI Worker: ' + (lastErr || 'Request timed out')
      }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

const server = http.createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');

  if (!isLocalHostHeader(req.headers.host) || !isLocalOrigin(req.headers.origin)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'Cross-origin or non-local request rejected' }));
  }

  const route = req.url.split('?')[0];

  // Local CORS proxy endpoint — allows double-clicked local app (localhost:8080)
  // to fetch live Yahoo Finance, Groww, and NSE quotes directly through Node.js with
  // zero reliance on Cloudflare or third-party proxies.
  if (route === '/api/proxy') {
    const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const targetUrl = parsed.searchParams.get('url');
    if (!targetUrl) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Missing ?url= parameter' }));
    }
    const check = isAllowedProxyTarget(targetUrl);
    if (!check.ok) {
      res.writeHead(check.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: check.error }));
    }
    const isNse = check.url.hostname === 'www.nseindia.com';
    fetch(targetUrl, {
      headers: {
        'User-Agent': isNse
          ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
          : 'Mozilla/5.0',
        ...(isNse ? { 'Accept': 'application/json', 'Referer': 'https://www.nseindia.com/market-data/live-market-indices' } : {}),
      },
      signal: AbortSignal.timeout(10000),
    })
      .then(async (upResp) => {
        const body = await upResp.arrayBuffer();
        res.writeHead(upResp.status, {
          'Content-Type': upResp.headers.get('Content-Type') || 'application/json',
        });
        res.end(Buffer.from(body));
      })
      .catch((err) => {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      });
    return;
  }

  // Commit, git-pull & copilot chat endpoints (localhost only).
  if (req.method === 'POST') {
    if (route === '/api/commit-data') return handleCommitData(req, res);
    if (route === '/api/git-pull') return handleGitPull(req, res);
    if (route === '/api/chat') return handleChat(req, res);
  }

  let urlPath;
  try {
    urlPath = decodeURIComponent(req.url.split('?')[0]);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('Bad Request');
  }
  if (urlPath === '/') urlPath = '/index.html';
  urlPath = path.posix.normalize(urlPath);

  if (urlPath.startsWith('/api/')) {
    // 404 on /api/* is intentional — tells the frontend "no backend here".
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }

  if (!isAllowedStaticPath(urlPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }

  // Resolve within ROOT only — strict boundary check against sibling-prefix bypass
  const filePath = path.resolve(ROOT, '.' + urlPath);
  if (!filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('Forbidden');
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Portfolio (static, no backend) → http://${HOST}:${PORT}\n`);
  console.log('  No password is needed to start the server.');
  console.log('  Enter your dashboard password in the browser to decrypt your data.');
  console.log('  (Use `npm run dev` if you need the commit / git-push feature.)\n');
});
