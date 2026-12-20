import React, { useEffect, useState } from 'react';
import { Alert, Button, Form, Input, Checkbox } from 'antd';
import {
  LockOutlined,
  UserOutlined,
  ArrowRightOutlined,
  SafetyCertificateOutlined,
  CheckCircleOutlined,
  GlobalOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { BARCODE_SCAN_PATH } from '../../utils/barcodeUrl';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { clearSessionStorage } from '../../services/sessionRefresh';
import apiService, { API_BASE_URL } from '../../services/api';
import { partySessionKey } from '../portal/PartyLedgerPortal';
import { prefetchAllLookups } from '../../services/lookupsCache';
import AuthError from '../../components/auth/AuthError';
import AuthShell from '../../components/auth/AuthShell';
import PasswordField from '../../components/auth/PasswordField';
import { useCompanyWelcomeConfig } from '../../store/companyWelcomeStore';
import { useUserStore } from '../../store/userStore';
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

const REMEMBERED_EMAIL_KEY = 'pwi_remembered_email';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,64}$/;
/** `passkeyBusy` value for the universal button (cards use their credential id). */
const ANY_PASSKEY = 'any';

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

  const [initialEmail] = useState(() => {
    try {
      return localStorage.getItem(REMEMBERED_EMAIL_KEY) || '';
    } catch {
      return '';
    }
  });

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
  const completeSignIn = (session: PasskeySession) => {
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
      completeSignIn(await signInWithPasskey(enrollment));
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
      if (/^party-[a-f0-9]{20}@portal\.pwi\.invalid$/i.test(emailInput)) {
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

      try {
        if (values.remember) {
          localStorage.setItem(REMEMBERED_EMAIL_KEY, emailInput);
        } else {
          localStorage.removeItem(REMEMBERED_EMAIL_KEY);
        }
      } catch {
        /* ignore */
      }

      completeSignIn(response);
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
  const logoSrc = `${process.env.PUBLIC_URL || ''}/logo.png?v=9`;

  return (
    <AuthShell
      centered
      backgroundVariant="antigravity"
      footer="Manufacturing & Operations Platform • Pakistan Wire Industries (Pvt.) LTD."
    >
      <section
        className="erp-auth-panel erp-ag-login-card"
        aria-labelledby="login-heading"
        data-testid="pwi-antigravity-login-card"
      >
        {/* Subtle Enterprise Telemetry Strip */}
        <div className="erp-ag-telemetry-row" aria-hidden="true">
          <span className="erp-ag-status-pill">
            <SafetyCertificateOutlined className="erp-ag-icon-online" />
            TLS Encrypted
          </span>
          <span className="erp-ag-status-pill">
            <CheckCircleOutlined
              className={
                serverOnline === false ? 'erp-ag-icon-standby' : 'erp-ag-icon-online'
              }
            />
            {serverOnline === true
              ? 'Server Online'
              : serverOnline === false
              ? 'Standby'
              : 'Platform Ready'}
          </span>
          <span className="erp-ag-status-pill is-clock">
            <GlobalOutlined />
            {systemTime || 'PKT'}
          </span>
        </div>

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
            disabled={loading || passkeyBusy !== null}
            error={quickError}
            onSelect={onPasskeySignIn}
          />
        )}

        {/* Official PWI Emblem + Organization Pill */}
        <div className="erp-auth-panel-brand erp-ag-brand-header">
          <div
            className="erp-ag-logo-medallion"
            title="Pakistan Wire Industries (Pvt.) LTD."
          >
            <img
              className="erp-brand-mark"
              src={logoSrc}
              alt="Pakistan Wire Industries (Pvt.) LTD."
            />
          </div>

          <div className="erp-ag-org-pill" data-testid="login-organization">
            <span className="erp-ag-agent-dots" aria-hidden="true">
              <span className="dot-blue" />
              <span className="dot-red" />
            </span>
            <span>Pakistan Wire Industries (Pvt.) LTD.</span>
          </div>
        </div>

        {/* Primary Heading & Core Tagline */}
        <div className="erp-ag-branding-copy">
          <h1 id="login-heading" className="erp-ag-heading">
            Manufacturing &amp; Operations Platform
          </h1>
          <p className="erp-ag-tagline" data-testid="login-core-tagline">
            Centralized production planning, material requirements, batch quality
            traceability, inventory control, and dispatch operations.
          </p>
        </div>

        <AuthError message={error} onClose={() => setError(null)} />

        {capsLockActive && (
          <div className="erp-caps-alert" role="alert">
            <WarningOutlined /> CAPS LOCK IS CURRENTLY ACTIVE
          </div>
        )}

        <Form
          name="login"
          onValuesChange={changed => { if ('email' in changed) setActivate(false); }}
          onFinish={onFinish}
          layout="vertical"
          initialValues={{ email: initialEmail, remember: Boolean(initialEmail) }}
          requiredMark={false}
          disabled={loading || passkeyBusy !== null}
          onKeyDown={handleKeyDown}
        >
          <Form.Item
            name="email"
            label={<span className="erp-ag-field-label">Username or Email</span>}
            rules={[
              { required: true, message: 'Operator credentials required' },
              {
                validator: (_, value) => {
                  const trimmed = (value || '').trim();
                  if (!trimmed) return Promise.resolve();
                  if (EMAIL_PATTERN.test(trimmed) || USERNAME_PATTERN.test(trimmed)) {
                    return Promise.resolve();
                  }
                  return Promise.reject(
                    new Error('Enter a valid operator username or enterprise email'),
                  );
                },
              },
            ]}
          >
            <Input
              prefix={<UserOutlined className="erp-field-icon" />}
              placeholder="operator@pwi.com.pk or username"
              size="large"
              autoComplete="username"
              autoFocus={!showQuickShift} // keep the phone keyboard off the quick cards
              className="erp-ag-input"
            />
          </Form.Item>

          <PasswordField
            name="password"
            label={<span className="erp-ag-field-label">Password</span>}
            placeholder="Enter your password"
            autoComplete="current-password"
            className="erp-ag-input"
            rules={[{ required: true, message: 'Security key required' }]}
          />

          {activate && <PasswordField name="newPassword" label="Choose your portal password"
            autoComplete="new-password" className="erp-ag-input" placeholder="At least 12 characters"
            extra="Your temporary password must be replaced before you can view the statement."
            rules={[{ required: true, min: 12, message: 'Enter at least 12 characters.' }]} />}

          <div className="erp-ag-options-row">
            <Form.Item name="remember" valuePropName="checked" noStyle>
              <Checkbox className="erp-ag-checkbox">
                Remember operator on this workstation
              </Checkbox>
            </Form.Item>
            <Link className="erp-ag-forgot-link" to="/forgot-password">
              Forgot password?
            </Link>
          </div>

          <Button
            className="erp-auth-button erp-ag-submit-btn"
            type="primary"
            htmlType="submit"
            block
            loading={loading}
            icon={<SafetyCertificateOutlined />}
          >
            <span>{loading ? 'Authenticating...' : activate ? 'Save Password and Sign In' : 'Secure Login'}</span>
            {!loading && <ArrowRightOutlined className="erp-ag-submit-arrow" />}
          </Button>

          <PasskeyLoginButton
            support={passkeySupport}
            loading={passkeyBusy === ANY_PASSKEY}
            disabled={loading || passkeyBusy !== null}
            onClick={() => onPasskeySignIn()}
          />

          <div className="erp-ag-secondary-nav">
            <Link className="erp-ag-welcome-link" to="/">
              ← Return to Welcome Showcase
            </Link>
          </div>
        </Form>

        <div className="erp-ag-security-strip">
          <LockOutlined className="erp-ag-icon-online" />
          <span>Role-Based Access Control • Protected Enterprise Session</span>
        </div>
      </section>
    </AuthShell>
  );
};

export default Login;
