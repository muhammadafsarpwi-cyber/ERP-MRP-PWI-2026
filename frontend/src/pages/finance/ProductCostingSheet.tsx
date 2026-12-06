import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  App,
  Badge,
  Button,
  Card,
  Col,
  DatePicker,
  Divider,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Row,
  Segmented,
  Select,
  Space,
  Spin,
  Statistic,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType, TableRef } from 'antd/es/table';
import {
  CalculatorOutlined,
  ExperimentOutlined,
  FileExcelOutlined,
  FundOutlined,
  PrinterOutlined,
  ReloadOutlined,
  SaveOutlined,
  ThunderboltOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import dayjs, { Dayjs } from 'dayjs';
import apiService, { describeRequestError } from '../../services/api';
import { PageHeader } from '../../components/shared';
import { usePermission } from '../../hooks/usePermission';
import {
  CostingDivision,
  CostingRates,
  CostingRecipe,
  CostingRow,
  CostingSheetData,
  DIVISION_UNITS,
  OVERHEAD_FIELDS,
  OverheadValues,
  computeRow,
  fmtMoney,
  fmtPct,
  fmtQty,
  summarize,
  totalOverheads,
} from './costing/productCostingCalc';
import { downloadCostingSheetXlsx, printCostingSheet } from './costing/productCostingExport';

const { Text } = Typography;
const { RangePicker } = DatePicker;

type PeriodKey = 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_QUARTER' | 'CUSTOM';

const PERIOD_OPTIONS: Array<{ value: PeriodKey; label: string }> = [
  { value: 'THIS_MONTH', label: 'This Month' },
  { value: 'LAST_MONTH', label: 'Last Month' },
  { value: 'THIS_QUARTER', label: 'This Quarter' },
  { value: 'CUSTOM', label: 'Custom Date Range' },
];

const DIVISION_OPTIONS: Array<{ value: CostingDivision; label: string }> = [
  { value: 'CCD', label: 'Control Cable Division' },
  { value: 'SPOKE', label: 'Spoke Division' },
];

const RATE_SOURCE_LABEL: Record<string, string> = {
  STOCK_LEDGER: 'Latest stock rate',
  PURCHASE_ORDER: 'Latest purchase rate',
  ITEM_MASTER: 'Item master cost',
  SAVED: 'Saved override',
  NONE: 'No rate found',
};

const EMPTY_OVERHEADS: OverheadValues = {
  electricity: 0,
  generator_fuel: 0,
  salaries: 0,
  overtime: 0,
  allowances_benefits: 0,
  water_gas: 0,
  maintenance_tooling: 0,
  rent_admin_other: 0,
};

function resolvePeriod(key: PeriodKey, custom: [Dayjs, Dayjs] | null): [Dayjs, Dayjs] {
  const today = dayjs();
  switch (key) {
    case 'LAST_MONTH': {
      const m = today.subtract(1, 'month');
      return [m.startOf('month'), m.endOf('month')];
    }
    case 'THIS_QUARTER': {
      const qStartMonth = Math.floor(today.month() / 3) * 3;
      const start = today.month(qStartMonth).startOf('month');
      return [start, start.add(2, 'month').endOf('month')];
    }
    case 'CUSTOM':
      return custom ?? [today.startOf('month'), today.endOf('month')];
    case 'THIS_MONTH':
    default:
      return [today.startOf('month'), today.endOf('month')];
  }
}

interface OverheadPreset {
  id: string;
  periodStart: string;
  periodEnd: string;
  total: number;
}

const ProductCostingSheet: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const { can } = usePermission();
  const canSave = can('finance.journal.create');

  const [division, setDivision] = useState<CostingDivision>('CCD');
  const [periodKey, setPeriodKey] = useState<PeriodKey>('THIS_MONTH');
  const [customRange, setCustomRange] = useState<[Dayjs, Dayjs] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<CostingSheetData | null>(null);

  const [rates, setRates] = useState<CostingRates>({ steelWire: 0, pvcCompound: 0, peLiner: 0 });
  const [recipes, setRecipes] = useState<Record<string, CostingRecipe>>({});
  const [sellingPrices, setSellingPrices] = useState<Record<string, number>>({});
  const [overheads, setOverheads] = useState<OverheadValues>(EMPTY_OVERHEADS);
  const [overheadNotes, setOverheadNotes] = useState('');
  const [presets, setPresets] = useState<OverheadPreset[]>([]);
  const [recipeDrawerOpen, setRecipeDrawerOpen] = useState(false);
  const [focusItemId, setFocusItemId] = useState<string | null>(null);
  const recipeTable = useRef<TableRef>(null);
  const [savingOverheads, setSavingOverheads] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileDirty, setProfileDirty] = useState(false);
  const [overheadsDirty, setOverheadsDirty] = useState(false);

  const units = DIVISION_UNITS[division];
  const [from, to] = useMemo(() => {
    const [a, b] = resolvePeriod(periodKey, customRange);
    return [a.format('YYYY-MM-DD'), b.format('YYYY-MM-DD')];
  }, [periodKey, customRange]);
  const periodLabel = PERIOD_OPTIONS.find((p) => p.value === periodKey)?.label ?? '';

  const applySheet = useCallback((sheet: CostingSheetData) => {
    setData(sheet);
    setRates({
      steelWire: Number(sheet.rates.steelWire?.rate) || 0,
      pvcCompound: Number(sheet.rates.pvcCompound?.rate) || 0,
      peLiner: Number(sheet.rates.peLiner?.rate) || 0,
    });
    setRecipes(Object.fromEntries(sheet.products.map((p) => [p.itemId, { ...p.recipe }])));
    setSellingPrices(Object.fromEntries(sheet.products.map((p) => [p.itemId, Number(p.sellingPrice) || 0])));
    setOverheads({ ...EMPTY_OVERHEADS, ...sheet.overheads });
    setOverheadNotes(sheet.overheadNotes || '');
    setProfileDirty(false);
    setOverheadsDirty(false);
  }, []);

  const fetchPresets = useCallback(async () => {
    try {
      const res = await apiService.get<{ data: OverheadPreset[] }>('/finance/costing-sheet/overheads', { division });
      setPresets(res?.data || []);
    } catch {
      setPresets([]);
    }
  }, [division]);

  const fetchSheet = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiService.get<{ data: CostingSheetData }>('/finance/costing-sheet', { division, from, to });
      if (res?.data) applySheet(res.data);
    } catch (err) {
      setError(describeRequestError(err));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [division, from, to, applySheet]);

  useEffect(() => {
    fetchSheet();
  }, [fetchSheet]);

  useEffect(() => {
    fetchPresets();
  }, [fetchPresets]);

  const totalProducedBase = data?.totalProducedQty ?? 0;
  const ohTotal = totalOverheads(overheads);
  const overheadPerBase = totalProducedBase > 0 ? ohTotal / totalProducedBase : 0;

  const rows: CostingRow[] = useMemo(() => {
    if (!data) return [];
    return data.products.map((p) =>
      computeRow(division, p, recipes[p.itemId] ?? p.recipe, rates, overheadPerBase, sellingPrices[p.itemId] ?? p.sellingPrice),
    );
  }, [data, division, recipes, rates, overheadPerBase, sellingPrices]);

  const summary = useMemo(() => summarize(rows, overheads, totalProducedBase, division), [rows, overheads, totalProducedBase, division]);

  const updateRecipe = (itemId: string, key: keyof CostingRecipe, value: number | null) => {
    setRecipes((prev) => ({ ...prev, [itemId]: { ...prev[itemId], [key]: Number(value) || 0 } }));
    setProfileDirty(true);
  };
  const updateRate = (key: keyof CostingRates, value: number | null) => {
    setRates((prev) => ({ ...prev, [key]: Number(value) || 0 }));
    setProfileDirty(true);
  };
  const updateSellingPrice = (itemId: string, value: number | null) => {
    setSellingPrices((prev) => ({ ...prev, [itemId]: Number(value) || 0 }));
    setProfileDirty(true);
  };
  const updateOverhead = (key: keyof OverheadValues, value: number | null) => {
    setOverheads((prev) => ({ ...prev, [key]: Math.max(0, Number(value) || 0) }));
    setOverheadsDirty(true);
  };

  const resetRecipe = (itemId: string) => {
    const p = data?.products.find((x) => x.itemId === itemId);
    if (!p) return;
    setRecipes((prev) => ({ ...prev, [itemId]: { ...p.recipeDefaults } }));
    setProfileDirty(true);
  };

  const saveOverheads = async () => {
    setSavingOverheads(true);
    try {
      await apiService.put('/finance/costing-sheet/overheads', { division, from, to, notes: overheadNotes || undefined, ...overheads });
      message.success('Factory overheads saved for this period');
      setOverheadsDirty(false);
      fetchPresets();
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setSavingOverheads(false);
    }
  };

  const saveProfile = async () => {
    if (!data) return;
    setSavingProfile(true);
    try {
      const recipeOverrides: Record<string, Partial<CostingRecipe>> = {};
      for (const p of data.products) {
        const current = recipes[p.itemId];
        if (!current) continue;
        const diff: Partial<CostingRecipe> = {};
        (Object.keys(current) as Array<keyof CostingRecipe>).forEach((k) => {
          if (Number(current[k]) !== Number(p.recipeDefaults[k])) diff[k] = Number(current[k]) || 0;
        });
        if (Object.keys(diff).length) recipeOverrides[p.itemId] = diff;
      }
      const priceOverrides: Record<string, number> = {};
      for (const p of data.products) {
        const v = Number(sellingPrices[p.itemId]) || 0;
        if (v > 0 && (p.sellingPriceSource === 'Saved Simulation' || v !== Number(p.sellingPrice))) priceOverrides[p.itemId] = v;
      }
      const rateOverrides: Record<string, number> = {};
      (['steelWire', 'pvcCompound', 'peLiner'] as const).forEach((k) => {
        const live = data.rates[k];
        if (!live) return;
        if (live.source === 'SAVED' || Number(rates[k]) !== Number(live.rate)) rateOverrides[k] = Number(rates[k]) || 0;
      });
      await apiService.put('/finance/costing-sheet/profile', {
        division,
        rates: rateOverrides,
        recipes: recipeOverrides,
        sellingPrices: priceOverrides,
      });
      message.success('Material recipe, rates and selling prices saved');
      setProfileDirty(false);
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setSavingProfile(false);
    }
  };

  const exportOpts = () => ({
    division,
    divisionLabel: data?.divisionLabel || '',
    periodLabel,
    from,
    to,
    rows,
    summary,
    overheads,
    rates,
  });

  const p = units.primaryFactor;
  const showPackingCost = rows.some((row) => row.packingCost !== 0);

  const recipeCost = (costPerBase: number) => (
    <Text
      title={`Cost per ${units.primaryLabel}`}
      style={{ color: token.colorWarning, fontWeight: 600, whiteSpace: 'nowrap' }}
    >
      {fmtMoney(costPerBase * p)}
    </Text>
  );

  const recipeBreakdown = (row: CostingRow, field: keyof CostingRecipe, costPerBase: number) => {
    const recipe = recipes[row.product.itemId] ?? row.product.recipe;
    return (
      <Space direction="vertical" align="end" size={0}>
        <Text>{fmtQty(recipe[field], 2)}</Text>
        {recipeCost(costPerBase)}
      </Space>
    );
  };

  const marginTag = (r: CostingRow) => {
    if (r.marginPct == null) return <Tag>No Price</Tag>;
    if (r.profit < 0) return <Tag color="error">{fmtPct(r.marginPct)} Below Cost</Tag>;
    if (r.marginPct < 5) return <Tag color="warning">{fmtPct(r.marginPct)}</Tag>;
    return <Tag color="success">{fmtPct(r.marginPct)}</Tag>;
  };

  const columns: ColumnsType<CostingRow> = [
    {
      title: 'Product',
      key: 'product',
      fixed: 'left',
      width: 240,
      render: (_, r) => (
        <Space direction="vertical" size={0}>
          <Text strong>{r.product.itemName}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {r.product.itemCode}
          </Text>
        </Space>
      ),
    },
    {
      title: `Output (${units.outputLabel})`,
      key: 'output',
      align: 'right',
      width: 120,
      render: (_, r) => (
        <Tooltip title={`${r.product.entryCount} production entries`}>
          <Text>{fmtQty(r.outputDisplay)}</Text>
        </Tooltip>
      ),
    },
    {
      title: `Direct Material / ${units.primaryLabel}`,
      key: 'material',
      align: 'right',
      width: 160,
      render: (_, r) => (
        <Tooltip
          title={
            <div>
              <div>Steel Wire: {fmtMoney(r.steelCost * p)}</div>
              {division === 'CCD' && <div>PE Liner: {fmtMoney(r.linerCost * p)}</div>}
              {division === 'CCD' && <div>PVC Compound: {fmtMoney(r.compoundCost * p)}</div>}
              {division === 'SPOKE' && <div>Nipple: {fmtMoney(r.nippleCost * p)}</div>}
              <div>Packing: {fmtMoney(r.packingCost * p)}</div>
              <div>Wastage: {fmtMoney(r.wastageCost * p)}</div>
            </div>
          }
        >
          <Button
            type="link"
            size="small"
            icon={<ExperimentOutlined />}
            onClick={() => {
              setFocusItemId(r.product.itemId);
              setRecipeDrawerOpen(true);
            }}
          >
            {fmtMoney(r.materialCost * p)}
          </Button>
        </Tooltip>
      ),
    },
    {
      title: `Factory Overheads / ${units.primaryLabel}`,
      key: 'overhead',
      align: 'right',
      width: 150,
      render: (_, r) => <Text>{fmtMoney(r.overheadCost * p)}</Text>,
    },
    {
      title: `Total Actual Cost / ${units.primaryLabel}`,
      key: 'total',
      align: 'right',
      width: 160,
      render: (_, r) => <Text strong>{fmtMoney(r.totalCost * p)}</Text>,
    },
    {
      title: `Cost / ${units.secondaryLabel}`,
      key: 'secondary',
      align: 'right',
      width: 140,
      render: (_, r) => <Text type="secondary">{fmtMoney(r.totalCost * units.secondaryFactor)}</Text>,
    },
    {
      title: `Selling Price / ${units.primaryLabel}`,
      key: 'selling',
      align: 'right',
      width: 170,
      render: (_, r) => (
        <Tooltip title={`Source: ${r.product.sellingPriceSource}`}>
          <InputNumber
            size="small"
            min={0}
            step={division === 'CCD' ? 0.5 : 10}
            precision={2}
            prefix="Rs."
            value={sellingPrices[r.product.itemId] ?? 0}
            onChange={(v) => updateSellingPrice(r.product.itemId, v)}
            style={{ width: 140 }}
            aria-label={`Selling price for ${r.product.itemCode}`}
          />
        </Tooltip>
      ),
    },
    {
      title: `Net Profit / ${units.primaryLabel}`,
      key: 'profit',
      align: 'right',
      width: 140,
      render: (_, r) =>
        r.sellingPrice > 0 ? (
          <Text strong style={{ color: r.profit >= 0 ? token.colorSuccess : token.colorError }}>
            {fmtMoney(r.profit * p)}
          </Text>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: 'Margin %',
      key: 'margin',
      align: 'center',
      width: 150,
      render: (_, r) => marginTag(r),
    },
  ];

  const kpiCardStyle: React.CSSProperties = {
    border: `1px solid ${token.colorBorderSecondary}`,
    height: '100%',
  };

  const rateField = (key: keyof CostingRates, label: string) => {
    const info = data?.rates[key];
    if (!info) return null;
    return (
      <Col xs={24} md={8} key={key}>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {label}
        </Text>
        <InputNumber
          min={0}
          precision={2}
          prefix="Rs."
          addonAfter="/ KG"
          value={rates[key]}
          onChange={(v) => updateRate(key, v)}
          style={{ width: '100%' }}
          aria-label={label}
        />
        <Text type="secondary" style={{ fontSize: 11 }}>
          {RATE_SOURCE_LABEL[info.source] || info.source}
          {info.itemCodes?.length ? ` · ${info.itemCodes.slice(0, 3).join(', ')}${info.itemCodes.length > 3 ? '…' : ''}` : ''}
        </Text>
      </Col>
    );
  };

  const recipeColumns: ColumnsType<CostingRow> = [
    {
      title: 'Product',
      key: 'p',
      width: 200,
      render: (_, r) => (
        <Space direction="vertical" size={0}>
          <Text strong>{r.product.itemName}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {r.product.itemCode}
          </Text>
        </Space>
      ),
    },
    {
      title: `Steel Wire (${units.gramsLabel})`,
      key: 'steel',
      width: 130,
      render: (_, r) => (
        <InputNumber
          size="small"
          min={0}
          precision={2}
          value={recipes[r.product.itemId]?.steelGrams}
          onChange={(v) => updateRecipe(r.product.itemId, 'steelGrams', v)}
          style={{ width: '100%' }}
          aria-label="Steel wire grams"
        />
      ),
    },
    ...(division === 'CCD'
      ? ([
          {
            title: `PE Liner (${units.gramsLabel})`,
            key: 'liner',
            width: 130,
            render: (_: unknown, r: CostingRow) => (
              <InputNumber
                size="small"
                min={0}
                precision={2}
                value={recipes[r.product.itemId]?.linerGrams}
                disabled={r.product.linerApplicable === false}
                onChange={(v) => updateRecipe(r.product.itemId, 'linerGrams', v)}
                style={{ width: '100%' }}
                aria-label="PE liner grams"
              />
            ),
          },
          {
            title: `PVC Compound (${units.gramsLabel})`,
            key: 'pvc',
            width: 140,
            render: (_: unknown, r: CostingRow) => (
              <InputNumber
                size="small"
                min={0}
                precision={2}
                value={recipes[r.product.itemId]?.compoundGrams}
                onChange={(v) => updateRecipe(r.product.itemId, 'compoundGrams', v)}
                style={{ width: '100%' }}
                aria-label="PVC compound grams"
              />
            ),
          },
        ] as ColumnsType<CostingRow>)
      : ([
          {
            title: 'Nipple Cost (Rs. / Gross)',
            key: 'nipple',
            width: 150,
            render: (_: unknown, r: CostingRow) => (
              <InputNumber
                size="small"
                min={0}
                precision={2}
                value={recipes[r.product.itemId]?.nippleCostPerPack}
                onChange={(v) => updateRecipe(r.product.itemId, 'nippleCostPerPack', v)}
                style={{ width: '100%' }}
                aria-label="Nipple cost per gross"
              />
            ),
          },
        ] as ColumnsType<CostingRow>)),
    {
      title: `Packing (Rs. / ${units.packLabel})`,
      key: 'packing',
      width: 140,
      render: (_, r) => (
        <InputNumber
          size="small"
          min={0}
          precision={2}
          value={recipes[r.product.itemId]?.packingPerPack}
          onChange={(v) => updateRecipe(r.product.itemId, 'packingPerPack', v)}
          style={{ width: '100%' }}
          aria-label="Packing cost"
        />
      ),
    },
    {
      title: 'Wastage %',
      key: 'wastage',
      width: 100,
      render: (_, r) => (
        <InputNumber
          size="small"
          min={0}
          max={100}
          precision={2}
          value={recipes[r.product.itemId]?.wastagePct}
          onChange={(v) => updateRecipe(r.product.itemId, 'wastagePct', v)}
          style={{ width: '100%' }}
          aria-label="Wastage percent"
        />
      ),
    },
    {
      title: `Material / ${units.primaryLabel}`,
      key: 'mat',
      align: 'right',
      width: 130,
      render: (_, r) => <Text strong>{fmtMoney(r.materialCost * p)}</Text>,
    },
    {
      title: '',
      key: 'reset',
      width: 50,
      render: (_, r) => (
        <Tooltip title="Reset to live BOM / item master values">
          <Button size="small" type="text" icon={<UndoOutlined />} onClick={() => resetRecipe(r.product.itemId)} aria-label="Reset recipe" />
        </Tooltip>
      ),
    },
  ];

  const drawerRows = division === 'SPOKE' && focusItemId
    ? [...rows].sort((a, b) => (a.product.itemId === focusItemId ? -1 : b.product.itemId === focusItemId ? 1 : 0))
    : rows;

  return (
    <div>
      <PageHeader
        title="Product Costing Sheet"
        subtitle="Live production output, direct material recipe, factory overhead absorption and selling price margins"
        icon={<CalculatorOutlined />}
        extra={
          <Space wrap>
            <Button icon={<ReloadOutlined />} onClick={fetchSheet} loading={loading}>
              Refresh
            </Button>
            <Button icon={<FileExcelOutlined />} disabled={!data || !rows.length} onClick={() => downloadCostingSheetXlsx(exportOpts())}>
              Export Excel
            </Button>
            <Button icon={<PrinterOutlined />} disabled={!data || !rows.length} onClick={() => printCostingSheet(exportOpts())}>
              Print / PDF
            </Button>
          </Space>
        }
      />

      <Card size="small" style={{ marginBottom: 16, border: `1px solid ${token.colorBorderSecondary}` }}>
        <Space wrap size="middle">
          <Segmented
            value={division}
            onChange={(v) => setDivision(v as CostingDivision)}
            options={DIVISION_OPTIONS}
          />
          <Select<PeriodKey> value={periodKey} onChange={setPeriodKey} options={PERIOD_OPTIONS} style={{ width: 190 }} aria-label="Period" />
          {periodKey === 'CUSTOM' && (
            <RangePicker
              value={customRange}
              onChange={(v) => setCustomRange(v && v[0] && v[1] ? [v[0], v[1]] : null)}
              allowClear={false}
            />
          )}
          {presets.length > 0 && (
            <Select
              placeholder="Saved overhead periods"
              style={{ width: 260 }}
              value={null}
              onChange={(id: string) => {
                const preset = presets.find((x) => x.id === id);
                if (!preset) return;
                setCustomRange([dayjs(preset.periodStart), dayjs(preset.periodEnd)]);
                setPeriodKey('CUSTOM');
              }}
              options={presets.map((x) => ({
                value: x.id,
                label: `${dayjs(x.periodStart).format('DD MMM YYYY')} – ${dayjs(x.periodEnd).format('DD MMM YYYY')} · ${fmtMoney(x.total)}`,
              }))}
              aria-label="Saved overhead periods"
            />
          )}
          <Text type="secondary">
            {dayjs(from).format('DD MMM YYYY')} – {dayjs(to).format('DD MMM YYYY')}
          </Text>
        </Space>
      </Card>

      {error && <Alert type="error" showIcon message="Could not load the costing sheet" description={error} style={{ marginBottom: 16 }} />}

      <Spin spinning={loading}>
        <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
          <Col xs={24} sm={12} xl={6}>
            <Card size="small" style={{ ...kpiCardStyle, borderTop: `3px solid ${token.colorPrimary}` }}>
              <Statistic
                title={`Total Production Output (${units.outputLabel})`}
                value={summary.totalOutputDisplay}
                formatter={(value) => fmtQty(Number(value))}
                prefix={<FundOutlined style={{ color: token.colorPrimary }} />}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {rows.filter((r) => r.product.producedQty > 0).length} products produced in period
              </Text>
            </Card>
          </Col>
          <Col xs={24} sm={12} xl={6}>
            <Card size="small" style={{ ...kpiCardStyle, borderTop: `3px solid ${token.colorWarning}` }}>
              <Statistic
                title={`Avg Direct Material Cost / ${units.primaryLabel}`}
                value={summary.avgMaterialPerBase * p}
                precision={2}
                prefix="Rs."
                valueStyle={{ color: token.colorWarning }}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                Output-weighted across products
              </Text>
            </Card>
          </Col>
          <Col xs={24} sm={12} xl={6}>
            <Card size="small" style={{ ...kpiCardStyle, borderTop: `3px solid ${token.colorWarning}` }}>
              <Statistic
                title={`Overhead Absorption / ${units.primaryLabel}`}
                value={overheadPerBase * p}
                precision={2}
                prefix="Rs."
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {fmtMoney(ohTotal)} ÷ {fmtQty(totalProducedBase)} {data?.baseUnit === 'PCS' ? 'pieces' : 'meters'}
              </Text>
            </Card>
          </Col>
          <Col xs={24} sm={12} xl={6}>
            <Card
              size="small"
              style={{
                ...kpiCardStyle,
                borderTop: `3px solid ${summary.avgMarginPct == null ? token.colorBorder : summary.avgMarginPct >= 0 ? token.colorSuccess : token.colorError}`,
              }}
            >
              <Statistic
                title="Avg Net Margin %"
                value={summary.avgMarginPct ?? 0}
                precision={2}
                suffix="%"
                valueStyle={{
                  color: summary.avgMarginPct == null ? token.colorTextSecondary : summary.avgMarginPct >= 0 ? token.colorSuccess : token.colorError,
                }}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                Est. period profit {fmtMoney(summary.totalProfit)}
              </Text>
            </Card>
          </Col>
        </Row>

        <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
          <Col xs={24} xl={10}>
            <Card
              size="small"
              title={
                <Space>
                  <ThunderboltOutlined style={{ color: token.colorWarning }} />
                  <span>Factory Overheads</span>
                  {data?.overheadsSaved ? <Badge status="success" text="Saved" /> : <Badge status="default" text="Not saved" />}
                </Space>
              }
              extra={
                canSave && (
                  <Button type="primary" size="small" icon={<SaveOutlined />} onClick={saveOverheads} loading={savingOverheads} disabled={!data}>
                    {overheadsDirty ? 'Save Overheads *' : 'Save Overheads'}
                  </Button>
                )
              }
              style={{ border: `1px solid ${token.colorBorderSecondary}`, height: '100%' }}
            >
              <Text type="secondary" style={{ fontSize: 12 }}>
                Enter total period amounts (PKR). Each bill is divided by total produced {data?.baseUnit === 'PCS' ? 'pieces' : 'meters'}.
              </Text>
              <div style={{ marginTop: token.marginXS }}>
                <div style={{ overflowX: 'auto' }}>
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr) max-content',
                    alignItems: 'center',
                    gap: token.marginXS,
                    minWidth: 300,
                  }}>
                    {OVERHEAD_FIELDS.map((field) => (
                      <React.Fragment key={field.key}>
                        <Text>{field.label}</Text>
                        <InputNumber
                          min={0}
                          precision={2}
                          step={0.01}
                          prefix="Rs."
                          value={overheads[field.key]}
                          onChange={(value) => updateOverhead(field.key, value)}
                          style={{ width: '100%' }}
                          formatter={(value, info) => info.userTyping ? info.input : fmtQty(Number(value), 2)}
                          parser={(value) => Number(String(value || '').replace(/,/g, ''))}
                          aria-label={field.label}
                        />
                        <Text type="secondary" style={{ fontSize: token.fontSizeSM, textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {fmtMoney(totalProducedBase > 0 ? (overheads[field.key] / totalProducedBase) * p : 0)} / {units.primaryLabel}
                        </Text>
                      </React.Fragment>
                    ))}
                    <div style={{ gridColumn: '1 / -1', borderTop: `1px solid ${token.colorBorderSecondary}` }} />
                    <Text strong>Total Factory Overheads</Text>
                    <Text strong style={{ textAlign: 'right' }}>{fmtMoney(ohTotal)}</Text>
                    <Text strong style={{ color: token.colorWarningText, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {fmtMoney(overheadPerBase * p)} / {units.primaryLabel}
                    </Text>
                  </div>
                </div>
                <Input.TextArea
                  value={overheadNotes}
                  onChange={(e) => {
                    setOverheadNotes(e.target.value);
                    setOverheadsDirty(true);
                  }}
                  placeholder="Notes (bill references, remarks)"
                  autoSize={{ minRows: 1, maxRows: 3 }}
                  style={{ marginTop: 10 }}
                  maxLength={2000}
                />
              </div>
            </Card>
          </Col>
          <Col xs={24} xl={14}>
            <Card
              size="small"
              title={
                <Space>
                  <ExperimentOutlined style={{ color: token.colorPrimary }} />
                  <span>Material Recipe & Rates</span>
                </Space>
              }
              extra={
                <Space>
                  <Button size="small" icon={<ExperimentOutlined />} onClick={() => { setFocusItemId(null); setRecipeDrawerOpen(true); }} disabled={!data}>
                    Edit Recipe
                  </Button>
                  {canSave && (
                    <Button type="primary" size="small" icon={<SaveOutlined />} onClick={saveProfile} loading={savingProfile} disabled={!data}>
                      {profileDirty ? 'Save Recipe & Prices *' : 'Save Recipe & Prices'}
                    </Button>
                  )}
                </Space>
              }
              style={{ border: `1px solid ${token.colorBorderSecondary}`, height: '100%' }}
            >
              <Row gutter={[12, 12]}>
                {rateField('steelWire', 'Steel Wire Rate (PKR / KG)')}
                {division === 'CCD' && rateField('pvcCompound', 'PVC Compound Rate (PKR / KG)')}
                {division === 'CCD' && rateField('peLiner', 'PE Liner Rate (PKR / KG)')}
              </Row>
              <Divider style={{ margin: '12px 0' }} />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {division === 'CCD'
                  ? 'PVC grams per meter equal finished casing weight minus steel and the PE liner used on 2P cables.'
                  : 'Grams / Piece are pulled from the spoke set weight less the paired nipple; nipple cost per gross comes from the active BOM or the nipple item.'}
              </Text>
              <Table<CostingRow>
                size="small"
                rowKey={(r) => r.product.itemId}
                dataSource={rows}
                pagination={false}
                style={{ marginTop: 8 }}
                scroll={{ x: showPackingCost ? 700 : 600 }}
                columns={[
                  { title: 'Product', key: 'p', render: (_, r) => <Text>{r.product.itemCode}</Text> },
                  {
                    title: `Steel (${division === 'CCD' ? 'g/M' : 'g/Pc'})`,
                    key: 's',
                    align: 'right',
                    render: (_, r) => recipeBreakdown(r, 'steelGrams', r.steelCost),
                  },
                  ...(division === 'CCD'
                    ? ([
                        {
                          title: 'PE Liner (g/M)', key: 'l', align: 'right',
                          render: (_, r) => recipeBreakdown(r, 'linerGrams', r.linerCost),
                        },
                        {
                          title: 'PVC (g/M)', key: 'c', align: 'right',
                          render: (_, r) => recipeBreakdown(r, 'compoundGrams', r.compoundCost),
                        },
                      ] as ColumnsType<CostingRow>)
                    : ([
                        {
                          title: 'Nipple (Rs./Gross)', key: 'n', align: 'right',
                          render: (_, r) => recipeBreakdown(r, 'nippleCostPerPack', r.nippleCost),
                        },
                      ] as ColumnsType<CostingRow>)),
                  ...(showPackingCost ? ([
                    {
                      title: `Packing / ${units.primaryLabel}`, key: 'packing', align: 'right',
                      render: (_, r) => recipeCost(r.packingCost),
                    },
                  ] as ColumnsType<CostingRow>) : []),
                  {
                    title: 'Wastage %', key: 'w', align: 'right',
                    render: (_, r) => recipeBreakdown(r, 'wastagePct', r.wastageCost),
                  },
                  { title: `Material / ${units.primaryLabel}`, key: 'm', align: 'right', render: (_, r) => <Text strong>{fmtMoney(r.materialCost * p)}</Text> },
                ]}
              />
            </Card>
          </Col>
        </Row>

        <Card
          size="small"
          title={
            <Space>
              <CalculatorOutlined style={{ color: token.colorPrimary }} />
              <span>Product Costing & Profit Table</span>
              <Tag>{data?.divisionLabel || ''}</Tag>
            </Space>
          }
          extra={
            <Text type="secondary" style={{ fontSize: 12 }}>
              Edit selling prices inline to simulate margins
            </Text>
          }
          style={{ border: `1px solid ${token.colorBorderSecondary}` }}
        >
          {rows.length === 0 && !loading ? (
            <Empty description="No finished goods found for this division and period" />
          ) : (
            <Table<CostingRow>
              size="middle"
              bordered
              rowKey={(r) => r.product.itemId}
              dataSource={rows}
              columns={columns}
              pagination={false}
              scroll={{ x: 1450 }}
              summary={() =>
                rows.length ? (
                  <Table.Summary fixed>
                    <Table.Summary.Row style={{ background: token.colorFillAlter }}>
                      <Table.Summary.Cell index={0}>
                        <Text strong>Weighted Average</Text>
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={1} align="right">
                        <Text strong>{fmtQty(summary.totalOutputDisplay)}</Text>
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={2} align="right">
                        <Text strong>{fmtMoney(summary.avgMaterialPerBase * p)}</Text>
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={3} align="right">
                        <Text strong>{fmtMoney(overheadPerBase * p)}</Text>
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={4} align="right">
                        <Text strong>{fmtMoney((summary.avgMaterialPerBase + overheadPerBase) * p)}</Text>
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={5} colSpan={3} align="right">
                        <Text type="secondary">Est. revenue {fmtMoney(summary.totalRevenue)} · cost {fmtMoney(summary.totalCost)}</Text>
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={8} align="center">
                        {summary.avgMarginPct == null ? (
                          <Tag>—</Tag>
                        ) : (
                          <Tag color={summary.avgMarginPct >= 0 ? 'success' : 'error'}>{fmtPct(summary.avgMarginPct)}</Tag>
                        )}
                      </Table.Summary.Cell>
                    </Table.Summary.Row>
                  </Table.Summary>
                ) : null
              }
            />
          )}
        </Card>
      </Spin>

      <Drawer
        title={
          <Space>
            <ExperimentOutlined style={{ color: token.colorPrimary }} />
            <span>Material Recipe & Rates — {data?.divisionLabel}</span>
          </Space>
        }
        width={Math.min(1100, typeof window !== 'undefined' ? window.innerWidth - 40 : 1100)}
        open={recipeDrawerOpen}
        onClose={() => setRecipeDrawerOpen(false)}
        afterOpenChange={(open) => {
          if (open && division === 'CCD' && focusItemId) recipeTable.current?.scrollTo({ key: focusItemId });
        }}
        extra={
          canSave && (
            <Button type="primary" icon={<SaveOutlined />} onClick={saveProfile} loading={savingProfile}>
              Save Recipe & Prices
            </Button>
          )
        }
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="Changes recalculate the costing sheet instantly."
          description="Values are pulled live from BOMs, item weights, stock and purchase rates. Edits here are simulations until you save them; saved values become this division's costing profile without changing the BOM."
        />
        <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
          {rateField('steelWire', 'Steel Wire Rate (PKR / KG)')}
          {division === 'CCD' && rateField('pvcCompound', 'PVC Compound Rate (PKR / KG)')}
          {division === 'CCD' && rateField('peLiner', 'PE Liner Rate (PKR / KG)')}
        </Row>
        <Table<CostingRow>
          ref={recipeTable}
          size="small"
          bordered
          rowKey={(r) => r.product.itemId}
          dataSource={drawerRows}
          columns={recipeColumns}
          pagination={false}
          scroll={{ x: 1000 }}
          rowClassName={() => ''}
          onRow={(r) => ({
            style: r.product.itemId === focusItemId ? { background: token.colorPrimaryBg } : undefined,
          })}
        />
      </Drawer>
    </div>
  );
};

export default ProductCostingSheet;
