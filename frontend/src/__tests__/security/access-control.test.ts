/** @jest-environment node */
/**
 * Security regression tests — Check 1: Broken Access Control.
 * Verifies deny-by-default behavior for management APIs, the AI proxy and
 * protected page middleware. No real Supabase or AI-service calls are made.
 */
import { NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import {
  createServerSupabaseClient,
  createServiceSupabaseClient,
} from '@/lib/supabase-server';
import { proxy as middleware } from '@/proxy';
import { GET as adminStats } from '@/app/api/admin/stats/route';
import { GET as adminUsers } from '@/app/api/admin/users/route';
import { GET as adminJobs } from '@/app/api/admin/jobs/route';
import { GET as adminModels } from '@/app/api/admin/models/route';
import { GET as adminSettings } from '@/app/api/admin/settings/route';
import { GET as managerStats } from '@/app/api/manager/stats/route';
import { GET as managerDetections } from '@/app/api/manager/detections/route';
import { GET as managerSessions } from '@/app/api/manager/sessions/route';
import { GET as aiProxy } from '@/app/api/ai/[...path]/route';

jest.mock('@/lib/supabase-server', () => ({
  createServerSupabaseClient: jest.fn(),
  createServiceSupabaseClient: jest.fn(),
}));
jest.mock('@supabase/ssr', () => ({ createServerClient: jest.fn() }));

const mockServiceClient = createServiceSupabaseClient as jest.Mock;
const mockCookieClient = createServerSupabaseClient as jest.Mock;
const mockMiddlewareClient = createServerClient as jest.Mock;

type Handler = (request: NextRequest, context?: any) => Promise<Response>;

function request(path: string, authorization?: string, extraHeaders: Record<string, string> = {}): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost:3000'), {
    headers: {
      ...(authorization ? { authorization } : {}),
      ...extraHeaders,
    },
  });
}

function mockServiceAuth({ user = null, error = null, role = 'USER' }: any = {}) {
  const single = jest.fn().mockResolvedValue({ data: role ? { role } : null });
  const eq = jest.fn().mockReturnValue({ single });
  const select = jest.fn().mockReturnValue({ eq });
  const getUser = jest.fn().mockResolvedValue({ data: { user }, error });
  const client = { auth: { getUser }, rpc: jest.fn().mockResolvedValue({ data: role, error: null }), from: jest.fn().mockReturnValue({ select }) };
  mockServiceClient.mockReturnValue(client);
  return client;
}

function mockCookieAuth(user: any = null) {
  const getUser = jest.fn().mockResolvedValue({ data: { user }, error: null });
  mockCookieClient.mockReturnValue({ auth: { getUser } });
  return getUser;
}

const managementRoutes: Array<[string, Handler, string]> = [
  ['admin/stats', adminStats as Handler, '/api/admin/stats'],
  ['admin/users', adminUsers as Handler, '/api/admin/users'],
  ['admin/jobs', adminJobs as Handler, '/api/admin/jobs'],
  ['admin/models', adminModels as Handler, '/api/admin/models'],
  ['admin/settings', adminSettings as Handler, '/api/admin/settings'],
  ['manager/stats', managerStats as Handler, '/api/manager/stats'],
  ['manager/detections', managerDetections as Handler, '/api/manager/detections'],
  ['manager/sessions', managerSessions as Handler, '/api/manager/sessions'],
];

const sessionId = '8123e456-7e89-42d3-a456-426614174000';
const verifiedBearer = 'Bearer test.' + Buffer.from(JSON.stringify({ session_id: sessionId })).toString('base64url') + '.test';

describe('management API access control', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test.each(managementRoutes)('%s returns 401 without a token', async (_name, handler, path) => {
    const response = await handler(request(path));
    expect(response.status).toBe(401);
    expect(mockServiceClient).not.toHaveBeenCalled();
  });

  test.each(managementRoutes)('%s returns 401 for an invalid token', async (_name, handler, path) => {
    mockServiceAuth({ user: null, error: { message: 'invalid JWT' } });
    const response = await handler(request(path, 'Bearer invalid-token'));
    expect(response.status).toBe(401);
  });

  it('denies a signed-out session even if Auth still recognizes the token', async () => {
    const client = mockServiceAuth({ user: { id: 'user-1' }, role: null });
    expect((await adminUsers(request('/api/admin/users', verifiedBearer))).status).toBe(403);
    expect(client.rpc).toHaveBeenCalledWith('management_role', { actor_id: 'user-1', actor_session: sessionId });
    expect(client.from).not.toHaveBeenCalled();
  });

  test.each(managementRoutes)('%s returns 403 for an authenticated USER', async (_name, handler, path) => {
    mockServiceAuth({ user: { id: 'user-1' }, role: 'USER' });
    const response = await handler(request(path, verifiedBearer));
    expect(response.status).toBe(403);
  });
});

