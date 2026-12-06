/**
 * Type definitions for media file metadata (Lofty)
 * and synchronization with Windows System Media Transport Controls (SMTC).
 */

export interface MediaMetadataInfo {
  title?: string;
  artist?: string;
  album?: string;
  album_artist?: string;
  genre?: string;
  year?: number;
  track_number?: number;
  track_total?: number;
  disc_number?: number;
  duration_sec?: number;
  has_cover: boolean;
  cover_mime?: string;
  cover_data_url?: string;
}

export interface SmtcTrackPayload {
  title: string;
  artist?: string;
  album?: string;
  duration_sec?: number;
  cover_url?: string;
  cover_data_url?: string;
}

export interface SmtcPlaybackPayload {
  is_playing: boolean;
  position_sec?: number;
}
