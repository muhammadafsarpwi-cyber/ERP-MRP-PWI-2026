import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Checkbox, ConfigProvider, Form, Input, theme } from 'antd';
import type { InputRef } from 'antd';
import { CaretRightOutlined, LockOutlined, PauseOutlined, UserOutlined, WarningOutlined } from '@ant-design/icons';
import { BARCODE_SCAN_PATH } from '../../utils/barcodeUrl';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { clearSessionStorage } from '../../services/sessionRefresh';
import apiService, { API_BASE_URL } from '../../services/api';
import { partySessionKey } from '../portal/PartyLedgerPortal';
import { prefetchAllLookups } from '../../services/lookupsCache';
import AuthError from '../../components/auth/AuthError';
import { WorkspaceLoader } from '../../components/auth/WorkspaceTransition';
import CosmicStarfieldBackground from '../../components/auth/CosmicStarfieldBackground';
import PasswordField from '../../components/auth/PasswordField';
import ThemeToggle from '../../components/auth/ThemeToggle';
import UserAvatar from '../../components/layout/UserAvatar';
import InstallAppHeaderButton from '../../components/pwa/InstallAppHeaderButton';
import ClassicalMusicControl from '../../components/shared/ClassicalMusicControl';
import { useUserStore } from '../../store/userStore';
import { accentInk, ensureMinContrast, mixHex } from '../../theme/colorUtils';
import { getFirstPermittedRoute } from '../../components/layout/navigationConfig';
import {
  DeviceEnrollment,
  PasskeySession,
  describePasskeyError,
  getDeviceEnrollments,
  getPasskeySupport,
  isPasskeyNotRegistered,
  removeDeviceEnrollment,
  signInWithPasskey,
} from '../../services/authPasskeyService';
import { PasskeyLoginButton, QuickShiftLogin } from './BiometricLogin';
import './auth.css';
import './antigravityLogin.css';

interface LoginFormValues {
  email: string;
  password: string;
  remember?: boolean;
  newPassword?: string;
}

/** Who the login card greets: a live lookup result or the last user of this workstation. */
interface UserPreview {
  identifier: string;
  displayName: string | null;
  avatarUrl: string | null;
  roleLabel: string | null;
}

const LAST_USER_KEY = 'pwi_last_user';
/** Older builds stored only the typed email here. */
const REMEMBERED_EMAIL_KEY = 'pwi_remembered_email';
const PREVIEW_DELAY_MS = 500;
const PORTAL_LOGIN_PATTERN = /^party-[a-f0-9]{20}@portal\.pwi\.invalid$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,64}$/;
/** `passkeyBusy` value for the universal button (cards use their credential id). */
const ANY_PASSKEY = 'any';

const optionalText = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

function readLastUser(): UserPreview | null {
  try {
    const stored = JSON.parse(localStorage.getItem(LAST_USER_KEY) || 'null');
    const identifier = optionalText(stored?.identifier) ?? localStorage.getItem(REMEMBERED_EMAIL_KEY);
    if (!identifier) return null;
    return {
      identifier,
      displayName: optionalText(stored?.displayName),
      avatarUrl: optionalText(stored?.avatarUrl),
      roleLabel: optionalText(stored?.roleLabel),
    };
  } catch {
    return null;
  }
}

function writeLastUser(user: UserPreview | null): void {
  try {
    localStorage.removeItem(REMEMBERED_EMAIL_KEY);
    if (user) localStorage.setItem(LAST_USER_KEY, JSON.stringify(user));
    else localStorage.removeItem(LAST_USER_KEY);
  } catch {
    /* storage is full or blocked; sign-in still works */
  }
}

const sameIdentifier = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const canPreview = (identifier: string) =>
  !PORTAL_LOGIN_PATTERN.test(identifier) && (EMAIL_PATTERN.test(identifier) || USERNAME_PATTERN.test(identifier));

const range = (count: number) => Array.from({ length: count }, (_, i) => i);
const polar = (radius: number, angle: number, ratio = 1) => ({
  x: +(radius * ratio * Math.cos(angle)).toFixed(1),
  y: +(radius * Math.sin(angle)).toFixed(1),
});

/** Steel, PVC and amber fills shared by the four drawings. Colors come from the --pl-* variables. */
const ArtFills = React.memo(() => (
  <svg className="pwi-login-fills" width="0" height="0" aria-hidden="true">
    <defs>
      <linearGradient id="pwi-tube" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="var(--pl-steel-low)" />
        <stop offset="0.28" stopColor="var(--pl-steel-high)" />
        <stop offset="0.6" stopColor="var(--pl-steel-mid)" />
        <stop offset="1" stopColor="var(--pl-steel-low)" />
      </linearGradient>
      <linearGradient id="pwi-jacket" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="var(--pl-pvc-low)" />
        <stop offset="0.26" stopColor="var(--pl-pvc-high)" />
        <stop offset="0.62" stopColor="var(--pl-pvc-low)" />
        <stop offset="1" stopColor="var(--pl-pvc-low)" />
      </linearGradient>
      <linearGradient id="pwi-spiral" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="var(--pl-amber-low)" />
        <stop offset="0.28" stopColor="var(--pl-amber-high)" />
        <stop offset="0.6" stopColor="var(--pl-amber)" />
        <stop offset="1" stopColor="var(--pl-amber-low)" />
      </linearGradient>
      <linearGradient id="pwi-ring" gradientUnits="userSpaceOnUse" x1="84" y1="0" x2="716" y2="0">
        <stop offset="0" stopColor="var(--pl-steel-low)" />
        <stop offset="0.2" stopColor="var(--pl-steel-high)" />
        <stop offset="0.45" stopColor="var(--pl-steel-mid)" />
        <stop offset="0.7" stopColor="var(--pl-steel-high)" />
        <stop offset="1" stopColor="var(--pl-steel-low)" />
      </linearGradient>
      <linearGradient id="pwi-rim" gradientUnits="userSpaceOnUse" x1="150" y1="100" x2="650" y2="700">
        <stop offset="0" stopColor="var(--pl-steel-high)" />
        <stop offset="0.35" stopColor="var(--pl-steel-mid)" />
        <stop offset="0.6" stopColor="var(--pl-steel-high)" />
        <stop offset="1" stopColor="var(--pl-steel-low)" />
      </linearGradient>
    </defs>
  </svg>
));
ArtFills.displayName = 'ArtFills';

