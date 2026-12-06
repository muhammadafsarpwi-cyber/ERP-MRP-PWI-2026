import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Card, InputNumber, Modal, Select, Space, Statistic, Table, Tag, Typography, theme } from 'antd';
import { BuildOutlined, EditOutlined, FileExcelOutlined, ReloadOutlined, WhatsAppOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { PageHeader } from '../../components/shared';
import { usePermission } from '../../hooks/usePermission';
import apiService from '../../services/api';
import { buildWhatsAppShareUrl } from '../../utils/whatsappTemplateRenderer';
import { buildImportDemandWhatsApp, downloadImportDemandExcel, formatDemandNumber, importCategories } from './importDemandExport';
import type { ImportCategory, ImportDemandRow } from './importDemandExport';

const { Text } = Typography;
const endpoint = '/inventory/import-demand';
type Draft = { id: string; grams: number | null; forecast: number | null; unit: 'BASE' | 'M' };

function errorMessage(error: unknown, fallback: string): string {
  const value = (error as { response?: { data?: { message?: string | string[] } } })?.response?.data?.message;
  return Array.isArray(value) ? value.join('. ') : value || fallback;
}

const ImportDemandBalancePage: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const { canInDivision, isAdmin } = usePermission();
  const [rows, setRows] = useState<ImportDemandRow[]>([]);
  const [category, setCategory] = useState<ImportCategory | 'ALL'>('ALL');
  const [division, setDivision] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<string>();

  const reload = useCallback(async () => {
    setLoading(true);
    setLoadError(undefined);
    try {
      const response = await apiService.get<{ data: ImportDemandRow[] }>(endpoint, undefined, { forceRefresh: true });
      setRows(response.data);
    } catch (error) {
      setLoadError(errorMessage(error, 'The import demand report could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const divisions = useMemo(() => [...new Map(rows.flatMap((row) => row.divisionId && row.division
    ? [[row.divisionId, row.division] as const] : [])).entries()].map(([value, label]) => ({ value, label })), [rows]);
  const visible = rows.filter((row) => (category === 'ALL' || row.category === category) && (!division || row.divisionId === division));
  const categoryLabel = category === 'ALL' ? 'All Imported' : importCategories[category];
  const divisionLabel = divisions.find((option) => option.value === division)?.label ?? 'All Accessible Divisions';
  const scope = `${divisionLabel} · ${categoryLabel}`;

  const update = async (row: ImportDemandRow) => {
    if (!draft || draft.id !== row.itemId) return;
    const changes = {
      ...(draft.grams !== row.gramsPerMeter ? { gramsPerMeter: draft.grams } : {}),
      ...(draft.unit === 'M' || draft.forecast !== row.manualForecast
        ? { monthlyForecast: draft.forecast, forecastUnit: draft.unit } : {}),
    };
    if (Object.keys(changes).length === 0) {
      setDraft(undefined);
      return;
    }
    setSaving(true);
    try {
      await apiService.patch(`${endpoint}/${row.itemId}`, changes);
      setDraft(undefined);
      message.success('Planning settings saved');
      await reload();
    } catch (error) {
      message.error(errorMessage(error, 'The planning settings could not be saved.'));
    } finally {
      setSaving(false);
    }
  };

  const quantity = (base: number | null, meters: number | null, uom: string) => (
    <Space direction="vertical" size={0}>
      <Text strong>{base === null ? '—' : `${formatDemandNumber(base)} ${uom}`}</Text>
      {meters !== null && !['M', 'MTR', 'METER', 'METRE'].includes(uom.toUpperCase()) && (
        <Text type="secondary">{formatDemandNumber(meters, 2)} M</Text>
      )}
    </Space>
  );
  const status = (value: ImportDemandRow['alert']) => {
    const color = value === 'Healthy' ? token.colorSuccessText : token.colorWarningText;
    const background = value === 'Healthy' ? token.colorSuccessBg : token.colorWarningBg;
    const borderColor = value === 'Healthy' ? token.colorSuccessBorder : token.colorWarningBorder;
    return <Tag style={{ margin: 0, color, background, borderColor }}>{value}</Tag>;
  };
  const showMeters = (row: ImportDemandRow) => row.baseUom === 'KG' && row.gramsPerMeter === null;
  const columns: ColumnsType<ImportDemandRow> = [
    { title: 'Imported Item', key: 'item', width: 275, render: (_, row) => (
      <Space direction="vertical" size={0}>
        <Text strong style={{ color: token.colorPrimaryText }}>{row.itemCode}</Text>
        <Text>{row.name}</Text>
        <Text type="secondary">{[row.division, importCategories[row.category]].filter(Boolean).join(' · ')}</Text>
      </Space>
    ) },
    { title: 'Grams per Meter', key: 'rate', width: 145, render: (_, row) => draft?.id === row.itemId ? (
      <InputNumber aria-label="Grams per Meter" min={0.000001} max={999999999} precision={6} value={draft.grams}
        disabled={saving} onChange={(grams) => setDraft({ ...draft, grams })} style={{ width: '100%' }} />
    ) : showMeters(row) ? <Text style={{ color: token.colorWarningText }}>Rate Required</Text>
      : formatDemandNumber(row.gramsPerMeter, 6) },
    { title: 'Available Stock', key: 'stock', width: 155, render: (_, row) => quantity(row.available, row.availableMeters, row.baseUom) },
    { title: 'Incoming POs', key: 'incoming', width: 155, render: (_, row) => quantity(row.totalIncoming, row.incomingMeters, row.baseUom) },
    { title: 'Monthly Forecast', key: 'forecast', width: 220, render: (_, row) => draft?.id === row.itemId ? (
      <Space direction="vertical" size={token.marginXXS} style={{ width: '100%' }}>
        <Space.Compact style={{ width: '100%' }}>
          <InputNumber aria-label="Monthly Forecast" min={0} max={9999999999999} precision={6} value={draft.forecast}
            onChange={(forecast) => setDraft({ ...draft, forecast })} disabled={saving} style={{ width: '100%' }} />
          <Select aria-label="Forecast Unit" value={draft.unit} disabled={saving}
            onChange={(unit: Draft['unit']) => {
              const factor = draft.grams ? draft.grams / 1000 : null;
              const forecast = draft.forecast === null || !factor ? draft.forecast
                : Number((unit === 'M' ? draft.forecast / factor : draft.forecast * factor).toFixed(6));
              setDraft({ ...draft, unit, forecast });
            }} options={[
              { value: 'BASE', label: row.baseUom },
              ...(row.baseUom === 'KG' && (Boolean(draft.grams) || draft.unit === 'M') ? [{ value: 'M', label: 'M' }] : []),
            ]} />
        </Space.Compact>
        <Text type="secondary">Manual fallback</Text>
      </Space>
    ) : (
      <Space direction="vertical" size={0}>
        {quantity(row.monthly, row.monthlyMeters, row.baseUom)}
        <Text type="secondary">{row.source ?? 'No forecast'}</Text>
      </Space>
    ) },
    { title: 'Stock Cover', key: 'cover', width: 145, render: (_, row) => row.monthsCover === null ? '—' : (
      <Space direction="vertical" size={0}>
        <Text strong>{formatDemandNumber(row.monthsCover, 1)} months</Text>
        <Text type="secondary">{formatDemandNumber(row.daysCover, 1)} days</Text>
      </Space>
    ) },
    { title: 'Stock Target', key: 'target', width: 145, render: (_, row) => quantity(row.target, null, row.baseUom) },
    { title: 'Lead-Time Balance', key: 'balance', width: 150, render: (_, row) => quantity(row.projectedBalance, null, row.baseUom) },
    { title: 'Recommended Reorder', key: 'reorder', width: 190, render: (_, row) => quantity(row.reorder, row.reorderMeters, row.baseUom) },
    { title: 'Reorder Alert', key: 'status', width: 150, render: (_, row) => status(row.alert) },
    { title: 'Actions', key: 'actions', width: 145, render: (_, row) => draft?.id === row.itemId ? (
      <Space size={token.marginXXS}>
        <Button size="small" type="primary" loading={saving} onClick={() => void update(row)}>Save</Button>
        <Button size="small" disabled={saving} onClick={() => setDraft(undefined)}>Cancel</Button>
      </Space>
    ) : isAdmin || canInDivision('item.update', row.divisionId) ? (
      <Button size="small" icon={<EditOutlined />} disabled={saving || Boolean(draft)}
        onClick={() => setDraft({ id: row.itemId, grams: row.gramsPerMeter, forecast: row.manualForecast, unit: 'BASE' })}>
        Edit
      </Button>
    ) : null },
  ];

  return (
    <Space direction="vertical" size={token.marginMD} style={{ width: '100%' }}>
      <PageHeader title="PE Liner & Imported Materials Demand & Balance" icon={<BuildOutlined />}
        subtitle="Four-month import lead time with one month of safety stock" />
      <Card styles={{ body: { padding: token.paddingMD } }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: token.marginSM }}>
          <Space wrap>
            <Select aria-label="Import Category" value={category} onChange={setCategory} disabled={Boolean(draft)} style={{ minWidth: 190 }} options={[
              { value: 'ALL', label: 'All Imported' }, ...Object.entries(importCategories).map(([value, label]) => ({ value, label })),
            ]} />
            <Select aria-label="Division" allowClear placeholder="All Accessible Divisions" value={division} disabled={Boolean(draft)}
              onChange={setDivision} options={divisions} style={{ minWidth: 210 }} />
          </Space>
          <Space wrap>
            <Button icon={<ReloadOutlined />} loading={loading} disabled={saving || Boolean(draft)} onClick={() => void reload()}>Refresh</Button>
            <Button icon={<FileExcelOutlined />} disabled={loading || Boolean(loadError) || !visible.length}
              onClick={() => downloadImportDemandExcel(visible, scope)}>Excel</Button>
            <Button icon={<WhatsAppOutlined />} disabled={loading || Boolean(loadError) || !visible.length}
              onClick={() => setPreview(buildImportDemandWhatsApp(visible, scope))}>WhatsApp</Button>
          </Space>
        </div>
      </Card>
      {loadError && <Alert showIcon type="error" message={loadError} />}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))', gap: token.marginSM }}>
        <Card size="small"><Statistic title="Imported Items" value={visible.length} /></Card>
        <Card size="small"><Statistic title="Order Today" value={visible.filter((row) => row.alert === 'Order Today').length}
          valueStyle={{ color: token.colorWarningText }} /></Card>
        <Card size="small"><Statistic title="Healthy" value={visible.filter((row) => row.alert === 'Healthy').length}
          valueStyle={{ color: token.colorSuccessText }} /></Card>
        <Card size="small"><Statistic title="Forecast or UOM Review" value={visible.filter((row) => row.alert === 'Forecast Required' || row.alert === 'Review UOM').length} /></Card>
      </div>
      <Text type="secondary">
        Stock cover uses available stock. The lead-time balance uses committed receipts with a current ETA and demand through {rows[0]?.leadDate ?? 'the lead date'}.
        Posted consumption in the last 90 days takes precedence over the manual forecast.
      </Text>
      <Table
        size="small" bordered rowKey="itemId" columns={columns} dataSource={visible} loading={loading}
        scroll={{ x: 1870 }} pagination={{ defaultPageSize: 20, showSizeChanger: true }}
        locale={{ emptyText: 'No imported items match these filters' }}
        expandable={{ rowExpandable: (row) => row.incoming.length > 0, expandedRowRender: (row) => (
          <Table size="small" pagination={false} rowKey={(po) => `${po.poCode}:${po.eta}:${po.orderedUnit}`} dataSource={row.incoming} columns={[
            { title: 'Purchase Order', dataIndex: 'poCode', key: 'poCode' },
            { title: 'ETA', key: 'eta', render: (_, po) => !po.eta ? 'ETA Required' : po.eta < row.asOf ? `${po.eta} (Overdue)` : po.eta },
            { title: 'Pending Ordered Quantity', key: 'ordered', render: (_, po) => `${formatDemandNumber(po.pendingOrdered)} ${po.orderedUnit}` },
            { title: 'Pending in Stock Units', key: 'pending', render: (_, po) => quantity(po.quantity, po.meters, row.baseUom) },
          ]} />
        ) }}
      />
      <Modal title="WhatsApp Preview" open={preview !== undefined} onCancel={() => setPreview(undefined)}
        onOk={() => { if (preview) window.open(buildWhatsAppShareUrl(preview), '_blank', 'noopener,noreferrer'); }}
        okText="Open WhatsApp" cancelText="Close">
        <div style={{ background: token.colorFillAlter, border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadiusLG, padding: token.paddingMD, maxHeight: '55vh', overflow: 'auto', whiteSpace: 'pre-wrap' }}>
          {preview}
        </div>
      </Modal>
    </Space>
  );
};

export default ImportDemandBalancePage;
