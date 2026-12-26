// AntiGravity Portfolio — CORS proxy & GitHub Commit (Cloudflare Worker)
// ------------------------------------------------------------------
// Acts as both a CORS proxy (Yahoo Finance, NSE, Groww) and a GitHub Commit endpoint.
// In Cloudflare Pages / Workers with Static Assets, this root `_worker.js` intercepts
// incoming requests. If the request has ?url=... or /api/commit-data, it handles it.
// Otherwise, it delegates to env.ASSETS to serve the static dashboard.

const ALLOWED_HOSTS = new Set([
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  // NSE's own index API — used as the primary source for Nifty index moves.
  'www.nseindia.com',
  // Groww's public price API — for Sovereign Gold Bond tranche quotes.
  'groww.in',
  // mfapi.in — mutual fund NAVs and scheme search (fallback when browser direct fetch fails)
  'api.mfapi.in',
  // Screener.in & Google Finance — for valuation fundamentals, P/E ratios, EPS, and 5Y median
  'www.screener.in',
  'screener.in',
  'www.google.com',
  'google.com',
]);

const ALLOWED_SAVE_KEYS = new Set([
  'portfolio_summary', 'breakup_summary', 'latest_equity', 'latest_mf', 'historical_holdings',
  'ledger_transactions', 'ledger_balances', 'ledger_frozen_base', 'utpalaa',
]);

const ALLOWED_MODELS = new Set([
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/meta/llama-3.1-8b-instruct-fp8',
]);

