/* ─────────────────────────────────────────────────────────────────────────────
 * SalesMarketingDashboard — executive Sales & Marketing view built only on the
 * read-only Sales Orders, posted Delivery Notes and Sales Invoices lists.
 * Filters are drafted locally and queried only on "Apply Filters".
 * ──────────────────────────────────────────────────────────────────────────── */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App as AntApp, Col, Empty, Row, Spin, theme } from 'antd';
import { RiseOutlined } from '@ant-design/icons';
import PageHeader from '../../components/shared/PageHeader';
import FilterBar from '../../components/salesMarketing/FilterBar';
import KpiStrip from '../../components/salesMarketing/KpiStrip';
import PeriodComparisonChart from '../../components/salesMarketing/PeriodComparisonChart';
import PipelineBoard from '../../components/salesMarketing/PipelineBoard';
import TopCustomersCard from '../../components/salesMarketing/TopCustomersCard';
import CustomerRankingTicker from '../../components/salesMarketing/CustomerRankingTicker';
import { useSalesMarketingData } from '../../components/salesMarketing/useSalesMarketingData';
import { DEFAULT_FILTERS, type DashboardFilters } from '../../components/salesMarketing/salesMarketingData';
import {
  exportDashboardExcel,
  exportDashboardPdf,
  formatPkt,
  printDashboard,
  type ExportContext,
} from '../../components/salesMarketing/salesMarketingExport';

const SalesMarketingDashboard: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();
  const { summary, loading, error, customers, apply } = useSalesMarketingData();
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: token.margin, minHeight: '100%' }}>
      <PageHeader
        icon={<RiseOutlined />}
        title="Sales & Marketing Dashboard"
        subtitle={
          loadedAt
            ? `Orders, verified dispatches and collections · updated ${formatPkt(loadedAt)}`
            : 'Orders, verified dispatches and collections'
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

      <Spin spinning={loading} tip="Loading dashboard...">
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
            <PipelineBoard summary={summary} />
          </div>
        ) : (
          !loading && <Empty description="Choose filters and click Apply Filters" style={{ padding: token.paddingXL }} />
        )}
      </Spin>

      {summary && <CustomerRankingTicker summary={summary} />}
    </div>
  );
};

export default SalesMarketingDashboard;
