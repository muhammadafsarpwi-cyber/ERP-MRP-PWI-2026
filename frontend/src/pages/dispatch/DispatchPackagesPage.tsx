import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Table,
  Button,
  Space,
  Typography,
  Tag,
  Input,
  Select,
  Modal,
  Form,
  Card,
  Row,
  Col,
  Statistic,
  Tooltip,
  Popconfirm,
  notification,
  Divider,
  Badge,
  Alert,
  Dropdown,
  theme,
} from 'antd';
import {
  ScanOutlined,
  PlusOutlined,
  PrinterOutlined,
  LockOutlined,
  CarOutlined,
  SearchOutlined,
  ReloadOutlined,
  CheckCircleOutlined,
  InboxOutlined,
  QrcodeOutlined,
  HistoryOutlined,
  CloseCircleOutlined,
  FilterOutlined,
  CloseOutlined,
  ClearOutlined,
  EditOutlined,
  DownloadOutlined,
  DownOutlined,
  FilePdfOutlined,
  FileExcelOutlined,
  WhatsAppOutlined,
} from '@ant-design/icons';
import { useLocation } from 'react-router-dom';
import {
  DispatchPackage,
  DispatchPackageStatus,
  dispatchPackageService,
  CreateDispatchPackagePayload,
} from '../../services/dispatchPackageService';
import { apiService } from '../../services/api';
import { MobilePackageBuilder } from './MobilePackageBuilder';
import { DispatchPackagePrintModal } from './DispatchPackagePrint';
import { GatePassExitModal } from './GatePassExitModal';
import { matchesTabRefresh, tabSessionCache, TAB_REFRESH_EVENT } from '../../services/tabSessionCache';
import { usePermission } from '../../hooks/usePermission';
import { DocumentDetailsEditModal } from '../../components/shared/DocumentDetailsEditModal';
import { useHeaderActions } from '../../components/layout/headerActionsStore';
import {
  DispatchPackageExportOptions,
  downloadDispatchPackagesPdf,
  downloadDispatchPackagesXlsx,
  printDispatchPackagesReport,
  shareDispatchPackagesOnWhatsApp,
  toDispatchPackageExportRow,
} from '../../utils/dispatchPackageListExport';

const { Title, Text } = Typography;

const DISPATCH_PACKAGES_TAB_ID = '/dispatch/packages';

