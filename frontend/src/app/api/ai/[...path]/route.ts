import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient, createServiceSupabaseClient } from '@/lib/supabase-server';
import {
  aiBodyLimitBytes,
  aiTimeoutMs,
  isAllowedAiRequest,
} from '@/lib/ai-proxy-policy';
import { checkApiRequest } from '@/lib/api-request';
import { OutboundUrlError, resolveAiServiceUrl } from '@/lib/outbound';

// The proxy injects the AI service secret, so it must never be callable
// anonymously. Accept either the browser's Supabase session cookie or a
// Bearer token verified with Supabase Auth.
async function getAuthenticatedUserId(request: NextRequest): Promise<string | null> {
  try {
    const supabase = await createServerSupabaseClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user) return user.id;
  } catch {
    // Fall through to Bearer authentication.
  }

  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  try {
    const supabase = createServiceSupabaseClient();
    const { data: { user }, error } = await supabase.auth.getUser(token);
    return !error && user ? user.id : null;
  } catch {
    return null;
  }
}

// Server-side proxy to the FastAPI AI service. The AI_SERVICE_SECRET is
// injected here so it never reaches the browser. The frontend calls
// /api/ai/<path> which forwards to AI_SERVICE_URL (default http://localhost:8000).
//
function limitRequestBody(stream: ReadableStream<Uint8Array>, maxBytes: number) {
  let total = 0;
  let exceeded = false;
  const limited = stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          exceeded = true;
          controller.error(new Error('Payload too large'));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
  return { stream: limited, exceeded: () => exceeded };
}

async function forward(request: NextRequest, path: string[]) {
  const denied = checkApiRequest(request);
  if (denied) return denied;
  const userId = await getAuthenticatedUserId(request);
  if (!userId) {
    return NextResponse.json({ detail: 'Authentication required' }, { status: 401 });
  }

  if (!isAllowedAiRequest(request.method, path)) {
    // Do not reveal which AI-service routes exist.
    return NextResponse.json({ detail: 'Not found' }, { status: 404 });
  }

  const maxBytes = aiBodyLimitBytes(path);
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return NextResponse.json({ detail: 'Payload too large' }, { status: 413 });
  }

  let target: string;
  try {
    const serviceUrl = resolveAiServiceUrl(process.env.AI_SERVICE_URL);
    target = `${serviceUrl}/${path.join('/')}${request.nextUrl.search}`;
  } catch (error) {
    if (error instanceof OutboundUrlError) {
      console.error('Rejected AI service destination configuration');
      return NextResponse.json({ detail: 'AI service is not configured safely' }, { status: 502 });
    }
    throw error;
  }

  // Only the payload type crosses the service boundary. Never copy request
  // cookies, bearer tokens, proxy metadata or client-provided identities.
  const headers = new Headers();
  const contentType = request.headers.get('content-type');
  if (contentType) headers.set('content-type', contentType);
  const range = request.headers.get('range');
  if (path[2] === 'result' && range && /^bytes=\d{0,16}-\d{0,16}$/.test(range)) headers.set('range', range);
  const secret = process.env.AI_SERVICE_SECRET;
  if (!secret && process.env.NODE_ENV === 'production') {
    return NextResponse.json({ detail: 'AI service is unavailable' }, { status: 503 });
  }
  if (secret) headers.set('X-AI-Service-Secret', secret);
  headers.set('X-User-Id', userId);

  const method = request.method.toUpperCase();
  let body: BodyInit | undefined;
  let bodyExceeded = () => false;
  if (method !== 'GET' && method !== 'HEAD') {
    if (request.body) {
      const limited = limitRequestBody(request.body, maxBytes);
      body = limited.stream as unknown as BodyInit;
      bodyExceeded = limited.exceeded;
    } else {
      body = await request.arrayBuffer();
    }
  }

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(aiTimeoutMs(method, path)),
      // Never follow upstream redirects to internal or metadata destinations.
      redirect: 'manual',
      // Required by Node's fetch when streaming a request body.
      ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
    } as RequestInit);
  } catch {
    if (bodyExceeded()) {
      return NextResponse.json({ detail: 'Payload too large' }, { status: 413 });
    }
    return NextResponse.json(
      { detail: 'AI service is unavailable. Please try again shortly.' },
      { status: 502 }
    );
  }

  if (upstream.status >= 300 && upstream.status < 400) {
    return NextResponse.json({ detail: 'AI service returned an unsafe redirect' }, { status: 502 });
  }

  const responseHeaders = new Headers({ 'Cache-Control': 'private, no-store' });
  for (const key of ['content-type', 'content-disposition', 'retry-after', 'accept-ranges', 'content-range']) {
    const value = upstream.headers.get(key);
    if (value) responseHeaders.set(key, value);
  }

  return new NextResponse(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

type Params = { params: Promise<{ path: string[] }> };

export async function GET(request: NextRequest, { params }: Params) {
  const { path } = await params;
  return forward(request, path);
}

export async function POST(request: NextRequest, { params }: Params) {
  const { path } = await params;
  return forward(request, path);
}
