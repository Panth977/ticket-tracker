/**
 * A TSVG VECTOR VIDEO ATTACHMENT PLAYS IN THE THREAD (docs/plan/agents.html §I).
 *
 * An agent uploads a .tsvg.zip package; the thread's card shows a still frame and its
 * length, and the viewer plays it with the TSVG engine's own controls and options —
 * inside a sandboxed frame (allow-scripts only, srcdoc, opaque origin), so the
 * document can never reach the app or its session. The engine is @panth977/tsvg,
 * one pinned script from esm.sh — this suite needs the network for it.
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { SCOPE_PRESETS } from '@tm/shared';
import { API_URL, call, newBoard, newPerson, giveAttachBucket } from '../support/stack.js';
import { signIn } from '../support/ui.js';

const PACKAGE = readFileSync(new URL('../fixtures/hello.tsvgz', import.meta.url));

/** The frame whose iframe matches `selector` (sandboxed frames are reachable to Playwright). */
async function frameOf(page: Page, selector: string): Promise<Frame> {
  const el = await page.waitForSelector(selector);
  const f = await el.contentFrame();
  expect(f).not.toBeNull();
  return f!;
}

/** Average brightness (0–255) of the player canvas: dark theme vs light theme. */
const brightness = (f: Frame) =>
  f.locator('canvas.main').evaluate((el) => {
    // qaqc type-checks without the DOM lib: the canvas, as far as this needs it.
    const c = el as unknown as {
      width: number;
      height: number;
      getContext(k: '2d'): {
        getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
      };
    };
    const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
    return sum / (data.length / 4);
  });

