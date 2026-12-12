import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient, createServiceSupabaseClient } from '@/lib/supabase-server';
import {
  aiBodyLimitBytes,
  aiTimeoutMs,
  isAllowedAiRequest,
} from '@/lib/ai-proxy-policy';
import { OutboundUrlError, resolveAiServiceUrl } from '@/lib/outbound';

// The proxy injects the AI service secret, so it must never be callable
// anonymously. Accept either the browser's Supabase session cookie or a
// Bearer token verified with Supabase Auth.
async function getAuthenticatedUserId(request: NextRequest): Promise<string | null> {
  try {
    const supabase = createServerSupabaseClient();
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
// Note: request bodies are limited by the platform (Vercel ~4.5 MB). Large
// video uploads should target the AI service URL directly from a trusted
// environment or use pre-signed storage uploads.

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'host',
  'content-length',
]);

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

  const headers = new Headers();
  request.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  });

  const secret = process.env.AI_SERVICE_SECRET;
  // Never trust caller-supplied identity/secret headers.
  headers.delete('x-ai-service-secret');
  headers.delete('x-user-id');
  if (secret) {
    headers.set('X-AI-Service-Secret', secret);
  }
  // Never forward the user's Supabase token or session cookies to the AI
  // service. The verified user ID is safe only because the AI service also
  // requires our secret.
  headers.delete('authorization');
  headers.delete('cookie');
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
      { detail: 'AI service is unreachable. Start the ai-service or check NEXT_PUBLIC_AI_API_URL / AI_SERVICE_URL.' },
      { status: 502 }
    );
  }

  if (upstream.status >= 300 && upstream.status < 400) {
    return NextResponse.json({ detail: 'AI service returned an unsafe redirect' }, { status: 502 });
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key.toLowerCase()) && key.toLowerCase() !== 'content-encoding') {
      responseHeaders.set(key, value);
    }
  });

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
