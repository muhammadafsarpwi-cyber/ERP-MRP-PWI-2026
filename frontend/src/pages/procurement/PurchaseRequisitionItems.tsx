import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { BarcodeOutlined, CameraOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, App, Button, Input, InputNumber, Select, Space, Table, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { BarcodeScanner } from '../../components/shared';
import type { ERPLine } from '../../components/shared';
import apiService from '../../services/api';
import {
  formatDecimal, formatNumberInputWithCommas, formatSmartCurrency, parseNumberInputWithCommas,
} from '../../utils/numberFormat';

interface RequisitionItem {
  id: string;
  itemCode: string;
  name: string;
  itemType: string;
  sku?: string;
  barcode?: string;
  isActive?: boolean;
  baseUom?: { id: string; code: string };
  purchaseUom?: { id: string; code: string };
  packagingType?: string;
  packagingUnit?: string;
  packagingSize?: number;
  sellingPrice?: number;
  costPrice?: number;
}

/** `catalogRate` is the item master rate, which is always held in PKR. */
export type RequisitionLine = ERPLine & { catalogRate?: number };

interface Props {
  companyId: string;
  divisionId?: string;
  warehouseId?: string;
  /** Undefined until a currency is chosen for an import requisition. */
  currency?: string;
  lines: RequisitionLine[];
  setLines: Dispatch<SetStateAction<RequisitionLine[]>>;
}

interface Availability {
  physicalStock: number;
  availableStock: number;
  uomCode: string;
}

const ITEM_TYPES = [
  { value: '', label: 'All Item Types' },
  { value: 'FINISHED_GOOD', label: 'Finished Goods' },
  { value: 'SEMI_FINISHED', label: 'Semi-Finished Goods' },
  { value: 'RAW_MATERIAL', label: 'Raw Material' },
];
const PAGE_SIZE = 500;
let lineSequence = 0;

function newLine(): RequisitionLine {
  return { id: `pr-line-${++lineSequence}`, quantity: 1, rate: 0, discountPercent: 0, taxPercent: 18, lineTotal: 0 };
}

function withTotal(line: RequisitionLine): RequisitionLine {
  const subtotal = line.quantity * line.rate * (1 - (line.discountPercent ?? 0) / 100);
  return { ...line, lineTotal: Math.round(subtotal * (1 + (line.taxPercent ?? 18) / 100) * 100) / 100 };
}

/**
 * Item master rates are PKR, so they only fill a PKR requisition. Changing the
 * currency removes pre-filled PKR rates (or restores them) and keeps typed ones.
 */
export function repriceForCurrency(lines: RequisitionLine[], currency?: string): RequisitionLine[] {
  return lines.map((line) => {
    if (!line.catalogRate) return line;
    if (currency === 'PKR') return line.rate ? line : withTotal({ ...line, rate: line.catalogRate });
    return line.rate === line.catalogRate ? withTotal({ ...line, rate: 0 }) : line;
  });
}

function withItem(line: RequisitionLine, item: RequisitionItem, currency?: string): RequisitionLine {
  const catalogRate = Number(item.sellingPrice ?? item.costPrice ?? 0);
  const uom = item.purchaseUom ?? item.baseUom;
  const packagingSize = Number(item.packagingSize) || undefined;
  return withTotal({
    ...line,
    itemId: item.id,
    itemCode: item.itemCode,
    itemName: item.name,
    uomId: uom?.id,
    uomCode: uom?.code,
    packagingType: item.packagingType,
    packagingUnit: item.packagingUnit || item.packagingType?.toLowerCase(),
    packagingSize,
    packageQuantity: packagingSize ? 1 : undefined,
    quantity: packagingSize || 1,
    catalogRate,
    rate: currency === 'PKR' ? catalogRate : 0,
  });
}

export default function PurchaseRequisitionItems({
  companyId, divisionId, warehouseId, currency, lines, setLines,
}: Props) {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const [items, setItems] = useState<RequisitionItem[]>([]);
  const [catalogState, setCatalogState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [retry, setRetry] = useState(0);
  const [itemType, setItemType] = useState('');
  const [scanCode, setScanCode] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const pendingScan = useRef<AbortController | null>(null);
  const [availability, setAvailability] = useState<Record<string, Availability>>({});

  useEffect(() => {
    if (!companyId) return;
    const controller = new AbortController();
    setCatalogState('loading');
    const loadItems = async () => {
      const catalog = new Map<string, RequisitionItem>();
      for (let page = 1; !controller.signal.aborted; page++) {
        const result = await apiService.get<{ data: RequisitionItem[]; total: number }>('/master-data/items', {
          companyId, divisionId, status: 'ACTIVE', sortField: 'itemCode', sortOrder: 'ASC', page, limit: PAGE_SIZE,
        }, { signal: controller.signal, silent: true });
        for (const item of result.data) {
          if (item.isActive !== false) catalog.set(item.id, item);
        }
        if (page * PAGE_SIZE >= result.total || result.data.length < PAGE_SIZE) break;
      }
      if (controller.signal.aborted) return;
      setItems([...catalog.values()]);
      setCatalogState('ready');
    };
    void loadItems().catch(() => {
      if (!controller.signal.aborted) setCatalogState('error');
    });
    return () => {
      controller.abort();
      pendingScan.current?.abort();
    };
  }, [companyId, divisionId, retry]);

  const itemIds = [...new Set(lines.flatMap((line) => line.itemId ? [line.itemId] : []))].sort().join(',');
  useEffect(() => {
    const controller = new AbortController();
    setAvailability({});
    if (!itemIds) return;
    void Promise.all(itemIds.split(',').map(async (id) => {
      try {
        const { data } = await apiService.get<{ data: Availability }>(
          `/sales/finished-goods/item-availability/${id}`,
          { orderQuantity: 0, warehouseId },
          { signal: controller.signal, silent: true },
        );
        if (data && !controller.signal.aborted) {
          setAvailability((current) => ({ ...current, [id]: data }));
        }
      } catch {
        // Stock inspection is optional for requisition items.
      }
    }));
    return () => controller.abort();
  }, [itemIds, warehouseId]);

  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const options = useMemo(() => items
    .filter((item) => !itemType || item.itemType === itemType)
    .map((item) => ({
      value: item.id,
      label: `${item.itemCode} - ${item.name}`,
      search: [item.itemCode, item.name, item.sku, item.barcode].filter(Boolean).join(' ').toLowerCase(),
    })), [items, itemType]);

  const updateLine = (id: string, patch: Partial<RequisitionLine>) => {
    setLines((current) => current.map((line) => line.id === id ? withTotal({ ...line, ...patch }) : line));
  };

  const scanItem = async (rawCode: string) => {
    const code = rawCode.trim();
    if (!code || catalogState !== 'ready') return;
    pendingScan.current?.abort();
    const controller = new AbortController();
    pendingScan.current = controller;
    const normalizedCode = code.toLowerCase();
    let item = items.find((entry) => [entry.itemCode, entry.sku, entry.barcode, entry.id]
      .some((identifier) => identifier?.toLowerCase() === normalizedCode));
    if (!item) {
      try {
        const { data } = await apiService.get<{ data?: { id: string } }>(
          `/master-data/items/by-barcode/${companyId}/${encodeURIComponent(code)}`,
          undefined, { signal: controller.signal, silent: true },
        );
        // Alternate barcodes may resolve globally. Only accept items from the scoped catalog.
        if (data) item = byId.get(data.id);
      } catch {
        // Report unmatched codes below.
      }
    }
    if (controller.signal.aborted) return;
    pendingScan.current = null;
    if (!item) {
      message.warning(`No active item matches "${code}" in this requisition's scope.`);
      return;
    }
    const scanned = withItem(newLine(), item, currency);
    setLines((current) => {
      const existing = current.find((line) => line.itemId === scanned.itemId && line.uomId === scanned.uomId);
      if (!existing) return [...current, scanned];
      return current.map((line) => line.id === existing.id ? withTotal({
        ...line,
        quantity: line.quantity + scanned.quantity,
        packageQuantity: scanned.packageQuantity ? (line.quantity + scanned.quantity) / scanned.quantity : undefined,
      }) : line);
    });
    setScanCode('');
    message.success(`Scanned ${item.itemCode} - ${item.name}`);
  };

  const numberInput = (
    line: RequisitionLine, field: 'quantity' | 'rate' | 'discountPercent' | 'taxPercent',
    label: string, defaultValue = 0, max?: number,
  ) => (
    <InputNumber
      aria-label={label}
      min={0}
      max={max}
      value={line[field] ?? defaultValue}
      formatter={formatNumberInputWithCommas}
      parser={parseNumberInputWithCommas}
      onChange={(value) => {
        const amount = Number(value ?? 0);
        updateLine(line.id, field === 'quantity' && line.packagingSize
          ? { quantity: amount, packageQuantity: amount / line.packagingSize }
          : { [field]: amount });
      }}
      style={{ width: '100%' }}
    />
  );

  const rateHint = (line: RequisitionLine) => {
    if (!line.itemId || currency === 'PKR') return null;
    if (!currency) return <Typography.Text type="warning">Select the currency first</Typography.Text>;
    if (!line.rate) return <Typography.Text type="secondary">Enter rate in {currency}</Typography.Text>;
    const item = byId.get(line.itemId);
    const matchesPkr = [item?.costPrice, item?.sellingPrice]
      .some((price) => Number(price) > 0 && Math.abs(line.rate - Number(price)) <= Number(price) * 0.01);
    return matchesPkr
      ? <Typography.Text type="warning">Same as the PKR item rate. Check it is in {currency}.</Typography.Text>
      : null;
  };

  const columns: ColumnsType<RequisitionLine> = [
    {
      title: 'Item', key: 'item', width: 360,
      render: (_, line) => {
        const stock = line.itemId ? availability[line.itemId] : undefined;
        return (
          <Space direction="vertical" size={4} style={{ width: '100%' }}>
            <Select
              aria-label="Requisition item"
              showSearch
              placeholder="Select item..."
              value={line.itemId ? { value: line.itemId, label: [
                line.itemCode, line.itemName || byId.get(line.itemId)?.name || line.itemId,
              ].filter(Boolean).join(' - ') } : undefined}
              labelInValue
              filterOption={(input, option) => Boolean(option?.search.includes(input.trim().toLowerCase()))}
              options={options}
              onChange={({ value }) => {
                const item = byId.get(value);
                if (item) setLines((current) => current.map((row) => row.id === line.id ? withItem(row, item, currency) : row));
              }}
              style={{ width: '100%' }}
              loading={catalogState === 'loading'}
              disabled={catalogState !== 'ready'}
            />
            {stock && <Typography.Text type="secondary">
              In Stock {formatDecimal(stock.physicalStock, 2)} {stock.uomCode}
              {' · '}Available {formatDecimal(stock.availableStock, 2)} {stock.uomCode}
              {stock.uomCode === line.uomCode &&
                ` · After Receipt ${formatDecimal(Number(stock.availableStock) + line.quantity, 2)} ${stock.uomCode}`}
            </Typography.Text>}
            {line.packagingSize && <Typography.Text type="secondary">
              1 {line.packagingUnit || 'Package'} = {formatDecimal(line.packagingSize, 2)} {line.uomCode}
            </Typography.Text>}
          </Space>
        );
      },
    },
    { title: 'Quantity', key: 'quantity', width: 115, render: (_, line) => numberInput(line, 'quantity', 'Quantity') },
    { title: 'UOM', dataIndex: 'uomCode', width: 70 },
    {
      title: currency ? `Rate (${currency})` : 'Rate', key: 'rate', width: 140,
      render: (_, line) => <>{numberInput(line, 'rate', 'Rate')}{rateHint(line)}</>,
    },
    { title: 'Discount %', key: 'discount', width: 105, render: (_, line) => numberInput(line, 'discountPercent', 'Discount percent', 0, 100) },
    { title: 'Tax %', key: 'tax', width: 95, render: (_, line) => numberInput(line, 'taxPercent', 'Tax percent', 18) },
    {
      title: currency ? `Amount (${currency})` : 'Amount', key: 'total', width: 130, align: 'right',
      render: (_, line) => formatSmartCurrency(line.lineTotal),
    },
    {
      key: 'remove', width: 46,
      render: (_, line) => <Button type="text" danger icon={<DeleteOutlined />} aria-label="Remove line"
        onClick={() => setLines((current) => current.filter((row) => row.id !== line.id))} />,
    },
  ];

  return (
    <Space direction="vertical" size={10} style={{ width: '100%' }}>
      <Space.Compact style={{ width: '100%' }}>
        <Input
          prefix={<BarcodeOutlined />}
          placeholder="Scan a QR label or type a SKU, item code, or barcode"
          value={scanCode}
          onChange={(event) => setScanCode(event.target.value)}
          onPressEnter={(event) => { event.preventDefault(); void scanItem(scanCode); }}
          disabled={catalogState !== 'ready'}
          allowClear
        />
        <Button icon={<CameraOutlined />} disabled={catalogState !== 'ready'} onClick={() => setScannerOpen(true)}>Camera</Button>
      </Space.Compact>
      <Space>
        <Typography.Text strong>Requisition Items</Typography.Text>
        <Select aria-label="Item type" value={itemType} options={ITEM_TYPES} onChange={setItemType} />
        {catalogState === 'loading' && <Typography.Text type="secondary">Loading active items...</Typography.Text>}
      </Space>
      {catalogState === 'error' && <Alert type="error" showIcon message="Could not load active items."
        action={<Button size="small" onClick={() => setRetry((count) => count + 1)}>Retry</Button>} />}
      <Table size="small" rowKey="id" columns={columns} dataSource={lines} pagination={false}
        scroll={{ x: 'max-content' }} locale={{ emptyText: 'Scan an item or click Add Line to get started.' }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: token.marginSM }}>
        <Button icon={<PlusOutlined />} onClick={() => {
          const line = newLine();
          setLines((current) => [...current, line]);
        }}>Add Line</Button>
        <Typography.Text strong>Grand Total {currency ? `${currency} ` : ''}{formatSmartCurrency(lines.reduce((sum, line) => sum + line.lineTotal, 0))}</Typography.Text>
      </div>
      <BarcodeScanner open={scannerOpen} onClose={() => setScannerOpen(false)} onScan={(code) => {
        setScannerOpen(false);
        void scanItem(code);
      }} />
    </Space>
  );
}