/** 36 spokes laced three-cross: each leaves the hub flange 60 degrees away from its rim hole. */
const WHEEL_SPOKES = range(36).map((i) => {
  const rim = (i * 10 * Math.PI) / 180;
  const start = polar(74, rim + ((Math.floor(i / 2) % 2 ? 1 : -1) * Math.PI) / 3);
  const end = polar(306, rim);
  const nipple = { x: end.x + (start.x - end.x) * 0.09, y: end.y + (start.y - end.y) * 0.09 };
  return { start, end, nipple };
});
const spokePath = (from: 'start' | 'nipple') =>
  WHEEL_SPOKES.map((spoke) => `M${spoke[from].x} ${spoke[from].y}L${spoke.end.x} ${spoke.end.y}`).join('');
const SPOKE_LINES = spokePath('start');
const NIPPLE_LINES = spokePath('nipple');

/** Motorcycle wheel: tire, steel rim, tensioned spokes with nipples, and the hub. */
const SpokeWheel = React.memo(() => (
  <svg className="pwi-login-art" viewBox="0 0 800 800" fill="none" aria-hidden="true">
    <circle cx="400" cy="400" r="388" stroke="var(--pl-pvc-low)" strokeWidth="14" strokeDasharray="20 6" />
    <circle cx="400" cy="400" r="362" stroke="var(--pl-pvc-low)" strokeWidth="46" />
    <circle cx="400" cy="400" r="366" stroke="var(--pl-pvc-high)" strokeWidth="5" />
    <circle cx="400" cy="400" r="323" stroke="var(--pl-steel-low)" strokeWidth="36" />
    <circle cx="400" cy="400" r="323" stroke="url(#pwi-rim)" strokeWidth="31" />
    <circle cx="400" cy="400" r="316" stroke="var(--pl-steel-low)" strokeWidth="1.5" />
    <g transform="translate(400 400)" strokeLinecap="round">
      <path d={SPOKE_LINES} stroke="var(--pl-steel-low)" strokeWidth="5.5" />
      <path d={SPOKE_LINES} stroke="var(--pl-steel-high)" strokeWidth="2.5" />
      <path d={NIPPLE_LINES} stroke="var(--pl-amber-low)" strokeWidth="10" />
      <path d={NIPPLE_LINES} stroke="var(--pl-amber)" strokeWidth="6" />
    </g>
    <circle cx="400" cy="400" r="84" fill="url(#pwi-rim)" stroke="var(--pl-steel-low)" strokeWidth="3" />
    <g fill="var(--pl-steel-low)">
      {range(18).map((i) => {
        const hole = polar(74, (i * 20 * Math.PI) / 180);
        return <circle key={i} cx={400 + hole.x} cy={400 + hole.y} r="3.5" />;
      })}
    </g>
    <circle cx="400" cy="400" r="60" fill="var(--pl-steel-mid)" stroke="var(--pl-steel-low)" strokeWidth="3" />
    <circle cx="400" cy="400" r="40" fill="url(#pwi-rim)" stroke="var(--pl-steel-low)" strokeWidth="3" />
    <path
      d="M424 400 412 420.8H388L376 400 388 379.2H412Z"
      fill="var(--pl-steel-high)"
      stroke="var(--pl-steel-low)"
      strokeWidth="3"
    />
    <circle cx="400" cy="400" r="9" fill="var(--pl-steel-low)" />
  </svg>
));
SpokeWheel.displayName = 'SpokeWheel';

/**
 * Side view of a twisted rope along x. Every strand is a helix, cut into short
 * pieces that are painted back to front, so strands really pass over each other.
 */
const twistRope = (rope: {
  from: number;
  to: number;
  core: number;
  strand: number;
  count: number;
  pitch: number;
  /** Outer wires per strand; 0 draws solid strands. */
  wires: number;
}) => {
  const step = 20;
  const point = (x: number, k: number) => {
    const angle = 2 * Math.PI * ((x - rope.from) / rope.pitch + k / rope.count);
    const slope = (-rope.core * 2 * Math.PI * Math.sin(angle)) / rope.pitch;
    const length = Math.hypot(1, slope);
    return { x, y: rope.core * Math.cos(angle), z: Math.sin(angle), nx: -slope / length, ny: 1 / length };
  };
  const line = (points: { x: number; y: number }[]) =>
    `M${points.map(({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}`;
  return range(rope.count)
    .flatMap((k) =>
      range(Math.ceil((rope.to - rope.from) / step)).map((i) => {
        const x = rope.from + i * step;
        const points = [x, x + step / 2, x + step + 1.5].map((at) => point(at, k));
        const wires = range(rope.wires)
          .map((j) => {
            const phase = (at: number) => 2 * Math.PI * (at / 170 + j / rope.wires);
            if (Math.sin(phase(x + step / 2)) < 0) return '';
            return line(
              points.map((p) => {
                const offset = rope.strand * Math.cos(phase(p.x));
                return { x: p.x + p.nx * offset, y: p.y + p.ny * offset };
              }),
            );
          })
          .join('');
        return { key: `${k}-${i}`, z: points[1].z, d: line(points), wires };
      }),
    )
    .filter(({ z }) => z > -0.7)
    .sort((a, b) => a.z - b.z);
};

const TwistedRope = ({ pieces, strand }: { pieces: ReturnType<typeof twistRope>; strand: number }) => (
  <>
    {pieces.map(({ key, d, z, wires }) => (
      <g key={key}>
        <path d={d} stroke="var(--pl-steel-low)" strokeWidth={strand * 2} />
        <path d={d} stroke={z > 0.45 ? 'var(--pl-steel-mid)' : 'var(--pl-steel-shade)'} strokeWidth={strand * 2 - 4} />
        <path d={d} stroke="var(--pl-steel-high)" strokeWidth={strand * 0.7} opacity={Math.max(0.15, z)} />
        {wires && <path d={wires} stroke="var(--pl-steel-low)" strokeWidth="2.5" />}
      </g>
    ))}
  </>
);

