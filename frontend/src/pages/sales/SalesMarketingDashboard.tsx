/* ─────────────────────────────────────────────────────────────────────────────
 * SalesMarketingDashboard — executive Sales & Marketing view built only on the
 * read-only Sales Orders, posted Delivery Notes and Sales Invoices lists.
 * Filters are drafted locally and queried only on "Apply Filters".
 * ──────────────────────────────────────────────────────────────────────────── */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App as AntApp, Col, Empty, Row, Skeleton, Spin, theme } from 'antd';
import { RiseOutlined } from '@ant-design/icons';
import { OrbitalDualRingLoader } from '../../components/shared/LoadingState';
import IndustrialLoader from '../../components/salesMarketing/IndustrialLoader';
import PageHeader from '../../components/shared/PageHeader';
import FilterBar from '../../components/salesMarketing/FilterBar';
import KpiStrip from '../../components/salesMarketing/KpiStrip';
import PeriodComparisonChart from '../../components/salesMarketing/PeriodComparisonChart';
import PipelineBoard from '../../components/salesMarketing/PipelineBoard';
import DispatchScheduleCalendar from '../../components/salesMarketing/DispatchScheduleCalendar';
import TopCustomersCard from '../../components/salesMarketing/TopCustomersCard';
import OrderBalanceTable from '../../components/salesMarketing/OrderBalanceTable';
import CustomerRankingTicker, { TICKER_RESERVED_SPACE } from '../../components/salesMarketing/CustomerRankingTicker';
import { useSalesMarketingData } from '../../components/salesMarketing/useSalesMarketingData';
import { DEFAULT_FILTERS, type DashboardFilters } from '../../components/salesMarketing/salesMarketingData';
import {
  exportDashboardExcel,
  exportDashboardPdf,
  formatPkt,
  printDashboard,
  type ExportContext,
} from '../../components/salesMarketing/salesMarketingExport';

// ===================== EXECUTIVE LOADING STATE =====================

const SkeletonCard: React.FC<{ height: number; rows?: number; style?: React.CSSProperties }> = ({ height, rows = 2, style }) => {
  const { token } = theme.useToken();
  return (
    <div
      aria-hidden="true"
      style={{
        height,
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        padding: token.paddingLG,
        boxShadow: token.boxShadowTertiary,
        overflow: 'hidden',
        ...style,
      }}
    >
      <Skeleton active title={{ width: '40%' }} paragraph={{ rows, width: ['70%', '55%', '80%', '60%'].slice(0, rows) }} />
    </div>
  );
};

export interface ExecutiveLoadingStateProps {
  title: string;
  subtitle: string;
}

/**
 * Full-viewport loading state for executive dashboards: a centered, elevated
 * loader card over a faint skeleton preview of the KPI strip and charts.
 */
export const ExecutiveLoadingState: React.FC<ExecutiveLoadingStateProps> = ({ title, subtitle }) => {
  const { token } = theme.useToken();
  return (
    <div role="status" aria-live="polite" aria-busy="true" style={{ position: 'relative', minHeight: '52vh' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 24, opacity: 0.55, pointerEvents: 'none' }}>
        <Row gutter={[24, 24]}>
          {[0, 1, 2, 3].map((i) => (
            <Col key={i} xs={24} sm={12} xl={6}>
              <SkeletonCard height={168} />
            </Col>
          ))}
        </Row>
        <Row gutter={[24, 24]}>
          <Col xs={24} xl={16}>
            <SkeletonCard height={340} rows={4} />
          </Col>
          <Col xs={24} xl={8}>
            <SkeletonCard height={340} rows={4} />
          </Col>
        </Row>
      </div>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          minHeight: '52vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: token.paddingLG,
        }}
      >
        <div
          style={{
            maxWidth: 460,
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: token.marginSM,
            textAlign: 'center',
            padding: `${token.paddingXL}px ${token.paddingLG}px`,
            background: token.colorBgElevated,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: token.borderRadiusLG * 1.5,
            boxShadow: token.boxShadowSecondary,
          }}
        >
          <IndustrialLoader size={128} />
          <div style={{ fontSize: token.fontSizeHeading4, fontWeight: 700, color: token.colorText, marginTop: token.marginXS }}>
            {title}
          </div>
          <div style={{ fontSize: token.fontSize, color: token.colorTextSecondary, maxWidth: 380 }}>{subtitle}</div>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              marginTop: token.marginXS,
              padding: '2px 10px',
              borderRadius: 12,
              fontSize: 11,
              fontWeight: 600,
              letterSpacing: 0.4,
              color: token.colorPrimary,
              background: token.colorPrimaryBg,
              border: `1px solid ${token.colorPrimaryBorder}`,
            }}
          >
            <span className="smd-core-hub" style={{ width: 6, height: 6, borderRadius: '50%', background: token.colorPrimary }} />
            LIVE DATABASE QUERY
          </span>
        </div>
      </div>
    </div>
  );
};

