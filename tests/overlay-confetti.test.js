const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createCanvas } = require('canvas');

const source = fs.readFileSync(path.join(__dirname, '../js/ui/unlock-banner.js'), 'utf8');

function createOverlay(devicePixelRatio) {
  const canvas = createCanvas(300, 150);
  canvas.setAttribute = () => {};
  const window = { innerWidth: 200, innerHeight: 200, devicePixelRatio, addEventListener() {} };
  const Neo = {};
  const frames = [];
  vm.runInNewContext(source, {
    Neo, window,
    document: { createElement: () => canvas, getElementById: () => null, body: { appendChild() {} } },
    performance: { now: () => 0 },
    requestAnimationFrame: callback => frames.push(callback),
    // Launch one flake straight up from the requested coordinates.
    Math: Object.assign(Object.create(Math), { random: () => 0.5 }),
  });
  const ctx = canvas.getContext('2d');
  const alpha = (x, y) => ctx.getImageData(x, y, 1, 1).data[3];
  return { canvas, window, frames, alpha, spawn: (x, y) => Neo.spawnConfetti({ x, y, count: 1 }) };
}

describe('overlay confetti particle system', () => {
  test('runs on the shared spawn/tick/draw particle model', () => {
    expect(source).toContain('function spawnOverlayParticle(props)');
    expect(source).toContain('function updateOverlayParticles(dt)');
    expect(source).toContain('function drawOverlayParticles()');
    // Confetti spawns through the shared model rather than pushing a bespoke
    // object shape of its own.
    expect(source).toContain('spawnOverlayParticle({');
    expect(source).not.toContain('confettiParticles.push(');
  });

  test.each([0.75, 1, 1.5])('clears moving and expired flakes at device pixel ratio %s', dpr => {
    const { canvas, frames, alpha, spawn } = createOverlay(dpr);
    spawn(180, 180);
    frames.shift()(0);
    expect(alpha(180 * dpr, 180 * dpr)).toBeGreaterThan(0);
    frames.shift()(50);
    expect(alpha(180 * dpr, 180 * dpr)).toBe(0);

    for (let t = 100; frames.length && t <= 3500; t += 50) frames.shift()(t);
    expect(frames).toHaveLength(0);
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    expect(pixels.some(value => value !== 0)).toBe(false);
  });

  test('a second burst preserves the first and uses the current zoom even when the bitmap size is unchanged', () => {
    const { window, frames, alpha, spawn } = createOverlay(0.75);
    spawn(80, 80);
    frames.shift()(0);
    expect(alpha(60, 60)).toBeGreaterThan(0);

    // Browser zoom can change the CSS viewport and DPR together.
    Object.assign(window, { innerWidth: 150, innerHeight: 150, devicePixelRatio: 1 });
    spawn(120, 120);
    expect(alpha(60, 60)).toBeGreaterThan(0);
    expect(frames).toHaveLength(1);
    frames.shift()(0);
    expect(alpha(120, 120)).toBeGreaterThan(0);
  });

  test('honours the accessibility switches the world particles respect', () => {
    expect(source).toContain('if (access.reduceMotion) return;');
    expect(source).toContain('if (access.reduceParticles) count = Math.max(1, Math.round(count * 0.25));');
  });

  test('keeps the #confettiCanvas id that CSS and the princess theme target', () => {
    expect(source).toContain("overlayCanvas.id = 'confettiCanvas';");
  });

  test('caps particle count and self-stops its loop when empty', () => {
    expect(source).toContain('const OVERLAY_MAX_PARTICLES = 400;');
    expect(source).toContain('if (overlayParticles.length >= OVERLAY_MAX_PARTICLES) return;');
    expect(source).toContain('overlayRaf = 0;');
  });

  test('stays cosmetic-only so seeded runs remain deterministic', () => {
    const spawn = source.slice(source.indexOf('function spawnConfetti(options'));
    const body = spawn.slice(0, spawn.indexOf('\n}\n') + 3);
    // Strip comments first: the body documents that it never uses Neo.rng, and
    // that prose would otherwise trip the assertion below.
    const code = body.replace(/\/\/[^\n]*/g, '');
    expect(code).toContain('Math.random()');
    expect(code).not.toMatch(/Neo\.(rng|nextRandom|irand|rand)\b/);
  });
});
