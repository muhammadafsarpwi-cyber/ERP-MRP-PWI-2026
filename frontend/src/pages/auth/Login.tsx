import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Input, Checkbox, theme } from 'antd';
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
import PasswordField from '../../components/auth/PasswordField';
import ThemeToggle from '../../components/auth/ThemeToggle';
import UserAvatar from '../../components/layout/UserAvatar';
import InstallAppHeaderButton from '../../components/pwa/InstallAppHeaderButton';
import ClassicalMusicControl from '../../components/shared/ClassicalMusicControl';
import { useCompanyWelcomeConfig } from '../../store/companyWelcomeStore';
import { useUserStore } from '../../store/userStore';
import { accentInk } from '../../theme/colorUtils';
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

/** A 36-spoke wheel laced three-cross, drawn the way the finished spokes are used. */
const WHEEL_SPOKES = Array.from({ length: 36 }, (_, i) => {
  const rim = (i * 10 * Math.PI) / 180;
  const hub = rim + ((Math.floor(i / 2) % 2 ? 1 : -1) * Math.PI) / 3;
  const at = (radius: number, angle: number) => ({
    x: 400 + radius * Math.cos(angle),
    y: 400 + radius * Math.sin(angle),
  });
  const start = at(50, hub);
  const end = at(362, rim);
  const nipple = { x: end.x + (start.x - end.x) * 0.05, y: end.y + (start.y - end.y) * 0.05 };
  return { start, end, nipple };
});

const SpokeWheel = React.memo(() => (
  <svg className="pwi-login-art" viewBox="0 0 800 800" fill="none" stroke="currentColor" aria-hidden="true">
    <circle cx="400" cy="400" r="392" strokeWidth="5" />
    <circle cx="400" cy="400" r="364" strokeWidth="2" className="is-lit" />
    {WHEEL_SPOKES.map(({ start, end }, i) => (
      <line key={i} x1={start.x} y1={start.y} x2={end.x} y2={end.y} strokeWidth="1.6" />
    ))}
    <g className="is-lit" strokeWidth="5">
      {WHEEL_SPOKES.map(({ end, nipple }, i) => (
        <line key={i} x1={nipple.x} y1={nipple.y} x2={end.x} y2={end.y} />
      ))}
    </g>
    <circle cx="400" cy="400" r="58" strokeWidth="3" />
    <circle cx="400" cy="400" r="30" strokeWidth="2" />
    <circle cx="400" cy="400" r="12" strokeWidth="6" />
  </svg>
));
SpokeWheel.displayName = 'SpokeWheel';

/** Strand centers of a 1 + 6 + 12 inner wire. */
const CABLE_STRANDS = [
  { x: 400, y: 400 },
  ...[6, 12].flatMap((count, layer) =>
    Array.from({ length: count }, (_, i) => {
      const angle = (i * 2 * Math.PI) / count;
      const radius = 62 * (layer + 1);
      return { x: 400 + radius * Math.cos(angle), y: 400 + radius * Math.sin(angle) };
    }),
  ),
];
const range = (count: number) => Array.from({ length: count }, (_, i) => i);

/** Cross-section, from the inside: stranded wire, liner, flat spiral, PVC jacket. */
const CableSection = React.memo(() => (
  <svg className="pwi-login-art" viewBox="0 0 800 800" fill="none" stroke="currentColor" aria-hidden="true">
    <circle cx="400" cy="400" r="392" strokeWidth="5" />
    <circle cx="400" cy="400" r="312" strokeWidth="2" />
    <circle cx="400" cy="400" r="284" strokeWidth="20" strokeDasharray="58 8" className="is-lit" />
    <circle cx="400" cy="400" r="256" strokeWidth="2" />
    <circle cx="400" cy="400" r="196" strokeWidth="3" />
    {CABLE_STRANDS.map(({ x, y }) => (
      <circle key={`${x}-${y}`} cx={x} cy={y} r="30" strokeWidth="2.5" />
    ))}
  </svg>
));
CableSection.displayName = 'CableSection';

/** A laid coil of wire rod: overlapping loops, the leading end lit. */
const RodCoil = React.memo(() => (
  <svg className="pwi-login-art" viewBox="0 0 800 800" fill="none" stroke="currentColor" aria-hidden="true">
    {range(22).map((i) => {
      const angle = (i * 137.5 * Math.PI) / 180;
      return (
        <circle
          key={i}
          cx={400 + 46 * Math.cos(angle)}
          cy={400 + 46 * Math.sin(angle)}
          r={250 + (i % 6) * 18}
          strokeWidth="3"
        />
      );
    })}
    <path d="M400 54 A346 346 0 1 0 746 400" strokeWidth="7" strokeLinecap="round" className="is-lit" />
  </svg>
));
RodCoil.displayName = 'RodCoil';

