import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Space, Button, Spin, Alert, Row, Col, Card, Grid, theme } from 'antd';
import {
  DashboardOutlined,
  ReloadOutlined,
  ApartmentOutlined,
  BranchesOutlined,
  BuildOutlined,
  ShopOutlined,
  TagsOutlined,
} from '@ant-design/icons';
import type { Dayjs } from 'dayjs';
import StoreFilterBar, {
  resolveStoreDateRange,
  type StoreDatePreset,
} from './components/StoreFilterBar';

import { useNavigate } from 'react-router-dom';
import PageHeader from '../../components/shared/PageHeader';
import usePermission from '../../hooks/usePermission';
import dashboardService, { type FilterOption } from '../../services/dashboardService';
import { describeRequestError } from '../../services/api';
import {
  fetchStoreDashboardSummary,
  fetchStores,
  type StoreOption,
  type StoreDashboardSummary,
  type DashboardFilters,
  ITEM_TYPES,
} from '../../services/storeDashboard';
import KpiCards from './components/dashboard/kpiCards';
import WorkflowSteps from './components/dashboard/workflowSteps';
import PendingApprovals from './components/dashboard/pendingApprovals';
import QuickActions from './components/dashboard/quickActions';
import StoreStockSummary from './components/dashboard/storeStockSummary';
import ProcurementFunnel from './components/dashboard/procurementFunnel';
import RecentActivity from './components/dashboard/recentActivity';
import LowStockQueue from './components/dashboard/lowStockQueue';
import ReportCards from './components/dashboard/reportCards';
import NippleImportAlertBanner from '../../components/analytics/NippleImportAlertBanner';

const { useBreakpoint } = Grid;

const KPI_PATHS: Record<string, string> = {
  totalStores: '/store/stock-balance',
  totalStoreItems: '/store/stock-balance',
  lowStockItems: '/store/low-stock',
  pendingRequests: '/store/material-requests',
  pendingPrs: '/procurement/requisitions',
  pendingManagerApprovals: '/store/pending-approvals',
  pendingGmApprovals: '/store/pending-approvals',
  pendingReceipts: '/store/material-receipts',
  overdueDeliveries: '/store/low-stock',
};

const sectionCardTitle = (title: string, subtitle?: string) => (
  <Space direction="vertical" size={0}>
    <span style={{ fontSize: 15, fontWeight: 600 }}>{title}</span>
    {subtitle ? (
      <span style={{ fontSize: 12, color: 'var(--theme-text-muted)', fontWeight: 400 }}>{subtitle}</span>
    ) : null}
  </Space>
);

interface DraftFilters {
  divisionId?: string;
  sectionId?: string;
  departmentId?: string;
  storeId?: string;
  itemType?: string;
  range?: [Dayjs, Dayjs];
}

