import type {
  AIResponse,
  AIHealthResponse,
  AIModelInfo,
  JobStatusResponse,
  ImageDetectionRequest,
  VideoDetectionRequest,
  LiveFrameRequest,
  SeverityRequest,
  Severity,
  Detection,
  ModelInfo,
  ProcessingInfo,
} from '@/types';

// Default to the same-origin proxy so the AI service secret stays server-side.
// Direct access to the AI service is not supported from the browser: the
// service secret must never be shipped in a client bundle.
const AI_API_URL = process.env.NEXT_PUBLIC_AI_API_URL || '/api/ai';

export function normalizeAiApiBase(value: string | undefined): string {
  const fallback = '/api/ai';
  if (!value || value.length > 200 || /[\\\u0000-\u001f\u007f]/.test(value)) return fallback;
  if (!value.startsWith('/') || value.startsWith('//')) return fallback;
  try {
    const url = new URL(value, 'https://paveguard.invalid');
    if (url.origin !== 'https://paveguard.invalid') return fallback;
  } catch {
    return fallback;
  }
  return value.replace(/\/+$/, '') || fallback;
}

class AIApiClient {
  private baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = normalizeAiApiBase(baseUrl);
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<T> {
    const headers: HeadersInit = {
      'Content-Type': 'application/json',
      ...options.headers,
    };

    const response = await fetch(`${this.baseUrl}${endpoint}`, {
      ...options,
      headers,
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ detail: 'Unknown error' }));
      throw new Error(error.detail || error.error || `HTTP ${response.status}: ${response.statusText}`);
    }

    return response.json();
  }

  private async requestFormData<T>(
    endpoint: string,
    formData: FormData
  ): Promise<T> {
    const response = await fetch(`${this.baseUrl}${endpoint}`, {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ detail: 'Unknown error' }));
      throw new Error(error.detail || error.error || `HTTP ${response.status}: ${response.statusText}`);
    }

    return response.json();
  }

  // Health & Model Info
  async health(): Promise<AIHealthResponse> {
    return this.request<AIHealthResponse>('/health');
  }

  async ready(): Promise<{ ready: boolean; model_loaded: boolean }> {
    return this.request('/ready');
  }

  async modelInfo(): Promise<AIModelInfo> {
    return this.request<AIModelInfo>('/model');
  }

  // Image Detection
  async predictImage(request: ImageDetectionRequest): Promise<AIResponse> {
    const formData = new FormData();
    formData.append('file', request.file);
    // Use nullish checks so a threshold of 0 is actually sent to the service
    if (request.confidence_threshold != null) {
      formData.append('confidence_threshold', String(request.confidence_threshold));
    }
    if (request.iou_threshold != null) {
      formData.append('iou_threshold', String(request.iou_threshold));
    }
    if (request.return_annotated) {
      formData.append('return_annotated', 'true');
    }

    return this.requestFormData<AIResponse>('/predict/image', formData);
  }

  // Live Frame Detection
  async predictFrame(request: LiveFrameRequest): Promise<AIResponse> {
    return this.request<AIResponse>('/predict/frame', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  // Frame with Tracking
  async trackFrame(request: LiveFrameRequest): Promise<AIResponse> {
    return this.request<AIResponse>('/track/frame', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  // Video Detection (Async)
  async predictVideo(request: VideoDetectionRequest): Promise<{ job_id: string }> {
    const formData = new FormData();
    formData.append('file', request.file);
    if (request.confidence_threshold != null) {
      formData.append('confidence_threshold', String(request.confidence_threshold));
    }
    if (request.iou_threshold != null) {
      formData.append('iou_threshold', String(request.iou_threshold));
    }
    if (request.inference_fps != null) {
      formData.append('inference_fps', String(request.inference_fps));
    }
    formData.append('return_annotated', String(request.return_annotated ?? true));

    return this.requestFormData<{ job_id: string }>('/predict/video', formData);
  }

  // Job Status
  async getJobStatus(jobId: string): Promise<JobStatusResponse> {
    return this.request<JobStatusResponse>(`/jobs/${jobId}`);
  }

  // Severity Estimation
  async estimateSeverity(request: SeverityRequest): Promise<Severity> {
    return this.request<Severity>('/severity', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  // Cancel Job
  async cancelJob(jobId: string): Promise<{ cancelled: boolean }> {
    return this.request<{ cancelled: boolean }>(`/jobs/${jobId}/cancel`, {
      method: 'POST',
    });
  }
}

// Singleton instance
export const aiApi = new AIApiClient(AI_API_URL);

// Standalone wrappers used by detection pages
export async function predictImage(request: ImageDetectionRequest): Promise<AIResponse> {
  return aiApi.predictImage(request);
}

export async function predictFrame(request: LiveFrameRequest): Promise<AIResponse> {
  return aiApi.predictFrame(request);
}

export async function trackFrame(request: LiveFrameRequest): Promise<AIResponse> {
  return aiApi.trackFrame(request);
}

export async function predictVideo(request: VideoDetectionRequest): Promise<{ job_id: string }> {
  return aiApi.predictVideo(request);
}

export async function getJobStatus(jobId: string): Promise<JobStatusResponse> {
  return aiApi.getJobStatus(jobId);
}

// The AI service reports result_url as "/api/jobs/<id>/result" (a path on its
// own origin). Through the same-origin proxy the equivalent is /api/ai/jobs/...
export function getJobResultUrl(jobId: string): string {
  return `${AI_API_URL}/jobs/${jobId}/result`;
}

// Helper functions
export async function checkAIServiceHealth(): Promise<boolean> {
  try {
    const health = await aiApi.health();
    return health.status === 'healthy' && health.model_loaded;
  } catch {
    return false;
  }
}

// Returns service availability plus the model name so the UI can flag
// DEMO-mode results (model name "DEMO-MockDetector").
export async function checkAIServiceHealthStatus(): Promise<{ online: boolean; modelName: string }> {
  try {
    const health = await aiApi.health();
    return {
      online: health.status === 'healthy' && health.model_loaded,
      modelName: health.model_info?.name || '',
    };
  } catch {
    return { online: false, modelName: '' };
  }
}

export async function waitForJobCompletion(
  jobId: string,
  onProgress?: (progress: number, status: string, frames: number) => void,
  maxIdleMs = 300000,
  pollIntervalMs = 2000
): Promise<JobStatusResponse> {
  // Longer clips can take more than ten minutes on the CPU worker. Only
  // time out a stalled scan, even if the rounded percentage hasn't changed.
  let lastActivity = Date.now();
  let lastFrames = -1;
  let failures = 0;
  while (true) {
    let status: JobStatusResponse;
    try {
      status = await aiApi.getJobStatus(jobId);
      failures = 0;
    } catch (err) {
      // Allow two brief interruptions while polling. Never repeat a submission.
      if (++failures > 2 || Date.now() - lastActivity >= maxIdleMs) throw err;
      await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
      continue;
    }
    if (status.processed_frames > lastFrames) {
      lastFrames = status.processed_frames;
      lastActivity = Date.now();
    }
    onProgress?.(status.progress, status.status, status.processed_frames);
    if (status.status === 'completed' || status.status === 'cancelled') return status;
    if (status.status === 'failed') throw new Error(status.error_message || 'Video processing failed');
    if (Date.now() - lastActivity >= maxIdleMs) throw new Error('Video processing stopped making progress.');
    await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
  }
}

// Image processing helpers
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const byteCharacters = atob(base64.split(',')[1] || base64);
  const byteNumbers = new Array(byteCharacters.length);
  for (let i = 0; i < byteCharacters.length; i++) {
    byteNumbers[i] = byteCharacters.charCodeAt(i);
  }
  const byteArray = new Uint8Array(byteNumbers);
  return new Blob([byteArray], { type: mimeType });
}

export function createImageBitmapFromFile(file: File): Promise<ImageBitmap> {
  return createImageBitmap(file);
}

export function resizeImage(
  source: HTMLImageElement | HTMLCanvasElement | ImageBitmap,
  maxWidth: number,
  maxHeight: number
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  
  let { width, height } = source;
  
  if (width > maxWidth || height > maxHeight) {
    const ratio = Math.min(maxWidth / width, maxHeight / height);
    width *= ratio;
    height *= ratio;
  }
  
  canvas.width = width;
  canvas.height = height;
  ctx.drawImage(source, 0, 0, width, height);
  
  return canvas;
}

export function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/jpeg', quality = 0.8): Promise<Blob> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob!), type, quality);
  });
}

export function canvasToBase64(canvas: HTMLCanvasElement, type = 'image/jpeg', quality = 0.8): string {
  return canvas.toDataURL(type, quality);
}

// Validation
const IMAGE_EXTENSIONS: Record<string, string[]> = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
};
const VIDEO_EXTENSIONS: Record<string, string[]> = {
  'video/mp4': ['.mp4'],
  'video/webm': ['.webm'],
  'video/quicktime': ['.mov'],
};

