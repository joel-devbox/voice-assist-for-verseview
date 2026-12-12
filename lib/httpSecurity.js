'use strict';

/**
 * Localhost HTTP Security Middleware (Phase 4 item 2):
 *  - Validates Host header on EVERY request (blocks DNS rebinding: only 127.0.0.1:<port> or localhost:<port>)
 *  - Validates Origin header on EVERY POST (blocks cross-site POSTs)
 *  - Requires X-VV-Session-Token (or body.sessionToken) on every state-changing POST
 *  - Never emits Access-Control-Allow-Origin
 */

function isAllowedHost(hostHeader, port) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const h = hostHeader.trim().toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
}

function isAllowedOrigin(originHeader, port) {
  if (!originHeader || typeof originHeader !== 'string') return false;
  const o = originHeader.trim().toLowerCase();
  return o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}`;
}

function checkRequestSecurity(req, { port, sessionToken, requireToken = false, body = null } = {}) {
  const host = req.headers?.host;
  if (!isAllowedHost(host, port)) {
    return { ok: false, status: 403, error: `Forbidden Host header: ${host || '(missing)'}` };
  }

  if (req.method === 'POST') {
    const origin = req.headers?.origin;
    if (origin !== undefined && !isAllowedOrigin(origin, port)) {
      return { ok: false, status: 403, error: `Forbidden Origin header: ${origin}` };
    }
    if (requireToken) {
      const provided = req.headers?.['x-vv-session-token'] || (body && body.sessionToken);
      if (!provided || provided !== sessionToken) {
        return { ok: false, status: 403, error: 'Missing or invalid session token' };
      }
    }
  }

  return { ok: true };
}

module.exports = {
  isAllowedHost,
  isAllowedOrigin,
  checkRequestSecurity,
};
