import React, { useLayoutEffect, useRef } from 'react';

/**
 * Night sky behind the login page: a slowly turning dome of stars, the North
 * Star at its highest point, and two beams of light that meet above it every few
 * seconds and light up the company name.
 *
 * The sky is dark in Light and Dark mode alike, so its star colors are fixed
 * here (as r, g, b) and do not come from the theme.
 */

/** Glows use a deeper blue than the stars; cyan turns green over navy. */
const HAZE = '56, 189, 248';
const CYAN = '103, 232, 249';
const ICE = '186, 230, 253';
const SILVER = '241, 245, 249';
const GOLD = '251, 191, 36';
const PALE_GOLD = '253, 230, 138';
/** Repeats set the mix: mostly ice-blue and silver, with cyan as the accent. */
const STAR_COLORS = [CYAN, ICE, ICE, SILVER, SILVER];
const STAR_ALPHAS = [0.46, 0.72, 0.95];
/** Stars of the brightest level are drawn round, with a soft halo. */
const BRIGHTEST = STAR_ALPHAS.length - 1;

/** The dome's pole leans away from the viewer, so the paths of the stars follow the horizon. */
const TILT = 0.17;
const COS_TILT = Math.cos(TILT);
const SIN_TILT = Math.sin(TILT);
/** Radians per second; one full turn takes about 20 minutes. */
const TURN_SPEED = 0.0052;
const MAX_STARS = 60_000;
const MAX_CANVAS_PIXELS = 6_000_000;

/** One show, in seconds from its start: the beams meet, the name lights up, holds and fades. */
const SHOW_FIRST_S = 0.8;
const SHOW_EVERY_S = 10;
const MEET_S = 1.5;
const TAIL_GONE_S = 1.85;
const NAME_LIT_S = 2.1;
const NAME_FADE_S = 6.6;
const NAME_GONE_S = 7.6;
const BEAM_TAIL = 0.55;
const BEAM_STEPS = 28;

const COMPANY_NAME = 'PWI · PAKISTAN WIRE INDUSTRIES (PVT.) LTD';
const NAME_MAX_PX = 19;
const NAME_MIN_PX = 11;

const TAU = Math.PI * 2;
const rgba = (rgb: string, alpha: number) => `rgba(${rgb}, ${alpha})`;

/** Repeatable random numbers, so resizing the window never reshuffles the sky. */
const seededRandom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export interface Dome {
  width: number;
  height: number;
  /** Highest point of the horizon, where the North Star sits. */
  apexX: number;
  apexY: number;
  /** Centre height and radius of the sphere; its centre is far below the screen. */
  centerY: number;
  radius: number;
  /** Where the beams meet. */
  meetX: number;
  meetY: number;
  /** The company name's font, or empty where the layout leaves no room for it. */
  nameFont: string;
}

type Stage = Pick<Dome, 'apexX' | 'apexY' | 'meetX' | 'meetY' | 'nameFont'>;

export function createDome(width: number, height: number, stage: Stage): Dome {
  const radius = Math.max(width * 1.55, height * 1.3);
  return { width, height, ...stage, centerY: stage.apexY + radius, radius };
}

interface StarGroup {
  color: string;
  /** Set for the brightest stars only. */
  halo?: string;
  /** Four numbers per star: sin(latitude), cos(latitude) * sin and cos(longitude), size. */
  stars: Float32Array;
}

