import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { Table, Card, Button, Space, Tag, Input, Typography, Modal, Descriptions, message,
  Tooltip, Alert, Popover, theme, type TableColumnsType } from 'antd';
import { SearchOutlined, ReloadOutlined, PrinterOutlined, ScanOutlined, EyeOutlined, BarcodeOutlined,
  ExportOutlined, CopyOutlined, ArrowRightOutlined, ToolOutlined } from '@ant-design/icons';
import { apiService } from '../../services/api';
import { usePermission } from '../../hooks/usePermission';
import { isNavGroup, NAV_ENTRIES } from '../../components/layout/navigationConfig';
import { buildEntityQrUrl, parseBarcodeInput, BARCODE_SCAN_PATH } from '../../utils/barcodeUrl';
import BarcodeScanner from '../../components/shared/BarcodeScanner';
import LoadingState from '../../components/shared/LoadingState';
import ScannedMachineHistoryModal from './ScannedMachineHistoryModal';
import PortalAccess from './PortalAccess';
import { EntityQr, LabelSheet, LinearBarcode, type LabelData } from './EntityLabel';
import { BarcodeLookup, BarcodeRecord, BarcodeEntityType, ENTITY_TYPE_LABELS } from './types';

const { Text } = Typography;
const group = NAV_ENTRIES.find(entry => entry.key === 'barcode-management');
const navigation = group && isNavGroup(group) ? group.children : [];
const created = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric' });
const profileUrl = (row: BarcodeRecord) => buildEntityQrUrl(row.entityType, row.barcodeValue);

async function copyLink(row: BarcodeRecord) {
  try {
    await navigator.clipboard.writeText(profileUrl(row));
    message.success('QR link copied.');
  } catch {
    Modal.info({ title: 'Copy QR Link', content: <Input readOnly value={profileUrl(row)} onFocus={e => e.target.select()} /> });
  }
}

interface EntityBarcodeListProps {
  entityType: BarcodeEntityType;
  title: string;
  loadEntityDetail?: (entityId: string) => Promise<any>;
  resolveEntityInfo?: (record: BarcodeRecord) => { code?: string; name?: string; extra?: Record<string, any> };
  renderEntityDetail?: (data: any) => React.ReactNode;
}

