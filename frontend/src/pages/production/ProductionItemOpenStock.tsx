import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Card,
  Tabs,
  Select,
  DatePicker,
  Input,
  InputNumber,
  Button,
  Table,
  Space,
  Tag,
  Typography,
  Row,
  Col,
  Statistic,
  Alert,
  Popconfirm,
  App,
  Badge,
  Upload,
  Tooltip,
  AutoComplete,
} from 'antd';
import {
  DatabaseOutlined,
  PlusOutlined,
  DeleteOutlined,
  SaveOutlined,
  BarChartOutlined,
  HistoryOutlined,
  SyncOutlined,
  DownloadOutlined,
  UploadOutlined,
  ThunderboltOutlined,
  CheckCircleOutlined,
  ArrowUpOutlined,
  ArrowDownOutlined,
  ClearOutlined,
  ShopOutlined,
  CalculatorOutlined,
  ApartmentOutlined,
  MinusOutlined,
  LockOutlined,
  UnlockOutlined,
  BranchesOutlined,
  PlusCircleOutlined,
  MinusCircleOutlined,
  DownCircleOutlined,
  RightCircleOutlined,
  AppstoreOutlined,
  DashboardOutlined,
  FieldNumberOutlined,
  GoldOutlined,
  InboxOutlined,
  DollarCircleOutlined,
  InfoCircleOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import './productionItemOpenStock.css';

const { Title, Text, Paragraph } = Typography;
const { Option } = Select;

// Type definitions
export interface MatrixItem {
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  uomId?: string;
  uomCode: string;
  baseUomSymbol?: string;
  primaryStock: number;
  isKg: boolean;
  weightPerPiece: number;
  convertedWeightKg: number;
  convertedPieces: number;
  convertedGross?: number;
  convertedCartons?: number;
  grossPerCarton?: number;
  packagingSize?: number;
  packagingUnit?: string;
  unitCost: number;
  totalValuation: number;
}

export interface DepartmentStockMatrixRow {
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  warehouseType: string;
  inferredDivision: string;
  divisionCode: string;
  divisionName: string;
  isFgWarehouse?: boolean;
  isNippleWarehouse?: boolean;
  summary: {
    totalItems: number;
    totalWeightKg: number;
    totalPieces: number;
    totalGross?: number;
    totalCartons?: number;
    totalValuation: number;
  };
  items: MatrixItem[];
}

/**
 * Calculates extended units (Gross, Cartons) for Spoke, Nipple and Finished Goods warehouses
 */
export function computeItemExtendedUnits(
  rec: MatrixItem,
  whCode?: string,
  whName?: string,
  inferredDiv?: string,
) {
  const code = (whCode || '').toUpperCase();
  const name = (whName || '').toLowerCase();
  const isNippleWh = code.includes('WH-002') || name.includes('nipple') || code.includes('NIP');
  const isFgWh =
    !isNippleWh &&
    (code.includes('FGDW') ||
      name.includes('dispatch') ||
      (code.includes('FG') && !code.includes('NP')) ||
      (rec.itemType === 'FINISHED_GOOD' && !name.includes('nipple')));

  const isSpokeOrNipple =
    inferredDiv === 'SPI' ||
    isNippleWh ||
    isFgWh ||
    rec.itemType === 'FINISHED_GOOD' ||
    (rec.itemCode || '').toUpperCase().includes('NP') ||
    (rec.itemCode || '').toUpperCase().includes('SPK') ||
    (rec.itemName || '').toLowerCase().includes('nipple') ||
    (rec.itemName || '').toLowerCase().includes('spoke');

  const gross =
    rec.convertedGross !== undefined
      ? rec.convertedGross
      : isSpokeOrNipple && rec.convertedPieces > 0
      ? Number((rec.convertedPieces / 144).toFixed(2))
      : 0;

  const itemPkgSize = Number(rec.packagingSize) || 0;
  const isCS =
    (rec.itemCode || '').toUpperCase().includes('011') ||
    (rec.itemCode || '').toUpperCase().includes('012') ||
    (rec.itemName || '').toUpperCase().includes('(CS)') ||
    (rec.itemName || '').toUpperCase().includes('CS');
  const grossPerCarton = rec.grossPerCarton || (itemPkgSize > 0 ? itemPkgSize : isCS ? 10.555556 : 10);

  const cartons =
    rec.convertedCartons !== undefined
      ? rec.convertedCartons
      : (isFgWh || isNippleWh || rec.itemType === 'FINISHED_GOOD' || itemPkgSize > 0) && gross > 0 && grossPerCarton > 0
      ? Number((gross / grossPerCarton).toFixed(2))
      : 0;

  return {
    isNippleWh,
    isFgWh,
    gross,
    cartons,
    grossPerCarton,
    showGross: gross > 0,
    showCartons: (isFgWh || isNippleWh || rec.itemType === 'FINISHED_GOOD' || cartons > 0) && cartons > 0,
  };
}

export interface ProductionWarehouse {
  id: string;
  warehouseCode: string;
  warehouseName?: string;
  name?: string;
  divisionId?: string;
  divisionName?: string;
  departmentId?: string;
  departmentName?: string;
}

export interface ProductionItem {
  id: string;
  itemCode: string;
  name?: string;
  itemName?: string;
  itemType: string;
  categoryName?: string;
  uomId?: string;
  baseUomId?: string;
  uomName?: string;
  uomCode?: string;
  salesUomId?: string | null;
  salesUomCode?: string | null;
  salesUom?: { id: string; code?: string; symbol?: string } | null;
  currentBalance: number;
  weightPerPiece?: number | null;
  piecesPerKg?: number | null;
  weightPerMeter?: number | null;
  finishedWeightPerMeter?: number | null;
  packagingSize?: number | null;
  packagingUnit?: string | null;
  packagingUnitName?: string | null;
  lengthPerPiece?: number | null;
  divisionId?: string | null;
  divisionName?: string | null;
  departmentId?: string | null;
  departmentName?: string | null;
  unitCost?: number;
  costPrice?: number;
}

export const isMeterUomCode = (uom?: string | null): boolean => {
  const u = String(uom || '').toUpperCase().trim();
  return u === 'M' || u === 'MTR' || u === 'METER' || u === 'METRE' || u === 'METERS' || u === 'METRES';
};

export const getMeterPackagingConfig = (it?: ProductionItem | null) => {
  const rawUnit = String(it?.packagingUnit || it?.packagingUnitName || '').trim();
  const unitLabel = rawUnit || 'Coil';
  const unitBadge = unitLabel.toUpperCase();
  const size =
    it?.packagingSize !== null && it?.packagingSize !== undefined && Number(it.packagingSize) > 0
      ? Number(it.packagingSize)
      : 0;
  return { unitLabel, unitBadge, metersPerPkg: size, hasSize: size > 0 };
};

export function getItemWeightMeta(it?: ProductionItem | null) {
  if (!it) return { mode: 'PCS' as const, rate: 0, weightUnit: 'Kg/pc', qtyUnit: 'Pcs' };
  const finWpm = it.finishedWeightPerMeter !== undefined && it.finishedWeightPerMeter !== null && Number(it.finishedWeightPerMeter) > 0
    ? Number(it.finishedWeightPerMeter)
    : null;
  const rawWpm = it.weightPerMeter !== undefined && it.weightPerMeter !== null && Number(it.weightPerMeter) > 0
    ? Number(it.weightPerMeter)
    : null;
  const effectiveWpm = finWpm ?? rawWpm;
  const hasMeter = effectiveWpm !== null && effectiveWpm > 0;
  const hasPiece = it.weightPerPiece !== undefined && it.weightPerPiece !== null && Number(it.weightPerPiece) > 0;
  const uom = (it.uomCode || '').toUpperCase();
  const divName = (it.divisionName || '').toLowerCase();

  // If item explicitly has weightPerMeter, or division is Control Cable, or UOM is M/MTR/METER
  const isMeter = hasMeter || isMeterUomCode(uom) || divName.includes('control');

  if (isMeter && (hasMeter || !hasPiece)) {
    return {
      mode: 'METER' as const,
      rate: hasMeter ? Number(effectiveWpm) : 0,
      weightUnit: 'Kg/M',
      qtyUnit: uom === 'KG' ? 'KG' : (uom || 'M'),
    };
  }

  const pcRate = hasPiece
    ? Number(it.weightPerPiece)
    : (it.piecesPerKg && Number(it.piecesPerKg) > 0 ? Number((1 / Number(it.piecesPerKg)).toFixed(6)) : 0);

  return {
    mode: 'PCS' as const,
    rate: pcRate,
    weightUnit: 'Kg/pc',
    qtyUnit: uom || 'Pcs',
  };
}

export function computeWeightAndMeters(
  qty: number,
  unitWeight: number,
  uomCode?: string,
  weightMode?: 'METER' | 'PCS'
) {
  const uom = (uomCode || '').toUpperCase();
  const isKg = uom === 'KG';
  const isMeterUom = uom === 'M' || uom === 'MTR' || uom === 'METER';

  let totalWeightKg = 0;
  let calculatedMeters: number | undefined = undefined;
  let calculatedPieces: number | undefined = undefined;

  if (isKg) {
    totalWeightKg = qty;
    if (unitWeight > 0 && weightMode === 'METER') {
      calculatedMeters = Number((qty / unitWeight).toFixed(2));
    } else if (unitWeight > 0 && weightMode === 'PCS') {
      calculatedPieces = Math.round(qty / unitWeight);
    }
  } else if (isMeterUom) {
    calculatedMeters = qty;
    totalWeightKg = unitWeight > 0 ? Number((qty * unitWeight).toFixed(4)) : 0;
  } else {
    calculatedPieces = qty;
    totalWeightKg = unitWeight > 0 ? Number((qty * unitWeight).toFixed(4)) : 0;
  }

  return { totalWeightKg, calculatedMeters, calculatedPieces };
}

export function getRateUomCode(
  line: { uomCode?: string; qtyUnitLabel?: string; salesUomCode?: string | null },
  itemObj?: ProductionItem | null
): string {
  const sales = String(
    line.salesUomCode || itemObj?.salesUomCode || itemObj?.salesUom?.code || itemObj?.salesUom?.symbol || ''
  ).trim();
  const base = String(line.uomCode || line.qtyUnitLabel || itemObj?.uomCode || '').trim();
  return (sales || base || 'PCS').toUpperCase();
}

export function computeLineTotalValue(
  line: {
    quantity: number;
    unitCost: number;
    totalWeightKg?: number;
    itemType?: string;
    itemCode?: string;
    gross?: number;
    cartons?: number;
    uomCode?: string;
    qtyUnitLabel?: string;
    salesUomCode?: string | null;
  },
  isFgWarehouseContext: boolean = false
): number {
  const isFgLine =
    isFgWarehouseContext ||
    line.itemType === 'FINISHED_GOOD' ||
    (line.itemCode || '').startsWith('SPI-FG') ||
    (line.itemCode || '').startsWith('FG-');

  const rate = Number(line.unitCost) || 0;
  if (rate <= 0) return 0;

  const rateUom = getRateUomCode(line);
  if (isMeterUomCode(rateUom) || isMeterUomCode(line.uomCode)) {
    return Math.round((Number(line.quantity) || 0) * rate);
  }

  if (isFgLine) {
    const gross = (line.gross !== undefined && Number(line.gross) > 0)
      ? Number(line.gross)
      : (line.quantity > 0 ? Number((line.quantity / 144).toFixed(2)) : 0);
    return Math.round(gross * rate);
  }

  const wt = Number(line.totalWeightKg) || 0;
  if (wt > 0) {
    return Math.round(wt * rate);
  }
  return Math.round((Number(line.quantity) || 0) * rate);
}

export interface OpenStockLine {
  key: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  uomId: string;
  uomCode: string;
  currentBalance: number;
  quantity: number; // Stock UOM quantity (KG for coils/strips, PCS for spokes, M for meters)
  cartons?: number; // Finished goods packed cartons count
  gross?: number; // Finished goods gross count
  customerId?: string; // Target customer for packed FG
  customerName?: string; // Target customer name
  socNumber?: string; // Sales Order Confirmation #
  salesOrderId?: string; // Sales Order UUID
  weightPerPiece: number; // Unit weight in Kg (per piece or per meter)
  weightPerMeter?: number; // Weight per meter in Kg/M
  weightMode?: 'METER' | 'PCS';
  weightUnitLabel?: string; // 'Kg/M' or 'Kg/pc'
  qtyUnitLabel?: string; // 'KG', 'M', or 'Pcs'
  calculatedMeters?: number; // Calculated equivalent meters: KG / weightPerMeter
  calculatedPieces?: number; // Calculated equivalent pieces: KG / weightPerPiece
  totalWeightKg: number; // Total weight in Kg
  unitCost: number; // Rate per Kg
  batchNumber?: string;
  notes?: string;
}

export interface StockAdjustmentLine {
  key: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  uomId: string;
  uomCode: string;
  systemQuantity: number;
  physicalQuantity: number;
  weightPerPiece: number;
  weightPerMeter?: number;
  weightMode?: 'METER' | 'PCS';
  weightUnitLabel?: string;
  qtyUnitLabel?: string;
  calculatedMeters?: number;
  calculatedPieces?: number;
  systemWeightKg: number;
  physicalWeightKg: number;
  unitCost: number;
  reason: string;
  notes?: string;
}

export interface HistoryRecord {
  id: string;
  transactionType: string;
  quantity: number;
  unitCost: number;
  totalCost: number;
  balanceAfter: number;
  referenceType: string;
  referenceNumber: string;
  notes: string;
  createdAt: string;
  item?: {
    id: string;
    itemCode: string;
    name?: string;
    itemName?: string;
    itemType: string;
  };
  warehouse?: {
    id: string;
    warehouseCode: string;
    warehouseName?: string;
    name?: string;
  };
  user?: {
    id: string;
    fullName: string;
  };
}

export interface StatsData {
  totalItemsCount?: number;
  totalStockQty?: number;
  totalStockValue?: number;
  byItemType?: Array<{ type: string; count: number; totalQty?: number; totalValue?: number }>;
  byWarehouse?: Array<{ warehouseId?: string; warehouseName?: string; warehouseCode?: string; totalQty?: number; totalValue?: number }>;
  adjustmentsSummary?: { totalAdjustments?: number; surplusCount?: number; shortageCount?: number; netVarianceQty?: number };
  summary?: {
    totalStockQty: number;
    totalItems: number;
    surplusCount: number;
    surplusQty: number;
    shortageCount: number;
    shortageQty: number;
    netVarianceQty: number;
  };
  itemTypes?: Array<{ type: string; count: number; qty: number; percentage: number }>;
  warehouses?: Array<{ id: string; code: string; name: string; itemCount: number; qty: number }>;
  adjustments?: { surplusCount: number; surplusQty: number; shortageCount: number; shortageQty: number };
}

const ITEM_TYPE_COLORS: Record<string, string> = {
  RAW_MATERIAL: 'purple',
  WORK_IN_PROGRESS: 'blue',
  SEMI_FINISHED: 'orange',
  FINISHED_GOOD: 'green',
};

const ITEM_TYPE_LABELS: Record<string, string> = {
  RAW_MATERIAL: 'Raw Material',
  WORK_IN_PROGRESS: 'Work In Progress',
  SEMI_FINISHED: 'Semi-Finished',
  FINISHED_GOOD: 'Finished Good',
};

const fmtNum = (num?: number | null, decimals = 2) => {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return '0';
  return Number(num).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
};

export const ProductionItemOpenStock: React.FC = () => {
  const { message } = App.useApp();
  const [activeTab, setActiveTab] = useState<string>('opening');

  // Master Data state
  const [warehouses, setWarehouses] = useState<ProductionWarehouse[]>([]);
  const [items, setItems] = useState<ProductionItem[]>([]);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>('');
  const [loadingItems, setLoadingItems] = useState(false);
  const [loadingWarehouses, setLoadingWarehouses] = useState(false);

  // Tab 1: Opening Stock Form State
  const [cutoffDate, setCutoffDate] = useState<dayjs.Dayjs>(dayjs('2026-09-30'));
  const [referenceNumber, setReferenceNumber] = useState<string>(`POS-${dayjs().format('YYYYMMDD-HHmm')}`);
  const [generalNotes, setGeneralNotes] = useState<string>('Initial cutoff floor stock balance entry');
  const [openStockLines, setOpenStockLines] = useState<OpenStockLine[]>([]);
  const [submittingOpenStock, setSubmittingOpenStock] = useState(false);
  const [filterItemType, setFilterItemType] = useState<string>('ALL');

  // Customer & Sales Order (SOC) metadata for FG Opening Stock
  const SAFETY_STOCK_CUSTOMER = {
    id: 'SAFETY_STOCK',
    name: 'Safety Stock',
    customerCode: 'SAFETY',
  };
  const [customersList, setCustomersList] = useState<Array<{ id: string; name: string; customerCode?: string }>>([
    SAFETY_STOCK_CUSTOMER,
  ]);
  const [salesOrdersList, setSalesOrdersList] = useState<Array<{ id: string; orderNumber: string; customerId?: string; customerName?: string }>>([]);
  const [loadingCustOrders, setLoadingCustOrders] = useState(false);

  // Tab 2: Stock Adjustment State
  const [adjWarehouseId, setAdjWarehouseId] = useState<string>('');
  const [adjDate, setAdjDate] = useState<dayjs.Dayjs>(dayjs());
  const [adjReferenceNumber, setAdjReferenceNumber] = useState<string>(`PSA-${dayjs().format('YYYYMMDD-HHmm')}`);
  const [adjDefaultReason, setAdjDefaultReason] = useState<string>('PHYSICAL_COUNT_DISCREPANCY');
  const [adjGeneralNotes, setAdjGeneralNotes] = useState<string>('Floor physical verification adjustment');
  const [adjLines, setAdjLines] = useState<StockAdjustmentLine[]>([]);
  const [submittingAdj, setSubmittingAdj] = useState(false);

  // Tab 3: Stats & Analytics State
  const [stats, setStats] = useState<StatsData | null>(null);

  // Tab 4: History State
  const [historyRecords, setHistoryRecords] = useState<HistoryRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyFilterType, setHistoryFilterType] = useState<string>('ALL');
  const [historyWarehouseId, setHistoryWarehouseId] = useState<string>('ALL');
  const [historySearch, setHistorySearch] = useState<string>('');

  // Tab 5: Department Stock Matrix & Hierarchy State (defaults to DIV-SPD: Spoke Division)
  const DEFAULT_MATRIX_DIVISION = 'd1000000-0000-0000-0000-000000000001';
  const [matrixData, setMatrixData] = useState<DepartmentStockMatrixRow[]>([]);
  const [loadingMatrix, setLoadingMatrix] = useState(false);
  const [matrixDivision, setMatrixDivision] = useState<string>(() => {
    return localStorage.getItem('pwi_prod_matrix_selected_div') || DEFAULT_MATRIX_DIVISION;
  });
  const [matrixSearch, setMatrixSearch] = useState<string>('');
  const [expandedWhKeys, setExpandedWhKeys] = useState<string[]>([]);
  const [isReorderMode, setIsReorderMode] = useState<boolean>(false);

  // 1. Load Production Warehouses on Mount
  const loadWarehouses = useCallback(async () => {
    setLoadingWarehouses(true);
    try {
      const res = await apiService.get<{ success: boolean; data: ProductionWarehouse[] }>('/production/open-stock/warehouses');
      if (res && res.data) {
        setWarehouses(res.data);
        if (res.data.length > 0) {
          setSelectedWarehouseId((prev) => prev || res.data[0].id);
          setAdjWarehouseId((prev) => prev || res.data[0].id);
        }
      }
    } catch (err: any) {
      message.error(err?.message || 'Failed to load production floor warehouses');
    } finally {
      setLoadingWarehouses(false);
    }
  }, [message]);

  // 2. Load Items for Selected Warehouse
  const loadItems = useCallback(async (warehouseId?: string, onlyInWarehouse = false) => {
    setLoadingItems(true);
    try {
      const params: any = {};
      if (warehouseId) params.warehouseId = warehouseId;
      if (warehouseId && onlyInWarehouse) params.onlyInWarehouse = 'true';
      const res = await apiService.get<{ success: boolean; data: ProductionItem[] }>('/production/open-stock/items', params);
      if (res && res.data) {
        setItems(res.data);
      }
    } catch (err: any) {
      message.error(err?.message || 'Failed to load production items');
    } finally {
      setLoadingItems(false);
    }
  }, [message]);

  // 3. Load Stats
  const loadStats = useCallback(async (warehouseId?: string) => {
    try {
      const params: any = {};
      if (warehouseId) params.warehouseId = warehouseId;
      const res = await apiService.get<{ success: boolean; data: StatsData }>('/production/open-stock/stats', params);
      if (res && res.data) {
        setStats(res.data);
      }
    } catch (err: any) {
      console.error('Failed to load stats:', err);
    }
  }, []);

  // 4. Load History (defaults to ALL warehouses so records are never hidden)
  const loadHistory = useCallback(async (warehouseId?: string) => {
    setLoadingHistory(true);
    try {
      const params: any = { limit: 100 };
      if (warehouseId && warehouseId !== 'ALL') params.warehouseId = warehouseId;
      const res = await apiService.get<{ success: boolean; data: HistoryRecord[]; total: number }>('/production/open-stock/history', params);
      if (res && res.data) {
        setHistoryRecords(res.data);
      }
    } catch (err: any) {
      console.error('Failed to load history:', err);
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  // 5. Load Department Stock Matrix (Tab 5)
  const loadMatrix = useCallback(async (divId?: string, search?: string) => {
    setLoadingMatrix(true);
    try {
      const params: any = {};
      if (divId && divId !== 'ALL') params.divisionId = divId;
      if (search && search.trim()) params.search = search.trim();

      const res = await apiService.get<{ success: boolean; data: DepartmentStockMatrixRow[] }>(
        '/production/open-stock/matrix',
        params,
      );
      if (res && res.data) {
        let rows = res.data;

        // Apply saved custom order if present
        const storageKey = `pwi_prod_matrix_wh_order_${divId || 'ALL'}`;
        const savedOrderJson = localStorage.getItem(storageKey);
        if (savedOrderJson) {
          try {
            const savedOrder: string[] = JSON.parse(savedOrderJson);
            if (Array.isArray(savedOrder) && savedOrder.length > 0) {
              const orderMap = new Map<string, number>();
              savedOrder.forEach((id, idx) => orderMap.set(id, idx));
              rows = [...rows].sort((a, b) => {
                const posA = orderMap.has(a.warehouseId) ? orderMap.get(a.warehouseId)! : 9999;
                const posB = orderMap.has(b.warehouseId) ? orderMap.get(b.warehouseId)! : 9999;
                return posA - posB;
              });
            }
          } catch {
            // fallback
          }
        }
        setMatrixData(rows);
      }
    } catch (err: any) {
      console.error('Failed to load department stock matrix:', err);
    } finally {
      setLoadingMatrix(false);
    }
  }, []);

  const handleMoveWarehouse = (index: number, direction: 'UP' | 'DOWN') => {
    const targetIdx = direction === 'UP' ? index - 1 : index + 1;
    if (targetIdx < 0 || targetIdx >= matrixData.length) return;

    const newRows = [...matrixData];
    const temp = newRows[index];
    newRows[index] = newRows[targetIdx];
    newRows[targetIdx] = temp;

    setMatrixData(newRows);
  };

  const handleSaveCustomOrder = () => {
    const storageKey = `pwi_prod_matrix_wh_order_${matrixDivision || 'ALL'}`;
    const order = matrixData.map((r) => r.warehouseId);
    localStorage.setItem(storageKey, JSON.stringify(order));
    setIsReorderMode(false);
    message.success('Custom department arrangement saved permanently for this division!');
  };

  const handleResetOrder = () => {
    const storageKey = `pwi_prod_matrix_wh_order_${matrixDivision || 'ALL'}`;
    localStorage.removeItem(storageKey);
    loadMatrix(matrixDivision, matrixSearch);
    message.info('Department arrangement reset to default code sequence.');
  };

  const handleToggleExpandWh = (warehouseId: string) => {
    setExpandedWhKeys((prev) =>
      prev.includes(warehouseId) ? prev.filter((k) => k !== warehouseId) : [...prev, warehouseId],
    );
  };

  const handleExpandAllWh = () => {
    setExpandedWhKeys(matrixData.map((r) => r.warehouseId));
  };

  const handleCollapseAllWh = () => {
    setExpandedWhKeys([]);
  };

  useEffect(() => {
    loadWarehouses();
  }, [loadWarehouses]);

  // Load Customers & Sales Orders for FG Dispatch Opening Stock
  useEffect(() => {
    let isMounted = true;
    (async () => {
      setLoadingCustOrders(true);
      try {
        const [custRes, soRes]: [any, any] = await Promise.all([
          apiService.get('/customer/customers', { status: 'ACTIVE', page: 1, limit: 500 }).catch(() => null),
          apiService.get('/sales/orders', { limit: 500 }).catch(() => null),
        ]);
        if (!isMounted) return;
        if (custRes) {
          const cArr = Array.isArray(custRes?.data) ? custRes.data : Array.isArray(custRes) ? custRes : [];
          const list = [
            SAFETY_STOCK_CUSTOMER,
            ...cArr
              .map((c: any) => ({
                id: c.id,
                name: c.name || c.customerName || '',
                customerCode: c.customerCode || c.code || '',
              }))
              .filter((c: any) => c.name && c.id !== 'SAFETY_STOCK' && !c.name.toLowerCase().includes('safety stock')),
          ];
          setCustomersList(list);
        }
        if (soRes) {
          const sArr = Array.isArray(soRes?.data) ? soRes.data : Array.isArray(soRes) ? soRes : [];
          const list = sArr
            .map((s: any) => ({
              id: s.id,
              orderNumber: s.orderNumber || s.soNumber || '',
              customerId: s.customerId || s.customer?.id || '',
              customerName: s.customerName || s.customer?.name || '',
            }))
            .filter((s: any) => s.orderNumber);
          setSalesOrdersList(list);
        }
      } catch (err) {
        console.warn('Failed to load customers/orders for open stock:', err);
      } finally {
        if (isMounted) setLoadingCustOrders(false);
      }
    })();
    return () => {
      isMounted = false;
    };
  }, []);

  // The warehouse whose inventory balances govern the active screen
  const currentActiveWarehouseId = useMemo(() => {
    if (activeTab === 'adjustment') return adjWarehouseId || selectedWarehouseId;
    return selectedWarehouseId;
  }, [activeTab, adjWarehouseId, selectedWarehouseId]);

  // Floor verification (Tab 2) only lists items that belong to the selected warehouse.
  const restrictItemsToWarehouse = activeTab === 'adjustment';

  useEffect(() => {
    if (currentActiveWarehouseId) {
      loadItems(currentActiveWarehouseId, restrictItemsToWarehouse);
    }
  }, [currentActiveWarehouseId, restrictItemsToWarehouse, loadItems]);

  // Live book stock for one (item, warehouse) pair, straight from inventory balances.
  const fetchLiveBalance = useCallback(async (itemId: string, warehouseId: string): Promise<number | null> => {
    try {
      const res = await apiService.get<{ success: boolean; data: { onHand: number } }>(
        '/production/open-stock/balance',
        { itemId, warehouseId },
      );
      return res?.data ? Number(res.data.onHand) || 0 : null;
    } catch (err) {
      console.warn('Failed to fetch live balance:', err);
      return null;
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'analytics') {
      loadStats(selectedWarehouseId);
    } else if (activeTab === 'history') {
      loadHistory(historyWarehouseId);
    } else if (activeTab === 'matrix') {
      loadMatrix(matrixDivision, matrixSearch);
    }
  }, [activeTab, selectedWarehouseId, historyWarehouseId, loadStats, loadHistory, loadMatrix, matrixDivision, matrixSearch]);

  // Helper map for fast item lookup
  const itemsMap = useMemo(() => {
    const map = new Map<string, ProductionItem>();
    items.forEach((it) => map.set(it.id, it));
    return map;
  }, [items]);

  const selectedWh = useMemo(() => {
    return warehouses.find((w) => w.id === selectedWarehouseId);
  }, [warehouses, selectedWarehouseId]);

  const adjWh = useMemo(() => {
    return warehouses.find((w) => w.id === (adjWarehouseId || selectedWarehouseId));
  }, [warehouses, adjWarehouseId, selectedWarehouseId]);

  // Determine if active warehouse belongs to Control Cable Division or Spoke Division
  const isCcdDivision = useMemo(() => {
    const wh = activeTab === 'adjustment' ? adjWh : selectedWh;
    if (!wh) return false;
    const code = (wh.warehouseCode || (wh as any).code || '').toUpperCase();
    const name = (wh.warehouseName || (wh as any).name || '').toUpperCase();
    const div = (wh.divisionName || (wh as any).division?.name || '').toUpperCase();
    return code.startsWith('CCD') || name.includes('CONTROL CABLE') || div.includes('CONTROL CABLE');
  }, [activeTab, adjWh, selectedWh]);

  const isSpokeDivision = useMemo(() => {
    const wh = activeTab === 'adjustment' ? adjWh : selectedWh;
    if (!wh) return false;
    const code = (wh.warehouseCode || (wh as any).code || '').toUpperCase();
    const name = (wh.warehouseName || (wh as any).name || '').toUpperCase();
    const div = (wh.divisionName || (wh as any).division?.name || '').toUpperCase();
    return code.startsWith('SPI') || name.includes('SPOKE') || div.includes('SPOKE');
  }, [activeTab, adjWh, selectedWh]);

  // Determine if active warehouse is Finished Goods / Dispatch Warehouse
  const isFgWarehouse = useMemo(() => {
    const wh = activeTab === 'adjustment' ? adjWh : selectedWh;
    if (!wh) return false;
    const code = (wh.warehouseCode || (wh as any).code || '').toUpperCase();
    const name = (wh.warehouseName || (wh as any).name || '').toLowerCase();
    const isNippleWh = code.includes('WH-002') || name.includes('nipple') || code.includes('NIP');
    return (
      !isNippleWh &&
      (code.includes('FGDW') ||
        code.includes('DISPATCH') ||
        name.includes('dispatch') ||
        (code.includes('FG') && !code.includes('NP')))
    );
  }, [activeTab, adjWh, selectedWh]);

  // Auto-sync system balances and weights for adjustment lines if items finish loading or warehouse changes
  useEffect(() => {
    if (items.length > 0) {
      setAdjLines((prev) => {
        if (!prev || prev.length === 0) return prev;
        let changed = false;
        const updatedLines = prev.map((line) => {
          if (!line.itemId) return line;
          const it = itemsMap.get(line.itemId);
          if (it) {
            const meta = getItemWeightMeta(it);
            const lineWt = line.weightPerPiece > 0 ? line.weightPerPiece : meta.rate;
            const uom = line.uomCode || it.uomCode || meta.qtyUnit;
            const sysQty = it.currentBalance ?? 0;
            const mode = line.weightMode || meta.mode;
            const { totalWeightKg: sysWt, calculatedMeters: sysMeters, calculatedPieces: sysPieces } = computeWeightAndMeters(sysQty, lineWt, uom, mode);
            const wasAtOldSys = line.physicalQuantity === line.systemQuantity || (line.physicalQuantity === 0 && line.systemQuantity === 0);
            const physQty = wasAtOldSys ? sysQty : line.physicalQuantity;
            const { totalWeightKg: physWt, calculatedMeters: physMeters, calculatedPieces: physPieces } = computeWeightAndMeters(physQty, lineWt, uom, mode);

            if (line.systemQuantity !== sysQty || (!line.weightPerPiece && meta.rate > 0) || !line.weightMode || line.systemWeightKg !== sysWt) {
              changed = true;
              return {
                ...line,
                systemQuantity: sysQty,
                systemWeightKg: sysWt,
                physicalQuantity: physQty,
                physicalWeightKg: physWt,
                weightPerPiece: lineWt,
                weightPerMeter: it.weightPerMeter ? Number(it.weightPerMeter) : undefined,
                weightMode: mode,
                weightUnitLabel: meta.weightUnit,
                qtyUnitLabel: uom,
                calculatedMeters: physMeters ?? sysMeters,
                calculatedPieces: physPieces ?? sysPieces,
              };
            }
          }
          return line;
        });
        return changed ? updatedLines : prev;
      });
    }
  }, [items, itemsMap]);

  // Auto-sync item weights if lines are present and items finish loading
  useEffect(() => {
    if (items.length > 0 && openStockLines.length > 0) {
      let changed = false;
      const updatedLines = openStockLines.map((line) => {
        if (!line.itemId) return line;
        const it = itemsMap.get(line.itemId);
        if (it) {
          const meta = getItemWeightMeta(it);
          if (meta.rate > 0 && (!line.weightPerPiece || line.weightPerPiece === 0 || !line.weightMode || !line.calculatedMeters)) {
            changed = true;
            const wt = line.weightPerPiece > 0 ? line.weightPerPiece : meta.rate;
            const uom = line.uomCode || it.uomCode || meta.qtyUnit;
            const mode = line.weightMode || meta.mode;
            const { totalWeightKg, calculatedMeters, calculatedPieces } = computeWeightAndMeters(line.quantity || 0, wt, uom, mode);
            return {
              ...line,
              weightPerPiece: wt,
              weightPerMeter: it.weightPerMeter ? Number(it.weightPerMeter) : undefined,
              weightMode: mode,
              weightUnitLabel: meta.weightUnit,
              qtyUnitLabel: uom,
              totalWeightKg,
              calculatedMeters,
              calculatedPieces,
            };
          }
        }
        return line;
      });
      if (changed) {
        setOpenStockLines(updatedLines);
      }
    }
  }, [items, itemsMap]);

  // -------------------------------------------------------------------------
  // Tab 1 Actions: Opening Stock
  // -------------------------------------------------------------------------
  const handleAddLine = () => {
    const newLine: OpenStockLine = {
      key: `line-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      itemId: '',
      itemCode: '',
      itemName: '',
      itemType: filterItemType !== 'ALL' ? filterItemType : '',
      uomId: '',
      uomCode: 'KG',
      currentBalance: 0,
      quantity: 0,
      weightPerPiece: 0,
      weightMode: isCcdDivision ? 'METER' : 'PCS',
      weightUnitLabel: isCcdDivision ? 'Kg/M' : 'Kg/pc',
      qtyUnitLabel: 'KG',
      totalWeightKg: 0,
      unitCost: 0,
      batchNumber: `BAT-${dayjs().format('YYMM')}`,
      notes: '',
    };
    setOpenStockLines((prev) => [...prev, newLine]);
  };

  const handleAutoPopulateFloorItems = () => {
    if (items.length === 0) {
      message.warning('No production items found for this department/division.');
      return;
    }
    const populatedLines: OpenStockLine[] = items.map((it) => {
      const itemName = it.itemName || it.name || it.itemCode;
      const meta = getItemWeightMeta(it);
      const uom = it.uomCode || (it as any).baseUom?.code || (it as any).baseUom?.symbol || meta.qtyUnit;
      const cost = it.unitCost ?? (it as any).costPrice ?? 0;
      const unitWeight = meta.rate;
      const qty = it.currentBalance > 0 ? it.currentBalance : 0;
      const { totalWeightKg, calculatedMeters, calculatedPieces } = computeWeightAndMeters(qty, unitWeight, uom, meta.mode);

      return {
        key: `auto-${it.id}-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
        itemId: it.id,
        itemCode: it.itemCode,
        itemName: itemName,
        itemType: it.itemType,
        uomId: it.uomId || it.baseUomId || '',
        uomCode: uom,
        currentBalance: it.currentBalance || 0,
        quantity: qty,
        weightPerPiece: unitWeight,
        weightPerMeter: it.weightPerMeter ? Number(it.weightPerMeter) : undefined,
        weightMode: meta.mode,
        weightUnitLabel: meta.weightUnit,
        qtyUnitLabel: uom,
        calculatedMeters,
        calculatedPieces,
        totalWeightKg,
        unitCost: cost,
        batchNumber: `OPN-${dayjs().format('YYMM')}`,
        notes: 'Cutoff balance 30th date',
      };
    });
    setOpenStockLines(populatedLines);
    message.success(`Loaded ${populatedLines.length} production items with names & weight rates!`);
  };

  const handleUpdateLine = (key: string, field: keyof OpenStockLine, value: any) => {
    setOpenStockLines((prev) =>
      prev.map((line) => {
        if (line.key !== key) return line;

        let updated = { ...line };

        if (field === 'itemId') {
          const selected = itemsMap.get(value);
          if (selected) {
            const itemName = selected.itemName || selected.name || selected.itemCode;
            const meta = getItemWeightMeta(selected);
            const uom = selected.uomCode || (selected as any).baseUom?.code || (selected as any).baseUom?.symbol || meta.qtyUnit;
            const cost = selected.unitCost ?? (selected as any).costPrice ?? 0;
            const unitWeight = meta.rate;
            const qty = line.quantity || 0;
            const { totalWeightKg, calculatedMeters, calculatedPieces } = computeWeightAndMeters(qty, unitWeight, uom, meta.mode);

            updated = {
              ...line,
              itemId: selected.id,
              itemCode: selected.itemCode,
              itemName: itemName,
              itemType: selected.itemType,
              uomId: selected.uomId || selected.baseUomId || '',
              uomCode: uom,
              currentBalance: selected.currentBalance || 0,
              weightPerPiece: unitWeight,
              weightPerMeter: selected.weightPerMeter ? Number(selected.weightPerMeter) : undefined,
              weightMode: meta.mode,
              weightUnitLabel: meta.weightUnit,
              qtyUnitLabel: uom,
              calculatedMeters,
              calculatedPieces,
              totalWeightKg,
              unitCost: cost,
            };
          }
        } else if (field === 'cartons') {
          const newCartons = Number(value) || 0;
          const itemObj = itemsMap.get(line.itemId);
          const meta = getItemWeightMeta(itemObj);
          const uom = line.qtyUnitLabel || line.uomCode || itemObj?.uomCode || meta.qtyUnit || 'PCS';
          const effectiveWt = line.weightPerPiece > 0 ? line.weightPerPiece : meta.rate;

          if (isMeterUomCode(uom)) {
            const { metersPerPkg } = getMeterPackagingConfig(itemObj);
            if (metersPerPkg > 0) {
              const newQtyMeters = Math.round(newCartons * metersPerPkg * 100) / 100;
              const { totalWeightKg, calculatedMeters, calculatedPieces } = computeWeightAndMeters(newQtyMeters, effectiveWt, line.uomCode, line.weightMode || meta.mode);
              updated = {
                ...line,
                cartons: newCartons,
                gross: undefined,
                quantity: newQtyMeters,
                totalWeightKg,
                calculatedMeters,
                calculatedPieces,
              };
            } else {
              updated = { ...line, cartons: newCartons, gross: undefined };
            }
          } else {
            const isCS = (line.itemCode || '').toUpperCase().includes('011') || (line.itemCode || '').toUpperCase().includes('012') || (line.itemName || '').toUpperCase().includes('CS');
            const grossPerCarton = isCS ? 10.555556 : 10;
            const newGross = Number((newCartons * grossPerCarton).toFixed(2));
            const newQtyPcs = Math.round(newGross * 144);
            const { totalWeightKg, calculatedMeters, calculatedPieces } = computeWeightAndMeters(newQtyPcs, effectiveWt, line.uomCode, line.weightMode || meta.mode);
            updated = {
              ...line,
              cartons: newCartons,
              gross: newGross,
              quantity: newQtyPcs,
              totalWeightKg,
              calculatedMeters,
              calculatedPieces,
            };
          }
        } else if (field === 'gross') {
          const newGross = Number(value) || 0;
          const isCS = (line.itemCode || '').toUpperCase().includes('011') || (line.itemCode || '').toUpperCase().includes('012') || (line.itemName || '').toUpperCase().includes('CS');
          const grossPerCarton = isCS ? 10.555556 : 10;
          const newCartons = Number((newGross / grossPerCarton).toFixed(2));
          const newQtyPcs = Math.round(newGross * 144);
          const meta = getItemWeightMeta(itemsMap.get(line.itemId));
          const effectiveWt = line.weightPerPiece > 0 ? line.weightPerPiece : meta.rate;
          const { totalWeightKg, calculatedMeters, calculatedPieces } = computeWeightAndMeters(newQtyPcs, effectiveWt, line.uomCode, line.weightMode || meta.mode);
          updated = {
            ...line,
            gross: newGross,
            cartons: newCartons,
            quantity: newQtyPcs,
            totalWeightKg,
            calculatedMeters,
            calculatedPieces,
          };
        } else if (field === 'quantity') {
          const newQty = Number(value) || 0;
          const itemObj = itemsMap.get(line.itemId);
          const meta = getItemWeightMeta(itemObj);
          const uom = line.qtyUnitLabel || line.uomCode || itemObj?.uomCode || meta.qtyUnit || 'PCS';
          const effectiveWt = line.weightPerPiece > 0 ? line.weightPerPiece : meta.rate;
          const { totalWeightKg, calculatedMeters, calculatedPieces } = computeWeightAndMeters(newQty, effectiveWt, line.uomCode, line.weightMode || meta.mode);
          const isFgLine = isFgWarehouse || line.itemType === 'FINISHED_GOOD' || (line.itemCode || '').startsWith('SPI-FG');
          let extraSync: Record<string, any> = {};
          if (isMeterUomCode(uom)) {
            const { metersPerPkg } = getMeterPackagingConfig(itemObj);
            if (metersPerPkg > 0) {
              const packedUnits = Number((newQty / metersPerPkg).toFixed(2));
              extraSync = { gross: undefined, cartons: packedUnits };
            } else {
              extraSync = { gross: undefined };
            }
          } else if (isFgLine) {
            const isCS = (line.itemCode || '').toUpperCase().includes('011') || (line.itemCode || '').toUpperCase().includes('012') || (line.itemName || '').toUpperCase().includes('CS');
            const grossPerCarton = isCS ? 10.555556 : 10;
            const gross = Number((newQty / 144).toFixed(2));
            const cartons = Number((gross / grossPerCarton).toFixed(2));
            extraSync = { gross, cartons };
          }
          updated = { ...line, quantity: newQty, totalWeightKg, calculatedMeters, calculatedPieces, ...extraSync };
        } else if (field === 'weightPerPiece') {
          const newWeight = Number(value) || 0;
          const meta = getItemWeightMeta(itemsMap.get(line.itemId));
          const { totalWeightKg, calculatedMeters, calculatedPieces } = computeWeightAndMeters(line.quantity || 0, newWeight, line.uomCode, line.weightMode || meta.mode);
          updated = { ...line, weightPerPiece: newWeight, totalWeightKg, calculatedMeters, calculatedPieces };
        } else {
          updated = { ...line, [field]: value };
        }

        return updated;
      })
    );
  };

  const handleDeleteLine = (key: string) => {
    setOpenStockLines((prev) => prev.filter((line) => line.key !== key));
  };

  const handleClearAllLines = () => {
    setOpenStockLines([]);
    message.info('All lines cleared.');
  };

  // CSV Template Download with Customer, SOC & Cartons
  const handleDownloadTemplate = () => {
    const headers = [
      'ItemCode',
      'ItemName',
      'ItemType',
      'Customer',
      'SOCNumber',
      'PackedCartons',
      'OpeningQuantityPcs',
      'UOM',
      'PerPieceWeightKg',
      'TotalWeightKg',
      'RatePerKg',
      'BatchNumber',
      'Notes',
    ];
    const sampleCustomer = customersList[0]?.name || 'Atlas Honda Limited';
    const sampleSoc = salesOrdersList[0]?.orderNumber || 'SOC-2026-5810';

    const sampleRows = items.slice(0, 15).map((it, idx) => {
      const name = it.itemName || it.name || it.itemCode;
      const meta = getItemWeightMeta(it);
      const uom = it.uomCode || (it as any).baseUom?.code || meta.qtyUnit;
      const cost = it.unitCost ?? (it as any).costPrice ?? 950;
      const wt = meta.rate;
      const isFg = isFgWarehouse || it.itemType === 'FINISHED_GOOD' || (it.itemCode || '').startsWith('SPI-FG');
      const isCS = (it.itemCode || '').toUpperCase().includes('011') || (it.itemCode || '').toUpperCase().includes('012') || name.toUpperCase().includes('CS');
      const grossPerCarton = isCS ? 10.555556 : 10;
      const sampleCartons = isFg ? 10 : '';
      const sampleQty = isFg ? Math.round(10 * grossPerCarton * 144) : (it.currentBalance || 14400);
      const totWt = wt > 0 ? (sampleQty * wt).toFixed(4) : (uom.toUpperCase() === 'KG' ? sampleQty : 0);
      const custVal = isFg ? (customersList[idx % Math.max(1, customersList.length)]?.name || sampleCustomer) : '';
      const socVal = isFg ? (salesOrdersList[idx % Math.max(1, salesOrdersList.length)]?.orderNumber || sampleSoc) : '';

      return [
        `"${it.itemCode}"`,
        `"${name.replace(/"/g, '""')}"`,
        `"${it.itemType}"`,
        `"${custVal}"`,
        `"${socVal}"`,
        sampleCartons,
        sampleQty,
        `"${uom}"`,
        wt,
        totWt,
        cost,
        `"BAT-2610"`,
        `"Floor opening stock balance"`,
      ];
    });

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...sampleRows.map((e) => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `production_open_stock_template_${dayjs().format('YYYYMMDD')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    message.success('CSV Template with Customer, SOC & Cartons downloaded!');
  };

  // CSV Import with Customer, SOC, Cartons & Robust Header Mapping
  const handleCsvUpload = (file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const text = e.target?.result as string;
        if (!text) return;
        const rows = text.split('\n').map((r) => r.trim()).filter((r) => r.length > 0);
        if (rows.length < 2) {
          message.warning('CSV file is empty or missing headers.');
          return;
        }

        const headerRow = rows[0]
          .split(',')
          .map((h) => h.replace(/^"|"$/g, '').trim().toLowerCase().replace(/[\s_\-#]/g, ''));

        const findColIdx = (keywords: string[]) => {
          return headerRow.findIndex((h) => keywords.some((k) => h.includes(k)));
        };

        const colItemCode = findColIdx(['itemcode', 'code']);
        const colCust = findColIdx(['customer', 'client']);
        const colSoc = findColIdx(['soc', 'salesorder', 'ordernumber', 'order']);
        const colCartons = findColIdx(['packedcarton', 'carton', 'ctn']);
        const colQty = findColIdx(['openingquantity', 'quantity', 'qty', 'pcs', 'pieces']);
        const colWt = findColIdx(['perpieceweight', 'unitweight', 'weightperpiece', 'perunitwt']);
        const colRate = findColIdx(['rate', 'cost', 'unitcost', 'price']);
        const colBatch = findColIdx(['batch', 'lot']);
        const colNotes = findColIdx(['note', 'remark']);

        const isNewFormat = colCust !== -1 || colSoc !== -1 || colCartons !== -1;

        const newLines: OpenStockLine[] = [];
        for (let i = 1; i < rows.length; i++) {
          const rowText = rows[i];
          const cols: string[] = [];
          let currentCell = '';
          let inQuotes = false;
          for (let c = 0; c < rowText.length; c++) {
            const char = rowText[c];
            if (char === '"') {
              inQuotes = !inQuotes;
            } else if (char === ',' && !inQuotes) {
              cols.push(currentCell.trim());
              currentCell = '';
            } else {
              currentCell += char;
            }
          }
          cols.push(currentCell.trim());

          if (cols.length >= 2) {
            const getVal = (idx: number, fallbackIdx: number) => {
              const actualIdx = idx !== -1 ? idx : fallbackIdx;
              if (actualIdx >= 0 && actualIdx < cols.length) {
                return cols[actualIdx].replace(/^"|"$/g, '').trim();
              }
              return '';
            };

            const itemCode = getVal(colItemCode, 0);
            if (!itemCode) continue;

            const matchingItem = items.find((it) => it.itemCode.toLowerCase() === itemCode.toLowerCase());
            if (!matchingItem) continue;

            const rawCust = isNewFormat ? getVal(colCust, -1) : '';
            const rawSoc = isNewFormat ? getVal(colSoc, -1) : '';
            const rawCartons = isNewFormat ? getVal(colCartons, -1) : '';
            const rawQty = getVal(colQty, isNewFormat ? 6 : 4);
            const rawWt = getVal(colWt, isNewFormat ? 8 : 5);
            const rawRate = getVal(colRate, isNewFormat ? 10 : 7);
            const rawBatch = getVal(colBatch, isNewFormat ? 11 : 8);
            const rawNotes = getVal(colNotes, isNewFormat ? 12 : 9);

            const meta = getItemWeightMeta(matchingItem);
            const wtPerUnit = rawWt !== '' ? parseFloat(rawWt) : meta.rate;
            const rate = rawRate !== '' ? parseFloat(rawRate) : (matchingItem.unitCost ?? (matchingItem as any)?.costPrice ?? 0);
            const batch = rawBatch || '';
            const notes = rawNotes || '';

            let matchedCustId: string | undefined = undefined;
            let matchedCustName: string | undefined = rawCust || undefined;
            if (rawCust) {
              const cust = customersList.find((c) =>
                c.name.toLowerCase() === rawCust.toLowerCase() ||
                (c.customerCode && c.customerCode.toLowerCase() === rawCust.toLowerCase()) ||
                c.id === rawCust
              );
              if (cust) {
                matchedCustId = cust.id;
                matchedCustName = cust.name;
              } else if (rawCust.toLowerCase().includes('safety')) {
                matchedCustId = 'SAFETY_STOCK';
                matchedCustName = 'Safety Stock';
              }
            }

            let matchedSocId: string | undefined = undefined;
            let matchedSocNum: string | undefined = rawSoc || undefined;
            if (rawSoc) {
              const so = salesOrdersList.find((s) =>
                s.orderNumber.toLowerCase() === rawSoc.toLowerCase() ||
                s.id === rawSoc
              );
              if (so) {
                matchedSocId = so.id;
                matchedSocNum = so.orderNumber;
                if (!matchedCustId && so.customerId) {
                  matchedCustId = so.customerId;
                  matchedCustName = so.customerName;
                }
              }
            }

            const isCS = (matchingItem.itemCode || '').toUpperCase().includes('011') || (matchingItem.itemCode || '').toUpperCase().includes('012') || (matchingItem.itemName || '').toUpperCase().includes('CS');
            const grossPerCarton = isCS ? 10.555556 : 10;
            let parsedCartons = rawCartons !== '' ? parseFloat(rawCartons) : undefined;
            let parsedQty = rawQty !== '' ? parseFloat(rawQty) : 0;

            if (parsedCartons !== undefined && parsedCartons > 0 && parsedQty === 0) {
              parsedQty = Math.round(parsedCartons * grossPerCarton * 144);
            } else if (parsedQty > 0 && (parsedCartons === undefined || isNaN(parsedCartons))) {
              parsedCartons = Number((parsedQty / (grossPerCarton * 144)).toFixed(2));
            }

            const parsedGross = parsedQty > 0 ? Number((parsedQty / 144).toFixed(2)) : (parsedCartons ? Number((parsedCartons * grossPerCarton).toFixed(2)) : undefined);

            const itemName = matchingItem.itemName || matchingItem.name || matchingItem.itemCode;
            const uom = matchingItem.uomCode || (matchingItem as any).baseUom?.code || meta.qtyUnit;
            const totalWeightKg = wtPerUnit > 0
              ? Number((parsedQty * wtPerUnit).toFixed(4))
              : (uom.toUpperCase() === 'KG' ? parsedQty : 0);

            newLines.push({
              key: `csv-${matchingItem.id}-${Date.now()}-${i}`,
              itemId: matchingItem.id,
              itemCode: matchingItem.itemCode,
              itemName: itemName,
              itemType: matchingItem.itemType,
              customerId: matchedCustId,
              customerName: matchedCustName,
              socNumber: matchedSocNum,
              salesOrderId: matchedSocId,
              cartons: parsedCartons,
              gross: parsedGross,
              uomId: matchingItem.uomId || matchingItem.baseUomId || '',
              uomCode: uom,
              currentBalance: matchingItem.currentBalance || 0,
              quantity: parsedQty,
              weightPerPiece: wtPerUnit,
              weightPerMeter: matchingItem.weightPerMeter ? Number(matchingItem.weightPerMeter) : undefined,
              weightMode: meta.mode,
              weightUnitLabel: meta.weightUnit,
              qtyUnitLabel: meta.qtyUnit,
              totalWeightKg,
              unitCost: rate,
              batchNumber: batch,
              notes: notes,
            });
          }
        }

        if (newLines.length > 0) {
          setOpenStockLines((prev) => [...prev, ...newLines]);
          message.success(`Imported ${newLines.length} items with Customer, SOC & Cartons from CSV successfully!`);
        } else {
          message.warning('No matching production item codes found in CSV file.');
        }
      } catch (err: any) {
        message.error('Failed to parse CSV file: ' + err.message);
      }
    };
    reader.readAsText(file);
    return false;
  };

  // Submit Tab 1: Post Opening Stock
  const handleSaveOpenStock = async () => {
    if (!selectedWarehouseId) {
      message.error('Please select a production warehouse / department first.');
      return;
    }
    const validLines = openStockLines.filter((l) => l.itemId && l.quantity > 0);
    if (validLines.length === 0) {
      message.error('Please enter at least one line with valid item and positive quantity.');
      return;
    }

    setSubmittingOpenStock(true);
    try {
      const selectedWh = warehouses.find((w) => w.id === selectedWarehouseId);
      const payload = {
        warehouseId: selectedWarehouseId,
        divisionId: selectedWh?.divisionId || undefined,
        transactionDate: cutoffDate.toISOString(),
        date: cutoffDate.toISOString(),
        referenceNumber: referenceNumber.trim() || undefined,
        notes: generalNotes.trim() || undefined,
        lines: validLines.map((l) => {
          const itemObj = itemsMap.get(l.itemId);
          const masterMeta = getItemWeightMeta(itemObj);
          const masterWt = masterMeta.rate;
          const effectiveWt = l.weightPerPiece > 0 ? l.weightPerPiece : masterWt;
          const uom = (l.uomCode || itemObj?.uomCode || '').toUpperCase();
          const mode = l.weightMode || masterMeta.mode;
          const { totalWeightKg, calculatedMeters } = computeWeightAndMeters(Number(l.quantity) || 0, effectiveWt, uom, mode);
          const isFgLine = isFgWarehouse || l.itemType === 'FINISHED_GOOD' || (l.itemCode || '').startsWith('SPI-FG');
          const grossVal = (l.gross !== undefined && Number(l.gross) > 0)
            ? Number(l.gross)
            : (l.quantity > 0 ? Number((l.quantity / 144).toFixed(2)) : 0);
          const totVal = computeLineTotalValue(
            { ...l, totalWeightKg, salesUomCode: itemObj?.salesUomCode || itemObj?.salesUom?.code },
            isFgWarehouse
          );
          const isMeter = mode === 'METER' || isMeterUomCode(uom);
          const unitLbl = l.weightUnitLabel || masterMeta.weightUnit;
          const lengthRemark = calculatedMeters && calculatedMeters > 0 ? `, ≈ ${fmtNum(calculatedMeters, 1)} M` : '';
          const priceRemark = isMeter
            ? (totalWeightKg > 0 ? ` (${fmtNum(l.quantity)} M, Wt: ${fmtNum(totalWeightKg, 2)} Kg)` : '')
            : isFgLine
            ? ` (${fmtNum(grossVal)} GRS @ ${l.unitCost} Rs/GRS = ${fmtNum(totVal)} Rs, Wt: ${fmtNum(totalWeightKg, 2)} Kg)`
            : (totalWeightKg > 0 ? ` (${fmtNum(totalWeightKg)} Kg @ ${l.unitCost} Rs/Kg [${unitLbl}: ${effectiveWt}${lengthRemark}])` : '');
          const custRemark = l.customerName ? ` [Customer: ${l.customerName}]` : '';
          const socRemark = l.socNumber ? ` [SOC: ${l.socNumber}]` : '';
          const meterPkg = isMeter ? getMeterPackagingConfig(itemObj) : null;
          const ctnRemark = l.cartons && Number(l.cartons) > 0
            ? (isMeter && meterPkg
                ? ` [${l.cartons} ${meterPkg.unitBadge} / ${l.quantity} M]`
                : ` [${l.cartons} CTN / ${grossVal} GRS]`)
            : '';
          const combinedNotes = [l.notes, `${priceRemark}${custRemark}${socRemark}${ctnRemark}`.trim()].filter(Boolean).join(' ');
          const effectiveUnitCost = l.quantity > 0 ? Number((totVal / l.quantity).toFixed(4)) : l.unitCost;

            const isRealUuid = (val?: string) => !!val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
            const isSafety = l.customerId === 'SAFETY_STOCK' || (l.customerName || '').toLowerCase().includes('safety');

            return {
              itemId: l.itemId,
              uomId: l.uomId || undefined,
              quantity: Number(l.quantity),
              unitCost: effectiveUnitCost,
              weightPerPiece: !isMeter && effectiveWt > 0 ? Number(effectiveWt) : undefined,
              weightPerMeter: isMeter && effectiveWt > 0 ? Number(effectiveWt) : undefined,
              totalWeightKg: totalWeightKg > 0 ? Number(totalWeightKg) : undefined,
              ratePerKg: !isFgLine && l.unitCost > 0 ? Number(l.unitCost) : undefined,
              ratePerGross: isFgLine && l.unitCost > 0 ? Number(l.unitCost) : undefined,
              batchNumber: l.batchNumber || undefined,
              customerId: (l.customerId && isRealUuid(l.customerId)) ? l.customerId : undefined,
              customerName: isSafety ? 'Safety Stock' : (l.customerName || undefined),
              socNumber: l.socNumber || (isSafety ? 'SAFETY-STOCK' : undefined),
              salesOrderId: l.salesOrderId || undefined,
            cartons: l.cartons && Number(l.cartons) > 0 ? Number(l.cartons) : undefined,
            gross: grossVal > 0 ? Number(grossVal) : undefined,
            notes: combinedNotes || undefined,
          };
        }),
      };

      const res = await apiService.post<{ success: boolean; message: string; count: number }>('/production/open-stock', payload);
      if (res && res.success) {
        message.success(res.message || `Successfully posted ${res.count} production opening stock entries!`);
        setOpenStockLines([]);
        setReferenceNumber(`POS-${dayjs().format('YYYYMMDD-HHmm')}`);
        loadItems(selectedWarehouseId);
        loadStats(selectedWarehouseId);
        loadHistory(historyWarehouseId);
      }
    } catch (err: any) {
      const errMsg = err?.response?.data?.message
        ? (Array.isArray(err.response.data.message) ? err.response.data.message.join(', ') : err.response.data.message)
        : (err?.message || 'Failed to post production opening stock.');
      message.error(errMsg);
    } finally {
      setSubmittingOpenStock(false);
    }
  };

  // -------------------------------------------------------------------------
  // Tab 2 Actions: Stock Adjustment & Variance
  // -------------------------------------------------------------------------
  const handleLoadItemsForAdjustment = async () => {
    const targetWhId = adjWarehouseId || selectedWarehouseId;
    if (!targetWhId) {
      message.warning('No department/warehouse selected. Please select one first.');
      return;
    }
    setLoadingItems(true);
    try {
      const res = await apiService.get<{ success: boolean; data: ProductionItem[] }>('/production/open-stock/items', {
        warehouseId: targetWhId,
        onlyInWarehouse: 'true',
      });
      const sourceItems = res?.data || [];
      setItems(sourceItems);
      if (sourceItems.length === 0) {
        setAdjLines([]);
        message.warning('No items have stock history in this department/warehouse yet.');
        return;
      }
      const lines: StockAdjustmentLine[] = sourceItems.map((it) => {
        const itemName = it.itemName || it.name || it.itemCode;
        const meta = getItemWeightMeta(it);
        const uom = it.uomCode || (it as any).baseUom?.code || meta.qtyUnit;
        const cost = it.unitCost ?? (it as any).costPrice ?? 0;
        const unitWeight = meta.rate;
        const sysQty = it.currentBalance || 0;
        const { totalWeightKg: sysWt, calculatedMeters, calculatedPieces } = computeWeightAndMeters(sysQty, unitWeight, uom, meta.mode);

        return {
          key: `adj-${it.id}-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          itemId: it.id,
          itemCode: it.itemCode,
          itemName: itemName,
          itemType: it.itemType,
          uomId: it.uomId || it.baseUomId || '',
          uomCode: uom,
          systemQuantity: sysQty,
          physicalQuantity: sysQty,
          weightPerPiece: unitWeight,
          weightPerMeter: it.weightPerMeter ? Number(it.weightPerMeter) : undefined,
          weightMode: meta.mode,
          weightUnitLabel: meta.weightUnit,
          qtyUnitLabel: uom,
          calculatedMeters,
          calculatedPieces,
          systemWeightKg: sysWt,
          physicalWeightKg: sysWt,
          unitCost: cost,
          reason: adjDefaultReason,
          notes: '',
        };
      });
      setAdjLines(lines);
      message.success(`Loaded ${lines.length} items for floor physical count verification.`);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load items for adjustment');
    } finally {
      setLoadingItems(false);
    }
  };

  const handleZeroOutPhysicalCount = () => {
    setAdjLines((prev) =>
      prev.map((line) => ({
        ...line,
        physicalQuantity: 0,
        physicalWeightKg: 0,
        calculatedMeters: 0,
        calculatedPieces: 0,
      }))
    );
    message.info('All physical counts set to 0. Review variances and click Save to post.');
  };

  const handleAddAdjustmentLine = () => {
    const newLine: StockAdjustmentLine = {
      key: `adj-manual-${Date.now()}`,
      itemId: '',
      itemCode: '',
      itemName: '',
      itemType: '',
      uomId: '',
      uomCode: 'KG',
      systemQuantity: 0,
      physicalQuantity: 0,
      weightPerPiece: 0,
      weightMode: isCcdDivision ? 'METER' : 'PCS',
      weightUnitLabel: isCcdDivision ? 'Kg/M' : 'Kg/pc',
      qtyUnitLabel: 'KG',
      systemWeightKg: 0,
      physicalWeightKg: 0,
      unitCost: 0,
      reason: adjDefaultReason,
      notes: '',
    };
    setAdjLines((prev) => [...prev, newLine]);
  };

  const handleUpdateAdjLine = (key: string, field: keyof StockAdjustmentLine, value: any) => {
    setAdjLines((prev) =>
      prev.map((line) => {
        if (line.key !== key) return line;

        let updated = { ...line };

        if (field === 'itemId') {
          const selected = itemsMap.get(value);
          if (selected) {
            const itemName = selected.itemName || selected.name || selected.itemCode;
            const meta = getItemWeightMeta(selected);
            const uom = selected.uomCode || (selected as any).baseUom?.code || meta.qtyUnit;
            const cost = selected.unitCost ?? (selected as any).costPrice ?? 0;
            const unitWeight = meta.rate;
            const sysQty = selected.currentBalance || 0;
            const physQty = selected.currentBalance || 0;
            const { totalWeightKg: sysWt, calculatedMeters, calculatedPieces } = computeWeightAndMeters(sysQty, unitWeight, uom, meta.mode);
            const physWt = sysWt;

            updated = {
              ...line,
              itemId: selected.id,
              itemCode: selected.itemCode,
              itemName: itemName,
              itemType: selected.itemType,
              uomId: selected.uomId || selected.baseUomId || '',
              uomCode: uom,
              systemQuantity: sysQty,
              physicalQuantity: physQty,
              weightPerPiece: unitWeight,
              weightPerMeter: selected.weightPerMeter ? Number(selected.weightPerMeter) : undefined,
              weightMode: meta.mode,
              weightUnitLabel: meta.weightUnit,
              qtyUnitLabel: uom,
              calculatedMeters,
              calculatedPieces,
              systemWeightKg: sysWt,
              physicalWeightKg: physWt,
              unitCost: cost,
            };
          }
        } else if (field === 'physicalQuantity') {
          const physQty = Number(value) || 0;
          const meta = getItemWeightMeta(itemsMap.get(line.itemId));
          const effectiveWt = line.weightPerPiece > 0 ? line.weightPerPiece : meta.rate;
          const mode = line.weightMode || meta.mode;
          const { totalWeightKg: physWt, calculatedMeters, calculatedPieces } = computeWeightAndMeters(physQty, effectiveWt, line.uomCode, mode);
          updated = { ...line, physicalQuantity: physQty, physicalWeightKg: physWt, calculatedMeters, calculatedPieces };
        } else if (field === 'weightPerPiece') {
          const wt = Number(value) || 0;
          const meta = getItemWeightMeta(itemsMap.get(line.itemId));
          const mode = line.weightMode || meta.mode;
          const { totalWeightKg: sysWt } = computeWeightAndMeters(line.systemQuantity, wt, line.uomCode, mode);
          const { totalWeightKg: physWt, calculatedMeters, calculatedPieces } = computeWeightAndMeters(line.physicalQuantity, wt, line.uomCode, mode);
          updated = { ...line, weightPerPiece: wt, systemWeightKg: sysWt, physicalWeightKg: physWt, calculatedMeters, calculatedPieces };
        } else {
          updated = { ...line, [field]: value };
        }

        return updated;
      })
    );

    // Re-read the live book stock for the chosen item in the selected warehouse.
    const targetWhId = adjWarehouseId || selectedWarehouseId;
    if (field === 'itemId' && value && targetWhId) {
      fetchLiveBalance(value, targetWhId).then((liveQty) => {
        if (liveQty === null) return;
        setAdjLines((prev) =>
          prev.map((line) => {
            if (line.key !== key || line.itemId !== value || line.systemQuantity === liveQty) return line;
            const meta = getItemWeightMeta(itemsMap.get(line.itemId));
            const wt = line.weightPerPiece > 0 ? line.weightPerPiece : meta.rate;
            const mode = line.weightMode || meta.mode;
            const wasAtOldSys = line.physicalQuantity === line.systemQuantity;
            const physQty = wasAtOldSys ? liveQty : line.physicalQuantity;
            const { totalWeightKg: sysWt } = computeWeightAndMeters(liveQty, wt, line.uomCode, mode);
            const { totalWeightKg: physWt, calculatedMeters, calculatedPieces } = computeWeightAndMeters(physQty, wt, line.uomCode, mode);
            return {
              ...line,
              systemQuantity: liveQty,
              systemWeightKg: sysWt,
              physicalQuantity: physQty,
              physicalWeightKg: physWt,
              calculatedMeters,
              calculatedPieces,
            };
          }),
        );
      });
    }
  };

  const handleDeleteAdjLine = (key: string) => {
    setAdjLines((prev) => prev.filter((line) => line.key !== key));
  };

  const handleSaveAdjustment = async () => {
    if (!adjWarehouseId) {
      message.error('Please select a production warehouse / department.');
      return;
    }
    const varianceLines = adjLines.filter((l) => l.itemId && l.physicalQuantity !== l.systemQuantity);
    if (varianceLines.length === 0) {
      message.warning('No variance detected! Physical quantities are identical to system book balance.');
      return;
    }

    setSubmittingAdj(true);
    try {
      const selectedWh = warehouses.find((w) => w.id === adjWarehouseId);
      const payload = {
        warehouseId: adjWarehouseId,
        divisionId: selectedWh?.divisionId || undefined,
        transactionDate: adjDate.toISOString(),
        date: adjDate.toISOString(),
        referenceNumber: adjReferenceNumber.trim() || undefined,
        reason: adjDefaultReason,
        adjustmentReason: adjDefaultReason,
        notes: adjGeneralNotes.trim() || undefined,
        lines: varianceLines.map((l) => {
          const wtDiff = l.physicalWeightKg - l.systemWeightKg;
          const wtNote = l.physicalWeightKg > 0 ? ` (Phys: ${fmtNum(l.physicalWeightKg)} Kg, Var: ${fmtNum(wtDiff)} Kg)` : '';
          const meta = getItemWeightMeta(itemsMap.get(l.itemId));
          const isMeter = l.weightMode === 'METER' || meta.mode === 'METER';
          const effectiveWt = l.weightPerPiece > 0 ? l.weightPerPiece : meta.rate;

          return {
            itemId: l.itemId,
            uomId: l.uomId || undefined,
            currentStock: Number(l.systemQuantity),
            systemQuantity: Number(l.systemQuantity),
            physicalStock: Number(l.physicalQuantity),
            physicalQuantity: Number(l.physicalQuantity),
            unitCost: Number(l.unitCost) || 0,
            weightPerPiece: !isMeter && effectiveWt > 0 ? Number(effectiveWt) : undefined,
            weightPerMeter: isMeter && effectiveWt > 0 ? Number(effectiveWt) : undefined,
            physicalWeightKg: l.physicalWeightKg > 0 ? Number(l.physicalWeightKg) : undefined,
            ratePerKg: l.unitCost > 0 ? Number(l.unitCost) : undefined,
            reason: l.reason || adjDefaultReason,
            notes: (l.notes ? `${l.notes}${wtNote}` : wtNote.trim()) || undefined,
          };
        }),
      };

      const res = await apiService.post<{ success: boolean; message: string; count: number }>('/production/open-stock/adjust', payload);
      if (res && res.success) {
        message.success(res.message || `Successfully adjusted ${res.count} stock items!`);
        setAdjLines([]);
        setAdjReferenceNumber(`PSA-${dayjs().format('YYYYMMDD-HHmm')}`);
        loadItems(adjWarehouseId);
        loadStats(adjWarehouseId);
        loadHistory(historyWarehouseId);
      }
    } catch (err: any) {
      const errMsg = err?.response?.data?.message
        ? (Array.isArray(err.response.data.message) ? err.response.data.message.join(', ') : err.response.data.message)
        : (err?.message || 'Failed to post stock adjustment.');
      message.error(errMsg);
    } finally {
      setSubmittingAdj(false);
    }
  };

  // -------------------------------------------------------------------------
  // Filtering & Computed Values
  // -------------------------------------------------------------------------
  const filteredOpenStockLines = useMemo(() => {
    if (filterItemType === 'ALL') return openStockLines;
    return openStockLines.filter((l) => !l.itemId || !l.itemType || l.itemType === filterItemType);
  }, [openStockLines, filterItemType]);

  const openStockSummary = useMemo(() => {
    let totalQty = 0;
    let totalWeight = 0;
    let totalValue = 0;
    let totalMeters = 0;
    let totalCartons = 0;
    openStockLines.forEach((line) => {
      const q = Number(line.quantity) || 0;
      const w = Number(line.totalWeightKg) || 0;
      const m = Number(line.calculatedMeters) || 0;
      const ctn = Number(line.cartons) || 0;
      const itemObj = itemsMap.get(line.itemId);
      const lineVal = computeLineTotalValue(
        { ...line, salesUomCode: itemObj?.salesUomCode || itemObj?.salesUom?.code },
        isFgWarehouse
      );
      totalQty += q;
      totalWeight += w;
      totalValue += lineVal;
      totalMeters += m;
      totalCartons += ctn;
    });
    return {
      lineCount: openStockLines.length,
      validCount: openStockLines.filter((l) => l.itemId && l.quantity > 0).length,
      totalQty,
      totalWeight,
      totalValue,
      totalMeters,
      totalCartons,
    };
  }, [openStockLines, isFgWarehouse, itemsMap]);

  const primaryUom = useMemo(() => {
    const firstValidLine = openStockLines.find((l) => l.itemId && l.quantity > 0);
    if (firstValidLine) {
      const u = (firstValidLine.uomCode || firstValidLine.qtyUnitLabel || '').toUpperCase();
      if (u === 'PCS' || firstValidLine.itemType === 'FINISHED_GOOD') return 'Pcs';
      if (u === 'KG') return 'Kg';
      if (u === 'M' || u === 'METER') return 'M';
      return firstValidLine.uomCode || 'Pcs';
    }
    return isCcdDivision ? 'Kg / M' : 'Pcs';
  }, [openStockLines, isCcdDivision]);

  const adjSummary = useMemo(() => {
    let surplusCount = 0;
    let shortageCount = 0;
    let netVarianceQty = 0;
    let netVarianceWeight = 0;
    adjLines.forEach((l) => {
      const diff = (Number(l.physicalQuantity) || 0) - (Number(l.systemQuantity) || 0);
      const wtDiff = (Number(l.physicalWeightKg) || 0) - (Number(l.systemWeightKg) || 0);
      if (diff > 0) surplusCount++;
      if (diff < 0) shortageCount++;
      netVarianceQty += diff;
      netVarianceWeight += wtDiff;
    });
    return {
      surplusCount,
      shortageCount,
      netVarianceQty,
      netVarianceWeight,
      totalCount: adjLines.length,
    };
  }, [adjLines]);

  const filteredHistory = useMemo(() => {
    return historyRecords.filter((h) => {
      if (historyFilterType !== 'ALL' && h.transactionType !== historyFilterType) return false;
      if (historySearch) {
        const q = historySearch.toLowerCase();
        const code = h.item?.itemCode?.toLowerCase() || '';
        const name = (h.item?.itemName || (h.item as any)?.name || '')?.toLowerCase();
        const ref = h.referenceNumber?.toLowerCase() || '';
        if (!code.includes(q) && !name.includes(q) && !ref.includes(q)) return false;
      }
      return true;
    });
  }, [historyRecords, historyFilterType, historySearch]);

  // -------------------------------------------------------------------------
  // Columns for Tables
  // -------------------------------------------------------------------------
  const showCustomerAndSoc = useMemo(() => {
    return (
      isFgWarehouse ||
      filterItemType === 'FINISHED_GOOD' ||
      openStockLines.some(
        (l) => l.itemType === 'FINISHED_GOOD' || (l.itemCode || '').startsWith('SPI-FG') || (l.itemCode || '').startsWith('FG-')
      )
    );
  }, [isFgWarehouse, filterItemType, openStockLines]);

  const openStockColumns: ColumnsType<OpenStockLine> = useMemo(() => {
    const cols: ColumnsType<OpenStockLine> = [
      {
        title: '#',
        width: 45,
        render: (_, __, idx) => idx + 1,
      },
      {
        title: 'Item (Name & Code)',
        dataIndex: 'itemId',
        key: 'itemId',
        width: 290,
        render: (val, record) => {
          const displayName = record.itemName || (record as any).name || '';
          return (
            <div>
              <Select
                showSearch
                placeholder="Select production item..."
                value={val || undefined}
                onChange={(newVal) => handleUpdateLine(record.key, 'itemId', newVal)}
                filterOption={(input, option) =>
                  String(option?.children || '')
                    .toLowerCase()
                    .includes(input.toLowerCase())
                }
                style={{ width: '100%' }}
              >
                {items
                  .filter((it) => filterItemType === 'ALL' || it.itemType === filterItemType)
                  .map((it) => {
                    const itName = it.itemName || it.name || '';
                    return (
                      <Option key={it.id} value={it.id}>
                        {itName
                          ? `${itName} (${it.itemCode}${it.departmentName ? ` — ${it.departmentName}` : ''})`
                          : it.itemCode}
                      </Option>
                    );
                  })}
              </Select>

              {/* Prominent Name and Details Badge */}
              <div style={{ marginTop: 5 }}>
                {displayName ? (
                  <div style={{ fontWeight: 600, color: '#096dd9', fontSize: 13, marginBottom: 2, maxWidth: 270, wordBreak: 'break-word' }}>
                    {displayName}
                  </div>
                ) : null}
                <Space size={6} wrap style={{ marginTop: 2 }}>
                  {record.itemCode && (
                    <Text type="secondary" code style={{ fontSize: 11 }}>
                      {record.itemCode}
                    </Text>
                  )}
                  {record.itemType && (
                    <Tag color={ITEM_TYPE_COLORS[record.itemType] || 'default'} style={{ fontSize: 10 }}>
                      {ITEM_TYPE_LABELS[record.itemType] || record.itemType}
                    </Tag>
                  )}
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    UOM: {record.uomCode || 'PCS'}
                  </Text>
                </Space>
              </div>
            </div>
          );
        },
      },
    ];

    if (showCustomerAndSoc) {
      cols.push(
        {
          title: (
            <span>
              Customer
              <div style={{ fontSize: 10, fontWeight: 'normal', color: '#8c8c8c' }}>Party / Client</div>
            </span>
          ),
          dataIndex: 'customerId',
          key: 'customerId',
          width: 230,
          render: (val, record) => {
            const isFg = isFgWarehouse || record.itemType === 'FINISHED_GOOD' || (record.itemCode || '').startsWith('SPI-FG');
            if (!isFg) {
              return <Text type="secondary" style={{ fontSize: 12 }}>—</Text>;
            }
            return (
              <Select
                showSearch
                allowClear
                placeholder="Select Customer / Safety Stock..."
                value={record.customerId || record.customerName || undefined}
                onChange={(newCustId) => {
                  const isSafety = newCustId === 'SAFETY_STOCK' || newCustId === 'Safety Stock';
                  if (isSafety) {
                    handleUpdateLine(record.key, 'customerId', 'SAFETY_STOCK');
                    handleUpdateLine(record.key, 'customerName', 'Safety Stock');
                    if (!record.socNumber) {
                      handleUpdateLine(record.key, 'socNumber', 'SAFETY-STOCK');
                    }
                  } else {
                    const cust = customersList.find((c) => c.id === newCustId || c.name === newCustId);
                    handleUpdateLine(record.key, 'customerId', cust?.id || newCustId);
                    handleUpdateLine(record.key, 'customerName', cust?.name || newCustId);
                  }
                }}
                filterOption={(input, option) =>
                  String(option?.label || option?.value || '')
                    .toLowerCase()
                    .includes(input.toLowerCase())
                }
                options={customersList.map((c) => {
                  const isSafety = c.id === 'SAFETY_STOCK' || c.name === 'Safety Stock';
                  return {
                    value: c.id,
                    label: isSafety ? '🛡️ Safety Stock (Buffer / General)' : `${c.name} ${c.customerCode ? `(${c.customerCode})` : ''}`,
                  };
                })}
                style={{ width: '100%', minWidth: 190, borderColor: '#faad14', borderRadius: 6 }}
              />
            );
          },
        },
        {
          title: (
            <span>
              SOC # / Order
              <div style={{ fontSize: 10, fontWeight: 'normal', color: '#8c8c8c' }}>Order Ref #</div>
            </span>
          ),
          dataIndex: 'socNumber',
          key: 'socNumber',
          width: 220,
          render: (val, record) => {
            const isFg = isFgWarehouse || record.itemType === 'FINISHED_GOOD' || (record.itemCode || '').startsWith('SPI-FG');
            if (!isFg) {
              return <Text type="secondary" style={{ fontSize: 12 }}>—</Text>;
            }
            const isSafety = record.customerId === 'SAFETY_STOCK' || (record.customerName || '').toLowerCase().includes('safety');
            const filteredOrders = isSafety
              ? []
              : record.customerId
              ? salesOrdersList.filter((s) => s.customerId === record.customerId)
              : salesOrdersList;

            const safetyOptions = [
              { value: 'SAFETY-STOCK', label: '🛡️ SAFETY-STOCK (Buffer Holding)' },
              { value: 'BUFFER', label: '📦 BUFFER (General Stock)' },
              { value: 'N/A', label: 'N/A (No Customer Order)' },
            ];

            const orderOptions = filteredOrders.map((s) => ({
              value: s.orderNumber,
              label: `${s.orderNumber}${s.customerName ? ` (${s.customerName})` : ''}`,
            }));

            const options = isSafety ? safetyOptions : orderOptions;

            return (
              <AutoComplete
                value={record.socNumber || ''}
                options={options}
                placeholder={isSafety ? "SAFETY-STOCK / Buffer..." : "Type or select SOC..."}
                onChange={(newSoc) => {
                  const so = salesOrdersList.find((s) => s.orderNumber === newSoc);
                  handleUpdateLine(record.key, 'socNumber', newSoc);
                  if (so) {
                    handleUpdateLine(record.key, 'salesOrderId', so.id);
                    if (so.customerId && !record.customerId) {
                      handleUpdateLine(record.key, 'customerId', so.customerId);
                      handleUpdateLine(record.key, 'customerName', so.customerName);
                    }
                  }
                }}
                filterOption={(inputValue, option) =>
                  String(option?.label || option?.value || '')
                    .toUpperCase()
                    .includes(inputValue.toUpperCase())
                }
                style={{ width: '100%', minWidth: 180, borderColor: '#faad14', borderRadius: 6 }}
              />
            );
          },
        }
      );
    }

    cols.push(
      {
        title: 'Floor Stock',
        dataIndex: 'currentBalance',
        key: 'currentBalance',
        width: 120,
        render: (val, record) => (
          <Badge
            count={`${fmtNum(val)} ${record.uomCode || 'PCS'}`}
            style={{ backgroundColor: (val || 0) > 0 ? '#108ee9' : '#8c8c8c' }}
          />
        ),
      }
    );

    if (showCustomerAndSoc) {
      cols.push({
        title: (
          <span>
            Packed Units
            <div style={{ fontSize: 10, fontWeight: 'normal', color: '#8c8c8c' }}>COIL / CTN</div>
          </span>
        ),
        dataIndex: 'cartons',
        key: 'cartons',
        width: 175,
        render: (val, record) => {
          const itemObj = itemsMap.get(record.itemId);
          const meta = getItemWeightMeta(itemObj);
          const uom = record.qtyUnitLabel || record.uomCode || itemObj?.uomCode || meta.qtyUnit || 'PCS';
          const isMeter = isMeterUomCode(uom);
          const isFg = isFgWarehouse || record.itemType === 'FINISHED_GOOD' || (record.itemCode || '').startsWith('SPI-FG');
          if (!isFg && !isMeter) {
            return <Text type="secondary" style={{ fontSize: 12 }}>—</Text>;
          }

          if (isMeter) {
            const { unitLabel, unitBadge, metersPerPkg, hasSize } = getMeterPackagingConfig(itemObj);
            const packedUnits = val !== undefined && val !== null
              ? val
              : (record.quantity > 0 && metersPerPkg > 0 ? Number((record.quantity / metersPerPkg).toFixed(2)) : undefined);
            return (
              <Tooltip title={!hasSize ? `${unitLabel} size not set in Item Master` : undefined}>
                <InputNumber
                  controls={false}
                  disabled={!hasSize}
                  className="prod-qty-input"
                  min={0}
                  step={1}
                  value={packedUnits === 0 ? null : packedUnits}
                  onFocus={(e) => e.target.select()}
                  addonAfter={<span style={{ fontSize: 11, fontWeight: 700, color: hasSize ? '#faad14' : '#8c8c8c' }}>{unitBadge}</span>}
                  onChange={(newCtn) => handleUpdateLine(record.key, 'cartons', newCtn !== null && newCtn !== undefined ? newCtn : 0)}
                  formatter={(v) => v !== undefined && v !== null ? `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : ''}
                  parser={(v) => v ? parseFloat(v.replace(/,/g, '')) : 0}
                  style={{ width: '100%', minWidth: 155, borderColor: hasSize ? '#faad14' : undefined, borderWidth: 1.5, borderRadius: 6, fontWeight: 'bold', fontSize: 14 }}
                  placeholder={hasSize ? '0' : 'N/A'}
                />
              </Tooltip>
            );
          }

          const isCS = (record.itemCode || '').toUpperCase().includes('011') || (record.itemCode || '').toUpperCase().includes('012') || (record.itemName || '').toUpperCase().includes('CS');
          const grossPerCarton = isCS ? 10.555556 : 10;
          const cartons = val !== undefined && val !== null ? val : (record.quantity > 0 ? Number((record.quantity / (grossPerCarton * 144)).toFixed(2)) : undefined);
          return (
            <InputNumber
              controls={false}
              className="prod-qty-input"
              min={0}
              step={1}
              value={cartons === 0 ? null : cartons}
              onFocus={(e) => e.target.select()}
              addonAfter={<span style={{ fontSize: 11, fontWeight: 700, color: '#faad14' }}>CTN</span>}
              onChange={(newCtn) => handleUpdateLine(record.key, 'cartons', newCtn !== null && newCtn !== undefined ? newCtn : 0)}
              formatter={(v) => v !== undefined && v !== null ? `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : ''}
              parser={(v) => v ? parseFloat(v.replace(/,/g, '')) : 0}
              style={{ width: '100%', minWidth: 155, borderColor: '#faad14', borderWidth: 1.5, borderRadius: 6, fontWeight: 'bold', fontSize: 14 }}
              placeholder="0"
            />
          );
        },
      });
    }

    cols.push({
      title: (
        <span>
          Opening Qty
          <div style={{ fontSize: 10, fontWeight: 'normal', color: '#8c8c8c' }}>Quantity / UOM</div>
        </span>
      ),
      dataIndex: 'quantity',
      key: 'quantity',
      width: 260,
      render: (val, record) => {
        const itemObj = itemsMap.get(record.itemId);
        const meta = getItemWeightMeta(itemObj);
        const uom = record.qtyUnitLabel || record.uomCode || itemObj?.uomCode || meta.qtyUnit || 'PCS';
        const isMeter = isMeterUomCode(uom);
        const isFg = isFgWarehouse || record.itemType === 'FINISHED_GOOD' || (record.itemCode || '').startsWith('SPI-FG');
        const gross = !isMeter
          ? (record.gross !== undefined ? record.gross : (val > 0 ? Number((val / 144).toFixed(2)) : undefined))
          : undefined;
        const meterPkg = isMeter ? getMeterPackagingConfig(itemObj) : null;

        return (
          <div>
            <InputNumber
              controls={false}
              className="prod-qty-input"
              min={0}
              step={uom.toUpperCase() === 'KG' ? 0.1 : 100}
              value={val === 0 ? null : val}
              onFocus={(e) => e.target.select()}
              addonAfter={<span style={{ fontSize: 11, fontWeight: 700, color: '#faad14' }}>{uom}</span>}
              onChange={(newVal) => handleUpdateLine(record.key, 'quantity', newVal !== null && newVal !== undefined ? newVal : 0)}
              formatter={(v) => v !== undefined && v !== null ? `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : ''}
              parser={(v) => v ? parseFloat(v.replace(/,/g, '')) : 0}
              style={{ width: '100%', minWidth: 235, borderColor: '#faad14', borderWidth: 1.5, borderRadius: 6, fontWeight: 'bold', fontSize: 14 }}
              placeholder="0"
            />
            {isMeter && meterPkg ? (
              <div style={{ fontSize: 11, color: meterPkg.hasSize ? '#13c2c2' : '#fa8c16', marginTop: 3, fontWeight: 600 }}>
                {meterPkg.hasSize
                  ? `1 ${meterPkg.unitLabel} = ${fmtNum(meterPkg.metersPerPkg)} M`
                  : `${meterPkg.unitLabel} size not set`}
              </div>
            ) : isFg ? (
              <div style={{ fontSize: 11, color: '#13c2c2', marginTop: 3, fontWeight: 600 }}>
                ≈ {fmtNum(gross || 0)} Gross (GRS)
              </div>
            ) : null}
          </div>
        );
      },
    },
      {
        title: (
          <Tooltip title="Unit weight rate loaded automatically from Item Master. For Meters: Kg per Meter (Kg/M). For Pieces: Kg per Piece (Kg/pc).">
            <span>
              Per Unit Wt (Kg) <Tag color="blue" style={{ fontSize: 10, marginLeft: 2, padding: '0 4px', lineHeight: '16px' }}>AUTO</Tag>
              <div style={{ fontSize: 10, fontWeight: 'normal', color: '#8c8c8c' }}>(Kg/pc or Kg/M)</div>
            </span>
          </Tooltip>
        ),
        dataIndex: 'weightPerPiece',
        key: 'weightPerPiece',
        width: 180,
        render: (val, record) => {
          const itemObj = itemsMap.get(record.itemId);
          const meta = getItemWeightMeta(itemObj);
          const masterWt = meta.rate;
          const currentVal = (val !== undefined && Number(val) > 0) ? Number(val) : (masterWt > 0 ? Number(masterWt) : undefined);
          const unitLabel = record.weightUnitLabel || meta.weightUnit || (meta.mode === 'METER' ? 'Kg/M' : 'Kg/pc');
          return (
            <InputNumber
              controls={false}
              onFocus={(e) => e.target.select()}
              min={0}
              step={0.0001}
              precision={6}
              value={currentVal}
              addonAfter={<span style={{ fontSize: 11, fontWeight: 600, color: '#faad14' }}>{unitLabel}</span>}
              onChange={(newVal) => handleUpdateLine(record.key, 'weightPerPiece', newVal || 0)}
              style={{ width: '100%', minWidth: 150, borderColor: '#faad14', borderWidth: 1.5, borderRadius: 6, fontWeight: 600, fontSize: 14 }}
              placeholder={masterWt > 0 ? masterWt.toFixed(6) : "0.000000"}
            />
          );
        },
      },
      {
        title: (
          <Tooltip title="Total Weight in Kg, plus calculated Equivalent Length in Meters (for meters) or Pieces based on Unit Weight rate.">
            <span>
              Total Wt (Kg)
              <div style={{ fontSize: 10, fontWeight: 'normal', color: '#8c8c8c' }}>& Equiv Length / Pcs</div>
            </span>
          </Tooltip>
        ),
        key: 'totalWeightKg',
        width: 160,
        render: (_, record) => {
          const itemObj = itemsMap.get(record.itemId);
          const meta = getItemWeightMeta(itemObj);
          const effectiveWt = (record.weightPerPiece && Number(record.weightPerPiece) > 0) ? Number(record.weightPerPiece) : Number(meta.rate);
          const qty = Number(record.quantity) || 0;
          const uom = (record.uomCode || itemObj?.uomCode || '').toUpperCase();
          const mode = record.weightMode || meta.mode;
          const { totalWeightKg, calculatedMeters, calculatedPieces } = computeWeightAndMeters(qty, effectiveWt, uom, mode);

          return (
            <div>
              <Tag color={totalWeightKg > 0 ? 'cyan' : 'default'} style={{ fontWeight: 700, fontSize: 13, padding: '2px 8px' }}>
                {fmtNum(totalWeightKg, 2)} Kg
              </Tag>
              {calculatedMeters !== undefined && calculatedMeters > 0 && (
                <div style={{ fontSize: 11, color: '#13c2c2', marginTop: 3, fontWeight: 600 }}>
                  ≈ {fmtNum(calculatedMeters, 1)} M
                </div>
              )}
              {calculatedPieces !== undefined && calculatedPieces > 0 && uom === 'KG' && (
                <div style={{ fontSize: 11, color: '#1890ff', marginTop: 3, fontWeight: 500 }}>
                  ≈ {fmtNum(calculatedPieces)} PCS
                </div>
              )}
            </div>
          );
        },
      },
      {
        title: (
          <Tooltip title="Rate in PKR per Sales UOM (e.g., per Meter for M items, per Gross for GRS/PCS FG items, or per Kg for RM/WIP)">
            <span>
              Rate / Unit (PKR)
              <div style={{ fontSize: 10, fontWeight: 'normal', color: '#8c8c8c' }}>
                Rate per Sales UOM
              </div>
            </span>
          </Tooltip>
        ),
        dataIndex: 'unitCost',
        key: 'unitCost',
        width: 155,
        render: (val, record) => {
          const itemObj = itemsMap.get(record.itemId);
          const rateUom = getRateUomCode(record, itemObj);
          const isMeterRate = isMeterUomCode(rateUom);
          const isFgLine = isFgWarehouse || record.itemType === 'FINISHED_GOOD' || (record.itemCode || '').startsWith('SPI-FG');
          const rateUnit = isMeterRate
            ? 'M'
            : isFgLine
            ? 'GRS'
            : (record.uomCode === 'KG' ? 'Kg' : (record.qtyUnitLabel || record.uomCode || 'Kg'));
          return (
            <InputNumber
              controls={false}
              onFocus={(e) => e.target.select()}
              min={0}
              step={isMeterRate ? 1 : isFgLine ? 10 : 0.5}
              value={val === 0 ? null : val}
              onChange={(newVal) => handleUpdateLine(record.key, 'unitCost', newVal !== null && newVal !== undefined ? newVal : 0)}
              formatter={(v) => (v !== undefined && v !== null && v !== '' ? `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : '')}
              parser={(v) => (v ? parseFloat(v.replace(/,/g, '')) : 0)}
              addonAfter={<span style={{ fontSize: 11, fontWeight: 700, color: '#faad14' }}>{rateUnit}</span>}
              style={{ width: '100%', minWidth: 140, borderColor: '#faad14', borderWidth: 1.5, borderRadius: 6, fontWeight: 'bold', fontSize: 14 }}
              placeholder={isMeterRate ? '20.0' : isFgLine ? '950.0' : '310.0'}
            />
          );
        },
      },
      {
        title: (
          <Tooltip title="For Meter items: Opening Qty (M) × Rate/M. For Gross FG: Gross × Rate/Gross. For WIP/RM: Weight (Kg) × Rate/Kg">
            <span>
              Total Value (PKR)
              <div style={{ fontSize: 10, fontWeight: 'normal', color: '#8c8c8c' }}>Total Amount</div>
            </span>
          </Tooltip>
        ),
        key: 'totalValue',
        width: 155,
        render: (_, record) => {
          const itemObj = itemsMap.get(record.itemId);
          const meta = getItemWeightMeta(itemObj);
          const effectiveWt = (record.weightPerPiece && Number(record.weightPerPiece) > 0) ? Number(record.weightPerPiece) : Number(meta.rate);
          const qty = Number(record.quantity) || 0;
          const uom = (record.uomCode || itemObj?.uomCode || '').toUpperCase();
          const mode = record.weightMode || meta.mode;
          const { totalWeightKg } = computeWeightAndMeters(qty, effectiveWt, uom, mode);
          const total = computeLineTotalValue(
            { ...record, totalWeightKg, salesUomCode: itemObj?.salesUomCode || itemObj?.salesUom?.code },
            isFgWarehouse
          );
          return <Text strong style={{ color: '#096dd9', fontSize: 13 }}>{fmtNum(total)} Rs</Text>;
        },
      },
      {
        title: 'Batch / Lot #',
        dataIndex: 'batchNumber',
        key: 'batchNumber',
        width: 140,
        render: (val, record) => (
          <Input
            value={val}
            onChange={(e) => handleUpdateLine(record.key, 'batchNumber', e.target.value)}
            placeholder="e.g. BAT-2610"
            style={{ width: '100%', minWidth: 115, borderColor: '#faad14', borderRadius: 6 }}
          />
        ),
      },
      {
        title: 'Notes',
        dataIndex: 'notes',
        key: 'notes',
        width: 260,
        render: (val, record) => (
          <Input
            value={val}
            onChange={(e) => handleUpdateLine(record.key, 'notes', e.target.value)}
            placeholder="Remarks / Opening stock notes"
            style={{ width: '100%', minWidth: 230, borderColor: '#faad14', borderRadius: 6 }}
          />
        ),
      },
      {
        title: 'Action',
        key: 'action',
        width: 50,
        render: (_, record) => (
          <Button
            type="text"
            danger
            icon={<DeleteOutlined />}
            onClick={() => handleDeleteLine(record.key)}
          />
        ),
      }
    );

    return cols;
  }, [
    items,
    filterItemType,
    itemsMap,
    showCustomerAndSoc,
    isFgWarehouse,
    customersList,
    salesOrdersList,
  ]);

  const adjColumns: ColumnsType<StockAdjustmentLine> = [
    {
      title: '#',
      width: 45,
      render: (_, __, idx) => idx + 1,
    },
    {
      title: 'Item (Name & Code)',
      dataIndex: 'itemId',
      key: 'itemId',
      width: 290,
      render: (val, record) => {
        const displayName = record.itemName || (record as any).name || '';
        return (
          <div>
            <Select
              showSearch
              placeholder="Select item to adjust..."
              value={val || undefined}
              onChange={(newVal) => handleUpdateAdjLine(record.key, 'itemId', newVal)}
              filterOption={(input, option) =>
                String(option?.children || '')
                  .toLowerCase()
                  .includes(input.toLowerCase())
              }
              style={{ width: '100%' }}
            >
              {items.map((it) => {
                const itName = it.itemName || it.name || '';
                return (
                  <Option key={it.id} value={it.id}>
                    {itName
                      ? `${itName} (${it.itemCode}${it.departmentName ? ` — ${it.departmentName}` : ''})`
                      : it.itemCode}
                  </Option>
                );
              })}
            </Select>

            <div style={{ marginTop: 4 }}>
              {displayName ? (
                <div style={{ fontWeight: 600, color: '#096dd9', fontSize: 13, marginBottom: 2 }}>
                  {displayName}
                </div>
              ) : null}
              <Space size={6} wrap style={{ marginTop: 2 }}>
                {record.itemCode && (
                  <Text type="secondary" code style={{ fontSize: 11 }}>
                    {record.itemCode}
                  </Text>
                )}
                {record.itemType && (
                  <Tag color={ITEM_TYPE_COLORS[record.itemType] || 'default'} style={{ fontSize: 10 }}>
                    {ITEM_TYPE_LABELS[record.itemType] || record.itemType}
                  </Tag>
                )}
                <Text type="secondary" style={{ fontSize: 11 }}>
                  UOM: {record.uomCode || 'PCS'}
                </Text>
              </Space>
            </div>
          </div>
        );
      },
    },
    {
      title: 'System Book Stock',
      dataIndex: 'systemQuantity',
      key: 'systemQuantity',
      width: 140,
      render: (val, record) => {
        const itemObj = itemsMap.get(record.itemId);
        const meta = getItemWeightMeta(itemObj);
        const wt = Number(record.weightPerPiece) || Number(meta.rate) || 0;
        const uom = (record.uomCode || itemObj?.uomCode || '').toUpperCase();
        const mode = record.weightMode || meta.mode;
        const { totalWeightKg, calculatedMeters, calculatedPieces } = computeWeightAndMeters(Number(val) || 0, wt, uom, mode);

        return (
          <div>
            <Tag color="geekblue" style={{ fontSize: 13, fontWeight: 600 }}>
              {fmtNum(val)} {record.uomCode || 'PCS'}
            </Tag>
            {calculatedMeters !== undefined && calculatedMeters > 0 && (
              <div style={{ fontSize: 11, color: '#13c2c2', marginTop: 3, fontWeight: 600 }}>
                ≈ {fmtNum(calculatedMeters, 1)} M
              </div>
            )}
            {calculatedPieces !== undefined && calculatedPieces > 0 && uom === 'KG' && (
              <div style={{ fontSize: 11, color: '#1890ff', marginTop: 3, fontWeight: 500 }}>
                ≈ {fmtNum(calculatedPieces)} PCS
              </div>
            )}
            {uom !== 'KG' && totalWeightKg > 0 && (
              <div style={{ fontSize: 11, color: '#8c8c8c', marginTop: 3 }}>
                {fmtNum(totalWeightKg, 2)} Kg
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: (
        <Tooltip title="Verified floor physical stock. For KG items (wire coils/strips) enter weight in KG; for Piece items (spokes/nipples) enter pieces.">
          <span>Physical Count (Stock UOM)</span>
        </Tooltip>
      ),
      dataIndex: 'physicalQuantity',
      key: 'physicalQuantity',
      width: 210,
      render: (val, record) => {
        const itemObj = itemsMap.get(record.itemId);
        const meta = getItemWeightMeta(itemObj);
        const wt = Number(record.weightPerPiece) || Number(meta.rate) || 0;
        const numVal = Number(val) || 0;
        const uom = (record.uomCode || itemObj?.uomCode || '').toUpperCase();
        const isKg = uom === 'KG';
        const mode = record.weightMode || meta.mode;
        const { totalWeightKg, calculatedMeters, calculatedPieces } = computeWeightAndMeters(numVal, wt, uom, mode);

        return (
          <div>
            <InputNumber
              controls={false}
              className="prod-qty-input"
              min={0}
              step={isKg ? 0.01 : 1}
              precision={isKg ? 4 : 0}
              value={val === 0 ? null : val}
              onFocus={(e) => e.target.select()}
              addonAfter={record.uomCode || 'PCS'}
              onChange={(newVal) => handleUpdateAdjLine(record.key, 'physicalQuantity', newVal !== null && newVal !== undefined ? newVal : 0)}
              style={{ width: '100%', fontWeight: 'bold', fontSize: 14 }}
              placeholder="0"
            />
            {calculatedMeters !== undefined && calculatedMeters > 0 && (
              <div style={{ fontSize: 11, color: '#13c2c2', marginTop: 2, fontWeight: 600 }}>
                ≈ {fmtNum(calculatedMeters, 1)} M
              </div>
            )}
            {calculatedPieces !== undefined && calculatedPieces > 0 && isKg && (
              <div style={{ fontSize: 11, color: '#1890ff', marginTop: 2, fontWeight: 500 }}>
                ≈ {fmtNum(calculatedPieces)} PCS
              </div>
            )}
            {!isKg && totalWeightKg > 0 && (
              <div style={{ fontSize: 11, color: '#8c8c8c', marginTop: 2 }}>
                {fmtNum(totalWeightKg, 2)} Kg
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: (
        <Tooltip title="Unit weight rate loaded from Item Master (Kg/pc or Kg/M)">
          <span>
            Per Unit Wt (Kg) <Tag color="blue" style={{ fontSize: 10, marginLeft: 2, padding: '0 4px', lineHeight: '16px' }}>AUTO</Tag>
            <div style={{ fontSize: 10, fontWeight: 'normal', color: '#8c8c8c' }}>(Kg/pc or Kg/M)</div>
          </span>
        </Tooltip>
      ),
      dataIndex: 'weightPerPiece',
      key: 'weightPerPiece',
      width: 165,
      render: (val, record) => {
        const meta = getItemWeightMeta(itemsMap.get(record.itemId));
        const unit = record.weightUnitLabel || meta.weightUnit || (meta.mode === 'METER' ? 'Kg/M' : 'Kg/pc');
        return (
          <InputNumber
            controls={false}
            onFocus={(e) => e.target.select()}
            min={0}
            step={0.0001}
            precision={6}
            value={val}
            addonAfter={<span style={{ fontSize: 11 }}>{unit}</span>}
            onChange={(newVal) => handleUpdateAdjLine(record.key, 'weightPerPiece', newVal || 0)}
            style={{ width: '100%' }}
          />
        );
      },
    },
    {
      title: 'Variance (+ Surplus / - Shortage)',
      key: 'variance',
      width: 180,
      render: (_, record) => {
        const diff = (Number(record.physicalQuantity) || 0) - (Number(record.systemQuantity) || 0);
        const itemObj = itemsMap.get(record.itemId);
        const meta = getItemWeightMeta(itemObj);
        const wt = Number(record.weightPerPiece) || Number(meta.rate) || 0;
        const uom = (record.uomCode || itemObj?.uomCode || '').toUpperCase();
        const isKg = uom === 'KG';
        const mode = record.weightMode || meta.mode;
        const { totalWeightKg: diffKg, calculatedMeters: diffMeters, calculatedPieces: diffPieces } = computeWeightAndMeters(Math.abs(diff), wt, uom, mode);

        if (diff === 0) {
          return <Tag color="default"><CheckCircleOutlined /> Exact Match</Tag>;
        }
        if (diff > 0) {
          return (
            <div>
              <Tag color="success" style={{ fontWeight: 'bold' }}>
                <ArrowUpOutlined /> +{fmtNum(diff)} {record.uomCode || 'PCS'}
              </Tag>
              {diffMeters !== undefined && diffMeters > 0 && (
                <div style={{ fontSize: 11, color: '#13c2c2', marginTop: 2, fontWeight: 600 }}>
                  ≈ +{fmtNum(diffMeters, 1)} M
                </div>
              )}
              {diffPieces !== undefined && diffPieces > 0 && isKg && (
                <div style={{ fontSize: 11, color: '#389e0d', marginTop: 2, fontWeight: 500 }}>
                  ≈ +{fmtNum(diffPieces)} PCS
                </div>
              )}
              {!isKg && diffKg > 0 && (
                <div style={{ fontSize: 11, color: '#389e0d', marginTop: 2 }}>
                  +{fmtNum(diffKg, 2)} Kg
                </div>
              )}
            </div>
          );
        }
        return (
          <div>
            <Tag color="error" style={{ fontWeight: 'bold' }}>
              <ArrowDownOutlined /> {fmtNum(diff)} {record.uomCode || 'PCS'}
            </Tag>
            {diffMeters !== undefined && diffMeters > 0 && (
              <div style={{ fontSize: 11, color: '#cf1322', marginTop: 2, fontWeight: 600 }}>
                ≈ -{fmtNum(diffMeters, 1)} M
              </div>
            )}
            {diffPieces !== undefined && diffPieces > 0 && isKg && (
              <div style={{ fontSize: 11, color: '#cf1322', marginTop: 2, fontWeight: 500 }}>
                ≈ -{fmtNum(diffPieces)} PCS
              </div>
            )}
            {!isKg && diffKg > 0 && (
              <div style={{ fontSize: 11, color: '#cf1322', marginTop: 2 }}>
                -{fmtNum(diffKg, 2)} Kg
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: 'Adjustment Reason',
      dataIndex: 'reason',
      key: 'reason',
      width: 180,
      render: (val, record) => (
        <Select
          value={val || adjDefaultReason}
          onChange={(newVal) => handleUpdateAdjLine(record.key, 'reason', newVal)}
          style={{ width: '100%' }}
        >
          <Option value="PHYSICAL_COUNT_DISCREPANCY">Floor Count Discrepancy</Option>
          <Option value="DAMAGED_SCRAP">Damaged / Floor Scrap</Option>
          <Option value="CUTOFF_CALIBRATION">Cutoff Stock Calibration</Option>
          <Option value="EVAPORATION_LEAKAGE">Floor Leakage / Evaporation</Option>
          <Option value="RECLASSIFICATION">Type Reclassification</Option>
          <Option value="OTHER">Other Reason</Option>
        </Select>
      ),
    },
    {
      title: 'Remarks / Notes',
      dataIndex: 'notes',
      key: 'notes',
      width: 140,
      render: (val, record) => (
        <Input
          value={val}
          onChange={(e) => handleUpdateAdjLine(record.key, 'notes', e.target.value)}
          placeholder="Reason notes"
        />
      ),
    },
    {
      title: 'Action',
      key: 'action',
      width: 50,
      render: (_, record) => (
        <Button
          type="text"
          danger
          icon={<DeleteOutlined />}
          onClick={() => handleDeleteAdjLine(record.key)}
        />
      ),
    },
  ];

  const handleDeleteHistoryRecord = async (id: string) => {
    try {
      const res = await apiService.delete<{ success: boolean; message: string }>(`/production/open-stock/history/${id}`);
      if (res && res.success) {
        message.success(res.message || 'Transaction deleted and stock reverted successfully.');
        loadHistory(historyWarehouseId);
        loadItems(selectedWarehouseId);
        loadStats(selectedWarehouseId);
      }
    } catch (err: any) {
      message.error(err?.message || 'Failed to delete transaction.');
    }
  };

  const handleReverseHistoryRecord = async (id: string) => {
    try {
      const res = await apiService.post<{ success: boolean; message: string }>(`/production/open-stock/history/${id}/reverse`, {});
      if (res && res.success) {
        message.success(res.message || 'Transaction reversed successfully.');
        loadHistory(historyWarehouseId);
        loadItems(selectedWarehouseId);
        loadStats(selectedWarehouseId);
      }
    } catch (err: any) {
      message.error(err?.message || 'Failed to reverse transaction.');
    }
  };

  const historyColumns: ColumnsType<HistoryRecord> = [
    {
      title: 'Date & Time',
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 140,
      render: (val) => dayjs(val).format('YYYY-MM-DD HH:mm'),
    },
    {
      title: 'Reference #',
      dataIndex: 'referenceNumber',
      key: 'referenceNumber',
      width: 170,
      render: (val) => <Text code>{val}</Text>,
    },
    {
      title: 'Type',
      dataIndex: 'transactionType',
      key: 'transactionType',
      width: 140,
      render: (val) => {
        if (val === 'OPENING' || val === 'OPENING_STOCK') return <Tag color="blue">OPENING STOCK</Tag>;
        if (val === 'ADJUSTMENT_IN') return <Tag color="green">+ ADJUSTMENT IN</Tag>;
        if (val === 'ADJUSTMENT_OUT') return <Tag color="red">- ADJUSTMENT OUT</Tag>;
        return <Tag color="cyan">{val}</Tag>;
      },
    },
    {
      title: 'Floor / Warehouse',
      key: 'warehouse',
      width: 170,
      render: (_, record: any) =>
        record.warehouse?.warehouseName ||
        record.warehouse?.name ||
        record.warehouseName ||
        record.warehouse?.warehouseCode ||
        record.warehouseCode ||
        '-',
    },
    {
      title: 'Item (Name & Code)',
      key: 'item',
      width: 260,
      render: (_, record: any) => {
        const displayName = record.itemName || record.item?.itemName || record.item?.name || record.itemCode || record.item?.itemCode;
        const code = record.itemCode || record.item?.itemCode;
        const type = record.itemType || record.item?.itemType;
        return (
          <div>
            <div style={{ fontWeight: 600, color: '#096dd9', fontSize: 13 }}>
              {displayName || '—'}
            </div>
            <Space size={6} wrap style={{ marginTop: 2 }}>
              {code && (
                <Text type="secondary" code style={{ fontSize: 11 }}>
                  {code}
                </Text>
              )}
              {type && (
                <Tag color={ITEM_TYPE_COLORS[type] || 'default'} style={{ fontSize: 10 }}>
                  {ITEM_TYPE_LABELS[type] || type}
                </Tag>
              )}
            </Space>
          </div>
        );
      },
    },
    {
      title: 'Qty Applied',
      dataIndex: 'quantity',
      key: 'quantity',
      width: 120,
      render: (val, record: any) => {
        const isNeg = record.transactionType === 'ADJUSTMENT_OUT' || (val < 0);
        return (
          <Text strong style={{ color: isNeg ? '#cf1322' : '#389e0d' }}>
            {isNeg ? '-' : '+'}{fmtNum(Math.abs(val))} {record.uomSymbol || record.uomCode || 'PCS'}
          </Text>
        );
      },
    },
    {
      title: 'Floor Balance After',
      dataIndex: 'balanceAfter',
      key: 'balanceAfter',
      width: 140,
      render: (val, record: any) => {
        const bal = val !== undefined && val !== null ? val : record.quantity;
        return (
          <Badge
            count={`${fmtNum(bal)} ${record.uomSymbol || record.uomCode || 'PCS'}`}
            style={{ backgroundColor: '#52c41a' }}
          />
        );
      },
    },
    {
      title: 'Unit Cost',
      dataIndex: 'unitCost',
      key: 'unitCost',
      width: 110,
      render: (val) => `${fmtNum(val)} Rs`,
    },
    {
      title: 'Notes / Reason',
      dataIndex: 'notes',
      key: 'notes',
      render: (val) => val || '-',
    },
    {
      title: 'Action',
      key: 'action',
      width: 100,
      render: (_, record: any) => (
        <Popconfirm
          title="Delete Entry"
          description="Are you sure you want to delete this entry? This will remove the record from ledger and revert the floor stock."
          onConfirm={() => handleDeleteHistoryRecord(record.id)}
          okText="Yes, Delete"
          cancelText="No"
          okButtonProps={{ danger: true }}
        >
          <Button size="small" danger className="erp-action-btn act-delete" icon={<DeleteOutlined />} aria-label="Delete" />
        </Popconfirm>
      ),
    },
  ];

  return (
    <div className="prod-open-stock-container">
      {/* Sleek Modern Header Toolbar (Theme-Integrated) */}
      <div className="prod-open-stock-compact-header">
        <Row justify="space-between" align="middle" gutter={[12, 12]}>
          <Col xs={24} md={18}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div className="prod-header-icon-badge">
                <DatabaseOutlined style={{ fontSize: 20 }} />
              </div>
              <div>
                <h2 className="prod-header-title">Production Item Open Stock</h2>
                <span className="prod-header-subtitle">
                  Cutoff floor stock initialization & physical stock adjustments (FT, SP, PVC, ST, SW, PL) • 100% Floor Traceability
                </span>
              </div>
            </div>
          </Col>
          <Col xs={24} md={6} style={{ textAlign: 'right' }}>
            <Button
              icon={<SyncOutlined />}
              onClick={() => {
                loadWarehouses();
                if (currentActiveWarehouseId) loadItems(currentActiveWarehouseId, restrictItemsToWarehouse);
                if (activeTab === 'analytics') loadStats(selectedWarehouseId);
                if (activeTab === 'history') loadHistory(selectedWarehouseId);
                if (activeTab === 'matrix') loadMatrix(matrixDivision, matrixSearch);
              }}
              style={{ borderRadius: 8, fontWeight: 500 }}
            >
              Refresh Data
            </Button>
          </Col>
        </Row>
      </div>

      {/* Connected Folder Tabs Navigation (Company Settings Style) */}
      <div className="prod-folder-nav-wrapper" style={{ marginTop: 20 }}>
        <button
          type="button"
          className={`prod-folder-tab-btn ${activeTab === 'opening' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('opening')}
        >
          <DatabaseOutlined /> 1. Opening Stock Entry
        </button>
        <button
          type="button"
          className={`prod-folder-tab-btn ${activeTab === 'adjustment' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('adjustment')}
        >
          <ThunderboltOutlined /> 2. Floor Stock Adjustment & Variance
        </button>
        <button
          type="button"
          className={`prod-folder-tab-btn ${activeTab === 'analytics' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('analytics')}
        >
          <BarChartOutlined /> 3. Stock & Variance Analytics
        </button>
        <button
          type="button"
          className={`prod-folder-tab-btn ${activeTab === 'history' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('history')}
        >
          <HistoryOutlined /> 4. History & Ledger Audit
        </button>
        <button
          type="button"
          className={`prod-folder-tab-btn ${activeTab === 'matrix' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('matrix')}
        >
          <ApartmentOutlined /> 5. Department Stock Breakdown & Hierarchy
        </button>
      </div>

      {/* Main Tabs Container */}
      <Card className="prod-open-stock-main-card" bordered={false}>
        <Tabs
          activeKey={activeTab}
          onChange={(k) => setActiveTab(k)}
          renderTabBar={() => <div style={{ display: 'none' }} />}
          items={[
            {
              key: 'opening',
              label: (
                <span>
                  <DatabaseOutlined /> 1. Opening Stock Entry
                </span>
              ),
              children: (
                <div className="prod-open-stock-tab-content">
                  {/* Filter & Control Strip */}
                  <div className="prod-controls-strip">
                    <Row gutter={[16, 16]} align="bottom">
                      <Col xs={24} sm={12} md={7}>
                        <div className="prod-control-label">
                          <ShopOutlined /> Production Department / Warehouse *
                        </div>
                        <Select
                          showSearch
                          value={selectedWarehouseId || undefined}
                          onChange={(val) => {
                            setSelectedWarehouseId(val);
                            setAdjWarehouseId(val);
                            setOpenStockLines([]);
                          }}
                          loading={loadingWarehouses}
                          placeholder="Select Department / Floor Warehouse..."
                          style={{ width: '100%' }}
                        >
                          {warehouses.map((w) => (
                            <Option key={w.id} value={w.id}>
                              {w.warehouseCode} - {w.warehouseName || w.name} ({w.divisionName || 'Floor'})
                            </Option>
                          ))}
                        </Select>
                      </Col>

                      <Col xs={24} sm={12} md={5}>
                        <div className="prod-control-label">Cutoff Date *</div>
                        <DatePicker
                          value={cutoffDate}
                          onChange={(d) => d && setCutoffDate(d)}
                          style={{ width: '100%' }}
                          format="YYYY-MM-DD"
                        />
                      </Col>

                      <Col xs={24} sm={12} md={6}>
                        <div className="prod-control-label">Reference Number</div>
                        <Input
                          value={referenceNumber}
                          onChange={(e) => setReferenceNumber(e.target.value)}
                          placeholder="e.g. POS-202610-001"
                        />
                      </Col>

                      <Col xs={24} sm={12} md={6}>
                        <div className="prod-control-label">General Remarks / Notes</div>
                        <Input
                          value={generalNotes}
                          onChange={(e) => setGeneralNotes(e.target.value)}
                          placeholder="Opening stock as of 30th date..."
                        />
                      </Col>
                    </Row>
                  </div>

                  {/* Actions Toolbar */}
                  <div className="prod-actions-bar">
                    <Row justify="space-between" align="middle" gutter={[12, 12]}>
                      <Col xs={24} xl={17}>
                        <Space wrap size={12}>
                          <Button
                            type="primary"
                            icon={<ThunderboltOutlined />}
                            onClick={handleAutoPopulateFloorItems}
                            loading={loadingItems}
                            style={{
                              background: 'linear-gradient(135deg, var(--theme-accent, #1890ff) 0%, var(--theme-primary, #096dd9) 100%)',
                              borderColor: 'var(--theme-accent, #1890ff)',
                              color: 'var(--theme-on-accent, #ffffff)',
                              fontWeight: 600,
                              borderRadius: 8,
                              boxShadow: '0 3px 12px var(--theme-accent-soft, rgba(24, 144, 255, 0.35))',
                            }}
                          >
                            ⚡ Populate Floor Items ({items.length})
                          </Button>
                          <Button
                            type="primary"
                            icon={<PlusOutlined />}
                            onClick={handleAddLine}
                            style={{
                              background: 'var(--theme-accent, #1890ff)',
                              borderColor: 'var(--theme-accent, #1890ff)',
                              color: 'var(--theme-on-accent, #ffffff)',
                              fontWeight: 600,
                              borderRadius: 8,
                            }}
                          >
                            Add Row
                          </Button>
                          <Button
                            icon={<DownloadOutlined />}
                            onClick={handleDownloadTemplate}
                            style={{ borderRadius: 8, fontWeight: 500 }}
                          >
                            Download CSV Template
                          </Button>
                          <Upload
                            accept=".csv"
                            beforeUpload={handleCsvUpload}
                            showUploadList={false}
                          >
                            <Button icon={<UploadOutlined />} style={{ borderRadius: 8, fontWeight: 500 }}>
                              Upload CSV
                            </Button>
                          </Upload>
                          {openStockLines.length > 0 && (
                            <Popconfirm
                              title="Clear all lines?"
                              description="Are you sure you want to remove all lines from the grid?"
                              onConfirm={handleClearAllLines}
                              okText="Yes, Clear"
                              cancelText="Cancel"
                            >
                              <Button danger icon={<ClearOutlined />} style={{ borderRadius: 8 }}>
                                Clear Lines
                              </Button>
                            </Popconfirm>
                          )}
                        </Space>
                      </Col>

                      <Col xs={24} xl={7} style={{ textAlign: 'right' }}>
                        <Space wrap>
                          <Text type="secondary" style={{ fontSize: 12 }}>Filter by Type:</Text>
                          <Select
                            value={filterItemType}
                            onChange={(v) => setFilterItemType(v)}
                            style={{ width: 170 }}
                            size="middle"
                          >
                            <Option value="ALL">All Production Types</Option>
                            <Option value="RAW_MATERIAL">Raw Material</Option>
                            <Option value="WORK_IN_PROGRESS">Work In Progress</Option>
                            <Option value="SEMI_FINISHED">Semi-Finished</Option>
                            <Option value="FINISHED_GOOD">Finished Good</Option>
                          </Select>
                        </Space>
                      </Col>
                    </Row>
                  </div>

                  {/* Open Stock Grid Table */}
                  <div style={{ marginTop: 12 }}>
                    <Table
                      tableLayout="fixed"
                      dataSource={filteredOpenStockLines}
                      columns={openStockColumns}
                      pagination={{ pageSize: 25, showSizeChanger: true }}
                      scroll={{ x: showCustomerAndSoc ? 2900 : 1900 }}
                      size="middle"
                      locale={{
                        emptyText: (
                          <div style={{ padding: '30px 0', textAlign: 'center' }}>
                            <DatabaseOutlined style={{ fontSize: 40, color: '#bfbfbf', marginBottom: 10 }} />
                            <Paragraph style={{ margin: 0 }}>
                              No opening stock lines entered yet.
                            </Paragraph>
                            <Paragraph type="secondary" style={{ fontSize: 12, marginTop: 4 }}>
                              Click <b>"Auto-Populate All Floor Items"</b> above to load all items with names for this department, or click <b>"Add Row"</b>.
                            </Paragraph>
                          </div>
                        ),
                      }}
                    />
                  </div>

                  {/* Bottom Summary & Submit Bar */}
                  <div className="prod-summary-bar">
                    <Row justify="space-between" align="middle" gutter={[16, 16]}>
                      <Col xs={24} md={16}>
                        <Space size="large" wrap>
                          <Statistic
                            title="Total Line Items"
                            value={openStockSummary.lineCount}
                            suffix={`(${openStockSummary.validCount} valid)`}
                            valueStyle={{ fontSize: 18 }}
                          />
                          <Statistic
                            title="Total Quantity"
                            value={fmtNum(openStockSummary.totalQty)}
                            suffix={openStockSummary.totalCartons > 0 || primaryUom === 'Pcs' ? 'Pcs' : primaryUom}
                            valueStyle={{ fontSize: 18, color: '#389e0d' }}
                          />
                          {openStockSummary.totalCartons > 0 && (
                            <Statistic
                              title="Total Cartons"
                              value={fmtNum(openStockSummary.totalCartons)}
                              suffix={`CTN (${fmtNum(openStockSummary.totalCartons * 10)} GRS)`}
                              valueStyle={{ fontSize: 18, color: '#1890ff' }}
                            />
                          )}
                          <Statistic
                            title="Total Weight (Kg)"
                            value={fmtNum(openStockSummary.totalWeight, 2)}
                            suffix="Kg"
                            valueStyle={{ fontSize: 18, color: '#08979c' }}
                          />
                          {openStockSummary.totalMeters > 0 && (
                            <Statistic
                              title="Total Length (M)"
                              value={fmtNum(openStockSummary.totalMeters, 1)}
                              suffix="M"
                              valueStyle={{ fontSize: 18, color: '#13c2c2' }}
                            />
                          )}
                          <Statistic
                            title="Total Estimated Value"
                            value={fmtNum(openStockSummary.totalValue)}
                            prefix="Rs."
                            valueStyle={{ fontSize: 18, color: '#096dd9' }}
                          />
                        </Space>
                      </Col>

                      <Col xs={24} md={8} style={{ textAlign: 'right' }}>
                        <Button
                          type="primary"
                          size="large"
                          icon={<SaveOutlined />}
                          loading={submittingOpenStock}
                          onClick={handleSaveOpenStock}
                          disabled={openStockSummary.validCount === 0}
                          className="prod-btn-submit-save"
                        >
                          Save & Post Opening Stock
                        </Button>
                      </Col>
                    </Row>
                  </div>
                </div>
              ),
            },
            {
              key: 'adjustment',
              label: (
                <span>
                  <ThunderboltOutlined /> 2. Floor Stock Adjustment & Variance
                </span>
              ),
              children: (
                <div className="prod-open-stock-tab-content">
                  <Alert
                    message="Floor Stock Discrepancy Adjustment"
                    description="Enter physical count stock against system book balance. System automatically calculates surplus (+) or shortage (-) variances and updates inventory balances and stock ledger with full audit trails."
                    type="info"
                    showIcon
                    style={{ marginBottom: 16 }}
                  />

                  {/* Controls Strip */}
                  <div className="prod-controls-strip">
                    <Row gutter={[16, 16]} align="bottom">
                      <Col xs={24} sm={12} md={7}>
                        <div className="prod-control-label">Department / Warehouse *</div>
                        <Select
                          showSearch
                          value={adjWarehouseId || selectedWarehouseId || undefined}
                          onChange={(val) => {
                            setAdjWarehouseId(val);
                            setSelectedWarehouseId(val);
                            setAdjLines([]);
                          }}
                          placeholder="Select Department / Warehouse..."
                          style={{ width: '100%' }}
                        >
                          {warehouses.map((w) => (
                            <Option key={w.id} value={w.id}>
                              {w.warehouseCode} - {w.warehouseName || w.name} ({w.divisionName || 'Floor'})
                            </Option>
                          ))}
                        </Select>
                      </Col>

                      <Col xs={24} sm={12} md={5}>
                        <div className="prod-control-label">Adjustment Date *</div>
                        <DatePicker
                          value={adjDate}
                          onChange={(d) => d && setAdjDate(d)}
                          style={{ width: '100%' }}
                        />
                      </Col>

                      <Col xs={24} sm={12} md={6}>
                        <div className="prod-control-label">Reference Number</div>
                        <Input
                          value={adjReferenceNumber}
                          onChange={(e) => setAdjReferenceNumber(e.target.value)}
                        />
                      </Col>

                      <Col xs={24} sm={12} md={6}>
                        <div className="prod-control-label">Default Adjustment Reason</div>
                        <Select
                          value={adjDefaultReason}
                          onChange={(v) => setAdjDefaultReason(v)}
                          style={{ width: '100%' }}
                        >
                          <Option value="PHYSICAL_COUNT_DISCREPANCY">Floor Count Discrepancy</Option>
                          <Option value="DAMAGED_SCRAP">Damaged / Floor Scrap</Option>
                          <Option value="CUTOFF_CALIBRATION">Cutoff Stock Calibration</Option>
                          <Option value="EVAPORATION_LEAKAGE">Floor Leakage / Evaporation</Option>
                          <Option value="RECLASSIFICATION">Type Reclassification</Option>
                          <Option value="OTHER">Other Reason</Option>
                        </Select>
                      </Col>
                    </Row>
                  </div>

                  {/* Actions Toolbar */}
                  <div className="prod-actions-bar">
                    <Space wrap size={16}>
                      <Button
                        type="primary"
                        icon={<ThunderboltOutlined />}
                        onClick={handleLoadItemsForAdjustment}
                        style={{
                          background: 'linear-gradient(135deg, var(--theme-accent, #08979c) 0%, var(--theme-primary, #006d75) 100%)',
                          borderColor: 'var(--theme-accent, #08979c)',
                          color: 'var(--theme-on-accent, #ffffff)',
                          borderRadius: 8,
                          fontWeight: 600,
                          boxShadow: '0 3px 10px var(--theme-accent-soft, rgba(8, 151, 156, 0.35))',
                        }}
                      >
                        ⚡ Load Current Floor Items for Physical Verification
                      </Button>
                      <Button
                        icon={<PlusOutlined />}
                        onClick={handleAddAdjustmentLine}
                        style={{ borderRadius: 8, fontWeight: 500 }}
                      >
                        + Add Item Manually
                      </Button>
                      {adjLines.length > 0 && (
                        <Popconfirm
                          title="Zero-Out Physical Count?"
                          description="Set physical count to 0 for all loaded items? This creates a full shortage variance to write off/reset floor stock to 0."
                          onConfirm={handleZeroOutPhysicalCount}
                          okText="Yes, Set All to 0"
                          cancelText="Cancel"
                          okButtonProps={{ danger: true }}
                        >
                          <Button danger style={{ borderColor: '#ff4d4f', color: '#ff4d4f', borderRadius: 8, fontWeight: 500 }}>
                            Zero-Out All Physical Counts (0)
                          </Button>
                        </Popconfirm>
                      )}
                      {adjLines.length > 0 && (
                        <Button danger icon={<ClearOutlined />} onClick={() => setAdjLines([])} style={{ borderRadius: 8, fontWeight: 500 }}>
                          Clear Grid
                        </Button>
                      )}
                    </Space>
                  </div>

                  {/* Adjustment Grid Table */}
                  <div style={{ marginTop: 12 }}>
                    <Table
                      dataSource={adjLines}
                      columns={adjColumns}
                      pagination={{ pageSize: 25, showSizeChanger: true }}
                      scroll={{ x: 1300 }}
                      size="middle"
                      locale={{
                        emptyText: (
                          <div style={{ padding: '30px 0', textAlign: 'center' }}>
                            <ThunderboltOutlined style={{ fontSize: 40, color: '#bfbfbf', marginBottom: 10 }} />
                            <Paragraph style={{ margin: 0 }}>
                              No adjustment lines loaded.
                            </Paragraph>
                            <Paragraph type="secondary" style={{ fontSize: 12, marginTop: 4 }}>
                              Click <b>"Load Current Floor Items for Physical Verification"</b> to compare book balances with floor counts.
                            </Paragraph>
                          </div>
                        ),
                      }}
                    />
                  </div>

                  {/* Bottom Summary Bar */}
                  <div className="prod-summary-bar">
                    <Row justify="space-between" align="middle" gutter={[16, 16]}>
                      <Col xs={24} md={16}>
                        <Space size="large" wrap>
                          <Statistic
                            title="Total Items Audited"
                            value={adjSummary.totalCount}
                            valueStyle={{ fontSize: 18 }}
                          />
                          <Statistic
                            title="Surplus Items"
                            value={adjSummary.surplusCount}
                            valueStyle={{ fontSize: 18, color: '#389e0d' }}
                            prefix={<ArrowUpOutlined />}
                          />
                          <Statistic
                            title="Shortage Items"
                            value={adjSummary.shortageCount}
                            valueStyle={{ fontSize: 18, color: '#cf1322' }}
                            prefix={<ArrowDownOutlined />}
                          />
                          <Statistic
                            title="Net Quantity Variance"
                            value={fmtNum(adjSummary.netVarianceQty)}
                            suffix={isCcdDivision ? 'M' : isSpokeDivision ? 'Pcs' : 'Pcs / M'}
                            valueStyle={{
                              fontSize: 18,
                              color: adjSummary.netVarianceQty >= 0 ? '#389e0d' : '#cf1322',
                            }}
                          />
                          <Statistic
                            title="Net Weight Variance"
                            value={fmtNum(adjSummary.netVarianceWeight, 2)}
                            suffix="Kg"
                            valueStyle={{
                              fontSize: 18,
                              color: adjSummary.netVarianceWeight >= 0 ? '#08979c' : '#cf1322',
                            }}
                          />
                        </Space>
                      </Col>

                      <Col xs={24} md={8} style={{ textAlign: 'right' }}>
                        <Button
                          type="primary"
                          size="large"
                          icon={<SaveOutlined />}
                          loading={submittingAdj}
                          onClick={handleSaveAdjustment}
                          disabled={adjSummary.surplusCount === 0 && adjSummary.shortageCount === 0}
                          className="prod-btn-submit-save"
                        >
                          Save & Post Stock Adjustment
                        </Button>
                      </Col>
                    </Row>
                  </div>
                </div>
              ),
            },
            {
              key: 'analytics',
              label: (
                <span>
                  <BarChartOutlined /> 3. Stock & Variance Analytics
                </span>
              ),
              children: (
                <div className="prod-open-stock-tab-content">
                  {/* Top KPI Cards */}
                  {(() => {
                    const statsTotalItems = stats?.summary?.totalItems ?? stats?.totalItemsCount ?? 0;
                    const statsTotalQty = stats?.summary?.totalStockQty ?? stats?.totalStockQty ?? 0;
                    const statsTotalValue = stats?.totalStockValue ?? 0;
                    const statsSurplusCount = stats?.adjustments?.surplusCount ?? stats?.adjustmentsSummary?.surplusCount ?? 0;
                    const statsShortageCount = stats?.adjustments?.shortageCount ?? stats?.adjustmentsSummary?.shortageCount ?? 0;
                    const statsTotalAdjustments = (statsSurplusCount + statsShortageCount) || (stats?.adjustmentsSummary?.totalAdjustments ?? 0);
                    const statsNetVariance = stats?.summary?.netVarianceQty ?? stats?.adjustmentsSummary?.netVarianceQty ?? 0;

                    const statsItemTypes = (stats?.itemTypes || stats?.byItemType || []).map((it: any) => ({
                      type: it.type,
                      count: it.count,
                      totalQty: it.qty ?? it.totalQty ?? 0,
                      totalValue: it.totalValue ?? 0,
                    }));

                    const statsWarehouses = (stats?.warehouses || stats?.byWarehouse || []).map((w: any) => ({
                      warehouseId: w.id || w.warehouseId,
                      warehouseCode: w.code || w.warehouseCode,
                      warehouseName: w.name || w.warehouseName,
                      totalQty: w.qty ?? w.totalQty ?? 0,
                      totalValue: w.totalValue ?? 0,
                    }));

                    return (
                      <>
                        <Row gutter={[16, 16]}>
                          <Col xs={24} sm={12} md={6}>
                            <Card className="prod-kpi-card" bordered={false}>
                              <Statistic
                                title="Total Active Production Items"
                                value={statsTotalItems}
                                prefix={<DatabaseOutlined style={{ color: '#1890ff' }} />}
                              />
                            </Card>
                          </Col>
                          <Col xs={24} sm={12} md={6}>
                            <Card className="prod-kpi-card" bordered={false}>
                              <Statistic
                                title="Total Floor Stock Quantity"
                                value={fmtNum(statsTotalQty)}
                                prefix={<DatabaseOutlined style={{ color: '#52c41a' }} />}
                                valueStyle={{ color: '#389e0d' }}
                              />
                            </Card>
                          </Col>
                          <Col xs={24} sm={12} md={6}>
                            <Card className="prod-kpi-card" bordered={false}>
                              <Statistic
                                title="Estimated Floor Valuation"
                                value={fmtNum(statsTotalValue)}
                                prefix="Rs."
                                valueStyle={{ color: '#096dd9' }}
                              />
                            </Card>
                          </Col>
                          <Col xs={24} sm={12} md={6}>
                            <Card className="prod-kpi-card" bordered={false}>
                              <Statistic
                                title="Floor Stock Adjustments Logged"
                                value={statsTotalAdjustments}
                                prefix={<ThunderboltOutlined style={{ color: '#fa8c16' }} />}
                                suffix={
                                  <span style={{ fontSize: 12, color: '#8c8c8c' }}>
                                    (+{statsSurplusCount} / -{statsShortageCount})
                                  </span>
                                }
                              />
                            </Card>
                          </Col>
                        </Row>

                        {/* Visual Breakdown Charts */}
                        <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
                          {/* Chart 1: Item Type Distribution */}
                          <Col xs={24} lg={12}>
                            <Card
                              title={<span>📦 Floor Inventory by Item Type (Raw Material, WIP, Semi-Finished, Finished Goods)</span>}
                              bordered={false}
                              className="prod-chart-card"
                            >
                              {statsItemTypes.length > 0 ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                                  {statsItemTypes.map((item) => {
                                    const maxQty = Math.max(...statsItemTypes.map((x) => x.totalQty || 1));
                                    const pct = Math.min(100, Math.max(8, Math.round(((item.totalQty || 0) / maxQty) * 100)));
                                    const color =
                                      item.type === 'RAW_MATERIAL'
                                        ? '#722ed1'
                                        : item.type === 'WORK_IN_PROGRESS'
                                        ? '#1890ff'
                                        : item.type === 'SEMI_FINISHED'
                                        ? '#fa8c16'
                                        : '#52c41a';

                                    return (
                                      <div key={item.type}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                                          <Text strong>{ITEM_TYPE_LABELS[item.type] || item.type}</Text>
                                          <Text type="secondary">
                                            {item.count} items | <b>{fmtNum(item.totalQty)}</b> units {item.totalValue > 0 ? `| ${fmtNum(item.totalValue)} Rs` : ''}
                                          </Text>
                                        </div>
                                        <div className="prod-chart-bar-bg">
                                          <div
                                            className="prod-chart-bar-fill"
                                            style={{
                                              width: `${pct}%`,
                                              backgroundColor: color,
                                            }}
                                          />
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : (
                                <div style={{ textAlign: 'center', padding: '40px 0' }}>
                                  <Text type="secondary">No stock data available yet.</Text>
                                </div>
                              )}
                            </Card>
                          </Col>

                          {/* Chart 2: Department / Warehouse Distribution */}
                          <Col xs={24} lg={12}>
                            <Card
                              title={<span>🏭 Floor Inventory by Department / Warehouse</span>}
                              bordered={false}
                              className="prod-chart-card"
                            >
                              {statsWarehouses.length > 0 ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                                  {statsWarehouses.map((w) => {
                                    const maxQty = Math.max(...statsWarehouses.map((x) => x.totalQty || 1));
                                    const pct = Math.min(100, Math.max(8, Math.round(((w.totalQty || 0) / maxQty) * 100)));

                                    return (
                                      <div key={w.warehouseId}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                                          <Text strong>
                                            {w.warehouseCode} - {w.warehouseName}
                                          </Text>
                                          <Text type="secondary">
                                            <b>{fmtNum(w.totalQty)}</b> units {w.totalValue > 0 ? `| ${fmtNum(w.totalValue)} Rs` : ''}
                                          </Text>
                                        </div>
                                        <div className="prod-chart-bar-bg">
                                          <div
                                            className="prod-chart-bar-fill"
                                            style={{
                                              width: `${pct}%`,
                                              backgroundColor: '#13c2c2',
                                            }}
                                          />
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : (
                                <div style={{ textAlign: 'center', padding: '40px 0' }}>
                                  <Text type="secondary">No warehouse data available yet.</Text>
                                </div>
                              )}
                            </Card>
                          </Col>
                        </Row>

                        {/* Chart 3: Variance Surplus vs Shortage */}
                        <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
                          <Col xs={24}>
                            <Card
                              title={<span>⚖️ Floor Variance Breakdown</span>}
                              bordered={false}
                              className="prod-chart-card"
                            >
                              <Row gutter={[24, 24]} align="middle">
                                <Col xs={24} md={8}>
                                  <div style={{ textAlign: 'center', padding: '20px 0' }}>
                                    <Statistic
                                      title="Surplus"
                                      value={statsSurplusCount}
                                      prefix={<ArrowUpOutlined style={{ color: '#52c41a' }} />}
                                      suffix="items"
                                      valueStyle={{ color: '#389e0d', fontSize: 26 }}
                                    />
                                  </div>
                                </Col>
                                <Col xs={24} md={8}>
                                  <div style={{ textAlign: 'center', padding: '20px 0' }}>
                                    <Statistic
                                      title="Shortage"
                                      value={statsShortageCount}
                                      prefix={<ArrowDownOutlined style={{ color: '#f5222d' }} />}
                                      suffix="items"
                                      valueStyle={{ color: '#cf1322', fontSize: 26 }}
                                    />
                                  </div>
                                </Col>
                                <Col xs={24} md={8}>
                                  <div style={{ textAlign: 'center', padding: '20px 0' }}>
                                    <Statistic
                                      title="Net Floor Quantity Variance"
                                      value={fmtNum(statsNetVariance)}
                                      valueStyle={{
                                        fontSize: 26,
                                        color: statsNetVariance >= 0 ? '#389e0d' : '#cf1322',
                                      }}
                                    />
                                  </div>
                                </Col>
                              </Row>
                            </Card>
                          </Col>
                        </Row>
                      </>
                    );
                  })()}
                </div>
              ),
            },
            {
              key: 'history',
              label: (
                <span>
                  <HistoryOutlined /> 4. History & Ledger Audit
                </span>
              ),
              children: (
                <div className="prod-open-stock-tab-content">
                  {/* History Toolbar */}
                  <div className="prod-actions-bar">
                    <Row justify="space-between" align="middle" gutter={[12, 12]}>
                      <Col xs={24} md={16}>
                        <Space wrap>
                          <Input.Search
                            placeholder="Search by Item Code, Name or Reference..."
                            value={historySearch}
                            onChange={(e) => setHistorySearch(e.target.value)}
                            style={{ width: 240 }}
                            allowClear
                          />
                          <Select
                            value={historyWarehouseId}
                            onChange={(v) => {
                              setHistoryWarehouseId(v);
                              loadHistory(v);
                            }}
                            style={{ width: 220 }}
                          >
                            <Option value="ALL">All Departments / Warehouses</Option>
                            {warehouses.map((w) => (
                              <Option key={w.id} value={w.id}>
                                {w.warehouseCode} - {w.warehouseName || w.name}
                              </Option>
                            ))}
                          </Select>
                          <Select
                            value={historyFilterType}
                            onChange={(v) => setHistoryFilterType(v)}
                            style={{ width: 170 }}
                          >
                            <Option value="ALL">All Transactions</Option>
                            <Option value="OPENING">Opening Stock Only</Option>
                            <Option value="ADJUSTMENT_IN">Adjustment In (+)</Option>
                            <Option value="ADJUSTMENT_OUT">Adjustment Out (-)</Option>
                          </Select>
                          <Button
                            icon={<SyncOutlined />}
                            onClick={() => loadHistory(historyWarehouseId)}
                            loading={loadingHistory}
                          >
                            Refresh
                          </Button>
                        </Space>
                      </Col>

                      <Col xs={24} md={8} style={{ textAlign: 'right' }}>
                        <Text type="secondary">Showing {filteredHistory.length} audit records</Text>
                      </Col>
                    </Row>
                  </div>

                  <div style={{ marginTop: 12 }}>
                    <Table
                      dataSource={filteredHistory}
                      columns={historyColumns}
                      rowKey="id"
                      pagination={{ pageSize: 25, showSizeChanger: true }}
                      scroll={{ x: 1100 }}
                      size="middle"
                      loading={loadingHistory}
                    />
                  </div>
                </div>
              ),
            },
            {
              key: 'matrix',
              label: (
                <span>
                  <ApartmentOutlined /> 5. Department Stock Breakdown & Hierarchy
                </span>
              ),
              children: (
                <div className="prod-open-stock-tab-content">
                  {/* Top Control Bar */}
                  <div className="matrix-toolbar">
                    <Row justify="space-between" align="middle" gutter={[16, 16]}>
                      <Col xs={24} lg={14}>
                        <Space wrap size="middle">
                          <div>
                            <Text strong style={{ marginRight: 8, fontSize: 13 }}>Division:</Text>
                            <Select
                              value={matrixDivision}
                              onChange={(val) => {
                                setMatrixDivision(val);
                                localStorage.setItem('pwi_prod_matrix_selected_div', val);
                                loadMatrix(val, matrixSearch);
                              }}
                              style={{ width: 220 }}
                            >
                              <Option value="ALL">All Divisions</Option>
                              <Option value="d1000000-0000-0000-0000-000000000001">DIV-SPD - Spoke Division</Option>
                              <Option value="d1000000-0000-0000-0000-000000000002">DIV-CCD - Control Cable Division</Option>
                              <Option value="83ecd746-1cc9-4849-bec4-d00bcc3ceeec">DIV-PWI - Main Division E-51</Option>
                              <Option value="0653339b-94d0-4cc5-b880-e07908b2015f">DIV-NB - NB Division</Option>
                              <Option value="d1000000-0000-0000-0000-000000000005">DIV-005-WRD - WRD Division</Option>
                            </Select>
                          </div>

                          <Input.Search
                            placeholder="Filter department or item..."
                            allowClear
                            value={matrixSearch}
                            onChange={(e) => setMatrixSearch(e.target.value)}
                            onSearch={(val) => loadMatrix(matrixDivision, val)}
                            style={{ width: 240 }}
                          />

                          <Button
                            icon={<SyncOutlined />}
                            onClick={() => loadMatrix(matrixDivision, matrixSearch)}
                            loading={loadingMatrix}
                          >
                            Refresh
                          </Button>
                        </Space>
                      </Col>

                      <Col xs={24} lg={10} style={{ textAlign: 'right' }}>
                        <Space wrap size="small">
                          <Button
                            icon={<PlusCircleOutlined style={{ color: '#0284c7' }} />}
                            onClick={handleExpandAllWh}
                            style={{
                              borderRadius: 20,
                              background: '#f0f9ff',
                              borderColor: '#bae6fd',
                              fontWeight: 600,
                              color: '#0369a1',
                              boxShadow: '0 1px 2px rgba(2, 132, 199, 0.08)',
                            }}
                          >
                            Expand All
                          </Button>
                          <Button
                            icon={<MinusCircleOutlined />}
                            onClick={handleCollapseAllWh}
                            className="matrix-btn-collapse"
                            style={{
                              borderRadius: 20,
                              fontWeight: 600,
                            }}
                          >
                            Collapse All
                          </Button>

                          {isReorderMode ? (
                            <>
                              <Button
                                type="primary"
                                icon={<SaveOutlined />}
                                onClick={handleSaveCustomOrder}
                                style={{ background: '#52c41a', borderColor: '#52c41a' }}
                              >
                                Save Custom Layout
                              </Button>
                              <Button
                                icon={<ClearOutlined />}
                                onClick={handleResetOrder}
                                danger
                              >
                                Reset Order
                              </Button>
                              <Button
                                icon={<LockOutlined />}
                                onClick={() => setIsReorderMode(false)}
                              >
                                Cancel
                              </Button>
                            </>
                          ) : (
                            <Button
                              icon={<UnlockOutlined />}
                              onClick={() => setIsReorderMode(true)}
                              style={{ borderColor: '#faad14', color: '#d48806' }}
                            >
                              Re-order / Sequence Edit
                            </Button>
                          )}
                        </Space>
                      </Col>
                    </Row>
                  </div>

                  {/* Mode Alert if Re-ordering */}
                  {isReorderMode && (
                    <Alert
                      message="Re-order Sequence Mode Active"
                      description="Use the Up (▲) and Down (▼) buttons on each department card to arrange the sequence as needed. When finished, click 'Save Custom Layout' to permanently store this order for the selected division."
                      type="warning"
                      showIcon
                      style={{ marginBottom: 16 }}
                    />
                  )}

                  {/* Total Summary Strip */}
                  {(() => {
                    const totalDepts = matrixData.length;
                    const totalItems = matrixData.reduce((sum, r) => sum + (r.summary?.totalItems || 0), 0);
                    const totalWeightKg = matrixData.reduce((sum, r) => sum + (r.summary?.totalWeightKg || 0), 0);
                    const totalPieces = matrixData.reduce((sum, r) => sum + (r.summary?.totalPieces || 0), 0);
                    const totalGross = matrixData.reduce((sum, r) => {
                      return (
                        sum +
                        (r.summary?.totalGross ??
                          (r.items || []).reduce(
                            (s, it) => s + (it.convertedGross ?? (it.convertedPieces > 0 ? it.convertedPieces / 144 : 0)),
                            0,
                          ))
                      );
                    }, 0);
                    // Cartons distinction:
                    // 1. FG Complete Cartons (e.g. SPI FG Dispatch Warehouse: 850 CTN) - Ready for dispatch
                    // 2. Nipple Packing Potential (e.g. SPI Nipple Packing Warehouse: 5,379.6 CTN) - Loose nipples
                    const isRowFgWarehouse = (r: DepartmentStockMatrixRow) => {
                      const code = (r.warehouseCode || '').toUpperCase();
                      const name = (r.warehouseName || '').toUpperCase();
                      const type = (r.warehouseType || '').toUpperCase();
                      const isNip = r.isNippleWarehouse || code.includes('WH-002') || name.includes('NIPPLE') || code.includes('NIP');
                      if (isNip) return false;
                      return (
                        r.isFgWarehouse ||
                        code.includes('FGDW') ||
                        code.includes('DISPATCH') ||
                        name.includes('DISPATCH') ||
                        (name.includes('FG') && !name.includes('NIPPLE')) ||
                        type.includes('FINISHED')
                      );
                    };

                    const isRowNippleWarehouse = (r: DepartmentStockMatrixRow) => {
                      const code = (r.warehouseCode || '').toUpperCase();
                      const name = (r.warehouseName || '').toUpperCase();
                      return (
                        r.isNippleWarehouse ||
                        code.includes('WH-002') ||
                        name.includes('NIPPLE') ||
                        code.includes('NIP')
                      );
                    };

                    const totalFgCartons = matrixData.reduce((sum, r) => {
                      if (!isRowFgWarehouse(r)) return sum;
                      return sum + (r.summary?.totalCartons ?? (r.items || []).reduce((s, it) => s + (it.convertedCartons ?? 0), 0));
                    }, 0);

                    const totalNippleCartons = matrixData.reduce((sum, r) => {
                      if (!isRowNippleWarehouse(r)) return sum;
                      return sum + (r.summary?.totalCartons ?? (r.items || []).reduce((s, it) => s + (it.convertedCartons ?? 0), 0));
                    }, 0);

                    const totalValuation = matrixData.reduce((sum, r) => sum + (r.summary?.totalValuation || 0), 0);

                    return (
                      <div className="matrix-kpi-grid">
                        {/* 1. Active Floors */}
                        <div className="matrix-kpi-card kpi-blue">
                          <div className="matrix-kpi-watermark">
                            <ApartmentOutlined />
                          </div>
                          <div className="matrix-kpi-header">
                            <span className="matrix-kpi-icon-pill">
                              <ApartmentOutlined />
                            </span>
                            <span className="matrix-kpi-label">Active Floors</span>
                          </div>
                          <div className="matrix-kpi-body">
                            <span className="matrix-kpi-value">{totalDepts}</span>
                            <span className="matrix-kpi-unit">Depts</span>
                          </div>
                        </div>

                        {/* 2. Items with Stock */}
                        <div className="matrix-kpi-card kpi-cyan">
                          <div className="matrix-kpi-watermark">
                            <AppstoreOutlined />
                          </div>
                          <div className="matrix-kpi-header">
                            <span className="matrix-kpi-icon-pill">
                              <AppstoreOutlined />
                            </span>
                            <span className="matrix-kpi-label">Items with Stock</span>
                          </div>
                          <div className="matrix-kpi-body">
                            <span className="matrix-kpi-value">{totalItems}</span>
                            <span className="matrix-kpi-unit">Items</span>
                          </div>
                        </div>

                        {/* 3. Weight (KG) */}
                        <div className="matrix-kpi-card kpi-indigo">
                          <div className="matrix-kpi-watermark">
                            <DashboardOutlined />
                          </div>
                          <div className="matrix-kpi-header">
                            <span className="matrix-kpi-icon-pill">
                              <DashboardOutlined />
                            </span>
                            <span className="matrix-kpi-label">Weight (KG)</span>
                          </div>
                          <div className="matrix-kpi-body">
                            <span className="matrix-kpi-value">{fmtNum(totalWeightKg, 2)}</span>
                            <span className="matrix-kpi-unit">KG</span>
                          </div>
                        </div>

                        {/* 4. Pieces (PCS) */}
                        <div className="matrix-kpi-card kpi-teal">
                          <div className="matrix-kpi-watermark">
                            <FieldNumberOutlined />
                          </div>
                          <div className="matrix-kpi-header">
                            <span className="matrix-kpi-icon-pill">
                              <FieldNumberOutlined />
                            </span>
                            <span className="matrix-kpi-label">Pieces (PCS)</span>
                          </div>
                          <div className="matrix-kpi-body">
                            <span className="matrix-kpi-value">{fmtNum(totalPieces, 0)}</span>
                            <span className="matrix-kpi-unit">PCS</span>
                          </div>
                        </div>

                        {/* 5. Total Gross (GRS) */}
                        <div className="matrix-kpi-card kpi-purple">
                          <div className="matrix-kpi-watermark">
                            <GoldOutlined />
                          </div>
                          <div className="matrix-kpi-header">
                            <span className="matrix-kpi-icon-pill">
                              <GoldOutlined />
                            </span>
                            <span className="matrix-kpi-label">Total Gross</span>
                          </div>
                          <div className="matrix-kpi-body">
                            <span className="matrix-kpi-value">{fmtNum(totalGross, totalGross % 1 === 0 ? 0 : 2)}</span>
                            <span className="matrix-kpi-unit">GRS</span>
                          </div>
                        </div>

                        {/* 6. Cartons (CTN) - Complete Finished Goods only */}
                        <div className="matrix-kpi-card kpi-orange">
                          <div className="matrix-kpi-watermark">
                            <InboxOutlined />
                          </div>
                          <div className="matrix-kpi-header">
                            <span className="matrix-kpi-icon-pill">
                              <InboxOutlined />
                            </span>
                            <Tooltip title={`FG Complete Ready for Dispatch: ${fmtNum(totalFgCartons, 0)} CTN | Nipple Pack Potential (Loose Nipples): ${fmtNum(totalNippleCartons, 1)} CTN`}>
                              <span className="matrix-kpi-label" style={{ cursor: 'pointer' }}>
                                Cartons (CTN) <InfoCircleOutlined style={{ fontSize: 10, marginLeft: 2, color: '#d97706' }} />
                              </span>
                            </Tooltip>
                          </div>
                          <div className="matrix-kpi-body">
                            <span className="matrix-kpi-value">{fmtNum(totalFgCartons, totalFgCartons % 1 === 0 ? 0 : 1)}</span>
                            <span className="matrix-kpi-unit">CTN</span>
                          </div>
                          <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
                            <Tag color="green" style={{ margin: 0, padding: '1px 6px', fontSize: 10, fontWeight: 700, borderRadius: 4, lineHeight: '16px' }}>
                              FG Complete (Dispatch)
                            </Tag>
                            {totalNippleCartons > 0 && (
                              <Tooltip title="Loose nipple packing potential (in Nipple Packing Warehouse). Excluded from total dispatch cartons, visible in warehouse row.">
                                <span style={{ color: '#d97706', fontSize: 10, fontWeight: 600, cursor: 'help' }}>
                                  ({fmtNum(totalNippleCartons, 1)} Only Nipple)
                                </span>
                              </Tooltip>
                            )}
                          </div>
                        </div>

                        {/* 7. Total Valuation */}
                        <div className="matrix-kpi-card kpi-emerald">
                          <div className="matrix-kpi-watermark">
                            <DollarCircleOutlined />
                          </div>
                          <div className="matrix-kpi-header">
                            <span className="matrix-kpi-icon-pill">
                              <DollarCircleOutlined />
                            </span>
                            <span className="matrix-kpi-label">Total Valuation</span>
                          </div>
                          <div className="matrix-kpi-body">
                            <span className="matrix-kpi-value">Rs. {fmtNum(totalValuation, 0)}</span>
                            <span className="matrix-kpi-unit">PKR</span>
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {/* List of Department/Warehouse Cards */}
                  {loadingMatrix ? (
                    <div style={{ textAlign: 'center', padding: '60px 0' }}>
                      <SyncOutlined spin style={{ fontSize: 32, color: '#1890ff' }} />
                      <div style={{ marginTop: 12, color: '#64748b' }}>Loading department stock matrix...</div>
                    </div>
                  ) : matrixData.length === 0 ? (
                    <Alert
                      message="No Department Floor Stock Found"
                      description="No active stock balances match the selected division or search query."
                      type="info"
                      showIcon
                      style={{ marginTop: 20 }}
                    />
                  ) : (
                    matrixData.map((wh, idx) => {
                      const isExpanded = expandedWhKeys.includes(wh.warehouseId);
                      const itemCount = wh.summary?.totalItems || wh.items?.length || 0;
                      const totWeight = wh.summary?.totalWeightKg || 0;
                      const totPieces = wh.summary?.totalPieces || 0;
                      const whCode = (wh.warehouseCode || '').toUpperCase();
                      const whName = (wh.warehouseName || '').toLowerCase();
                      const isNippleWh =
                        wh.isNippleWarehouse ||
                        whCode.includes('WH-002') ||
                        whName.includes('nipple') ||
                        whCode.includes('NIP');
                      const isFgWh =
                        !isNippleWh &&
                        (wh.isFgWarehouse ||
                          whCode.includes('FGDW') ||
                          whName.includes('dispatch') ||
                          (wh.warehouseType || '').toUpperCase().includes('FINISHED') ||
                          whName.includes('fg dispatch'));
                      const totGross =
                        wh.summary?.totalGross ??
                        (wh.items || []).reduce(
                          (sum, item) => sum + (item.convertedGross ?? (item.convertedPieces > 0 ? item.convertedPieces / 144 : 0)),
                          0,
                        );
                      const totCartons =
                        wh.summary?.totalCartons ??
                        (wh.items || []).reduce((sum, item) => sum + (item.convertedCartons ?? 0), 0);

                      return (
                        <div key={wh.warehouseId} className={`matrix-wh-card ${isExpanded ? 'is-expanded' : ''}`}>
                          {/* Warehouse Card Header */}
                          <div
                            className="matrix-wh-header"
                            onClick={() => handleToggleExpandWh(wh.warehouseId)}
                          >
                            <div className="matrix-wh-title-box">
                              {/* Re-order controls when in edit mode */}
                              {isReorderMode && (
                                <div className="matrix-order-controls" onClick={(e) => e.stopPropagation()}>
                                  <Button
                                    size="small"
                                    icon={<ArrowUpOutlined />}
                                    disabled={idx === 0}
                                    onClick={() => handleMoveWarehouse(idx, 'UP')}
                                  />
                                  <Button
                                    size="small"
                                    icon={<ArrowDownOutlined />}
                                    disabled={idx === matrixData.length - 1}
                                    onClick={() => handleMoveWarehouse(idx, 'DOWN')}
                                  />
                                  <Tag color="orange" style={{ fontWeight: 'bold' }}>#{idx + 1}</Tag>
                                </div>
                              )}

                              {/* Prominent Expand Button with Modern Circle Icon */}
                              <Button
                                type="text"
                                size="small"
                                className="matrix-wh-expand-btn"
                                icon={
                                  isExpanded ? (
                                    <DownCircleOutlined style={{ fontSize: 20, color: '#10b981' }} />
                                  ) : (
                                    <RightCircleOutlined style={{ fontSize: 20, color: '#0ea5e9' }} />
                                  )
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleExpandWh(wh.warehouseId);
                                }}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  width: 32,
                                  height: 32,
                                  borderRadius: '50%',
                                }}
                              />

                              <Tag color="blue" style={{ fontSize: 13, fontWeight: 700, padding: '2px 8px' }}>
                                {wh.warehouseCode}
                              </Tag>

                              <Text strong className="matrix-wh-name" style={{ fontSize: 15 }}>
                                {wh.warehouseName}
                              </Text>

                              <Tag color={wh.inferredDivision === 'SPI' ? 'purple' : wh.inferredDivision === 'CCD' ? 'cyan' : 'default'}>
                                {wh.divisionName || wh.inferredDivision}
                              </Tag>
                            </div>

                            {/* Summary Badges on Header */}
                            <div className="matrix-wh-summary-badges" onClick={(e) => e.stopPropagation()}>
                              <Tag color={itemCount > 0 ? 'geekblue' : 'default'} style={{ fontSize: 12 }}>
                                📦 {itemCount} Items
                              </Tag>
                              <Tag color="blue" style={{ fontSize: 12, fontWeight: 600 }}>
                                ⚖️ {fmtNum(totWeight, 2)} KG
                              </Tag>
                              <Tag color="cyan" style={{ fontSize: 12, fontWeight: 600 }}>
                                🔢 {fmtNum(totPieces, 0)} PCS
                              </Tag>
                              {totGross > 0 && (
                                <Tag color="purple" style={{ fontSize: 12, fontWeight: 700 }}>
                                  📦 {fmtNum(totGross, totGross % 1 === 0 ? 0 : 2)} GRS
                                </Tag>
                              )}
                              {totCartons > 0 && (
                                isFgWh ? (
                                  <Tag color="green" style={{ fontSize: 12, fontWeight: 700, border: '1px solid #52c41a' }}>
                                    📦 {fmtNum(totCartons, totCartons % 1 === 0 ? 0 : 1)} CTN (FG Complete)
                                  </Tag>
                                ) : isNippleWh ? (
                                  <Tooltip title="Loose nipple packing potential (Only Nipple). Kept for inventory tracking; not complete dispatch sets.">
                                    <Tag color="orange" style={{ fontSize: 12, fontWeight: 700, cursor: 'help' }}>
                                      📦 {fmtNum(totCartons, totCartons % 1 === 0 ? 0 : 1)} CTN (Only Nipple)
                                    </Tag>
                                  </Tooltip>
                                ) : (
                                  <Tag color="orange" style={{ fontSize: 12, fontWeight: 700 }}>
                                    📦 {fmtNum(totCartons, totCartons % 1 === 0 ? 0 : 1)} CTN
                                  </Tag>
                                )
                              )}
                              <Button
                                size="small"
                                type="link"
                                onClick={() => {
                                  setAdjWarehouseId(wh.warehouseId);
                                  setActiveTab('adjustment');
                                }}
                              >
                                Physical Verification &rarr;
                              </Button>
                            </div>
                          </div>

                          {/* Expanded Item Breakdown Table */}
                          {isExpanded && (
                            <div className="matrix-item-content">
                              {wh.items && wh.items.length > 0 ? (
                                <Table
                                  dataSource={wh.items}
                                  rowKey="itemId"
                                  pagination={false}
                                  size="small"
                                  bordered
                                  columns={[
                                    {
                                      title: '#',
                                      width: 45,
                                      align: 'center',
                                      render: (_, __, i) => i + 1,
                                    },
                                    {
                                      title: 'Item (Name & Code)',
                                      key: 'item',
                                      width: 280,
                                      render: (_, rec) => (
                                        <div>
                                          <div className="matrix-item-name" style={{ fontWeight: 600, fontSize: 13 }}>
                                            {rec.itemName}
                                          </div>
                                          <Space size={6} wrap style={{ marginTop: 2 }}>
                                            <Text type="secondary" code style={{ fontSize: 11 }}>
                                              {rec.itemCode}
                                            </Text>
                                            <Tag color={ITEM_TYPE_COLORS[rec.itemType] || 'default'} style={{ fontSize: 10 }}>
                                              {ITEM_TYPE_LABELS[rec.itemType] || rec.itemType}
                                            </Tag>
                                          </Space>
                                        </div>
                                      ),
                                    },
                                    {
                                      title: (
                                        <Tooltip title="Auto-loaded from Item Master profile">
                                          <span>Per-Piece Weight (Kg/pc)</span>
                                        </Tooltip>
                                      ),
                                      key: 'weightPerPiece',
                                      width: 160,
                                      align: 'right',
                                      render: (_, rec) =>
                                        rec.weightPerPiece > 0 ? (
                                          <Space size={4}>
                                            <Text strong style={{ color: '#08979c', fontFamily: 'monospace' }}>
                                              {rec.weightPerPiece.toFixed(6)}
                                            </Text>
                                            <Tag color="cyan" style={{ fontSize: 10, padding: '0 4px', margin: 0 }}>
                                              AUTO
                                            </Tag>
                                          </Space>
                                        ) : (
                                          <Text type="secondary" style={{ fontSize: 11 }}>
                                            Not set (0)
                                          </Text>
                                        ),
                                    },
                                    {
                                      title: 'System Book Stock',
                                      key: 'primaryStock',
                                      width: 170,
                                      align: 'right',
                                      render: (_, rec) => {
                                        const ext = computeItemExtendedUnits(rec, wh.warehouseCode, wh.warehouseName, wh.inferredDivision);
                                        return (
                                          <div style={{ textAlign: 'right' }}>
                                            <div>
                                              <Text strong className="matrix-stock-val" style={{ fontSize: 13.5 }}>
                                                {fmtNum(rec.primaryStock, rec.isKg ? 2 : 0)}
                                              </Text>{' '}
                                              <Tag color={rec.isKg ? 'geekblue' : 'cyan'} style={{ fontWeight: 600 }}>{rec.uomCode}</Tag>
                                            </div>
                                            {(ext.showGross || ext.showCartons) && (
                                              <div style={{ marginTop: 4, display: 'flex', justifyContent: 'flex-end', gap: 4, flexWrap: 'wrap' }}>
                                                {ext.showGross && (
                                                  <Tag color="purple" style={{ margin: 0, fontSize: 10.5, fontWeight: 700, padding: '0 5px', lineHeight: '18px' }}>
                                                    {fmtNum(ext.gross, ext.gross % 1 === 0 ? 0 : 2)} GRS
                                                  </Tag>
                                                )}
                                                {ext.showCartons && (
                                                  <Tag color={isFgWh ? 'green' : 'orange'} style={{ margin: 0, fontSize: 10.5, fontWeight: 700, padding: '0 5px', lineHeight: '18px' }}>
                                                    {fmtNum(ext.cartons, ext.cartons % 1 === 0 ? 0 : 1)} CTN {isFgWh ? '(FG)' : isNippleWh ? '(Nip)' : ''}
                                                  </Tag>
                                                )}
                                              </div>
                                            )}
                                          </div>
                                        );
                                      },
                                    },
                                    {
                                      title: (
                                        <Tooltip title="Multi-Unit Conversion: Weight (KG), Pieces (PCS), Gross (144 pcs/grs), and Cartons (CTN)">
                                          <span>Breakdown (KG · PCS · GRS{isFgWh ? ' · CTN FG' : isNippleWh ? ' · CTN (Only Nipple)' : ''})</span>
                                        </Tooltip>
                                      ),
                                      key: 'dualConversion',
                                      width: 250,
                                      render: (_, rec) => {
                                        const ext = computeItemExtendedUnits(rec, wh.warehouseCode, wh.warehouseName, wh.inferredDivision);
                                        const weightFormula = rec.isKg
                                          ? 'Direct Book Weight'
                                          : `${fmtNum(rec.primaryStock, 0)} PCS × ${rec.weightPerPiece.toFixed(6)} Kg/pc`;
                                        const piecesFormula = rec.isKg
                                          ? `${fmtNum(rec.primaryStock, 2)} KG ÷ ${rec.weightPerPiece.toFixed(6)} Kg/pc`
                                          : 'Direct Book Pieces';

                                        return (
                                          <div className="matrix-dual-unit-box">
                                            <Tooltip title={`Weight: ${weightFormula}`}>
                                              <div className="matrix-unit-line line-weight">
                                                <span style={{ fontWeight: 600 }}>⚖️ Weight (KG)</span>
                                                <span style={{ fontWeight: 700 }}>
                                                  {fmtNum(rec.convertedWeightKg, 2)} KG
                                                </span>
                                              </div>
                                            </Tooltip>
                                            <Tooltip title={`Pieces: ${piecesFormula}`}>
                                              <div className="matrix-unit-line line-pcs">
                                                <span style={{ fontWeight: 600 }}>🔢 Pieces (PCS)</span>
                                                <span style={{ fontWeight: 700 }}>
                                                  {fmtNum(rec.convertedPieces, 0)} PCS
                                                </span>
                                              </div>
                                            </Tooltip>
                                            {ext.showGross && (
                                              <Tooltip title={`Gross = ${fmtNum(rec.convertedPieces, 0)} Pieces ÷ 144 pcs/gross`}>
                                                <div className="matrix-unit-line line-gross">
                                                  <span style={{ fontWeight: 600 }}>📦 Gross (GRS)</span>
                                                  <span style={{ fontWeight: 700 }}>
                                                    {fmtNum(ext.gross, ext.gross % 1 === 0 ? 0 : 2)} GRS
                                                  </span>
                                                </div>
                                              </Tooltip>
                                            )}
                                            {ext.showCartons && (
                                              <Tooltip
                                                title={
                                                  isFgWh
                                                    ? `FG Complete Cartons = ${fmtNum(ext.gross, 2)} Gross ÷ ${ext.grossPerCarton} GRS/Carton (${Math.round(ext.grossPerCarton * 144).toLocaleString()} pcs/ctn) - Complete Dispatch Ready`
                                                    : isNippleWh
                                                    ? `Nipple Packing Potential = ${fmtNum(ext.gross, 2)} Gross ÷ ${ext.grossPerCarton} GRS/Carton (${Math.round(ext.grossPerCarton * 144).toLocaleString()} pcs/ctn) - Only Loose Nipples`
                                                    : `Cartons = ${fmtNum(ext.gross, 2)} Gross ÷ ${ext.grossPerCarton} GRS/Carton`
                                                }
                                              >
                                                <div className="matrix-unit-line line-carton">
                                                  <span style={{ fontWeight: 600 }}>📦 Cartons (CTN)</span>
                                                  <span style={{ fontWeight: 700 }}>
                                                    {fmtNum(ext.cartons, ext.cartons % 1 === 0 ? 0 : 1)} CTN{' '}
                                                    <span style={{ fontSize: 10.5, fontWeight: 600, color: isFgWh ? '#389e0d' : '#d97706' }}>
                                                      {isFgWh ? '(FG Complete)' : isNippleWh ? '(Only Nipple)' : ''}
                                                    </span>
                                                  </span>
                                                </div>
                                              </Tooltip>
                                            )}
                                          </div>
                                        );
                                      },
                                    },
                                    {
                                      title: 'Unit Rate & Value (PKR)',
                                      key: 'valuation',
                                      width: 160,
                                      align: 'right',
                                      render: (_, rec) => (
                                        <div>
                                          <div style={{ fontSize: 11, color: '#64748b' }}>
                                            {rec.unitCost > 0 ? `@ ${fmtNum(rec.unitCost, 2)} Rs` : '—'}
                                          </div>
                                          <div style={{ fontWeight: 700, color: '#096dd9', fontSize: 13 }}>
                                            {fmtNum(rec.totalValuation)} Rs
                                          </div>
                                        </div>
                                      ),
                                    },
                                    {
                                      title: 'Action',
                                      key: 'action',
                                      width: 90,
                                      align: 'center',
                                      render: () => (
                                        <Button
                                          size="small"
                                          type="link"
                                          onClick={() => {
                                            setAdjWarehouseId(wh.warehouseId);
                                            setActiveTab('adjustment');
                                          }}
                                        >
                                          Adjust
                                        </Button>
                                      ),
                                    },
                                  ]}
                                />
                              ) : (
                                <div style={{ padding: '24px 0', textAlign: 'center', color: '#94a3b8' }}>
                                  No items currently recorded with positive balance in this department.
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
};

export default ProductionItemOpenStock;
