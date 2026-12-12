import React from 'react';
import { Button, Divider, Tooltip, Typography, theme } from 'antd';
import Icon, { InfoCircleOutlined, LoadingOutlined } from '@ant-design/icons';
import { accentInk } from '../../theme/colorUtils';
import type { DeviceEnrollment, PasskeySupport } from '../../services/authPasskeyService';

const FingerprintSvg: React.FC = () => (
  <svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M7 3.9a10 10 0 0 1 10 0" />
    <path d="M4.5 16.5V12a7.5 7.5 0 0 1 15 0v3" />
    <path d="M8.2 19.5V12a3.8 3.8 0 0 1 7.6 0v6" />
    <path d="M12 12v9" />
  </svg>
);

export const FingerprintIcon: React.FC<{ style?: React.CSSProperties }> = ({ style }) => (
  <Icon component={FingerprintSvg} style={style} />
);

interface QuickShiftLoginProps {
  enrollments: DeviceEnrollment[];
  /** Credential whose prompt is open, or null. */
  busyId: string | null;
  disabled: boolean;
  error: string | null;
  onSelect: (enrollment: DeviceEnrollment) => void;
}

/** One-touch account switcher for phones shared by several shift in-charges. */
export const QuickShiftLogin: React.FC<QuickShiftLoginProps> = ({
  enrollments,
  busyId,
  disabled,
  error,
  onSelect,
}) => {
  const { token } = theme.useToken();

  return (
    <section
      aria-label="Quick Shift Fingerprint Login"
      data-testid="quick-shift-login"
      style={{
        marginBottom: token.marginLG,
        padding: token.paddingSM,
        borderRadius: token.borderRadiusLG,
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorder}`,
      }}
    >
      <div style={{ marginBottom: token.marginSM }}>
        <Typography.Text strong style={{ display: 'block', color: token.colorTextHeading }}>
          Quick Shift Fingerprint Login
        </Typography.Text>
        <Typography.Text style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
          Tap your name, then touch the sensor
        </Typography.Text>
      </div>

      <div style={{ display: 'grid', gap: token.marginXS, maxHeight: 272, overflowY: 'auto' }}>
        {enrollments.map((enrollment) => {
          const busy = busyId === enrollment.credentialId;
          const details = [enrollment.roleName, enrollment.departmentName].filter(Boolean).join(' • ');
          return (
            <Button
              key={enrollment.credentialId}
              block
              disabled={disabled && !busy}
              aria-busy={busy}
              aria-label={`Sign in as ${enrollment.fullName} with fingerprint`}
              onClick={() => onSelect(enrollment)}
              style={{
                height: 'auto',
                minHeight: 60,
                padding: `${token.paddingXS}px ${token.paddingSM}px`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-start',
                gap: token.marginSM,
                textAlign: 'left',
                borderRadius: token.borderRadiusLG,
                borderColor: busy ? token.colorPrimary : token.colorBorder,
                background: token.colorBgElevated,
                color: token.colorText,
              }}
            >
              <span
                style={{
                  flex: 'none',
                  width: 40,
                  height: 40,
                  display: 'grid',
                  placeItems: 'center',
                  borderRadius: '50%',
                  fontSize: 22,
                  background: token.colorPrimary,
                  color: accentInk(token.colorPrimary),
                }}
              >
                {busy ? <LoadingOutlined /> : <FingerprintIcon />}
              </span>
              <span style={{ minWidth: 0, flex: 1 }}>
                <span
                  style={{
                    display: 'block',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    fontWeight: token.fontWeightStrong,
                  }}
                >
                  {enrollment.fullName}
                </span>
                <span
                  style={{
                    display: 'block',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    fontSize: token.fontSizeSM,
                    color: token.colorTextSecondary,
                  }}
                >
                  {busy ? 'Waiting for fingerprint...' : details || enrollment.deviceLabel}
                </span>
              </span>
            </Button>
          );
        })}
      </div>

      {error && (
        <div role="alert" style={{ marginTop: token.marginXS, fontSize: token.fontSizeSM, color: token.colorErrorText }}>
          {error}
        </div>
      )}
    </section>
  );
};

interface PasskeyLoginButtonProps {
  support: PasskeySupport;
  loading: boolean;
  disabled: boolean;
  onClick: () => void;
}

/** Works for any passkey on the device; shows a small note where passkeys cannot work. */
export const PasskeyLoginButton: React.FC<PasskeyLoginButtonProps> = ({ support, loading, disabled, onClick }) => {
  const { token } = theme.useToken();

  if (!support.supported) {
    return (
      <div style={{ marginTop: token.marginSM, textAlign: 'center' }}>
        <Tooltip title="Open the ERP on its https:// address in an up-to-date browser to use fingerprint login. Password login works normally.">
          <span tabIndex={0} style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
            <InfoCircleOutlined /> {support.reason}
          </span>
        </Tooltip>
      </div>
    );
  }

  return (
    <>
      <Divider plain style={{ margin: `${token.marginSM}px 0`, color: token.colorTextSecondary }}>
        or
      </Divider>
      <Button
        block
        htmlType="button"
        loading={loading}
        disabled={disabled}
        icon={<FingerprintIcon style={{ fontSize: 20 }} />}
        onClick={onClick}
        data-testid="passkey-login-button"
        style={{
          height: 50,
          borderRadius: token.borderRadiusLG,
          borderWidth: 1.5,
          borderColor: token.colorPrimary,
          background: token.colorBgElevated,
          color: token.colorText,
          fontWeight: token.fontWeightStrong,
        }}
      >
        Sign in with Fingerprint / Passkey
      </Button>
    </>
  );
};
