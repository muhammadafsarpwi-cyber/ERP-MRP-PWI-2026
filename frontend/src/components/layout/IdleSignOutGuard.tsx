import React, { useEffect, useRef, useState } from 'react';
import { Button, Modal, Progress, Typography, theme } from 'antd';
import { ClockCircleOutlined } from '@ant-design/icons';
import { useBusinessSetting } from '../../utils/businessSettings';
import type { SignOutReason } from './signOut';

/** Shared across tabs so activity in any tab keeps every tab signed in. */
const LAST_ACTIVITY_KEY = 'erp_last_activity_at';
const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'wheel'] as const;
const WRITE_THROTTLE_MS = 5_000;

function readLastActivity(): number {
  const v = Number(window.localStorage.getItem(LAST_ACTIVITY_KEY));
  return Number.isFinite(v) && v > 0 ? v : Date.now();
}

function writeLastActivity(at = Date.now()): void {
  try {
    window.localStorage.setItem(LAST_ACTIVITY_KEY, String(at));
  } catch {
    /* storage unavailable: this tab still tracks its own activity */
  }
}

/**
 * Settings → Security & Session Policy: signs the user out after the
 * configured minutes without mouse, keyboard or touch activity, with a
 * countdown warning first. Does nothing while the policy is off (0 minutes).
 */
const IdleSignOutGuard: React.FC<{ onSignOut: (reason: SignOutReason) => void }> = ({ onSignOut }) => {
  const { token } = theme.useToken();
  const { idleTimeoutMinutes, warningSeconds } = useBusinessSetting('security_session');
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const onSignOutRef = useRef(onSignOut);
  onSignOutRef.current = onSignOut;

  useEffect(() => {
    if (!idleTimeoutMinutes) {
      setSecondsLeft(null);
      return undefined;
    }
    const timeoutMs = idleTimeoutMinutes * 60_000;
    const warnMs = Math.min(warningSeconds * 1000, timeoutMs);
    let lastLocalWrite = 0;
    writeLastActivity();

    const onActivity = () => {
      const now = Date.now();
      if (now - lastLocalWrite >= WRITE_THROTTLE_MS) {
        lastLocalWrite = now;
        writeLastActivity(now);
      }
    };
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));

    const tick = window.setInterval(() => {
      const idleFor = Date.now() - readLastActivity();
      const remaining = timeoutMs - idleFor;
      if (remaining <= 0) {
        window.clearInterval(tick);
        setSecondsLeft(null);
        onSignOutRef.current('IDLE_TIMEOUT');
      } else if (remaining <= warnMs) {
        setSecondsLeft(Math.ceil(remaining / 1000));
      } else {
        setSecondsLeft(null);
      }
    }, 1000);

    return () => {
      window.clearInterval(tick);
      ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, onActivity));
    };
  }, [idleTimeoutMinutes, warningSeconds]);

  const staySignedIn = () => {
    writeLastActivity();
    setSecondsLeft(null);
  };

  return (
    <Modal
      open={secondsLeft !== null}
      centered
      closable={false}
      maskClosable={false}
      keyboard={false}
      width={420}
      footer={
        <div style={{ display: 'flex', justifyContent: 'center', gap: token.marginSM }}>
          <Button onClick={() => onSignOutRef.current('LOGOUT')}>Sign Out Now</Button>
          <Button type="primary" onClick={staySignedIn}>
            Stay Signed In
          </Button>
        </div>
      }
    >
      <div style={{ textAlign: 'center' }}>
        <ClockCircleOutlined style={{ fontSize: 40, color: token.colorWarning }} />
        <Typography.Title level={4} style={{ marginTop: token.marginSM }}>
          Are you still there?
        </Typography.Title>
        <Typography.Paragraph type="secondary">
          For security, you will be signed out in {secondsLeft ?? 0} second{secondsLeft === 1 ? '' : 's'} because there
          has been no activity.
        </Typography.Paragraph>
        <Progress
          percent={Math.round(((secondsLeft ?? 0) / Math.max(1, warningSeconds)) * 100)}
          showInfo={false}
          strokeColor={token.colorWarning}
        />
      </div>
    </Modal>
  );
};

export default IdleSignOutGuard;