const SalesMarketingDashboard: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();
  const { summary, loading, error, customers, apply, scopeFor, holidays, divisionIdFor } = useSalesMarketingData();
  const [draftFilters, setDraftFilters] = useState<DashboardFilters>(DEFAULT_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState<DashboardFilters>(DEFAULT_FILTERS);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);

  const runQuery = useCallback(
    async (filters: DashboardFilters) => {
      setAppliedFilters(filters);
      await apply(filters);
      setLoadedAt(new Date());
    },
    [apply],
  );

  // Initial load with the defaults (This Month, All Divisions). After that, only Apply Filters queries.
  useEffect(() => {
    void runQuery(DEFAULT_FILTERS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dirty = useMemo(() => JSON.stringify(draftFilters) !== JSON.stringify(appliedFilters), [draftFilters, appliedFilters]);

  const exportContext = (): ExportContext | null => {
    if (!summary) return null;
    const customerLabel = appliedFilters.customerId
      ? customers.find((c) => c.value === appliedFilters.customerId)?.label || 'Selected customer'
      : 'All Customers';
    return { summary, customerLabel };
  };

  const runExport = (kind: 'excel' | 'pdf' | 'print') => {
    const ctx = exportContext();
    if (!ctx) return;
    try {
      if (kind === 'excel') exportDashboardExcel(ctx);
      else if (kind === 'pdf') exportDashboardPdf(ctx);
      else printDashboard(ctx);
    } catch {
      message.error('Export failed. Please try again.');
    }
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: token.margin,
        minHeight: '100%',
        // Room under the Kanban board for the ticker pinned to the window bottom.
        paddingBottom: summary ? TICKER_RESERVED_SPACE : 0,
      }}
    >
      <PageHeader
        icon={<RiseOutlined />}
        title="Sales & Marketing Dashboard"
        subtitle={
          loadedAt
            ? `Ordered, dispatched and remaining quantities · updated ${formatPkt(loadedAt)}`
            : 'Ordered, dispatched and remaining quantities'
        }
      />

      <FilterBar
        draft={draftFilters}
        onDraftChange={setDraftFilters}
        onApply={() => void runQuery(draftFilters)}
        onReset={() => setDraftFilters(DEFAULT_FILTERS)}
        dirty={dirty}
        loading={loading}
        customers={customers}
        canExport={Boolean(summary) && !loading}
        onExportExcel={() => runExport('excel')}
        onExportPdf={() => runExport('pdf')}
        onPrint={() => runExport('print')}
      />

      {error && <Alert type="error" showIcon message="Could not load the dashboard" description={error} />}

      {!summary && loading ? (
        <ExecutiveLoadingState
          title="Loading Sales & Marketing Analytics..."
          subtitle="Aggregating verified orders, dispatches, and collections"
        />
      ) : (
      <Spin
        spinning={loading}
        size="large"
        indicator={<OrbitalDualRingLoader size="large" />}
      >
        {summary ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: token.margin }}>
            <KpiStrip summary={summary} />
            <Row gutter={[16, 16]}>
              <Col xs={24} xl={16}>
                <PeriodComparisonChart summary={summary} />
              </Col>
              <Col xs={24} xl={8}>
                <TopCustomersCard summary={summary} />
              </Col>
            </Row>
            <OrderBalanceTable summary={summary} />
            <PipelineBoard summary={summary} />
            <DispatchScheduleCalendar
              filters={appliedFilters}
              initialMonth={summary.period.end}
              holidays={holidays}
              customers={customers}
              scopeFor={scopeFor}
              divisionIdFor={divisionIdFor}
            />
          </div>
        ) : (
          <Empty description="Choose filters and click Apply Filters" style={{ padding: token.paddingXL }} />
        )}
      </Spin>
      )}

      {summary && <CustomerRankingTicker summary={summary} />}
    </div>
  );
};

export default SalesMarketingDashboard;
