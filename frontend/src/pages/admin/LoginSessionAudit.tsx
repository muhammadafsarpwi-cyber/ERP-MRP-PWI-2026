import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Col, DatePicker, Empty, Result, Row, Select, Space, Spin, Table, Tag, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  FileExcelOutlined, FilePdfOutlined, HistoryOutlined, LogoutOutlined, PrinterOutlined, ReloadOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import { hasAdminRole } from '../../components/layout/adminRole';
import UserAvatar from '../../components/layout/UserAvatar';
import type { Mode } from '../../components/maintenanceDashboard/report';
import { PageHeader } from '../../components/shared';
import { usePermission } from '../../hooks/usePermission';
import apiService, { describeRequestError } from '../../services/api';
import { diagonalExpandIcon } from '../sales/salesAnalyticsUi';
import {
  EVENT_LABELS, EXPORT_LIMIT, agoLabel, dateTimePkt, dayLabel, defaultFilters, deviceLabel, exportAudit, rollForward,
  shiftDay, sumDaily, timePkt, todayPkt,
  type AuditFilters, type AuthEventType, type AuthHistoryRow, type DailyUserCount, type OnlineSession, type SessionsOverview,
} from './loginSessionAudit.model';
import './loginSessionAudit.css';

type HistoryView = 'events' | 'daily';

const DEFAULT_PAGE_SIZE = 25;
const EVENT_TAG: Record<AuthEventType, string> = {
  LOGIN: 'success',
  LOGOUT: 'default',
  SESSION_EXPIRED: 'warning',
  FORCE_LOGOUT: 'error',
};
const DAILY_TRUNCATED = 'This date range is too long to total in full, so the oldest days are left out. Choose a shorter range.';
const EVENT_OPTIONS = (Object.keys(EVENT_LABELS) as AuthEventType[]).map((value) => ({ value, label: EVENT_LABELS[value] }));

const fetchOverview = async (filters: AuditFilters, page: number, limit: number): Promise<SessionsOverview> =>
  (await apiService.get<{ data: SessionsOverview }>('/auth/admin/sessions-overview', { ...filters, page, limit })).data;

const Person: React.FC<{ name: string; username: string | null; avatar?: React.ReactNode }> = ({ name, username, avatar }) => (
  <div className="lsa-person">
    {avatar}
    <div>
      <strong>{name}</strong>
      {username && <span className="lsa-soft">{username}</span>}
    </div>
  </div>
);

const Kpi: React.FC<{ label: string; value?: number; note: string; accent?: boolean }> = ({ label, value, note, accent }) => (
  <Col xs={24} sm={12} lg={6}>
    <div className={`lsa-kpi${accent ? ' lsa-kpi--accent' : ''}`}>
      <div className="lsa-kpi-label">{label}</div>
      <div className="lsa-kpi-value">{value === undefined ? '—' : value.toLocaleString('en-US')}</div>
      <div className="lsa-kpi-note">{note}</div>
    </div>
  </Col>
);

const historyColumns: ColumnsType<AuthHistoryRow> = [
  { title: 'Time (PKT)', dataIndex: 'occurredAt', width: 190, render: (at: string) => <span className="lsa-num">{dateTimePkt(at)}</span> },
  {
    title: 'Event', dataIndex: 'eventType', width: 150,
    render: (type: AuthEventType) => <Tag color={EVENT_TAG[type]}>{EVENT_LABELS[type]}</Tag>,
  },
  { title: 'User', key: 'user', width: 210, render: (_, row) => <Person name={row.displayName} username={row.username} /> },
  { title: 'Role', dataIndex: 'roleName', width: 180, render: (role: string | null) => role || '—' },
  { title: 'Division', dataIndex: 'divisionName', width: 180, render: (division: string | null) => division || '—' },
  { title: 'Device', dataIndex: 'userAgent', width: 170, render: deviceLabel },
  { title: 'IP address', dataIndex: 'ipAddress', width: 150, render: (ip: string | null) => <span className="lsa-num">{ip || '—'}</span> },
];