/** Fills the sphere until enough stars are on screen; the rest turn into view later. */
export function createStars(dome: Dome): StarGroup[] {
  const { width, height, apexX, centerY, radius } = dome;
  const random = seededRandom(1951);
  const wanted = Math.min(5000, Math.max(1300, (width * height) / 420));
  const lowest = Math.asin(Math.min(1, Math.max(-1, (centerY - height) / radius))) - TILT - 0.02;
  const sinLow = Math.sin(lowest);
  const sinHigh = COS_TILT;
  const groups: number[][] = STAR_COLORS.flatMap(() => STAR_ALPHAS.map(() => []));

  let onScreen = 0;
  for (let total = 0; total < MAX_STARS && onScreen < wanted; total += 1) {
    const longitude = random() * TAU;
    const sinLat = sinLow + (sinHigh - sinLow) * random();
    const cosLat = Math.sqrt(1 - sinLat * sinLat);
    // Loose drifts of stars instead of an even sprinkle.
    const drift = Math.sin(longitude * 9 + sinLat * 14) + Math.sin(longitude * 23 - sinLat * 31);
    const color = Math.floor(random() * STAR_COLORS.length);
    const brightness = random();
    const sizeRoll = random();
    if (random() > 0.62 + drift * 0.19) continue;

    const x = cosLat * Math.sin(longitude);
    const z = cosLat * Math.cos(longitude);
    const level = brightness < 0.5 ? 0 : brightness < 0.91 ? 1 : BRIGHTEST;
    const size = level === BRIGHTEST ? 0.9 + 1.1 * sizeRoll ** 3 : 0.95 + 0.75 * sizeRoll ** 2;
    groups[color * STAR_ALPHAS.length + level].push(sinLat, x, z, size);

    const px = apexX + radius * x;
    const py = centerY - radius * (sinLat * COS_TILT + z * SIN_TILT);
    if (z * COS_TILT > sinLat * SIN_TILT && px > 0 && px < width && py < height) onScreen += 1;
  }

  return groups.map((stars, i) => {
    const rgb = STAR_COLORS[Math.floor(i / STAR_ALPHAS.length)];
    const level = i % STAR_ALPHAS.length;
    return {
      color: rgba(rgb, STAR_ALPHAS[level]),
      halo: level === BRIGHTEST ? rgba(rgb, 0.075) : undefined,
      stars: Float32Array.from(stars),
    };
  });
}

