import { type NextRequest, NextResponse } from 'next/server';

function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let raw = '';
  for (const b of bytes) {
    raw += String.fromCharCode(b);
  }
  return btoa(raw);
}

function resolveConnectSrcOrigins(): string {
  const base = process.env.NEXT_PUBLIC_API_BASE?.trim();
  if (base && (base.startsWith('http://') || base.startsWith('https://'))) {
    try {
      return `'self' ${new URL(base).origin}`;
    } catch {
      return "'self'";
    }
  }
  return "'self'";
}

function isHttpsProduction(request: NextRequest): boolean {
  if (process.env.NODE_ENV !== 'production') {
    return false;
  }
  if (request.nextUrl.protocol === 'https:') {
    return true;
  }
  if (
    process.env.TRUST_PROXY_EDGE_HEADERS === 'true' &&
    request.headers.get('x-forwarded-proto') === 'https'
  ) {
    return true;
  }
  return Boolean(process.env.APP_ORIGIN?.toLowerCase().startsWith('https://'));
}

/**
 * Per-request CSP nonce boundary (Next.js 16 `proxy.ts`).
 * Trade-off: per-request cryptographic nonces require dynamic SSR rendering (`force-dynamic`)
 * rather than static CDN caching, matching `layout.tsx` SSR theme rendering.
 */
export function proxy(request: NextRequest): NextResponse {
  const nonce = generateNonce();
  const isDev = process.env.NODE_ENV === 'development';
  const scriptSrc = isDev
    ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval'`
    : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`;
  const connectSrc = resolveConnectSrcOrigins();

  const cspDirectives = [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    `connect-src ${connectSrc}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];

  const cspValue = cspDirectives.join('; ');
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', cspValue);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  response.headers.set('Content-Security-Policy', cspValue);
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  if (
    request.nextUrl.pathname === '/' ||
    request.nextUrl.pathname.startsWith('/dashboard') ||
    request.nextUrl.pathname.startsWith('/settings')
  ) {
    response.headers.set('Cache-Control', 'no-store, max-age=0');
  }

  if (isHttpsProduction(request)) {
    const includeSubDomains =
      (process.env.HSTS_INCLUDE_SUBDOMAINS ?? '').trim().toLowerCase() === 'true';
    response.headers.set(
      'Strict-Transport-Security',
      includeSubDomains ? 'max-age=31536000; includeSubDomains' : 'max-age=31536000'
    );
  }

  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!api|_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
