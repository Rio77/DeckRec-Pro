import { callable } from "@decky/api";

export type ResMode = "native" | "1080p_fit" | "1080p_crop" | "1080p_stretch" | "1200p";
export type ProfileMode = "balanced_mp4" | "high_quality_mp4" | "master_ultra";
export type RotationMode = "auto" | "0" | "90" | "180" | "270";
export type ManualRotationMode = "0" | "90" | "180" | "270";
export type CompPreset =
  | "hevc_visual_lossless"
  | "hevc_compact"
  | "h264_compat"
  | "share_discord_10mb"
  | "share_discord_25mb"
  | "share_telegram_50mb";
export type BackButton = "L4" | "L5" | "R4" | "R5";
export type BackButtonSetting = BackButton | "NONE" | "";
export type FpsOption = 30 | 40 | 45 | 60 | 90;

export interface PluginSettings {
  res_mode: ResMode;
  fps: FpsOption;
  profile: ProfileMode;
  include_overlays: boolean;
  include_cursor: boolean;
  audio_system: boolean;
  audio_mic: boolean;
  mic_gain: number;
  separate_audio_tracks: boolean;
  auto_rotation: boolean;
  manual_rotation: ManualRotationMode;
  rotation: RotationMode;
  output_dir: string;
  include_game_name: boolean;
  start_delay_sec: number;
  max_duration_min: number;
  replay_sec: number;
  compression_preset: CompPreset;
  compression_threads: number;
  replace_original_on_compress: boolean;
  default_back_button: BackButton | "";
  game_back_buttons: Record<string, BackButton | "NONE">;
  animated_preview?: boolean;
  sidebar_shortcut?: boolean;
}

export interface EngineCapabilities {
  version?: string;
  fps_options: number[];
  mic_gain: boolean;
  separate_audio_tracks: boolean;
  replay_buffer: boolean;
  rust_core?: boolean;
}

export interface CompletedRecording {
  path: string;
  filename: string;
  size_bytes: number;
  size_mb: number;
  frames: number;
  fps: number;
  elapsed_sec: number;
  width: number;
  height: number;
  codec: string;
}

export interface RecorderStatus {
  recording: boolean;
  finalizing: boolean;
  replay_active?: boolean;
  replay_sec?: number;
  elapsed_sec: number;
  frames: number;
  fps: number;
  bytes: number;
  size_mb: number;
  width: number;
  height: number;
  codec: string;
  active_planes: number;
  dropped_frames: number;
  display: string;
  detected_rotation: number;
  output_path: string;
  last_completed: CompletedRecording | null;
  last_error: string;
  auto_stop_reason?: string;
  live_bookmarks_count?: number;
}

export interface HotkeyStatus {
  active: boolean;
  combo: string;
  devices: number;
  active_back_button: BackButton | "";
  backend?: "rust" | "python";
}

export interface DisplayProbe {
  display?: string;
  crtc_w?: number;
  crtc_h?: number;
  width?: number;
  height?: number;
  vrefresh?: number;
  panel_orientation?: number;
  detected_rotation?: number;
  is_external?: number;
}

export interface VideoUrls {
  direct_url: string;
  compat_url: string;
}

export interface BatchDeleteResult {
  deleted: string[];
  failed: { path: string; error: string }[];
}

export interface CompressionStatus {
  active: boolean;
  source_path: string;
  output_path: string;
  current_filename?: string;
  preset: string;
  threads?: number;
  percent: number;
  eta_sec: number;
  speed: string;
  original_mb: number;
  output_mb: number;
  saved_mb: number;
  total_saved_mb?: number;
  queue_index?: number;
  queue_total?: number;
  queued_paths?: string[];
  error: string;
  completed_result: {
    source_path: string;
    output_path: string;
    filename: string;
    original_mb: number;
    output_mb: number;
    saved_mb: number;
    total_saved_mb?: number;
    batch_count?: number;
    replaced: boolean;
  } | null;
}

export interface BackendState {
  settings: PluginSettings;
  recorder: RecorderStatus;
  compression: CompressionStatus;
  hotkey: HotkeyStatus;
  active_app_id: number;
  active_app_name?: string;
  display_info: DisplayProbe;
  capabilities?: EngineCapabilities;
}

export interface StorageTarget {
  path: string;
  label: string;
  kind: string;
  free_gb: number;
  free_bytes: number;
}

export interface RecordingItem {
  path: string;
  filename: string;
  directory: string;
  size_bytes: number;
  size_mb: number;
  mtime: number;
  already_compressed: boolean;
  duration_sec: number;
  width: number;
  height: number;
  fps: number;
  video_codec: string;
  audio_codec: string;
  bitrate_kbps: number;
  marker_count?: number;
  has_custom_thumb?: boolean;
  thumb_version?: number;
}

export interface VideoMarker {
  t: number;
  label: string;
}

export interface FilmstripInfo {
  frames: string[];
  frame_base_url: string;
}

export interface RecoverableItem {
  path: string;
  filename: string;
  directory: string;
  size_bytes: number;
  size_mb: number;
  mtime: number;
}

export interface TrimResult {
  recording: RecordingItem;
  replaced: boolean;
  start_sec: number;
  end_sec: number;
}

export interface SnapshotResult {
  path: string;
  filename: string;
  size_bytes: number;
  timestamp_sec: number;
}

export interface GifExportResult {
  path: string;
  filename: string;
  size_bytes: number;
  size_mb: number;
  duration_sec: number;
}

