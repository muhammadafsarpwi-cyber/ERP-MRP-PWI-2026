import { ReceiptStock, StockBadge } from './StoreEntrySheet';
import { unitTotals } from '../../../components/sales/SalesSheet';
import { nameCode } from '../../../components/sales/SheetGuide';
import { formatOldReturnedSplit, returnQuantities } from '../../../utils/storeIssueExport';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { App, Input, Table, Button, Select, InputNumber, Space, Typography, Tooltip, Popover, Tag, Alert, Card, Row, Col, theme } from 'antd';
import { BarcodeOutlined, CameraOutlined, PlusOutlined, DeleteOutlined, InfoCircleOutlined, AppstoreOutlined, WarningOutlined, CheckCircleOutlined, HistoryOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import apiService from '../../../services/api';
import BarcodeScanner from '../../../components/shared/BarcodeScanner';
import { useItemScan } from '../../../components/shared/itemScan';
import { isStoreScopedItem } from '../../../utils/storeItemScope';
import { storeIssuesCache } from '../storeIssuesCache';

export interface PartMachineHistoryRun {
  id: string;
  issueNumber: string;
  issueDate: string;
  status?: string;
  quantity: number;
  uomCode?: string;
  operatorName?: string | null;
  shiftInchargeName?: string | null;
  referenceDocument?: string | null;
  purpose?: string | null;
  oldReturnedScrapQty?: number | null;
  oldReturnedHoldingQty?: number | null;
  oldReturnedQty?: number | null;
  oldItemReturnedQty?: number;
  oldItemReturnCondition?: string | null;
  remarks?: string | null;
}

export interface PartMachineHistoryInfo {
  hasPreviousIssue: boolean;
  lookupError?: boolean;
  machineCode?: string;
  machineName?: string;
  lastIssueId?: string;
  lastIssueVoucherNo?: string;
  lastIssueDate?: string;
  lastIssueQty?: number;
  lastIssueUom?: string;
  lastOperatorName?: string | null;
  lastShiftInchargeName?: string | null;
  daysSinceLastIssue?: number;
  totalIssuesToMachine?: number;
  pcsPerGross?: number;
  productionSinceLastIssue?: {
    entryCount: number;
    totalQty: number;
    uomCode: string;
    totalPcsQty?: number;
    totalGrossQty?: number | null;
    totalWeightKg: number;
    runningHours?: number;
  };
  history?: PartMachineHistoryRun[];
}

export interface StoreLineItem {
  key: string;
  itemId?: string;
  itemCode?: string;
  itemName?: string;
  itemType?: string;
  uomId?: string;
  uomCode?: string;
  requestedQuantity?: number;
  quantity?: number;
  availableStock?: number;
  /** The item's base unit, which availableStock is counted in. The line's own unit may differ. */
  stockUomId?: string;
  stockUomCode?: string;
  minimumStock?: number;
  maximumStock?: number;
  reorderLevel?: number;
  currentShortage?: number;
  requiredDate?: string;
  conditionCode?: string;
  remarks?: string;
  partUsageSnapshot?: string;
  poLineId?: string;
  unitPrice?: number;
  oldReturnedScrapQty?: number | null;
  oldReturnedHoldingQty?: number | null;
  oldReturnedQty?: number | null;
  oldItemReturnedQty?: number;
  /** Condition of the returned old part: SCRAP (damaged) or HOLDING (reusable, stocked back in). */
  oldItemReturnCondition?: 'SCRAP' | 'HOLDING';
  /** Machine position / slot the part is mounted in (e.g. "Belt Slot 1"); split per unit when quantity > 1. */
  slotLabel?: string;
}

interface ItemOption {
  sku?: string;
  barcode?: string;
  id: string;
  itemCode: string;
  name: string;
  itemType?: string;
  divisionId?: string;
  isStoreItem?: boolean;
  baseUomId?: string;
  uomId?: string;
  baseUom?: { id: string; code?: string; name?: string };
  uomCode?: string;
  availableStock?: number;
  minimumStock?: number;
  maximumStock?: number;
  reorderLevel?: number;
}

interface UomOption {
  id: string;
  code?: string;
  name?: string;
  symbol?: string;
}

export interface StoreLineItemsEditorProps {
  warehouseId?: string;
  mode: 'request' | 'issue' | 'return' | 'receipt';
  value: StoreLineItem[];
  onChange: (lines: StoreLineItem[]) => void;
  disabled?: boolean;
  label?: string;
  storeId?: string;
  divisionId?: string;
  divisionName?: string;
  excludeFinishedGoods?: boolean;
  machineId?: string;
  issueDate?: string;
  excludeIssueId?: string;
  onInspectLifecycle?: (item: { itemId: string; itemCode?: string; itemName?: string }) => void;
  /**
   * Store Issue Note quick entry: new lines start with blank Issue Qty / Scrap and Holding,
   * and Enter moves Item -> Issue Qty -> Scrap and Holding -> Part Use / Purpose -> next line.
   */
  quickEntry?: boolean;
  /**
   * Quantity per item that this document already issued and that the store stock figure
   * already excludes (editing a posted note). Added back to the available stock pool.
   */
  priorIssuedQtyByItem?: Record<string, number>;
}

export const formatPartHistorySummary = (h?: PartMachineHistoryInfo): string => {
  if (!h) return '';
  if (h.lookupError) {
    return 'Unable to verify previous issue history for this machine';
  }
  if (!h.hasPreviousIssue) {
    return 'First time issuing this part to this machine';
  }
  const formattedDate = h.lastIssueDate ? dayjs(h.lastIssueDate).format('DD-MMM-YYYY') : '—';
  const qtyLabel = `${Number(h.lastIssueQty || 0).toLocaleString()} ${h.lastIssueUom || 'PCS'}`;
  const issueMeta = h.lastIssueVoucherNo ? `${h.lastIssueVoucherNo} · ${qtyLabel}` : qtyLabel;
  const prod = h.productionSinceLastIssue;
  const pcsPerGross = Number(h.pcsPerGross || 144) || 144;
  const uomUpper = String(prod?.uomCode || 'PCS').toUpperCase();
  const rawPcsQty = Number(
    prod?.totalPcsQty ??
      (['GRS', 'GROSS'].includes(uomUpper)
        ? Number(prod?.totalQty || 0) * pcsPerGross
        : ['PCS', 'PC', 'NOS', 'UNIT', 'UNITS'].includes(uomUpper)
          ? Number(prod?.totalQty || 0)
          : 0),
  );
  const rawGrossQty =
    prod?.totalGrossQty != null
      ? Number(prod.totalGrossQty)
      : rawPcsQty > 0
        ? Number((rawPcsQty / pcsPerGross).toFixed(2))
        : null;

  let prodStr = `${Number(prod?.totalQty || 0).toLocaleString()} ${prod?.uomCode || 'PCS'}`;
  if (rawGrossQty !== null && rawPcsQty > 0) {
    const grossLabel = Number.isInteger(rawGrossQty)
      ? rawGrossQty.toLocaleString()
      : rawGrossQty.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    prodStr = `${grossLabel} GRS (${Math.round(rawPcsQty).toLocaleString()} PCS)`;
  }

  const totalIssues = Number(h.totalIssuesToMachine || 1);
  return `Last Issued: ${formattedDate} (${issueMeta}) · Production Since Last Issue: ${prodStr} · Total Issues: ${totalIssues}`;
};

let lineIdCounter = 0;
const nextKey = () => `sl-${++lineIdCounter}-${Date.now()}`;

const emptyLine = (mode: 'request' | 'issue' | 'return' | 'receipt', quickEntry = false): StoreLineItem => {
  const line: StoreLineItem = { key: nextKey() };
  if (mode === 'issue' && quickEntry) {
    // Blank quantities so operators can type straight away (placeholder shows 0).
    line.quantity = undefined;
    line.oldItemReturnedQty = undefined;
    return line;
  }
  if (mode === 'request') {
    line.requestedQuantity = 1;
    line.availableStock = 0;
    line.minimumStock = 0;
    line.maximumStock = 0;
    line.currentShortage = 0;
  } else {
    line.quantity = 1;
  }
  if (mode === 'return') line.conditionCode = 'GOOD';
  return line;
};

const positionGroup = (label: string, names: string[]) => ({
  label, options: names.map(value => ({ value, label: value })),
});
const SLOT_POSITION_OPTIONS = [
  positionGroup('Full Set', ['Complete Set']),
  positionGroup('Numbered Bearings', [1, 2, 3, 4].map(n => 'Bearing #' + n)),
  positionGroup('Numbered Belts', [1, 2, 3, 4].map(n => 'Belt #' + n)),
  positionGroup('Dies & Sides', ['Die #1 (1st Punch)', 'Die #2 (2nd Punch)', 'Left', 'Right',
    'Up (Top)', 'Down (Bottom)', 'Front', 'Rear']),
];

/** True when the line is entered in a unit other than the one its stock is counted in. */
export const inOtherUnit = (line: StoreLineItem) =>
  Boolean(line.stockUomId && line.uomId && line.uomId !== line.stockUomId);
export const stockUnit = (line: StoreLineItem) => line.stockUomCode || line.uomCode || '';

export const splitPositions = (label?: string | null) =>
  (label || '').split(',').map(part => part.trim()).filter(Boolean);

export const positionKey = (label: string) => {
  const key = label.trim().toUpperCase();
  return key === 'COMPLETE SET' || key === 'UNIT 1' ? '' : key;
};

export function positionError(line: StoreLineItem) {
  const positions = splitPositions(line.slotLabel);
  if (!positions.length) return;
  if (positions.join(', ').length > 60) return 'Keep the combined position labels within 60 characters.';
  if (new Set(positions.map(positionKey)).size !== positions.length) return 'Select each position only once.';
  if (positions.length > 1 && positions.some(p => p.toUpperCase() === 'COMPLETE SET')) {
    return 'Select Complete Set alone or choose individual positions.';
  }
  if (positions.length !== Number(line.quantity)) return 'Select one position per issued piece.';
}

const getItemTypeTagColor = (type?: string) => {
  switch (type) {
    case 'SPARE_PART': return 'orange';
    case 'TOOLING': return 'purple';
    case 'CONSUMABLE': return 'cyan';
    case 'RAW_MATERIAL': return 'blue';
    case 'PACKAGING_MATERIAL': return 'gold';
    default: return 'default';
  }
};

const StoreLineItemsEditor: React.FC<StoreLineItemsEditorProps> = ({
  mode,
  value,
  onChange,
  disabled = false,
  label = 'Line Items',
  storeId,
  warehouseId,
  divisionId,
  divisionName,
  excludeFinishedGoods = true,
  machineId,
  issueDate,
  excludeIssueId,
  onInspectLifecycle,
  quickEntry = false,
  priorIssuedQtyByItem,
}) => {
  const { token } = theme.useToken();
  const incoming = mode === 'return' || mode === 'receipt';
  const enterNav = mode === 'issue' && quickEntry;
  // Issue and return notes list items by name first. Requests and receipts keep the code first.
  const nameFirst = mode === 'issue' || mode === 'return';
  const itemLabel = (item: { itemCode: string; name: string }) =>
    nameFirst ? nameCode(item.name, item.itemCode) : `${item.itemCode} — ${item.name}`;

  // Focus targets for the Enter-key flow, keyed by `${lineKey}:${field}`.
  type NavField = 'item' | 'qty' | 'scrap' | 'holding' | 'remarks';
  const fieldRefs = useRef<Record<string, { focus: () => void } | null>>({});
  const pendingFocusRef = useRef<string | null>(null);
  const remarksOpenRef = useRef<Record<string, boolean>>({});
  const bindRef = (lineKey: string, field: NavField) => (el: { focus: () => void } | null) => {
    fieldRefs.current[`${lineKey}:${field}`] = el;
  };
  const focusField = (lineKey: string, field: NavField) => {
    const el = fieldRefs.current[`${lineKey}:${field}`];
    if (el) {
      el.focus();
      return true;
    }
    return false;
  };
  const [itemOptions, setItemOptions] = useState<ItemOption[]>([]);
  const [uomOptions, setUomOptions] = useState<UomOption[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [partHistoryMap, setPartHistoryMap] = useState<Record<string, PartMachineHistoryInfo>>({});
  const [isMobile, setIsMobile] = useState<boolean>(() => typeof window !== 'undefined' && window.innerWidth <= 768);

  const selectedItemIdsKey = value.map((l) => l.itemId || '').filter(Boolean).join(',');

  useEffect(() => {
    if (mode !== 'issue' || !machineId || machineId === 'OTHER_GENERAL' || !selectedItemIdsKey) {
      setPartHistoryMap({});
      return;
    }
    let cancelled = false;
    const uniqueItemIds = Array.from(new Set(selectedItemIdsKey.split(',').filter(Boolean)));
    (async () => {
      const entries = await Promise.all(
        uniqueItemIds.map(async (itemId) => {
          try {
            const cacheKey = storeIssuesCache.keys.partHistory(
              machineId,
              itemId,
              issueDate,
              excludeIssueId,
            );
            const data = await storeIssuesCache.getOrFetch(
              cacheKey,
              async () => {
                const res = await apiService.get<any>('/store/issues/part-machine-history', {
                  machineId,
                  itemId,
                  ...(issueDate ? { asOfDate: issueDate } : {}),
                  ...(excludeIssueId ? { excludeIssueId } : {}),
                });
                return (res?.data || res) as PartMachineHistoryInfo;
              },
              storeIssuesCache.ttls.history,
            );
            return [itemId, data] as const;
          } catch {
            return [
              itemId,
              { hasPreviousIssue: false, lookupError: true } as PartMachineHistoryInfo,
            ] as const;
          }
        }),
      );
      if (!cancelled) {
        const nextMap = Object.fromEntries(entries);
        setPartHistoryMap(nextMap);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, machineId, issueDate, excludeIssueId, selectedItemIdsKey]);

  useEffect(() => {
    if (mode !== 'issue') return;
    let changed = false;
    const nextLines = value.map((l) => {
      const info = l.itemId ? partHistoryMap[l.itemId] : undefined;
      const snap =
        l.itemId && machineId && machineId !== 'OTHER_GENERAL' && info && !info.lookupError
          ? formatPartHistorySummary(info)
          : undefined;
      if (l.partUsageSnapshot !== snap) {
        changed = true;
        return { ...l, partUsageSnapshot: snap };
      }
      return l;
    });
    if (changed) {
      onChange(nextLines);
    }
  }, [mode, machineId, partHistoryMap, value, onChange]);

  // Monitor window resize for responsive layout
  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth <= 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Fetch Items & UOMs scoped strictly to Division & Store (with sticky cache)
  useEffect(() => {
    let active = true;
    (async () => {
      // 1. Load UOMs (cached)
      try {
        const uData = await storeIssuesCache.getOrFetch(
          storeIssuesCache.keys.uoms(),
          async () => {
            const uomRes = await apiService.get<any>('/master-data/uom', { limit: 200 }, { useEtag: true });
            return Array.isArray(uomRes) ? uomRes : uomRes?.data || [];
          },
          storeIssuesCache.ttls.lookup,
        );
        if (active) {
          setUomOptions(uData);
        }
      } catch {
        if (active) setUomOptions([]);
      }

      // Only enforce store/division pre-selection when issuing stock
      if ((mode === 'issue' || mode === 'return' || mode === 'receipt') && !divisionId && !storeId) {
        if (active) {
          setItemOptions([]);
          setLoadingItems(false);
        }
        return;
      }

      setLoadingItems(true);

      try {
        let storeItemsList: ItemOption[] = [];

        // If a specific store is provided, load its items and stock (cached)
        if (storeId) {
          try {
            storeItemsList = await storeIssuesCache.getOrFetch(
              storeIssuesCache.keys.storeItems(storeId),
              async () => {
                const storeRes = await apiService.get<any>(`/store/stores/${storeId}/items`, { limit: 1000 }, { useEtag: true });
                const sData = Array.isArray(storeRes) ? storeRes : storeRes?.data || [];
                return sData.map((si: any) => ({
                  id: si.itemId || si.item?.id,
                  barcode: si.item?.barcode || si.barcode,
                  sku: si.item?.sku || si.sku,
                  itemCode: si.item?.itemCode || si.itemCode || '—',
                  name: si.item?.name || si.itemName || '—',
                  itemType: si.item?.itemType || si.itemType,
                  divisionId: si.item?.divisionId || si.divisionId,
                  isStoreItem: si.item?.isStoreItem ?? si.isStoreItem,
                  baseUomId: si.item?.baseUomId || si.item?.uomId,
                  uomCode: si.item?.baseUom?.code || si.item?.uomCode,
                  availableStock: Number(si.availableStock !== undefined ? si.availableStock : 0),
                  minimumStock: si.minimumStock !== null && si.minimumStock !== undefined ? Number(si.minimumStock) : undefined,
                  maximumStock: si.maximumStock !== null && si.maximumStock !== undefined ? Number(si.maximumStock) : undefined,
                  reorderLevel: si.reorderLevel !== null && si.reorderLevel !== undefined ? Number(si.reorderLevel) : undefined,
                })).filter((x: ItemOption) => Boolean(x.id));
              },
              storeIssuesCache.ttls.issues,
            );
          } catch {
            // fallback
          }
        }

        // Fetch master items strictly filtered by divisionId (cached in client & ETag server cache)
        const list = await storeIssuesCache.getOrFetch(
          storeIssuesCache.keys.masterItems(divisionId),
          async () => {
            // Store Department dropdowns list Item Master Store Items only (is_store_item = true).
            const queryParams: any = { limit: 5000, view: 'directory', active: 'true', isStoreItem: 'true' };
            if (divisionId) {
              queryParams.divisionId = divisionId;
            }
            const res = await apiService.get<any>('/master-data/items', queryParams, { useEtag: true });
            return Array.isArray(res) ? res : res?.data || [];
          },
          storeIssuesCache.ttls.lookup,
        );

        const mergedMap = new Map<string, ItemOption>();

        // Add division-scoped items
        list.forEach((it: any) => {
          if (!it.id) return;
          // Strict division filter if divisionId is specified
          if (divisionId && it.divisionId && it.divisionId !== divisionId) {
            return;
          }
          if (!isStoreScopedItem(it)) {
            return; // never offer Raw Material, Semi Finished, WIP or Finished Good in Store documents
          }
          const isFg = it.itemType === 'FINISHED_GOOD';
          if ((mode === 'issue' || excludeFinishedGoods) && isFg) {
            return; // Finished goods must NOT be issued from general/raw stores
          }
          mergedMap.set(it.id, {
            id: it.id,
            itemCode: it.itemCode, barcode: it.barcode, sku: it.sku,
            name: it.name,
            itemType: it.itemType,
            divisionId: it.divisionId,
            baseUomId: it.baseUomId || it.uomId,
            uomCode: it.baseUom?.code || it.uomCode,
            availableStock: storeId ? 0 : undefined,
          });
        });

        // Overlay store-specific stock and limits
        storeItemsList.forEach((si) => {
          if (divisionId && si.divisionId && si.divisionId !== divisionId) return;
          if (!isStoreScopedItem(si)) return;
          if ((mode === 'issue' || excludeFinishedGoods) && si.itemType === 'FINISHED_GOOD') return;
          const existing = mergedMap.get(si.id);
          mergedMap.set(si.id, {
            ...(existing || si),
            availableStock: si.availableStock,
            minimumStock: si.minimumStock,
            maximumStock: si.maximumStock,
            reorderLevel: si.reorderLevel,
          });
        });

        if (active) {
          setItemOptions(Array.from(mergedMap.values()));
        }
      } catch {
        if (active) setItemOptions([]);
      } finally {
        if (active) setLoadingItems(false);
      }
    })();

    return () => { active = false; };
  }, [divisionId, storeId, mode, excludeFinishedGoods]);

  // A line loaded from an existing document (e.g. a purchase order receipt) keeps
  // its item visible with code and name even when it is not in the Store Item list.
  const optionsWithCurrent = (record: StoreLineItem): ItemOption[] => {
    if (!record.itemId || itemOptions.some((o) => o.id === record.itemId)) return itemOptions;
    return [
      {
        id: record.itemId,
        itemCode: record.itemCode || '-',
        name: record.itemName || '-',
        itemType: record.itemType,
        uomCode: record.uomCode,
        availableStock: record.availableStock,
      },
      ...itemOptions,
    ];
  };

  const addLine = () => onChange([...value, emptyLine(mode, quickEntry)]);

  // Focus a field on a line that has just been added (its ref exists only after render).
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    const el = fieldRefs.current[pending];
    if (el) {
      pendingFocusRef.current = null;
      el.focus();
    }
  }, [value]);

  const NAV_ORDER: NavField[] = ['item', 'qty', 'scrap', 'holding', 'remarks'];
  const focusNext = (lineKey: string, from: NavField) => {
    for (let i = NAV_ORDER.indexOf(from) + 1; i < NAV_ORDER.length; i++) {
      if (focusField(lineKey, NAV_ORDER[i])) return;
    }
    const idx = value.findIndex((l) => l.key === lineKey);
    const nextLine = idx >= 0 ? value[idx + 1] : undefined;
    if (nextLine) {
      focusField(nextLine.key, 'item');
      return;
    }
    if (disabled || (!divisionId && !storeId)) return;
    const fresh = emptyLine(mode, quickEntry);
    pendingFocusRef.current = `${fresh.key}:item`;
    onChange([...value, fresh]);
  };
  const handleEnter = (lineKey: string, from: NavField) => (e: React.KeyboardEvent) => {
    if (!enterNav || e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    if (from === 'item') {
      // Open dropdown: let the Select pick the option; selecting focuses Issue Qty.
      const line = value.find((l) => l.key === lineKey);
      if (line?.itemId) setTimeout(() => focusField(lineKey, 'qty'), 0);
      return;
    }
    if (from === 'remarks' && remarksOpenRef.current[lineKey]) return; // Enter picks the reason
    focusNext(lineKey, from);
  };

  const updateLine = (key: string, patch: Partial<StoreLineItem>) => {
    onChange(
      value.map((l) => {
        if (l.key !== key) return l;
        const next = { ...l, ...patch };
        if (mode === 'request') {
          const requested = Number(next.requestedQuantity || 0);
          const available = Number(next.availableStock || 0);
          next.currentShortage = Math.max(requested - available, 0);
        }
        return next;
      }),
    );
  };

  const selectItem = (key: string, itemId: string, fresh?: StoreLineItem) => {
    const item = itemOptions.find((o) => o.id === itemId);
    if (!item) return;
    const fields: Partial<StoreLineItem> = {
      itemId: item.id,
      ...(mode === 'issue' && value.find(line => line.key === key)?.itemId !== item.id ? { slotLabel: undefined } : {}),
      itemCode: item.itemCode,
      itemName: item.name,
      itemType: item.itemType,
      uomId: item.baseUomId || item.uomId,
      uomCode: item.uomCode,
      stockUomId: item.baseUomId || item.uomId,
      stockUomCode: item.uomCode,
      availableStock: item.availableStock ?? 0,
      minimumStock: item.minimumStock,
      maximumStock: item.maximumStock,
      reorderLevel: item.reorderLevel,
    };
    if (fresh) onChange([...value, { ...fresh, ...fields }]);
    else updateLine(key, fields);
    if (enterNav) setTimeout(() => focusField(key, 'qty'), 0);
  };

  const { message } = App.useApp();
  const [scanText, setScanText] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const scanDisabled = disabled || loadingItems || (mode === 'issue' && !storeId && !divisionId);
  const scanItem = useItemScan({
    scope: [mode, storeId, warehouseId, divisionId, scanDisabled].join(':'),
    catalog: itemOptions,
    catalogOnly: true,
    warn: text => message.warning(text),
    accept: item => {
      if (scanDisabled) return;
      const blank = value.find(line => !line.itemId);
      const target = blank ?? emptyLine(mode, quickEntry);
      selectItem(target.key, item.id, blank ? undefined : target);
    },
  });

  const changeUom = (key: string, uomId: string) => updateLine(key, {
    uomId, uomCode: uomOptions.find(u => u.id === uomId)?.code,
  });

  const removeLine = (key: string) => onChange(value.filter((l) => l.key !== key));

  // Unlike units are listed side by side, never added together.
  const totals = unitTotals(value.map(l => ({
    itemId: l.itemId || '',
    uomCode: uomOptions.find(u => u.id === l.uomId)?.code || l.uomCode || 'Units',
    quantity: Number((mode === 'request' ? l.requestedQuantity : l.quantity) || 0),
  })));

  const renderPartHistoryBadge = (itemId: string) => {
    const info = partHistoryMap[itemId];
    if (!info) return null;
    const isErr = Boolean(info.lookupError);
    const hasPrev = Boolean(info.hasPreviousIssue);
    const historyRuns = info.history || [];

    const popoverContent = historyRuns.length > 0 ? (
      <div style={{ maxWidth: 460 }}>
        <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 6, color: token.colorText }}>
          Previous Issues to {info.machineCode || 'Machine'} ({historyRuns.length})
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
          {historyRuns.map((run) => (
            <div
              key={run.id}
              style={{
                padding: '6px 8px',
                borderRadius: 6,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
                fontSize: 11.5,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontWeight: 700 }}>
                <span style={{ color: token.colorPrimary }}>{run.issueNumber}</span>
                <span>{dayjs(run.issueDate).format('DD-MMM-YYYY')}</span>
              </div>
              <div style={{ color: token.colorTextSecondary, marginTop: 2 }}>
                Qty: <strong>{Number(run.quantity || 0).toLocaleString()} {run.uomCode || 'PCS'}</strong>
                {returnQuantities(run).oldItemReturnedQty > 0 ? ` · Returned: ${formatOldReturnedSplit({ lines: [run] })}` : ''}
                {run.operatorName ? ` · Operator: ${run.operatorName}` : ''}
                {run.shiftInchargeName ? ` · Incharge: ${run.shiftInchargeName}` : ''}
              </div>
            </div>
          ))}
        </div>
      </div>
    ) : null;

    return (
      <div
        style={{
          marginTop: 6,
          padding: '5px 8px',
          borderRadius: 6,
          fontSize: 11.5,
          lineHeight: 1.4,
          background: isErr
            ? token.colorWarningBg
            : hasPrev
              ? token.colorInfoBg
              : token.colorFillAlter,
          border: `1px solid ${
            isErr
              ? token.colorWarningBorder
              : hasPrev
                ? token.colorInfoBorder
                : token.colorBorderSecondary
          }`,
          color: token.colorText,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <span>
          <HistoryOutlined style={{ marginRight: 6, color: isErr ? token.colorWarning : token.colorPrimary }} />
          <span style={{ fontWeight: 600 }}>{formatPartHistorySummary(info)}</span>
        </span>
        {popoverContent && (
          <Popover content={popoverContent} trigger="click" placement="bottomLeft">
            <Button type="link" size="small" style={{ padding: 0, height: 'auto', fontSize: 11, fontWeight: 600 }}>
              Runs ({historyRuns.length})
            </Button>
          </Popover>
        )}
      </div>
    );
  };

  // Live stock per line: when the same item appears on several lines, each later line sees the
  // store stock minus the Issue Qty entered on the earlier lines. Lines in another unit are left
  // out: posting converts them, and unlike units are never added together.
  const lineStock = useMemo(() => {
    const avail: Record<string, number> = {};
    const usedBefore: Record<string, number> = {};
    if (mode !== 'issue') return { avail, usedBefore };
    const pool: Record<string, number> = {};
    const used: Record<string, number> = {};
    value.forEach((l) => {
      if (!l.itemId) return;
      if (pool[l.itemId] === undefined) {
        pool[l.itemId] = Number(l.availableStock ?? 0) + Number(priorIssuedQtyByItem?.[l.itemId] || 0);
      }
      const prior = used[l.itemId] || 0;
      avail[l.key] = pool[l.itemId] - prior;
      usedBefore[l.key] = prior;
      used[l.itemId] = prior + (inOtherUnit(l) ? 0 : Number(l.quantity || 0));
    });
    return { avail, usedBefore };
  }, [mode, value, priorIssuedQtyByItem]);
  const availFor = (l: StoreLineItem) => lineStock.avail[l.key] ?? Number(l.availableStock ?? 0);
  const fmtQty = (n: number) => Number(n.toFixed(3)).toLocaleString();

  // Check if any line has an stock deficit
  const hasStockDeficit = value.some((l) => {
    if (!l.itemId || mode !== 'issue') return false;
    const avail = availFor(l);
    const qty = Number(l.quantity || 0);
    return avail <= 0 || (!inOtherUnit(l) && qty > avail);
  });

  const incomingStock = (line: StoreLineItem) => {
    if (!line.itemId) return null;
    if (mode === 'receipt') return <ReceiptStock itemId={line.itemId} warehouseId={warehouseId} />;
    const item = itemOptions.find(option => option.id === line.itemId);
    if (loadingItems) return 'Checking stock...';
    return item?.availableStock == null ? 'Stock unavailable'
      : <StockBadge quantity={item.availableStock} unit={item.uomCode} />;
  };

  const qtyClass = (quantity?: number) => `sheet-required sheet-qty${Number(quantity) > 0 ? '' : ' sheet-unfilled'}`;

  // Desktop Table Columns
  const itemColumn = {
    title: 'Store Item (Code & Description)',
    key: 'item',
    width: 380,
    render: (_: unknown, record: StoreLineItem) => (
      <div>
        <Select
          className="sheet-required"
          showSearch
          popupMatchSelectWidth={false}
          dropdownStyle={{ minWidth: isMobile ? 320 : 680, maxWidth: 880, padding: 6 }}
          placeholder={divisionId || storeId ? "Search item code or description..." : "Select Division first"}
          value={record.itemId}
          style={{ width: '100%' }}
          disabled={disabled || (!divisionId && !storeId)}
          loading={loadingItems}
          filterOption={(input, option) => {
            const label = String(option?.searchValue || option?.label || '');
            return label.toLowerCase().includes(input.toLowerCase());
          }}
          onChange={(v) => selectItem(record.key, v)}
          ref={enterNav ? bindRef(record.key, 'item') : undefined}
          onKeyDown={enterNav ? handleEnter(record.key, 'item') : undefined}
          options={optionsWithCurrent(record).map((o) => ({
            value: o.id,
            label: itemLabel(o),
            searchValue: `${o.itemCode} ${o.name} ${o.itemType || ''}`,
            itemCode: o.itemCode,
            name: o.name,
            itemType: o.itemType,
            availableStock: o.availableStock,
            uomCode: o.uomCode,
          }))}
          optionRender={(option) => {
            const stock = option.data.availableStock;
            const isOut = stock !== undefined && stock <= 0;
            const hasStock = stock !== undefined && stock > 0;
            return (
              <div style={{ padding: '6px 4px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
                {/* Line 1: Item Code & Full Name */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                  <div style={{ fontSize: 13, lineHeight: 1.4, color: token.colorText }}>
                    {nameFirst ? <span style={{ fontWeight: 600 }}>{option.data.label}</span> : <>
                      <span style={{ fontWeight: 700, color: token.colorPrimary, marginRight: 8, fontFamily: 'monospace' }}>
                        {option.data.itemCode}
                      </span>
                      <span style={{ fontWeight: 500 }}>{option.data.name}</span>
                    </>}
                  </div>
                  {option.data.itemType && (
                    <Tag
                      color={getItemTypeTagColor(option.data.itemType)}
                      style={{ margin: 0, fontSize: 10, flexShrink: 0, fontWeight: 500 }}
                    >
                      {option.data.itemType.replace(/_/g, ' ')}
                    </Tag>
                  )}
                </div>

                {/* Line 2: Stock Availability & UOM Metadata */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                  {hasStock && (
                    <Tag color="success" style={{ margin: 0, fontSize: 11, fontWeight: 600 }}>
                      In Stock: {stock.toLocaleString()} {option.data.uomCode || ''}
                    </Tag>
                  )}
                  {isOut && (
                    <Tag color="error" style={{ margin: 0, fontSize: 11 }}>
                      Out of Stock (0 Available)
                    </Tag>
                  )}
                  {option.data.uomCode && (
                    <span style={{ fontSize: 11, color: token.colorTextTertiary }}>
                      Base UOM: <strong>{option.data.uomCode}</strong>
                    </span>
                  )}
                </div>
              </div>
            );
          }}
          notFoundContent={
            loadingItems
              ? 'Loading division items...'
              : !divisionId && !storeId
                ? 'Please select a Division or Store first'
                : 'No items found in this division'
          }
        />
        {record.itemId && record.itemName && (
          <div style={{ fontSize: 12, color: token.colorTextSecondary, marginTop: 4, lineHeight: 1.3, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span>{record.itemName}</span>
            {onInspectLifecycle && (
              <Button
                type="link"
                size="small"
                icon={<HistoryOutlined />}
                style={{ padding: 0, height: 'auto', fontSize: 11.5 }}
                onClick={() =>
                  onInspectLifecycle({
                    itemId: record.itemId!,
                    itemCode: record.itemCode,
                    itemName: record.itemName,
                  })
                }
              >
                Lifecycle
              </Button>
            )}
          </div>
        )}
        {mode === 'issue' && record.itemId && machineId && machineId !== 'OTHER_GENERAL' && partHistoryMap[record.itemId] && renderPartHistoryBadge(record.itemId)}
      </div>
    ),
  };

  const stockColumn = {
    title: 'Stock In Store',
    key: 'stock',
    width: 150,
    render: (_: unknown, record: StoreLineItem) => {
      if (!record.itemId) {
        return <Typography.Text type="secondary" style={{ fontSize: 12 }}>—</Typography.Text>;
      }
      const avail = availFor(record);
      const isOut = avail <= 0;
      const usedBefore = lineStock.usedBefore[record.key] || 0;
      return (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Typography.Text strong style={{ color: isOut ? token.colorError : token.colorSuccess, fontSize: 13 }}>
              {fmtQty(Math.max(avail, 0))} {stockUnit(record)}
            </Typography.Text>
            {isOut ? (
              <Tag color="error" style={{ fontSize: 10, padding: '0 4px', margin: 0 }}>Out of Stock</Tag>
            ) : (
              <Tag color="success" style={{ fontSize: 10, padding: '0 4px', margin: 0 }}>In Stock</Tag>
            )}
          </div>
          {usedBefore > 0 && (
            <div style={{ fontSize: 11, color: token.colorTextSecondary, marginTop: 2 }}>
              After {fmtQty(usedBefore)} {stockUnit(record)} on earlier lines
            </div>
          )}
          {(record.minimumStock !== undefined || record.maximumStock !== undefined) && (
            <div style={{ fontSize: 11, color: token.colorTextTertiary, marginTop: 2 }}>
              {record.minimumStock !== undefined && `Min: ${record.minimumStock}`}
              {record.minimumStock !== undefined && record.maximumStock !== undefined && ' | '}
              {record.maximumStock !== undefined && `Max: ${record.maximumStock}`}
            </div>
          )}
        </div>
      );
    },
  };

  const qtyColumn = {
    title: incoming ? (mode === 'return' ? 'Return Qty' : 'Received Qty') : mode === 'request' ? 'Req Qty' : 'Issue Qty',
    key: 'qty',
    width: 120,
    render: (_: unknown, record: StoreLineItem) => {
      const avail = availFor(record);
      const qty = Number(record.quantity || 0);
      const isExceeded = !incoming && record.itemId && !inOtherUnit(record) && avail > 0 && qty > avail;
      const isZero = !incoming && record.itemId && avail <= 0;
      return (
        <div>
          <InputNumber
            min={0.01}
            step={1}
            className={qtyClass(mode === 'request' ? record.requestedQuantity : record.quantity)}
            placeholder={enterNav ? '0' : undefined}
            status={isExceeded || isZero ? 'error' : undefined}
            value={mode === 'request' ? record.requestedQuantity : record.quantity}
            disabled={disabled}
            ref={enterNav ? bindRef(record.key, 'qty') : undefined}
            onKeyDown={enterNav ? handleEnter(record.key, 'qty') : undefined}
            onChange={(v) =>
              updateLine(
                record.key,
                mode === 'request'
                  ? { requestedQuantity: Number(v || 0) }
                  : { quantity: enterNav && (v === null || v === undefined) ? undefined : Number(v || 0) },
              )
            }
            style={{ width: '100%' }}
          />
          {isExceeded && (
            <div style={{ color: token.colorError, fontSize: 10, marginTop: 2 }}>
              Max: {fmtQty(avail)}
            </div>
          )}
        </div>
      );
    },
  };

  const remainingColumn = {
    title: 'Remaining Stock',
    key: 'remaining',
    width: 160,
    render: (_: unknown, record: StoreLineItem) => {
      if (!record.itemId) {
        return <Typography.Text type="secondary" style={{ fontSize: 12 }}>—</Typography.Text>;
      }
      const avail = availFor(record);
      const qty = Number(record.quantity || 0);
      const rem = avail - qty;
      const min = record.minimumStock;

      if (avail <= 0) {
        return <Tag color="error">❌ Zero Stock in Store</Tag>;
      }
      if (inOtherUnit(record)) {
        return <Typography.Text type="secondary">Converted to {stockUnit(record)} when posted</Typography.Text>;
      }
      if (rem < 0) {
        return (
          <Tooltip title={`Issue quantity (${qty}) exceeds available store stock (${fmtQty(avail)})`}>
            <Tag color="error" style={{ fontWeight: 600 }}>
              ⚠️ Deficit: {fmtQty(Math.abs(rem))} {stockUnit(record)}
            </Tag>
          </Tooltip>
        );
      }
      if (min !== undefined && rem < min) {
        return (
          <Tooltip title={`Remaining balance (${rem}) is below configured minimum stock level (${min})`}>
            <Tag color="warning" style={{ fontWeight: 500 }}>
              ⚠️ {fmtQty(rem)} {stockUnit(record)} (Below Min)
            </Tag>
          </Tooltip>
        );
      }
      return (
        <Tag color="success" style={{ fontWeight: 600 }}>
          ✅ {fmtQty(rem)} {stockUnit(record)} left
        </Tag>
      );
    },
  };

  const uomColumn = {
    title: 'UOM',
    key: 'uom',
    width: 90,
    render: (_: unknown, record: StoreLineItem) => (
      <Select
        placeholder="UOM"
        value={record.uomId}
        disabled={disabled}
        style={{ width: '100%' }}
        onChange={(v) => changeUom(record.key, v)}
        options={uomOptions.map((u) => ({ value: u.id, label: u.code || u.symbol || u.name }))}
      />
    ),
  };

  const remarksColumn = {
    title: 'Part Use / Purpose',
    key: 'remarks',
    width: 160,
    render: (_: unknown, record: StoreLineItem) => (
      <Select
        placeholder="Select Reason"
        value={record.remarks}
        disabled={disabled}
        allowClear
        style={{ width: '100%' }}
        ref={enterNav ? bindRef(record.key, 'remarks') : undefined}
        onKeyDown={enterNav ? handleEnter(record.key, 'remarks') : undefined}
        onOpenChange={enterNav ? (open: boolean) => { remarksOpenRef.current[record.key] = open; } : undefined}
        onChange={(v) => updateLine(record.key, { remarks: v })}
        options={[
          { value: 'NORMAL', label: 'Normal Issue' },
          { value: 'URGENT', label: 'Urgent Maintenance' },
          { value: 'SPECIAL', label: 'Special Replacement' },
          { value: 'ROUTINE', label: 'Routine Changeover' },
        ]}
      />
    ),
  };

  const actionColumn = {
    title: '',
    key: 'actions',
    width: 45,
    render: (_: unknown, record: StoreLineItem) => (
      <Tooltip title="Remove item">
        <Button
          type="text"
          danger
          icon={<DeleteOutlined />}
          disabled={disabled}
          onClick={() => removeLine(record.key)}
          aria-label="Remove line"
        />
      </Tooltip>
    ),
  };

  const renderReturns = (record: StoreLineItem) => {
    const split = returnQuantities(record);
    const over = split.oldItemReturnedQty > Number(record.quantity || 0);
    return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: token.marginXS }}>
      {(['scrap', 'holding'] as const).map(field => {
        const scrap = field === 'scrap';
        const key = scrap ? 'oldReturnedScrapQty' : 'oldReturnedHoldingQty';
        const label = scrap ? 'Scrap' : 'Holding';
        return <label key={field} style={{ color: scrap ? token.colorErrorText : token.colorSuccessText,
          fontSize: token.fontSizeSM, fontWeight: 600, textAlign: 'left' }}>
          {label}
          <InputNumber min={0} step={1} placeholder="0" aria-label={label + ' quantity'}
            value={split[key] || null} status={over ? 'error' : undefined}
            style={{ width: '100%', background: scrap ? token.colorErrorBg : token.colorSuccessBg,
              borderColor: scrap ? token.colorErrorBorder : token.colorSuccessBorder, fontVariantNumeric: 'tabular-nums' }}
            ref={enterNav ? bindRef(record.key, field) : undefined}
            onKeyDown={enterNav ? handleEnter(record.key, field) : undefined}
            onChange={v => updateLine(record.key, returnQuantities({ ...split, [key]: Number(v ?? 0) }))} />
        </label>;
      })}
    </div>;
  };

  const oldReturnColumn = {
    title: (
      <Tooltip title="Quantity of the old part handed back. Scrap: logged as scrap, not added to usable stock. Holding (Reusable): stocked back into the source store so it can be issued again.">
        <span>Old Returned</span>
      </Tooltip>
    ),
    key: 'oldItemReturnedQty',
    width: 230,
    render: (_: unknown, record: StoreLineItem) => renderReturns(record),
  };

  const hasMachine = mode === 'issue' && Boolean(machineId) && machineId !== 'OTHER_GENERAL';
  const positionSelector = (record: StoreLineItem) => {
    const error = positionError(record);
    return <div>
      <Select<string[]>
        mode="tags" allowClear maxTagCount="responsive" tokenSeparators={[',']}
        aria-label="Machine Position / Slot"
        placeholder="Select 1 or more positions (e.g. Bearing #1, #3)"
        value={splitPositions(record.slotLabel)} options={SLOT_POSITION_OPTIONS}
        disabled={disabled} style={{ width: '100%' }} status={error ? 'error' : undefined}
        onChange={labels => updateLine(record.key, { slotLabel: splitPositions(labels.join(',')).join(', ') })}
      />
      {error && <div role="alert" style={{ color: token.colorErrorText, fontSize: token.fontSizeSM }}>{error}</div>}
    </div>;
  };
  const slotColumn = {
    title: (
      <Tooltip title="Select one position per piece. Type a custom position and press Enter. Only the selected positions are replaced.">
        <span>Machine Position / Slot</span>
      </Tooltip>
    ),
    key: 'slotLabel',
    width: 310,
    render: (_: unknown, record: StoreLineItem) => positionSelector(record),
  };

  const desktopColumns: ColumnsType<StoreLineItem> = [
    ...(incoming ? [{
      key: 'rowNumber', title: '#', width: 52,
      render: (_: unknown, _line: StoreLineItem, index: number) =>
        <strong style={{ color: token.colorTextSecondary }}>{String(index + 1).padStart(2, '0')}</strong>,
    }] : []),
    itemColumn,
    incoming ? { title: 'Current Stock', key: 'onHand', width: 200,
      render: (_: unknown, line: StoreLineItem) => incomingStock(line) } : stockColumn,
    qtyColumn,
    ...(!incoming ? [remainingColumn] : []),
    uomColumn,
    ...(hasMachine ? [slotColumn] : []),
    ...(mode === 'issue' ? [oldReturnColumn] : []),
    remarksColumn,
    actionColumn,
  ];

  return (
    <div
      onKeyDown={
        enterNav
          ? (e) => {
              // Never let Enter in a line field submit the surrounding form.
              if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') e.preventDefault();
            }
          : undefined
      }
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
        <Space size={6} wrap>
          <AppstoreOutlined style={{ color: token.colorPrimary }} />
          <Typography.Text strong style={{ whiteSpace: 'nowrap' }}>{label}</Typography.Text>
          {divisionName ? (
            <Tag color="blue" style={{ marginLeft: 6 }}>
              Filtered by: {divisionName} ({itemOptions.length} items)
            </Tag>
          ) : (
            <Tag color="orange" style={{ marginLeft: 6 }}>
              Select Division / Store to load items
            </Tag>
          )}
        </Space>
        <Button
          type="dashed"
          icon={<PlusOutlined />}
          onClick={addLine}
          disabled={disabled || (mode === 'issue' && !divisionId && !storeId)}
        >
          Add Item Line
        </Button>
      </div>

      {(mode === 'issue' || incoming) && !disabled && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <Input aria-label="Scan item" placeholder="Scan item QR code, barcode or SKU"
            prefix={<BarcodeOutlined style={{ color: token.colorPrimary }} />}
            value={scanText} disabled={scanDisabled} onChange={event => setScanText(event.target.value)}
            onPressEnter={event => {
              event.preventDefault();
              scanItem(event.currentTarget.value);
              setScanText('');
            }} />
          <Button icon={<CameraOutlined />} disabled={scanDisabled} onClick={() => setCameraOpen(true)}>Camera</Button>
          <BarcodeScanner open={cameraOpen && !scanDisabled} onClose={() => setCameraOpen(false)}
            onScan={scanItem} title="Scan item barcode or QR code" />
        </div>
      )}

      {mode === 'issue' && !divisionId && !storeId && (
        <Alert
          type="warning"
          showIcon
          icon={<InfoCircleOutlined />}
          message="Division Scope Required"
          description="Please select a Division or Source Store above. The item catalog contains thousands of items and will automatically filter to show only items belonging to your selected division."
          style={{ marginBottom: 12 }}
        />
      )}

      {hasStockDeficit && (
        <Alert
          type="error"
          showIcon
          icon={<WarningOutlined />}
          message="Insufficient Store Inventory"
          description="One or more selected items have zero stock or the issue quantity exceeds the available stock in the store. Please adjust the quantities or replenish stock before submitting."
          style={{ marginBottom: 12 }}
        />
      )}

      {/* MOBILE RESPONSIVE CARD VIEW */}
      {isMobile ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {value.length === 0 ? (
            <div
              style={{
                padding: '24px 16px',
                textAlign: 'center',
                border: `1px dashed ${token.colorBorder}`,
                borderRadius: 8,
                color: token.colorTextSecondary,
              }}
            >
              No items added yet. Tap <strong>"Add Item Line"</strong> to select a part.
            </div>
          ) : (
            value.map((record, index) => {
              const avail = availFor(record);
              const qty = Number(record.quantity || 0);
              const rem = avail - qty;
              const isOut = !incoming && record.itemId && avail <= 0;
              const isExceeded = !incoming && record.itemId && !inOtherUnit(record) && avail > 0 && qty > avail;

              return (
                <Card
                  key={record.key}
                  size="small"
                  style={{
                    border: `1px solid ${isOut || isExceeded ? token.colorError : token.colorBorderSecondary}`,
                    borderRadius: 8,
                    background: token.colorBgContainer,
                  }}
                  styles={{ body: { padding: 12 } }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <Typography.Text strong style={{ fontSize: '13px', color: token.colorPrimary }}>
                      Line #{incoming ? String(index + 1).padStart(2, '0') : index + 1}
                    </Typography.Text>
                    <Button
                      type="text"
                      danger
                      size="small"
                      icon={<DeleteOutlined />}
                      onClick={() => removeLine(record.key)}
                    >
                      Remove
                    </Button>
                  </div>

                  <div style={{ marginBottom: 8 }}>
                    <Typography.Text type="secondary" style={{ fontSize: '11px', display: 'block', marginBottom: 2 }}>
                      Store Item
                    </Typography.Text>
                    <Select
                      className="sheet-required"
                      showSearch
                      popupMatchSelectWidth={false}
                      dropdownStyle={{ minWidth: '88vw', maxWidth: '94vw', padding: 4 }}
                      placeholder="Search item code or name..."
                      value={record.itemId}
                      style={{ width: '100%' }}
                      loading={loadingItems}
                      disabled={!divisionId && !storeId}
                      filterOption={(input, option) => {
                        const label = String(option?.searchValue || option?.label || '');
                        return label.toLowerCase().includes(input.toLowerCase());
                      }}
                      onChange={(v) => selectItem(record.key, v)}
                      ref={enterNav ? bindRef(record.key, 'item') : undefined}
                      onKeyDown={enterNav ? handleEnter(record.key, 'item') : undefined}
                      options={optionsWithCurrent(record).map((o) => ({
                        value: o.id,
                        label: itemLabel(o),
                        searchValue: `${o.itemCode} ${o.name} ${o.itemType || ''}`,
                        itemCode: o.itemCode,
                        name: o.name,
                        itemType: o.itemType,
                        availableStock: o.availableStock,
                        uomCode: o.uomCode,
                      }))}
                      optionRender={(opt) => {
                        const stock = opt.data.availableStock;
                        const isOptOut = stock !== undefined && stock <= 0;
                        const hasOptStock = stock !== undefined && stock > 0;
                        return (
                          <div style={{ padding: '6px 2px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                              <div style={{ fontSize: 13, lineHeight: 1.3, color: token.colorText }}>
                                {nameFirst ? <span style={{ fontWeight: 600 }}>{opt.data.label}</span> : <>
                                  <span style={{ fontWeight: 700, color: token.colorPrimary, marginRight: 6 }}>
                                    {opt.data.itemCode}
                                  </span>
                                  <span style={{ fontWeight: 500 }}>{opt.data.name}</span>
                                </>}
                              </div>
                              {opt.data.itemType && (
                                <Tag color={getItemTypeTagColor(opt.data.itemType)} style={{ fontSize: 9, margin: 0, flexShrink: 0 }}>
                                  {opt.data.itemType.replace(/_/g, ' ')}
                                </Tag>
                              )}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
                              {hasOptStock && (
                                <Tag color="success" style={{ margin: 0, fontSize: 10, fontWeight: 600 }}>
                                  Stock: {stock} {opt.data.uomCode || ''}
                                </Tag>
                              )}
                              {isOptOut && (
                                <Tag color="error" style={{ margin: 0, fontSize: 10 }}>
                                  Out of Stock (0)
                                </Tag>
                              )}
                            </div>
                          </div>
                        );
                      }}
                    />
                  </div>

                  {incoming && <div style={{ marginBottom: token.marginSM }}>{incomingStock(record)}</div>}
                  {!incoming && record.itemId && (
                    <div
                      style={{
                        padding: '8px 10px',
                        background: token.colorFillAlter,
                        borderRadius: 6,
                        marginBottom: 8,
                        fontSize: '12px',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span style={{ color: token.colorTextSecondary }}>Available in Store:</span>
                        <strong style={{ color: isOut ? token.colorError : token.colorSuccess }}>
                          {fmtQty(Math.max(avail, 0))} {stockUnit(record)} {isOut ? '(Out of Stock)' : ''}
                        </strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ color: token.colorTextSecondary }}>Remaining Balance:</span>
                        {isOut ? (
                          <Tag color="error" style={{ margin: 0 }}>❌ Zero Stock</Tag>
                        ) : inOtherUnit(record) ? (
                          <span>Converted to {stockUnit(record)} when posted</span>
                        ) : rem < 0 ? (
                          <Tag color="error" style={{ margin: 0, fontWeight: 600 }}>⚠️ Deficit: {Math.abs(rem)}</Tag>
                        ) : record.minimumStock !== undefined && rem < record.minimumStock ? (
                          <Tag color="warning" style={{ margin: 0 }}>⚠️ {rem} (Below Min)</Tag>
                        ) : (
                          <Tag color="success" style={{ margin: 0, fontWeight: 600 }}>✅ {rem} left</Tag>
                        )}
                      </div>
                      {(record.minimumStock !== undefined || record.maximumStock !== undefined) && (
                        <div style={{ fontSize: '11px', color: token.colorTextTertiary, marginTop: 4 }}>
                          Thresholds: Min {record.minimumStock ?? '—'} | Max {record.maximumStock ?? '—'}
                        </div>
                      )}
                      {mode === 'issue' && record.itemId && machineId && machineId !== 'OTHER_GENERAL' && partHistoryMap[record.itemId] && renderPartHistoryBadge(record.itemId)}
                    </div>
                  )}

                  <Row gutter={8} style={{ marginBottom: 8 }}>
                    <Col span={12}>
                      <Typography.Text type="secondary" style={{ fontSize: '11px', display: 'block', marginBottom: 2 }}>
                        {incoming ? (mode === 'return' ? 'Return Quantity' : 'Received Quantity') : 'Issue Quantity'}
                      </Typography.Text>
                      <InputNumber
                        min={0.01}
                        step={1}
                        className={qtyClass(record.quantity)}
                        placeholder={enterNav ? '0' : undefined}
                        status={isExceeded || isOut ? 'error' : undefined}
                        value={record.quantity}
                        ref={enterNav ? bindRef(record.key, 'qty') : undefined}
                        onKeyDown={enterNav ? handleEnter(record.key, 'qty') : undefined}
                        onChange={(v) =>
                          updateLine(record.key, {
                            quantity: enterNav && (v === null || v === undefined) ? undefined : Number(v || 0),
                          })
                        }
                        style={{ width: '100%' }}
                      />
                    </Col>
                    <Col span={12}>
                      <Typography.Text type="secondary" style={{ fontSize: '11px', display: 'block', marginBottom: 2 }}>
                        UOM
                      </Typography.Text>
                      <Select
                        placeholder="UOM"
                        value={record.uomId}
                        style={{ width: '100%' }}
                        onChange={(v) => changeUom(record.key, v)}
                        options={uomOptions.map((u) => ({ value: u.id, label: u.code || u.symbol || u.name }))}
                      />
                    </Col>
                  </Row>

                  {mode === 'issue' && <div style={{ marginBottom: token.marginXS }}>
                    <Typography.Text type="secondary">Old Returned</Typography.Text>
                    {renderReturns(record)}
                  </div>}
                  {hasMachine && (
                    <div style={{ marginBottom: 8 }}>
                      <Typography.Text type="secondary" style={{ fontSize: '11px', display: 'block', marginBottom: 2 }}>
                        Machine Position / Slot
                      </Typography.Text>
                      {positionSelector(record)}
                    </div>
                  )}
                  <div>
                    <Typography.Text type="secondary" style={{ fontSize: '11px', display: 'block', marginBottom: 2 }}>
                      Reason / Purpose
                    </Typography.Text>
                    <Select
                      placeholder="Select Reason"
                      value={record.remarks}
                      allowClear
                      style={{ width: '100%' }}
                      ref={enterNav ? bindRef(record.key, 'remarks') : undefined}
                      onKeyDown={enterNav ? handleEnter(record.key, 'remarks') : undefined}
                      onOpenChange={enterNav ? (open: boolean) => { remarksOpenRef.current[record.key] = open; } : undefined}
                      onChange={(v) => updateLine(record.key, { remarks: v })}
                      options={[
                        { value: 'NORMAL', label: 'Normal Issue' },
                        { value: 'URGENT', label: 'Urgent Maintenance' },
                        { value: 'SPECIAL', label: 'Special Replacement' },
                        { value: 'ROUTINE', label: 'Routine Changeover' },
                      ]}
                    />
                  </div>
                </Card>
              );
            })
          )}
        </div>
      ) : (
        /* DESKTOP TABLE VIEW */
        <Table
          size="middle"
          columns={desktopColumns}
          dataSource={value}
          rowKey="key"
          pagination={false}
          locale={{
            emptyText: !divisionId && !storeId
              ? 'Select a Division or Source Store first to view items.'
              : 'No items added. Click "Add Item Line" to select a part or material.',
          }}
          scroll={{ x: hasMachine ? 1400 : 1100 }}
        />
      )}

      <div className="sheet-guide-totals" style={{ marginTop: token.marginSM, color: token.colorTextSecondary }}>
        <span>Total line items: <strong style={{ color: token.colorText }}>{value.length}</strong></span>
        <span>
          Total quantity:{' '}
          <strong style={{ color: token.colorText, fontSize: token.fontSizeLG, fontWeight: 700 }}>{totals.join(' · ') || '0'}</strong>
        </span>
      </div>
    </div>
  );
};

export default StoreLineItemsEditor;