/** Body of a cylinder along x, seen slightly from its left end. */
const tubePath = (from: number, to: number, radius: number) => {
  const rx = radius * 0.36;
  return `M${from} ${-radius}H${to}A${rx} ${radius} 0 0 1 ${to} ${radius}H${from}A${rx} ${radius} 0 0 1 ${from} ${-radius}Z`;
};

const CABLE_CORE = twistRope({ from: 0, to: 220, core: 32, strand: 17, count: 6, pitch: 250, wires: 0 });
const SPIRAL_TURNS = range(8).map((i) => {
  const x = 318 + i * 24;
  return `M${x} -92A33 92 0 0 1 ${x + 12} 92H${x + 31}A33 92 0 0 0 ${x + 19} -92Z`;
});

/** Control cable cut back in steps: PVC jacket, spiral armor, liner, stranded steel core. */
const CableCutaway = React.memo(() => (
  <svg className="pwi-login-art" viewBox="0 0 800 800" fill="none" aria-hidden="true">
    <g transform="translate(66 548) rotate(-24)" strokeLinejoin="round">
      <path d={tubePath(500, 730, 124)} fill="url(#pwi-jacket)" stroke="var(--pl-pvc-low)" strokeWidth="3" />
      <ellipse cx="500" rx="44.6" ry="124" fill="var(--pl-pvc-high)" stroke="var(--pl-pvc-low)" strokeWidth="3" />
      <path d={tubePath(306, 500, 92)} fill="var(--pl-steel-low)" />
      {SPIRAL_TURNS.map((d) => (
        <path key={d} d={d} fill="url(#pwi-spiral)" stroke="var(--pl-amber-low)" strokeWidth="1.5" />
      ))}
      <ellipse cx="306" rx="33" ry="92" fill="var(--pl-steel-mid)" stroke="var(--pl-steel-low)" strokeWidth="3" />
      <path d={tubePath(176, 306, 66)} fill="url(#pwi-tube)" stroke="var(--pl-steel-low)" strokeWidth="2.5" />
      <ellipse cx="176" rx="23.8" ry="66" fill="var(--pl-steel-high)" stroke="var(--pl-steel-low)" strokeWidth="2.5" />
      <ellipse cx="176" rx="18.7" ry="52" fill="var(--pl-steel-low)" />
      <TwistedRope pieces={CABLE_CORE.filter(({ d }) => Number(d.slice(1).split(' ')[0]) < 176)} strand={17} />
      <StrandFace core={32} strand={17} wires={0} />
    </g>
  </svg>
));
CableCutaway.displayName = 'CableCutaway';

/** Laid coil of drawn wire: rings stacked bottom to top, three deep. */
const COIL_RINGS = range(13).flatMap((layer) =>
  [214, 246, 278, 310].map((rx) => ({ key: `${layer}-${rx}`, rx, cy: 610 - layer * 21 })),
);
const COIL_STRAPS = [28, 92, 156].map((degrees) => {
  const angle = (degrees * Math.PI) / 180;
  const x = (radius: number) => (400 + radius * Math.cos(angle)).toFixed(1);
  const y = (radius: number, cy: number) => (cy + radius * 0.36 * Math.sin(angle)).toFixed(1);
  return `M${x(202)} ${y(202, 358)}L${x(322)} ${y(322, 358)}L${x(322)} ${y(322, 612)}`;
});
/** Drawn strands leaving the back of the coil. */
const DRAWN_STRANDS = [0, 1, 2].map((i) => `M400 ${246 + i * 12}C560 ${246 + i * 12} 660 ${214 + i * 24} 790 ${120 + i * 40}`);

const WireCoil = React.memo(() => (
  <svg className="pwi-login-art" viewBox="0 0 800 800" fill="none" aria-hidden="true">
    {DRAWN_STRANDS.map((d) => (
      <g key={d} strokeLinecap="round">
        <path d={d} stroke="var(--pl-steel-low)" strokeWidth="11" />
        <path d={d} stroke="var(--pl-steel-mid)" strokeWidth="7" />
        <path d={d} stroke="var(--pl-steel-high)" strokeWidth="2.5" />
      </g>
    ))}
    {COIL_RINGS.map(({ key, rx, cy }) => (
      <g key={key}>
        <ellipse cx="400" cy={cy} rx={rx} ry={rx * 0.36} stroke="var(--pl-steel-low)" strokeWidth="22" />
        <ellipse cx="400" cy={cy} rx={rx} ry={rx * 0.36} stroke="url(#pwi-ring)" strokeWidth="17" />
      </g>
    ))}
    <g strokeLinejoin="round">
      {COIL_STRAPS.map((d) => (
        <g key={d}>
          <path d={d} stroke="var(--pl-amber-low)" strokeWidth="24" />
          <path d={d} stroke="var(--pl-amber)" strokeWidth="19" />
        </g>
      ))}
    </g>
  </svg>
));
WireCoil.displayName = 'WireCoil';

/** Cut end of a rope at x = 0: a center strand and six around it, each of one or seven wires. */
function StrandFace({ core, strand, wires }: { core: number; strand: number; wires: number }) {
  const strands = [{ x: 0, y: 0 }, ...range(6).map((k) => polar(core, Math.PI / 2 - (k * Math.PI) / 3, 0.36))];
  const wire = strand / 3;
  return (
    <>
      {strands.map(({ x, y }, k) => (
        <g key={k} stroke="var(--pl-steel-low)" strokeWidth="2">
          <ellipse
            cx={x}
            cy={y}
            rx={strand * 0.36}
            ry={strand}
            fill={wires ? 'var(--pl-steel-low)' : k ? 'var(--pl-steel-high)' : 'var(--pl-amber)'}
          />
          {wires > 0 &&
            [{ x: 0, y: 0 }, ...range(wires).map((j) => polar(wire * 2, (j * 2 * Math.PI) / wires, 0.36))].map(
              (at, j) => (
                <ellipse
                  key={j}
                  cx={x + at.x}
                  cy={y + at.y}
                  rx={wire * 0.36}
                  ry={wire}
                  strokeWidth="1"
                  fill={k ? 'var(--pl-steel-high)' : 'var(--pl-amber)'}
                />
              ),
            )}
        </g>
      ))}
    </>
  );
}

