import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Row, Col, Typography, Spin, Alert, Button, Space, message, Tooltip, theme } from 'antd';
import {
  BarcodeOutlined,
  DatabaseOutlined,
  TeamOutlined,
  ToolOutlined,
  HomeOutlined,
  UserOutlined,
  BuildOutlined,
  ScanOutlined,
  ReloadOutlined,
  SyncOutlined,
  InfoCircleOutlined,
  ArrowRightOutlined,
  QrcodeOutlined,
  CheckCircleOutlined,
  CarOutlined,
  BankOutlined,
  FileTextOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { apiService } from '../../services/api';
import { usePermission } from '../../hooks/usePermission';
import { BarcodeStats } from './types';

const { Text, Title } = Typography;

interface KpiConfig {
  key: string;
  label: string;
  subLabel?: string;
  icon: React.ComponentType<any>;
  route: string;
  accentColor: 'colorInfo' | 'colorSuccess' | 'colorWarning' | 'colorPrimary' | 'colorError';
  bgColor: 'colorInfoBg' | 'colorSuccessBg' | 'colorWarningBg' | 'colorPrimaryBg' | 'colorErrorBg';
  badgeText?: string;
  permission?: string;
}

const KPI_CARDS: KpiConfig[] = [
  {
    key: 'ITEM',
    label: 'ITEM BARCODES',
    icon: DatabaseOutlined,
    route: '/barcode-management/items',
    accentColor: 'colorInfo',
    bgColor: 'colorInfoBg',
    badgeText: 'Items Master',
  },
  {
    key: 'CUSTOMER',
    label: 'CUSTOMER BARCODES',
    icon: TeamOutlined,
    route: '/barcode-management/customers',
    accentColor: 'colorSuccess',
    bgColor: 'colorSuccessBg',
    badgeText: 'Client Directory',
  },
  {
    key: 'SUPPLIER',
    label: 'SUPPLIER BARCODES',
    icon: BankOutlined,
    route: '/barcode-management/suppliers',
    accentColor: 'colorInfo',
    bgColor: 'colorInfoBg',
    badgeText: 'Supplier Directory',
    permission: 'procurement.supplier.view',
  },
  {
    key: 'MACHINE',
    label: 'MACHINE BARCODES',
    icon: ToolOutlined,
    route: '/barcode-management/machines',
    accentColor: 'colorWarning',
    bgColor: 'colorWarningBg',
    badgeText: 'Plant & Equipment',
  },
  {
    key: 'WAREHOUSE',
    label: 'WAREHOUSE BARCODES',
    icon: HomeOutlined,
    route: '/barcode-management/warehouses',
    accentColor: 'colorPrimary',
    bgColor: 'colorPrimaryBg',
    badgeText: 'Storage Locations',
  },
  {
    key: 'EMPLOYEE',
    label: 'EMPLOYEE BARCODES',
    icon: UserOutlined,
    route: '/barcode-management/employees',
    accentColor: 'colorPrimary',
    bgColor: 'colorPrimaryBg',
    badgeText: 'Staff & Operators',
  },
  {
    key: 'PRODUCTION_ENTRY',
    label: 'PRODUCTION BARCODES',
    icon: BuildOutlined,
    route: '/barcode-management/production',
    accentColor: 'colorInfo',
    bgColor: 'colorInfoBg',
    badgeText: 'Daily Production',
  },
  {
    key: 'JOB_CARD',
    label: 'JOB CARD BARCODES',
    icon: ToolOutlined,
    route: '/barcode-management/job-cards',
    accentColor: 'colorError',
    bgColor: 'colorErrorBg',
    badgeText: 'Maintenance Work',
  },
  {
    key: 'GATE_PASS',
    label: 'GATE PASS BARCODES',
    icon: CarOutlined,
    route: '/barcode-management/gate-passes',
    accentColor: 'colorWarning',
    bgColor: 'colorWarningBg',
    badgeText: 'Outward Gate Passes',
    permission: 'sales.deliveries.view',
  },
  {
    key: 'INVOICE',
    label: 'INVOICE BARCODES',
    icon: FileTextOutlined,
    route: '/barcode-management/invoices',
    accentColor: 'colorPrimary',
    bgColor: 'colorPrimaryBg',
    badgeText: 'Sales Invoices',
    permission: 'sales.invoices.view',
  },
];

const BarcodeDashboard: React.FC = () => {
  const navigate = useNavigate();
  const { can } = usePermission();
  const { token } = theme.useToken();

  const [stats, setStats] = useState<BarcodeStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [canSync, setCanSync] = useState(false);
  const initialSyncAttempted = useRef(false);
  const syncInFlight = useRef(false);

  const syncBarcodes = useCallback(async (salesOnly: boolean) => {
    if (syncInFlight.current) return;
    syncInFlight.current = true;
    setSyncing(true);
    try {
      const response = await apiService.post<{
        success: boolean;
        data: { created: number; alreadyExisting: number; failed: number };
      }>(salesOnly ? '/barcode-management/backfill/sales' : '/barcode-management/backfill');
      if (!response.success || !response.data) {
        message.error('Barcode sync did not complete.');
        return;
      }
      const { created, alreadyExisting, failed } = response.data;
      const counts = 'Created: ' + created + ', Existing: ' + alreadyExisting + ', Failed: ' + failed + '.';
      if (failed) message.warning('Barcode sync completed with failures. ' + counts, 6);
      else if (!salesOnly || created > 0) message.success('Barcode sync complete. ' + counts, 4);
    } catch {
      message.error(salesOnly ? 'Could not synchronize Gate Pass and Invoice barcodes.' : 'Failed to sync barcodes.');
    } finally {
      setSyncing(false);
      syncInFlight.current = false;
    }
  }, []);

  const loadStats = useCallback(async (initial = false) => {
    const fetchStats = () => apiService.get<{
      success: boolean;
      data: BarcodeStats;
      canSync?: boolean;
      needsSalesSync?: boolean;
    }>('/barcode-management/stats');
    try {
      setLoading(true);
      setError(null);
      let response = await fetchStats();
      if (initial && response.canSync && response.needsSalesSync && !initialSyncAttempted.current) {
        initialSyncAttempted.current = true;
        await syncBarcodes(true);
        response = await fetchStats();
      }
      setCanSync(Boolean(response.canSync));
      if (!response.success) setError('Failed to load barcode statistics.');
      else setStats(response.data);
    } catch {
      setError('Failed to load barcode statistics.');
    } finally {
      setLoading(false);
    }
  }, [syncBarcodes]);

  useEffect(() => {
    void loadStats(true);
  }, [loadStats]);

  const handleSyncBackfill = async () => {
    await syncBarcodes(false);
    await loadStats();
  };

  const cardBg = token.colorBgContainer;
  const labelColor = token.colorTextSecondary;
  const numberColor = token.colorTextHeading;
  const cardBorder = `1px solid ${token.colorBorderSecondary}`;
  const cardShadow = token.boxShadowTertiary;

  return (
    <div style={{ maxWidth: 1400, margin: '0 auto', paddingBottom: 24 }}>
      {/* Top Header Banner */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
          marginBottom: 20,
          background: cardBg,
          padding: '16px 20px',
          borderRadius: 10,
          border: cardBorder,
          boxShadow: cardShadow,
        }}
      >
        <div>
          <Title level={4} style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8, color: numberColor }}>
            <BarcodeOutlined style={{ color: token.colorPrimary }} />
            <span style={{ color: numberColor }}>Barcode & QR Code Management</span>
          </Title>
          <Text style={{ fontSize: 13, color: token.colorTextSecondary }}>
            Unified QR Code & Code-128 Barcode generation, real-time scanning, and full machine lifecycle tracking
          </Text>
        </div>

        <Space wrap>
          <Button
            type="primary"
            icon={<ScanOutlined />}
            size="large"
            style={{ fontWeight: 600 }}
            onClick={() => navigate('/barcode-management/scan')}
          >
            Scan Barcode / QR
          </Button>

          <Button
            icon={<SyncOutlined spin={syncing} />}
            loading={syncing}
            size="large"
            onClick={handleSyncBackfill}
            disabled={!canSync || loading}
            style={{ fontWeight: 600 }}
          >
            Sync / Backfill Barcodes
          </Button>

          <Tooltip title="Refresh Stats">
            <Button
              icon={<ReloadOutlined />}
              size="large"
              onClick={() => void loadStats()}
              disabled={syncing}
              loading={loading}
            />
          </Tooltip>
        </Space>
      </div>

      {error && (
        <Alert
          type="error"
          showIcon
          message="Statistics Notice"
          description={error}
          style={{ marginBottom: 16 }}
          closable
          onClose={() => setError(null)}
        />
      )}

      <Spin spinning={loading}>
        {/* Top 2 Featured Highlight Cards */}
        <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
          {/* Card 1: Camera Scanner Launcher */}
          <Col xs={24} sm={12}>
            <div
              onClick={() => navigate('/barcode-management/scan')}
              style={{
                background: cardBg,
                border: cardBorder,
                borderTop: `3px solid ${token.colorPrimary}`,
                borderRadius: 8,
                padding: '16px 18px',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
                boxShadow: cardShadow,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.transform = 'translateY(-2px)';
                e.currentTarget.style.boxShadow = `0 6px 16px ${token.colorPrimary}33`;
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.transform = 'none';
                e.currentTarget.style.boxShadow = cardShadow;
              }}
            >
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: labelColor, letterSpacing: '0.05em' }}>
                  CENTRAL SCANNER
                </div>
                <div style={{ fontSize: 26, fontWeight: 700, color: token.colorPrimary, margin: '4px 0' }}>
                  Live Camera & QR
                </div>
                <div style={{ fontSize: 12, color: token.colorPrimary, display: 'flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
                  <InfoCircleOutlined /> Scan item, machine or job card <ArrowRightOutlined />
                </div>
              </div>
              <div
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: '50%',
                  background: token.colorPrimaryBg,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 26,
                  color: token.colorPrimary,
                }}
              >
                <ScanOutlined />
              </div>
            </div>
          </Col>

          {/* Card 2: Total Active Barcodes */}
          <Col xs={24} sm={12}>
            <div
              style={{
                background: cardBg,
                border: cardBorder,
                borderTop: '3px solid ' + token.colorSuccess,
                borderRadius: 8,
                padding: '16px 18px',
                transition: 'all 0.2s ease',
                boxShadow: cardShadow,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: labelColor, letterSpacing: '0.05em' }}>
                  TOTAL ACTIVE BARCODES & QR
                </div>
                <div style={{ fontSize: 28, fontWeight: 700, color: token.colorSuccess, margin: '4px 0' }}>
                  {(stats?.total ?? 0).toLocaleString()}
                </div>
                <div style={{ fontSize: 12, color: token.colorSuccess, display: 'flex', alignItems: 'center', gap: 4, fontWeight: 500 }}>
                  <CheckCircleOutlined /> 100% Barcode & QR Active across ERP
                </div>
              </div>
              <div
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: '50%',
                  background: token.colorSuccessBg,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 26,
                  color: token.colorSuccess,
                }}
              >
                <QrcodeOutlined />
              </div>
            </div>
          </Col>
        </Row>

        {/* HR Dashboard-style KPI Cards */}
        <Row gutter={[16, 16]}>
          {KPI_CARDS.filter((kpi) => !kpi.permission || can(kpi.permission)).map((kpi) => {
            const Icon = kpi.icon;
            const count = stats?.[kpi.key as keyof BarcodeStats] ?? 0;

            return (
              <Col xs={24} sm={12} md={8} lg={6} key={kpi.key}>
                <div
                  onClick={() => navigate(kpi.route)}
                  style={{
                    background: cardBg,
                    border: cardBorder,
                    borderTop: `3px solid ${token[kpi.accentColor]}`,
                    borderRadius: 8,
                    padding: '14px 16px',
                    cursor: 'pointer',
                    transition: 'all 0.2s ease',
                    boxShadow: cardShadow,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    minHeight: 124,
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.transform = 'translateY(-2px)';
                    e.currentTarget.style.boxShadow = token.boxShadowSecondary;
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.transform = 'none';
                    e.currentTarget.style.boxShadow = cardShadow;
                  }}
                >
                  {/* Upper Row: Title & Circular Badge */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        color: labelColor,
                        letterSpacing: '0.04em',
                        textTransform: 'uppercase',
                      }}
                    >
                      {kpi.label}
                    </div>
                    <div
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: '50%',
                        background: token[kpi.bgColor],
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 16,
                        color: token[kpi.accentColor],
                      }}
                    >
                      <Icon />
                    </div>
                  </div>

                  {/* Middle: Big Metric Number */}
                  <div
                    style={{
                      fontSize: 30,
                      fontWeight: 700,
                      color: numberColor,
                      lineHeight: 1.1,
                      margin: '6px 0',
                    }}
                  >
                    {count.toLocaleString()}
                  </div>

                  {/* Bottom: "ⓘ More info" Link in exact HR Dashboard style */}
                  <div
                    style={{
                      fontSize: 12,
                      color: token[kpi.accentColor],
                      fontWeight: 500,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      paddingTop: 4,
                      borderTop: `1px dashed ${token.colorBorderSecondary}`,
                    }}
                  >
                    <InfoCircleOutlined style={{ fontSize: 13 }} />
                    <span>More info</span>
                    <ArrowRightOutlined style={{ fontSize: 10, marginLeft: 'auto' }} />
                  </div>
                </div>
              </Col>
            );
          })}
        </Row>
      </Spin>
    </div>
  );
};

export default BarcodeDashboard;