const EntityBarcodeList: React.FC<EntityBarcodeListProps> = ({
  entityType,
  title,
  loadEntityDetail,
  resolveEntityInfo,
  renderEntityDetail,
}) => {
  const { token } = theme.useToken();
  const { isAdmin, can } = usePermission();
  const portalEnabled = isAdmin && (entityType === BarcodeEntityType.CUSTOMER || entityType === BarcodeEntityType.SUPPLIER);
  const [portalParty, setPortalParty] = useState<BarcodeRecord>();
  const [barcodes, setBarcodes] = useState<BarcodeRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [selected, setSelected] = useState<BarcodeRecord[]>([]);
  // Loading replaces the table. Keep complete records across page changes
  // without relying on the lifetime of Ant Design's selection cache.
  const pageIds = new Set(barcodes.map(row => row.id));
  const onPage = selected.filter(row => pageIds.has(row.id));
  const [labels, setLabels] = useState<LabelData[]>([]);
  const request = useRef(0);
  const detailRequest = useRef(0);
  const [detailModal, setDetailModal] = useState<{ open: boolean; data: any }>({ open: false, data: null });
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [machineHistoryModal, setMachineHistoryModal] = useState<{
    open: boolean;
    machineId: string;
    barcodeValue?: string;
  }>({ open: false, machineId: '' });

  const openMachineHistory = useCallback((record: Pick<BarcodeLookup, 'entityId' | 'barcodeValue'>) => {
    setMachineHistoryModal({ open: true, machineId: record.entityId, barcodeValue: record.barcodeValue });
  }, []);
  const closeScanner = useCallback(() => setScannerOpen(false), []);

  const loadBarcodes = useCallback(async () => {
    const current = ++request.current;
    try {
      setLoading(true);
      setError(null);
      const params = { entityType, page, limit: 50, search: search || undefined };
      const res = await apiService.get<{ success: boolean; data: BarcodeRecord[]; total: number }>(
        '/barcode-management',
        params,
      );
      if (request.current !== current) return;
      if (res.success) {
        setBarcodes(res.data || []);
        setTotal(res.total || 0);
      } else {
        setBarcodes([]);
        setTotal(0);
        setError('Failed to load barcodes');
      }
    } catch (err: any) {
      if (request.current !== current) return;
      const msg = err?.response?.data?.message || 'Failed to load barcodes';
      setError(msg);
      setBarcodes([]);
      setTotal(0);
    } finally {
      if (request.current === current) setLoading(false);
    }
  }, [entityType, page, search]);

  useEffect(() => {
    loadBarcodes();
    return () => { ++request.current; };
  }, [loadBarcodes]);

  const applySearch = (value: string) => {
    const next = parseBarcodeInput(value)?.code || value.trim();
    setDraft(next);
    setSelected([]);
    setPage(1);
    setSearch(next);
    if (page === 1 && next === search) loadBarcodes();
  };

  const handleScanResult = useCallback(async (input: string) => {
    const barcodeValue = parseBarcodeInput(input)?.code;
    if (!barcodeValue) {
      message.warning('Scan a valid barcode or ERP link.');
      return;
    }
    try {
      const res = await apiService.get<{ success: boolean; data: BarcodeLookup }>(
        `/barcode-management/lookup/${encodeURIComponent(barcodeValue)}`
      );
      if (res.success && res.data) {
        if (res.data.entityType === entityType) {
          if (entityType === BarcodeEntityType.MACHINE) {
            openMachineHistory(res.data);
            return;
          }
          message.success(`Found ${ENTITY_TYPE_LABELS[entityType]}: ${res.data.entityLabel || res.data.entityCode || barcodeValue}`);
          loadBarcodes();
        } else {
          message.warning(`Barcode belongs to ${ENTITY_TYPE_LABELS[res.data.entityType]}, not ${ENTITY_TYPE_LABELS[entityType]}`);
        }
      }
    } catch {
      message.error('Barcode not found');
    }
  }, [entityType, loadBarcodes, openMachineHistory]);

  const handleViewDetail = async (record: BarcodeRecord) => {
    if (!loadEntityDetail) return;
    const current = ++detailRequest.current;
    try {
      setDetailLoading(true);
      setDetailModal({ open: true, data: null });
      const data = await loadEntityDetail(record.entityId);
      if (detailRequest.current === current) setDetailModal({ open: true, data });
    } catch (err) {
      if (detailRequest.current !== current) return;
      message.error('Failed to load entity details');
      setDetailModal({ open: false, data: null });
    } finally {
      if (detailRequest.current === current) setDetailLoading(false);
    }
  };

  const handlePrint = (records: BarcodeRecord[]) => {
    setLabels(records.map(record => {
      const info = resolveEntityInfo?.(record);
      return {
        entityType, itemCode: info?.code || record.entityCode || record.barcodeValue,
        itemName: info?.name || record.entityLabel || ENTITY_TYPE_LABELS[entityType],
        sku: info?.extra?.sku, barcode: record.barcodeValue,
      };
    }));
  };

  const handleExport = () => {
    const headers = ['Barcode', 'Entity Type', 'Entity Code', 'Entity Name', 'Status', 'Created (PKT)'];
    const rows = barcodes.map((b) => [
      b.barcodeValue,
      ENTITY_TYPE_LABELS[b.entityType],
      b.entityCode || '',
      b.entityLabel || '',
      b.status,
      created.format(new Date(b.createdAt)),
    ]);
    const csv = [headers, ...rows].map((r) => r.map(value => '"' + String(value ?? '').replace(/"/g, '""') + '"').join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${entityType.toLowerCase()}-barcodes.csv`;
    a.click();
    URL.revokeObjectURL(url);
    message.success('Exported successfully');
  };

  const columns: TableColumnsType<BarcodeRecord> = [
    {
      title: 'Web QR', key: 'qr', width: 102, align: 'center',
      render: (_, row) => (
        <Popover trigger={['hover', 'click', 'focus']} title="Scan to Open Live Profile"
          content={<EntityQr code={row.barcodeValue} entityType={entityType} size={212} />}>
          <button className="code-preview" aria-label={'Enlarge QR for ' + row.barcodeValue}>
            <EntityQr code={row.barcodeValue} entityType={entityType} size={76} />
          </button>
        </Popover>
      ),
    },
    {
      title: 'Code 128', key: 'linear', width: 222,
      render: (_, row) => (
        <div style={{ width: 192, textAlign: 'center' }}>
          <div style={{ height: 42 }}><LinearBarcode value={row.barcodeValue} /></div>
          {entityType === BarcodeEntityType.MACHINE
            ? <Button type="link" size="small" onClick={() => openMachineHistory(row)}>{row.barcodeValue}</Button>
            : <Text style={{ fontSize: 12, fontWeight: 600, overflowWrap: 'anywhere' }}>{row.barcodeValue}</Text>}
        </div>
      ),
    },
    {
      title: ENTITY_TYPE_LABELS[entityType] + ' / Code', key: 'identity',
      render: (_, row) => <div style={{ minWidth: 168, overflowWrap: 'anywhere' }}>
        <div style={{ color: token.colorTextHeading, fontWeight: 700 }}>{row.entityLabel || row.entityCode || row.barcodeLabel}</div>
        <Text type="secondary">{row.entityCode || row.barcodeValue}</Text>
      </div>,
    },
    {
      title: 'Status / Created (PKT)', key: 'status', width: 172,
      render: (_, row) => {
        const active = row.status === 'ACTIVE';
        return <Space direction="vertical" size={4}>
          <Tag style={{ borderRadius: 12, fontWeight: 600, color: active ? token.colorSuccessText : token.colorTextSecondary,
            background: active ? token.colorSuccessBg : token.colorFillAlter, borderColor: active ? token.colorSuccessBorder : token.colorBorder }}>
            {active ? 'Active' : 'Inactive'}
          </Tag>
          <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>{created.format(new Date(row.createdAt))}</Text>
        </Space>;
      },
    },
    {
      title: 'Actions', key: 'actions', width: 325,
      render: (_, row) => <Space wrap size={[8, 6]}>
        <Link className="profile-link" to={BARCODE_SCAN_PATH + new URL(profileUrl(row)).search}>
          Open Live Profile <ArrowRightOutlined />
        </Link>
        <Tooltip title="Copy QR Link">
          <Button aria-label="Copy QR Link" icon={<CopyOutlined />} onClick={() => copyLink(row)} />
        </Tooltip>
        <Tooltip title="Print Label">
          <Button aria-label="Print Label" icon={<PrinterOutlined />} onClick={() => handlePrint([row])} />
        </Tooltip>
        {entityType === BarcodeEntityType.MACHINE &&
          <Tooltip title="View Machine Lifecycle History">
            <Button aria-label="View Machine Lifecycle History" icon={<ToolOutlined />} onClick={() => openMachineHistory(row)} />
          </Tooltip>}
        {loadEntityDetail && <Tooltip title="View Details">
          <Button aria-label="View Details" icon={<EyeOutlined />} onClick={() => handleViewDetail(row)} />
        </Tooltip>}
        {portalEnabled && <Button size="small" onClick={() => setPortalParty(row)}>Portal Access & QR</Button>}
      </Space>,
    },
  ];

  const renderDefaultDetail = (data: any) => {
    if (!data) return null;
    const skipFields = ['__proto__', 'password', 'token'];
    const entries = Object.entries(data).filter(
      ([key, val]) => !skipFields.includes(key) && val !== null && val !== undefined && typeof val !== 'object'
    );
    return (
      <Descriptions bordered size="small" column={2} labelStyle={{ width: 160 }}>
        {entries.map(([key, val]) => (
          <Descriptions.Item key={key} label={key.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase())}>
            {String(val)}
          </Descriptions.Item>
        ))}
      </Descriptions>
    );
  };

  return (
    <div className="barcode-register">
      <style>{`
        .barcode-register { display:grid; gap:20px; grid-template-columns:minmax(0,1fr); font-variant-numeric:tabular-nums }
        .barcode-register header,.barcode-register .toolbar { display:flex; gap:20px; flex-wrap:wrap; align-items:center; justify-content:space-between }
        .barcode-register .mark { display:grid; place-items:center; width:52px; height:52px; border-radius:16px; font-size:27px;
          background:${token.colorPrimary}; color:${token.colorTextLightSolid}; box-shadow:${token.boxShadowTertiary} }
        .barcode-register nav { display:flex; gap:6px; flex-wrap:wrap; padding:6px; border-radius:20px;
          background:${token.colorFillAlter}; border:1px solid ${token.colorBorder} }
        .barcode-register nav a,.barcode-register .profile-link { display:inline-flex; justify-content:center; align-items:center;
          gap:7px; font-weight:600; font-size:13px; padding:0 12px; height:35px; white-space:nowrap; border-radius:20px;
          background:${token.colorBgContainer}; color:${token.colorText}; border:1px solid ${token.colorBorderSecondary};
          transition:background .16s,border-color .16s,color .16s }
        .barcode-register nav a { flex:1 0 auto }
        .barcode-register nav a:hover,.barcode-register .profile-link { color:${token.colorPrimaryText}; background:${token.colorPrimaryBg}; border-color:${token.colorPrimaryBorder} }
        .barcode-register nav a[aria-current="page"],.barcode-register .profile-link:hover { background:${token.colorPrimary};
          color:${token.colorTextLightSolid}; border-color:${token.colorPrimary}; font-weight:700; box-shadow:${token.boxShadowSecondary} }
        .barcode-register .profile-link { height:32px; border-radius:9px }
        .barcode-register .code-preview { cursor:zoom-in; padding:0; border-radius:10px; overflow:hidden; display:block;
          margin:auto; border:1px solid ${token.colorBorderSecondary}; background:${token.colorBgContainer} }
        .barcode-register .code-preview:hover { border-color:${token.colorPrimary} }
        .barcode-register .ant-table { font-variant-numeric:tabular-nums; font-size:14px }
        .barcode-register .ant-table-thead > tr > th { font-size:${token.fontSizeSM}px; text-transform:uppercase; letter-spacing:.04em; color:${token.colorTextSecondary} }
        .barcode-register .toolbar { margin-bottom:20px }
        @media(max-width:767px) {
          .barcode-register nav { flex-wrap:nowrap; overflow-x:auto }
          .barcode-register .toolbar form .ant-input-affix-wrapper { min-width:0 }
          .barcode-register nav a,.barcode-register .toolbar .ant-btn { min-height:40px }
          .barcode-register .ant-card-body { padding:12px }
        }
      `}</style>
      <header>
        <Space wrap size={16}>
          <span className="mark"><BarcodeOutlined /></span>
          <div>
            <Text type="secondary" style={{ fontSize: token.fontSizeSM, letterSpacing: 1, fontWeight: 600 }}>BARCODE MANAGEMENT</Text>
            <Typography.Title level={3} style={{ margin: 0 }}>{title}</Typography.Title>
          </div>
          {!loading && <Tag style={{ fontWeight: 700, borderRadius: 12, color: token.colorPrimaryText,
            background: token.colorPrimaryBg, borderColor: token.colorPrimaryBorder }}>{total.toLocaleString('en-US')}</Tag>}
        </Space>
        <Space wrap>
          <Button icon={<ExportOutlined />} disabled={!barcodes.length || loading} onClick={handleExport}>Export Page CSV</Button>
          <Button type="primary" icon={<ScanOutlined />} onClick={() => setScannerOpen(true)}>Scan Barcode / QR</Button>
        </Space>
      </header>
      <nav aria-label="Barcode categories">
        {navigation.filter(item => item.key !== BARCODE_SCAN_PATH && (!item.permissions?.length || item.permissions.some(p => can(p))))
          .map(({ key, icon: Icon, label }) => <NavLink key={key} to={key} end>
            <Icon />{label.replace('Barcode Dashboard', 'Dashboard').replace(/ Barcodes$/, '')}
          </NavLink>)}
      </nav>
      <Card style={{ borderRadius: 18, boxShadow: token.boxShadowTertiary, borderColor: token.colorBorderSecondary }}>
        <div className="toolbar">
          <form style={{ display: 'flex', gap: 8, flex: '1 1 340px', maxWidth: 580, minWidth: 0 }}
            onSubmit={event => { event.preventDefault(); applySearch(draft); }}>
            <Input allowClear aria-label="Search barcodes" placeholder="Search by name, code or QR link"
              value={draft} onChange={event => setDraft(event.target.value)} onClear={() => applySearch('')} />
            <Button htmlType="submit" icon={<SearchOutlined />}>Search</Button>
            <Tooltip title="Refresh">
              <Button aria-label="Refresh" icon={<ReloadOutlined />} onClick={() => { setSelected([]); loadBarcodes(); }} />
            </Tooltip>
          </form>
          <Space wrap>
            {!!selected.length && <Button type="text" onClick={() => setSelected([])}>Clear Selection</Button>}
            <Button type={selected.length ? 'primary' : 'default'} icon={<PrinterOutlined />} disabled={!selected.length || loading || !!error}
              onClick={() => handlePrint(selected)}>Print Selected ({selected.length})</Button>
          </Space>
        </div>

        {error && (
          <Alert
            type="error"
            showIcon
            message="Error"
            description={error}
            style={{ marginBottom: 16 }}
            closable
            onClose={() => setError(null)}
          />
        )}

        {loading ? <LoadingState size="large" title={'Loading ' + title} /> : <Table<BarcodeRecord>
          columns={columns}
          rowSelection={{
            selectedRowKeys: onPage.map(record => record.id),
            onChange: (_, rows) => setSelected(previous => [
              ...previous.filter(row => !pageIds.has(row.id)), ...rows,
            ]),
            columnWidth: 44,
          }}
          dataSource={barcodes}
          rowKey="id"
          pagination={{
            current: page,
            total,
            pageSize: 50,
            onChange: setPage,
            showSizeChanger: false,
            showTotal: (t) => `Total ${t} barcodes`,
          }}
          scroll={{ x: 1100 }}
          size="middle"
        />}
      </Card>

      {portalEnabled && portalParty && <PortalAccess party={portalParty} close={() => setPortalParty(undefined)} />}
      <BarcodeScanner
        open={scannerOpen}
        onClose={closeScanner}
        onScan={handleScanResult}
        title={`Scan ${ENTITY_TYPE_LABELS[entityType]} Barcode`}
      />

      {!!labels.length && <LabelSheet open labels={labels} onClose={() => setLabels([])} />}

      {entityType === BarcodeEntityType.MACHINE && (
        <ScannedMachineHistoryModal
          open={machineHistoryModal.open}
          onClose={() => setMachineHistoryModal({ open: false, machineId: '' })}
          machineId={machineHistoryModal.machineId}
          barcodeValue={machineHistoryModal.barcodeValue}
        />
      )}

      <Modal
        title={`${ENTITY_TYPE_LABELS[entityType]} Details`}
        open={detailModal.open}
        onCancel={() => { ++detailRequest.current; setDetailModal({ open: false, data: null }); }}
        footer={null}
        width={640}
        destroyOnHidden
      >
        {detailLoading ? <LoadingState title="Loading Details" size="large" /> : detailModal.data && (
            renderEntityDetail
              ? renderEntityDetail(detailModal.data)
              : renderDefaultDetail(detailModal.data)
        )}
      </Modal>
    </div>
  );
};

export default EntityBarcodeList;