const StoreDashboard: React.FC = () => {
  const { token } = theme.useToken();
  const screens = useBreakpoint();
  const navigate = useNavigate();
  const { can } = usePermission();

  const [summary, setSummary] = useState<StoreDashboardSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [stores, setStores] = useState<StoreOption[]>([]);
  const [divisions, setDivisions] = useState<FilterOption[]>([]);
  const [sections, setSections] = useState<FilterOption[]>([]);
  const [departments, setDepartments] = useState<FilterOption[]>([]);

  const [draft, setDraft] = useState<DraftFilters>({});
  const [applied, setApplied] = useState<DashboardFilters>({});
  const [datePreset, setDatePreset] = useState<StoreDatePreset>('ALL');
  const [customDateRange, setCustomDateRange] = useState<[Dayjs, Dayjs] | null>(null);
  const [searchText, setSearchText] = useState<string>('');
  // Client-side only store filter for StoreStockSummary (separate from server-side applied filters)
  const [stockSummaryStoreId, setStockSummaryStoreId] = useState<string | undefined>();

  useEffect(() => {
    fetchStores().then(setStores).catch(() => setStores([]));
    dashboardService
      .getFilterDivisions()
      .then((res) => res.data)
      .then(setDivisions)
      .catch(() => setDivisions([]));
  }, []);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchStoreDashboardSummary(applied);
        setSummary(data);
      } catch (err: any) {
        setError(describeRequestError(err));
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [applied]);

  const loadDepartmentOptions = useCallback(async (divisionId?: string, sectionId?: string) => {
    try {
      const res = await dashboardService.getFilterDepartments(divisionId, sectionId);
      setDepartments(res.data);
      return res.data;
    } catch {
      setDepartments([]);
      return [];
    }
  }, []);

  const handleDivisionChange = async (value?: string) => {
    const next: DraftFilters = {
      ...draft,
      divisionId: value,
      sectionId: undefined,
      departmentId: undefined,
      storeId: undefined,
    };
    setDraft(next);
    if (value) {
      try {
        const res = await dashboardService.getFilterSections(value);
        setSections(res.data);
      } catch {
        setSections([]);
      }
    } else {
      setSections([]);
    }
    loadDepartmentOptions(value, undefined);
  };

  const handleSectionChange = async (value?: string) => {
    const next: DraftFilters = {
      ...draft,
      sectionId: value,
      departmentId: undefined,
      storeId: undefined,
    };
    setDraft(next);
    loadDepartmentOptions(draft.divisionId, value);
  };

  const handleDepartmentChange = (value?: string) => {
    const next: DraftFilters = {
      ...draft,
      departmentId: value,
      storeId: undefined,
    };
    setDraft(next);
  };

  const handleItemTypeChange = (value?: string) => {
    const cleanVal = value === 'ALL' ? undefined : value;
    setDraft((prev) => ({ ...prev, itemType: cleanVal }));
    setApplied((prev) => ({ ...prev, itemType: cleanVal }));
  };

  // StoreStockSummary dropdown: client-side only filtering (does NOT trigger API re-fetch)
  const handleStoreFilterChange = (value?: string) => {
    const cleanVal = value === 'ALL' ? undefined : value;
    setStockSummaryStoreId(cleanVal);
  };

  const filteredStores = useMemo(() => {
    return stores.filter((s) => {
      if (draft.divisionId && s.divisionId && s.divisionId !== draft.divisionId) return false;
      if (draft.sectionId && s.sectionId && s.sectionId !== draft.sectionId) return false;
      if (draft.departmentId && s.departmentId && s.departmentId !== draft.departmentId) return false;
      return true;
    });
  }, [stores, draft.divisionId, draft.sectionId, draft.departmentId]);

  const applyFilters = () => {
    const filters: DashboardFilters = {};
    if (draft.divisionId) filters.divisionId = draft.divisionId;
    if (draft.sectionId) filters.sectionId = draft.sectionId;
    if (draft.departmentId) filters.departmentId = draft.departmentId;
    if (draft.storeId) filters.storeId = draft.storeId;
    if (draft.itemType && draft.itemType !== 'ALL') filters.itemType = draft.itemType;
    if (draft.range && draft.range[0] && draft.range[1]) {
      filters.dateFrom = draft.range[0].format('YYYY-MM-DD');
      filters.dateTo = draft.range[1].format('YYYY-MM-DD');
    }
    setApplied(filters);
  };

  const handleDatePresetChange = (preset: StoreDatePreset, custom: [Dayjs, Dayjs] | null) => {
    setDatePreset(preset);
    setCustomDateRange(custom);
    const range = resolveStoreDateRange(preset, custom);
    if (range) {
      setDraft((prev) => ({ ...prev, range }));
      setApplied((prev) => ({
        ...prev,
        dateFrom: range[0].format('YYYY-MM-DD'),
        dateTo: range[1].format('YYYY-MM-DD'),
      }));
    } else {
      setDraft((prev) => ({ ...prev, range: undefined }));
      setApplied((prev) => {
        const next = { ...prev };
        delete next.dateFrom;
        delete next.dateTo;
        return next;
      });
    }
  };

  return (
    <div style={{ padding: '16px 24px 32px' }}>
      <PageHeader icon={<DashboardOutlined />} title="Store Dashboard" subtitle="Store operations control center" />

      <NippleImportAlertBanner marginBottom={14} />

      <StoreFilterBar
        loading={loading}
        dateRange={{
          preset: datePreset,
          custom: customDateRange,
          allowAll: true,
          onChange: handleDatePresetChange,
        }}
        fields={[
          {
            key: 'divisionId',
            label: 'Division',
            icon: <ApartmentOutlined />,
            allLabel: 'All Divisions',
            options: divisions.map((d) => ({ value: d.id, label: d.name })),
            value: applied.divisionId,
            clears: ['sectionId', 'departmentId', 'storeId'],
          },
          {
            key: 'sectionId',
            label: 'Section',
            icon: <BranchesOutlined />,
            allLabel: 'All Sections',
            options: sections.map((s) => ({ value: s.id, label: s.name })),
            value: applied.sectionId,
            clears: ['departmentId', 'storeId'],
          },
          {
            key: 'departmentId',
            label: 'Department',
            icon: <BuildOutlined />,
            allLabel: 'All Departments',
            options: departments.map((dp) => ({ value: dp.id, label: dp.name })),
            value: applied.departmentId,
            clears: ['storeId'],
          },
          {
            key: 'storeId',
            label: 'Warehouse',
            icon: <ShopOutlined />,
            allLabel: 'All Stores',
            options: (d) =>
              stores
                .filter((s) => {
                  if (d.divisionId && s.divisionId && s.divisionId !== d.divisionId) return false;
                  if (d.sectionId && s.sectionId && s.sectionId !== d.sectionId) return false;
                  if (d.departmentId && s.departmentId && s.departmentId !== d.departmentId) return false;
                  return true;
                })
                .map((s) => ({ value: s.id, label: `${s.storeCode} - ${s.storeName}` })),
            value: applied.storeId,
          },
          {
            key: 'itemType',
            label: 'Item Type',
            icon: <TagsOutlined />,
            allLabel: 'All Item Types',
            options: ITEM_TYPES.filter((t) => t.value !== 'ALL').map((t) => ({ value: t.value, label: t.label })),
            value: applied.itemType,
          },
        ]}
        onDraftChange={(nextDraft) => {
          if (nextDraft.divisionId !== draft.divisionId) {
            void handleDivisionChange(nextDraft.divisionId);
          } else if (nextDraft.sectionId !== draft.sectionId) {
            void handleSectionChange(nextDraft.sectionId);
          } else if (nextDraft.departmentId !== draft.departmentId) {
            handleDepartmentChange(nextDraft.departmentId);
          }
        }}
        search={{
          label: 'Search',
          placeholder: 'Quick filter dashboard stores or items...',
          value: searchText,
        }}
        onApply={(values, text) => {
          setSearchText(text);
          const nextApplied: DashboardFilters = {};
          if (values.divisionId) nextApplied.divisionId = values.divisionId;
          if (values.sectionId) nextApplied.sectionId = values.sectionId;
          if (values.departmentId) nextApplied.departmentId = values.departmentId;
          if (values.storeId) nextApplied.storeId = values.storeId;
          if (values.itemType) nextApplied.itemType = values.itemType;
          const range = resolveStoreDateRange(datePreset, customDateRange);
          if (range) {
            nextApplied.dateFrom = range[0].format('YYYY-MM-DD');
            nextApplied.dateTo = range[1].format('YYYY-MM-DD');
          }
          setDraft({
            divisionId: values.divisionId,
            sectionId: values.sectionId,
            departmentId: values.departmentId,
            storeId: values.storeId,
            itemType: values.itemType,
            range: range ?? undefined,
          });
          setApplied(nextApplied);
        }}
      />

      {error ? (
        <Alert
          type="error"
          showIcon
          message="Could not load the store dashboard"
          description={error}
          style={{ marginBottom: 14 }}
          action={
            <Button size="small" danger onClick={() => setApplied({ ...applied })} icon={<ReloadOutlined />}>
              Retry
            </Button>
          }
        />
      ) : null}

      {loading ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            minHeight: 320,
          }}
        >
          <Spin size="large" />
        </div>
      ) : summary ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <KpiCards kpis={summary.kpis} kpiPaths={KPI_PATHS} onNavigate={navigate} />

          <Card
            size="small"
            title={sectionCardTitle('Procurement Workflow', 'Request-to-stock pipeline status')}
            styles={{ body: { padding: '10px 10px 4px' } }}
          >
            <WorkflowSteps steps={summary.workflow} onNavigate={navigate} />
          </Card>

          <PendingApprovals
            manager={summary.pendingApprovals.manager}
            gm={can('store.request.gm_approve') ? summary.pendingApprovals.gm : []}
            onReview={navigate}
          />

          <QuickActions can={can} onNavigate={navigate} />

          <Row gutter={[14, 14]}>
            <Col xs={24} lg={16}>
              <StoreStockSummary
                rows={summary.stockSummary.rows}
                belowMinimum={summary.stockSummary.belowMinimum}
                stores={filteredStores.length > 0 ? filteredStores : stores}
                selectedStoreId={stockSummaryStoreId}
                onStoreChange={handleStoreFilterChange}
                itemType={applied.itemType || draft.itemType}
                onItemTypeChange={handleItemTypeChange}
                onViewBalance={navigate}
              />
            </Col>
            <Col xs={24} lg={8}>
              <RecentActivity activity={summary.activity} />
            </Col>
          </Row>

          <Row gutter={[14, 14]}>
            <Col xs={24} lg={16}>
              <LowStockQueue
                available={summary.lowStock.available}
                rows={summary.lowStock.rows}
                onOpen={navigate}
              />
            </Col>
            <Col xs={24} lg={8}>
              <ProcurementFunnel funnel={summary.procurementFunnel} />
            </Col>
          </Row>

          <ReportCards onNavigate={navigate} />
        </div>
      ) : (
        <Card>
          <Alert type="info" showIcon message="No dashboard data" />
        </Card>
      )}
    </div>
  );
};

export default StoreDashboard;