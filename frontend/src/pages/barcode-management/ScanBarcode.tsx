import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Card, Typography, Input, Button, Space, Alert, type InputRef, Tag, Divider, Row, Col, Table, theme } from 'antd';
import {
  ScanOutlined,
  SearchOutlined,
  ArrowRightOutlined,
  PrinterOutlined,
  FileTextOutlined,
  CarOutlined,
  CheckCircleOutlined,
  InboxOutlined,
  BarcodeOutlined,
  PlusCircleOutlined,
  HistoryOutlined,
} from '@ant-design/icons';
import { useNavigate, useLocation } from 'react-router-dom';
import BarcodeScanner from '../../components/shared/BarcodeScanner';
import EntityLabel, { EntityQr } from './EntityLabel';
import { buildEntityQrUrl, parseBarcodeInput } from '../../utils/barcodeUrl';
import { Workspace, quantities } from './ProfileWorkspace';
import { ItemProfile, PartyProfile, EmployeeProfile, WarehouseProfile, DocumentProfile, InvoiceAmounts } from './ScanProfiles';
import { MachineLifecycleContent } from './ScannedMachineHistoryModal';
import { apiService } from '../../services/api';
import { productionUnitService } from '../../services/productionUnitService';
import { dispatchPackageService } from '../../services/dispatchPackageService';
import { printProductionUnitLabels } from '../production/units/ProductionUnitLabel';
import { BarcodeLookup, ENTITY_TYPE_LABELS, ENTITY_TYPE_ROUTES, BarcodeEntityType } from './types';
import { printGatePassDocument } from '../../utils/printTemplates';
import { InvoiceBarcodeDetail, InvoiceBarcodeDetails, loadInvoiceBarcodeDetail } from './InvoiceBarcodes';
import { SupplierBarcodeDetail, SupplierBarcodeDetails, loadSupplierBarcodeDetail } from './SupplierBarcodes';
import { formatBarcodeNumber } from './formatBarcodeNumber';
import { toNum } from '../../utils/numberFormat';

const { Title, Text } = Typography;

