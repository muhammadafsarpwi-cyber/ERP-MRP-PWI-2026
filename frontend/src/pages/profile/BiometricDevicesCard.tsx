import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Divider, Input, List, Popconfirm, Space, Tag, Typography, theme } from 'antd';
import { DeleteOutlined, MobileOutlined } from '@ant-design/icons';
import { accentInk } from '../../theme/colorUtils';
import { FingerprintIcon } from '../auth/BiometricLogin';
import { detectDeviceLabel } from './deviceLabel';
import {
  RegisteredPasskey,
  describePasskeyError,
  getDeviceEnrollments,
  getPasskeySupport,
  listPasskeys,
  registerThisDevice,
  revokePasskey,
} from '../../services/authPasskeyService';

const { Title, Text } = Typography;

const formatPkt = (value: string): string =>
  `${new Date(value).toLocaleString('en-GB', {
    timeZone: 'Asia/Karachi',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })} PKT`;

/** Register, review and remove the devices that can sign this user in by fingerprint. */
const BiometricDevicesCard: React.FC<{ userId?: string }> = ({ userId }) => {
  const { token } = theme.useToken();
  const [support] = useState(getPasskeySupport);
  const [devices, setDevices] = useState<RegisteredPasskey[]>([]);
  const [loading, setLoading] = useState(true);
  const [registering, setRegistering] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [detectedLabel, setDetectedLabel] = useState('');
  /** null until the user edits the pre-filled name. */
  const [editedLabel, setEditedLabel] = useState<string | null>(null);
  const deviceLabel = editedLabel ?? detectedLabel;
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDevices(await listPasskeys(userId));
    } catch (err) {
      setNotice({ type: 'error', text: describePasskeyError(err) });
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void detectDeviceLabel().then(setDetectedLabel);
  }, []);

  const register = async () => {
    setRegistering(true);
    setNotice(null);
    try {
      await registerThisDevice(deviceLabel.trim() || detectedLabel);
      setEditedLabel(null);
      setNotice({ type: 'success', text: 'Fingerprint login is ready on this device.' });
      await load();
    } catch (err) {
      setNotice({ type: 'error', text: describePasskeyError(err) });
    } finally {
      setRegistering(false);
    }
  };

  const remove = async (device: RegisteredPasskey) => {
    setRemovingId(device.id);
    setNotice(null);
    try {
      await revokePasskey(device);
      setDevices((current) => current.filter((d) => d.id !== device.id));
      setNotice({ type: 'success', text: `"${device.deviceLabel}" can no longer sign in with fingerprint.` });
    } catch (err) {
      setNotice({ type: 'error', text: describePasskeyError(err) });
    } finally {
      setRemovingId(null);
    }
  };

  const localCredentialIds = new Set(getDeviceEnrollments().map((e) => e.credentialId));

  return (
    <Card
      className="erp-profile-card"
      styles={{ body: { padding: 20 } }}
      style={{ marginTop: 16 }}
      data-testid="biometric-devices-card"
    >
      <Title level={5} style={{ marginBottom: 2 }}>
        <FingerprintIcon /> Fingerprint &amp; Biometric Login
      </Title>
      <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
        Sign in with one touch. Your fingerprint stays on your device and is never sent to the ERP.
      </Text>

      <Divider style={{ margin: '16px 0' }} />

      {notice && (
        <Alert
          type={notice.type}
          showIcon
          closable
          message={notice.text}
          onClose={() => setNotice(null)}
          style={{ marginBottom: token.margin }}
        />
      )}

      {support.supported ? (
        <>
          <Space wrap size={token.marginXS}>
            <Input
              value={deviceLabel}
              onChange={(e) => setEditedLabel(e.target.value)}
              onPressEnter={() => {
                if (!registering) void register();
              }}
              maxLength={120}
              disabled={registering}
              prefix={<MobileOutlined style={{ color: token.colorTextSecondary }} />}
              placeholder="Device name"
              aria-label="Device name"
              style={{ width: 300, maxWidth: '100%' }}
            />
            <Button
              type="primary"
              icon={<FingerprintIcon />}
              loading={registering}
              onClick={register}
              style={{ color: accentInk(token.colorPrimary) }}
            >
              Register This Device&apos;s Fingerprint
            </Button>
          </Space>
          <Alert
            type="warning"
            showIcon
            message="Using a shared phone?"
            description="The phone checks that a saved fingerprint was used, not whose it is. Anyone whose fingerprint or screen PIN unlocks this phone can also sign in as you."
            style={{ marginTop: token.margin }}
          />
        </>
      ) : (
        <Alert
          type="info"
          showIcon
          message={support.reason}
          description="Open the ERP on its https:// address in an up-to-date browser to register this device."
        />
      )}

      <List
        style={{ marginTop: token.margin }}
        loading={loading}
        dataSource={devices}
        rowKey="id"
        locale={{ emptyText: 'No devices registered yet' }}
        renderItem={(device) => (
          <List.Item
            actions={[
              <Popconfirm
                key="remove"
                title="Remove this device?"
                description="It will no longer be able to sign in with fingerprint."
                okText="Remove"
                cancelText="Cancel"
                okButtonProps={{ danger: true }}
                onConfirm={() => remove(device)}
              >
                <Button
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  loading={removingId === device.id}
                  aria-label={`Remove ${device.deviceLabel}`}
                >
                  Remove
                </Button>
              </Popconfirm>,
            ]}
          >
            <List.Item.Meta
              title={
                <Space size={token.marginXS} wrap>
                  <span>{device.deviceLabel}</span>
                  {localCredentialIds.has(device.credentialId) && <Tag color="success">This device</Tag>}
                </Space>
              }
              description={
                <span style={{ fontSize: token.fontSizeSM }}>
                  Last used: {device.lastUsedAt ? formatPkt(device.lastUsedAt) : 'Never'}
                  <br />
                  Registered: {formatPkt(device.createdAt)}
                </span>
              }
            />
          </List.Item>
        )}
      />
    </Card>
  );
};

export default BiometricDevicesCard;
