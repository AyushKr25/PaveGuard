/** @jest-environment node */
/**
 * Security regression tests — Check 10: AI integration trust boundaries.
 * The proxy must expose only product endpoints and stripped caller-supplied
 * identity/secret headers.
 */
import { isAllowedAiRequest } from '@/lib/ai-proxy-policy';

const JOB = '123e4567-e89b-42d3-a456-426614174000';

describe('AI proxy allowlist', () => {
  it.each([
    ['GET', ['health']],
    ['GET', ['ready']],
    ['GET', ['model']],
    ['POST', ['predict', 'image']],
    ['POST', ['predict', 'frame']],
    ['POST', ['predict', 'video']],
    ['POST', ['track', 'frame']],
    ['POST', ['severity']],
    ['GET', ['jobs', JOB]],
    ['GET', ['jobs', JOB, 'result']],
    ['POST', ['jobs', JOB, 'cancel']],
  ])('allows %s /%s', (method, segments) => {
    expect(isAllowedAiRequest(method, segments as string[])).toBe(true);
  });

  it.each([
    ['GET', ['docs']],
    ['GET', ['openapi.json']],
    ['GET', ['admin']],
    ['POST', ['jobs', JOB]],
    ['DELETE', ['jobs', JOB]],
    ['POST', ['jobs', JOB, 'result']],
    ['GET', ['jobs', 'not-a-uuid']],
    ['GET', ['jobs', JOB, 'unknown']],
    ['GET', ['..', 'etc', 'passwd']],
    ['GET', ['.']],
    ['GET', ['']],
    ['GET', []],
  ])('rejects %s /%s', (method, segments) => {
    expect(isAllowedAiRequest(method, segments as string[])).not.toBe(true);
  });
});
