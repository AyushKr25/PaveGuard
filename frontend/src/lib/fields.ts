// Explicit field allowlists for database writes (Security check 29).
//
// Even though RLS and database triggers are the real enforcement layer, client
// helpers must never forward arbitrary request objects as updates. Only the
// fields the product actually edits are picked; sensitive columns (role, ids,
// timestamps, ownership) can never be assigned through these helpers.

type UnknownRecord = Record<string, unknown>;

export function pickFields<T extends UnknownRecord, K extends keyof T & string>(
  input: T,
  allowed: readonly K[],
): Pick<T, K> {
  const output = {} as Pick<T, K>;
  if (!input || typeof input !== 'object') return output;
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined) {
      output[key] = input[key];
    }
  }
  return output;
}

export const PROFILE_UPDATE_FIELDS = ['full_name', 'avatar_url'] as const;

export const PREFERENCE_UPDATE_FIELDS = [
  'theme',
  'inference_mode',
  'inference_fps',
  'confidence_threshold',
  'severity_threshold',
  'enable_gps',
  'enable_sound',
  'auto_save_detections',
  'map_cluster_enabled',
  'language',
  'units',
] as const;

export const DETECTION_UPDATE_FIELDS = [
  'severity_level',
  'severity_score',
  'severity_confidence',
  'confidence',
  'latitude',
  'longitude',
  'location_accuracy',
  'status',
  'metadata',
] as const;

export const SESSION_UPDATE_FIELDS = [
  'status',
  'total_frames',
  'processed_frames',
  'total_detections',
  'unique_potholes',
  'started_at',
  'ended_at',
  'metadata',
] as const;

export const ROAD_SCAN_UPDATE_FIELDS = [
  'status',
  'ended_at',
  'total_detections',
  'unique_potholes',
  'distance_meters',
  'route_geometry',
  'bbox_geometry',
  'stats_json',
] as const;

export const PROCESSING_JOB_UPDATE_FIELDS = [
  'status',
  'progress',
  'error_message',
  'result_json',
  'started_at',
  'completed_at',
] as const;

export const REPORT_UPDATE_FIELDS = [
  'title',
  'status',
  'date_from',
  'date_to',
  'filters_json',
  'storage_path',
  'file_size',
  'mime_type',
  'completed_at',
] as const;