const ScanBarcode: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { token } = theme.useToken();
  const [scannerOpen, setScannerOpen] = useState(false);
  const [searchValue, setSearchValue] = useState('');
  const [result, setResult] = useState<BarcodeLookup | null>(null);
  const [itemRecord, setItemRecord] = useState<any>(null);
  const [gatePassRecord, setGatePassRecord] = useState<any>(null);
  const [invoiceRecord, setInvoiceRecord] = useState<InvoiceBarcodeDetail | null>(null);
  const [supplierRecord, setSupplierRecord] = useState<SupplierBarcodeDetail | null>(null);
  const [productionUnitRecord, setProductionUnitRecord] = useState<any>(null);
  const [dispatchPackageRecord, setDispatchPackageRecord] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const scanRequest = useRef(0);

  const input = useRef<InputRef>(null);
  const closeScanner = useCallback(() => setScannerOpen(false), []);
  const clearProfile = useCallback(() => {
    setError(null);
    setResult(null);
    setItemRecord(null);
    setGatePassRecord(null);
    setInvoiceRecord(null);
    setSupplierRecord(null);
    setProductionUnitRecord(null);
    setDispatchPackageRecord(null);
    setPrintOpen(false);
  }, []);

  const lookupBarcode = useCallback(async (barcodeValue: string) => {
    const scan = parseBarcodeInput(barcodeValue);
    const request = ++scanRequest.current;
    clearProfile();
    setLoading(true);
    setSearchValue(scan?.code ?? '');
    if (!scan) {
      setLoading(false);
      setError('Enter a barcode or a valid ERP scan link.');
      return;
    }
    const { code } = scan;
    const entityType = scan.entityType === 'PRODUCTION' ? BarcodeEntityType.PRODUCTION_ENTRY : scan.entityType;
    requestAnimationFrame(() => input.current?.select());

    try {
      const response = await apiService.get<{ success: boolean; data: BarcodeLookup }>(
        '/barcode-management/lookup/' + encodeURIComponent(code),
      );
      if (request !== scanRequest.current) return;
      const data = response.data;
      if (entityType && Object.values(BarcodeEntityType).some(type => type === entityType) && data.entityType !== entityType) {
        setError('The scanned type does not match the registered barcode.');
        return;
      }
      setResult(data);

      try {
        if (data.entityType === BarcodeEntityType.GATE_PASS) {
          const delivery = await apiService.get<any>('/sales/deliveries/' + data.entityId);
          if (request === scanRequest.current) setGatePassRecord(delivery?.data || delivery);
        } else if (data.entityType === BarcodeEntityType.INVOICE) {
          const invoice = await loadInvoiceBarcodeDetail(data.entityId);
          if (request === scanRequest.current) setInvoiceRecord(invoice);
        } else if (data.entityType === BarcodeEntityType.SUPPLIER) {
          const supplier = await loadSupplierBarcodeDetail(data.entityId);
          if (request === scanRequest.current) setSupplierRecord(supplier);
        } else if (data.entityType === BarcodeEntityType.ITEM) {
          const item = await apiService.get<any>('/master-data/items/' + data.entityId);
          if (request === scanRequest.current) setItemRecord(item?.data || item);
        } else if (data.entityType === BarcodeEntityType.PRODUCTION_UNIT) {
          const unit = (await productionUnitService.scanLookup(data.entityCode || data.barcodeValue)).data;
          if (request === scanRequest.current && unit?.id === data.entityId) setProductionUnitRecord(unit);
        } else if (data.entityType === BarcodeEntityType.DISPATCH_PACKAGE) {
          const response = await dispatchPackageService.traceLookup(data.entityCode || data.barcodeValue);
          const pkg = response.data?.dispatchPackage || response.data as { id?: string };
          if (request === scanRequest.current && pkg?.id === data.entityId) setDispatchPackageRecord(pkg);
        }
      } catch {
        if (request === scanRequest.current) {
          setError('The record was found, but some details could not be loaded.');
        }
      }
    } catch (err: any) {
      if (request !== scanRequest.current) return;
      const status = err?.response?.status;
      if (status === 404) setError('Barcode or QR code not found.');
      else if (status === 403) setError('You do not have permission to look up this barcode.');
      else if (status === 409) setError('This reference matches more than one record. Scan a unique barcode.');
      else setError('Failed to look up the barcode. Please try again.');
    } finally {
      if (request === scanRequest.current) setLoading(false);
    }
  }, [clearProfile]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const state = location.state as { barcode?: string; entityId?: string; entityType?: BarcodeEntityType } | null;
    if (['code', 'gatePass', 'barcode', 'entityId', 'id'].some(key => params.has(key))) {
      lookupBarcode(location.search);
    } else if (state?.barcode) {
      lookupBarcode(state.barcode);
    } else if (state?.entityId) {
      lookupBarcode(state.entityType ? buildEntityQrUrl(state.entityType, state.entityId) : state.entityId);
    } else {
      clearProfile();
      setSearchValue('');
      setLoading(false);
    }
    return () => { ++scanRequest.current; };
  }, [location.search, location.state, lookupBarcode, clearProfile]);

  // Keyboard-wedge scanners send a short burst ending in Enter.
  useEffect(() => {
    if (scannerOpen || printOpen) return;
    let buffer = '';
    let last = 0;
    const capture = (event: KeyboardEvent) => {
      if (!input.current?.input?.getClientRects().length || document.hidden) return;
      if (event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented ||
          (event.target as HTMLElement)?.closest?.('input, textarea, [contenteditable], [role="dialog"]')) return;
      if (event.timeStamp - last > 90) buffer = '';
      last = event.timeStamp;
      if (event.key === 'Enter' && buffer.length >= 3) {
        event.preventDefault();
        lookupBarcode(buffer);
        buffer = '';
      } else if (event.key.length === 1) buffer += event.key;
    };
    window.addEventListener('keydown', capture);
    return () => window.removeEventListener('keydown', capture);
  }, [lookupBarcode, scannerOpen, printOpen]);

  const resetScan = () => {
    ++scanRequest.current;
    clearProfile();
    setLoading(false);
    setSearchValue('');
    navigate(location.pathname, { replace: true });
    input.current?.focus();
  };

  const handleNavigateToEntity = (openHistoryMode = true) => {
    if (!result) return;
    const route = result.entityType === BarcodeEntityType.JOB_CARD
      ? ENTITY_TYPE_ROUTES[result.entityType] + '/' + result.entityId
      : ENTITY_TYPE_ROUTES[result.entityType];
    if (route) {
      navigate(route, {
        state: {
          productionEntryId: result.entityId,
          entityId: result.entityId,
          machineId: result.entityId,
          customerId: result.entityId,
          itemId: result.entityId,
          entityLabel: result.entityLabel,
          entityCode: result.entityCode,
          openBarcode: true,
          openHistory: openHistoryMode,
        },
      });
    }
  };

  // Helper to trigger Gate Pass Print from scanned data
  const handlePrintScannedGatePass = () => {
    const record = gatePassRecord;
    const gatePassNumber = record?.gatePassNumber?.trim();
    if (!gatePassNumber) return;
    const lines = record.lines || [];

    const uniqueSocs = Array.from(
      new Set(
        [
          record.salesOrderNumber,
          record.salesOrder?.orderNumber,
          ...lines.map((l: any) => l.salesOrderNumber || l.salesOrder?.orderNumber).filter(Boolean),
        ].filter(Boolean)
      )
    );
    const socDisplay = uniqueSocs.length === 1 ? String(uniqueSocs[0]) : uniqueSocs.length > 1 ? uniqueSocs.join(', ') : (record.salesOrderId ? `SOC-${record.salesOrderId.slice(0, 8)}` : '-');

    const uniquePos = Array.from(
      new Set(
        [
          record.customerPo,
          record.salesOrder?.customerPo,
          record.poNumber,
          ...lines.map((l: any) => l.customerPo).filter(Boolean),
        ].filter(Boolean)
      )
    );
    const poDisplay = uniquePos.length > 0 ? uniquePos.join(', ') : (record.customerPo || '-');

    printGatePassDocument({
      passType: 'OUTWARD',
      gatePassNo: gatePassNumber,
      referenceNo: record.deliveryNumber,
      customerPo: poDisplay,
      socNumber: socDisplay,
      dispatchSequence: record.dispatchSequence || '1st Dispatch (First Time)',
      date: record.deliveryDate ? new Date(record.deliveryDate).toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
      time: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Karachi' }) + ' PKT',
      partyName: record.companyName || record.customer?.companyName || record.customer?.name || 'Valued Customer',
      vehicleNumber: record.vehicleNo || record.vehicleNumber || record.trackingNumber || 'Company Vehicle Fleet',
      driverName: record.driverName || record.driver || 'Driver on Duty',
      driverCnic: record.driverCnic || record.cnic,
      transporter: record.carrier || record.transporter || 'PWI Logistics Dispatch',
      remarks: record.notes || 'Outward customer delivery dispatch under security authorization',
      items: lines.map((it: any, idx: number) => {
        const orderQty = it.orderQuantity != null ? Number(it.orderQuantity) : (it.orderedQuantity != null ? Number(it.orderedQuantity) : undefined);
        const currentQty = Number(it.quantity) || 1;
        const bal = orderQty != null ? Math.max(0, orderQty - currentQty) : it.balanceQuantity;
        const pkgUnit = it.packagingUnit || 'Coils';
        const pkgQty = it.packageQuantity != null ? Number(it.packageQuantity) : undefined;
        return {
          itemCode: it.itemCode || `SKU-00${idx + 1}`,
          itemName: it.itemName || it.description || `Delivered Product ${idx + 1}`,
          socNumber: it.salesOrderNumber || (uniqueSocs.length === 1 ? String(uniqueSocs[0]) : undefined),
          customerPo: it.customerPo || (uniquePos.length === 1 ? String(uniquePos[0]) : undefined),
          orderQuantity: orderQty,
          quantity: currentQty,
          balanceQuantity: bal,
          uom: it.uomCode || it.uom || 'M',
          packageQuantity: pkgQty,
          packagingUnit: pkgUnit,
          packaging: pkgQty != null && pkgQty > 0 ? `${pkgQty} ${pkgUnit}` : (it.packaging || 'Pallets / Bundles'),
          remarks: it.remarks || it.notes || '-',
        };
      }),
    });
  };

  const isMachine = result?.entityType === BarcodeEntityType.MACHINE || (result?.entityType as any) === 'MACHINE';
  const isGatePass = result?.entityType === BarcodeEntityType.GATE_PASS || gatePassRecord != null;
  const isProdUnit = (result?.entityType === BarcodeEntityType.PRODUCTION_UNIT || (result?.entityType as any) === 'PRODUCTION_UNIT') && productionUnitRecord != null;
  const isPackage = (result?.entityType === BarcodeEntityType.DISPATCH_PACKAGE || (result?.entityType as any) === 'DISPATCH_PACKAGE') && dispatchPackageRecord != null;
  const isItem = result?.entityType === BarcodeEntityType.ITEM || (result?.entityType as any) === 'ITEM' || (result?.entityType as any) === 'PRODUCT';
  const isCustomer = result?.entityType === BarcodeEntityType.CUSTOMER || (result?.entityType as any) === 'CUSTOMER';

  return (
    <div className="scan-hub">
      <style>{`
        .scan-hub { display:grid; gap:20px; grid-template-columns:minmax(0,1fr); font-variant-numeric:tabular-nums; }
        .scan-hub .scan-panel { border-color:${token.colorBorderSecondary}; border-radius:18px; box-shadow:${token.boxShadowTertiary}; min-width:0; }
        .scan-hub .scan-facts, .scan-hub .scan-head { display:flex; align-items:center; flex-wrap:wrap; gap:20px; }
        .scan-hub .scan-facts { background:${token.colorFillAlter}; padding:16px 20px; border-radius:12px; }
        .scan-hub .scan-facts b { margin-inline-start:6px; }
        .scan-hub .scan-pair { display:grid; gap:20px; grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr)); }
        .scan-hub .scan-line { display:flex; justify-content:space-between; gap:16px; padding:12px 0; border-bottom:1px solid ${token.colorBorderSecondary}; }
        .scan-hub .scan-line b { white-space:nowrap; }
        .scan-hub .ant-table { font-variant-numeric:tabular-nums; }
      `}</style>
      <Card className="scan-panel" style={{ background: token.colorPrimaryBg }}>
        <div className="scan-head">
          <Title level={4} style={{ margin: 0 }}>Scan Barcode & QR Code</Title>
          <Input ref={input} size="large" autoFocus allowClear value={searchValue}
            style={{ flex: '1 1 280px', minWidth: 0 }} aria-label="Barcode or QR link"
            placeholder="Scan or paste a code or link" onChange={e => setSearchValue(e.target.value)}
            onPressEnter={() => lookupBarcode(searchValue)} />
          <Space wrap>
            <Button size="large" icon={<SearchOutlined />} loading={loading} onClick={() => lookupBarcode(searchValue)}>Look Up</Button>
            <Button size="large" type="primary" icon={<ScanOutlined />} onClick={() => setScannerOpen(true)}>Scan with Camera</Button>
          </Space>
        </div>
      </Card>

      {loading && !result && <Card className="scan-panel" loading />}
      {error && (
        <Alert
          type="warning"
          showIcon
          message={result ? 'Partial Details' : 'Scan Unavailable'}
          description={error}
          style={{ marginBottom: 16 }}
          closable
          onClose={() => setError(null)}
        />
      )}

      {result && (
        <Card className="scan-panel" style={{ borderTop: '4px solid ' + token.colorPrimary }}>
          <div className="scan-head">
            <EntityQr entityType={result.entityType} code={result.barcodeValue || result.entityId} size={140} />
            <div style={{ flex: '1 1 280px', minWidth: 0, overflowWrap: 'anywhere' }}>
              <Space wrap>
                <Text strong style={{ color: token.colorPrimaryText, textTransform: 'uppercase', letterSpacing: 1 }}>
                  {ENTITY_TYPE_LABELS[result.entityType]}
                </Text>
                {result.status && <Tag>Barcode · {result.status}</Tag>}
                {isItem && itemRecord?.status && <Tag>{itemRecord.status}</Tag>}
              </Space>
              <Title level={3} style={{ margin: '6px 0' }}>{result.entityLabel || result.entityCode || result.barcodeValue}</Title>
              <Text type="secondary">{Array.from(new Set([result.entityCode, result.barcodeValue].filter(Boolean))).join(' · ')}</Text>
              <div style={{ marginTop: 16 }}>
                <Space wrap>
                  {(isItem || isCustomer) && <Button type="primary" icon={<HistoryOutlined />} onClick={() => handleNavigateToEntity(true)}>
                    {isItem ? 'View Complete Item History' : 'View Customer History'}
                  </Button>}
                  <Button icon={<ArrowRightOutlined />} onClick={() => handleNavigateToEntity(false)}>Open {ENTITY_TYPE_LABELS[result.entityType]}</Button>
                  <Button icon={<PrinterOutlined />} onClick={() => setPrintOpen(true)}>Print Label</Button>
                  {!gatePassRecord && !isProdUnit && !isPackage && <Button onClick={resetScan}>Scan Another</Button>}
                </Space>
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* Special Outward Gate Pass Scanned Details Card */}
      {isGatePass && gatePassRecord && (
        <Workspace metrics={[
          ['Gate Pass', gatePassRecord.gatePassNumber], ['Status', gatePassRecord.status],
          ['Dispatch Lines', gatePassRecord.lines?.length], ['Quantity', quantities((gatePassRecord.lines || []).map((r: any) =>
            ({ value: r.quantity, unit: r.uomCode || r.uom?.code || (typeof r.uom === 'string' ? r.uom : undefined) })))],
        ]} tabs={[{key:'pass',label:'Gate Pass Details',children:<Card
          style={{
            marginBottom: 16,
            background: token.colorBgContainer,
            borderColor: token.colorBorderSecondary,
            borderTop: '4px solid ' + token.colorWarning,
            boxShadow: token.boxShadowTertiary,
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12,
              marginBottom: 16,
              paddingBottom: 12,
              borderBottom: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div>
              <Space>
                <Tag color={token.colorWarning} style={{ fontSize: 13, padding: '3px 8px', fontWeight: 800 }}>
                  OUTWARD GATE PASS
                </Tag>
                <Tag color={token.colorPrimary}>
                  {gatePassRecord.status || "Delivery record"}
                </Tag>
              </Space>
              <div style={{ fontSize: 18, fontWeight: 800, color: token.colorTextHeading, marginTop: 4 }}>
                Gate Pass Number: {gatePassRecord.gatePassNumber || 'Unavailable'}
              </div>
            </div>

            <Space wrap>
              <Button
                type="primary"
                size="large"
                icon={<PrinterOutlined />}
                style={{ background: token.colorWarning, borderColor: token.colorWarning, fontWeight: 700 }}
                onClick={handlePrintScannedGatePass}
                disabled={!gatePassRecord.gatePassNumber?.trim()}
              >
                View & Print Official Gate Pass
              </Button>
              <Button
                size="large"
                icon={<FileTextOutlined />}
                onClick={() => navigate('/sales/deliveries')}
              >
                Open in Sales Deliveries
              </Button>
              <Button
                size="large"
                onClick={resetScan}
              >
                Scan Another
              </Button>
            </Space>
          </div>

          {/* Gate Pass Header Grid */}
          <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
            <Col xs={24} md={12}>
              <div style={{ background: token.colorFillAlter, padding: 14, borderRadius: 6, border: `1px solid ${token.colorBorderSecondary}` }}>
                <Text strong style={{ display: 'block', marginBottom: 8, color: token.colorTextSecondary }}>
                  GATE PASS & ORDER IDENTIFICATION
                </Text>
                <Space direction="vertical" size={4} style={{ width: '100%' }}>
                  <div><Text strong>Delivery Note #:</Text> <Text strong>{gatePassRecord.deliveryNumber || '-'}</Text></div>
                  <div><Text strong>Customer PO #:</Text> <Tag color={token.colorWarning} style={{ fontWeight: 700 }}>{gatePassRecord.customerPo || gatePassRecord.poNumber || '-'}</Tag></div>
                  <div><Text strong>Primary SOC #:</Text> <Tag color={token.colorInfo} style={{ fontWeight: 700 }}>{gatePassRecord.salesOrderNumber || gatePassRecord.salesOrder?.orderNumber || (gatePassRecord.salesOrderId ? `SOC-${gatePassRecord.salesOrderId.slice(0, 8)}` : '-')}</Tag></div>
                  <div><Text strong>Dispatch Sequence:</Text> <Tag color={token.colorPrimary}>{gatePassRecord.dispatchSequence || '-'}</Tag></div>
                  <div><Text strong>Delivery Date (PKT)</Text> <Text>{gatePassRecord.deliveryDate ? new Date(gatePassRecord.deliveryDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Karachi' }) : '-'}</Text></div>
                </Space>
              </div>
            </Col>

            <Col xs={24} md={12}>
              <div style={{ background: token.colorFillAlter, padding: 14, borderRadius: 6, border: `1px solid ${token.colorBorderSecondary}` }}>
                <Text strong style={{ display: 'block', marginBottom: 8, color: token.colorTextSecondary }}>
                  VEHICLE & TRANSPORTER DETAILS
                </Text>
                <Space direction="vertical" size={4} style={{ width: '100%' }}>
                  <div><Text strong>Customer / Consignee:</Text> <Text strong>{gatePassRecord.companyName || gatePassRecord.customer?.companyName || gatePassRecord.customer?.name || '-'}</Text></div>
                  <div><Text strong>Vehicle / Truck #:</Text> <Text strong>{gatePassRecord.vehicleNo || gatePassRecord.vehicleNumber || gatePassRecord.trackingNumber || '-'}</Text></div>
                  <div><Text strong>Driver Name & CNIC:</Text> <Text>{gatePassRecord.driverName || gatePassRecord.driver || '-'} {gatePassRecord.driverCnic ? `(${gatePassRecord.driverCnic})` : ''}</Text></div>
                  <div><Text strong>Transporter / Carrier:</Text> <Text>{gatePassRecord.carrier || gatePassRecord.transporter || '-'}</Text></div>
                  <div><Text strong>Remarks:</Text> <Text>{gatePassRecord.notes || '-'}</Text></div>
                </Space>
              </div>
            </Col>
          </Row>

        </Card>}, {key:'dispatch',label:'Dispatch Lines',children:
          <div>
            <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text strong style={{ fontSize: 14 }}>
                Dispatched Line Items, Coils / Packaging & SOC Balances
              </Text>
            </div>
            <Table
              size="small"
              scroll={{ x: 'max-content' }}
              dataSource={gatePassRecord.lines || []}
              rowKey={(r: any) => r.id || r.itemCode}
              pagination={false}
              columns={[
                { title: '#', width: 45, render: (_: any, __: any, idx: number) => idx + 1 },
                {
                  title: 'Material / Product & SOC',
                  render: (_: any, r: any) => {
                    const unit = r.uomCode || r.uom;
                    const balance = r.quantity == null
                      ? NaN
                      : Math.max(0, toNum(r.orderQuantity, NaN) - toNum(r.quantity, NaN));
                    return (
                      <div>
                        <Text strong>{r.itemName || r.description || 'Delivered Item'}</Text>
                        <span style={{ fontSize: 11, color: token.colorTextSecondary, marginLeft: 6 }}>[{r.itemCode || '-'}]</span>
                        {r.salesOrderNumber && <Tag color={token.colorInfo} style={{ marginLeft: 6 }}>SOC: {r.salesOrderNumber}</Tag>}
                        {r.customerPo && <Tag color={token.colorWarning} style={{ marginLeft: 4 }}>PO: {r.customerPo}</Tag>}
                        {r.orderQuantity != null && (
                          <div style={{ fontSize: 11, color: token.colorTextSecondary, marginTop: 2 }}>
                            SOC Order: <strong>{formatBarcodeNumber(r.orderQuantity, unit)}</strong> &nbsp;|&nbsp;
                            Remaining Balance: <strong style={{
                              color: balance > 0 ? token.colorWarningText : balance === 0 ? token.colorSuccessText : token.colorTextSecondary,
                            }}>
                              {formatBarcodeNumber(balance, unit)}
                            </strong>
                          </div>
                        )}
                      </div>
                    );
                  },
                },
                {
                  title: 'Physical Quantity',
                  dataIndex: 'quantity',
                  width: 140,
                  render: (val: number | string | null, r: any) => (
                    <Text strong style={{ color: token.colorTextHeading }}>{formatBarcodeNumber(val, r.uomCode || r.uom?.code || (typeof r.uom === 'string' ? r.uom : ''))}</Text>
                  ),
                },
                {
                  title: 'Packaging (Coils / Boxes)',
                  width: 180,
                  render: (_: any, r: any) => (
                    <Tag color={token.colorInfo} style={{ fontWeight: 600 }}>
                      {toNum(r.packageQuantity) > 0
                        ? formatBarcodeNumber(r.packageQuantity, r.packagingUnit || 'Coils')
                        : r.packaging || 'Standard Packaging'}
                    </Tag>
                  ),
                },
              ]}
            />
          </div>
        }]} />
      )}

      {/* Production Unit / Physical Coil Scanned Details Card */}
      {isProdUnit && productionUnitRecord && (
        <Workspace metrics={[
          ['Unit Serial', productionUnitRecord.unitSerialNo], ['Status', productionUnitRecord.status],
          ['Length', formatBarcodeNumber(productionUnitRecord.lengthMeters, 'M')],
          ['Net Weight', formatBarcodeNumber(productionUnitRecord.netWeightKg ?? productionUnitRecord.weightKg, 'KG')],
        ]} tabs={[{ key:'unit', label:'Unit Details', children:<Card
          style={{
            marginBottom: 16,
            background: token.colorBgContainer,
            borderColor: token.colorBorderSecondary,
            borderTop: '4px solid ' + token.colorInfo,
            boxShadow: token.boxShadowTertiary,
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12,
              marginBottom: 16,
              paddingBottom: 12,
              borderBottom: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div>
              <Space wrap>
                <Tag color={token.colorInfo} style={{ fontSize: 13, padding: '3px 8px', fontWeight: 800 }}>
                  PRODUCTION UNIT / COIL
                </Tag>
                <Tag color={token.colorSuccess} icon={<CheckCircleOutlined />}>
                  PHYSICAL COIL VERIFIED
                </Tag>
                <Tag
                  color={
                    productionUnitRecord.status === 'PRODUCED' || productionUnitRecord.status === 'GENERATED'
                      ? token.colorInfo
                      : productionUnitRecord.status === 'IN_PACKAGE'
                      ? token.colorPrimary
                      : productionUnitRecord.status === 'DISPATCHED'
                      ? token.colorSuccess
                      : 'default'
                  }
                  style={{ fontWeight: 700 }}
                >
                  {productionUnitRecord.status || 'ACTIVE'}
                </Tag>
              </Space>
              <div style={{ fontSize: 20, fontWeight: 800, color: token.colorTextHeading, marginTop: 6 }}>
                Coil #: {productionUnitRecord.coilNo} &nbsp;·&nbsp;{' '}
                <span style={{ fontSize: 16, color: token.colorTextSecondary }}>Serial: {productionUnitRecord.unitSerialNo}</span>
              </div>
            </div>

            <Space wrap>
              <Button
                type="primary"
                size="large"
                icon={<PrinterOutlined />}
                style={{ background: token.colorInfo, borderColor: token.colorInfo, fontWeight: 700 }}
                onClick={() => {
                  printProductionUnitLabels({
                    units: [{ ...productionUnitRecord, qrPayload: buildEntityQrUrl(
                      BarcodeEntityType.PRODUCTION_UNIT, result?.barcodeValue || productionUnitRecord.unitSerialNo,
                    ) }],
                    template: productionUnitRecord.labelTemplate || 'PVC_COIL',
                    presetKey: 'ROLL_100x50',
                  });
                }}
              >
                Print Coil Label
              </Button>
              <Button
                size="large"
                icon={<PlusCircleOutlined />}
                style={{ background: token.colorSuccess, borderColor: token.colorSuccess, color: token.colorTextLightSolid, fontWeight: 600 }}
                onClick={() => {
                  navigate('/sales/packages', {
                    state: { addSerial: productionUnitRecord.unitSerialNo },
                  });
                }}
              >
                Add to Dispatch Package
              </Button>
              <Button
                size="large"
                icon={<FileTextOutlined />}
                onClick={() => navigate('/production/units')}
              >
                Open in Production Units
              </Button>
              <Button
                size="large"
                onClick={resetScan}
              >
                Scan Another
              </Button>
            </Space>
          </div>

          <Row gutter={[16, 16]}>
            <Col xs={24} md={12}>
              <div
                style={{
                  background: token.colorFillAlter,
                  padding: 14,
                  borderRadius: 6,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  height: '100%',
                }}
              >
                <Text strong style={{ display: 'block', marginBottom: 8, color: token.colorTextSecondary }}>
                  COIL & PRODUCT SPECIFICATION
                </Text>
                <Space direction="vertical" size={4} style={{ width: '100%' }}>
                  <div>
                    <Text strong>Product / Item:</Text>{' '}
                    <Text strong>
                      {productionUnitRecord.item?.name || productionUnitRecord.itemName || 'Industrial Wire Product'}
                    </Text>
                  </div>
                  <div>
                    <Text strong>Item Code / SKU:</Text>{' '}
                    <Tag color={token.colorInfo}>{productionUnitRecord.item?.itemCode || productionUnitRecord.itemCode || '-'}</Tag>
                  </div>
                  <div>
                    <Text strong>Batch / Lot #:</Text> <Text>{productionUnitRecord.batchNo || '-'}</Text>
                  </div>
                  {productionUnitRecord.pvcBatchNo && (
                    <div>
                      <Text strong>PVC Compound Batch:</Text> <Text>{productionUnitRecord.pvcBatchNo}</Text>
                    </div>
                  )}
                  <div>
                    <Text strong>Length (Meters):</Text>{' '}
                    <Text strong style={{ color: token.colorInfo }}>
                      {formatBarcodeNumber(productionUnitRecord.lengthMeters, 'M')}
                    </Text>
                  </div>
                  <div>
                    <Text strong>Weight:</Text>{' '}
                    <Text strong>
                      {formatBarcodeNumber(productionUnitRecord.netWeightKg ?? productionUnitRecord.weightKg, 'kg')} (Net)
                    </Text>
                    {productionUnitRecord.grossWeightKg != null && (
                      <span> / {formatBarcodeNumber(productionUnitRecord.grossWeightKg, 'kg')} (Gross)</span>
                    )}
                  </div>
                </Space>
              </div>
            </Col>

            <Col xs={24} md={12}>
              <div
                style={{
                  background: token.colorFillAlter,
                  padding: 14,
                  borderRadius: 6,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  height: '100%',
                }}
              >
                <Text strong style={{ display: 'block', marginBottom: 8, color: token.colorTextSecondary }}>
                  PRODUCTION & TRACEABILITY AUDIT
                </Text>
                <Space direction="vertical" size={4} style={{ width: '100%' }}>
                  <div>
                    <Text strong>Machine #:</Text>{' '}
                    <Text>
                      {productionUnitRecord.machineNo ||
                        productionUnitRecord.machine?.machineName ||
                        productionUnitRecord.machine?.machineCode ||
                        '-'}
                    </Text>
                  </div>
                  <div>
                    <Text strong>Shift / Department:</Text>{' '}
                    <Text>
                      {productionUnitRecord.shiftName || '-'}{' '}
                      {productionUnitRecord.departmentName ? `(${productionUnitRecord.departmentName})` : ''}
                    </Text>
                  </div>
                  <div>
                    <Text strong>Operator Name:</Text> <Text>{productionUnitRecord.operatorName || '-'}</Text>
                  </div>
                  <div>
                    <Text strong>Production Date:</Text>{' '}
                    <Text>
                      {productionUnitRecord.productionDate
                        ? new Date(productionUnitRecord.productionDate).toLocaleDateString()
                        : '-'}
                    </Text>
                  </div>
                  <div>
                    <Text strong>Print Count:</Text>{' '}
                    <Tag color={token.colorWarning}>{formatBarcodeNumber(productionUnitRecord.printCount ?? 0)} times printed</Tag>
                  </div>
                  {productionUnitRecord.packageNo && (
                    <div>
                      <Text strong>Assigned Package:</Text>{' '}
                      <Tag color={token.colorPrimary}>{productionUnitRecord.packageNo}</Tag>
                    </div>
                  )}
                </Space>
              </div>
            </Col>
          </Row>
        </Card> }, { key:'packaging', label:'Package & Printing', children:
          <Space wrap><Text>Package {productionUnitRecord.packageNo || '-'}</Text>
            <Text>Labels printed {productionUnitRecord.printCount ?? 0}</Text></Space> }]} />
      )}

      {/* Dispatch Package Scanned Details Card */}
      {isPackage && dispatchPackageRecord && (
        <Workspace metrics={[
          ['Package', dispatchPackageRecord.packageNo], ['Status', dispatchPackageRecord.status],
          ['Units', dispatchPackageRecord.totalUnits ?? dispatchPackageRecord.units?.length],
          ['Total Weight', formatBarcodeNumber(dispatchPackageRecord.totalWeightKg, 'KG')],
        ]} tabs={[{ key:'package', label:'Package Details', children:<Card
          style={{
            marginBottom: 16,
            background: token.colorBgContainer,
            borderColor: token.colorBorderSecondary,
            borderTop: '4px solid ' + token.colorSuccess,
            boxShadow: token.boxShadowTertiary,
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12,
              marginBottom: 16,
              paddingBottom: 12,
              borderBottom: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div>
              <Space wrap>
                <Tag color={token.colorSuccess} style={{ fontSize: 13, padding: '3px 8px', fontWeight: 800 }}>
                  DISPATCH PACKAGE
                </Tag>
                <Tag color={token.colorSuccess} icon={<CheckCircleOutlined />}>
                  PACKAGE VERIFIED
                </Tag>
                <Tag
                  color={
                    dispatchPackageRecord.status === 'FINALIZED'
                      ? token.colorPrimary
                      : dispatchPackageRecord.status === 'DISPATCHED'
                      ? token.colorSuccess
                      : token.colorInfo
                  }
                >
                  {dispatchPackageRecord.status || 'OPEN'}
                </Tag>
              </Space>
              <div style={{ fontSize: 20, fontWeight: 800, color: token.colorTextHeading, marginTop: 6 }}>
                Package #: {dispatchPackageRecord.packageNo}
              </div>
            </div>

            <Space wrap>
              <Button
                type="primary"
                size="large"
                icon={<InboxOutlined />}
                style={{ background: token.colorSuccess, borderColor: token.colorSuccess, fontWeight: 700 }}
                onClick={() => navigate('/sales/packages')}
              >
                Open in Dispatch Packages
              </Button>
              <Button
                size="large"
                onClick={resetScan}
              >
                Scan Another
              </Button>
            </Space>
          </div>

          <Row gutter={[16, 16]}>
            <Col xs={24} md={12}>
              <div
                style={{
                  background: token.colorFillAlter,
                  padding: 14,
                  borderRadius: 6,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  height: '100%',
                }}
              >
                <Text strong style={{ display: 'block', marginBottom: 8, color: token.colorTextSecondary }}>
                  PACKAGE & DISPATCH SUMMARY
                </Text>
                <Space direction="vertical" size={4} style={{ width: '100%' }}>
                  <div>
                    <Text strong>Customer:</Text> <Text strong>{dispatchPackageRecord.customerName || '-'}</Text>
                  </div>
                  <div>
                    <Text strong>Sales Order #:</Text> <Text>{dispatchPackageRecord.salesOrderNo || '-'}</Text>
                  </div>
                  <div>
                    <Text strong>Gate Pass #:</Text> <Tag color={token.colorWarning}>{dispatchPackageRecord.gatePassNo || '-'}</Tag>
                  </div>
                  <div>
                    <Text strong>Total Packed Coils:</Text>{' '}
                    <Tag color={token.colorInfo} style={{ fontWeight: 700 }}>
                      {formatBarcodeNumber(dispatchPackageRecord.totalUnits ?? dispatchPackageRecord.units?.length ?? 0, 'Units')}
                    </Tag>
                  </div>
                  <div>
                    <Text strong>Total Weight:</Text>{' '}
                    <Text strong>{formatBarcodeNumber(dispatchPackageRecord.totalWeightKg, 'kg')}</Text>
                  </div>
                </Space>
              </div>
            </Col>

            <Col xs={24} md={12}>
              <div
                style={{
                  background: token.colorFillAlter,
                  padding: 14,
                  borderRadius: 6,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  height: '100%',
                }}
              >
                <Text strong style={{ display: 'block', marginBottom: 8, color: token.colorTextSecondary }}>
                  LOGISTICS & VEHICLE DETAILS
                </Text>
                <Space direction="vertical" size={4} style={{ width: '100%' }}>
                  <div>
                    <Text strong>Vehicle / Truck #:</Text>{' '}
                    <Text strong>{dispatchPackageRecord.vehicleNo || '-'}</Text>
                  </div>
                  <div>
                    <Text strong>Driver Name & Phone:</Text>{' '}
                    <Text>
                      {dispatchPackageRecord.driverName || '-'}{' '}
                      {dispatchPackageRecord.driverPhone ? `(${dispatchPackageRecord.driverPhone})` : ''}
                    </Text>
                  </div>
                  <div>
                    <Text strong>Dispatch Location:</Text>{' '}
                    <Text>{dispatchPackageRecord.dispatchLocation || '-'}</Text>
                  </div>
                  <div>
                    <Text strong>Date:</Text>{' '}
                    <Text>
                      {dispatchPackageRecord.packageDate
                        ? new Date(dispatchPackageRecord.packageDate).toLocaleDateString()
                        : '-'}
                    </Text>
                  </div>
                </Space>
              </div>
            </Col>
          </Row>
        </Card> }, { key:'units', label:'Packed Units', children:
          <Table size="small" dataSource={dispatchPackageRecord.units || []} rowKey="id" scroll={{ x:'max-content' }}
            columns={[{title:'Unit Serial',dataIndex:'unitSerialNo'}, {title:'Status',dataIndex:'status'},
              {title:'Weight (KG)',render:(_,row:any)=>formatBarcodeNumber(row.netWeightKg ?? row.weightKg)}]} /> }]} />
      )}

      {result && isItem && <ItemProfile id={result.entityId} item={itemRecord} />}
      {result && [BarcodeEntityType.JOB_CARD, BarcodeEntityType.CUSTOMER, BarcodeEntityType.PRODUCTION_ENTRY].includes(result.entityType)
        && <DocumentProfile record={result} />}
      {invoiceRecord && <InvoiceAmounts invoice={invoiceRecord} details={<InvoiceBarcodeDetails invoice={invoiceRecord} />} />}
      {result && result.entityType === BarcodeEntityType.SUPPLIER &&
        <PartyProfile id={result.entityId} details={supplierRecord ? <SupplierBarcodeDetails supplier={supplierRecord} /> : 'Supplier details unavailable.'} />}
      {result && result.entityType === BarcodeEntityType.WAREHOUSE && <WarehouseProfile id={result.entityId} />}
      {result && result.entityType === BarcodeEntityType.EMPLOYEE && <EmployeeProfile id={result.entityId} />}
      {isMachine && result && (
        <MachineLifecycleContent
          key={result.entityId}
          machineId={result.entityId}
          barcodeValue={result.barcodeValue}
        />
      )}

      {!result && !error && !loading && (
        <Card>
          <div style={{ textAlign: 'center', padding: '40px 0' }}>
            <ScanOutlined style={{ fontSize: 48, color: token.colorTextTertiary, marginBottom: 16 }} />
            <div>
              <Text type="secondary">
                Scan a barcode or QR code with your camera (or upload an image) to verify Gate Passes, Machines, or Products.
              </Text>
            </div>
            <Divider />
            <div style={{ textAlign: 'left', maxWidth: 450, margin: '0 auto' }}>
              <Text strong style={{ fontSize: 12, marginBottom: 8, display: 'block' }}>Supported Entities:</Text>
              <Space wrap size={[8, 4]}>
                {Object.values(BarcodeEntityType).map((type) => (
                  <Tag key={type} style={{ margin: 0 }}>{ENTITY_TYPE_LABELS[type]}</Tag>
                ))}
              </Space>
            </div>
          </div>
        </Card>
      )}

      {/* Camera / Photo Scanner */}
      <BarcodeScanner
        open={scannerOpen}
        onClose={closeScanner}
        onScan={lookupBarcode}
        title="Scan ERP Barcode / QR Code"
      />

      {/* Print Modal */}
      {result && (
        <EntityLabel entityType={result.entityType}
          open={printOpen}
          onClose={() => setPrintOpen(false)}
          itemCode={result.entityCode || result.entityId}
          itemName={result.entityLabel || ENTITY_TYPE_LABELS[result.entityType]}
          barcode={result.barcodeValue}
        />
      )}
    </div>
  );
};

export default ScanBarcode;
