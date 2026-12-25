import { existsSync } from 'fs';
import { join } from 'path';

/** The recorder's current output: AV1 in MP4, already at the finished video's size. */
export const RAW_RECORDING = 'raw.mp4';
/** Takes recorded before 0.2.0: viewport-sized WebM, which has to be enlarged. */
export const LEGACY_RAW_RECORDING = 'raw.webm';

/** The file name of the raw recording in a take's folder. Throws when there is none. */
export function findRawRecording(folder: string): string {
  const file = [RAW_RECORDING, LEGACY_RAW_RECORDING].find((name) => existsSync(join(folder, name)));
  if (!file) {
    throw new Error(`No ${RAW_RECORDING} found in ${folder}. Record the take again.`);
  }
  return file;
}

/**
 * The ffmpeg filter that brings a recording to the finished size. Only an enlarged legacy
 * recording is sharpened: on a full-size one, sharpening puts halos around text.
 */
export function scaleFilter(rawFile: string, size: { width: number; height: number }): string {
  const scale = `scale=${size.width}:${size.height}:flags=lanczos`;
  return rawFile === LEGACY_RAW_RECORDING ? `${scale},unsharp=5:5:0.6` : scale;
}