export interface MergeResult {
  recording: RecordingItem;
  merged_count: number;
}

export interface ThumbnailUpdateResult {
  ok: boolean;
  path: string;
  has_custom_thumb: boolean;
  thumb_version: number;
}

export interface SnapshotItem {
  path: string;
  filename: string;
  directory: string;
  size_bytes: number;
  size_mb: number;
  mtime: number;
  width: number;
  height: number;
  source_stem: string;
  image_url: string;
}

export interface ExportDisk {
  identity?: string;
  unmounted?: boolean;
  writable: boolean;
  label: string;
  path: string;
  free: number;
  fs: string;
}

export interface ExportStatus {
  completed?: number;
  mode: string;
  interface_kind?: "wifi" | "ethernet";
  qr?: string;
  pin?: string;
  url?: string;
  clients?: number;
  transfers?: number;
  total: number;
  done: number;
  speed: number;
  name?: string;
  index?: number;
  count?: number;
  verifying?: boolean;
  error?: string;
}

export const getState = callable<[], BackendState>("get_state");
export const getSettings = callable<[], PluginSettings>("get_settings");
export const saveSettings = callable<[patch: Partial<PluginSettings>], PluginSettings>("save_settings");
export const startRecording = callable<[override?: Partial<PluginSettings>], RecorderStatus>("start_recording");
export const stopRecording = callable<[], { stopped: boolean; recording: CompletedRecording | null; error: string }>("stop_recording");
export const saveReplay = callable<[], RecordingItem>("save_replay");
export const getStorageTargets = callable<[], StorageTarget[]>("get_storage_targets");
export const listRecordings = callable<[], RecordingItem[]>("list_recordings");
export const listRecoverable = callable<[], RecoverableItem[]>("list_recoverable");
export const recoverRecording = callable<[path: string], RecordingItem>("recover_recording");
export const discardRecoverable = callable<[path: string], { ok: boolean }>("discard_recoverable");
export const getThumbnail = callable<[path: string], string>("get_thumbnail");
export const getVideoUrls = callable<[path: string], VideoUrls>("get_video_urls");
export const renameRecording = callable<[path: string, new_name: string], RecordingItem>("rename_recording");
export const trimRecording = callable<[path: string, start_sec: number, end_sec: number, replace_original?: boolean], TrimResult>("trim_recording");
export const extractSnapshot = callable<[path: string, timestamp_sec: number], SnapshotResult>("extract_snapshot");
export const exportGif = callable<[path: string, start_sec: number, end_sec: number], GifExportResult>("export_gif");
export const mergeRecordings = callable<[paths: string[]], MergeResult>("merge_recordings");
export const setVideoThumbnailFromImage = callable<[video_path: string, image_path: string], ThumbnailUpdateResult>("set_video_thumbnail_from_image");
export const setVideoThumbnailFromFrame = callable<[video_path: string, timestamp_sec: number], ThumbnailUpdateResult>("set_video_thumbnail_from_frame");
export const clearVideoThumbnail = callable<[video_path: string], ThumbnailUpdateResult>("clear_video_thumbnail");
export const deleteRecordings = callable<[paths: string[]], BatchDeleteResult>("delete_recordings");
export const probeDisplay = callable<[], DisplayProbe>("probe_display");
export const setActiveGame = callable<[app_id: number, app_name?: string], { active_app_id: number; active_app_name?: string; active_back_button: BackButton | "" }>("set_active_game");
export const setGameBackButton = callable<[app_id: number, button: BackButtonSetting | null], { settings: PluginSettings; active_back_button: BackButton | "" }>("set_game_back_button");
export const listSnapshots = callable<[video_stem?: string], SnapshotItem[]>("list_snapshots");
export const renameSnapshot = callable<[path: string, new_name: string], SnapshotItem>("rename_snapshot");
export const deleteSnapshot = callable<[path: string], { ok: boolean }>("delete_snapshot");
export const deleteSnapshots = callable<[paths: string[]], BatchDeleteResult>("delete_snapshots");
export const addLiveBookmark = callable<[label?: string], { t: number; label: string; count: number }>("add_live_bookmark");
export const getMarkers = callable<[path: string], VideoMarker[]>("get_markers");
export const addMarker = callable<[path: string, t: number, label?: string], VideoMarker[]>("add_marker");
export const removeMarker = callable<[path: string, t: number], VideoMarker[]>("remove_marker");
export const getFilmstrip = callable<[path: string], FilmstripInfo>("get_filmstrip");
export const startCompression = callable<[source_path: string, preset?: string, replace_original?: boolean], CompressionStatus>("start_compression");
export const enqueueCompression = callable<[source_paths: string[], preset?: string, replace_original?: boolean], CompressionStatus>("enqueue_compression");
export const cancelCompression = callable<[], CompressionStatus>("cancel_compression");
export const deleteRecording = callable<[path: string], { ok: boolean }>("delete_recording");

export const getExportStatus = callable<[], ExportStatus>("get_export_status");
export const getExportTargets = callable<[], ExportDisk[]>("get_export_targets");
export const changeExportMount = callable<[identity: string, mount: boolean], ExportDisk[]>("change_export_mount");
export const startExportCopy = callable<[paths: string[], target: string], ExportStatus>("start_export");
export const startWifiTransfer = callable<[paths: string[]], ExportStatus>("start_wifi_transfer");
export const cancelExport = callable<[], ExportStatus>("cancel_export");
export const stopWifiTransfer = callable<[], ExportStatus>("stop_wifi_transfer");
