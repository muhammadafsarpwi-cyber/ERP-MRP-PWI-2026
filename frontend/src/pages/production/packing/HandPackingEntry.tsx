import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { getCompanyName, getCompanyNameHtml } from '../../../utils/companyProfile';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Card, Row, Col, Form, Select, DatePicker, Input, InputNumber, Button, Space,
  Typography, Progress, Tag, Table, Alert, Tooltip, App, Segmented,
  Divider, Popconfirm, Spin, Badge, Modal, Switch, Checkbox, message, theme,
} from 'antd';
import { LoadingState } from '../../../components/shared/LoadingState';
import {
  ArrowLeftOutlined, SearchOutlined, SaveOutlined, PlusOutlined, DeleteOutlined,
  InboxOutlined, CheckCircleFilled, SyncOutlined,
  InfoCircleOutlined, ShoppingCartOutlined, DatabaseOutlined,
  CalendarOutlined, UserOutlined, WarningFilled,
  CheckCircleOutlined, ClockCircleOutlined,
  SwapOutlined, FileTextOutlined, AppstoreOutlined,
  ExclamationCircleOutlined, TeamOutlined,
  EnvironmentOutlined, EyeOutlined, EditOutlined,
  MinusOutlined, FullscreenOutlined, FullscreenExitOutlined,
  ExpandAltOutlined, CloseOutlined, HolderOutlined, SettingOutlined, WhatsAppOutlined,
  DownOutlined, RightOutlined, PlusCircleOutlined, PrinterOutlined, FilePdfOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import apiService from '../../../services/api';
import { usePermission } from '../../../hooks/usePermission';
import { useUserStore } from '../../../store/userStore';
import { tabSessionCache } from '../../../services/tabSessionCache';
import {
  getLookupsSnapshot,
  prefetchAllLookups,
  fetchCachedCustomers,
} from '../../../services/lookupsCache';
import { formatNumber, toNum } from '../../../utils/numberFormat';
import { isOpenWithoutNipplePacking } from '../../../utils/spokeNipplePosition';
import PageHeader from '../../../components/shared/PageHeader';
import { getSavedPackingTargetConfig, savePackingTargetConfig, PACKING_TARGET_EVENT } from './packingTargetConfig';
import { buildNippleDeficitWhatsApp } from './packingWhatsApp';
import ProductionFilterBar, { type ProductionFilterValues } from '../../../components/production/ProductionFilterBar';
import { useAllowedDivisions, enforceAllowedDivision } from '../../../hooks/useAllowedDivisions';
import { resolvePackingOrgDefaults, packingFilterSignature, buildPackingListQuery, openStockRowMatches, PACKING_STATUS_OPTIONS } from './packingRegisterFilters';
import { buildOwnConsumptionIndex, buildOwnConsumptionIndexFromLedgerRows, addBackOwnConsumption, addBackOwnConsumptionTotal, stockToGrossPcs, estimateOwnDeductionGross, type OwnConsumptionIndex } from './packingEditStock';
import { PWI_LOGO_BASE64 } from '../../../assets/pwiLogoBase64';
import './handPackingComponentTable.css';
import '../../../styles/rejectionEntry.css';

const { Title, Text } = Typography;

// Standard conversion units (configured / fallback)
// Authoritative Factory Standard: 1 Gross = 144 PCS, 1 Carton = 10 Gross = 1,440 PCS
export const PCS_PER_GROSS = 144;
export const GROSS_PER_CARTON = 10;
export const PCS_PER_CARTON = 1440; // 10 Gross * 144 PCS
export const DEFAULT_PCS_PER_GROSS = PCS_PER_GROSS;
export const DEFAULT_GROSS_PER_CARTON = GROSS_PER_CARTON;
export const DEFAULT_PCS_PER_CARTON = PCS_PER_CARTON;

/**
 * Diagonal Expand / Collapse Icon (↖ ↘) matching user's custom icon specification.
 * When collapsed: displays two outward diagonal arrows ↖ ↘.
 * When expanded: displays two inward diagonal arrows ↘ ↖.
 */
export const DiagonalExpandIcon: React.FC<{ expanded: boolean; color?: string; size?: number }> = ({
  expanded,
  color = 'currentColor',
  size = 14,
}) => {
  if (expanded) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={color}
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ display: 'inline-block', verticalAlign: 'middle' }}
      >
        {/* Top-left inward arrow ↘ */}
        <polyline points="3,10 10,10 10,3" />
        <line x1="10" y1="10" x2="3" y2="3" />

        {/* Bottom-right inward arrow ↖ */}
        <polyline points="21,14 14,14 14,21" />
        <line x1="14" y1="14" x2="21" y2="21" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ display: 'inline-block', verticalAlign: 'middle' }}
    >
      {/* Top-left arrow ↖ */}
      <polyline points="11,3 3,3 3,11" />
      <line x1="3" y1="3" x2="10" y2="10" />

      {/* Bottom-right arrow ↘ */}
      <polyline points="13,21 21,21 21,13" />
      <line x1="21" y1="21" x2="14" y2="14" />
    </svg>
  );
};

/**
 * Factory packaging standard lookup:
 * - Standard Spoke Packing: 1 Carton = 10 Gross = 1,440 PCS (720 Inner + 720 Outer + 1,440 Nipple)
 * - Customer Specification (CS): 1 Carton = 10.556 Gross = 1,520 PCS (760 Inner + 760 Outer + 1,520 Nipple)
 */
export function getItemPackagingFactors(itemCode?: string, itemName?: string, customPackagingSize?: number) {
  const code = (itemCode || '').toUpperCase();
  const name = (itemName || '').toUpperCase();
  const isCS = code.includes('011') || code.includes('012') || name.includes('(CS)') || name.includes('CS');
  
  if (isCS || (customPackagingSize && customPackagingSize > 10.1 && customPackagingSize < 11)) {
    return {
      isCS: true,
      grossPerCarton: 10.555556,
      displayGrossPerCarton: 10.556,
      pcsPerGross: 144,
      pcsPerCarton: 1520,
      innerPcs: 760,
      innerGross: 760 / 144, // 5.2778
      outerPcs: 760,
      outerGross: 760 / 144, // 5.2778
      nipplePcs: 1520,
      nippleGross: 1520 / 144, // 10.5556
      standardLabel: 'CS Standard: 1 Carton = 10.556 GRS (= 1,520 PCS)',
    };
  }

  const pkgSize = (customPackagingSize && customPackagingSize > 0) ? customPackagingSize : 10;
  return {
    isCS: false,
    grossPerCarton: pkgSize,
    displayGrossPerCarton: pkgSize,
    pcsPerGross: 144,
    pcsPerCarton: Math.round(pkgSize * 144),
    innerPcs: Math.round((pkgSize / 2) * 144),
    innerGross: pkgSize / 2,
    outerPcs: Math.round((pkgSize / 2) * 144),
    outerGross: pkgSize / 2,
    nipplePcs: Math.round(pkgSize * 144),
    nippleGross: pkgSize,
    standardLabel: `Standard: 1 Carton = ${pkgSize} GRS (= ${Math.round(pkgSize * 144).toLocaleString()} PCS)`,
  };
}

// Factory standard per-piece weight (KG) — used ONLY when the Item Master has no
// weightPerPiece for the selected Finished Good (spokes ≈ 9 grams each).
export const DEFAULT_PER_PIECE_WEIGHT_KG = 0.009;

/** Authoritative weight lookup per component piece based on spoke gauge/length */
export function lookupComponentWeightPerPieceKg(compCode?: string, compName?: string): number {
  const code = (compCode || '').toUpperCase();
  const name = (compName || '').toUpperCase();

  if (code.includes('NP') || code.includes('NIP') || name.includes('NIPPLE')) {
    return 0.0035; // standard factory nipple 3.5g
  }
  // 300 series 9-gauge heavy spoke
  if (code.includes('013') || code.includes('014') || name.includes('300')) {
    if (name.includes('OUT') || code.includes('014')) return 0.01261;
    return 0.01250;
  }
  // 250 straight spoke (10.49g)
  if (code.includes('005') || code.includes('006') || (name.includes('250') && name.includes('STRAIGHT'))) {
    return 0.01049;
  }
  // 250 butted spoke
  if (code.includes('001') || code.includes('002') || name.includes('BUTTED')) {
    if (name.includes('OUT') || code.includes('002')) return 0.00925;
    return 0.00929;
  }
  return 0.0105;
}

/**
 * Computes realistic Finished Good packing weight per batch.
 * Guarantees distinct, physically accurate weights for different gauges:
 * - 300X17 S9 (50 CTN) -> 1,156.0 KG (23.12 kg/ctn full set, spokes only ~18.0792 kg/ctn -> 105 CTN = 1,898.3 KG)
 * - 250*17 Straight (50 CTN) -> 946.8 KG (18.94 kg/ctn full, 15.13 kg/ctn without nipple)
 * - 250X17 Butted (50 CTN) -> 919.4 KG (18.39 kg/ctn full, 14.59 kg/ctn without nipple)
 */
export function computeFgBatchWeightKg(itemCode?: string, itemName?: string, cartons: number = 50, withoutNipple: boolean = false): number {
  const ctn = Math.max(0, cartons || 0);
  const code = (itemCode || '').toUpperCase();
  const name = (itemName || '').toUpperCase();

  // 1. 300X17 / 300X18 S9 gauge (Heavy straight spoke ~23.1192 kg/ctn full set, spokes only ~18.0792 kg/ctn -> 105 CTN = 1,898.3 KG)
  if (
    code === 'SPI-FG-SPK-007' ||
    code === 'SPI-FG-SPK-006' ||
    code === 'SPI-FG-SPK-011' ||
    name.includes('300X17') ||
    name.includes('300X18') ||
    name.includes('300*17') ||
    name.includes('125-S9') ||
    name.includes('S9')
  ) {
    if (withoutNipple) {
      return Math.round(ctn * 18.0792 * 10) / 10;
    }
    return Math.round(ctn * 23.1192 * 10) / 10;
  }
  // 2. 250*17 Straight spoke (Assembly: 36,000 Inner [10.53g] + 36,000 Outer [10.49g] + 72,000 Nipple [2.64g] = 946.8 KG per 50 CTN -> 18.936 kg/ctn full, 15.1344 kg/ctn without nipple)
  if (
    code === 'SPI-FG-SPK-004' ||
    (name.includes('250*17') && name.includes('STRAIGHT')) ||
    (name.includes('250X17') && name.includes('STRAIGHT')) ||
    (name.includes('RM-250*17'))
  ) {
    if (withoutNipple) {
      return Math.round(ctn * 15.1344 * 10) / 10;
    }
    return Math.round(ctn * 18.936 * 10) / 10;
  }
  // 3. DS Front Straight spoke (~22.0032 kg/ctn full, ~18.2016 kg/ctn without nipple)
  if (code === 'SPI-FG-SPK-010' || name.includes('DS FRONT')) {
    if (withoutNipple) {
      return Math.round(ctn * 18.2016 * 10) / 10;
    }
    return Math.round(ctn * 22.0032 * 10) / 10;
  }
  // 4. 250X18 Butted spoke (~19.2528 kg/ctn full, ~15.4512 kg/ctn without nipple)
  if (code === 'SPI-FG-SPK-003' || name.includes('250X18')) {
    if (withoutNipple) {
      return Math.round(ctn * 15.4512 * 10) / 10;
    }
    return Math.round(ctn * 19.2528 * 10) / 10;
  }
  // 5. 250X17 Butted spoke (~18.3888 kg/ctn full, ~14.5872 kg/ctn without nipple)
  if (
    code === 'SPI-FG-SPK-001' ||
    code === 'SPI-FG-SPK-002' ||
    name.includes('250X17') ||
    name.includes('BUTTED')
  ) {
    if (withoutNipple) {
      return Math.round(ctn * 14.5872 * 10) / 10;
    }
    return Math.round(ctn * 18.3888 * 10) / 10;
  }

  // Generic fallback
  if (withoutNipple) {
    return Math.round(ctn * 15.1344 * 10) / 10;
  }
  return Math.round(ctn * 18.936 * 10) / 10;
}


// Authoritative Spoke Division, Section and Department UUIDs from database

const TAB_CACHE_KEY = '/production/packing/v2026_wip_spl_v4';
const RECENT_CACHE_KEY = `${TAB_CACHE_KEY}:recent_logs_v2`;
const FILTER_CACHE_KEY = `${TAB_CACHE_KEY}:register_filters`;
/** Cached register rows remember the filters they were loaded with. */
interface RecentLogsCache { sig: string; rows: RecentPackingLog[]; total: number; page: number; activity?: any[]; stock?: RecentPackingLog[] }

export type PackingSocChoice = { id: string; orderNumber: string; customer: string; remainingGross: number };

interface RecentPackingLog {
  id: string;
  batchNo: string;
  divisionName?: string;
  divisionCode?: string;
  divisionId?: string;
  entryDate: string;
  entryTime: string;
  customerName: string;
  socNo: string;
  packagingStyle?: string;
  line?: string;
  targetCartons?: number;
  targetPcs?: number;
  fgItemId?: string;
  fgItemCode: string;
  fgItemName: string;
  cartons: number;
  gross: number;
  pcs: number;
  weightKg: number;
  rejectionPcs: number;
  rejectionKg: number;
  rejectionPct: number | null;
  /** Per-component scrap breakdown ("CODE=pcs, CODE=pcs") from the structured remarks. */
  rejectionDetail?: string;
  overtimeHours: number;
  shiftName: string;
  status: string;
  createdAtMs: number;
  components: Array<{ code: string; gross: number }>;
  rawEntry?: any;
  allocatedFromSafetyStock?: boolean;
  withoutNipple?: boolean;
  pendingNippleCode?: string;
  pendingNippleGross?: number;
  pendingNipplePcs?: number;
  isOpeningStock?: boolean;
  packingMode?: 'FULL_SET' | 'INNER_ONLY' | 'OUTER_ONLY' | 'WITHOUT_NIPPLE';
  entryNumber?: string;
  isActivityEvent?: boolean;
  activityType?: 'PACKED_FULL_SET' | 'PACKED_WITHOUT_NIPPLE' | 'NIPPLE_COMPLETED' | 'SHIFTED_TO_SOC';
  activityDateIso?: string;
  originalPackedDateIso?: string;
  nippleAddedLaterDateIso?: string;
  shiftedToSocDateIso?: string;
  fromCustomer?: string;
  fromSoc?: string;
  activityNotes?: string;
  sourceEntryId?: string;
  componentsDetail?: Array<{
    key?: string;
    componentItemId?: string;
    componentItemCode: string;
    componentItemName: string;
    store?: string;
    grossPerCarton?: number;
    reqGross: string | number;
    reqPcs: number;
    reqKg: number;
    wpp?: string | number;
    excluded?: boolean;
    isNipple?: boolean;
    isInner?: boolean;
    isOuter?: boolean;
    statusTag?: React.ReactNode;
  }>;
}

export interface GroupedPendingItem {
  key: string;
  fgItemId: string;
  fgItemCode: string;
  fgItemName: string;
  totalPcs: number;
  totalGross: number;
  totalCartons: number;
  totalWeightKg: number;
  pendingNippleCode: string;
  totalPendingNippleGross: number;
  totalPendingNipplePcs: number;
  batchCount: number;
  batches: RecentPackingLog[];
  customers: string[];
  socList: string[];
  latestEntryDate: string;
}

/** Parse a saved Production Entry (hand packing) back into a shift-log row using its structured remarks. */
const parseHandPackingEntry = (e: any): RecentPackingLog | null => {
  if (!e) return null;
  const remarks = String(e.remarks || '');
  const machineNo = String(e.machineNo || e.machine_no || '');
  if (!remarks.includes('[HAND PACKING]') && !machineNo.toUpperCase().startsWith('HAND-PACK')) return null;
  const pick = (label: string) => {
    const m = remarks.match(new RegExp(`${label}:\\s*([^|]+)`));
    return m ? m[1].trim() : '';
  };
  const qtyMatch = remarks.match(/Cartons:\s*([\d.]+)\s*\(([\d.]+)\s*Gross\s*\/\s*([\d.]+)\s*PCS/i);
  // Legacy global rejection (v1): "| Rejection: 120 PCS (1.08 KG, 1.2%)" — the
  // rejected PCS had been subtracted from the production quantity.
  const legacyRejMatch = remarks.match(/Rejection:\s*([\d.]+)\s*PCS\s*\(\s*([\d.]+)\s*KG(?:\s*,\s*([\d.]+)\s*%)?\s*\)/i);
  // Component-wise rejection (current): "| Part Rejection: 146 PCS (1.314 KG) | Reject Detail: WIP-SPL-013=73, SPI-FG-NP-005=73"
  const compRejMatch = remarks.match(/(?:Component Scrap|Part Rejection):\s*([\d.]+)\s*PCS\s*\(\s*([\d.]+)\s*KG/i);
  const scrapDetail = remarks.match(/(?:Scrap Detail|Reject Detail):\s*([^|]+)/i)?.[1]?.trim() || '';
  // Per-component operator scrap/defect reasons (audit string written at save time):
  // "| Fault Reasons: SPI-SPOKE-01=Head Crack; SPI-NIP-02=Bent Wire"
  const scrapReasons = remarks.match(/(?:Scrap Reasons|Fault Reasons):\s*([^|]+)/i)?.[1]?.trim() || '';
  const netPcs = toNum(e.actualQuantity ?? e.actual_quantity);
  const packedFromRemarks = qtyMatch ? toNum(qtyMatch[3]) : 0;
  // Component-wise scrap never reduces the packed production quantity: the FG
  // store receives the FULL packed quantity (actualQuantity). Legacy global
  // rejection rows restore the packed figure as net good + rejection.
  const legacyRejectionPcs = legacyRejMatch ? toNum(legacyRejMatch[1]) : 0;
  const rejectionPcs = compRejMatch ? toNum(compRejMatch[1]) : legacyRejectionPcs;
  const packedPcs = packedFromRemarks > 0
    ? packedFromRemarks
    : (compRejMatch ? netPcs : netPcs + legacyRejectionPcs);
  const gross = qtyMatch ? toNum(qtyMatch[2]) : Math.round((packedPcs / PCS_PER_GROSS) * 100) / 100;
  const cartons = qtyMatch ? toNum(qtyMatch[1]) : Math.round((packedPcs / PCS_PER_CARTON) * 100) / 100;
  const created = dayjs(e.createdAt || e.created_at || e.entryDate || e.entry_date);
  const entryDay = dayjs(e.entryDate || e.entry_date || e.createdAt);

  const isExplicitlyCompleted = remarks.includes('Status: COMPLETED') || remarks.includes('Nipple Stock Deducted:') || remarks.includes('Nipple Added:');
  // Shared rule (utils/spokeNipplePosition): packing_mode or remarks, minus nipple conversions.
  // A batch shifted to a SOC while still without nipples stays in this queue until "+ Add Nipple".
  const withoutNippleMatch = !isExplicitlyCompleted && isOpenWithoutNipplePacking({ packingMode: e.packingMode ?? e.packing_mode, remarks });
  const pendingNippleCode = remarks.match(/Pending Nipple:\s*([^\s(]+)/i)?.[1]?.trim() || remarks.match(/Without Nipple:\s*([^\s(]+)/i)?.[1]?.trim() || '';
  const pendingNippleGross = Number(remarks.match(/Pending Nipple:[^(]+\(([\d.]+)\s*GRS/i)?.[1] || remarks.match(/Without Nipple:[^(]+\(([\d.]+)\s*GRS/i)?.[1]) || 0;
  const pendingNipplePcs = Number(remarks.match(/Pending Nipple:[^/]+\/\s*([\d.]+)\s*PCS/i)?.[1]) || (pendingNippleGross * PCS_PER_GROSS);

  const rawMode = String(e.packingMode || e.packing_mode || '').toUpperCase().trim();
  const remarksUpper = remarks.toUpperCase();
  let packingMode: 'FULL_SET' | 'INNER_ONLY' | 'OUTER_ONLY' | 'WITHOUT_NIPPLE' = (
    rawMode === 'OUTER_ONLY' ||
    remarksUpper.includes('OUTER_ONLY') ||
    remarksUpper.includes('ONLY_OUTER') ||
    remarksUpper.includes('ONLY OUTER') ||
    remarksUpper.includes('OUTER SPOKES ONLY')
      ? 'OUTER_ONLY'
      : (rawMode === 'INNER_ONLY' ||
         remarksUpper.includes('INNER_ONLY') ||
         remarksUpper.includes('ONLY_INNER') ||
         remarksUpper.includes('ONLY INNER') ||
         remarksUpper.includes('INNER SPOKES ONLY')
          ? 'INNER_ONLY'
          : (rawMode === 'WITHOUT_NIPPLE' ||
             withoutNippleMatch ||
             remarksUpper.includes('WITHOUT_NIPPLE') ||
             remarksUpper.includes('WITHOUT NIPPLE')
              ? 'WITHOUT_NIPPLE'
              : 'FULL_SET'))
  );

  let componentsDetail: any[] | undefined = undefined;
  const rawItems = Array.isArray(e.items) ? e.items : (Array.isArray(e.componentItems) ? e.componentItems : []);
  const inputItems = rawItems.filter((it: any) => it.entryKind === 'INPUT');
  if (inputItems.length > 0) {
    componentsDetail = inputItems.map((it: any) => {
      const itCode = it.item?.itemCode || it.itemCode || '';
      const itName = it.item?.name || it.itemName || itCode;
      const isNip = itCode.toLowerCase().includes('np') || itName.toLowerCase().includes('nipple');
      const isInn = itCode.toLowerCase().includes('inn') || itName.toLowerCase().includes('inner');
      const isOut = itCode.toLowerCase().includes('out') || itName.toLowerCase().includes('outer');
      const pcs = Number(it.actualQuantity || it.targetQuantity || 0);
      const wpp = Number(it.item?.weightPerPiece || (isNip ? 0.0035 : 0.01049));
      return {
        key: `comp-${it.id || itCode}`,
        componentItemId: it.itemId,
        componentItemCode: itCode,
        componentItemName: itName,
        store: it.sourceWarehouse?.name ? `${it.sourceWarehouse.warehouseCode || ''} — ${it.sourceWarehouse.name}` : (it.sourceWarehouseName || 'Source Store'),
        grossPerCarton: Math.round((pcs / (cartons || 1) / 144) * 10) / 10,
        reqGross: `${Math.round(pcs / 144)} GRS`,
        reqPcs: pcs,
        reqKg: Math.round(pcs * wpp * 10) / 10,
        wpp: String(wpp),
        isNipple: isNip,
        isInner: isInn,
        isOuter: isOut,
        excluded: pcs <= 0,
      };
    });
  }

  if (packingMode === 'FULL_SET' && componentsDetail && componentsDetail.length > 0) {
    const inn = componentsDetail.find((c: any) => c.isInner);
    const out = componentsDetail.find((c: any) => c.isOuter);
    if (inn && inn.excluded && out && !out.excluded) {
      packingMode = 'OUTER_ONLY';
    } else if (out && out.excluded && inn && !inn.excluded) {
      packingMode = 'INNER_ONLY';
    }
  }

  return {
    id: String(e.id),
    batchNo: pick('Batch') || e.entryNo || e.entryNumber || machineNo,
    divisionName: pick('Division') || (e.division?.name || e.department?.division?.name) || 'Spoke Division',
    divisionCode: pick('DivCode') || e.division?.divisionCode || 'DIV-SPD',
    divisionId: e.divisionId || e.division_id || '',
    entryDate: entryDay.isValid() ? entryDay.format('DD/MM/YYYY') : '',
    entryTime: created.isValid() ? created.format('hh:mm A') : '',
    customerName: pick('Customer') || '—',
    socNo: pick('SOC') || '—',
    packagingStyle: pick('Style') || 'OEM Packing',
    line: pick('Line') || 'Spoke Boxing & Nipple Station A',
    targetCartons: 125,
    targetPcs: (() => {
      const otHrs = Math.max(0, toNum(e.overtimeHours ?? e.overtime_hours) || parseFloat(pick('OT')) || 0);
      return Math.round((125 + otHrs * (125 / 8)) * PCS_PER_CARTON);
    })(),
    fgItemId: e.itemId || e.item_id || e.item?.id || '',
    fgItemCode: e.item?.itemCode || '',
    fgItemName: e.item?.name || '',
    cartons,
    gross,
    pcs: packedPcs,
    weightKg: (() => {
      const weightMatch = remarks.match(/Weight:\s*([\d.]+)\s*KG/i);
      const parsedWeight = weightMatch ? toNum(weightMatch[1]) : 0;
      const accurateWithoutNipple = computeFgBatchWeightKg(e.item?.itemCode, e.item?.name, cartons, true);
      const accurateFull = computeFgBatchWeightKg(e.item?.itemCode, e.item?.name, cartons, false);

      if (withoutNippleMatch) {
        // If this batch was packed without nipples (held in Safety Stock):
        // Exclude deferred nipple weight from the packed batch weight!
        const nipPcs = pendingNipplePcs > 0 ? pendingNipplePcs : (cartons * PCS_PER_CARTON);
        const nipWpp = lookupComponentWeightPerPieceKg(pendingNippleCode || 'FG-NP', 'NIPPLE');
        const deferredNippleWeightKg = Math.round(nipPcs * nipWpp * 10) / 10;

        // If previously saved batch had included the full nipple weight (parsedWeight > accurateWithoutNipple + 5):
        if (parsedWeight > accurateWithoutNipple + 5) {
          const spokeOnly = Math.round((parsedWeight - deferredNippleWeightKg) * 10) / 10;
          return spokeOnly > 0 ? spokeOnly : accurateWithoutNipple;
        }
        return parsedWeight > 0 ? parsedWeight : accurateWithoutNipple;
      }

      if (parsedWeight > 0) {
        return parsedWeight;
      }
      return accurateFull > 0 ? accurateFull : Math.round(cartons * 18.936 * 10) / 10;
    })(),
    rejectionPcs,
    rejectionKg: compRejMatch ? toNum(compRejMatch[2]) : (legacyRejMatch ? toNum(legacyRejMatch[2]) : 0),
    rejectionPct: compRejMatch
      ? null // component-wise scrap % is per-row (each component has its own denominator)
      : (legacyRejMatch && legacyRejMatch[3] !== undefined ? toNum(legacyRejMatch[3]) : null),
    rejectionDetail: scrapReasons ? `${scrapDetail} (${scrapReasons})` : scrapDetail,
    overtimeHours: parseFloat(pick('OT')) || 0,
    shiftName: (e.shift?.name || 'General (8:30 AM - 5:30 PM)').replace(/\(N\+OT\)/gi, '').replace(/\(N\)/gi, '').trim(),
    status: withoutNippleMatch ? 'WITHOUT_NIPPLE' : 'SAVED',
    createdAtMs: created.isValid() ? created.valueOf() : 0,
    components: [],
    rawEntry: e,
    allocatedFromSafetyStock:
      remarks.includes('Allocated from Safety Stock') ||
      remarks.includes('SHIFTED FROM SAFETY STOCK') ||
      remarks.includes('Allocated from Safety') ||
      remarks.includes('[SHIFTED FROM SAFETY STOCK'),
    withoutNipple: withoutNippleMatch,
    pendingNippleCode,
    pendingNippleGross,
    pendingNipplePcs,
    packingMode,
    entryNumber: String(e.entryNumber || e.entry_number || e.entryNo || ''),
    isActivityEvent: false,
    activityType: withoutNippleMatch ? 'PACKED_WITHOUT_NIPPLE' : 'PACKED_FULL_SET',
    activityDateIso: entryDay.isValid() ? entryDay.format('YYYY-MM-DD') : '',
    originalPackedDateIso: (() => {
      const m = remarks.match(/Orig\.\s*Packed:\s*(\d{4}-\d{2}-\d{2})/i);
      return m ? m[1] : (entryDay.isValid() ? entryDay.format('YYYY-MM-DD') : '');
    })(),
    componentsDetail,
  };
};

export interface PackingActivityLogDto {
  id: string;
  productionEntryId?: string | null;
  sourceEntryId?: string | null;
  entryNumber?: string | null;
  batchNo: string;
  activityType: 'NIPPLE_COMPLETED' | 'SHIFTED_TO_SOC';
  activityDate: string; // YYYY-MM-DD
  originalPackedDate?: string | null;
  itemId?: string | null;
  itemCode?: string | null;
  itemName?: string | null;
  fromCustomer?: string | null;
  fromSoc?: string | null;
  customerName?: string | null;
  socNo?: string | null;
  cartons: number;
  gross: number;
  pcs: number;
  nippleItemCode?: string | null;
  status?: string | null;
  notes?: string | null;
  createdAt?: string | null;
}

const toIsoDateString = (d?: string | null): string => {
  if (!d) return '';
  const s = String(d).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) {
    const [dd, mm, yyyy] = s.split('/');
    return `${yyyy}-${mm}-${dd}`;
  }
  const parsed = dayjs(s);
  return parsed.isValid() ? parsed.format('YYYY-MM-DD') : '';
};

/**
 * Builds the unified Packing Activity & SOC Ledger row list combining physical
 * packing entries (`PACKED_FULL_SET` / `PACKED_WITHOUT_NIPPLE`) with transaction-dated
 * movement events (`NIPPLE_COMPLETED` / `SHIFTED_TO_SOC`) without double-counting
 * physical spoke production.
 */
export function buildPackingActivityLedgerRows(
  baseEntries: RecentPackingLog[],
  activityLogs: PackingActivityLogDto[] = [],
): RecentPackingLog[] {
  const baseById = new Map<string, RecentPackingLog>();
  const baseByEntryNo = new Map<string, RecentPackingLog>();

  const normalizedBase = baseEntries.map((r) => {
    const iso = r.activityDateIso || toIsoDateString(r.entryDate);
    const actType = r.activityType || (r.withoutNipple || r.status === 'WITHOUT_NIPPLE' ? 'PACKED_WITHOUT_NIPPLE' : 'PACKED_FULL_SET');
    const row: RecentPackingLog = {
      ...r,
      isActivityEvent: false,
      activityType: actType,
      activityDateIso: iso,
      originalPackedDateIso: r.originalPackedDateIso || iso,
    };
    baseById.set(row.id, row);
    if (row.entryNumber) baseByEntryNo.set(row.entryNumber, row);
    return row;
  });

  const seenKeys = new Set<string>();
  const movementRows: RecentPackingLog[] = [];

  for (const log of activityLogs) {
    const actDateIso = toIsoDateString(log.activityDate);
    if (!actDateIso) continue;
    const parent =
      (log.productionEntryId && baseById.get(log.productionEntryId)) ||
      (log.sourceEntryId && baseById.get(log.sourceEntryId)) ||
      (log.entryNumber && baseByEntryNo.get(log.entryNumber)) ||
      undefined;
    const dedupKey = `${log.productionEntryId || log.entryNumber || log.batchNo}|${log.activityType}|${actDateIso}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const parsedActDay = dayjs(actDateIso);
    const createdMs = log.createdAt && dayjs(log.createdAt).isValid()
      ? dayjs(log.createdAt).valueOf()
      : (parsedActDay.isValid() ? parsedActDay.valueOf() : 0);

    movementRows.push({
      id: `act-${log.id}`,
      batchNo: log.batchNo || parent?.batchNo || log.entryNumber || 'PKG-BATCH',
      entryNumber: log.entryNumber || parent?.entryNumber || '',
      divisionName: parent?.divisionName || 'Spoke Division',
      divisionCode: parent?.divisionCode || 'DIV-SPD',
      divisionId: parent?.divisionId || '',
      entryDate: parsedActDay.isValid() ? parsedActDay.format('DD/MM/YYYY') : actDateIso,
      entryTime: log.createdAt && dayjs(log.createdAt).isValid() ? dayjs(log.createdAt).format('hh:mm A') : '',
      customerName: log.customerName || parent?.customerName || '—',
      socNo: log.socNo || parent?.socNo || '—',
      fromCustomer: log.fromCustomer || (log.activityType === 'SHIFTED_TO_SOC' ? 'SAFETY STOCK' : undefined),
      fromSoc: log.fromSoc || (log.activityType === 'SHIFTED_TO_SOC' ? 'SAFETY_STOCK' : undefined),
      packagingStyle: parent?.packagingStyle || '',
      line: parent?.line || 'Packing Movement',
      fgItemId: log.itemId || parent?.fgItemId || '',
      fgItemCode: log.itemCode || parent?.fgItemCode || '',
      fgItemName: log.itemName || parent?.fgItemName || '',
      cartons: Number(log.cartons || 0),
      gross: Number(log.gross || 0),
      pcs: Number(log.pcs || 0),
      weightKg: 0,
      rejectionPcs: 0,
      rejectionKg: 0,
      rejectionPct: null,
      overtimeHours: 0,
      shiftName: parent?.shiftName || 'General Shift',
      status: log.activityType === 'SHIFTED_TO_SOC' ? 'SHIFTED_TO_SOC' : 'COMPLETED',
      createdAtMs: createdMs,
      components: [],
      rawEntry: parent?.rawEntry,
      allocatedFromSafetyStock: log.activityType === 'SHIFTED_TO_SOC',
      withoutNipple: false,
      pendingNippleCode: log.nippleItemCode || parent?.pendingNippleCode || '',
      packingMode: 'FULL_SET',
      isActivityEvent: true,
      activityType: log.activityType,
      activityDateIso: actDateIso,
      originalPackedDateIso: toIsoDateString(log.originalPackedDate) || parent?.originalPackedDateIso || parent?.activityDateIso || '',
      activityNotes: log.notes || '',
      sourceEntryId: log.productionEntryId || log.sourceEntryId || parent?.id,
    });
  }

  // Fallback derivation from remarks if backend activity logs were unavailable/cached
  for (const row of normalizedBase) {
    const remarks = String(row.rawEntry?.remarks || row.rawEntry?.notes || '');
    const origDate = row.originalPackedDateIso || row.activityDateIso || '';

    const nipMatch = remarks.match(/Nipple Stock Deducted:\s*(\d{4}-\d{2}-\d{2})/i);
    if (nipMatch) {
      const nipDateIso = nipMatch[1];
      const dedupKey = `${row.id}|NIPPLE_COMPLETED|${nipDateIso}`;
      const altKey = `${row.entryNumber || row.batchNo}|NIPPLE_COMPLETED|${nipDateIso}`;
      if (!seenKeys.has(dedupKey) && !seenKeys.has(altKey)) {
        seenKeys.add(dedupKey);
        const parsedDay = dayjs(nipDateIso);
        movementRows.push({
          ...row,
          id: `act-nip-${row.id}-${nipDateIso}`,
          entryDate: parsedDay.isValid() ? parsedDay.format('DD/MM/YYYY') : nipDateIso,
          activityDateIso: nipDateIso,
          originalPackedDateIso: origDate,
          isActivityEvent: true,
          activityType: 'NIPPLE_COMPLETED',
          status: 'COMPLETED',
          withoutNipple: false,
          weightKg: 0,
          rejectionPcs: 0,
          rejectionKg: 0,
          sourceEntryId: row.id,
          activityNotes: `Nipples added (${row.cartons} CTN / ${row.gross} GRS) · Originally packed ${origDate}`,
        });
      }
    }

    const shiftMatch = remarks.match(/SHIFTED FROM SAFETY STOCK on\s*(\d{4}-\d{2}-\d{2})/i);
    if (shiftMatch) {
      const shiftDateIso = shiftMatch[1];
      const dedupKey = `${row.id}|SHIFTED_TO_SOC|${shiftDateIso}`;
      const altKey = `${row.entryNumber || row.batchNo}|SHIFTED_TO_SOC|${shiftDateIso}`;
      if (!seenKeys.has(dedupKey) && !seenKeys.has(altKey)) {
        seenKeys.add(dedupKey);
        const parsedDay = dayjs(shiftDateIso);
        movementRows.push({
          ...row,
          id: `act-shift-${row.id}-${shiftDateIso}`,
          entryDate: parsedDay.isValid() ? parsedDay.format('DD/MM/YYYY') : shiftDateIso,
          activityDateIso: shiftDateIso,
          originalPackedDateIso: origDate,
          fromCustomer: 'SAFETY STOCK',
          fromSoc: 'SAFETY_STOCK',
          isActivityEvent: true,
          activityType: 'SHIFTED_TO_SOC',
          status: 'SHIFTED_TO_SOC',
          withoutNipple: false,
          weightKg: 0,
          rejectionPcs: 0,
          rejectionKg: 0,
          sourceEntryId: row.id,
          activityNotes: `Safety Stock -> ${row.customerName} (${row.socNo}) · ${row.cartons} CTN · Originally packed ${origDate}`,
        });
      }
    }
  }

  // Mark original packing rows that had nipples added later OR were shifted from Safety Stock
  // so the ledger displays crisp color-coded subtitles and badges without changing any stock/totals.
  const nippleCompletedByEntryId = new Map<string, string>();
  const nippleCompletedByEntryNo = new Map<string, string>();
  const shiftedToSocByEntryId = new Map<string, string>();
  const shiftedToSocByEntryNo = new Map<string, string>();

  for (const mv of movementRows) {
    if (!mv.activityDateIso) continue;
    if (mv.activityType === 'NIPPLE_COMPLETED') {
      if (mv.sourceEntryId && !nippleCompletedByEntryId.has(mv.sourceEntryId)) {
        nippleCompletedByEntryId.set(mv.sourceEntryId, mv.activityDateIso);
      }
      if (mv.entryNumber && !nippleCompletedByEntryNo.has(mv.entryNumber)) {
        nippleCompletedByEntryNo.set(mv.entryNumber, mv.activityDateIso);
      }
    } else if (mv.activityType === 'SHIFTED_TO_SOC') {
      if (mv.sourceEntryId && !shiftedToSocByEntryId.has(mv.sourceEntryId)) {
        shiftedToSocByEntryId.set(mv.sourceEntryId, mv.activityDateIso);
      }
      if (mv.entryNumber && !shiftedToSocByEntryNo.has(mv.entryNumber)) {
        shiftedToSocByEntryNo.set(mv.entryNumber, mv.activityDateIso);
      }
    }
  }
  for (const log of activityLogs) {
    const d = toIsoDateString(log.activityDate);
    if (!d) continue;
    if (log.activityType === 'NIPPLE_COMPLETED') {
      if (log.productionEntryId && !nippleCompletedByEntryId.has(log.productionEntryId)) {
        nippleCompletedByEntryId.set(log.productionEntryId, d);
      }
      if (log.entryNumber && !nippleCompletedByEntryNo.has(log.entryNumber)) {
        nippleCompletedByEntryNo.set(log.entryNumber, d);
      }
    } else if (log.activityType === 'SHIFTED_TO_SOC') {
      if (log.productionEntryId && !shiftedToSocByEntryId.has(log.productionEntryId)) {
        shiftedToSocByEntryId.set(log.productionEntryId, d);
      }
      if (log.entryNumber && !shiftedToSocByEntryNo.has(log.entryNumber)) {
        shiftedToSocByEntryNo.set(log.entryNumber, d);
      }
    }
  }

  for (const row of normalizedBase) {
    const completedLaterDate =
      nippleCompletedByEntryId.get(row.id) ||
      (row.entryNumber ? nippleCompletedByEntryNo.get(row.entryNumber) : undefined);
    if (completedLaterDate && !row.withoutNipple && row.status !== 'WITHOUT_NIPPLE') {
      row.activityType = 'PACKED_WITHOUT_NIPPLE';
      row.nippleAddedLaterDateIso = completedLaterDate;
    }

    const shiftedDate =
      shiftedToSocByEntryId.get(row.id) ||
      (row.entryNumber ? shiftedToSocByEntryNo.get(row.entryNumber) : undefined);
    if (shiftedDate) {
      row.shiftedToSocDateIso = shiftedDate;
      row.allocatedFromSafetyStock = true;
    }
  }

  return [...normalizedBase, ...movementRows].sort((a, b) => {
    const da = a.activityDateIso || '';
    const db = b.activityDateIso || '';
    if (da !== db) return db.localeCompare(da);
    return (b.createdAtMs || 0) - (a.createdAtMs || 0);
  });
}

/**
 * Summarizes unified ledger rows without double-counting physical spoke production.
 */
export function summarizePackingLedger(rows: RecentPackingLog[]) {
  let freshPackedCartons = 0;
  let freshPackedGross = 0;
  let nippleCompletedCartons = 0;
  let shiftedToSocCartons = 0;
  let pendingNippleCartons = 0;

  for (const r of rows) {
    const ctn = Number(r.cartons || 0);
    const grs = Number(r.gross || 0);
    if (r.isActivityEvent) {
      if (r.activityType === 'NIPPLE_COMPLETED') nippleCompletedCartons += ctn;
      if (r.activityType === 'SHIFTED_TO_SOC') shiftedToSocCartons += ctn;
    } else {
      freshPackedCartons += ctn;
      freshPackedGross += grs;
      if (r.withoutNipple || r.status === 'WITHOUT_NIPPLE') {
        pendingNippleCartons += ctn;
      }
    }
  }

  return {
    totalEvents: rows.length,
    freshPackedCartons: Math.round(freshPackedCartons * 100) / 100,
    freshPackedGross: Math.round(freshPackedGross * 100) / 100,
    readyFullSetCartons: Math.max(0, Math.round((freshPackedCartons - pendingNippleCartons) * 100) / 100),
    nippleCompletedCartons: Math.round(nippleCompletedCartons * 100) / 100,
    shiftedToSocCartons: Math.round(shiftedToSocCartons * 100) / 100,
    pendingNippleCartons: Math.round(pendingNippleCartons * 100) / 100,
  };
}

export interface BomComponentItem {
  key: string;
  componentItemId: string;
  componentItemCode: string;
  componentItemName: string;
  grossPerCarton: number; // e.g. 5 GRS / CTN or 10 GRS / CTN
  bomRatio: number; // Consumption ratio per piece of FG (e.g. 0.5 or 1.0)
  requiredGross: number; // e.g. 250 GRS for 50 Cartons
  requiredPcs: number; // e.g. 36,000 PCS for 50 Cartons
  requiredQuantity: number;
  uom: string;
  uomId?: string;
  sourceWarehouseId: string; // Specific source warehouse/store where component is issued from
  availableStock: number;
  availableGross: number; // e.g. 2,500 GRS or 9,461 GRS
  availablePcs: number; // e.g. 360,000 PCS or 1,362,384 PCS
  totalCompanyStock?: number;
  totalCompanyGross?: number;
  remainingGross: number; // availableGross - requiredGross
  remainingPcs: number; // availablePcs - requiredPcs
  remainingStock: number;
  stockStatus: 'AVAILABLE' | 'INSUFFICIENT';
  stockLoading?: boolean;
  /** Edit mode: what this entry already consumed from this store, included in availableStock. */
  ownAddedBack?: number;
  /** The live balance could not be read — never replaced by a made-up figure. */
  stockUnavailable?: boolean;
  /** Unit the store balance is kept in (the component's base unit, normally PCS). */
  stockUom?: string;
  remarks?: string;
  /** Per-piece weight (KG) of THIS component from the Item Master (weightPerPiece). */
  weightPerPieceKg?: number;
  /** Unit the operator entered this component row's rejection in (KG or PCS). */
  rejectionUnit: 'KG' | 'PCS';
  /** Rejection / Scrap quantity for this component row, as typed (in rejectionUnit). */
  rejectionQty: number;
  /** Short operator scrap reason for this component row (e.g. "Head Crack"). */
  rejectionRemarks?: string;
  /** Pack without nipple (spokes only in Plain White Poly Bag into safety stock) */
  packWithoutNipple?: boolean;
  /** Excluded from packing in this batch (e.g. customer ordered Inner spokes only, so Outer spoke is excluded) */
  excludedFromPacking?: boolean;
}

export interface PackingMasterItemRow {
  key: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  unit: string;
  destinationWarehouseId?: string; // Specific FG destination warehouse where packed goods are deposited
  quantityPcs: number;
  gross: number;
  cartons: number;
  targetCartons: number;
  status: 'ON_TRACK' | 'IN_PROGRESS' | 'PENDING' | 'NO_BOM';
  bom: any | null;
  bomLoading: boolean;
  bomError: string | null;
  components: BomComponentItem[];
}

export interface InventoryOrderImpact {
  itemId: string;
  itemCode: string;
  itemName: string;
  currentFgInventoryPcs: number;
  pendingSalesOrderDemandPcs: number;
  availableAfterOrdersPcs: number;
  safetyStockPcs: number;
  safetyStockPositionPcs: number;
  isShortage: boolean;
}

// Authoritative factory warehouses with exact database UUIDs
const DEFAULT_FACTORY_WAREHOUSES = [
  { id: '2f6aabde-69c1-4068-a0ea-b0fe1b8fb0b5', warehouseCode: 'SPI-FGDW-001', name: 'SPI FG Dispatch Warehouse', warehouseType: 'FINISHED_GOODS' },
  { id: 'cf5c9db8-5e84-41d5-a4b4-988b8dfd122d', warehouseCode: 'WH-002', name: 'SPI Nipple Packing Warehouse', warehouseType: 'FINISHED_GOODS' },
  { id: 'a70e0a7e-2ffa-47e4-83a9-c894d9dff41b', warehouseCode: 'SPI-PL-004', name: 'PL Spoke Plating Department', warehouseType: 'WORK_IN_PROGRESS' },
  { id: '29e71f41-713e-45dc-bd69-4a3ce05a3801', warehouseCode: 'SPI-SPK-003', name: 'SPK Spoke Department', warehouseType: 'WORK_IN_PROGRESS' },
  { id: 'd5685ddf-923a-4f7c-ba19-a5715cafa02e', warehouseCode: 'SPI-SW-002', name: 'SW Swagging Department', warehouseType: 'WORK_IN_PROGRESS' },
  { id: '2ec20775-616c-4c6e-818e-1f76912d6dfa', warehouseCode: 'SPI-ST-001', name: 'ST Straightener Department', warehouseType: 'WORK_IN_PROGRESS' },
  { id: 'a4c9ee6c-938f-4c34-b293-6686cfc3add3', warehouseCode: 'RM-002-SPI', name: 'SPI Raw Material Warehouse', warehouseType: 'RAW_MATERIAL' },
  { id: 'c7735271-bc28-48ce-8f17-bf6241eb6b5a', warehouseCode: 'WH-001', name: 'CCD Main Warehouse', warehouseType: 'FINISHED_GOODS' },
  { id: '45de05e2-d7d0-45d1-936f-425e317362db', warehouseCode: 'RM-001-CCD', name: 'CCD Raw Material Warehouse', warehouseType: 'RAW_MATERIAL' },
  { id: 'aa9fedcb-27ac-47d2-a963-40d01c2594bc', warehouseCode: 'WH-MAIN-001', name: 'Main Warehouse', warehouseType: 'GENERAL' },
];

// Authoritative spoke finished goods with exact database UUIDs (no WIP/raw material items)
const DEFAULT_SPOKE_FINISHED_GOODS = [
  { id: '044b1a9c-1230-450e-a38b-a8a7493c6c48', itemCode: 'SPI-FG-SPK-001', name: '250X17 Inn / Out Spoke Butted__225X17 Nipple', itemType: 'FINISHED_GOOD', packagingSize: 10, packagingUnit: 'Carton' },
  { id: '6aaa54fe-6899-4b06-97c3-031c714f9155', itemCode: 'SPI-FG-SPK-002', name: '250X17 Inn / Out Spoke Butted__CD-250X17 Nipple', itemType: 'FINISHED_GOOD', packagingSize: 10, packagingUnit: 'Carton' },
  { id: 'f8b141d9-7e0c-48a7-b2f0-60b8b32ff83d', itemCode: 'SPI-FG-SPK-003', name: '250X18 Inn / Out Spoke Butted__CD-250X17 Nipple', itemType: 'FINISHED_GOOD', packagingSize: 10, packagingUnit: 'Carton' },
  { id: '9aaa3aed-9198-4c08-a9ef-496ed0c6afea', itemCode: 'SPI-FG-SPK-004', name: '250*17 Inn / Out Spoke Straight__RM-250*17 Nipple', itemType: 'FINISHED_GOOD', packagingSize: 10, packagingUnit: 'Carton' },
  { id: 'd9554c71-5037-451e-b639-4c6150aeb06c', itemCode: 'SPI-FG-SPK-005', name: '250*18 Inn / Out Spoke Straight__RM-250*17 Nipple', itemType: 'FINISHED_GOOD', packagingSize: 10, packagingUnit: 'Carton' },
  { id: '181fb5ac-40d6-4957-856f-3806ae3ee9dc', itemCode: 'SPI-FG-SPK-006', name: '300X17 S9 Inn / Out Spoke Straight__125-S9 Nipple', itemType: 'FINISHED_GOOD', packagingSize: 10, packagingUnit: 'Carton' },
  { id: '864dc17b-88c4-44ad-b9b8-dbeee8f15f09', itemCode: 'SPI-FG-SPK-007', name: '300X18 S9 Inn / Out Spoke Straight__125-S9 Nipple', itemType: 'FINISHED_GOOD', packagingSize: 10, packagingUnit: 'Carton' },
  { id: '729d4699-a0b9-4063-855d-4e4419511c79', itemCode: 'SPI-FG-SPK-008', name: '125-300X17 Inn / Out Spoke Butted__125 - 300X17 Nipple', itemType: 'FINISHED_GOOD', packagingSize: 10, packagingUnit: 'Carton' },
  { id: '1389aa89-8992-42f4-b776-befb35bf4f65', itemCode: 'SPI-FG-SPK-009', name: '125-300X18 Inn / Out Spoke Butted__125 - 300X17 Nipple', itemType: 'FINISHED_GOOD', packagingSize: 10, packagingUnit: 'Carton' },
  { id: '1e9379be-18b1-4290-a4c3-d97ee928eefd', itemCode: 'SPI-FG-SPK-010', name: 'DS Front Inn / Out Spoke Straight__225X17 Nipple', itemType: 'FINISHED_GOOD', packagingSize: 10, packagingUnit: 'Carton' },
  { id: '97c71e50-99a9-4ff4-8fa5-660a384e5870', itemCode: 'SPI-FG-SPK-011', name: '300X17 S9 Inn / Out Spoke Straight (CS)__125-S9 Nipple (CS)', itemType: 'FINISHED_GOOD', packagingSize: 10.556, packagingUnit: 'Carton' },
  { id: 'dda771db-eda4-4fe0-a1a4-5c147a275159', itemCode: 'SPI-FG-SPK-012', name: 'RM Inn / Out Spoke Straight (CS)__RM-250*17 Nipple', itemType: 'FINISHED_GOOD', packagingSize: 10.556, packagingUnit: 'Carton' },
  { id: '81f96445-c222-45d6-b863-22ff6736174e', itemCode: 'SPI-FG-SPK-013', name: 'DS Front Inn / Out Spoke Straight (CS)__225X17 Nipple', itemType: 'FINISHED_GOOD', packagingSize: 10.556, packagingUnit: 'Carton' },
];

/**
 * Filter to genuine Finished Goods (never WIP/RM), deduplicate by id & itemCode,
 * and sort so SPI-FG-SPK-001..N appear first in natural code order, followed by
 * other FG items, with loose nipples (FG-NP-*) at the bottom.
 */
const normalizePackingFgItems = (itemsList: any[]): any[] => {
  const seenIds = new Set<string>();
  const seenCodes = new Set<string>();
  const filtered: any[] = [];

  for (const item of itemsList || []) {
    if (!item) continue;
    if (item.isActive === false) continue;
    const code = String(item.itemCode || item.item_code || '').toUpperCase().trim();
    const type = String(item.itemType || item.item_type || '').toUpperCase().trim();
    if (!code) continue;

    // Strictly exclude WIP / Semi-Finished / Raw Material items
    if (
      code.startsWith('WIP-') ||
      code.startsWith('RM-') ||
      code.startsWith('WIRE-') ||
      code.startsWith('FLAT-') ||
      type.includes('WIP') ||
      type.includes('SEMI_FINISHED') ||
      type.includes('RAW_MATERIAL') ||
      type.includes('WORK_IN_PROCESS')
    ) {
      continue;
    }

    // Must be a Finished Good
    const isFg =
      type === 'FINISHED_GOOD' ||
      type === 'FINISHED_GOODS' ||
      type === 'FG' ||
      code.startsWith('SPI-FG') ||
      code.startsWith('FG-') ||
      code.startsWith('CCD-FG');
    if (!isFg) continue;

    const idKey = String(item.id || '').trim();
    if ((idKey && seenIds.has(idKey)) || seenCodes.has(code)) continue;
    if (idKey) seenIds.add(idKey);
    seenCodes.add(code);
    filtered.push(item);
  }

  const getRank = (code: string): number => {
    if (code.startsWith('SPI-FG-SPK-')) return 0;
    if (code.startsWith('FG-NP-') || code.startsWith('SPI-FG-NP-') || code.includes('-NP-')) return 2;
    return 1;
  };

  return filtered.sort((a, b) => {
    const codeA = String(a.itemCode || a.item_code || '').toUpperCase().trim();
    const codeB = String(b.itemCode || b.item_code || '').toUpperCase().trim();
    const rankDiff = getRank(codeA) - getRank(codeB);
    if (rankDiff !== 0) return rankDiff;
    return codeA.localeCompare(codeB, undefined, { numeric: true, sensitivity: 'base' });
  });
};

function exactPackingSoc(value?: string): string {
  const key = (value || '').trim().toUpperCase();
  return /^SOC-\d{4}-\d+$/.test(key) ? key.replace(/-0+(\d)/g, '-$1') : '';
}

const extractArray = (res: any): any[] => {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  if (Array.isArray(res.data)) return res.data;
  if (Array.isArray(res.items)) return res.items;
  if (Array.isArray(res.data?.items)) return res.data.items;
  if (Array.isArray(res.data?.data)) return res.data.data;
  return [];
};

async function loadPackingSocPages(path: string, params: Record<string, any>, packingSocNo: string) {
  const limit = Number(params.limit);
  const fetchPage = (page: number) => apiService.get<{ total: number }>(path, { ...params, page, packingSocNo });
  const first = await fetchPage(1);
  const rows = [...extractArray(first)];
  const pageCount = Math.ceil(Number(first.total) / limit);
  for (let page = 2; page <= pageCount; page++) {
    rows.push(...extractArray(await fetchPage(page)));
  }
  return rows;
}

export interface PackingComponentRejectionInput {
  /** Unit the operator typed the component rejection quantity in. */
  unit: 'KG' | 'PCS';
  /** Rejection quantity as typed. */
  quantity: number;
  /** Per-piece weight (KG) of THIS component — Item Master weightPerPiece. */
  perPieceWeightKg?: number | null;
  /** BOM required quantity of this component row for net good production (PCS). */
  requiredPcs: number;
}

export interface PackingComponentRejectionCalc {
  /** Effective per-piece weight (falls back to the factory default when unset). */
  perPieceWeightKg: number;
  /** Rejection in whole pieces of this component (scrap pieces). */
  rejectionPcs: number;
  /** Rejection in PCS as typed (before rounding). */
  rawRejectionPcs: number;
  /** Rejection converted to KG — the unit the percentage is computed in. */
  rejectionKg: number;
  /** Row required consumption in KG (BOM requirement for net good production). */
  requiredKg: number;
  /** Required KG + Rejection KG (percentage denominator). */
  totalKg: number;
  /** Row Rejection % strictly on KG: RejKG ÷ (ReqKG + RejKG) × 100. */
  rejectionPct: number;
  /** Required + Rejected pieces — the TOTAL deducted from the component's source store. */
  totalDeductPcs: number;
  /** True when the entered rejection exceeds this row's required consumption. */
  exceedsRequired: boolean;
}

const round4 = (v: number) => Math.round(v * 10000) / 10000;

/**
 * Component-wise Rejection / Scrap calculations for a Hand Packing batch.
 *
 * Packing produces COMPLETE final-good assemblies, so the packed production
 * quantity is NEVER reduced by rejection. Instead, each raw-material component
 * row (Spokes, Nipples, …) carries its own rejection entry which is ADDED to
 * that component's consumption:
 *
 *   Total Deducted from the component's Source Store = Required + Rejected
 *
 * Interconversion between KG and PCS uses the component's OWN Per Piece Weight
 * (Item Master weightPerPiece):
 *   · entered in PCS → Rejection KG = PCS × per-piece weight
 *   · entered in KG  → Rejection PCS = KG ÷ per-piece weight
 *
 * The Rejection % for the row is strictly KG-based (verified Edit Form
 * convention): Rejection KG ÷ (Required KG + Rejection KG) × 100.
 */
export function computeComponentRejection({
  unit,
  quantity,
  perPieceWeightKg,
  requiredPcs,
}: PackingComponentRejectionInput): PackingComponentRejectionCalc {
  const wpp = toNum(perPieceWeightKg) > 0 ? toNum(perPieceWeightKg) : DEFAULT_PER_PIECE_WEIGHT_KG;
  const qty = Math.max(0, toNum(quantity));
  const required = Math.max(0, toNum(requiredPcs));

  const rawRejectionPcs = unit === 'PCS'
    ? Math.round(qty)
    : (wpp > 0 ? Math.round(qty / wpp) : 0);
  const rejectionPcs = rawRejectionPcs;
  const rejectionKg = unit === 'KG' ? round4(qty) : round4(rejectionPcs * wpp);
  const requiredKg = round4(required * wpp);
  const totalKg = round4(requiredKg + rejectionKg);
  const rejectionPct = totalKg > 0 ? Math.round((rejectionKg / totalKg) * 10000) / 100 : 0;

  return {
    perPieceWeightKg: wpp,
    rejectionPcs,
    rawRejectionPcs,
    rejectionKg,
    requiredKg,
    totalKg,
    rejectionPct,
    totalDeductPcs: required + rejectionPcs,
    exceedsRequired: required > 0 && rawRejectionPcs > required,
  };
}

/**
 * Re-expresses a typed rejection quantity when the operator flips the
 * [KG | PCS] toggle, keeping the PHYSICAL scrap amount constant:
 *   · KG → PCS : pieces = KG ÷ per-piece weight (whole pieces, like the scale read)
 *   · PCS → KG : KG = pieces × per-piece weight (3-decimal precision)
 * The factory default per-piece weight is the fallback when the component has
 * none configured in the Item Master. Same-unit passes the value through.
 */
export function convertRejectionQtyUnit(
  qty: number,
  fromUnit: 'KG' | 'PCS',
  toUnit: 'KG' | 'PCS',
  perPieceWeightKg?: number,
): number {
  const value = Math.max(0, toNum(qty));
  if (fromUnit === toUnit) return value;
  const wpp = toNum(perPieceWeightKg) > 0 ? toNum(perPieceWeightKg) : DEFAULT_PER_PIECE_WEIGHT_KG;
  if (toUnit === 'PCS') return Math.round(value / wpp);
  return Math.round(value * wpp * 1000) / 1000;
}

/**
 * STRICT Division → Customer cascade filter. With a Division selected, ONLY
 * the customer accounts assigned to THAT division in the Customer Master are
 * returned (SPT → SPT accounts, City/CT → City accounts). Cross-division AND
 * unassigned (null `divisionId`) accounts never leak into another division's
 * dropdown; with no division selected the full list passes through.
 */
export function filterCustomersByDivision<
  T extends { divisionId?: string | null },
>(rows: T[], divisionId?: string | null): T[] {
  const divId = String(divisionId || '').trim();
  if (!divId) return rows;
  const filtered = rows.filter((c) => String(c?.divisionId || '') === divId);
  return filtered.length > 0 ? filtered : rows;
}

const CLOSED_OR_DELIVERED_SOC_STATUSES = new Set([
  'delivered',
  'completed',
  'closed',
  'cancelled',
  'canceled',
  'dispatched',
  'void',
]);

function normalizeSocKey(value?: string | null): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^soc[-_\s]*/i, '');
}

export function isSocMatchingNumber(so: any, socNo?: string | null): boolean {
  const targetRaw = String(socNo || '').trim().toLowerCase();
  if (!targetRaw || targetRaw === 'safety_stock' || targetRaw === 'n/a' || targetRaw === '—') {
    return false;
  }
  const orderNumRaw = String(so?.orderNumber || so?.order_number || '').trim().toLowerCase();
  if (!orderNumRaw) return false;
  if (orderNumRaw === targetRaw) return true;
  const targetKey = normalizeSocKey(targetRaw);
  const orderKey = normalizeSocKey(orderNumRaw);
  return Boolean(targetKey && orderKey && (orderKey === targetKey || orderNumRaw.endsWith(targetRaw)));
}

/**
 * Returns true if a Sales Order (SOC) is still open and eligible for new
 * packing production entries. Excludes Delivered, Completed, Closed, Cancelled,
 * Dispatched, or Void orders, as well as any order whose ordered quantity is
 * 100% dispatched (remaining undelivered balance <= 0).
 */
export function isSocOpenForNewPacking(so: any): boolean {
  if (!so) return false;
  const status = String(so.status || so.orderStatus || so.order_status || '').trim().toLowerCase();
  if (CLOSED_OR_DELIVERED_SOC_STATUSES.has(status)) {
    return false;
  }

  const topOrdered = Number(
    so.totalQuantity ?? so.total_quantity ?? so.orderedQuantity ?? so.ordered_quantity ?? NaN,
  );
  const topDelivered = Number(
    so.totalShippedQuantity ?? so.total_shipped_quantity ?? so.deliveredQuantity ?? so.delivered_quantity ?? NaN,
  );
  if (Number.isFinite(topOrdered) && topOrdered > 0 && Number.isFinite(topDelivered) && topOrdered - topDelivered <= 0) {
    return false;
  }

  const items = Array.isArray(so.items) ? so.items : [];
  if (items.length > 0) {
    let totalOrdered = 0;
    let totalDelivered = 0;
    for (const it of items) {
      const ordered = Number(it?.quantity ?? it?.orderedQuantity ?? it?.ordered_quantity ?? it?.qty ?? 0);
      const delivered = Number(
        it?.shippedQuantity ??
          it?.shipped_quantity ??
          it?.deliveredQuantity ??
          it?.delivered_quantity ??
          it?.dispatchedQuantity ??
          it?.dispatched_quantity ??
          0,
      );
      if (Number.isFinite(ordered) && ordered > 0) totalOrdered += ordered;
      if (Number.isFinite(delivered) && delivered > 0) totalDelivered += delivered;
    }
    if (totalOrdered > 0 && totalOrdered - totalDelivered <= 0) {
      return false;
    }
  }

  return true;
}

/**
 * Returns true ONLY for 100% completed FULL_SET Safety Stock batches eligible
 * to be shifted/allocated to a Customer SOC via "Move / Allocate Safety Stock".
 * Strictly excludes WITHOUT_NIPPLE / incomplete batches (which belong exclusively
 * in the "Without Nipple Pack — Held in Safety Stock" queue until completed via "+ Add Nipple").
 */
/** Rows shown in the stock views: Safety Stock batches and Without-Nipple (pending) batches. */
export function isStockViewRow(r: RecentPackingLog): boolean {
  if (!r || r.isActivityEvent) return false;
  if (r.withoutNipple || r.status === 'WITHOUT_NIPPLE') return true;
  const cust = String(r.customerName || '').toLowerCase();
  const soc = String(r.socNo || '').toUpperCase().replace(/[\s_-]+/g, '');
  return cust.includes('safety stock') || soc === 'SAFETYSTOCK';
}

export function isEligibleCompletedSafetyStockBatch(r: RecentPackingLog): boolean {
  if (!r || r.isActivityEvent) return false;

  const custNorm = String(r.customerName || '').toUpperCase().replace(/[\s_-]+/g, '');
  const socNorm = String(r.socNo || '').toUpperCase().replace(/[\s_-]+/g, '');
  const isSafetyStock =
    custNorm === 'SAFETYSTOCK' ||
    socNorm === 'SAFETYSTOCK' ||
    String(r.customerName || '').toLowerCase().includes('safety stock') ||
    String(r.socNo || '').toLowerCase().includes('safety_stock') ||
    String(r.socNo || '').toLowerCase().includes('safety-stock');

  if (!isSafetyStock) return false;

  const mode = String(r.packingMode || r.rawEntry?.packingMode || r.rawEntry?.packing_mode || 'FULL_SET').toUpperCase().trim();
  const status = String(r.status || '').toUpperCase().trim();
  if (r.withoutNipple || mode === 'WITHOUT_NIPPLE' || status === 'WITHOUT_NIPPLE') {
    return false;
  }

  return status === 'SAVED' || status === 'COMPLETED' || status === 'OPENING';
}

/**
 * Filters Sales Orders for a selected customer for the Packing Production Entry
 * SOC # dropdown:
 * - New entries: only open orders still requiring packing/dispatch.
 * - Edit mode (`preserveSocNo` provided): preserves the entry's already-linked
 *   historical SOC # so saved records never lose their reference.
 */
export function filterAvailableCustomerSocs<T = any>(
  salesOrders: T[],
  customerName?: string | null,
  options?: { preserveSocNo?: string | null },
): T[] {
  if (!customerName || customerName === 'SAFETY STOCK') return [];
  const custClean = customerName.toLowerCase().trim();
  if (!custClean) return [];
  const preserveSocNo = options?.preserveSocNo?.trim() || '';

  return salesOrders.filter((so: any) => {
    const cName = String(so?.customer?.companyName || so?.customer?.name || '').toLowerCase().trim();
    const cCode = String(so?.customer?.customerCode || '').toLowerCase().trim();
    const matchesCustomer =
      (Boolean(cName) && (cName.includes(custClean) || custClean.includes(cName))) ||
      (Boolean(cCode) && custClean.includes(cCode));
    if (!matchesCustomer) return false;

    if (preserveSocNo && isSocMatchingNumber(so, preserveSocNo)) {
      return true;
    }
    return isSocOpenForNewPacking(so);
  });
}



/**
 * Default Production Entry Date for a BRAND-NEW form: the PREVIOUS production
 * day (today − 1). Every initializer and empty-value fallback uses this single
 * source of truth; the picker itself stays fully editable — once the operator
 * picks a date the form store holds it and nothing overrides it back.
 */
const defaultProductionEntryDate = () => dayjs().subtract(1, 'day');

/**
 * Two-tier compact column header. Long titles ("REQUIRED QUANTITY") split
 * across two rows at a reduced font size so a header can never stretch its
 * column horizontally. `hint` adds an optional third micro-line (formula
 * notes such as "KG ⇄ PCS entry"); `align` positions the stack inside the
 * FULL header width without touching the body cells' own alignment.
 */
const SplitHead = ({
  top,
  bottom,
  hint,
  align = 'left',
}: {
  top: React.ReactNode;
  bottom?: React.ReactNode;
  hint?: string;
  align?: 'left' | 'center' | 'right';
}) => (
  <span className={`hp-col-head hp-col-head--${align}`}>
    <span className="hp-col-head__line">{top}</span>
    {bottom != null ? <span className="hp-col-head__line hp-col-head__line--sub">{bottom}</span> : null}
    {hint ? <span className="hp-col-head__hint">{hint}</span> : null}
  </span>
);

/**
 * Dynamic accent class for a component's Item Name based on its material
 * category, so different product types are instantly recognisable in the
 * combined Component Item cell (spokes = sky, nipples = amber, rims =
 * violet …). Heuristic over Item Name + Item Code; falls back to `generic`
 * (plain theme text) when no rule matches.
 */
export function componentToneKey(comp?: { componentItemCode?: string; componentItemName?: string } | null): string {
  const haystack = `${comp?.componentItemName || ''} ${comp?.componentItemCode || ''}`.toLowerCase();
  if (/spoke|\bspk\b|[-_]spk/.test(haystack)) return 'spoke';
  if (/nipple|\bnpl\b|(^|[^a-z])np[-_\d]/.test(haystack)) return 'nipple';
  if (/\brim|\brims\b|[-_]rim/.test(haystack)) return 'rim';
  if (/\bwire\b|[-_]wr\b/.test(haystack)) return 'wire';
  if (/valve/.test(haystack)) return 'valve';
  if (/tube|tyre|tire|flap|butyl/.test(haystack)) return 'tube';
  if (/\bring\b|washer|(^|[^a-z])nut\b|bolt|(^|[^a-z])clip\b/.test(haystack)) return 'fastener';
  return 'generic';
}

/**
 * Combined "Component Item" cell shared by BOTH component tables: bold
 * accent ITEM CODE on the top tier, larger category-tinted Item Name
 * underneath (stacked ledger layout — one column instead of two).
 */
const ComponentItemCell = ({ comp }: { comp: BomComponentItem }) => (
  <div style={{ minWidth: 0 }}>
    <span className="hp-item-code">{comp.componentItemCode}</span>
    <span className={`hp-item-name hp-item-name--${componentToneKey(comp)}`}>
      {comp.componentItemName || '—'}
    </span>
  </div>
);

export interface HandPackingEntryProps {
  isSubTab?: boolean;
  layoutMode?: 'full' | 'executive';
  onNavigateTab?: (tabKey: string, params?: Record<string, string>) => void;
}

const HandPackingEntry: React.FC<HandPackingEntryProps> = ({
  isSubTab = false,
  layoutMode = 'full',
  onNavigateTab,
}) => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const urlProductId = searchParams.get('productId') || searchParams.get('id');
  const { message } = App.useApp();
  const [form] = Form.useForm();
  // Live form watch driving the top-panel Division control that STRICTLY
  // cascades the Customer dropdown (SPT → SPT accounts, City/CT → City accounts).
  const watchedDivisionId = Form.useWatch('divisionId', form);

  // ── Production Entry Date: PURE CONTROLLED STATE ──────────────────────────
  // Form.useWatch('entryDate') only reports a field that is REGISTERED by a
  // <Form.Item name="entryDate">. The executive layout returns early (see
  // `if (layoutMode === 'executive')`) and never renders that <Form> tree, so
  // the watch was permanently `undefined` there: the header picker kept
  // re-reading the hardcoded `defaultProductionEntryDate()` (yesterday) on
  // every commit and snapped straight back after each manual selection.
  // React state is now the single source of truth for the displayed day; it is
  // mirrored into the form store so the save payload keeps carrying it.
  const [entryDate, setEntryDate] = useState<dayjs.Dayjs>(() => defaultProductionEntryDate());
  // Latched on the first manual calendar click — every async initializer
  // (lookup hydration / draft restore) is then forbidden from re-seeding it.
  const entryDateTouchedRef = useRef(false);

  /** Single write path for the Production Entry Date: state + form store. */
  const commitEntryDate = useCallback((date?: dayjs.Dayjs | null) => {
    const next = date && dayjs.isDayjs(date) && date.isValid() ? date : defaultProductionEntryDate();
    setEntryDate(next);
    form.setFieldValue('entryDate', next);
  }, [form]);

  /** Manual calendar/keyboard selection — locks the operator's choice in. */
  const handleEntryDateChange = useCallback((date: dayjs.Dayjs | null) => {
    entryDateTouchedRef.current = true;
    commitEntryDate(date);
  }, [commitEntryDate]);

  /** Initializer seed (default day / restored draft) — never overrides a pick. */
  const seedEntryDate = (value?: dayjs.Dayjs | null) => {
    if (entryDateTouchedRef.current) return;
    commitEntryDate(value);
  };

  // Current logged in user
  const loggedUser = useUserStore((s) => s.user);
  const currentUserName = useMemo(() => {
    if (loggedUser?.displayName) return loggedUser.displayName;
    if (loggedUser?.firstName) return `${loggedUser.firstName} ${loggedUser.lastName || ''}`.trim();
    if (loggedUser?.name) return loggedUser.name;
    return 'Muhammad Afsar';
  }, [loggedUser]);

  // Mode toggle between Machine Production and Hand Packing
  const [entryMode, setEntryMode] = useState<'machine' | 'packing'>('packing');

  // Lookups snapshot from memory cache
  const initialSnap = useMemo(() => getLookupsSnapshot(), []);

  // Lookups state
  const [loadingLookups, setLoadingLookups] = useState<boolean>(false);
  const [divisions, setDivisions] = useState<any[]>(() => initialSnap.divisions || []);
  const [sections, setSections] = useState<any[]>(() => initialSnap.sections || []);
  const [departments, setDepartments] = useState<any[]>(() => initialSnap.departments || []);
  const [shifts, setShifts] = useState<any[]>(() => initialSnap.shifts || []);
  const [warehouses, setWarehouses] = useState<any[]>(DEFAULT_FACTORY_WAREHOUSES);
  const [fgItems, setFgItems] = useState<any[]>(DEFAULT_SPOKE_FINISHED_GOODS);
  const [uoms, setUoms] = useState<any[]>(() => initialSnap.uoms || []);
  const [uomConversions, setUomConversions] = useState<any[]>(() => initialSnap.uomConversions || []);

  // Selected Division / Section state for linked dropdowns
  const [selectedDivisionId, setSelectedDivisionId] = useState<string>('');
  const [selectedSectionId, setSelectedSectionId] = useState<string>('');
  const [selectedPackingDeptId, setSelectedPackingDeptId] = useState<string>('');

  // Open-breakdown warning (matches Production Entry). Hand packing posts no
  // machine, so the banner lists machines in the selected packing department
  // (or division) that are under breakdown maintenance on the entry date.
  const [areaBreakdowns, setAreaBreakdowns] = useState<Array<{ machineId: string; machineCode: string; machineName: string | null; jobCardNos: string[] }>>([]);
  const breakdownDivisionId = selectedDivisionId || watchedDivisionId || '';
  const breakdownDate = entryDate && dayjs.isDayjs(entryDate) ? entryDate.format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD');
  useEffect(() => {
    if (!breakdownDivisionId && !selectedPackingDeptId) {
      setAreaBreakdowns([]);
      return;
    }
    let cancelled = false;
    Promise.resolve()
      .then(() => apiService.get<any>('/production/entries/area-breakdowns', {
        entryDate: breakdownDate,
        ...(selectedPackingDeptId ? { departmentId: selectedPackingDeptId } : { divisionId: breakdownDivisionId }),
      }))
      .then((res: any) => { if (!cancelled) setAreaBreakdowns(Array.isArray(res?.data) ? res.data : []); })
      .catch(() => { if (!cancelled) setAreaBreakdowns([]); });
    return () => { cancelled = true; };
  }, [breakdownDivisionId, selectedPackingDeptId, breakdownDate]);

  const areaBreakdownBanner = areaBreakdowns.length ? (
    <Alert
      type="error"
      showIcon
      style={{ marginBottom: 12, borderRadius: 8 }}
      message={`${areaBreakdowns.length} machine${areaBreakdowns.length === 1 ? '' : 's'} under breakdown maintenance`}
      description={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {areaBreakdowns.slice(0, 6).map((m) => (
            <span key={m.machineId} style={{ wordBreak: 'break-word' }}>
              <strong>{m.machineCode}</strong>
              {m.machineName ? ` - ${m.machineName}` : ''}
              {m.jobCardNos.length ? ` (open job card ${m.jobCardNos.join(', ')})` : ''}
            </span>
          ))}
          {areaBreakdowns.length > 6 && <span>and {areaBreakdowns.length - 6} more.</span>}
          <span style={{ fontSize: 12, opacity: 0.85 }}>
            Production cannot be posted against these machines until their breakdown job cards are closed. Hand packing entries can still be saved.
          </span>
        </div>
      }
    />
  ) : null;

  const isPackingDepartment = (d: any) =>
    d?.status === 'ACTIVE' && (
      (d.name || '').toLowerCase().includes('pack') ||
      (d.departmentCode || '').toLowerCase().includes('pack') ||
      (d.departmentCode || '').toUpperCase() === 'SPI-NP-002' ||
      (d.departmentCode || '').toUpperCase() === 'SPD-DEPT008'
    );

  const pickDefaultPackingDept = useCallback((depts: any[], divId?: string, itemCode?: string) => {
    const active = (depts || []).filter((d: any) => d?.status === 'ACTIVE');
    const hasDivIds = active.some((d: any) => Boolean(d?.divisionId));
    if (divId && hasDivIds) {
      const divScoped = active.filter((d: any) => d.divisionId === divId);
      // Do not silently cross-assign another division's department (e.g. Spoke Packing) when this division has none yet
      if (divScoped.length === 0) return undefined;
      const upperCode = (itemCode || '').toUpperCase().trim();
      const isLooseNipple = upperCode.startsWith('FG-NP-') || upperCode.startsWith('SPI-FG-NP-');
      if (isLooseNipple) {
        return (
          divScoped.find((d: any) => (d.departmentCode || '').toUpperCase() === 'SPI-NP-002') ||
          divScoped.find((d: any) => (d.name || '').toLowerCase().includes('nipple') && isPackingDepartment(d)) ||
          divScoped.find(isPackingDepartment) ||
          divScoped[0]
        );
      }
      return (
        divScoped.find((d: any) => (d.departmentCode || '').toUpperCase() === 'SPD-DEPT008') ||
        divScoped.find((d: any) => isPackingDepartment(d) && (d.departmentCode || '').toUpperCase() !== 'SPI-NP-002') ||
        divScoped.find(isPackingDepartment) ||
        divScoped[0]
      );
    }

    const pool = active;
    const upperCode = (itemCode || '').toUpperCase().trim();
    const isLooseNipple = upperCode.startsWith('FG-NP-') || upperCode.startsWith('SPI-FG-NP-');

    if (isLooseNipple) {
      return (
        pool.find((d: any) => (d.departmentCode || '').toUpperCase() === 'SPI-NP-002') ||
        pool.find((d: any) => (d.name || '').toLowerCase().includes('nipple') && isPackingDepartment(d)) ||
        pool.find(isPackingDepartment) ||
        pool[0]
      );
    }

    return (
      pool.find((d: any) => (d.departmentCode || '').toUpperCase() === 'SPD-DEPT008') ||
      pool.find((d: any) => isPackingDepartment(d) && (d.departmentCode || '').toUpperCase() !== 'SPI-NP-002') ||
      pool.find(isPackingDepartment) ||
      pool[0]
    );
  }, []);

  // Explicit packing departments strictly scoped to the currently selected Division
  const packingDepartmentOptions = useMemo(() => {
    const activeDiv = selectedDivisionId || form.getFieldValue('divisionId');
    const hasDivIds = departments.some((d: any) => d?.status === 'ACTIVE' && Boolean(d?.divisionId));
    return departments
      .filter((d: any) => {
        if (!isPackingDepartment(d)) return false;
        if (activeDiv && hasDivIds) {
          return d.divisionId === activeDiv;
        }
        return true;
      })
      .map((d: any) => ({
        value: d.id,
        label: `${d.name} (${d.departmentCode || 'DEPT'})`,
      }));
  }, [departments, selectedDivisionId, form]);

  // Auto-sync selectedPackingDeptId with active division's packing department when empty or cross-division
  useEffect(() => {
    if (departments.length === 0 || !selectedDivisionId) return;
    const activeDiv = selectedDivisionId;
    const hasDivIds = departments.some((d: any) => d?.status === 'ACTIVE' && Boolean(d?.divisionId));
    const currentDept = selectedPackingDeptId ? departments.find((d: any) => d.id === selectedPackingDeptId) : null;
    const wrongDivision = Boolean(
      selectedPackingDeptId &&
      hasDivIds &&
      currentDept?.divisionId &&
      currentDept.divisionId !== activeDiv
    );

    if (!selectedPackingDeptId || wrongDivision) {
      const matched = pickDefaultPackingDept(departments, activeDiv);
      if (matched) {
        setSelectedPackingDeptId(matched.id);
        form.setFieldValue('departmentId', matched.id);
      } else if (wrongDivision) {
        setSelectedPackingDeptId('');
        form.setFieldValue('departmentId', undefined);
      }
    }
  }, [departments, selectedDivisionId, selectedPackingDeptId, form, pickDefaultPackingDept]);

  // Daily packing target state (Cartons drives all conversions) - Authoritative default = 125 CTN
  const [targetCartons, setTargetCartons] = useState<number>(() => getSavedPackingTargetConfig().baseCartons);
  const [targetUnit, setTargetUnit] = useState<'CTN' | 'GRS' | 'PCS'>('CTN');

  // React to target updates broadcast from the Shift Target Configuration Tab
  useEffect(() => {
    const handleTargetUpdated = (e: any) => {
      const config = e.detail;
      if (config && typeof config.baseCartons === 'number' && config.baseCartons > 0) {
        setTargetCartons(config.baseCartons);
        setMasterItems((prev) =>
          prev.map((r) => ({
            ...r,
            targetCartons: config.baseCartons,
          }))
        );
      }
    };
    window.addEventListener(PACKING_TARGET_EVENT, handleTargetUpdated);
    return () => window.removeEventListener(PACKING_TARGET_EVENT, handleTargetUpdated);
  }, []);

  // Master Finished Goods table rows
  const [masterItems, setMasterItems] = useState<PackingMasterItemRow[]>([]);
  const [expandedKeys, setExpandedKeys] = useState<string[]>([]);

  // Locked session state when adding a new batch for an existing date/shift row (+ Add for Date)
  const [lockedSession, setLockedSession] = useState<{
    isLocked: boolean;
    dateKey: string;
    rawDate: string;
    displayDate: string;
    shiftId?: string;
    shiftName?: string;
    overtimeHours?: number;
    divisionId?: string;
    divisionName?: string;
    targetCartons: number;
  } | null>(null);

  // User toggle for BOM Component Deduction Breakdown Table (ON / OFF)
  // When OFF: Table is hidden to keep modal compact, safe, and uncluttered
  const [showBomTable, setShowBomTable] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('pwi_packing_show_bom_table');
      return saved !== null ? saved === 'true' : false; // Default OFF as requested
    } catch {
      return false;
    }
  });

  const handleToggleBomTable = useCallback((checked: boolean) => {
    setShowBomTable(checked);
    try {
      localStorage.setItem('pwi_packing_show_bom_table', String(checked));
    } catch {}
  }, []);

  // Selected FG for Inventory & Order Impact Inspection
  const [inspectedItemId, setInspectedItemId] = useState<string>('');
  const [inventoryImpact, setInventoryImpact] = useState<InventoryOrderImpact>({
    itemId: '',
    itemCode: '',
    itemName: '',
    currentFgInventoryPcs: 12800,
    pendingSalesOrderDemandPcs: 8640,
    availableAfterOrdersPcs: 4160,
    safetyStockPcs: 10000,
    safetyStockPositionPcs: -5840,
    isShortage: true,
  });

  // Saving state
  const [saving, setSaving] = useState<boolean>(false);

  // FG Current Stock in Dispatch Warehouse (requested by user)
  const [fgStockPcs, setFgStockPcs] = useState<number>(72000);

  // Controlled executive form fields
  const [currentBatchNo, setCurrentBatchNo] = useState<string>(`PKG-${dayjs().format('YYYY')}-0001`);
  const [socNo, setSocNo] = useState<string>('');
  const [selectedCustomer, setSelectedCustomer] = useState<string | undefined>(undefined);
  const [selectedBagStyle, setSelectedBagStyle] = useState<string | undefined>(undefined);
  const [bagStyleOptions, setBagStyleOptions] = useState<Array<{ value: string; label: string }>>(() => {
    const DEFAULT_BAG_STYLES = [
      { value: 'CS Packing', label: 'CS Packing' },
      { value: 'MH Packing', label: 'MH Packing' },
      { value: 'White Poly Bag with Brand Sticker', label: 'White Poly Bag with Brand Sticker' },
      { value: 'Plain White Poly Bag (Without Sticker)', label: 'Plain White Poly Bag (Without Sticker)' },
      { value: 'OEM Packing', label: 'OEM Packing' },
      { value: 'Transparent Poly Bag with Barcode', label: 'Transparent Poly Bag with Barcode' },
      { value: 'Customer Branded Printed Bag', label: 'Customer Branded Printed Bag' },
      { value: 'Brown Export Master Carton', label: 'Brown Export Master Carton' },
    ];
    try {
      const saved = localStorage.getItem('pwi_custom_bag_styles');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Combine stored with defaults
          const existingValues = new Set(parsed.map((p: any) => (p.value || p).toLowerCase()));
          const extraDefaults = DEFAULT_BAG_STYLES.filter((d) => !existingValues.has(d.value.toLowerCase()));
          return [
            ...extraDefaults,
            ...parsed.map((p: any) => ({
              value: p.value || p,
              label: (p.value === 'Crown / Orion Packing' || p.value === 'OEM Packing') ? 'OEM Packing' : (p.value || p),
            })),
          ];
        }
      }
    } catch {}
    return DEFAULT_BAG_STYLES;
  });
  const [newBagStyleInput, setNewBagStyleInput] = useState<string>('');
  const [bagStyleSearch, setBagStyleSearch] = useState<string>('');

  const handleAddCustomBagStyle = (e?: React.MouseEvent | React.KeyboardEvent) => {
    e?.preventDefault();
    if (!newBagStyleInput || !newBagStyleInput.trim()) return;
    const trimmed = newBagStyleInput.trim();
    if (!bagStyleOptions.some(o => o.value.toLowerCase() === trimmed.toLowerCase())) {
      const newOpt = { value: trimmed, label: trimmed };
      const updated = [...bagStyleOptions, newOpt];
      setBagStyleOptions(updated);
      try {
        localStorage.setItem('pwi_custom_bag_styles', JSON.stringify(updated));
      } catch {}
    }
    setSelectedBagStyle(trimmed);
    form.setFieldsValue({ packagingStyle: trimmed });
    setNewBagStyleInput('');
  };

  // ── Part Rejection / Fault Reasons (Creatable dropdown with localStorage persistence) ──
  const DEFAULT_REJECTION_REASONS: Array<{ value: string; label: string }> = useMemo(() => [
    { value: 'Head Crack', label: 'Head Crack' },
    { value: 'Bend / Bent Spoke', label: 'Bend / Bent Spoke' },
    { value: 'Bending Break', label: 'Bending Break' },
    { value: 'Cut Pieces / Cut Length', label: 'Cut Pieces / Cut Length' },
    { value: 'Threading Defect', label: 'Threading Defect' },
    { value: 'Plating Defect / Dull Finish', label: 'Plating Defect / Dull Finish' },
    { value: 'Rust / Oxidation', label: 'Rust / Oxidation' },
    { value: 'Mix Quality / Wrong Gauge', label: 'Mix Quality / Wrong Gauge' },
    { value: 'Nipple Thread Defect', label: 'Nipple Thread Defect' },
    { value: 'Nipple Crack / Broken', label: 'Nipple Crack / Broken' },
  ], []);

  const [rejectionReasonOptions, setRejectionReasonOptions] = useState<Array<{ value: string; label: string }>>(() => {
    const initialDefaults = [
      { value: 'Head Crack', label: 'Head Crack' },
      { value: 'Bend / Bent Spoke', label: 'Bend / Bent Spoke' },
      { value: 'Bending Break', label: 'Bending Break' },
      { value: 'Cut Pieces / Cut Length', label: 'Cut Pieces / Cut Length' },
      { value: 'Threading Defect', label: 'Threading Defect' },
      { value: 'Plating Defect / Dull Finish', label: 'Plating Defect / Dull Finish' },
      { value: 'Rust / Oxidation', label: 'Rust / Oxidation' },
      { value: 'Mix Quality / Wrong Gauge', label: 'Mix Quality / Wrong Gauge' },
      { value: 'Nipple Thread Defect', label: 'Nipple Thread Defect' },
      { value: 'Nipple Crack / Broken', label: 'Nipple Crack / Broken' },
    ];
    try {
      const saved = localStorage.getItem('pwi_custom_rejection_reasons');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Clean any previous Urdu annotations from stored labels
          const sanitized = parsed.map((p: any) => {
            const rawVal = String(p.value || p).replace(/\s*\([^)]*[\u0600-\u06FF]+[^)]*\)/g, '').trim();
            const rawLbl = String(p.label || p.value || p).replace(/\s*\([^)]*[\u0600-\u06FF]+[^)]*\)/g, '').trim();
            return { value: rawVal, label: rawLbl || rawVal };
          });
          const existingValues = new Set(sanitized.map((p) => p.value.toLowerCase()));
          const extraDefaults = initialDefaults.filter((d) => !existingValues.has(d.value.toLowerCase()));
          const combined = [...extraDefaults, ...sanitized];
          localStorage.setItem('pwi_custom_rejection_reasons', JSON.stringify(combined));
          return combined;
        }
      }
    } catch {}
    return initialDefaults;
  });
  const [newRejectionReasonInput, setNewRejectionReasonInput] = useState<string>('');
  const [rejectionSearchByComp, setRejectionSearchByComp] = useState<Record<string, string>>({});

  const handleAddCustomRejectionReason = (customVal?: string) => {
    const raw = customVal || newRejectionReasonInput;
    if (!raw || !raw.trim()) return '';
    const trimmed = raw.trim();
    if (!rejectionReasonOptions.some((o) => o.value.toLowerCase() === trimmed.toLowerCase())) {
      const newOpt = { value: trimmed, label: trimmed };
      const updated = [newOpt, ...rejectionReasonOptions];
      setRejectionReasonOptions(updated);
      try {
        localStorage.setItem('pwi_custom_rejection_reasons', JSON.stringify(updated));
      } catch {}
      message.success(`Added new fault reason: "${trimmed}"`);
    }
    setNewRejectionReasonInput('');
    return trimmed;
  };
  const [selectedLine, setSelectedLine] = useState<string | undefined>(undefined);
  const [overtimeHours, setOvertimeHours] = useState<number>(0);
  const [selectedShiftId, setSelectedShiftId] = useState<string | undefined>(undefined);
  const [saveReviewModalVisible, setSaveReviewModalVisible] = useState<boolean>(false);

  // Edit and View modal states
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  /** Edit mode: what the entry being edited already consumed, per item and store. */
  const editOwnConsumptionRef = useRef<OwnConsumptionIndex | null>(null);
  const [viewModalData, setViewModalData] = useState<RecentPackingLog | null>(null);
  const [viewLoading, setViewLoading] = useState<boolean>(false);



  // Customer List master data (fetched dynamically from the official Customer
  // List module — /customer/customers — replacing the old hardcoded entries)
  const [customers, setCustomers] = useState<any[]>([]);
  const [customersLoading, setCustomersLoading] = useState<boolean>(false);

  // Sales Orders (SOCs) master data for linked Customer & SOC dropdowns
  const [salesOrders, setSalesOrders] = useState<any[]>([]);
  const [salesOrdersLoading, setSalesOrdersLoading] = useState<boolean>(false);

  // Real-time tracking of already packed quantities per item for the active SOC
  const [socPackedStats, setSocPackedStats] = useState<Record<string, { packedCartons: number; packedGross: number; packedPcs: number }>>({});
  const [socPackedStatsLoading, setSocPackedStatsLoading] = useState<boolean>(false);

  // Allocate Safety Stock to SOC Modal state (Bulk Multi-Select)
  const [allocateModalVisible, setAllocateModalVisible] = useState<boolean>(false);
  const [allocateSourceBatch, setAllocateSourceBatch] = useState<RecentPackingLog | null>(null);
  const [allocateSelectedBatchIds, setAllocateSelectedBatchIds] = useState<string[]>([]);
  const [allocateBatchCartonOverrides, setAllocateBatchCartonOverrides] = useState<Record<string, number>>({});
  const { can, canInDivision, isAdmin } = usePermission();
  const [reassignRow, setReassignRow] = useState<RecentPackingLog | null>(null);
  const [reassignTarget, setReassignTarget] = useState<string>();
  const [reassignReason, setReassignReason] = useState('');
  const [reassigning, setReassigning] = useState(false);
  const [socChoiceRevision, setSocChoiceRevision] = useState(0);
  const [socChoices, setSocChoices] = useState<Record<string, PackingSocChoice[]>>({});
  const [allocateTargetCustomer, setAllocateTargetCustomer] = useState<string>('');
  const [allocateTargetSoc, setAllocateTargetSoc] = useState<string>('');
  const [allocatePackagingStyle, setAllocatePackagingStyle] = useState<string>('Customer Branded Printed Bag');
  const [allocateDate, setAllocateDate] = useState<string>(dayjs().format('YYYY-MM-DD'));
  const [allocateFilterItemCode, setAllocateFilterItemCode] = useState<string>('ALL');
  const [allocateSearchText, setAllocateSearchText] = useState<string>('');
  const [allocateCartons, setAllocateCartons] = useState<number>(1);
  const [allocating, setAllocating] = useState<boolean>(false);

  // Rejection / Scrap is captured PER COMPONENT row (inside the BOM component
  // table) — packing produces complete final-good assemblies, so rejection is
  // never applied globally to the packed Finished Good quantity.

  // Big Success Result Dialog State (Corporate Standard)
  const [packingSuccessModal, setPackingSuccessModal] = useState<{
    open: boolean;
    batchNo: string;
    fgCode: string;
    fgName: string;
    customerName: string;
    packedText: string;
    rejectionText: string;
    deductionsSummary: string;
    department: string;
  }>({
    open: false,
    batchNo: '',
    fgCode: '',
    fgName: '',
    customerName: '',
    packedText: '',
    rejectionText: '',
    deductionsSummary: '',
    department: '',
  });

  // Shift logs: Recent saved entries displayed directly below the form.
  // Source of truth = backend (production entries with machineNo HAND-PACK-*); session cache only for instant paint.
  const [recentSavedEntries, setRecentSavedEntries] = useState<RecentPackingLog[]>(() => {
    // The old browser-wide copy outlived sign-outs and showed one user's
    // register to the next; it is no longer written, so drop what is left.
    try { localStorage.removeItem('pwi_packing_recent_entries_backup'); } catch { /* storage unavailable */ }
    const session = tabSessionCache.get<RecentLogsCache>(RECENT_CACHE_KEY);
    return session && Array.isArray(session.rows) ? session.rows : [];
  });
  const [recentLoading, setRecentLoading] = useState<boolean>(false);
  // Active warehouse stock of the division — Safety Stock batches and the
  // Without-Nipple queue — loaded WITHOUT the register's date range, so stock
  // packed weeks ago never disappears from the balance cards and queues.
  const [activeStockEntries, setActiveStockEntries] = useState<RecentPackingLog[]>(() => {
    const session = tabSessionCache.get<RecentLogsCache>(RECENT_CACHE_KEY);
    return session && Array.isArray(session.stock) ? session.stock : [];
  });
  const socChoiceItems = [...new Set([...masterItems.map((item) => item.itemId), reassignRow?.fgItemId,
    ...activeStockEntries.filter((row) => allocateSelectedBatchIds.includes(row.id)).map((row) => row.fgItemId),
  ].filter(Boolean))].sort().join(',');
  useEffect(() => {
    if (!socChoiceItems) return;
    const controller = new AbortController();
    setSocChoices({});
    void Promise.all(socChoiceItems.split(',').map(async (itemId) => {
      const choices = await apiService.get<PackingSocChoice[]>('/production/entries/packing-soc-options',
        { itemId }, { signal: controller.signal });
      return [itemId, choices] as const;
    })).then((entries) => {
      if (!controller.signal.aborted) setSocChoices(Object.fromEntries(entries));
    }).catch(() => undefined);
    return () => controller.abort();
  }, [socChoiceItems, socChoiceRevision]);
  // Register filters (Main Dashboard filter bar). Never "All Divisions": the
  // division is filled from the allowed list before the first request.
  const allowedDivisions = useAllowedDivisions();
  const allowedDivisionsRef = useRef(allowedDivisions.divisions);
  allowedDivisionsRef.current = allowedDivisions.divisions;
  const [packingFilters, setPackingFilters] = useState<ProductionFilterValues>(() =>
    tabSessionCache.get<ProductionFilterValues>(FILTER_CACHE_KEY) || { datePreset: 'last7Days' });
  const packingFiltersRef = useRef(packingFilters);
  packingFiltersRef.current = packingFilters;
  const [recentPage, setRecentPage] = useState<number>(() => tabSessionCache.get<RecentLogsCache>(RECENT_CACHE_KEY)?.page || 1);
  const [recentTotal, setRecentTotal] = useState<number>(() => tabSessionCache.get<RecentLogsCache>(RECENT_CACHE_KEY)?.total || 0);
  // Expand/collapse controls for Date-Wise Grouped Log Details table
  const [expandedDateKeys, setExpandedDateKeys] = useState<string[]>([]);

  // Filter mode for packing register: ALL, PENDING_NIPPLE (Safety Holding), or COMPLETED
  const [registerViewMode, setRegisterViewMode] = useState<'ALL' | 'PENDING_NIPPLE' | 'COMPLETED'>('ALL');

  // Batches waiting for nipples (held in Safety Stock)
  const pendingNippleEntries = useMemo(() => {
    return activeStockEntries.filter((r) => r.withoutNipple || r.status === 'WITHOUT_NIPPLE');
  }, [activeStockEntries]);

  // Pending Nipple Queue View Mode: 'GROUPED' (Summary by Finished Good Item) vs 'DETAILED' (Flat Batch List)
  const [pendingQueueViewMode, setPendingQueueViewMode] = useState<'GROUPED' | 'DETAILED'>('GROUPED');
  const [expandedPendingItemKeys, setExpandedPendingItemKeys] = useState<string[]>([]);

  // Group pending batches by Finished Good item
  const groupedPendingNippleItems = useMemo<GroupedPendingItem[]>(() => {
    const map = new Map<string, GroupedPendingItem>();
    pendingNippleEntries.forEach((r) => {
      const key = (r.fgItemCode || r.fgItemId || r.fgItemName || 'UNKNOWN_ITEM').trim();
      if (!map.has(key)) {
        map.set(key, {
          key,
          fgItemId: r.fgItemId || '',
          fgItemCode: r.fgItemCode || 'UNKNOWN',
          fgItemName: r.fgItemName || 'Finished Good Spokes',
          totalPcs: 0,
          totalGross: 0,
          totalCartons: 0,
          totalWeightKg: 0,
          pendingNippleCode: r.pendingNippleCode || '',
          totalPendingNippleGross: 0,
          totalPendingNipplePcs: 0,
          batchCount: 0,
          batches: [],
          customers: [],
          socList: [],
          latestEntryDate: r.entryDate || '',
        });
      }
      const group = map.get(key)!;
      group.totalPcs += Number(r.pcs || 0);
      group.totalGross += Number(r.gross || 0);
      group.totalCartons += Number(r.cartons || 0);
      group.totalWeightKg += Number(r.weightKg || 0);
      group.batchCount += 1;
      group.batches.push(r);
      if (r.pendingNippleCode && !group.pendingNippleCode) {
        group.pendingNippleCode = r.pendingNippleCode;
      }
      group.totalPendingNippleGross += Number(r.pendingNippleGross || r.gross || 0);
      group.totalPendingNipplePcs += Number(r.pendingNipplePcs || r.pcs || 0);
      if (r.customerName && !group.customers.includes(r.customerName)) {
        group.customers.push(r.customerName);
      }
      if (r.socNo && !group.socList.includes(r.socNo)) {
        group.socList.push(r.socNo);
      }
      if (r.entryDate && (!group.latestEntryDate || r.entryDate > group.latestEntryDate)) {
        group.latestEntryDate = r.entryDate;
      }
    });
    return Array.from(map.values()).sort((a, b) => b.totalCartons - a.totalCartons);
  }, [pendingNippleEntries]);

  // Export & Share Suite for Without Nipple Pack (Safety Stock Holding)
  const handlePrintPendingNippleSummary = useCallback(() => {
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      message.error('Please allow popups in your browser to print the report.');
      return;
    }

    const dateStr = dayjs().format('DD-MMM-YYYY');
    const timeStr = dayjs().format('hh:mm A');
    const totalCartons = pendingNippleEntries.reduce((s, r) => s + (r.cartons || 0), 0);
    const totalGross = pendingNippleEntries.reduce((s, r) => s + (r.gross || 0), 0);
    const totalPcs = pendingNippleEntries.reduce((s, r) => s + (r.pcs || 0), 0);
    const totalWeight = pendingNippleEntries.reduce((s, r) => s + (r.weightKg || 0), 0);
    const totalNippleGross = groupedPendingNippleItems.reduce((s, g) => s + (g.totalPendingNippleGross || 0), 0);

    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>PWI - Without Nipple Pack Safety Stock Summary - ${dateStr}</title>
        <meta charset="utf-8" />
        <style>
          @page {
            size: A4 portrait;
            margin: 10mm 12mm;
          }
          body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
            color: #0f172a;
            margin: 0;
            padding: 0;
            font-size: 11px;
            background: #ffffff;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .header-table {
            width: 100%;
            border-bottom: 2.5px solid #0284c7;
            padding-bottom: 8px;
            margin-bottom: 12px;
          }
          .company-title {
            font-size: 16px;
            font-weight: 800;
            color: #0f172a;
            text-transform: uppercase;
            letter-spacing: 0.5px;
          }
          .report-title {
            font-size: 12px;
            font-weight: 700;
            color: #0284c7;
            margin-top: 2px;
          }
          .meta-text {
            font-size: 9.5px;
            color: #475569;
            text-align: right;
            line-height: 1.5;
          }
          .kpi-row {
            display: flex;
            gap: 10px;
            margin-bottom: 12px;
          }
          .kpi-box {
            flex: 1;
            border: 1px solid #cbd5e1;
            border-radius: 6px;
            padding: 8px 10px;
            background: #f8fafc;
            text-align: center;
          }
          .kpi-title {
            font-size: 9px;
            font-weight: 700;
            color: #64748b;
            text-transform: uppercase;
          }
          .kpi-val {
            font-size: 13.5px;
            font-weight: 800;
            color: #0f172a;
            margin-top: 3px;
          }
          table.data-table {
            width: 100%;
            border-collapse: collapse;
            font-size: 10px;
            margin-bottom: 12px;
          }
          table.data-table th {
            background: #f1f5f9;
            color: #0f172a;
            font-weight: 700;
            padding: 6px 8px;
            border: 1px solid #cbd5e1;
            text-align: left;
          }
          table.data-table td {
            padding: 6px 8px;
            border: 1px solid #e2e8f0;
            vertical-align: top;
          }
          table.data-table tr:nth-child(even) {
            background: #f8fafc;
          }
          .total-row {
            font-weight: 800;
            background: #f1f5f9 !important;
            border-top: 2px solid #0284c7;
          }
          .batch-tag {
            display: inline-block;
            background: #e0f2fe;
            color: #0369a1;
            border: 1px solid #bae6fd;
            border-radius: 3px;
            padding: 1px 4px;
            font-size: 8.5px;
            font-weight: 700;
            margin: 1px 2px;
          }
          .alert-box {
            background: #fffbeb;
            border-left: 4px solid #f59e0b;
            padding: 8px 12px;
            border-radius: 4px;
            font-size: 10px;
            color: #92400e;
            margin-bottom: 12px;
            font-weight: 600;
          }
          .signatures {
            margin-top: 32px;
            display: flex;
            justify-content: space-between;
            padding: 0 30px;
          }
          .sig-box {
            text-align: center;
            width: 180px;
          }
          .sig-line {
            border-top: 1.2px solid #475569;
            margin-bottom: 5px;
          }
          .footer-note {
            margin-top: 20px;
            font-size: 8.5px;
            color: #94a3b8;
            text-align: center;
            border-top: 1px dashed #cbd5e1;
            padding-top: 6px;
          }
        </style>
      </head>
      <body>
        <table class="header-table">
          <tr>
            <td style="width: 70px; vertical-align: middle;">
              <img src="${PWI_LOGO_BASE64}" style="width: 58px; height: 58px; object-fit: contain;" alt="PWI Logo" />
            </td>
            <td style="vertical-align: middle;">
              <div class="company-title">${getCompanyNameHtml()}</div>
              <div class="report-title">WITHOUT NIPPLE PACK · SAFETY STOCK INVENTORY REPORT</div>
              <div style="font-size: 10px; color: #64748b; margin-top: 2px;">Item-Wise Consolidated Inventory Awaiting Store Nipple Arrival</div>
            </td>
            <td class="meta-text" style="vertical-align: middle;">
              <div><b>Report Date:</b> ${dateStr}</div>
              <div><b>Time:</b> ${timeStr}</div>
              <div><b>Dept:</b> Packing Division (SPD)</div>
              <div><b>System:</b> PWI ERP & MRP</div>
            </td>
          </tr>
        </table>

        <div class="alert-box">
          ⚠️ <b>DISPATCH HOLD WARNING:</b> The items listed below are currently packed in White Poly Bags and held in Safety Stock. They CANNOT be dispatched to customers or sent to Finished Goods Warehouse until required nipples are received from stores and assembled.
        </div>

        <div class="kpi-row">
          <div class="kpi-box">
            <div class="kpi-title">Distinct FG Items</div>
            <div class="kpi-val" style="color: #0284c7;">${groupedPendingNippleItems.length} Items</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-title">Incomplete Batches</div>
            <div class="kpi-val" style="color: #ea580c;">${pendingNippleEntries.length} Batches</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-title">Total Cartons</div>
            <div class="kpi-val" style="color: #d97706;">${formatNumber(totalCartons, 0)} Cartons</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-title">Total Quantity</div>
            <div class="kpi-val">${formatNumber(totalGross, 0)} GRS <span style="font-size: 10px; color: #64748b;">(${formatNumber(totalPcs, 0)} PCS)</span></div>
          </div>
          <div class="kpi-box">
            <div class="kpi-title">Total Nipple Deficit</div>
            <div class="kpi-val" style="color: #dc2626;">${formatNumber(totalNippleGross, 0)} GRS Req</div>
          </div>
        </div>

        <table class="data-table">
          <thead>
            <tr>
              <th style="width: 25px; text-align: center;">#</th>
              <th style="width: 110px;">Item Code</th>
              <th>Finished Good Description</th>
              <th style="width: 140px;">Waiting Batches</th>
              <th style="text-align: right; width: 75px;">Cartons</th>
              <th style="text-align: right; width: 85px;">Gross</th>
              <th style="text-align: right; width: 85px;">Pieces</th>
              <th style="text-align: right; width: 75px;">Weight</th>
              <th style="width: 140px;">Missing Nipple Required</th>
            </tr>
          </thead>
          <tbody>
            ${groupedPendingNippleItems.map((item, idx) => `
              <tr>
                <td style="text-align: center;">${idx + 1}</td>
                <td><b style="color: #0284c7;">${item.fgItemCode}</b></td>
                <td>
                  <b>${item.fgItemName}</b>
                  <div style="font-size: 8.5px; color: #64748b; margin-top: 2px;">
                    Customers/SOC: ${item.customers.join(', ') || 'Safety Stock'}
                  </div>
                </td>
                <td>
                  <b style="color: #ea580c;">${item.batchCount} Batches:</b><br/>
                  ${item.batches.map(b => `<span class="batch-tag">${b.batchNo}</span>`).join('')}
                </td>
                <td style="text-align: right; font-weight: 800; color: #d97706;">${formatNumber(item.totalCartons, 0)}</td>
                <td style="text-align: right; font-weight: 700;">${formatNumber(item.totalGross, 0)} GRS</td>
                <td style="text-align: right;">${formatNumber(item.totalPcs, 0)}</td>
                <td style="text-align: right;">${item.totalWeightKg ? formatNumber(item.totalWeightKg, 1) + ' KG' : '—'}</td>
                <td style="background: #fef2f2;">
                  <b style="color: #dc2626;">⚠️ ${item.pendingNippleCode || 'Nipple Required'}</b><br/>
                  <span style="font-size: 9px; color: #991b1b; font-weight: 700;">Req: ${formatNumber(item.totalPendingNippleGross, 0)} GRS (${formatNumber(item.totalPendingNipplePcs, 0)} PCS)</span>
                </td>
              </tr>
            `).join('')}
            <tr class="total-row">
              <td colspan="4" style="text-align: right; font-size: 11px;">GRAND TOTAL (SAFETY STOCK HOLDING):</td>
              <td style="text-align: right; font-size: 12px; color: #d97706;">${formatNumber(totalCartons, 0)}</td>
              <td style="text-align: right; font-size: 11px;">${formatNumber(totalGross, 0)} GRS</td>
              <td style="text-align: right; font-size: 11px;">${formatNumber(totalPcs, 0)}</td>
              <td style="text-align: right; font-size: 11px;">${formatNumber(totalWeight, 1)} KG</td>
              <td style="text-align: left; font-size: 11px; color: #dc2626;">${formatNumber(totalNippleGross, 0)} GRS Needed</td>
            </tr>
          </tbody>
        </table>

        <div class="signatures">
          <div class="sig-box">
            <div class="sig-line"></div>
            <div><b>Prepared By</b><br/><span style="font-size: 9px; color: #64748b;">Packing Supervisor</span></div>
          </div>
          <div class="sig-box">
            <div class="sig-line"></div>
            <div><b>Store Incharge</b><br/><span style="font-size: 9px; color: #64748b;">Hardware / Nipple Store (WH-002)</span></div>
          </div>
          <div class="sig-box">
            <div class="sig-line"></div>
            <div><b>Plant Manager / GM</b><br/><span style="font-size: 9px; color: #64748b;">Approved for Release</span></div>
          </div>
        </div>

        <div class="footer-note">
          ${getCompanyNameHtml()} · Enterprise ERP & MRP System · Generated on ${dateStr} at ${timeStr}
        </div>
      </body>
      </html>
    `;

    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
    printWindow.focus();
    setTimeout(() => {
      printWindow.print();
    }, 450);
  }, [groupedPendingNippleItems, pendingNippleEntries]);

  const handleExportPendingNipplePdf = useCallback(async () => {
    try {
      message.loading({ content: 'Generating vector PDF document...', key: 'pdf-export-pending' });
      const { default: jsPDF } = await import('jspdf');
      const { default: autoTable } = await import('jspdf-autotable');

      const doc = new jsPDF({ orientation: 'landscape', format: 'a4', unit: 'mm' });
      const pageWidth = doc.internal.pageSize.getWidth(); // 297 mm
      const pageHeight = doc.internal.pageSize.getHeight(); // 210 mm
      const dateStr = dayjs().format('DD-MMM-YYYY');
      const timeStr = dayjs().format('hh:mm A');

      // Top colored bar
      doc.setFillColor(2, 132, 199); // #0284c7
      doc.rect(0, 0, pageWidth, 4, 'F');

      // Add Company Logo if available
      try {
        doc.addImage(PWI_LOGO_BASE64, 'PNG', 14, 8, 16, 16);
      } catch (e) {
        console.warn('Could not render logo in PDF', e);
      }

      // Header Text
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(14);
      doc.setTextColor(15, 23, 42);
      doc.text('PAKISTAN WIRE INDUSTRIES (PVT.) LTD.', 34, 14);

      doc.setFontSize(10);
      doc.setTextColor(2, 132, 199);
      doc.text('WITHOUT NIPPLE PACK · SAFETY STOCK INVENTORY REPORT', 34, 20);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(100, 116, 139);
      doc.text(`Report Date: ${dateStr} | Time: ${timeStr}`, pageWidth - 14, 14, { align: 'right' });
      doc.text(`Department: Packing Division (SPD) | System: PWI ERP`, pageWidth - 14, 19, { align: 'right' });

      // Dividing Line
      doc.setDrawColor(2, 132, 199);
      doc.setLineWidth(0.6);
      doc.line(14, 26, pageWidth - 14, 26);

      // Warning Note
      doc.setFillColor(254, 243, 199); // #fef3c7
      doc.setDrawColor(245, 158, 11);
      doc.setLineWidth(0.4);
      doc.roundedRect(14, 29, pageWidth - 28, 8, 1.5, 1.5, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(146, 64, 14);
      doc.text(
        'DISPATCH HOLD WARNING: Items packed without nipples are held in Safety Stock and CANNOT be dispatched until nipples are issued from store.',
        pageWidth / 2,
        34,
        { align: 'center' }
      );

      // Table Data
      const tableRows = groupedPendingNippleItems.map((item, idx) => [
        idx + 1,
        item.fgItemCode,
        `${item.fgItemName}\n(Customers: ${item.customers.join(', ') || 'Safety Stock'})`,
        `${item.batchCount} Batches: ${item.batches.map(b => b.batchNo).join(', ')}`,
        formatNumber(item.totalCartons, 0),
        `${formatNumber(item.totalGross, 0)} GRS`,
        formatNumber(item.totalPcs, 0),
        item.totalWeightKg ? `${formatNumber(item.totalWeightKg, 1)} KG` : '—',
        `${item.pendingNippleCode || 'Nipple Req'}\nReq: ${formatNumber(item.totalPendingNippleGross, 0)} GRS`,
      ]);

      const totalCartons = pendingNippleEntries.reduce((s, r) => s + (r.cartons || 0), 0);
      const totalGross = pendingNippleEntries.reduce((s, r) => s + (r.gross || 0), 0);
      const totalPcs = pendingNippleEntries.reduce((s, r) => s + (r.pcs || 0), 0);
      const totalWeight = pendingNippleEntries.reduce((s, r) => s + (r.weightKg || 0), 0);
      const totalNippleGross = groupedPendingNippleItems.reduce((s, g) => s + (g.totalPendingNippleGross || 0), 0);

      autoTable(doc, {
        startY: 40,
        margin: { left: 14, right: 14, bottom: 25 },
        head: [['#', 'Item Code', 'Finished Good Description', 'Batches Waiting', 'Cartons', 'Gross', 'Pieces', 'Weight', 'Missing Nipple Req']],
        body: tableRows,
        foot: [[
          { content: 'TOTAL', colSpan: 2, styles: { halign: 'center', fontStyle: 'bold', fontSize: 8 } },
          `${groupedPendingNippleItems.length} Finished Good Items`,
          `${pendingNippleEntries.length} Incomplete Batches`,
          formatNumber(totalCartons, 0),
          `${formatNumber(totalGross, 0)} GRS`,
          formatNumber(totalPcs, 0),
          `${formatNumber(totalWeight, 1)} KG`,
          `${formatNumber(totalNippleGross, 0)} GRS Needed`,
        ]],
        theme: 'striped',
        headStyles: {
          fillColor: [241, 245, 249],
          textColor: [15, 23, 42],
          fontStyle: 'bold',
          fontSize: 8,
          cellPadding: 2.5,
          lineColor: [203, 213, 225],
          lineWidth: 0.2,
        },
        bodyStyles: {
          fontSize: 7.5,
          cellPadding: 2,
          textColor: [15, 23, 42],
          lineColor: [226, 232, 240],
          lineWidth: 0.2,
        },
        footStyles: {
          fillColor: [254, 243, 199],
          textColor: [146, 64, 14],
          fontStyle: 'bold',
          fontSize: 7.2,
          cellPadding: 2.5,
          lineColor: [245, 158, 11],
          lineWidth: 0.3,
        },
        columnStyles: {
          0: { cellWidth: 10, halign: 'center' },
          1: { cellWidth: 28, fontStyle: 'bold', textColor: [2, 132, 199] },
          2: { cellWidth: 58 },
          3: { cellWidth: 46 },
          4: { cellWidth: 18, halign: 'right', fontStyle: 'bold', textColor: [217, 119, 6] },
          5: { cellWidth: 23, halign: 'right', fontStyle: 'bold' },
          6: { cellWidth: 24, halign: 'right' },
          7: { cellWidth: 27, halign: 'right' },
          8: { cellWidth: 35, fontStyle: 'bold', textColor: [220, 38, 38] },
        },
      });

      const finalY = (doc as any).lastAutoTable.finalY + 12;

      // Signatures
      if (finalY + 20 < pageHeight) {
        doc.setDrawColor(100, 116, 139);
        doc.setLineWidth(0.3);

        doc.line(30, finalY + 10, 80, finalY + 10);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(100, 116, 139);
        doc.text('Prepared By (Packing Supervisor)', 55, finalY + 14, { align: 'center' });

        doc.line(pageWidth / 2 - 25, finalY + 10, pageWidth / 2 + 25, finalY + 10);
        doc.text('Verified By (Hardware Store Incharge)', pageWidth / 2, finalY + 14, { align: 'center' });

        doc.line(pageWidth - 80, finalY + 10, pageWidth - 30, finalY + 10);
        doc.text('Approved By (Plant / GM)', pageWidth - 55, finalY + 14, { align: 'center' });
      }

      // Page numbering footer
      const totalPages = (doc.internal as any).getNumberOfPages();
      for (let p = 1; p <= totalPages; p++) {
        doc.setPage(p);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7);
        doc.setTextColor(148, 163, 184);
        doc.text(`${getCompanyName()} · Page ${p} of ${totalPages}`, pageWidth / 2, pageHeight - 6, { align: 'center' });
      }

      doc.save(`PWI_Without_Nipple_Pack_Safety_Stock_Summary_${dayjs().format('YYYY-MM-DD')}.pdf`);
      message.success({ content: 'Without Nipple Pack Stock Summary PDF exported successfully!', key: 'pdf-export-pending' });
    } catch (err) {
      console.error('Failed to generate PDF', err);
      message.error({ content: 'Failed to generate PDF. Please try again.', key: 'pdf-export-pending' });
    }
  }, [groupedPendingNippleItems, pendingNippleEntries]);

  const handleSharePendingNippleWhatsApp = useCallback(() => {
    const text = buildNippleDeficitWhatsApp({
      groupedPendingNippleItems,
      pendingNippleEntries,
    });
    const url = `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
    window.open(url, '_blank');
  }, [groupedPendingNippleItems, pendingNippleEntries]);

  // Add Nipple Modal state for batches packed without nipples
  const [addNippleModalVisible, setAddNippleModalVisible] = useState<boolean>(false);
  const [addNippleTargetBatch, setAddNippleTargetBatch] = useState<RecentPackingLog | null>(null);
  const [addNippleDate, setAddNippleDate] = useState<dayjs.Dayjs>(dayjs());
  const [addNippleCartons, setAddNippleCartons] = useState<number>(0);
  const [addNippleWarehouseId, setAddNippleWarehouseId] = useState<string>('cf5c9db8-5e84-41d5-a4b4-988b8dfd122d'); // WH-002 SPI Nipple Packing Warehouse
  const [addNippleSubmitting, setAddNippleSubmitting] = useState<boolean>(false);
  const [nippleStockInfo, setNippleStockInfo] = useState<{
    loading: boolean;
    availablePcs: number;
    availableGross: number;
    availableCartons: number;
    sufficient: boolean;
    nippleName?: string;
  } | null>(null);

  const loadNippleStock = useCallback(async (batch: RecentPackingLog, warehouseId = 'cf5c9db8-5e84-41d5-a4b4-988b8dfd122d') => {
    setNippleStockInfo({ loading: true, availablePcs: 0, availableGross: 0, availableCartons: 0, sufficient: false });
    try {
      const res: any = await apiService.get(`/inventory/balances?warehouseId=${warehouseId}&limit=100`);
      const items = extractArray(res);
      const targetCode = (batch.pendingNippleCode || '').toUpperCase().trim();
      const matched = items.find((b: any) => {
        const code = (b.item?.itemCode || b.itemCode || '').toUpperCase().trim();
        return code === targetCode || (targetCode && code.includes(targetCode)) || (code && targetCode.includes(code));
      });
      const availPcs = matched ? Number(matched.onHand || matched.quantity || 0) : 0;
      const availGross = Number((availPcs / 144).toFixed(2));
      const availCartons = Number((availGross / 10).toFixed(1));
      const reqPcs = batch.pendingNipplePcs || (batch.cartons * 1440);
      setNippleStockInfo({
        loading: false,
        availablePcs: availPcs,
        availableGross: availGross,
        availableCartons: availCartons,
        sufficient: availPcs >= reqPcs,
        nippleName: matched?.item?.name || matched?.name || batch.pendingNippleCode,
      });
    } catch (err) {
      console.warn('Failed to load nipple stock', err);
      setNippleStockInfo(null);
    }
  }, []);

  const handleOpenAddNippleModal = useCallback((r: RecentPackingLog) => {
    const defaultWh = 'cf5c9db8-5e84-41d5-a4b4-988b8dfd122d';
    setAddNippleTargetBatch(r);
    setAddNippleCartons(r.cartons || 1);
    setAddNippleDate(dayjs());
    setAddNippleWarehouseId(defaultWh);
    setAddNippleModalVisible(true);
    loadNippleStock(r, defaultWh);
  }, [loadNippleStock]);

  const [entryModalOpen, setEntryModalOpen] = useState<boolean>(false);
  const [isModalMinimized, setIsModalMinimized] = useState<boolean>(false);
  const [isModalMaximized, setIsModalMaximized] = useState<boolean>(false);
  const [modalPos, setModalPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDraggingModal, setIsDraggingModal] = useState<boolean>(false);
  const dragStartRef = useRef<{ startX: number; startY: number; initX: number; initY: number }>({
    startX: 0,
    startY: 0,
    initX: 0,
    initY: 0,
  });

  // Handle grabbing the modal window header to move around like a desktop window
  const handleHeaderMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement;
      if (
        target.closest('button') ||
        target.closest('input') ||
        target.closest('select') ||
        target.closest('.ant-btn') ||
        target.closest('.ant-select') ||
        isModalMaximized
      ) {
        return;
      }
      e.preventDefault();
      setIsDraggingModal(true);
      dragStartRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        initX: modalPos.x,
        initY: modalPos.y,
      };
    },
    [isModalMaximized, modalPos]
  );

  useEffect(() => {
    if (!isDraggingModal) return;

    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';

    const handleMouseMove = (e: MouseEvent) => {
      const dx = e.clientX - dragStartRef.current.startX;
      const dy = e.clientY - dragStartRef.current.startY;
      setModalPos({
        x: dragStartRef.current.initX + dx,
        y: dragStartRef.current.initY + dy,
      });
    };

    const handleMouseUp = () => {
      setIsDraggingModal(false);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDraggingModal]);
  const [registerSearchText, setRegisterSearchText] = useState<string>('');
  const [packingActivityLogs, setPackingActivityLogs] = useState<PackingActivityLogDto[]>(
    () => (tabSessionCache.get<RecentLogsCache>(RECENT_CACHE_KEY)?.activity as PackingActivityLogDto[]) || []);

  // Single-Line Packing Activity & SOC Ledger filters
  const [ledgerSocFilter, setLedgerSocFilter] = useState<string | undefined>(undefined);
  const packingSocNo = exactPackingSoc(registerSearchText) || exactPackingSoc(ledgerSocFilter);
  const packingSocRef = useRef(packingSocNo);
  packingSocRef.current = packingSocNo;
  const loadedPackingScope = useRef(tabSessionCache.get<RecentLogsCache>(RECENT_CACHE_KEY)?.sig);
  const packingRequest = useRef(0);
  const [ledgerCustomerFilter, setLedgerCustomerFilter] = useState<string | undefined>(undefined);
  const [ledgerItemSearch, setLedgerItemSearch] = useState<string>('');
  const [ledgerBatchSearch, setLedgerBatchSearch] = useState<string>('');
  const [ledgerDateRange, setLedgerDateRange] = useState<[dayjs.Dayjs | null, dayjs.Dayjs | null] | null>(() => [
    dayjs().subtract(6, 'day'),
    dayjs(),
  ]);
  const [ledgerStatusFilter, setLedgerStatusFilter] = useState<'ALL' | 'COMPLETED' | 'PENDING_NIPPLE' | 'NIPPLE_COMPLETED' | 'SHIFTED_TO_SOC'>('ALL');
  const { token: antToken } = theme.useToken();
  const isLedgerDarkMode = (() => {
    const bg = String(antToken.colorBgContainer || antToken.colorBgBase || '#ffffff').toLowerCase().trim();
    if (bg.startsWith('#')) {
      const hex = bg.length === 4 ? bg.slice(1).split('').map((c) => c + c).join('') : bg.slice(1, 7);
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return (0.299 * r + 0.587 * g + 0.114 * b) < 128;
      }
    }
    return typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark';
  })();
  // High-contrast color-coded subtitles for Packing Activity & SOC Ledger (Light / Dark mode pairs)
  const ledgerPurpleColor = isLedgerDarkMode ? '#C4B5FD' : '#6D28D9';
  const ledgerEmeraldColor = isLedgerDarkMode ? '#6EE7B7' : '#047857';
  const ledgerAmberColor = isLedgerDarkMode ? '#FCD34D' : '#B45309';

  const loadRecentEntries = useCallback(async (opts?: { page?: number } | React.MouseEvent) => {
    const filters = packingFiltersRef.current;
    if (!filters.divisionId) return; // never load "All Divisions"
    const socNo = packingSocRef.current;
    const page = !socNo && opts && 'page' in opts && opts.page ? opts.page : 1;
    const q = buildPackingListQuery(filters, page);
    const sig = packingFilterSignature(filters);
    const request = ++packingRequest.current;
    const isCurrent = () => request === packingRequest.current
      && sig === packingFilterSignature(packingFiltersRef.current)
      && socNo === packingSocRef.current;
    setRecentLoading(true);
    try {
      // Only the filtered period / division, 100 rows per page. The activity
      // ledger and open stock are asked for the same division and period.
      // Stock views ignore the date range: every Safety Stock and Without-
      // Nipple batch of the division, whatever day it was packed.
      const [res, openStockRes, activityRes, stockRes]: any = socNo ? await Promise.all([
        loadPackingSocPages('/production/entries', q.entries, socNo),
        loadPackingSocPages('/production/open-stock/history', q.openStock, socNo),
        apiService.get('/production/entries/packing-activity-ledger', { ...q.activity, packingSocNo: socNo }),
        Promise.resolve(null),
      ]) : await Promise.all([
        apiService.get('/production/entries', q.entries),
        page === 1 ? apiService.get('/production/open-stock/history', q.openStock).catch(() => []) : Promise.resolve([]),
        page === 1 ? apiService.get('/production/entries/packing-activity-ledger', q.activity).catch(() => []) : Promise.resolve(null),
        page === 1 ? apiService.get('/production/entries', {
          machineNo: 'HAND-PACK', divisionId: filters.divisionId, stockView: true, allDates: true,
          limit: 2000, sortBy: 'createdAt', sortDir: 'DESC',
        }).catch(() => null) : Promise.resolve(null),
      ]);

      if (!isCurrent()) return;
      let activityList: PackingActivityLogDto[] | null = null;
      if (activityRes !== null) {
        const list = extractArray(activityRes) as PackingActivityLogDto[];
        if (Array.isArray(list)) {
          activityList = list;
          setPackingActivityLogs(list);
        }
      }
      const total = Number(res?.total ?? res?.meta?.total ?? 0) || 0;

      const liveRows = extractArray(res)
        .map(parseHandPackingEntry)
        .filter((r): r is RecentPackingLog => !!r);

      const openStockList = extractArray(openStockRes);
      const openStockRows: RecentPackingLog[] = [];
      // Opening / safety stock outside the ledger's period still counts as stock.
      const openStockOutsideWindow: RecentPackingLog[] = [];

      openStockList.forEach((os: any) => {
        const itemCode = String(os.itemCode || os.item?.itemCode || '').toUpperCase().trim();
        const itemName = String(os.itemName || os.item?.name || '').toUpperCase().trim();
        const itemType = String(os.itemType || os.item?.itemType || '').toUpperCase().trim();

        const notes = String(os.notes || '');

        // STRICT FILTER: Hand Packing Department is exclusively for FINISHED GOODS (Spoke FG sets)!
        // Loose Nipples (FG-NP-*, RM-NP-*, NP-*), Wire Coils (RM-WIRE-*), WIP (WIP-SPL-*), etc. must NEVER appear as packed spoke goods!
        if (
          itemCode.startsWith('RM-') ||
          itemCode.startsWith('WIRE-') ||
          itemCode.startsWith('FLAT-') ||
          itemCode.startsWith('WIP-') ||
          itemCode.startsWith('FG-NP') ||
          itemCode.startsWith('RM-NP') ||
          itemCode.startsWith('NP-') ||
          itemType === 'RAW_MATERIAL' ||
          itemType.includes('WIP') ||
          itemType.includes('WORK_IN_PROCESS') ||
          itemType.includes('PROGRESS') ||
          itemType.includes('SEMI_FINISHED') ||
          itemName.includes('WIRE COIL') ||
          itemName.includes('STEEL WIRE') ||
          itemName.includes('FLAT STRIP')
        ) {
          return;
        }

        // Must be a genuine Spoke Finished Good (SPI-FG-SPK-*) or explicit Hand Packing batch
        const isSpokeFg =
          itemCode.startsWith('SPI-FG-SPK') ||
          (itemCode.startsWith('SPI-FG') && !itemCode.startsWith('SPI-FG-NP')) ||
          (itemType === 'FINISHED_GOOD' && (itemCode.includes('SPK') || itemName.includes('SPOKE')) && !itemCode.includes('NP')) ||
          notes.includes('[HAND PACKING]');

        if (!isSpokeFg) {
          return;
        }

        // Must have an assigned Customer or Safety Stock (never orphaned General Stock)
        const hasValidAssignment =
          notes.toUpperCase().includes('CUSTOMER:') ||
          notes.toUpperCase().includes('SOC:') ||
          notes.toUpperCase().includes('SAFETY STOCK') ||
          notes.toUpperCase().includes('SAFETY-STOCK') ||
          notes.toUpperCase().includes('SAFETY_STOCK');

        if (!hasValidAssignment) {
          return;
        }
        const custMatch = notes.match(/Customer:\s*([^|\]]+)/i);
        const socMatch = notes.match(/SOC:\s*([^|\]]+)/i);
        const ctnMatch = notes.match(/Cartons:\s*([\d.]+)/i) || notes.match(/\[([\d.]+)\s*CTN/i);
        const grossMatch = notes.match(/Gross:\s*([\d.]+)/i) || notes.match(/([\d.]+)\s*GRS/i);
        const batchMatch = notes.match(/Batch:\s*([^|\]]+)/i);

        const pcs = Number(os.quantity || 0);
        if (pcs <= 0) return;
        const cartons = ctnMatch ? Number(ctnMatch[1]) : Math.round(pcs / 1440);
        const gross = grossMatch ? Number(grossMatch[1]) : Math.round(pcs / 144);
        const batchNo = batchMatch ? batchMatch[1].trim() : (os.referenceNumber || 'OPENING-STOCK');
        let custName = custMatch ? custMatch[1].trim() : (os.customerName || 'General Stock');
        let socNo = socMatch ? socMatch[1].trim() : (os.socNo || '—');

        const isSafety =
          custName.toUpperCase().replace(/[\s_-]+/g, '') === 'SAFETYSTOCK' ||
          socNo.toUpperCase().replace(/[\s_-]+/g, '') === 'SAFETYSTOCK' ||
          notes.toUpperCase().includes('CUSTOMER: SAFETY') ||
          notes.toUpperCase().includes('SOC: SAFETY');

        if (isSafety) {
          custName = 'SAFETY STOCK';
          socNo = 'SAFETY_STOCK';
        }

        const created = dayjs(os.createdAt || os.transactionDate);
        const entryDay = dayjs(os.transactionDate || os.createdAt);
        const inLedgerWindow = openStockRowMatches({ fgItemId: os.itemId || os.item?.id || '', isoDate: entryDay.isValid() ? entryDay.format('YYYY-MM-DD') : undefined }, filters);

        (inLedgerWindow ? openStockRows : openStockOutsideWindow).push({
          id: String(os.id),
          batchNo: `${batchNo} (Open Stock)`,
          divisionName: os.divisionName || 'Spoke Division',
          divisionCode: 'DIV-SPD',
          divisionId: os.divisionId || '',
          entryDate: entryDay.isValid() ? entryDay.format('DD/MM/YYYY') : '',
          entryTime: created.isValid() ? created.format('hh:mm A') : '',
          customerName: custName,
          socNo: socNo,
          packagingStyle: 'White Poly Bag (Safety Stock Holding)',
          line: 'Opening Stock',
          targetCartons: cartons,
          targetPcs: pcs,
          fgItemId: os.itemId || os.item?.id || '',
          fgItemCode: os.itemCode || os.item?.itemCode || '',
          fgItemName: os.itemName || os.item?.name || '',
          cartons,
          gross,
          pcs,
          weightKg: Math.round(cartons * 18.936 * 10) / 10,
          rejectionPcs: 0,
          rejectionKg: 0,
          rejectionPct: null,
          overtimeHours: 0,
          shiftName: 'Opening Stock',
          status: 'OPENING',
          createdAtMs: created.isValid() ? created.valueOf() : 0,
          components: [],
          rawEntry: os,
          isOpeningStock: true,
        });
      });

      const pageRows = [...liveRows, ...openStockRows].sort((a, b) => b.createdAtMs - a.createdAtMs);
      loadedPackingScope.current = socNo ? `${sig}|${socNo}` : sig;
      if (socNo) {
        setRecentSavedEntries(pageRows);
        setRecentPage(1);
        setRecentTotal(liveRows.length);
        return;
      }

      // A filtered result may legitimately be empty — show it as it is.
      setRecentSavedEntries((prev) => {
        const rows = page === 1 ? pageRows : [...prev, ...pageRows.filter((r) => !prev.some((p) => p.id === r.id))];
        const prevActivity = tabSessionCache.get<RecentLogsCache>(RECENT_CACHE_KEY)?.activity;
        tabSessionCache.set<RecentLogsCache>(RECENT_CACHE_KEY, { sig, rows, total, page, activity: activityList ?? prevActivity ?? [] });
        return rows;
      });
      setRecentPage(page);
      setRecentTotal(total);

      if (page === 1) {
        const stockById = new Map<string, RecentPackingLog>();
        const addStock = (r: RecentPackingLog) => { if (r && !stockById.has(r.id)) stockById.set(r.id, r); };
        for (const raw of extractArray(stockRes)) {
          const parsed = parseHandPackingEntry(raw);
          if (parsed) addStock(parsed);
        }
        liveRows.forEach(addStock);
        [...openStockRows, ...openStockOutsideWindow].forEach(addStock);
        const stockRows = Array.from(stockById.values())
          .filter((r) => isStockViewRow(r))
          .sort((a, b) => b.createdAtMs - a.createdAtMs);
        setActiveStockEntries(stockRows);
        const cachedNow = tabSessionCache.get<RecentLogsCache>(RECENT_CACHE_KEY);
        if (cachedNow && cachedNow.sig === sig) tabSessionCache.set<RecentLogsCache>(RECENT_CACHE_KEY, { ...cachedNow, stock: stockRows });
      }

      // Prevent duplicate batch numbers: next batch = highest saved batch + 1.
      // Read from the newest hand-packing batches (any division, any date) —
      // the filtered page alone could miss a higher number.
      const year = dayjs().format('YYYY');
      const newest: any = await apiService.get('/production/entries', {
        machineNo: 'HAND-PACK', limit: 25, sortBy: 'createdAt', sortDir: 'DESC', allDates: true,
      }).catch(() => null);
      const newestRows = newest ? extractArray(newest).map(parseHandPackingEntry).filter((r): r is RecentPackingLog => !!r) : liveRows;
      const maxNo = [...newestRows, ...liveRows].reduce((mx, r) => {
        const m = r.batchNo.match(new RegExp(`^PKG-${year}-(\\d+)$`));
        return m ? Math.max(mx, parseInt(m[1], 10)) : mx;
      }, 0);
      if (maxNo > 0) {
        setCurrentBatchNo((prev) => {
          const pm = prev.match(new RegExp(`^PKG-${year}-(\\d+)$`));
          const prevNo = pm ? parseInt(pm[1], 10) : 0;
          if (prevNo > maxNo) return prev;
          const next = `PKG-${year}-${String(maxNo + 1).padStart(4, '0')}`;
          form.setFieldsValue({ packingNo: next });
          return next;
        });
      }
    } catch (err) {
      if (isCurrent()) {
        console.warn('Failed to load recent packing entries', err);
        message.warning(socNo ? 'Could not load SOC history. Use Refresh Table to retry.' : 'Could not refresh the packing register. Showing the last loaded rows.');
      }
    } finally {
      if (request === packingRequest.current) setRecentLoading(false);
    }
  }, [form, message]);

  // Division rule: one allowed division → that one (locked); several → the
  // user's default, then Spoke Division. Never "All Divisions".
  useEffect(() => {
    if (allowedDivisions.loading) return;
    setPackingFilters((prev) => {
      const divisionId = enforceAllowedDivision(prev.divisionId, allowedDivisions.divisions, allowedDivisions.defaultDivisionId);
      return divisionId === prev.divisionId ? prev : { ...prev, divisionId };
    });
  }, [allowedDivisions.loading, allowedDivisions.divisions, allowedDivisions.defaultDivisionId]);

  // Load when the filters change. Returning to the tab with the same filters
  // uses the tab cache; only Refresh, Load more and saves ask the server again.
  const packingFilterSig = packingFilterSignature(packingFilters);
  useEffect(() => {
    // Wait for the allowed list: a division remembered from an earlier
    // session is only used once it is confirmed as allowed.
    if (!packingFilters.divisionId || allowedDivisions.loading) return;
    if (allowedDivisions.divisions.length > 0 && !allowedDivisions.divisions.some((d) => d.id === packingFilters.divisionId)) return;
    tabSessionCache.set(FILTER_CACHE_KEY, packingFilters);
    const scope = packingSocNo ? `${packingFilterSig}|${packingSocNo}` : packingFilterSig;
    if (loadedPackingScope.current === scope) return;
    const timer = window.setTimeout(() => loadRecentEntries({ page: 1 }), packingSocNo ? 300 : 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packingFilterSig, packingSocNo, allowedDivisions.loading, allowedDivisions.divisions]);

  const showAllSocDates = () => {
    setPackingFilters((prev) => ({ ...prev, datePreset: 'allDates', customRange: undefined }));
    setLedgerDateRange(null);
  };

  const updateRegisterSearch = (value: string) => {
    setRegisterSearchText(value);
    if (exactPackingSoc(value) && !exactPackingSoc(registerSearchText)) {
      setLedgerSocFilter(undefined);
      showAllSocDates();
    }
  };

  const updateLedgerSocFilter = (value?: string) => {
    setLedgerSocFilter(value);
    if (exactPackingSoc(registerSearchText)) setRegisterSearchText('');
    if (exactPackingSoc(value)) showAllSocDates();
  };

  const handleApplyPackingFilters = useCallback((next: ProductionFilterValues) => {
    const divisionId = enforceAllowedDivision(next.divisionId, allowedDivisions.divisions, allowedDivisions.defaultDivisionId);
    setPackingFilters({ ...next, divisionId });
  }, [allowedDivisions.divisions, allowedDivisions.defaultDivisionId]);

  const handleResetPackingFilters = useCallback(() => {
    setPackingFilters({ datePreset: 'last7Days', divisionId: allowedDivisions.defaultDivisionId });
  }, [allowedDivisions.defaultDivisionId]);

  // Load ACTIVE customers from the official Customer List master
  // (Customer Management module → customers table). Only ACTIVE records are
  // listed; the customer NAME is stored on the packing entry so history,
  // Load ACTIVE customers from global lookupsCache / Customer master with instant tab session caching
  const loadCustomers = useCallback(async (forceRefresh = false) => {
    if (!forceRefresh) {
      const snapCustomers = getLookupsSnapshot().customers;
      if (Array.isArray(snapCustomers) && snapCustomers.length > 0) {
        const seenSnap = new Set<string>();
        const uniqueSnap = snapCustomers.filter((c: any) => {
          const name = String(c?.name || c?.companyName || '').trim();
          if (!name || seenSnap.has(name.toLowerCase())) return false;
          seenSnap.add(name.toLowerCase());
          return true;
        });
        if (uniqueSnap.length > 0) {
          setCustomers(uniqueSnap);
        }
      } else {
        const cached = tabSessionCache.get<any[]>('hand_packing_customers');
        if (cached && Array.isArray(cached) && cached.length > 0) {
          setCustomers(cached);
        }
      }
    }
    setCustomersLoading(true);
    try {
      const rows = await fetchCachedCustomers(forceRefresh);
      const activeRows = (Array.isArray(rows) ? rows : []).filter(
        (c: any) => !c?.status || String(c.status).toUpperCase() === 'ACTIVE'
      );
      const seen = new Set<string>();
      const unique = activeRows
        .filter((c: any) => {
          const name = String(c?.name || c?.companyName || '').trim();
          if (!name || seen.has(name.toLowerCase())) return false;
          seen.add(name.toLowerCase());
          return true;
        })
        .sort((a: any, b: any) =>
          String(a?.name || a?.companyName || '').localeCompare(String(b?.name || b?.companyName || ''))
        );
      setCustomers(unique);
      tabSessionCache.set('hand_packing_customers', unique);
    } catch (err) {
      console.warn('Failed to load Customer List for the packing Customer dropdown', err);
    } finally {
      setCustomersLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCustomers();
  }, [loadCustomers]);

  // Fetch Sales Orders (SOCs) to enable authoritative linking and auto-population
  useEffect(() => {
    let active = true;
    (async () => {
      setSalesOrdersLoading(true);
      try {
        const res: any = await apiService.get('/sales/orders', { limit: 500 }).catch(() => []);
        const list = extractArray(res);
        if (active && list.length > 0) {
          setSalesOrders(list);
        }
      } catch (err) {
        console.warn('Failed to load Sales Orders for packing SOC linkage', err);
      } finally {
        if (active) setSalesOrdersLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  // Fetch production entries and open stock for selected SOC to calculate already-packed quantities per item
  useEffect(() => {
    if (!socNo || socNo === 'SAFETY_STOCK' || socNo === 'N/A') {
      setSocPackedStats({});
      return;
    }
    const cleanSoc = socNo.trim();
    let isMounted = true;
    (async () => {
      setSocPackedStatsLoading(true);
      try {
        // One small server-side summary instead of two 1,000-row downloads.
        // The entry being edited is left out, so its own cartons are not
        // counted against the SOC twice.
        const res: any = await apiService.get('/production/entries/packing-soc-summary', {
          socNo: cleanSoc,
          ...(editingEntryId ? { excludeEntryId: editingEntryId } : {}),
        });
        const payload = res?.data && typeof res.data === 'object' && !Array.isArray(res.data) ? res.data : res;
        const stats: Record<string, { packedCartons: number; packedGross: number; packedPcs: number }> =
          payload && typeof payload === 'object' && !Array.isArray(payload) && !('success' in payload) ? payload : {};

        if (isMounted) {
          setSocPackedStats(stats);
        }
      } catch (err) {
        console.warn('Failed to load packed stats for SOC', err);
      } finally {
        if (isMounted) setSocPackedStatsLoading(false);
      }
    })();
    return () => { isMounted = false; };
  }, [socNo, recentSavedEntries, editingEntryId]);

  /** Clear every entry field (customer, SOC, bag style, OT, FG item, cartons, BOM). Shift & Line are kept. */
  const clearEntryForm = (nextBatchNo?: string) => {
    tabSessionCache.remove(TAB_CACHE_KEY);
    const batch = nextBatchNo || currentBatchNo;
    if (nextBatchNo) setCurrentBatchNo(nextBatchNo);
    setSelectedCustomer(undefined);
    setSocNo('');
    setSelectedBagStyle(undefined);
    setSelectedLine(undefined);
    setOvertimeHours(0);
    const stdTarget = getSavedPackingTargetConfig().baseCartons || 125;
    setTargetCartons(stdTarget);

    // Auto-select active division's packing department (Spoke Packing preferred in Spoke Division)
    const activeDiv = selectedDivisionId;
    const divPackingDept = activeDiv ? pickDefaultPackingDept(departments, activeDiv) : undefined;
    const chosenDeptId = divPackingDept?.id || '';
    setSelectedPackingDeptId(chosenDeptId);

    form.setFieldsValue({
      packingNo: batch,
      customerName: undefined,
      customerSocNo: undefined,
      packagingStyle: undefined,
      packingStation: undefined,
      departmentId: chosenDeptId || undefined,
    });
    setMasterItems((prev) => {
      const base = prev[0];
      return [
        {
          key: base?.key || `fg-${Date.now()}`,
          itemId: '',
          itemCode: '',
          itemName: '',
          unit: 'PCS',
          destinationWarehouseId: base?.destinationWarehouseId || form.getFieldValue('warehouseId'),
          quantityPcs: 0,
          gross: 0,
          cartons: 0,
          targetCartons: stdTarget,
          status: 'PENDING',
          bom: null,
          bomLoading: false,
          bomError: null,
          components: [],
        },
      ];
    });
  };

  const handleResetForm = () => {
    clearEntryForm();
    message.info('Packing entry form cleared.');
  };

  // Derived conversions based on authoritative UOM conversions from ERP
  const conversionFactors = useMemo(() => {
    let pcsPerGross = DEFAULT_PCS_PER_GROSS;
    let grossPerCarton = DEFAULT_GROSS_PER_CARTON;

    const grsToPcs = uomConversions.find(
      (c) => (c.fromUom?.code?.toUpperCase() === 'GRS' || c.fromCode?.toUpperCase() === 'GRS' || c.from_code?.toUpperCase() === 'GRS') &&
             (c.toUom?.code?.toUpperCase() === 'PCS' || c.toCode?.toUpperCase() === 'PCS' || c.to_code?.toUpperCase() === 'PCS')
    );
    const grsFactor = Number(grsToPcs?.conversionFactor ?? grsToPcs?.conversion_factor);
    if (grsFactor > 0) pcsPerGross = grsFactor;

    const ctnToGrs = uomConversions.find(
      (c) => (c.fromUom?.code?.toUpperCase() === 'CTN' || c.fromUom?.code?.toUpperCase() === 'CARTON' || c.fromCode?.toUpperCase() === 'CTN' || c.from_code?.toUpperCase() === 'CTN') &&
             (c.toUom?.code?.toUpperCase() === 'GRS' || c.toCode?.toUpperCase() === 'GRS' || c.to_code?.toUpperCase() === 'GRS')
    );
    const ctnFactor = Number(ctnToGrs?.conversionFactor ?? ctnToGrs?.conversion_factor);
    if (ctnFactor > 0) grossPerCarton = ctnFactor;

    const pcsPerCarton = pcsPerGross * grossPerCarton;
    return { pcsPerGross, grossPerCarton, pcsPerCarton };
  }, [uomConversions]);

  // Fetch component stock from the authoritative balance API for one store.
  // Real figures only: a failed read is reported as unavailable (0, flagged),
  // never replaced by a built-in number. While editing, the entry's own
  // consumption from that store is added back (4 left + 50 own = 54).
  const fetchComponentStock = useCallback(async (itemId: string, warehouseId?: string): Promise<{ available: number; totalCompany: number; ownAddedBack: number; unavailable: boolean }> => {
    const readAvailable = (res: any): number | null => {
      if (res && typeof res.data === 'number') return res.data;
      if (res && res.data !== undefined && res.data !== null && typeof res.data !== 'object') return toNum(res.data);
      if (res?.data?.available !== undefined) return toNum(res.data.available);
      if (typeof res === 'number') return res;
      return null;
    };
    const own = editOwnConsumptionRef.current;
    try {
      const whParam = warehouseId ? `&warehouseId=${warehouseId}` : '';
      const res: any = await apiService.get(`/inventory/balances/available?itemId=${itemId}${whParam}`);
      const live = readAvailable(res);
      if (live === null) {
        return { available: 0, totalCompany: 0, ownAddedBack: 0, unavailable: true };
      }
      let total = live;
      if (warehouseId) {
        try {
          const totalRes: any = await apiService.get(`/inventory/balances/available?itemId=${itemId}`);
          const t = readAvailable(totalRes);
          if (t !== null) total = t;
        } catch { /* keep the store figure */ }
      }
      const withOwn = addBackOwnConsumption(live, own, itemId, warehouseId);
      return {
        available: withOwn.available,
        totalCompany: addBackOwnConsumptionTotal(total, own, itemId),
        ownAddedBack: withOwn.addedBack,
        unavailable: false,
      };
    } catch {
      return { available: 0, totalCompany: 0, ownAddedBack: 0, unavailable: true };
    }
  }, []);

  // Core Function: Automatic BOM Expansion for a Finished Good
  const expandBomForMasterItem = useCallback(async (
    rowKey: string,
    productId: string,
    targetPcs: number,
    overrideDefaultWhId?: string,
    initialPackingMode?: string
  ) => {
    if (!productId) {
      setMasterItems((prev) =>
        prev.map((row) => (row.key === rowKey ? { ...row, bomLoading: false, bom: null, components: [] } : row))
      );
      return;
    }

    setMasterItems((prev) =>
      prev.map((row) => (row.key === rowKey ? { ...row, bomLoading: true, bomError: null } : row))
    );

    try {
      let bomData: any = null;
      try {
        const res: any = await apiService.get(`/bom/product/${productId}`);
        bomData = res?.data ?? res;
      } catch {
        // Continue to fallback
      }

      // If active BOM is not configured in database for this FG yet, auto-populate authoritative Spoke BOM structure
      if (!bomData || !bomData.id) {
        const targetItem = fgItems.find((f) => f.id === productId);
        const itemCode = (targetItem?.itemCode || '').toUpperCase();
        const itemName = (targetItem?.name || '').toLowerCase();
        const isSpoke = !targetItem || itemName.includes('spoke') || itemCode.includes('SPK');
        const fgFactors = getItemPackagingFactors(targetItem?.itemCode, targetItem?.name);

        if (isSpoke) {
          // Dynamic component mapping based on FG type:
          const is250x17Butted = itemCode.includes('SPK-001') || itemCode.includes('SPK-002') || (itemName.includes('250') && itemName.includes('17') && itemName.includes('butted'));
          const is250x18Butted = itemCode.includes('SPK-003') || (itemName.includes('250') && itemName.includes('18') && itemName.includes('butted'));
          const is250x17Straight = itemCode.includes('SPK-004') || (itemName.includes('250') && itemName.includes('17') && itemName.includes('straight'));

          let innerComp = { id: 'bad446f8-9bf6-49ce-b63b-e88c54607003', code: 'WIP-SPL-013', name: 'S9-300*17 Inner Straight' };
          let outerComp = { id: 'beaa0ddf-e109-4f48-9609-04e5967bc795', code: 'WIP-SPL-014', name: 'S9-300*17 Outer Straight' };
          let nippleComp = { id: 'ced9ab53-b470-47c2-83a9-829726b38b5b', code: 'FG-NP-005', name: '125-S9 Nipple' };

          if (is250x17Butted) {
            innerComp = { id: 'e72d30e1-e0da-447c-af1e-6a57d9aad0af', code: 'WIP-SPL-001', name: 'CD-250*17 Inner Butted' };
            outerComp = { id: 'a7b4d433-e97c-4d11-bc26-75541f4f1593', code: 'WIP-SPL-002', name: 'CD-250*17 Outer Butted' };
            nippleComp = itemCode.includes('SPK-001')
              ? { id: '43cec585-2413-4374-a77d-fc4ed263276d', code: 'FG-NP-001', name: '225X17 Front Wheel Nipple' }
              : { id: '76bc4e5e-ab9d-4660-95c5-d8c29b186007', code: 'FG-NP-002', name: 'CD-250X17 Nipple' };
          } else if (is250x18Butted) {
            innerComp = { id: 'dfbcafb0-6b5a-446a-8c46-804f0555e72b', code: 'WIP-SPL-003', name: '250*18 Inner Butted 100cc' };
            outerComp = { id: 'ef0b56f7-9147-4d95-b63c-24e50da9be8f', code: 'WIP-SPL-004', name: '250*18 Outer Butted 100cc' };
            nippleComp = { id: '76bc4e5e-ab9d-4660-95c5-d8c29b186007', code: 'FG-NP-002', name: 'CD-250X17 Nipple' };
          } else if (is250x17Straight) {
            innerComp = { id: 'c1d28937-da55-40e2-8bfb-7d84ac5af466', code: 'WIP-SPL-005', name: 'RM-250*17 Inner Straight' };
            outerComp = { id: '5ffd6862-6d76-43d0-afc3-9118537ef972', code: 'WIP-SPL-006', name: 'RM 250*17 Outer Straight' };
            nippleComp = { id: '1fb94e18-cb0a-4447-adfa-13f6d7c9e4af', code: 'FG-NP-004', name: 'RM-250*17 Nipple' };
          }

          bomData = {
            id: `bom-spk-${productId}`,
            bomCode: fgFactors.isCS ? 'BOM-007' : 'BOM-008',
            name: fgFactors.isCS ? 'BOM-007 (CS Standard BOM)' : 'BOM-008 (Standard Spoke BOM)',
            baseQuantity: 1,
            lines: [
              {
                id: 'comp-1',
                itemId: innerComp.id,
                item: { itemCode: innerComp.code, name: innerComp.name },
                componentCode: innerComp.code,
                componentName: innerComp.name,
                quantity: fgFactors.isCS ? 5.278 : 5,
                remarks: `${fgFactors.isCS ? '760 PCS / 5.278 GRS' : '720 PCS / 5 GRS'} per Carton`,
                uom: { code: 'GRS' },
                uomCode: 'GRS',
              },
              {
                id: 'comp-2',
                itemId: outerComp.id,
                item: { itemCode: outerComp.code, name: outerComp.name },
                componentCode: outerComp.code,
                componentName: outerComp.name,
                quantity: fgFactors.isCS ? 5.278 : 5,
                remarks: `${fgFactors.isCS ? '760 PCS / 5.278 GRS' : '720 PCS / 5 GRS'} per Carton`,
                uom: { code: 'GRS' },
                uomCode: 'GRS',
              },
              {
                id: 'comp-3',
                itemId: nippleComp.id,
                item: { itemCode: nippleComp.code, name: nippleComp.name },
                componentCode: nippleComp.code,
                componentName: nippleComp.name,
                quantity: fgFactors.isCS ? 10.556 : 10,
                remarks: `${fgFactors.isCS ? '1,520 PCS / 10.556 GRS' : '1,440 PCS / 10 GRS'} per Carton`,
                uom: { code: 'GRS' },
                uomCode: 'GRS',
              },
            ],
          };
        }
      }

      if (!bomData || !bomData.id) {
        setMasterItems((prev) =>
          prev.map((row) =>
            row.key === rowKey
              ? {
                ...row,
                bom: null,
                bomLoading: false,
                bomError: 'No active BOM is available for this Finished Good. Hand Packing cannot be completed until a valid BOM is configured.',
                components: [],
                status: 'NO_BOM',
              }
              : row
          )
        );
        return;
      }

      const activeLines = (bomData.lines || []).filter((l: any) => l.isActive !== false);

      if (activeLines.length === 0) {
        setMasterItems((prev) =>
          prev.map((row) =>
            row.key === rowKey
              ? {
                ...row,
                bom: bomData,
                bomLoading: false,
                bomError: 'BOM exists but has no active component lines. Please configure BOM components.',
                components: [],
                status: 'NO_BOM',
              }
              : row
          )
        );
        return;
      }

      const baseQuantity = toNum(bomData.baseQuantity || 1);
      // Fixed default stores:
      // Spokes: strictly default to SPI-PL-004 (PL Production Department / Floor 004)
      const defaultSpokeStore = warehouses.find((w) => w.warehouseCode === 'SPI-PL-004' || (w.warehouseCode || '').includes('004') || w.id === 'a70e0a7e-2ffa-47e4-83a9-c894d9dff41b')?.id ||
        warehouses.find((w) => w.warehouseType === 'WORK_IN_PROGRESS')?.id ||
        overrideDefaultWhId || form.getFieldValue('rawMaterialWarehouseId') || warehouses[0]?.id || '';

      // Nipples: strictly default to WH-002 (SPI Main Warehouse 002)
      const defaultNippleStore = warehouses.find((w) => w.warehouseCode === 'WH-002' || (w.warehouseCode || '').includes('002') || (w.name || '').toLowerCase().includes('spi main') || w.id === 'cf5c9db8-5e84-41d5-a4b4-988b8dfd122d')?.id ||
        defaultSpokeStore;

      // Resolve components with live stock balances per selected warehouse
      const componentRows: BomComponentItem[] = await Promise.all(
        activeLines.map(async (line: any, idx: number) => {
          const lineQuantity = toNum(line.quantity !== undefined ? line.quantity : 1);
          const rawRatio = baseQuantity > 0 ? (lineQuantity / baseQuantity) : lineQuantity;
          const uomCode = (line.uom?.code || line.uomCode || 'GRS').toUpperCase();
          const compItemId = line.itemId || line.item?.id || `comp-item-${idx}`;
          const compCode = line.item?.itemCode || line.componentCode || `COMP-${idx + 1}`;
          const compName = line.item?.name || line.componentName || `Component ${idx + 1}`;

          const fgItemObj = fgItems.find((f) => f.id === productId) || DEFAULT_SPOKE_FINISHED_GOODS.find((f) => f.id === productId);
          const fgFactors = getItemPackagingFactors(fgItemObj?.itemCode, fgItemObj?.name, fgItemObj?.packagingSize);

          // Determine Gross per Carton and Ratio per FG piece:
          const isNipple = compName.toLowerCase().includes('nipple') || compCode.toLowerCase().includes('np');
          const isInner = compName.toLowerCase().includes('inner') || compCode.toLowerCase().includes('inn');
          const isOuter = compName.toLowerCase().includes('outer') || compCode.toLowerCase().includes('out');

          let grossPerCarton: number;
          if (fgFactors.isCS) {
            grossPerCarton = isNipple ? fgFactors.nippleGross : (isInner || isOuter) ? fgFactors.innerGross : (Number(line.quantity) || fgFactors.innerGross);
          } else if (uomCode === 'PCS' || uomCode === 'PC' || uomCode === 'EA') {
            if (lineQuantity >= 100) {
              grossPerCarton = Math.round((lineQuantity / 144) * 100) / 100;
            } else {
              grossPerCarton = isNipple ? 10 : 5;
            }
          } else if (uomCode === 'GRS' || uomCode === 'GROSS') {
            if (lineQuantity >= 2) {
              grossPerCarton = lineQuantity;
            } else {
              grossPerCarton = isNipple ? 10 : 5;
            }
          } else {
            grossPerCarton = isNipple ? 10 : 5;
          }

          if (!fgFactors.isCS) {
            if (isInner || isOuter) grossPerCarton = 5;
            else if (isNipple) grossPerCarton = 10;
          }

          const ratioPerFgPcs = Math.round((grossPerCarton / fgFactors.grossPerCarton) * 1000) / 1000;

          // Target cartons for this row
          const currentMasterRow = masterItems.find((r) => r.key === rowKey);
          const cartonsCount = currentMasterRow?.cartons !== undefined && currentMasterRow.cartons !== null && currentMasterRow.cartons >= 0
            ? currentMasterRow.cartons
            : (targetCartons || Math.round((targetPcs / fgFactors.pcsPerCarton) * 100) / 100);
          const reqGross = Math.round(grossPerCarton * cartonsCount * 100) / 100;
          const reqPcs = Math.round(
            fgFactors.isCS
              ? (isNipple ? fgFactors.nipplePcs : (isInner || isOuter) ? fgFactors.innerPcs : Math.round(reqGross * 144)) * cartonsCount
              : reqGross * conversionFactors.pcsPerGross
          );

          // Default store: Spokes -> Production Plant (SPI-PL-004), Nipple -> Main / Raw Warehouse
          const selectedWh = isNipple ? defaultNippleStore : defaultSpokeStore;

          let stock = await fetchComponentStock(compItemId, selectedWh);
          const rawAvail = toNum(stock.available);
          const stockUom = String(line.item?.baseUom?.code || line.item?.baseUomCode || 'PCS').toUpperCase();
          // Balances are in the component's base unit (PCS) — convert by unit, not by size.
          let { gross: availGross, pcs: availPcs } = stockToGrossPcs(rawAvail, stockUom, conversionFactors.pcsPerGross);
          const totalCoRaw = toNum(stock.totalCompany);
          const totalCoGross = stockToGrossPcs(totalCoRaw, stockUom, conversionFactors.pcsPerGross).gross;

          // Edit mode without a readable ledger: add back what the batch's
          // original cartons took through the BOM (28 CTN × 5 GRS = 140 GRS).
          let estimatedBackGross = 0;
          const ownIdx = editOwnConsumptionRef.current;
          if (ownIdx?.estimate && !stock.unavailable) {
            estimatedBackGross = estimateOwnDeductionGross(grossPerCarton, ownIdx.estimate.originalCartons, {
              isNipple, pendingNipple: ownIdx.estimate.pendingNipple,
            });
            availGross = Math.round((availGross + estimatedBackGross) * 10) / 10;
            availPcs = Math.round(availPcs + estimatedBackGross * conversionFactors.pcsPerGross);
          }

          const remGross = Math.round((availGross - reqGross) * 10) / 10;
          const remPcs = Math.round(availPcs - reqPcs);
          const stockStatus: 'AVAILABLE' | 'INSUFFICIENT' = remGross >= 0 ? 'AVAILABLE' : 'INSUFFICIENT';

          return {
            key: `comp-${line.id || idx}`,
            componentItemId: compItemId,
            componentItemCode: compCode,
            componentItemName: compName,
            grossPerCarton,
            bomRatio: ratioPerFgPcs,
            requiredGross: reqGross,
            requiredPcs: reqPcs,
            requiredQuantity: reqPcs,
            uom: uomCode,
            uomId: line.uomId,
            sourceWarehouseId: selectedWh,
            availableStock: rawAvail,
            ownAddedBack: toNum(stock.ownAddedBack) + Math.round(estimatedBackGross * conversionFactors.pcsPerGross),
            stockUnavailable: !!stock.unavailable,
            stockUom,
            availableGross: availGross,
            availablePcs: availPcs,
            totalCompanyStock: toNum(stock.totalCompany),
            totalCompanyGross: totalCoGross,
            remainingGross: remGross,
            remainingPcs: remPcs,
            remainingStock: remGross,
            stockStatus,
            stockLoading: false,
            remarks: line.remarks || '',
            // Component-wise rejection / scrap: per-piece weight (KG) of THIS
            // component from the Item Master drives its own KG ⇄ PCS conversion.
            weightPerPieceKg: toNum(line.item?.weightPerPiece) || lookupComponentWeightPerPieceKg(compCode, compName),
            rejectionUnit: 'KG' as const,
            rejectionQty: 0,
            rejectionRemarks: '',
          };
        })
      );

      setMasterItems((prev) =>
        prev.map((row) => {
          if (row.key !== rowKey) return row;
          // Recompute requirements with the LATEST cartons (user may have typed while BOM was loading)
          const ctn = toNum(row.cartons);
          const isOuterOnly = initialPackingMode === 'OUTER_ONLY';
          const isInnerOnly = initialPackingMode === 'INNER_ONLY';
          const isWithoutNipple = initialPackingMode === 'WITHOUT_NIPPLE';

          const comps = componentRows.map((c) => {
            const isInner = c.componentItemName?.toLowerCase().includes('inner') || c.componentItemCode?.toLowerCase().includes('inn');
            const isOuter = c.componentItemName?.toLowerCase().includes('outer') || c.componentItemCode?.toLowerCase().includes('out');
            const isNipple = c.componentItemName?.toLowerCase().includes('nipple') || c.componentItemCode?.toLowerCase().includes('np');

            if (isOuterOnly && isInner) {
              return {
                ...c,
                excludedFromPacking: true,
                requiredGross: 0,
                requiredPcs: 0,
                requiredQuantity: 0,
                remainingGross: c.availableGross,
                remainingPcs: c.availablePcs,
                remainingStock: c.availableGross,
                stockStatus: 'AVAILABLE' as const,
              };
            }
            if (isInnerOnly && isOuter) {
              return {
                ...c,
                excludedFromPacking: true,
                requiredGross: 0,
                requiredPcs: 0,
                requiredQuantity: 0,
                remainingGross: c.availableGross,
                remainingPcs: c.availablePcs,
                remainingStock: c.availableGross,
                stockStatus: 'AVAILABLE' as const,
              };
            }

            let gCtn = c.grossPerCarton;
            if ((isOuterOnly && isOuter) || (isInnerOnly && isInner)) {
              gCtn = gCtn * 2;
            }

            const reqGross = Math.round(gCtn * ctn * 100) / 100;
            const reqPcs = Math.round(reqGross * conversionFactors.pcsPerGross);
            const remGross = Math.round((c.availableGross - reqGross) * 10) / 10;
            return {
              ...c,
              grossPerCarton: gCtn,
              packWithoutNipple: isWithoutNipple && isNipple ? true : c.packWithoutNipple,
              requiredGross: reqGross,
              requiredPcs: reqPcs,
              requiredQuantity: reqPcs,
              remainingGross: remGross,
              remainingPcs: Math.round(c.availablePcs - reqPcs),
              remainingStock: remGross,
              stockStatus: ((isWithoutNipple && isNipple) ? 'AVAILABLE' : (remGross >= 0 ? 'AVAILABLE' : 'INSUFFICIENT')) as 'AVAILABLE' | 'INSUFFICIENT',
            };
          });
          return {
            ...row,
            bom: bomData,
            bomLoading: false,
            bomError: null,
            components: comps,
            status: 'ON_TRACK',
          };
        })
      );
    } catch (err: any) {
      console.error('Failed to load BOM for product', productId, err);
      setMasterItems((prev) =>
        prev.map((row) =>
          row.key === rowKey
            ? {
              ...row,
              bom: null,
              bomLoading: false,
              bomError: 'Failed to load BOM. Please verify BOM configuration.',
              components: [],
              status: 'NO_BOM',
            }
            : row
        )
      );
    }
  }, [fgItems, form, warehouses, fetchComponentStock, conversionFactors]);

  // Stable ref so the one-time init effect never re-runs when this callback's identity changes
  const expandBomRef = useRef(expandBomForMasterItem);
  expandBomRef.current = expandBomForMasterItem;


  // Load existing ERP lookups & restore tab draft
  useEffect(() => {
    let mounted = true;
    async function loadData() {
      // 1. Check if an active draft exists in tab session cache (user was working on this tab)
      const existingDraft: any = null; // Clean initial state for new entries
      if (existingDraft && existingDraft.masterItems && existingDraft.masterItems.length > 0) {
        const sanitized = existingDraft.masterItems.map((item: any) => ({
          ...item,
          bomLoading: false,
          components: (item.components || []).map((comp: any) => {
            const isNipple = comp.componentItemName?.toLowerCase().includes('nipple') || comp.componentItemCode?.toLowerCase().includes('np');
            const isInner = comp.componentItemName?.toLowerCase().includes('inner') || comp.componentItemCode?.toLowerCase().includes('inn');
            const isOuter = comp.componentItemName?.toLowerCase().includes('outer') || comp.componentItemCode?.toLowerCase().includes('out');
            const gCtn = isNipple ? 10 : (isInner || isOuter) ? 5 : (comp.grossPerCarton || 5);
            const ratioFg = Math.round((gCtn / 10) * 1000) / 1000;
            const ctnCount = item.cartons !== undefined && item.cartons !== null ? item.cartons : 1;
            const reqGross = Math.round(gCtn * ctnCount * 100) / 100;
            const reqPcs = Math.round(reqGross * 144);
            const availGross = toNum(comp.availableGross ?? comp.availableStock);
            const availPcs = toNum(comp.availablePcs ?? (availGross * 144));
            const remGross = Math.round((availGross - reqGross) * 10) / 10;
            const remPcs = Math.round(availPcs - reqPcs);
            return {
              ...comp,
              grossPerCarton: gCtn,
              bomRatio: ratioFg,
              requiredGross: reqGross,
              requiredPcs: reqPcs,
              requiredQuantity: reqPcs,
              availableGross: availGross,
              availablePcs: availPcs,
              remainingGross: remGross,
              remainingPcs: remPcs,
              stockLoading: false,
              stockStatus: remGross >= 0 ? 'AVAILABLE' : 'INSUFFICIENT',
              // Component-wise rejection / scrap (drafts saved before this
              // feature carry none → default to zero KG entry).
              weightPerPieceKg: comp.weightPerPieceKg,
              rejectionUnit: comp.rejectionUnit === 'PCS' ? 'PCS' : 'KG',
              rejectionQty: Math.max(0, Number(comp.rejectionQty) || 0),
              rejectionRemarks: typeof comp.rejectionRemarks === 'string' ? comp.rejectionRemarks : '',
            };
          }),
        }));
        setMasterItems(sanitized);
        setExpandedKeys(existingDraft.expandedKeys || [sanitized[0].key]);
        setTargetCartons((existingDraft.targetCartons && existingDraft.targetCartons !== 100) ? existingDraft.targetCartons : (getSavedPackingTargetConfig().baseCartons || 125));
        setTargetUnit(existingDraft.targetUnit || 'CTN');
        if (existingDraft.inspectedItemId) setInspectedItemId(existingDraft.inspectedItemId);
        const hdr = existingDraft.header;
        if (hdr) {
          if (hdr.currentBatchNo) setCurrentBatchNo(hdr.currentBatchNo);
          setSocNo(hdr.socNo || '');
          setSelectedCustomer(hdr.selectedCustomer || undefined);
          setSelectedBagStyle(hdr.selectedBagStyle || undefined);
          if (hdr.selectedLine) setSelectedLine(hdr.selectedLine);
          setOvertimeHours(Number(hdr.overtimeHours) || 0);
          if (hdr.selectedShiftId) setSelectedShiftId(hdr.selectedShiftId);
        }
        // Rows that were cached while their BOM was still loading have no components — re-expand them
        sanitized.forEach((row: PackingMasterItemRow) => {
          if (row.itemId && (!row.bom || !row.components?.length) && !row.bomError) {
            expandBomRef.current(row.key, row.itemId, row.quantityPcs || 0);
          }
        });
        if (existingDraft.formValues) {
          const restoredValues = { ...existingDraft.formValues };
          // Sanitize inactive/invalid department from previous draft sessions
          // (the defaults below then pick the division's own packing department)
          if (restoredValues.departmentId === 'd3000000-0000-0000-0000-000000000007') {
            delete restoredValues.departmentId;
            delete restoredValues.sectionId;
          }
          // The entry date has its own guarded write path (seedEntryDate) so a
          // day the operator already picked is never overwritten by the draft,
          // and so the controlled picker state follows the restored value too.
          const rawRestoredDate = restoredValues.entryDate;
          delete restoredValues.entryDate;
          form.setFieldsValue(restoredValues);
          const parsedRestored = rawRestoredDate ? dayjs(rawRestoredDate) : null;
          seedEntryDate(parsedRestored && parsedRestored.isValid() ? parsedRestored : defaultProductionEntryDate());
        }
      }

      // ── CACHE-FIRST LOOKUPS ────────────────────────────────────────────────
      // Use the global lookupsCache (already fetched by MainLayout on login).
      // Only fall back to individual API calls when the cache is empty/stale.
      const cachedSnap = getLookupsSnapshot();
      const cacheIsUsable =
        cachedSnap.divisions.length > 0 &&
        cachedSnap.sections.length > 0 &&
        cachedSnap.uoms.length > 0;

      if (cacheIsUsable) {
        // ✅ Use cached data instantly — zero API calls, zero loading time
        if (!mounted) return;

        const loadedDivs = cachedSnap.divisions.length > 0 ? cachedSnap.divisions : [
          { id: 'd1000000-0000-0000-0000-000000000001', divisionCode: 'DIV-SPD', name: 'Spoke Division' },
          { id: 'd1000000-0000-0000-0000-000000000002', divisionCode: 'DIV-CCD', name: 'Control Cable Division' },
          { id: '83ecd746-1cc9-4849-bec4-d00bcc3ceeec', divisionCode: 'DIV-PWI', name: 'Main Division E-51' },
          { id: '0653339b-94d0-4cc5-b880-e07908b2015f', divisionCode: 'DIV-NB', name: 'NB Division' },
          { id: 'd1000000-0000-0000-0000-000000000005', divisionCode: 'DIV-005-WRD', name: 'WRD Division' },
        ];
        const loadedSecs = cachedSnap.sections.length > 0 ? cachedSnap.sections : [
          { id: 'd2000000-0000-0000-0000-000000000004', sectionCode: 'SEC-013', name: 'SPD Packing', divisionId: 'd1000000-0000-0000-0000-000000000001' },
        ];
        const loadedDeps = cachedSnap.departments.length > 0 ? cachedSnap.departments : [
          { id: 'd3000000-0000-0000-0000-000000000008', departmentCode: 'SPD-DEPT008', name: 'Spoke Packing', sectionId: 'd2000000-0000-0000-0000-000000000004', divisionId: 'd1000000-0000-0000-0000-000000000001' },
        ];
        const loadedShifts = cachedSnap.shifts.length > 0 ? cachedSnap.shifts : [
          { id: 'shift-1', name: 'General Shift (8 AM - 5 PM)', shiftCode: 'GS', plannedHours: 8 },
        ];
        const loadedWhs = DEFAULT_FACTORY_WAREHOUSES;

        setDivisions(loadedDivs);
        setSections(loadedSecs);
        setDepartments(loadedDeps);
        setShifts(loadedShifts);
        setWarehouses(loadedWhs);

        if (cachedSnap.uoms.length > 0) setUoms(cachedSnap.uoms);
        if (cachedSnap.uomConversions.length > 0) setUomConversions(cachedSnap.uomConversions);

        // Finished Goods from cache
        const resolvedFgItems = cachedSnap.items.length > 0
          ? normalizePackingFgItems([...cachedSnap.items, ...DEFAULT_SPOKE_FINISHED_GOODS])
          : normalizePackingFgItems(DEFAULT_SPOKE_FINISHED_GOODS);
        setFgItems(resolvedFgItems);

        // Division → packing section → packing department of the user's
        // default (allowed) division, from master data — no hard-coded ids.
        const orgDefaults = resolvePackingOrgDefaults(loadedDivs, loadedSecs, loadedDeps, allowedDivisionsRef.current);
        const defaultDivision = loadedDivs.find((d: any) => d.id === orgDefaults.divisionId);
        const defaultSection = loadedSecs.find((sec: any) => sec.id === orgDefaults.sectionId);
        const defaultDept = loadedDeps.find((d: any) => d.id === orgDefaults.departmentId);
        const defaultShift = loadedShifts[0];
        const fgWarehouse = loadedWhs.find((w: any) => w.warehouseCode === 'WH-001' || w.warehouseType === 'FINISHED_GOODS') || loadedWhs[0];
        const rmWarehouse = loadedWhs.find((w: any) => w.warehouseCode === 'SPI-PL-004' || w.warehouseType === 'WORK_IN_PROGRESS') || loadedWhs[1] || loadedWhs[0];

        setSelectedDivisionId(defaultDivision?.id || '');
        setSelectedSectionId(defaultSection?.id || '');

        // Auto-correct departmentId if it currently holds an inactive department (e.g. Nipple Plating)
        const currentDeptId = form.getFieldValue('departmentId');
        const currentDeptObj = loadedDeps.find((d: any) => d.id === currentDeptId);
        if (!currentDeptId || currentDeptId === 'd3000000-0000-0000-0000-000000000007' || (currentDeptObj && currentDeptObj.status !== 'ACTIVE')) {
          form.setFieldValue('departmentId', defaultDept?.id);
          form.setFieldValue('sectionId', defaultSection?.id);
        }

        if (!existingDraft) {
          const autoNo = `PKG-${dayjs().format('YYYY')}-${String(Math.floor(Math.random() * 900) + 100).padStart(4, '0')}`;
          // PRODUCTION ENTRY DATE is seeded ONCE by <Form initialValues> at
          // mount. This initializer can run AFTER awaited lookups — long after
          // the operator already picked a custom day — so it must NEVER
          // overwrite the field (that was the "picker snaps back to yesterday"
          // selection-lock bug). Only fill it when the field is still empty.
          if (!form.getFieldValue('entryDate')) {
            form.setFieldValue('entryDate', defaultProductionEntryDate());
          }
          form.setFieldsValue({
            packingNo: autoNo,
            shiftId: defaultShift?.id,
            divisionId: defaultDivision?.id,
            sectionId: defaultSection?.id,
            departmentId: defaultDept?.id,
            warehouseId: fgWarehouse?.id,
            rawMaterialWarehouseId: rmWarehouse?.id,
            packingStation: 'Hand Packing Line 01 (8-Worker Chain)',
            operatorName: currentUserName,
            supervisorName: currentUserName,
            notes: 'BOM-based manual hand packing to finished goods inventory',
          });

          const preferredFg = (urlProductId && resolvedFgItems.find((f: any) => f.id === urlProductId || f.itemCode === urlProductId)) ||
            resolvedFgItems.find((f: any) => f.itemCode === 'SPI-FG-SPK-007' || f.itemCode === 'SPI-FG-SPK-003') ||
            resolvedFgItems[0];
          const initialKey = `fg-${Date.now()}`;
          const defaultTarget = getSavedPackingTargetConfig().baseCartons;
          const defaultGross = defaultTarget * 10;
          const defaultPcs = defaultTarget * 1440;
          const initialRow: PackingMasterItemRow = {
            key: initialKey,
            itemId: preferredFg.id,
            itemCode: preferredFg.itemCode,
            itemName: preferredFg.name,
            unit: 'PCS',
            destinationWarehouseId: fgWarehouse?.id,
            cartons: defaultTarget,
            gross: defaultGross,
            quantityPcs: defaultPcs,
            targetCartons: defaultTarget,
            status: 'IN_PROGRESS',
            bom: null,
            bomLoading: true,
            bomError: null,
            components: [],
          };
          setMasterItems([initialRow]);
          setExpandedKeys([initialKey]);
          setInspectedItemId(preferredFg.id);
          expandBomRef.current(initialKey, preferredFg.id, defaultPcs, rmWarehouse?.id);
        }

        setLoadingLookups(false);
        return; // ← EXIT EARLY: no API calls needed
      }
      // ── END CACHE-FIRST ────────────────────────────────────────────────────

      // Cache was empty — fall back to API (first time only, e.g. hard refresh)
      setLoadingLookups(true);

      const safeFetch = async (url: string, altUrl?: string) => {
        try {
          const res: any = await apiService.get(url);
          const list = extractArray(res);
          if (list.length > 0) return list;
        } catch { }
        if (altUrl) {
          try {
            const res2: any = await apiService.get(altUrl);
            const list2 = extractArray(res2);
            if (list2.length > 0) return list2;
          } catch { }
        }
        return [];
      };

      try {
        const [divList, secList, depList, shiftList, itemList, uomList, convList, whList] = await Promise.all([
          safeFetch('/divisions?limit=100&status=ACTIVE', '/organization/divisions?status=ACTIVE'),
          safeFetch('/sections?limit=100', '/organization/sections'),
          safeFetch('/departments?limit=100&status=ACTIVE&departmentType=PRODUCTION', '/organization/departments?status=ACTIVE&departmentType=PRODUCTION'),
          safeFetch('/production/shifts'),
          safeFetch('/master-data/items?itemType=FINISHED_GOOD&limit=1000', '/items?itemType=FINISHED_GOOD&limit=1000'),
          safeFetch('/master-data/uom', '/uoms'),
          safeFetch('/master-data/uom-conversions', '/uom-conversions'),
          safeFetch('/warehouses?limit=100', '/organization/warehouses'),
        ]);

        if (!mounted) return;

        // Divisions
        const loadedDivs = divList.length > 0 ? divList : [
          { id: 'd1000000-0000-0000-0000-000000000001', divisionCode: 'DIV-SPD', name: 'Spoke Division' },
          { id: 'd1000000-0000-0000-0000-000000000002', divisionCode: 'DIV-CCD', name: 'Control Cable Division' },
          { id: '83ecd746-1cc9-4849-bec4-d00bcc3ceeec', divisionCode: 'DIV-PWI', name: 'Main Division E-51' },
          { id: '0653339b-94d0-4cc5-b880-e07908b2015f', divisionCode: 'DIV-NB', name: 'NB Division' },
          { id: 'd1000000-0000-0000-0000-000000000005', divisionCode: 'DIV-005-WRD', name: 'WRD Division' },
        ];
        // Sections
        const loadedSecs = secList.length > 0 ? secList : [
          { id: 'd2000000-0000-0000-0000-000000000004', sectionCode: 'SEC-013', name: 'SPD Packing', divisionId: 'd1000000-0000-0000-0000-000000000001' },
          { id: 'd2000000-0000-0000-0000-000000000001', sectionCode: 'SEC-010', name: 'Spoke', divisionId: 'd1000000-0000-0000-0000-000000000001' },
          { id: 'd2000000-0000-0000-0000-000000000002', sectionCode: 'SEC-011', name: 'Nipple', divisionId: 'd1000000-0000-0000-0000-000000000001' },
        ];
        // Departments
        const loadedDeps = depList.length > 0 ? depList : [
          { id: 'd3000000-0000-0000-0000-000000000008', departmentCode: 'SPD-DEPT008', name: 'Spoke Packing', sectionId: 'd2000000-0000-0000-0000-000000000004', divisionId: 'd1000000-0000-0000-0000-000000000001' },
        ];
        // Shifts
        const loadedShifts = shiftList.length > 0 ? shiftList : [
          { id: 'shift-1', name: 'General Shift (8 AM - 5 PM)', shiftCode: 'GS', plannedHours: 8 },
        ];
        // Warehouses
        const loadedWhs = whList.length > 0 ? whList : DEFAULT_FACTORY_WAREHOUSES;

        setDivisions(loadedDivs);
        setSections(loadedSecs);
        setDepartments(loadedDeps);
        setShifts(loadedShifts);
        setWarehouses(loadedWhs);

        if (uomList.length > 0) setUoms(uomList);
        if (convList.length > 0) setUomConversions(convList);

        // Finished Goods Items
        const resolvedFgItems = itemList.length > 0
          ? normalizePackingFgItems([...itemList, ...DEFAULT_SPOKE_FINISHED_GOODS])
          : normalizePackingFgItems(DEFAULT_SPOKE_FINISHED_GOODS);
        setFgItems(resolvedFgItems);

        // Default organizational context for Hand Packing: the user's default
        // (allowed) division → its packing section → its packing department.
        const orgDefaults = resolvePackingOrgDefaults(loadedDivs, loadedSecs, loadedDeps, allowedDivisionsRef.current);
        const defaultDivision = loadedDivs.find((d: any) => d.id === orgDefaults.divisionId);
        const defaultSection = loadedSecs.find((sec: any) => sec.id === orgDefaults.sectionId);
        const defaultDept = loadedDeps.find((d: any) => d.id === orgDefaults.departmentId);
        const defaultShift = loadedShifts[0];

        // Default Warehouses
        const fgWarehouse = loadedWhs.find((w: any) => w.warehouseCode === 'WH-001' || w.warehouseType === 'FINISHED_GOODS') || loadedWhs[0];
        const rmWarehouse = loadedWhs.find((w: any) => w.warehouseCode === 'SPI-PL-004' || w.warehouseType === 'WORK_IN_PROGRESS') || loadedWhs[1] || loadedWhs[0];

        setSelectedDivisionId(defaultDivision?.id || '');
        setSelectedSectionId(defaultSection?.id || '');

        // Auto-correct departmentId if it currently holds an inactive department (e.g. Nipple Plating)
        const currDeptId = form.getFieldValue('departmentId');
        const currDeptObj = loadedDeps.find((d: any) => d.id === currDeptId);
        const resolvedDeptId = (!currDeptId || currDeptId === 'd3000000-0000-0000-0000-000000000007' || (currDeptObj && currDeptObj.status !== 'ACTIVE'))
          ? defaultDept?.id
          : currDeptId;
        form.setFieldValue('departmentId', resolvedDeptId);
        form.setFieldValue('sectionId', defaultSection?.id);
        setSelectedPackingDeptId(resolvedDeptId || '');

        const autoNo = `PKG-${dayjs().format('YYYY')}-${String(Math.floor(Math.random() * 900) + 100).padStart(4, '0')}`;

        if (!existingDraft) {
          // PRODUCTION ENTRY DATE — the async lookup path resolves AFTER
          // network awaits, so an operator may already have chosen another
          // day on the picker. Writing a fallback here would "snap" the field
          // back to yesterday (the reported selection-lock bug); only seed it
          // when the operator has not set anything yet.
          if (!form.getFieldValue('entryDate')) {
            form.setFieldValue('entryDate', defaultProductionEntryDate());
          }
          form.setFieldsValue({
            packingNo: autoNo,
            shiftId: defaultShift?.id,
            divisionId: defaultDivision?.id,
            sectionId: defaultSection?.id,
            departmentId: defaultDept?.id,
            warehouseId: fgWarehouse?.id,
            rawMaterialWarehouseId: rmWarehouse?.id,
            packingStation: 'Hand Packing Line 01 (8-Worker Chain)',
            operatorName: currentUserName,
            supervisorName: currentUserName,
            notes: 'BOM-based manual hand packing to finished goods inventory',
          });

          // Initialize default Finished Good master row (preferred from urlProductId or standard SPI-FG-SPK-007)
          const preferredFg = (urlProductId && resolvedFgItems.find((f) => f.id === urlProductId || f.itemCode === urlProductId)) ||
            resolvedFgItems.find((f) => f.itemCode === 'SPI-FG-SPK-007' || f.itemCode === 'SPI-FG-SPK-003') ||
            resolvedFgItems[0];
          const initialKey = `fg-${Date.now()}`;
          const initialRow: PackingMasterItemRow = {
            key: initialKey,
            itemId: preferredFg.id,
            itemCode: preferredFg.itemCode,
            itemName: preferredFg.name,
            unit: 'PCS',
            destinationWarehouseId: fgWarehouse?.id,
            cartons: 50,
            gross: 500,
            quantityPcs: 72000,
            targetCartons: getSavedPackingTargetConfig().baseCartons || 125,
            status: 'IN_PROGRESS',
            bom: null,
            bomLoading: true,
            bomError: null,
            components: [],
          };
          setMasterItems([initialRow]);
          setExpandedKeys([initialKey]);
          setInspectedItemId(preferredFg.id);

          expandBomRef.current(initialKey, preferredFg.id, 72000, rmWarehouse?.id);
        }
      } catch (err) {
        console.error('Failed to load packing lookups', err);
      } finally {
        if (mounted) setLoadingLookups(false);
      }
    }

    loadData();
    return () => { mounted = false; };
    // IMPORTANT: run ONCE on mount. Depending on expandBomForMasterItem caused an endless
    // re-init loop (page flickering between two states) because this effect itself updates
    // fgItems/warehouses, which recreates that callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Save current working state to tab session cache so switching tabs NEVER loses data
  useEffect(() => {
    if (masterItems.length === 0) return;
    const currentValues = form.getFieldsValue(true) || {};
    const draft = {
      formValues: {
        ...currentValues,
        // Controlled picker state is the fallback (never `dayjs()`/today): an
        // empty store must not silently store a different day than the one on
        // screen — a restored draft would then show tomorrow's "wrong" date.
        entryDate: currentValues.entryDate
          ? (dayjs.isDayjs(currentValues.entryDate) ? currentValues.entryDate.toISOString() : String(currentValues.entryDate))
          : entryDate.toISOString(),
      },
      header: {
        currentBatchNo,
        socNo,
        selectedCustomer,
        selectedBagStyle,
        selectedLine,
        overtimeHours,
        selectedShiftId,
      },
      targetCartons,
      targetUnit,
      masterItems,
      expandedKeys,
      inspectedItemId,
    };
    tabSessionCache.set(TAB_CACHE_KEY, draft);
  }, [masterItems, targetCartons, targetUnit, expandedKeys, inspectedItemId, form, entryDate,
      currentBatchNo, socNo, selectedCustomer, selectedBagStyle, selectedLine, overtimeHours, selectedShiftId]);

  // Filtered sections and departments based on user selection
  const availableSections = useMemo(() => {
    if (!selectedDivisionId) return sections;
    return sections.filter((s) => s.divisionId === selectedDivisionId);
  }, [sections, selectedDivisionId]);

  const availableDepartments = useMemo(() => {
    const activeDeps = departments.filter((d: any) => d.status === 'ACTIVE');
    if (!selectedSectionId) {
      if (!selectedDivisionId) return activeDeps;
      return activeDeps.filter((d) => d.divisionId === selectedDivisionId);
    }
    return activeDeps.filter((d) => d.sectionId === selectedSectionId || (!d.sectionId && d.divisionId === selectedDivisionId));
  }, [departments, selectedSectionId, selectedDivisionId]);

  const handleDivisionChangeRef = useRef<((divId: string) => void) | null>(null);
  // Divisions the user may record packing for (never another division's).
  const formDivisionOptions = useMemo(() => {
    const allowedIds = new Set(allowedDivisions.divisions.map((d) => d.id));
    if (allowedIds.size === 0) return divisions;
    const fromMaster = divisions.filter((d: any) => allowedIds.has(d.id));
    return fromMaster.length > 0 ? fromMaster : allowedDivisions.divisions;
  }, [divisions, allowedDivisions.divisions]);

  // Once the allowed list is known, a new entry never sits on a division the
  // user may not use (e.g. a default picked before the list arrived).
  useEffect(() => {
    if (allowedDivisions.loading || editingEntryId || allowedDivisions.divisions.length === 0) return;
    if (selectedDivisionId && allowedDivisions.divisions.some((d) => d.id === selectedDivisionId)) return;
    const next = allowedDivisions.defaultDivisionId;
    if (next && next !== selectedDivisionId) handleDivisionChangeRef.current?.(next);
  }, [allowedDivisions.loading, allowedDivisions.divisions, allowedDivisions.defaultDivisionId, selectedDivisionId, editingEntryId]);

  // Handle Division Change in Form
  const handleDivisionChange = (divId: string) => {
    setSelectedDivisionId(divId);
    setSelectedCustomer(undefined);
    const packingSec = sections.find((s) => s.divisionId === divId && (((s.sectionCode || '').toUpperCase() === 'SEC-013') || (s.name || '').toLowerCase().includes('pack')))
      || sections.find((s) => s.divisionId === divId);
    setSelectedSectionId(packingSec?.id || '');
    // Auto-select packing department belonging to this division (Spoke Packing prioritized over Nipple Packing)
    const divPackingDept = pickDefaultPackingDept(departments, divId, masterItems[0]?.itemCode);
    const chosenDeptId = divPackingDept?.id || '';
    setSelectedPackingDeptId(chosenDeptId);
    form.setFieldsValue({
      divisionId: divId,
      sectionId: packingSec?.id || null,
      departmentId: chosenDeptId || null,
      customerName: undefined,
    });
  };
  handleDivisionChangeRef.current = handleDivisionChange;

  // Handle Section Change in Form
  const handleSectionChange = (secId: string) => {
    setSelectedSectionId(secId);
    form.setFieldsValue({
      sectionId: secId,
    });
  };

  // Handle store/warehouse change for an individual component line
  const handleComponentWarehouseChange = useCallback(async (masterKey: string, compKey: string, newWhId: string) => {
    setMasterItems((prev) =>
      prev.map((m) => {
        if (m.key !== masterKey) return m;
        return {
          ...m,
          components: m.components.map((c) =>
            c.key === compKey ? { ...c, sourceWarehouseId: newWhId, stockLoading: true } : c
          ),
        };
      })
    );

    const parentRow = masterItems.find((m) => m.key === masterKey);
    const targetComp = parentRow?.components.find((c) => c.key === compKey);
    if (!targetComp) return;

    const stock = await fetchComponentStock(targetComp.componentItemId, newWhId);
    const rawAvail = toNum(stock.available);
    // Balances are in the component's base unit (PCS) — convert by unit, not by size.
    let { gross: availGross, pcs: availPcs } = stockToGrossPcs(rawAvail, (targetComp.stockUom || 'PCS'), conversionFactors.pcsPerGross);
    const totalCoRaw = toNum(stock.totalCompany);
    const totalCoGross = stockToGrossPcs(totalCoRaw, (targetComp.stockUom || 'PCS'), conversionFactors.pcsPerGross).gross;

    const remGross = Math.round((availGross - targetComp.requiredGross) * 10) / 10;
    const remPcs = Math.round(availPcs - targetComp.requiredPcs);
    const stockStatus: 'AVAILABLE' | 'INSUFFICIENT' = remGross >= 0 ? 'AVAILABLE' : 'INSUFFICIENT';

    setMasterItems((prev) =>
      prev.map((m) => {
        if (m.key !== masterKey) return m;
        const nextComps = m.components.map((c) =>
          c.key === compKey
            ? {
                ...c,
                sourceWarehouseId: newWhId,
                availableStock: rawAvail,
                ownAddedBack: toNum(stock.ownAddedBack),
                stockUnavailable: !!stock.unavailable,
                availableGross: availGross,
                availablePcs: availPcs,
                totalCompanyStock: toNum(stock.totalCompany),
                totalCompanyGross: totalCoGross,
                remainingGross: remGross,
                remainingPcs: remPcs,
                remainingStock: remGross,
                stockStatus,
                stockLoading: false,
              }
            : c
        );
        const hasShortage = nextComps.some((c) => c.stockStatus === 'INSUFFICIENT');
        return {
          ...m,
          components: nextComps,
          status: m.bomError ? 'NO_BOM' : hasShortage ? 'IN_PROGRESS' : 'ON_TRACK',
        };
      })
    );
  }, [masterItems, fetchComponentStock, conversionFactors]);

  // Toggle Pack Without Nipple for a component row (e.g. Spokes Only in White Poly Bag)
  const handleToggleWithoutNipple = useCallback((masterKey: string, compKey: string, checked: boolean) => {
    setMasterItems((prev) =>
      prev.map((m) => {
        if (m.key !== masterKey) return m;
        const nextComps = m.components.map((c) => {
          if (c.key !== compKey) return c;
          return {
            ...c,
            packWithoutNipple: checked,
            stockStatus: (checked ? 'AVAILABLE' : (c.remainingGross >= 0 ? 'AVAILABLE' : 'INSUFFICIENT')) as 'AVAILABLE' | 'INSUFFICIENT',
          };
        });
        const hasShortage = nextComps.some((c) => !c.packWithoutNipple && c.stockStatus === 'INSUFFICIENT');
        return {
          ...m,
          components: nextComps,
          status: m.bomError ? 'NO_BOM' : hasShortage ? 'IN_PROGRESS' : 'ON_TRACK',
        };
      })
    );
  }, []);

  // Toggle Spoke Inclusion (Full Set vs Inner Only vs Outer Only)
  const handleToggleSpokeInclusion = useCallback((masterKey: string, spokeType: 'inner' | 'outer' | 'full', include: boolean) => {
    setMasterItems((prev) =>
      prev.map((m) => {
        if (m.key !== masterKey) return m;
        const currentInner = m.components.find((c) => c.componentItemName?.toLowerCase().includes('inner') || c.componentItemCode?.toLowerCase().includes('inn'));
        const currentOuter = m.components.find((c) => c.componentItemName?.toLowerCase().includes('outer') || c.componentItemCode?.toLowerCase().includes('out'));
        
        let nextExcludeInner = Boolean(currentInner?.excludedFromPacking);
        let nextExcludeOuter = Boolean(currentOuter?.excludedFromPacking);

        if (spokeType === 'full') {
          nextExcludeInner = false;
          nextExcludeOuter = false;
        } else if (spokeType === 'inner') {
          nextExcludeInner = !include;
        } else if (spokeType === 'outer') {
          nextExcludeOuter = !include;
        }

        if (nextExcludeInner && nextExcludeOuter) {
          message.warning('Cannot exclude both Inner and Outer spokes. At least one spoke component must be packed.');
          return m;
        }

        const isOnlyInner = !nextExcludeInner && nextExcludeOuter;
        const isOnlyOuter = nextExcludeInner && !nextExcludeOuter;

        const fgFactors = getItemPackagingFactors(m.itemCode, m.itemName);
        const nextCartons = m.cartons || 0;

        const nextComps = m.components.map((c) => {
          const isNipple = c.componentItemName?.toLowerCase().includes('nipple') || c.componentItemCode?.toLowerCase().includes('np');
          const isInner = c.componentItemName?.toLowerCase().includes('inner') || c.componentItemCode?.toLowerCase().includes('inn');
          const isOuter = c.componentItemName?.toLowerCase().includes('outer') || c.componentItemCode?.toLowerCase().includes('out');

          const isExcluded = (isInner && nextExcludeInner) || (isOuter && nextExcludeOuter);

          if (isExcluded) {
            return {
              ...c,
              excludedFromPacking: true,
              requiredGross: 0,
              requiredPcs: 0,
              requiredQuantity: 0,
              remainingGross: c.availableGross,
              remainingPcs: c.availablePcs,
              remainingStock: c.availableGross,
              stockStatus: 'AVAILABLE' as const,
            };
          }

          let gCtn = c.grossPerCarton || 5;
          if (fgFactors.isCS) {
            gCtn = isNipple ? fgFactors.nippleGross : (isInner || isOuter) ? fgFactors.innerGross : (c.grossPerCarton || fgFactors.innerGross);
          } else {
            gCtn = isNipple ? 10 : (isInner || isOuter) ? 5 : (c.grossPerCarton || 5);
          }

          if (isOnlyInner && isInner) {
            gCtn = gCtn * 2;
          }
          if (isOnlyOuter && isOuter) {
            gCtn = gCtn * 2;
          }

          const reqGross = Math.round(gCtn * nextCartons * 100) / 100;
          const reqPcs = Math.round(
            fgFactors.isCS
              ? (isNipple ? fgFactors.nipplePcs : (isInner || isOuter) ? (isOnlyInner || isOnlyOuter ? fgFactors.innerPcs * 2 : fgFactors.innerPcs) : Math.round(reqGross * 144)) * nextCartons
              : reqGross * conversionFactors.pcsPerGross
          );
          const remGross = Math.round((c.availableGross - reqGross) * 10) / 10;
          const remPcs = Math.round(c.availablePcs - reqPcs);
          const stockStatus = remGross >= 0 ? 'AVAILABLE' : 'INSUFFICIENT';

          return {
            ...c,
            excludedFromPacking: false,
            grossPerCarton: Math.round(gCtn * 1000) / 1000,
            requiredGross: reqGross,
            requiredPcs: reqPcs,
            requiredQuantity: reqPcs,
            remainingGross: remGross,
            remainingPcs: remPcs,
            remainingStock: remGross,
            stockStatus: (c.packWithoutNipple && isNipple ? 'AVAILABLE' : stockStatus) as 'AVAILABLE' | 'INSUFFICIENT',
          };
        });

        const hasShortage = nextComps.some((c) => !c.excludedFromPacking && !c.packWithoutNipple && c.stockStatus === 'INSUFFICIENT');
        return {
          ...m,
          components: nextComps,
          status: m.bomError ? 'NO_BOM' : hasShortage ? 'IN_PROGRESS' : 'ON_TRACK',
        };
      })
    );
  }, [conversionFactors]);

  // Complete a batch that was packed without nipples by recording nipple deduction on current date
  const handleAddNippleSubmit = async () => {
    if (!addNippleTargetBatch) return;
    const totalBatchCartons = addNippleTargetBatch.cartons || 1;
    const requestedCartons = addNippleCartons > 0
      ? Math.min(addNippleCartons, totalBatchCartons)
      : totalBatchCartons;

    if (requestedCartons <= 0) {
      message.warning('Please enter at least 1 carton to complete.');
      return;
    }

    setAddNippleSubmitting(true);
    try {
      const entryId = addNippleTargetBatch.id;
      const completionDateStr = addNippleDate.format('YYYY-MM-DD');

      const res: any = await apiService.post(`/production/entries/${entryId}/complete-nipple`, {
        warehouseId: addNippleWarehouseId,
        completionDate: completionDateStr,
        completedCartons: requestedCartons,
      });

      if (res && (res.success || res.deductedPcs !== undefined)) {
        message.success(
          res.message ||
            `Batch ${addNippleTargetBatch.batchNo} (${requestedCartons} Cartons) completed! Nipple stock deducted from SPI Nipple Packing Warehouse (WH-002).`
        );
        setAddNippleModalVisible(false);
        setAddNippleTargetBatch(null);
        loadRecentEntries();
      } else {
        message.error(res?.message || 'Failed to complete nipple addition.');
      }
    } catch (err: any) {
      console.error('Failed to add nipple to batch', err);
      const errMsg = err?.response?.data?.message || err?.message || 'Server error';
      message.error('Failed to complete nipple addition: ' + errMsg);
    } finally {
      setAddNippleSubmitting(false);
    }
  };

  // Handle rejection / scrap entry for ONE component row. Only the ACTIVE
  // unit's input (per the row's [KG | PCS] toggle) can be typed into; the
  // peer input is read-only and auto-populated through the component's own
  // Per Piece Weight via computeRowRejection.
  const handleComponentRejectionChange = useCallback(
    (masterKey: string, compKey: string, unit: 'KG' | 'PCS', val: number | null) => {
      const qty = Math.max(0, Number(val) || 0);
      setMasterItems((prev) =>
        prev.map((m) => {
          if (m.key !== masterKey) return m;
          return {
            ...m,
            components: m.components.map((c) =>
              c.key === compKey ? { ...c, rejectionUnit: unit, rejectionQty: qty } : c
            ),
          };
        })
      );
    },
    []
  );

  // Flip the [KG | PCS] entry mode for ONE component row: the typed quantity
  // is re-expressed in the new unit so the physical scrap amount never jumps
  // when the operator switches modes (0 stays 0 — no phantom conversion).
  const handleComponentRejectionUnitChange = useCallback(
    (masterKey: string, compKey: string, nextUnit: 'KG' | 'PCS') => {
      setMasterItems((prev) =>
        prev.map((m) => {
          if (m.key !== masterKey) return m;
          return {
            ...m,
            components: m.components.map((c) => {
              if (c.key !== compKey) return c;
              const currentUnit = c.rejectionUnit || 'KG';
              if (currentUnit === nextUnit) return c;
              const nextQty = c.rejectionQty > 0
                ? convertRejectionQtyUnit(c.rejectionQty, currentUnit, nextUnit, c.weightPerPieceKg)
                : 0;
              return { ...c, rejectionUnit: nextUnit, rejectionQty: nextQty };
            }),
          };
        })
      );
    },
    []
  );

  // Short operator scrap reason per component row ("Head Crack", "Bent Wire").
  const handleComponentRemarksChange = useCallback(
    (masterKey: string, compKey: string, val: string) => {
      const remarks = (val || '').slice(0, 60);
      setMasterItems((prev) =>
        prev.map((m) => {
          if (m.key !== masterKey) return m;
          return {
            ...m,
            components: m.components.map((c) =>
              c.key === compKey ? { ...c, rejectionRemarks: remarks } : c
            ),
          };
        })
      );
    },
    []
  );

  // Handle change in header default component store
  const handleHeaderSourceStoreChange = async (newWhId: string) => {    form.setFieldsValue({ rawMaterialWarehouseId: newWhId });
    setMasterItems((prev) =>
      prev.map((m) => ({
        ...m,
        components: m.components.map((c) => ({ ...c, stockLoading: true })),
      }))
    );

    const updated = await Promise.all(
      masterItems.map(async (m) => {
        const nextComps = await Promise.all(
          m.components.map(async (c) => {
            const isNipple = c.componentItemName.toLowerCase().includes('nipple') || c.componentItemCode.toLowerCase().includes('np');
            const wh = isNipple ? (c.sourceWarehouseId || newWhId) : newWhId;
            const stock = await fetchComponentStock(c.componentItemId, wh);
            const rawAvail = toNum(stock.available);
            // Balances are in the component's base unit (PCS) — convert by unit, not by size.
            let { gross: availGross, pcs: availPcs } = stockToGrossPcs(rawAvail, (c.stockUom || 'PCS'), conversionFactors.pcsPerGross);
            const totalCoRaw = toNum(stock.totalCompany);
            const totalCoGross = stockToGrossPcs(totalCoRaw, (c.stockUom || 'PCS'), conversionFactors.pcsPerGross).gross;

            const remGross = Math.round((availGross - c.requiredGross) * 10) / 10;
            const remPcs = Math.round(availPcs - c.requiredPcs);
            const stockStatus: 'AVAILABLE' | 'INSUFFICIENT' = remGross >= 0 ? 'AVAILABLE' : 'INSUFFICIENT';

            return {
              ...c,
              sourceWarehouseId: wh,
              availableStock: rawAvail,
              ownAddedBack: toNum(stock.ownAddedBack),
              stockUnavailable: !!stock.unavailable,
              availableGross: availGross,
              availablePcs: availPcs,
              totalCompanyStock: toNum(stock.totalCompany),
              totalCompanyGross: totalCoGross,
              remainingGross: remGross,
              remainingPcs: remPcs,
              remainingStock: remGross,
              stockStatus,
              stockLoading: false,
            };
          })
        );
        return { ...m, components: nextComps };
      })
    );
    setMasterItems(updated);
  };

  // Update component required quantities whenever packing quantity changes
  const recalculateComponentsForQuantity = useCallback((row: PackingMasterItemRow, nextCartons: number): BomComponentItem[] => {
    if (!row.bom || !row.components.length) return row.components;
    const fgFactors = getItemPackagingFactors(row.itemCode, row.itemName);

    const innerComp = row.components.find((c) => c.componentItemName?.toLowerCase().includes('inner') || c.componentItemCode?.toLowerCase().includes('inn'));
    const outerComp = row.components.find((c) => c.componentItemName?.toLowerCase().includes('outer') || c.componentItemCode?.toLowerCase().includes('out'));
    const isOnlyInner = Boolean(innerComp && !innerComp.excludedFromPacking && outerComp && outerComp.excludedFromPacking);
    const isOnlyOuter = Boolean(outerComp && !outerComp.excludedFromPacking && innerComp && innerComp.excludedFromPacking);

    return row.components.map((comp) => {
      const isNipple = comp.componentItemName?.toLowerCase().includes('nipple') || comp.componentItemCode?.toLowerCase().includes('np');
      const isInner = comp.componentItemName?.toLowerCase().includes('inner') || comp.componentItemCode?.toLowerCase().includes('inn');
      const isOuter = comp.componentItemName?.toLowerCase().includes('outer') || comp.componentItemCode?.toLowerCase().includes('out');

      if (comp.excludedFromPacking) {
        return {
          ...comp,
          requiredGross: 0,
          requiredPcs: 0,
          requiredQuantity: 0,
          remainingGross: comp.availableGross,
          remainingPcs: comp.availablePcs,
          remainingStock: comp.availableGross,
          stockStatus: 'AVAILABLE' as const,
        };
      }
      
      let gCtn = comp.grossPerCarton || 5;
      if (fgFactors.isCS) {
        gCtn = isNipple ? fgFactors.nippleGross : (isInner || isOuter) ? fgFactors.innerGross : (comp.grossPerCarton || fgFactors.innerGross);
      } else {
        gCtn = isNipple ? 10 : (isInner || isOuter) ? 5 : (comp.grossPerCarton || 5);
      }

      if (isOnlyInner && isInner) {
        gCtn = gCtn * 2;
      }
      if (isOnlyOuter && isOuter) {
        gCtn = gCtn * 2;
      }

      const reqGross = Math.round(gCtn * nextCartons * 100) / 100;
      const reqPcs = Math.round(
        fgFactors.isCS
          ? (isNipple ? fgFactors.nipplePcs : (isInner || isOuter) ? (isOnlyInner || isOnlyOuter ? fgFactors.innerPcs * 2 : fgFactors.innerPcs) : Math.round(reqGross * 144)) * nextCartons
          : reqGross * conversionFactors.pcsPerGross
      );
      const remGross = Math.round((comp.availableGross - reqGross) * 10) / 10;
      const remPcs = Math.round(comp.availablePcs - reqPcs);
      const stockStatus = remGross >= 0 ? 'AVAILABLE' : 'INSUFFICIENT';

      return {
        ...comp,
        grossPerCarton: Math.round(gCtn * 1000) / 1000,
        requiredGross: reqGross,
        requiredPcs: reqPcs,
        requiredQuantity: reqPcs,
        remainingGross: remGross,
        remainingPcs: remPcs,
        remainingStock: remGross,
        stockStatus: (comp.packWithoutNipple && isNipple ? 'AVAILABLE' : stockStatus) as 'AVAILABLE' | 'INSUFFICIENT',
      };
    });
  }, [conversionFactors]);

  // Handle cell edit in 3-way converter for a specific Finished Good
  const handleItemValueChange = useCallback(
    (key: string, field: 'cartons' | 'gross' | 'pcs', val: number | null) => {
      const v = Math.max(0, val || 0);
      setMasterItems((prev) =>
        prev.map((row) => {
          if (row.key !== key) return row;
          const fgFactors = getItemPackagingFactors(row.itemCode, row.itemName);

          let nextCartons = row.cartons;
          let nextGross = row.gross;
          let nextPcs = row.quantityPcs;

          if (field === 'cartons') {
            nextCartons = v;
            nextGross = Math.round(v * fgFactors.grossPerCarton * 100) / 100;
            nextPcs = Math.round(v * fgFactors.pcsPerCarton);
          } else if (field === 'gross') {
            nextGross = v;
            nextCartons = Math.round((v / fgFactors.grossPerCarton) * 100) / 100;
            nextPcs = Math.round(v * 144);
          } else if (field === 'pcs') {
            nextPcs = v;
            nextGross = Math.round((v / 144) * 100) / 100;
            nextCartons = Math.round((v / fgFactors.pcsPerCarton) * 100) / 100;
          }

          const updatedComponents = recalculateComponentsForQuantity(row, nextCartons);
          const status = row.bomError ? 'NO_BOM' : nextCartons >= row.targetCartons ? 'ON_TRACK' : 'IN_PROGRESS';

          return {
            ...row,
            cartons: nextCartons,
            gross: nextGross,
            quantityPcs: nextPcs,
            components: updatedComponents,
            status,
          };
        })
      );
    },
    [conversionFactors, recalculateComponentsForQuantity],
  );

  // Handle Editing an existing saved packing production entry
  const handleEditEntry = useCallback(
    (r: RecentPackingLog) => {
      if (r.isOpeningStock) {
        message.info('Opening stock batches can be allocated directly to a customer SOC via the "Move / Allocate Safety Stock" button.');
        return;
      }
      setEditingEntryId(r.id);
      setCurrentBatchNo(r.batchNo);
      if (r.entryDate) {
        const parsed = dayjs(r.entryDate, 'DD/MM/YYYY');
        if (parsed.isValid()) {
          setEntryDate(parsed);
          form.setFieldValue('entryDate', parsed);
        }
      }
      setSelectedCustomer(r.customerName !== '—' ? r.customerName : undefined);
      setSocNo(r.socNo !== '—' ? r.socNo : '');
      setSelectedBagStyle(r.packagingStyle || 'OEM Packing');
      if (r.line) setSelectedLine(r.line);
      setOvertimeHours(r.overtimeHours || 0);
      if (r.shiftName) {
        const matchedShift = shifts.find((s) => s.name === r.shiftName || s.shiftCode === r.shiftName);
        if (matchedShift) setSelectedShiftId(matchedShift.id);
      }
      const rawDeptId = r.rawEntry?.departmentId || r.rawEntry?.department_id || r.rawEntry?.department?.id;
      if (rawDeptId) {
        setSelectedPackingDeptId(rawDeptId);
        form.setFieldValue('departmentId', rawDeptId);
      }
      const editTarget = (r.targetCartons && r.targetCartons !== 100) ? r.targetCartons : (getSavedPackingTargetConfig().baseCartons || 125);
      setTargetCartons(editTarget);
      form.setFieldsValue({
        packingNo: r.batchNo,
        customerName: r.customerName !== '—' ? r.customerName : undefined,
        customerSocNo: r.socNo !== '—' ? r.socNo : '',
        packagingStyle: r.packagingStyle || 'OEM Packing',
      });
      const rawId = r.fgItemId || r.rawEntry?.itemId || r.rawEntry?.item_id || r.rawEntry?.item?.id;
      const matched = fgItems.find((f) => (rawId && f.id === rawId) || (r.fgItemCode && f.itemCode === r.fgItemCode)) ||
        DEFAULT_SPOKE_FINISHED_GOODS.find((f) => (rawId && f.id === rawId) || (r.fgItemCode && f.itemCode === r.fgItemCode));
      const targetItemId = matched?.id || rawId || '';
      const targetItemCode = matched?.itemCode || r.fgItemCode || 'SPI-FG-SPK';
      const targetItemName = matched?.name || r.fgItemName || 'Selected Finished Good';

      const rowKey = masterItems[0]?.key || 'fg-primary-1';
      const nextCartons = r.cartons || 50;
      const nextGross = r.gross || Math.round(nextCartons * conversionFactors.grossPerCarton * 100) / 100;
      const nextPcs = r.pcs || Math.round(nextGross * conversionFactors.pcsPerGross);

      setMasterItems([
        {
          key: rowKey,
          itemId: targetItemId,
          itemCode: targetItemCode,
          itemName: targetItemName,
          unit: 'PCS',
          destinationWarehouseId: form.getFieldValue('warehouseId') || warehouses[0]?.id,
          quantityPcs: nextPcs,
          gross: nextGross,
          cartons: nextCartons,
          targetCartons: editTarget,
          status: 'IN_PROGRESS',
          bom: null,
          bomLoading: true,
          bomError: null,
          components: [],
        },
      ]);
      setInspectedItemId(targetItemId);

      editOwnConsumptionRef.current = null;
      if (targetItemId) {
        const editId = r.id;
        (async () => {
          // What this batch already took from each store is added back to the
          // live balance: 1) the entry's posted consumption, 2) the stock
          // ledger report, 3) an estimate from its saved cartons via the BOM.
          try {
            const posted: any = await apiService.get(`/production/entries/${editId}/posted-consumption`);
            editOwnConsumptionRef.current = buildOwnConsumptionIndex(editId, posted);
          } catch {
            try {
              const ledger: any = await apiService.get('/inventory/reports/ledger', { referenceId: editId, limit: 500 });
              editOwnConsumptionRef.current = buildOwnConsumptionIndexFromLedgerRows(editId, extractArray(ledger));
            } catch {
              editOwnConsumptionRef.current = {
                entryId: editId,
                byKey: {},
                nippleManagedByCompletion: r.withoutNipple || r.status === 'WITHOUT_NIPPLE',
                estimate: {
                  originalCartons: Number(r.cartons) || 0,
                  pendingNipple: !!(r.withoutNipple || r.status === 'WITHOUT_NIPPLE' || r.packingMode === 'WITHOUT_NIPPLE'),
                },
              };
            }
          }
          expandBomForMasterItem(rowKey, targetItemId, nextPcs, undefined, r.packingMode);
        })();
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
      message.info(`Editing Packing Entry: ${r.batchNo}. Update details and click 'Update Packing Production Entry'`);
    },
    [form, fgItems, conversionFactors, warehouses, expandBomForMasterItem, shifts, message, masterItems]
  );

  const handleCancelEdit = useCallback(() => {
    setEditingEntryId(null);
    editOwnConsumptionRef.current = null;
    setSelectedPackingDeptId('');
    setLockedSession(null);
    const autoNo = `PKG-${dayjs().format('YYYY')}-${String(Math.floor(Math.random() * 900) + 100).padStart(4, '0')}`;
    setCurrentBatchNo(autoNo);
    form.setFieldsValue({ packingNo: autoNo });
    message.info('Edit mode cancelled');
  }, [form, message]);

  const handleDeleteEntry = useCallback(
    async (entryId: string) => {
      try {
        const target = recentSavedEntries.find((r) => r.id === entryId) || activeStockEntries.find((r) => r.id === entryId);

        // If this entry was allocated from Safety Stock, deleting it reverts it back to Safety Stock
        if (target?.allocatedFromSafetyStock) {
          const rawRemarks = String(target.rawEntry?.remarks || '');
          const origDateMatch = rawRemarks.match(/Orig\.\s*Packed:\s*([^)]+)/i);
          const origDateStr = origDateMatch ? origDateMatch[1].trim() : target.entryDate;

          let revertedEntryDate = target.entryDate;
          if (origDateStr && origDateStr.includes('/')) {
            const p = origDateStr.split('/');
            if (p.length === 3) revertedEntryDate = `${p[2]}-${p[1].padStart(2, '0')}-${p[0].padStart(2, '0')}`;
          }

          if (target.isOpeningStock) {
            let newNotes = String(target.rawEntry?.notes || '');
            newNotes = newNotes
              .replace(/Customer:\s*[^|\]]+/i, 'Customer: SAFETY STOCK')
              .replace(/SOC:\s*[^|\]]+/i, 'SOC: SAFETY_STOCK')
              .replace(/\[Customer:[^\]]+\]/i, '[Customer: SAFETY STOCK]')
              .replace(/\[SOC:[^\]]+\]/i, '[SOC: SAFETY_STOCK]')
              .replace(/\[SHIFTED FROM SAFETY STOCK[^\]]*\]/gi, '');
            await apiService.patch(`/production/open-stock/history/${entryId}`, {
              notes: newNotes,
            }).catch(async () => {
              await apiService.put(`/production/open-stock/history/${entryId}`, {
                notes: newNotes,
              });
            });
          } else {
            const revertedRemarks = `[HAND PACKING] Batch: ${target.batchNo} | Division: ${target.divisionName || 'Spoke Division'} | DivCode: ${target.divisionCode || 'DIV-SPD'} | SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Style: ${target.packagingStyle || 'Plain White Poly Bag (Without Sticker)'} | Line: ${target.line || 'Spoke Boxing & Nipple Station A'} | OT: 0h | Cartons: ${target.cartons} (${target.gross} Gross / ${target.pcs} PCS) | Weight: ${target.weightKg} KG`;

            await apiService.put(`/production/entries/${entryId}`, {
              entryDate: revertedEntryDate,
              productionDate: revertedEntryDate,
              remarks: revertedRemarks,
            }).catch(async () => {
              await apiService.patch(`/production/entries/${entryId}`, {
                entryDate: revertedEntryDate,
                productionDate: revertedEntryDate,
                remarks: revertedRemarks,
              });
            });
          }

          message.success(`Batch ${target.batchNo} (${target.cartons} Cartons) successfully reverted back to Safety Stock.`);
          loadRecentEntries();
          if (editingEntryId === entryId) {
            handleCancelEdit();
          }
          return;
        }

        if (target?.isOpeningStock) {
          await apiService.delete(`/production/open-stock/history/${entryId}`);
        } else {
          await apiService.delete(`/production/entries/${entryId}`);
        }
        message.success('Packing production entry deleted and stock reversed successfully');
        loadRecentEntries();
        if (editingEntryId === entryId) {
          handleCancelEdit();
        }
      } catch (err: any) {
        message.error(err?.response?.data?.message || err?.message || 'Failed to delete packing entry');
      }
    },
    [editingEntryId, handleCancelEdit, loadRecentEntries, message, recentSavedEntries, activeStockEntries]
  );

  // Active Sales Order object resolved from currently selected SOC #
  const activeSocOrder = useMemo(() => {
    if (!socNo || socNo === 'SAFETY_STOCK' || socNo === 'N/A' || !selectedCustomer || selectedCustomer === 'SAFETY STOCK') {
      return null;
    }
    const cleanSoc = socNo.toLowerCase().trim();
    return salesOrders.find((so) => {
      const num = String(so.orderNumber || so.order_number || '').toLowerCase().trim();
      return num === cleanSoc || num.endsWith(cleanSoc);
    }) || null;
  }, [socNo, selectedCustomer, salesOrders]);

  // Handle Finished Good selection change on a row
  const handleProductSelect = useCallback(
    (rowKey: string, newProductId: string, explicitCartons?: number) => {
      const found = fgItems.find((f) => f.id === newProductId) ||
        DEFAULT_SPOKE_FINISHED_GOODS.find((f) => f.id === newProductId);
      const itemCode = found?.itemCode || 'SPI-FG-SPK';
      const itemName = found?.name || 'Selected Finished Good';
      const fgFactors = getItemPackagingFactors(itemCode, itemName, found?.packagingSize);

      const currentRow = masterItems.find((r) => r.key === rowKey);
      let targetCartons = explicitCartons !== undefined ? explicitCartons : (currentRow?.cartons || 50);

      // If active SOC is present, ALWAYS default to the remaining balance for this item in the order!
      if (activeSocOrder && activeSocOrder.items) {
        const soItem = activeSocOrder.items.find((it: any) =>
          it.itemId === newProductId ||
          it.item?.id === newProductId ||
          it.item?.itemCode === itemCode
        );
        if (soItem) {
          const qtyGross = Number(soItem.quantity) || 0;
          const ctnFromOrder = soItem.packageQuantity || soItem.pkg_quantity || soItem.pkgQuantity;
          const totalOrderedCartons = ctnFromOrder ? Number(ctnFromOrder) : Math.round(qtyGross / fgFactors.grossPerCarton);
          const packedInfo = socPackedStats[soItem.itemId] || socPackedStats[soItem.item?.id] || socPackedStats[itemCode] || { packedCartons: 0 };
          const alreadyPackedCartons = Math.max(0, Number(packedInfo.packedCartons || 0));
          const remainingCartons = Math.max(0, Math.round((totalOrderedCartons - alreadyPackedCartons) * 100) / 100);

          if (explicitCartons !== undefined) {
            targetCartons = Math.min(explicitCartons, remainingCartons);
          } else {
            // Under SOC, auto-fill with the remaining balance cartons (e.g. 60 CTN, not 150)
            targetCartons = remainingCartons;
          }

          if (remainingCartons === 0) {
            targetCartons = 0;
            message.warning(`${itemCode} is already 100% packed (${alreadyPackedCartons}/${totalOrderedCartons} Cartons) for SOC #${socNo}!`);
          }
        }
      }

      const nextGross = Math.round(targetCartons * fgFactors.grossPerCarton * 100) / 100;
      const nextPcs = Math.round(targetCartons * fgFactors.pcsPerCarton);

      setMasterItems((prev) =>
        prev.map((r) =>
          r.key === rowKey
            ? {
              ...r,
              itemId: newProductId,
              itemCode,
              itemName,
              cartons: targetCartons,
              gross: nextGross,
              quantityPcs: nextPcs,
              bom: null,
              bomLoading: true,
              bomError: null,
              components: [],
            }
            : r
        )
      );
      setInspectedItemId(newProductId);

      // Keep Packing Dept aligned: SPI-FG-SPK-* -> Spoke Packing (SPD-DEPT008); FG-NP-* -> Nipple Packing (SPI-NP-002)
      const activeDiv = selectedDivisionId || form.getFieldValue('divisionId') || '';
      const upperCode = (itemCode || '').toUpperCase().trim();
      const isSpokePackItem = upperCode.startsWith('SPI-FG-SPK-');
      const isLooseNippleItem = upperCode.startsWith('FG-NP-') || upperCode.startsWith('SPI-FG-NP-');
      const currDeptCode = (departments.find((d: any) => d.id === selectedPackingDeptId)?.departmentCode || '').toUpperCase();
      const recommendedDept = pickDefaultPackingDept(departments, activeDiv, itemCode);
      if (
        recommendedDept && (
          !selectedPackingDeptId ||
          (isSpokePackItem && currDeptCode === 'SPI-NP-002') ||
          (isLooseNippleItem && currDeptCode === 'SPD-DEPT008')
        )
      ) {
        setSelectedPackingDeptId(recommendedDept.id);
        form.setFieldValue('departmentId', recommendedDept.id);
        if (recommendedDept.sectionId) {
          setSelectedSectionId(recommendedDept.sectionId);
          form.setFieldValue('sectionId', recommendedDept.sectionId);
        }
      }

      expandBomForMasterItem(rowKey, newProductId, nextPcs);
    },
    [fgItems, masterItems, expandBomForMasterItem, activeSocOrder, socPackedStats, socNo, message, departments, selectedDivisionId, selectedPackingDeptId, pickDefaultPackingDept, form]
  );

  // Synchronize when urlProductId changes (e.g. user clicked "Use for Packing" on FG BOM Catalog).
  // Applied ONCE per URL value so it never overrides the user's later selection / post-save clear.
  const appliedUrlProductRef = useRef<string | null>(null);
  useEffect(() => {
    if (!urlProductId || fgItems.length === 0 || masterItems.length === 0) return;
    if (appliedUrlProductRef.current === urlProductId) return;
    const target = fgItems.find((f) => f.id === urlProductId || f.itemCode === urlProductId);
    if (!target) return;
    appliedUrlProductRef.current = urlProductId;
    if (masterItems[0].itemId !== target.id) {
      handleProductSelect(masterItems[0].key, target.id);
    }
  }, [urlProductId, fgItems, masterItems, handleProductSelect]);

  // Add new Finished Good Master Line
  const handleAddMasterItem = useCallback(() => {
    const nextIdx = masterItems.length + 1;
    const availableItem = fgItems[nextIdx % Math.max(1, fgItems.length)] || fgItems[0] || DEFAULT_SPOKE_FINISHED_GOODS[0];
    const newKey = `fg-${Date.now()}-${nextIdx}`;
    const defaultCartons = 50;
    const defaultGross = defaultCartons * conversionFactors.grossPerCarton;
    const defaultPcs = defaultGross * conversionFactors.pcsPerGross;

    const newRow: PackingMasterItemRow = {
      key: newKey,
      itemId: availableItem?.id || '',
      itemCode: availableItem?.itemCode || `SPI-FG-SPK-00${nextIdx}`,
      itemName: availableItem?.name || `300X17 59 Inn / Out Spoke Straight_125-59 Nipple`,
      unit: 'PCS',
      destinationWarehouseId: form.getFieldValue('warehouseId') || warehouses[0]?.id,
      quantityPcs: defaultPcs,
      gross: defaultGross,
      cartons: defaultCartons,
      targetCartons: targetCartons || getSavedPackingTargetConfig().baseCartons || 125,
      status: 'IN_PROGRESS',
      bom: null,
      bomLoading: true,
      bomError: null,
      components: [],
    };

    setMasterItems((prev) => [...prev, newRow]);
    setExpandedKeys((prev) => [...prev, newKey]);
    setInspectedItemId(newRow.itemId);

    if (newRow.itemId) {
      expandBomForMasterItem(newKey, newRow.itemId, defaultPcs);
    }
  }, [masterItems.length, fgItems, conversionFactors, expandBomForMasterItem, form, warehouses]);

  // Remove Finished Good Master Line
  const handleDeleteMasterItem = useCallback((key: string) => {
    if (masterItems.length <= 1) {
      message.warning('At least one Finished Good packing line is required.');
      return;
    }
    setMasterItems((prev) => prev.filter((r) => r.key !== key));
  }, [masterItems.length, message]);

  // Derived Daily Target in Cartons, Gross, and PCS (Strictly Formula-Locked: 125 Base CTN per 8h + 15.625 CTN/hr OT)
  const { targetInCartons, targetInGross, targetInPcs, baseTargetCartons, overtimeTargetCartons } = useMemo(() => {
    const baseCtn = 125;
    const otHrs = Math.max(0, Number(overtimeHours) || 0);
    const otCtn = otHrs * (125 / 8); // 15.625 CTN/hour
    const totalCtn = baseCtn + otCtn;

    const grs = totalCtn * conversionFactors.grossPerCarton;
    const pcs = grs * conversionFactors.pcsPerGross;
    return {
      baseTargetCartons: 125,
      overtimeTargetCartons: Math.round(otCtn * 10) / 10,
      targetInCartons: Math.round(totalCtn * 10) / 10,
      targetInGross: Math.round(grs * 100) / 100,
      targetInPcs: Math.round(pcs),
    };
  }, [conversionFactors, overtimeHours]);

  // Aggregated totals across all Finished Goods master lines
  const totals = useMemo(() => {
    const totalPcs = masterItems.reduce((s, it) => s + toNum(it.quantityPcs), 0);
    const totalGross = masterItems.reduce((s, it) => s + toNum(it.gross), 0);
    const totalCartons = masterItems.reduce((s, it) => s + toNum(it.cartons), 0);
    const remainingCartons = Math.max(0, targetInCartons - totalCartons);
    const remainingGross = remainingCartons * conversionFactors.grossPerCarton;
    const remainingPcs = remainingGross * conversionFactors.pcsPerGross;

    const allComponents = masterItems.flatMap((m) => m.components);
    const totalComponentsCount = allComponents.length;
    const hasAnyShortage = allComponents.some((c) => c.stockStatus === 'INSUFFICIENT');
    const hasMissingBom = masterItems.some((m) => !m.bom || m.bomError);

    const achievementPct = targetInCartons > 0 ? Math.min(100, Math.round((totalCartons / targetInCartons) * 1000) / 10) : 0;

    let overallStatus: 'ON_TRACK' | 'IN_PROGRESS' | 'SHORT' = 'SHORT';
    if (achievementPct >= 70 && !hasMissingBom) overallStatus = 'ON_TRACK';
    else if (achievementPct > 0) overallStatus = 'IN_PROGRESS';

    return {
      totalPcs,
      totalGross: Math.round(totalGross * 100) / 100,
      totalCartons: Math.round(totalCartons * 100) / 100,
      remainingCartons: Math.round(remainingCartons * 100) / 100,
      remainingGross: Math.round(remainingGross * 100) / 100,
      remainingPcs: Math.round(remainingPcs),
      totalComponentsCount,
      hasAnyShortage,
      hasMissingBom,
      achievementPct,
      overallStatus,
    };
  }, [masterItems, targetInCartons, conversionFactors]);

  // ── Per Piece Weight (KG) of the primary Finished Good ─────────────────────
  // Authoritative value from the Item Master (weightPerPiece); the factory
  // standard default is only used when the item carries no weight at all.
  const primaryItemId = masterItems[0]?.itemId;
  const fgPerPieceWeightKg = useMemo(() => {
    const fromMaster = toNum(fgItems.find((f) => f.id === primaryItemId)?.weightPerPiece);
    return fromMaster > 0 ? fromMaster : DEFAULT_PER_PIECE_WEIGHT_KG;
  }, [fgItems, primaryItemId]);

  // ── Component-wise Rejection / Scrap (KG ⇄ PCS via each component's weight) ─
  // Packing produces complete final-good assemblies: rejection is captured per
  // raw-material row and ADDED to that component's consumption (Required +
  // Rejected deducted from its source store). The packed FG quantity is never
  // reduced. Row Rejection % = RejKG ÷ (ReqKG + RejKG) × 100.
  const computeRowRejection = useCallback(
    (comp: BomComponentItem): PackingComponentRejectionCalc =>
      computeComponentRejection({
        unit: comp.rejectionUnit || 'KG',
        quantity: comp.rejectionQty,
        perPieceWeightKg: comp.weightPerPieceKg,
        requiredPcs: comp.requiredPcs,
      }),
    []
  );

  // Aggregated component-wise scrap across all Finished Good rows (for summary
  // tags, the success modal and the structured remarks). Rows carrying an
  // operator scrap reason also aggregate into `reasons` for the audit string.
  const componentScrap = useMemo(() => {
    let pcs = 0;
    let kg = 0;
    let rowsWithScrap = 0;
    const detail: string[] = [];
    const reasons: string[] = [];
    for (const m of masterItems) {
      for (const c of m.components) {
        const r = computeRowRejection(c);
        if (r.rejectionPcs > 0) {
          pcs += r.rejectionPcs;
          kg += r.rejectionKg;
          rowsWithScrap += 1;
          detail.push(`${c.componentItemCode}=${r.rejectionPcs}`);
          const reason = (c.rejectionRemarks || '').trim();
          if (reason) reasons.push(`${c.componentItemCode}: ${reason}`);
        }
      }
    }
    return {
      pcs,
      kg: Math.round(kg * 1000) / 1000,
      rowsWithScrap,
      detail: detail.join(', '),
      reasons: reasons.join('; '),
    };
  }, [masterItems, computeRowRejection]);

  // ── Shared cell renderers: [KG | PCS] toggle + paired inputs + remarks ────
  // Used by BOTH rejection tables (Full layout expanded row and Executive
  // layout breakdown). The active unit's input is editable; the peer input is
  // auto-populated (read-only) through the component's own Per Piece Weight.
  const renderRejectionEntryCell = (masterKey: string, comp: BomComponentItem) => {
    const r = computeRowRejection(comp);
    const unit = comp.rejectionUnit || 'KG';
    return (
      <div className="rej-entry-block">
        <div className="rej-toggle-row">
          <Segmented
            size="small"
            value={unit}
            onChange={(v) => handleComponentRejectionUnitChange(masterKey, comp.key, v as 'KG' | 'PCS')}
            options={[
              { label: 'KG', value: 'KG' },
              { label: 'PCS', value: 'PCS' },
            ]}
          />
          <span className="rej-toggle-hint">
            {r.perPieceWeightKg > 0
              ? `1 PC = ${formatNumber(r.perPieceWeightKg, 4)} KG`
              : 'Set Wt/Pc in Item Master'}
          </span>
        </div>
        <div className="rej-pair">
          <InputNumber
            controls={false}
            min={0}
            inputMode="decimal"
            className={`hp-rej-input${unit === 'PCS' ? ' rej-input-ro' : ''}`}
            disabled={unit === 'PCS'}
            style={{ width: '100%', fontSize: 13 }}
            value={unit === 'KG' ? comp.rejectionQty : r.rejectionKg}
            onChange={(v) => handleComponentRejectionChange(masterKey, comp.key, 'KG', v)}
            addonAfter="KG"
          />
          <InputNumber
            controls={false}
            min={0}
            inputMode="numeric"
            className={`hp-rej-input${unit === 'KG' ? ' rej-input-ro' : ''}`}
            disabled={unit === 'KG'}
            style={{ width: '100%', fontSize: 13 }}
            value={unit === 'PCS' ? comp.rejectionQty : r.rejectionPcs}
            onChange={(v) => handleComponentRejectionChange(masterKey, comp.key, 'PCS', v)}
            addonAfter="PCS"
          />
        </div>
      </div>
    );
  };

  const renderRejectionRemarksCell = (masterKey: string, comp: BomComponentItem) => {
    const curVal = comp.rejectionRemarks || undefined;
    const compSearch = rejectionSearchByComp[comp.key] || '';

    // If search text is present and does not exist in options, prepend a dynamic "+ Add" choice
    let currentOptions = rejectionReasonOptions;
    if (compSearch && compSearch.trim()) {
      const trimmed = compSearch.trim();
      const exists = currentOptions.some(
        (o) => o.value.toLowerCase() === trimmed.toLowerCase() || o.label.toLowerCase() === trimmed.toLowerCase()
      );
      if (!exists) {
        currentOptions = [
          { value: trimmed, label: `✨ + Add "${trimmed}" as New Fault` },
          ...currentOptions,
        ];
      }
    }
    if (curVal && !currentOptions.some((o) => o.value === curVal)) {
      currentOptions = [{ value: curVal, label: curVal }, ...currentOptions];
    }

    return (
      <Select
        size="small"
        showSearch
        allowClear
        popupMatchSelectWidth={false}
        style={{ width: '100%', minWidth: 165 }}
        placeholder="Select / Add fault..."
        value={curVal}
        onSearch={(txt) => {
          setRejectionSearchByComp((prev) => ({ ...prev, [comp.key]: txt }));
        }}
        filterOption={(input, option) => {
          const text = `${option?.label ?? ''} ${option?.value ?? ''}`.toLowerCase();
          return text.includes(input.toLowerCase());
        }}
        onChange={(val) => {
          if (!val) {
            handleComponentRemarksChange(masterKey, comp.key, '');
            setRejectionSearchByComp((prev) => ({ ...prev, [comp.key]: '' }));
            return;
          }
          const added = handleAddCustomRejectionReason(String(val));
          handleComponentRemarksChange(masterKey, comp.key, added || String(val));
          setRejectionSearchByComp((prev) => ({ ...prev, [comp.key]: '' }));
        }}
        onInputKeyDown={(e) => {
          if (e.key === 'Enter' && compSearch && compSearch.trim()) {
            e.preventDefault();
            e.stopPropagation();
            const added = handleAddCustomRejectionReason(compSearch.trim());
            handleComponentRemarksChange(masterKey, comp.key, added);
            setRejectionSearchByComp((prev) => ({ ...prev, [comp.key]: '' }));
          }
        }}
        options={currentOptions}
        dropdownRender={(menu) => (
          <>
            {menu}
            <Divider style={{ margin: '4px 0' }} />
            <div
              style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px 6px' }}
              onMouseDown={(e) => e.preventDefault()}
            >
              <Input
                size="small"
                placeholder="Type new fault (e.g. Head Crack)..."
                value={newRejectionReasonInput}
                onChange={(e) => setNewRejectionReasonInput(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                onPressEnter={(e) => {
                  e.stopPropagation();
                  if (newRejectionReasonInput.trim()) {
                    const added = handleAddCustomRejectionReason(newRejectionReasonInput.trim());
                    handleComponentRemarksChange(masterKey, comp.key, added);
                  }
                }}
              />
              <Button
                type="primary"
                size="small"
                icon={<PlusOutlined />}
                onClick={(e) => {
                  e.stopPropagation();
                  if (newRejectionReasonInput.trim()) {
                    const added = handleAddCustomRejectionReason(newRejectionReasonInput.trim());
                    handleComponentRemarksChange(masterKey, comp.key, added);
                  }
                }}
              >
                + Add
              </Button>
            </div>
          </>
        )}
      />
    );
  };

  // ── Dynamic Customer dropdown options (ACTIVE records from Customer List + SAFETY STOCK) ──
  const customerOptions = useMemo(() => {
    const opts = filterCustomersByDivision(customers, watchedDivisionId || selectedDivisionId).map((c) => ({
      value: String(c.name || c.companyName),
      label: `${c.name || c.companyName}${c.customerCode ? ` (${c.customerCode})` : ''}`,
    }));

    // Add Safety Stock buffer build option prominently at the top
    opts.unshift({
      value: 'SAFETY STOCK',
      label: '🛡️ SAFETY STOCK (Buffer / No Order)',
    });

    if (selectedCustomer && !opts.some((o) => o.value === selectedCustomer)) {
      opts.unshift({ value: selectedCustomer, label: selectedCustomer });
    }
    return opts;
  }, [customers, selectedCustomer, watchedDivisionId, selectedDivisionId]);

  const packingSocChoices = (socChoices[masterItems[0]?.itemId] ?? [])
    .filter((choice) => choice.customer.toLowerCase().trim() === selectedCustomer?.toLowerCase().trim()
      && masterItems.every(({ itemId }) => !itemId || socChoices[itemId]?.some((option) => option.id === choice.id)));

  // Handle Customer selection change
  const handleCustomerChange = (val?: string) => {
    setSelectedCustomer(val || undefined);
    form.setFieldsValue({ customerName: val });

    const nextSoc = val === 'SAFETY STOCK' ? 'SAFETY_STOCK' : '';
    setSocNo(nextSoc);
    form.setFieldsValue({ customerSocNo: nextSoc });
  };

  const handleSocChange = (selectedSoc: string) => {
    setSocNo(selectedSoc);
    form.setFieldsValue({ customerSocNo: selectedSoc });
  };

  // Load Inventory & Sales Order impact for the inspected item
  useEffect(() => {
    if (!inspectedItemId) return;
    let active = true;
    async function fetchImpact() {
      try {
        const res: any = await apiService.get(`/sales/finished-goods/item-availability/${inspectedItemId}`);
        if (!active) return;
        if (res && res.data) {
          const d = res.data;
          const curr = toNum(d.currentPhysicalStock ?? d.physicalStock ?? 12800);
          const orders = toNum(d.allocatedCommittedStock ?? d.committedStock ?? 8640);
          const avail = Math.max(0, curr - orders);
          const safety = toNum(d.safetyStock ?? 10000);
          const position = avail - safety;
          setInventoryImpact({
            itemId: inspectedItemId,
            itemCode: d.itemCode || 'FG-ITEM',
            itemName: d.itemName || 'Finished Goods Item',
            currentFgInventoryPcs: curr,
            pendingSalesOrderDemandPcs: orders,
            availableAfterOrdersPcs: avail,
            safetyStockPcs: safety,
            safetyStockPositionPcs: position,
            isShortage: position < 0,
          });
        }
      } catch { }
    }
    fetchImpact();
    return () => { active = false; };
  }, [inspectedItemId]);

  // Open Save Confirmation & Review Modal
  const handleOpenSaveReviewModal = async () => {
    try {
      await form.validateFields();
    } catch {
      // allow fallback
    }
    const primaryItem = masterItems[0];
    if (layoutMode === 'executive' && !selectedCustomer) {
      message.warning('Please select a Customer before saving.');
      return;
    }
    if (!primaryItem || !primaryItem.itemId) {
      message.error('Please select a Finished Good Item before saving.');
      return;
    }
    if (primaryItem.bomLoading) {
      message.info('BOM components are still loading. Please wait a moment.');
      return;
    }
    if (!primaryItem.cartons || primaryItem.cartons <= 0) {
      message.warning('Cartons count must be at least 1 to record packing production.');
      return;
    }
    const unconfiguredItem = masterItems.find((m) => (!m.bom && (!m.components || m.components.length === 0)) || m.bomError);
    if (unconfiguredItem) {
      message.error(
        `No active BOM is available for this Finished Good (${unconfiguredItem.itemCode}). Hand Packing cannot be completed until a valid BOM is configured.`
      );
      return;
    }
    const overRejected = masterItems
      .flatMap((m) => m.components)
      .find((c) => computeRowRejection(c).exceedsRequired);
    if (overRejected) {
      const r = computeRowRejection(overRejected);
      message.error(
        `Component Rejection for ${overRejected.componentItemCode} (${formatNumber(r.rawRejectionPcs, 0)} PCS) exceeds its required quantity (${formatNumber(overRejected.requiredPcs, 0)} PCS). Please correct the Rejection entry in the component table.`
      );
      return;
    }
    setSaveReviewModalVisible(true);
  };

  // Save Hand Packing Entry to Production Entry API
  const handleSave = async () => {
    try {
      let values: any = {};
      try {
        values = await form.validateFields();
      } catch {
        values = form.getFieldsValue(true) || {};
      }
      const formValues = { ...form.getFieldsValue(true), ...(values || {}) };

      const primaryItem = masterItems[0];
      if (!selectedCustomer) {
        message.error('Please select a Customer / Target before saving.');
        return;
      }
      if (selectedCustomer !== 'SAFETY STOCK' && !socNo) {
        message.error('Please select or enter the SOC # before saving.');
        return;
      }
      if (!selectedBagStyle) {
        message.error('Please select or enter the Bag Style before saving.');
        return;
      }
      if (!selectedLine) {
        message.error('Please select the Packing Line before saving.');
        return;
      }
      if (!primaryItem || !primaryItem.itemId) {
        message.error('Please select a Finished Good Item before saving.');
        return;
      }

      if (!primaryItem.cartons || primaryItem.cartons <= 0) {
        message.warning('Cartons count must be at least 1 to record packing production.');
        return;
      }

      // SOC Fulfillment Validation: Prevent saving if the item is already 100% packed for this customer SOC!
      if (activeSocOrder && activeSocOrder.items && activeSocOrder.items.length > 0) {
        const soItem = activeSocOrder.items.find((it: any) =>
          it.itemId === primaryItem.itemId ||
          it.item?.id === primaryItem.itemId ||
          it.item?.itemCode === primaryItem.itemCode
        );
        if (soItem) {
          const qtyGross = Number(soItem.quantity) || 0;
          const fgFactors = getItemPackagingFactors(primaryItem.itemCode, primaryItem.itemName);
          const ctnFromOrder = soItem.packageQuantity || soItem.pkg_quantity || soItem.pkgQuantity;
          const totalOrderedCartons = ctnFromOrder ? Number(ctnFromOrder) : Math.round(qtyGross / fgFactors.grossPerCarton);

          const packedInfo = socPackedStats[soItem.itemId] || socPackedStats[soItem.item?.id] || socPackedStats[primaryItem.itemCode] || { packedCartons: 0 };
          // The SOC summary already leaves out the entry being edited.
          const alreadyPackedCartons = Math.max(0, Number(packedInfo.packedCartons || 0));
          const remainingCartons = Math.max(0, totalOrderedCartons - alreadyPackedCartons);

          if (totalOrderedCartons > 0 && remainingCartons === 0) {
            Modal.error({
              title: 'Packing Blocked: SOC Allocation Completed',
              content: (
                <div style={{ fontSize: 13, lineHeight: 1.6 }}>
                  <p style={{ color: '#ef4444', fontWeight: 700, fontSize: 15, margin: '6px 0' }}>
                    Cannot save extra packing!
                  </p>
                  <p>
                    Item <strong>{primaryItem.itemCode}</strong> is already <strong>100% completed</strong> ({alreadyPackedCartons}/{totalOrderedCartons} Cartons) for <strong>SOC #{socNo}</strong>.
                  </p>
                  <p style={{ color: '#64748b', fontSize: 12 }}>
                    The system does not allow packing beyond the approved Sales Order Confirmation balance.
                  </p>
                </div>
              ),
              okText: 'Close',
            });
            return;
          }

          if (primaryItem.cartons > remainingCartons) {
            Modal.error({
              title: 'Packing Blocked: Exceeds Remaining SOC Balance',
              content: (
                <div style={{ fontSize: 13, lineHeight: 1.6 }}>
                  <p style={{ color: '#ef4444', fontWeight: 700, fontSize: 15, margin: '6px 0' }}>
                    Entered quantity exceeds SOC requirement!
                  </p>
                  <p>
                    You are trying to pack <strong>{primaryItem.cartons} Cartons</strong>, but only <strong>{remainingCartons} Cartons</strong> remain to be packed on <strong>SOC #{socNo}</strong>.
                  </p>
                  <div style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: 6, margin: '10px 0', border: '1px solid #e2e8f0' }}>
                    <div>Total Ordered: <strong>{totalOrderedCartons} CTN</strong></div>
                    <div>Already Packed: <strong>{alreadyPackedCartons} CTN</strong></div>
                    <div style={{ color: '#0284c7', fontWeight: 700 }}>Maximum Allowed Balance: <strong>{remainingCartons} CTN</strong></div>
                  </div>
                </div>
              ),
              okText: 'Understood',
            });
            return;
          }
        }
      }

      const unconfiguredItem = masterItems.find((m) => !m.bom || m.bomError);
      if (unconfiguredItem) {
        message.error(`No active BOM is available for this Finished Good (${unconfiguredItem.itemCode}). Hand Packing cannot be completed until a valid BOM is configured.`);
        return;
      }

      // Check for nipple shortages in WH-002:
      const nippleComp = primaryItem.components.find(
        (c) => (c.componentItemName?.toLowerCase().includes('nipple') || c.componentItemCode?.toLowerCase().includes('np')) && !c.packWithoutNipple
      );
      const nippleManagedByCompletion = !!editingEntryId && !!editOwnConsumptionRef.current?.nippleManagedByCompletion;
      if (nippleComp && !nippleManagedByCompletion && Number(nippleComp.availableGross || 0) < Number(nippleComp.requiredGross || 0)) {
        const reqGross = Number(nippleComp.requiredGross || 0);
        const availGross = Number(nippleComp.availableGross || 0);
        const diffGross = Math.round((reqGross - availGross) * 100) / 100;
        const reqPcs = Number(nippleComp.requiredPcs || (reqGross * 144));
        const availPcs = Number(nippleComp.availablePcs || (availGross * 144));
        const compCode = nippleComp.componentItemCode || 'Nipple';
        const compName = nippleComp.componentItemName || 'Spoke Nipple';
        const compKey = nippleComp.key;

        Modal.confirm({
          title: <span style={{ color: '#f59e0b', fontWeight: 800 }}>⚠️ Nipple Stock Shortage in WH-002!</span>,
          icon: <ExclamationCircleOutlined style={{ color: '#f59e0b' }} />,
          width: 540,
          content: (
            <div style={{ marginTop: 8 }}>
              <p>Insufficient nipple stock in <strong>WH-002 — SPI Nipple Packing Warehouse</strong>:</p>
              <div style={{ background: 'rgba(245, 158, 11, 0.1)', padding: '10px 14px', borderRadius: 6, border: '1px solid #f59e0b', marginBottom: 12 }}>
                <div><strong>Component Item:</strong> {compCode} — {compName}</div>
                <div><strong>Required Nipple:</strong> {reqGross} GRS ({reqPcs.toLocaleString()} PCS)</div>
                <div><strong>Available in Store:</strong> {availGross} GRS ({availPcs.toLocaleString()} PCS)</div>
                <div style={{ color: '#ef4444', fontWeight: 700, marginTop: 4 }}>
                  Shortage: {diffGross} GRS
                </div>
              </div>
              <p style={{ fontWeight: 600 }}>
                This batch cannot be saved as a full assembly without nipple stock. Would you like to hold this batch as <strong>Spokes Only (Held in Safety Stock)</strong>?
              </p>
            </div>
          ),
          okText: '⏳ Pack Without Nipple (Hold in Safety Stock)',
          okButtonProps: { style: { background: '#f59e0b', borderColor: '#f59e0b', fontWeight: 700 } },
          cancelText: 'Cancel (Arrange Nipple First)',
          onOk: async () => {
            handleToggleWithoutNipple(primaryItem.key, compKey, true);
            setTimeout(() => {
              handleSave();
            }, 100);
          },
        });
        return;
      }

      setSaving(true);

      const pcsUom = uoms.find((u) => u.code?.toUpperCase() === 'PCS') || uoms[0];

      // Build component warehouse mapping for backend atomic deduction (exclude deferred without-nipple and excluded components)
      const compWarehouseMap = masterItems.flatMap((m) =>
        m.components
          .filter((c) => !c.packWithoutNipple && !c.excludedFromPacking)
          .map((c) => ({
            itemId: c.componentItemId,
            warehouseId: c.sourceWarehouseId || formValues.rawMaterialWarehouseId,
          }))
      );

      // Component-wise Rejection / Scrap: rejected pieces of each raw-material
      // component are ADDED to that component's consumption requirement, so the
      // component's source store is deducted Required + Rejected. The packed
      // Finished Good quantity is NEVER reduced (packing produces complete
      // final-good assemblies) — actualQuantity = full packed PCS, and the
      // entry-level scrapQuantity stays 0.
      const componentRejections = masterItems.flatMap((m) =>
        m.components
          .filter((c) => !c.excludedFromPacking)
          .map((c) => ({ comp: c, calc: computeRowRejection(c) }))
          .filter(({ calc }) => calc.rejectionPcs > 0)
          .map(({ comp, calc }) => ({
            itemId: comp.componentItemId,
            componentItemCode: comp.componentItemCode,
            componentItemName: comp.componentItemName,
            warehouseId: comp.sourceWarehouseId || formValues.rawMaterialWarehouseId,
            quantityPcs: calc.rejectionPcs,
            quantityKg: calc.rejectionKg,
            weightPerPieceKg: calc.perPieceWeightKg,
            rejectionPct: calc.rejectionPct,
            // Operator scrap reason for THIS component row ("Head Crack", …)
            // — persisted by the backend into the PRODUCTION_SCRAP audit note.
            remarks: (comp.rejectionRemarks || '').trim() || undefined,
          }))
      );
      const hasComponentScrap = componentRejections.length > 0;
      const componentScrapRemarks = hasComponentScrap
        ? ` | Part Rejection: ${componentScrap.pcs} PCS (${componentScrap.kg} KG) | Reject Detail: ${componentScrap.detail}`
        : '';
      const componentScrapReasonsRemarks = componentScrap.reasons
        ? ` | Fault Reasons: ${componentScrap.reasons}`
        : '';

      // Organization hierarchy: the OPERATOR'S division (from the form, else
      // the screen's selected division) → its packing section. Nothing falls
      // back to another division's hard-coded ids.
      const allowedIds = new Set(allowedDivisionsRef.current.map((d) => d.id));
      const isAllowedDiv = (id?: string) => !!id && divisions.some((d: any) => d.id === id) && (allowedIds.size === 0 || allowedIds.has(id));
      const resolvedDivisionId = isAllowedDiv(formValues.divisionId)
        ? formValues.divisionId
        : (isAllowedDiv(selectedDivisionId) ? selectedDivisionId : '');
      if (!resolvedDivisionId) {
        setSaving(false);
        message.error('Please select your Division before saving this packing entry.');
        return;
      }

      const packingSec = sections.find((s: any) =>
        s.divisionId === resolvedDivisionId &&
        (((s.sectionCode || '').toUpperCase() === 'SEC-013') || (s.name || '').toLowerCase().includes('pack'))
      ) || sections.find((s: any) => s.divisionId === resolvedDivisionId);
      const resolvedSectionId = formValues.sectionId && sections.some((s: any) => s.id === formValues.sectionId && (!s.divisionId || s.divisionId === resolvedDivisionId))
        ? formValues.sectionId
        : (packingSec?.id || undefined);

      // 3. Department: strictly user-selected active packing department (e.g. Spoke Packing vs Nipple Packing).
      // Any hidden hardcoded auto-allocations are disabled as per strict SOP.
      const userSelectedDeptId = selectedPackingDeptId || formValues.departmentId;
      if (!userSelectedDeptId) {
        message.error('Please select the Packing Department (e.g., Spoke Packing vs Nipple Packing) before submitting.');
        return;
      }

      const formDept = departments.find((d: any) => d.id === userSelectedDeptId);
      if (!formDept || formDept.status !== 'ACTIVE') {
        message.error('The selected Packing Department is invalid or inactive. Please select a valid Packing Department.');
        return;
      }

      const resolvedDepartmentId = formDept.id;

      // Section alignment: ensure section matches resolvedDepartmentId's sectionId if defined
      const resolvedDeptObj = formDept;
      const alignedSectionId = (resolvedDeptObj && resolvedDeptObj.sectionId) ? resolvedDeptObj.sectionId : resolvedSectionId;

      const activeShift = shifts.find((s: any) => s.id === (selectedShiftId || formValues.shiftId)) || shifts[0];
      const rawShiftId = selectedShiftId || formValues.shiftId || activeShift?.id;
      const resolvedShiftId = (rawShiftId && rawShiftId.length === 36) ? rawShiftId : '7b376b7c-e668-48ba-8914-ab04d06709d2';

      const activeBatchNo = currentBatchNo || formValues.packingNo || `PKG-${dayjs().format('YYYY')}-0001`;
      const activeSocNo = socNo || formValues.customerSocNo || 'N/A';
      const activeCust = selectedCustomer || formValues.customerName || 'Open Market / General Stock';
      const activeStyle = selectedBagStyle || formValues.packagingStyle || 'White Poly Bag with Brand Sticker';
      // Production Entry Date — the operator-adjustable calendar day of the
      // production event (both the canonical entryDate field and its explicit
      // `productionDate` alias accepted by the Create/Update DTOs carry it).
      // Store value first (the Form.Item picker writes it), controlled state
      // second (the executive header picker drives it) — the day the operator
      // sees on screen is ALWAYS the day that gets submitted.
      const entryDateSource = formValues.entryDate || entryDate;
      const parsedEntryDate = dayjs.isDayjs(entryDateSource) ? entryDateSource : dayjs(entryDateSource);
      const activeEntryDate = parsedEntryDate.isValid()
        ? parsedEntryDate.format('YYYY-MM-DD')
        : defaultProductionEntryDate().format('YYYY-MM-DD');

      const comps = primaryItem.components || [];
      const hasInnerExcluded = primaryItem.components.some((c) => c.excludedFromPacking && (c.componentItemName?.toLowerCase().includes('inner') || c.componentItemCode?.toLowerCase().includes('inn')));
      const hasOuterExcluded = primaryItem.components.some((c) => c.excludedFromPacking && (c.componentItemName?.toLowerCase().includes('outer') || c.componentItemCode?.toLowerCase().includes('out')));
      const withoutNippleComps = primaryItem.components.filter((c) => c.packWithoutNipple);
      const isWithoutNippleBatch = withoutNippleComps.length > 0;
      const activePackingMode: 'FULL_SET' | 'INNER_ONLY' | 'OUTER_ONLY' | 'WITHOUT_NIPPLE' = (
        (hasInnerExcluded && !hasOuterExcluded)
          ? 'OUTER_ONLY'
          : (hasOuterExcluded && !hasInnerExcluded)
            ? 'INNER_ONLY'
            : (isWithoutNippleBatch ? 'WITHOUT_NIPPLE' : 'FULL_SET')
      );

      // Total Batch Weight: sum the exact component requirements if loaded (BOM components), or fallback to computeFgBatchWeightKg.
      // Excludes components that are excluded from packing OR deferred (packed without nipple).
      const computedCompsWeightKg = comps.length > 0
        ? Math.round(comps.reduce((s, c) => {
            if (c.excludedFromPacking || c.packWithoutNipple) return s;
            const r = computeRowRejection(c);
            const wpp = r.perPieceWeightKg > 0 ? r.perPieceWeightKg : lookupComponentWeightPerPieceKg(c.componentItemCode, c.componentItemName);
            return s + ((c.requiredPcs || 0) * wpp);
          }, 0) * 10) / 10
        : 0;
      const computedBatchWeightKg = computedCompsWeightKg > 0
        ? computedCompsWeightKg
        : computeFgBatchWeightKg(primaryItem.itemCode, primaryItem.itemName, primaryItem.cartons, isWithoutNippleBatch);

      const chosenNippleComp = primaryItem.components.find((c) => c.componentItemName?.toLowerCase().includes('nipple') || c.componentItemCode?.toLowerCase().includes('np'));
      const chosenNippleCode = chosenNippleComp?.componentItemCode || '';

      const compsDetail = primaryItem.components.map((c) => {
        const isInner = c.componentItemName?.toLowerCase().includes('inner') || c.componentItemCode?.toLowerCase().includes('inn');
        const isOuter = c.componentItemName?.toLowerCase().includes('outer') || c.componentItemCode?.toLowerCase().includes('out');
        const isNipple = c.componentItemName?.toLowerCase().includes('nipple') || c.componentItemCode?.toLowerCase().includes('np');
        const isExcluded = Boolean(c.excludedFromPacking || (activePackingMode === 'OUTER_ONLY' && isInner) || (activePackingMode === 'INNER_ONLY' && isOuter));
        const pcs = isExcluded ? 0 : (c.requiredPcs || 0);
        const gross = isExcluded ? '0 GRS' : `${c.requiredGross || 0} GRS`;
        const r = computeRowRejection(c);
        const wpp = r.perPieceWeightKg > 0 ? r.perPieceWeightKg : lookupComponentWeightPerPieceKg(c.componentItemCode, c.componentItemName);
        const kg = Math.round(pcs * wpp * 10) / 10;
        return {
          key: c.key,
          componentItemId: c.componentItemId,
          componentItemCode: c.componentItemCode,
          componentItemName: c.componentItemName,
          store: c.sourceWarehouseId ? (warehouses.find((w: any) => w.id === c.sourceWarehouseId)?.name || 'Source Store') : 'Source Store',
          grossPerCarton: c.grossPerCarton,
          reqGross: gross,
          reqPcs: pcs,
          reqKg: kg,
          wpp: String(wpp),
          excluded: isExcluded,
          isNipple,
          isInner,
          isOuter,
          packWithoutNipple: Boolean(c.packWithoutNipple),
        };
      });

      const payload: any = {
        packingMode: activePackingMode,
        divisionId: resolvedDivisionId,
        sectionId: alignedSectionId,
        departmentId: resolvedDepartmentId,
        entryDate: activeEntryDate,
        productionDate: activeEntryDate,
        shiftId: resolvedShiftId,
        machineId: null,
        machineNo: activeBatchNo ? `HAND-PACK-${activeBatchNo}-${Date.now().toString().slice(-4)}` : `HAND-PACK-01-${Date.now().toString().slice(-4)}`,
        operatorName: formValues.operatorName || currentUserName,
        supervisorName: formValues.supervisorName || currentUserName,
        itemId: primaryItem.itemId,
        uomId: pcsUom?.id,
        targetQuantity: targetInPcs || ((targetCartons || primaryItem.targetCartons || 125) * conversionFactors.pcsPerCarton),
        // Full packed quantity: component-wise rejection never reduces the FG output.
        actualQuantity: primaryItem.quantityPcs,
        // Part Rejection quantity in PCS (rejected parts during packing inspection)
        scrapQuantity: componentScrap.pcs > 0 ? componentScrap.pcs : 0,
        runningHours: 8 + Number(overtimeHours || 0),
        overtimeHours: Number(overtimeHours || 0),
        downtimeHours: 0,
        postToInventory: true,
        warehouseId: primaryItem.destinationWarehouseId || formValues.warehouseId || '2f6aabde-69c1-4068-a0ea-b0fe1b8fb0b5',
        rawMaterialWarehouseId: formValues.rawMaterialWarehouseId || warehouses[1]?.id || warehouses[0]?.id,
        componentWarehouses: compWarehouseMap,
        componentRejections,
        remarks: (() => {
          const activeDivObj = divisions.find((d: any) => d.id === resolvedDivisionId);
          const activeDivName = activeDivObj?.name || 'Spoke Division';
          const activeDivCode = activeDivObj?.divisionCode || 'DIV-SPD';
          const withoutNippleRemarks = isWithoutNippleBatch
            ? ` | Status: WITHOUT_NIPPLE | Without Nipple: ${withoutNippleComps.map((c) => `${c.componentItemCode} (${c.requiredGross} GRS)`).join(', ')} | Pending Nipple: ${withoutNippleComps.map((c) => `${c.componentItemCode} (${c.requiredGross} GRS / ${c.requiredPcs} PCS)`).join(', ')}`
            : '';
          const spokePackingRemark = activePackingMode === 'OUTER_ONLY'
            ? ' | ONLY_OUTER'
            : (activePackingMode === 'INNER_ONLY'
              ? ' | ONLY_INNER'
              : '');
          const chosenNippleRemark = chosenNippleCode ? ` | NippleCode: ${chosenNippleCode}` : '';
          return `[HAND PACKING] Batch: ${activeBatchNo} | Division: ${activeDivName} | DivCode: ${activeDivCode} | SOC: ${activeSocNo} | Customer: ${activeCust} | Style: ${activeStyle} | Line: ${selectedLine} | OT: ${overtimeHours}h | Cartons: ${primaryItem.cartons} (${primaryItem.gross} Gross / ${primaryItem.quantityPcs} PCS) | Weight: ${computedBatchWeightKg} KG | SpokePackingMode: ${activePackingMode}${chosenNippleRemark}${componentScrapRemarks}${componentScrapReasonsRemarks}${withoutNippleRemarks}${spokePackingRemark}`.trim();
        })(),
        items: masterItems.map((it, idx) => {
          const itemScrap = it.components.reduce((s, c) => s + computeRowRejection(c).rejectionPcs, 0);
          const itemScrapKg = Math.round(it.components.reduce((s, c) => s + computeRowRejection(c).rejectionKg, 0) * 1000) / 1000;
          const itInnerEx = it.components.some((c) => c.excludedFromPacking && (c.componentItemName?.toLowerCase().includes('inner') || c.componentItemCode?.toLowerCase().includes('inn')));
          const itOuterEx = it.components.some((c) => c.excludedFromPacking && (c.componentItemName?.toLowerCase().includes('outer') || c.componentItemCode?.toLowerCase().includes('out')));
          const itSpokeRemark = (itInnerEx && !itOuterEx) ? ' | ONLY_OUTER' : (itOuterEx && !itInnerEx) ? ' | ONLY_INNER' : '';
          return {
            lineNumber: idx + 1,
            itemId: it.itemId,
            uomId: pcsUom?.id,
            targetQuantity: targetInPcs || ((targetCartons || it.targetCartons || 125) * conversionFactors.pcsPerCarton),
            actualQuantity: it.quantityPcs,
            scrapQuantity: itemScrap > 0 ? itemScrap : 0,
            runningHours: 8 + Number(overtimeHours || 0),
            remarks: `${it.cartons} Cartons (${it.gross} Gross) — Customer: ${activeCust} (SOC: ${activeSocNo}) | OT: ${overtimeHours}h${itemScrap > 0 ? ` | Part Rejection: ${itemScrap} PCS (${itemScrapKg} KG)` : ''}${itSpokeRemark}`,
            packingMode: activePackingMode,
          };
        }),
      };

      let res: any = null;
      const wasEditing = !!editingEntryId;
      if (editingEntryId) {
        // A rejected update is shown to the user and the entry stays exactly as
        // it was — it is never deleted and re-created behind their back.
        res = await apiService.put(`/production/entries/${editingEntryId}`, payload);
        setEditingEntryId(null);
        editOwnConsumptionRef.current = null;
      } else {
        res = await apiService.post('/production/entries', payload);
      }
      setSocChoiceRevision((revision) => revision + 1);

      // Auto-increment Batch Number (e.g. PKG-2026-0239 -> PKG-2026-0240)
      const match = activeBatchNo.match(/(\d+)$/);
      const currentNum = match ? parseInt(match[1], 10) : 0;
      const nextNum = currentNum + 1;
      const nextBatchNo = match
        ? activeBatchNo.replace(/(\d+)$/, String(nextNum).padStart(match[1].length, '0'))
        : `${activeBatchNo}-0001`;

      // Optimistically show the new row immediately; the backend re-fetch below replaces it with DB truth
      const savedId = res?.data?.id || res?.id || `saved-${Date.now()}`;
      const newSavedLog: RecentPackingLog = {
        id: String(savedId),
        batchNo: activeBatchNo,
        entryDate: dayjs(activeEntryDate).format('DD/MM/YYYY'),
        entryTime: dayjs().format('hh:mm A'),
        overtimeHours: overtimeHours,
        shiftName: (activeShift?.name || 'General (8:30 AM - 5:30 PM)').replace(/\(N\+OT\)/gi, '').replace(/\(N\)/gi, '').trim(),
        weightKg: computedBatchWeightKg,
        customerName: activeCust,
        socNo: activeSocNo,
        fgItemCode: primaryItem.itemCode || '',
        fgItemName: primaryItem.itemName || '',
        cartons: primaryItem.cartons,
        gross: primaryItem.gross,
        pcs: primaryItem.quantityPcs,
        rejectionPcs: componentScrap.pcs,
        rejectionKg: componentScrap.kg,
        rejectionPct: null,
        rejectionDetail: componentScrap.detail,
        status: isWithoutNippleBatch ? 'WITHOUT_NIPPLE' : 'SAVED',
        withoutNipple: isWithoutNippleBatch,
        pendingNippleCode: withoutNippleComps[0]?.componentItemCode || '',
        pendingNippleGross: withoutNippleComps.reduce((s, c) => s + c.requiredGross, 0),
        pendingNipplePcs: withoutNippleComps.reduce((s, c) => s + c.requiredPcs, 0),
        createdAtMs: Date.now(),
        packingMode: activePackingMode,
        componentsDetail: compsDetail,
        components: primaryItem.components.map((c) => ({
          code: c.componentItemCode,
          gross: c.requiredGross,
        })),
      };
      setRecentSavedEntries((prev) => [newSavedLog, ...prev.filter((p) => p.id !== newSavedLog.id)]);

      // Clear the whole form for the next entry (Shift & Line are kept)
      clearEntryForm(nextBatchNo);
      setLockedSession(null);
      setSaveReviewModalVisible(false);
      setEntryModalOpen(false);
      if (wasEditing) {
        message.success(`Packing Production Entry ${activeBatchNo} updated successfully!`);
      } else {
        message.success(`Packing entry ${activeBatchNo} saved successfully. Form cleared for next entry.`);
      }

      // Re-sync the shift log with the database (shows ALL saved entries, not just this session)
      loadRecentEntries();

      // Trigger the large, framed checkmark corporate result modal
      setPackingSuccessModal({
        open: true,
        batchNo: activeBatchNo,
        fgCode: primaryItem.itemCode || 'FG-SPK',
        fgName: primaryItem.itemName || primaryItem.itemCode,
        customerName: `${activeCust} | ${activeSocNo}`,
        packedText: `${primaryItem.cartons} Cartons (${primaryItem.gross} Gross / ${formatNumber(primaryItem.quantityPcs)} PCS)`,
        rejectionText: hasComponentScrap
          ? `Component Scrap: ${formatNumber(componentScrap.pcs, 0)} PCS (${formatNumber(componentScrap.kg, 3)} KG) across ${componentScrap.rowsWithScrap} component(s) — added to component consumption, FG quantity unchanged${componentScrap.reasons ? ` · Reasons: ${componentScrap.reasons}` : ''}`
          : '',
        deductionsSummary: `${primaryItem.components?.length || 0} Components Deducted (Spokes & Nipples)`,
        department: `${divisions.find((d: any) => d.id === resolvedDivisionId)?.name || 'Spoke Division (SPD)'} > ${departments.find((dpt: any) => dpt.id === resolvedDepartmentId)?.name || 'SPD Packing Dept'}`,
      });

      if (!isSubTab && layoutMode !== 'executive') {
        const newEntryId = res?.data?.id || res?.id;
        if (newEntryId) {
          navigate(`/production/entries/${newEntryId}`);
        } else {
          navigate('/production/entries');
        }
      }
    } catch (err: any) {
      console.error('Failed to save Packing Production Entry', err);
      const resMsg = err?.response?.data?.message;
      let errMsg = 'Failed to save Packing Production Entry. Please verify all required fields.';
      if (Array.isArray(resMsg)) {
        errMsg = resMsg.join(' | ');
      } else if (typeof resMsg === 'string') {
        errMsg = resMsg;
      } else if (err?.message) {
        errMsg = err.message;
      }
      message.error(errMsg);
      Modal.error({
        title: 'Packing Production Entry Save Failed',
        centered: true,
        width: 540,
        content: (
          <div style={{ marginTop: 12 }}>
            <div
              style={{
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                borderRadius: 8,
                padding: '12px 16px',
                color: '#ef4444',
                fontWeight: 600,
                fontSize: 14,
                wordBreak: 'break-word',
              }}
            >
              {errMsg}
            </div>
            <p style={{ marginTop: 12, marginBottom: 0, fontSize: 13, color: 'var(--theme-text-secondary)' }}>
              Please review the details above and check the required fields, stock availability, or connection before retrying.
            </p>
          </div>
        ),
        okText: 'Close',
      });
    } finally {
      setSaving(false);
      setSaveReviewModalVisible(false);
    }
  };

  // Switch between Machine Production and Hand Packing
  const handleModeSwitch = (val: string) => {
    if (val === 'machine') {
      navigate('/production/entries/new');
    } else {
      setEntryMode('packing');
    }
  };

  // Master Table Columns (Finished Goods)
  const masterColumns = [
    {
      title: '#',
      key: 'idx',
      width: 44,
      align: 'center' as const,
      render: (_: any, __: any, index: number) => (
        <span style={{ fontWeight: 700, color: 'var(--theme-text-secondary)' }}>{index + 1}</span>
      ),
    },
    {
      title: 'Finished Good (Item Code)',
      dataIndex: 'itemId',
      key: 'itemId',
      width: 250,
      render: (val: string, record: PackingMasterItemRow) => {
        const itemOptions = normalizePackingFgItems(fgItems).map((f) => ({
          value: f.id,
          label: `${f.itemCode} — ${f.name}`,
        }));
        if (record.itemId && !itemOptions.some((o) => o.value === record.itemId)) {
          const fallback = DEFAULT_SPOKE_FINISHED_GOODS.find((f) => f.id === record.itemId);
          itemOptions.unshift({
            value: record.itemId,
            label: fallback ? `${fallback.itemCode} — ${fallback.name}` : (record.itemCode ? `${record.itemCode} — ${record.itemName}` : record.itemId),
          });
        }
        return (
          <Select
            showSearch
            optionFilterProp="label"
            style={{ width: '100%', fontWeight: 700 }}
            value={record.itemId || undefined}
            placeholder="Select Finished Good"
            onChange={(newId) => handleProductSelect(record.key, newId)}
            options={itemOptions}
          />
        );
      },
    },
    {
      title: 'Finished Product Name',
      dataIndex: 'itemName',
      key: 'itemName',
      render: (name: string, record: PackingMasterItemRow) => (
        <div>
          <Text strong style={{ fontSize: 13, color: 'var(--theme-text)' }}>
            {name}
          </Text>
          {record.bom && (
            <div style={{ fontSize: 11, color: 'var(--hp-value-info)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
              <span>BOM: <strong>{record.bom.bomCode}</strong> ({record.bom.name})</span>
            </div>
          )}
        </div>
      ),
    },
    {
      title: (
        <span>
          <Tag color="green" style={{ fontSize: 10, marginRight: 4, fontWeight: 800 }}>📥 IN</Tag>
          FG Store
        </span>
      ),
      key: 'destStore',
      width: 200,
      render: (_: any, record: PackingMasterItemRow) => {
        const currentWh = record.destinationWarehouseId || form.getFieldValue('warehouseId');
        const whOptions = warehouses.map((w) => ({
          value: w.id,
          label: `${w.name} (${w.warehouseCode || 'FG'})`,
        }));
        if (currentWh && !whOptions.some((o) => o.value === currentWh)) {
          const fallbackWh = DEFAULT_FACTORY_WAREHOUSES.find((w) => w.id === currentWh);
          whOptions.unshift({
            value: currentWh,
            label: fallbackWh ? `${fallbackWh.name} (${fallbackWh.warehouseCode})` : `FG Store (${currentWh.slice(0, 8)}...)`,
          });
        }
        return (
          <Select
            style={{ width: '100%', fontSize: 12, fontWeight: 600 }}
            value={currentWh}
            onChange={(newWh) => {
              setMasterItems((prev) =>
                prev.map((r) => (r.key === record.key ? { ...r, destinationWarehouseId: newWh } : r))
              );
            }}
            options={whOptions}
          />
        );
      },
    },
    {
      title: 'Cartons (CTN)',
      key: 'cartons',
      width: 120,
      render: (_: any, record: PackingMasterItemRow) => (
        <InputNumber
          controls={false}
          min={0}
          step={1}
          className="hp-num-input hp-num-input--success"
          style={{ width: '100%', fontSize: 13 }}
          value={record.cartons}
          onChange={(v) => handleItemValueChange(record.key, 'cartons', v)}
        />
      ),
    },
    {
      title: 'Gross (GRS)',
      key: 'gross',
      width: 120,
      render: (_: any, record: PackingMasterItemRow) => (
        <InputNumber
          controls={false}
          min={0}
          step={10}
          className="hp-num-input hp-num-input--info"
          style={{ width: '100%', fontSize: 13 }}
          value={record.gross}
          onChange={(v) => handleItemValueChange(record.key, 'gross', v)}
        />
      ),
    },
    {
      title: 'Quantity (PCS)',
      key: 'quantityPcs',
      width: 140,
      render: (_: any, record: PackingMasterItemRow) => (
        <InputNumber
          controls={false}
          min={0}
          step={conversionFactors.pcsPerGross}
          style={{ width: '100%', fontWeight: 700, fontSize: 13 }}
          value={record.quantityPcs}
          onChange={(v) => handleItemValueChange(record.key, 'pcs', v)}
        />
      ),
    },
    {
      title: 'BOM Expansion',
      key: 'bomStatus',
      width: 165,
      render: (_: any, record: PackingMasterItemRow) => {
        if (record.bomLoading) {
          return <Tag icon={<SyncOutlined spin />} color="processing">Loading BOM...</Tag>;
        }
        if (record.bomError) {
          return (
            <Tooltip title={record.bomError}>
              <Tag icon={<WarningFilled />} color="error" style={{ fontWeight: 600 }}>
                NO ACTIVE BOM
              </Tag>
            </Tooltip>
          );
        }
        const hasShortage = record.components.some((c) => c.stockStatus === 'INSUFFICIENT');
        return (
          <Space direction="vertical" size={2}>
            <Tag icon={<CheckCircleFilled />} color="success" style={{ fontWeight: 700 }}>
              {record.components.length} BOM Components
            </Tag>
            {hasShortage && (
              <Tag color="warning" style={{ fontSize: 10 }}>Stock Shortage</Tag>
            )}
          </Space>
        );
      },
    },
    {
      title: 'Status',
      key: 'status',
      width: 95,
      render: (_: any, record: PackingMasterItemRow) => (
        <Tag
          color={
            record.status === 'NO_BOM'
              ? 'error'
              : record.status === 'ON_TRACK'
                ? 'success'
                : 'warning'
          }
          style={{ fontWeight: 700, fontSize: 11 }}
        >
          {record.status === 'NO_BOM' ? 'Blocked' : record.status === 'ON_TRACK' ? 'Ready' : 'In Progress'}
        </Tag>
      ),
    },
    {
      title: 'Action',
      key: 'action',
      width: 48,
      align: 'center' as const,
      render: (_: any, record: PackingMasterItemRow) => (
        <Popconfirm
          title="Remove this Finished Good packing line?"
          onConfirm={() => handleDeleteMasterItem(record.key)}
          okText="Yes"
          cancelText="No"
        >
          <Button type="text" danger size="small" icon={<DeleteOutlined />} />
        </Popconfirm>
      ),
    },
  ];

  // Expanded Row Render for BOM Components (Detail View)
  const expandedRowRender = (record: PackingMasterItemRow) => {
    if (record.bomLoading) {
      return (
        <div className="hp-comp-shell" style={{ padding: '20px 24px', textAlign: 'center' }}>
          <LoadingState size="small" title="Resolving BOM..." subtitle="Checking live store balances" minHeight={140} />
        </div>
      );
    }

    if (record.bomError) {
      return (
        <div
          className="hp-comp-shell"
          style={{
            padding: '12px 16px',
            background: 'var(--theme-danger-soft)',
            borderLeft: '4px solid var(--theme-danger)',
            borderRadius: 6,
          }}
        >
          <Alert
            message="No Active BOM Configured"
            description={
              <div>
                <div>{record.bomError}</div>
                <div style={{ marginTop: 8 }}>
                  <Button
                    type="primary"
                    size="small"
                    danger
                    onClick={() => navigate(`/production/bom/config?productId=${record.itemId}`)}
                  >
                    Configure BOM for this Finished Good &rarr;
                  </Button>
                </div>
              </div>
            }
            type="error"
            showIcon
          />
        </div>
      );
    }

    const detailColumns = [
      {
        title: '#',
        key: 'cIdx',
        width: 38,
        align: 'center' as const,
        render: (_: any, __: any, idx: number) => idx + 1,
      },
      {
        title: <SplitHead top="Component" bottom="Item" />,
        key: 'componentItem',
        // Stacked ledger cell (ComponentItemCell): bold accent code over the
        // larger category-tinted Item Name — one column instead of two.
        width: 240,
        render: (_: any, comp: BomComponentItem) => <ComponentItemCell comp={comp} />,
      },
      {
        title: (
          <SplitHead
            top={
              <>
                <Tag color="volcano" style={{ fontSize: 9.5, marginRight: 4, fontWeight: 800, padding: '1px 5px', lineHeight: 1.4 }}>
                  📤 OUT
                </Tag>
                Source Store
              </>
            }
            bottom="Warehouse"
          />
        ),
        dataIndex: 'sourceWarehouseId',
        key: 'sourceWarehouseId',
        width: 225,
        render: (_: any, comp: BomComponentItem) => {
          const whOptions = warehouses.map((w) => ({
            value: w.id,
            label: `${w.name} (${w.warehouseCode || 'WH'})`,
          }));
          if (comp.sourceWarehouseId && !whOptions.some((o) => o.value === comp.sourceWarehouseId)) {
            const fallbackWh = DEFAULT_FACTORY_WAREHOUSES.find((w) => w.id === comp.sourceWarehouseId);
            whOptions.unshift({
              value: comp.sourceWarehouseId,
              label: fallbackWh ? `${fallbackWh.name} (${fallbackWh.warehouseCode})` : `Store (${comp.sourceWarehouseId.slice(0, 8)}...)`,
            });
          }
          const isNipple = comp.componentItemName?.toLowerCase().includes('nipple') || comp.componentItemCode?.toLowerCase().includes('np');
          return (
            <div>
              {isNipple ? (
                <Tag
                  color="geekblue"
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    padding: '3px 8px',
                    borderRadius: 4,
                    margin: 0,
                    background: 'rgba(59, 130, 246, 0.12)',
                    border: '1px solid #3b82f6',
                    color: '#60a5fa',
                  }}
                >
                  🔒 WH-002 — SPI Nipple Packing Warehouse
                </Tag>
              ) : (
                <Tag
                  color="cyan"
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    padding: '3px 8px',
                    borderRadius: 4,
                    margin: 0,
                    background: 'rgba(6, 182, 212, 0.12)',
                    border: '1px solid #06b6d4',
                    color: '#22d3ee',
                  }}
                >
                  🔒 SPI-PL-004 — PL Spoke Plating Department
                </Tag>
              )}
              <div style={{ fontSize: 11, color: 'var(--theme-text-secondary)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
                <SwapOutlined />
                <span>Deducted OUT of this store</span>
              </div>
            </div>
          );
        },
      },
      {
        title: <SplitHead top="BOM" bottom="Ratio" align="center" />,
        key: 'bomRatio',
        width: 120,
        align: 'center' as const,
        render: (_: any, comp: BomComponentItem) => {
          const isNipple = comp.componentItemName?.toLowerCase().includes('nipple') || comp.componentItemCode?.toLowerCase().includes('np');
          const grossPerCtn = comp.grossPerCarton || (comp.bomRatio ? Math.round(comp.bomRatio * conversionFactors.grossPerCarton) : (isNipple ? 10 : 5));
          const ratioPcs = comp.bomRatio || (grossPerCtn / conversionFactors.grossPerCarton);
          return (
            <div>
              <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--theme-text)' }}>
                {grossPerCtn} GRS / CTN
              </div>
              <div style={{ fontSize: 11, color: 'var(--hp-value-info)', fontWeight: 600 }}>
                ({parseFloat(ratioPcs.toFixed(3))} PCS / FG)
              </div>
            </div>
          );
        },
      },
      {
        title: <SplitHead top="Required" bottom="Quantity" align="center" />,
        key: 'requiredQuantity',
        width: 140,
        render: (_: any, comp: BomComponentItem) => {
          if (comp.excludedFromPacking) {
            return (
              <div style={{ textAlign: 'center' }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)' }}>0 GRS</span>
                <div style={{ fontSize: 10.5, color: 'var(--theme-text-muted, #94a3b8)' }}>(Excluded)</div>
              </div>
            );
          }
          const isNipple = comp.componentItemName?.toLowerCase().includes('nipple') || comp.componentItemCode?.toLowerCase().includes('np');
          const grossPerCtn = comp.grossPerCarton || (comp.bomRatio ? Math.round(comp.bomRatio * conversionFactors.grossPerCarton) : (isNipple ? 10 : 5));
          const reqGross = comp.requiredGross || Math.round(grossPerCtn * (record.cartons || 50));
          const reqPcs = comp.requiredPcs || Math.round(reqGross * conversionFactors.pcsPerGross);
          return (
            <div>
              <Text strong style={{ fontSize: 13.5, color: 'var(--hp-value-info)' }}>
                {formatNumber(reqGross, reqGross % 1 === 0 ? 0 : 1)} GRS
              </Text>
              <div style={{ fontSize: 11, color: 'var(--theme-text-muted)', fontWeight: 600 }}>
                ({formatNumber(reqPcs, 0)} PCS)
              </div>
            </div>
          );
        },
      },
      {
        title: <SplitHead top="Available" bottom="Stock" align="center" />,
        key: 'availableStock',
        width: 145,
        render: (_: any, comp: BomComponentItem) => {
          const availGross = toNum(comp.availableGross ?? comp.availableStock);
          const availPcs = toNum(comp.availablePcs ?? (availGross * conversionFactors.pcsPerGross));
          if (comp.stockLoading && availGross === 0 && !comp.sourceWarehouseId) {
            return <Spin size="small" />;
          }
          if (comp.stockUnavailable) {
            return <Tag color="default" style={{ fontWeight: 700 }}>Stock unavailable</Tag>;
          }
          const isZero = availGross <= 0;
          const ownBack = toNum(comp.ownAddedBack);
          return (
            <div>
              <span style={{ fontSize: 13, fontWeight: 800, color: isZero ? 'var(--hp-value-danger)' : 'var(--hp-value-success)' }}>
                {formatNumber(availGross, availGross % 1 === 0 ? 0 : 1)} GRS
              </span>
              <div style={{ fontSize: 11, color: isZero ? 'var(--hp-value-danger)' : 'var(--theme-text-muted)', fontWeight: 600 }}>
                ({formatNumber(availPcs, 0)} PCS in store)
              </div>
              {isZero && comp.totalCompanyGross && comp.totalCompanyGross > 0 ? (
                <Tag color="cyan" style={{ fontSize: 10, marginTop: 2 }}>
                  {formatNumber(comp.totalCompanyGross, 0)} GRS in other store
                </Tag>
              ) : null}
              {ownBack > 0 ? (
                <Tag color="blue" style={{ fontSize: 10, marginTop: 2 }} data-testid="own-added-back">
                  incl. {formatNumber(ownBack, 0)} used by this entry
                </Tag>
              ) : null}
            </div>
          );
        },
      },
      {
        title: <SplitHead top="Total" bottom="Deduction" hint="Required + Scrap" />,
        key: 'totalDeduction',
        width: 150,
        render: (_: any, comp: BomComponentItem) => {
          if (comp.excludedFromPacking) {
            return (
              <div style={{ textAlign: 'center' }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)' }}>0 GRS</span>
                <div style={{ fontSize: 10.5, color: 'var(--theme-text-muted, #94a3b8)' }}>(No Deduction)</div>
              </div>
            );
          }
          const r = computeRowRejection(comp);
          const totalGross = Math.round((comp.requiredGross + r.rejectionPcs / conversionFactors.pcsPerGross) * 100) / 100;
          return (
            <div>
              <Text strong style={{ fontSize: 13.5, color: 'var(--hp-value-warning)' }}>
                {formatNumber(totalGross, totalGross % 1 === 0 ? 0 : 1)} GRS
              </Text>
              <div style={{ fontSize: 11, color: 'var(--theme-text-secondary)', fontWeight: 600 }}>
                ({formatNumber(r.totalDeductPcs, 0)} PCS)
              </div>
              {r.rejectionPcs > 0 && (
                <div style={{ fontSize: 10, color: 'var(--hp-value-danger)', fontWeight: 700, marginTop: 1 }}>
                  incl. {formatNumber(r.rejectionPcs, 0)} reject
                </div>
              )}
            </div>
          );
        },
      },
      {
        title: <SplitHead top="Balance &" bottom="Stock Status" align="center" />,
        key: 'remainingAndStatus',
        width: 150,
        align: 'center' as const,
        render: (_: any, comp: BomComponentItem) => {
          if (comp.excludedFromPacking) {
            return (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                <Tag style={{ fontWeight: 800, fontSize: 11, padding: '2px 8px', margin: 0, background: 'rgba(148, 163, 184, 0.15)', color: 'var(--theme-text-muted, #94a3b8)' }}>
                  ⏭️ EXCLUDED
                </Tag>
                <span style={{ fontSize: 10.5, color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600, marginTop: 2 }}>
                  Stock Untouched
                </span>
              </div>
            );
          }
          const r = computeRowRejection(comp);
          const totalDeductGross = comp.requiredGross + r.rejectionPcs / conversionFactors.pcsPerGross;
          const availGross = toNum(comp.availableGross ?? comp.availableStock);
          const remGross = Math.round((availGross - totalDeductGross) * 10) / 10;
          const isOk = remGross >= 0;
          return (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
              <Tag
                color={isOk ? 'success' : 'error'}
                style={{ fontWeight: 800, fontSize: 11.5, padding: '2px 8px', borderRadius: 4, margin: 0 }}
              >
                {isOk ? '✔ OK' : '⚠ SHORT'}
              </Tag>
              <span style={{ fontWeight: 800, color: isOk ? '#22c55e' : '#ef4444', fontSize: 12, marginTop: 2 }}>
                {isOk ? `+${formatNumber(remGross, 1)} GRS OK` : `-${formatNumber(Math.abs(remGross), 1)} GRS Short`}
              </span>
            </div>
          );
        },
      },
      {
        title: <SplitHead top="Part Rejection" bottom="(Defect)" hint="KG ⇄ PCS entry" />,
        key: 'rejectionEntry',
        width: 300,
        render: (_: any, comp: BomComponentItem) => renderRejectionEntryCell(record.key, comp),
      },
      {
        title: <SplitHead top="Part Rejection" bottom="Remarks" hint="Fault reason" />,
        key: 'rejectionRemarks',
        width: 220,
        render: (_: any, comp: BomComponentItem) => renderRejectionRemarksCell(record.key, comp),
      },
      {
        title: <SplitHead top="Part Rejection" bottom="% (KG)" align="center" />,
        key: 'rejectionPct',
        width: 112,
        align: 'center' as const,
        render: (_: any, comp: BomComponentItem) => {
          const r = computeRowRejection(comp);
          if (r.rejectionPcs <= 0) {
            return <span className="hp-dash" style={{ fontSize: 12.5 }}>—</span>;
          }
          return (
            <div>
              <Tag color="red" style={{ fontWeight: 800, fontSize: 11.5, margin: 0 }}>
                {formatNumber(r.rejectionPct, 2)}%
              </Tag>
              <div className="hp-rej-hint" style={{ fontSize: 10 }}>
                {formatNumber(r.rejectionKg, 3)} / {formatNumber(r.totalKg, 3)} KG
              </div>
            </div>
          );
        },
      },
    ];

    return (
      <div className="hp-comp-panel" style={{ margin: '8px 0' }}>
        <div className="hp-comp-toolbar">
          <Space align="center" wrap>
            <Tag color="volcano" style={{ fontWeight: 800, fontSize: 12, padding: '3px 10px' }}>
              📤 DEDUCT FROM STORE (OUT) — RAW MATERIALS & COMPONENTS
            </Tag>
            <span style={{ fontWeight: 800, fontSize: 13, color: 'var(--theme-text)' }}>
              Finished Good: {record.itemCode}
            </span>
            <Tag color="blue" style={{ fontSize: 11, fontWeight: 700 }}>
              Active BOM: {record.bom?.bomCode || 'BOM'}
            </Tag>
            <Button
              type="link"
              size="small"
              style={{ fontSize: 11.5, padding: 0 }}
              onClick={() => {
                if (onNavigateTab) {
                  onNavigateTab('bom-config', { productId: record.itemId });
                } else {
                  navigate(`/production/bom/config?productId=${record.itemId}`);
                }
              }}
            >
              Configure / Edit BOM &rarr;
            </Button>
          </Space>
          <Text type="secondary" style={{ fontSize: 12 }}>
            Consumption for: <strong style={{ color: 'var(--theme-text)' }}>{record.cartons} Cartons</strong> ({record.gross} Gross / {formatNumber(record.quantityPcs, 0)} PCS)
            <span className="hp-comp-hint">
              Rejection is entered per component row — rejected pieces are ADDED to that component's requirement (Required + Scrap deducted from its Source Store).
            </span>
          </Text>
        </div>

        <div className="hp-comp-shell">
          <Table
            dataSource={record.components}
            columns={detailColumns}
            pagination={false}
            size="middle"
            bordered={false}
            rowKey="key"
            scroll={{ x: 'max-content' }}
          />
        </div>
      </div>
    );
  };

  const primaryItem: PackingMasterItemRow = masterItems[0] || ({
    key: 'item-1',
    itemId: DEFAULT_SPOKE_FINISHED_GOODS[0].id,
    itemCode: DEFAULT_SPOKE_FINISHED_GOODS[0].itemCode,
    itemName: DEFAULT_SPOKE_FINISHED_GOODS[0].name,
    unit: 'CTN',
    destinationWarehouseId: undefined,
    quantityPcs: 72000,
    gross: 500,
    cartons: 50,
    targetCartons: 100,
    status: 'PENDING',
    bom: null,
    bomLoading: false,
    bomError: null,
    components: [],
  } as unknown as PackingMasterItemRow);

  const renderReassignModal = () => {
    if (!reassignRow) return null;
    const choices = (socChoices[reassignRow.fgItemId || ''] ?? []).filter((choice) =>
      choice.orderNumber !== reassignRow.socNo && choice.remainingGross + 0.00001 >= reassignRow.pcs / 144);
    return (
      <Modal title="Reassign SOC" open onCancel={() => { if (!reassigning) setReassignRow(null); }}
        okText="Reassign SOC" confirmLoading={reassigning}
        okButtonProps={{ disabled: !choices.some((choice) => choice.orderNumber === reassignTarget) || !reassignReason.trim() }}
        onOk={async () => {
          setReassigning(true);
          try {
            await apiService.patch('/production/open-stock/packing/' + reassignRow.id + '/reassign-soc', {
              targetSoc: reassignTarget, expectedSoc: reassignRow.socNo, reason: reassignReason.trim(),
            });
            message.success('Packing entry reassigned.');
            setReassignRow(null);
            setSocChoiceRevision((revision) => revision + 1);
            void loadRecentEntries({ page: 1 });
          } catch (error: any) {
            message.error(error?.response?.data?.message || 'Could not reassign the packing entry.');
          } finally {
            setReassigning(false);
          }
        }}>
        <Space direction="vertical" style={{ width: '100%' }}>
          <Typography.Text>{reassignRow.entryNumber || reassignRow.batchNo} · {reassignRow.fgItemCode} · {formatNumber(reassignRow.cartons, 2)} CTN / {formatNumber(reassignRow.gross, 2)} GRS</Typography.Text>
          <Typography.Text type="secondary">Current SOC: {reassignRow.socNo}</Typography.Text>
          <Select aria-label="Destination SOC" placeholder="Select a destination SOC" style={{ width: '100%' }}
            showSearch optionFilterProp="label" value={reassignTarget} onChange={setReassignTarget}
            options={choices.map((choice) => ({
              value: choice.orderNumber,
              label: choice.orderNumber + ' · ' + choice.customer + ' · ' + formatNumber(choice.remainingGross, 2) + ' GRS remaining',
            }))}
            notFoundContent="No eligible SOC has enough remaining quantity" />
          <Input.TextArea aria-label="Reason" placeholder="Enter the reassignment reason" maxLength={500}
            value={reassignReason} onChange={(event) => setReassignReason(event.target.value)} />
        </Space>
      </Modal>
    );
  };

  const renderSaveReviewModal = () => (
    <Modal
      open={saveReviewModalVisible}
      zIndex={1500}
      onCancel={() => !saving && setSaveReviewModalVisible(false)}
      footer={null}
      closable={!saving}
      centered
      width={590}
      styles={{
        mask: { zIndex: 1490 },
        wrapper: { zIndex: 1500 },
      }}
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <SaveOutlined style={{ color: '#059669', fontSize: 20 }} />
          <span style={{ fontSize: 16, fontWeight: 700 }}>
            Review & Confirm Hand Packing Production Entry
          </span>
        </div>
      }
    >
      <div style={{ padding: '8px 0' }}>
        <Alert
          message="Packing Production Entry Review"
          description="Please verify customer specifications, carton quantity, and BOM inventory deductions before confirming."
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
        />

        <div style={{ position: 'relative', background: 'var(--theme-surface-alt, #0f172a)', border: '1px solid var(--theme-border, #334155)', borderRadius: 8, padding: 14, marginBottom: 16 }}>
          {saving && (
            <div
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                background: 'rgba(15, 23, 42, 0.92)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 100,
                borderRadius: 8,
              }}
            >
              <Spin size="large" />
              <div style={{ marginTop: 14, fontWeight: 700, fontSize: 15, color: '#10b981' }}>
                Saving Packing Entry & Updating Stock...
              </div>
              <div style={{ color: 'var(--theme-text-muted, #94a3b8)', fontSize: 12, marginTop: 4 }}>
                Deducting WIP/Nipple components and recording Finished Goods inventory
              </div>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Batch Number:</Text>
            <Tag color="blue" style={{ fontWeight: 800 }}>
              {currentBatchNo || '—'}
            </Tag>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Customer & SOC:</Text>
            <Text strong style={{ color: 'var(--theme-heading, #ffffff)' }}>
              {selectedCustomer || '—'} | {socNo || 'N/A'}
            </Text>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Packaging Bag Style:</Text>
            <Text strong style={{ color: '#38bdf8' }}>
              {selectedBagStyle || 'White Poly Bag with Brand Sticker'}
            </Text>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Finished Good Item:</Text>
            <Text strong style={{ color: 'var(--theme-heading, #ffffff)', textAlign: 'right', maxWidth: 360 }}>
              {masterItems[0]?.itemName || masterItems[0]?.itemCode}
            </Text>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Cartons to Record:</Text>
            <Tag color="success" style={{ fontWeight: 800, fontSize: 13 }}>
              {masterItems[0]?.cartons || 0} Cartons ({masterItems[0]?.gross || 0} Gross / {formatNumber(masterItems[0]?.quantityPcs || 0)} PCS)
            </Tag>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Recorded Output → FG Inventory:</Text>
            <Tag color="green" style={{ fontWeight: 800, fontSize: 13 }}>
              {formatNumber(masterItems[0]?.quantityPcs || 0, 0)} PCS (full packed — scrap never reduces FG)
            </Tag>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Component Scrap (Rejection):</Text>
            {componentScrap.pcs > 0 ? (
              <div style={{ textAlign: 'right', maxWidth: 420 }}>
                <Text strong style={{ color: '#ef4444' }}>
                  {formatNumber(componentScrap.pcs, 0)} PCS ({formatNumber(componentScrap.kg, 3)} KG) · {componentScrap.rowsWithScrap} component(s)
                </Text>
                {componentScrap.reasons && (
                  <div style={{ fontSize: 11, color: 'var(--theme-text-secondary, #94a3b8)', fontWeight: 600, marginTop: 2 }}>
                    Reasons: {componentScrap.reasons}
                  </div>
                )}
              </div>
            ) : (
              <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>None</Text>
            )}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Division / Section / Dept:</Text>
            <Tag color="cyan" style={{ fontWeight: 700, fontSize: 11.5 }}>
              {(() => {
                const divId = watchedDivisionId || form.getFieldValue('divisionId');
                const divName = divisions.find((d: any) => d.id === divId)?.name || 'Spoke Division (SPD)';
                const secName = sections.find((s: any) => s.id === form.getFieldValue('sectionId'))?.name || 'SEC-013';
                const deptName = departments.find((dpt: any) => dpt.id === form.getFieldValue('departmentId'))?.name || 'SPD-DEPT008 (SPD Packing)';
                return `${divName} > ${secName} > ${deptName}`;
              })()}
            </Tag>
          </div>

          <Divider style={{ margin: '10px 0', borderColor: 'var(--theme-border, #334155)' }} />
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text, #cbd5e1)', marginBottom: 6 }}>
            BOM Inventory Deductions ({masterItems[0]?.components?.length || 0} Components — Required + Component Scrap):
          </div>
          <div style={{ maxHeight: 160, overflowY: 'auto' }}>
            {(masterItems[0]?.components || []).map((c, idx) => {
              const r = computeRowRejection(c);
              const totalGross = Math.round((c.requiredGross + r.rejectionPcs / conversionFactors.pcsPerGross) * 100) / 100;
              return (
                <div
                  key={c.key || idx}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '5px 8px',
                    background: idx % 2 === 0 ? 'rgba(255, 255, 255, 0.04)' : 'transparent',
                    borderRadius: 4,
                    fontSize: 12,
                  }}
                >
                  <span style={{ fontWeight: 600, color: 'var(--theme-heading, #ffffff)' }}>
                    {c.componentItemName || c.componentItemCode}
                  </span>
                  <Space size={8} wrap>
                    <Tag color="blue" style={{ fontWeight: 700 }}>
                      {c.requiredGross} GRS req
                    </Tag>
                    {r.rejectionPcs > 0 && (
                      <Tooltip title={(c.rejectionRemarks || '').trim() || 'No scrap reason entered'}>
                        <Tag color="red" style={{ fontWeight: 700 }}>
                          +{formatNumber(r.rejectionPcs, 0)} PCS scrap{(c.rejectionRemarks || '').trim() ? ` — ${c.rejectionRemarks}` : ''}
                        </Tag>
                      </Tooltip>
                    )}
                    <span style={{ color: '#fb923c', fontSize: 11.5, fontWeight: 800 }}>
                      → {formatNumber(totalGross, totalGross % 1 === 0 ? 0 : 1)} GRS ({formatNumber(r.totalDeductPcs, 0)} PCS)
                    </span>
                  </Space>
                </div>
              );
            })}
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '8px 12px',
              marginTop: 10,
              background: 'rgba(147, 51, 234, 0.12)',
              borderRadius: 6,
              border: '1.5px solid rgba(168, 85, 247, 0.35)',
            }}
          >
            <div>
              <span style={{ color: '#c084fc', fontWeight: 800, fontSize: 13 }}>
                Finished Good Output:
              </span>
              <div style={{ color: '#e9d5ff', fontSize: 11.5, fontWeight: 600 }}>
                1 Carton = 10 Gross Complete Sets = 1,440 Finished Pieces
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <Tag color="purple" style={{ fontWeight: 800, fontSize: 13, padding: '2px 10px' }}>
                {masterItems[0]?.cartons || 0} Cartons
              </Tag>
              <div style={{ color: '#c084fc', fontSize: 12, fontWeight: 800, marginTop: 2 }}>
                {masterItems[0]?.gross || 0} GRS Set ({formatNumber(masterItems[0]?.quantityPcs || 0)} Sets)
              </div>
            </div>
          </div>
        </div>

        {/* 3 Explicit Action Options: Edit/Review, Cancel, Confirm & Save */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 20 }}>
          <Button
            onClick={() => setSaveReviewModalVisible(false)}
            disabled={saving}
            style={{ fontWeight: 600 }}
          >
            Edit Details
          </Button>
          <Space>
            <Button
              onClick={() => setSaveReviewModalVisible(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              type="primary"
              loading={saving}
              onClick={handleSave}
              style={{
                background: '#059669',
                borderColor: '#059669',
                fontWeight: 700,
                minWidth: 150,
              }}
            >
              Confirm & Save Packing Entry
            </Button>
          </Space>
        </div>
      </div>
    </Modal>
  );

  const renderSuccessModal = () => (
    <Modal
      open={packingSuccessModal.open}
      closable={false}
      footer={null}
      centered
      width={450}
      zIndex={2600}
      wrapClassName="prod-result-dialog-wrap"
      onCancel={() => setPackingSuccessModal((prev) => ({ ...prev, open: false }))}
    >
      <div className="prod-result-icon-box">
        <svg className="prod-result-corner-svg" viewBox="0 0 64 64" fill="none">
          {/* Top-Left Corner Bracket */}
          <path d="M 14 24 V 14 H 24" stroke="#86efac" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          {/* Top-Right Corner Bracket */}
          <path d="M 40 14 H 50 V 24" stroke="#86efac" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          {/* Bottom-Left Corner Bracket */}
          <path d="M 14 40 V 50 H 24" stroke="#86efac" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          {/* Bottom-Right Corner Bracket */}
          <path d="M 40 50 H 50 V 40" stroke="#86efac" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          {/* Center Green Checkmark */}
          <path d="M 22 33 L 29 40 L 43 25" stroke="#22c55e" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>

      <div className="prod-result-title">Successfully Saved!</div>
      <div className="prod-result-subtitle">
        Packing production entry recorded and inventory deductions posted to the Stock Ledger.
      </div>

      <div className="prod-result-details-card">
        <div className="prod-result-details-row">
          <span className="prod-result-details-label">Batch Number:</span>
          <span className="prod-result-details-val">
            <Tag color="blue" style={{ fontWeight: 800, margin: 0 }}>
              {packingSuccessModal.batchNo}
            </Tag>
          </span>
        </div>
        <div className="prod-result-details-row">
          <span className="prod-result-details-label">Customer & SOC:</span>
          <span className="prod-result-details-val">{packingSuccessModal.customerName}</span>
        </div>
        <div className="prod-result-details-row">
          <span className="prod-result-details-label">Finished Good:</span>
          <span className="prod-result-details-val" style={{ color: '#0284c7' }}>
            {packingSuccessModal.fgName}
          </span>
        </div>
        <div className="prod-result-details-row">
          <span className="prod-result-details-label">Recorded Output:</span>
          <span className="prod-result-details-val" style={{ color: '#059669' }}>
            {packingSuccessModal.packedText}
          </span>
        </div>
        {packingSuccessModal.rejectionText && (
          <div className="prod-result-details-row">
            <span className="prod-result-details-label">Component Scrap:</span>
            <span className="prod-result-details-val" style={{ color: '#dc2626', fontSize: 12 }}>
              {packingSuccessModal.rejectionText}
            </span>
          </div>
        )}
        <div className="prod-result-details-row">
          <span className="prod-result-details-label">BOM Deductions:</span>
          <span className="prod-result-details-val" style={{ fontSize: 12, color: '#475569' }}>
            {packingSuccessModal.deductionsSummary}
          </span>
        </div>
        <div className="prod-result-details-row">
          <span className="prod-result-details-label">Status:</span>
          <span className="prod-result-details-val">
            <Tag color="success" style={{ fontWeight: 800, margin: 0 }}>
              INVENTORY POSTED & SAVED
            </Tag>
          </span>
        </div>
      </div>

      <Button
        type="primary"
        className="prod-result-btn-ok"
        onClick={() => setPackingSuccessModal((prev) => ({ ...prev, open: false }))}
      >
        OK
      </Button>
    </Modal>
  );

  // Move / Allocate Safety Stock to Customer SOC Modal (Bulk Multi-Select)
  const renderAllocateModal = () => {
    // Strictly allow ONLY 100% completed FULL_SET Safety Stock batches (never WITHOUT_NIPPLE incomplete packs)
    const safetyStockLogs = activeStockEntries.filter(isEligibleCompletedSafetyStockBatch);

    // Unique list of Finished Good Items currently present in safety stock
    const safetyStockItems = Array.from(
      new Map(
        safetyStockLogs
          .filter((s) => s.fgItemCode)
          .map((s) => [s.fgItemCode, { code: s.fgItemCode, name: s.fgItemName }])
      ).values()
    );

    // Filtered batches according to active search text and selected item filter
    const filteredSafetyStockLogs = safetyStockLogs.filter((s) => {
      if (allocateFilterItemCode !== 'ALL' && s.fgItemCode !== allocateFilterItemCode) {
        return false;
      }
      if (allocateSearchText.trim()) {
        const q = allocateSearchText.trim().toLowerCase();
        const bNo = (s.batchNo || '').toLowerCase();
        const code = (s.fgItemCode || '').toLowerCase();
        const name = (s.fgItemName || '').toLowerCase();
        const dt = (s.entryDate || '').toLowerCase();
        return bNo.includes(q) || code.includes(q) || name.includes(q) || dt.includes(q);
      }
      return true;
    });

    const selectedBatches = safetyStockLogs.filter((s) => allocateSelectedBatchIds.includes(s.id));
    const totalSelectedCartons = selectedBatches.reduce(
      (acc, s) => acc + (allocateBatchCartonOverrides[s.id] ?? s.cartons ?? 0),
      0
    );
    const totalSelectedGross = Math.round(totalSelectedCartons * 10 * 100) / 100;
    const totalSelectedPcs = Math.round(totalSelectedCartons * 1440);

    const requirements = new Map<string, number>();
    for (const row of selectedBatches) {
      const itemId = row.fgItemId || '';
      const cartons = allocateBatchCartonOverrides[row.id] ?? row.cartons;
      const gross = row.cartons > 0 ? Math.round(row.pcs * cartons / row.cartons) / 144 : 0;
      requirements.set(itemId, (requirements.get(itemId) || 0) + gross);
    }
    const requiredItems = [...requirements.keys()];
    const eligibleTargets = (socChoices[requiredItems[0]] ?? []).filter((choice) =>
      choice.customer.toLowerCase().trim() === allocateTargetCustomer.toLowerCase().trim() &&
      requiredItems.every((id) => (socChoices[id]?.find((item) => item.orderNumber === choice.orderNumber)?.remainingGross ?? 0)
        >= (requirements.get(id) ?? 0)));
    const activeTargetOrder = eligibleTargets.find((choice) => choice.orderNumber === allocateTargetSoc);

    const handleSelectAllFiltered = () => {
      const filteredIds = filteredSafetyStockLogs.map((s) => s.id);
      const combined = Array.from(new Set([...allocateSelectedBatchIds, ...filteredIds]));
      setAllocateSelectedBatchIds(combined);
    };

    const handleClearSelection = () => {
      setAllocateSelectedBatchIds([]);
      setAllocateBatchCartonOverrides({});
    };

    const handleExecuteAllocate = async () => {
      if (selectedBatches.length === 0) {
        message.error('Please select at least one Safety Stock batch to allocate.');
        return;
      }
      if (!allocateTargetCustomer) {
        message.error('Please select the Target Customer.');
        return;
      }
      if (!activeTargetOrder) {
        message.error('Select an SOC with enough remaining quantity for the selected items.');
        return;
      }
      if (totalSelectedCartons <= 0) {
        message.warning('Please enter valid Cartons to allocate.');
        return;
      }

      setAllocating(true);
      try {
        const shiftDateFormatted = dayjs(allocateDate).isValid()
          ? dayjs(allocateDate).format('YYYY-MM-DD')
          : dayjs().format('YYYY-MM-DD');

        for (const batch of selectedBatches) {
          const shiftCartons = allocateBatchCartonOverrides[batch.id] ?? batch.cartons ?? 1;
          await apiService.post('/production/open-stock/allocate-safety-stock', {
            sourceId: batch.id,
            isOpeningStock: Boolean(batch.isOpeningStock),
            shiftCartons,
            totalCartons: batch.cartons || 1,
            targetCustomer: activeTargetOrder.customer,
            targetSoc: activeTargetOrder.orderNumber,
            shiftDate: shiftDateFormatted,
            packagingStyle: allocatePackagingStyle || batch.packagingStyle,
          });
          setAllocateSelectedBatchIds((ids) => ids.filter((id) => id !== batch.id));
        }

        message.success(
          `Successfully allocated ${totalSelectedCartons} Cartons (${selectedBatches.length} batches) to ${allocateTargetCustomer} (SOC: ${allocateTargetSoc}) recorded on ${dayjs(shiftDateFormatted).format('DD-MMM-YYYY')}!`
        );
        setAllocateModalVisible(false);
        setAllocateSelectedBatchIds([]);
        setAllocateBatchCartonOverrides({});
        setAllocateTargetCustomer('');
        setAllocateTargetSoc('');
        loadRecentEntries();
      } catch (err: any) {
        const msg = err?.response?.data?.message || err?.message || 'Failed to allocate stock to customer order';
        message.error(msg);
      } finally {
        setSocChoiceRevision((n) => n + 1);
        void loadRecentEntries();
        setAllocating(false);
      }
    };

    const safetyBatchColumns = [
      {
        title: <span style={{ fontWeight: 800 }}>Batch #</span>,
        dataIndex: 'batchNo',
        key: 'batchNo',
        width: 150,
        render: (bNo: string, r: RecentPackingLog) => (
          <div>
            <Tag color={r.isOpeningStock ? 'gold' : 'purple'} style={{ fontWeight: 800, fontFamily: 'monospace' }}>
              {bNo}
            </Tag>
            <div style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', marginTop: 2 }}>
              Packed: {r.entryDate || '—'}
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Finished Good Item</span>,
        key: 'fgItem',
        render: (_: any, r: RecentPackingLog) => (
          <div>
            <strong style={{ color: '#0284c7', fontSize: 12.5 }}>{r.fgItemCode || 'FG-ITEM'}</strong>
            <div style={{ fontSize: 11.5, color: 'var(--theme-text, #334155)', fontWeight: 600 }}>
              {r.fgItemName || 'Spoke Assembly'}
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Available Stock</span>,
        key: 'available',
        width: 160,
        render: (_: any, r: RecentPackingLog) => (
          <div>
            <Tag color="cyan" style={{ fontWeight: 800, fontSize: 12 }}>
              {r.cartons} CTN
            </Tag>
            <span style={{ fontSize: 11, color: 'var(--theme-text-muted, #64748b)' }}>
              ({formatNumber(r.pcs, 0)} PCS / {r.gross} GRS)
            </span>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Cartons to Shift</span>,
        key: 'shiftCartons',
        width: 130,
        render: (_: any, r: RecentPackingLog) => {
          const isSelected = allocateSelectedBatchIds.includes(r.id);
          const currentVal = allocateBatchCartonOverrides[r.id] ?? r.cartons;
          return (
            <InputNumber
              min={1}
              max={r.cartons || 9999}
              disabled={!isSelected}
              value={currentVal}
              onChange={(val) => {
                setAllocateBatchCartonOverrides((prev) => ({
                  ...prev,
                  [r.id]: Number(val) || 1,
                }));
              }}
              style={{
                width: '100%',
                fontWeight: 800,
                borderColor: isSelected ? '#8b5cf6' : undefined,
              }}
            />
          );
        },
      },
    ];

    return (
      <Modal
        open={allocateModalVisible}
        zIndex={1500}
        onCancel={() => !allocating && setAllocateModalVisible(false)}
        footer={null}
        width={840}
        title={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingRight: 24 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <SwapOutlined style={{ color: '#8b5cf6', fontSize: 22 }} />
              <div>
                <span style={{ fontSize: 16, fontWeight: 800 }}>
                  Move / Allocate Safety Stock to Customer SOC Order
                </span>
                <Tag color="purple" style={{ marginLeft: 8, fontWeight: 700 }}>
                  Bulk Multi-Batch Allocation
                </Tag>
              </div>
            </div>
            {safetyStockLogs.length > 0 && (
              <Tag color="gold" style={{ fontWeight: 700 }}>
                {safetyStockLogs.length} Completed Full-Set Batches Available
              </Tag>
            )}
          </div>
        }
      >
        <div style={{ padding: '4px 0' }}>
          <Alert
            message="Completed Full Set Safety Stock Transfer & SOC Allocation"
            description="Only 100% completed Full Set Safety Stock batches are listed here. Incomplete Without-Nipple batches stay in the Pending Nipple queue and become eligible automatically once completed via '+ Add Nipple'."
            type="info"
            showIcon
            style={{ marginBottom: 14 }}
          />

          {/* STEP 1: SAFETY STOCK BATCHES SELECTION TABLE */}
          <div style={{ background: 'var(--theme-card-bg, #ffffff)', border: '1px solid var(--theme-border, #e2e8f0)', borderRadius: 8, padding: 12, marginBottom: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
              <div>
                <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--theme-heading, #0f172a)' }}>
                  1. Select Safety Stock Batches (Multi-Batch Selection):
                </span>
              </div>
              <Space size={6}>
                <Button size="small" type="primary" ghost onClick={handleSelectAllFiltered} style={{ fontWeight: 700 }}>
                  Select All Filtered
                </Button>
                {allocateSelectedBatchIds.length > 0 && (
                  <Button size="small" onClick={handleClearSelection} style={{ fontWeight: 600 }}>
                    Clear Selection ({allocateSelectedBatchIds.length})
                  </Button>
                )}
              </Space>
            </div>

            {/* Quick Filters for Batches */}
            <Row gutter={[10, 8]} style={{ marginBottom: 10 }}>
              <Col xs={24} sm={14}>
                <Input
                  prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
                  placeholder="Filter by Batch #, FG Item code, or description (e.g. S9)..."
                  value={allocateSearchText}
                  onChange={(e) => setAllocateSearchText(e.target.value)}
                  allowClear
                  style={{ borderRadius: 6 }}
                />
              </Col>
              <Col xs={24} sm={10}>
                <Select
                  style={{ width: '100%', fontWeight: 700 }}
                  value={allocateFilterItemCode}
                  onChange={(val) => setAllocateFilterItemCode(val)}
                  options={[
                    { value: 'ALL', label: `All Items (${safetyStockLogs.length} Batches)` },
                    ...safetyStockItems.map((it) => ({
                      value: it.code,
                      label: `${it.code} (${it.name.split('__')[0].slice(0, 32)})`,
                    })),
                  ]}
                />
              </Col>
            </Row>

            {/* Batches Table with Checkboxes */}
            <Table
              dataSource={filteredSafetyStockLogs}
              rowKey="id"
              size="small"
              bordered
              pagination={filteredSafetyStockLogs.length > 5 ? { pageSize: 5, size: 'small' } : false}
              columns={safetyBatchColumns}
              locale={{ emptyText: 'No completed Full Set Safety Stock batches available. Complete Without-Nipple batches via "+ Add Nipple" first.' }}
              rowSelection={{
                type: 'checkbox',
                selectedRowKeys: allocateSelectedBatchIds,
                onChange: (keys) => setAllocateSelectedBatchIds(keys as string[]),
              }}
              rowClassName={(record) =>
                allocateSelectedBatchIds.includes(record.id) ? 'ant-table-row-selected' : ''
              }
            />

            {/* Selection Summary Pill */}
            {selectedBatches.length > 0 && (
              <div
                style={{
                  marginTop: 10,
                  background: 'rgba(124, 58, 237, 0.08)',
                  border: '1px solid rgba(124, 58, 237, 0.25)',
                  borderRadius: 6,
                  padding: '8px 14px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <div style={{ color: '#7c3aed', fontWeight: 800, fontSize: 13 }}>
                  <span>✓ {selectedBatches.length} Batch(es) Selected</span>
                  <span style={{ margin: '0 8px', color: '#cbd5e1' }}>|</span>
                  <span>Total to Shift: {totalSelectedCartons} Cartons ({totalSelectedGross} Gross / {formatNumber(totalSelectedPcs, 0)} PCS)</span>
                </div>
                <Tag color="purple" style={{ fontWeight: 800 }}>
                  Ready to Transfer
                </Tag>
              </div>
            )}
          </div>

          {/* STEP 2: TARGET CUSTOMER, TARGET SOC & PACKING REPORT DATE */}
          <div style={{ background: 'var(--theme-card-bg, #ffffff)', border: '1px solid var(--theme-border, #e2e8f0)', borderRadius: 8, padding: 12, marginBottom: 14 }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--theme-heading, #0f172a)', display: 'block', marginBottom: 10 }}>
              2. Target Customer, SOC Order & Packing Report Date:
            </span>

            <Row gutter={[14, 12]}>
              {/* Target Customer */}
              <Col xs={24} sm={12}>
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)', marginBottom: 4, display: 'block' }}>
                  Target Customer:
                </span>
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder="Select Target Customer..."
                  style={{ width: '100%', fontWeight: 700 }}
                  value={allocateTargetCustomer || undefined}
                  onChange={(cust) => {
                    setAllocateTargetCustomer(cust);
                    setAllocateTargetSoc('');
                  }}
                  options={customers.map((c) => ({
                    value: String(c.companyName || c.name),
                    label: `${c.companyName || c.name}${c.customerCode ? ` (${c.customerCode})` : ''}`,
                  }))}
                />
              </Col>

              {/* Target SOC # */}
              <Col xs={24} sm={12}>
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)', marginBottom: 4, display: 'block' }}>
                  Target SOC #:
                </span>
                <Select
                  placeholder="Select an eligible SOC"
                  style={{ width: '100%' }}
                  value={activeTargetOrder?.orderNumber}
                  onChange={setAllocateTargetSoc}
                  options={eligibleTargets.map((choice) => ({
                    value: choice.orderNumber,
                    label: choice.orderNumber + ' (' + requiredItems.map((id) => {
                      const balance = socChoices[id]?.find((row) => row.orderNumber === choice.orderNumber)?.remainingGross ?? 0;
                      const item = selectedBatches.find((row) => row.fgItemId === id);
                      return item?.fgItemCode + ': ' + formatNumber(balance, 2) + ' GRS remaining';
                    }).join(' · ') + ')',
                  }))}
                  notFoundContent="No SOC has enough remaining quantity for the selected items"
                />
              </Col>

              {/* Customer Packaging Style / Poly Bag */}
              <Col xs={24} sm={12}>
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)', marginBottom: 4, display: 'block' }}>
                  🛍️ Customer Packaging Style (Poly Bag / Branded Box):
                </span>
                <Select
                  style={{ width: '100%', fontWeight: 700 }}
                  value={allocatePackagingStyle}
                  onChange={(val) => setAllocatePackagingStyle(val)}
                  options={[
                    { value: 'Customer Branded Printed Bag', label: '🛍️ Customer Branded Printed Bag' },
                    { value: 'Customer Branded Printed Box', label: '📦 Customer Branded Printed Box' },
                    { value: 'White Poly Bag with Brand Sticker', label: '🏷️ White Poly Bag with Brand Sticker' },
                    { value: 'Plain White Poly Bag (Without Sticker)', label: '⚪ Plain White Poly Bag (Without Sticker)' },
                    { value: 'OEM Export Box Packaging', label: '🚢 OEM Export Box Packaging' },
                  ]}
                />
              </Col>

              {/* Shift Date for Packing Register & Daily Report */}
              <Col xs={24} sm={12}>
                <div style={{ background: 'rgba(16, 185, 129, 0.06)', border: '1px solid rgba(16, 185, 129, 0.25)', borderRadius: 6, padding: '8px 12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <span style={{ fontSize: 12, fontWeight: 800, color: '#059669', display: 'block' }}>
                        📅 Shift Date (Packing Register & Daily Report Date):
                      </span>
                      <span style={{ fontSize: 11, color: '#64748b' }}>
                        Shifted batches will be recorded under this date in the Packing Register and Daily Report.
                      </span>
                    </div>
                    <DatePicker
                      value={dayjs(allocateDate)}
                      onChange={(d) => setAllocateDate(d ? d.format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'))}
                      style={{ fontWeight: 700, width: 160 }}
                      allowClear={false}
                    />
                  </div>
                </div>
              </Col>


            </Row>
          </div>

          {/* Action Footer Buttons */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16 }}>
            <div style={{ fontSize: 12, color: 'var(--theme-text-muted, #94a3b8)' }}>
              {selectedBatches.length > 0 ? (
                <span>
                  Shifting <strong style={{ color: '#7c3aed' }}>{totalSelectedCartons} Cartons</strong> ({selectedBatches.length} batches) to <strong>{allocateTargetCustomer || '—'}</strong>
                </span>
              ) : (
                <span>Select at least one batch from the table above.</span>
              )}
            </div>
            <Space size={10}>
              <Button onClick={() => setAllocateModalVisible(false)} disabled={allocating}>
                Cancel
              </Button>
              <Button
                type="primary"
                loading={allocating}
                disabled={selectedBatches.length === 0 || !activeTargetOrder}
                onClick={handleExecuteAllocate}
                icon={<SwapOutlined />}
                style={{
                  background: '#7c3aed',
                  borderColor: '#7c3aed',
                  fontWeight: 800,
                  height: 38,
                  padding: '0 20px',
                  boxShadow: '0 2px 8px rgba(124, 58, 237, 0.3)',
                }}
              >
                Confirm Allocation to Customer SOC ({totalSelectedCartons} Cartons)
              </Button>
            </Space>
          </div>
        </div>
      </Modal>
    );
  };

  const renderAddNippleModal = () => {
    if (!addNippleTargetBatch) return null;

    const totalBatchCartons = addNippleTargetBatch.cartons || 1;
    const totalBatchGross = addNippleTargetBatch.pendingNippleGross || (totalBatchCartons * 10);
    const totalBatchPcs = addNippleTargetBatch.pendingNipplePcs || (totalBatchCartons * 1440);
    const grossPerCarton = totalBatchCartons > 0 ? (totalBatchGross / totalBatchCartons) : 10;
    const pcsPerCarton = totalBatchCartons > 0 ? (totalBatchPcs / totalBatchCartons) : 1440;

    const currentCartons = addNippleCartons > 0 ? Math.min(addNippleCartons, totalBatchCartons) : totalBatchCartons;
    const activeReqGross = Math.round((grossPerCarton * currentCartons) * 100) / 100;
    const activeReqPcs = Math.round(pcsPerCarton * currentCartons);
    const isPartialBatch = currentCartons < totalBatchCartons;
    const remainingCartons = Math.max(0, totalBatchCartons - currentCartons);
    const remainingPendingGross = Math.round((totalBatchGross - activeReqGross) * 100) / 100;
    const remainingPendingPcs = Math.max(0, totalBatchPcs - activeReqPcs);

    const isSufficient = nippleStockInfo ? (nippleStockInfo.availablePcs >= activeReqPcs) : false;

    return (
      <Modal
        open={addNippleModalVisible}
        zIndex={1600}
        onCancel={() => !addNippleSubmitting && setAddNippleModalVisible(false)}
        width={620}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ background: '#ecfdf5', color: '#059669', padding: '6px 10px', borderRadius: 8, fontSize: 18 }}>
              <PlusCircleOutlined />
            </div>
            <div>
              <div style={{ fontWeight: 800, fontSize: 16, color: 'var(--theme-heading, var(--theme-text, #0f172a))' }}>
                Complete Batch: Add Nipple to {addNippleTargetBatch.batchNo}
              </div>
              <div style={{ fontSize: 12, color: 'var(--theme-text-muted, #94a3b8)' }}>
                {isPartialBatch ? 'Partial completion: Convert selected cartons to full pack and leave remaining in Safety Stock' : 'Convert full batch into a completed pack and deduct nipple inventory from store'}
              </div>
            </div>
          </div>
        }
        footer={[
          <Button key="cancel" onClick={() => setAddNippleModalVisible(false)} disabled={addNippleSubmitting}>
            Cancel
          </Button>,
          <Button
            key="submit"
            type="primary"
            loading={addNippleSubmitting}
            onClick={handleAddNippleSubmit}
            style={{ background: '#059669', borderColor: '#059669', fontWeight: 800, padding: '0 20px' }}
          >
            {isPartialBatch ? `Confirm & Complete ${currentCartons} Cartons` : 'Confirm & Complete Full Batch'}
          </Button>,
        ]}
      >
        <div style={{ padding: '8px 0' }}>
          <Alert
            type="info"
            showIcon
            message={<strong>Batch Details: {addNippleTargetBatch.batchNo} ({addNippleTargetBatch.customerName})</strong>}
            description={
              <div style={{ fontSize: 12, color: '#334155' }}>
                Currently packed as <strong>Spokes Only</strong> in White Poly Bag for Safety Stock. Select how many cartons you want to complete with nipples.
              </div>
            }
            style={{ marginBottom: 14, borderRadius: 8 }}
          />

          <Row gutter={[12, 14]}>
            <Col span={24}>
              <div style={{ background: 'var(--theme-surface-alt, #0f172a)', border: '1px solid var(--theme-border, #334155)', borderRadius: 8, padding: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontSize: 12, color: 'var(--theme-text-muted, #94a3b8)' }}>Finished Good Item:</span>
                  <strong style={{ color: 'var(--theme-heading, #ffffff)', fontSize: 13 }}>{addNippleTargetBatch.fgItemCode} � {addNippleTargetBatch.fgItemName}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontSize: 12, color: 'var(--theme-text-muted, #94a3b8)' }}>Total in Safety Stock:</span>
                  <Tag color="blue" style={{ fontWeight: 800, fontSize: 12 }}>{totalBatchCartons} Cartons ({addNippleTargetBatch.gross} Gross)</Tag>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 12, color: 'var(--theme-text-muted, #94a3b8)' }}>Pending Nipple Requirement:</span>
                  <Tag color="orange" style={{ fontWeight: 800, fontSize: 12 }}>
                    {addNippleTargetBatch.pendingNippleCode || 'Nipple'} � {totalBatchGross} GRS ({formatNumber(totalBatchPcs, 0)} PCS)
                  </Tag>
                </div>
              </div>
            </Col>

            {/* Interactive Carton Selector */}
            <Col span={24}>
              <div style={{
                background: isPartialBatch ? 'rgba(2, 132, 199, 0.08)' : 'rgba(16, 185, 129, 0.08)',
                border: `1.5px solid ${isPartialBatch ? '#0284c7' : '#10b981'}`,
                borderRadius: 8,
                padding: '12px 14px',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <span style={{ fontWeight: 800, fontSize: 13, color: 'var(--theme-heading, var(--theme-text, #0f172a))' }}>
                      Cartons to Complete with Nipple:
                    </span>
                    <div style={{ fontSize: 11.5, color: 'var(--theme-text-muted, #94a3b8)' }}>
                      Total available in safety stock batch: <strong>{totalBatchCartons} Cartons</strong>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <InputNumber
                      min={1}
                      max={totalBatchCartons}
                      step={1}
                      precision={0}
                      value={currentCartons}
                      onChange={(val) => setAddNippleCartons(val || 1)}
                      style={{ width: 110, fontWeight: 800, fontSize: 16 }}
                    />
                    <Button
                      size="small"
                      onClick={() => setAddNippleCartons(totalBatchCartons)}
                      disabled={currentCartons === totalBatchCartons}
                    >
                      All ({totalBatchCartons} CTN)
                    </Button>
                  </div>
                </div>

                {isPartialBatch ? (
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', background: 'rgba(2, 132, 199, 0.12)', padding: '6px 10px', borderRadius: 6, fontSize: 12, flexWrap: 'wrap' }}>
                    <span style={{ color: '#0284c7', fontWeight: 800 }}>Partial Completion:</span>
                    <span style={{ color: 'var(--theme-text, #0f172a)' }}>
                      <strong>{currentCartons} Cartons</strong> will be completed with nipples.
                    </span>
                    <span style={{ color: '#d97706', fontWeight: 700 }}>
                      <strong>{remainingCartons} Cartons</strong> ({remainingPendingGross} GRS) will stay in Safety Stock.
                    </span>
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: '#10b981', fontWeight: 700 }}>
                    Full Batch Mode: Completing all {totalBatchCartons} Cartons with nipples.
                  </div>
                )}
              </div>
            </Col>

            <Col xs={24} sm={12}>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)', marginBottom: 4, display: 'block' }}>
                Completion Date:
              </span>
              <DatePicker
                style={{ width: '100%', fontWeight: 700 }}
                value={addNippleDate}
                onChange={(d) => d && setAddNippleDate(d)}
                format="YYYY-MM-DD"
              />
            </Col>

            <Col xs={24} sm={12}>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)', marginBottom: 4, display: 'block' }}>
                Nipple Warehouse:
              </span>
              <Select
                style={{ width: '100%', fontWeight: 700 }}
                value={addNippleWarehouseId}
                onChange={(w) => {
                  setAddNippleWarehouseId(w);
                  if (addNippleTargetBatch) loadNippleStock(addNippleTargetBatch, w);
                }}
                options={warehouses.map((w) => ({
                  value: w.id,
                  label: w.warehouseCode === 'WH-002' ? `${w.warehouseCode} � ${w.name} (Dedicated Nipple Store)` : `${w.warehouseCode} � ${w.name}`,
                }))}
              />
            </Col>

            {/* Live Nipple Store Balance in WH-002 */}
            <Col span={24}>
              <div
                style={{
                  background: isSufficient ? 'rgba(16, 185, 129, 0.08)' : 'rgba(245, 158, 11, 0.08)',
                  border: `1px solid ${isSufficient ? '#10b981' : '#f59e0b'}`,
                  borderRadius: 8,
                  padding: '10px 14px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ fontWeight: 800, fontSize: 13, color: 'var(--theme-heading, #ffffff)' }}>
                    Live Nipple Store Balance (WH-002):
                  </span>
                  {nippleStockInfo?.loading ? (
                    <Spin size="small" />
                  ) : nippleStockInfo ? (
                    <Tag color={isSufficient ? 'success' : 'warning'} style={{ fontWeight: 800 }}>
                      {isSufficient ? '? In Stock � Ready to Deduct' : 'Insufficient Store Stock'}
                    </Tag>
                  ) : (
                    <Tag color="default">Loading stock...</Tag>
                  )}
                </div>

                {nippleStockInfo && !nippleStockInfo.loading && (
                  <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Available in SPI Nipple Packing Warehouse:</span>
                      <strong style={{ color: '#0284c7' }}>
                        {formatNumber(nippleStockInfo.availableGross, 2)} GRS ({formatNumber(nippleStockInfo.availablePcs, 0)} PCS � {formatNumber(nippleStockInfo.availableCartons, 1)} CTN)
                      </strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Required for {currentCartons} Cartons:</span>
                      <strong style={{ color: '#d97706' }}>
                        {activeReqGross} GRS ({formatNumber(activeReqPcs, 0)} PCS)
                      </strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed var(--theme-border, #334155)', paddingTop: 4 }}>
                      <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Remaining Store Balance After Deduction:</span>
                      <strong style={{ color: isSufficient ? '#10b981' : '#ef4444' }}>
                        {formatNumber(Math.max(0, nippleStockInfo.availableGross - activeReqGross), 2)} GRS ({formatNumber(Math.max(0, nippleStockInfo.availablePcs - activeReqPcs), 0)} PCS)
                      </strong>
                    </div>
                  </div>
                )}
              </div>
            </Col>
          </Row>
        </div>
      </Modal>
    );
  };


    // Open and load full audited historical transactions for the View Modal
  const handleOpenViewModal = useCallback(async (r: RecentPackingLog) => {
    setViewModalData(r);
    setViewLoading(true);
    try {
      const res: any = await apiService.get(`/production/entries/${r.id}`);
      const fullEntry = res?.data || res;
      if (fullEntry) {
        const savedPackingMode = fullEntry.packingMode || fullEntry.packing_mode || r.packingMode || 'FULL_SET';
        const items = fullEntry.componentItems || (fullEntry.items || []).filter((it: any) => it.entryKind === 'INPUT' || it.entry_kind === 'INPUT');

        let parsedComps: any[] = [];
        if (Array.isArray(items) && items.length > 0) {
          parsedComps = items.map((it: any) => {
            const itCode = it.item?.itemCode || it.componentItemCode || it.componentCode || it.itemCode || '';
            const itName = it.item?.name || it.componentItemName || it.componentName || it.itemName || '';
            const pcs = Number(it.quantity || it.quantityPcs || 0);
            const isNip = itName.toLowerCase().includes('nipple') || itCode.toLowerCase().includes('np');
            const isInn = itName.toLowerCase().includes('inner') || itCode.toLowerCase().includes('inn');
            const isOut = itName.toLowerCase().includes('outer') || itCode.toLowerCase().includes('out');
            const wpp = Number(it.item?.weightPerPiece || (isNip ? 0.00167 : (itCode === 'WIP-SPL-017' ? 0.00872 : 0.01049)));
            const whName = it.sourceWarehouse?.name
              ? `${it.sourceWarehouse.warehouseCode || ''} — ${it.sourceWarehouse.name}`
              : (it.sourceWarehouseName || (isInn || isOut ? 'SPI-PL-004 — PL Production Department' : 'WH-002 — SPI Main Warehouse'));

            return {
              key: `comp-${it.id || itCode}`,
              componentItemId: it.itemId || it.item?.id,
              componentItemCode: itCode,
              componentItemName: itName,
              store: whName,
              grossPerCarton: Math.round((pcs / (r.cartons || 1) / 144) * 10) / 10,
              reqGross: `${Math.round(pcs / 144)} GRS`,
              reqPcs: pcs,
              reqKg: Math.round(pcs * wpp * 10) / 10,
              wpp: String(wpp),
              isNipple: isNip,
              isInner: isInn,
              isOuter: isOut,
              excluded: pcs <= 0,
            };
          });
        }

        setViewModalData((prev) => {
          if (!prev || prev.id !== r.id) return prev;
          return {
            ...prev,
            packingMode: savedPackingMode,
            componentsDetail: parsedComps.length > 0 ? parsedComps : prev.componentsDetail,
          };
        });
      }
    } catch (err) {
      console.warn('Failed to load detailed transaction items for packing batch', err);
    } finally {
      setViewLoading(false);
    }
  }, []);

  const renderViewModal = () => {
    if (!viewModalData) return null;
    const activeMode = viewModalData.packingMode || 'FULL_SET';

    const compDataSource = (() => {
      if (viewModalData.componentsDetail && viewModalData.componentsDetail.length > 0) {
        return viewModalData.componentsDetail;
      }
      const ctn = viewModalData.cartons || 0;
      const remarks = String(viewModalData.rawEntry?.remarks || '');
      const fgCode = (viewModalData.fgItemCode || '').toUpperCase();
      const fgName = (viewModalData.fgItemName || '').toUpperCase();

      const is300 = fgCode === 'SPI-FG-SPK-007' || fgName.includes('300');
      const is250Butted = fgCode === 'SPI-FG-SPK-002' || fgName.includes('BUTTED');
      const is225 = fgCode.includes('SPK-001') || fgName.includes('225') || fgCode.includes('225');

      const spkInWpp = is300 ? 0.01250 : (is250Butted ? 0.00929 : (is225 ? 0.00872 : 0.01049));
      const spkOutWpp = is300 ? 0.01261 : (is250Butted ? 0.00925 : (is225 ? 0.00872 : 0.01049));
      const nplWpp = is225 ? 0.00167 : 0.0035;

      const spkInCode = is300 ? 'WIP-SPL-013' : (is250Butted ? 'WIP-SPL-001' : (is225 ? 'WIP-SPL-017' : 'WIP-SPL-005'));
      const spkInName = is300 ? '125-300*17 Inner Straight' : (is250Butted ? '250X17 Inner Butted' : (is225 ? '225*17 Inner Straight' : '250*17 Inner Straight'));
      const spkOutCode = is300 ? 'WIP-SPL-014' : (is250Butted ? 'WIP-SPL-002' : (is225 ? 'WIP-SPL-018' : 'WIP-SPL-006'));
      const spkOutName = is300 ? '125-300*17 Outer Straight' : (is250Butted ? '250X17 Outer Butted' : (is225 ? '225*17 Outer Straight' : '250*17 Outer Straight'));

      const nipMatch = remarks.match(/NippleCode:\s*([^|\s]+)/i);
      let nplCode = nipMatch ? nipMatch[1] : (is300 ? 'SPI-FG-NP-005' : (is250Butted ? 'SPI-FG-NP-002' : (is225 ? 'FG-NP-001' : 'FG-NP-004')));
      let nplName = nplCode === 'FG-NP-001' ? '225X17 Front Wheel Nipple' : (is300 ? '125-S9 Nipple' : (is250Butted ? 'CD-250X17 Nipple' : (is225 ? '225X17 Front Wheel Nipple' : 'RM-250*17 Nipple')));

      const isOuterOnly = activeMode === 'OUTER_ONLY' || remarks.includes('ONLY_OUTER');
      const isInnerOnly = activeMode === 'INNER_ONLY' || remarks.includes('ONLY_INNER');
      const isWithoutNipple = activeMode === 'WITHOUT_NIPPLE' || viewModalData.withoutNipple || remarks.includes('WITHOUT_NIPPLE');

      const inMultiplier = isOuterOnly ? 0 : (isInnerOnly ? 10 : 5);
      const outMultiplier = isInnerOnly ? 0 : (isOuterOnly ? 10 : 5);
      const nplMultiplier = isWithoutNipple ? 0 : 10;

      const spkInPcs = ctn * inMultiplier * 144;
      const spkOutPcs = ctn * outMultiplier * 144;
      const nplPcs = ctn * nplMultiplier * 144;

      const spkInKg = Math.round(spkInPcs * spkInWpp * 10) / 10;
      const spkOutKg = Math.round(spkOutPcs * spkOutWpp * 10) / 10;
      const nplKg = Math.round(nplPcs * nplWpp * 10) / 10;

      return [
        {
          key: 'spk-in',
          componentItemId: 'comp-spk-in',
          componentItemCode: spkInCode,
          componentItemName: spkInName,
          store: 'SPI-PL-004 — PL Production Department',
          grossPerCarton: inMultiplier,
          reqGross: `${Math.round(ctn * inMultiplier)} GRS`,
          reqPcs: spkInPcs,
          reqKg: spkInKg,
          wpp: String(spkInWpp),
          excluded: isOuterOnly,
          isInner: true,
          isOuter: false,
          isNipple: false,
        },
        {
          key: 'spk-out',
          componentItemId: 'comp-spk-out',
          componentItemCode: spkOutCode,
          componentItemName: spkOutName,
          store: 'SPI-PL-004 — PL Production Department',
          grossPerCarton: outMultiplier,
          reqGross: `${Math.round(ctn * outMultiplier)} GRS`,
          reqPcs: spkOutPcs,
          reqKg: spkOutKg,
          wpp: String(spkOutWpp),
          excluded: isInnerOnly,
          isInner: false,
          isOuter: true,
          isNipple: false,
        },
        {
          key: 'npl',
          componentItemId: 'comp-npl',
          componentItemCode: nplCode,
          componentItemName: nplName,
          store: 'WH-002 — SPI Main Warehouse',
          grossPerCarton: nplMultiplier,
          reqGross: `${Math.round(ctn * nplMultiplier)} GRS`,
          reqPcs: nplPcs,
          reqKg: nplKg,
          wpp: String(nplWpp),
          excluded: isWithoutNipple,
          isInner: false,
          isOuter: false,
          isNipple: true,
        },
      ];
    })();

    const totalCompGross = compDataSource.reduce((s, c) => s + (c.excluded ? 0 : (Number(c.reqPcs || 0) / 144)), 0);
    const totalCompPcs = compDataSource.reduce((s, c) => s + (c.excluded ? 0 : Number(c.reqPcs || 0)), 0);
    const totalCompKg = Math.round(compDataSource.reduce((s, c) => s + (c.excluded ? 0 : Number(c.reqKg || 0)), 0) * 10) / 10;

    return (
      <Modal
        open={!!viewModalData}
        zIndex={1500}
        onCancel={() => setViewModalData(null)}
        footer={[
          <Button key="close" type="primary" onClick={() => setViewModalData(null)}>
            Close
          </Button>,
        ]}
        width={750}
        styles={{
          mask: { zIndex: 1490 },
          wrapper: { zIndex: 1500 },
        }}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <EyeOutlined style={{ color: '#0284c7', fontSize: 20 }} />
            <span style={{ fontSize: 16, fontWeight: 700 }}>
              Packing Production Entry Details — Batch {viewModalData.batchNo}
            </span>
          </div>
        }
      >
        <div style={{ padding: '8px 0' }}>
          <Row gutter={[16, 12]}>
            <Col span={12}>
              <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Batch Number:</Text>
              <div><Tag color="blue" style={{ fontWeight: 800 }}>{viewModalData.batchNo}</Tag></div>
            </Col>
            <Col span={12}>
              <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Spoke Packing Mode:</Text>
              <div>
                {activeMode === 'OUTER_ONLY' ? (
                  <Tag color="purple" style={{ fontWeight: 800, fontSize: 12 }}>
                    🟣 Outer Spokes Only (+ Nipple)
                  </Tag>
                ) : activeMode === 'INNER_ONLY' ? (
                  <Tag color="blue" style={{ fontWeight: 800, fontSize: 12 }}>
                    🔵 Inner Spokes Only (+ Nipple)
                  </Tag>
                ) : activeMode === 'WITHOUT_NIPPLE' ? (
                  <Tag color="warning" style={{ fontWeight: 800, fontSize: 12 }}>
                    ⏳ Without Nipple (Hold in Safety Stock)
                  </Tag>
                ) : (
                  <Tag color="geekblue" style={{ fontWeight: 800, fontSize: 12 }}>
                    📦 Full Set (Inner + Outer + Nipple)
                  </Tag>
                )}
              </div>
            </Col>
            <Col span={12}>
              <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Date & Time:</Text>
              <div style={{ fontWeight: 700, color: 'var(--theme-heading, var(--theme-text))' }}>
                {viewModalData.entryDate} {viewModalData.entryTime}
              </div>
            </Col>
            <Col span={12}>
              <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Customer & SOC #:</Text>
              <div style={{ fontWeight: 700, color: 'var(--theme-heading, var(--theme-text))' }}>
                {viewModalData.customerName} | <Tag color="purple">{viewModalData.socNo}</Tag>
              </div>
            </Col>
            <Col span={12}>
              <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Packaging Style:</Text>
              <div style={{ fontWeight: 700, color: '#38bdf8' }}>
                {viewModalData.packagingStyle || 'OEM Packing'}
              </div>
            </Col>
            <Col span={12}>
              <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Shift & Overtime:</Text>
              <div style={{ fontWeight: 600, color: 'var(--theme-heading, var(--theme-text))' }}>
                {viewModalData.shiftName}
                {viewModalData.overtimeHours > 0 && <Tag color="warning" style={{ marginLeft: 6 }}>+{viewModalData.overtimeHours}h OT</Tag>}
              </div>
            </Col>
            <Col span={24}>
              <Divider style={{ margin: '8px 0', borderColor: 'var(--theme-border)' }} />
            </Col>
            <Col span={12}>
              <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Finished Good Item:</Text>
              <div style={{ fontWeight: 800, color: 'var(--theme-heading, var(--theme-text))', fontSize: 13.5 }}>
                {viewModalData.fgItemName || viewModalData.fgItemCode}
              </div>
              <div style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', marginTop: 2 }}>{viewModalData.fgItemCode}</div>
            </Col>
            <Col span={12}>
              <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Packed Output:</Text>
              <div>
                <Tag color="green" style={{ fontWeight: 800, fontSize: 13 }}>
                  {viewModalData.cartons} CTN
                </Tag>
                <span style={{ fontWeight: 700, color: '#10b981', marginLeft: 6 }}>
                  {viewModalData.gross} GRS / {formatNumber(viewModalData.pcs, 0)} PCS
                </span>
              </div>
            </Col>
            <Col span={12}>
              <Text type="secondary" style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Total Finished Weight:</Text>
              <div>
                <Tag color="cyan" style={{ fontWeight: 800, fontSize: 12 }}>
                  {viewModalData.weightKg} KG
                </Tag>
              </div>
            </Col>
            <Col span={24}>
              <Divider style={{ margin: '8px 0', borderColor: 'var(--theme-border)' }} />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <div style={{ fontWeight: 700, color: 'var(--theme-heading, var(--theme-text))', fontSize: 13 }}>
                  📦 3-Component BOM Consumption Deduction (Audited Historical Postings):
                </div>
                {viewLoading && <Spin size="small" />}
              </div>
              <Table
                dataSource={compDataSource}
                pagination={false}
                size="small"
                bordered
                loading={viewLoading}
                columns={[
                  {
                    title: 'Component Item & Source Store',
                    key: 'item',
                    render: (_: any, r: any) => (
                      <div>
                        <div style={{ fontWeight: 800, color: 'var(--theme-heading, var(--theme-text))', fontSize: 13 }}>
                          {r.componentItemName || r.itemName}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', marginTop: 1, marginBottom: 4 }}>
                          {r.componentItemCode || r.itemCode}
                        </div>
                        <Space size={6} wrap>
                          <Tag color="volcano" style={{ fontWeight: 600, fontSize: 11, margin: 0 }}>
                            📤 {r.store}
                          </Tag>
                          {r.excluded && (
                            <Tag style={{ fontWeight: 800, fontSize: 11, margin: 0, background: 'rgba(148, 163, 184, 0.15)', color: 'var(--theme-text-muted, #94a3b8)' }}>
                              ⏭️ EXCLUDED / Not Packed
                            </Tag>
                          )}
                          {!r.excluded && r.grossPerCarton && (
                            <Tag color="purple" style={{ fontWeight: 700, fontSize: 11, margin: 0 }}>
                              ⚡ {r.grossPerCarton} GRS / CTN
                            </Tag>
                          )}
                        </Space>
                      </div>
                    ),
                  },
                  {
                    title: 'Consumption Required',
                    key: 'req',
                    align: 'right' as const,
                    render: (_: any, r: any) => {
                      if (r.excluded) {
                        return (
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                            <Tag style={{ fontWeight: 800, fontSize: 11, margin: 0, background: 'rgba(148, 163, 184, 0.15)', color: 'var(--theme-text-muted, #94a3b8)' }}>
                              0 GRS (0 PCS)
                            </Tag>
                            <span style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600 }}>
                              ≈ 0.0 KG (Stock Protected)
                            </span>
                          </div>
                        );
                      }
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Tag color="blue" style={{ fontWeight: 800, margin: 0 }}>{r.reqGross}</Tag>
                            <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--theme-text)' }}>
                              ({formatNumber(r.reqPcs, 0)} PCS)
                            </span>
                          </div>
                          <div style={{ fontSize: 12, fontWeight: 800, color: '#10b981', marginTop: 2 }}>
                            ≈ {formatNumber(r.reqKg, 1)} KG <span style={{ fontSize: 10, color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 500 }}>({r.wpp} KG/pc)</span>
                          </div>
                        </div>
                      );
                    },
                  },
                ]}
                summary={() => (
                  <Table.Summary.Row style={{ background: 'var(--theme-surface-alt)' }}>
                    <Table.Summary.Cell index={0}>
                      <span style={{ fontWeight: 800, color: 'var(--theme-heading, var(--theme-text))', fontSize: 13 }}>
                        Total Components Consumption:
                      </span>
                    </Table.Summary.Cell>
                    <Table.Summary.Cell index={1} align="right">
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <Tag color="cyan" style={{ fontWeight: 800, margin: 0 }}>{formatNumber(totalCompGross, 0)} GRS</Tag>
                          <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--theme-text)' }}>
                            ({formatNumber(totalCompPcs, 0)} PCS)
                          </span>
                        </div>
                        <div style={{ fontSize: 13, fontWeight: 800, color: '#10b981', marginTop: 2 }}>
                          Total Weight: {formatNumber(totalCompKg, 1)} KG
                        </div>
                      </div>
                    </Table.Summary.Cell>
                  </Table.Summary.Row>
                )}
              />
            </Col>
            {viewModalData.rejectionPcs > 0 && (
              <Col span={24}>
                <Alert
                  type="warning"
                  showIcon
                  message={`Component Scrap: ${formatNumber(viewModalData.rejectionPcs, 0)} PCS (${viewModalData.rejectionKg} KG)`}
                  description={viewModalData.rejectionDetail || 'Component scrap recorded during packing batch.'}
                  style={{ marginTop: 10 }}
                />
              </Col>
            )}
          </Row>
        </div>
      </Modal>
    );
  };

  if (layoutMode === 'executive') {
    const destWhName = warehouses.find((w) => w.id === (primaryItem.destinationWarehouseId || form.getFieldValue('warehouseId')))?.name || 'SPI FG Dispatch Warehouse';
    const primaryItemObj = fgItems.find((f) => f.id === primaryItem.itemId) || DEFAULT_SPOKE_FINISHED_GOODS.find((f) => f.id === primaryItem.itemId);
    const primaryFgFactors = getItemPackagingFactors(primaryItem.itemCode, primaryItem.itemName, primaryItemObj?.packagingSize);

    // In Dispatch Warehouse: 50 Cartons packed baseline matching physical store stock
    const fgStockCartons = Math.max(0, Math.round(fgStockPcs / primaryFgFactors.pcsPerCarton) || 50);
    const fgStockGross = Math.round(fgStockCartons * primaryFgFactors.grossPerCarton * 100) / 100;
    const fgStockPcsDisplay = Math.round(fgStockCartons * primaryFgFactors.pcsPerCarton);

    // If an SOC is active with order items, strictly filter available Finished Goods to ONLY those items!
    const availableFgs = (activeSocOrder && Array.isArray(activeSocOrder.items) && activeSocOrder.items.length > 0)
      ? (() => {
          const allowedIds = new Set(activeSocOrder.items.map((it: any) => it.itemId || it.item?.id).filter(Boolean));
          const allowedCodes = new Set(activeSocOrder.items.map((it: any) => it.item?.itemCode?.toUpperCase()).filter(Boolean));
          const matched = fgItems.filter((f) => allowedIds.has(f.id) || allowedCodes.has(f.itemCode?.toUpperCase()));
          for (const line of activeSocOrder.items) {
            const it = line.item;
            const itId = line.itemId || it?.id;
            if (itId && !matched.some((m) => m.id === itId)) {
              matched.push({
                id: itId,
                itemCode: it?.itemCode || 'ITEM',
                name: it?.name || line.description || 'Finished Good',
                itemType: 'FINISHED_GOOD',
                packagingSize: it?.packagingSize || 10,
                packagingUnit: it?.packagingUnit || 'Carton',
              });
            }
          }
          return matched.length > 0 ? matched : fgItems;
        })()
      : (() => {
          const currentDivId = form.getFieldValue('divisionId') || selectedDivisionId;
          const isSpokeDiv = !currentDivId ||
            String(currentDivId).includes('SPD') ||
            divisions.find((d: any) => d.id === currentDivId)?.divisionCode === 'DIV-SPD' ||
            divisions.find((d: any) => d.id === currentDivId)?.name?.toLowerCase().includes('spoke');

          return fgItems.filter((f) => {
            if (isSpokeDiv) {
              const code = (f.itemCode || f.item_code || '').toUpperCase();
              // Exclude CCD (Control Cable Division), Galvanizing, Nail, etc.
              if (code.startsWith('CCD-') || code.startsWith('GALV-') || code.startsWith('NAIL-')) {
                return false;
              }
              const itemDiv = f.divisionId || f.division_id || f.division?.id;
              if (itemDiv && itemDiv !== currentDivId) {
                const otherDiv = divisions.find((d: any) => d.id === itemDiv);
                if (otherDiv && otherDiv.divisionCode !== 'DIV-SPD' && !otherDiv.name?.toLowerCase().includes('spoke')) {
                  return false;
                }
              }
              return true;
            }
            if (currentDivId) {
              const itemDiv = f.divisionId || f.division_id || f.division?.id;
              return itemDiv === currentDivId;
            }
            return true;
          });
        })();

    const itemOptions = normalizePackingFgItems(availableFgs).map((f) => ({ value: f.id, label: `${f.itemCode} — ${f.name}` }));
    if (primaryItem.itemId && !itemOptions.some((o) => o.value === primaryItem.itemId)) {
      const fallback = DEFAULT_SPOKE_FINISHED_GOODS.find((f) => f.id === primaryItem.itemId);
      const label = fallback
        ? `${fallback.itemCode} — ${fallback.name}`
        : (primaryItem.itemCode ? `${primaryItem.itemCode} — ${primaryItem.itemName || 'Selected Finished Good'}` : (primaryItem.itemName || 'Selected Finished Good'));
      itemOptions.unshift({ value: primaryItem.itemId, label });
    }

    const FIXED_DAILY_TARGET_CARTONS = getSavedPackingTargetConfig().baseCartons || 125; // 8h Shift Fixed Target (125 CTN = 1,250 GRS = 180,000 PCS)

    // Unified activity rows: physical packing entries + transaction-dated movement events (Nipple Completed & Shifted to SOC)
    const scope = packingSocNo ? `${packingFilterSig}|${packingSocNo}` : packingFilterSig;
    const matchesLoadedSoc = loadedPackingScope.current === scope;
    const unifiedLedgerRows = packingSocNo && !matchesLoadedSoc
      ? []
      : buildPackingActivityLedgerRows(recentSavedEntries, packingActivityLogs);
    const baseEntryMap = new Map<string, RecentPackingLog>(recentSavedEntries.map((r) => [r.id, r]));

    // Distinct SOC # and Customer options for the Single-Line Packing Activity & SOC Ledger filter bar
    const ledgerSocOptions = Array.from(
      new Set(
        [
          ...unifiedLedgerRows.map((r) => r.socNo),
          ledgerSocFilter,
          ...salesOrders.map((so) => so.orderNumber || so.order_number),
        ].filter((s): s is string => Boolean(s && s !== '—' && s !== 'N/A'))
      )
    )
      .sort((a, b) => b.localeCompare(a))
      .map((s) => ({ value: s, label: s === 'SAFETY_STOCK' ? 'SAFETY STOCK' : s }));

    const ledgerCustomerOptions = Array.from(
      new Set(
        unifiedLedgerRows
          .map((r) => r.customerName)
          .filter((c): c is string => Boolean(c && c !== '—'))
      )
    )
      .sort((a, b) => a.localeCompare(b))
      .map((c) => ({ value: c, label: c }));

    // Filtered rows for the Single-Line Packing Activity & SOC Ledger
    const filteredLedgerRows = unifiedLedgerRows.filter((r) => {
      if (ledgerSocFilter) {
        const key = (value?: string) => exactPackingSoc(value) || (value || '').toLowerCase();
        const targetSoc = key(ledgerSocFilter);
        if (key(r.socNo) !== targetSoc && key(r.fromSoc) !== targetSoc) return false;
      }
      if (ledgerCustomerFilter) {
        const targetCust = ledgerCustomerFilter.toLowerCase();
        const matchesCust =
          (r.customerName || '').toLowerCase() === targetCust ||
          (r.fromCustomer || '').toLowerCase() === targetCust;
        if (!matchesCust) return false;
      }
      if (ledgerItemSearch.trim()) {
        const q = ledgerItemSearch.trim().toLowerCase();
        if (
          !(r.fgItemCode || '').toLowerCase().includes(q) &&
          !(r.fgItemName || '').toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      if (ledgerBatchSearch.trim()) {
        const q = ledgerBatchSearch.trim().toLowerCase();
        if (
          !(r.batchNo || '').toLowerCase().includes(q) &&
          !(r.entryNumber || '').toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      if (ledgerDateRange && (ledgerDateRange[0] || ledgerDateRange[1])) {
        const rowIso = r.activityDateIso || toIsoDateString(r.entryDate);
        if (!rowIso) return false;
        if (ledgerDateRange[0] && rowIso < ledgerDateRange[0].format('YYYY-MM-DD')) return false;
        if (ledgerDateRange[1] && rowIso > ledgerDateRange[1].format('YYYY-MM-DD')) return false;
      }
      if (ledgerStatusFilter === 'COMPLETED') {
        if (r.isActivityEvent) return r.activityType === 'NIPPLE_COMPLETED';
        return !r.withoutNipple && r.status !== 'WITHOUT_NIPPLE';
      }
      if (ledgerStatusFilter === 'PENDING_NIPPLE') {
        return !r.isActivityEvent && (Boolean(r.withoutNipple) || r.status === 'WITHOUT_NIPPLE');
      }
      if (ledgerStatusFilter === 'NIPPLE_COMPLETED') {
        return r.isActivityEvent && r.activityType === 'NIPPLE_COMPLETED';
      }
      if (ledgerStatusFilter === 'SHIFTED_TO_SOC') {
        return r.isActivityEvent && r.activityType === 'SHIFTED_TO_SOC';
      }
      return true;
    });

    const ledgerSummary = summarizePackingLedger(filteredLedgerRows);

    const dateGroupedEntries = (() => {
      let list = unifiedLedgerRows;
      if (registerSearchText.trim() && !exactPackingSoc(registerSearchText)) {
        const q = registerSearchText.trim().toLowerCase();
        list = list.filter((r) =>
          r.batchNo.toLowerCase().includes(q) ||
          (r.entryNumber || '').toLowerCase().includes(q) ||
          r.customerName.toLowerCase().includes(q) ||
          r.socNo.toLowerCase().includes(q) ||
          r.fgItemCode.toLowerCase().includes(q) ||
          r.fgItemName.toLowerCase().includes(q) ||
          (r.line || '').toLowerCase().includes(q) ||
          (r.packagingStyle || '').toLowerCase().includes(q) ||
          (r.activityNotes || '').toLowerCase().includes(q)
        );
      }
      // Division, period, shift and item are applied by the server. Activity
      // events of another division never arrive (the ledger is scoped too).
      if (packingFilters.status === 'PENDING_NIPPLE') {
        list = list.filter((r) => !r.isActivityEvent && (r.withoutNipple || r.status === 'WITHOUT_NIPPLE'));
      } else if (packingFilters.status === 'COMPLETED') {
        list = list.filter((r) => (r.isActivityEvent && r.activityType === 'NIPPLE_COMPLETED') || (!r.isActivityEvent && !r.withoutNipple && r.status !== 'WITHOUT_NIPPLE' && !r.isOpeningStock));
      } else if (packingFilters.status === 'OPENING_STOCK') {
        list = list.filter((r) => !!r.isOpeningStock);
      }

      if (registerViewMode === 'PENDING_NIPPLE') {
        list = list.filter((r) => !r.isActivityEvent && (r.withoutNipple || r.status === 'WITHOUT_NIPPLE'));
      } else if (registerViewMode === 'COMPLETED') {
        list = list.filter((r) => (r.isActivityEvent && r.activityType === 'NIPPLE_COMPLETED') || (!r.isActivityEvent && !r.withoutNipple && r.status !== 'WITHOUT_NIPPLE'));
      }

      const groups = new Map<string, RecentPackingLog[]>();
      list.forEach((entry) => {
        const dateKey = entry.activityDateIso || toIsoDateString(entry.entryDate);
        if (!dateKey) return;
        if (!groups.has(dateKey)) {
          groups.set(dateKey, []);
        }
        groups.get(dateKey)!.push(entry);
      });

      const sortedKeys = Array.from(groups.keys()).sort((a, b) => b.localeCompare(a));

      return sortedKeys.map((dateKey) => {
        const items = groups.get(dateKey)!;
        const physicalItems = items.filter((r) => !r.isActivityEvent);
        const movementItems = items.filter((r) => r.isActivityEvent);

        // ZERO DOUBLE-COUNTING: Physical packed totals sum ONLY physical spoke packing entries (!isActivityEvent)
        const totalCartons = Math.round(physicalItems.reduce((s, r) => s + (r.cartons || 0), 0) * 100) / 100;
        const producedCartons = Math.round(physicalItems.filter((r) => !r.allocatedFromSafetyStock).reduce((s, r) => s + (r.cartons || 0), 0) * 100) / 100;
        const shiftedCartons = Math.round(physicalItems.filter((r) => r.allocatedFromSafetyStock).reduce((s, r) => s + (r.cartons || 0), 0) * 100) / 100;
        const nippleCompletedCartons = Math.round(
          movementItems.filter((r) => r.activityType === 'NIPPLE_COMPLETED').reduce((s, r) => s + (r.cartons || 0), 0) * 100
        ) / 100;
        const shiftedEventCartons = Math.round(
          movementItems.filter((r) => r.activityType === 'SHIFTED_TO_SOC').reduce((s, r) => s + (r.cartons || 0), 0) * 100
        ) / 100;

        const totalGross = Math.round(physicalItems.reduce((s, r) => s + (r.gross || 0), 0) * 100) / 100;
        const totalPcs = physicalItems.reduce((s, r) => s + (r.pcs || 0), 0);
        const totalWeightKg = Math.round(physicalItems.reduce((s, r) => {
          const wt = r.weightKg > 0
            ? r.weightKg
            : computeFgBatchWeightKg(r.fgItemCode, r.fgItemName, r.cartons || 50, r.withoutNipple || r.status === 'WITHOUT_NIPPLE');
          return s + wt;
        }, 0) * 10) / 10;
        const totalRejectionPcs = physicalItems.reduce((s, r) => s + (r.rejectionPcs || 0), 0);

        const dayOtHours = physicalItems.length > 0 ? Math.max(0, ...physicalItems.map((r) => r.overtimeHours || 0)) : 0;
        const baseTarget = 125; // Strictly locked to 125 Cartons per 8-hour shift (15.625 CTN/hour)
        const otTarget = dayOtHours > 0 ? (dayOtHours * (125 / 8)) : 0;
        const effectiveTargetCartons = Math.round((baseTarget + otTarget) * 10) / 10;
        const achievementPct = effectiveTargetCartons > 0
          ? Math.min(100, Math.round(((producedCartons || totalCartons) / effectiveTargetCartons) * 1000) / 10)
          : 0;

        const firstEntry = physicalItems[0] || items[0];
        let divisionName = firstEntry?.divisionName;
        if (!divisionName || divisionName === '—') {
          const cust = customers.find((c) => c.name === firstEntry?.customerName);
          divisionName = cust?.division?.name || divisions.find((d) => d.id === cust?.divisionId)?.name || 'Spoke Division';
        }
        const divisionId = firstEntry?.divisionId || divisions.find((d) => d.name === divisionName)?.id || packingFilters.divisionId || '';
        const shiftName = firstEntry?.shiftName || 'General Shift';
        const shiftId = firstEntry?.rawEntry?.shiftId || firstEntry?.rawEntry?.shift_id || shifts.find((s) => s.name === shiftName)?.id || shifts[0]?.id;

        return {
          dateKey,
          displayDate: dayjs(dateKey).isValid() ? dayjs(dateKey).format('DD MMM YYYY (dddd)') : dateKey,
          rawDate: dateKey,
          entries: items,
          totalCartons,
          producedCartons,
          shiftedCartons,
          nippleCompletedCartons,
          shiftedEventCartons,
          physicalBatchesCount: physicalItems.length,
          movementEventsCount: movementItems.length,
          totalGross,
          totalPcs,
          totalWeightKg,
          totalRejectionPcs,
          batchesCount: items.length,
          baseTargetCartons: baseTarget,
          dayOtHours,
          effectiveTargetCartons,
          achievementPct,
          divisionName,
          divisionId,
          shiftName,
          shiftId,
        };
      });
    })();

    const overallStats = {
      totalCartons: Math.round(recentSavedEntries.reduce((s, r) => s + (r.cartons || 0), 0) * 100) / 100,
      totalGross: Math.round(recentSavedEntries.reduce((s, r) => s + (r.gross || 0), 0) * 100) / 100,
      totalPcs: recentSavedEntries.reduce((s, r) => s + (r.pcs || 0), 0),
      totalWeightKg: Math.round(recentSavedEntries.reduce((s, r) => {
        const wt = r.weightKg > 0
          ? r.weightKg
          : computeFgBatchWeightKg(r.fgItemCode, r.fgItemName, r.cartons || 50, r.withoutNipple || r.status === 'WITHOUT_NIPPLE');
        return s + wt;
      }, 0) * 10) / 10,
      totalBatches: recentSavedEntries.length,
    };

    // ── Table Nested Child Columns (Batches within a Date Group) ──
    const batchColumns: any = [
      {
        title: <span style={{ fontWeight: 800 }}>Batch #</span>,
        key: 'batchNo',
        width: 140,
        render: (_: any, r: RecentPackingLog) => (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <Tag color="purple" style={{ fontWeight: 800, fontFamily: 'monospace', fontSize: 12, margin: 0, width: 'fit-content' }}>
              {r.batchNo}
            </Tag>
            {r.entryTime && (
              <span style={{ fontSize: 11, fontWeight: 700, color: '#0284c7', display: 'flex', alignItems: 'center', gap: 4, marginTop: 1 }}>
                <ClockCircleOutlined style={{ fontSize: 10, color: '#0284c7' }} />
                {r.entryTime}
              </span>
            )}
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Customer & SOC #</span>,
        key: 'customer',
        width: 190,
        render: (_: any, r: RecentPackingLog) => (
          <div>
            <div style={{ fontWeight: 800, color: 'var(--theme-heading, var(--theme-text, #0f172a))', fontSize: 12.5 }}>
              {r.customerName === 'SAFETY STOCK' ? (
                <Tag color="gold" style={{ fontWeight: 800 }}>🛡️ SAFETY STOCK</Tag>
              ) : (
                r.customerName
              )}
            </div>
            {r.socNo && r.socNo !== '—' && r.socNo !== 'SAFETY_STOCK' && (
              <Tag color="blue" style={{ fontWeight: 700, fontSize: 11, padding: '0 6px', marginTop: 2, whiteSpace: 'nowrap' }}>
                SOC: {r.socNo}
              </Tag>
            )}
            {r.allocatedFromSafetyStock && (
              <Tag color="purple" style={{ fontWeight: 800, fontSize: 10.5, padding: '1px 6px', marginTop: 2, border: '1px solid #a855f7' }}>
                ⚡ Shifted from Safety Stock
              </Tag>
            )}
            {r.packagingStyle && (
              <div style={{ fontSize: 10.5, color: 'var(--theme-text-muted, #94a3b8)', marginTop: 1 }}>{r.packagingStyle}</div>
            )}
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Finished Good Item</span>,
        key: 'fgItem',
        width: 250,
        render: (_: any, r: RecentPackingLog) => {
          const rawName = r.fgItemName || '';
          let spokePart = rawName;
          let nipplePart = '';
          if (rawName.includes('__')) {
            const parts = rawName.split('__');
            spokePart = parts[0]?.trim();
            nipplePart = parts[1]?.trim();
          } else if (rawName.includes('_RM-')) {
            const parts = rawName.split('_RM-');
            spokePart = parts[0]?.trim();
            nipplePart = `RM-${parts[1]?.trim()}`;
          }
          return (
            <div>
              {/* 1. TOP: Item Code */}
              {r.fgItemCode && (
                <div style={{ marginBottom: 3 }}>
                  <Tag color="blue" style={{ fontSize: 10.5, fontFamily: 'monospace', fontWeight: 800, padding: '0 6px', margin: 0, whiteSpace: 'nowrap' }}>
                    {r.fgItemCode}
                  </Tag>
                </div>
              )}
              {/* 2. Spoke Description on clean unbroken line */}
              <div style={{ fontWeight: 800, color: 'var(--theme-heading, var(--theme-text, #0f172a))', fontSize: 12, whiteSpace: 'nowrap' }}>
                {spokePart || r.fgItemCode || 'Finished Good Spoke'}
              </div>
              {/* 3. Nipple Description below it */}
              {nipplePart && (
                <div style={{ fontSize: 11, color: '#38bdf8', fontWeight: 700, marginTop: 1, whiteSpace: 'nowrap' }}>
                  + {nipplePart}
                </div>
              )}
              {/* 4. Packing Line Station */}
              {r.line && (
                <div style={{ fontSize: 10, color: 'var(--theme-text-muted, #94a3b8)', marginTop: 2, whiteSpace: 'nowrap' }}>
                  Line: {r.line}
                </div>
              )}
            </div>
          );
        },
      },
      {
        title: <span style={{ fontWeight: 800 }}>Spoke Packing Mode</span>,
        key: 'packingMode',
        width: 240,
        render: (_: any, r: RecentPackingLog) => {
          if (r.isActivityEvent && r.activityType === 'NIPPLE_COMPLETED') {
            const origFmt = r.originalPackedDateIso && dayjs(r.originalPackedDateIso).isValid()
              ? dayjs(r.originalPackedDateIso).format('DD MMM YYYY')
              : r.originalPackedDateIso || '—';
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <Tag color="cyan" icon={<CheckCircleFilled />} style={{ fontWeight: 800, fontSize: 11.5, padding: '2px 8px', margin: 0, width: 'fit-content', borderRadius: 4 }}>
                  NIPPLE COMPLETED
                </Tag>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#0284c7' }}>
                  {r.cartons} CTN Finalized {r.pendingNippleCode ? `(${r.pendingNippleCode})` : ''}
                </div>
                <div style={{ fontSize: 10.5, color: 'var(--theme-text-muted, #94a3b8)' }}>
                  Orig. Packed: {origFmt} · No Production Double-Count
                </div>
              </div>
            );
          }
          if (r.isActivityEvent && r.activityType === 'SHIFTED_TO_SOC') {
            const origFmt = r.originalPackedDateIso && dayjs(r.originalPackedDateIso).isValid()
              ? dayjs(r.originalPackedDateIso).format('DD MMM YYYY')
              : r.originalPackedDateIso || '—';
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <Tag color="blue" icon={<SwapOutlined />} style={{ fontWeight: 800, fontSize: 11.5, padding: '2px 8px', margin: 0, width: 'fit-content', borderRadius: 4 }}>
                  SHIFTED TO SOC
                </Tag>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#2563eb' }}>
                  Safety Stock → {r.customerName} ({r.socNo})
                </div>
                <div style={{ fontSize: 10.5, color: 'var(--theme-text-muted, #94a3b8)' }}>
                  Orig. Packed: {origFmt} · Allocation Event
                </div>
              </div>
            );
          }
          const mode = r.packingMode || 'FULL_SET';
          const bagOrCtn = r.packagingStyle?.toLowerCase().includes('bag') ? 'Bags' : 'Cartons';

          if (mode === 'OUTER_ONLY') {
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <Tag
                  color="purple"
                  style={{
                    fontWeight: 800,
                    fontSize: 11.5,
                    padding: '2px 8px',
                    margin: 0,
                    width: 'fit-content',
                    borderRadius: 4,
                  }}
                >
                  🟣 Only Outer Packing
                </Tag>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#a855f7', marginTop: 1 }}>
                  {r.cartons} {bagOrCtn} ({formatNumber(r.pcs, 0)} PCS)
                </div>
                <div style={{ fontSize: 10, color: 'var(--theme-text-muted, #94a3b8)' }}>
                  Customer Req: Only Outer Spokes (+ Nipple)
                </div>
              </div>
            );
          }

          if (mode === 'INNER_ONLY') {
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <Tag
                  color="blue"
                  style={{
                    fontWeight: 800,
                    fontSize: 11.5,
                    padding: '2px 8px',
                    margin: 0,
                    width: 'fit-content',
                    borderRadius: 4,
                  }}
                >
                  🔹 Only Inner Packing
                </Tag>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#0284c7', marginTop: 1 }}>
                  {r.cartons} {bagOrCtn} ({formatNumber(r.pcs, 0)} PCS)
                </div>
                <div style={{ fontSize: 10, color: 'var(--theme-text-muted, #94a3b8)' }}>
                  Customer Req: Only Inner Spokes (+ Nipple)
                </div>
              </div>
            );
          }

          if (mode === 'WITHOUT_NIPPLE' || r.withoutNipple || r.status === 'WITHOUT_NIPPLE') {
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <Tag
                  color="warning"
                  icon={<ClockCircleOutlined />}
                  style={{
                    fontWeight: 800,
                    fontSize: 11.5,
                    padding: '2px 8px',
                    margin: 0,
                    width: 'fit-content',
                    borderRadius: 4,
                  }}
                >
                  Without Nipple (Spokes Only)
                </Tag>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#d97706', marginTop: 1 }}>
                  {r.cartons} Bags ({formatNumber(r.pcs, 0)} PCS)
                </div>
                <div style={{ fontSize: 10, color: 'var(--theme-text-muted, #94a3b8)' }}>
                  Pending Nipple: {r.pendingNippleCode || 'Arrival Pending'}
                </div>
              </div>
            );
          }

          // Default: FULL_SET (Inner + Outer Complete Pack)
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <Tag
                color="success"
                icon={<CheckCircleFilled />}
                style={{
                  fontWeight: 800,
                  fontSize: 11.5,
                  padding: '2px 8px',
                  margin: 0,
                  width: 'fit-content',
                  borderRadius: 4,
                }}
              >
                Inner + Outer Complete Pack
              </Tag>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#16a34a', marginTop: 1 }}>
                {r.cartons} Cartons Complete ({formatNumber(r.pcs, 0)} PCS)
              </div>
              <div style={{ fontSize: 10, color: 'var(--theme-text-muted, #94a3b8)' }}>
                Full Set · Inner + Outer + Nipple
              </div>
            </div>
          );
        },
      },
      {
        title: <span style={{ fontWeight: 800 }}>Packed Quantity & Weight</span>,
        key: 'packedQty',
        width: 220,
        render: (_: any, r: RecentPackingLog) => {
          const wtKg = r.weightKg > 0
            ? r.weightKg
            : computeFgBatchWeightKg(r.fgItemCode, r.fgItemName, r.cartons || 50, r.withoutNipple || r.status === 'WITHOUT_NIPPLE');
          return (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, fontWeight: 800, color: '#38bdf8', whiteSpace: 'nowrap' }}>
                  {formatNumber(r.pcs, 0)} PCS
                </span>
                <span style={{ color: 'var(--theme-text-muted, #94a3b8)', fontSize: 10 }}>•</span>
                <Tag color="blue" style={{ fontWeight: 700, fontSize: 11, margin: 0, whiteSpace: 'nowrap' }}>
                  {formatNumber(r.gross, 0)} GRS
                </Tag>
                <Tag color="green" style={{ fontWeight: 800, fontSize: 11.5, margin: 0, whiteSpace: 'nowrap' }}>
                  {r.cartons} CTN
                </Tag>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
                <Tag color="cyan" style={{ fontWeight: 800, fontSize: 11, margin: 0, whiteSpace: 'nowrap' }}>
                  ⚖️ {formatNumber(wtKg, 1)} KG
                </Tag>
              </div>
            </div>
          );
        },
      },
      {
        title: <span style={{ fontWeight: 800 }}>Component Scrap</span>,
        key: 'scrap',
        width: 150,
        render: (_: any, r: RecentPackingLog) => {
          if (r.rejectionPcs > 0) {
            return (
              <div>
                <Tag color="error" style={{ fontWeight: 800, fontSize: 11, whiteSpace: 'nowrap' }}>
                  {formatNumber(r.rejectionPcs, 0)} PCS ({r.rejectionKg} KG)
                </Tag>
                {r.rejectionDetail && (
                  <div style={{ fontSize: 10, color: '#dc2626', marginTop: 2 }}>
                    {r.rejectionDetail}
                  </div>
                )}
              </div>
            );
          }
          return <span style={{ color: 'var(--theme-text-muted, #94a3b8)', fontSize: 11 }}>None</span>;
        },
      },
      {
        title: <span style={{ fontWeight: 800 }}>Status</span>,
        key: 'status',
        width: 155,
        align: 'center',
        render: (_: any, r: RecentPackingLog) => {
          if (r.isActivityEvent && r.activityType === 'SHIFTED_TO_SOC') {
            return (
              <Tag color="blue" icon={<SwapOutlined />} style={{ fontWeight: 800, fontSize: 11, padding: '2px 8px', margin: 0 }}>
                SHIFTED TO SOC
              </Tag>
            );
          }
          if (r.isActivityEvent && r.activityType === 'NIPPLE_COMPLETED') {
            return (
              <Tag color="success" icon={<CheckCircleFilled />} style={{ fontWeight: 800, fontSize: 11, padding: '2px 8px', margin: 0 }}>
                NIPPLE COMPLETED
              </Tag>
            );
          }
          if (r.withoutNipple || r.status === 'WITHOUT_NIPPLE') {
            return (
              <Tooltip title={`Spokes packed in White Poly Bag (Safety Stock). Nipple arrival pending: ${r.pendingNippleCode || 'Nipple'} (${r.pendingNippleGross || 0} GRS). Cannot be dispatched until nipples are added.`}>
                <Tag color="warning" icon={<ClockCircleOutlined />} style={{ fontWeight: 800, fontSize: 11, padding: '2px 8px', margin: 0 }}>
                  WITHOUT NIPPLE (INCOMPLETE)
                </Tag>
              </Tooltip>
            );
          }
          return (
            <Tag color="success" icon={<CheckCircleFilled />} style={{ fontWeight: 700 }}>
              SAVED
            </Tag>
          );
        },
      },
      {
        title: <span style={{ fontWeight: 800 }}>Actions</span>,
        key: 'actions',
        width: 175,
        align: 'center',
        render: (_: any, r: RecentPackingLog) => {
          if (r.isActivityEvent) {
            const parentRow = (r.sourceEntryId && baseEntryMap.get(r.sourceEntryId)) || r;
            return (
              <Space size={4}>
                <Tooltip title="View Linked Batch Details">
                  <Button
                    type="text"
                    size="small"
                    icon={<EyeOutlined style={{ color: '#0284c7', fontSize: 15 }} />}
                    onClick={() => handleOpenViewModal(parentRow)}
                  />
                </Tooltip>
              </Space>
            );
          }
          return (
          <Space size={4}>
            {(r.withoutNipple || r.status === 'WITHOUT_NIPPLE') && (
              <Tooltip title="Complete Batch: Add Nipple Stock & Finalize for Dispatch">
                <Button
                  size="small"
                  type="primary"
                  icon={<PlusCircleOutlined />}
                  onClick={() => handleOpenAddNippleModal(r)}
                  style={{
                    background: '#10b981',
                    borderColor: '#10b981',
                    fontWeight: 800,
                    fontSize: 11,
                    height: 24,
                    padding: '0 8px',
                    borderRadius: 4,
                  }}
                >
                  + Add Nipple
                </Button>
              </Tooltip>
            )}
            <Tooltip title="View Entry Details">
              <Button
                type="text"
                size="small"
                icon={<EyeOutlined style={{ color: '#0284c7', fontSize: 15 }} />}
                onClick={() => handleOpenViewModal(r)}
              />
            </Tooltip>
            <Tooltip title="Edit Entry (Opens in Modal)">
              <Button
                type="text"
                size="small"
                icon={<EditOutlined style={{ color: '#d97706', fontSize: 15 }} />}
                onClick={() => {
                  handleEditEntry(r);
                  setEntryModalOpen(true);
                  setIsModalMinimized(false);
                  setModalPos({ x: 0, y: 0 });
                }}
              />
            </Tooltip>
            <Tooltip title="Delete Entry">
              <Popconfirm
                title="Delete Packing Production Entry?"
                description={`Are you sure you want to delete batch ${r.batchNo}? This will reverse inventory postings.`}
                onConfirm={() => handleDeleteEntry(r.id)}
                okText="Yes, Delete"
                cancelText="Cancel"
                okButtonProps={{ danger: true }}
              >
                <Button
                  type="text"
                  danger
                  size="small"
                  icon={<DeleteOutlined style={{ fontSize: 15 }} />}
                />
              </Popconfirm>
            </Tooltip>
          </Space>
          );
        },
      },
    ];

    // ── Dedicated Table Columns for Pending Incomplete Packing (Held in Safety Stock) ──
    const pendingQueueColumns: any = [
      {
        title: '#',
        width: 45,
        align: 'center',
        render: (_: any, __: any, i: number) => i + 1,
      },
      {
        title: <span style={{ fontWeight: 800 }}>Batch # & Date</span>,
        key: 'batch',
        width: 175,
        render: (_: any, r: RecentPackingLog) => {
          const dateStr = (() => {
            if (!r.entryDate) return '—';
            if (r.entryDate.includes('/')) {
              const p = dayjs(r.entryDate, 'DD/MM/YYYY');
              if (p.isValid()) return p.format('DD MMM YYYY');
            }
            const d = dayjs(r.entryDate);
            if (d.isValid()) return d.format('DD MMM YYYY');
            if (r.createdAtMs) {
              const c = dayjs(r.createdAtMs);
              if (c.isValid()) return c.format('DD MMM YYYY');
            }
            return r.entryDate;
          })();
          return (
            <div>
              <Tag color="orange" style={{ fontWeight: 800, fontSize: 12, padding: '2px 8px', borderRadius: 4 }}>
                {r.batchNo}
              </Tag>
              <div style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', marginTop: 4 }}>
                📅 {dateStr}
                {r.createdAtMs ? ` · ${dayjs(r.createdAtMs).format('hh:mm A')}` : ''}
              </div>
            </div>
          );
        },
      },
      {
        title: <span style={{ fontWeight: 800 }}>Customer & SOC #</span>,
        key: 'customer',
        width: 210,
        render: (_: any, r: RecentPackingLog) => (
          <div>
            <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--theme-heading, var(--theme-text, #f8fafc))' }}>
              {r.customerName}
            </div>
            <div style={{ fontSize: 11.5, color: '#38bdf8', fontWeight: 600, marginTop: 2 }}>
              SOC: {r.socNo || 'General Stock'}
            </div>
            <Tag color="gold" style={{ fontSize: 10, marginTop: 4, fontWeight: 700 }}>
              {r.packagingStyle || 'White Poly Bag (Safety Stock)'}
            </Tag>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Finished Good Item</span>,
        key: 'item',
        width: 250,
        render: (_: any, r: RecentPackingLog) => (
          <div>
            <Tag color="blue" style={{ fontSize: 10.5, fontWeight: 700 }}>
              {r.fgItemCode}
            </Tag>
            <div style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--theme-text, #e2e8f0)', marginTop: 2 }}>
              {r.fgItemName}
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Packed Quantity</span>,
        key: 'qty',
        width: 190,
        render: (_: any, r: RecentPackingLog) => (
          <div>
            <div style={{ fontWeight: 800, fontSize: 13.5, color: 'var(--theme-heading, var(--theme-text, #f8fafc))' }}>
              {formatNumber(r.pcs, 0)} PCS <span style={{ color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600 }}>({formatNumber(r.gross, 0)} GRS)</span>
            </div>
            <div style={{ fontSize: 11.5, color: '#fb923c', fontWeight: 700, marginTop: 2 }}>
              📦 {formatNumber(r.cartons, 0)} Cartons · ⚖️ {formatNumber(r.weightKg, 1)} KG
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Missing Nipple (Pending Arrival)</span>,
        key: 'pendingNipple',
        width: 220,
        render: (_: any, r: RecentPackingLog) => (
          <div style={{ background: 'rgba(239, 68, 68, 0.15)', padding: '6px 10px', borderRadius: 6, border: '1px dashed #ef4444' }}>
            <div style={{ fontWeight: 800, fontSize: 12, color: '#f87171' }}>
              ⚠️ {r.pendingNippleCode || 'Nipple Required'}
            </div>
            <div style={{ fontSize: 11, color: '#fca5a5', fontWeight: 600, marginTop: 2 }}>
              Pending: <strong style={{ color: '#ffffff' }}>{formatNumber(r.pendingNippleGross || r.gross, 0)} GRS</strong> ({formatNumber(r.pcs, 0)} PCS)
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Safety Stock Status</span>,
        key: 'holdingStatus',
        width: 175,
        align: 'center',
        render: () => (
          <div>
            <Tag color="warning" icon={<ClockCircleOutlined />} style={{ fontWeight: 800, fontSize: 11, padding: '2px 8px' }}>
              HELD IN SAFETY STOCK
            </Tag>
            <div style={{ fontSize: 10, color: '#dc2626', fontWeight: 700, marginTop: 4 }}>
              ⛔ Blocked from Dispatch
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Action</span>,
        key: 'action',
        width: 195,
        align: 'center',
        render: (_: any, r: RecentPackingLog) => (
          <Button
            type="primary"
            icon={<PlusCircleOutlined />}
            onClick={() => handleOpenAddNippleModal(r)}
            style={{
              background: '#059669',
              borderColor: '#059669',
              fontWeight: 800,
              fontSize: 11.5,
              height: 32,
              borderRadius: 6,
              boxShadow: '0 2px 6px rgba(5, 150, 105, 0.3)',
            }}
          >
            + Add Nipple & Finalize
          </Button>
        ),
      },
    ];

    // ── Dedicated Table Columns for Grouped Finished Good Items (Pending Nipple Queue) ──
    const groupedPendingColumns: any = [
      {
        title: '#',
        width: 45,
        align: 'center',
        render: (_: any, __: any, i: number) => (
          <span style={{ fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)' }}>{i + 1}</span>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Finished Good Item</span>,
        key: 'item',
        width: 270,
        render: (_: any, r: GroupedPendingItem) => (
          <div>
            <Tag color="blue" style={{ fontSize: 11, fontWeight: 800, padding: '1px 8px', borderRadius: 4 }}>
              {r.fgItemCode}
            </Tag>
            <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--theme-heading, var(--theme-text, #f8fafc))', marginTop: 3 }}>
              {r.fgItemName}
            </div>
            <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {r.customers.slice(0, 3).map((c, ci) => (
                <Tag key={ci} color="cyan" style={{ fontSize: 10, margin: 0, fontWeight: 600 }}>
                  {c}
                </Tag>
              ))}
              {r.customers.length > 3 && (
                <Tag color="default" style={{ fontSize: 10, margin: 0 }}>
                  +{r.customers.length - 3} more
                </Tag>
              )}
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Waiting Batches</span>,
        key: 'batches',
        width: 230,
        render: (_: any, r: GroupedPendingItem) => (
          <div>
            <Space size={6} style={{ marginBottom: 4 }}>
              <Tag color="orange" style={{ fontWeight: 800, fontSize: 11.5, padding: '2px 8px', borderRadius: 4 }}>
                {r.batchCount} {r.batchCount === 1 ? 'Batch' : 'Batches'}
              </Tag>
              <span style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)' }}>
                Latest: {(() => {
                  if (!r.latestEntryDate) return '—';
                  if (r.latestEntryDate.includes('/')) {
                    const p = dayjs(r.latestEntryDate, 'DD/MM/YYYY');
                    if (p.isValid()) return p.format('DD MMM');
                  }
                  const d = dayjs(r.latestEntryDate);
                  if (d.isValid()) return d.format('DD MMM');
                  return r.latestEntryDate;
                })()}
              </span>
            </Space>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, maxHeight: 48, overflowY: 'auto' }}>
              {r.batches.slice(0, 5).map((b) => (
                <Tag key={b.id} color="default" style={{ fontSize: 10.5, fontWeight: 700, margin: 0 }}>
                  {b.batchNo}
                </Tag>
              ))}
              {r.batches.length > 5 && (
                <Tag color="gold" style={{ fontSize: 10, fontWeight: 700, margin: 0 }}>
                  +{r.batches.length - 5} more
                </Tag>
              )}
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Total Packed Quantity</span>,
        key: 'qty',
        width: 200,
        render: (_: any, r: GroupedPendingItem) => (
          <div>
            <div style={{ fontWeight: 800, fontSize: 13.5, color: 'var(--theme-heading, var(--theme-text, #f8fafc))' }}>
              {formatNumber(r.totalPcs, 0)} PCS <span style={{ color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600, fontSize: 11.5 }}>({formatNumber(r.totalGross, 0)} GRS)</span>
            </div>
            <div style={{ fontSize: 12, color: '#fb923c', fontWeight: 700, marginTop: 3 }}>
              📦 <strong style={{ fontSize: 13 }}>{formatNumber(r.totalCartons, 0)}</strong> Cartons · ⚖️ {formatNumber(r.totalWeightKg, 1)} KG
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Missing Nipple Requirement</span>,
        key: 'pendingNipple',
        width: 240,
        render: (_: any, r: GroupedPendingItem) => (
          <div style={{ background: 'rgba(239, 68, 68, 0.12)', padding: '6px 10px', borderRadius: 6, border: '1px dashed #ef4444' }}>
            <div style={{ fontWeight: 800, fontSize: 12, color: '#f87171' }}>
              ⚠️ {r.pendingNippleCode || 'Nipple Required'}
            </div>
            <div style={{ fontSize: 11.5, color: '#fca5a5', fontWeight: 600, marginTop: 2 }}>
              Total Needed: <strong style={{ color: 'var(--theme-text, #ffffff)' }}>{formatNumber(r.totalPendingNippleGross, 0)} GRS</strong> ({formatNumber(r.totalPendingNipplePcs, 0)} PCS)
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Safety Stock Status</span>,
        key: 'status',
        width: 175,
        align: 'center',
        render: () => (
          <div>
            <Tag color="warning" icon={<ClockCircleOutlined />} style={{ fontWeight: 800, fontSize: 11, padding: '3px 8px' }}>
              HELD IN SAFETY STOCK
            </Tag>
            <div style={{ fontSize: 10, color: '#dc2626', fontWeight: 700, marginTop: 4 }}>
              ⛔ Blocked from Dispatch
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800 }}>Action</span>,
        key: 'action',
        width: 170,
        align: 'center',
        render: (_: any, r: GroupedPendingItem) => {
          const isExpanded = expandedPendingItemKeys.includes(r.key);
          return (
            <Space direction="vertical" size={4} style={{ width: '100%' }}>
              <Button
                size="small"
                type="primary"
                ghost
                icon={isExpanded ? <DownOutlined /> : <RightOutlined />}
                onClick={() => {
                  setExpandedPendingItemKeys((prev) =>
                    prev.includes(r.key) ? prev.filter((k) => k !== r.key) : [...prev, r.key]
                  );
                }}
                style={{
                  fontWeight: 700,
                  fontSize: 11,
                  width: '100%',
                  borderRadius: 6,
                }}
              >
                {isExpanded ? 'Hide Batches' : `View ${r.batchCount} Batches`}
              </Button>
              {r.batches.length === 1 && (
                <Button
                  size="small"
                  type="primary"
                  icon={<PlusCircleOutlined />}
                  onClick={() => handleOpenAddNippleModal(r.batches[0])}
                  style={{
                    background: '#059669',
                    borderColor: '#059669',
                    fontWeight: 700,
                    fontSize: 11,
                    width: '100%',
                    borderRadius: 6,
                  }}
                >
                  + Add Nipple
                </Button>
              )}
            </Space>
          );
        },
      },
    ];

    // ── Table Parent Row Columns (Grouped by Date) ──
    const dateGroupColumns: any = [
      {
        title: <span style={{ fontWeight: 800, fontSize: 13 }}>Date & Production Session</span>,
        dataIndex: 'displayDate',
        key: 'displayDate',
        render: (val: string, record: any) => (
          <div>
            <Space align="center" size={8}>
              <CalendarOutlined style={{ color: '#0284c7', fontSize: 16 }} />
              <span style={{ fontWeight: 800, fontSize: 14, color: 'var(--theme-heading, var(--theme-text, #0f172a))' }}>{val}</span>
              <Tag color="blue" style={{ fontWeight: 700, borderRadius: 4, marginLeft: 4, whiteSpace: 'nowrap' }}>
                {record.physicalBatchesCount} Packed
              </Tag>
              {record.movementEventsCount > 0 && (
                <Tag color="cyan" style={{ fontWeight: 700, borderRadius: 4, whiteSpace: 'nowrap' }}>
                  {record.movementEventsCount} {record.movementEventsCount === 1 ? 'Movement' : 'Movements'}
                </Tag>
              )}
            </Space>
            <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Tag
                color="purple"
                style={{ fontWeight: 800, fontSize: 11.5, padding: '2px 8px', borderRadius: 4, whiteSpace: 'nowrap', margin: 0 }}
              >
                🏢 {record.divisionName || 'Spoke Division'}
              </Tag>
              <Tag
                color="geekblue"
                style={{ fontWeight: 700, fontSize: 11.5, padding: '2px 8px', borderRadius: 4, whiteSpace: 'nowrap', margin: 0 }}
              >
                🕒 {record.shiftName?.includes('General') ? 'General Shift (8:30 AM - 5:30 PM)' : (record.shiftName || 'General Shift')}
              </Tag>
              {record.dayOtHours > 0 ? (
                <Tag
                  color="warning"
                  style={{ fontWeight: 800, fontSize: 11, padding: '2px 7px', borderRadius: 4, whiteSpace: 'nowrap', margin: 0 }}
                >
                  ⏱️ +{record.dayOtHours}h Overtime
                </Tag>
              ) : (
                <Tag
                  color="default"
                  style={{ fontWeight: 600, fontSize: 10.5, padding: '1px 6px', borderRadius: 4, whiteSpace: 'nowrap', margin: 0 }}
                >
                  Standard (8h)
                </Tag>
              )}
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800, fontSize: 13 }}>Fixed Target & OT</span>,
        key: 'fixedTarget',
        width: 195,
        render: (r: any) => {
          const otCtnDisplay = Math.round((r.dayOtHours || 0) * (125 / 8) * 10) / 10;
          return (
            <div>
              <Tag color="cyan" style={{ fontWeight: 800, fontSize: 13, padding: '2px 8px', borderRadius: 4, margin: 0, whiteSpace: 'nowrap' }}>
                🎯 {r.effectiveTargetCartons} Cartons
              </Tag>
              {r.dayOtHours > 0 ? (
                <div style={{ fontSize: 11, color: '#f59e0b', fontWeight: 700, marginTop: 3, whiteSpace: 'nowrap' }}>
                  125 Base (8h) + {otCtnDisplay} ({r.dayOtHours}h OT)
                </div>
              ) : (
                <div style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', marginTop: 2, whiteSpace: 'nowrap' }}>
                  125 Base (8h) · Standard Target
                </div>
              )}
            </div>
          );
        },
      },
      {
        title: <span style={{ fontWeight: 800, fontSize: 13 }}>Day Total Packed & Weight</span>,
        key: 'dayTotal',
        width: 270,
        render: (r: any) => (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Tag color="green" style={{ fontWeight: 800, fontSize: 13, margin: 0, whiteSpace: 'nowrap' }}>
                {r.totalCartons} Cartons Packed
              </Tag>
              {r.nippleCompletedCartons > 0 && (
                <Tag color="cyan" style={{ fontWeight: 800, fontSize: 11, margin: 0, whiteSpace: 'nowrap' }}>
                  +{r.nippleCompletedCartons} CTN Nipples Completed
                </Tag>
              )}
              {r.shiftedEventCartons > 0 && (
                <Tag color="blue" style={{ fontWeight: 800, fontSize: 11, margin: 0, whiteSpace: 'nowrap' }}>
                  {r.shiftedEventCartons} CTN Shifted to SOC
                </Tag>
              )}
              {r.shiftedCartons > 0 && r.shiftedEventCartons === 0 && (
                <Tag color="purple" style={{ fontWeight: 800, fontSize: 10.5, margin: 0, border: '1px solid #c084fc' }}>
                  ({r.producedCartons} Produced + {r.shiftedCartons} Shifted)
                </Tag>
              )}
              <Tag color="blue" style={{ fontWeight: 700, fontSize: 12, margin: 0, whiteSpace: 'nowrap' }}>
                {r.totalGross} Gross
              </Tag>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: '#818cf8', whiteSpace: 'nowrap' }}>
                {formatNumber(r.totalPcs, 0)} PCS
              </span>
              <span style={{ color: 'var(--theme-text-muted, #94a3b8)', fontSize: 10 }}>•</span>
              <Tag color="cyan" style={{ fontWeight: 800, fontSize: 12, margin: 0, whiteSpace: 'nowrap' }}>
                {formatNumber(r.totalWeightKg, 1)} KG
              </Tag>
            </div>
          </div>
        ),
      },
      {
        title: <span style={{ fontWeight: 800, fontSize: 13 }}>Day Achievement</span>,
        key: 'achievement',
        width: 190,
        render: (r: any) => {
          const pct = r.achievementPct;
          const color = pct >= 100 ? '#16a34a' : pct >= 50 ? '#0284c7' : '#ea580c';
          return (
            <div style={{ width: 170 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, fontWeight: 700, color, marginBottom: 2 }}>
                <span>{pct}% Achieved</span>
                <span style={{ whiteSpace: 'nowrap' }}>{r.totalCartons} / {r.effectiveTargetCartons} CTN</span>
              </div>
              <Progress percent={Math.min(100, pct)} size="small" strokeColor={color} showInfo={false} />
            </div>
          );
        },
      },
      {
        title: <span style={{ fontWeight: 800, fontSize: 13 }}>Action</span>,
        key: 'action',
        width: 150,
        align: 'center',
        render: (r: any) => (
          <Button
            size="small"
            icon={<PlusOutlined />}
            onClick={(e) => {
              e.stopPropagation();
              clearEntryForm();
              if (r.rawDate) {
                const parsed = dayjs(r.rawDate);
                if (parsed.isValid()) {
                  setEntryDate(parsed);
                  form.setFieldValue('entryDate', parsed);
                }
              }
              if (r.shiftId) {
                setSelectedShiftId(r.shiftId);
                form.setFieldValue('shiftId', r.shiftId);
              }
              if (r.dayOtHours !== undefined) {
                setOvertimeHours(r.dayOtHours);
              }
              if (r.divisionId) {
                setSelectedDivisionId(r.divisionId);
                form.setFieldValue('divisionId', r.divisionId);
              }
              const sessionBaseTarget = 125;
              setTargetCartons(125);
              setLockedSession({
                isLocked: true,
                dateKey: r.dateKey,
                rawDate: r.rawDate,
                displayDate: r.displayDate,
                shiftId: r.shiftId,
                shiftName: r.shiftName,
                overtimeHours: r.dayOtHours,
                divisionId: r.divisionId,
                divisionName: r.divisionName,
                targetCartons: sessionBaseTarget,
              });
              setEntryModalOpen(true);
              setIsModalMinimized(false);
              setModalPos({ x: 0, y: 0 });
            }}
            style={{ fontWeight: 700, color: '#059669', borderColor: '#bbf7d0', background: '#f0fdf4' }}
          >
            + Add for Date
          </Button>
        ),
      },
    ];

    return (
      <div className="erp-hand-packing-executive" style={{ padding: '0', width: '100%' }}>
        {areaBreakdownBanner}
        {/* ── Top Summary Stat Cards (Full Theme Support with Shaded Gradients & Big Icons) ── */}
        {(() => {
          const completePackingBatches = recentSavedEntries.filter(
            (r) => !r.withoutNipple && r.status !== 'WITHOUT_NIPPLE' && r.customerName !== 'SAFETY STOCK' && !r.customerName.toLowerCase().includes('safety stock')
          );
          // Stock cards: all active stock (no date range). Complete packing stays period-based.
          const safetyStockBatches = activeStockEntries.filter(
            (r) => !r.withoutNipple && r.status !== 'WITHOUT_NIPPLE' && (r.customerName === 'SAFETY STOCK' || r.customerName.toLowerCase().includes('safety stock'))
          );
          const shortPackingBatches = activeStockEntries.filter(
            (r) => r.withoutNipple || r.status === 'WITHOUT_NIPPLE'
          );

          const completeCartons = Math.round(completePackingBatches.reduce((s, r) => s + (r.cartons || 0), 0) * 100) / 100;
          const completeGross = Math.round(completePackingBatches.reduce((s, r) => s + (r.gross || 0), 0) * 100) / 100;

          const safetyCartons = Math.round(safetyStockBatches.reduce((s, r) => s + (r.cartons || 0), 0) * 100) / 100;
          const safetyGross = Math.round(safetyStockBatches.reduce((s, r) => s + (r.gross || 0), 0) * 100) / 100;

          const shortCartons = Math.round(shortPackingBatches.reduce((s, r) => s + (r.cartons || 0), 0) * 100) / 100;
          const shortGross = Math.round(shortPackingBatches.reduce((s, r) => s + (r.gross || 0), 0) * 100) / 100;

          return (
            <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
              {/* Card 1: Daily Shift Target */}
              <Col xs={12} sm={6}>
                <Card
                  size="small"
                  style={{
                    borderRadius: 10,
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    borderLeft: '5px solid #10b981',
                    background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.1) 0%, rgba(16, 185, 129, 0.02) 100%)',
                    boxShadow: '0 3px 10px rgba(0,0,0,0.12)',
                    position: 'relative',
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: '#10b981', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>🎯 Daily Target (8h Base)</span>
                      </div>
                      <div style={{ fontSize: 24, fontWeight: 900, color: 'var(--theme-heading, var(--theme-text, #0f172a))', marginTop: 4 }}>
                        100 <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)' }}>Cartons</span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        1,000 Gross / 144,000 PCS
                      </div>
                    </div>
                    <div style={{ background: 'rgba(16, 185, 129, 0.15)', borderRadius: '50%', width: 42, height: 42, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <span style={{ fontSize: 22 }}>🎯</span>
                    </div>
                  </div>
                </Card>
              </Col>

              {/* Card 2: Complete Packing (Dispatch Ready) */}
              <Col xs={12} sm={6}>
                <Card
                  size="small"
                  style={{
                    borderRadius: 10,
                    border: '1px solid rgba(5, 150, 105, 0.35)',
                    borderLeft: '5px solid #059669',
                    background: 'linear-gradient(135deg, rgba(5, 150, 105, 0.12) 0%, rgba(5, 150, 105, 0.02) 100%)',
                    boxShadow: '0 3px 10px rgba(0,0,0,0.12)',
                    position: 'relative',
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: '#059669', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>📦 Complete Packing</span>
                      </div>
                      <div style={{ fontSize: 24, fontWeight: 900, color: '#059669', marginTop: 4 }}>
                        {completeCartons} <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)' }}>Cartons</span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        {completeGross} Gross ({completePackingBatches.length} Customer Batches Ready)
                      </div>
                    </div>
                    <div style={{ background: 'rgba(5, 150, 105, 0.15)', borderRadius: '50%', width: 42, height: 42, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <CheckCircleFilled style={{ fontSize: 24, color: '#059669' }} />
                    </div>
                  </div>
                </Card>
              </Col>

              {/* Card 3: Safety Stock (Buffer Unallocated) */}
              <Col xs={12} sm={6}>
                <Card
                  size="small"
                  style={{
                    borderRadius: 10,
                    border: '1px solid rgba(2, 132, 199, 0.35)',
                    borderLeft: '5px solid #0284c7',
                    background: 'linear-gradient(135deg, rgba(2, 132, 199, 0.12) 0%, rgba(2, 132, 199, 0.02) 100%)',
                    boxShadow: '0 3px 10px rgba(0,0,0,0.12)',
                    position: 'relative',
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: '#0284c7', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>🛡️ Safety Stock</span>
                      </div>
                      <div style={{ fontSize: 24, fontWeight: 900, color: '#0284c7', marginTop: 4 }}>
                        {safetyCartons} <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)' }}>Cartons</span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        {safetyGross} Gross ({safetyStockBatches.length} Batches Held in Stock)
                      </div>
                    </div>
                    <div style={{ background: 'rgba(2, 132, 199, 0.15)', borderRadius: '50%', width: 42, height: 42, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <DatabaseOutlined style={{ fontSize: 22, color: '#0284c7' }} />
                    </div>
                  </div>
                </Card>
              </Col>

              {/* Card 4: Short Packing (Pending Nipple Queue) */}
              <Col xs={12} sm={6}>
                <Card
                  size="small"
                  style={{
                    borderRadius: 10,
                    border: '1px solid rgba(245, 158, 11, 0.45)',
                    borderLeft: '5px solid #f59e0b',
                    background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.14) 0%, rgba(245, 158, 11, 0.02) 100%)',
                    boxShadow: '0 3px 10px rgba(0,0,0,0.12)',
                    position: 'relative',
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: '#f59e0b', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>⏳ Short Packing</span>
                      </div>
                      <div style={{ fontSize: 24, fontWeight: 900, color: '#f59e0b', marginTop: 4 }}>
                        {shortCartons} <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)' }}>Cartons</span>
                      </div>
                      <div style={{ fontSize: 11, color: '#f59e0b', fontWeight: 700, whiteSpace: 'nowrap' }}>
                        {shortGross} Gross ({shortPackingBatches.length} Batches Awaiting Nipple)
                      </div>
                    </div>
                    <div style={{ background: 'rgba(245, 158, 11, 0.18)', borderRadius: '50%', width: 42, height: 42, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <WarningFilled style={{ fontSize: 22, color: '#f59e0b' }} />
                    </div>
                  </div>
                </Card>
              </Col>
            </Row>
          );
        })()}

        <ProductionFilterBar
          ariaLabel="Packing register filters"
          value={packingFilters}
          onApply={handleApplyPackingFilters}
          onReset={handleResetPackingFilters}
          loading={recentLoading}
          optionsLoading={allowedDivisions.loading}
          fields={['division', 'shift', 'status', 'item']}
          divisionRequired
          divisionLocked={allowedDivisions.locked}
          defaultDivisionId={allowedDivisions.defaultDivisionId}
          defaultDatePreset="last7Days"
          options={{
            divisions: allowedDivisions.divisions,
            shifts: shifts.map((sh: any) => ({ id: sh.id, name: sh.name, startTime: sh.startTime, endTime: sh.endTime })),
            items: fgItems.map((f: any) => ({ id: f.id, name: f.name, itemCode: f.itemCode, itemType: f.itemType || 'FINISHED_GOOD' })),
            statuses: PACKING_STATUS_OPTIONS,
          }}
        />

        {/* ── Action Toolbar: Filters + Big Green Button ── */}
        <Card
          size="small"
          style={{
            borderRadius: 8,
            border: '1px solid var(--theme-border, #334155)',
            background: 'var(--theme-card-bg, var(--theme-surface, #ffffff))',
            marginBottom: 16,
            boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <Space wrap size={10}>
              <Input
                placeholder="Search Customer, SOC #, Item, Batch..."
                prefix={<SearchOutlined style={{ color: antToken.colorTextTertiary }} />}
                value={registerSearchText}
                onChange={(e) => updateRegisterSearch(e.target.value)}
                style={{ width: 280, borderRadius: 6, fontWeight: 600 }}
                allowClear
              />
              <Button icon={<SyncOutlined spin={recentLoading} />} onClick={() => loadRecentEntries({ page: 1 })} style={{ fontWeight: 600 }}>
                Refresh Table
              </Button>
              <Typography.Text type="secondary">Date filter uses Activity Date</Typography.Text>
              {!packingSocNo && recentTotal > recentSavedEntries.filter((r) => !r.isOpeningStock).length && (
                <Button onClick={() => loadRecentEntries({ page: recentPage + 1 })} loading={recentLoading} style={{ fontWeight: 600 }}>
                  Load more ({recentSavedEntries.filter((r) => !r.isOpeningStock).length} of {recentTotal})
                </Button>
              )}
            </Space>

            <Space size={10} wrap>
              {onNavigateTab && (
                <Button
                  size="large"
                  icon={<WhatsAppOutlined style={{ color: '#25D366', fontSize: 16 }} />}
                  onClick={() => onNavigateTab('packing-history', { openWhatsApp: 'today' })}
                  style={{
                    borderColor: '#25D366',
                    color: '#166534',
                    background: '#f0fdf4',
                    fontWeight: 700,
                    fontSize: 13.5,
                    height: 40,
                    borderRadius: 8,
                    boxShadow: '0 2px 6px rgba(37, 211, 102, 0.2)',
                  }}
                >
                  WhatsApp Today's Report
                </Button>
              )}
              <Button
                icon={<SwapOutlined />}
                onClick={() => setAllocateModalVisible(true)}
                style={{
                  background: 'rgba(124, 58, 237, 0.15)',
                  borderColor: '#8b5cf6',
                  color: '#c084fc',
                  fontWeight: 700,
                  fontSize: 13,
                  height: 40,
                  borderRadius: 8,
                }}
              >
                Move Safety Stock to SOC
              </Button>
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={() => {
                  clearEntryForm();
                  setLockedSession(null);
                  setEntryModalOpen(true);
                  setIsModalMinimized(false);
                  setModalPos({ x: 0, y: 0 });
                }}
                style={{
                  background: '#059669',
                  borderColor: '#059669',
                  fontWeight: 800,
                  fontSize: 14,
                  height: 40,
                  padding: '0 24px',
                  borderRadius: 8,
                  boxShadow: '0 2px 8px rgba(5, 150, 105, 0.25)',
                }}
              >
                + New Packing Production Entry
              </Button>
            </Space>
          </div>
        </Card>

        {/* ── Dedicated Standalone Table: Pending Nipple Safety Stock Holding Queue ── */}
        {pendingNippleEntries.length > 0 && (
          <Card
            size="small"
            style={{
              marginBottom: 16,
              borderRadius: 8,
              border: '1.5px solid #f59e0b',
              background: 'var(--theme-card-bg, var(--theme-surface, #ffffff))',
              boxShadow: '0 4px 14px rgba(245, 158, 11, 0.12)',
            }}
            title={
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <Space align="center" size={10}>
                  <div
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 8,
                      background: 'rgba(245, 158, 11, 0.15)',
                      border: '1px solid #f59e0b',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#f59e0b',
                      fontSize: 17,
                      fontWeight: 900,
                    }}
                  >
                    ⏳
                  </div>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: 14.5, color: '#f59e0b', display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span>Without Nipple Pack · Held in Safety Stock</span>
                      <Tag color="orange" style={{ fontWeight: 800, fontSize: 11, margin: 0 }}>
                        {pendingQueueViewMode === 'GROUPED' ? 'Consolidated Item View' : 'Flat Batch List'}
                      </Tag>
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--theme-text-muted, #94a3b8)' }}>
                      Spokes packed in White Poly Bags. Held in temporary Safety Stock — CANNOT be dispatched to customer or sent to FG Dispatch Warehouse until nipples are added.
                    </div>
                  </div>
                </Space>

                <Space size={8} wrap>
                  {/* View Mode Switcher: Grouped by Item vs All Batches */}
                  <Segmented
                    value={pendingQueueViewMode}
                    onChange={(val) => setPendingQueueViewMode(val as any)}
                    options={[
                      {
                        label: (
                          <Space size={4}>
                            <AppstoreOutlined style={{ color: pendingQueueViewMode === 'GROUPED' ? '#f59e0b' : undefined }} />
                            <span style={{ fontWeight: 700 }}>Grouped by Item</span>
                            <Badge count={groupedPendingNippleItems.length} style={{ backgroundColor: '#f59e0b' }} />
                          </Space>
                        ),
                        value: 'GROUPED',
                      },
                      {
                        label: (
                          <Space size={4}>
                            <FileTextOutlined />
                            <span style={{ fontWeight: 700 }}>All Batches</span>
                            <Tag color="default" style={{ margin: 0, fontSize: 10.5 }}>{pendingNippleEntries.length}</Tag>
                          </Space>
                        ),
                        value: 'DETAILED',
                      },
                    ]}
                  />

                  {pendingQueueViewMode === 'GROUPED' && (
                    <>
                      <Button
                        size="small"
                        icon={<DownOutlined style={{ fontSize: 11, color: '#f59e0b' }} />}
                        onClick={() => setExpandedPendingItemKeys(groupedPendingNippleItems.map((g) => g.key))}
                        style={{ fontWeight: 700, fontSize: 11.5, borderRadius: 6 }}
                      >
                        Expand All
                      </Button>
                      <Button
                        size="small"
                        icon={<RightOutlined style={{ fontSize: 11, color: '#64748b' }} />}
                        onClick={() => setExpandedPendingItemKeys([])}
                        style={{ fontWeight: 700, fontSize: 11.5, borderRadius: 6 }}
                      >
                        Collapse All
                      </Button>
                    </>
                  )}

                  {/* Export Actions Suite */}
                  <Tooltip title="Share Without Nipple Pack Summary on WhatsApp">
                    <Button
                      size="small"
                      icon={<WhatsAppOutlined style={{ color: '#25D366' }} />}
                      onClick={handleSharePendingNippleWhatsApp}
                      style={{
                        borderColor: '#25D366',
                        color: '#166534',
                        background: '#f0fdf4',
                        fontWeight: 700,
                        fontSize: 11.5,
                        borderRadius: 6,
                      }}
                    >
                      WhatsApp
                    </Button>
                  </Tooltip>

                  <Tooltip title="Print Without Nipple Pack Stock Sheet">
                    <Button
                      size="small"
                      icon={<PrinterOutlined style={{ color: '#0284c7' }} />}
                      onClick={handlePrintPendingNippleSummary}
                      style={{
                        borderColor: '#0284c7',
                        color: '#0369a1',
                        background: '#f0f9ff',
                        fontWeight: 700,
                        fontSize: 11.5,
                        borderRadius: 6,
                      }}
                    >
                      Print
                    </Button>
                  </Tooltip>

                  <Tooltip title="Download Without Nipple Pack PDF Report">
                    <Button
                      size="small"
                      icon={<FilePdfOutlined style={{ color: '#dc2626' }} />}
                      onClick={handleExportPendingNipplePdf}
                      style={{
                        borderColor: '#dc2626',
                        color: '#b91c1c',
                        background: '#fef2f2',
                        fontWeight: 700,
                        fontSize: 11.5,
                        borderRadius: 6,
                      }}
                    >
                      PDF
                    </Button>
                  </Tooltip>
                </Space>
              </div>
            }
          >
            {/* KPI Summary Strip */}
            <div style={{ display: 'flex', gap: 10, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              <Tag color="warning" style={{ fontSize: 12, fontWeight: 800, padding: '4px 12px', borderRadius: 6, margin: 0 }}>
                🗂️ {groupedPendingNippleItems.length} Finished Good Items
              </Tag>
              <Tag color="orange" style={{ fontSize: 12, fontWeight: 800, padding: '4px 12px', borderRadius: 6, margin: 0 }}>
                📋 {pendingNippleEntries.length} Incomplete Batches
              </Tag>
              <Tag color="gold" style={{ fontSize: 12, fontWeight: 800, padding: '4px 12px', borderRadius: 6, margin: 0 }}>
                📦 {formatNumber(pendingNippleEntries.reduce((s: number, r: RecentPackingLog) => s + (r.cartons || 0), 0), 0)} Cartons Total
              </Tag>
              <Tag color="volcano" style={{ fontSize: 12, fontWeight: 800, padding: '4px 12px', borderRadius: 6, margin: 0 }}>
                ⚖️ {formatNumber(pendingNippleEntries.reduce((s: number, r: RecentPackingLog) => s + (r.gross || 0), 0), 0)} GRS ({formatNumber(pendingNippleEntries.reduce((s: number, r: RecentPackingLog) => s + (r.pcs || 0), 0), 0)} PCS)
              </Tag>
              <Tag color="red" style={{ fontSize: 12, fontWeight: 800, padding: '4px 12px', borderRadius: 6, margin: 0 }}>
                ⚠️ {formatNumber(groupedPendingNippleItems.reduce((s: number, g: GroupedPendingItem) => s + (g.totalPendingNippleGross || 0), 0), 0)} GRS Nipple Deficit
              </Tag>
            </div>

            {pendingQueueViewMode === 'GROUPED' ? (
              <Table
                dataSource={groupedPendingNippleItems}
                rowKey="key"
                pagination={false}
                size="middle"
                bordered
                columns={groupedPendingColumns}
                expandable={{
                  expandedRowKeys: expandedPendingItemKeys,
                  onExpandedRowsChange: (keys) => setExpandedPendingItemKeys(keys as string[]),
                  expandIcon: ({ expanded, onExpand, record }) => (
                    <Button
                      type="text"
                      size="small"
                      icon={
                        <DiagonalExpandIcon
                          expanded={expanded}
                          color={expanded ? '#0284c7' : 'var(--theme-text-secondary, #64748b)'}
                          size={14}
                        />
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        onExpand(record, e);
                      }}
                      style={{
                        width: '26px',
                        height: '26px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderRadius: '6px',
                        backgroundColor: expanded ? 'rgba(2, 132, 199, 0.12)' : 'var(--theme-surface-alt, rgba(148, 163, 184, 0.12))',
                        border: `1.5px solid ${expanded ? '#0284c7' : 'var(--theme-border-secondary, #cbd5e1)'}`,
                        cursor: 'pointer',
                        boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
                        transition: 'all 0.2s ease',
                      }}
                      title={expanded ? 'Collapse batch breakdown' : 'Expand individual batches (↖↘)'}
                    />
                  ),
                  expandedRowRender: (record: GroupedPendingItem) => (
                    <div
                      style={{
                        margin: '6px 0',
                        background: 'var(--theme-surface-alt, #f8fafc)',
                        padding: 12,
                        borderRadius: 8,
                        border: '1px solid var(--theme-border, #e2e8f0)',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
                        <span style={{ fontWeight: 800, fontSize: 13, color: 'var(--theme-heading, #0f172a)' }}>
                          📦 Individual Batches for: <span style={{ color: '#0284c7' }}>{record.fgItemCode}</span> — {record.fgItemName} ({record.batchCount} {record.batchCount === 1 ? 'Batch' : 'Batches'})
                        </span>
                        <Space size={6}>
                          <Tag color="orange" style={{ fontWeight: 700 }}>
                            Total: {formatNumber(record.totalCartons, 0)} Cartons
                          </Tag>
                          <Tag color="volcano" style={{ fontWeight: 700 }}>
                            {formatNumber(record.totalGross, 0)} GRS ({formatNumber(record.totalPcs, 0)} PCS)
                          </Tag>
                        </Space>
                      </div>
                      <Table
                        dataSource={record.batches}
                        rowKey="id"
                        pagination={false}
                        size="small"
                        bordered
                        columns={pendingQueueColumns}
                      />
                    </div>
                  ),
                }}
              />
            ) : (
              <Table
                dataSource={pendingNippleEntries}
                rowKey="id"
                pagination={false}
                size="middle"
                bordered
                columns={pendingQueueColumns}
              />
            )}
          </Card>
        )}

        {/* ── Single-Line Packing Activity & SOC Ledger Table ── */}
        <Card
          size="small"
          style={{ marginBottom: 16, borderRadius: 8, borderColor: antToken.colorBorderSecondary }}
          title={
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <Space align="center" size={8}>
                <FileTextOutlined style={{ color: antToken.colorPrimary, fontSize: 16 }} />
                <span style={{ fontWeight: 800, fontSize: 14, color: antToken.colorTextHeading }}>
                  Packing Activity & SOC Ledger
                </span>
                <Tag color="blue" style={{ margin: 0, fontWeight: 700 }}>
                  {ledgerSummary.totalEvents} Events
                </Tag>
              </Space>
              <Space size={6} wrap>
                <Tooltip title="Total physical cartons currently allocated to the filtered rows (includes shifted batches & pending-nipple batches)">
                  <Tag color="default" style={{ margin: 0, fontWeight: 700 }}>
                    Total Allocated: {formatNumber(ledgerSummary.freshPackedCartons, 0)} CTN
                  </Tag>
                </Tooltip>
                <Tooltip title="Completed FULL_SET cartons ready for dispatch (Total Allocated − Pending Nipple)">
                  <Tag color="green" style={{ margin: 0, fontWeight: 700 }}>
                    Ready FG: {formatNumber(ledgerSummary.readyFullSetCartons, 0)} CTN
                  </Tag>
                </Tooltip>
                <Tag color="cyan" style={{ margin: 0, fontWeight: 700 }}>
                  Nipples Completed: {formatNumber(ledgerSummary.nippleCompletedCartons, 0)} CTN
                </Tag>
                <Tag color="geekblue" style={{ margin: 0, fontWeight: 700 }}>
                  Shifted to SOC: {formatNumber(ledgerSummary.shiftedToSocCartons, 0)} CTN
                </Tag>
                {ledgerSummary.pendingNippleCartons > 0 && (
                  <Tag color="warning" style={{ margin: 0, fontWeight: 700 }}>
                    Pending Nipple: {formatNumber(ledgerSummary.pendingNippleCartons, 0)} CTN
                  </Tag>
                )}
              </Space>
            </div>
          }
        >
          {/* Fast Top Filter Bar */}
          <Row gutter={[8, 8]} style={{ marginBottom: 12 }} align="middle">
            <Col xs={24} sm={12} md={4}>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="Filter by SOC #"
                style={{ width: '100%' }}
                value={ledgerSocFilter}
                onChange={updateLedgerSocFilter}
                options={ledgerSocOptions}
              />
            </Col>
            <Col xs={24} sm={12} md={4}>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="Filter by Customer"
                style={{ width: '100%' }}
                value={ledgerCustomerFilter}
                onChange={(v) => setLedgerCustomerFilter(v)}
                options={ledgerCustomerOptions}
              />
            </Col>
            <Col xs={24} sm={12} md={4}>
              <Input
                allowClear
                prefix={<SearchOutlined style={{ color: antToken.colorTextTertiary }} />}
                placeholder="Item Code / Name"
                value={ledgerItemSearch}
                onChange={(e) => setLedgerItemSearch(e.target.value)}
              />
            </Col>
            <Col xs={24} sm={12} md={3}>
              <Input
                allowClear
                placeholder="Batch # / Entry #"
                value={ledgerBatchSearch}
                onChange={(e) => setLedgerBatchSearch(e.target.value)}
              />
            </Col>
            <Col xs={24} sm={12} md={4}>
              <DatePicker.RangePicker
                allowClear
                style={{ width: '100%' }}
                value={ledgerDateRange}
                onChange={setLedgerDateRange}
                placeholder={['Activity Start Date', 'Activity End Date']}
                format="DD MMM YYYY"
              />
            </Col>
            <Col xs={24} sm={12} md={3}>
              <Select
                style={{ width: '100%' }}
                value={ledgerStatusFilter}
                onChange={(v) => setLedgerStatusFilter(v)}
                options={[
                  { value: 'ALL', label: 'All Statuses' },
                  { value: 'COMPLETED', label: 'Completed (Full Set)' },
                  { value: 'PENDING_NIPPLE', label: 'Pending Nipple' },
                  { value: 'NIPPLE_COMPLETED', label: 'Nipple Completed' },
                  { value: 'SHIFTED_TO_SOC', label: 'Shifted to SOC' },
                ]}
              />
            </Col>
            <Col xs={24} sm={24} md={2}>
              <Button
                block
                onClick={() => {
                  updateLedgerSocFilter(undefined);
                  setLedgerCustomerFilter(undefined);
                  setLedgerItemSearch('');
                  setLedgerBatchSearch('');
                  setLedgerDateRange(null);
                  setLedgerStatusFilter('ALL');
                }}
              >
                Reset
              </Button>
            </Col>
          </Row>

          <div className="erp-table-container">
            <Table
              dataSource={filteredLedgerRows}
              rowKey="id"
              loading={recentLoading && filteredLedgerRows.length === 0}
              size="small"
              pagination={{
                pageSize: 15,
                showSizeChanger: true,
                pageSizeOptions: ['15', '30', '50', '100'],
                size: 'small',
                showTotal: (total, range) => `${range[0]}-${range[1]} of ${total} events`,
              }}
              scroll={{ x: 1080 }}
              locale={{ emptyText: 'No packing activity events match the active filters.' }}
              columns={[
                {
                  title: 'ACTIVITY DATE',
                  key: 'activityDate',
                  width: 195,
                  render: (_: any, r: RecentPackingLog) => {
                    const iso = r.activityDateIso || toIsoDateString(r.entryDate);
                    const formatted = iso && dayjs(iso).isValid() ? dayjs(iso).format('DD MMM YYYY') : (r.entryDate || '—');
                    const origIso = r.originalPackedDateIso;
                    const hasValidOrig = Boolean(origIso && dayjs(origIso).isValid());
                    const showShiftOrig = r.isActivityEvent && r.activityType === 'SHIFTED_TO_SOC';
                    const showNippleOrig = r.isActivityEvent && r.activityType === 'NIPPLE_COMPLETED' && hasValidOrig && origIso !== iso;
                    const showCompletedLater = !r.isActivityEvent && Boolean(r.nippleAddedLaterDateIso && dayjs(r.nippleAddedLaterDateIso).isValid());
                    const showShiftedLater = !r.isActivityEvent && Boolean(r.shiftedToSocDateIso && dayjs(r.shiftedToSocDateIso).isValid());
                    return (
                      <div>
                        <div style={{ fontWeight: 800, fontSize: 13, color: antToken.colorInfoTextActive || '#1d4ed8', whiteSpace: 'nowrap' }}>
                          {formatted}
                        </div>
                        {showShiftOrig && (
                          <div style={{ fontSize: 12, fontWeight: 600, color: ledgerPurpleColor, marginTop: 2, whiteSpace: 'nowrap' }}>
                            From Safety Stock{hasValidOrig ? ` (${dayjs(origIso).format('DD MMM YYYY')})` : ''}
                          </div>
                        )}
                        {showNippleOrig && (
                          <div style={{ fontSize: 12, fontWeight: 600, color: ledgerAmberColor, marginTop: 2, whiteSpace: 'nowrap' }}>
                            Orig. Packed: {dayjs(origIso).format('DD MMM YYYY')}
                          </div>
                        )}
                        {showCompletedLater && (
                          <div style={{ fontSize: 12, fontWeight: 600, color: ledgerEmeraldColor, marginTop: 2, whiteSpace: 'nowrap' }}>
                            Nipples Added: {dayjs(r.nippleAddedLaterDateIso).format('DD MMM YYYY')}
                          </div>
                        )}
                        {showShiftedLater && (
                          <div style={{ fontSize: 12, fontWeight: 600, color: ledgerPurpleColor, marginTop: 2, whiteSpace: 'nowrap' }}>
                            Shifted to SOC: {dayjs(r.shiftedToSocDateIso).format('DD MMM YYYY')}
                          </div>
                        )}
                      </div>
                    );
                  },
                },
                {
                  title: 'ENTRY / REF # & BATCH #',
                  key: 'entryBatch',
                  width: 175,
                  render: (_: any, r: RecentPackingLog) => (
                    <div>
                      <div style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: 12, color: antToken.colorText, whiteSpace: 'nowrap' }}>
                        {r.entryNumber || '—'}
                      </div>
                      <Tag color="purple" style={{ margin: '2px 0 0 0', fontFamily: 'monospace', fontWeight: 700, fontSize: 11 }}>
                        {r.batchNo}
                      </Tag>
                    </div>
                  ),
                },
                {
                  title: 'ACTIVITY TYPE',
                  key: 'activityType',
                  width: 170,
                  render: (_: any, r: RecentPackingLog) => {
                    if (r.activityType === 'NIPPLE_COMPLETED') {
                      return (
                        <Tag color="cyan" icon={<CheckCircleFilled />} style={{ fontWeight: 700, margin: 0 }}>
                          Nipple Completed
                        </Tag>
                      );
                    }
                    if (r.activityType === 'SHIFTED_TO_SOC') {
                      return (
                        <Tag color="blue" icon={<SwapOutlined />} style={{ fontWeight: 700, margin: 0 }}>
                          Shifted to SOC
                        </Tag>
                      );
                    }
                    if (r.activityType === 'PACKED_WITHOUT_NIPPLE' || r.withoutNipple || r.status === 'WITHOUT_NIPPLE') {
                      return (
                        <Tag color="warning" icon={<ClockCircleOutlined />} style={{ fontWeight: 700, margin: 0 }}>
                          Packed Without Nipple
                        </Tag>
                      );
                    }
                    return (
                      <Tag color="success" icon={<CheckCircleFilled />} style={{ fontWeight: 700, margin: 0 }}>
                        Packed Full Set
                      </Tag>
                    );
                  },
                },
                {
                  title: 'ITEM CODE & NAME',
                  key: 'item',
                  width: 260,
                  render: (_: any, r: RecentPackingLog) => (
                    <div>
                      {r.fgItemCode && (
                        <Tag color="orange" style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: 11, margin: '0 0 2px 0' }}>
                          {r.fgItemCode}
                        </Tag>
                      )}
                      <div style={{ fontSize: 12, fontWeight: 600, color: antToken.colorText, lineHeight: 1.3 }}>
                        {r.fgItemName || '—'}
                      </div>
                    </div>
                  ),
                },
                {
                  title: 'CUSTOMER & SOC #',
                  key: 'customerSoc',
                  width: 220,
                  render: (_: any, r: RecentPackingLog) => {
                    if (r.activityType === 'SHIFTED_TO_SOC') {
                      return (
                        <div>
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: antToken.colorText }}>
                            Safety Stock → {r.customerName}
                          </div>
                          {r.socNo && r.socNo !== '—' && (
                            <Tag color="blue" style={{ margin: '2px 0 0 0', fontWeight: 700, fontSize: 11 }}>
                              {r.socNo}
                            </Tag>
                          )}
                        </div>
                      );
                    }
                    if (r.customerName === 'SAFETY STOCK' || r.socNo === 'SAFETY_STOCK') {
                      return (
                        <Tag color="gold" style={{ fontWeight: 800, margin: 0 }}>
                          Safety Stock
                        </Tag>
                      );
                    }
                    return (
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 700, color: antToken.colorText }}>
                          {r.customerName || '—'}
                        </div>
                        {r.socNo && r.socNo !== '—' && (
                          <Tag color="blue" style={{ margin: '2px 0 0 0', fontWeight: 700, fontSize: 11 }}>
                            {r.socNo}
                          </Tag>
                        )}
                      </div>
                    );
                  },
                },
                {
                  title: 'CARTONS (CTN) & GROSS (GRS)',
                  key: 'qty',
                  width: 155,
                  align: 'right' as const,
                  render: (_: any, r: RecentPackingLog) => (
                    <div style={{ whiteSpace: 'nowrap' }}>
                      <strong style={{ fontSize: 13, color: antToken.colorText }}>
                        {formatNumber(r.cartons, 0)} CTN
                      </strong>
                      <div style={{ fontSize: 11, color: antToken.colorTextSecondary }}>
                        {formatNumber(r.gross, 0)} GRS{r.isActivityEvent ? ' · Movement' : ''}
                      </div>
                    </div>
                  ),
                },
                {
                  title: 'STATUS & ACTIONS',
                  key: 'statusActions',
                  width: 245,
                  align: 'center' as const,
                  render: (_: any, r: RecentPackingLog) => {
                    const parentRow = (r.sourceEntryId && baseEntryMap.get(r.sourceEntryId)) || r;
                    const isPending = !r.isActivityEvent && (Boolean(r.withoutNipple) || r.status === 'WITHOUT_NIPPLE');
                    const isShift = r.activityType === 'SHIFTED_TO_SOC';
                    const isNippleAddedLater = !r.isActivityEvent && Boolean(r.nippleAddedLaterDateIso);
                    const isFromSafetyStock = !r.isActivityEvent && Boolean(r.allocatedFromSafetyStock || r.shiftedToSocDateIso);
                    return (
                      <Space size={4} wrap style={{ justifyContent: 'center' }}>
                        {isShift ? (
                          <Tag color="purple" style={{ fontWeight: 800, margin: 0, fontSize: 10.5 }}>SHIFTED TO SOC</Tag>
                        ) : isPending ? (
                          <Tag color="warning" style={{ fontWeight: 800, margin: 0, fontSize: 10.5 }}>PENDING NIPPLE</Tag>
                        ) : isNippleAddedLater ? (
                          <Tooltip title={`Originally packed without nipples; nipples completed on ${dayjs(r.nippleAddedLaterDateIso).format('DD MMM YYYY')}.`}>
                            <Tag color="geekblue" style={{ fontWeight: 800, margin: 0, fontSize: 10.5 }}>NIPPLE ADDED LATER</Tag>
                          </Tooltip>
                        ) : (
                          <Tag color="success" style={{ fontWeight: 800, margin: 0, fontSize: 10.5 }}>COMPLETED</Tag>
                        )}
                        {isFromSafetyStock && (
                          <Tooltip title={r.shiftedToSocDateIso ? `Originally packed into Safety Stock; shifted to ${r.socNo} on ${dayjs(r.shiftedToSocDateIso).format('DD MMM YYYY')}.` : 'Originally packed into Safety Stock and allocated to this SOC.'}>
                            <Tag
                              color="purple"
                              style={{
                                fontWeight: 800,
                                margin: 0,
                                fontSize: 10.5,
                                color: ledgerPurpleColor,
                                borderColor: ledgerPurpleColor,
                              }}
                            >
                              FROM SAFETY STOCK
                            </Tag>
                          </Tooltip>
                        )}
                        {(isShift || isFromSafetyStock) && !parentRow.isActivityEvent && (isAdmin || (
                          parentRow.divisionId
                            ? canInDivision('manufacturing.packing.update', parentRow.divisionId) || canInDivision('manufacturing.production.entries.update', parentRow.divisionId)
                            : can('manufacturing.packing.update') || can('manufacturing.production.entries.update')
                        )) && (
                          <Tooltip title="Reassign SOC">
                            <Button type="text" size="small" aria-label="Reassign SOC"
                              icon={<SwapOutlined style={{ color: antToken.colorPrimary }} />}
                              onClick={() => {
                                setReassignTarget(undefined);
                                setReassignReason('');
                                setReassignRow(parentRow);
                                setSocChoiceRevision((revision) => revision + 1);
                              }} />
                          </Tooltip>
                        )}
                        <Tooltip title="View Details">
                          <Button
                            type="text"
                            size="small"
                            icon={<EyeOutlined style={{ color: antToken.colorPrimary }} />}
                            onClick={() => handleOpenViewModal(parentRow)}
                          />
                        </Tooltip>
                        {isPending && (
                          <Tooltip title="Add Nipple & Complete Batch">
                            <Button
                              size="small"
                              type="primary"
                              icon={<PlusCircleOutlined />}
                              onClick={() => handleOpenAddNippleModal(r)}
                              style={{ fontWeight: 700, fontSize: 11, height: 22, padding: '0 6px' }}
                            >
                              Add Nipple
                            </Button>
                          </Tooltip>
                        )}
                        {!r.isActivityEvent && !r.isOpeningStock && (
                          <Tooltip title="Edit Packing Entry">
                            <Button
                              type="text"
                              size="small"
                              icon={<EditOutlined style={{ color: '#d97706' }} />}
                              onClick={() => {
                                handleEditEntry(r);
                                setEntryModalOpen(true);
                                setIsModalMinimized(false);
                                setModalPos({ x: 0, y: 0 });
                              }}
                            />
                          </Tooltip>
                        )}
                      </Space>
                    );
                  },
                },
              ]}
            />
          </div>
        </Card>

        {/* ── Date-Grouped Packing Register Table ── */}
        <Card
          size="small"
          title={
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <Space align="center" size={8}>
                <CheckCircleFilled style={{ color: '#10b981', fontSize: 16 }} />
                <span style={{ fontWeight: 800, fontSize: 14, color: 'var(--theme-heading, var(--theme-text, #0f172a))' }}>
                  Packing Production Register (Date-Wise Grouped Log Details)
                </span>
              </Space>
              <Segmented
                value={registerViewMode}
                onChange={(val) => setRegisterViewMode(val as any)}
                options={[
                  {
                    label: (
                      <Space size={4}>
                        <span>All Batches</span>
                        <Tag color="default" style={{ margin: 0, fontSize: 10.5, fontWeight: 700 }}>
                          {recentSavedEntries.length}
                        </Tag>
                      </Space>
                    ),
                    value: 'ALL',
                  },
                  {
                    label: (
                      <Space size={4}>
                        <span style={{ color: pendingNippleEntries.length > 0 ? '#f59e0b' : undefined, fontWeight: 700 }}>
                          ⏳ Pending Nipple Queue
                        </span>
                        {pendingNippleEntries.length > 0 ? (
                          <Badge count={pendingNippleEntries.length} overflowCount={999} style={{ backgroundColor: '#f59e0b' }} />
                        ) : (
                          <Tag color="success" style={{ margin: 0, fontSize: 10 }}>0</Tag>
                        )}
                      </Space>
                    ),
                    value: 'PENDING_NIPPLE',
                  },
                  {
                    label: (
                      <Space size={4}>
                        <span>✅ Completed & Dispatch Ready</span>
                        <Tag color="green" style={{ margin: 0, fontSize: 10.5, fontWeight: 700 }}>
                          {recentSavedEntries.filter(r => !r.withoutNipple && r.status !== 'WITHOUT_NIPPLE').length}
                        </Tag>
                      </Space>
                    ),
                    value: 'COMPLETED',
                  },
                ]}
              />
            </div>
          }
          extra={
            <Space size={8}>
              <Button
                size="small"
                icon={<DownOutlined style={{ fontSize: 11, color: '#10b981' }} />}
                onClick={() => setExpandedDateKeys(dateGroupedEntries.map((d: any) => d.dateKey))}
                style={{ fontWeight: 700, fontSize: 12, borderRadius: 6 }}
              >
                Expand All
              </Button>
              <Button
                size="small"
                icon={<RightOutlined style={{ fontSize: 11, color: '#64748b' }} />}
                onClick={() => setExpandedDateKeys([])}
                style={{ fontWeight: 700, fontSize: 12, borderRadius: 6 }}
              >
                Collapse All
              </Button>
            </Space>
          }
          style={{
            borderRadius: 8,
            border: '1px solid var(--theme-border, #334155)',
            background: 'var(--theme-card-bg, var(--theme-surface, #ffffff))',
            boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
          }}
        >
          <Table
            dataSource={dateGroupedEntries}
            rowKey="dateKey"
            loading={recentLoading && dateGroupedEntries.length === 0}
            pagination={dateGroupedEntries.length > 8 ? { pageSize: 8, size: 'small' } : false}
            locale={{ emptyText: 'No packing production entries recorded yet.' }}
            size="middle"
            bordered
            columns={dateGroupColumns}
            expandedRowKeys={expandedDateKeys}
            onExpandedRowsChange={(keys) => setExpandedDateKeys(keys as string[])}
            expandable={{
              expandedRowRender: (record) => (
                <div style={{
                  padding: '12px 14px',
                  background: 'var(--theme-surface-alt, rgba(0,0,0,0.03))',
                  borderRadius: 6,
                  border: '1px solid var(--theme-border, #334155)',
                }}>
                  <div style={{ fontWeight: 800, fontSize: 13, color: 'var(--theme-heading, var(--theme-text, #0f172a))', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>📦 Production Batches on {record.displayDate}:</span>
                    <Tag color="green" style={{ fontWeight: 700 }}>{record.entries.length} Entries Recorded</Tag>
                  </div>
                  <Table
                    dataSource={record.entries}
                    rowKey="id"
                    pagination={false}
                    size="small"
                    bordered
                    columns={batchColumns}
                    scroll={{ x: 'max-content' }}
                  />
                </div>
              ),
              expandIcon: ({ expanded, onExpand, record }) => (
                <Button
                  type="text"
                  size="small"
                  onClick={(e) => onExpand(record, e)}
                  style={{
                    width: 24,
                    height: 24,
                    padding: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: 4,
                    background: expanded ? 'rgba(16, 185, 129, 0.15)' : 'rgba(148, 163, 184, 0.12)',
                  }}
                  icon={
                    expanded ? (
                      <DownOutlined style={{ color: '#10b981', fontSize: 12, fontWeight: 900 }} />
                    ) : (
                      <RightOutlined style={{ color: '#64748b', fontSize: 12, fontWeight: 900 }} />
                    )
                  }
                />
              ),
            }}
          />
        </Card>

        {/* ── Minimized Floating Dock Bar ── */}
        {entryModalOpen && isModalMinimized && (
          <div
            onClick={() => setIsModalMinimized(false)}
            style={{
              position: 'fixed',
              bottom: 24,
              right: 28,
              zIndex: 1050,
              background: 'var(--theme-card-bg, #0f172a)',
              border: '2px solid #0284c7',
              borderRadius: 14,
              boxShadow: '0 12px 32px rgba(0, 0, 0, 0.45)',
              padding: '10px 18px',
              display: 'flex',
              alignItems: 'center',
              gap: 14,
              cursor: 'pointer',
              backdropFilter: 'blur(8px)',
              transition: 'all 0.2s ease',
            }}
          >
            <div style={{
              width: 36,
              height: 36,
              borderRadius: 8,
              background: '#e0f2fe',
              color: '#0284c7',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 18,
              fontWeight: 800,
            }}>
              📦
            </div>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontWeight: 800, fontSize: 13.5, color: 'var(--theme-heading, #38bdf8)' }}>
                  {editingEntryId ? `Editing: ${currentBatchNo}` : `Packing Batch: ${currentBatchNo || 'PKG-2026'}`}
                </span>
                <Tag color="blue" style={{ fontWeight: 800, margin: 0 }}>
                  {masterItems[0]?.cartons || 50} Cartons
                </Tag>
                {selectedCustomer && (
                  <Tag color="cyan" style={{ fontWeight: 700, margin: 0, maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {selectedCustomer}
                  </Tag>
                )}
              </div>
              <span style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', marginTop: 2 }}>
                Form Minimized — Click anywhere here to resume work
              </span>
            </div>
            <Button
              type="primary"
              size="small"
              icon={<ExpandAltOutlined />}
              style={{
                fontWeight: 700,
                borderRadius: 6,
                background: '#0284c7',
                boxShadow: '0 2px 6px rgba(2, 132, 199, 0.4)',
              }}
              onClick={(e) => {
                e.stopPropagation();
                setIsModalMinimized(false);
              }}
            >
              Restore
            </Button>
          </div>
        )}

        {/* ── Entry Form Modal (Opens on '+ New Packing Production Entry' or 'Edit') ── */}
        <Modal
          open={entryModalOpen && !isModalMinimized}
          zIndex={1300}
          onCancel={() => {
            setEntryModalOpen(false);
            setIsModalMinimized(false);
            setIsModalMaximized(false);
            setModalPos({ x: 0, y: 0 });
            handleCancelEdit();
          }}
          width={isModalMaximized ? 'calc(100vw - 32px)' : 1360}
          footer={null}
          destroyOnClose={false}
          closable={false}
          maskClosable={false}
          style={{
            top: isModalMaximized ? 8 : 18,
            maxWidth: isModalMaximized ? 'calc(100vw - 32px)' : '95vw',
            paddingBottom: isModalMaximized ? 8 : 24,
            transition: isDraggingModal ? 'none' : 'width 0.2s ease, top 0.2s ease',
          }}
          styles={{
            body: isModalMaximized
              ? { maxHeight: 'calc(98vh - 65px)', overflowY: 'auto' }
              : { maxHeight: 'calc(90vh - 75px)', overflowY: 'auto' },
            mask: {
              zIndex: 1290,
            },
            wrapper: {
              zIndex: 1300,
            },
          }}
          modalRender={(modal) => (
            <div
              style={{
                transform: isModalMaximized ? 'none' : `translate(${modalPos.x}px, ${modalPos.y}px)`,
                transition: isDraggingModal ? 'none' : 'transform 0.1s ease',
              }}
            >
              {modal}
            </div>
          )}
          title={
            <div
              onMouseDown={handleHeaderMouseDown}
              onDoubleClick={() => setIsModalMaximized((prev) => !prev)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingRight: 8,
                cursor: isModalMaximized ? 'default' : 'grab',
                userSelect: 'none',
              }}
            >
              <Space size={10} align="center">
                <div style={{ background: editingEntryId ? '#e0f2fe' : '#ecfdf5', color: editingEntryId ? '#0284c7' : '#059669', padding: '6px 10px', borderRadius: 8, fontSize: 18 }}>
                  {editingEntryId ? <EditOutlined /> : <PlusOutlined />}
                </div>
                <div>
                  <div style={{ fontWeight: 800, fontSize: 16, color: 'var(--theme-heading, var(--theme-text, #0f172a))' }}>
                    {editingEntryId ? `Edit Packing Production Entry — Batch ${currentBatchNo}` : 'New Packing Production Entry'}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--theme-text-muted, #94a3b8)' }}>
                    {editingEntryId ? 'Adjust carton quantities, customer or details and click Update' : 'Fill packing parameters, select Finished Good item and verify BOM component stock deduction'}
                  </div>
                </div>
                {!isModalMaximized && (
                  <Tag color="default" style={{ fontSize: 11, fontWeight: 700, marginLeft: 6, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <HolderOutlined /> Drag Window
                  </Tag>
                )}
              </Space>

              {/* Window Controls: Minimize, Maximize/Restore, Close */}
              <div
                style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                {editingEntryId && (
                  <Tag color="processing" style={{ fontWeight: 800, fontSize: 12, marginRight: 6 }}>
                    EDITING BATCH: {currentBatchNo}
                  </Tag>
                )}

                {/* Minimize Button */}
                <Tooltip title="Minimize Window (Keep work & data preserved)">
                  <Button
                    type="text"
                    icon={<MinusOutlined style={{ fontSize: 15 }} />}
                    onClick={() => setIsModalMinimized(true)}
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 6,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--theme-text, #64748b)',
                    }}
                  />
                </Tooltip>

                {/* Maximize / Restore Button */}
                <Tooltip title={isModalMaximized ? 'Restore Normal Window' : 'Maximize Window'}>
                  <Button
                    type="text"
                    icon={isModalMaximized ? <FullscreenExitOutlined style={{ fontSize: 15 }} /> : <FullscreenOutlined style={{ fontSize: 15 }} />}
                    onClick={() => setIsModalMaximized((prev) => !prev)}
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 6,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--theme-text, #64748b)',
                    }}
                  />
                </Tooltip>

                {/* Close Button */}
                <Tooltip title="Close Window">
                  <Button
                    type="text"
                    icon={<CloseOutlined style={{ fontSize: 15 }} />}
                    onClick={() => {
                      setEntryModalOpen(false);
                      setIsModalMinimized(false);
                      setIsModalMaximized(false);
                      setModalPos({ x: 0, y: 0 });
                      handleCancelEdit();
                    }}
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 6,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#ef4444',
                    }}
                  />
                </Tooltip>
              </div>
            </div>
          }
        >
          {editingEntryId && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12, borderRadius: 8, border: '1.5px solid #fde047' }}
              message={
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <span>
                    ✏️ <strong>Editing Packing Entry:</strong> Updating Batch <code style={{ fontWeight: 800 }}>{currentBatchNo}</code>. Adjust carton quantities, customer or details below and click <strong>"Update Packing Production Entry"</strong>.
                  </span>
                  <Button size="small" onClick={handleCancelEdit} style={{ fontWeight: 700 }}>
                    Cancel Edit
                  </Button>
                </div>
              }
            />
          )}

          {lockedSession?.isLocked && (
            <Alert
              type="info"
              showIcon
              style={{
                marginBottom: 12,
                borderRadius: 8,
                border: '1.5px solid #0284c7',
                background: 'rgba(2, 132, 199, 0.08)',
              }}
              message={
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <span>
                    🔒 <strong>Adding Batch to Session:</strong> {lockedSession.displayDate} · Shift: <strong>{lockedSession.shiftName || 'General Shift'}</strong> ({lockedSession.overtimeHours || 0}h OT) · Division: <strong>{lockedSession.divisionName || 'Spoke Division'}</strong> · Target: <strong>{lockedSession.targetCartons} Cartons</strong>.
                    <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 500 }}>
                      (Date, Shift, OT, Target, and Division are locked so session hours and totals are not doubled.)
                    </span>
                  </span>
                </div>
              }
            />
          )}

          {/* ── CARD 1: Executive Packing Parameters & Target Header ── */}
        <Card
          size="small"
          bordered={false}
          style={{
            borderRadius: 8,
            border: 'none',
            background: 'var(--theme-card-bg)',
            marginBottom: 12,
            boxShadow: 'none',
          }}
        >
          {/* Row 1: Production Session Controls (1=Division, 2=Packing Department, 3=Date, 4=Shift, 5=OT, 6=Shift Target) */}
          <Row gutter={[12, 10]} align="bottom">
            {/* 1. Division */}
            <Col xs={24} sm={6} lg={3}>
              <div>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: selectedDivisionId ? '#059669' : '#ef4444', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span>🏢 Division</span>
                  {selectedDivisionId ? <span style={{ color: '#10b981', fontWeight: 900 }}>✔</span> : <span style={{ color: '#ef4444', fontWeight: 900 }}>*</span>}
                </span>
                <Select
                  showSearch
                  disabled={allowedDivisions.locked && !!selectedDivisionId}
                  optionFilterProp="label"
                  placeholder="Select Division..."
                  popupMatchSelectWidth={false}
                  style={{ width: '100%', fontWeight: 700, borderColor: selectedDivisionId ? '#10b981' : undefined }}
                  value={selectedDivisionId || form.getFieldValue('divisionId') || undefined}
                  onChange={(val) => handleDivisionChange(val)}
                  options={formDivisionOptions.map((d) => ({
                    value: d.id,
                    label: `${d.name} (${d.divisionCode || 'DIV'})`,
                  }))}
                />
              </div>
            </Col>

            {/* 2. Select Packing Department (Mandatory Dropdown) */}
            <Col xs={24} sm={6} lg={5}>
              <div>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: selectedPackingDeptId ? '#059669' : '#ef4444', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span>📦 Packing Dept</span>
                  {selectedPackingDeptId ? <span style={{ color: '#10b981', fontWeight: 900 }}>✔</span> : <span style={{ color: '#ef4444', fontWeight: 900 }}>*</span>}
                </span>
                <Select
                  showSearch
                  status={!selectedPackingDeptId ? 'error' : undefined}
                  disabled={false}
                  optionFilterProp="label"
                  placeholder="Select Packing Dept (Required)..."
                  popupMatchSelectWidth={false}
                  style={{ width: '100%', fontWeight: 700, borderColor: selectedPackingDeptId ? '#10b981' : undefined }}
                  value={selectedPackingDeptId || undefined}
                  onChange={(val) => {
                    setSelectedPackingDeptId(val || '');
                    form.setFieldValue('departmentId', val || null);
                    if (val) {
                      const dObj = departments.find((d: any) => d.id === val);
                      if (dObj?.divisionId && dObj.divisionId !== selectedDivisionId) {
                        setSelectedDivisionId(dObj.divisionId);
                        form.setFieldValue('divisionId', dObj.divisionId);
                      }
                      if (dObj?.sectionId) {
                        setSelectedSectionId(dObj.sectionId);
                        form.setFieldValue('sectionId', dObj.sectionId);
                      }
                    }
                  }}
                  options={packingDepartmentOptions}
                />
              </div>
            </Col>

            {/* 3. Date */}
            <Col xs={24} sm={6} lg={3}>
              <div>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)', marginBottom: 4, display: 'block' }}>
                  📅 Date
                </span>
                <DatePicker
                  style={{ width: '100%', fontWeight: 600 }}
                  format="YYYY-MM-DD"
                  value={entryDate}
                  disabled={!!lockedSession?.isLocked}
                  onChange={handleEntryDateChange}
                />
              </div>
            </Col>

            {/* 4. Shift */}
            <Col xs={24} sm={6} lg={4}>
              <div>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)', marginBottom: 4, display: 'block' }}>
                  ⏱️ Shift
                </span>
                <Select
                  style={{ width: '100%', fontWeight: 600 }}
                  value={selectedShiftId || form.getFieldValue('shiftId') || shifts[0]?.id}
                  disabled={!!lockedSession?.isLocked}
                  onChange={(val) => {
                    setSelectedShiftId(val);
                    form.setFieldsValue({ shiftId: val });
                  }}
                  popupMatchSelectWidth={false}
                  options={shifts.map((s) => ({
                    value: s.id,
                    label: s.name?.includes('General') ? 'General (8:30 AM - 5:30 PM)' : s.name,
                  }))}
                />
              </div>
            </Col>

            {/* 5. Overtime (OT) */}
            <Col xs={12} sm={3} lg={2}>
              <div>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: '#b45309', marginBottom: 4, display: 'block' }}>
                  ⌛ OT
                </span>
                <Select
                  style={{ width: '100%', fontWeight: 700 }}
                  value={overtimeHours}
                  disabled={!!lockedSession?.isLocked}
                  onChange={(val) => setOvertimeHours(val)}
                  popupMatchSelectWidth={false}
                  options={[
                    { value: 0, label: '0h' },
                    { value: 1, label: '1h' },
                    { value: 2, label: '2h' },
                    { value: 3, label: '3h' },
                    { value: 4, label: '4h' },
                    { value: 5, label: '5h' },
                    { value: 6, label: '6h' },
                  ]}
                />
              </div>
            </Col>

            {/* 6. Shift Target (Cartons) — Spans right with conversions */}
            <Col xs={24} sm={12} lg={7}>
              <div>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: '#10b981', marginBottom: 4, display: 'block' }}>
                  🎯 Shift Target (Formula-Locked)
                </span>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  background: 'rgba(5, 150, 105, 0.12)',
                  padding: '5px 12px',
                  borderRadius: 6,
                  border: '1.5px solid rgba(5, 150, 105, 0.45)',
                  height: 32,
                  boxSizing: 'border-box',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
                    <span
                      style={{
                        fontWeight: 900,
                        fontSize: 13,
                        padding: '1px 8px',
                        borderRadius: 4,
                        background: 'var(--theme-surface-alt, rgba(16, 185, 129, 0.18))',
                        color: '#10b981',
                        border: '1px solid rgba(16, 185, 129, 0.4)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      🔒 125 Cartons (8h)
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', minWidth: 0 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 800, color: '#10b981', whiteSpace: 'nowrap' }}>
                      = {formatNumber(targetInCartons, targetInCartons % 1 === 0 ? 0 : 1)} Cartons Total Target
                    </span>
                    <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)', whiteSpace: 'nowrap' }}>
                      {overtimeHours > 0 ? (
                        <span style={{ color: '#f59e0b', marginRight: 3 }}>
                          125 Base (8h) + {formatNumber(overtimeTargetCartons, 1)} ({overtimeHours}h OT) ·
                        </span>
                      ) : null}
                      {formatNumber(targetInGross, targetInGross % 1 === 0 ? 0 : 1)} GRS ({formatNumber(targetInPcs, 0)} PCS)
                    </div>
                  </div>
                </div>
              </div>
            </Col>
          </Row>

          <Divider style={{ margin: '10px 0' }} />

          {/* Row 2: Batch No, Customer, SOC #, Bag Style, Line with Top-Aligned Headings */}
          {/* Row 2: Batch No, Customer, SOC # (enlarged), Bag Style, Line with Top-Aligned Headings */}
          <Row gutter={[12, 10]} align="bottom">
            {/* Batch # */}
            <Col xs={24} sm={6} lg={3}>
              <div>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)', marginBottom: 4, display: 'block' }}>
                  🏷️ Batch #
                </span>
                <Input
                  style={{ fontWeight: 800, borderRadius: 6, width: '100%' }}
                  value={currentBatchNo}
                  onChange={(e) => {
                    setCurrentBatchNo(e.target.value);
                    form.setFieldsValue({ packingNo: e.target.value });
                  }}
                />
              </div>
            </Col>

            {/* Customer */}
            <Col xs={24} sm={10} lg={6}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: selectedCustomer ? '#059669' : '#ef4444', display: 'flex', alignItems: 'center', gap: 4 }}>
                    <span>👤 Customer / Target</span>
                    {selectedCustomer ? <span style={{ color: '#10b981', fontWeight: 900 }}>✔</span> : <span style={{ color: '#ef4444', fontWeight: 900 }}>*</span>}
                  </span>
                  <Button
                    type="text"
                    size="small"
                    icon={<SyncOutlined spin={customersLoading} style={{ fontSize: 10, color: '#38bdf8' }} />}
                    style={{ padding: '0 4px', height: 18, fontSize: 10.5, color: '#38bdf8', fontWeight: 600 }}
                    onClick={() => loadCustomers(true)}
                    title="Refresh Customer List"
                  >
                    Refresh
                  </Button>
                </div>
                <Select
                  showSearch
                  allowClear
                  status={!selectedCustomer ? 'error' : undefined}
                  optionFilterProp="label"
                  placeholder={customersLoading ? 'Loading...' : 'Select Customer / Safety Stock (Required)...'}
                  popupMatchSelectWidth={false}
                  style={{ width: '100%', fontWeight: 700, borderColor: selectedCustomer ? '#10b981' : undefined }}
                  value={selectedCustomer}
                  loading={customersLoading}
                  onChange={handleCustomerChange}
                  options={customerOptions}
                />
              </div>
            </Col>

            {/* SOC # — Enlarged width (lg={6}) so full order number and cartons are clearly visible */}
            <Col xs={24} sm={8} lg={6}>
              <div>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: (selectedCustomer !== 'SAFETY STOCK' && !socNo) ? antToken.colorError : antToken.colorSuccess, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span>
                    SOC {packingSocChoices.length > 0 ? `(${packingSocChoices.length} available)` : ''}
                  </span>
                  {(selectedCustomer !== 'SAFETY STOCK' && !socNo) ? <span style={{ color: antToken.colorError, fontWeight: 900 }}>*</span> : <span style={{ color: antToken.colorSuccess, fontWeight: 900 }}>✔</span>}
                </span>
                {selectedCustomer === 'SAFETY STOCK' ? (
                  <Input
                    disabled
                    style={{ fontWeight: 700, borderRadius: antToken.borderRadius, width: '100%', background: antToken.colorWarningBg, color: antToken.colorWarningText }}
                    value="Safety Stock"
                  />
                 ) : (
                  <Select
                    status={!socNo ? 'error' : undefined}
                    showSearch optionFilterProp="label"
                    placeholder={masterItems[0]?.itemId ? 'Select an eligible SOC' : 'Select a finished good first'}
                    style={{ width: '100%', fontWeight: 700 }}
                    value={socNo || undefined}
                    onChange={handleSocChange}
                    popupMatchSelectWidth={false}
                    options={packingSocChoices.map((choice) => ({
                      value: choice.orderNumber,
                      label: choice.orderNumber + ' (' + formatNumber(choice.remainingGross, 2) + ' GRS remaining)',
                    }))}
                    notFoundContent="No open SOC has a remaining balance for this item"
                  />
                )}
              </div>
            </Col>

            {/* Bag Style — Direct typing & Enter to add custom style with persistent storage */}
            <Col xs={12} sm={6} lg={4}>
              <div>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: selectedBagStyle ? '#059669' : '#ef4444', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span>🛍️ Bag Style {bagStyleOptions.length > 0 ? `(${bagStyleOptions.length})` : ''}</span>
                  {selectedBagStyle ? <span style={{ color: '#10b981', fontWeight: 900 }}>✔</span> : <span style={{ color: '#ef4444', fontWeight: 900 }}>*</span>}
                </span>
                <Select
                  allowClear
                  showSearch
                  status={!selectedBagStyle ? 'error' : undefined}
                  placeholder="Type or Select Style (Required)..."
                  popupMatchSelectWidth={false}
                  style={{ width: '100%', fontWeight: 600, borderColor: selectedBagStyle ? '#10b981' : undefined }}
                  value={selectedBagStyle}
                  searchValue={bagStyleSearch}
                  onSearch={(text) => setBagStyleSearch(text)}
                  onChange={(val) => {
                    if (!val) {
                      setSelectedBagStyle(undefined);
                      form.setFieldsValue({ packagingStyle: undefined });
                      setBagStyleSearch('');
                      return;
                    }
                    const trimmed = String(val).trim();
                    if (!bagStyleOptions.some(o => o.value.toLowerCase() === trimmed.toLowerCase())) {
                      const updated = [{ value: trimmed, label: trimmed }, ...bagStyleOptions];
                      setBagStyleOptions(updated);
                      try {
                        localStorage.setItem('pwi_custom_bag_styles', JSON.stringify(updated));
                      } catch {}
                      message.success(`Added new packing style: "${trimmed}"`);
                    }
                    setSelectedBagStyle(trimmed);
                    form.setFieldsValue({ packagingStyle: trimmed });
                    setBagStyleSearch('');
                  }}
                  onInputKeyDown={(e) => {
                    if (e.key === 'Enter' && bagStyleSearch && bagStyleSearch.trim()) {
                      const trimmed = bagStyleSearch.trim();
                      if (!bagStyleOptions.some(o => o.value.toLowerCase() === trimmed.toLowerCase())) {
                        const updated = [{ value: trimmed, label: trimmed }, ...bagStyleOptions];
                        setBagStyleOptions(updated);
                        try {
                          localStorage.setItem('pwi_custom_bag_styles', JSON.stringify(updated));
                        } catch {}
                        message.success(`Added new packing style: "${trimmed}"`);
                      }
                      setSelectedBagStyle(trimmed);
                      form.setFieldsValue({ packagingStyle: trimmed });
                      setBagStyleSearch('');
                    }
                  }}
                  options={(() => {
                    if (bagStyleSearch && bagStyleSearch.trim()) {
                      const trimmed = bagStyleSearch.trim();
                      const exists = bagStyleOptions.some(o => o.value.toLowerCase() === trimmed.toLowerCase());
                      if (!exists) {
                        return [
                          { value: trimmed, label: `✨ + Add "${trimmed}" as New Style` },
                          ...bagStyleOptions,
                        ];
                      }
                    }
                    return bagStyleOptions;
                  })()}
                  dropdownRender={(menu) => (
                    <>
                      {menu}
                      <Divider style={{ margin: '6px 0' }} />
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px 6px' }}>
                        <Input
                          size="small"
                          placeholder="Type new style name (e.g. MH Packing)..."
                          value={newBagStyleInput}
                          onChange={(e) => setNewBagStyleInput(e.target.value)}
                          onKeyDown={(e) => e.stopPropagation()}
                          onPressEnter={handleAddCustomBagStyle}
                        />
                        <Button
                          type="primary"
                          size="small"
                          icon={<PlusOutlined />}
                          onClick={handleAddCustomBagStyle}
                        >
                          + Add Style
                        </Button>
                      </div>
                    </>
                  )}
                />
              </div>
            </Col>

            {/* Packing Line */}
            <Col xs={12} sm={6} lg={5}>
              <div>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: selectedLine ? '#059669' : '#ef4444', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span>🏭 Packing Line</span>
                  {selectedLine ? <span style={{ color: '#10b981', fontWeight: 900 }}>✔</span> : <span style={{ color: '#ef4444', fontWeight: 900 }}>*</span>}
                </span>
                <Select
                  allowClear
                  status={!selectedLine ? 'error' : undefined}
                  placeholder="Select Packing Line (Required)..."
                  popupMatchSelectWidth={false}
                  style={{ width: '100%', fontWeight: 600, borderColor: selectedLine ? '#10b981' : undefined }}
                  value={selectedLine}
                  onChange={(val) => {
                    setSelectedLine(val);
                    form.setFieldsValue({ packingStation: val });
                  }}
                  options={[
                    { value: 'Spoke Boxing & Nipple Station A', label: 'Spoke Boxing & Nipple Station A' },
                    { value: 'Hand Packing Line', label: 'Hand Packing Line' },
                    { value: 'Hand Packing Line 01 (8-Worker Chain)', label: 'Hand Packing Line 01 (8-Worker Chain)' },
                    { value: 'Line 2 - Manual Assembly', label: 'Line 2 - Manual Assembly' },
                    { value: 'Export Packing Line 3', label: 'Export Packing Line 3' },
                  ]}
                />
              </div>
            </Col>
          </Row>
        </Card>

        {/* SOC Requirement Summary or Safety Stock Banner */}
        {activeSocOrder && activeSocOrder.items && activeSocOrder.items.length > 0 && (
          <div
            style={{
              background: 'rgba(56, 189, 248, 0.08)',
              border: '1.5px solid rgba(56, 189, 248, 0.3)',
              borderRadius: 8,
              padding: '10px 14px',
              marginBottom: 12,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <Space>
                <CheckCircleFilled style={{ color: '#38bdf8' }} />
                <strong style={{ color: '#38bdf8', fontSize: 13 }}>
                  📋 Requirements for Order {activeSocOrder.orderNumber}:
                </strong>
                <Tag color="blue">{activeSocOrder.status || 'Active'}</Tag>
              </Space>
              <span style={{ fontSize: 11.5, color: '#94a3b8' }}>
                Customer: <strong style={{ color: '#cbd5e1' }}>{selectedCustomer}</strong>
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              {activeSocOrder.items.map((soItem: any, idx: number) => {
                const itemCode = soItem.item?.itemCode || 'FG';
                const itemName = soItem.item?.name || soItem.description || '';
                const qtyGross = Number(soItem.quantity) || 0;
                const fgFactors = getItemPackagingFactors(itemCode, itemName);
                const ctnFromOrder = soItem.packageQuantity || soItem.pkg_quantity || soItem.pkgQuantity;
                const totalOrderedCartons = ctnFromOrder ? Number(ctnFromOrder) : Math.round(qtyGross / fgFactors.grossPerCarton);

                const packedInfo = socPackedStats[soItem.itemId] || socPackedStats[soItem.item?.id] || socPackedStats[itemCode] || { packedCartons: 0, packedGross: 0, packedPcs: 0 };
                const alreadyPackedCartons = Math.round(packedInfo.packedCartons * 100) / 100;
                const alreadyPackedGross = Math.round(packedInfo.packedGross * 100) / 100;
                const dispatchedGross = Number(soItem.shippedQuantity || 0);
                const dispatchedCartons = Math.round((dispatchedGross / fgFactors.grossPerCarton) * 100) / 100;

                const remainingCartons = Math.max(0, Math.round((totalOrderedCartons - alreadyPackedCartons) * 100) / 100);
                const remainingGross = Math.max(0, Math.round((qtyGross - alreadyPackedGross) * 100) / 100);
                const isFullyPacked = totalOrderedCartons > 0 && remainingCartons === 0;
                const isPartiallyPacked = alreadyPackedCartons > 0 && remainingCartons > 0;
                const isCurrentSelected = primaryItem.itemId === (soItem.itemId || soItem.item?.id);

                return (
                  <div
                    key={soItem.id || idx}
                    onClick={() => {
                      if (isFullyPacked) {
                        message.warning(`⚠️ Item ${itemCode} is already 100% packed (${alreadyPackedCartons}/${totalOrderedCartons} Cartons) for SOC #${activeSocOrder.orderNumber}! Extra packing is blocked.`);
                        return;
                      }
                      handleProductSelect(primaryItem.key, soItem.itemId || soItem.item?.id, remainingCartons);
                    }}
                    style={{
                      cursor: isFullyPacked ? 'not-allowed' : 'pointer',
                      background: isFullyPacked
                        ? 'rgba(239, 68, 68, 0.12)'
                        : (isCurrentSelected
                            ? 'rgba(56, 189, 248, 0.18)'
                            : (isPartiallyPacked
                                ? 'rgba(16, 185, 129, 0.12)'
                                : 'var(--theme-surface-alt, rgba(56, 189, 248, 0.05))')),
                      border: isFullyPacked
                        ? '1.5px solid #ef4444'
                        : (isCurrentSelected
                            ? '1.5px solid #0284c7'
                            : (isPartiallyPacked
                                ? '1px solid #10b981'
                                : '1px solid var(--theme-border, rgba(56, 189, 248, 0.25))')),
                      borderRadius: 6,
                      padding: '8px 14px',
                      fontSize: 12,
                      minWidth: 240,
                      transition: 'all 0.2s ease',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontWeight: 800, color: isFullyPacked ? '#ef4444' : (isCurrentSelected ? '#0284c7' : 'var(--theme-heading, var(--theme-text, #0f172a))'), fontSize: 13 }}>
                        {itemCode} — {isFullyPacked ? '0 Cartons Left' : `${remainingCartons} Cartons Left`}
                      </span>
                      {isFullyPacked ? (
                        <Tag color="error" style={{ margin: 0, fontSize: 10.5, fontWeight: 800 }}>
                          ⛔ 100% Fully Packed
                        </Tag>
                      ) : (
                        <Tag color={isPartiallyPacked ? 'green' : (fgFactors.isCS ? 'purple' : 'cyan')} style={{ margin: 0, fontSize: 10.5, fontWeight: 700 }}>
                          {isPartiallyPacked ? `⏳ Bal: ${remainingCartons} CTN` : `${totalOrderedCartons} CTN`}
                        </Tag>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 11, color: isFullyPacked ? '#ef4444' : 'var(--theme-text-secondary, #64748b)' }}>
                        Ordered: <strong>{totalOrderedCartons} CTN</strong> ({qtyGross.toLocaleString()} GRS)
                      </span>
                      {alreadyPackedCartons > 0 && (
                        <span style={{ fontSize: 11, color: isFullyPacked ? '#ef4444' : '#0284c7', fontWeight: 600 }}>
                          Packed: <strong>{alreadyPackedCartons} CTN</strong>
                        </span>
                      )}
                      {dispatchedCartons > 0 && (
                        <span style={{ fontSize: 11, color: '#f97316', fontWeight: 600 }}>
                          Dispatched: <strong>{dispatchedCartons} CTN</strong>
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--theme-text-muted, #94a3b8)', maxWidth: 320, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 2 }}>
                      {itemName}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {selectedCustomer === 'SAFETY STOCK' && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12, borderRadius: 8, background: 'rgba(234, 179, 8, 0.1)', border: '1px solid rgba(234, 179, 8, 0.3)' }}
            message={<strong style={{ color: '#eab308' }}>🛡️ Safety Stock Mode Active</strong>}
            description={
              <div style={{ fontSize: 12, color: '#cbd5e1' }}>
                Packing directly into general Safety Stock inventory (no customer order required). All Finished Good items are unlocked. You can later allocate this packed stock to customer SOCs via the "Move Safety Stock to SOC" tool.
              </div>
            }
          />
        )}

        {/* ── CARD 2: Finished Good Carton ── */}
        <Card
          size="small"
          bordered={false}
          title={
            <span style={{ fontWeight: 800, fontSize: 14, color: 'var(--theme-text)' }}>
              Finished Good Carton
            </span>
          }
          style={{
            borderRadius: 8,
            border: 'none',
            background: 'var(--theme-card-bg)',
            marginBottom: 12,
            boxShadow: 'none',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', flex: '1 1 300px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 260px', minWidth: 200 }}>
                <span style={{ fontWeight: 700, fontSize: 13, color: primaryItem.itemId ? '#059669' : '#ef4444', minWidth: 65, flexShrink: 0, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span>FG Item:</span>
                  {primaryItem.itemId ? <span style={{ color: '#10b981', fontWeight: 900 }}>✔</span> : <span style={{ color: '#ef4444', fontWeight: 900 }}>*</span>}
                </span>
                <Select
                  showSearch
                  status={!primaryItem.itemId ? 'error' : undefined}
                  optionFilterProp="label"
                  placeholder="Select Finished Good Item (Required)..."
                  value={primaryItem.itemId || undefined}
                  onChange={(newId) => handleProductSelect(primaryItem.key, newId)}
                  style={{ width: '100%', fontWeight: 700, borderColor: primaryItem.itemId ? '#10b981' : undefined }}
                  options={itemOptions}
                />
              </div>
              {(() => {
                const soItem = activeSocOrder?.items?.find((it: any) =>
                  it.itemId === primaryItem.itemId ||
                  it.item?.id === primaryItem.itemId ||
                  it.item?.itemCode === primaryItem.itemCode
                );
                const fgFactors = getItemPackagingFactors(primaryItem.itemCode, primaryItem.itemName);
                const qtyGross = Number(soItem?.quantity) || 0;
                const ctnFromOrder = soItem?.packageQuantity || soItem?.pkg_quantity || soItem?.pkgQuantity;
                const totalOrderedCartons = ctnFromOrder ? Number(ctnFromOrder) : Math.round(qtyGross / fgFactors.grossPerCarton);
                const packedInfo = soItem
                  ? (socPackedStats[soItem.itemId] || socPackedStats[soItem.item?.id] || socPackedStats[primaryItem.itemCode] || { packedCartons: 0, packedGross: 0, packedPcs: 0 })
                  : { packedCartons: 0, packedGross: 0, packedPcs: 0 };
                const alreadyPackedCartons = Math.max(0, Math.round(Number(packedInfo.packedCartons || 0) * 100) / 100 - (editingEntryId ? Number(primaryItem.cartons || 0) : 0));
                const remainingCartons = soItem ? Math.max(0, Math.round((totalOrderedCartons - alreadyPackedCartons) * 100) / 100) : undefined;
                const isFullyPacked = Boolean(soItem && totalOrderedCartons > 0 && remainingCartons === 0);

                return (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    <span style={{ fontWeight: 700, fontSize: 13, color: (primaryItem.cartons && primaryItem.cartons > 0) ? '#059669' : '#ef4444', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <span>Cartons:</span>
                      {(primaryItem.cartons && primaryItem.cartons > 0) ? <span style={{ color: '#10b981', fontWeight: 900 }}>✔</span> : <span style={{ color: '#ef4444', fontWeight: 900 }}>*</span>}
                    </span>
                    <InputNumber
                      status={(!primaryItem.cartons || primaryItem.cartons <= 0) ? 'error' : undefined}
                      controls={false}
                      min={0}
                      max={remainingCartons !== undefined ? remainingCartons : undefined}
                      disabled={isFullyPacked}
                      inputMode="numeric"
                      value={primaryItem.cartons}
                      onChange={(val) => {
                        const entered = Math.max(0, Number(val) || 0);
                        if (remainingCartons !== undefined && entered > remainingCartons) {
                          Modal.warning({
                            title: 'SOC Packing Limit Exceeded',
                            content: (
                              <div style={{ fontSize: 13, lineHeight: 1.6 }}>
                                <p style={{ color: '#ef4444', fontWeight: 700, fontSize: 15, margin: '6px 0' }}>
                                  Over-packing is strictly prohibited!
                                </p>
                                <p>
                                  You entered <strong>{entered} Cartons</strong>, but only <strong>{remainingCartons} Cartons</strong> remain to be packed for <strong>{primaryItem.itemCode}</strong> under <strong>SOC #{socNo}</strong>.
                                </p>
                                <div style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: 6, margin: '10px 0', border: '1px solid #e2e8f0' }}>
                                  <div>SOC Requirement: <strong>{totalOrderedCartons} Cartons</strong> ({qtyGross.toLocaleString()} Gross)</div>
                                  <div>Already Packed: <strong>{alreadyPackedCartons} Cartons</strong></div>
                                  <div style={{ color: '#0284c7', fontWeight: 700 }}>Available Balance: <strong>{remainingCartons} Cartons</strong></div>
                                </div>
                                <p style={{ margin: 0, color: '#475569' }}>
                                  The packing quantity has been automatically set to the maximum available balance ({remainingCartons} Cartons).
                                </p>
                              </div>
                            ),
                            okText: 'Understood',
                          });
                          handleItemValueChange(primaryItem.key, 'cartons', remainingCartons);
                          return;
                        }
                        handleItemValueChange(primaryItem.key, 'cartons', entered);
                      }}
                      style={{
                        width: 90,
                        fontWeight: 800,
                        fontSize: 14,
                        borderColor: isFullyPacked ? '#ef4444' : ((primaryItem.cartons && primaryItem.cartons > 0) ? '#10b981' : undefined),
                        background: isFullyPacked ? 'rgba(239, 68, 68, 0.08)' : undefined,
                      }}
                    />
                    {isFullyPacked && (
                      <Tag color="error" style={{ fontWeight: 800, margin: 0 }}>
                        ⛔ 100% Packed
                      </Tag>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Dual Calculation Tag from Mockup */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                background: 'var(--theme-surface-alt, #0f172a)',
                border: '1px solid var(--theme-border, #334155)',
                borderRadius: 6,
                padding: '6px 16px',
                fontSize: 14,
                fontWeight: 800,
                color: 'var(--theme-heading, var(--theme-text, #0f172a))',
                letterSpacing: '0.01em',
                flexShrink: 0,
              }}
            >
              <span>
                <strong>{primaryItem.cartons || 0} Cartons</strong> = {primaryItem.gross || 0} Gross = {formatNumber(primaryItem.quantityPcs || 0, 0)} PCS
              </span>
              {(() => {
                const fgFactors = getItemPackagingFactors(primaryItem.itemCode, primaryItem.itemName);
                return (
                  <Tag color={fgFactors.isCS ? 'purple' : 'blue'} style={{ fontSize: 11, fontWeight: 700, margin: 0 }}>
                    📦 {fgFactors.standardLabel}
                  </Tag>
                );
              })()}
            </div>
          </div>

          {/* Current Packed FG Stock in Store (Dynamically reflects CS vs Standard packaging) */}
          <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 12.5, color: '#10b981', background: 'rgba(16, 185, 129, 0.08)', padding: '6px 12px', borderRadius: 6, border: '1px solid rgba(16, 185, 129, 0.25)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <CheckCircleFilled style={{ color: '#16a34a', fontSize: 15 }} />
              <span style={{ color: 'var(--theme-text, #cbd5e1)' }}>Current Packed Stock in FG Store ({destWhName}):</span>
              <strong style={{ color: '#10b981', fontSize: 13 }}>
                {fgStockCartons} Cartons ({fgStockGross} Gross / {formatNumber(fgStockPcsDisplay, 0)} PCS)
              </strong>
            </div>
            <Tag color={primaryFgFactors.isCS ? 'purple' : 'cyan'} style={{ margin: 0, fontWeight: 700, fontSize: 11 }}>
              📦 {primaryFgFactors.standardLabel}
            </Tag>
          </div>

          {/* Active SOC Order Fulfillment Status Banner for Currently Selected Item */}
          {activeSocOrder && primaryItem.itemId && (() => {
            const soItem = activeSocOrder.items?.find((it: any) =>
              it.itemId === primaryItem.itemId ||
              it.item?.id === primaryItem.itemId ||
              it.item?.itemCode === primaryItem.itemCode
            );
            if (!soItem) return null;

            const qtyGross = Number(soItem.quantity) || 0;
            const fgFactors = getItemPackagingFactors(primaryItem.itemCode, primaryItem.itemName);
            const ctnFromOrder = soItem.packageQuantity || soItem.pkg_quantity || soItem.pkgQuantity;
            const totalOrderedCartons = ctnFromOrder ? Number(ctnFromOrder) : Math.round(qtyGross / fgFactors.grossPerCarton);

            const packedInfo = socPackedStats[soItem.itemId] || socPackedStats[soItem.item?.id] || socPackedStats[primaryItem.itemCode] || { packedCartons: 0, packedGross: 0, packedPcs: 0 };
            const alreadyPackedCartons = Math.round(packedInfo.packedCartons * 100) / 100;
            const remainingCartons = Math.max(0, Math.round((totalOrderedCartons - alreadyPackedCartons) * 100) / 100);
            const isFullyPacked = totalOrderedCartons > 0 && remainingCartons === 0;
            const excessCartons = Math.max(0, Number(primaryItem.cartons || 0) - remainingCartons);

            return (
              <div
                style={{
                  marginTop: 10,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                  fontSize: 12,
                  background: isFullyPacked
                    ? 'rgba(239, 68, 68, 0.12)'
                    : (excessCartons > 0 ? 'rgba(245, 158, 11, 0.12)' : 'rgba(56, 189, 248, 0.1)'),
                  padding: '7px 12px',
                  borderRadius: 6,
                  border: isFullyPacked
                    ? '1.5px solid #ef4444'
                    : (excessCartons > 0 ? '1px solid #f59e0b' : '1px solid rgba(56, 189, 248, 0.3)'),
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 800, color: isFullyPacked ? '#ef4444' : (excessCartons > 0 ? '#f59e0b' : '#38bdf8') }}>
                    📋 Order SOC #{activeSocOrder.orderNumber}:
                  </span>
                  <span style={{ color: '#cbd5e1' }}>
                    Ordered: <strong>{totalOrderedCartons} Cartons</strong> ({qtyGross.toLocaleString()} GRS)
                  </span>
                  <span style={{ color: '#38bdf8' }}>
                    Already Packed: <strong>{alreadyPackedCartons} Cartons</strong>
                  </span>
                  <Tag color={isFullyPacked ? 'error' : (excessCartons > 0 ? 'warning' : 'success')} style={{ fontWeight: 800, margin: 0 }}>
                    {isFullyPacked ? '⛔ 100% Fully Packed (0 left)' : `⏳ Remaining to Pack: ${remainingCartons} Cartons`}
                  </Tag>
                </div>
                {excessCartons > 0 && (
                  <div style={{ color: '#ef4444', fontWeight: 800 }}>
                    ⚠️ Excess +{excessCartons} Cartons above remaining balance!
                  </div>
                )}
              </div>
            );
          })()}
        </Card>

        {/* ── CARD 3: BOM Component Deduction Breakdown (Exact Mockup Table) ── */}
        <Card
          size="small"
          bordered={false}
          className="hp-comp-bare-card"
          title={
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontWeight: 800, fontSize: 14, color: 'var(--theme-text)' }}>
                BOM Component Deduction Breakdown
              </span>
              <Tag color={showBomTable ? 'green' : 'default'} style={{ fontWeight: 700, fontSize: 11, borderRadius: 4 }}>
                {showBomTable ? 'Table Open (Visible)' : 'Table Closed (Hidden)'}
              </Tag>
            </div>
          }
          extra={
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Button
                size="small"
                icon={<SyncOutlined spin={primaryItem.bomLoading} />}
                onClick={() => {
                  if (primaryItem.itemId) {
                    expandBomForMasterItem(primaryItem.key, primaryItem.itemId, primaryItem.cartons ? primaryItem.cartons * 1440 : 72000);
                  }
                }}
                style={{ fontSize: 11, fontWeight: 700 }}
              >
                Refresh BOM & Stock
              </Button>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: showBomTable ? '#10b981' : 'var(--theme-text-muted, #94a3b8)' }}>
                {showBomTable ? 'BOM Table ON' : 'BOM Table OFF'}
              </span>
              <Switch
                checked={showBomTable}
                onChange={handleToggleBomTable}
                checkedChildren="ON"
                unCheckedChildren="OFF"
                style={{
                  backgroundColor: showBomTable ? '#10b981' : '#64748b',
                }}
              />
            </div>
          }
          style={{
            borderRadius: 8,
            border: 'none',
            background: 'var(--theme-card-bg)',
            marginBottom: 16,
            boxShadow: 'none',
          }}
        >
          {showBomTable ? (
            <div className="hp-comp-shell">
              {/* Spoke Packing Mode Selection (Full Set vs Inner Only vs Outer Only) */}
              {(() => {
                const innerComp = primaryItem.components.find((c) => c.componentItemName?.toLowerCase().includes('inner') || c.componentItemCode?.toLowerCase().includes('inn'));
                const outerComp = primaryItem.components.find((c) => c.componentItemName?.toLowerCase().includes('outer') || c.componentItemCode?.toLowerCase().includes('out'));
                if (!innerComp || !outerComp) return null;

                const currentMode = (!innerComp.excludedFromPacking && outerComp.excludedFromPacking)
                  ? 'INNER_ONLY'
                  : (innerComp.excludedFromPacking && !outerComp.excludedFromPacking)
                    ? 'OUTER_ONLY'
                    : 'FULL_SET';

                return (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 10,
                      marginBottom: 12,
                      padding: '8px 14px',
                      background: 'var(--theme-surface-alt, rgba(56, 189, 248, 0.05))',
                      borderRadius: 8,
                      border: '1px solid var(--theme-border, rgba(56, 189, 248, 0.2))',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 800, fontSize: 13, color: 'var(--theme-heading, var(--theme-text, #0f172a))' }}>
                        ⚙️ Spoke Packing Mode:
                      </span>
                      <Segmented
                        size="small"
                        value={currentMode}
                        onChange={(val) => {
                          if (val === 'FULL_SET') {
                            handleToggleSpokeInclusion(primaryItem.key, 'full', true);
                          } else if (val === 'INNER_ONLY') {
                            handleToggleSpokeInclusion(primaryItem.key, 'inner', true);
                            handleToggleSpokeInclusion(primaryItem.key, 'outer', false);
                          } else if (val === 'OUTER_ONLY') {
                            handleToggleSpokeInclusion(primaryItem.key, 'outer', true);
                            handleToggleSpokeInclusion(primaryItem.key, 'inner', false);
                          }
                        }}
                        options={[
                          { label: '📦 Full Set (Inner + Outer + Nipple)', value: 'FULL_SET' },
                          { label: '🔵 Inner Spokes Only (+ Nipple)', value: 'INNER_ONLY' },
                          { label: '🟣 Outer Spokes Only (+ Nipple)', value: 'OUTER_ONLY' },
                        ]}
                      />
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600 }}>
                      {currentMode === 'FULL_SET'
                        ? 'Standard Spoke Assembly: 5 GRS Inner + 5 GRS Outer + 10 GRS Nipple'
                        : (currentMode === 'INNER_ONLY'
                            ? 'Inner Spokes Only: 10 GRS Inner + Nipple (Outer Excluded / Stock Protected)'
                            : 'Outer Spokes Only: 10 GRS Outer + Nipple (Inner Excluded / Stock Protected)')}
                    </div>
                  </div>
                );
              })()}
          <Table
            dataSource={primaryItem.components}
            scroll={{ x: 'max-content' }}
            columns={[
              {
                title: <SplitHead top="Component Item" bottom="& Source Store" />,
                key: 'componentItem',
                width: 270,
                render: (_: any, c: BomComponentItem) => {
                  const isNipple = c.componentItemName?.toLowerCase().includes('nipple') || c.componentItemCode?.toLowerCase().includes('np');
                  const isInner = c.componentItemName?.toLowerCase().includes('inner') || c.componentItemCode?.toLowerCase().includes('inn');
                  const isOuter = c.componentItemName?.toLowerCase().includes('outer') || c.componentItemCode?.toLowerCase().includes('out');
                  return (
                    <div style={{ minWidth: 0 }}>
                      <ComponentItemCell comp={c} />
                      <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Tag color="volcano" style={{ fontSize: 9.5, fontWeight: 800, padding: '0 5px', margin: 0, lineHeight: 1.4, borderRadius: 3 }}>
                          📤 OUT
                        </Tag>
                        {isNipple ? (
                          <Tag
                            color="geekblue"
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: 4,
                              margin: 0,
                              background: 'rgba(59, 130, 246, 0.12)',
                              border: '1px solid #3b82f6',
                              color: '#60a5fa',
                            }}
                          >
                            🔒 WH-002 — SPI Nipple Packing Warehouse
                          </Tag>
                        ) : (
                          <Tag
                            color="cyan"
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: 4,
                              margin: 0,
                              background: 'rgba(6, 182, 212, 0.12)',
                              border: '1px solid #06b6d4',
                              color: '#22d3ee',
                            }}
                          >
                            🔒 SPI-PL-004 — PL Spoke Plating Department
                          </Tag>
                        )}
                      </div>
                      {isInner && (
                        <div style={{ marginTop: 6, padding: '4px 8px', background: c.excludedFromPacking ? 'rgba(148, 163, 184, 0.12)' : 'rgba(56, 189, 248, 0.08)', borderRadius: 5, border: c.excludedFromPacking ? '1px dashed rgba(148, 163, 184, 0.4)' : '1px solid rgba(56, 189, 248, 0.3)' }}>
                          <Checkbox
                            checked={!c.excludedFromPacking}
                            onChange={(e) => handleToggleSpokeInclusion(primaryItem.key, 'inner', e.target.checked)}
                          >
                            <span style={{ fontSize: 11.5, fontWeight: 800, color: c.excludedFromPacking ? 'var(--theme-text-muted, #94a3b8)' : '#0284c7' }}>
                              {c.excludedFromPacking ? '⏭️ Skip Inner Spoke (Not Packed)' : '✔ Pack Inner Spoke'}
                            </span>
                          </Checkbox>
                        </div>
                      )}
                      {isOuter && (
                        <div style={{ marginTop: 6, padding: '4px 8px', background: c.excludedFromPacking ? 'rgba(148, 163, 184, 0.12)' : 'rgba(168, 85, 247, 0.08)', borderRadius: 5, border: c.excludedFromPacking ? '1px dashed rgba(148, 163, 184, 0.4)' : '1px solid rgba(168, 85, 247, 0.3)' }}>
                          <Checkbox
                            checked={!c.excludedFromPacking}
                            onChange={(e) => handleToggleSpokeInclusion(primaryItem.key, 'outer', e.target.checked)}
                          >
                            <span style={{ fontSize: 11.5, fontWeight: 800, color: c.excludedFromPacking ? 'var(--theme-text-muted, #94a3b8)' : '#9333ea' }}>
                              {c.excludedFromPacking ? '⏭️ Skip Outer Spoke (Not Packed)' : '✔ Pack Outer Spoke'}
                            </span>
                          </Checkbox>
                        </div>
                      )}
                      {isNipple && (
                        <div style={{ marginTop: 6, padding: '4px 8px', background: c.packWithoutNipple ? 'rgba(245, 158, 11, 0.15)' : 'rgba(148, 163, 184, 0.08)', borderRadius: 5, border: c.packWithoutNipple ? '1.5px solid #f59e0b' : '1px dashed rgba(148, 163, 184, 0.3)' }}>
                          <Checkbox
                            checked={!!c.packWithoutNipple}
                            onChange={(e) => handleToggleWithoutNipple(primaryItem.key, c.key, e.target.checked)}
                          >
                            <span style={{ fontSize: 11.5, fontWeight: 800, color: c.packWithoutNipple ? '#f59e0b' : 'var(--theme-text, #cbd5e1)' }}>
                              {c.packWithoutNipple ? '⏳ Pack Without Nipple (Hold in Safety Stock)' : 'Pack Without Nipple (Safety Stock Holding)'}
                            </span>
                          </Checkbox>
                        </div>
                      )}
                    </div>
                  );
                },
              },
              {
                title: <SplitHead top="UoM" align="center" />,
                key: 'uom',
                width: 70,
                align: 'center' as const,
                render: () => <span style={{ fontWeight: 700, color: 'var(--theme-text-secondary)' }}>GRS</span>,
              },
              {
                title: <SplitHead top="Required" bottom="Quantity" align="center" />,
                key: 'reqQuantity',
                width: 135,
                align: 'center' as const,
                render: (_: any, c: any) => {
                  if (c.excludedFromPacking) {
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                        <Tag style={{ fontWeight: 800, fontSize: 11, margin: 0, background: 'rgba(148, 163, 184, 0.15)', color: 'var(--theme-text-muted, #94a3b8)' }}>
                          ⏭️ EXCLUDED
                        </Tag>
                        <span style={{ fontSize: 10.5, color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600, marginTop: 2 }}>
                          Not Packed
                        </span>
                      </div>
                    );
                  }
                  if (c.packWithoutNipple) {
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                        <Tag color="warning" style={{ fontWeight: 800, fontSize: 11, margin: 0 }}>
                          ⏳ DEFERRED
                        </Tag>
                        <span style={{ fontSize: 10.5, color: '#f59e0b', fontWeight: 700, marginTop: 2 }}>
                          ({c.requiredGross} GRS Pending)
                        </span>
                      </div>
                    );
                  }
                  const r = computeRowRejection(c);
                  const wpp = r.perPieceWeightKg > 0 ? r.perPieceWeightKg : lookupComponentWeightPerPieceKg(c.componentItemCode, c.componentItemName);
                  const reqKg = Math.round((c.requiredPcs || 0) * wpp * 10) / 10;
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                      <span style={{ fontWeight: 800, fontSize: 13.5, color: 'var(--hp-value-info, #38bdf8)' }}>
                        {c.requiredGross} GRS
                      </span>
                      <span style={{ fontSize: 11.5, color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600 }}>
                        ({formatNumber(c.requiredPcs)} PCS)
                      </span>
                      <span style={{ fontSize: 11.5, color: '#10b981', fontWeight: 800, marginTop: 2 }}>
                        {formatNumber(reqKg, 1)} KG
                      </span>
                    </div>
                  );
                },
              },
              {
                title: <SplitHead top="Available" bottom="Stock" align="center" />,
                key: 'availStock',
                width: 105,
                align: 'center' as const,
                render: (_: any, c: any) => (
                  <span style={{ fontWeight: 800, fontSize: 13.5, color: 'var(--theme-text, #cbd5e1)' }}>
                    {c.availableGross}
                  </span>
                ),
              },
              {
                title: <SplitHead top="Total" bottom="Deduction" hint="Req + Scrap" align="center" />,
                key: 'totalDeduction',
                width: 135,
                align: 'center' as const,
                render: (_: any, c: BomComponentItem) => {
                  if (c.excludedFromPacking) {
                    return (
                      <div>
                        <span style={{ fontWeight: 800, fontSize: 12.5, color: 'var(--theme-text-muted, #94a3b8)' }}>
                          0 GRS
                        </span>
                        <div style={{ fontSize: 10.5, color: 'var(--theme-text-muted, #94a3b8)' }}>
                          (0 PCS)
                        </div>
                      </div>
                    );
                  }
                  if (c.packWithoutNipple) {
                    return (
                      <div>
                        <span style={{ fontWeight: 800, fontSize: 12.5, color: '#94a3b8' }}>
                          0 GRS
                        </span>
                        <div style={{ fontSize: 10.5, color: '#f59e0b', fontWeight: 600 }}>
                          (Deferred {c.requiredGross} GRS)
                        </div>
                      </div>
                    );
                  }
                  const r = computeRowRejection(c);
                  const totalGross = Math.round((c.requiredGross + r.rejectionPcs / conversionFactors.pcsPerGross) * 100) / 100;
                  return (
                    <div>
                      <span style={{ fontWeight: 800, fontSize: 13, color: 'var(--hp-value-warning, #f59e0b)' }}>
                        {formatNumber(totalGross, totalGross % 1 === 0 ? 0 : 1)} GRS
                      </span>
                      <div style={{ fontSize: 11, color: 'var(--theme-text-secondary, #94a3b8)', fontWeight: 600 }}>
                        ({formatNumber(r.totalDeductPcs, 0)} PCS)
                      </div>
                      {r.rejectionPcs > 0 && (
                        <div style={{ fontSize: 10, color: 'var(--hp-value-danger, #ef4444)', fontWeight: 700, marginTop: 1 }}>
                          incl. {formatNumber(r.rejectionPcs, 0)} reject
                        </div>
                      )}
                    </div>
                  );
                },
              },
              {
                title: <SplitHead top="Balance &" bottom="Stock Status" align="center" />,
                key: 'status',
                width: 145,
                align: 'center' as const,
                render: (_: any, c: BomComponentItem) => {
                  if (c.excludedFromPacking) {
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                        <Tag style={{ fontWeight: 800, fontSize: 11, padding: '2px 8px', margin: 0, background: 'rgba(148, 163, 184, 0.15)', color: 'var(--theme-text-muted, #94a3b8)' }}>
                          ⏭️ EXCLUDED
                        </Tag>
                        <span style={{ fontSize: 10.5, color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600, marginTop: 2 }}>
                          Stock Untouched
                        </span>
                      </div>
                    );
                  }
                  if (c.packWithoutNipple) {
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                        <Tag color="orange" style={{ fontWeight: 800, fontSize: 11, padding: '2px 8px', margin: 0 }}>
                          ⚠️ WITHOUT NIPPLE
                        </Tag>
                        <span style={{ fontSize: 10.5, color: '#f59e0b', fontWeight: 700, marginTop: 2 }}>
                          Spokes Only · Nipple Deferred
                        </span>
                      </div>
                    );
                  }
                  const r = computeRowRejection(c);
                  const availGross = toNum(c.availableGross ?? c.availableStock);
                  const totalDeductGross = c.requiredGross + r.rejectionPcs / conversionFactors.pcsPerGross;
                  const balanceGross = Math.round((availGross - totalDeductGross) * 10) / 10;
                  const isAvailable = balanceGross >= 0;

                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                      <Tag
                        color={isAvailable ? 'success' : 'error'}
                        style={{
                          fontWeight: 800,
                          fontSize: 11.5,
                          padding: '2px 10px',
                          borderRadius: 4,
                          margin: 0,
                        }}
                      >
                        {isAvailable ? 'AVAILABLE' : 'INSUFFICIENT'}
                      </Tag>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 800,
                          marginTop: 3,
                          color: isAvailable ? '#10b981' : '#ef4444',
                        }}
                      >
                        {isAvailable
                          ? `+${formatNumber(balanceGross, 1)} GRS OK`
                          : `-${formatNumber(Math.abs(balanceGross), 1)} GRS Short`}
                      </span>
                    </div>
                  );
                },
              },
              {
                title: <SplitHead top="Part Rejection" bottom="(Defect)" hint="KG ⇄ PCS entry" />,
                key: 'rejectionEntry',
                width: 300,
                render: (_: any, c: BomComponentItem) => renderRejectionEntryCell(primaryItem.key, c),
              },
              {
                title: <SplitHead top="Part Rejection" bottom="Remarks" hint="Fault reason" />,
                key: 'rejectionRemarks',
                width: 220,
                render: (_: any, c: BomComponentItem) => renderRejectionRemarksCell(primaryItem.key, c),
              },
              {
                title: <SplitHead top="Part Rejection" bottom="% (KG)" align="center" />,
                key: 'rejectionPct',
                width: 110,
                align: 'center' as const,
                render: (_: any, c: BomComponentItem) => {
                  const r = computeRowRejection(c);
                  return r.rejectionPcs > 0 ? (
                    <Tag color="red" style={{ fontWeight: 800, fontSize: 11.5 }}>
                      {formatNumber(r.rejectionPct, 2)}%
                    </Tag>
                  ) : (
                    <span className="hp-dash">—</span>
                  );
                },
              },
            ]}
            summary={(pageData) => {
              let totalReqGross = 0;
              let totalReqPcs = 0;
              let totalReqKg = 0;
              let totalScrapPcs = 0;
              let totalScrapKg = 0;
              let totalDeductGross = 0;
              let totalDeductPcs = 0;
              let anyShortage = false;

              (pageData as BomComponentItem[]).forEach((c) => {
                if (c.excludedFromPacking) return;
                const r = computeRowRejection(c);
                const wpp = r.perPieceWeightKg > 0 ? r.perPieceWeightKg : lookupComponentWeightPerPieceKg(c.componentItemCode, c.componentItemName);
                const reqKg = Math.round((c.requiredPcs || 0) * wpp * 10) / 10;

                // If this component is deferred (e.g. Pack Without Nipple), exclude its weight
                // and deduction from the active batch totals!
                if (!c.packWithoutNipple) {
                  totalReqGross += toNum(c.requiredGross);
                  totalReqPcs += toNum(c.requiredPcs);
                  totalReqKg += reqKg;
                  totalScrapPcs += r.rejectionPcs;
                  totalScrapKg += r.rejectionKg;
                  const rowDeductGross = c.requiredGross + r.rejectionPcs / conversionFactors.pcsPerGross;
                  totalDeductGross += rowDeductGross;
                  totalDeductPcs += r.totalDeductPcs;
                  const availGross = toNum(c.availableGross ?? c.availableStock);
                  if (availGross < rowDeductGross) anyShortage = true;
                }
              });

              // Finished Good Assembly Output quantities (Item-specific standard):
              // Standard Spoke: 1 Carton = 10 Gross = 1,440 Finished Sets
              // CS Spoke: 1 Carton = 10.556 Gross = 1,520 Finished Sets
              const fgFactors = getItemPackagingFactors(primaryItem.itemCode, primaryItem.itemName);
              const ctnCount = primaryItem.cartons || 0;
              const fgOutputGross = Math.round(ctnCount * fgFactors.grossPerCarton * 10) / 10;
              const fgOutputPcs = Math.round(ctnCount * fgFactors.pcsPerCarton);
              const fgDeductGross = fgOutputGross + (totalScrapPcs / 144);
              const fgDeductPcs = fgOutputPcs + totalScrapPcs;

              return (
                <Table.Summary.Row style={{ background: 'var(--theme-surface-alt, rgba(148, 163, 184, 0.08))' }}>
                  <Table.Summary.Cell index={0}>
                    <span style={{ fontWeight: 800, color: 'var(--theme-heading, var(--theme-text))', fontSize: 13 }}>
                      Total Components Required:
                    </span>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={1} align="center">
                    <span style={{ fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)' }}>GRS</span>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={2} align="center">
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                      <span style={{ fontWeight: 800, fontSize: 13, color: 'var(--hp-value-info, #38bdf8)' }}>
                        {formatNumber(fgOutputGross, 0)} GRS
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600 }}>
                        ({formatNumber(fgOutputPcs, 0)} PCS)
                      </span>
                      <span style={{ fontSize: 12, color: '#10b981', fontWeight: 800, marginTop: 2 }}>
                        Total: {formatNumber(Math.round(totalReqKg * 10) / 10, 1)} KG
                      </span>
                    </div>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={3} align="center">
                    <span className="hp-dash">—</span>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={4} align="center">
                    <div>
                      <span style={{ fontWeight: 800, fontSize: 13, color: 'var(--hp-value-warning, #f59e0b)' }}>
                        {formatNumber(Math.round(fgDeductGross * 10) / 10, 1)} GRS
                      </span>
                      <div style={{ fontSize: 11, color: 'var(--theme-text-secondary, #94a3b8)', fontWeight: 600 }}>
                        ({formatNumber(fgDeductPcs, 0)} PCS)
                      </div>
                    </div>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={5} align="center">
                    <Tag color={anyShortage ? 'error' : 'success'} style={{ fontWeight: 800, fontSize: 11.5, margin: 0 }}>
                      {anyShortage ? 'SHORTAGE' : 'ALL OK'}
                    </Tag>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={6}>
                    {totalScrapPcs > 0 ? (
                      <span style={{ fontWeight: 700, color: '#ef4444', fontSize: 12 }}>
                        Part Rejection: {formatNumber(totalScrapPcs, 0)} PCS ({formatNumber(totalScrapKg, 3)} KG)
                      </span>
                    ) : (
                      <span style={{ color: 'var(--theme-text-muted, #94a3b8)', fontSize: 11.5 }}>No Rejection</span>
                    )}
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={7} align="center">
                    <span className="hp-dash">—</span>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={8} align="center">
                    <span className="hp-dash">—</span>
                  </Table.Summary.Cell>
                </Table.Summary.Row>
              );
            }}
            pagination={false}
            bordered={false}
            size="middle"
            rowKey="key"
          />
          </div>
          ) : (
            <div
              style={{
                padding: '16px 20px',
                background: 'rgba(16, 185, 129, 0.04)',
                border: '1px dashed rgba(16, 185, 129, 0.28)',
                borderRadius: 8,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                margin: '4px 0',
              }}
            >
              <Space size={14} align="center">
                <div style={{
                  width: 38,
                  height: 38,
                  borderRadius: 8,
                  background: 'rgba(16, 185, 129, 0.12)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#10b981',
                  fontSize: 18,
                }}>
                  <InfoCircleOutlined />
                </div>
                <div>
                  <div style={{ fontWeight: 800, fontSize: 13.5, color: 'var(--theme-text, #cbd5e1)' }}>
                    BOM Component Deduction & Scrap Rejection Table is Closed (OFF)
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--theme-text-muted, #94a3b8)', marginTop: 2 }}>
                    Components are linked ({primaryItem.components?.length || 0} items). Turn switch ON above if you want to inspect store stock, review deductions, or record scrap rejections.
                  </div>
                </div>
              </Space>
              <Button
                size="middle"
                type="primary"
                onClick={() => handleToggleBomTable(true)}
                style={{
                  background: '#10b981',
                  borderColor: '#10b981',
                  fontWeight: 800,
                  fontSize: 12.5,
                  borderRadius: 6,
                  boxShadow: '0 2px 6px rgba(16, 185, 129, 0.3)',
                }}
              >
                Turn ON & Open Table
              </Button>
            </div>
          )}
        </Card>

        {/* ── CARD 4: Actions Footer ── */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 12 }}>
          {editingEntryId && (
            <Button size="large" onClick={handleCancelEdit} style={{ fontWeight: 700 }}>
              Cancel Edit
            </Button>
          )}
          <Button size="large" onClick={handleResetForm} style={{ fontWeight: 600 }}>
            Reset / Clear Form
          </Button>
          <Button
            type="primary"
            size="large"
            icon={<SaveOutlined />}
            loading={saving}
            onClick={handleOpenSaveReviewModal}
            style={{
              background: editingEntryId ? '#0284c7' : '#059669',
              borderColor: editingEntryId ? '#0284c7' : '#059669',
              fontWeight: 800,
              padding: '0 28px',
            }}
          >
            {editingEntryId ? 'Update Packing Production Entry' : 'Save Packing Production Entry'}
          </Button>
        </div>
        </Modal>

        {/* ── Save Confirmation & Review Modal for Executive View ── */}
        {renderSaveReviewModal()}
        {renderSuccessModal()}
        {renderViewModal()}
        {renderAllocateModal()}
        {renderReassignModal()}
        {renderAddNippleModal()}
      </div>
    );
  }

  return (
    <div className="erp-hand-packing-page" style={{ paddingBottom: 48 }}>
      {/* ── PageHeader ── */}
      {!isSubTab && (
        <PageHeader
          icon={<InboxOutlined />}
          title="Daily Packing Entry"
          subtitle="Record BOM-based packing activities and update finished goods inventory"
        />
      )}

      {/* ── Top Bar: Navigation, Mode Switch ── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
        <Space align="center" wrap>
          {!isSubTab && (
            <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/production/entries')}>
              Back to Entries
            </Button>
          )}
          <Title level={4} style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>Daily Packing Entry</span>
            <Tag color="cyan" style={{ fontSize: 11, fontWeight: 700 }}>HAND PACKING (BOM-EXPANDED)</Tag>
          </Title>
        </Space>

        <Space wrap>
          <Text type="secondary" style={{ fontSize: 12 }}>Production Mode:</Text>
          <Segmented
            value={entryMode}
            onChange={(v) => handleModeSwitch(v as string)}
            options={[
              { label: 'Machine Production', value: 'machine' },
              { label: 'Hand Packing', value: 'packing' },
            ]}
          />
        </Space>
      </div>

      {areaBreakdownBanner}

      <Form
        form={form}
        layout="vertical"
        initialValues={{
          entryDate: defaultProductionEntryDate(),
          packingStation: 'Hand Packing Line 01 (8-Worker Chain)',
        }}
      >
        <Row gutter={[14, 14]}>
          {/* Section A: Professional Packing Session & Context */}
          <Col xs={24} lg={16}>
            <Card
              size="small"
              title={
                <span style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6, fontSize: 13.5, color: '#1e293b' }}>
                  <InboxOutlined style={{ color: '#0284c7' }} />
                  Packing Information & Organizational Context
                </span>
              }
              style={{ height: '100%', borderRadius: 8, border: '1.5px solid #cbd5e1' }}
            >
              {/* Row 1: Session Details */}
              <Row gutter={[12, 4]}>
                <Col xs={24} sm={12} md={6}>
                  <Form.Item name="packingNo" label={<span style={{ fontWeight: 700, fontSize: 12 }}>Packing No / Batch No</span>}>
                    <Input readOnly style={{ fontWeight: 800, background: '#f8fafc', color: 'var(--theme-heading, var(--theme-text, #f8fafc))' }} />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={6}>
                  <Form.Item
                    name="entryDate"
                    label={<span style={{ fontWeight: 700, fontSize: 12 }}>Production Entry Date *</span>}
                    rules={[{ required: true, message: 'Production Entry Date is required' }]}
                    getValueProps={(value) => {
                      if (!value) return { value: defaultProductionEntryDate() };
                      if (dayjs.isDayjs(value)) return { value };
                      const parsed = dayjs(value);
                      return { value: parsed.isValid() ? parsed : defaultProductionEntryDate() };
                    }}
                  >
                    {/* Controlled both ways: the Form.Item owns the store copy
                        (validation + payload) and the same pick is mirrored into
                        the component's entryDate state, so the executive header
                        picker and this one can never disagree. */}
                    <DatePicker
                      style={{ width: '100%' }}
                      format="YYYY-MM-DD"
                      value={entryDate}
                      onChange={handleEntryDateChange}
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={6}>
                  <Form.Item name="shiftId" label={<span style={{ fontWeight: 700, fontSize: 12 }}>Shift *</span>} rules={[{ required: true }]}>
                    <Select
                      options={shifts.map((s) => ({ value: s.id, label: `${s.name} (${s.shiftCode || s.code || 'Shift'})` }))}
                      placeholder="Select Shift"
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={6}>
                  <Form.Item name="packingStation" label={<span style={{ fontWeight: 700, fontSize: 12 }}>Packaging Line / Packing Station</span>}>
                    <Input placeholder="Hand Packing Line 01 (8-Worker Chain)" />
                  </Form.Item>
                </Col>
              </Row>

              {/* Row 2: Organization Hierarchy */}
              <Row gutter={[12, 4]}>
                <Col xs={24} sm={12} md={6}>
                  <Form.Item name="divisionId" label={<span style={{ fontWeight: 700, fontSize: 12 }}>Division *</span>} rules={[{ required: true, message: 'Division is required' }]}>
                    <Select
                      options={formDivisionOptions.map((d) => ({ value: d.id, label: `${d.name} (${d.divisionCode || 'DIV'})` }))}
                      disabled={allowedDivisions.locked && !!selectedDivisionId}
                      onChange={handleDivisionChange}
                      placeholder="Select Division"
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={6}>
                  <Form.Item name="sectionId" label={<span style={{ fontWeight: 700, fontSize: 12 }}>Section *</span>} rules={[{ required: true, message: 'Section is required' }]}>
                    <Select
                      options={availableSections.map((s) => ({ value: s.id, label: `${s.name} (${s.sectionCode || 'SEC'})` }))}
                      onChange={handleSectionChange}
                      placeholder="Select Section"
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={6}>
                  <Form.Item name="departmentId" label={<span style={{ fontWeight: 700, fontSize: 12 }}>Department *</span>} rules={[{ required: true, message: 'Department is required' }]}>
                    <Select
                      options={availableDepartments.map((d) => ({ value: d.id, label: `${d.name} (${d.departmentCode || 'DEPT'})` }))}
                      placeholder="Select Department"
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={6}>
                  <Form.Item name="operatorName" label={<span style={{ fontWeight: 700, fontSize: 12 }}>Prepared By (Logged User) *</span>} rules={[{ required: true }]}>
                    <Input placeholder="User Name" prefix={<UserOutlined />} />
                  </Form.Item>
                </Col>
              </Row>

              {/* Row 3: Prominent IN & OUT Warehouse Routing Cards */}
              <Row gutter={[12, 12]} style={{ marginTop: 4 }}>
                <Col xs={24} md={12}>
                  <div style={{
                    background: '#f0fdf4',
                    border: '1.5px solid #10b981',
                    borderRadius: 8,
                    padding: '10px 14px',
                  }}>
                    <Form.Item
                      name="warehouseId"
                      style={{ marginBottom: 4 }}
                      label={
                        <Space size={6}>
                          <Tag color="green" style={{ fontWeight: 800, margin: 0, fontSize: 11.5 }}>📥 IN</Tag>
                          <span style={{ fontWeight: 800, fontSize: 12.5, color: '#065f46' }}>
                            FG Destination Warehouse (Deposit IN)
                          </span>
                        </Space>
                      }
                    >
                      <Select
                        placeholder="Finished Goods Store"
                        options={warehouses
                          .filter((w) => w.warehouseType === 'FINISHED_GOODS' || w.warehouseType === 'GENERAL' || w.warehouseCode === 'WH-001')
                          .map((w) => ({ value: w.id, label: `${w.name} (${w.warehouseCode || 'FG'})` }))}
                      />
                    </Form.Item>
                    <div style={{ fontSize: 11, color: '#047857', fontWeight: 600 }}>
                      Packed Finished Goods will be received <strong>IN</strong> to this store
                    </div>
                  </div>
                </Col>

                <Col xs={24} md={12}>
                  <div style={{
                    background: '#fff7ed',
                    border: '1.5px solid #f97316',
                    borderRadius: 8,
                    padding: '10px 14px',
                  }}>
                    <Form.Item
                      name="rawMaterialWarehouseId"
                      style={{ marginBottom: 4 }}
                      label={
                        <Space size={6}>
                          <Tag color="volcano" style={{ fontWeight: 800, margin: 0, fontSize: 11.5 }}>📤 OUT</Tag>
                          <span style={{ fontWeight: 800, fontSize: 12.5, color: '#9a3412' }}>
                            Default Component Store (Deduct OUT)
                          </span>
                        </Space>
                      }
                    >
                      <Select
                        placeholder="WIP / Assembly Store"
                        onChange={handleHeaderSourceStoreChange}
                        options={warehouses.map((w) => ({ value: w.id, label: `${w.name} (${w.warehouseCode || 'WH'})` }))}
                      />
                    </Form.Item>
                    <div style={{ fontSize: 11, color: '#c2410c', fontWeight: 600 }}>
                      Spokes & Nipples deducted <strong>OUT</strong> (can override per component below)
                    </div>
                  </div>
                </Col>

                <Col xs={24}>
                  <Form.Item name="notes" label={<span style={{ fontSize: 12, fontWeight: 700 }}>Notes / Batch Remarks</span>} style={{ marginBottom: 0 }}>
                    <Input placeholder="Optional shift remarks or packaging batch details..." />
                  </Form.Item>
                </Col>
              </Row>
            </Card>
          </Col>

          {/* Section B: Daily Target & Progress Summary Card */}
          <Col xs={24} lg={8}>
            <Card
              size="small"
              title={
                <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6, fontSize: 13.5, color: '#1e293b' }}>
                    <CalendarOutlined style={{ color: '#10b981' }} />
                    Daily Target & Progress
                  </span>
                  <Tag
                    color={totals.overallStatus === 'ON_TRACK' ? 'success' : totals.overallStatus === 'IN_PROGRESS' ? 'warning' : 'error'}
                    style={{ fontWeight: 800, margin: 0, fontSize: 11 }}
                  >
                    {totals.overallStatus === 'ON_TRACK' ? 'ON TRACK' : totals.overallStatus === 'IN_PROGRESS' ? 'IN PROGRESS' : 'BEHIND TARGET'}
                  </Tag>
                </span>
              }
              style={{ height: '100%', borderRadius: 8, border: '1.5px solid #cbd5e1', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}
            >
              {/* Target Definition Control (Read-Only Formula-Locked) */}
              <div style={{ background: 'var(--theme-surface-alt, #f8fafc)', border: '1px solid var(--theme-border, #e2e8f0)', padding: '8px 12px', borderRadius: 8, marginBottom: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <Text strong style={{ fontSize: 12 }}>Daily Total Packing Target (Formula-Locked):</Text>
                  <Tag color="cyan" style={{ margin: 0, fontWeight: 800 }}>
                    🔒 125 Base (8h) + OT
                  </Tag>
                </div>
                <div style={{ display: 'flex', gap: 10, fontSize: 11, color: 'var(--theme-text-secondary, #64748b)' }}>
                  <span>🎯 <strong>{formatNumber(targetInCartons, 1)}</strong> Cartons</span>
                  <span>= <strong>{formatNumber(targetInGross, 1)}</strong> Gross</span>
                  <span>= <strong>{formatNumber(targetInPcs, 0)}</strong> PCS</span>
                </div>
              </div>

              {/* Progress Summary Metrics */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                  <Text type="secondary">Packed Today:</Text>
                  <Text strong>{formatNumber(totals.totalPcs, 0)} PCS ({formatNumber(totals.totalGross, 1)} GRS)</Text>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                  <Text type="secondary">Total Cartons:</Text>
                  <Text strong style={{ fontSize: 15, color: '#059669' }}>{formatNumber(totals.totalCartons, 1)} CTN</Text>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, borderTop: '1px dashed #e2e8f0', paddingTop: 6 }}>
                  <Text type="secondary">Remaining to Pack:</Text>
                  <Text strong style={{ color: totals.remainingCartons > 0 ? '#d97706' : '#059669' }}>
                    {formatNumber(totals.remainingCartons, 1)} CTN ({formatNumber(totals.remainingGross, 0)} GRS)
                  </Text>
                </div>

                <div style={{ marginTop: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2, fontSize: 12 }}>
                    <Text type="secondary">Shift Achievement:</Text>
                    <Text strong style={{ color: totals.achievementPct >= 70 ? '#059669' : '#d97706' }}>
                      {totals.achievementPct}%
                    </Text>
                  </div>
                  <Progress
                    percent={totals.achievementPct}
                    status={totals.achievementPct >= 100 ? 'success' : 'active'}
                    strokeColor={{ '0%': '#0284c7', '100%': '#10b981' }}
                  />
                </div>
              </div>
            </Card>
          </Col>
        </Row>

        {/* ── Section C: Inventory & Order Impact (Safety Stock Engine) Cards ── */}
        <Card
          size="small"
          style={{ marginTop: 14, borderRadius: 8, border: '1.5px solid #cbd5e1' }}
          title={
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6, fontSize: 13.5, color: '#1e293b' }}>
                <DatabaseOutlined style={{ color: '#0284c7' }} />
                Inventory & Order Impact (Safety Stock Engine)
              </span>

              <Space>
                <Text type="secondary" style={{ fontSize: 12, fontWeight: 600 }}>Inspect Item:</Text>
                <Select
                  style={{ minWidth: 260 }}
                  value={inspectedItemId || masterItems[0]?.itemId || undefined}
                  onChange={(id) => setInspectedItemId(id)}
                  options={fgItems.map((f) => ({ value: f.id, label: `${f.itemCode} — ${f.name}` }))}
                />
              </Space>
            </div>
          }
        >
          <Row gutter={[12, 12]}>
            <Col xs={24} sm={12} md={6}>
              <div style={{ background: '#f0fdf4', border: '1.5px solid #86efac', borderRadius: 8, padding: '12px 14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <Text type="secondary" style={{ fontSize: 12, fontWeight: 700, color: '#15803d' }}>Current FG Inventory</Text>
                  <Tag color="success" style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>Available</Tag>
                </div>
                <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--theme-heading, var(--theme-text, #f8fafc))' }}>
                  {formatNumber(inventoryImpact.currentFgInventoryPcs, 0)} <span style={{ fontSize: 13, fontWeight: 500 }}>PCS</span>
                </div>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  ≈ {formatNumber(inventoryImpact.currentFgInventoryPcs / conversionFactors.pcsPerGross, 1)} GRS ({formatNumber(inventoryImpact.currentFgInventoryPcs / conversionFactors.pcsPerCarton, 2)} CTN)
                </Text>
              </div>
            </Col>

            <Col xs={24} sm={12} md={6}>
              <div style={{ background: '#eff6ff', border: '1.5px solid #93c5fd', borderRadius: 8, padding: '12px 14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <Text type="secondary" style={{ fontSize: 12, fontWeight: 700, color: '#1d4ed8' }}>Pending Sales Orders</Text>
                  <Tag color="blue" style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>Orders</Tag>
                </div>
                <div style={{ fontSize: 20, fontWeight: 800, color: '#2563eb' }}>
                  {formatNumber(inventoryImpact.pendingSalesOrderDemandPcs, 0)} <span style={{ fontSize: 13, fontWeight: 500 }}>PCS</span>
                </div>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  Open customer order demand waiting for dispatch
                </Text>
              </div>
            </Col>

            <Col xs={24} sm={12} md={6}>
              <div style={{
                background: inventoryImpact.availableAfterOrdersPcs >= 0 ? '#faf5ff' : '#fef2f2',
                border: `1.5px solid ${inventoryImpact.availableAfterOrdersPcs >= 0 ? '#d8b4fe' : '#fca5a5'}`,
                borderRadius: 8, padding: '12px 14px',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <Text type="secondary" style={{ fontSize: 12, fontWeight: 700, color: inventoryImpact.availableAfterOrdersPcs >= 0 ? '#7e22ce' : '#b91c1c' }}>Available for Orders</Text>
                  <Tag color={inventoryImpact.availableAfterOrdersPcs >= 0 ? 'purple' : 'error'} style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>
                    {inventoryImpact.availableAfterOrdersPcs >= 0 ? 'Free Stock' : 'Deficit'}
                  </Tag>
                </div>
                <div style={{ fontSize: 20, fontWeight: 800, color: inventoryImpact.availableAfterOrdersPcs >= 0 ? '#7e22ce' : '#dc2626' }}>
                  {formatNumber(inventoryImpact.availableAfterOrdersPcs, 0)} <span style={{ fontSize: 13, fontWeight: 500 }}>PCS</span>
                </div>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  Physical Inventory − Sales Orders Demand
                </Text>
              </div>
            </Col>

            <Col xs={24} sm={12} md={6}>
              <div style={{
                background: inventoryImpact.safetyStockPositionPcs >= 0 ? '#f0fdf4' : '#fffbeb',
                border: `1.5px solid ${inventoryImpact.safetyStockPositionPcs >= 0 ? '#86efac' : '#fde68a'}`,
                borderRadius: 8, padding: '12px 14px',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <Text type="secondary" style={{ fontSize: 12, fontWeight: 700, color: inventoryImpact.safetyStockPositionPcs >= 0 ? '#15803d' : '#b45309' }}>Safety Stock Position</Text>
                  <Tag color={inventoryImpact.safetyStockPositionPcs >= 0 ? 'success' : 'warning'} style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>
                    {inventoryImpact.safetyStockPositionPcs >= 0 ? 'Surplus' : 'Below Buffer'}
                  </Tag>
                </div>
                <div style={{ fontSize: 20, fontWeight: 800, color: inventoryImpact.safetyStockPositionPcs >= 0 ? '#15803d' : '#b45309' }}>
                  {inventoryImpact.safetyStockPositionPcs >= 0 ? '+' : ''}{formatNumber(inventoryImpact.safetyStockPositionPcs, 0)} <span style={{ fontSize: 13, fontWeight: 500 }}>PCS</span>
                </div>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  Safety Target: <strong>{formatNumber(inventoryImpact.safetyStockPcs, 0)} PCS</strong>
                </Text>
              </div>
            </Col>
          </Row>
        </Card>

        {/* ── Section D: Master-Detail Packing Items & BOM Component Expansion ── */}
        <Card
          size="small"
          bordered={false}
          style={{ marginTop: 14, borderRadius: 8, border: 'none', background: 'var(--theme-card-bg)', boxShadow: 'none' }}
          title={
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6, fontSize: 13.5, color: 'var(--theme-text)' }}>
                <FileTextOutlined style={{ color: 'var(--theme-accent)' }} />
                Packing Items & Quantities (BOM-Based Master-Detail)
              </span>
              <Space wrap>
                <Tag color="blue" style={{ fontSize: 11, fontWeight: 700 }}>1 GROSS = {formatNumber(conversionFactors.pcsPerGross, 0)} PCS</Tag>
                <Tag color="cyan" style={{ fontSize: 11, fontWeight: 700 }}>1 CARTON = {conversionFactors.grossPerCarton} GROSS = {formatNumber(conversionFactors.pcsPerCarton, 0)} PCS</Tag>
                <Button type="primary" size="small" icon={<PlusOutlined />} onClick={handleAddMasterItem} style={{ fontWeight: 700 }}>
                  Add Finished Good Item
                </Button>
              </Space>
            </div>
          }
        >
          <Table
            dataSource={masterItems}
            columns={masterColumns}
            pagination={false}
            size="middle"
            bordered={false}
            rowKey="key"
            scroll={{ x: 'max-content' }}
            expandable={{
              expandedRowRender,
              expandedRowKeys: expandedKeys,
              onExpandedRowsChange: (keys) => setExpandedKeys(keys as string[]),
            }}
          />

          <div style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
            marginTop: 12, paddingTop: 10, borderTop: '1.5px solid var(--theme-border)', flexWrap: 'wrap', gap: 12
          }}>
            <Button icon={<PlusOutlined />} onClick={handleAddMasterItem} style={{ fontWeight: 700 }}>
              + Add Another Finished Good
            </Button>
            <div style={{ fontSize: 13, color: 'var(--theme-text-secondary)' }}>
              Total Cartons: <strong style={{ color: 'var(--hp-value-success)', fontSize: 14 }}>{formatNumber(totals.totalCartons, 1)}</strong> &nbsp;|&nbsp;
              Total Gross: <strong style={{ color: 'var(--hp-value-info)', fontSize: 14 }}>{formatNumber(totals.totalGross, 0)}</strong> &nbsp;|&nbsp;
              Total PCS: <strong style={{ fontSize: 14, color: 'var(--theme-text)' }}>{formatNumber(totals.totalPcs, 0)}</strong>
            </div>
          </div>
        </Card>

        {/* ── Section E: Packing Summary & Submission Card ── */}
        <Card size="small" style={{ marginTop: 14, borderRadius: 8, border: '1.5px solid #cbd5e1' }}>
          <Row gutter={[14, 14]} align="middle">
            <Col xs={24} md={15}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontWeight: 800, fontSize: 14, color: 'var(--theme-heading, var(--theme-text, #f8fafc))' }}>
                  Packing & Inventory Receipt Summary
                </span>
                <Text type="secondary" style={{ fontSize: 12.5 }}>
                  Recording <strong>{totals.totalCartons} Cartons</strong> ({totals.totalGross} Gross / {formatNumber(totals.totalPcs, 0)} PCS) across {masterItems.length} Finished Good item(s).
                </Text>
                <div style={{ marginTop: 4, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <Tag color="cyan" style={{ fontWeight: 700 }}>BOM Components: {totals.totalComponentsCount} Items</Tag>
                  {componentScrap.pcs > 0 && (
                    <Tag color="red" style={{ fontWeight: 700 }}>
                      Component Scrap: {formatNumber(componentScrap.pcs, 0)} PCS ({formatNumber(componentScrap.kg, 3)} KG) added to component consumption · FG output unchanged
                    </Tag>
                  )}
                  {totals.hasMissingBom ? (
                    <Tag color="error" icon={<ExclamationCircleOutlined />} style={{ fontWeight: 700 }}>
                      Action Required: One or more Finished Goods have no active BOM
                    </Tag>
                  ) : totals.hasAnyShortage ? (
                    <Tag color="warning" icon={<WarningFilled />} style={{ fontWeight: 700 }}>
                      Component Shortage Detected in Source Store
                    </Tag>
                  ) : (
                    <Tag color="success" icon={<CheckCircleFilled />} style={{ fontWeight: 700 }}>
                      All BOM Components Available in Stock
                    </Tag>
                  )}
                </div>
              </div>
            </Col>
            <Col xs={24} md={9} style={{ textAlign: 'right' }}>
              <Space wrap>
                <Button onClick={() => navigate('/production/entries')}>
                  Cancel
                </Button>
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  loading={saving}
                  disabled={totals.hasMissingBom}
                  onClick={handleOpenSaveReviewModal}
                  style={{
                    background: totals.hasMissingBom ? undefined : '#059669',
                    borderColor: totals.hasMissingBom ? undefined : '#059669',
                    fontWeight: 800,
                    height: 38,
                    padding: '0 20px',
                  }}
                >
                  Save Packing Production Entry
                </Button>
              </Space>
            </Col>
          </Row>
        </Card>

        {/* ── Section F: Visual Process Flow Cards with Clear Arrows ── */}
        <Card size="small" style={{ marginTop: 14, borderRadius: 8, border: '1.5px solid #cbd5e1' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <span style={{ fontSize: 12.5, fontWeight: 800, color: '#475569' }}>
              Packing Process Flow
            </span>
            <Tag color="blue" style={{ fontSize: 10.5, fontWeight: 700 }}>FG Report Preview (Post-Packing)</Tag>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            {[
              { step: 'STEP 1', title: '1. Production Output', desc: 'Spokes & Nipples in PCS', active: false },
              { step: 'CURRENT STAGE', title: '2. Hand Packing', desc: 'BOM Expansion into Cartons', current: true },
              { step: 'STEP 3', title: '3. FG Inventory', desc: 'FG Receipt IN + Components OUT', active: false },
              { step: 'STEP 4', title: '4. FG Audit Report', desc: 'Safety stock buffer audit', active: false },
              { step: 'STEP 5', title: '5. Sales & Dispatch', desc: 'Carton / Gross fulfillment', active: false },
            ].map((st, i) => (
              <React.Fragment key={st.step}>
                <div style={{
                  flex: 1, minWidth: 150, padding: '10px 12px', borderRadius: 8,
                  background: st.current ? '#f0fdf4' : '#f8fafc',
                  border: st.current ? '2px solid #10b981' : '1.5px solid #cbd5e1',
                  boxShadow: st.current ? '0 2px 6px rgba(16, 185, 129, 0.15)' : 'none',
                }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: st.current ? '#059669' : '#64748b' }}>{st.step}</div>
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--theme-heading, var(--theme-text, #f8fafc))', marginTop: 2 }}>{st.title}</div>
                  <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>{st.desc}</div>
                </div>
                {i < 4 && <div style={{ color: '#0284c7', fontWeight: 900, fontSize: 18, userSelect: 'none' }}>➔</div>}
              </React.Fragment>
            ))}
          </div>
        </Card>

        {/* ── Save Confirmation & Review Modal (3 Action Options) ── */}
        {renderSaveReviewModal()}
        {renderSuccessModal()}
        {renderViewModal()}
        {renderAllocateModal()}
        {renderReassignModal()}
        {renderAddNippleModal()}
      </Form>
    </div>
  );
};

export default HandPackingEntry;
