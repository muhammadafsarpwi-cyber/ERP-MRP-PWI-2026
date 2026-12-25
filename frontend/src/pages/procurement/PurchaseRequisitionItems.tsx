import { useEffect, useMemo, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { BarcodeOutlined, CameraOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, App, Button, Input, InputNumber, Select, Typography, theme } from 'antd';
import { useItemScan } from '../../components/shared/itemScan';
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
export type RequisitionLine = ERPLine & {
  catalogRate?: number;
  /** Supplier suggestion and note saved with the line. They apply only while the line keeps this item. */
  saved?: { itemId: string; supplierId?: string; notes?: string };
};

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
  const amountStyle = { color: token.colorSuccess, fontWeight: 700, fontVariantNumeric: 'tabular-nums' };
  const [items, setItems] = useState<RequisitionItem[]>([]);
  const [catalogState, setCatalogState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [retry, setRetry] = useState(0);
  const [itemType, setItemType] = useState('');
  const [scanCode, setScanCode] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [availability, setAvailability] = useState<Record<string, Availability | null>>({});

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
        if (!controller.signal.aborted) setAvailability((current) => ({ ...current, [id]: data ?? null }));
      } catch {
        // Stock inspection is optional for requisition items.
        if (!controller.signal.aborted) setAvailability((current) => ({ ...current, [id]: null }));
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

  const scanItem = useItemScan({
    scope: [companyId, divisionId, warehouseId, catalogState].join(':'),
    companyId, catalog: items, catalogOnly: true, warn: text => message.warning(text),
    accept: item => {
      if (catalogState !== 'ready') return;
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
      message.success('Scanned ' + item.itemCode + ' - ' + item.name);
    },
  });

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

  const unit = currency ? ` (${currency})` : '';
  const stockText = (line: RequisitionLine) => {
    const stock = line.itemId ? availability[line.itemId] : undefined;
    if (stock === undefined) return 'Checking stock…';
    if (stock === null) return 'Stock unavailable';
    const after = stock.uomCode === line.uomCode
      ? ` · ${formatDecimal(Number(stock.availableStock) + line.quantity)} ${stock.uomCode} after receipt` : '';
    return `${formatDecimal(stock.physicalStock)} ${stock.uomCode} in stock · ${formatDecimal(stock.availableStock)} ${stock.uomCode} available${after}`;
  };

  return (
    <>
      <div className="po-sheet-scan">
        <Input
          prefix={<BarcodeOutlined />}
          aria-label="Scan a QR code or enter an item code"
          placeholder="Scan a QR code or enter an item code, then press Enter"
          value={scanCode}
          onChange={(event) => setScanCode(event.target.value)}
          onPressEnter={(event) => { event.preventDefault(); scanItem(event.currentTarget.value); setScanCode(''); }}
          disabled={catalogState !== 'ready'}
          allowClear
        />
        <Button icon={<CameraOutlined />} disabled={catalogState !== 'ready'} onClick={() => setScannerOpen(true)}>Camera</Button>
        <Select aria-label="Item type" value={itemType} options={ITEM_TYPES} onChange={setItemType}
          loading={catalogState === 'loading'} style={{ minWidth: 190 }} />
      </div>
      {catalogState === 'error' && <Alert type="error" showIcon message="Could not load active items." style={{ marginBottom: 20 }}
        action={<Button size="small" onClick={() => setRetry((count) => count + 1)}>Retry</Button>} />}

      {!lines.length && <div className="po-sheet-empty" style={{ marginBottom: 20 }}>Scan an item or add a line to start.</div>}
      <style>{`
        .pr-item-lines .po-sheet-line { row-gap: 6px; }
        .pr-item-lines .sheet-stock { border: 0; padding: 0; row-gap: 4px; }
        @container (width > 880px) {
          .pr-item-lines .po-sheet-line {
            grid-template-columns: 24px minmax(0, 1fr) minmax(118px, 13%) minmax(104px, 12%) 94px 76px minmax(116px, 13%) 40px;
          }
          .pr-item-lines .sheet-stock { grid-row: 2; }
        }
      `}</style>
      <ol className="po-sheet-lines pr-item-lines">
        {lines.map((line, index) => {
          const number = String(index + 1).padStart(2, '0');
          return <li key={line.id} className="po-sheet-line">
            <span className="po-sheet-number">{number}</span>
            <div className="po-sheet-item">
              <span className="po-sheet-label">Item</span>
              <Select
                aria-label={'Item, line ' + number}
                showSearch
                placeholder="Select an item"
                value={line.itemId ? {
                  value: line.itemId, label: line.itemName || byId.get(line.itemId)?.name || line.itemCode || 'Saved item',
                } : undefined}
                labelInValue
                filterOption={(input, option) => Boolean(option?.search.includes(input.trim().toLowerCase()))}
                options={options}
                onChange={({ value }) => {
                  const item = byId.get(value);
                  if (item) setLines((current) => current.map((row) => row.id === line.id ? withItem(row, item, currency) : row));
                }}
                loading={catalogState === 'loading'}
                disabled={catalogState !== 'ready'}
              />
            </div>
            {line.itemId && <div className="sheet-stock">
              <span><strong style={{ color: token.colorText }}>{line.itemCode}</strong> · {stockText(line)}</span>
              {line.packagingSize && <span>
                1 {line.packagingUnit || 'package'} = {formatDecimal(line.packagingSize)} {line.uomCode}
              </span>}
              {rateHint(line)}
            </div>}
            <div>
              <span className="po-sheet-label">Quantity{line.uomCode ? ` (${line.uomCode})` : ''}</span>
              {numberInput(line, 'quantity', 'Quantity, line ' + number)}
            </div>
            <div>
              <span className="po-sheet-label">Rate{unit}</span>
              {numberInput(line, 'rate', 'Rate, line ' + number)}
            </div>
            <div>
              <span className="po-sheet-label">Discount %</span>
              {numberInput(line, 'discountPercent', 'Discount percent, line ' + number, 0, 100)}
            </div>
            <div>
              <span className="po-sheet-label">Tax %</span>
              {numberInput(line, 'taxPercent', 'Tax percent, line ' + number, 18)}
            </div>
            <div className="po-sheet-amount">
              <span className="po-sheet-label">Amount{unit}</span>
              <strong style={amountStyle}>{formatSmartCurrency(line.lineTotal)}</strong>
            </div>
            <Button className="po-sheet-remove" type="text" danger icon={<DeleteOutlined />} aria-label={'Remove line ' + number}
              onClick={() => setLines((current) => current.filter((row) => row.id !== line.id))} />
          </li>;
        })}
      </ol>

      <div className="po-sheet-summary">
        <div className="po-sheet-actions">
          <Button icon={<PlusOutlined />} onClick={() => {
            const line = newLine();
            setLines((current) => [...current, line]);
          }}>Add Line</Button>
        </div>
        <dl className="po-sheet-totals">
          <dt>Estimated total</dt>
          <dd className="po-sheet-grand" style={amountStyle}>{currency === 'PKR' ? 'Rs' : currency || ''} {formatSmartCurrency(lines.reduce((sum, line) => sum + line.lineTotal, 0))}</dd>
        </dl>
      </div>
      <BarcodeScanner open={scannerOpen} onClose={() => setScannerOpen(false)} onScan={scanItem} />
    </>
  );
}
