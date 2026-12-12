// Generic server-error responses (Security check 30).
//
// PostgREST/Supabase error messages can contain table names, constraint names
// or hint text. They are logged server-side and replaced with a stable,
// non-revealing message for the client.
import { NextResponse } from 'next/server';

export function serverErrorResponse(operation: string, error: unknown): NextResponse {
  const detail = error instanceof Error ? error.message : String(error ?? 'unknown');
  console.error(`[api] ${operation} failed: ${detail}`);
  return NextResponse.json({ error: 'Request failed. Please try again later.' }, { status: 500 });
}
