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
 * Chromium's MP4 uses full-range colour, which some players and apps show wrongly, so the
 * picture is converted to standard limited-range BT.709. Pass VIDEO_COLOUR_ARGS to ffmpeg too.
 */
export function scaleFilter(rawFile: string, size: { width: number; height: number }): string {
  const scale = `scale=${size.width}:${size.height}:flags=lanczos:out_range=tv:out_color_matrix=bt709`;
  return rawFile === LEGACY_RAW_RECORDING ? `${scale},unsharp=5:5:0.6` : scale;
}

/** ffmpeg output arguments that label the video with the colours scaleFilter converts to. */
export const VIDEO_COLOUR_ARGS = [
  '-color_range', 'tv',
  '-colorspace', 'bt709',
  '-color_primaries', 'bt709',
  '-color_trc', 'bt709',
];

/**
 * The start of an ffmpeg chain that cuts `start` to `end` seconds out of a recording. Chromium's
 * MP4 has a frame only when the page changed, and `trim` alone starts at the first frame inside
 * the window: a cut in a still moment would skip ahead to the next change. Steady frames come
 * first, and the last one is held so a window at the very end keeps its length.
 */
export function cutFilter(start: number, end?: number): string {
  const steady = 'fps=30:start_time=0';
  return end === undefined
    ? `${steady},trim=start=${start}`
    : `${steady},tpad=stop=-1:stop_mode=clone,trim=start=${start}:end=${end}`;
}