/** Horizon glow and the far, still stars above it. Painted once per size, not per frame. */
export function drawSky(ctx: CanvasRenderingContext2D, dome: Dome) {
  const { width, height, apexX, apexY, centerY, radius } = dome;
  ctx.clearRect(0, 0, width, height);

  const reach = height * 0.24;
  const inner = radius - reach;
  const outer = radius + reach;
  const rim = (radius - inner) / (outer - inner);
  const glow = ctx.createRadialGradient(apexX, centerY, inner, apexX, centerY, outer);
  glow.addColorStop(0, rgba(HAZE, 0));
  glow.addColorStop(rim * 0.7, rgba(HAZE, 0.05));
  glow.addColorStop(rim, rgba(HAZE, 0.26));
  glow.addColorStop(rim + 0.03, rgba(ICE, 0.17));
  glow.addColorStop(rim + 0.16, rgba(HAZE, 0.06));
  glow.addColorStop(1, rgba(HAZE, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = rgba(ICE, 0.6);
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.arc(apexX, centerY, radius, -Math.PI, 0);
  ctx.stroke();

  // The horizon is brightest under the North Star and fades toward both sides.
  const fade = ctx.createRadialGradient(apexX, apexY, 0, apexX, apexY, Math.max(width * 0.62, height * 0.6));
  fade.addColorStop(0, rgba(SILVER, 1));
  fade.addColorStop(0.35, rgba(SILVER, 0.62));
  fade.addColorStop(1, rgba(SILVER, 0.16));
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, width, height);
  ctx.globalCompositeOperation = 'source-over';

  const random = seededRandom(84);
  const count = Math.round((width * height) / 6500);
  for (let i = 0; i < count; i += 1) {
    const x = random() * width;
    const y = random() * height;
    const size = 0.6 + random() * 0.8;
    const alpha = 0.12 + random() * 0.36;
    if (Math.hypot(x - apexX, y - centerY) < radius + 6) continue;
    ctx.fillStyle = rgba(ICE, alpha);
    ctx.fillRect(x, y, size, size);
  }
}

/** One path for all of them, which is far cheaper than a fill per star. */
function fillCircles(ctx: CanvasRenderingContext2D, circles: number[], scale: number) {
  ctx.beginPath();
  for (let i = 0; i < circles.length; i += 3) {
    const radius = circles[i + 2] * scale;
    ctx.moveTo(circles[i] + radius, circles[i + 1]);
    ctx.arc(circles[i], circles[i + 1], radius, 0, TAU);
  }
  ctx.fill();
}

function drawStars(ctx: CanvasRenderingContext2D, dome: Dome, groups: StarGroup[], seconds: number) {
  const { width, height, apexX, centerY, radius } = dome;
  const cos = Math.cos(seconds * TURN_SPEED);
  const sin = Math.sin(seconds * TURN_SPEED);
  for (const { color, halo, stars } of groups) {
    ctx.fillStyle = color;
    const round: number[] = [];
    for (let i = 0; i < stars.length; i += 4) {
      const x = stars[i + 1] * cos + stars[i + 2] * sin;
      const px = apexX + radius * x;
      if (px < -2 || px > width) continue;
      const z = stars[i + 2] * cos - stars[i + 1] * sin;
      const depth = z * COS_TILT - stars[i] * SIN_TILT;
      if (depth <= 0) continue;
      const py = centerY - radius * (stars[i] * COS_TILT + z * SIN_TILT);
      if (py > height) continue;
      // Nearer stars are larger; at the horizon they shrink away instead of popping.
      const size = stars[i + 3] * Math.min(1.3, 0.35 + depth * 1.7);
      if (halo) round.push(px, py, size);
      else ctx.fillRect(px, py, size, size);
    }
    if (halo) {
      fillCircles(ctx, round, 1);
      ctx.fillStyle = halo;
      fillCircles(ctx, round, 1.9);
      fillCircles(ctx, round, 2.8);
      fillCircles(ctx, round, 3.8);
    }
  }
}

function drawNorthStar(ctx: CanvasRenderingContext2D, dome: Dome, seconds: number) {
  const { apexX: x, apexY: y } = dome;
  const pulse = 0.5 + 0.5 * Math.sin(seconds * 1.7);
  const reach = Math.min(108, Math.max(48, Math.min(dome.width, dome.height) * 0.1));

  const glowRadius = reach * 2.2;
  const glow = ctx.createRadialGradient(x, y, 0, x, y, glowRadius);
  glow.addColorStop(0, rgba(ICE, 0.5 + 0.16 * pulse));
  glow.addColorStop(0.1, rgba(ICE, 0.24 + 0.1 * pulse));
  glow.addColorStop(0.4, rgba(HAZE, 0.08 + 0.04 * pulse));
  glow.addColorStop(1, rgba(HAZE, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(x - glowRadius, y - glowRadius, glowRadius * 2, glowRadius * 2);

  const tall = reach * (0.86 + 0.14 * pulse);
  const wide = tall * 0.74;
  const waist = reach * 0.03;
  const light = ctx.createRadialGradient(x, y, 0, x, y, tall);
  light.addColorStop(0, rgba(SILVER, 1));
  light.addColorStop(0.3, rgba(ICE, 0.95));
  light.addColorStop(1, rgba(CYAN, 0));
  ctx.fillStyle = light;
  ctx.beginPath();
  // Each ray narrows along a slight curve from the core to a needle point.
  ctx.moveTo(x, y - tall);
  for (const [side, down] of [[1, -1], [1, 1], [-1, 1], [-1, -1]]) {
    const vertical = [x + side * waist * 0.35, y + down * tall * 0.4] as const;
    const horizontal = [x + side * wide * 0.4, y + down * waist * 0.35] as const;
    const [first, second] = side === down ? [horizontal, vertical] : [vertical, horizontal];
    const tip = side === down ? [x, y + down * tall] : [x + side * wide, y];
    ctx.quadraticCurveTo(...first, x + side * waist, y + down * waist);
    ctx.quadraticCurveTo(...second, tip[0], tip[1]);
  }
  ctx.fill();

  ctx.fillStyle = rgba(SILVER, 1);
  ctx.beginPath();
  ctx.arc(x, y, reach * 0.045, 0, TAU);
  ctx.fill();
}

/** A tapered ribbon along the tail points, bright at the head and gone at the end. */
function drawTail(ctx: CanvasRenderingContext2D, path: number[][], headWidth: number, rgb: string, alpha: number) {
  const [headX, headY] = path[0];
  const [endX, endY] = path[path.length - 1];
  const light = ctx.createLinearGradient(headX, headY, endX, endY);
  light.addColorStop(0, rgba(rgb, alpha));
  light.addColorStop(0.3, rgba(rgb, alpha * 0.42));
  light.addColorStop(1, rgba(rgb, 0));
  ctx.fillStyle = light;
  // Pointed at the head, widest just behind it.
  const widthAt = (i: number) => headWidth * Math.min(1, i / 3) * (1 - i / (path.length - 1));
  ctx.beginPath();
  path.forEach(([px, py, nx, ny], i) => {
    const half = widthAt(i);
    ctx.lineTo(px + nx * half, py + ny * half);
  });
  for (let i = path.length - 1; i >= 0; i -= 1) {
    const [px, py, nx, ny] = path[i];
    const half = widthAt(i);
    ctx.lineTo(px - nx * half, py - ny * half);
  }
  ctx.fill();
}

function drawBeam(ctx: CanvasRenderingContext2D, dome: Dome, fromLeft: boolean, head: number) {
  const { width, apexX, centerY, radius, meetX, meetY } = dome;
  const startX = fromLeft ? -40 : width + 40;
  const horizon = centerY - Math.sqrt(radius * radius - (startX - apexX) ** 2);
  const startY = meetY + (horizon - meetY) * 0.8;
  const bendX = startX + (meetX - startX) * 0.5;

  // Rises from the horizon at the screen edge and levels out where the beams meet.
  const at = (p: number) => {
    const q = 1 - p;
    return [
      q * q * startX + 2 * q * p * bendX + p * p * meetX,
      q * q * startY + 2 * q * p * meetY + p * p * meetY,
    ];
  };
  const path: number[][] = [];
  for (let i = 0; i <= BEAM_STEPS; i += 1) {
    const p = Math.min(1, head - (BEAM_TAIL * i) / BEAM_STEPS);
    const [px, py] = at(p);
    const [nextX, nextY] = at(p + 0.004);
    const length = Math.hypot(nextX - px, nextY - py) || 1;
    path.push([px, py, -(nextY - py) / length, (nextX - px) / length]);
  }
  drawTail(ctx, path, 9, fromLeft ? HAZE : GOLD, 0.26);
  drawTail(ctx, path, 2.4, fromLeft ? ICE : PALE_GOLD, 0.95);
  if (head < 1) drawGlow(ctx, path[0][0], path[0][1], 22, fromLeft ? HAZE : GOLD, 1);
}

/** White-hot in the middle, colored toward the rim. */
function drawGlow(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, rgb: string, alpha: number) {
  const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
  glow.addColorStop(0, rgba(SILVER, alpha));
  glow.addColorStop(0.1, rgba(SILVER, alpha * 0.9));
  glow.addColorStop(0.24, rgba(rgb, alpha * 0.4));
  glow.addColorStop(1, rgba(rgb, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

/** `spread` opens the name from the meeting point outward; `alpha` fades it. */
function drawName(ctx: CanvasRenderingContext2D, dome: Dome, spread: number, alpha: number) {
  if (!dome.nameFont || alpha <= 0) return;
  const { meetX: x, meetY: y } = dome;
  ctx.save();
  ctx.font = dome.nameFont;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const half = ctx.measureText(COMPANY_NAME).width / 2 + 4;
  ctx.globalAlpha = alpha;

  // Each side keeps the color of the beam that lit it.
  const underline = ctx.createLinearGradient(x - half, y, x + half, y);
  underline.addColorStop(0, rgba(HAZE, 0));
  underline.addColorStop(0.3, rgba(HAZE, 0.8));
  underline.addColorStop(0.5, rgba(SILVER, 1));
  underline.addColorStop(0.7, rgba(GOLD, 0.8));
  underline.addColorStop(1, rgba(GOLD, 0));
  ctx.fillStyle = underline;
  ctx.fillRect(x - half * spread, y + 18, half * 2 * spread, 1.25);

  const letters = ctx.createLinearGradient(x - half, y, x + half, y);
  letters.addColorStop(0, rgba(ICE, 1));
  letters.addColorStop(0.5, rgba(SILVER, 1));
  letters.addColorStop(1, rgba(PALE_GOLD, 1));
  ctx.beginPath();
  ctx.rect(x - half * spread, y - 24, half * 2 * spread, 40);
  ctx.clip();
  ctx.fillStyle = letters;
  ctx.fillText(COMPANY_NAME, x, y);
  ctx.restore();
}

function drawShow(ctx: CanvasRenderingContext2D, dome: Dome, seconds: number) {
  if (seconds < SHOW_FIRST_S) return;
  const t = (seconds - SHOW_FIRST_S) % SHOW_EVERY_S;
  const { meetX, meetY } = dome;

  if (t < TAIL_GONE_S) {
    const head = t < MEET_S ? (t / MEET_S) ** 1.6 : 1 + (BEAM_TAIL * (t - MEET_S)) / (TAIL_GONE_S - MEET_S);
    drawBeam(ctx, dome, true, head);
    drawBeam(ctx, dome, false, head);
  }
  if (t < MEET_S || t > NAME_GONE_S) return;

  const since = t - MEET_S;
  const flash = Math.exp(-since * 3.6);
  if (flash > 0.01) {
    // Kept side by side: blue and gold on top of each other turn olive.
    drawGlow(ctx, meetX - 70, meetY, 84, HAZE, flash * 0.4);
    drawGlow(ctx, meetX + 70, meetY, 84, GOLD, flash * 0.4);
    drawGlow(ctx, meetX, meetY, 50 + 70 * flash, ICE, flash);
    ctx.strokeStyle = rgba(ICE, flash * 0.5);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(meetX, meetY, 14 + 130 * (1 - flash), 0, TAU);
    ctx.stroke();
  }
  const opening = Math.min(1, since / (NAME_LIT_S - MEET_S));
  const fading = Math.max(0, (t - NAME_FADE_S) / (NAME_GONE_S - NAME_FADE_S));
  drawName(ctx, dome, 1 - (1 - opening) ** 3, 1 - fading);
}

export function drawFrame(
  ctx: CanvasRenderingContext2D,
  dome: Dome,
  groups: StarGroup[],
  seconds: number,
  moving: boolean,
) {
  ctx.clearRect(0, 0, dome.width, dome.height);
  drawStars(ctx, dome, groups, seconds);
  drawNorthStar(ctx, dome, seconds);
  if (moving) drawShow(ctx, dome, seconds);
  else drawName(ctx, dome, 1, 1);
}

/**
 * Reads the page to find the free places on the sky. The North Star goes in the
 * gap left of the card, a third of the way down. The name goes above it, in the
 * strip over the drawing and the card, between the logo and the header buttons.
 * On phones and tablets the card is centered and the header fills that strip, so
 * the star moves up to just above the card and the beams meet on it, without the name.
 */
function findStage(ctx: CanvasRenderingContext2D, width: number, height: number): Stage {
  const third = height / 3;
  const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
  const card = box('.pwi-login-card');
  const column = box('.pwi-login-main');
  const brand = box('.pwi-login-brand > div');
  const tools = box('.pwi-login-tools');
  const at = (apexX: number, apexY: number) => ({ apexX, apexY, meetX: apexX, meetY: apexY, nameFont: '' });
  if (!card || !column || !brand || !tools) return at(width / 2, third);
  if (column.left <= 0) {
    return at(width / 2, Math.max(48, Math.min(third, card.top + window.scrollY - 20)));
  }

  const stage = at((column.left + card.left) / 2 - 12, third);
  const drawingTop = 148;
  stage.meetY = Math.max(36, Math.min(card.top + window.scrollY, drawingTop) / 2);

  const left = brand.right + 24;
  const right = tools.left - 24;
  const font = (px: number) => `700 ${px}px ${getComputedStyle(ctx.canvas).fontFamily}`;
  ctx.font = font(NAME_MAX_PX);
  const fullWidth = ctx.measureText(COMPANY_NAME).width;
  const px = Math.floor(NAME_MAX_PX * Math.min(1, (right - left) / fullWidth));
  if (px >= NAME_MIN_PX) {
    const half = (fullWidth * px) / NAME_MAX_PX / 2;
    stage.nameFont = font(px);
    stage.meetX = Math.min(right - half, Math.max(left + half, stage.apexX));
  }
  return stage;
}

function startSky(canvases: HTMLCanvasElement[]) {
  const [sky, stars] = canvases.map((canvas) => canvas?.getContext('2d') ?? null);
  if (!sky || !stars) return undefined;

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let dome: Dome | undefined;
  let groups: StarGroup[] = [];
  let frame = 0;
  let seconds = 0;
  let last = 0;

  const tick = (now: number) => {
    // Browsers stop calling this in a hidden tab; the cap lets the sky carry on where it was.
    seconds += Math.min(0.05, (now - last) / 1000);
    last = now;
    if (dome) drawFrame(stars, dome, groups, seconds, true);
    frame = window.requestAnimationFrame(tick);
  };

  const start = () => {
    window.cancelAnimationFrame(frame);
    if (!dome) return;
    if (motionQuery.matches) {
      drawFrame(stars, dome, groups, seconds, false);
      return;
    }
    last = performance.now();
    frame = window.requestAnimationFrame(tick);
  };

  const resize = () => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    // A hidden pane can report 0; it sends a resize once it is shown.
    if (!width || !height) return;
    const sharpest = Math.max(1, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
    const scale = Math.min(window.devicePixelRatio || 1, 2, sharpest);
    canvases.forEach((canvas) => {
      canvas!.width = Math.round(width * scale);
      canvas!.height = Math.round(height * scale);
    });
    sky.setTransform(scale, 0, 0, scale, 0, 0);
    stars.setTransform(scale, 0, 0, scale, 0, 0);
    dome = createDome(width, height, findStage(stars, width, height));
    groups = createStars(dome);
    drawSky(sky, dome);
    start();
  };

  resize();
  window.addEventListener('resize', resize);
  motionQuery.addEventListener('change', start);
  return () => {
    window.cancelAnimationFrame(frame);
    window.removeEventListener('resize', resize);
    motionQuery.removeEventListener('change', start);
  };
}

// React swaps the login and workspace hosts in one commit. Transfer the live
// canvases before paint and release them if no host takes over.
let liveSky: { canvases: HTMLCanvasElement[]; stop?: () => void } | undefined;

const CosmicStarfieldBackground: React.FC = () => {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const container = host.current!;
    const canvases = liveSky?.canvases ?? [document.createElement('canvas'), document.createElement('canvas')];
    container.append(...canvases);
    liveSky ??= { canvases, stop: startSky(canvases) };
    return () => {
      queueMicrotask(() => {
        if (container.isConnected || canvases[0].parentNode !== container || liveSky?.canvases !== canvases) return;
        liveSky.stop?.();
        liveSky = undefined;
      });
    };
  }, []);

  return <div ref={host} className="pwi-login-sky" data-testid="login-starfield" aria-hidden="true" />;
};

export default CosmicStarfieldBackground;