const dailyColumns: ColumnsType<DailyUserCount> = [
  { title: 'Date', dataIndex: 'day', width: 170, render: (day: string) => <span className="lsa-num">{dayLabel(day)}</span> },
  { title: 'User', key: 'user', width: 230, render: (_, row) => <Person name={row.displayName} username={row.username} /> },
  ...([['Logins', 'logins'], ['Logouts', 'logouts'], ['Expired', 'expired'], ['Forced', 'forced']] as const).map(
    ([title, dataIndex]) => ({ title, dataIndex, width: 110, align: 'right' as const, className: 'lsa-num' }),
  ),
];

const EventDetails: React.FC<{ row: AuthHistoryRow }> = ({ row }) => (
  <dl className="lsa-details">
    <div><dt>{row.eventType === 'LOGIN' ? 'Signed in with' : 'Reason'}</dt><dd>{row.details || '—'}</dd></div>
    {row.actorName && <div><dt>Signed out by</dt><dd>{row.actorName}</dd></div>}
    <div><dt>Login time (PKT)</dt><dd>{dateTimePkt(row.loginAt)}</dd></div>
    <div><dt>Logout time (PKT)</dt><dd>{dateTimePkt(row.logoutAt)}</dd></div>
    <div><dt>Last seen at this event (PKT)</dt><dd>{dateTimePkt(row.lastSeenAt)}</dd></div>
    <div className="lsa-wide"><dt>Browser details</dt><dd>{row.userAgent || '—'}</dd></div>
  </dl>
);

/**
 * Who is online and who signed in or out. Nothing on this page polls: data is
 * read when it opens, on Refresh, on Apply Filters and on changing page.
 */