const INNER_ROPE = twistRope({ from: 0, to: 740, core: 88, strand: 46, count: 6, pitch: 640, wires: 6 });

/** 7x7 inner wire: seven strands of seven wires, with the center strand picked out at the cut end. */
const InnerWire = React.memo(() => (
  <svg className="pwi-login-art" viewBox="0 0 800 800" fill="none" aria-hidden="true">
    <clipPath id="pwi-rope-end">
      <path d={tubePath(0, 690, 136)} />
    </clipPath>
    <g transform="translate(90 540) rotate(-24)">
      <g clipPath="url(#pwi-rope-end)">
        <TwistedRope pieces={INNER_ROPE} strand={46} />
      </g>
      <StrandFace core={88} strand={46} wires={6} />
    </g>
  </svg>
));
InnerWire.displayName = 'InnerWire';

/**
 * Gear outline of the PWI logo, centered on 0,0. Like the logo, its teeth start
 * large at the lower left and shrink clockwise until they meet the first one.
 */
const GEAR_OUTLINE = (() => {
  const teeth = 32;
  const firstAngle = 128;
  const points: string[] = [];
  const add = (radius: number, degrees: number) => {
    const { x, y } = polar(radius, (degrees * Math.PI) / 180);
    points.push(`${x} ${y}`);
  };
  let angle = firstAngle;
  range(teeth).forEach((i) => {
    // The last tooth takes what is left, so the outline always closes.
    const pitch = i === teeth - 1 ? firstAngle + 360 - angle : 22.2 * 0.95 ** i;
    const half = pitch / 2;
    const depth = 5 + pitch * 1.75;
    const root = 164 - depth;
    const roundness = Math.min((half * Math.PI * root) / 360, depth * 0.6);
    range(5).forEach((k) => add(164, angle + (half * k) / 4));
    range(9).forEach((k) => {
      const turn = (Math.PI * k) / 8;
      add(root + roundness * (1 - Math.sin(turn)), angle + half + (half * (1 - Math.cos(turn))) / 2);
    });
    angle += pitch;
  });
  return `M${points.join('L')}Z`;
})();
/** Thickness of the gear: copies of the outline stepped away from the light, back to front. */
const GEAR_EDGE = [
  [7.5, 9],
  [5, 6],
  [2.5, 3],
];

/**
 * The PWI logo as a machined steel gear, lit from the top left. The toothed
 * wheel turns; the plate, hub, highlights and lettering stay still, so the
 * light never turns with it.
 */
export const GearEmblem = React.memo(() => (
  <svg className="erp-brand-mark pwi-login-emblem" viewBox="-222 -222 444 404" aria-hidden="true">
    <defs>
      <path id="pwi-gear" d={GEAR_OUTLINE} />
      {/* Longer than the name on both sides, so no letter falls off the end. */}
      <path id="pwi-emblem-arc" d="M-167.3 60.9A178 178 0 1 1 167.3 60.9" />
      <mask id="pwi-emblem-reveal" maskUnits="userSpaceOnUse" x="-222" y="-222" width="444" height="404">
        <path className="pwi-login-emblem-sweep" d="M-180.4 65.7A192 192 0 1 1 180.4 65.7" pathLength={1} />
      </mask>
      <radialGradient id="pwi-gear-face" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="164">
        <stop offset="0.7" stopColor="var(--pl-steel-shade)" />
        <stop offset="0.86" stopColor="var(--pl-steel-mid)" />
        <stop offset="1" stopColor="var(--pl-steel-mid)" />
      </radialGradient>
      <linearGradient id="pwi-gear-plate" gradientUnits="userSpaceOnUse" x1="-84" y1="-84" x2="84" y2="84">
        <stop offset="0" stopColor="var(--pl-steel-high)" />
        <stop offset="0.38" stopColor="var(--pl-steel-mid)" />
        <stop offset="0.56" stopColor="var(--pl-steel-high)" />
        <stop offset="0.74" stopColor="var(--pl-steel-shade)" />
        <stop offset="1" stopColor="var(--pl-steel-low)" />
      </linearGradient>
      <linearGradient id="pwi-gear-bore" gradientUnits="userSpaceOnUse" x1="-54" y1="-54" x2="54" y2="54">
        <stop offset="0" stopColor="var(--pl-steel-low)" />
        <stop offset="0.5" stopColor="var(--pl-steel-shade)" />
        <stop offset="1" stopColor="var(--pl-steel-high)" />
      </linearGradient>
      <radialGradient id="pwi-gear-depth" gradientUnits="userSpaceOnUse" cx="12" cy="15" r="84">
        <stop offset="0.55" stopColor="var(--pl-black)" stopOpacity="0" />
        <stop offset="1" stopColor="var(--pl-black)" stopOpacity="0.6" />
      </radialGradient>
    </defs>

    <g className="pwi-login-emblem-solid">
      <g transform="translate(11 14)" fill="var(--pl-black)" opacity="0.22">
        <use href="#pwi-gear" className="pwi-login-emblem-turn" />
      </g>
      {GEAR_EDGE.map(([x, y]) => (
        <g key={x} transform={`translate(${x} ${y})`} fill="var(--pl-steel-low)">
          <use href="#pwi-gear" className="pwi-login-emblem-turn" />
        </g>
      ))}
      <g transform="translate(-2.5 -3)" fill="var(--pl-steel-high)">
        <use href="#pwi-gear" className="pwi-login-emblem-turn" />
      </g>
      <use href="#pwi-gear" className="pwi-login-emblem-turn" fill="url(#pwi-gear-face)" />
    </g>
    <g className="pwi-login-emblem-turn">
      <path className="pwi-login-emblem-line" d={GEAR_OUTLINE} pathLength={1} />
    </g>

    <g className="pwi-login-emblem-solid">
      <circle cx="2" cy="3" r="116" fill="var(--pl-steel-low)" />
      <circle r="114" fill="url(#pwi-gear-plate)" />
      <circle r="111" fill="none" stroke="var(--pl-steel-high)" strokeWidth="2.5" opacity="0.8" />
      <circle r="92" fill="none" stroke="var(--pl-steel-low)" strokeWidth="2" opacity="0.45" />
      <path
        d="M-98.7 -26.4A102 102 0 0 1 -26.4 -98.5"
        fill="none"
        stroke="var(--pl-white)"
        strokeWidth="9"
        strokeLinecap="round"
        opacity="0.8"
      />
      <circle r="76" fill="url(#pwi-gear-bore)" />
      <circle r="67" fill="var(--pl-soft)" />
      <circle r="67" fill="url(#pwi-gear-depth)" />
    </g>

    <g className="pwi-login-emblem-pwi" textAnchor="middle">
      <text x="2.5" y="23" fill="var(--pl-black)" opacity="0.35">
        PWI
      </text>
      <text y="20">PWI</text>
    </g>
    <g mask="url(#pwi-emblem-reveal)">
      <text className="pwi-login-emblem-name" textAnchor="middle">
        <textPath href="#pwi-emblem-arc" startOffset="50%">
          Pakistan Wire Industries
        </textPath>
      </text>
    </g>
  </svg>
));
GearEmblem.displayName = 'GearEmblem';

