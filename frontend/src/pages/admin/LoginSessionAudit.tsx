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
  EVENT_LABELS, EXPORT_LIMIT, OPEN_EXPORT_LIMIT, STATUS_LABELS, agoLabel, dateTimePkt, dayLabel, defaultFilters, deviceLabel,
  exportAudit, plural, rollForward, shiftDay, sumDaily, timePkt, todayPkt,
  type AuditFilters, type AuthEventType, type AuthHistoryRow, type DailyUserCount, type OpenSession, type OpenSessionFilters,
  type OpenSessionStatus, type SessionsOverview,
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

const STATUS_OPTIONS = (Object.keys(STATUS_LABELS) as OpenSessionStatus[]).map((value) => ({ value, label: STATUS_LABELS[value] }));

/** Everything that decides what the page shows; one request loads it all. */
interface AuditQuery {
  open: OpenSessionFilters;
  openPage: number;
  openLimit: number;
  history: AuditFilters;
  page: number;
  limit: number;
}

const firstQuery = (): AuditQuery => ({
  open: {}, openPage: 1, openLimit: DEFAULT_PAGE_SIZE, history: defaultFilters(), page: 1, limit: DEFAULT_PAGE_SIZE,
});

const fetchOverview = async ({ open, openPage, openLimit, history, page, limit }: AuditQuery): Promise<SessionsOverview> =>
  (await apiService.get<{ data: SessionsOverview }>('/auth/admin/sessions-overview', {
    ...history, page, limit,
    sessionUserId: open.userId, sessionStatus: open.status, sessionPage: openPage, sessionLimit: openLimit,
  })).data;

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
  const [query, setQuery] = useState<AuditQuery>(firstQuery);
  const [draft, setDraft] = useState<AuditFilters>(query.history);
  const [openDraft, setOpenDraft] = useState<OpenSessionFilters>(query.open);
  const [view, setView] = useState<HistoryView>('events');
  const chosenOn = useRef(todayPkt());
  const latestRequest = useRef(0);

  const load = useCallback(async (wanted: AuditQuery) => {
    const request = ++latestRequest.current;
    setLoading(true);
    try {
      let next = wanted;
      let overview = await fetchOverview(next);
      const { rows, total } = overview.sessions;
      if (!rows.length && total > 0 && request === latestRequest.current) {
        // Sessions ended since, so this page of open sessions no longer exists: show the last one.
        next = { ...next, openPage: Math.ceil(total / next.openLimit) };
        overview = await fetchOverview(next);
      }
      if (request !== latestRequest.current) return;
      setData(overview);
      setQuery(next);
      setError(null);
    } catch (err) {
      if (request === latestRequest.current) setError(describeRequestError(err));
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(firstQuery());
  }, [load]);

  /** The applied filters again; a range ending today still does after midnight. */
  const refresh = () => {
    const history = rollForward(query.history, chosenOn.current);
    if (history === query.history) return load(query);
    const previousDay = chosenOn.current;
    setDraft((previous) => rollForward(previous, previousDay));
    chosenOn.current = todayPkt();
    return load({ ...query, history, page: 1 });
  };

  const applyFilters = (filters: AuditFilters) => {
    chosenOn.current = todayPkt();
    setDraft(filters);
    void load({ ...query, history: filters, page: 1 });
  };

  const applyOpenFilters = (open: OpenSessionFilters) => {
    setOpenDraft(open);
    void load({ ...query, open, openPage: 1 });
  };

  const confirmForceSignOut = (session: OpenSession) => {
    modal.confirm({
      title: `Force sign out ${session.displayName}?`,
      content: (
        <>
          <p>
            Their session on {deviceLabel(session.userAgent)}, last active {dateTimePkt(session.lastSeenAt)} PKT, ends now, and
            unsaved work there is lost.
          </p>
          <p>Only this session ends. They can sign in again afterwards.</p>
        </>
      ),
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
      const full = await fetchOverview({ ...query, page: 1, limit: EXPORT_LIMIT, openPage: 1, openLimit: OPEN_EXPORT_LIMIT });
      if (full.sessions.total > full.sessions.rows.length) {
        message.warning(
          `Only the first ${OPEN_EXPORT_LIMIT.toLocaleString('en-US')} of ${full.sessions.total.toLocaleString('en-US')} open sessions are included. Filter by user for the rest.`,
        );
      }
      if (full.history.total > full.history.rows.length) {
        message.warning(
          `Only the latest ${EXPORT_LIMIT.toLocaleString('en-US')} of ${full.history.total.toLocaleString('en-US')} events are included. Choose a shorter date range for the rest.`,
        );
      }
      if (full.dailyTruncated) message.warning(DAILY_TRUNCATED);
      await exportAudit(mode, full, query.history, query.open);
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setExporting(null);
    }
  };

  const openColumns: ColumnsType<OpenSession> = [
    {
      title: 'Status', dataIndex: 'status', width: 100,
      render: (status: OpenSessionStatus) => (
        <Tag className="lsa-status" color={status === 'ONLINE' ? 'success' : 'warning'}>{STATUS_LABELS[status]}</Tag>
      ),
    },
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
      title: 'Last activity (PKT)', dataIndex: 'lastSeenAt', width: 190,
      render: (at: string) => (
        <>
          <div className="lsa-num">{dateTimePkt(at)}</div>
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
  const draftChanged = (['userId', 'eventType', 'from', 'to'] as const).some((key) => draft[key] !== query.history[key]);
  const openDraftChanged = openDraft.userId !== query.open.userId || openDraft.status !== query.open.status;
  // Several people share a username, so the email tells them apart.
  const userOptions = (data?.users ?? []).map((u) => ({ value: u.id, label: `${u.displayName} (${u.email})` }));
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
        subtitle="Every open session, and every login, logout and forced sign-out"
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
              ? `${plural(data.summary.onlineSessions, 'session')} active in the last ${data.onlineWindowMinutes} minutes`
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

      <section className="lsa-section" aria-label="Open Sessions">
        <div className="lsa-section-head">
          <h2>Open Sessions</h2>
          {summary && (
            <>
              <Tag className="lsa-status" color="success">{summary.onlineSessions.toLocaleString('en-US')} online</Tag>
              <Tag className="lsa-status" color="warning">{summary.idleSessions.toLocaleString('en-US')} idle</Tag>
            </>
          )}
        </div>
        <p className="lsa-hint">
          Idle sessions have not used the ERP for more than {data?.onlineWindowMinutes ?? 15} minutes but are still signed in. For
          a lost phone, find its session here and force it to sign out.
        </p>
        <div className="lsa-filters">
          <div className="lsa-field">
            <span>User</span>
            <Select
              aria-label="User with open sessions"
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="All users"
              style={{ width: 300 }}
              value={openDraft.userId}
              onChange={(userId?: string) => setOpenDraft({ ...openDraft, userId })}
              options={userOptions}
            />
          </div>
          <div className="lsa-field">
            <span>Status</span>
            <Select
              aria-label="Session status"
              allowClear
              placeholder="Online and Idle"
              style={{ width: 180 }}
              value={openDraft.status}
              onChange={(status?: OpenSessionStatus) => setOpenDraft({ ...openDraft, status })}
              options={STATUS_OPTIONS}
            />
          </div>
          <Button type="primary" ghost={!openDraftChanged} loading={loading} onClick={() => applyOpenFilters(openDraft)}>
            Apply Filters
          </Button>
          <Button onClick={() => applyOpenFilters({})}>Reset</Button>
        </div>
        <Table<OpenSession>
          rowKey="sessionId"
          size="middle"
          columns={openColumns}
          dataSource={data?.sessions.rows ?? []}
          loading={loading}
          scroll={{ x: 1650 }}
          pagination={{
            current: query.openPage,
            pageSize: query.openLimit,
            total: data?.sessions.total ?? 0,
            showSizeChanger: true,
            pageSizeOptions: [25, 50, 100],
            showTotal: (total) => plural(total, 'open session'),
            onChange: (page, limit) => void load({ ...query, openPage: limit === query.openLimit ? page : 1, openLimit: limit }),
          }}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No open sessions match these filters." /> }}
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
              options={userOptions}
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
              current: query.page,
              pageSize: query.limit,
              total: data?.history.total ?? 0,
              showSizeChanger: true,
              pageSizeOptions: [25, 50, 100],
              showTotal: (total) => plural(total, 'event'),
              onChange: (page, limit) => void load({ ...query, page: limit === query.limit ? page : 1, limit }),
            }}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No logins or logouts match these filters." /> }}
          />
        ) : (
          <>
            {query.history.eventType && (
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
