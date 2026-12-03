import crypto from 'crypto';

/**
 * Timing-safe string comparison to prevent timing attacks
 */
export function timingSafeCompare(a: string | undefined | null, b: string): boolean {
  if (!a || typeof a !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface TokenPayload {
  sub: string;
  iat: number;
  exp: number;
}

/**
 * Generates an HMAC-SHA256 signed short-lived authentication token
 * @param secret Server passcode or signing secret
 * @param expiresInSec Lifespan in seconds (default: 86400 = 24h)
 */
export function generateAuthToken(secret: string, expiresInSec: number = 86400): string {
  const now = Date.now();
  const payload: TokenPayload = {
    sub: 'vinxa_user',
    iat: now,
    exp: now + expiresInSec * 1000,
  };
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${signature}`;
}

/**
 * Verifies an HMAC-SHA256 signed short-lived authentication token
 * @param token The token string to verify
 * @param secret Server passcode or signing secret
 */
export function verifyAuthToken(token: string | undefined | null, secret: string): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [data, signature] = parts;
  if (!data || !signature) return false;

  const expectedSignature = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  if (!timingSafeCompare(signature, expectedSignature)) {
    return false;
  }

  try {
    const payload: TokenPayload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!payload.exp || Date.now() > payload.exp) {
      return false; // Token expired
    }
    return true;
  } catch {
    return false;
  }
}