const DIVISIONS = [
  {
    title: 'Spoke Division',
    label: 'Spoke',
    route: ['Straightener', 'Swagging', 'Spoke', 'Spoke Plating', 'Spoke Packing'],
    Art: SpokeWheel,
  },
  {
    title: 'Control Cable Division',
    label: 'Control Cable',
    route: ['Flattening', 'Spiral', 'PVC', 'Packing', 'Cutting & Packing'],
    Art: CableCutaway,
  },
  {
    title: 'Main Division E-51',
    label: 'Main E-51',
    route: ['Core Manufacturing & Quality Operations'],
    Art: WireCoil,
  },
  { title: 'NB Division', label: 'NB', route: ['Specialized Production & Assembly'], Art: InnerWire },
];
const DIVISION_SLIDE_MS = 7000;

/** Auto-advancing tour of the divisions; pauses on hover, on request and for reduced motion. */
const DivisionShowcase = React.memo(() => {
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false,
  );
  const [hovered, setHovered] = useState(false);
  const running = !paused && !hovered;

  useEffect(() => {
    if (!running) return undefined;
    const timer = window.setTimeout(() => setActive((active + 1) % DIVISIONS.length), DIVISION_SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [running, active]);

  return (
    <section
      className="pwi-login-showcase"
      aria-roledescription="carousel"
      aria-label="Manufacturing divisions"
      style={{ '--pl-slide-time': `${DIVISION_SLIDE_MS}ms` } as React.CSSProperties}
      onPointerEnter={(e) => e.pointerType === 'mouse' && setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <div className="pwi-login-slides">
        {DIVISIONS.map(({ title, route, Art }, i) => (
          <article
            key={title}
            className={`pwi-login-slide${i === active ? ' is-active' : ''}`}
            aria-hidden={i !== active}
          >
            <Art />
            <h2>
              <span className="pwi-login-slide-no">0{i + 1}</span> {title}
            </h2>
            <ol>
              {route.map((stage) => (
                <li key={stage}>
                  <span>{stage}</span>
                </li>
              ))}
            </ol>
          </article>
        ))}
      </div>

      <div className="pwi-login-slide-nav">
        {DIVISIONS.map(({ title, label }, i) => (
          <button
            key={title}
            type="button"
            className={i === active ? 'is-active' : undefined}
            aria-current={i === active}
            aria-label={`Show ${title}`}
            onClick={() => setActive(i)}
          >
            <span className="pwi-login-slide-track">
              {i === active && <span className={running ? 'is-running' : undefined} />}
            </span>
            {label}
          </button>
        ))}
        <button
          type="button"
          className="pwi-login-slide-pause"
          aria-label={paused ? 'Play slideshow' : 'Pause slideshow'}
          onClick={() => setPaused(!paused)}
        >
          {paused ? <CaretRightOutlined /> : <PauseOutlined />}
        </button>
      </div>
    </section>
  );
});
DivisionShowcase.displayName = 'DivisionShowcase';

/** English steel-blue: Ant Design's blue, dulled with its secondary text grey. */
const { blue7, colorWhite, colorTextBase } = theme.getDesignToken();
export const STEEL_BLUE = mixHex(blue7, mixHex(colorWhite, colorTextBase, 0.65), 0.6);

/**
 * The login page always uses steel-blue, whatever accent the user picked for
 * the ERP. Light or Dark still comes from the active theme; on dark surfaces
 * the blue is lightened until it reads clearly.
 */
const Login: React.FC = () => {
  const { token } = theme.useToken();
  const steelTheme = useMemo(() => {
    const colorPrimary = ensureMinContrast(STEEL_BLUE, token.colorBgContainer, 5.5);
    return {
      token: { colorPrimary, colorInfo: colorPrimary, colorLink: colorPrimary },
      components: { Input: { activeBorderColor: colorPrimary, hoverBorderColor: colorPrimary } },
    };
  }, [token.colorBgContainer]);
  return (
    <ConfigProvider theme={steelTheme}>
      <LoginScreen />
    </ConfigProvider>
  );
};

const LoginScreen: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [verifiedDestination, setVerifiedDestination] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [passkeySupport] = useState(getPasskeySupport);
  const [enrollments, setEnrollments] = useState<DeviceEnrollment[]>(getDeviceEnrollments);
  const [passkeyBusy, setPasskeyBusy] = useState<string | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [capsLockActive, setCapsLockActive] = useState(false);
  const [systemTime, setSystemTime] = useState('');
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);

  const { token } = theme.useToken();
  const [form] = Form.useForm<LoginFormValues>();
  const emailRef = useRef<InputRef>(null);

  const [lastUser] = useState(readLastUser);
  const [preview, setPreview] = useState<UserPreview | null>(lastUser?.displayName ? lastUser : null);
  const previewCache = useRef(new Map<string, Promise<UserPreview | null>>());
  const previewTimer = useRef<number>();
  /** The identifier on screen; answers for any other one are dropped. */
  const previewTarget = useRef('');

  const loadPreview = useCallback(async (value: string) => {
    window.clearTimeout(previewTimer.current);
    const identifier = value.trim().toLowerCase();
    previewTarget.current = identifier;
    if (!canPreview(identifier)) {
      setPreview(null);
      return;
    }
    let lookup = previewCache.current.get(identifier);
    if (!lookup) {
      // Plain axios: the shared client would refresh a leftover token first and reload this page.
      lookup = axios
        .get<{ found: boolean; displayName?: string; avatarUrl?: string; roleLabel?: string }>(
          `${API_BASE_URL}/auth/login-preview`,
          { params: { identifier } },
        )
        .then(({ data }) => {
          if (!data.found || !data.displayName) return null;
          const known = lastUser && sameIdentifier(lastUser.identifier, identifier) ? lastUser : null;
          return {
            identifier,
            displayName: data.displayName,
            avatarUrl: data.avatarUrl ?? known?.avatarUrl ?? null,
            roleLabel: data.roleLabel ?? null,
          };
        });
      previewCache.current.set(identifier, lookup);
    }
    try {
      const found = await lookup;
      if (previewTarget.current === identifier) setPreview(found);
    } catch {
      // The greeting is optional: stay quiet and allow a later retry.
      previewCache.current.delete(identifier);
    }
  }, [lastUser]);

  useEffect(() => () => window.clearTimeout(previewTimer.current), []);

  const navigate = useNavigate();
  useEffect(() => {
    if (!verifiedDestination) return;
    const timer = window.setTimeout(() => {
      navigate(verifiedDestination, {
        replace: true,
        state: verifiedDestination === '/dashboard' ? { openingWorkspace: true } : null,
      });
    }, 420);
    return () => window.clearTimeout(timer);
  }, [navigate, verifiedDestination]);
  const location = useLocation();
  const from = (location.state as { from?: { pathname?: string; search?: string; hash?: string } } | null)?.from;
  const [activate, setActivate] = useState(false);
  const redirect = new URLSearchParams(location.search).get('redirect');
  // Allow only the local scanner path. Keep the original encoded query intact.
  const scanReturn = redirect?.split(/[?#]/, 1)[0] === BARCODE_SCAN_PATH
    ? redirect
    : from?.pathname === BARCODE_SCAN_PATH
      ? BARCODE_SCAN_PATH + (from.search || '') + (from.hash || '')
      : undefined;
  const [redirecting] = useState(() => {
    const token = localStorage.getItem('token');
    const stored = localStorage.getItem('erp_user');
    if (token && stored) {
      try {
        const u = JSON.parse(stored);
        if (u.email === 'admin@pwi.com.pk') {
          localStorage.removeItem('token');
          localStorage.removeItem('erp_user');
          return false;
        }
      } catch {
        /* ignore */
      }
      return true;
    }
    return false;
  });

  // Live enterprise PKT clock
  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setSystemTime(
        now.toLocaleTimeString('en-US', {
          hour12: false,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          timeZone: 'Asia/Karachi',
        }) + ' PKT',
      );
    };
    updateTime();
    const timer = setInterval(updateTime, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    document.title =
      'Manufacturing & Operations Platform | Pakistan Wire Industries (Pvt.) LTD.';

    // If starting a fresh session without passing the Welcome screen first, redirect to Welcome (/)
    if (process.env.NODE_ENV !== 'test') {
      try {
        const welcomePassed = sessionStorage.getItem('pwi_welcome_passed');
        if (!welcomePassed && !scanReturn && redirect?.split('?')[0] !== '/portal/ledger') {
          navigate('/', { replace: true });
          return;
        }
      } catch {
        /* ignore */
      }
    }

    if (redirecting) {
      navigate(scanReturn ?? '/dashboard', { replace: true });
    } else if (process.env.NODE_ENV !== 'test') {
      // Pre-warm backend container and reflect real health status
      apiService
        .get('/health')
        .then(() => setServerOnline(true))
        .catch(() => setServerOnline(false));
    }
  }, [redirecting, navigate, scanReturn, redirect]);

  // A returning user only needs the password; refresh their name and photo quietly.
  useEffect(() => {
    if (redirecting || !lastUser) return;
    void loadPreview(lastUser.identifier);
    if (!passkeySupport.supported || getDeviceEnrollments().length === 0) {
      form.getFieldInstance('password')?.focus?.();
    }
  }, [redirecting, lastUser, loadPreview, form, passkeySupport.supported]);

  const onValuesChange = (changed: Partial<LoginFormValues>) => {
    if (!('email' in changed)) return;
    const email = changed.email || '';
    setActivate(false);
    previewTarget.current = '';
    setPreview((current) => (current && sameIdentifier(current.identifier, email) ? current : null));
    window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => void loadPreview(email), PREVIEW_DELAY_MS);
  };

  const switchAccount = () => {
    window.clearTimeout(previewTimer.current);
    previewTarget.current = '';
    writeLastUser(null);
    setPreview(null);
    setActivate(false);
    setError(null);
    form.setFields([
      { name: 'email', value: '', errors: [] },
      { name: 'password', value: '', errors: [] },
      { name: 'newPassword', value: '', errors: [] },
    ]);
    emailRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.getModifierState && e.getModifierState('CapsLock')) {
      setCapsLockActive(true);
    } else {
      setCapsLockActive(false);
    }
  };

  /** Shows the cooldown banner when the server has paused logins; true when it did. */
  const showCooldown = (err: any): boolean => {
    const seconds = Number(err.response?.data?.retryAfterSeconds);
    if (err.response?.status !== 429 || !(seconds > 0)) return false;
    setCooldownUntil(Date.now() + seconds * 1000);
    return true;
  };

  /** Shared by password and fingerprint login, so both open the same session. */
  const completeSignIn = (session: PasskeySession, typedIdentifier?: string, roleName?: string | null) => {
    // Never let a previous user's tokens outlive a switch on a shared phone.
    sessionStorage.removeItem(partySessionKey);
    localStorage.removeItem('access_token');
    localStorage.removeItem('refresh_token');
    localStorage.setItem('token', session.token);
    if (session.refreshToken) {
      localStorage.setItem('refresh_token', session.refreshToken);
    }
    apiService.markSessionActive();

    const activeUser = session.user;
    if (activeUser) {
      localStorage.setItem('erp_user', JSON.stringify(activeUser));
      localStorage.setItem('erp_permissions_ts', Date.now().toString());
      useUserStore.getState().setUser(activeUser);
    }

    const identifier = typedIdentifier || activeUser?.email;
    const greeted = preview && identifier && sameIdentifier(preview.identifier, identifier) ? preview : null;
    writeLastUser(
      identifier && form.getFieldValue('remember')
        ? {
            identifier,
            displayName: optionalText(activeUser?.displayName),
            avatarUrl: optionalText(activeUser?.avatarUrl),
            roleLabel: roleName ?? greeted?.roleLabel ?? null,
          }
        : null,
    );

    void prefetchAllLookups(true);

    const userPerms: string[] = Array.isArray(activeUser?.permissions) ? activeUser.permissions : [];
    const fallbackRoute = getFirstPermittedRoute((code) => userPerms.includes(code));
    const path = from?.pathname;
    const destination = scanReturn ?? (
      path && path.startsWith('/') && !path.startsWith('//') && path !== '/login' && !path.startsWith('/forgot')
        ? path
        : fallbackRoute
    );
    setVerifiedDestination(destination);
  };

  const onPasskeySignIn = async (enrollment?: DeviceEnrollment) => {
    if (loading || passkeyBusy) return;
    setPasskeyBusy(enrollment?.credentialId ?? ANY_PASSKEY);
    setError(null);
    setQuickError(null);
    try {
      completeSignIn(await signInWithPasskey(enrollment), undefined, enrollment?.roleName);
    } catch (err: any) {
      if (showCooldown(err)) return;
      let showInForm = !enrollment;
      if (enrollment && isPasskeyNotRegistered(err)) {
        removeDeviceEnrollment(enrollment.credentialId);
        const remaining = getDeviceEnrollments();
        setEnrollments(remaining);
        showInForm = remaining.length === 0; // the card section is gone
      }
      (showInForm ? setError : setQuickError)(describePasskeyError(err));
    } finally {
      setPasskeyBusy(null);
    }
  };

  const onFinish = async (values: LoginFormValues) => {
    setLoading(true);
    setError(null);
    setQuickError(null);

    const emailInput = (values.email || '').trim();

    try {
      if (PORTAL_LOGIN_PATTERN.test(emailInput)) {
        const { data } = await axios.post<{ session?: string; changeRequired?: boolean }>(API_BASE_URL + '/portal/login', {
          email: emailInput, password: values.password, newPassword: activate ? values.newPassword : undefined,
        });
        if (data.changeRequired) {
          setActivate(true);
          return;
        }
        if (!data.session) throw new Error('Missing portal session');
        clearSessionStorage();
        useUserStore.getState().clearUser();
        sessionStorage.setItem(partySessionKey, data.session);
        sessionStorage.setItem(partySessionKey + '_until', String(Date.now() + 30 * 60_000));
        const destination = scanReturn || (redirect?.split('?')[0] === '/portal/ledger' ? redirect : '');
        const query = destination ? new URL(destination, window.location.origin).search : '';
        navigate('/portal/ledger' + query, { replace: true });
        return;
      }
      const response = await apiService.post<PasskeySession>('/auth/login', {
        email: emailInput,
        password: values.password,
      });

      completeSignIn(response, emailInput);
    } catch (err: any) {
      if (showCooldown(err)) return;
      const status = err.response?.status;
      if (status === 401) {
        setError('Sign-in failed. Check your credentials or request a new temporary password.');
      } else if (status === 403) {
        setError('Security restriction: Account deactivated. Contact System Administrator.');
      } else if (status === 0 || !err.response || err.message?.includes('Network Error')) {
        setError('Unable to reach the ERP server. Please check your connection and try again.');
      } else {
        const serverMessage = err.response?.data?.message || err.response?.data?.error;
        setError(serverMessage || 'System authentication failed. Please verify your credentials.');
      }
    } finally {
      setLoading(false);
    }
  };

  if (redirecting) {
    return null;
  }

  // The one-second clock above re-renders this screen, which drives the countdown.
  const cooldownSeconds = Math.ceil((cooldownUntil - Date.now()) / 1000);
  const showQuickShift = passkeySupport.supported && enrollments.length > 0;
  const busy = loading || passkeyBusy !== null || Boolean(verifiedDestination);
  const serverStatus =
    serverOnline === null ? 'Checking server' : serverOnline ? 'Server online' : 'Server not responding';

  // The stylesheet reads only these, so every palette (Light, Dark, Crystal, Studio) applies.
  const tokenVars = {
    '--pl-surface': token.colorBgContainer,
    '--pl-ink': token.colorText,
    '--pl-ink-soft': token.colorTextSecondary,
    '--pl-line': token.colorBorder,
    '--pl-fill-hover': token.colorFillSecondary,
    '--pl-accent': token.colorPrimary,
    '--pl-crystal': token.cyan5,
    '--pl-crystal-blue': token.blue6,
    '--pl-layout': token.colorBgLayout,
    '--pl-link': token.colorLink,
    '--pl-on-accent': accentInk(token.colorPrimary),
    '--pl-accent-bg': token.colorPrimaryBg,
    '--pl-warning': token.colorWarning,
    '--pl-error': token.colorError,
    // Ant Design's default base text is true black; the active palette's flips in Dark.
    '--pl-black': colorTextBase,
    '--pl-white': token.colorWhite,
    '--pl-status':
      serverOnline === null ? token.colorTextSecondary : serverOnline ? token.colorSuccess : token.colorError,
    // Shared controls on this page (header buttons, error panel) read the app accent.
    '--theme-accent': token.colorPrimary,
    '--theme-accent-hover': token.colorPrimaryHover,
    '--theme-accent-active': token.colorPrimaryActive,
    '--theme-accent-soft': token.colorPrimaryBg,
    '--theme-accent-ring': token.colorPrimaryBorder,
    '--theme-on-accent': accentInk(token.colorPrimary),
    fontFamily: token.fontFamily,
  } as React.CSSProperties;

  return (
    <div className="pwi-login" style={tokenVars}>
      <ArtFills />
      <CosmicStarfieldBackground />

      <aside className="pwi-login-brand-panel" aria-label="Pakistan Wire Industries (Pvt.) Ltd">
        <div className="erp-auth-panel-brand pwi-login-brand" data-testid="login-organization">
          <GearEmblem />
          <div>
            <p className="pwi-login-company">Pakistan Wire Industries (Pvt.) Ltd</p>
            <p className="pwi-login-scope" data-testid="login-core-tagline">
              Enterprise Resource Planning
            </p>
          </div>
        </div>

        <DivisionShowcase />

        <p className="pwi-login-status">
          <span className="pwi-login-status-dot" aria-hidden="true" />
          <span role="status">{serverStatus}</span>
          <span className="pwi-login-clock">{systemTime}</span>
        </p>
      </aside>

      <main className="pwi-login-main">
        <div className="pwi-login-tools">
          <InstallAppHeaderButton variant="ribbon" />
          <ThemeToggle />
          <ClassicalMusicControl hideSettingsLink />
        </div>

        <section className={`pwi-login-card${verifiedDestination ? ' is-verified' : ''}`} aria-labelledby="login-heading" data-testid="pwi-login-card">
          <span className="pwi-login-card-beam" aria-hidden="true" />
          <header className="pwi-login-head" aria-live="polite">
            <div key={preview?.identifier ?? 'guest'} className="pwi-login-user">
              <span className="pwi-login-medallion">
                {preview ? (
                  <UserAvatar avatarUrl={preview.avatarUrl} displayName={preview.displayName} size={60} />
                ) : (
                  <LockOutlined />
                )}
              </span>
              {preview?.displayName ? (
                <h1 id="login-heading">
                  <span className="pwi-login-greeting">Welcome back,</span>{' '}
                  <span
                    className="pwi-login-name"
                    title={preview.displayName}
                    style={{ '--pl-name-length': preview.displayName.length } as React.CSSProperties}
                  >
                    {preview.displayName}
                  </span>
                </h1>
              ) : (
                <h1 id="login-heading">Welcome</h1>
              )}
              <p>Sign in to continue to PWI ERP</p>
              {preview && (
                <div className="pwi-login-user-meta" data-testid="login-user-preview">
                  {preview.roleLabel && <span className="pwi-login-role">{preview.roleLabel}</span>}
                  <Button type="link" size="small" onClick={switchAccount} disabled={busy}>
                    Switch account
                  </Button>
                </div>
              )}
            </div>
          </header>

          {cooldownSeconds > 0 && (
            <Alert
              role="alert"
              type="error"
              showIcon
              message="Too many failed login attempts"
              description={`Please wait ${Math.floor(cooldownSeconds / 60)}:${String(cooldownSeconds % 60).padStart(2, '0')} before trying again.`}
              style={{ marginBottom: 20 }}
              data-testid="login-cooldown"
            />
          )}

          {showQuickShift && (
            <QuickShiftLogin
              enrollments={enrollments}
              busyId={passkeyBusy}
              disabled={busy}
              error={quickError}
              onSelect={onPasskeySignIn}
            />
          )}

          <AuthError message={error} onClose={() => setError(null)} />

          <Form
            form={form}
            name="login"
            onValuesChange={onValuesChange}
            onFinish={onFinish}
            layout="vertical"
            initialValues={{ email: lastUser?.identifier ?? '', remember: true }}
            requiredMark={false}
            disabled={busy}
            onKeyDown={handleKeyDown}
          >
            <Form.Item
              name="email"
              label="Email or username"
              rules={[
                { required: true, message: 'Operator credentials required' },
                {
                  validator: (_, value) => {
                    const trimmed = (value || '').trim();
                    if (!trimmed) return Promise.resolve();
                    if (EMAIL_PATTERN.test(trimmed) || USERNAME_PATTERN.test(trimmed)) {
                      return Promise.resolve();
                    }
                    return Promise.reject(new Error('Enter a valid email address or username'));
                  },
                },
              ]}
            >
              <Input
                ref={emailRef}
                prefix={<UserOutlined className="erp-field-icon" />}
                placeholder="name@pwi.com.pk or username"
                size="large"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus={!showQuickShift && !lastUser} // keep the phone keyboard off the quick cards
                onBlur={(e) => void loadPreview(e.target.value)}
                className="pwi-login-input"
              />
            </Form.Item>

            <PasswordField
              name="password"
              label="Password"
              placeholder="Enter your password"
              autoComplete="current-password"
              className="pwi-login-input"
              extra={
                capsLockActive ? (
                  <span className="pwi-login-caps" role="alert">
                    <WarningOutlined /> Caps Lock is on
                  </span>
                ) : undefined
              }
              rules={[{ required: true, message: 'Security key required' }]}
            />

            {activate && (
              <PasswordField
                name="newPassword"
                label="Choose your portal password"
                autoComplete="new-password"
                className="pwi-login-input"
                placeholder="At least 12 characters"
                extra="Your temporary password must be replaced before you can view the statement."
                rules={[{ required: true, min: 12, message: 'Enter at least 12 characters.' }]}
              />
            )}

            <div className="pwi-login-options">
              <Form.Item name="remember" valuePropName="checked" noStyle>
                <Checkbox>Remember me</Checkbox>
              </Form.Item>
              <Link to="/forgot-password">Forgot password?</Link>
            </div>

            <Button className="pwi-login-submit" htmlType="submit" block loading={loading}>
              {verifiedDestination ? 'Signed in' : loading ? 'Signing in' : activate ? 'Save password and sign in' : 'Sign in'}
            </Button>

            <PasskeyLoginButton
              support={passkeySupport}
              loading={passkeyBusy === ANY_PASSKEY}
              disabled={busy}
              onClick={() => onPasskeySignIn()}
            />
          </Form>
        </section>
        {verifiedDestination === '/dashboard' && <WorkspaceLoader verifying />}

        <Link className="pwi-login-back" to="/">
          Back to the welcome screen
        </Link>
      </main>
    </div>
  );
};

export default Login;
