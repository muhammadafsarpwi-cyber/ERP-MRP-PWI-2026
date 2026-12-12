import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Dropdown, List, Popconfirm, Spin, Tooltip, Empty, Space, Tag, theme } from 'antd';
import {
  MailOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  SyncOutlined,
  CloseCircleOutlined,
  SettingOutlined,
  ClearOutlined,
} from '@ant-design/icons';
import { apiService } from '../../services/api';
import { fetchCommunicationSummary, invalidateCommunicationSummaryCache, type ChannelSummary } from '../../services/communicationSummaryService';
import { useNavigate } from 'react-router-dom';
import { useUserStore } from '../../store/userStore';
import { usePermission } from '../../hooks/usePermission';
import { getEmailInboxState, saveEmailInboxState, type EmailInboxState } from './headerInboxState';

type EmailSummary = ChannelSummary;

interface DeliveryRow {
  id: string;
  channel: string;
  recipientAddress: string | null;
  status: string;
  createdAt: string;
  updatedAt?: string;
  renderedSubject: string | null;
}

const RECENT_LIMIT = 20;

const EmailCommunicationIcon: React.FC = () => {
  const { token } = theme.useToken();
  const { can, canAny } = usePermission();
  const userId = useUserStore((state) => state.user?.id);
  const [inbox, setInbox] = useState<EmailInboxState>(getEmailInboxState);
  const [summary, setSummary] = useState<EmailSummary | null>(null);
  const [recent, setRecent] = useState<DeliveryRow[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const mountedRef = useRef(true);
  const navigate = useNavigate();

  const refresh = useCallback(async (force = false) => {
    try {
      const data = await fetchCommunicationSummary(force);
      if (mountedRef.current && data?.email) setSummary(data.email);
    } catch { /* non-fatal */ }
  }, []);

  const canViewLog = can('notifications.audit.view');
  const loadRecent = useCallback(async () => {
    if (!canViewLog) return;
    setLoading(true);
    try {
      const res = await apiService.get<any>('/notifications/admin/deliveries', { channel: 'EMAIL', limit: RECENT_LIMIT }, { silent: true });
      if (mountedRef.current) setRecent(res.data || []);
    } catch { /* ignore */ } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [canViewLog]);

  useEffect(() => {
    mountedRef.current = true;
    // The saved state belongs to the user, who may load after the header does.
    setInbox(getEmailInboxState());
    void refresh();
    return () => {
      mountedRef.current = false;
    };
  }, [refresh, userId]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) { setInbox(getEmailInboxState()); void loadRecent(); void refresh(true); }
  };

  const updatedAfter = (row: DeliveryRow, since?: string) =>
    !since || Date.parse(row.updatedAt || row.createdAt) > Date.parse(since);
  const isUnread = (row: DeliveryRow) => updatedAfter(row, inbox.readAt) && !inbox.readIds.includes(row.id);
  const visible = recent.filter((row) => updatedAfter(row, inbox.clearedAt));
  // The badge asks for attention, so it counts failed emails this user has not read yet.
  const badgeCount = Math.max(0, (summary?.unseenFailed ?? summary?.failed ?? 0) - inbox.readIds.length);

  const saveInbox = (next: EmailInboxState) => {
    saveEmailInboxState(next);
    setInbox(next);
  };

  /** The email log belongs to the whole company, so read / cleared is kept per user and no log row is deleted. */
  const markAll = (clear: boolean) => {
    const at = summary?.lastActivityAt || new Date().toISOString();
    saveInbox({ readAt: at, clearedAt: clear ? at : inbox.clearedAt, readIds: [] });
    setSummary((current) => (current ? { ...current, unseenFailed: 0 } : current));
    invalidateCommunicationSummaryCache();
    void refresh(true);
  };

  const openDelivery = (row: DeliveryRow) => {
    // Only failures count towards the badge, so only they need to be remembered one by one.
    if (row.status === 'FAILED' && isUnread(row)) saveInbox({ ...inbox, readIds: [...inbox.readIds, row.id] });
    if (can('email.log.view')) {
      setOpen(false);
      navigate('/communication/email-logs');
    }
  };

  const panel = (
    <div data-testid="email-panel" style={{
      width: 'min(420px, calc(100vw - 24px))',
      background: token.colorBgElevated,
      border: `1px solid ${token.colorBorderSecondary}`,
      borderRadius: token.borderRadius,
      overflow: 'hidden',
      boxShadow: token.boxShadowSecondary,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
        <Space size={8}>
          <MailOutlined style={{ color: token.colorText }} />
          <span style={{ fontWeight: 600, color: token.colorText }}>Email Communication</span>
        </Space>
        <Space size={0}>
          <Button type="link" size="small" icon={<SyncOutlined spin={loading} />} onClick={() => { void refresh(true); void loadRecent(); }} data-testid="email-refresh">
            Refresh
          </Button>
          {can('email.log.view') && (
            <Button type="link" size="small" onClick={() => { setOpen(false); navigate('/communication/email-logs'); }} data-testid="email-open-logs">
              Logs
            </Button>
          )}
          {canAny('email.settings.manage', 'communication.email_settings.view') && (
            <Button type="link" size="small" onClick={() => { setOpen(false); navigate('/communication/email-settings'); }} data-testid="email-open-settings">
              Settings
            </Button>
          )}
        </Space>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4, padding: '4px 14px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
        <Button type="link" size="small" icon={<CheckCircleOutlined />} disabled={badgeCount === 0 && !visible.some(isUnread)}
          onClick={() => markAll(false)} data-testid="email-mark-all-read">
          Mark all read
        </Button>
        <Popconfirm
          title="Clear all emails from this panel?"
          description="This clears the list and counter for you only. The company email log is kept."
          okText="Clear All"
          cancelText="Cancel"
          okButtonProps={{ danger: true }}
          placement="bottomRight"
          styles={{ root: { maxWidth: 320 } }}
          onConfirm={() => markAll(true)}
        >
          <Button type="link" size="small" danger icon={<ClearOutlined />} disabled={badgeCount === 0 && visible.length === 0} data-testid="email-clear-all">
            Clear All
          </Button>
        </Popconfirm>
      </div>
      <div style={{ padding: 12 }}>
        {!summary ? null : !summary.configured ? (
          <div style={{ padding: 8, textAlign: 'center', color: token.colorTextSecondary }}>
            <SettingOutlined style={{ fontSize: 20, display: 'block', marginBottom: 6 }} />
            <div>Email delivery is not configured</div>
          </div>
        ) : (
          <Space size={6} wrap style={{ marginBottom: 10 }}>
            <Tag icon={<ClockCircleOutlined />} color="default">Queued {summary.queued}</Tag>
            <Tag icon={<SyncOutlined spin={summary.sending > 0} />} color="processing">Sending {summary.sending}</Tag>
            <Tag icon={<CheckCircleOutlined />} color="success">Sent {summary.sent}</Tag>
            <Tag icon={<CloseCircleOutlined />} color={summary.failed > 0 ? 'error' : 'default'}>Failed {summary.failed}</Tag>
          </Space>
        )}
        <div style={{ fontWeight: 600, color: token.colorText, marginBottom: 6 }}>Recent deliveries</div>
        {!canViewLog ? (
          <div style={{ color: token.colorTextSecondary, fontSize: 12 }}>You do not have permission to view email deliveries.</div>
        ) : loading && recent.length === 0 ? (
          <div style={{ textAlign: 'center', padding: 12 }}><Spin /></div>
        ) : visible.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={recent.length ? 'All emails cleared' : 'No email deliveries yet'} />
        ) : (
          <List size="small" style={{ maxHeight: 300, overflowY: 'auto' }} dataSource={visible} renderItem={(r) => (
            <List.Item onClick={() => openDelivery(r)} style={{ cursor: 'pointer', background: isUnread(r) ? token.colorPrimaryBg : 'transparent', borderBottom: `1px solid ${token.colorBorderSecondary}`, padding: '6px 8px' }}>
              <div style={{ minWidth: 0, width: '100%' }}>
                <div style={{ fontSize: 12, fontWeight: isUnread(r) ? 600 : 400, color: token.colorText, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {r.renderedSubject || r.recipientAddress || 'Email'}
                </div>
                <Space size={8}>
                  <span style={{ fontSize: 11, color: token.colorTextSecondary }}>{new Date(r.createdAt).toLocaleString()}</span>
                  <Tag style={{ fontSize: 10 }} color={r.status === 'SENT' ? 'success' : r.status === 'FAILED' ? 'error' : 'default'}>{r.status}</Tag>
                </Space>
              </div>
            </List.Item>
          )} />
        )}
      </div>
    </div>
  );

  return (
    <Dropdown trigger={['click']} open={open} onOpenChange={handleOpenChange} popupRender={() => panel}>
      <Tooltip title="Email communication">
        <span
          data-testid="email-icon"
          aria-label="Email communication"
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleOpenChange(!open); } }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 38,
            height: 38,
            borderRadius: token.borderRadius,
            cursor: 'pointer',
            color: token.colorInfo,
            background: token.colorInfoBg,
            border: `1px solid ${token.colorInfoBorder}`,
            fontSize: 21,
            transition: 'all 0.2s ease',
          }}
        >
          <Badge
            count={badgeCount}
            overflowCount={99}
            showZero={false}
            offset={[4, -4]}
            styles={{
              root: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
              indicator: {
                backgroundColor: token.colorError,
                color: token.colorWhite,
                boxShadow: `0 0 0 1.5px ${token.colorBgContainer}`,
                fontWeight: 700,
                fontSize: 11,
                minWidth: 18,
                height: 18,
                lineHeight: '18px',
                padding: '0 5px',
              },
            }}
          >
            <MailOutlined style={{ fontSize: 21, color: token.colorInfo }} />
          </Badge>
        </span>
      </Tooltip>
    </Dropdown>
  );
};

export default EmailCommunicationIcon;