test('an agent attaches a .tsvg.zip; the card shows a frame and the viewer plays it, sandboxed', async ({
  page,
}) => {
  const ada = await newPerson('Ada', 'Lovelace');
  const b = await newBoard(ada, { name: 'Vector video' });
  await giveAttachBucket(ada, b.id);
  const { agentId } = await call(ada, 'agentCreate', {
    name: 'Director',
    description: 'Makes videos',
    systemPrompt: '# Director',
  });
  await call(ada, 'boardAgentSet', { boardId: b.id, agentId, role: 'editor' });
  const { key: token } = await call(ada, 'apiKeyCreate', {
    name: 'orch-director',
    boardId: b.id,
    actsAs: { kind: 'agent', id: agentId },
    scopes: [...SCOPE_PRESETS.worker],
  });
  const t = await call(ada, 'ticketCreate', { boardId: b.id, title: 'Release video' });

  const api = async (path: string, body: object) => {
    const r = await fetch(API_URL + path, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await r.json()) as { file_id: string; kind?: string };
    expect(r.status, JSON.stringify(json)).toBe(201);
    return json;
  };
  const up = await api(`/v1/tickets/${t.key}/files`, {
    name: 'hello.tsvg.zip',
    content_base64: PACKAGE.toString('base64'),
  });
  expect(up.kind).toBe('tsvg');
  await api(`/v1/tickets/${t.key}/messages`, {
    body_markdown: 'The release video.',
    attachments: [up.file_id],
  });

  // The frame's CSP lets in the pinned engine and the package's blob: files — nothing it needs is refused.
  const refused: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && /Content Security Policy|integrity/i.test(m.text()))
      refused.push(m.text());
  });
  await signIn(page, ada.email, `/t/${t.key}`);
  const msg = page
    .getByRole('region', { name: 'Thread' })
    .getByRole('article', { name: 'Message from Director' });
  await expect(msg).toBeVisible();

  // ── the card: a still frame drawn by the sandboxed player, then kept as an image ──
  const card = msg.locator('[data-kind="tsvg"]');
  await expect(card).toBeVisible();
  // The still is drawn in a poster frame (allow-scripts only, no controls), which hands it back
  // as a WebP and goes away: a thread full of videos keeps no players running.
  const still = card.locator('img[data-tsvg-poster]');
  await expect(still).toHaveAttribute('src', /^data:image\/webp;base64,/);
  await expect(card.locator('iframe[data-tsvg-frame="poster"]')).toHaveCount(0);
  await expect(card).toContainText('0:06');
  const stillBrightness = () =>
    still.evaluate((el) => {
      // qaqc type-checks without the DOM lib: what this needs of the page.
      const img = el as unknown as { naturalWidth: number; naturalHeight: number };
      const d = globalThis as unknown as {
        document: {
          createElement(k: 'canvas'): {
            width: number;
            height: number;
            getContext(k: '2d'): {
              drawImage(i: unknown, x: number, y: number): void;
              getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
            };
          };
        };
      };
      const c = d.document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      const { data } = x.getImageData(0, 0, c.width, c.height);
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
      return sum / (data.length / 4);
    });
  await expect.poll(stillBrightness).toBeGreaterThan(5);
  await page.screenshot({ path: test.info().outputPath('tsvg-card.png') });

  // A reload keeps the still (sessionStorage): no frame is started for it again.
  await page.reload();
  await expect(card.locator('img[data-tsvg-poster]')).toBeVisible();
  await expect(card.locator('iframe[data-tsvg-frame="poster"]')).toHaveCount(0);

  // ── the viewer: the full player ──
  await msg.getByRole('button', { name: 'Open hello.tsvg.zip' }).click();
  const viewer = page.getByRole('dialog', { name: 'Viewing hello.tsvg.zip' });
  await expect(viewer.locator('iframe[data-tsvg-frame="player"]')).toHaveAttribute(
    'sandbox',
    'allow-scripts',
  );
  const player = await frameOf(page, '[role="dialog"] iframe[data-tsvg-frame="player"]');
  await expect(player.locator('canvas.main')).toBeVisible();
  await expect(player.locator('.time')).toHaveText('0:00 / 0:06');
  await expect(player.locator('.chap')).toContainText('Hello');
  for (const name of ['play', 'play2', 'mute', 'cc', 'rate', 'menu', 'fs'])
    await expect(player.locator(`[data-a="${name}"]`)).toBeVisible();

  // The frame is an opaque origin: no way into the app.
  expect(
    await player.evaluate(() => {
      const w = globalThis as unknown as { origin: string; parent: { document?: unknown } };
      let reach = 'blocked';
      try {
        reach = w.parent.document ? 'parent' : 'none';
      } catch {
        /* cross-origin */
      }
      return { origin: w.origin, reach };
    }),
  ).toEqual({ origin: 'null', reach: 'blocked' });

  // Options: the document's own (Theme) — light is brighter than dark.
  const dark = await brightness(player);
  await player.locator('[data-a="menu"]').click();
  await expect(player.locator('.menu')).toHaveClass(/open/);
  await player.locator('.menu [data-row="theme"]').click();
  await player.locator('.menu button[data-g="theme"][data-c="light"]').click();
  await expect.poll(() => brightness(player)).toBeGreaterThan(dark + 60);
  await page.screenshot({ path: test.info().outputPath('tsvg-options.png') });
  await player.locator('[data-a="menu"]').click();

  // Speed: the speed button opens the speed menu.
  await player.locator('[data-a="rate"]').click();
  await player.locator('.menu button[data-g="__rate"][data-c="1.5"]').click();
  await expect(player.locator('[data-a="rate"]')).toHaveText('1.5×');
  await player.locator('[data-a="rate"]').click();
  await player.locator('.menu button[data-g="__rate"][data-c="1"]').click();
  await expect(player.locator('.menu')).not.toHaveClass(/open/);

  // Transport: skip forward (l) to the end, back to the start, then play.
  await player.locator('.tsvgp').press('l');
  await expect(player.locator('.time')).toHaveText('0:06 / 0:06');
  await player.locator('.track').click({ position: { x: 5, y: 9 } });
  await player.locator('[data-a="play"]').click();
  await expect(player.locator('[data-a="play2"]')).toHaveAttribute('data-state', 'playing');
  await expect(player.locator('.time')).toHaveText(/^0:0[1-6] \/ 0:06$/, { timeout: 5_000 });
  await page.screenshot({ path: test.info().outputPath('tsvg-playing.png') });

  expect(refused).toEqual([]);

  // Escape inside the frame still closes the viewer.
  await player.locator('canvas.main').press('Escape');
  await expect(viewer).toBeHidden();
});
