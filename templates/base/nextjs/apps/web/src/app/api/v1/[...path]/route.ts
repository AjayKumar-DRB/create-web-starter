import { type NextRequest, NextResponse } from 'next/server';
import {
  ProxyPathError,
  buildForwardProxyHeaders,
  buildSafeProxyTargetUrl,
  getServerApiBaseUrl,
} from '@/lib/server-api-url';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function proxyRequest(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
): Promise<NextResponse> {
  const { path } = await context.params;
  const upstreamBase = getServerApiBaseUrl();

  let targetUrl: URL;
  try {
    targetUrl = buildSafeProxyTargetUrl(upstreamBase, path, req.nextUrl.search);
  } catch (err) {
    const message = err instanceof ProxyPathError ? err.message : 'Invalid API proxy path';
    return NextResponse.json(
      {
        success: false,
        message,
        error: { code: 'VALIDATION_ERROR' },
      },
      { status: 400 }
    );
  }

  const forwardHeaders = buildForwardProxyHeaders(req.headers);

  const method = req.method.toUpperCase();
  const body = method === 'GET' || method === 'HEAD' ? undefined : await req.arrayBuffer();

  try {
    const upstreamRes = await fetch(targetUrl, {
      method,
      headers: forwardHeaders,
      body: body && body.byteLength > 0 ? body : undefined,
      redirect: 'manual',
    });

    const responseHeaders = new Headers();
    const contentType = upstreamRes.headers.get('content-type');
    if (contentType) {
      responseHeaders.set('content-type', contentType);
    }
    const cacheControl = upstreamRes.headers.get('cache-control');
    if (cacheControl) {
      responseHeaders.set('cache-control', cacheControl);
    } else if (
      targetUrl.pathname.startsWith('/api/v1/auth') ||
      targetUrl.pathname.startsWith('/api/v1/notes') ||
      targetUrl.pathname.startsWith('/api/v1/health')
    ) {
      responseHeaders.set('cache-control', 'no-store, max-age=0');
    }
    for (const cookie of upstreamRes.headers.getSetCookie()) {
      responseHeaders.append('set-cookie', cookie);
    }

    const resBody = await upstreamRes.arrayBuffer();
    return new NextResponse(resBody, {
      status: upstreamRes.status,
      headers: responseHeaders,
    });
  } catch {
    return NextResponse.json(
      {
        success: false,
        message: 'Backend API service is temporarily unavailable',
        error: { code: 'SERVICE_UNAVAILABLE' },
      },
      { status: 503 }
    );
  }
}

export async function GET(req: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, context);
}

export async function POST(req: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, context);
}

export async function PATCH(req: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, context);
}

export async function PUT(req: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, context);
}

export async function DELETE(req: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, context);
}
