import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ResolvedConfig } from '../src/config';
import { cutFilter, findRawRecording, scaleFilter } from '../src/rawRecording';
import { runRecord } from '../src/record';

const probe = (file: string, entries: string): string =>
  spawnSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v', '-show_entries', entries, '-of', 'csv=p=0', file],
    { encoding: 'utf8' }
  ).stdout.trim();

/** The average RGB of the recording's frame at `time`. */
const colourAt = (file: string, time: number): number[] => [
  ...spawnSync('ffmpeg', [
    '-v', 'error', '-i', file, '-frames:v', '1',
    '-vf', `${cutFilter(time, time + 1)},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ]).stdout,
];

describe('raw recordings', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kit-raw-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('prefers the MP4, accepts an older WebM, and says when there is none', () => {
    expect(() => findRawRecording(dir)).toThrow(/No raw.mp4 found/);
    writeFileSync(join(dir, 'raw.webm'), '');
    expect(findRawRecording(dir)).toBe('raw.webm');
    writeFileSync(join(dir, 'raw.mp4'), '');
    expect(findRawRecording(dir)).toBe('raw.mp4');
  });

  it('sharpens only an enlarged WebM', () => {
    const size = { width: 1080, height: 1920 };
    expect(scaleFilter('raw.webm', size)).toContain('unsharp');
    expect(scaleFilter('raw.mp4', size)).not.toContain('unsharp');
  });
});

describe('cutFilter', () => {
  it('cuts still moments where asked, not at the next change, and keeps the length', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kit-cut-'));
    try {
      // Frames only at 0 s (blue) and 3 s (red), as Chromium writes a still page
      const raw = join(dir, 'raw.mp4');
      const made = spawnSync('ffmpeg', [
        '-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=64x64:r=1:d=1',
        '-f', 'lavfi', '-i', 'color=red:s=64x64:r=1:d=1',
        '-filter_complex', "concat=n=2,setpts='N*3/TB'", '-fps_mode', 'vfr', raw,
      ], { encoding: 'utf8' });
      expect(made.stderr).toBe('');
      expect(probe(raw, 'packet=pts_time').match(/[\d.]+/g)?.map(Number)).toEqual([0, 3]);

      const cut = join(dir, 'cut.mp4');
      spawnSync('ffmpeg', ['-v', 'error', '-i', raw, '-vf', `${cutFilter(1, 6)},setpts=PTS-STARTPTS`, cut]);
      expect(Number(probe(cut, 'stream=duration'))).toBeCloseTo(5, 1);
      const [r1, , b1] = colourAt(cut, 1.5);
      const [r2, , b2] = colourAt(cut, 2.5);
      expect(b1).toBeGreaterThan(r1);
      expect(r2).toBeGreaterThan(b2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);
});

describe('runRecord', () => {
  let dir: string;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'kit-record-'));
    server = createServer((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end('<body style="background:#00f"><button id="go" onclick="document.body.style.background=\'#f00\'">Go</button></body>');
    });
    await new Promise<void>((done) => server.listen(0, done));
    baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['portrait', 540, 960, 1080, 1920],
    ['landscape', 1280, 720, 1920, 1080],
  ])(
    'records %s at the finished size, keeps the layout, and its marks match the picture',
    async (name, viewportWidth, viewportHeight, videoWidth, videoHeight) => {
      let innerWidth = 0;
      const config = {
        app: { baseUrl, outDir: join(dir, name), authDir: join(dir, 'auth'), hideDevCss: '' },
        style: { viewportWidth, viewportHeight, videoWidth, videoHeight },
        recorder: {
          setup: async () => ({ url: baseUrl }),
          run: async (page: any, mark: (type: string) => void) => {
            innerWidth = await page.evaluate(() => window.innerWidth);
            await page.click('#go');
            mark('sent');
            await page.waitForTimeout(2000);
            mark('answer_done');
            return '';
          },
          scroll: async (_page: unknown, mark: (type: string) => void) => mark('end'),
        },
      } as unknown as ResolvedConfig;

      const folder = await runRecord(config, 'test');
      const raw = join(folder, 'raw.mp4');
      expect(innerWidth).toBe(viewportWidth);
      expect(probe(raw, 'stream=codec_name,width,height')).toBe(`av1,${videoWidth},${videoHeight}`);
      expect(probe(join(folder, 'final.mp4'), 'stream=codec_name,width,height')).toBe(
        `h264,${videoWidth},${videoHeight}`
      );

      // Standard colour, and the page's own blue
      const final = join(folder, 'final.mp4');
      expect(probe(final, 'stream=pix_fmt,color_range,color_space')).toBe('yuv420p,tv,bt709');
      const [r, g, b] = colourAt(final, 0.8);
      expect(Math.max(r, g, 255 - b)).toBeLessThan(8);

      const { events } = JSON.parse(readFileSync(join(folder, 'timeline.json'), 'utf8'));
      const sent = events.find((e: any) => e.type === 'sent').t;
      const [redBefore, , blueBefore] = colourAt(raw, sent - 0.4);
      const [redAfter, , blueAfter] = colourAt(raw, sent + 0.4);
      expect(blueBefore).toBeGreaterThan(redBefore);
      expect(redAfter).toBeGreaterThan(blueAfter);
    },
    60000
  );
});
