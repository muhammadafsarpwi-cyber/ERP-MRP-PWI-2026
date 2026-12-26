import React, { useEffect, useRef } from 'react';

/**
 * Night sky behind the login page: a slowly turning dome of stars, the North
 * Star at its highest point, and a comet that crosses above it every few seconds.
 *
 * The sky is dark in Light and Dark mode alike, so its star colors are fixed
 * here (as r, g, b) and do not come from the theme.
 */

/** Glows use a deeper blue than the stars; cyan turns green over navy. */
const HAZE = '56, 189, 248';
const CYAN = '103, 232, 249';
const ICE = '186, 230, 253';
const SILVER = '241, 245, 249';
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

const COMET_FIRST_S = 1.6;
const COMET_FLIGHT_S = 3.4;
const COMET_EVERY_S = 9;
const COMET_TAIL = 0.34;
const COMET_STEPS = 28;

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
}

export function createDome(width: number, height: number, apexX: number, apexY: number): Dome {
  const radius = Math.max(width * 1.55, height * 1.3);
  return { width, height, apexX, apexY, centerY: apexY + radius, radius };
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
  ctx.beginPath();
  path.forEach(([px, py, nx, ny], i) => {
    const half = headWidth * (1 - i / (path.length - 1));
    ctx.lineTo(px + nx * half, py + ny * half);
  });
  for (let i = path.length - 1; i >= 0; i -= 1) {
    const [px, py, nx, ny] = path[i];
    const half = headWidth * (1 - i / (path.length - 1));
    ctx.lineTo(px - nx * half, py - ny * half);
  }
  ctx.fill();
}

function drawComet(ctx: CanvasRenderingContext2D, dome: Dome, seconds: number) {
  const since = seconds - COMET_FIRST_S;
  if (since < 0) return;
  const turn = Math.floor(since / COMET_EVERY_S);
  // Runs past 1 so the tail also leaves the screen.
  const progress = (since % COMET_EVERY_S) / COMET_FLIGHT_S;
  if (progress > 1 + COMET_TAIL) return;

  const { width, apexX, apexY, centerY, radius } = dome;
  const leftToRight = turn % 2 === 0;
  const margin = 24;
  const from = Math.asin((-margin - apexX) / radius);
  const to = Math.asin((width + margin - apexX) / radius);
  const lift = apexY * [0.5, 0.36, 0.6][turn % 3];

  const at = (p: number) => {
    const angle = leftToRight ? from + (to - from) * p : to + (from - to) * p;
    const distance = radius + apexY * 0.1 + lift * Math.sin(Math.PI * Math.min(1, Math.max(0, p)));
    return [apexX + Math.sin(angle) * distance, centerY - Math.cos(angle) * distance];
  };

  const path: number[][] = [];
  for (let i = 0; i <= COMET_STEPS; i += 1) {
    const p = progress - (COMET_TAIL * i) / COMET_STEPS;
    const [px, py] = at(p);
    const [nextX, nextY] = at(p + 0.004);
    const length = Math.hypot(nextX - px, nextY - py) || 1;
    path.push([px, py, -(nextY - py) / length, (nextX - px) / length]);
  }

  drawTail(ctx, path, 7, HAZE, 0.24);
  drawTail(ctx, path, 2.1, ICE, 0.95);

  const [x, y] = path[0];
  const halo = ctx.createRadialGradient(x, y, 0, x, y, 20);
  halo.addColorStop(0, rgba(SILVER, 1));
  halo.addColorStop(0.12, rgba(SILVER, 0.95));
  halo.addColorStop(0.24, rgba(ICE, 0.42));
  halo.addColorStop(1, rgba(HAZE, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(x - 20, y - 20, 40, 40);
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
  if (moving) drawComet(ctx, dome, seconds);
  drawNorthStar(ctx, dome, seconds);
}

/**
 * Puts the North Star in the gap left of the card, a third of the way down. On
 * phones and tablets the card is centered, so the star moves up to just above it.
 */
function findApex(width: number, height: number): [number, number] {
  const third = height / 3;
  const card = document.querySelector('.pwi-login-card');
  const column = card?.parentElement;
  if (!card || !column) return [width / 2, third];
  const cardBox = card.getBoundingClientRect();
  const columnLeft = column.getBoundingClientRect().left;
  if (columnLeft > 0) return [(columnLeft + cardBox.left) / 2 - 12, third];
  return [width / 2, Math.max(48, Math.min(third, cardBox.top + window.scrollY - 20))];
}

const CosmicStarfieldBackground: React.FC = () => {
  const skyRef = useRef<HTMLCanvasElement>(null);
  const starsRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvases = [skyRef.current, starsRef.current];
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
      dome = createDome(width, height, ...findApex(width, height));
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
  }, []);

  return (
    <div className="pwi-login-sky" data-testid="login-starfield" aria-hidden="true">
      <canvas ref={skyRef} />
      <canvas ref={starsRef} />
    </div>
  );
};

export default CosmicStarfieldBackground;
