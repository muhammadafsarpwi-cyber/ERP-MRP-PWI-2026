import React, { useCallback, useEffect, useRef, useState } from 'react';
import { App, Badge, Button, Dropdown, Empty, List, Popconfirm, Spin, Tooltip, Tag, Dropdown as AntDropdown, MenuProps, theme } from 'antd';
import {
  BellOutlined,
  CheckOutlined,
  UndoOutlined,
  EyeOutlined,
  DeleteOutlined,
  MoreOutlined,
  ToolOutlined,
  ShoppingCartOutlined,
  ShoppingOutlined,
  ProfileOutlined,
  ExperimentOutlined,
  TeamOutlined,
  DollarOutlined,
  CarryOutOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { apiService } from '../../services/api';
import { fetchNippleImportAlerts, type NippleImportAlert } from '../../services/nippleAlertsService';
import { formatDecimal } from '../../utils/numberFormat';
import { useNavigate } from 'react-router-dom';
import { useUserStore } from '../../store/userStore';
import { usePermission } from '../../hooks/usePermission';
import { getAlertInboxState, NOTIFICATIONS_CHANGED_EVENT, saveAlertInboxState } from './headerInboxState';
import { notificationRoute } from './notificationRoutes';

interface NotificationItem {
  id: string;
  type: string;
  title: string;
  message: string | null;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  createdAt: string;
  updatedAt?: string;
}

interface UnreadCountResponse {
  success: boolean;
  data: { count: number };
}

interface ListResponse {
  success: boolean;
  data: NotificationItem[];
}

/** Map a notification event code to a module label + icon. */
function moduleMeta(type: string): { label: string; icon: React.ReactNode } {
  const t = (type || '').toUpperCase();
  if (t.startsWith('MAINT') || t.startsWith('MAINT_JOB') || t.startsWith('MAINT_BREAKDOWN') || t.startsWith('MAINT_PM')) return { label: 'Maintenance', icon: <ToolOutlined /> };
  if (t.startsWith('PROC')) return { label: 'Procurement', icon: <ShoppingCartOutlined /> };
  if (t.startsWith('SALES')) return { label: 'Sales', icon: <ShoppingOutlined /> };
  if (t.startsWith('INV')) return { label: 'Inventory', icon: <CarryOutOutlined /> };
  if (t.startsWith('MFG') || t.startsWith('PRODUCTION')) return { label: 'Manufacturing', icon: <ProfileOutlined /> };
  if (t.startsWith('QC')) return { label: 'Quality', icon: <ExperimentOutlined /> };
  if (t.startsWith('HR')) return { label: 'HR', icon: <TeamOutlined /> };
  if (t.startsWith('FIN')) return { label: 'Finance', icon: <DollarOutlined /> };
  return { label: 'System', icon: <WarningOutlined /> };
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const alertCode = (alert: NippleImportAlert) => alert.itemId || alert.itemCode;

const NotificationBell: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const userId = useUserStore((state) => state.user?.id);
  const [alertState, setAlertState] = useState(getAlertInboxState);
  const [unreadCount, setUnreadCount] = useState(0);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [allAlerts, setNippleAlerts] = useState<NippleImportAlert[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const mountedRef = useRef(true);
  const countReqRef = useRef(0);
  const navigate = useNavigate();
  const { canAny } = usePermission();
  const canViewNippleAlerts = canAny('inventory.nipple_demand.view', 'sales.analytics.view');
  const nippleAlerts = allAlerts.filter((alert) => !alertState.clearedCodes.includes(alertCode(alert)));
  const unreadAlerts = nippleAlerts.filter((alert) => !alertState.readCodes.includes(alertCode(alert)));
  const badgeCount = unreadCount + unreadAlerts.length;

  const updateAlertState = (key: 'readCodes' | 'clearedCodes', alerts: NippleImportAlert[]) => {
    const current = getAlertInboxState();
    const next = { ...current, [key]: Array.from(new Set([...current[key], ...alerts.map(alertCode)])) };
    saveAlertInboxState(next);
    setAlertState(next);
  };

  const refresh = useCallback(async () => {
    const seq = ++countReqRef.current;
    try {
      const countRes = await apiService.get<UnreadCountResponse>(
        '/notifications/unread-count',
        undefined,
        { silent: true, useEtag: true },
      );
      if (mountedRef.current && seq === countReqRef.current) {
        setUnreadCount(countRes.data?.count ?? 0);
      }
    } catch {
      /* polling failure is non-fatal */
    }
  }, []);

  const refreshAlerts = useCallback(async () => {
    if (!canViewNippleAlerts) return;
    try {
      const alerts = await fetchNippleImportAlerts();
      if (mountedRef.current) {
        setNippleAlerts(alerts);
      }
    } catch {
      /* non-fatal */
    }
  }, [canViewNippleAlerts]);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const [res, alerts] = await Promise.all([
        apiService.get<ListResponse>('/notifications', { limit: 20 }, { silent: true, useEtag: true }),
        canViewNippleAlerts ? fetchNippleImportAlerts() : Promise.resolve([]),
      ]);
      if (mountedRef.current) {
        setItems(res.data ?? []);
        setNippleAlerts(alerts);
      }
    } catch {
      /* ignore */
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [canViewNippleAlerts]);

  useEffect(() => {
    mountedRef.current = true;
    // The saved state belongs to the user, who may load after the header does.
    setAlertState(getAlertInboxState());
    void refresh();
    void refreshAlerts();
    const onChanged = () => void refresh();
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, onChanged);
    return () => {
      mountedRef.current = false;
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, onChanged);
    };
  }, [refresh, refreshAlerts, userId]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setAlertState(getAlertInboxState());
      loadList();
      refresh();
    }
  };

  const markRead = async (id: string) => {
    try {
      const res = await apiService.post<{ success: boolean; data: { count: number } }>(`/notifications/${id}/read`);
      setItems((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
      if (res?.data && typeof res.data.count === 'number') {
        setUnreadCount(res.data.count);
      }
      refresh();
    } catch {
      /* ignore */
    }
  };

  const markUnread = async (id: string) => {
    try {
      const res = await apiService.post<{ success: boolean; data: { count: number } }>(`/notifications/${id}/unread`);
      setItems((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: false } : n)));
      if (res?.data && typeof res.data.count === 'number') {
        setUnreadCount(res.data.count);
      }
      refresh();
    } catch {
      /* ignore */
    }
  };

  const markAllRead = async () => {
    try {
      await apiService.post('/notifications/read-all', undefined, { silent: true });
      updateAlertState('readCodes', nippleAlerts);
      setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
      window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
    } catch {
      message.error('Could not mark notifications as read. Please try again.');
    }
  };

  const deleteAll = async () => {
    try {
      await apiService.delete('/notifications');
      updateAlertState('clearedCodes', nippleAlerts);
      setItems([]);
      setUnreadCount(0);
      window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
      message.success('All notifications deleted');
    } catch {
      message.error('Could not delete notifications. Please try again.');
    }
  };

  const openItem = (item: NotificationItem) => {
    if (!item.isRead) markRead(item.id);
    const route = notificationRoute(item.entityType, item.entityId, canAny);
    if (route) {
      setOpen(false);
      navigate(route);
    }
  };

  const actionMenu = (item: NotificationItem): MenuProps => ({
    items: [
      item.isRead
        ? { key: 'unread', icon: <UndoOutlined />, label: 'Mark as unread' }
        : { key: 'read', icon: <CheckOutlined />, label: 'Mark as read' },
      { key: 'open', icon: <EyeOutlined />, label: 'Open related record', disabled: !notificationRoute(item.entityType, item.entityId, canAny) },
    ],
    onClick: (info) => {
      // The menu is rendered inside the row, whose own click opens the record.
      info.domEvent.stopPropagation();
      if (info.key === 'read') markRead(item.id);
      if (info.key === 'unread') markUnread(item.id);
      if (info.key === 'open') openItem(item);
    },
  });

  const panel = (
    <div
      data-testid="notification-panel"
      style={{
        width: 'min(420px, calc(100vw - 24px))',
        background: token.colorBgElevated,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadius,
        overflow: 'hidden',
        boxShadow: token.boxShadowSecondary,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 14px',
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <span style={{ fontWeight: 600, color: token.colorText }}>Notifications</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <Button
            type="link"
            size="small"
            onClick={() => {
              void refresh();
              void loadList();
            }}
            data-testid="notifications-refresh"
          >
            Refresh
          </Button>
          <Button
            type="link"
            size="small"
            disabled={badgeCount === 0}
            onClick={markAllRead}
            data-testid="mark-all-read"
          >
            Mark all read
          </Button>
          <Popconfirm
            title="Delete all notifications?"
            description="Your notifications will be permanently deleted. Stock alerts return tomorrow if still due."
            okText="Delete All"
            cancelText="Cancel"
            okButtonProps={{ danger: true }}
            placement="bottomRight"
            styles={{ root: { maxWidth: 320 } }}
            onConfirm={deleteAll}
          >
            <Button
              type="link"
              size="small"
              danger
              icon={<DeleteOutlined />}
              disabled={items.length === 0 && nippleAlerts.length === 0 && unreadCount === 0}
              data-testid="delete-all-notifications"
            >
              Delete All
            </Button>
          </Popconfirm>
        </div>
      </div>
      <div style={{ maxHeight: 420, overflowY: 'auto' }}>
        {nippleAlerts.length > 0 && (
          <div style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
            {nippleAlerts.map((alert) => (
              <div
                key={`nipple-alert-${alert.itemId || alert.itemCode}`}
                onClick={() => {
                  updateAlertState('readCodes', [alert]);
                  setOpen(false);
                  navigate('/inventory/nipple-demand');
                }}
                style={{
                  cursor: 'pointer',
                  padding: '10px 14px',
                  background: alertState.readCodes.includes(alertCode(alert)) ? 'transparent' : token.colorPrimaryBg,
                  borderBottom: `1px solid ${token.colorBorderSecondary}`,
                  display: 'flex',
                  gap: 8,
                  alignItems: 'flex-start',
                }}
              >
                <WarningOutlined style={{ color: token.colorError, marginTop: 4, flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 13, color: token.colorText }}>
                    Order Today: {alert.itemName} ({alert.itemCode})
                  </div>
                  <div style={{ fontSize: 12, color: token.colorTextSecondary, marginTop: 2 }}>
                    Coverage: <strong>{alert.coverageMonths >= 999 ? '999M' : `${alert.coverageMonths.toFixed(1)}M`}</strong>
                    {alert.projectedStockoutDate ? ` · Stockout ${alert.projectedStockoutDate}` : ''} · Order{' '}
                    <strong>{formatDecimal(alert.orderTodayQty, 0)} GRS</strong>
                  </div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                    <Tag color="red" style={{ fontSize: 10, lineHeight: '14px', margin: 0 }}>
                      4M Import Lead-Time
                    </Tag>
                    <Tag color="blue" style={{ fontSize: 10, lineHeight: '14px', margin: 0 }}>
                      Open PO: {formatDecimal(alert.openPoQty, 0)} GRS
                    </Tag>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        {loading && items.length === 0 && nippleAlerts.length === 0 ? (
          <div style={{ padding: 28, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : items.length === 0 && nippleAlerts.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No notifications" style={{ padding: 20 }} />
        ) : items.length > 0 && (
          <List
            size="small"
            dataSource={items}
            renderItem={(item) => {
              const meta = moduleMeta(item.type);
              const route = notificationRoute(item.entityType, item.entityId, canAny);
              return (
                <List.Item
                  onClick={() => openItem(item)}
                  data-testid="notification-item"
                  data-read={String(item.isRead)}
                  style={{
                    cursor: 'pointer',
                    padding: '10px 14px',
                    background: item.isRead ? 'transparent' : token.colorPrimaryBg,
                    borderBottom: `1px solid ${token.colorBorderSecondary}`,
                  }}
                  actions={[
                    <AntDropdown key="actions" menu={actionMenu(item)} trigger={['click']}>
                      <Button size="small" type="text" icon={<MoreOutlined />} onClick={(e) => e.stopPropagation()} aria-label="Notification actions" data-testid="notification-actions" />
                    </AntDropdown>,
                  ]}
                >
                  <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                    <span
                      style={{
                        flexShrink: 0,
                        marginTop: 6,
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: item.isRead ? token.colorBorder : token.colorError,
                      }}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ color: token.colorTextSecondary }}>{meta.icon}</span>
                        <div
                          style={{
                            fontWeight: item.isRead ? 400 : 600,
                            color: token.colorText,
                            fontSize: 13,
                          }}
                        >
                          {item.title}
                        </div>
                      </div>
                      {item.message && (
                        <div style={{ color: token.colorTextSecondary, fontSize: 12 }}>{item.message}</div>
                      )}
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 2, flexWrap: 'wrap' }}>
                        <span style={{ color: token.colorTextSecondary, fontSize: 11 }}>{formatTime(item.createdAt)}</span>
                        <Tag style={{ fontSize: 10, lineHeight: '14px' }}>{meta.label}</Tag>
                        {route && <span style={{ color: token.colorLink, fontSize: 11 }}>Open</span>}
                      </div>
                    </div>
                  </div>
                </List.Item>
              );
            }}
          />
        )}
      </div>
    </div>
  );

  return (
    <Dropdown
      trigger={['click']}
      open={open}
      onOpenChange={handleOpenChange}
      popupRender={() => panel}
    >
      <Tooltip title="Notifications">
        <span
          data-testid="notification-bell"
          role="button"
          aria-label="Notifications"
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
            color: token.colorWarning,
            background: token.colorWarningBg,
            border: `1px solid ${token.colorWarningBorder}`,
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
            <BellOutlined style={{ fontSize: 21, color: token.colorWarning }} />
          </Badge>
        </span>
      </Tooltip>
    </Dropdown>
  );
};

export default NotificationBell;