const AuditScreen: React.FC = () => {
  const { token } = theme.useToken();
  const { message, modal } = App.useApp();
  const [data, setData] = useState<SessionsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<Mode | null>(null);
  const [draft, setDraft] = useState<AuditFilters>(defaultFilters);
  const [applied, setApplied] = useState<AuditFilters>(draft);
  const [paging, setPaging] = useState({ page: 1, limit: DEFAULT_PAGE_SIZE });
  const [view, setView] = useState<HistoryView>('events');
  const chosenOn = useRef(todayPkt());
  const latestRequest = useRef(0);

  const load = useCallback(async (filters: AuditFilters, page: number, limit: number) => {
    const request = ++latestRequest.current;
    setLoading(true);
    try {
      const overview = await fetchOverview(filters, page, limit);
      if (request !== latestRequest.current) return;
      setData(overview);
      setApplied(filters);
      setPaging({ page, limit });
      setError(null);
    } catch (err) {
      if (request === latestRequest.current) setError(describeRequestError(err));
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(defaultFilters(), 1, DEFAULT_PAGE_SIZE);
  }, [load]);

  /** The applied filters again; a range ending today still does after midnight. */
  const refresh = () => {
    const current = rollForward(applied, chosenOn.current);
    if (current !== applied) {
      setDraft((previous) => rollForward(previous, chosenOn.current));
      chosenOn.current = todayPkt();
    }
    return load(current, current === applied ? paging.page : 1, paging.limit);
  };

  const applyFilters = (filters: AuditFilters) => {
    chosenOn.current = todayPkt();
    setDraft(filters);
    void load(filters, 1, paging.limit);
  };

  const confirmForceSignOut = (session: OnlineSession) => {
    modal.confirm({
      title: `Force sign out ${session.displayName}?`,
      content: `Their session on ${deviceLabel(session.userAgent)} ends now, and unsaved work there is lost. They can sign in again afterwards.`,
      okText: 'Force Sign Out',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await apiService.post(`/auth/admin/sessions/${session.sessionId}/force-sign-out`);
          message.success(`${session.displayName} was signed out`);
        } catch (err) {
          message.error(describeRequestError(err));
        }
        await refresh();
      },
    });
  };

  const runExport = async (mode: Mode) => {
    setExporting(mode);
    try {
      const full = await fetchOverview(applied, 1, EXPORT_LIMIT);
      if (full.history.total > full.history.rows.length) {
        message.warning(
          `Only the latest ${EXPORT_LIMIT.toLocaleString('en-US')} of ${full.history.total.toLocaleString('en-US')} events are included. Choose a shorter date range for the rest.`,
        );
      }
      if (full.dailyTruncated) message.warning(DAILY_TRUNCATED);
      await exportAudit(mode, full, applied);
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setExporting(null);
    }
  };

  const onlineColumns: ColumnsType<OnlineSession> = [
    {
      title: 'User', key: 'user', width: 240,
      render: (_, s) => (
        <Person name={s.displayName} username={s.username} avatar={<UserAvatar avatarUrl={s.avatarUrl} displayName={s.displayName} size={36} />} />
      ),
    },
    { title: 'Role', dataIndex: 'roleName', width: 180, render: (role: string | null) => role || '—' },
    { title: 'Division', dataIndex: 'divisionName', width: 180, render: (division: string | null) => division || '—' },
    {
      title: 'Login time (PKT)', dataIndex: 'loginAt', width: 190,
      render: (at: string, s) => (
        <>
          <div className="lsa-num">{dateTimePkt(at)}</div>
          {s.loginMethod === 'EXISTING' && <span className="lsa-soft">Before tracking started</span>}
        </>
      ),
    },
    {
      title: 'Last activity (PKT)', dataIndex: 'lastSeenAt', width: 180,
      render: (at: string) => (
        <>
          <div className="lsa-num">{timePkt(at)}</div>
          <span className="lsa-soft">{data && agoLabel(at, data.checkedAt)}</span>
        </>
      ),
    },
    { title: 'Logins today', dataIndex: 'loginsToday', width: 110, align: 'right', className: 'lsa-num' },
    { title: 'Logouts today', dataIndex: 'logoutsToday', width: 120, align: 'right', className: 'lsa-num' },
    {
      title: 'Device', key: 'device', width: 180,
      render: (_, s) => (
        <>
          <div>{deviceLabel(s.userAgent)}</div>
          <span className="lsa-soft lsa-num">{s.ipAddress}</span>
        </>
      ),
    },
    {
      title: 'Action', key: 'action', width: 160, fixed: 'right',
      render: (_, s) =>
        s.isCurrent ? (
          <Tag color="processing">Your session</Tag>
        ) : (
          <Button danger size="small" icon={<LogoutOutlined />} onClick={() => confirmForceSignOut(s)}>
            Force Sign Out
          </Button>
        ),
    },
  ];

  const summary = data?.summary;
  const totals = useMemo(() => sumDaily(data?.daily ?? []), [data]);
  const draftChanged = (['userId', 'eventType', 'from', 'to'] as const).some((key) => draft[key] !== applied[key]);
  const today = todayPkt();

  const vars = {
    '--lsa-gap': `${token.marginLG}px`,
    '--lsa-gap-sm': `${token.marginSM}px`,
    '--lsa-radius': `${token.borderRadiusLG}px`,
    '--lsa-font-sm': `${token.fontSizeSM}px`,
    '--lsa-surface': token.colorBgContainer,
    '--lsa-fill': token.colorFillAlter,
    '--lsa-border': token.colorBorder,
    '--lsa-border-soft': token.colorBorderSecondary,
    '--lsa-text': token.colorText,
    '--lsa-text-soft': token.colorTextSecondary,
    '--lsa-accent': token.colorPrimary,
    '--lsa-accent-hover': token.colorPrimaryHover,
    '--lsa-accent-bg': token.colorPrimaryBg,
    '--lsa-accent-text': token.colorPrimaryText,
    '--lsa-on-accent': token.colorTextLightSolid,
    '--lsa-shadow': token.boxShadowSecondary,
  } as React.CSSProperties;

  return (
    <div className="lsa-page" style={vars}>
      <PageHeader
        icon={<HistoryOutlined />}
        title="Login & Session Audit"
        subtitle="Who is online, and every login, logout and forced sign-out"
      />

      <div className="lsa-toolbar">
        <Button type="primary" size="large" icon={<ReloadOutlined />} loading={loading} onClick={() => void refresh()}>
          Refresh
        </Button>
        <span className="lsa-checked" role="status">
          {data ? <>Last checked at <strong>{timePkt(data.checkedAt)} PKT</strong></> : 'Not checked yet'}
        </span>
        <Space wrap className="lsa-push">
          {([
            ['excel', 'Export Excel', <FileExcelOutlined key="i" />],
            ['pdf', 'Export PDF', <FilePdfOutlined key="i" />],
            ['print', 'Print View', <PrinterOutlined key="i" />],
          ] as Array<[Mode, string, React.ReactNode]>).map(([mode, label, icon]) => (
            <Button
              key={mode}
              icon={icon}
              loading={exporting === mode}
              disabled={!data || (exporting !== null && exporting !== mode)}
              onClick={() => void runExport(mode)}
            >
              {label}
            </Button>
          ))}
        </Space>
      </div>

      {error && (
        <Alert
          type="error"
          showIcon
          message="The audit could not be loaded"
          description={`${error}${data ? ' The figures below are from the last successful check.' : ''}`}
        />
      )}

      <Row gutter={[24, 24]}>
        <Kpi
          accent
          label="Online Now"
          value={summary?.onlineUsers}
          note={
            data
              ? `${data.online.length} ${data.online.length === 1 ? 'session' : 'sessions'} active in the last ${data.onlineWindowMinutes} minutes`
              : 'Users active in the last 15 minutes'
          }
        />
        <Kpi label="Logins Today" value={summary?.loginsToday} note="Since 00:00 PKT" />
        <Kpi
          label="Logouts Today"
          value={summary?.logoutsToday}
          note={summary ? `Plus ${summary.expiredToday} expired and ${summary.forcedToday} forced` : 'Since 00:00 PKT'}
        />
        <Kpi label="Unique Users Today" value={summary?.uniqueUsersToday} note="Used the ERP since 00:00 PKT" />
      </Row>

      <section className="lsa-section" aria-label="Online Users Now">
        <div className="lsa-section-head"><h2>Online Users Now</h2></div>
        <Table<OnlineSession>
          rowKey="sessionId"
          size="middle"
          columns={onlineColumns}
          dataSource={data?.online ?? []}
          loading={loading}
          scroll={{ x: 1540 }}
          pagination={{ defaultPageSize: 10, hideOnSinglePage: true }}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No one is online right now." /> }}
        />
      </section>

      <section className="lsa-section" aria-label="Login & Logout History">
        <div className="lsa-section-head">
          <h2>Login &amp; Logout History</h2>
          <div role="group" aria-label="History view" className="lsa-pill-track lsa-push">
            {([['events', 'All events'], ['daily', 'Daily totals by user']] as Array<[HistoryView, string]>).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="lsa-filters">
          <div className="lsa-field">
            <span>User</span>
            <Select
              aria-label="User"
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="All users"
              style={{ width: 300 }}
              value={draft.userId}
              onChange={(userId?: string) => setDraft({ ...draft, userId })}
              // Several people share a username, so the email tells them apart.
              options={(data?.users ?? []).map((u) => ({ value: u.id, label: `${u.displayName} (${u.email})` }))}
            />
          </div>
          <div className="lsa-field">
            <span>Date range (PKT)</span>
            <DatePicker.RangePicker
              aria-label="Date range (PKT)"
              allowClear={false}
              format="DD MMM YYYY"
              value={[dayjs(draft.from), dayjs(draft.to)]}
              onChange={(range) => {
                if (range?.[0] && range[1]) {
                  setDraft({ ...draft, from: range[0].format('YYYY-MM-DD'), to: range[1].format('YYYY-MM-DD') });
                }
              }}
              presets={[
                { label: 'Today', value: [dayjs(today), dayjs(today)] },
                { label: 'Last 7 days', value: [dayjs(shiftDay(today, -6)), dayjs(today)] },
                { label: 'Last 30 days', value: [dayjs(shiftDay(today, -29)), dayjs(today)] },
                { label: 'Last 90 days', value: [dayjs(shiftDay(today, -89)), dayjs(today)] },
              ]}
            />
          </div>
          <div className="lsa-field">
            <span>Event type</span>
            <Select
              aria-label="Event type"
              allowClear
              placeholder="All events"
              style={{ width: 180 }}
              value={draft.eventType}
              onChange={(eventType?: AuthEventType) => setDraft({ ...draft, eventType })}
              options={EVENT_OPTIONS}
            />
          </div>
          <Button type="primary" ghost={!draftChanged} loading={loading} onClick={() => applyFilters(draft)}>
            Apply Filters
          </Button>
          <Button onClick={() => applyFilters(defaultFilters())}>Reset</Button>
        </div>

        {view === 'events' ? (
          <Table<AuthHistoryRow>
            rowKey="id"
            size="middle"
            columns={historyColumns}
            dataSource={data?.history.rows ?? []}
            loading={loading}
            scroll={{ x: 1280 }}
            expandable={{
              expandIcon: (props) => diagonalExpandIcon(props),
              expandedRowRender: (row) => <EventDetails row={row} />,
            }}
            pagination={{
              current: paging.page,
              pageSize: paging.limit,
              total: data?.history.total ?? 0,
              showSizeChanger: true,
              pageSizeOptions: [25, 50, 100],
              showTotal: (total) => `${total.toLocaleString('en-US')} ${total === 1 ? 'event' : 'events'}`,
              onChange: (page, limit) => void load(applied, limit === paging.limit ? page : 1, limit),
            }}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No logins or logouts match these filters." /> }}
          />
        ) : (
          <>
            {applied.eventType && (
              <Alert type="info" showIcon style={{ marginBottom: token.margin }} message="Daily totals count every event type; the event type filter does not apply here." />
            )}
            {data?.dailyTruncated && (
              <Alert type="warning" showIcon style={{ marginBottom: token.margin }} message={DAILY_TRUNCATED} />
            )}
            <Table<DailyUserCount>
              rowKey={(row) => `${row.day}:${row.userId}`}
              size="middle"
              columns={dailyColumns}
              dataSource={data?.daily ?? []}
              loading={loading}
              scroll={{ x: 840 }}
              pagination={{ defaultPageSize: 25, showSizeChanger: true, pageSizeOptions: [25, 50, 100] }}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No logins or logouts match these filters." /> }}
              summary={() =>
                data?.daily.length ? (
                  <Table.Summary.Row>
                    <Table.Summary.Cell index={0} colSpan={2}><strong>Total</strong></Table.Summary.Cell>
                    {[totals.logins, totals.logouts, totals.expired, totals.forced].map((total, index) => (
                      <Table.Summary.Cell key={index} index={index + 2} align="right" className="lsa-num">
                        <strong>{total.toLocaleString('en-US')}</strong>
                      </Table.Summary.Cell>
                    ))}
                  </Table.Summary.Row>
                ) : null
              }
            />
          </>
        )}
      </section>
    </div>
  );
};

/** A hidden menu entry is not access control, so a typed address is checked too; the server refuses it as well. */
const LoginSessionAudit: React.FC = () => {
  const { user, isLoaded } = usePermission();
  const navigate = useNavigate();

  if (!isLoaded) {
    return <div style={{ textAlign: 'center' }}><Spin /></div>;
  }
  if (!hasAdminRole(user)) {
    return (
      <Result
        status="403"
        title="Administrators only"
        subTitle="Only an Administrator or Super Administrator can open the login and session audit."
        extra={<Button type="primary" onClick={() => navigate('/dashboard')}>Go to Dashboard</Button>}
      />
    );
  }
  return <AuditScreen />;
};

export default LoginSessionAudit;
