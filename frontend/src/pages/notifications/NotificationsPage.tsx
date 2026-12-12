import React, { useCallback, useEffect, useRef, useState } from 'react';
import { App, Badge, Button, Card, List, Popconfirm, Space, Tabs, Typography, theme } from 'antd';
import { BellOutlined, CheckOutlined, DeleteOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import apiService from '../../services/api';
import { PageHeader } from '../../components/shared';
import { NOTIFICATIONS_CHANGED_EVENT } from '../../components/layout/headerInboxState';
import { notificationRoute } from '../../components/layout/notificationRoutes';
import { usePermission } from '../../hooks/usePermission';

interface NotificationRow {
  id: string;
  title: string;
  message: string | null;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  createdAt: string;
}

const PAGE_SIZE = 20;

/** Reloads this page and the header bell. */
const notifyChanged = () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));

const NotificationsPage: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const { canAny } = usePermission();
  const navigate = useNavigate();
  const [rows, setRows] = useState<NotificationRow[]>([]);
  const [total, setTotal] = useState(0);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [tabKey, setTabKey] = useState<'all' | 'unread'>('all');
  const [page, setPage] = useState(1);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    try {
      const [list, unread] = await Promise.all([
        apiService.get<{ data: NotificationRow[]; total: number }>('/notifications/paginated', { page, limit: PAGE_SIZE, filter: tabKey }),
        apiService.get<{ data: { count: number } }>('/notifications/unread-count'),
      ]);
      if (request !== requestRef.current) return;
      setRows(list.data || []);
      setTotal(list.total || 0);
      setUnreadCount(unread.data?.count || 0);
      // Reading the last item of the last page leaves that page empty.
      if (!list.data?.length && page > 1) setPage(1);
    } catch {
      if (request === requestRef.current) message.error('Could not load notifications.');
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [message, page, tabKey]);

  useEffect(() => {
    void load();
    const onChanged = () => void load();
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, onChanged);
  }, [load]);

  const run = async (request: () => Promise<unknown>, failure: string, success?: string) => {
    try {
      await request();
      if (success) message.success(success);
      notifyChanged();
    } catch {
      message.error(failure);
    }
  };
  const markRead = (id: string) => run(
    () => apiService.post(`/notifications/${id}/read`, undefined, { silent: true }), 'Could not mark the notification as read.');
  const markAllRead = () => run(
    () => apiService.post('/notifications/read-all', undefined, { silent: true }), 'Could not mark notifications as read. Please try again.');
  const deleteAll = () => run(
    () => apiService.delete('/notifications'), 'Could not delete notifications. Please try again.', 'All notifications deleted');

  return (
    <div>
      <PageHeader icon={<BellOutlined />} title="Notifications" showBreadcrumbs
        subtitle="View and manage your ERP notifications"
        extra={
          <Space wrap>
            <Badge count={unreadCount}>
              <Button type="primary" icon={<CheckOutlined />} disabled={unreadCount === 0} onClick={() => void markAllRead()}>Mark all read</Button>
            </Badge>
            <Popconfirm title="Delete all notifications?" description="Your notifications will be permanently deleted."
              okText="Delete All" cancelText="Cancel" okButtonProps={{ danger: true }} placement="bottomRight" onConfirm={deleteAll}>
              <Button danger icon={<DeleteOutlined />} disabled={total === 0 && unreadCount === 0}>Delete All</Button>
            </Popconfirm>
          </Space>
        } />
      <Card style={{ marginTop: 12 }}>
        <Tabs activeKey={tabKey} onChange={(key) => { setTabKey(key as 'all' | 'unread'); setPage(1); }} items={[
          { key: 'all', label: tabKey === 'all' ? `All (${total})` : 'All' },
          { key: 'unread', label: `Unread (${unreadCount})` },
        ]} />
        <List
          loading={loading}
          dataSource={rows}
          locale={{ emptyText: 'No notifications' }}
          pagination={total > PAGE_SIZE ? { current: page, pageSize: PAGE_SIZE, total, onChange: setPage, showSizeChanger: false } : false}
          renderItem={(item) => {
            const route = notificationRoute(item.entityType, item.entityId, canAny);
            return (
              <List.Item
                actions={[
                  ...(route ? [<Button key="open" size="small" type="link" onClick={() => { if (!item.isRead) void markRead(item.id); navigate(route); }}>Open</Button>] : []),
                  ...(item.isRead ? [] : [<Button key="read" size="small" onClick={() => void markRead(item.id)}>Mark read</Button>]),
                ]}
                style={{
                  background: item.isRead ? 'transparent' : token.colorPrimaryBg, padding: '12px 16px',
                  borderRadius: token.borderRadius, marginBottom: 4,
                }}
              >
                <List.Item.Meta
                  title={<Space>{!item.isRead && <Badge status="processing" />}<Typography.Text strong={!item.isRead}>{item.title}</Typography.Text></Space>}
                  description={
                    <div>
                      {item.message && <div style={{ color: token.colorTextSecondary }}>{item.message}</div>}
                      <span style={{ color: token.colorTextSecondary, fontSize: 12 }}>
                        {[item.entityType?.replace(/_/g, ' '), new Date(item.createdAt).toLocaleString()].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                  }
                />
              </List.Item>
            );
          }}
        />
      </Card>
    </div>
  );
};

export default NotificationsPage;
