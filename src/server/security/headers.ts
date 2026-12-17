import type { NextFunction, Request, Response } from 'express';
import { recordSecurityEvent } from './securityEvents.ts';

function isLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const host = hostHeader.split(',')[0].trim().toLowerCase();
  return (
    host.startsWith('localhost') ||
    host.startsWith('127.0.0.1') ||
    host.startsWith('[::1]')
  );
}

export function isRequestHttps(req: Request): boolean {
  if (req.secure) return true;
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    return forwardedProto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

export function httpsEnforcementMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (
    process.env.NODE_ENV !== 'production' ||
    process.env.DISABLE_HTTPS_REDIRECT === 'true'
  ) {
    return next();
  }

  if (req.path === '/api/health' || isLoopbackHost(req.get('host'))) {
    return next();
  }

  if (isRequestHttps(req)) {
    return next();
  }

  if (req.path.startsWith('/api/')) {
    void recordSecurityEvent({
      eventType: 'https_rejected',
      severity: 'warning',
      req,
      details: { reason: 'Non-HTTPS API request rejected in production' },
    });
    return res.status(403).json({
      error: 'HTTPS is required in production.',
    });
  }

  const host =
    (typeof req.headers['x-forwarded-host'] === 'string' &&
      req.headers['x-forwarded-host'].split(',')[0].trim()) ||
    req.get('host');
  if (!host) {
    return res.status(403).send('HTTPS required');
  }
  return res.redirect(301, `https://${host}${req.originalUrl}`);
}

export function securityHeadersMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const isProd = process.env.NODE_ENV === 'production';

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Download-Options', 'noopen');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader(
    'Permissions-Policy',
    'camera=(self), microphone=(), geolocation=()'
  );

  if (isProd && isRequestHttps(req)) {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains'
    );
  }

  const connectSources = [
    "'self'",
    'https://*.googleapis.com',
    'https://securetoken.googleapis.com',
    'https://identitytoolkit.googleapis.com',
    'https://accounts.google.com',
    'https://*.firebaseio.com',
    'https://firebasestorage.googleapis.com',
    'https://*.firebasestorage.app',
  ];
  if (!isProd) {
    connectSources.push('ws:', 'wss:');
  }

  const scriptSources = [
    "'self'",
    // Vite dev mode injects React Fast Refresh preamble inline; production Vite builds avoid inline scripts,
    // while keeping strict object-src/base-uri and React JSX escaping.
    ...(isProd ? [] : ["'unsafe-inline'"]),
    'https://apis.google.com',
    'https://accounts.google.com',
    'https://www.gstatic.com',
  ];

  const cspDirectives = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
    `script-src ${scriptSources.join(' ')}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https://*.googleusercontent.com https://*.gstatic.com https://firebasestorage.googleapis.com https://*.firebasestorage.app",
    "media-src 'self' blob: mediastream:",
    `connect-src ${connectSources.join(' ')}`,
    "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com",
  ];

  if (process.env.CSP_FRAME_ANCESTORS?.trim()) {
    cspDirectives.push(`frame-ancestors ${process.env.CSP_FRAME_ANCESTORS.trim()}`);
  }

  res.setHeader('Content-Security-Policy', cspDirectives.join('; '));
  return next();
}

export function apiOriginProtectionMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return next();
  }

  const origin = req.headers.origin;
  if (!origin) {
    return next();
  }

  const rawHost =
    (typeof req.headers['x-forwarded-host'] === 'string' &&
      req.headers['x-forwarded-host'].split(',')[0].trim()) ||
    req.get('host');

  if (!rawHost) return next();

  let originHost = '';
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    void recordSecurityEvent({
      eventType: 'csrf_blocked',
      severity: 'warning',
      req,
      details: { reason: 'Malformed Origin header' },
    });
    return res.status(403).json({ error: 'Invalid request origin' });
  }

  const expectedHost = rawHost.toLowerCase();
  const appUrlHost = (() => {
    if (!process.env.APP_URL) return '';
    try {
      return new URL(process.env.APP_URL).host.toLowerCase();
    } catch {
      return '';
    }
  })();

  if (originHost !== expectedHost && (!appUrlHost || originHost !== appUrlHost)) {
    void recordSecurityEvent({
      eventType: 'csrf_blocked',
      severity: 'warning',
      req,
      details: { originHost, expectedHost },
    });
    return res.status(403).json({ error: 'Cross-origin mutation request rejected' });
  }

  return next();
}
