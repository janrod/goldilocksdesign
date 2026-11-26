// Renders the link preview images with headless Chrome, for each edition in
// site/essays.json: its `ogSource` page to public/ plus its `og` path.
// Set CHROME to the browser binary if it isn't at the default macOS location.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// A throwaway profile, so a Chrome that is already open doesn't interfere.
const profile = mkdtempSync(join(tmpdir(), 'og-chrome-'));

const essays = JSON.parse(readFileSync('site/essays.json', 'utf8'));
const jobs = essays.flatMap((e) => Object.values(e.editions).map((ed) => [ed.ogSource, `public/${ed.og}`]))
  // `npm run og -- the-persona-tax` renders just the images whose path contains that.
  .filter(([, out]) => !process.argv[2] || out.includes(process.argv[2]));

for (const [source, out] of jobs) {
  mkdirSync(resolve(out, '..'), { recursive: true });
  const started = Date.now();
  try {
    execFileSync(chrome, [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--allow-file-access-from-files',
      '--force-device-scale-factor=1',
      '--window-size=1200,630',
      '--virtual-time-budget=3000',
      `--user-data-dir=${profile}`,
      `--screenshot=${resolve(out)}`,
      `file://${resolve(source)}`,
    ], { stdio: 'ignore' });
  } catch (err) {
    // Chrome sometimes crashes while shutting down, after the screenshot is
    // written. Only fail if the image wasn't written.
    let written = false;
    try { written = statSync(out).mtimeMs >= started; } catch {}
    if (!written) throw err;
  }
  console.log(`Wrote ${out}`);
}
rmSync(profile, { recursive: true, force: true });