function validateFilename(file: File, allowedExtensions: string[]): string | null {
  const name = (file.name || '').trim();
  if (!name || name.length > 200 || name.startsWith('.')) {
    return 'A valid file name is required.';
  }
  if (name.includes('/') || name.includes('\\') || /[\u0000-\u001f\u007f]/.test(name)) {
    return 'Invalid file name.';
  }
  const lower = name.toLowerCase();
  if (!allowedExtensions.some((extension) => lower.endsWith(extension))) {
    return `Unsupported file extension. Allowed: ${allowedExtensions.join(', ')}.`;
  }
  return null;
}

export function validateImageFile(file: File | undefined): { valid: boolean; error?: string } {
  if (!file) return { valid: false, error: 'Choose a JPEG, PNG or WebP image up to 10 MB.' };
  const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
  const maxSize = 10 * 1024 * 1024; // 10MB
  
  if (!allowedTypes.includes(file.type)) {
    return { valid: false, error: 'Unsupported file type. Please upload JPEG, PNG, or WebP.' };
  }

  const filenameError = validateFilename(file, IMAGE_EXTENSIONS[file.type] || []);
  if (filenameError) return { valid: false, error: filenameError };

  if (file.size === 0) {
    return { valid: false, error: 'The file is empty.' };
  }
  if (file.size > maxSize) {
    return { valid: false, error: 'File too large. Maximum size is 10MB.' };
  }
  
  return { valid: true };
}

export function validateVideoFile(file: File | undefined): { valid: boolean; error?: string } {
  if (!file) return { valid: false, error: 'Choose an MP4, WebM or MOV video up to 100 MB.' };
  const allowedTypes = ['video/mp4', 'video/webm', 'video/quicktime'];
  const maxSize = 100 * 1024 * 1024; // 100MB
  
  if (!allowedTypes.includes(file.type)) {
    return { valid: false, error: 'Unsupported file type. Please upload MP4, WebM, or MOV.' };
  }

  const filenameError = validateFilename(file, VIDEO_EXTENSIONS[file.type] || []);
  if (filenameError) return { valid: false, error: filenameError };

  if (file.size === 0) {
    return { valid: false, error: 'The file is empty.' };
  }
  if (file.size > maxSize) {
    return { valid: false, error: 'File too large. Maximum size is 100MB.' };
  }
  
  return { valid: true };
}