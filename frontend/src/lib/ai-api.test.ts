import { aiApi, waitForJobCompletion, validateImageFile, validateVideoFile, base64ToBlob } from './ai-api';

function makeFile(type: string, size: number, name = 'test-file'): File {
  return new File([new ArrayBuffer(size)], name, { type });
}

describe('AI API helpers', () => {
  it('handles an empty accepted list after a file is rejected by the drop zone', () => {
    expect(validateImageFile(undefined)).toMatchObject({ valid: false, error: expect.stringContaining('10 MB') });
    expect(validateVideoFile(undefined)).toMatchObject({ valid: false, error: expect.stringContaining('100 MB') });
  });

  describe('validateImageFile', () => {
    it('accepts supported image types', () => {
      expect(validateImageFile(makeFile('image/jpeg', 1000, 'a.jpg')).valid).toBe(true);
      expect(validateImageFile(makeFile('image/png', 1000, 'a.png')).valid).toBe(true);
      expect(validateImageFile(makeFile('image/webp', 1000, 'a.webp')).valid).toBe(true);
    });

    it('rejects unsupported types', () => {
      const result = validateImageFile(makeFile('application/pdf', 1000, 'a.pdf'));
      expect(result.valid).toBe(false);
      expect(result.error).toMatch(/unsupported file type/i);
    });

    it('rejects oversized files', () => {
      const result = validateImageFile(makeFile('image/jpeg', 11 * 1024 * 1024, 'a.jpg'));
      expect(result.valid).toBe(false);
      expect(result.error).toMatch(/too large/i);
    });

    it('rejects empty, hidden, traversal and mismatched-extension names', () => {
      expect(validateImageFile(makeFile('image/jpeg', 0, 'a.jpg')).valid).toBe(false);
      expect(validateImageFile(makeFile('image/jpeg', 10, '.hidden.jpg')).valid).toBe(false);
      expect(validateImageFile(makeFile('image/jpeg', 10, '../a.jpg')).valid).toBe(false);
      expect(validateImageFile(makeFile('image/jpeg', 10, 'a.exe')).valid).toBe(false);
      expect(validateImageFile(makeFile('image/jpeg', 10, 'a.png')).valid).toBe(false);
    });
  });

  describe('validateVideoFile', () => {
    it('accepts supported video types', () => {
      expect(validateVideoFile(makeFile('video/mp4', 1000, 'a.mp4')).valid).toBe(true);
      expect(validateVideoFile(makeFile('video/webm', 1000, 'a.webm')).valid).toBe(true);
      expect(validateVideoFile(makeFile('video/quicktime', 1000, 'a.mov')).valid).toBe(true);
    });

    it('rejects unsupported types', () => {
      const result = validateVideoFile(makeFile('image/jpeg', 1000, 'a.jpg'));
      expect(result.valid).toBe(false);
    });

    it('rejects oversized files', () => {
      const result = validateVideoFile(makeFile('video/mp4', 101 * 1024 * 1024, 'a.mp4'));
      expect(result.valid).toBe(false);
      expect(result.error).toMatch(/too large/i);
    });

    it('rejects traversal and executable-style names', () => {
      expect(validateVideoFile(makeFile('video/mp4', 10, '../a.mp4')).valid).toBe(false);
      expect(validateVideoFile(makeFile('video/mp4', 10, 'a.mp4.exe')).valid).toBe(false);
    });
  });

  describe('video polling', () => {
    afterEach(() => { jest.restoreAllMocks(); });

    const sample = { job_id: 'demo', progress: 0, processed_frames: 1, total_frames: 5000, detections: [] };

    it('keeps polling while frames advance even below one percent', async () => {
      let now = 0;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
      let frames = 0;
      jest.spyOn(aiApi, 'getJobStatus').mockImplementation(async () => {
        now += 80;
        frames++;
        return { ...sample, processed_frames: frames, status: frames === 4 ? 'completed' : 'processing' };
      });
      await expect(waitForJobCompletion('demo', undefined, 100, 1)).resolves.toMatchObject({ processed_frames: 4 });
    });

    it('recovers from a polling interruption and reports cancellation', async () => {
      jest.spyOn(aiApi, 'getJobStatus').mockRejectedValueOnce(new Error('Offline'))
        .mockResolvedValueOnce({ ...sample, status: 'cancelled' });
      await expect(waitForJobCompletion('demo', undefined, 1000, 1)).resolves.toMatchObject({ status: 'cancelled' });
    });

    it('stops when no more frames are processed', async () => {
      jest.spyOn(aiApi, 'getJobStatus').mockResolvedValue({ ...sample, status: 'processing' });
      await expect(waitForJobCompletion('demo', undefined, 5, 2)).rejects.toThrow('stopped making progress');
    });
  });

  describe('base64ToBlob', () => {
    it('round-trips a data URL', () => {
      const blob = base64ToBlob('data:image/png;base64,aGVsbG8=', 'image/png');
      expect(blob.type).toBe('image/png');
      expect(blob.size).toBe(5); // 'hello'
    });
  });
});
