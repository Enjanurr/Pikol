import type { RequestHandler } from 'express';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EXEMPT_EXACT_PATHS = new Set(['/api/jobs/sweep']);
const PROOF_UPLOAD_RE = /^\/api\/bookings\/[^/]+\/proof$/;

export function createCsrfMiddleware(appOrigin: string): RequestHandler {
  return (req, res, next) => {
    if (!STATE_CHANGING_METHODS.has(req.method)) {
      next();
      return;
    }

    const requestPath = req.path;
    if (!requestPath.startsWith('/api/')) {
      next();
      return;
    }

    if (EXEMPT_EXACT_PATHS.has(requestPath)) {
      next();
      return;
    }

    const originHeader = req.headers.origin;
    if (
      typeof originHeader !== 'string' ||
      originHeader === 'null' ||
      originHeader !== appOrigin
    ) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const contentLength = Number(req.headers['content-length'] ?? '0');
    const hasBody =
      (Number.isFinite(contentLength) && contentLength > 0) ||
      req.headers['transfer-encoding'] !== undefined;

    if (hasBody && !PROOF_UPLOAD_RE.test(requestPath) && !req.is('application/json')) {
      res.status(415).json({ error: 'Content-Type must be application/json' });
      return;
    }

    next();
  };
}
