import type { NextFunction, Request, Response } from 'express';
import type { AuthRequest } from '../auth.ts';
import { getClientIp, recordSecurityEvent } from './securityEvents.ts';

interface RateBucket {
  count: number;
  resetAt: number;
}

const stores = new Map<string, Map<string, RateBucket>>();

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const store of stores.values()) {
    for (const [k, bucket] of store.entries()) {
      if (bucket.resetAt <= now) {
        store.delete(k);
      }
    }
  }
}, 60_000);
cleanupTimer.unref();

export function createRateLimiter(options: {
  name: string;
  windowMs: number;
  maxRequests: number;
  keyFn?: (req: Request) => string;
  message?: string;
}) {
  const store = new Map<string, RateBucket>();
  stores.set(options.name, store);

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const keySuffix = options.keyFn ? options.keyFn(req) : getClientIp(req);
    const key = `${options.name}:${keySuffix}`;

    let bucket = store.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      store.set(key, bucket);
    }

    bucket.count += 1;

    const remaining = Math.max(0, options.maxRequests - bucket.count);
    const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));

    res.setHeader('RateLimit-Limit', String(options.maxRequests));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(retryAfterSec));

    if (bucket.count > options.maxRequests) {
      res.setHeader('Retry-After', String(retryAfterSec));
      const authReq = req as AuthRequest;
      void recordSecurityEvent({
        organizationId: authReq.authUser?.organizationId ?? null,
        userId: authReq.authUser?.id ?? null,
        email:
          typeof req.body?.email === 'string'
            ? req.body.email.trim().toLowerCase()
            : authReq.authUser?.email || null,
        eventType: 'rate_limit_exceeded',
        severity: 'warning',
        req,
        details: {
          limiter: options.name,
          retryAfterSec,
        },
      });
      return res.status(429).json({
        error:
          options.message ||
          `Too many requests. Please wait ${retryAfterSec} second(s) before trying again.`,
        retryAfterSeconds: retryAfterSec,
      });
    }

    return next();
  };
}

export const authLoginLimiter = createRateLimiter({
  name: 'auth_login',
  windowMs: 15 * 60 * 1000,
  maxRequests: 15,
  keyFn: (req) => {
    const email =
      typeof req.body?.email === 'string'
        ? req.body.email.trim().toLowerCase().slice(0, 120)
        : 'anon';
    return `${getClientIp(req)}:${email}`;
  },
  message: 'Too many sign-in attempts. Please wait before trying again.',
});

export const authSensitiveLimiter = createRateLimiter({
  name: 'auth_sensitive',
  windowMs: 15 * 60 * 1000,
  maxRequests: 12,
  message: 'Too many authentication requests from this network. Please try again shortly.',
});

export const passkeyActionLimiter = createRateLimiter({
  name: 'passkey_action',
  windowMs: 15 * 60 * 1000,
  maxRequests: 25,
  message: 'Too many passkey requests. Please try again in a few minutes.',
});

export const sensitiveMutationLimiter = createRateLimiter({
  name: 'sensitive_mutation',
  windowMs: 60 * 1000,
  maxRequests: 120,
  keyFn: (req) => {
    const authReq = req as AuthRequest;
    return authReq.authUser ? `user:${authReq.authUser.id}` : `ip:${getClientIp(req)}`;
  },
  message: 'Rate limit exceeded for data modifications. Please pause briefly.',
});

export const globalApiLimiter = createRateLimiter({
  name: 'global_api',
  windowMs: 60 * 1000,
  maxRequests: 300,
  message: 'Too many API requests. Please slow down and try again.',
});
