// Smoke test for the web app (docs/) in headless Chromium at phone size.
// Usage: node scripts/web-smoke.mjs   (needs the `playwright` package; CI installs it
// on the fly so the web app itself keeps zero dependencies)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// require() honours NODE_PATH, so a globally installed playwright works too.
const { chromium } = createRequire(import.meta.url)('playwright');

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'docs');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  try {
    const body = await readFile(join(root, path === '/' ? 'index.html' : path));
    res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(0);
const base = `http://localhost:${server.address().port}`;

const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`); };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

try {
  // Skip the one-time gesture hints overlay; it covers the score buttons.
  await page.addInitScript(() => localStorage.setItem('scorekeeper-hints-shown', '1'));
  // Stand in for Safari's audio session and count the tones the app starts.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'audioSession', { value: { type: 'auto' } });
    window.__tones = 0;
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () { window.__tones++; return create.call(this); };
    // Record what the end-of-game countdown says. The fake voice "talks" for 200ms.
    window.__spoken = [];
    window.__voicesUsed = [];
    // iPhone-like voice list: the normal compact voice plus joke voices. Names must
    // stay on the default voice unless an Enhanced/Premium one is offered.
    const voice = (name, voiceURI, lang = 'en-US') => ({ name, voiceURI, lang, default: false, localService: true });
    window.__voices = [
      voice('Samantha', 'com.apple.voice.compact.en-US.Samantha'),
      voice('Grandpa', 'com.apple.eloquence.en-US.Grandpa'),
      voice('Rocko', 'com.apple.eloquence.en-US.Rocko'),
      voice('Bahh', 'com.apple.speech.synthesis.voice.Bahh'),
      voice('Good News', 'com.apple.speech.synthesis.voice.GoodNews'),
      voice('Zarvox', 'com.apple.speech.synthesis.voice.Zarvox'),
      voice('Thomas', 'com.apple.voice.compact.fr-FR.Thomas', 'fr-FR'),
    ];
    window.speechSynthesis.getVoices = () => window.__voices;
    // A plain stand-in, so the fake voices above can be assigned to it.
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; this.voice = null; } };
    window.speechSynthesis.speak = u => {
      if (u.text.trim()) {
        window.__spoken.push(u.text);
        window.__voicesUsed.push(u.voice ? u.voice.name : 'default');
      }
      setTimeout(() => u.onend && u.onend(), 200);
    };
    // Keep a handle on the app's audio context, to put it in iOS's 'interrupted' state.
    const Context = window.AudioContext;
    window.AudioContext = class extends Context {
      constructor(...args) { super(...args); window.__ctx = this; }
    };
    // Record announcer clips by where they start in the announcer file.
    window.__clipStarts = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when, offset, duration) {
      if (duration !== undefined) window.__clipStarts.push(offset);
      return start.call(this, when, offset, duration);
    };
  });
  await page.goto(`${base}/index.html`);

  // Type the name immediately: the modal used to clear the field 100ms after opening.
  for (const name of ['MAYA', 'LEO']) {
    await page.click('#btn-add-player');
    await page.fill('#edit-name', name);
    await page.waitForTimeout(250); // let the modal's focus timer run after typing
    await page.click('#btn-confirm-edit');
  }
  const names = await page.locator('.player-row .player-name').allTextContents();
  check(names.join(',').includes('MAYA') && names.join(',').includes('LEO'), `players named as typed (${names})`);

  const plus = page.locator('.player-row').first().locator('button:has-text("+")').first();
  await plus.click();
  await page.waitForTimeout(200);
  check(await page.evaluate(() => window.__tones) > 0, 'the first tap plays a sound');
  check(await page.evaluate(() => navigator.audioSession.type) === 'playback',
    'sound ignores the iPhone silent switch (audioSession playback)');
  await plus.click();
  const firstScore = await page.locator('.player-row').first().locator('.player-score, .score').first().textContent();
  check(firstScore?.includes('2'), `two taps add 2 (${firstScore?.trim()})`);

  await page.click('#btn-undo');
  const afterUndo = await page.locator('.player-row').first().locator('.player-score, .score').first().textContent();
  check(afterUndo?.trim().startsWith('0'), `one undo reverts the burst (${afterUndo?.trim()})`);

  await plus.click();
  await page.click('#btn-end-game');
  // The end screen counts down from last place, reading each place aloud.
  await page.waitForSelector('.celebration-overlay.revealing');
  check(await page.isHidden('.celebration-winner-name'), 'the winner stays hidden during the countdown');
  await page.waitForFunction(() => document.querySelector('.reveal-caption')?.textContent.startsWith('In second place'));
  const caption = await page.textContent('.reveal-caption');
  check(caption === 'In second place, with 0 points, is LEO.', `second place is announced first (${caption})`);
  check(await page.locator('.celebration-standing-row.revealed').count() === 1, 'only second place is revealed so far');
  await page.waitForSelector('.celebration-overlay.finished', { timeout: 15000 });
  const winner = await page.textContent('.celebration-winner-name');
  check(winner === 'MAYA', `end game crowns the leader (${winner})`);
  check(await page.isHidden('.reveal-caption') && await page.isHidden('.btn-skip-reveal'),
    'the countdown caption and Skip go away once the winner is shown');
  await page.waitForFunction(() => window.__spoken.length >= 2, null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(2500); // the winner line's clips after the name
  const spoken = await page.evaluate(() => window.__spoken);
  check(JSON.stringify(spoken) === JSON.stringify(['Leo', 'Maya']),
    `only names use the phone's voice, not spelled out (${JSON.stringify(spoken)})`);
  const clips = await page.evaluate(async () => {
    const index = await (await fetch('voice/announcer.json')).json();
    const byStart = Object.fromEntries(Object.entries(index).map(([id, [start]]) => [start, id]));
    return window.__clipStarts.map(o => byStart[o] || `?${o}`);
  });
  check(JSON.stringify(clips) === JSON.stringify([
    'intro', 'in-2', 'with', 'n0', 'points', 'is', 'winner-is', 'with-x', 'n1', 'point-x',
  ]), `the announcer plays its clips in order (${JSON.stringify(clips)})`);
  const voicesUsed = await page.evaluate(() => window.__voicesUsed);
  check(voicesUsed.every(v => v === 'default'),
    `names use the default voice, never a joke voice like Grandpa (${JSON.stringify(voicesUsed)})`);
  await page.click('.btn-undo-end');

  // With an Enhanced voice installed, every name in the countdown uses it.
  await page.evaluate(() => {
    window.__voices.push({ name: 'Ava (Enhanced)', voiceURI: 'com.apple.voice.enhanced.en-US.Ava', lang: 'en-US' });
    window.__voicesUsed = [];
  });
  await page.click('#btn-end-game');
  await page.waitForFunction(() => window.__voicesUsed.length >= 1, null, { timeout: 15000 });
  const enhanced = await page.evaluate(() => window.__voicesUsed);
  check(enhanced.every(v => v === 'Ava (Enhanced)'), `an Enhanced voice is used when installed (${JSON.stringify(enhanced)})`);
  await page.click('.btn-skip-reveal');
  await page.click('.btn-undo-end');
  await page.evaluate(() => window.__voices.pop());

  // Skip jumps straight to the winner.
  const boardRow = await page.evaluate(() => {
    const r = document.querySelector('.player-row');
    return { height: r.getBoundingClientRect().height, width: r.getBoundingClientRect().width,
      bg: getComputedStyle(r).backgroundColor, font: getComputedStyle(r.querySelector('.player-name')).fontSize };
  });
  await page.click('#btn-end-game');
  await page.click('.btn-skip-reveal');
  check(await page.isVisible('.celebration-winner-name'), 'skip shows the winner at once');
  check(await page.locator('.celebration-standing-row.pending').count() === 0, 'skip reveals every place');
  // The end screen's rows are the scoreboard's bars: same size, color and name font.
  const endRow = await page.evaluate(id => {
    const r = document.querySelector(`.celebration-standing-row[data-id="${id}"]`);
    return { height: r.getBoundingClientRect().height, width: r.getBoundingClientRect().width,
      bg: getComputedStyle(r).backgroundColor, font: getComputedStyle(r.querySelector('.standing-name')).fontSize };
  }, await page.getAttribute('.player-row', 'data-id'));
  check(JSON.stringify(endRow) === JSON.stringify(boardRow),
    `end screen rows match the scoreboard rows (${JSON.stringify(endRow)} vs ${JSON.stringify(boardRow)})`);
  const bar = await page.evaluate(() => document.querySelector('.celebration-actions').getBoundingClientRect().height);
  check(bar <= 70, `the end buttons are one slim row (${bar}px)`);

  // iOS parks Web Audio in 'interrupted' after the phone's voice speaks. The next
  // countdown (here: Replay) must wake it, or the announcer goes silent (it did).
  await page.evaluate(() => {
    const ctx = window.__ctx;
    let fake = 'interrupted';
    Object.defineProperty(ctx, 'state', { configurable: true, get: () => fake });
    const resume = ctx.resume.bind(ctx);
    window.__resumed = 0;
    ctx.resume = () => { window.__resumed++; fake = 'running'; return resume(); };
    window.__clipStarts = [];
  });
  await page.click('.btn-replay');
  check(await page.locator('.celebration-overlay.revealing').count() === 1, 'Replay starts the countdown again');
  await page.waitForFunction(() => window.__clipStarts.length >= 1, null, { timeout: 5000 }).catch(() => {});
  const replay = await page.evaluate(() => ({ resumed: window.__resumed, clips: window.__clipStarts.length }));
  check(replay.resumed > 0 && replay.clips > 0,
    `an interrupted audio engine is woken and the announcer plays again (${JSON.stringify(replay)})`);
  await page.click('.btn-skip-reveal');
  await page.click('.btn-undo-end');

  // An "Undo" toast must close once another step is recorded, or its button
  // would undo that newer step instead of the one it was shown for.
  await page.click('#btn-reset');
  check(await page.locator('.toast-undo-btn').count() === 1, 'reset shows an Undo toast');
  await plus.click();
  await page.waitForTimeout(300);
  check(await page.locator('.toast-undo-btn').count() === 0, 'a new score change closes the Undo toast');

  await page.reload();
  const reloaded = await page.locator('.player-row').count();
  check(reloaded === 2, `players survive a reload (${reloaded})`);

  for (const path of ['/index.html', '/privacy.html', '/support.html']) {
    await page.goto(base + path);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    check(width <= 390, `${path} has no horizontal scroll (${width}px)`);
  }

  // App Review needs a contact anyone can use, not one behind a GitHub login.
  await page.goto(`${base}/support.html`);
  const contact = await page.getAttribute('a.button', 'href');
  check(contact?.startsWith('mailto:'), `support page has an email contact (${contact})`);

  check(errors.length === 0, `no console errors ${errors.length ? JSON.stringify(errors) : ''}`);
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