/** The gear from the PWI emblem, as one 24-tooth outline. */
const GEAR_OUTLINE = `M${range(24)
  .flatMap((i) =>
    [
      [330, -5],
      [388, -3],
      [388, 3],
      [330, 5],
    ].map(([radius, offset]) => {
      const angle = ((i * 15 + offset) * Math.PI) / 180;
      return `${(400 + radius * Math.cos(angle)).toFixed(1)} ${(400 + radius * Math.sin(angle)).toFixed(1)}`;
    }),
  )
  .join('L')}Z`;

const Gear = React.memo(() => (
  <svg className="pwi-login-art" viewBox="0 0 800 800" fill="none" stroke="currentColor" aria-hidden="true">
    <path d={GEAR_OUTLINE} strokeWidth="4" strokeLinejoin="round" />
    <circle cx="400" cy="400" r="286" strokeWidth="2" />
    <circle cx="400" cy="400" r="170" strokeWidth="6" className="is-lit" />
    <circle cx="400" cy="400" r="146" strokeWidth="2" />
  </svg>
));
Gear.displayName = 'Gear';

/** Drawn wires crossing the whole page; a light travels along every other one. */
const WIRE_PATHS = range(6).map(
  (i) => `M-40 ${120 + i * 130} C 420 ${40 + i * 150}, 900 ${260 + i * 110}, 1640 ${60 + i * 140}`,
);

const WireField = React.memo(() => (
  <svg
    className="pwi-login-wires"
    viewBox="0 0 1600 900"
    preserveAspectRatio="xMidYMid slice"
    fill="none"
    aria-hidden="true"
  >
    {WIRE_PATHS.map((d) => (
      <path key={d} d={d} />
    ))}
    {WIRE_PATHS.filter((_, i) => i % 2 === 0).map((d) => (
      <path key={`light-${d}`} d={d} pathLength={100} className="is-light" />
    ))}
  </svg>
));
WireField.displayName = 'WireField';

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
    Art: CableSection,
  },
  {
    title: 'Main Division E-51',
    label: 'Main E-51',
    route: ['Core Manufacturing & Quality Operations'],
    Art: Gear,
  },
  { title: 'NB Division', label: 'NB', route: ['Specialized Production & Assembly'], Art: RodCoil },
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
                <li key={stage}>{stage}</li>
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

/** Shadows need true black in both modes; the active palette's base text color flips in Dark. */
const SHADOW_BLACK = theme.getDesignToken().colorTextBase;

const Login: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passkeySupport] = useState(getPasskeySupport);
  const [enrollments, setEnrollments] = useState<DeviceEnrollment[]>(getDeviceEnrollments);
  const [passkeyBusy, setPasskeyBusy] = useState<string | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [capsLockActive, setCapsLockActive] = useState(false);
  const [systemTime, setSystemTime] = useState('');
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);
  const { config } = useCompanyWelcomeConfig();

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
    navigate(destination, { replace: true });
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
  const busy = loading || passkeyBusy !== null;
  const logoSrc = config.logoUrl || `${process.env.PUBLIC_URL || ''}/logo.png?v=9`;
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
    '--pl-layout': token.colorBgLayout,
    '--pl-link': token.colorLink,
    '--pl-on-accent': accentInk(token.colorPrimary),
    '--pl-accent-bg': token.colorPrimaryBg,
    '--pl-black': SHADOW_BLACK,
    '--pl-white': token.colorWhite,
    '--pl-status':
      serverOnline === null ? token.colorTextSecondary : serverOnline ? token.colorSuccess : token.colorError,
    fontFamily: token.fontFamily,
  } as React.CSSProperties;

  return (
    <div className="pwi-login" style={tokenVars}>
      <WireField />

      <aside className="pwi-login-brand-panel" aria-label="Pakistan Wire Industries (Pvt.) Ltd">
        <div className="erp-auth-panel-brand pwi-login-brand" data-testid="login-organization">
          <span className="pwi-login-plate">
            <img className="erp-brand-mark" src={logoSrc} alt="" />
          </span>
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

        <section className="pwi-login-card" aria-labelledby="login-heading" data-testid="pwi-login-card">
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
              {loading ? 'Signing in' : activate ? 'Save password and sign in' : 'Sign in'}
            </Button>

            <PasskeyLoginButton
              support={passkeySupport}
              loading={passkeyBusy === ANY_PASSKEY}
              disabled={busy}
              onClick={() => onPasskeySignIn()}
            />
          </Form>
        </section>

        <Link className="pwi-login-back" to="/">
          Back to the welcome screen
        </Link>
      </main>
    </div>
  );
};

export default Login;