export const DispatchPackagesPage: React.FC = () => {
  const { can, isAdmin } = usePermission();
  const { token } = theme.useToken();
  const location = useLocation();
  const routeTabId = location.pathname || DISPATCH_PACKAGES_TAB_ID;
  const canUpdatePkg = can('sales.dispatch_packages.update');
  const [editPkg, setEditPkg] = useState<DispatchPackage | null>(null);
  const canCreatePkg = can('sales.dispatch_packages.create');
  const canPrintPkg = can('sales.dispatch_packages.print');
  const canPostPkg = can('sales.dispatch_packages.post');
  const [packages, setPackages] = useState<DispatchPackage[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<DispatchPackageStatus | undefined>(undefined);
  const [searchText, setSearchText] = useState('');
  const [showFilters, setShowFilters] = useState(false);

  // Modals & Drawers state
  const [selectedPkgId, setSelectedPkgId] = useState<string | null>(null);
  const [builderOpen, setBuilderOpen] = useState(false);

  const [printPkg, setPrintPkg] = useState<DispatchPackage | null>(null);
  const [printModalOpen, setPrintModalOpen] = useState(false);

  const [gatePassPkg, setGatePassPkg] = useState<DispatchPackage | null>(null);
  const [gatePassModalOpen, setGatePassModalOpen] = useState(false);
  const [gateScanMode, setGateScanMode] = useState(false);

  const [newPkgModalOpen, setNewPkgModalOpen] = useState(false);
  const [createLoading, setCreateLoading] = useState(false);

  const [traceSearchKey, setTraceSearchKey] = useState('');
  const [traceModalOpen, setTraceModalOpen] = useState(false);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceResult, setTraceResult] = useState<any>(null);

  // Reference data for New Package Modal
  const [customers, setCustomers] = useState<any[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);

  const [newPackageForm] = Form.useForm();

  const loadPackages = useCallback(async () => {
    setLoading(true);
    try {
      const res = await dispatchPackageService.list({
        status: statusFilter,
        search: searchText.trim() || undefined,
        page,
        limit: 20,
      });
      setPackages(res.data);
      setTotal(res.total);
    } catch (err: any) {
      notification.error({
        message: 'Failed to load packages',
        description: err?.message || 'Error occurred while loading packages',
      });
    } finally {
      setLoading(false);
    }
  }, [statusFilter, searchText, page]);

  useEffect(() => {
    loadPackages();
  }, [loadPackages]);

  // Tab refresh listener
  useEffect(() => {
    const handleTabRefresh = (e: Event) => {
      if (matchesTabRefresh(e, DISPATCH_PACKAGES_TAB_ID)) {
        loadPackages();
      }
    };
    window.addEventListener(TAB_REFRESH_EVENT, handleTabRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, handleTabRefresh);
  }, [loadPackages]);

  // Load customers & warehouses once for creation
  useEffect(() => {
    apiService
      .get<{ data: any[] }>('/customer/customers', { limit: 100 })
      .then((res) => {
        if (Array.isArray(res.data)) setCustomers(res.data);
      })
      .catch(() => {});

    apiService
      .get<{ data: any[] }>('/organization/warehouses', { limit: 50 })
      .then((res) => {
        if (Array.isArray(res.data)) setWarehouses(res.data);
      })
      .catch(() => {});
  }, []);

  const handleCreatePackage = async (values: any) => {
    setCreateLoading(true);
    try {
      const payload: CreateDispatchPackagePayload = {
        customerId: values.customerId || null,
        customerName:
          customers.find((c) => c.id === values.customerId)?.name || values.customerName || null,
        salesOrderNo: values.salesOrderNo || null,
        warehouseId: values.warehouseId || null,
        warehouseName:
          warehouses.find((w) => w.id === values.warehouseId)?.name || null,
        dispatchLocation: values.dispatchLocation || null,
        vehicleNo: values.vehicleNo || null,
        driverName: values.driverName || null,
        remarks: values.remarks || null,
      };

      const res = await dispatchPackageService.create(payload);
      notification.success({
        message: 'Package Created',
        description: `Package ${res.data.packageNo} opened. Ready for mobile QR scanning.`,
      });
      setNewPkgModalOpen(false);
      newPackageForm.resetFields();
      loadPackages();
      // Immediately open builder for this new package
      setSelectedPkgId(res.data.id);
      setBuilderOpen(true);
    } catch (err: any) {
      notification.error({
        message: 'Package Creation Failed',
        description: err?.message || 'Could not start new package',
      });
    } finally {
      setCreateLoading(false);
    }
  };

  const handleTraceLookup = async () => {
    if (!traceSearchKey.trim()) return;
    setTraceLoading(true);
    setTraceResult(null);
    try {
      const res = await dispatchPackageService.traceLookup(traceSearchKey.trim());
      setTraceResult(res.data);
    } catch (err: any) {
      notification.error({
        message: 'Trace Lookup Failed',
        description: err?.response?.data?.message || err?.message || 'No record found',
      });
    } finally {
      setTraceLoading(false);
    }
  };

  // Print / PDF / Excel / WhatsApp of every package matching the current search and filters.
  const [exporting, setExporting] = useState(false);
  const handleExport = useCallback(
    async (kind: 'print' | 'pdf' | 'xlsx' | 'whatsapp') => {
      setExporting(true);
      try {
        const res = await dispatchPackageService.list({
          status: statusFilter,
          search: searchText.trim() || undefined,
          page: 1,
          limit: 1000,
        });
        const activeFilters: string[] = [];
        if (statusFilter) activeFilters.push(`Status: ${statusFilter}`);
        if (searchText.trim()) activeFilters.push(`Search: ${searchText.trim()}`);
        const opts: DispatchPackageExportOptions = {
          rows: (res.data || []).map(toDispatchPackageExportRow),
          activeFilters,
        };
        if (opts.rows.length === 0) {
          notification.info({ message: 'Nothing to export', description: 'No dispatch packages match the current filters.' });
          return;
        }
        if (kind === 'print') printDispatchPackagesReport(opts);
        else if (kind === 'pdf') await downloadDispatchPackagesPdf(opts);
        else if (kind === 'xlsx') downloadDispatchPackagesXlsx(opts);
        else shareDispatchPackagesOnWhatsApp(opts);
      } catch (err: any) {
        notification.error({ message: 'Export failed', description: err?.message || 'Could not export dispatch packages.' });
      } finally {
        setExporting(false);
      }
    },
    [statusFilter, searchText],
  );

  useEffect(() => {
    const store = useHeaderActions.getState();
    store.claimActionsSlot(routeTabId);
    return () => store.releaseActionsSlot(routeTabId);
  }, [routeTabId]);

  // New Package, gate scan, traceability, Refresh and Export in the top page header.
  useEffect(() => {
    const { setHeaderActions, clearHeaderActions } = useHeaderActions.getState();
    setHeaderActions(
      [
        ...(canCreatePkg
          ? [
              {
                key: 'dp-new',
                node: (
                  <Button type="primary" icon={<PlusOutlined />} onClick={() => setNewPkgModalOpen(true)} style={{ fontWeight: 600 }}>
                    New Package
                  </Button>
                ),
              },
            ]
          : []),
        {
          key: 'dp-gate',
          node: (
            <Button
              icon={<CarOutlined />}
              onClick={() => {
                setGatePassPkg(null);
                setGateScanMode(true);
                setGatePassModalOpen(true);
              }}
            >
              Scan Package at Gate
            </Button>
          ),
        },
        {
          key: 'dp-trace',
          node: (
            <Button
              icon={<HistoryOutlined />}
              onClick={() => {
                setTraceSearchKey('');
                setTraceResult(null);
                setTraceModalOpen(true);
              }}
            >
              Traceability Search
            </Button>
          ),
        },
        {
          key: 'dp-refresh',
          node: (
            <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void loadPackages()}>
              Refresh
            </Button>
          ),
        },
        {
          key: 'dp-export',
          node: (
            <Dropdown
              disabled={total === 0 || exporting}
              menu={{
                items: [
                  { key: 'print', label: 'Print View', icon: <PrinterOutlined />, onClick: () => void handleExport('print') },
                  { key: 'pdf', label: 'Download PDF', icon: <FilePdfOutlined />, onClick: () => void handleExport('pdf') },
                  { key: 'xlsx', label: 'Download Excel (.xlsx)', icon: <FileExcelOutlined />, onClick: () => void handleExport('xlsx') },
                  { key: 'whatsapp', label: 'Share on WhatsApp', icon: <WhatsAppOutlined />, onClick: () => void handleExport('whatsapp') },
                ],
              }}
            >
              <Button icon={<DownloadOutlined />} loading={exporting} disabled={total === 0}>
                Export <DownOutlined style={{ fontSize: token.fontSizeSM }} />
              </Button>
            </Dropdown>
          ),
        },
      ],
      routeTabId,
    );
    return () => clearHeaderActions(routeTabId);
  }, [routeTabId, canCreatePkg, loading, total, exporting, loadPackages, handleExport, token.fontSizeSM]);

  const getStatusBadge = (status: DispatchPackageStatus) => {
    switch (status) {
      case DispatchPackageStatus.OPEN:
        return <Tag color="blue">OPEN (Scanning)</Tag>;
      case DispatchPackageStatus.FINALIZED:
        return <Tag color="green">FINALIZED (Locked)</Tag>;
      case DispatchPackageStatus.DISPATCHED:
        return <Tag color="purple">DISPATCHED (Exited)</Tag>;
      case DispatchPackageStatus.CANCELLED:
        return <Tag color="red">CANCELLED</Tag>;
      default:
        return <Tag>{status}</Tag>;
    }
  };

  // Summary counts
  const openCount = packages.filter((p) => p.status === DispatchPackageStatus.OPEN).length;
  const finalizedCount = packages.filter((p) => p.status === DispatchPackageStatus.FINALIZED).length;
  const dispatchedCount = packages.filter((p) => p.status === DispatchPackageStatus.DISPATCHED).length;

  const columns = [
    {
      title: 'Package No',
      key: 'packageNo',
      render: (_: any, r: DispatchPackage) => (
        <div>
          <a
            onClick={() => {
              setSelectedPkgId(r.id);
              setBuilderOpen(true);
            }}
            style={{ fontWeight: 800, fontSize: 14, color: token.colorPrimary }}
          >
            {r.packageNo}
          </a>
          <div style={{ marginTop: 2 }}>{getStatusBadge(r.status)}</div>
        </div>
      ),
    },
    {
      title: 'Customer & SO',
      key: 'customer',
      render: (_: any, r: DispatchPackage) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.customerName || 'General Dispatch'}</div>
          {r.salesOrderNo && (
            <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>SO: {r.salesOrderNo}</div>
          )}
        </div>
      ),
    },
    {
      title: 'Units',
      key: 'totalUnits',
      align: 'center' as const,
      render: (_: any, r: DispatchPackage) => (
        <Badge
          count={r.totalUnits}
          overflowCount={999}
          style={{ backgroundColor: token.colorPrimary, fontWeight: 800 }}
        />
      ),
    },
    {
      title: 'Weight (KG)',
      key: 'totalWeight',
      align: 'right' as const,
      render: (_: any, r: DispatchPackage) => (
        <strong style={{ color: token.colorSuccess }}>{Number(r.totalWeight || 0).toFixed(2)} KG</strong>
      ),
    },
    {
      title: 'Length (M)',
      key: 'totalLength',
      align: 'right' as const,
      render: (_: any, r: DispatchPackage) => (
        <span>{Number(r.totalLength || 0).toLocaleString()} M</span>
      ),
    },
    {
      title: 'Gate Pass / Vehicle',
      key: 'gatePass',
      render: (_: any, r: DispatchPackage) => (
        <div>
          {r.gatePassNo ? (
            <Tag color="cyan">{r.gatePassNo}</Tag>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>
              Not Linked
            </Text>
          )}
          {r.vehicleNo && <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{r.vehicleNo}</div>}
        </div>
      ),
    },
    {
      title: 'Date',
      key: 'packageDate',
      render: (_: any, r: DispatchPackage) => (
        <span style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
          {new Date(r.packageDate || r.createdAt).toLocaleDateString()}
        </span>
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      render: (_: any, r: DispatchPackage) => (
        <Space size="small">
          <Button
            size="small"
            type={r.status === DispatchPackageStatus.OPEN ? 'primary' : 'default'}
            icon={<ScanOutlined />}
            onClick={() => {
              setSelectedPkgId(r.id);
              setBuilderOpen(true);
            }}
          >
            {r.status === DispatchPackageStatus.OPEN ? 'Scan & Pack' : 'View'}
          </Button>

          {canUpdatePkg && (
            <Tooltip
              title={r.status !== DispatchPackageStatus.OPEN && isAdmin ? 'Admin Override Edit' : 'Edit Package Details'}
            >
              <Button
                size="small"
                icon={<EditOutlined />}
                disabled={
                  r.status === DispatchPackageStatus.CANCELLED ||
                  (r.status !== DispatchPackageStatus.OPEN && !isAdmin)
                }
                onClick={() => setEditPkg(r)}
              />
            </Tooltip>
          )}

          {canPrintPkg && r.status !== DispatchPackageStatus.OPEN && (
            <Tooltip title="Print Package Document">
              <Button
                size="small"
                icon={<PrinterOutlined />}
                onClick={() => {
                  setPrintPkg(r);
                  setPrintModalOpen(true);
                }}
              />
            </Tooltip>
          )}

          {canPostPkg && r.status === DispatchPackageStatus.FINALIZED && (
            <Tooltip title="Link Gate Pass / Exit">
              <Button
                size="small"
                icon={<CarOutlined />}
                style={{ color: token.purple6, borderColor: token.purple3 }}
                onClick={() => {
                  setGatePassPkg(r);
                  setGateScanMode(false);
                  setGatePassModalOpen(true);
                }}
              />
            </Tooltip>
          )}
        </Space>
      ),
    },
  ];

  return (
    <div style={{ padding: '16px 20px', minHeight: '100%' }}>
      {/* 1. Header Bar with Actions */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          marginBottom: 16,
        }}
      >
        <div>
          <Title level={4} style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <ScanOutlined style={{ color: token.colorPrimary }} />
            <span>Dispatch Packages &amp; Mobile QR Scanning</span>
          </Title>
          <Text type="secondary" style={{ fontSize: 12 }}>
            Mobile QR production unit scanning, package aggregation, Gate Pass verification &amp; factory dispatch
          </Text>
        </div>

      </div>

      {/* 2. Top Metric Cards */}
      <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
        <Col xs={12} sm={6}>
          <Card size="small" style={{ background: token.colorFillAlter }}>
            <Statistic
              title="Open Packages (Scanning)"
              value={openCount}
              valueStyle={{ color: token.colorPrimary, fontWeight: 800 }}
              prefix={<ScanOutlined />}
            />
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card size="small" style={{ background: token.colorFillAlter }}>
            <Statistic
              title="Finalized (Ready For Gate)"
              value={finalizedCount}
              valueStyle={{ color: token.colorSuccess, fontWeight: 800 }}
              prefix={<LockOutlined />}
            />
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card size="small" style={{ background: token.colorFillAlter }}>
            <Statistic
              title="Dispatched / Exited"
              value={dispatchedCount}
              valueStyle={{ color: token.purple6, fontWeight: 800 }}
              prefix={<CarOutlined />}
            />
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card size="small" style={{ background: token.colorFillAlter }}>
            <Statistic
              title="Total Registered Packages"
              value={total}
              valueStyle={{ color: token.colorTextSecondary, fontWeight: 800 }}
              prefix={<InboxOutlined />}
            />
          </Card>
        </Col>
      </Row>

      {/* 3. Enterprise Unified Filters & Search */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          marginBottom: 14,
        }}
      >
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Input
            placeholder="Search Package #, Customer, SO, Vehicle, Coil, Serial..."
            prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            onPressEnter={() => {
              setPage(1);
              loadPackages();
            }}
            style={{ flex: '1 1 260px', maxWidth: 420 }}
            allowClear
          />

          {/* Single Unified "Filters" Button */}
          <Button
            icon={<FilterOutlined />}
            onClick={() => setShowFilters((prev) => !prev)}
            type={showFilters ? 'primary' : 'default'}
            style={{ fontWeight: 600 }}
          >
            Filters
            {statusFilter ? (
              <Badge
                count={1}
                style={{
                  marginLeft: 6,
                  backgroundColor: showFilters ? token.colorBgContainer : token.colorPrimary,
                  color: showFilters ? token.colorPrimary : token.colorTextLightSolid,
                }}
              />
            ) : null}
          </Button>
        </div>

        {/* Collapsible Panel with Filters */}
        {showFilters && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              padding: '12px 14px',
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: token.borderRadiusLG,
              marginTop: 4,
            }}
          >
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 6, borderBottom: `1px dashed ${token.colorBorderSecondary}` }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <FilterOutlined style={{ color: token.colorPrimary, fontSize: token.fontSize }} />
                <span style={{ fontWeight: 700, fontSize: token.fontSize, color: token.colorText }}>
                  Filter Dispatch Packages
                </span>
                {statusFilter && (
                  <Tag color="blue" style={{ margin: 0, borderRadius: 10, fontSize: 11, fontWeight: 600 }}>
                    1 Active
                  </Tag>
                )}
              </div>
              <Button
                type="text"
                size="small"
                icon={<CloseOutlined />}
                onClick={() => setShowFilters(false)}
                style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}
                title="Close Filters"
              >
                Close
              </Button>
            </div>

            {/* Grid */}
            <div style={{ maxWidth: 320 }}>
              <label style={{ display: 'block', fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorTextSecondary, marginBottom: token.marginXXS }}>
                Package Status
              </label>
              <Select
                placeholder="All Statuses"
                allowClear
                value={statusFilter}
                onChange={(val) => {
                  setStatusFilter(val);
                  setPage(1);
                }}
                style={{ width: '100%' }}
              >
                <Select.Option value={DispatchPackageStatus.OPEN}>OPEN (Scanning)</Select.Option>
                <Select.Option value={DispatchPackageStatus.FINALIZED}>FINALIZED (Locked)</Select.Option>
                <Select.Option value={DispatchPackageStatus.DISPATCHED}>DISPATCHED (Exited)</Select.Option>
                <Select.Option value={DispatchPackageStatus.CANCELLED}>CANCELLED</Select.Option>
              </Select>
            </div>

            {/* Footer */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                paddingTop: 8,
                borderTop: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <Button
                icon={<ClearOutlined />}
                onClick={() => {
                  setStatusFilter(undefined);
                  setPage(1);
                }}
                disabled={!statusFilter}
                danger={!!statusFilter}
              >
                Clear Filters
              </Button>

              <div style={{ display: 'flex', gap: 8 }}>
                <Button onClick={() => setShowFilters(false)}>
                  Close
                </Button>
                <Button
                  type="primary"
                  icon={<FilterOutlined />}
                  onClick={() => {
                    setPage(1);
                    loadPackages();
                    setShowFilters(false);
                  }}
                  style={{ fontWeight: 600 }}
                >
                  Apply Filters
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 4. Table */}
      <Table
        rowKey="id"
        columns={columns}
        dataSource={packages}
        loading={loading}
        pagination={{
          current: page,
          pageSize: 20,
          total,
          onChange: (p) => setPage(p),
          showTotal: (tot) => `Total ${tot} packages`,
        }}
        scroll={{ x: 800 }}
      />

      {/* 5. Mobile Package Builder Drawer */}
      <MobilePackageBuilder
        open={builderOpen}
        onClose={() => setBuilderOpen(false)}
        pkgId={selectedPkgId}
        onPackageUpdated={(updated) => {
          setPackages((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
        }}
        onOpenGatePassModal={(targetPkg) => {
          setGatePassPkg(targetPkg);
          setGateScanMode(false);
          setGatePassModalOpen(true);
        }}
      />

      {/* 6. Package Print Modal */}
      <DispatchPackagePrintModal
        open={printModalOpen}
        onClose={() => setPrintModalOpen(false)}
        pkg={printPkg}
        onPrintRecorded={() => {
          loadPackages();
        }}
      />

      {/* 7. Gate Pass / Factory Exit Modal */}
      <GatePassExitModal
        open={gatePassModalOpen}
        onClose={() => setGatePassModalOpen(false)}
        pkg={gatePassPkg}
        gateScanMode={gateScanMode}
        onPackageUpdated={() => {
          loadPackages();
        }}
      />

      {/* 8. Start New Package Modal */}
      <DocumentDetailsEditModal
        open={Boolean(editPkg)}
        title={`Dispatch Package ${editPkg?.packageNo || ''}`}
        status={editPkg?.status}
        isOverride={Boolean(editPkg) && editPkg?.status !== DispatchPackageStatus.OPEN}
        restriction="A dispatch package does not move stock or post to a ledger; its delivery note does. Packed units, customer, sales order, warehouse and gate pass are changed through their own actions (Scan & Pack, Link Gate Pass). Transport details, package date and remarks can be edited here."
        fields={[
          { name: 'packageDate', label: 'Package Date', type: 'date' },
          { name: 'vehicleNo', label: 'Vehicle No.' },
          { name: 'driverName', label: 'Driver Name' },
          { name: 'driverPhone', label: 'Driver Phone' },
          { name: 'dispatchLocation', label: 'Dispatch Location' },
          { name: 'remarks', label: 'Remarks', type: 'textarea' },
        ]}
        initialValues={editPkg || {}}
        onCancel={() => setEditPkg(null)}
        onSubmit={async (values) => {
          if (!editPkg) return;
          await dispatchPackageService.update(editPkg.id, values);
          notification.success({ message: `Package ${editPkg.packageNo} updated` });
          setEditPkg(null);
          loadPackages();
        }}
      />

      <Modal
        open={newPkgModalOpen}
        onCancel={() => setNewPkgModalOpen(false)}
        title={
          <Space>
            <PlusOutlined style={{ color: token.colorPrimary }} />
            <span>Start New Dispatch Package</span>
          </Space>
        }
        footer={null}
      >
        <Form form={newPackageForm} layout="vertical" onFinish={handleCreatePackage}>
          <Form.Item name="customerId" label="Customer (Optional)">
            <Select
              showSearch
              placeholder="Select Customer or leave for General Dispatch"
              allowClear
              optionFilterProp="children"
            >
              {customers.map((c) => (
                <Select.Option key={c.id} value={c.id}>
                  {c.name} {c.customerCode ? `(${c.customerCode})` : ''}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Form.Item name="salesOrderNo" label="Sales Order No">
              <Input placeholder="e.g. SO-2026-00123" />
            </Form.Item>

            <Form.Item name="warehouseId" label="Origin Warehouse">
              <Select placeholder="Select Warehouse" allowClear>
                {warehouses.map((w) => (
                  <Select.Option key={w.id} value={w.id}>
                    {w.name}
                  </Select.Option>
                ))}
              </Select>
            </Form.Item>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Form.Item name="vehicleNo" label="Vehicle No">
              <Input placeholder="e.g. LEA-1234" />
            </Form.Item>

            <Form.Item name="driverName" label="Driver Name">
              <Input placeholder="e.g. Tariq Mehmood" />
            </Form.Item>
          </div>

          <Form.Item name="remarks" label="Package Notes / Instructions">
            <Input.TextArea rows={2} placeholder="Optional package instructions..." />
          </Form.Item>

          <Divider style={{ margin: '12px 0' }} />

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <Button onClick={() => setNewPkgModalOpen(false)}>Cancel</Button>
            <Button type="primary" htmlType="submit" loading={createLoading} style={{ fontWeight: 700 }}>
              Create Package &amp; Open Scanner
            </Button>
          </div>
        </Form>
      </Modal>

      {/* 9. Full Traceability Lookup Modal */}
      <Modal
        open={traceModalOpen}
        onCancel={() => setTraceModalOpen(false)}
        title={
          <Space>
            <HistoryOutlined style={{ color: token.colorPrimary }} />
            <span>End-to-End Production &bull; Package &bull; Dispatch Traceability</span>
          </Space>
        }
        footer={[
          <Button key="close" onClick={() => setTraceModalOpen(false)}>
            Close
          </Button>,
        ]}
      >
        <div style={{ padding: '8px 0' }}>
          <Space style={{ width: '100%', marginBottom: 14 }}>
            <Input
              size="large"
              placeholder="Enter PU Serial (PWI-PU-...), Coil No (CN-011), or Package (PKG-...)"
              value={traceSearchKey}
              onChange={(e) => setTraceSearchKey(e.target.value)}
              onPressEnter={handleTraceLookup}
              prefix={<SearchOutlined />}
            />
            <Button type="primary" size="large" onClick={handleTraceLookup} loading={traceLoading}>
              Trace
            </Button>
          </Space>

          {traceResult && (
            <div
              style={{
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
                borderRadius: token.borderRadiusLG,
                padding: 12,
              }}
            >
              <div style={{ fontWeight: 800, color: token.colorText, marginBottom: token.marginXS }}>
                Trace Type: <Tag color="blue">{traceResult.type}</Tag>
              </div>

              {traceResult.productionUnit && (
                <div style={{ marginBottom: token.marginSM, padding: token.paddingXS, background: token.colorBgContainer, borderRadius: token.borderRadius, border: `1px solid ${token.colorBorderSecondary}` }}>
                  <div style={{ color: token.colorPrimary, fontWeight: 800, fontSize: token.fontSize }}>
                    Coil: {traceResult.productionUnit.coilNo} ({traceResult.productionUnit.unitSerialNo})
                  </div>
                  <div>Item: {traceResult.productionUnit.item?.name || 'Item'}</div>
                  <div>
                    Weight: {traceResult.productionUnit.weightKg} KG &bull; Length: {traceResult.productionUnit.lengthMeters} M
                  </div>
                  <div>Date: {traceResult.productionUnit.productionDate} &bull; Batch: {traceResult.productionUnit.batchNo || '-'}</div>
                </div>
              )}

              {traceResult.dispatchPackage ? (
                <div style={{ padding: token.paddingXS, background: token.colorSuccessBg, borderRadius: token.borderRadius, border: `1px solid ${token.colorSuccessBorder}` }}>
                  <div style={{ color: token.colorSuccessText, fontWeight: 800, fontSize: token.fontSize }}>
                    Assigned Package: {traceResult.dispatchPackage.packageNo}
                  </div>
                  <div>Customer: {traceResult.dispatchPackage.customerName || 'N/A'}</div>
                  <div>Status: <Tag color="green">{traceResult.dispatchPackage.status}</Tag></div>
                  <div>Gate Pass: {traceResult.dispatchPackage.gatePassNo || 'Not linked'}</div>
                  <div>Vehicle: {traceResult.dispatchPackage.vehicleNo || 'N/A'}</div>
                </div>
              ) : (
                <Alert
                  type="info"
                  showIcon
                  message="Not Yet Assigned to any Package"
                  description="This production unit is currently in finished goods inventory and has not been packed for dispatch."
                />
              )}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
};

export default DispatchPackagesPage;