describe('AI proxy access control', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.AI_SERVICE_SECRET = 'test-ai-secret';
  });

  it('returns 401 without a session cookie or Bearer token', async () => {
    mockCookieAuth(null);
    const response = await aiProxy(request('/api/ai/health'), {
      params: Promise.resolve({ path: ['health'] }),
    });
    expect(response.status).toBe(401);
    expect(mockServiceClient).not.toHaveBeenCalled();
  });

  it('returns 401 when both cookie and Bearer authentication are invalid', async () => {
    mockCookieAuth(null);
    mockServiceAuth({ user: null, error: { message: 'invalid JWT' } });
    const response = await aiProxy(request('/api/ai/predict/frame', 'Bearer bad-token'), {
      params: Promise.resolve({ path: ['predict', 'frame'] }),
    });
    expect(response.status).toBe(401);
  });

  it('forwards a verified request with the service secret, not the user token', async () => {
    mockCookieAuth(null);
    mockServiceAuth({ user: { id: 'user-1' }, role: 'USER' });
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'healthy' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    (global as any).fetch = fetchMock;

    const response = await aiProxy(request('/api/ai/health', 'Bearer valid-token', {
      'x-ai-service-secret': 'attacker-supplied',
      'x-user-id': 'victim-user',
      'cookie': 'session=private',
      'x-forwarded-for': '203.0.113.1',
      'x-internal-test': 'private',
    }), {
      params: Promise.resolve({ path: ['health'] }),
    });

    expect(response.status).toBe(200);
    const [, options] = fetchMock.mock.calls[0];
    expect(options.headers.get('X-AI-Service-Secret')).toBe('test-ai-secret');
    expect(options.headers.get('X-User-Id')).toBe('user-1');
    expect(options.headers.get('authorization')).toBeNull();
    expect(options.headers.get('cookie')).toBeNull();
    expect(options.headers.get('x-forwarded-for')).toBeNull();
    expect(options.headers.get('x-internal-test')).toBeNull();
  });

  it('returns 404 for AI-service paths outside the allowlist', async () => {
    mockCookieAuth(null);
    mockServiceAuth({ user: { id: 'user-1' }, role: 'USER' });
    const fetchMock = jest.fn();
    (global as any).fetch = fetchMock;

    const response = await aiProxy(request('/api/ai/docs', 'Bearer valid-token'), {
      params: Promise.resolve({ path: ['docs'] }),
    });

    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('page middleware deny-by-default', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'test-anon-key';
  });

  function mockMiddlewareAuth(user: any, role?: string) {
    const single = jest.fn().mockResolvedValue({
      data: role ? { role } : null,
      error: role ? null : { message: 'Profile not found' },
    });
    const eq = jest.fn().mockReturnValue({ single });
    const select = jest.fn().mockReturnValue({ eq });
    mockMiddlewareClient.mockReturnValue({
      auth: { getUser: jest.fn().mockResolvedValue({ data: { user } }) },
      rpc: jest.fn().mockResolvedValue({ data: role, error: null }),
      from: jest.fn().mockReturnValue({ select }),
    });
  }

  it('redirects an unauthenticated protected-page request to login', async () => {
    mockMiddlewareClient.mockReturnValue({
      auth: { getUser: jest.fn().mockResolvedValue({ data: { user: null } }) },
    });
    const response = await middleware(request('/dashboard'));
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/auth/login');
    expect(response.headers.get('location')).toContain('next=%2Fdashboard');
  });

  it('redirects unauthenticated admin and manager pages too', async () => {
    mockMiddlewareClient.mockReturnValue({
      auth: { getUser: jest.fn().mockResolvedValue({ data: { user: null } }) },
    });
    for (const path of ['/admin', '/manager', '/settings', '/detect/image']) {
      const response = await middleware(request(path));
      expect(response.status).toBe(307);
    }
  });

  it('allows the public landing page without a session', async () => {
    mockMiddlewareClient.mockReturnValue({
      auth: { getUser: jest.fn().mockResolvedValue({ data: { user: null } }) },
    });
    const response = await middleware(request('/'));
    expect(response.status).toBe(200);
  });

  it('allows a verified session to protected pages', async () => {
    mockMiddlewareClient.mockReturnValue({
      auth: { getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'user-1' } } }) },
    });
    const response = await middleware(request('/dashboard'));
    expect(response.status).toBe(200);
  });

  it('redirects an authenticated USER away from the admin page', async () => {
    mockMiddlewareAuth({ id: 'user-1' }, 'USER');
    const response = await middleware(request('/admin'));
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/dashboard');
    expect(response.headers.get('location')).toContain('error=forbidden');
  });

  it('allows MANAGER on /manager but denies /admin', async () => {
    mockMiddlewareAuth({ id: 'manager-1' }, 'MANAGER');
    expect((await middleware(request('/manager'))).status).toBe(200);
    expect((await middleware(request('/admin'))).status).toBe(307);
  });

  it('allows ADMIN on both management consoles', async () => {
    mockMiddlewareAuth({ id: 'admin-1' }, 'ADMIN');
    expect((await middleware(request('/manager'))).status).toBe(200);
    expect((await middleware(request('/admin'))).status).toBe(200);
  });
});
