export interface TrackInfo {
  id: number;
  type: string;
  title: string;
  lang: string;
  selected: boolean;
  codec: string;
  external?: boolean;
  external_filename?: string;
  ff_index?: number;
}

export interface TrackDownloadState {
  /** Key of the track being extracted (`audio-<id>` or `sub-<id>`). */
  trackKey: string;
  /** Extraction progress from 0 to 100. */
  progress: number;
  /** Current operation status. */
  status: "running" | "completed";
}
