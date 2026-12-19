// Authentication for Portfolio Dashboard
// - Backend mode (npm run dev): server-side session auth (/api/session, /api/login)
// - Static mode (GitHub Pages or npm run static): client-side auth — the
//   password is verified by decrypting the data files in the browser.

let authState = false;

// Static mode = no portfolio backend. Resolved asynchronously in index.html
// (instant for known static hosts, probed on localhost). Always read it
// through this helper so control flow waits for the probe where needed.
function isStaticMode() {
  return window.__staticMode === true;
}

// Client-side auth config (only used in static mode)
const CLIENT_AUTH_CONFIG = {
  storageKey: 'portfolio_auth_token',
  tokenExpiry: 7 * 24 * 60 * 60 * 1000 // 7 days
};

function isAuthenticated() {
  return authState;
}

function getAuthHeaders() {
  return {};
}

function clearAuthToken() {
  authState = false;
  localStorage.removeItem(CLIENT_AUTH_CONFIG.storageKey);
  localStorage.removeItem('ag_github_token');
  if (typeof PortfolioCrypto !== 'undefined') PortfolioCrypto.clearKey();
}

// Fetch the reference data file used to verify the password (it is an
// AES-GCM envelope after scripts/encrypt-data.js has been run).
async function fetchVerificationEnvelope() {
  const resp = await fetch('data/breakup_summary.json?auth=' + Date.now(), { credentials: 'same-origin' });
  if (!resp.ok) return null;
  try { return await resp.json(); } catch (_) { return null; }
}

// --- Client-side auth helpers (GitHub Pages) ---

function generateClientToken() {
  const expiry = Date.now() + CLIENT_AUTH_CONFIG.tokenExpiry;
  return btoa(JSON.stringify({ expiry }));
}

function isClientAuthenticated() {
  const token = localStorage.getItem(CLIENT_AUTH_CONFIG.storageKey);
  if (!token) return false;
  try {
    const data = JSON.parse(atob(token));
    if (Date.now() > data.expiry) {
      localStorage.removeItem(CLIENT_AUTH_CONFIG.storageKey);
      return false;
    }
    return true;
  } catch (_) {
    return false;
  }
}

// --- Server-side auth helpers (local dev) ---

async function checkSession() {
  try {
    const response = await fetch('/api/session', { credentials: 'same-origin' });
    authState = response.ok;
    return authState;
  } catch (_) {
    authState = false;
    return false;
  }
}

async function unlockApp(overlay, password) {
  const response = await fetch('/api/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  });

  if (!response.ok) {
    throw new Error('Incorrect dashboard password.');
  }

  // Derive the data-decryption key from the same password (data files are
  // encrypted at rest; the server only gates access, it can't decrypt them).
  try {
    const envelope = await fetchVerificationEnvelope();
    if (envelope && PortfolioCrypto.isEnvelope(envelope)) {
      await PortfolioCrypto.unlockWithPassword(password, envelope);
    }
  } catch (e) {
    throw new Error('Login OK, but data files are encrypted with a different password.');
  }

  authState = true;
  overlay.remove();
  document.body.style.overflow = '';

  const appContainer = document.querySelector('.app-container');
  if (appContainer) appContainer.style.display = '';

  if (typeof loadData === 'function') loadData();
}

// --- Client-side unlock (static mode) ---

async function unlockAppClient(overlay, password) {
  // The password is verified by decrypting the data files — there is no
  // stored password to compare against (and nothing useful to steal: the
  // served files are AES-256-GCM ciphertext).
  const envelope = await fetchVerificationEnvelope();
  if (!envelope) {
    throw new Error('Could not load portfolio data to verify the password.');
  }
  if (PortfolioCrypto.isEnvelope(envelope)) {
    await PortfolioCrypto.unlockWithPassword(password, envelope); // throws if wrong
  } else if (window.__isGitHubPages) {
    throw new Error('Portfolio data files are not encrypted. Refusing to open on a public host.');
  } else {
    console.warn('Data files are not encrypted yet — run scripts/encrypt-data.js and push.');
  }

  localStorage.setItem(CLIENT_AUTH_CONFIG.storageKey, generateClientToken());
  authState = true;
  overlay.remove();
  document.body.style.overflow = '';

  const appContainer = document.querySelector('.app-container');
  if (appContainer) appContainer.style.display = '';

  if (typeof loadData === 'function') loadData();
}

// --- Login overlay ---

function showLogin(message = '') {
  if (document.getElementById('auth-overlay')) return;

  const overlay = document.createElement('div');
  overlay.id = 'auth-overlay';
  overlay.innerHTML = `
    <div class="auth-container">
      <div class="auth-card">
        <div class="auth-icon">Lock</div>
        <h2>Portfolio Dashboard</h2>
        <p class="auth-subtitle">${isStaticMode() ? 'Enter password to access your portfolio dashboard.' : 'Unlock this server session to view your portfolio dashboard.'}</p>
        <form id="auth-form">
          <input type="password" id="auth-password" placeholder="Dashboard password" autocomplete="current-password" />
          <p id="auth-error" class="auth-error">${escapeAuthHtml(message)}</p>
          <button type="submit" class="auth-btn">Unlock Dashboard</button>
        </form>
        <p class="auth-note">${isStaticMode() ? 'Session expires in 7 days.' : 'The portfolio files are served only after this session is unlocked.'}</p>
      </div>
    </div>
  `;
  document.body.insertBefore(overlay, document.body.firstChild);

  document.getElementById('auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const passwordInput = document.getElementById('auth-password');
    const submitButton = event.currentTarget.querySelector('button[type="submit"]');
    const error = document.getElementById('auth-error');

    error.textContent = '';
    submitButton.disabled = true;
    submitButton.textContent = 'Unlocking...';

    try {
      // Re-detect the mode now — the server may have been started or stopped
      // since the page loaded, which would otherwise cause "Failed to fetch".
      if (typeof window.__detectStaticMode === 'function') {
        await window.__detectStaticMode();
      }
      if (isStaticMode()) {
        await unlockAppClient(overlay, passwordInput.value);
      } else {
        await unlockApp(overlay, passwordInput.value);
      }
    } catch (err) {
      const msg = /failed to fetch|networkerror|load failed/i.test(err.message || '')
        ? 'Could not reach the server. Make sure it is still running, then try again.'
        : (err.message || 'Unlock failed.');
      error.textContent = msg;
      passwordInput.select();
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = 'Unlock Dashboard';
    }
  });

  document.body.style.overflow = 'hidden';
}

function escapeAuthHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

document.addEventListener('DOMContentLoaded', async () => {
  const appContainer = document.querySelector('.app-container');
  if (appContainer) appContainer.style.display = 'none';

  // Wait for the backend probe so we pick the right auth path on localhost.
  await (window.__staticModeReady || Promise.resolve());

  if (isStaticMode()) {
    // Static mode: session is valid only if the token is fresh AND the
    // data-decryption key is still cached in this browser.
    if (isClientAuthenticated() && await PortfolioCrypto.hasKey()) {
      authState = true;
      if (appContainer) appContainer.style.display = '';
      if (typeof loadData === 'function') loadData();
    } else {
      showLogin();
    }
  } else {
    // Backend mode: server-side session auth
    const unlocked = await checkSession();
    if (unlocked) {
      if (appContainer) appContainer.style.display = '';
      if (typeof loadData === 'function') loadData();
    } else {
      showLogin();
    }
  }
});