const DEFAULT_ALLOWED_ORIGINS = new Set([
  'https://aritra-m.github.io',
  'http://localhost:8080',
  'http://127.0.0.1:8080',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

function getAllowedOrigin(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  try {
    const reqOrigin = new URL(request.url).origin;
    if (origin === reqOrigin) return origin;
  } catch (_) {}
  if (DEFAULT_ALLOWED_ORIGINS.has(origin)) return origin;
  if (env && env.ALLOWED_ORIGINS) {
    const extras = String(env.ALLOWED_ORIGINS).split(',').map(s => s.trim()).filter(Boolean);
    if (extras.includes(origin)) return origin;
  }
  return null;
}

function buildCorsHeaders(request, env) {
  const allowed = getAllowedOrigin(request, env);
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Sync-Secret, X-GitHub-Token, Authorization',
    'Vary': 'Origin',
  };
  if (allowed) {
    headers['Access-Control-Allow-Origin'] = allowed;
  }
  return { headers, allowed, hasOrigin: !!request.headers.get('Origin') };
}

function timingSafeEqualStr(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(String(a || ''));
  const bb = enc.encode(String(b || ''));
  if (ab.length !== bb.length || ab.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function extractProvidedSecret(request) {
  const headerSecret = request.headers.get('X-Sync-Secret');
  if (headerSecret) return headerSecret;
  const auth = request.headers.get('Authorization') || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return '';
}

function isValidEnvelope(obj) {
  return !!(
    obj &&
    typeof obj === 'object' &&
    obj.__encrypted === true &&
    obj.v === 1 &&
    typeof obj.salt === 'string' && obj.salt.length > 0 &&
    typeof obj.iv === 'string' && obj.iv.length > 0 &&
    typeof obj.ct === 'string' && obj.ct.length > 20
  );
}

export default {
  async fetch(request, env) {
    const { headers: CORS, allowed, hasOrigin } = buildCorsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      if (hasOrigin && !allowed) return new Response('Origin not allowed', { status: 403 });
      return new Response(null, { status: 204, headers: CORS });
    }

    const reqUrl = new URL(request.url);

    // --- 1. GitHub Commit API Endpoint ---
    if (request.method === 'POST' && reqUrl.pathname.endsWith('/api/commit-data')) {
      if (hasOrigin && !allowed) {
        return new Response(JSON.stringify({ success: false, error: 'Origin not allowed' }), {
          status: 403, headers: { ...CORS, 'Content-Type': 'application/json' }
        });
      }

      try {
        const repo = (env && env.GITHUB_REPO) || 'ARITRA-M/AntiGravity-PortfolioAM';
        const branch = (env && env.GITHUB_BRANCH) || 'main';
        const callerToken = request.headers.get('X-GitHub-Token');
        let token = null;

        if (callerToken) {
          // Caller supplied their own GitHub token in header (never from request body).
          token = callerToken;
        } else if (env && env.GITHUB_TOKEN) {
          // Using server-side GITHUB_TOKEN requires SYNC_SECRET to be configured and matched.
          if (!env.SYNC_SECRET) {
            return new Response(JSON.stringify({
              success: false,
              needsSyncSecret: true,
              error: 'Server commit endpoint is disabled until SYNC_SECRET is configured in Cloudflare Secrets.'
            }), { status: 403, headers: { ...CORS, 'Content-Type': 'application/json' } });
          }
          const provided = extractProvidedSecret(request);
          if (!timingSafeEqualStr(provided, env.SYNC_SECRET)) {
            return new Response(JSON.stringify({
              success: false,
              needsSyncSecret: true,
              error: 'Unauthorized: invalid or missing X-Sync-Secret.'
            }), { status: 401, headers: { ...CORS, 'Content-Type': 'application/json' } });
          }
          token = env.GITHUB_TOKEN;
        } else {
          return new Response(JSON.stringify({
            success: false,
            needsToken: true,
            error: 'GitHub secrets (GITHUB_TOKEN, SYNC_SECRET, GITHUB_REPO) not configured in Cloudflare Dashboard.'
          }), { status: 401, headers: { ...CORS, 'Content-Type': 'application/json' } });
        }

        const payload = await request.json();
        if (!payload || typeof payload !== 'object') {
          return new Response(JSON.stringify({ success: false, error: 'Invalid JSON payload' }), {
            status: 400, headers: { ...CORS, 'Content-Type': 'application/json' }
          });
        }

        // Validate every entry is an allowed key AND a valid AES-256-GCM envelope.
        const tree = [];
        for (const [key, value] of Object.entries(payload)) {
          if (!ALLOWED_SAVE_KEYS.has(key)) continue;
          if (!isValidEnvelope(value)) {
            return new Response(JSON.stringify({
              success: false,
              error: `Refusing to commit unencrypted or malformed data for "${key}".`
            }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } });
          }
          tree.push({
            path: `data/${key}.json`,
            mode: '100644',
            type: 'blob',
            content: JSON.stringify(value, null, 2)
          });
        }

        if (tree.length === 0) {
          return new Response(JSON.stringify({
            success: false,
            error: 'No valid portfolio data keys provided.'
          }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } });
        }

        const headers = {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/vnd.github.v3+json',
          'User-Agent': 'AntiGravity-Cloudflare-Worker'
        };

        // 1. Get current branch ref
        let res = await fetch(`https://api.github.com/repos/${repo}/git/refs/heads/${branch}`, { headers });
        if (!res.ok) throw new Error('Failed to get branch ref: ' + await res.text());
        const refData = await res.json();
        const baseSha = refData.object.sha;

        // 2. Get the commit the branch points to
        res = await fetch(`https://api.github.com/repos/${repo}/git/commits/${baseSha}`, { headers });
        if (!res.ok) throw new Error('Failed to get base commit: ' + await res.text());
        const commitData = await res.json();
        const treeSha = commitData.tree.sha;

        // 3. Create a new tree with the updated encrypted files
        res = await fetch(`https://api.github.com/repos/${repo}/git/trees`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ base_tree: treeSha, tree })
        });
        if (!res.ok) throw new Error('Failed to create tree: ' + await res.text());
        const newTreeData = await res.json();
        const newTreeSha = newTreeData.sha;

        // 4. Create a new commit
        res = await fetch(`https://api.github.com/repos/${repo}/git/commits`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            message: `Portfolio Sync via Cloudflare Worker`,
            tree: newTreeSha,
            parents: [baseSha]
          })
        });
        if (!res.ok) throw new Error('Failed to create commit: ' + await res.text());
        const newCommitData = await res.json();
        const newCommitSha = newCommitData.sha;

        // 5. Update the reference
        res = await fetch(`https://api.github.com/repos/${repo}/git/refs/heads/${branch}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ sha: newCommitSha })
        });
        if (!res.ok) throw new Error('Failed to update ref: ' + await res.text());

        return new Response(JSON.stringify({
          success: true,
          message: 'Synced to GitHub successfully',
          details: [`Commit ${newCommitSha.substring(0, 7)}`]
        }), { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } });

      } catch (err) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } });
      }
    }

    // --- 2. Cloudflare Workers AI Chat Endpoint ---
    if (request.method === 'POST' && reqUrl.pathname.endsWith('/api/chat')) {
      if (hasOrigin && !allowed) {
        return new Response(JSON.stringify({ success: false, error: 'Origin not allowed' }), {
          status: 403, headers: { ...CORS, 'Content-Type': 'application/json' }
        });
      }

      if (env && env.SYNC_SECRET) {
        const provided = extractProvidedSecret(request);
        if (!timingSafeEqualStr(provided, env.SYNC_SECRET)) {
          return new Response(JSON.stringify({
            success: false,
            error: 'Unauthorized: invalid or missing X-Sync-Secret.'
          }), { status: 401, headers: { ...CORS, 'Content-Type': 'application/json' } });
        }
      }

      try {
        const payload = await request.json();
        const requestedModel = payload?.model || '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
        const model = ALLOWED_MODELS.has(requestedModel) ? requestedModel : '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
        const messages = Array.isArray(payload?.messages) ? payload.messages.slice(-20) : [];
        const systemPrompt = typeof payload?.systemPrompt === 'string' ? payload.systemPrompt.slice(0, 16000) : '';

        if (!env || !env.AI) {
          return new Response(JSON.stringify({
            success: false,
            error: 'Cloudflare Workers AI binding (env.AI) not configured. Add "ai": { "binding": "AI" } to wrangler.json.'
          }), { status: 503, headers: { ...CORS, 'Content-Type': 'application/json' } });
        }

        const chatMessages = [];
        if (systemPrompt) {
          chatMessages.push({ role: 'system', content: systemPrompt });
        }
        for (const m of messages) {
          if (m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') {
            chatMessages.push({ role: m.role, content: m.content.slice(0, 8000) });
          }
        }

        let aiResult;
        try {
          aiResult = await env.AI.run(model, {
            messages: chatMessages,
            max_tokens: 1200,
            temperature: 0.3
          });
        } catch (mErr) {
          // Graceful fallback to 8B model if 70B is congested or throttled
          if (model !== '@cf/meta/llama-3.1-8b-instruct-fp8') {
            aiResult = await env.AI.run('@cf/meta/llama-3.1-8b-instruct-fp8', {
              messages: chatMessages,
              max_tokens: 1200,
              temperature: 0.3
            });
          } else {
            throw mErr;
          }
        }

        const reply = typeof aiResult === 'string'
          ? aiResult
          : (aiResult.response || aiResult.text || JSON.stringify(aiResult));

        return new Response(JSON.stringify({
          success: true,
          response: reply
        }), { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } });

      } catch (err) {
        return new Response(JSON.stringify({ success: false, error: err.message }), {
          status: 500,
          headers: { ...CORS, 'Content-Type': 'application/json' }
        });
      }
    }

    // --- 3. CORS Proxy Endpoint ---
    const target = reqUrl.searchParams.get('url');
    if (target) {
      if (hasOrigin && !allowed) {
        return new Response('Origin not allowed', { status: 403, headers: CORS });
      }

      let t;
      try { t = new URL(target); } catch {
        return new Response('Malformed ?url=', { status: 400, headers: CORS });
      }
      if (t.protocol !== 'https:') {
        return new Response('Only https:// URLs are allowed', { status: 403, headers: CORS });
      }
      if (!ALLOWED_HOSTS.has(t.hostname)) {
        return new Response('Host not allowed: ' + t.hostname, { status: 403, headers: CORS });
      }
      if ((t.hostname === 'www.google.com' || t.hostname === 'google.com') && !t.pathname.startsWith('/finance/')) {
        return new Response('Only Google Finance paths are allowed', { status: 403, headers: CORS });
      }

      try {
        const isNse = t.hostname === 'www.nseindia.com';
        const upstream = await fetch(target, {
          headers: {
            'User-Agent': isNse
              ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
              : 'Mozilla/5.0',
            ...(isNse ? { 'Accept': 'application/json', 'Referer': 'https://www.nseindia.com/market-data/live-market-indices' } : {}),
          },
          cf: { cacheTtl: 30, cacheEverything: true },
        });
        const body = await upstream.arrayBuffer();
        return new Response(body, {
          status: upstream.status,
          headers: {
            ...CORS,
            'Content-Type': upstream.headers.get('Content-Type') || 'application/json',
          },
        });
      } catch (e) {
        return new Response('Upstream error: ' + (e && e.message), { status: 502, headers: CORS });
      }
    }

    // --- 4. Static Asset Serving (Pages / Workers with Assets) ---
    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }

    return new Response('Missing ?url= parameter', { status: 400, headers: CORS });
  },
};
