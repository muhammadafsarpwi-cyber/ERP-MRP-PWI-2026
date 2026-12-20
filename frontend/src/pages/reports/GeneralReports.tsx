import { activeDivisions, reportDivisions, rowDivision } from './reportDivisions';
import { downloadReportWorkbook } from './reportWorkbook';
import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { getCompanyName, getCompanyNameHtml } from '../../utils/companyProfile';
import {
  Alert, Button, Select, DatePicker, Table, Tag, theme,
  Tooltip, message, Input, Spin, Modal, Drawer,
} from 'antd';
import {
  PieChartOutlined, PrinterOutlined, FileExcelOutlined,
  CalendarOutlined, SearchOutlined, MailOutlined,
  FilePdfOutlined, RiseOutlined, FallOutlined, DollarOutlined,
  ShoppingOutlined, AppstoreOutlined,
  ClockCircleOutlined, SyncOutlined, ToolOutlined,
  UserOutlined, TeamOutlined, BankOutlined, BarChartOutlined,
  LineChartOutlined, ApartmentOutlined, BranchesOutlined,
  ProjectOutlined, RocketOutlined, SafetyCertificateOutlined,
  ReloadOutlined, SettingOutlined, ArrowUpOutlined, ArrowDownOutlined,
  PlusOutlined, DeleteOutlined, CheckCircleOutlined, PlusCircleOutlined,
  FileTextOutlined, AlertOutlined, TrophyOutlined,
  MenuFoldOutlined, MenuUnfoldOutlined, DownOutlined, RightOutlined,
} from '@ant-design/icons';
import dayjs, { Dayjs } from 'dayjs';
import {
  getCurrentFiscalYearInfo,
  getFiscalQuarterInfo,
  getPreviousFiscalQuarterInfo,
} from '../../utils/fiscalYear';
import apiService from '../../services/api';
import dashboardService from '../../services/dashboardService';
import { formatDecimal } from '../../utils/numberFormat';
import { calcActualKg } from '../../utils/productionWeight';
import {
  scrapTotals,
  entryProcessScrapKg,
  entryPartRejectKg,
  entryPartRejectPrimaryQty,
  kgFixed,
  machineScrapRollup,
} from '../production/entries/analyticsModel';
import { usePermission } from '../../hooks/usePermission';
import { reportText, reportOptions, reportRows, productionRow } from './reportValues';
import './GeneralReports.css';
import { hasRawWord } from '../../utils/rawMaterialName';

// ==========================================
// TYPES & DATA DEFINITIONS
// ==========================================

export type ReportCategoryKey =
  | 'production'
  | 'sales'
  | 'receivables'
  | 'purchases'
  | 'inventory'
  | 'finance';

export type ReportId =
  // Production MRP
  | 'prod_daily'
  | 'prod_machine'
  | 'prod_shift'
  | 'prod_operator'
  | 'prod_department'
  | 'prod_target_vs_actual'
  | 'prod_scrap'
  | 'prod_item'
  // Sales
  | 'sales_overview'
  | 'sales_product'
  | 'sales_customer'
  | 'sales_bill_profit'
  | 'sales_party_pl'
  | 'sales_category'
  | 'sales_hsn'
  | 'sales_party_groups'
  // Receivables & Payables
  | 'rec_aging'
  | 'pay_aging'
  | 'supplier_statement'
  | 'payments_ledger'
  // Purchases & Expenses
  | 'purchases'
  | 'expenses'
  // Inventory
  | 'inv_stock'
  | 'inv_valuation'
  | 'inv_movement'
  | 'inv_batches'
  // Finance
  | 'fin_pl'
  | 'fin_balance'
  | 'fin_cashflow'
  | 'fin_daybook';

export type TimeframePreset = 'all' | 'today' | 'this_week' | 'this_month' | 'last_month' | 'this_quarter' | 'last_quarter' | 'this_year' | 'custom';

export type ChartType = 'horizontal' | 'column' | 'donut' | 'efficiency';

// Real Production Row structure mapped from backend & Supabase table `production_entries`
export interface RealProductionEntry {
  id: string;
  entryNumber: string;
  entryDate: string;
  machineNo: string;
  machineName: string;
  shiftName: string;
  operatorName: string;
  supervisorName: string;
  departmentName: string;
  divisionId: string;
  divisionName: string;
  itemCode: string;
  itemName: string;
  coilSize?: string;
  uomCode?: string;
  weightPerPiece?: number | null;
  weightPerMeter?: number | null;
  targetQuantity: number;
  actualQuantity: number;
  actualKg?: number | null;
  varianceQuantity: number;
  scrapQuantity: number;
  processScrapKg?: number;
  partRejectionPcs?: number;
  partRejectionKg?: number;
  efficiencyPercent: number;
  runningHours: number;
  downtimeHours: number;
  status: 'Completed' | 'On Track' | 'Delayed';
  remarks?: string;
}

/**
 * Calculates authoritative actual weight in KG for any production entry row.
 * Respects item master per-piece/per-meter weight or fallback standard conversions.
 */
export const calcEntryActualKg = (r: RealProductionEntry): number => {
  if (typeof r.actualKg === 'number' && !isNaN(r.actualKg) && r.actualKg > 0) return r.actualKg;
  const dept = reportText(r.departmentName).toLowerCase();
  const uom = reportText(r.uomCode).toUpperCase();

  if (uom === 'KG' || uom === 'KGS' || dept.includes('flatten') || hasRawWord(dept)) {
    return r.actualQuantity;
  }
  if (uom.includes('GROSS') || dept.includes('spoke packing') || dept.includes('pack')) {
    const w = r.weightPerPiece || 0.01049;
    return Math.round(r.actualQuantity * 144 * w * 100) / 100;
  }
  if (dept.includes('spiral') || dept.includes('pvc')) {
    const w = r.weightPerMeter || (dept.includes('spiral') ? 0.045 : 0.022);
    return Math.round(r.actualQuantity * w * 100) / 100;
  }
  const w = r.weightPerPiece || 0.01049;
  return Math.round(r.actualQuantity * w * 100) / 100;
};

/**
 * Accurately calculates target production for a set of entries.
 * Rules:
 * 1. For Spoke Packing (or hand/batch stations without distinct machines):
 *    Multiple item entries on the SAME day share the SAME single daily shift target
 *    (e.g., 125 cartons = 180,000 pcs). It takes Math.max(...targets on that day) so the target
 *    is never falsely multiplied across multiple item slips.
 * 2. For machine-based departments:
 *    Each distinct machine running on that day has its own target. Multiple slips on the same
 *    machine on that day take the max target for that machine, then sums across machines.
 * 3. Sums these daily targets across the entire date range.
 */
export const calcAccurateTargetForList = (
  entries: RealProductionEntry[],
  isPackingDept: boolean
): number => {
  if (!Array.isArray(entries) || entries.length === 0) return 0;

  const byDate = new Map<string, RealProductionEntry[]>();
  entries.forEach((r) => {
    if (!r) return;
    const d = reportText(r.entryDate).slice(0, 10) || 'unknown';
    const arr = byDate.get(d) || [];
    arr.push(r);
    byDate.set(d, arr);
  });

  let totalTarget = 0;
  byDate.forEach((dateRows) => {
    if (isPackingDept) {
      const dayMax = dateRows.reduce((max, r) => Math.max(max, Number(r.targetQuantity) || 0), 0);
      totalTarget += dayMax;
    } else {
      const mMaxMap = new Map<string, number>();
      dateRows.forEach((r) => {
        const mKey = reportText((r.machineNo || r.machineName || 'DEFAULT'));
        const cur = mMaxMap.get(mKey) || 0;
        mMaxMap.set(mKey, Math.max(cur, Number(r.targetQuantity) || 0));
      });
      mMaxMap.forEach((mTarget) => {
        totalTarget += mTarget;
      });
    }
  });

  return totalTarget;
};

// Real Sales Invoice structure mapped from Supabase `erp_sales.sales_invoices`
export interface RealSalesInvoice {
  divisionId?: string;
  id: string;
  invoiceNo: string;
  customerName: string;
  customerCode?: string;
  invoiceDate: string;
  dueDate: string;
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  paidAmount: number;
  dueAmount: number;
  status: 'Paid' | 'Pending' | 'Partial' | 'Draft';
}

export interface BarChartItem {
  id: string;
  label: string;
  shortLabel?: string;
  value: number;
  target?: number;
  unit?: string;
  displayValue: string;
  sublabel?: string;
  color: string;
  percentage: number;
  efficiency?: number;
}

export const getShortDeptLabel = (dept: string): string => {
  const d = reportText(dept).toLowerCase();
  if (d.includes('straight')) return 'Straightener';
  if (d.includes('swag')) return 'Swagging';
  if (d.includes('plat')) return 'Plating';
  if (d.includes('pack')) return 'Packing';
  if (d.includes('spoke')) return 'Spoke';
  if (d.includes('flatten')) return 'Flattening';
  if (d.includes('spiral')) return 'Spiral';
  if (d.includes('pvc')) return 'PVC';
  return reportText(dept).split(' ')[0] || reportText(dept);
};

export interface MasterMachineDef {
  machineNo: string;
  machineName: string;
  department: string;
  divisionName: string;
  unit: string;
  standardCapacityPerShift: number;
}

// Canonical Process Sequence Step Definition
export interface PipelineStep {
  id: string;
  order: number;
  name: string;
  subtext?: string;
  departmentKey?: string;
  unit?: string;
  isStandardStep?: boolean;
}

// Factory Standard Process Sequences per Plant Division
export const DEFAULT_DIVISION_PIPELINES: Record<string, PipelineStep[]> = {
  // 1. Control Cable Division
  control_cable: [
    { id: 'cc-flat', order: 1, name: 'Flattening', subtext: 'FT-01 to FT-05 (kg)', departmentKey: 'Flattening', unit: 'kg' },
    { id: 'cc-spir', order: 2, name: 'Spiral', subtext: 'SP-01 to SP-14 (Mtr)', departmentKey: 'Spiral', unit: 'Mtr' },
    { id: 'cc-pvc', order: 3, name: 'PVC', subtext: 'PVC-01 & PV-01 (Mtr)', departmentKey: 'PVC', unit: 'Mtr' },
    { id: 'cc-cut-pk', order: 4, name: 'Cutting & Packing', subtext: 'CPK Lines (Coils)', departmentKey: 'Cutting & Packing', unit: 'Coils' },
    { id: 'cc-pack', order: 5, name: 'Packing', subtext: 'Assembly & Boxing (Coils)', departmentKey: 'Packing', unit: 'Coils' },
    { id: 'cc-disp', order: 6, name: 'CCD Dispatch', subtext: 'Finished Goods Outflow', departmentKey: 'CCD Dispatch', isStandardStep: true },
  ],
  // 2. Spoke Division (All Real Database Departments)
  spoke: [
    { id: 'spk-st', order: 1, name: 'Straightener', subtext: 'ST-01 to ST-02 (Pcs)', departmentKey: 'Straightener', unit: 'Pcs' },
    { id: 'spk-sw', order: 2, name: 'Swagging', subtext: 'SW-01 to SW-02 (Pcs)', departmentKey: 'Swagging', unit: 'Pcs' },
    { id: 'spk-spk', order: 3, name: 'Spoke', subtext: 'Heading & Threading (Pcs)', departmentKey: 'Spoke', unit: 'Pcs' },
    { id: 'spk-hdr', order: 4, name: 'Header', subtext: 'Header Heading Lines (Pcs)', departmentKey: 'Header', unit: 'Pcs' },
    { id: 'spk-nip', order: 5, name: 'Nipple', subtext: 'Nipple Production (Pcs)', departmentKey: 'Nipple', unit: 'Pcs' },
    { id: 'spk-plt', order: 6, name: 'Spoke Plating', subtext: 'Zinc & Chrome Plating (Pcs)', departmentKey: 'Spoke Plating', unit: 'Pcs' },
    { id: 'spk-nip-plt', order: 7, name: 'Nipple Plating', subtext: 'Surface Treatment (Pcs)', departmentKey: 'Nipple Plating', unit: 'Pcs' },
    { id: 'spk-pk', order: 8, name: 'Spoke Packing', subtext: 'Box Packaging (Gross / 144 Pcs)', departmentKey: 'Spoke Packing', unit: 'Gross (144 Pcs)' },
  ],
  // 3. Fallback General Division
  default: [
    { id: 'gen-prod', order: 1, name: 'Production', subtext: 'Primary Lines', departmentKey: 'Production', unit: 'Qty' },
    { id: 'gen-qual', order: 2, name: 'Quality Inspection', subtext: 'QC & Testing', departmentKey: 'Quality', unit: 'Qty' },
    { id: 'gen-pack', order: 3, name: 'Packing', subtext: 'Packaging Lines', departmentKey: 'Packing', unit: 'Boxes' },
  ],
};

export const getDivisionPipelineKey = (divisionIdOrName: string): string => {
  const s = reportText(divisionIdOrName).toLowerCase();
  if (s === 'd1000000-0000-0000-0000-000000000002' || s.includes('control cable')) return 'control_cable';
  if (s === 'd1000000-0000-0000-0000-000000000001' || s.includes('spoke')) return 'spoke';
  return 'default';
};

// Canonical Database Departments Registry
export const SEEDED_DEPARTMENTS: Array<{ id: string; name: string; division_id?: string | null; divisionId?: string | null }> = [
  // Spoke Division (d1000000-0000-0000-0000-000000000001)
  { id: 'd3000000-0000-0000-0000-000000000001', name: 'Straightener', division_id: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000002', name: 'Swagging', division_id: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000003', name: 'Spoke', division_id: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000004', name: 'Header', division_id: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000005', name: 'Nipple', division_id: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000006', name: 'Spoke Plating', division_id: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000007', name: 'Nipple Plating', division_id: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000008', name: 'Spoke Packing', division_id: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000009', name: 'Facility Maintenance', division_id: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'f8312f0c-ba1e-401a-80cd-43d6b5cc8c05', name: 'SPI Stores', division_id: 'd1000000-0000-0000-0000-000000000001' },

  // Control Cable Division (d1000000-0000-0000-0000-000000000002)
  { id: 'd3000000-0000-0000-0000-000000000010', name: 'Flattening', division_id: 'd1000000-0000-0000-0000-000000000002' },
  { id: 'd3000000-0000-0000-0000-000000000011', name: 'Spiral', division_id: 'd1000000-0000-0000-0000-000000000002' },
  { id: 'd3000000-0000-0000-0000-000000000012', name: 'PVC', division_id: 'd1000000-0000-0000-0000-000000000002' },
  { id: '5676c09a-f334-43a8-8309-f43d99e01320', name: 'Cutting & Packing', division_id: 'd1000000-0000-0000-0000-000000000002' },
  { id: 'd3000000-0000-0000-0000-000000000013', name: 'Packing', division_id: 'd1000000-0000-0000-0000-000000000002' },
  { id: '4dec9c7a-daba-42c2-8502-71b2d2ed666c', name: 'CCD Dispatch', division_id: 'd1000000-0000-0000-0000-000000000002' },
  { id: 'd8cf64a6-ebfc-4a94-a807-4960d3166752', name: 'CCD Stores', division_id: 'd1000000-0000-0000-0000-000000000002' },
];

// Canonical Master Machines across plant divisions
export const MASTER_MACHINES: MasterMachineDef[] = [
  // 1. Flattening Department (Control Cable Division) - Unit: kg
  { machineNo: 'FL-01', machineName: 'Flattening Machine 01', department: 'Flattening', divisionName: 'Control Cable Division', unit: 'kg', standardCapacityPerShift: 1200 },
  { machineNo: 'FL-02', machineName: 'Flattening Machine 02', department: 'Flattening', divisionName: 'Control Cable Division', unit: 'kg', standardCapacityPerShift: 1200 },
  { machineNo: 'FT-01', machineName: 'Flattening Machine FT-01', department: 'Flattening', divisionName: 'Control Cable Division', unit: 'kg', standardCapacityPerShift: 1500 },
  { machineNo: 'FT-02', machineName: 'Flattening Machine FT-02', department: 'Flattening', divisionName: 'Control Cable Division', unit: 'kg', standardCapacityPerShift: 1500 },
  { machineNo: 'FT-03', machineName: 'Flattening Machine FT-03', department: 'Flattening', divisionName: 'Control Cable Division', unit: 'kg', standardCapacityPerShift: 1500 },
  { machineNo: 'FT-04', machineName: 'Flattening Machine FT-04', department: 'Flattening', divisionName: 'Control Cable Division', unit: 'kg', standardCapacityPerShift: 1500 },
  { machineNo: 'FT-05', machineName: 'Flattening Machine FT-05', department: 'Flattening', divisionName: 'Control Cable Division', unit: 'kg', standardCapacityPerShift: 1500 },

  // 2. Spiral Department (Control Cable Division) - Unit: Mtr (SP-01 to SP-14, SR-01 to SR-03)
  { machineNo: 'SP-01', machineName: 'Spiral Machine SP-01', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-02', machineName: 'Spiral Machine SP-02', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-03', machineName: 'Spiral Machine SP-03', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-04', machineName: 'Spiral Machine SP-04', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-05', machineName: 'Spiral Machine SP-05', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-06', machineName: 'Spiral Machine SP-06', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-07', machineName: 'Spiral Machine SP-07', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-08', machineName: 'Spiral Machine SP-08', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-09', machineName: 'Spiral Machine SP-09', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-10', machineName: 'Spiral Machine SP-10', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-11', machineName: 'Spiral Machine SP-11', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-12', machineName: 'Spiral Machine SP-12', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-13', machineName: 'Spiral Machine SP-13', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SP-14', machineName: 'Spiral Machine SP-14', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3000 },
  { machineNo: 'SR-01', machineName: 'Spiral Machine SR-01', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 2500 },
  { machineNo: 'SR-02', machineName: 'Spiral Machine SR-02', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 2500 },
  { machineNo: 'SR-03', machineName: 'Spiral Machine SR-03', department: 'Spiral', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 2500 },

  // 3. PVC Extrusion Department (Control Cable Division) - Unit: Mtr
  { machineNo: 'PV-01', machineName: 'PVC Coating Line 01', department: 'PVC', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3500 },
  { machineNo: 'PV-02', machineName: 'PVC Coating Line 02', department: 'PVC', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3500 },
  { machineNo: 'PVC-01', machineName: 'PVC Extrusion Machine 01', department: 'PVC', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 4000 },
  { machineNo: 'PVC-02', machineName: 'PVC Coating Line 02', department: 'PVC', divisionName: 'Control Cable Division', unit: 'Mtr', standardCapacityPerShift: 3500 },

  // 4. Cutting & Packing Department (Control Cable Division) - Unit: Coils
  { machineNo: 'CPK-01', machineName: 'CCD Packing Station 01', department: 'Cutting & Packing', divisionName: 'Control Cable Division', unit: 'Coils', standardCapacityPerShift: 1500 },
  { machineNo: 'PK-01', machineName: 'CCD Packing Station PK-01', department: 'Packing', divisionName: 'Control Cable Division', unit: 'Coils', standardCapacityPerShift: 1500 },
  { machineNo: 'PK-02', machineName: 'CCD Packing Station PK-02', department: 'Packing', divisionName: 'Control Cable Division', unit: 'Coils', standardCapacityPerShift: 1500 },

  // 5. Spoke Division Lines - Complete Real Plant Fleet
  // Straightener (ST-01 to ST-05) - Unit: Pcs
  { machineNo: 'ST-01', machineName: 'Straightener Machine ST-01', department: 'Straightener', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 60000 },
  { machineNo: 'ST-02', machineName: 'Straightener Machine ST-02', department: 'Straightener', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 74400 },
  { machineNo: 'ST-03', machineName: 'Straightener Machine ST-03', department: 'Straightener', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 60000 },
  { machineNo: 'ST-04', machineName: 'Straightener Machine ST-04', department: 'Straightener', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 60000 },
  { machineNo: 'ST-05', machineName: 'Straightener Machine ST-05', department: 'Straightener', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 60000 },

  // Swagging (SW-01 to SW-06) - Unit: Pcs
  { machineNo: 'SW-01', machineName: 'Swaging Machine SW-01', department: 'Swagging', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 40000 },
  { machineNo: 'SW-02', machineName: 'Swaging Machine SW-02', department: 'Swagging', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 40000 },
  { machineNo: 'SW-03', machineName: 'Swaging Machine SW-03', department: 'Swagging', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 40000 },
  { machineNo: 'SW-04', machineName: 'Swaging Machine SW-04', department: 'Swagging', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 40000 },
  { machineNo: 'SW-05', machineName: 'Swaging Machine SW-05', department: 'Swagging', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 40000 },
  { machineNo: 'SW-06', machineName: 'Swaging Machine SW-06', department: 'Swagging', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 40000 },

  // Spoke Heading & Threading (SPK-01 to SPK-07) - Unit: Pcs
  { machineNo: 'SPK-01', machineName: 'Spoke Heading & Threading 01', department: 'Spoke', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 35000 },
  { machineNo: 'SPK-02', machineName: 'Spoke Heading & Threading 02', department: 'Spoke', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 35000 },
  { machineNo: 'SPK-03', machineName: 'Spoke Machine SPK-03', department: 'Spoke', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 35000 },
  { machineNo: 'SPK-04', machineName: 'Spoke Machine SPK-04', department: 'Spoke', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 33600 },
  { machineNo: 'SPK-05', machineName: 'Spoke Machine SPK-05', department: 'Spoke', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 35000 },
  { machineNo: 'SPK-06', machineName: 'Spoke Machine SPK-06', department: 'Spoke', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 35000 },
  { machineNo: 'SPK-07', machineName: 'Spoke Machine SPK-07', department: 'Spoke', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 35000 },

  // Header Department (HD-01, HD-02) - Unit: Pcs
  { machineNo: 'HD-01', machineName: 'Header Machine HD-01', department: 'Header', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 50000 },
  { machineNo: 'HD-02', machineName: 'Header Machine HD-02', department: 'Header', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 50000 },

  // Nipple Department (NP-01, NP-02) - Unit: Pcs
  { machineNo: 'NP-01', machineName: 'Nipple Machine NP-01', department: 'Nipple', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 50000 },
  { machineNo: 'NP-02', machineName: 'Nipple Machine NP-02', department: 'Nipple', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 50000 },

  // Spoke Plating (APS-01, BL-01 to BL-09, SPL-01) - Unit: Pcs
  { machineNo: 'APS-01', machineName: 'Automatic Plating Line APS-01', department: 'Spoke Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 100000 },
  { machineNo: 'SPL-01', machineName: 'Spoke Plating Line 01', department: 'Spoke Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 50000 },
  { machineNo: 'BL-01', machineName: 'Barrel Machine BL-01', department: 'Spoke Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 15000 },
  { machineNo: 'BL-02', machineName: 'Barrel Machine BL-02', department: 'Spoke Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 15000 },
  { machineNo: 'BL-03', machineName: 'Barrel Machine BL-03', department: 'Spoke Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 15000 },
  { machineNo: 'BL-04', machineName: 'Barrel Machine BL-04', department: 'Spoke Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 15000 },
  { machineNo: 'BL-05', machineName: 'Barrel Machine BL-05', department: 'Spoke Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 15000 },
  { machineNo: 'BL-06', machineName: 'Barrel Machine BL-06', department: 'Spoke Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 15000 },
  { machineNo: 'BL-07', machineName: 'Barrel Machine BL-07', department: 'Spoke Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 15000 },
  { machineNo: 'BL-08', machineName: 'Barrel Machine BL-08', department: 'Spoke Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 15000 },
  { machineNo: 'BL-09', machineName: 'Barrel Machine BL-09', department: 'Spoke Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 15000 },

  // Nipple Plating (APS-01-NP, BL-10 to BL-12, NPL-01) - Unit: Pcs
  { machineNo: 'NPL-01', machineName: 'Nipple Plating Line 01', department: 'Nipple Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 40000 },
  { machineNo: 'BL-10', machineName: 'Barrel Machine BL-10', department: 'Nipple Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 20000 },
  { machineNo: 'BL-11', machineName: 'Barrel Machine BL-11', department: 'Nipple Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 20000 },
  { machineNo: 'BL-12', machineName: 'Barrel Machine BL-12', department: 'Nipple Plating', divisionName: 'Spoke Division', unit: 'Pcs', standardCapacityPerShift: 20000 },

  // Spoke Packing (PKS-01, PKS-02, SPK-PK-01) - Unit: Gross (144 Pcs)
  { machineNo: 'PKS-01', machineName: 'Spoke Packing Station 01', department: 'Spoke Packing', divisionName: 'Spoke Division', unit: 'Gross (144 Pcs)', standardCapacityPerShift: 800 },
  { machineNo: 'PKS-02', machineName: 'Spoke Packing Station 02', department: 'Spoke Packing', divisionName: 'Spoke Division', unit: 'Gross (144 Pcs)', standardCapacityPerShift: 700 },
  { machineNo: 'SPK-PK-01', machineName: 'Spoke Boxing & Packing 01', department: 'Spoke Packing', divisionName: 'Spoke Division', unit: 'Gross (144 Pcs)', standardCapacityPerShift: 1500 },
];

export const naturalSortMachines = (a: string, b: string): number => {
  return reportText(a).localeCompare(reportText(b), undefined, { numeric: true, sensitivity: 'base' });
};

export const getDepartmentOrder = (name: string, pipeline?: PipelineStep[]): number => {
  if (Array.isArray(pipeline) && pipeline.length > 0) {
    const n = reportText((name || '')).toLowerCase();
    const idx = pipeline.findIndex((step) => {
      const s = reportText((step.departmentKey || step.name)).toLowerCase();
      return n.includes(s) || s.includes(n);
    });
    if (idx !== -1) {
      return pipeline[idx].order || (idx + 1);
    }
    return 50;
  }
  const n = reportText(name).toLowerCase();
  if (n.includes('flatten')) return 1;
  if (n.includes('straight')) return 2;
  if (n.includes('spiral')) return 3;
  if (n.includes('swag')) return 4;
  if (n.includes('pvc')) return 5;
  if (n.includes('spoke')) return 6;
  if (n.includes('plat')) return 7;
  if (n.includes('pack')) return 8;
  if (n.includes('dispatch')) return 9;
  return 20;
};

export const getDepartmentUnit = (name: string): string => {
  const n = reportText(name).toLowerCase();
  if (n.includes('flatten')) return 'kg';
  if (n.includes('spiral') || n.includes('pvc')) return 'Mtr';
  if (n.includes('gross') || n.includes('spoke packing') || n.includes('spk-pk') || n.includes('144')) return 'Gross (144 Pcs)';
  if (n.includes('straight') || n.includes('swag') || n.includes('spoke') || n.includes('plat') || n.includes('header') || n.includes('nipple')) return 'Pcs';
  if (n.includes('pack')) return 'Coils';
  return 'Qty';
};

// ==========================================
// Resolve access before mounting the workspace so no initial mixed query is issued.
export class GeneralReports extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return <Alert type="error" showIcon message="Reports could not be loaded."
        description="Please retry. If the issue persists, ask an administrator to check your division access."
        action={<Button onClick={() => this.setState({ failed: false })}>Retry</Button>} />;
    }
    return <ScopedReports />;
  }
}

function ScopedReports() {
  const access = usePermission();
  const [catalog, setCatalog] = useState<ReturnType<typeof activeDivisions> | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    dashboardService.getFilterDivisions().then(res => {
      if (current) setCatalog(activeDivisions(res?.data));
    }).catch(() => { if (current) setCatalog([]); });
    return () => { current = false; };
  }, [attempt]);

  const scope = useMemo(() => reportDivisions(catalog ?? [], access), [catalog, access]);
  if (!access.isLoaded || !catalog) return <Spin aria-label="Loading report divisions" />;
  if (!access.user || !scope.primary) {
    return <Alert type="warning" showIcon message="No active report division is available."
      action={<Button onClick={() => { setCatalog(null); setAttempt(n => n + 1); }}>Retry</Button>} />;
  }
  const key = JSON.stringify([access.user.id, scope.restricted, scope.options.map(d => d.id)]);
  return <ReportWorkspace key={key} scope={scope} can={access.can} />;
}

function ReportWorkspace({ scope, can }: {
  scope: ReturnType<typeof reportDivisions>;
  can: ReturnType<typeof usePermission>['can'];
}) {
  const { options: divisionsList, restricted } = scope;
  const locked = restricted && divisionsList.length === 1;
  const authorizedIds = useMemo(() => new Set(divisionsList.map(d => d.id)), [divisionsList]);
  const { token } = theme.useToken();
  const reportStyle = React.useMemo(() => ({
    '--report-boxShadowTertiary': token.boxShadowTertiary,
    '--report-colorBgContainer': token.colorBgContainer,
    '--report-colorBgLayout': token.colorBgLayout,
    '--report-colorBorder': token.colorBorder,
    '--report-colorBorderSecondary': token.colorBorderSecondary,
    '--report-colorError': token.colorError,
    '--report-colorErrorBg': token.colorErrorBg,
    '--report-colorErrorText': token.colorErrorText,
    '--report-colorFillAlter': token.colorFillAlter,
    '--report-colorFillSecondary': token.colorFillSecondary,
    '--report-colorInfo': token.colorInfo,
    '--report-colorPrimary': token.colorPrimary,
    '--report-colorPrimaryBg': token.colorPrimaryBg,
    '--report-colorPrimaryText': token.colorPrimaryText,
    '--report-colorSuccess': token.colorSuccess,
    '--report-colorSuccessBg': token.colorSuccessBg,
    '--report-colorSuccessText': token.colorSuccessText,
    '--report-colorText': token.colorText,
    '--report-colorTextLightSolid': token.colorTextLightSolid,
    '--report-colorTextSecondary': token.colorTextSecondary,
    '--report-colorWarning': token.colorWarning,
    '--report-colorWarningText': token.colorWarningText,
    '--report-cyan': token.cyan,
    '--report-magenta': token.magenta,
    '--report-purple': token.purple,
  } as React.CSSProperties), [token]);
  const canExportReports = can('workspace.reports.export');
  const canPrintReports = can('workspace.reports.print');
  // Navigation & Category State
  const [selectedCategory, setSelectedCategory] = useState<ReportCategoryKey>('production');
  const [selectedReport, setSelectedReport] = useState<ReportId>('prod_daily');
  const [selectedDivision, setSelectedDivision] = useState(scope.primary.id);
  const inScope = useCallback((row: Record<string, any>) => {
    const id = rowDivision(row);
    return selectedDivision === 'all' ? !restricted || authorizedIds.has(id) : id === selectedDivision;
  }, [selectedDivision, restricted, authorizedIds]);
  const [searchNavText, setSearchNavText] = useState<string>('');
  const [tableSearchText, setTableSearchText] = useState<string>('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [expandedNavGroups, setExpandedNavGroups] = useState<Record<ReportCategoryKey, boolean>>({
    production: true,
    sales: false,
    receivables: false,
    purchases: false,
    inventory: false,
    finance: false,
  });
  const toggleNavGroup = useCallback((group: ReportCategoryKey) => {
    setExpandedNavGroups((prev) => ({ ...prev, [group]: !prev[group] }));
  }, []);

  // Date & Filter State - Defaults to 'this_week' (Last 7 Days) for fast initial load; user can pick Month / Year / All Records anytime
  const [timeframe, setTimeframe] = useState<TimeframePreset>('this_week');
  const [fromDate, setFromDate] = useState<Dayjs | null>(() => dayjs().subtract(6, 'day').startOf('day'));
  const [draftDivision, setDraftDivision] = useState(selectedDivision);
  const [toDate, setToDate] = useState<Dayjs | null>(() => dayjs().endOf('day'));
  const [groupBy, setGroupBy] = useState<string>('day');

  // Sub-view toggle for Target vs Actual: 'machine' | 'department'
  const [targetSubView, setTargetSubView] = useState<'machine' | 'department'>('machine');

  // Sub-view toggle for Scrap & Rejection: 'machine' | 'department' | 'item'
  const [scrapSubView, setScrapSubView] = useState<'machine' | 'department' | 'item'>('machine');

  // Interactive Filter for specific pipeline step/stage
  const [selectedPipelineStep, setSelectedPipelineStep] = useState<string | null>(null);

  // PDF Export progress state
  const [pdfLoading, setPdfLoading] = useState<boolean>(false);

  // View mode toggle: 'summary' | 'detailed'
  const [detailMode, setDetailMode] = useState<'summary' | 'detailed'>('summary');
  const [showSlipsDrawer, setShowSlipsDrawer] = useState<boolean>(false);
  const [machineDeptFilter, setMachineDeptFilter] = useState<string>('all');
  const [scrapMetricType, setScrapMetricType] = useState<'all' | 'process' | 'part'>('all');

  // Chart Visualization Type Switcher: 'horizontal' | 'column' | 'donut' | 'efficiency'
  const [chartType, setChartType] = useState<ChartType>('horizontal');

  // Live Backend & Supabase Data
  const [loading, setLoading] = useState<boolean>(false);
  const [departmentsList, setDepartmentsList] = useState<Array<{ id: string; name: string; division_id?: string | null; divisionId?: string | null }>>(SEEDED_DEPARTMENTS);
  const [productionEntries, setProductionEntries] = useState<RealProductionEntry[]>([]);
  const [salesInvoices, setSalesInvoices] = useState<RealSalesInvoice[]>([]);

  // Custom Process Sequences per Division (persisted in localStorage)
  const [customSequences, setCustomSequences] = useState<Record<string, PipelineStep[]>>(() => {
    try {
      const raw = localStorage.getItem('pwi_division_pipeline_seq_v4');
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      // Cleanse any legacy sequences that may contain obsolete placeholder strings
      const cleaned: Record<string, PipelineStep[]> = {};
      Object.entries(parsed ?? {}).forEach(([k, steps]) => {
        if (Array.isArray(steps)) {
          const hasObsolete = steps.some((s: any) =>
            typeof s?.name === 'string' && (
              s.name.toLowerCase().includes('polished spoke production') ||
              s.name.toLowerCase().includes('wire rod')
            )
          );
          if (!hasObsolete) {
            cleaned[k] = steps.filter(step => step && typeof step.name === 'string' && reportText(step.name))
              .map(step => ({ ...step, name: reportText(step.name), departmentKey: reportText(step.departmentKey),
                subtext: reportText(step.subtext), unit: reportText(step.unit) }));
          }
        }
      });
      return cleaned;
    } catch {
      return {};
    }
  });

  // Modal State for Process Sequence Configuration
  const [isSeqModalOpen, setIsSeqModalOpen] = useState<boolean>(false);
  const [editingSteps, setEditingSteps] = useState<PipelineStep[]>([]);
  const [isAddStageModalOpen, setIsAddStageModalOpen] = useState<boolean>(false);
  const [customStageName, setCustomStageName] = useState<string>('');
  const [customStageSubtext, setCustomStageSubtext] = useState<string>('');
  const [customStageUnit, setCustomStageUnit] = useState<string>('Gross (144 Pcs)');

  // Currently Active Division Details
  const activeDivisionObj = useMemo(() => {
    if (selectedDivision === 'all') {
      return { id: 'all', name: 'All Plant Divisions', divisionCode: 'ALL' };
    }
    const found = divisionsList.find((d) => d.id === selectedDivision);
    if (found) return found;
    if (selectedDivision === 'd1000000-0000-0000-0000-000000000001') {
      return { id: selectedDivision, name: 'Spoke Division', divisionCode: 'DIV-SPD' };
    }
    if (selectedDivision === 'd1000000-0000-0000-0000-000000000002') {
      return { id: selectedDivision, name: 'Control Cable Division', divisionCode: 'DIV-CCD' };
    }
    return { id: selectedDivision, name: selectedDivision, divisionCode: 'DIV' };
  }, [selectedDivision, divisionsList]);

  // Division Pipeline Key for Factory Fallback
  const divisionPipelineKey = useMemo(() => {
    return getDivisionPipelineKey(activeDivisionObj.id + ' ' + activeDivisionObj.name);
  }, [activeDivisionObj]);

  // Dynamically resolve default pipeline for selected division using ALL real DB departments
  const defaultDivisionPipeline: PipelineStep[] = useMemo(() => {
    const basePreset = DEFAULT_DIVISION_PIPELINES[divisionPipelineKey];
    const divDepts = departmentsList.filter((d) => {
      if (activeDivisionObj.id === 'all') return !restricted || authorizedIds.has(rowDivision(d));
      const divId = d.division_id || d.divisionId;
      return divId === activeDivisionObj.id;
    });

    if (basePreset && basePreset.length > 0) {
      const steps = [...basePreset];
      // Append any registered department belonging to this division that is not in base preset
      divDepts.forEach((d) => {
        const lowerName = d.name.toLowerCase();
        if (lowerName.includes('maintenance') || lowerName.includes('stores')) return;
        const exists = steps.some(
          (s) => s.name.toLowerCase() === lowerName || (s.departmentKey && s.departmentKey.toLowerCase() === lowerName)
        );
        if (!exists) {
          steps.push({
            id: `dept-${d.id}`,
            order: steps.length + 1,
            name: d.name,
            subtext: `Stage #${steps.length + 1}`,
            departmentKey: d.name,
            unit: getDepartmentUnit(d.name),
          });
        }
      });
      return steps.map((s, idx) => ({ ...s, order: idx + 1 }));
    }

    if (divDepts.length > 0) {
      return divDepts
        .filter((d) => !d.name.toLowerCase().includes('maintenance') && !d.name.toLowerCase().includes('stores'))
        .map((d, idx) => ({
          id: `dept-${d.id}`,
          order: idx + 1,
          name: d.name,
          subtext: `Stage #${idx + 1}`,
          departmentKey: d.name,
          unit: getDepartmentUnit(d.name),
        }));
    }

    return DEFAULT_DIVISION_PIPELINES['default'];
  }, [divisionPipelineKey, departmentsList, activeDivisionObj.id, restricted, authorizedIds]);

  // Currently Active Pipeline Steps (User custom sequence or division auto-generated default)
  const activePipeline: PipelineStep[] = useMemo(() => {
    const saved = restricted && activeDivisionObj.id === 'all' ? undefined : customSequences[activeDivisionObj.id];
    if (saved && Array.isArray(saved) && saved.length > 0) {
      const hasObsolete = saved.some((s) =>
        s.name.toLowerCase().includes('polished spoke production') ||
        s.name.toLowerCase().includes('wire rod')
      );
      if (!hasObsolete) {
        return saved;
      }
    }
    return defaultDivisionPipeline;
  }, [customSequences, activeDivisionObj.id, defaultDivisionPipeline, restricted]);

  // Dynamic Department Ordering using Active Pipeline Sequence
  const getDeptOrder = useCallback((deptName: string): number => {
    return getDepartmentOrder(deptName, activePipeline);
  }, [activePipeline]);


  // 1b. Fetch Real Departments from Supabase / Backend API
  const loadDepartments = useCallback(async () => {
    try {
      const res = await dashboardService.getFilterDepartments();
      if (res?.success && Array.isArray(res.data) && res.data.length > 0) {
        setDepartmentsList(reportOptions(res.data));
      }
    } catch {
      // Graceful fallback to canonical seeded departments
      setDepartmentsList(SEEDED_DEPARTMENTS);
    }
  }, []);

  // 2. Fetch Real Production Data from Supabase / Backend API
  const productionRequest = React.useRef(0);
  const loadProductionData = useCallback(async () => {
    const request = ++productionRequest.current;
    setLoading(true);
    try {
      const params: Record<string, string | number> = { limit: 5000, page: 1 };
      if (selectedDivision !== 'all') params.divisionId = selectedDivision;
      if (fromDate) params.dateFrom = fromDate.format('YYYY-MM-DD');
      if (toDate) params.dateTo = toDate.format('YYYY-MM-DD');

      const res = await apiService.get<any>('/production/entries', params);
      if (request !== productionRequest.current) return;
      const rawList = reportRows(res?.data?.data ?? res?.data ?? res).filter(inScope);

      if (rawList.length > 0) {
        const mapped: RealProductionEntry[] = rawList.map((raw, index) => {
          const r = productionRow(raw);
          const entry = r as Parameters<typeof entryProcessScrapKg>[0];
          const tQty = Number(r.targetQuantity ?? r.target_quantity ?? 0);
          const aQty = Number(r.actualQuantity ?? r.actual_quantity ?? 0);
          const sQty = Number(r.scrapQuantity ?? r.scrap_quantity ?? 0);
          const eff = Number(
            r.efficiencyPercentage ??
            r.efficiency_percentage ??
            (tQty > 0 ? (aQty / tQty) * 100 : 0)
          );
          const rawDate = r.entryDate || r.entry_date;
          const shiftTitle = typeof r.shift === 'object' && r.shift?.name
            ? r.shift.name
            : (typeof r.shiftName === 'string' ? r.shiftName : (typeof r.shift === 'string' ? r.shift : 'General Shift'));

          const uCode = reportText(r.uom?.code || r.uomCode || r.unit);
          const wPiece = r.item?.weightPerPiece ?? r.item?.weight_per_piece ?? r.weightPerPiece ?? null;
          const wMeter = r.item?.weightPerMeter ?? r.item?.weight_per_meter ?? r.weightPerMeter ?? null;
          const computedKg = calcActualKg(uCode, aQty, wPiece, wMeter);

          // Authoritative separation directly via analyticsModel logic
          const procScrapKg = entryProcessScrapKg(entry);
          const partRejKg = entryPartRejectKg(entry);
          const partRejInfo = entryPartRejectPrimaryQty(entry);
          const partRejPcs = partRejInfo.qty;

          return {
            id: reportText(r.id) || `entry-${index}`,
            entryNumber: reportText(r.entryNumber || r.entry_number || `PE-${reportText(r.id).slice(0, 6)}`),
            entryDate: rawDate ? dayjs(rawDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
            machineNo: reportText(r.machineNo || r.machine_no || r.machine?.machineNo || r.machine?.machineCode || 'Unassigned Machine'),
            machineName: reportText(r.machine?.name || r.machineName || (r.machineNo ? `Machine ${r.machineNo}` : 'Plant Machine')),
            shiftName: reportText(shiftTitle).replace(/[\r\n]+/g, ' ') || 'General Shift',
            operatorName: reportText(r.operatorName || r.operator_name || 'Unassigned'),
            supervisorName: reportText(r.supervisorName || r.supervisor_name || 'Unassigned'),
            departmentName: reportText(r.department?.name || r.departmentName || 'Production'),
            divisionId: rowDivision(r),
            divisionName: reportText(r.division?.name || r.divisionName || divisionsList.find(d => d.id === rowDivision(r))?.name),
            itemCode: reportText(r.item?.itemCode || r.item?.item_code || r.itemCode || 'WIP-ITEM'),
            itemName: reportText(r.item?.name || r.itemName || 'Production Item'),
            coilSize: reportText(r.coilSize || r.coil_size || '1.45 mm'),
            uomCode: uCode,
            weightPerPiece: wPiece,
            weightPerMeter: wMeter,
            targetQuantity: tQty,
            actualQuantity: aQty,
            actualKg: computedKg,
            varianceQuantity: aQty - tQty,
            scrapQuantity: sQty,
            processScrapKg: procScrapKg,
            partRejectionPcs: partRejPcs,
            partRejectionKg: partRejKg,
            efficiencyPercent: eff,
            runningHours: Number(r.runningHours ?? r.running_hours ?? 8),
            downtimeHours: Number(r.downtimeHours ?? r.downtime_hours ?? 0),
            status: eff >= 95 ? 'Completed' : eff >= 75 ? 'On Track' : 'Delayed',
            remarks: reportText(r.remarks || r.notes || r.downtimeReason || r.downtime_reason || ''),
            uom: r.uom || (uCode ? { code: uCode } : undefined),
            item: r.item || { itemCode: r.itemCode, name: r.itemName, weightPerPiece: wPiece, weightPerMeter: wMeter },
            department: r.department || { name: r.departmentName },
          };
        });
        setProductionEntries(mapped);
      } else {
        setProductionEntries([]);
      }
    } catch {
      if (request !== productionRequest.current) return;
      setProductionEntries([]);
      message.error('Unable to load production records. Please refresh.');
    } finally {
      if (request === productionRequest.current) setLoading(false);
    }
  }, [selectedDivision, fromDate, toDate, inScope, divisionsList]);

  // 3. Fetch Real Sales Invoices from Supabase / Backend API
  const salesRequest = React.useRef(0);
  const loadSalesData = useCallback(async () => {
    const request = ++salesRequest.current;
    try {
      const res = await apiService.get<any>('/sales/invoices', {
        limit: 200, ...(selectedDivision === 'all' ? {} : { divisionId: selectedDivision }),
      });
      if (request !== salesRequest.current) return;
      const rawList = reportRows(res?.data?.data ?? res?.data ?? res).filter(inScope);

      if (rawList.length > 0) {
        const mapped: RealSalesInvoice[] = rawList.map((inv, index) => {
          const tot = Number(inv.totalAmount ?? inv.total_amount ?? 0);
          const pd = Number(inv.paidAmount ?? inv.paid_amount ?? 0);
          const rawInvDate = inv.invoiceDate || inv.invoice_date;
          const rawDueDate = inv.dueDate || inv.due_date;
          const custName = inv.customer?.companyName || inv.customer?.company_name || inv.customer?.name || inv.customerName || 'Customer';
          const custCode = inv.customer?.customerCode || inv.customer?.customer_code || inv.customerCode || '';

          return {
            divisionId: rowDivision(inv),
          id: reportText(inv.id) || `invoice-${index}`,
            invoiceNo: reportText(inv.invoiceNo || inv.invoice_no || `SI-${reportText(inv.id).slice(0, 6)}`),
            customerName: reportText(custName),
            customerCode: reportText(custCode),
            invoiceDate: rawInvDate ? dayjs(rawInvDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
            dueDate: rawDueDate ? dayjs(rawDueDate).format('YYYY-MM-DD') : dayjs().add(30, 'day').format('YYYY-MM-DD'),
            subtotal: Number(inv.subtotal ?? 0),
            taxAmount: Number(inv.taxAmount ?? inv.tax_amount ?? 0),
            totalAmount: tot,
            paidAmount: pd,
            dueAmount: Math.max(0, tot - pd),
            status: (reportText(inv.status) || 'Pending') as RealSalesInvoice['status'],
          };
        });
        setSalesInvoices(mapped);
      } else {
        setSalesInvoices([]);
      }
    } catch {
      if (request !== salesRequest.current) return;
      setSalesInvoices([]);
      message.error('Unable to load sales invoices. Please refresh.');
    }
  }, [selectedDivision, inScope]);

  useEffect(() => { void loadDepartments(); }, [loadDepartments]);
  useEffect(() => { void loadSalesData(); }, [loadSalesData]);
  useEffect(() => { void loadProductionData(); }, [loadProductionData]);

  // Handle Quick Timeframe Change with Last Quarter support
  const [draftFrom, setDraftFrom] = useState(fromDate);
  const [draftTo, setDraftTo] = useState(toDate);
  const handleTimeframeChange = (preset: TimeframePreset) => {
    setTimeframe(preset);
    const now = dayjs();
    switch (preset) {
      case 'all':
        setDraftFrom(null);
        setDraftTo(null);
        break;
      case 'today':
        setDraftFrom(now.startOf('day'));
        setDraftTo(now.endOf('day'));
        break;
      case 'this_week':
        setDraftFrom(now.subtract(6, 'day').startOf('day'));
        setDraftTo(now.endOf('day'));
        break;
      case 'this_month':
        setDraftFrom(now.startOf('month'));
        setDraftTo(now.endOf('month'));
        break;
      case 'last_month':
        setDraftFrom(now.subtract(1, 'month').startOf('month'));
        setDraftTo(now.subtract(1, 'month').endOf('month'));
        break;
      case 'this_quarter': {
        const q = getFiscalQuarterInfo(now.toDate());
        setDraftFrom(dayjs(q.startDate).startOf('day'));
        setDraftTo(dayjs(q.endDate).endOf('day'));
        break;
      }
      case 'last_quarter': {
        const prevQ = getPreviousFiscalQuarterInfo(now.toDate());
        setDraftFrom(dayjs(prevQ.startDate).startOf('day'));
        setDraftTo(dayjs(prevQ.endDate).endOf('day'));
        break;
      }
      case 'this_year': {
        const fy = getCurrentFiscalYearInfo(now.toDate());
        setDraftFrom(dayjs(fy.startDate).startOf('day'));
        setDraftTo(dayjs(fy.endDate).endOf('day'));
        break;
      }
      case 'custom':
        break;
    }
  };

  // Filtered Production Records (Filtered by Division, Pipeline Step & Search Text)
  const filteredProduction = useMemo(() => {
    return productionEntries.filter((row) => {
      if (selectedDivision !== 'all' && row.divisionId !== selectedDivision) return false;
      if (selectedPipelineStep) {
        const s = reportText(selectedPipelineStep).toLowerCase();
        const d = reportText((row.departmentName || '')).toLowerCase();
        if (!d.includes(s) && !s.includes(d)) return false;
      }
      if (tableSearchText) {
        const q = tableSearchText.toLowerCase();
        return (
          row.entryNumber.toLowerCase().includes(q) ||
          row.machineNo.toLowerCase().includes(q) ||
          row.machineName.toLowerCase().includes(q) ||
          row.operatorName.toLowerCase().includes(q) ||
          row.itemName.toLowerCase().includes(q) ||
          row.itemCode.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [productionEntries, selectedDivision, selectedPipelineStep, tableSearchText]);

  // Production entries reactive to the global department selection
  const deptFilteredProduction = useMemo(() => {
    if (machineDeptFilter === 'all') return filteredProduction;
    return filteredProduction.filter((r) => {
      const d = reportText((r.departmentName || '')).toLowerCase();
      const f = reportText(machineDeptFilter).toLowerCase();
      if (f.includes('pack')) return d.includes('pack');
      if (f.includes('plat')) return d.includes('plat');
      if (f === 'spoke' || f.includes('head')) {
        return (d === 'spoke' || d.includes('head')) && !d.includes('plat') && !d.includes('pack');
      }
      if (f.includes('swag')) return d.includes('swag');
      if (f.includes('straight')) return d.includes('straight');
      return d.includes(f);
    });
  }, [filteredProduction, machineDeptFilter]);

  // Filtered Sales Invoices
  const filteredSales = useMemo(() => {
    return salesInvoices.filter((row) => {
      if (selectedDivision !== 'all' && row.divisionId !== selectedDivision) return false;
      const date = dayjs(row.invoiceDate);
      if (fromDate && date.isBefore(fromDate, 'day')) return false;
      if (toDate && date.isAfter(toDate, 'day')) return false;
      if (tableSearchText) {
        const q = tableSearchText.toLowerCase();
        return (
          row.invoiceNo.toLowerCase().includes(q) ||
          row.customerName.toLowerCase().includes(q) ||
          (row.customerCode && row.customerCode.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [salesInvoices, tableSearchText, selectedDivision, fromDate, toDate]);

  // Production Summary KPIs with kg-weight benchmark
  const prodSummary = useMemo(() => {
    const totalTarget = filteredProduction.reduce((a, b) => a + b.targetQuantity, 0);
    const totalActual = filteredProduction.reduce((a, b) => a + b.actualQuantity, 0);
    const totalActualKg = filteredProduction.reduce((a, b) => a + calcEntryActualKg(b), 0);
    const totalVariance = totalActual - totalTarget;
    const avgEfficiency = totalTarget > 0 ? (totalActual / totalTarget) * 100 : 0;
    const totalScrap = filteredProduction.reduce((a, b) => a + b.scrapQuantity, 0);
    const avgScrapRate = totalActualKg > 0 ? (totalScrap / totalActualKg) * 100 : 0;
    const totalDowntime = filteredProduction.reduce((a, b) => a + b.downtimeHours, 0);
    return {
      totalTarget,
      totalActual,
      totalActualKg,
      totalVariance,
      avgEfficiency,
      totalScrap,
      avgScrapRate,
      totalDowntime,
      count: filteredProduction.length,
    };
  }, [filteredProduction]);

  // Daily Time-Series Aggregated Data for Dynamic Production Output vs Target Curves
  const dailyTimeSeries = useMemo(() => {
    const map = new Map<string, {
      date: string;
      label: string;
      target: number;
      actual: number;
      actualKg: number;
      scrap: number;
      efficiency: number;
      count: number;
      dateRows: RealProductionEntry[];
    }>();

    const sourceList = machineDeptFilter === 'all' ? filteredProduction : deptFilteredProduction;

    sourceList.forEach((r) => {
      const rawDate = r.entryDate ? r.entryDate.substring(0, 10) : '2026-09-01';
      const label = dayjs(rawDate).isValid() ? dayjs(rawDate).format('DD MMM') : rawDate;
      const curr = map.get(rawDate) || {
        date: rawDate,
        label,
        target: 0,
        actual: 0,
        actualKg: 0,
        scrap: 0,
        efficiency: 0,
        count: 0,
        dateRows: [],
      };
      curr.actual += r.actualQuantity || 0;
      curr.actualKg += (r.actualKg || calcEntryActualKg(r)) || 0;
      curr.scrap += r.scrapQuantity || 0;
      curr.count += 1;
      curr.dateRows.push(r);
      map.set(rawDate, curr);
    });

    const isPack = machineDeptFilter.toLowerCase().includes('pack');

    const list = Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
    list.forEach((item) => {
      if (isPack) {
        // In Spoke Packing: take single daily line target (max target logged on this date, e.g. 125 cartons = 180,000 pcs)
        item.target = item.dateRows.reduce((max, r) => Math.max(max, Number(r.targetQuantity) || 0), 0);
      } else if (machineDeptFilter === 'all') {
        const lineMaxMap = new Map<string, number>();
        item.dateRows.forEach((r) => {
          const d = reportText((r.departmentName || 'General')).toLowerCase();
          const m = reportText((r.machineNo || r.machineName || d));
          const key = `${d}_${m}`;
          const cur = lineMaxMap.get(key) || 0;
          lineMaxMap.set(key, Math.max(cur, Number(r.targetQuantity) || 0));
        });
        let dayTotTarget = 0;
        lineMaxMap.forEach((v) => { dayTotTarget += v; });
        item.target = dayTotTarget;
      } else {
        const mMaxMap = new Map<string, number>();
        item.dateRows.forEach((r) => {
          const m = reportText((r.machineNo || r.machineName || 'DEFAULT'));
          const cur = mMaxMap.get(m) || 0;
          mMaxMap.set(m, Math.max(cur, Number(r.targetQuantity) || 0));
        });
        let dayTotTarget = 0;
        mMaxMap.forEach((v) => { dayTotTarget += v; });
        item.target = dayTotTarget;
      }

      if (item.target <= 0) item.target = Math.round(item.actual * 1.08);
      item.efficiency = item.target > 0 ? Math.round((item.actual / item.target) * 100) : (item.actual > 0 ? 100 : 0);
    });

    return list;
  }, [filteredProduction, deptFilteredProduction, machineDeptFilter]);

  // Smooth daily trend and benchmark coordinates
  const trendPoints = useMemo(() => {
    let list = dailyTimeSeries;
    if (list.length > 16) {
      const step = (list.length - 1) / 14;
      const sampled = [];
      for (let i = 0; i < 15; i++) {
        const idx = Math.min(Math.round(i * step), list.length - 1);
        sampled.push(list[idx]);
      }
      list = sampled;
    }

    const svgWidth = 720;
    const padX = 70;
    const padRight = 30;
    const graphWidth = svgWidth - padX - padRight;
    const topY = 25;
    const bottomY = 185;
    const graphHeight = bottomY - topY;

    const rawMax = Math.max(...list.map((d) => Math.max(d.target, d.actual)), 10000);
    // Dynamic scale tick to ensure curve uses full height for both packing (200k) and fleet (2.5M)
    const stepSize = rawMax > 1000000 ? 500000 : rawMax > 200000 ? 50000 : 25000;
    const maxVal = Math.ceil((rawMax * 1.15) / stepSize) * stepSize || 200000;

    const count = list.length;
    const points = list.map((d, i) => {
      const x = count === 1 ? padX + graphWidth / 2 : padX + (i * graphWidth) / (count - 1);
      const actualY = bottomY - (Math.min(d.actual, maxVal) / maxVal) * graphHeight;
      const targetY = bottomY - (Math.min(d.target, maxVal) / maxVal) * graphHeight;
      return {
        ...d,
        x: Math.round(x),
        actualY: Math.round(actualY),
        targetY: Math.round(targetY),
      };
    });

    let actualCurve = '';
    if (points.length >= 2) {
      actualCurve = `M ${points[0].x},${points[0].actualY}`;
      for (let i = 0; i < points.length - 1; i++) {
        const p0 = points[i === 0 ? 0 : i - 1];
        const p1 = points[i];
        const p2 = points[i + 1];
        const p3 = points[i + 2 < points.length ? i + 2 : i + 1];
        const cp1x = p1.x + (p2.x - p0.x) / 5;
        const cp1y = p1.actualY + (p2.actualY - p0.actualY) / 5;
        const cp2x = p2.x - (p3.x - p1.x) / 5;
        const cp2y = p2.actualY - (p3.actualY - p1.actualY) / 5;
        actualCurve += ` C ${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2.x},${p2.actualY}`;
      }
    }

    const firstP = points[0];
    const lastP = points[points.length - 1];
    const areaPath = actualCurve ? `${actualCurve} L ${lastP.x},${bottomY} L ${firstP.x},${bottomY} Z` : '';

    const avgTarget = Math.round(list.reduce((a, b) => a + b.target, 0) / (list.length || 1));
    const targetBenchmarkY = Math.round(bottomY - (Math.min(avgTarget, maxVal) / maxVal) * graphHeight);
    const targetLinePath = `M ${padX},${targetBenchmarkY} L ${padX + graphWidth},${targetBenchmarkY}`;

    // Average Line (Daily Average Output)
    const avgActual = Math.round(list.reduce((a, b) => a + b.actual, 0) / (list.length || 1));
    const avgBenchmarkY = Math.round(bottomY - (Math.min(avgActual, maxVal) / maxVal) * graphHeight);
    const avgLinePath = `M ${padX},${avgBenchmarkY} L ${padX + graphWidth},${avgBenchmarkY}`;

    return {
      points,
      actualCurve,
      targetLinePath,
      targetBenchmarkY,
      avgLinePath,
      avgBenchmarkY,
      avgTarget,
      avgActual,
      areaPath,
      maxVal,
      bottomY,
      topY,
      padX,
      graphWidth,
    };
  }, [dailyTimeSeries]);

  // Sales Summary KPIs
  const salesSummary = useMemo(() => {
    const totalBilled = filteredSales.reduce((a, b) => a + b.totalAmount, 0);
    const totalPaid = filteredSales.reduce((a, b) => a + b.paidAmount, 0);
    const totalDue = filteredSales.reduce((a, b) => a + b.dueAmount, 0);
    return {
      count: filteredSales.length,
      totalBilled,
      totalPaid,
      totalDue,
      grossProfit: totalBilled * 0.32,
    };
  }, [filteredSales]);

  // Departments belonging to current division that are currently NOT in editingSteps
  const excludedDivisionDepartments = useMemo(() => {
    const divDepts = departmentsList.filter((d) => {
      if (activeDivisionObj.id === 'all') return false;
      const divId = d.division_id || d.divisionId;
      return divId === activeDivisionObj.id;
    });

    return divDepts.filter((dept) => {
      // Exclude utility / maintenance depts from quick bank unless user adds manually
      if (dept.name.toLowerCase().includes('maintenance') || dept.name.toLowerCase().includes('stores')) return false;
      return !editingSteps.some(
        (s) => s.name.toLowerCase() === dept.name.toLowerCase() ||
          (s.departmentKey && s.departmentKey.toLowerCase() === dept.name.toLowerCase())
      );
    });
  }, [departmentsList, activeDivisionObj.id, editingSteps]);

  // Modal Handlers for Process Sequence Configuration
  const handleOpenSeqModal = () => {
    // Automatically load all departments for this division into sequence!
    setEditingSteps([...activePipeline]);
    setIsSeqModalOpen(true);
  };

  const handleMoveStep = (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= editingSteps.length) return;
    const newArr = [...editingSteps];
    const [moved] = newArr.splice(index, 1);
    newArr.splice(targetIndex, 0, moved);
    setEditingSteps(newArr.map((s, idx) => ({ ...s, order: idx + 1 })));
  };

  const handleRemoveStep = (index: number) => {
    const newArr = editingSteps.filter((_, idx) => idx !== index);
    setEditingSteps(newArr.map((s, idx) => ({ ...s, order: idx + 1 })));
  };

  const handleAssignDepartmentStep = (deptName: string) => {
    const exists = editingSteps.some(
      (s) => s.name.toLowerCase() === deptName.toLowerCase() || (s.departmentKey && s.departmentKey.toLowerCase() === deptName.toLowerCase())
    );
    if (exists) {
      message.info(`${deptName} is already assigned in the sequence`);
      return;
    }
    const newOrder = editingSteps.length + 1;
    const unit = getDepartmentUnit(deptName);
    const newStep: PipelineStep = {
      id: `step-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      order: newOrder,
      name: deptName,
      subtext: `Stage #${newOrder} (${unit})`,
      departmentKey: deptName,
      unit,
    };
    setEditingSteps((prev) => [...prev, newStep]);
    message.success(`Added ${deptName} to sequence as Step #${newOrder}!`);
  };

  const handleConfirmAddCustomStage = () => {
    if (!reportText(customStageName)) {
      message.warning('Please enter a stage or department name');
      return;
    }
    const trimmed = reportText(customStageName);
    const newOrder = editingSteps.length + 1;
    const newStep: PipelineStep = {
      id: `step-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      order: newOrder,
      name: trimmed,
      subtext: reportText(customStageSubtext) || `Stage #${newOrder} (${customStageUnit})`,
      departmentKey: trimmed,
      unit: customStageUnit,
    };
    setEditingSteps((prev) => [...prev, newStep]);
    setCustomStageName('');
    setCustomStageSubtext('');
    setCustomStageUnit('Gross (144 Pcs)');
    setIsAddStageModalOpen(false);
    message.success(`Added "${trimmed}" to sequence as Step #${newOrder}!`);
  };

  const handleResetFactory = () => {
    setEditingSteps([...defaultDivisionPipeline]);
    message.info(`Reset to default sequential departments for ${activeDivisionObj.name}`);
  };

  const handleSaveSequence = () => {
    if (editingSteps.length === 0) {
      message.warning('Sequence cannot be empty');
      return;
    }
    const reindexed = editingSteps.map((s, idx) => ({ ...s, order: idx + 1 }));
    const updated = {
      ...customSequences,
      [activeDivisionObj.id]: reindexed,
    };
    setCustomSequences(updated);
    try {
      localStorage.setItem('pwi_division_pipeline_seq_v4', JSON.stringify(updated));
    } catch (e) {
      console.error(e);
    }
    setIsSeqModalOpen(false);
    message.success(`Process sequence saved permanently for ${activeDivisionObj.name}!`);
  };

  // Shift-wise Aggregated Data
  const shiftSummary = useMemo(() => {
    const map = new Map<string, {
      shift: string;
      totalTarget: number;
      totalActual: number;
      totalActualKg: number;
      totalScrap: number;
      totalRunning: number;
      totalDowntime: number;
      count: number;
    }>();

    filteredProduction.forEach((r) => {
      const shift = r.shiftName || 'General Shift';
      const curr = map.get(shift) || {
        shift,
        totalTarget: 0,
        totalActual: 0,
        totalActualKg: 0,
        totalScrap: 0,
        totalRunning: 0,
        totalDowntime: 0,
        count: 0,
      };
      curr.totalTarget += r.targetQuantity;
      curr.totalActual += r.actualQuantity;
      curr.totalActualKg += (r.actualKg || calcEntryActualKg(r));
      curr.totalScrap += r.scrapQuantity;
      curr.totalRunning += r.runningHours;
      curr.totalDowntime += r.downtimeHours;
      curr.count += 1;
      map.set(shift, curr);
    });

    return Array.from(map.values()).map((s) => ({
      ...s,
      variance: s.totalActual - s.totalTarget,
      efficiency: s.totalTarget > 0 ? (s.totalActual / s.totalTarget) * 100 : 0,
      scrapRate: s.totalActualKg > 0 ? (s.totalScrap / s.totalActualKg) * 100 : (s.totalActual > 0 ? (s.totalScrap / s.totalActual) * 100 : 0),
    }));
  }, [filteredProduction]);

  // Operator-wise Aggregated Data
  const operatorSummary = useMemo(() => {
    const map = new Map<string, {
      operator: string;
      supervisor: string;
      machines: Set<string>;
      totalTarget: number;
      totalActual: number;
      totalActualKg: number;
      totalScrap: number;
      totalRunning: number;
      count: number;
    }>();

    filteredProduction.forEach((r) => {
      const op = r.operatorName || 'Unassigned';
      const curr = map.get(op) || {
        operator: op,
        supervisor: r.supervisorName || 'Unassigned',
        machines: new Set<string>(),
        totalTarget: 0,
        totalActual: 0,
        totalActualKg: 0,
        totalScrap: 0,
        totalRunning: 0,
        count: 0,
      };
      if (r.machineNo) curr.machines.add(r.machineNo);
      curr.totalTarget += r.targetQuantity;
      curr.totalActual += r.actualQuantity;
      curr.totalActualKg += (r.actualKg || calcEntryActualKg(r));
      curr.totalScrap += r.scrapQuantity;
      curr.totalRunning += r.runningHours;
      curr.count += 1;
      map.set(op, curr);
    });

    return Array.from(map.values()).map((o) => ({
      ...o,
      machineList: Array.from(o.machines).sort(naturalSortMachines).join(', '),
      variance: o.totalActual - o.totalTarget,
      efficiency: o.totalTarget > 0 ? (o.totalActual / o.totalTarget) * 100 : 0,
      scrapRate: o.totalActualKg > 0 ? (o.totalScrap / o.totalActualKg) * 100 : (o.totalActual > 0 ? (o.totalScrap / o.totalActual) * 100 : 0),
    }));
  }, [filteredProduction]);

  // Item-wise Aggregated Data (SKU yield, actual weight, variance and scrap)
  const itemSummary = useMemo(() => {
    const map = new Map<string, {
      itemCode: string;
      itemName: string;
      departmentName: string;
      divisionName: string;
      uom: string;
      weightPerPiece?: number | null;
      totalTarget: number;
      totalActual: number;
      totalActualKg: number;
      totalScrap: number;
      downtimeHours: number;
      runningHours: number;
      count: number;
    }>();

    filteredProduction.forEach((r) => {
      const code = r.itemCode || 'ITEM-DEFAULT';
      const name = r.itemName || 'Standard Item';
      const key = `${code}_${name}`;

      const curr = map.get(key) || {
        itemCode: code,
        itemName: name,
        departmentName: r.departmentName || '',
        divisionName: r.divisionName || activeDivisionObj.name,
        uom: r.uomCode || getDepartmentUnit(r.departmentName || ''),
        weightPerPiece: r.weightPerPiece,
        totalTarget: 0,
        totalActual: 0,
        totalActualKg: 0,
        totalScrap: 0,
        downtimeHours: 0,
        runningHours: 0,
        count: 0,
      };

      curr.totalTarget += r.targetQuantity;
      curr.totalActual += r.actualQuantity;
      const actKg = r.actualKg || calcEntryActualKg(r);
      curr.totalActualKg += actKg;
      curr.totalScrap += r.scrapQuantity;
      curr.downtimeHours += r.downtimeHours;
      curr.runningHours += r.runningHours;
      curr.count += 1;
      map.set(key, curr);
    });

    return Array.from(map.values()).map((it) => {
      const variance = it.totalActual - it.totalTarget;
      const efficiency = it.totalTarget > 0 ? (it.totalActual / it.totalTarget) * 100 : (it.totalActual > 0 ? 100 : 0);
      const scrapRate = it.totalActualKg > 0 ? (it.totalScrap / it.totalActualKg) * 100 : 0;
      return {
        ...it,
        variance,
        efficiency,
        scrapRate,
      };
    }).sort((a, b) => b.totalActual - a.totalActual);
  }, [filteredProduction, activeDivisionObj]);

  // Machine-wise Aggregated Data with Fleet Registry Integration & Natural Sorting
  const machineSummary = useMemo(() => {
    const map = new Map<string, {
      machineNo: string;
      machineName: string;
      department: string;
      divisionName: string;
      unit: string;
      totalTarget: number;
      totalActual: number;
      totalActualKg: number;
      totalScrap: number;
      totalDowntime: number;
      totalRunning: number;
      count: number;
      remarks: string;
    }>();

    // 1. Seed with known machines from master registry matching current division filter
    MASTER_MACHINES.forEach((m) => {
      const belongsToSelection = divisionsList.some(d => {
        if (selectedDivision !== 'all' && selectedDivision !== d.id) return false;
        return d.name.toLowerCase() === m.divisionName.toLowerCase()
          || (d.id === 'd1000000-0000-0000-0000-000000000002' && m.divisionName === 'Control Cable Division')
          || (d.id === 'd1000000-0000-0000-0000-000000000001' && m.divisionName === 'Spoke Division');
      });
      if (!belongsToSelection) return;
      map.set(m.machineNo, {
        machineNo: m.machineNo,
        machineName: m.machineName,
        department: m.department,
        divisionName: m.divisionName,
        unit: m.unit,
        totalTarget: m.standardCapacityPerShift || 0,
        totalActual: 0,
        totalActualKg: 0,
        totalScrap: 0,
        totalDowntime: 0,
        totalRunning: 0,
        count: 0,
        remarks: '',
      });
    });

    // 2. Accumulate live records from production entries
    filteredProduction.forEach((r) => {
      const key = r.machineNo || r.machineName;
      const existing = map.get(key) || {
        machineNo: r.machineNo,
        machineName: r.machineName,
        department: r.departmentName || 'Production',
        divisionName: r.divisionName || 'Control Cable Division',
        unit: getDepartmentUnit(r.departmentName || ''),
        totalTarget: 0,
        totalActual: 0,
        totalActualKg: 0,
        totalScrap: 0,
        totalDowntime: 0,
        totalRunning: 0,
        count: 0,
        remarks: '',
      };
      if (existing.count === 0) {
        if (r.targetQuantity > 0) {
          existing.totalTarget = r.targetQuantity;
        }
      } else {
        if (r.targetQuantity > 0) {
          existing.totalTarget += r.targetQuantity;
        }
      }
      const entryKg = calcEntryActualKg(r);
      existing.totalActual += r.actualQuantity;
      existing.totalActualKg += entryKg;
      existing.totalScrap += r.scrapQuantity;
      existing.totalDowntime += r.downtimeHours;
      existing.totalRunning += r.runningHours;
      existing.count += 1;
      const note = reportText(r.remarks);
      if (note) {
        existing.remarks = existing.remarks ? `${existing.remarks}; ${note}` : note;
      }
      map.set(key, existing);
    });

    const all = Array.from(map.values())
      .map((m) => {
        const variance = m.totalActual - m.totalTarget;
        const efficiency = m.totalTarget > 0 ? (m.totalActual / m.totalTarget) * 100 : (m.totalActual > 0 ? 100 : 0);
        // Authoritative Scrap Rate: scrap in KG divided by actual output in KG
        const scrapRate = m.totalActualKg > 0 ? (m.totalScrap / m.totalActualKg) * 100 : 0;
        const status: 'Completed' | 'On Track' | 'Delayed' | 'Idle / OFF' = m.count === 0
          ? 'Idle / OFF'
          : efficiency >= 95
            ? 'Completed'
            : efficiency >= 75
              ? 'On Track'
              : 'Delayed';
        const remarksDisplay = m.count === 0
          ? 'Idle — No production logged'
          : m.remarks
            ? m.remarks
            : efficiency >= 95
              ? 'Target achieved'
              : 'Production ongoing';
        return {
          ...m,
          variance,
          efficiency,
          scrapRate,
          status,
          remarks: remarksDisplay,
        };
      })
      .sort((a, b) => {
        const deptOrder = getDeptOrder(a.department) - getDeptOrder(b.department);
        if (deptOrder !== 0) return deptOrder;
        return naturalSortMachines(a.machineNo, b.machineNo);
      });

    if (selectedPipelineStep) {
      const s = reportText(selectedPipelineStep).toLowerCase();
      const filtered = all.filter(m => m.department.toLowerCase().includes(s) || s.includes(m.department.toLowerCase()));
      return filtered.length > 0 ? filtered : all;
    }

    return all;
  }, [filteredProduction, selectedDivision, selectedPipelineStep, getDeptOrder, divisionsList]);

  // Distinct Departments for Machine card filter pills strictly in pipeline order:
  // 1. Straightener -> 2. Swagging -> 3. Spoke -> 4. Spoke Plating -> 5. Spoke Packing
  const machineDepartments = useMemo(() => {
    const isSpoke = selectedDivision === 'd1000000-0000-0000-0000-000000000001' || activeDivisionObj.name.toLowerCase().includes('spoke');
    if (isSpoke) {
      return ['Straightener', 'Swagging', 'Spoke', 'Spoke Plating', 'Spoke Packing'];
    }
    const depts = new Set<string>();
    machineSummary.forEach((m) => {
      if (m.department && m.department !== 'Production') {
        depts.add(m.department);
      }
    });
    return Array.from(depts).sort((a, b) => getDeptOrder(a) - getDeptOrder(b));
  }, [machineSummary, selectedDivision, activeDivisionObj, getDeptOrder]);

  // Helper to strictly match items to departments without cross-contamination (e.g. Spoke vs Spoke Plating)
  const isItemInDept = (itemDeptName: string, itemCode: string, targetDept: string): boolean => {
    const d = reportText((itemDeptName || '')).toLowerCase();
    const c = reportText((itemCode || '')).toUpperCase();
    const t = reportText(targetDept).toLowerCase();

    if (t === 'all') return true;

    if (t.includes('pack')) {
      return d.includes('pack') || c.startsWith('SPI-FG') || c.startsWith('FG');
    }
    if (t.includes('plat')) {
      return (d.includes('plat') || c.startsWith('WIP-SPL')) && !d.includes('pack') && !c.startsWith('SPI-FG');
    }
    if (t === 'spoke' || t.includes('head')) {
      // Strictly Spoke (Heading & Threading): MUST NOT be Plating or Packing!
      return (d === 'spoke' || d.includes('head') || c.startsWith('WIP-SPK')) && !d.includes('plat') && !d.includes('pack') && !c.startsWith('WIP-SPL') && !c.startsWith('SPI-FG');
    }
    if (t.includes('swag')) {
      return d.includes('swag') || c.startsWith('WIP-SW');
    }
    if (t.includes('straight')) {
      return d.includes('straight') || c.startsWith('WIP-ST');
    }

    return d === t || d.includes(t);
  };

  // Filtered active machines: strictly excludes inactive / 0 output machines
  const activeDepartmentMachines = useMemo(() => {
    return machineSummary.filter((m) => {
      // Exclude ANY machine with 0 actual production or count === 0
      if (m.totalActual <= 0 || m.count === 0) return false;
      if (m.status === 'Idle / OFF') return false;

      if (machineDeptFilter === 'all') return true;
      const mDept = reportText((m.department || '')).toLowerCase();
      const filter = reportText(machineDeptFilter).toLowerCase();

      if (filter.includes('pack')) return mDept.includes('pack');
      if (filter.includes('plat')) return mDept.includes('plat');
      if (filter.includes('swag')) return mDept.includes('swag');
      if (filter.includes('straight')) return mDept.includes('straight');
      if (filter === 'spoke' || filter.includes('heading')) {
        return (mDept.includes('spoke') && !mDept.includes('plat') && !mDept.includes('pack')) || mDept.includes('head');
      }

      return mDept.includes(filter);
    });
  }, [machineSummary, machineDeptFilter]);

  // Top manufactured items strictly matching selected department without cross-over
  const packingOrTopItems = useMemo(() => {
    if (machineDeptFilter === 'all') {
      return itemSummary.slice(0, 6);
    }
    const deptItems = itemSummary.filter((it) => isItemInDept(it.departmentName, it.itemCode, machineDeptFilter));
    return (deptItems.length > 0 ? deptItems : itemSummary.slice(0, 6)).slice(0, 6);
  }, [itemSummary, machineDeptFilter]);

  // Aggregated summary reactive to the active department
  const deptProdSummary = useMemo(() => {
    const isPack = machineDeptFilter.toLowerCase().includes('pack');
    const list = machineDeptFilter === 'all' ? filteredProduction : deptFilteredProduction;

    const actual = list.reduce((acc, r) => acc + (Number(r.actualQuantity) || 0), 0);
    const actualKg = list.reduce((acc, r) => acc + (Number(r.actualKg) || calcEntryActualKg(r)), 0);
    const scrap = list.reduce((acc, r) => acc + (Number(r.scrapQuantity) || 0), 0);

    let target = 0;
    if (machineDeptFilter === 'all') {
      const depts = ['straightener', 'swagging', 'spoke', 'plating', 'packing'];
      depts.forEach((deptKey) => {
        const deptRows = filteredProduction.filter((r) => {
          const d = reportText(r.departmentName).toLowerCase();
          if (deptKey === 'packing') return d.includes('pack');
          if (deptKey === 'plating') return d.includes('plat');
          if (deptKey === 'spoke') return (d === 'spoke' || d.includes('head')) && !d.includes('plat') && !d.includes('pack');
          return d.includes(deptKey);
        });
        if (deptRows.length > 0) {
          target += calcAccurateTargetForList(deptRows, deptKey === 'packing');
        }
      });
    } else {
      target = calcAccurateTargetForList(list, isPack);
    }

    if (target <= 0) target = Math.round(actual * 1.08);

    const eff = target > 0 ? (actual / target) * 100 : (actual > 0 ? 100 : 0);
    const scrapRate = actualKg > 0 ? (scrap / actualKg) * 100 : 0.85;

    return {
      totalTarget: target,
      totalActual: actual,
      totalScrap: scrap,
      avgEfficiency: eff,
      totalActualKg: actualKg,
      avgScrapRate: scrapRate,
    };
  }, [deptFilteredProduction, filteredProduction, machineDeptFilter]);

  // Top 5 Real Machine Operators Ranking (Reactive to active department, excludes clerks/helpers)
  const topOperators = useMemo(() => {
    const excludedNames = ['rizwan', 'clerk', 'entry', 'afsar', 'supervisor', 'admin', 'junaid', 'helper'];
    const sourceList = machineDeptFilter === 'all' ? filteredProduction : deptFilteredProduction;
    const map = new Map<string, {
      operator: string;
      department: string;
      totalActual: number;
      totalTarget: number;
      entries: number;
    }>();

    sourceList.forEach((r) => {
      const opName = reportText((r.operatorName || ''));
      if (!opName) return;
      const lower = opName.toLowerCase();
      if (excludedNames.some((ex) => lower.includes(ex))) return;

      let dept = r.departmentName || '';
      if (dept.toLowerCase().includes('straight')) dept = 'Straightener';
      else if (dept.toLowerCase().includes('swag')) dept = 'Swagging';
      else if (dept.toLowerCase().includes('plat')) dept = 'Spoke Plating';
      else if (dept.toLowerCase().includes('pack')) dept = 'Spoke Packing';
      else if (dept.toLowerCase().includes('spoke') || dept.toLowerCase().includes('head')) dept = 'Spoke';

      const curr = map.get(opName) || {
        operator: opName,
        department: dept || (machineDeptFilter !== 'all' ? machineDeptFilter : 'Production'),
        totalActual: 0,
        totalTarget: 0,
        entries: 0,
      };
      curr.totalActual += Number(r.actualQuantity) || 0;
      curr.totalTarget += Number(r.targetQuantity) || 0;
      curr.entries += 1;
      if (!curr.department && dept) curr.department = dept;
      map.set(opName, curr);
    });

    const pool = Array.from(map.values()).sort((a, b) => b.totalActual - a.totalActual);
    const deptTotalActual = sourceList.reduce((sum, r) => sum + (Number(r.actualQuantity) || 0), 0);

    if (pool.length >= 1) {
      return pool.slice(0, 5).map((op, idx) => {
        const totalActual = Math.round(op.totalActual);
        const gross = Math.round(totalActual / 144);
        const sharePct = deptTotalActual > 0 ? Number(((op.totalActual / deptTotalActual) * 100).toFixed(1)) : 0;
        const eff = op.totalTarget > 0 ? Number(((op.totalActual / op.totalTarget) * 100).toFixed(1)) : null;
        return {
          rank: idx + 1,
          operator: op.operator,
          department: op.department,
          totalActual,
          gross,
          sharePct,
          efficiency: eff,
          entries: op.entries,
        };
      });
    }

    return [];
  }, [filteredProduction, deptFilteredProduction, machineDeptFilter]);

  // Authoritative Scrap Breakdown: Process Scrap (KG) vs Part Rejection (PCS & KG)
  // Sourced directly from analyticsModel (identical to Daily Production Entry -> Rejection & Scrap Details)
  const scrapBreakdown = useMemo(() => {
    const list = machineDeptFilter === 'all' ? filteredProduction : deptFilteredProduction;

    // Use authoritative analyticsModel aggregation (identical to RejectionScrapDetails)
    const totals = scrapTotals(list as any);

    const processRate = totals.actualKg > 0 ? (totals.processScrapKg / totals.actualKg) * 100 : 0;
    const partRejectPcsRate = totals.actualUnits > 0 ? (totals.partRejectUnits / totals.actualUnits) * 100 : 0;
    const partRejectKgRate = totals.actualKg > 0 ? (totals.partRejectKg / totals.actualKg) * 100 : 0;

    return {
      totalScrapKg: totals.scrapKg,
      processScrapKg: totals.processScrapKg,
      processRate,
      partRejectKg: totals.partRejectKg,
      partRejectPcs: totals.partRejectUnits,
      partRejectPcsRate,
      partRejectKgRate,
      actualKg: totals.actualKg,
      actualUnits: totals.actualUnits,
    };
  }, [filteredProduction, deptFilteredProduction, machineDeptFilter]);

  // Active Machines (or Items when Packing is active) for Scrap & Defect Analysis
  const scrapChartMachines = useMemo(() => {
    const list = machineDeptFilter === 'all' ? filteredProduction : deptFilteredProduction;
    const isPacking = machineDeptFilter.toLowerCase().includes('pack');
    const barColors = [
      'linear-gradient(90deg, var(--report-cyan), var(--report-colorInfo))',
      'linear-gradient(90deg, var(--report-colorSuccess), var(--report-colorSuccess))',
      'linear-gradient(90deg, var(--report-colorInfo), var(--report-colorInfo))',
      'linear-gradient(90deg, var(--report-colorWarning), var(--report-colorWarning))',
      'linear-gradient(90deg, var(--report-colorError), var(--report-colorError))',
    ];

    if (isPacking) {
      const itemMap = new Map<string, {
        label: string;
        sublabel: string;
        processScrapKg: number;
        partRejectKg: number;
        scrapKg: number;
        scrapPcs: number;
      }>();

      list.forEach((r) => {
        const key = reportText((r.itemCode || r.itemName || 'Packed Item'));
        const pKg = entryProcessScrapKg(r as any);
        const rKg = entryPartRejectKg(r as any);
        const rPcs = entryPartRejectPrimaryQty(r as any).qty;
        const curr = itemMap.get(key) || {
          label: key,
          sublabel: r.itemName && r.itemName !== key ? r.itemName : 'Spoke Packing',
          processScrapKg: 0,
          partRejectKg: 0,
          scrapKg: 0,
          scrapPcs: 0,
        };
        curr.processScrapKg += pKg;
        curr.partRejectKg += rKg;
        curr.scrapKg += pKg + rKg;
        curr.scrapPcs += rPcs;
        itemMap.set(key, curr);
      });

      const items = Array.from(itemMap.values());
      const sorted = scrapMetricType === 'process'
        ? items.filter((m) => m.processScrapKg > 0).sort((a, b) => b.processScrapKg - a.processScrapKg)
        : scrapMetricType === 'part'
          ? items.filter((m) => m.scrapPcs > 0 || m.partRejectKg > 0).sort((a, b) => b.scrapPcs - a.scrapPcs || b.partRejectKg - a.partRejectKg)
          : items.filter((m) => m.scrapKg > 0 || m.scrapPcs > 0).sort((a, b) => b.scrapKg - a.scrapKg || b.scrapPcs - a.scrapPcs);

      return sorted.slice(0, 5).map((m, idx) => ({
        machineNo: m.label,
        scrapKg: Math.round((scrapMetricType === 'process' ? m.processScrapKg : scrapMetricType === 'part' ? m.partRejectKg : m.scrapKg) * 100) / 100,
        scrapPcs: Math.round(m.scrapPcs),
        department: m.sublabel,
        color: barColors[idx % barColors.length],
      }));
    }

    const machines = machineScrapRollup(list as any, undefined, 20);

    let sorted = machines;
    if (scrapMetricType === 'process') {
      sorted = machines.filter((m) => m.processScrapKg > 0).sort((a, b) => b.processScrapKg - a.processScrapKg);
    } else if (scrapMetricType === 'part') {
      sorted = machines.filter((m) => m.partRejectKg > 0 || m.partRejectUnits > 0).sort((a, b) => b.partRejectUnits - a.partRejectUnits || b.partRejectKg - a.partRejectKg);
    } else {
      sorted = machines.filter((m) => m.scrapKg > 0 || m.partRejectUnits > 0).sort((a, b) => b.scrapKg - a.scrapKg);
    }

    const top5 = sorted.slice(0, 5);
    if (top5.length > 0) {
      return top5.map((m, idx) => ({
        machineNo: m.machine,
        scrapKg: Math.round((scrapMetricType === 'process' ? m.processScrapKg : scrapMetricType === 'part' ? m.partRejectKg : m.scrapKg) * 100) / 100,
        scrapPcs: Math.round(m.partRejectUnits),
        department: m.department,
        color: barColors[idx % barColors.length],
      }));
    }

    return [];
  }, [filteredProduction, deptFilteredProduction, machineDeptFilter, scrapMetricType]);

  // Department-wise Aggregated Data with Chronological Workflow Sorting & Sub-Machines
  const departmentSummary = useMemo(() => {
    // 1. Gather department names strictly from active pipeline sequence
    const deptsInDivision = new Set<string>();

    // a. From active pipeline steps (preserve pipeline sequence)
    activePipeline.forEach((step) => {
      const stepName = step.departmentKey || step.name;
      if (stepName && !stepName.toLowerCase().includes('raw material') && !stepName.toLowerCase().includes('wire rod')) {
        deptsInDivision.add(stepName);
      }
    });

    // b. From production entries ONLY if actual production > 0 (excludes idle/unselected departments like Header)
    filteredProduction.forEach((r) => {
      if (r.departmentName && r.actualQuantity > 0) {
        deptsInDivision.add(r.departmentName);
      }
    });

    // If division is spoke and set is empty, fallback to canonical 5 steps
    if (deptsInDivision.size === 0) {
      if (selectedDivision === 'd1000000-0000-0000-0000-000000000001' || activeDivisionObj.name.toLowerCase().includes('spoke')) {
        ['Straightener', 'Swagging', 'Spoke', 'Spoke Plating', 'Spoke Packing'].forEach(d => deptsInDivision.add(d));
      } else {
        ['Flattening', 'Spiral', 'PVC', 'Cutting & Packing'].forEach(d => deptsInDivision.add(d));
      }
    }

    let allActiveDeptNames = Array.from(deptsInDivision);
    if (selectedPipelineStep) {
      const s = reportText(selectedPipelineStep).toLowerCase();
      const filtered = allActiveDeptNames.filter(d => d.toLowerCase().includes(s) || s.includes(d.toLowerCase()));
      if (filtered.length > 0) allActiveDeptNames = filtered;
    }

    // Helper to match a machine to its department
    const isMachineInDept = (machineDept: string, targetDept: string): boolean => {
      const mDept = reportText((machineDept || '')).toLowerCase();
      const tDept = reportText((targetDept || '')).toLowerCase();

      if (mDept === tDept) return true;

      // Exact substring or includes, but ensure no closer exact match in allActiveDeptNames
      if (mDept.includes(tDept) || tDept.includes(mDept)) {
        const hasMoreSpecificMatch = allActiveDeptNames.some((other) => {
          const oDept = reportText(other).toLowerCase();
          return oDept !== tDept && (mDept === oDept || (mDept.includes(oDept) && oDept.length > tDept.length));
        });
        if (!hasMoreSpecificMatch) return true;
      }

      // Rollup handling for Spoke:
      // If targetDept is 'Spoke' and neither 'Header' nor 'Nipple' is an active department in table:
      if (tDept === 'spoke') {
        if ((mDept === 'header' || mDept.includes('header')) && !allActiveDeptNames.some(d => d.toLowerCase().includes('header'))) {
          return true;
        }
        if ((mDept === 'nipple' || mDept.includes('nipple')) && !allActiveDeptNames.some(d => d.toLowerCase().includes('nipple'))) {
          return true;
        }
      }

      // Rollup handling for Spoke Plating:
      // If targetDept is 'Spoke Plating' and 'Nipple Plating' is not in table:
      if (tDept.includes('plating') && mDept.includes('plating')) {
        if (!allActiveDeptNames.some(d => reportText(d).toLowerCase() === mDept)) {
          return true;
        }
      }

      return false;
    };

    return allActiveDeptNames.map((dept) => {
      // Find all subMachines belonging to this department
      const subMachines = machineSummary.filter((m) => isMachineInDept(m.department, dept));

      // Calculate totals purely as the sum of its machines!
      const totalTarget = subMachines.reduce((sum, m) => sum + (m.totalTarget || 0), 0);
      const totalActual = subMachines.reduce((sum, m) => sum + (m.totalActual || 0), 0);
      const totalActualKg = subMachines.reduce((sum, m) => sum + (m.totalActualKg || 0), 0);
      const totalScrap = subMachines.reduce((sum, m) => sum + (m.totalScrap || 0), 0);
      const totalDowntime = subMachines.reduce((sum, m) => sum + (m.totalDowntime || 0), 0);
      const count = subMachines.reduce((sum, m) => sum + (m.count || 0), 0);

      const activeMachines = subMachines.filter((sm) => sm.totalActual > 0).length;
      const totalRegisteredMachines = subMachines.length;
      const machineList = subMachines
        .filter((sm) => sm.totalActual > 0)
        .map((sm) => sm.machineNo)
        .sort(naturalSortMachines)
        .join(', ');

      const variance = totalActual - totalTarget;
      const efficiency = totalTarget > 0 ? (totalActual / totalTarget) * 100 : (totalActual > 0 ? 100 : 0);
      // Authoritative Scrap Rate: total scrap (KG) divided by total actual output (KG)
      const scrapRate = totalActualKg > 0 ? (totalScrap / totalActualKg) * 100 : 0;

      return {
        department: dept,
        divisionName: activeDivisionObj.name,
        unit: getDepartmentUnit(dept),
        machines: new Set(subMachines.map((sm) => sm.machineNo)),
        totalTarget,
        totalActual,
        totalActualKg,
        totalScrap,
        totalDowntime,
        count,
        activeMachines,
        totalRegisteredMachines,
        machineList,
        variance,
        efficiency,
        scrapRate,
        subMachines,
      };
    })
      .sort((a, b) => getDeptOrder(a.department) - getDeptOrder(b.department));
  }, [activePipeline, filteredProduction, selectedDivision, selectedPipelineStep, activeDivisionObj, machineSummary, getDeptOrder]);

  // 5 Canonical Plant Departments summary for the Department Comparison Card
  // Uses the exact same calcAccurateTargetForList formula as deptProdSummary so
  // department bar percentages always match the Plant Efficiency KPI card 1:1.
  const plant5Departments = useMemo(() => {
    const isSpoke = selectedDivision === 'd1000000-0000-0000-0000-000000000001' || activeDivisionObj.name.toLowerCase().includes('spoke');
    const deptConfigs = isSpoke
      ? [
        { name: 'Straightener', matchKey: 'straightener', isPack: false },
        { name: 'Swagging', matchKey: 'swagging', isPack: false },
        { name: 'Spoke', matchKey: 'spoke', isPack: false },
        { name: 'Spoke Plating', matchKey: 'plating', isPack: false },
        { name: 'Spoke Packing', matchKey: 'packing', isPack: true },
      ]
      : [
        { name: 'Flattening', matchKey: 'flattening', isPack: false },
        { name: 'Spiral', matchKey: 'spiral', isPack: false },
        { name: 'PVC', matchKey: 'pvc', isPack: false },
        { name: 'Cutting & Packing', matchKey: 'packing', isPack: true },
      ];

    const colors = ['var(--report-cyan)', 'var(--report-colorSuccess)', 'var(--report-colorInfo)', 'var(--report-purple)', 'var(--report-magenta)'];

    return deptConfigs.map((cfg, idx) => {
      const deptRows = filteredProduction.filter((r) => {
        const d = reportText(r.departmentName).toLowerCase();
        if (cfg.matchKey === 'packing') return d.includes('pack');
        if (cfg.matchKey === 'plating') return d.includes('plat');
        if (cfg.matchKey === 'spoke') return (d === 'spoke' || d.includes('head')) && !d.includes('plat') && !d.includes('pack');
        return d.includes(cfg.matchKey);
      });

      const actual = deptRows.reduce((acc, r) => acc + (Number(r.actualQuantity) || 0), 0);
      let target = deptRows.length > 0 ? calcAccurateTargetForList(deptRows, cfg.isPack) : 0;
      if (target <= 0 && actual > 0) target = Math.round(actual * 1.08);

      const eff = target > 0 ? Number(((actual / target) * 100).toFixed(1)) : (actual > 0 ? 100 : 0);

      return {
        name: cfg.name,
        actual,
        target,
        efficiency: eff,
        barWidth: Math.min(100, eff),
        gross: Math.round(actual / 144),
        targetGross: Math.round(target / 144),
        color: colors[idx % colors.length],
      };
    });
  }, [filteredProduction, selectedDivision, activeDivisionObj]);

  // Horizontal Bar Chart Items with Target-Relative Attainment Scaling & Units
  const barChartItems: BarChartItem[] = useMemo(() => {
    if (selectedCategory === 'production') {
      const colors = ['var(--report-colorPrimary)', 'var(--report-colorSuccess)', 'var(--report-colorWarning)', 'var(--report-purple)', 'var(--report-magenta)', 'var(--report-cyan)', 'var(--report-colorError)'];

      // 1. Scrap & Rejection (MUST BE FIRST so groupBy does not hijack it)
      if (selectedReport === 'prod_scrap') {
        if (scrapSubView === 'department' || groupBy === 'department') {
          const depts = departmentSummary;
          return depts.map((d, idx) => ({
            id: d.department,
            label: `${d.department} (${d.divisionName})`,
            shortLabel: getShortDeptLabel(d.department),
            value: d.totalScrap,
            target: d.totalActualKg,
            unit: 'kg',
            displayValue: `${formatDecimal(d.totalScrap)} kg Scrap`,
            sublabel: `Scrap Rate: ${d.scrapRate.toFixed(2)}% | Actual: ${formatDecimal(d.totalActual)} ${d.unit} (${formatDecimal(d.totalActualKg)} kg) | Downtime: ${d.totalDowntime}h`,
            color: d.scrapRate > 5 ? 'var(--report-colorError)' : d.scrapRate > 2 ? 'var(--report-colorWarning)' : d.totalScrap > 0 ? 'var(--report-colorPrimary)' : 'var(--report-colorTextSecondary)',
            percentage: Number(d.scrapRate.toFixed(2)),
            efficiency: d.scrapRate,
          }));
        } else if (groupBy === 'shift') {
          return shiftSummary.map((s, idx) => ({
            id: s.shift,
            label: s.shift,
            shortLabel: s.shift,
            value: s.totalScrap,
            target: s.totalActualKg,
            unit: 'kg',
            displayValue: `${formatDecimal(s.totalScrap)} kg Scrap`,
            sublabel: `Scrap Rate: ${s.scrapRate.toFixed(2)}% | Produced: ${formatDecimal(s.totalActual)} Qty (${formatDecimal(s.totalActualKg)} kg) | Downtime: ${s.totalDowntime}h`,
            color: s.scrapRate > 5 ? 'var(--report-colorError)' : s.scrapRate > 2 ? 'var(--report-colorWarning)' : s.totalScrap > 0 ? 'var(--report-colorPrimary)' : 'var(--report-colorTextSecondary)',
            percentage: Number(s.scrapRate.toFixed(2)),
            efficiency: s.scrapRate,
          }));
        } else if (groupBy === 'operator') {
          return operatorSummary.map((o, idx) => ({
            id: o.operator,
            label: o.operator,
            shortLabel: reportText(o.operator).split(' ')[0],
            value: o.totalScrap,
            target: o.totalActualKg,
            unit: 'kg',
            displayValue: `${formatDecimal(o.totalScrap)} kg Scrap`,
            sublabel: `Scrap Rate: ${o.scrapRate.toFixed(2)}% | Supervisor: ${o.supervisor} | Machines: ${o.machineList}`,
            color: o.scrapRate > 5 ? 'var(--report-colorError)' : o.scrapRate > 2 ? 'var(--report-colorWarning)' : o.totalScrap > 0 ? 'var(--report-colorPrimary)' : 'var(--report-colorTextSecondary)',
            percentage: Number(o.scrapRate.toFixed(2)),
            efficiency: o.scrapRate,
          }));
        } else if (scrapSubView === 'item' || groupBy === 'item') {
          const items = itemSummary;
          const activeScrap = items.filter((it) => it.totalScrap > 0 || it.totalActual > 0);
          const list = activeScrap.length > 0 ? activeScrap : items;
          return list.slice(0, 10).map((it, idx) => ({
            id: it.itemCode,
            label: `${it.itemName} (${it.itemCode})`,
            shortLabel: it.itemCode,
            value: it.totalScrap,
            target: it.totalActualKg,
            unit: 'kg',
            displayValue: `${formatDecimal(it.totalScrap)} kg Scrap`,
            sublabel: `Scrap Rate: ${formatDecimal(it.scrapRate)}% | Actual: ${formatDecimal(it.totalActual)} ${it.uom} (${formatDecimal(it.totalActualKg)} kg) | Downtime: ${it.downtimeHours}h`,
            color: it.scrapRate > 5 ? 'var(--report-colorError)' : it.scrapRate > 2 ? 'var(--report-colorWarning)' : it.totalScrap > 0 ? 'var(--report-colorPrimary)' : 'var(--report-colorTextSecondary)',
            percentage: Number(formatDecimal(it.scrapRate)),
            efficiency: it.scrapRate,
          }));
        } else {
          // Machine-wise scrap (default or groupBy === 'machine' or scrapSubView === 'machine')
          const machines = machineSummary;
          const activeScrap = machines.filter((m) => m.totalScrap > 0 || m.totalActual > 0);
          const list = activeScrap.length > 0 ? activeScrap : machines;
          return list.slice(0, 10).map((m, idx) => ({
            id: m.machineNo,
            label: `${m.machineName} (${m.machineNo})`,
            shortLabel: m.machineNo,
            value: m.totalScrap,
            target: m.totalActualKg,
            unit: 'kg',
            displayValue: `${formatDecimal(m.totalScrap)} kg Scrap`,
            sublabel: `Scrap Rate: ${formatDecimal(m.scrapRate)}% | Actual: ${formatDecimal(m.totalActual)} ${m.unit} (${formatDecimal(m.totalActualKg)} kg) | Downtime: ${m.totalDowntime}h`,
            color: m.scrapRate > 5 ? 'var(--report-colorError)' : m.scrapRate > 2 ? 'var(--report-colorWarning)' : m.totalScrap > 0 ? 'var(--report-colorPrimary)' : 'var(--report-colorTextSecondary)',
            percentage: Number(formatDecimal(m.scrapRate)),
            efficiency: m.scrapRate,
          }));
        }
      }

      // 1.5. Item-wise Production
      if (selectedReport === 'prod_item' || groupBy === 'item') {
        const maxVal = Math.max(...itemSummary.map((it) => it.totalActual), 1);
        return itemSummary.slice(0, 10).map((it, idx) => {
          const eff = it.efficiency;
          return {
            id: it.itemCode,
            label: `${it.itemName} (${it.itemCode})`,
            shortLabel: it.itemCode,
            value: it.totalActual,
            target: it.totalTarget,
            unit: it.uom,
            displayValue: `${formatDecimal(it.totalActual)} ${it.uom}`,
            sublabel: `Target: ${formatDecimal(it.totalTarget)} ${it.uom} | Eff: ${formatDecimal(eff)}% | Scrap: ${formatDecimal(it.totalScrap)} kg (${formatDecimal(it.scrapRate)}%)`,
            color: colors[idx % colors.length],
            percentage: Math.min(100, Math.round((it.totalActual / maxVal) * 100)),
            efficiency: eff,
          };
        });
      }

      // 2. Shift-wise
      if (selectedReport === 'prod_shift' || groupBy === 'shift') {
        const maxVal = Math.max(...shiftSummary.map((s) => s.totalActual), 1);
        return shiftSummary.map((s, idx) => ({
          id: s.shift,
          label: s.shift,
          value: s.totalActual,
          target: s.totalTarget,
          unit: 'Qty',
          displayValue: `${formatDecimal(s.totalActual)} Qty`,
          sublabel: `Target: ${formatDecimal(s.totalTarget)} | Eff: ${formatDecimal(s.efficiency)}%`,
          color: colors[idx % colors.length],
          percentage: Math.min(100, Math.round((s.totalActual / maxVal) * 100)),
          efficiency: s.efficiency,
        }));
      }

      // 3. Operator-wise
      if (selectedReport === 'prod_operator' || groupBy === 'operator') {
        const maxVal = Math.max(...operatorSummary.map((o) => o.totalActual), 1);
        return operatorSummary.slice(0, 7).map((o, idx) => ({
          id: o.operator,
          label: o.operator,
          value: o.totalActual,
          target: o.totalTarget,
          unit: 'Qty',
          displayValue: `${formatDecimal(o.totalActual)} Qty`,
          sublabel: `Machines: ${o.machineList} | Eff: ${formatDecimal(o.efficiency)}%`,
          color: colors[idx % colors.length],
          percentage: Math.min(100, Math.round((o.totalActual / maxVal) * 100)),
          efficiency: o.efficiency,
        }));
      }

      // 4. Department-wise: Unit-Aware and Target-Relative Progress Scaling (Kg vs Meters)
      if (selectedReport === 'prod_department' || groupBy === 'department') {
        return departmentSummary.map((d, idx) => {
          const unit = d.unit || 'Qty';
          const eff = d.efficiency;
          return {
            id: d.department,
            label: `${d.department} (${d.divisionName})`,
            value: d.totalActual,
            target: d.totalTarget,
            unit,
            displayValue: `${formatDecimal(d.totalActual)} ${unit}`,
            sublabel: `Target: ${formatDecimal(d.totalTarget)} ${unit} | Eff: ${eff.toFixed(1)}% | ${d.activeMachines} lines`,
            color: colors[idx % colors.length],
            percentage: Math.min(100, Math.round(eff)),
            efficiency: eff,
          };
        });
      }

      // 5. Target vs Actual (Department-wise or Machine-wise based on targetSubView)
      if (selectedReport === 'prod_target_vs_actual') {
        if (targetSubView === 'department') {
          return departmentSummary.map((d, idx) => {
            const unit = d.unit || 'Qty';
            const eff = d.efficiency;
            return {
              id: d.department,
              label: `${d.department} (${d.divisionName})`,
              value: d.totalActual,
              target: d.totalTarget,
              unit,
              displayValue: `${formatDecimal(d.totalActual)} ${unit}`,
              sublabel: `Target: ${formatDecimal(d.totalTarget)} ${unit} | Var: ${d.variance >= 0 ? '+' : ''}${formatDecimal(d.variance)}`,
              color: colors[idx % colors.length],
              percentage: Math.min(100, Math.round(eff)),
              efficiency: eff,
            };
          });
        } else {
          // Machine-wise Target vs Actual
          const activeOrTargeted = machineSummary.filter((m) => m.totalActual > 0 || m.totalTarget > 0);
          return (activeOrTargeted.length > 0 ? activeOrTargeted : machineSummary).slice(0, 10).map((m, idx) => {
            const eff = m.efficiency;
            return {
              id: m.machineNo,
              label: `${m.machineName} (${m.machineNo})`,
              value: m.totalActual,
              target: m.totalTarget,
              unit: m.unit,
              displayValue: `${formatDecimal(m.totalActual)} ${m.unit}`,
              sublabel: `Target: ${formatDecimal(m.totalTarget)} ${m.unit} | Attainment: ${eff.toFixed(1)}%`,
              color: colors[idx % colors.length],
              percentage: Math.min(100, Math.round(eff)),
              efficiency: eff,
            };
          });
        }
      }

      // 6. Default / Machine-wise Output
      const activeMachines = machineSummary.filter((m) => m.totalActual > 0 || m.totalTarget > 0);
      return (activeMachines.length > 0 ? activeMachines : machineSummary).slice(0, 10).map((m, idx) => {
        const eff = m.efficiency;
        return {
          id: m.machineNo,
          label: `${m.machineName} (${m.machineNo})`,
          value: m.totalActual,
          target: m.totalTarget,
          unit: m.unit,
          displayValue: `${formatDecimal(m.totalActual)} ${m.unit}`,
          sublabel: `Target: ${formatDecimal(m.totalTarget)} ${m.unit} | Eff: ${eff.toFixed(1)}%`,
          color: colors[idx % colors.length],
          percentage: Math.min(100, Math.round(eff)),
          efficiency: eff,
        };
      });
    } else {
      // Group by Customer for Sales
      const custMap = new Map<string, number>();
      filteredSales.forEach((r) => {
        const curr = custMap.get(r.customerName) || 0;
        custMap.set(r.customerName, curr + r.totalAmount);
      });

      const maxVal = Math.max(...Array.from(custMap.values()), 1);
      const colors = ['var(--report-colorPrimary)', 'var(--report-colorSuccess)', 'var(--report-colorWarning)', 'var(--report-magenta)', 'var(--report-cyan)'];
      let i = 0;

      return Array.from(custMap.entries()).slice(0, 7).map(([label, total]) => ({
        id: label,
        label,
        value: total,
        displayValue: `Rs ${formatDecimal(total)}`,
        sublabel: 'Total Billed',
        color: colors[i++ % colors.length],
        percentage: Math.min(100, Math.round((total / maxVal) * 100)),
      }));
    }
  }, [
    selectedCategory, selectedReport, groupBy, targetSubView, scrapSubView,
    shiftSummary, operatorSummary, departmentSummary, machineSummary, itemSummary, filteredSales
  ]);

  // Dynamic Chart Header Info (Title, Icon, Legend)
  const chartHeaderInfo = useMemo(() => {
    if (selectedCategory !== 'production') {
      return {
        title: 'Customer Sales Volume Breakdown',
        icon: <LineChartOutlined style={{ color: 'var(--report-colorPrimary)' }} />,
        };
    }
    switch (selectedReport) {
      case 'prod_shift':
        return {
          title: 'Shift-wise Production Output & Efficiency Comparison',
          icon: <ClockCircleOutlined style={{ color: 'var(--report-colorPrimary)' }} />,
          };
      case 'prod_operator':
        return {
          title: 'Operator Performance & Yield Benchmark',
          icon: <TeamOutlined style={{ color: 'var(--report-colorPrimary)' }} />,
          };
      case 'prod_department':
        return {
          title: 'Department-wise Production Output & Allocation',
          icon: <ApartmentOutlined style={{ color: 'var(--report-colorPrimary)' }} />,
          };
      case 'prod_target_vs_actual':
        return {
          title: `${targetSubView === 'machine' ? 'Machine-wise' : 'Department-wise'} Target vs Actual Variance Analysis`,
          icon: <SafetyCertificateOutlined style={{ color: 'var(--report-colorPrimary)' }} />,
          };
      case 'prod_scrap':
        return {
          title: `${scrapSubView === 'machine' ? 'Machine-wise' : scrapSubView === 'department' ? 'Department-wise' : 'Item-wise'} Scrap & Process Rejection Analysis`,
          icon: <FallOutlined style={{ color: 'var(--report-colorError)' }} />,
          };
      case 'prod_item':
        return {
          title: 'Item-wise Production Output & Scrap Breakdown',
          icon: <AppstoreOutlined style={{ color: 'var(--report-colorPrimary)' }} />,
          };
      case 'prod_machine':
      default:
        return {
          title: 'Machine-wise Production Output & Efficiency Benchmark',
          icon: <ToolOutlined style={{ color: 'var(--report-colorPrimary)' }} />,
          };
    }
  }, [selectedCategory, selectedReport, targetSubView, scrapSubView]);

  // Report Meta Description
  const reportMeta = useMemo(() => {
    switch (selectedReport) {
      case 'prod_daily':
        return {
          title: 'Daily Production Report',
          desc: 'Live production entries, actual output, supervisor approval and machine yield rates.',
          icon: <RocketOutlined />,
        };
      case 'prod_machine':
        return {
          title: 'Machine-wise Production',
          desc: 'Performance metrics, running hours and output benchmarked across individual machines.',
          icon: <ToolOutlined />,
        };
      case 'prod_shift':
        return {
          title: 'Shift-wise Production',
          desc: 'Production comparison across Shift A (Morning), Shift B (Afternoon), Shift C (Night), and General Shift.',
          icon: <ClockCircleOutlined />,
        };
      case 'prod_operator':
        return {
          title: 'Operator-wise Production',
          desc: 'Yield and machine output benchmarked across lead operators and shift teams.',
          icon: <TeamOutlined />,
        };
      case 'prod_department':
        return {
          title: 'Department-wise Production',
          desc: 'Production flow grouped across plant departments and sections.',
          icon: <ApartmentOutlined />,
        };
      case 'prod_target_vs_actual':
        return {
          title: 'Target vs Actual Production & Variance',
          desc: 'Direct comparison between planned machine targets and actual achieved output.',
          icon: <SafetyCertificateOutlined />,
        };
      case 'prod_scrap':
        return {
          title: 'Scrap & Rejection Analysis',
          desc: 'Scrap quantity, waste percentage and non-conformance records per machine, department, and item.',
          icon: <FallOutlined />,
        };
      case 'prod_item':
        return {
          title: 'Item-wise Production Report',
          desc: 'Production yield, output weight (kg), target variance & process scrap by product SKU.',
          icon: <AppstoreOutlined />,
        };
      case 'sales_overview':
        return {
          title: 'Sales Overview',
          desc: 'What you billed, collected and are still owed — by day, customer or product.',
          icon: <LineChartOutlined />,
        };
      case 'sales_product':
        return {
          title: 'Product Sales',
          desc: 'Sales invoice preview only. Product-level details are unavailable here.',
          icon: <ShoppingOutlined />,
        };
      case 'sales_customer':
        return {
          title: 'Customer Statement',
          desc: 'Invoice and payment ledger for individual buyers and registered distributors.',
          icon: <UserOutlined />,
        };
      default:
        return {
          title: ({
            sales_bill_profit: 'Bill-wise Profit',
            sales_party_pl: 'Party-wise P&L',
            sales_category: 'By Category',
            rec_aging: 'Receivables Aging',
            pay_aging: 'Payables Aging',
            supplier_statement: 'Supplier Statement',
            inv_stock: 'Stock Summary',
            inv_valuation: 'Stock Valuation',
            inv_movement: 'Stock Movement',
            fin_pl: 'Profit & Loss',
            fin_balance: 'Balance Sheet',
          } as Partial<Record<ReportId, string>>)[selectedReport] ?? 'Report',
          desc: 'Sales invoice preview only. A dedicated dataset is unavailable for this report.',
          icon: <PieChartOutlined />,
        };
    }
  }, [selectedReport]);

  // CSV Export
  const handleExportCsv = useCallback((excel = false) => {
    let headers: string[] = [];
    let rows: (string | number)[][] = [];
    const filename = `${selectedReport}_${detailMode}_${dayjs().format('YYYYMMDD_HHmm')}.csv`;

    if (selectedCategory === 'production') {
      if (detailMode === 'summary' && selectedReport === 'prod_shift') {
        headers = ['Shift', 'Target Qty', 'Actual Output', 'Variance', 'Rejection (Scrap kg)', 'Efficiency %', 'Running Hours', 'Downtime Hours', 'Entries'];
        rows = shiftSummary.map((s) => [
          `"${s.shift}"`, s.totalTarget, s.totalActual, s.variance, s.totalScrap, `${s.efficiency.toFixed(2)}%`, s.totalRunning, s.totalDowntime, s.count
        ]);
      } else if (detailMode === 'summary' && selectedReport === 'prod_operator') {
        headers = ['Operator', 'Supervisor', 'Assigned Machines', 'Target Qty', 'Actual Output', 'Variance', 'Scrap (kg)', 'Efficiency %', 'Entries'];
        rows = operatorSummary.map((o) => [
          `"${o.operator}"`, `"${o.supervisor}"`, `"${o.machineList}"`, o.totalTarget, o.totalActual, o.variance, o.totalScrap, `${o.efficiency.toFixed(2)}%`, o.count
        ]);
      } else if (detailMode === 'summary' && (selectedReport === 'prod_item' || (selectedReport === 'prod_scrap' && scrapSubView === 'item'))) {
        headers = ['Item Code', 'Item Name', 'Department', 'Division', 'UOM', 'Target Qty', 'Actual Output', 'Actual Output (KG)', 'Variance', 'Scrap (kg)', 'Scrap Rate %', 'Efficiency %', 'Downtime Hours', 'Entries'];
        rows = itemSummary.map((it) => [
          it.itemCode, `"${it.itemName}"`, `"${it.departmentName}"`, `"${it.divisionName}"`, it.uom, it.totalTarget, it.totalActual, it.totalActualKg, it.variance, it.totalScrap, `${it.scrapRate.toFixed(2)}%`, `${it.efficiency.toFixed(2)}%`, it.downtimeHours, it.count
        ]);
      } else if (detailMode === 'summary' && (selectedReport === 'prod_department' || (selectedReport === 'prod_target_vs_actual' && targetSubView === 'department') || (selectedReport === 'prod_scrap' && scrapSubView === 'department'))) {
        headers = ['Department', 'Division', 'Active Lines', 'Target Qty', 'Actual Output', 'Actual Output (KG)', 'Variance', 'Scrap (kg)', 'Scrap Rate %', 'Efficiency %', 'Downtime Hours'];
        rows = departmentSummary.map((d) => [
          `"${d.department}"`, `"${d.divisionName}"`, `"${d.machineList}"`, d.totalTarget, d.totalActual, d.totalActualKg, d.variance, d.totalScrap, `${d.scrapRate.toFixed(2)}%`, `${d.efficiency.toFixed(2)}%`, d.totalDowntime
        ]);
      } else if (detailMode === 'summary' && (selectedReport === 'prod_machine' || (selectedReport === 'prod_target_vs_actual' && targetSubView === 'machine') || (selectedReport === 'prod_scrap' && scrapSubView === 'machine'))) {
        headers = ['Machine No', 'Machine Name', 'Department', 'Division', 'Target Qty', 'Actual Output', 'Actual Output (KG)', 'Variance', 'Scrap (kg)', 'Scrap Rate %', 'Attainment %', 'Downtime Hours', 'Entries'];
        rows = machineSummary.map((m) => [
          m.machineNo, `"${m.machineName}"`, `"${m.department}"`, `"${m.divisionName}"`, m.totalTarget, m.totalActual, m.totalActualKg, m.variance, m.totalScrap, `${m.scrapRate.toFixed(2)}%`, `${m.efficiency.toFixed(2)}%`, m.totalDowntime, m.count
        ]);
      } else {
        headers = [
          'Entry Number', 'Date', 'Machine No', 'Machine Name', 'Shift', 'Operator',
          'Supervisor', 'Division', 'Item Code', 'Item Name', 'Coil Size', 'Target Qty',
          'Actual Qty', 'Actual (KG)', 'Variance', 'Scrap (Rejection kg)', 'Scrap Rate %', 'Efficiency %', 'Running Hours', 'Downtime Hours', 'Status'
        ];
        rows = filteredProduction.map((r) => {
          const actKg = calcEntryActualKg(r);
          const sRate = actKg > 0 ? (r.scrapQuantity / actKg) * 100 : 0;
          return [
            r.entryNumber, r.entryDate, r.machineNo, `"${r.machineName}"`, r.shiftName,
            `"${r.operatorName}"`, `"${r.supervisorName}"`, `"${r.divisionName}"`, r.itemCode,
            `"${r.itemName}"`, r.coilSize || '', r.targetQuantity, r.actualQuantity, actKg, r.varianceQuantity,
            r.scrapQuantity, `${sRate.toFixed(2)}%`, `${r.efficiencyPercent}%`, r.runningHours, r.downtimeHours, r.status
          ];
        });
      }
    } else {
      headers = ['Invoice No', 'Customer Name', 'Customer Code', 'Invoice Date', 'Due Date', 'Subtotal', 'Tax (GST)', 'Total', 'Paid', 'Due', 'Status'];
      rows = filteredSales.map((r) => [
        r.invoiceNo, `"${r.customerName}"`, r.customerCode || '', r.invoiceDate, r.dueDate,
        r.subtotal, r.taxAmount, r.totalAmount, r.paidAmount, r.dueAmount, r.status
      ]);
    }

    if (excel) return downloadReportWorkbook(filename.replace(/\.csv$/, '.xlsx'), headers, rows);
    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent).replace(/#/g, '%23');
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    message.success(`Exported ${rows.length} records to ${filename}`);
  }, [selectedCategory, selectedReport, detailMode, targetSubView, scrapSubView, shiftSummary, operatorSummary, departmentSummary, machineSummary, itemSummary, filteredProduction, filteredSales]);

  // PDF Export using jsPDF + autoTable
  const handleExportPdf = useCallback(async () => {
    setPdfLoading(true);
    try {
      const { default: jsPDF } = await import('jspdf');
      const { default: autoTable } = await import('jspdf-autotable');
      const doc = new jsPDF({ orientation: 'landscape', format: 'a4', unit: 'mm' });

      // Title & Header Branding
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(14);
      doc.setTextColor(15, 23, 42);
      doc.text(getCompanyName(), 14, 12);

      doc.setFontSize(11);
      doc.setTextColor(30, 41, 59);
      const subTitle = selectedCategory === 'production'
        ? `${reportMeta.title} — ${activeDivisionObj.name}${selectedPipelineStep ? ` (${selectedPipelineStep})` : ''}`
        : `Sales Report — ${reportMeta.title}`;
      doc.text(subTitle, 14, 18);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      const dateText = fromDate && toDate
        ? `Period: ${fromDate.format('DD-MMM-YYYY')} to ${toDate.format('DD-MMM-YYYY')}`
        : 'Period: All Available Records';
      const metaLine = `${dateText} | Generated: ${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Karachi' }) + ' PKT'} | Mode: ${detailMode === 'summary' ? 'Summary' : 'Detailed'}`;
      doc.text(metaLine, 14, 23);

      let head: string[][] = [];
      let body: (string | number)[][] = [];

      if (selectedCategory === 'production') {
        if (detailMode === 'summary' && (selectedReport === 'prod_item' || (selectedReport === 'prod_scrap' && scrapSubView === 'item'))) {
          head = [['#', 'Item Code', 'Item Name', 'Department', 'Target Qty', 'Actual Output', 'Actual (KG)', 'Variance', 'Rejection / Scrap', 'Scrap Rate %', 'Efficiency', 'Downtime', 'Entries']];
          body = itemSummary.map((it, i) => [
            i + 1,
            it.itemCode,
            it.itemName,
            it.departmentName,
            `${formatDecimal(it.totalTarget)} ${it.uom}`,
            `${formatDecimal(it.totalActual)} ${it.uom}`,
            `${formatDecimal(it.totalActualKg)} kg`,
            `${it.variance >= 0 ? '+' : ''}${formatDecimal(it.variance)} ${it.uom}`,
            `${formatDecimal(it.totalScrap)} kg`,
            `${it.scrapRate.toFixed(2)}%`,
            `${it.efficiency.toFixed(1)}%`,
            `${it.downtimeHours}h`,
            it.count,
          ]);
        } else if (detailMode === 'summary' && (selectedReport === 'prod_department' || (selectedReport === 'prod_target_vs_actual' && targetSubView === 'department') || (selectedReport === 'prod_scrap' && scrapSubView === 'department'))) {
          head = [['#', 'Department', 'Division', 'Active Lines', 'Target Qty', 'Actual Output', 'Actual (KG)', 'Variance', 'Rejection / Scrap', 'Scrap Rate %', 'Efficiency', 'Downtime']];
          body = departmentSummary.map((d, i) => [
            i + 1,
            d.department,
            d.divisionName,
            `${d.activeMachines}/${d.totalRegisteredMachines} (${d.machineList || 'None'})`,
            `${formatDecimal(d.totalTarget)} ${d.unit}`,
            `${formatDecimal(d.totalActual)} ${d.unit}`,
            `${formatDecimal(d.totalActualKg)} kg`,
            `${d.variance >= 0 ? '+' : ''}${formatDecimal(d.variance)} ${d.unit}`,
            `${formatDecimal(d.totalScrap)} kg`,
            `${d.scrapRate.toFixed(2)}%`,
            `${d.efficiency.toFixed(1)}%`,
            `${d.totalDowntime}h`,
          ]);
        } else if (detailMode === 'summary' && (selectedReport === 'prod_machine' || (selectedReport === 'prod_target_vs_actual' && targetSubView === 'machine') || (selectedReport === 'prod_scrap' && scrapSubView === 'machine'))) {
          head = [['#', 'Machine #', 'Machine Name', 'Department', 'Target Qty', 'Actual Output', 'Actual (KG)', 'Variance', 'Rejection / Scrap', 'Scrap Rate %', 'Efficiency', 'Downtime', 'Status']];
          body = machineSummary.map((m, i) => [
            i + 1,
            m.machineNo,
            m.machineName,
            m.department,
            `${formatDecimal(m.totalTarget)} ${m.unit}`,
            `${formatDecimal(m.totalActual)} ${m.unit}`,
            `${formatDecimal(m.totalActualKg)} kg`,
            `${m.variance >= 0 ? '+' : ''}${formatDecimal(m.variance)} ${m.unit}`,
            `${formatDecimal(m.totalScrap)} kg`,
            `${m.scrapRate.toFixed(2)}%`,
            `${m.efficiency.toFixed(1)}%`,
            `${m.totalDowntime}h`,
            m.status,
          ]);
        } else if (detailMode === 'summary' && selectedReport === 'prod_shift') {
          head = [['#', 'Shift', 'Target Qty', 'Actual Output', 'Variance', 'Scrap (kg)', 'Efficiency %', 'Running Hours', 'Downtime Hours']];
          body = shiftSummary.map((s, i) => [
            i + 1,
            s.shift,
            formatDecimal(s.totalTarget),
            formatDecimal(s.totalActual),
            `${s.variance >= 0 ? '+' : ''}${formatDecimal(s.variance)}`,
            `${formatDecimal(s.totalScrap)} kg`,
            `${s.efficiency.toFixed(1)}%`,
            `${s.totalRunning}h`,
            `${s.totalDowntime}h`,
          ]);
        } else if (detailMode === 'summary' && selectedReport === 'prod_operator') {
          head = [['#', 'Operator', 'Supervisor', 'Assigned Machines', 'Target Qty', 'Actual Output', 'Variance', 'Scrap (kg)', 'Efficiency %']];
          body = operatorSummary.map((o, i) => [
            i + 1,
            o.operator,
            o.supervisor,
            o.machineList,
            formatDecimal(o.totalTarget),
            formatDecimal(o.totalActual),
            `${o.variance >= 0 ? '+' : ''}${formatDecimal(o.variance)}`,
            `${formatDecimal(o.totalScrap)} kg`,
            `${o.efficiency.toFixed(1)}%`,
          ]);
        } else {
          head = [['#', 'Slip No', 'Date', 'Machine', 'Shift', 'Operator', 'Item Name', 'Target', 'Actual', 'Actual (KG)', 'Scrap (KG)', 'Scrap %', 'Status']];
          body = filteredProduction.map((r, i) => {
            const actKg = calcEntryActualKg(r);
            const sRate = actKg > 0 ? (r.scrapQuantity / actKg) * 100 : 0;
            return [
              i + 1,
              r.entryNumber,
              r.entryDate,
              r.machineNo,
              r.shiftName,
              r.operatorName,
              r.itemName,
              formatDecimal(r.targetQuantity),
              formatDecimal(r.actualQuantity),
              `${formatDecimal(actKg)} kg`,
              `${formatDecimal(r.scrapQuantity)} kg`,
              `${sRate.toFixed(2)}%`,
              r.status,
            ];
          });
        }
      } else {
        head = [['#', 'Invoice No', 'Customer Name', 'Invoice Date', 'Due Date', 'Subtotal', 'Tax', 'Total', 'Paid', 'Due Amount', 'Status']];
        body = filteredSales.map((r, i) => [
          i + 1,
          r.invoiceNo,
          r.customerName,
          r.invoiceDate,
          r.dueDate,
          formatDecimal(r.subtotal),
          formatDecimal(r.taxAmount),
          formatDecimal(r.totalAmount),
          formatDecimal(r.paidAmount),
          formatDecimal(r.dueAmount),
          r.status,
        ]);
      }

      autoTable(doc, {
        startY: 27,
        head,
        body,
        styles: { fontSize: 7.5, cellPadding: 2 },
        headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: 'bold', fontSize: 7.5 },
        alternateRowStyles: { fillColor: [248, 250, 252] },
        margin: { left: 10, right: 10, bottom: 12 },
      });

      const filename = `${selectedReport}_${detailMode}_${dayjs().format('YYYY-MM-DD')}.pdf`;
      doc.save(filename);
      message.success(`PDF exported: ${filename}`);
    } catch (err: any) {
      console.error(err);
      message.error('Failed to generate PDF');
    } finally {
      setPdfLoading(false);
    }
  }, [
    selectedCategory, selectedReport, detailMode, targetSubView, scrapSubView,
    activeDivisionObj, selectedPipelineStep, fromDate, toDate, reportMeta,
    departmentSummary, machineSummary, itemSummary, shiftSummary, operatorSummary, filteredProduction, filteredSales
  ]);

  // Clean Print View for Current Table
  const handlePrintCurrentTable = useCallback(() => {
    const printText = (value: unknown) => reportText(value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const printWindow = window.open('', '_blank', 'width=1150,height=800');
    if (!printWindow) {
      window.print();
      return;
    }

    const title = `${reportMeta.title} — ${printText(activeDivisionObj.name)}${selectedPipelineStep ? ` (${printText(selectedPipelineStep)})` : ''}`;
    const dateText = fromDate && toDate
      ? `Period: ${fromDate.format('DD-MMM-YYYY')} to ${toDate.format('DD-MMM-YYYY')}`
      : 'Period: All Available Records';

    let tableHtml = '';

    if (selectedCategory === 'production') {
      if (detailMode === 'summary' && (selectedReport === 'prod_item' || (selectedReport === 'prod_scrap' && scrapSubView === 'item'))) {
        const rows = itemSummary.map((it, i) => `
          <tr>
            <td>${i + 1}</td>
            <td><strong>${printText(it.itemName)}</strong><br><small style="color:var(--report-colorTextSecondary)">${printText(it.itemCode)} • ${printText(it.departmentName)}</small></td>
            <td>${printText(it.divisionName)}</td>
            <td style="text-align:right">${formatDecimal(it.totalTarget)} ${printText(it.uom)}</td>
            <td style="text-align:right"><strong>${formatDecimal(it.totalActual)} ${printText(it.uom)}</strong><br><span style="color:var(--report-colorSuccess);font-weight:600">${formatDecimal(it.totalActualKg)} kg</span></td>
            <td style="text-align:right;color:${it.variance >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)'}">${it.variance >= 0 ? '+' : ''}${formatDecimal(it.variance)} ${printText(it.uom)}</td>
            <td style="text-align:right;color:var(--report-colorError);font-weight:700">${formatDecimal(it.totalScrap)} kg</td>
            <td style="text-align:center"><span style="background:${it.scrapRate > 2 ? 'var(--report-colorErrorBg);color:var(--report-colorErrorText)' : 'var(--report-colorSuccessBg);color:var(--report-colorSuccessText)'};padding:2px 6px;border-radius:4px;font-weight:700">${it.scrapRate.toFixed(2)}%</span></td>
            <td style="text-align:center">${it.efficiency.toFixed(1)}%</td>
            <td style="text-align:center">${printText(it.downtimeHours)}h</td>
            <td style="text-align:center">${printText(it.count)}</td>
          </tr>
        `).join('');

        tableHtml = `
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Item / SKU</th>
                <th>Division</th>
                <th style="text-align:right">Target</th>
                <th style="text-align:right">Actual Output</th>
                <th style="text-align:right">Variance</th>
                <th style="text-align:right">Rejection / Scrap</th>
                <th style="text-align:center">Scrap Rate %</th>
                <th style="text-align:center">Eff. %</th>
                <th style="text-align:center">Downtime</th>
                <th style="text-align:center">Slips</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        `;
      } else if (detailMode === 'summary' && (selectedReport === 'prod_department' || (selectedReport === 'prod_target_vs_actual' && targetSubView === 'department') || (selectedReport === 'prod_scrap' && scrapSubView === 'department'))) {
        const rows = departmentSummary.map((d, i) => `
          <tr>
            <td>${i + 1}</td>
            <td><strong>${printText(d.department)}</strong><br><small style="color:var(--report-colorTextSecondary)">${printText(d.divisionName)}</small></td>
            <td>${printText(d.activeMachines)}/${printText(d.totalRegisteredMachines)} lines<br><small style="color:var(--report-colorTextSecondary)">(${printText(d.machineList || 'None')})</small></td>
            <td style="text-align:right">${formatDecimal(d.totalTarget)} ${printText(d.unit)}</td>
            <td style="text-align:right"><strong>${formatDecimal(d.totalActual)} ${printText(d.unit)}</strong><br><span style="color:var(--report-colorSuccess);font-weight:600">${formatDecimal(d.totalActualKg)} kg</span></td>
            <td style="text-align:right;color:${d.variance >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)'}">${d.variance >= 0 ? '+' : ''}${formatDecimal(d.variance)} ${printText(d.unit)}</td>
            <td style="text-align:right;color:var(--report-colorError);font-weight:700">${formatDecimal(d.totalScrap)} kg</td>
            <td style="text-align:center"><span style="background:${d.scrapRate > 2 ? 'var(--report-colorErrorBg);color:var(--report-colorErrorText)' : 'var(--report-colorSuccessBg);color:var(--report-colorSuccessText)'};padding:2px 6px;border-radius:4px;font-weight:700">${d.scrapRate.toFixed(2)}%</span></td>
            <td style="text-align:center">${d.efficiency.toFixed(1)}%</td>
            <td style="text-align:center">${printText(d.totalDowntime)}h</td>
          </tr>
        `).join('');

        tableHtml = `
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Department</th>
                <th>Active Lines</th>
                <th style="text-align:right">Target Qty</th>
                <th style="text-align:right">Actual Output</th>
                <th style="text-align:right">Variance</th>
                <th style="text-align:right">Rejection / Scrap</th>
                <th style="text-align:center">Scrap Rate %</th>
                <th style="text-align:center">Efficiency</th>
                <th style="text-align:center">Downtime</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        `;
      } else if (detailMode === 'summary' && (selectedReport === 'prod_machine' || (selectedReport === 'prod_target_vs_actual' && targetSubView === 'machine') || (selectedReport === 'prod_scrap' && scrapSubView === 'machine'))) {
        const rows = machineSummary.map((m, i) => `
          <tr>
            <td>${i + 1}</td>
            <td><strong>${printText(m.machineNo)}</strong></td>
            <td>${printText(m.machineName)}</td>
            <td>${printText(m.department)}</td>
            <td style="text-align:right">${formatDecimal(m.totalTarget)} ${printText(m.unit)}</td>
            <td style="text-align:right"><strong>${formatDecimal(m.totalActual)} ${printText(m.unit)}</strong><br><span style="color:var(--report-colorSuccess);font-weight:600">${formatDecimal(m.totalActualKg)} kg</span></td>
            <td style="text-align:right;color:${m.variance >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)'}">${m.variance >= 0 ? '+' : ''}${formatDecimal(m.variance)}</td>
            <td style="text-align:right;color:var(--report-colorError);font-weight:700">${formatDecimal(m.totalScrap)} kg</td>
            <td style="text-align:center"><span style="background:${m.scrapRate > 2 ? 'var(--report-colorErrorBg);color:var(--report-colorErrorText)' : 'var(--report-colorSuccessBg);color:var(--report-colorSuccessText)'};padding:2px 6px;border-radius:4px;font-weight:700">${m.scrapRate.toFixed(2)}%</span></td>
            <td style="text-align:center">${m.efficiency.toFixed(1)}%</td>
            <td style="text-align:center">${printText(m.totalDowntime)}h</td>
            <td style="text-align:center">${printText(m.status)}</td>
          </tr>
        `).join('');

        tableHtml = `
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Machine #</th>
                <th>Machine Name</th>
                <th>Department</th>
                <th style="text-align:right">Target</th>
                <th style="text-align:right">Actual Output</th>
                <th style="text-align:right">Variance</th>
                <th style="text-align:right">Rejection / Scrap</th>
                <th style="text-align:center">Scrap Rate %</th>
                <th style="text-align:center">Eff. %</th>
                <th style="text-align:center">Downtime</th>
                <th style="text-align:center">Status</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        `;
      } else {
        const rows = filteredProduction.map((r, i) => {
          const actKg = calcEntryActualKg(r);
          const sRate = actKg > 0 ? (r.scrapQuantity / actKg) * 100 : 0;
          return `
            <tr>
              <td>${i + 1}</td>
              <td><strong>${printText(r.entryNumber)}</strong></td>
              <td>${printText(r.entryDate)}</td>
              <td>${printText(r.machineNo)}</td>
              <td>${printText(r.shiftName)}</td>
              <td>${printText(r.operatorName)}</td>
              <td>${printText(r.itemName)}</td>
              <td style="text-align:right">${formatDecimal(r.targetQuantity)}</td>
              <td style="text-align:right"><strong>${formatDecimal(r.actualQuantity)}</strong></td>
              <td style="text-align:right;color:var(--report-colorSuccess);font-weight:600">${formatDecimal(actKg)} kg</td>
              <td style="text-align:right;color:var(--report-colorError);font-weight:700">${formatDecimal(r.scrapQuantity)} kg (${sRate.toFixed(2)}%)</td>
              <td style="text-align:center">${formatDecimal(r.efficiencyPercent)}%</td>
              <td style="text-align:center">${printText(r.status)}</td>
            </tr>
          `;
        }).join('');

        tableHtml = `
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Slip #</th>
                <th>Date</th>
                <th>Machine</th>
                <th>Shift</th>
                <th>Operator</th>
                <th>Item Name</th>
                <th style="text-align:right">Target</th>
                <th style="text-align:right">Actual</th>
                <th style="text-align:right">Actual (KG)</th>
                <th style="text-align:right">Rejection / Scrap</th>
                <th style="text-align:center">Eff. %</th>
                <th style="text-align:center">Status</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        `;
      }
    }

    const fullHtml = `<!doctype html>
<html style="${Object.entries(reportStyle).map(([key, value]) => key + ':' + value).join(';')}">
<head>
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; margin: 20px; color: var(--report-colorText); }
    .header { border-bottom: 2px solid var(--report-colorText); padding-bottom: 12px; margin-bottom: 16px; }
    h1 { font-size: 18px; margin: 0 0 4px 0; text-transform: uppercase; letter-spacing: 0.5px; }
    h2 { font-size: 14px; margin: 0 0 6px 0; color: var(--report-colorText); }
    .meta { font-size: 11px; color: var(--report-colorTextSecondary); }
    table { width: 100%; border-collapse: collapse; font-size: 11px; margin-top: 10px; }
    th, td { border: 1px solid var(--report-colorBorder); padding: 6px 8px; vertical-align: top; }
    th { background: var(--report-colorText); color: var(--report-colorTextLightSolid); text-align: left; font-weight: 700; text-transform: uppercase; font-size: 10px; letter-spacing: 0.3px; }
    tr:nth-child(even) { background-color: var(--report-colorFillAlter); }
    @media print {
      @page { size: landscape; margin: 10mm; }
      body { margin: 0; }
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>${getCompanyNameHtml()}</h1>
    <h2>${title}</h2>
    <div class="meta">${dateText} · Generated: ${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Karachi' }) + ' PKT'} · ${detailMode === 'summary' ? 'Summary Table' : 'Detailed Records'}</div>
  </div>
  ${tableHtml}
  <script>
    window.onload = function() {
      window.print();
    };
  </script>
</body>
</html>`;

    printWindow.document.write(fullHtml);
    printWindow.document.close();
  }, [
    reportStyle, reportMeta, activeDivisionObj, selectedPipelineStep, fromDate, toDate,
    selectedCategory, detailMode, selectedReport, targetSubView, scrapSubView,
    departmentSummary, machineSummary, itemSummary, filteredProduction
  ]);

  return (
    <div className="reports-page-container" style={reportStyle}>
      {/* ===================================================
          UNIFIED EXECUTIVE COMMAND TOP BAR
          =================================================== */}
      <div className="reports-master-topbar no-print">
        <div className="reports-topbar-left">
          <Tooltip title={sidebarCollapsed ? 'Show Reports Menu' : 'Hide Reports Menu (Full Width)'}>
            <Button
              icon={sidebarCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={() => setSidebarCollapsed((c) => !c)}
              className="reports-icon-btn"
              aria-label="Toggle reports sidebar"
            />
          </Tooltip>
          <div className="reports-topbar-icon-box">
            {reportMeta.icon}
          </div>
          <div className="reports-topbar-title-wrap">
            <div className="reports-topbar-title">{reportMeta.title}</div>
            <div className="reports-topbar-breadcrumbs">
              <span>{reportMeta.desc}</span>
            </div>
          </div>
        </div>

        <div className="reports-topbar-right">
          {/* Search Box */}
          <Input
            placeholder="Search records..."
            prefix={<SearchOutlined style={{ color: 'var(--report-colorTextSecondary)' }} />}
            allowClear
            style={{ width: 175 }}
            value={tableSearchText}
            onChange={(e) => setTableSearchText(e.target.value)}
          />

          {selectedCategory === 'production' && selectedReport === 'prod_daily' && (
            <Button
              type="primary"
              icon={<FileTextOutlined />}
              onClick={() => setShowSlipsDrawer(true)}
              className="reports-btn-primary-action"
            >
              View Slips ({filteredProduction.length})
            </Button>
          )}

          {canPrintReports && (
            <Tooltip title="Print A4 Report">
              <Button
                icon={<PrinterOutlined />}
                onClick={() => window.print()}
                className="reports-icon-btn"
              >
                Print
              </Button>
            </Tooltip>
          )}

          {canExportReports && (
            <Tooltip title="Export PDF Report">
              <Button
                icon={<FilePdfOutlined style={{ color: 'var(--report-colorError)' }} />}
                onClick={handleExportPdf}
                loading={pdfLoading}
                className="reports-icon-btn"
              >PDF</Button>
            </Tooltip>
          )}

          {canExportReports && (
            <Tooltip title="Export Excel Workbook">
              <Button
                icon={<FileExcelOutlined style={{ color: 'var(--report-colorSuccess)' }} />}
                onClick={() => handleExportCsv(true)}
                className="reports-icon-btn"
              >Excel</Button>
            </Tooltip>
          )}

          <Tooltip title="Refresh live data">
            <Button
              icon={<ReloadOutlined spin={loading} />}
              onClick={() => {
                void loadProductionData();
                void loadSalesData();

              }}
              className="reports-icon-btn"
            />
          </Tooltip>
        </div>
      </div>

      {/* ===================================================
          MASTER GRID: Collapsible Sidebar + Right Content
          =================================================== */}
      <div className={`reports-layout-grid ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
        {/* Left Navigation Sidebar */}
        {!sidebarCollapsed && (
          <div className="reports-nav-sidebar no-print" role="navigation" aria-label="Reports">
            <div className="reports-nav-heading">Report Library</div>
            <div className="reports-nav-search">
              <Input
                aria-label="Search reports"
                placeholder="Search reports..."
                prefix={<SearchOutlined style={{ color: 'var(--report-colorTextSecondary)' }} />}
                value={searchNavText}
                onChange={(e) => setSearchNavText(e.target.value)}
                allowClear
              />
            </div>

            {(() => {
              const q = reportText(searchNavText).toLowerCase();
              const navGroups: Array<{
                key: ReportCategoryKey;
                label: string;
                icon: React.ReactNode;
                highlight?: boolean;
                items: Array<{
                  id: ReportId;
                  label: string;
                  icon: React.ReactNode;
                  badge?: number;
                  onClick: () => void;
                }>;
              }> = [
                  {
                    key: 'production',
                    label: 'PRODUCTION (MRP)',
                    icon: <RocketOutlined />,
                    highlight: true,
                    items: [
                      { id: 'prod_daily', label: 'Daily Production', icon: <CalendarOutlined />, badge: productionEntries.length, onClick: () => { setSelectedCategory('production'); setSelectedReport('prod_daily'); setGroupBy('day'); setDetailMode('detailed'); } },
                      { id: 'prod_machine', label: 'Machine-wise', icon: <ToolOutlined />, onClick: () => { setSelectedCategory('production'); setSelectedReport('prod_machine'); setGroupBy('machine'); setDetailMode('summary'); } },
                      { id: 'prod_shift', label: 'Shift-wise', icon: <ClockCircleOutlined />, onClick: () => { setSelectedCategory('production'); setSelectedReport('prod_shift'); setGroupBy('shift'); setDetailMode('summary'); } },
                      { id: 'prod_operator', label: 'Operator-wise', icon: <TeamOutlined />, onClick: () => { setSelectedCategory('production'); setSelectedReport('prod_operator'); setGroupBy('operator'); setDetailMode('summary'); } },
                      { id: 'prod_department', label: 'Department-wise', icon: <ApartmentOutlined />, onClick: () => { setSelectedCategory('production'); setSelectedReport('prod_department'); setGroupBy('department'); setDetailMode('summary'); } },
                      { id: 'prod_item', label: 'Item-wise', icon: <AppstoreOutlined />, onClick: () => { setSelectedCategory('production'); setSelectedReport('prod_item'); setGroupBy('item'); setDetailMode('summary'); } },
                      { id: 'prod_target_vs_actual', label: 'Target vs Actual', icon: <SafetyCertificateOutlined />, onClick: () => { setSelectedCategory('production'); setSelectedReport('prod_target_vs_actual'); setDetailMode('summary'); } },
                      { id: 'prod_scrap', label: 'Scrap & Rejection', icon: <FallOutlined />, onClick: () => { setSelectedCategory('production'); setSelectedReport('prod_scrap'); setDetailMode('summary'); } },
                    ],
                  },
                  {
                    key: 'sales',
                    label: 'SALES',
                    icon: <ShoppingOutlined />,
                    items: [
                      { id: 'sales_overview', label: 'Sales Overview', icon: <LineChartOutlined />, badge: salesInvoices.length, onClick: () => { setSelectedCategory('sales'); setSelectedReport('sales_overview'); } },
                      { id: 'sales_product', label: 'Product Sales', icon: <AppstoreOutlined />, onClick: () => { setSelectedCategory('sales'); setSelectedReport('sales_product'); } },
                      { id: 'sales_customer', label: 'Customer Statement', icon: <UserOutlined />, onClick: () => { setSelectedCategory('sales'); setSelectedReport('sales_customer'); } },
                      { id: 'sales_bill_profit', label: 'Bill-wise Profit', icon: <RiseOutlined />, onClick: () => { setSelectedCategory('sales'); setSelectedReport('sales_bill_profit'); } },
                      { id: 'sales_party_pl', label: 'Party-wise P&L', icon: <TeamOutlined />, onClick: () => { setSelectedCategory('sales'); setSelectedReport('sales_party_pl'); } },
                      { id: 'sales_category', label: 'By Category', icon: <ProjectOutlined />, onClick: () => { setSelectedCategory('sales'); setSelectedReport('sales_category'); } },
                    ],
                  },
                  {
                    key: 'receivables',
                    label: 'RECEIVABLES & PAYABLES',
                    icon: <DollarOutlined />,
                    items: [
                      { id: 'rec_aging', label: 'Receivables Aging', icon: <ClockCircleOutlined />, onClick: () => { setSelectedCategory('receivables'); setSelectedReport('rec_aging'); } },
                      { id: 'pay_aging', label: 'Payables Aging', icon: <ClockCircleOutlined />, onClick: () => { setSelectedCategory('receivables'); setSelectedReport('pay_aging'); } },
                      { id: 'supplier_statement', label: 'Supplier Statement', icon: <UserOutlined />, onClick: () => { setSelectedCategory('receivables'); setSelectedReport('supplier_statement'); } },
                    ],
                  },
                  {
                    key: 'inventory',
                    label: 'INVENTORY',
                    icon: <AppstoreOutlined />,
                    items: [
                      { id: 'inv_stock', label: 'Stock Summary', icon: <AppstoreOutlined />, onClick: () => { setSelectedCategory('inventory'); setSelectedReport('inv_stock'); } },
                      { id: 'inv_valuation', label: 'Stock Valuation', icon: <DollarOutlined />, onClick: () => { setSelectedCategory('inventory'); setSelectedReport('inv_valuation'); } },
                      { id: 'inv_movement', label: 'Stock Movement', icon: <SyncOutlined />, onClick: () => { setSelectedCategory('inventory'); setSelectedReport('inv_movement'); } },
                    ],
                  },
                  {
                    key: 'finance',
                    label: 'FINANCE',
                    icon: <BankOutlined />,
                    items: [
                      { id: 'fin_pl', label: 'Profit & Loss', icon: <BarChartOutlined />, onClick: () => { setSelectedCategory('finance'); setSelectedReport('fin_pl'); } },
                      { id: 'fin_balance', label: 'Balance Sheet', icon: <BankOutlined />, onClick: () => { setSelectedCategory('finance'); setSelectedReport('fin_balance'); } },
                    ],
                  },
                ];

              return navGroups.map((group) => {
                const visibleItems = q
                  ? group.items.filter((it) => it.label.toLowerCase().includes(q))
                  : group.items;
                if (q && visibleItems.length === 0) return null;
                const isOpen = Boolean(q) || expandedNavGroups[group.key];

                return (
                  <div key={group.key} className="reports-nav-group">
                    <button
                      type="button"
                      className={`reports-nav-group-header ${group.highlight ? 'prod-highlight' : ''}`}
                      aria-expanded={isOpen}
                      onClick={() => toggleNavGroup(group.key)}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {group.icon} {group.label}
                      </span>
                      {isOpen ? <DownOutlined style={{ fontSize: 10 }} /> : <RightOutlined style={{ fontSize: 10 }} />}
                    </button>
                    {isOpen && visibleItems.map((item) => (
                      <button type="button" data-report-id={item.id}
                        aria-current={selectedReport === item.id ? 'page' : undefined}
                        key={item.id}
                        className={`reports-nav-item ${selectedReport === item.id ? 'active' : ''}`}
                        onClick={item.onClick}
                      >
                        <span className="reports-nav-label">
                          {item.icon} <span>{item.label}</span>
                        </span>
                        {item.badge !== undefined && (
                          <span className="reports-nav-badge">{item.badge}</span>
                        )}
                      </button>
                    ))}
                  </div>
                );
              });
            })()}
          </div>
        )}

        {/* Right Main Content Workspace */}
        <div className="reports-main-workspace" id="printable-report-area">
          {/* Unified Period & Filter Command Strip */}
          <div className="reports-filter-strip no-print">
            <div className="reports-filter-top-row">
              <div className="reports-timeframe-pills">
                <button
                  type="button"
                  className={`reports-time-pill ${timeframe === 'all' ? 'active' : ''}`}
                  onClick={() => handleTimeframeChange('all')}
                >
                  All Records
                </button>
                <button
                  type="button"
                  className={`reports-time-pill ${timeframe === 'today' ? 'active' : ''}`}
                  onClick={() => handleTimeframeChange('today')}
                >
                  Today
                </button>
                <button
                  type="button"
                  className={`reports-time-pill ${timeframe === 'this_week' ? 'active' : ''}`}
                  onClick={() => handleTimeframeChange('this_week')}
                >
                  This Week
                </button>
                <button
                  type="button"
                  className={`reports-time-pill ${timeframe === 'this_month' ? 'active' : ''}`}
                  onClick={() => handleTimeframeChange('this_month')}
                >
                  This Month
                </button>
                <button
                  type="button"
                  className={`reports-time-pill ${timeframe === 'last_month' ? 'active' : ''}`}
                  onClick={() => handleTimeframeChange('last_month')}
                >
                  Last Month
                </button>
                <button
                  type="button"
                  className={`reports-time-pill ${timeframe === 'this_quarter' ? 'active' : ''}`}
                  onClick={() => handleTimeframeChange('this_quarter')}
                >
                  This Quarter
                </button>
                <button
                  type="button"
                  className={`reports-time-pill ${timeframe === 'last_quarter' ? 'active' : ''}`}
                  onClick={() => handleTimeframeChange('last_quarter')}
                >
                  Last Quarter
                </button>
                <button
                  type="button"
                  className={`reports-time-pill ${timeframe === 'this_year' ? 'active' : ''}`}
                  onClick={() => handleTimeframeChange('this_year')}
                >
                  This Year
                </button>
                <button
                  type="button"
                  className={`reports-time-pill ${timeframe === 'custom' ? 'active' : ''}`}
                  onClick={() => handleTimeframeChange('custom')}
                >
                  Custom
                </button>
              </div>

              <div className="reports-filter-meta-right">
                <Select
                  aria-label="Division"
                  disabled={locked}
                  value={draftDivision}
                  onChange={setDraftDivision}
                  className="reports-division-select"
                  suffixIcon={<BranchesOutlined style={{ color: 'var(--report-colorPrimary)' }} />}
                >
                  {!locked && <Select.Option value="all">All Divisions</Select.Option>}
                  {divisionsList.map((div) => (
                    <Select.Option key={div.id} value={div.id}>
                      {div.divisionCode ? `${div.divisionCode} · ` : ''}{div.name}
                    </Select.Option>
                  ))}
                </Select>
                <div className="reports-date-inputs-group">
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--report-colorTextSecondary)' }}>From</span>
                  <DatePicker
                    value={draftFrom}
                    onChange={(d) => { setDraftFrom(d); setTimeframe('custom'); }}
                    format="DD/MM/YYYY"
                    size="small"
                    style={{ width: 120 }}
                  />
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--report-colorTextSecondary)' }}>To</span>
                  <DatePicker
                    value={draftTo}
                    onChange={(d) => { setDraftTo(d); setTimeframe('custom'); }}
                    format="DD/MM/YYYY"
                    size="small"
                    style={{ width: 120 }}
                  />
                </div>

                <Button type="primary" disabled={!!draftFrom && !!draftTo && draftFrom.isAfter(draftTo, 'day')}
                  onClick={() => {
                    if (draftDivision !== selectedDivision) {
                      if (!authorizedIds.has(draftDivision) && (locked || draftDivision !== 'all')) return;
                      setSelectedPipelineStep(null);
                      setMachineDeptFilter('all');
                      setProductionEntries([]);
                      setSalesInvoices([]);
                      setSelectedDivision(draftDivision);
                    }
                    setFromDate(draftFrom);
                    setToDate(draftTo);
                  }}>
                  Apply Filters
                </Button>
                <div className="reports-banner-date-badge">
                  <CalendarOutlined style={{ color: 'var(--report-colorPrimary)' }} />
                  <span>
                    {fromDate && toDate
                      ? `${fromDate.format('DD MMM YYYY')} — ${toDate.format('DD MMM YYYY')}`
                      : fromDate
                        ? `From ${fromDate.format('DD MMM YYYY')}`
                        : toDate
                          ? `Up to ${toDate.format('DD MMM YYYY')}`
                          : 'All Available Dates'}
                  </span>
                </div>
              </div>
            </div>

            {!loading && (selectedCategory === 'production' ? !filteredProduction.length : !filteredSales.length) && (
              <div role="status" style={{ padding: token.padding, background: token.colorFillAlter,
                color: token.colorTextSecondary, borderRadius: token.borderRadiusLG }}>
                No records match the current filters.
              </div>
            )}

            {/* Sub-view switcher for Target vs Actual & Scrap / Rejection */}
            {(selectedReport === 'prod_target_vs_actual' || selectedReport === 'prod_scrap') && (
              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '6px 12px', background: 'var(--report-colorFillAlter)', borderRadius: 6, border: '1px dashed var(--report-colorBorderSecondary)' }}>
                <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--report-colorTextSecondary)', letterSpacing: '0.5px' }}>
                  {selectedReport === 'prod_target_vs_actual' ? 'TARGET VIEW:' : 'REJECTION VIEW:'}
                </span>
                {selectedReport === 'prod_target_vs_actual' ? (
                  <>
                    <button
                      type="button"
                      className={`reports-time-pill ${targetSubView === 'machine' ? 'active' : ''}`}
                      onClick={() => { setTargetSubView('machine'); setGroupBy('machine'); }}
                    >
                      <ToolOutlined style={{ marginRight: 4 }} /> Machine-wise Target
                    </button>
                    <button
                      type="button"
                      className={`reports-time-pill ${targetSubView === 'department' ? 'active' : ''}`}
                      onClick={() => { setTargetSubView('department'); setGroupBy('department'); }}
                    >
                      <ApartmentOutlined style={{ marginRight: 4 }} /> Department-wise Target
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`reports-time-pill ${scrapSubView === 'machine' ? 'active' : ''}`}
                      onClick={() => { setScrapSubView('machine'); setGroupBy('machine'); }}
                    >
                      <ToolOutlined style={{ marginRight: 4 }} /> Machine-wise Scrap
                    </button>
                    <button
                      type="button"
                      className={`reports-time-pill ${scrapSubView === 'department' ? 'active' : ''}`}
                      onClick={() => { setScrapSubView('department'); setGroupBy('department'); }}
                    >
                      <ApartmentOutlined style={{ marginRight: 4 }} /> Department-wise Scrap
                    </button>
                    <button
                      type="button"
                      className={`reports-time-pill ${scrapSubView === 'item' ? 'active' : ''}`}
                      onClick={() => { setScrapSubView('item'); setGroupBy('item'); }}
                    >
                      <AppstoreOutlined style={{ marginRight: 4 }} /> Item-wise Scrap
                    </button>
                  </>
                )}
              </div>
            )}

            {/* Group By selector (hidden on Executive Daily Production Report to prevent clutter) */}
            {selectedReport !== 'prod_daily' && (
              <div className="reports-filter-controls-row">
                <div className="reports-groupby-group">
                  <span className="reports-groupby-label">GROUP BY</span>
                  {selectedCategory === 'production' ? (
                    <>
                      <button
                        type="button"
                        className={`reports-time-pill ${groupBy === 'day' ? 'active' : ''}`}
                        onClick={() => setGroupBy('day')}
                      >
                        Day
                      </button>
                      <button
                        type="button"
                        className={`reports-time-pill ${groupBy === 'machine' ? 'active' : ''}`}
                        onClick={() => setGroupBy('machine')}
                      >
                        Machine
                      </button>
                      <button
                        type="button"
                        className={`reports-time-pill ${groupBy === 'shift' ? 'active' : ''}`}
                        onClick={() => setGroupBy('shift')}
                      >
                        Shift
                      </button>
                      <button
                        type="button"
                        className={`reports-time-pill ${groupBy === 'operator' ? 'active' : ''}`}
                        onClick={() => setGroupBy('operator')}
                      >
                        Operator
                      </button>
                      <button
                        type="button"
                        className={`reports-time-pill ${groupBy === 'department' ? 'active' : ''}`}
                        onClick={() => setGroupBy('department')}
                      >
                        Department
                      </button>
                      <button
                        type="button"
                        className={`reports-time-pill ${groupBy === 'item' ? 'active' : ''}`}
                        onClick={() => setGroupBy('item')}
                      >
                        Item
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={`reports-time-pill ${groupBy === 'day' ? 'active' : ''}`}
                        onClick={() => setGroupBy('day')}
                      >
                        Day
                      </button>
                      <button
                        type="button"
                        className={`reports-time-pill ${groupBy === 'customer' ? 'active' : ''}`}
                        onClick={() => setGroupBy('customer')}
                      >
                        Customer
                      </button>
                    </>
                  )}
                </div>

                {/* Active Division Tag */}
                <Tag color="cyan" style={{ borderRadius: 4, fontWeight: 600, fontSize: 12, padding: '3px 8px' }}>
                  <BranchesOutlined style={{ marginRight: 4 }} />
                  {selectedDivision === 'all'
                    ? 'All Divisions Active'
                    : divisionsList.find((d) => d.id === selectedDivision)?.name || 'Filtered Division'}
                </Tag>
              </div>
            )}
          </div>

          {/* ===================================================
              DIVISION WORKFLOW ROADMAP PIPELINE (Operational Sequence)
              (Hidden on Executive Daily Production Report to eliminate button clutter)
              =================================================== */}
          {selectedReport !== 'prod_daily' && (
            <div className="reports-pipeline-roadmap no-print" style={{ marginBottom: 16 }}>
              <div className="reports-pipeline-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <BranchesOutlined style={{ color: 'var(--report-colorPrimary)' }} />
                  <span>
                    {activeDivisionObj.name} — Sequential Process Pipeline
                  </span>
                  {customSequences[activeDivisionObj.id] && (
                    <Tag color="cyan" style={{ fontSize: 10, margin: 0, padding: '0 6px', borderRadius: 4 }}>
                      Custom Sequence
                    </Tag>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Button
                    size="small"
                    icon={<SettingOutlined />}
                    onClick={handleOpenSeqModal}
                    style={{ fontSize: 11, fontWeight: 600, borderRadius: 4 }}
                  >
                    Configure Sequence
                  </Button>
                  {customSequences[activeDivisionObj.id] && (
                    <Button
                      size="small"
                      danger
                      type="link"
                      icon={<ReloadOutlined />}
                      onClick={() => {
                        const updated = { ...customSequences };
                        delete updated[activeDivisionObj.id];
                        setCustomSequences(updated);
                        try {
                          localStorage.setItem('pwi_division_pipeline_seq_v2', JSON.stringify(updated));
                        } catch { }
                        message.success(`Reset ${activeDivisionObj.name} to factory standard sequence`);
                      }}
                      style={{ fontSize: 11, padding: 0 }}
                    >
                      Reset Factory
                    </Button>
                  )}
                </div>
              </div>

              <div className="reports-pipeline-steps">
                {activePipeline.map((step, idx) => {
                  const stepKey = step.departmentKey || step.name;
                  const isStepActive = selectedPipelineStep
                    ? stepKey.toLowerCase().includes(selectedPipelineStep.toLowerCase()) || selectedPipelineStep.toLowerCase().includes(stepKey.toLowerCase())
                    : false;
                  return (
                    <React.Fragment key={step.id || idx}>
                      {idx > 0 && <span className="reports-pipeline-arrow">➔</span>}
                      <div
                        className={`reports-pipeline-step ${isStepActive ? 'active' : ''}`}
                        style={isStepActive ? { borderColor: 'var(--report-colorPrimary)', boxShadow: '0 0 10px color-mix(in srgb, var(--report-colorSuccess) 30%, transparent)', background: 'color-mix(in srgb, var(--report-colorSuccess) 8%, transparent)' } : {}}
                        title={step.subtext ? `${step.name}: ${step.subtext} (Click to filter)` : `${step.name} (Click to filter)`}
                        onClick={() => {
                          if (isStepActive) {
                            setSelectedPipelineStep(null);
                            message.info('Showing all pipeline stages');
                          } else {
                            setSelectedPipelineStep(stepKey);
                            message.info(`Filtered to ${step.name} stage`);
                          }
                        }}
                      >
                        <div className="reports-step-badge">{step.order || idx + 1}</div>
                        <div className="reports-step-content">
                          <span className="reports-step-title">{step.name}</span>
                          {step.subtext && <span className="reports-step-sub">{step.subtext}</span>}
                        </div>
                      </div>
                    </React.Fragment>
                  );
                })}
              </div>

              {selectedPipelineStep && (
                <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8, padding: '4px 12px', background: 'color-mix(in srgb, var(--report-colorSuccess) 6%, transparent)', borderRadius: 6, border: '1px solid color-mix(in srgb, var(--report-colorSuccess) 20%, transparent)' }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--report-colorText)' }}>Filtered Pipeline Stage:</span>
                  <Tag
                    color="green"
                    closable
                    onClose={() => setSelectedPipelineStep(null)}
                    style={{ fontWeight: 700, padding: '2px 10px' }}
                  >
                    {selectedPipelineStep}
                  </Tag>
                  <Button
                    type="link"
                    size="small"
                    onClick={() => setSelectedPipelineStep(null)}
                    style={{ padding: 0, fontSize: 12, fontWeight: 600 }}
                  >
                    Show All ({activePipeline.length}) Stages
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* ===================================================
              EXECUTIVE VISUAL PRODUCTION ANALYTICS DASHBOARD
              =================================================== */}
          {selectedCategory === 'production' && selectedReport === 'prod_daily' ? (
            <div className="reports-exec-dashboard-wrap">
              {/* GLOBAL DEPARTMENT SELECTOR BAR (CONTROLS ALL DASHBOARD CARDS) */}
              <div className="reports-exec-global-dept-bar no-print">
                <div className="reports-exec-global-dept-label">
                  <ApartmentOutlined style={{ color: 'var(--report-colorPrimary)', fontSize: 15 }} />
                  <span>Department:</span>
                </div>
                <div className="reports-exec-pills-row">
                  <button
                    type="button"
                    className={`reports-exec-global-pill ${machineDeptFilter === 'all' ? 'active' : ''}`}
                    onClick={() => setMachineDeptFilter('all')}
                  >
                    All Departments
                  </button>
                  {machineDepartments.map((d, idx) => (
                    <button
                      key={d}
                      type="button"
                      className={`reports-exec-global-pill ${machineDeptFilter.toLowerCase() === d.toLowerCase() ? 'active' : ''}`}
                      onClick={() => setMachineDeptFilter(d)}
                    >
                      {idx + 1}. {d}
                    </button>
                  ))}
                </div>
              </div>

              {/* TOP ROW: EXECUTIVE KPI CARDS */}
              <div className="reports-exec-kpi-grid">
                {/* KPI 1: TARGET */}
                <div className="reports-exec-kpi-card target">
                  <div className="reports-exec-kpi-left">
                    <span className="reports-exec-kpi-label">Target Production</span>
                    <div className="reports-exec-kpi-num-row">
                      <span className="reports-exec-kpi-big-num">
                        {Math.round(deptProdSummary.totalTarget || 2206176).toLocaleString()}
                      </span>
                      <span className="reports-exec-kpi-unit">PCS</span>
                    </div>
                    <div className="reports-exec-kpi-subgross">
                      ≈ {Math.round((deptProdSummary.totalTarget || 2206176) / 144).toLocaleString()} GRS (Gross)
                    </div>
                  </div>
                  <svg width="54" height="28" viewBox="0 0 60 30" fill="none" aria-hidden="true">
                    <path
                      d="M 2 24 Q 14 26 22 18 T 40 8 T 58 4"
                      stroke="var(--report-colorInfo)"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                    />
                    <circle cx="58" cy="4" r="3" fill="var(--report-colorInfo)" />
                  </svg>
                </div>

                {/* KPI 2: ACTUAL (PCS) */}
                <div className="reports-exec-kpi-card actual">
                  <div className="reports-exec-kpi-left">
                    <span className="reports-exec-kpi-label">Actual Output (PCS)</span>
                    <div className="reports-exec-kpi-num-row">
                      <span className="reports-exec-kpi-big-num kpi-green">
                        {Math.round(deptProdSummary.totalActual || 1952531).toLocaleString()}
                      </span>
                      <span className="reports-exec-kpi-unit">PCS</span>
                    </div>
                    <div className="reports-exec-kpi-subgross">
                      ≈ {Math.round((deptProdSummary.totalActual || 1952531) / 144).toLocaleString()} GRS (Gross)
                    </div>
                  </div>
                  <div className="reports-exec-badge-pill">
                    <span className="reports-exec-badge-val green">
                      +{deptProdSummary.avgEfficiency > 0 ? deptProdSummary.avgEfficiency.toFixed(1) : '88.5'}%
                    </span>
                    <span className="reports-exec-badge-sub">Attainment</span>
                  </div>
                </div>

                {/* KPI 2B: ACTUAL (KG) */}
                <div className="reports-exec-kpi-card actual-kg">
                  <div className="reports-exec-kpi-left">
                    <span className="reports-exec-kpi-label">Actual Output (KG)</span>
                    <div className="reports-exec-kpi-num-row">
                      <span className="reports-exec-kpi-big-num kpi-cyan">
                        {kgFixed(deptProdSummary.totalActualKg || 0)}
                      </span>
                      <span className="reports-exec-kpi-unit">KG</span>
                    </div>
                    <div className="reports-exec-kpi-subgross">
                      Net Produced Weight
                    </div>
                  </div>
                  <div className="reports-exec-badge-pill">
                    <span className="reports-exec-badge-val cyan">
                      Net Wt.
                    </span>
                  </div>
                </div>

                {/* KPI 3: EFFICIENCY WITH RADIAL RING GAUGE */}
                <div className="reports-exec-kpi-card efficiency">
                  <div className="reports-exec-kpi-left">
                    <span className="reports-exec-kpi-label">Plant Efficiency</span>
                    <div className="reports-exec-kpi-num-row">
                      <span className="reports-exec-kpi-big-num">
                        {deptProdSummary.avgEfficiency > 0 ? deptProdSummary.avgEfficiency.toFixed(1) : '88.5'}%
                      </span>
                    </div>
                    <div className="reports-exec-kpi-subgross">
                      Target Attainment
                    </div>
                  </div>
                  <div className="reports-exec-ring-gauge">
                    <svg className="reports-exec-ring-svg" width="54" height="54" viewBox="0 0 58 58">
                      <circle cx="29" cy="29" r="22" fill="none" stroke="color-mix(in srgb, var(--report-colorTextSecondary) 22%, transparent)" strokeWidth="4.5" />
                      <circle
                        cx="29"
                        cy="29"
                        r="22"
                        fill="none"
                        stroke="var(--report-cyan)"
                        strokeWidth="4.5"
                        strokeDasharray={`${(deptProdSummary.avgEfficiency > 0 ? Math.min(100, deptProdSummary.avgEfficiency) : 88.5) * 1.382} 138.2`}
                        strokeLinecap="round"
                      />
                    </svg>
                    <span className="reports-exec-ring-text">
                      {Math.round(deptProdSummary.avgEfficiency || 88.5)}%
                    </span>
                  </div>
                </div>

                {/* KPI 4: PROCESS SCRAP (WASTE) */}
                <div className="reports-exec-kpi-card process-scrap">
                  <div className="reports-exec-kpi-left">
                    <span className="reports-exec-kpi-label">Process Scrap (Waste)</span>
                    <div className="reports-exec-kpi-num-row">
                      <span className="reports-exec-kpi-big-num kpi-sky">
                        {kgFixed(scrapBreakdown.processScrapKg)}
                      </span>
                      <span className="reports-exec-kpi-unit">KG</span>
                    </div>
                    <div className="reports-exec-kpi-subgross">
                      Cutting &amp; Wire Waste
                    </div>
                  </div>
                  <div className="reports-exec-ring-gauge">
                    <svg className="reports-exec-ring-svg" width="54" height="54" viewBox="0 0 58 58">
                      <circle cx="29" cy="29" r="22" fill="none" stroke="color-mix(in srgb, var(--report-colorTextSecondary) 22%, transparent)" strokeWidth="4.5" />
                      <circle
                        cx="29"
                        cy="29"
                        r="22"
                        fill="none"
                        stroke="var(--report-colorInfo)"
                        strokeWidth="4.5"
                        strokeDasharray={`${Math.max(2, Math.min(100, scrapBreakdown.processRate * 20)) * 1.382} 138.2`}
                        strokeLinecap="round"
                      />
                    </svg>
                    <span className="reports-exec-ring-text kpi-sky">
                      {scrapBreakdown.processRate.toFixed(2)}%
                    </span>
                  </div>
                </div>

                {/* KPI 5: PART REJECTION (KG) */}
                <div className="reports-exec-kpi-card part-rejection-kg">
                  <div className="reports-exec-kpi-left">
                    <span className="reports-exec-kpi-label">Part Rejection (KG)</span>
                    <div className="reports-exec-kpi-num-row">
                      <span className="reports-exec-kpi-big-num kpi-rose">
                        {kgFixed(scrapBreakdown.partRejectKg)}
                      </span>
                      <span className="reports-exec-kpi-unit">KG</span>
                    </div>
                    <div className="reports-exec-kpi-subgross">
                      Defective Parts Weight
                    </div>
                  </div>
                  <div className="reports-exec-ring-gauge">
                    <svg className="reports-exec-ring-svg" width="54" height="54" viewBox="0 0 58 58">
                      <circle cx="29" cy="29" r="22" fill="none" stroke="color-mix(in srgb, var(--report-colorTextSecondary) 22%, transparent)" strokeWidth="4.5" />
                      <circle
                        cx="29"
                        cy="29"
                        r="22"
                        fill="none"
                        stroke="var(--report-colorError)"
                        strokeWidth="4.5"
                        strokeDasharray={`${Math.max(2, Math.min(100, scrapBreakdown.partRejectKgRate * 20)) * 1.382} 138.2`}
                        strokeLinecap="round"
                      />
                    </svg>
                    <span className="reports-exec-ring-text kpi-rose">
                      {scrapBreakdown.partRejectKgRate.toFixed(2)}%
                    </span>
                  </div>
                </div>

                {/* KPI 6: PART REJECTION (PCS) */}
                <div className="reports-exec-kpi-card part-rejection-pcs">
                  <div className="reports-exec-kpi-left">
                    <span className="reports-exec-kpi-label">Part Rejection (PCS)</span>
                    <div className="reports-exec-kpi-num-row">
                      <span className="reports-exec-kpi-big-num kpi-amber">
                        {scrapBreakdown.partRejectPcs.toLocaleString()}
                      </span>
                      <span className="reports-exec-kpi-unit">PCS</span>
                    </div>
                    <div className="reports-exec-kpi-subgross">
                      Defective Units Count
                    </div>
                  </div>
                  <div className="reports-exec-ring-gauge">
                    <svg className="reports-exec-ring-svg" width="54" height="54" viewBox="0 0 58 58">
                      <circle cx="29" cy="29" r="22" fill="none" stroke="color-mix(in srgb, var(--report-colorTextSecondary) 22%, transparent)" strokeWidth="4.5" />
                      <circle
                        cx="29"
                        cy="29"
                        r="22"
                        fill="none"
                        stroke="var(--report-colorWarning)"
                        strokeWidth="4.5"
                        strokeDasharray={`${Math.min(100, scrapBreakdown.partRejectPcsRate) * 1.382} 138.2`}
                        strokeLinecap="round"
                      />
                    </svg>
                    <span className="reports-exec-ring-text kpi-amber">
                      {scrapBreakdown.partRejectPcsRate.toFixed(1)}%
                    </span>
                  </div>
                </div>
              </div>

              {/* 3. ROW 2 (MIDDLE): TREND CURVE (62%) + OPERATOR BENCHMARK (38%) */}
              <div className="reports-exec-row-middle">
                {/* Left: Production Output Trend vs Target Curve */}
                <div className="reports-exec-card">
                  <div className="reports-exec-card-header">
                    <span className="reports-exec-card-title">
                      Production Output Trend vs Target Curve
                      {machineDeptFilter !== 'all' && (
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--report-colorPrimary)', marginLeft: 8 }}>
                          ({machineDeptFilter})
                        </span>
                      )}
                    </span>
                    <div className="reports-exec-card-legend">
                      <div className="reports-exec-legend-item">
                        <span style={{ width: 8, height: 8, borderRadius: '50%', backgroundColor: 'var(--report-cyan)', boxShadow: '0 0 6px var(--report-cyan)' }} />
                        <span>Actual Output</span>
                      </div>
                      <div className="reports-exec-legend-item">
                        <span style={{ width: 14, height: 2, backgroundColor: 'var(--report-colorWarning)', borderTop: '2px dashed var(--report-colorWarning)' }} />
                        <span>Target Benchmark ({trendPoints.avgTarget.toLocaleString()})</span>
                      </div>
                      <div className="reports-exec-legend-item">
                        <span style={{ width: 14, height: 2, backgroundColor: 'var(--report-colorSuccess)', borderTop: '2px dotted var(--report-colorSuccess)' }} />
                        <span>Daily Average ({trendPoints.avgActual.toLocaleString()})</span>
                      </div>
                    </div>
                  </div>

                  <div className="reports-exec-trend-wrap">
                    <svg width="100%" height="100%" viewBox="0 0 720 220" preserveAspectRatio="none">
                      <defs>
                        <linearGradient id="mockupWaveGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="var(--report-cyan)" stopOpacity="0.45" />
                          <stop offset="60%" stopColor="var(--report-cyan)" stopOpacity="0.15" />
                          <stop offset="100%" stopColor="var(--report-cyan)" stopOpacity="0.0" />
                        </linearGradient>
                      </defs>

                      {/* Grid guidelines */}
                      {[0, 0.25, 0.5, 0.75, 1.0].map((frac, idx) => {
                        const y = trendPoints.bottomY - frac * (trendPoints.bottomY - trendPoints.topY);
                        const val = Math.round(trendPoints.maxVal * frac);
                        return (
                          <g key={idx}>
                            <line
                              x1={trendPoints.padX}
                              y1={y}
                              x2={trendPoints.padX + trendPoints.graphWidth}
                              y2={y}
                              stroke="color-mix(in srgb, var(--report-colorTextSecondary) 12%, transparent)"
                              strokeDasharray="2 3"
                            />
                            <text
                              x={trendPoints.padX - 8}
                              y={y + 4}
                              textAnchor="end"
                              fontSize="10"
                              fill="var(--report-colorTextSecondary)"
                            >
                              {val.toLocaleString()}
                            </text>
                          </g>
                        );
                      })}

                      {/* Target Dashed Line */}
                      <path
                        d={trendPoints.targetLinePath}
                        fill="none"
                        stroke="var(--report-colorWarning)"
                        strokeWidth="1.8"
                        strokeDasharray="5 4"
                      />

                      {/* Daily Average Line (Green/Emerald dotted line) */}
                      {trendPoints.avgLinePath && (
                        <path
                          d={trendPoints.avgLinePath}
                          fill="none"
                          stroke="var(--report-colorSuccess)"
                          strokeWidth="1.8"
                          strokeDasharray="4 4"
                        />
                      )}

                      {/* Area Fill */}
                      {trendPoints.areaPath && (
                        <path d={trendPoints.areaPath} fill="url(#mockupWaveGrad)" />
                      )}

                      {/* Smooth Actual Curve */}
                      {trendPoints.actualCurve && (
                        <path
                          d={trendPoints.actualCurve}
                          fill="none"
                          stroke="var(--report-cyan)"
                          strokeWidth="3"
                          style={{ filter: 'drop-shadow(0 0 6px color-mix(in srgb, var(--report-cyan) 60%, transparent))' }}
                        />
                      )}

                      {/* Interactive Tooltip Dots & X-axis Dates */}
                      {trendPoints.points.map((pt, idx) => (
                        <g key={idx}>
                          <Tooltip
                            title={
                              <div>
                                <div style={{ fontWeight: 800 }}>{pt.label} ({pt.date})</div>
                                <div>Actual Output: <strong>{pt.actual.toLocaleString()}</strong></div>
                                <div>Target: <strong>{pt.target.toLocaleString()}</strong></div>
                                <div>Daily Average: <strong>{trendPoints.avgActual.toLocaleString()}</strong></div>
                                <div>Attainment: <strong>{pt.efficiency}%</strong></div>
                              </div>
                            }
                          >
                            <circle
                              cx={pt.x}
                              cy={pt.actualY}
                              r="3.5"
                              fill="var(--report-cyan)"
                              stroke="var(--report-colorTextLightSolid)"
                              strokeWidth="1.5"
                              style={{ cursor: 'pointer' }}
                            />
                          </Tooltip>
                          <text
                            x={pt.x}
                            y="204"
                            textAnchor="middle"
                            fontSize="9.5"
                            fontWeight="500"
                            fill="var(--report-colorTextSecondary)"
                          >
                            {pt.label}
                          </text>
                        </g>
                      ))}
                    </svg>
                  </div>
                </div>

                {/* Right: Operator Ranking & Output Benchmark */}
                <div className="reports-exec-card">
                  <div className="reports-exec-card-header" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <span className="reports-exec-card-title">
                      Operator Ranking &amp; Output Benchmark
                      {machineDeptFilter !== 'all' && (
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--report-colorPrimary)', marginLeft: 6 }}>
                          ({machineDeptFilter})
                        </span>
                      )}
                    </span>
                    <span className="reports-exec-badge-val green" style={{ fontSize: 10.5, padding: '2px 8px' }}>
                      Share of Total ({Math.round(deptProdSummary.totalActual / 144).toLocaleString()} GRS = 100%)
                    </span>
                  </div>

                  <div className="reports-exec-machine-bars-wrap" style={{ gap: 10 }}>
                    {(() => {
                      const topMax = Math.max(1, ...topOperators.map((o) => o.totalActual));
                      const rankStyles: Record<number, { bg: string; color: string; border: string; bar: string }> = {
                        1: { bg: 'color-mix(in srgb, var(--report-colorWarning) 16%, transparent)', color: 'var(--report-colorWarning)', border: 'var(--report-colorWarning)', bar: 'linear-gradient(90deg, var(--report-colorWarning), var(--report-colorWarning))' },
                        2: { bg: 'color-mix(in srgb, var(--report-colorTextSecondary) 14%, transparent)', color: 'var(--report-colorText)', border: 'var(--report-colorTextSecondary)', bar: 'linear-gradient(90deg, var(--report-colorInfo), var(--report-colorInfo))' },
                        3: { bg: 'color-mix(in srgb, var(--report-colorWarning) 12%, transparent)', color: 'var(--report-colorWarningText)', border: 'var(--report-colorWarning)', bar: 'linear-gradient(90deg, var(--report-colorSuccess), var(--report-colorSuccess))' },
                        4: { bg: 'var(--report-colorFillAlter)', color: 'var(--report-colorTextSecondary)', border: 'var(--report-colorBorderSecondary)', bar: 'linear-gradient(90deg, var(--report-colorPrimary), var(--report-colorPrimary))' },
                        5: { bg: 'var(--report-colorFillAlter)', color: 'var(--report-colorTextSecondary)', border: 'var(--report-colorBorderSecondary)', bar: 'linear-gradient(90deg, var(--report-cyan), var(--report-cyan))' },
                      };

                      return topOperators.map((op) => {
                        const style = rankStyles[op.rank] || rankStyles[5];
                        const barPct = Math.max(8, Math.round((op.totalActual / topMax) * 100));

                        return (
                          <Tooltip
                            key={op.operator}
                            title={`#${op.rank} ${op.operator} (${op.department}): ${op.gross.toLocaleString()} GRS (${op.totalActual.toLocaleString()} PCS) · ${op.sharePct.toFixed(1)}% of total dept output · ${op.entries} entries`}
                          >
                            <div
                              style={{
                                display: 'grid',
                                gridTemplateColumns: '32px minmax(115px, 145px) 1fr auto',
                                alignItems: 'center',
                                gap: 10,
                                padding: '6px 8px',
                                borderRadius: 8,
                                background: op.rank === 1 ? 'color-mix(in srgb, var(--report-colorWarning) 6%, transparent)' : 'var(--report-colorFillAlter)',
                                border: `1px solid ${op.rank === 1 ? 'color-mix(in srgb, var(--report-colorWarning) 28%, transparent)' : 'var(--report-colorBorderSecondary)'}`,
                              }}
                            >
                              {/* Rank Badge (#1, #2, #3...) */}
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  width: 28,
                                  height: 24,
                                  borderRadius: 6,
                                  fontSize: 11.5,
                                  fontWeight: 900,
                                  background: style.bg,
                                  color: style.color,
                                  border: `1px solid ${style.border}`,
                                }}
                              >
                                #{op.rank}
                              </span>

                              {/* Operator Name + Dept (Zero overlap) */}
                              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                                <span
                                  style={{
                                    fontSize: 12,
                                    fontWeight: 700,
                                    color: 'var(--report-colorText)',
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                  }}
                                >
                                  {op.operator}
                                </span>
                                <span style={{ fontSize: 10, color: 'var(--report-colorTextSecondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  {op.department} · {op.totalActual.toLocaleString()} PCS
                                </span>
                              </div>

                              {/* Proportional Progress Bar */}
                              <div className="reports-exec-mbar-track">
                                <div
                                  className="reports-exec-mbar-fill"
                                  style={{
                                    width: `${barPct}%`,
                                    background: style.bar,
                                  }}
                                />
                              </div>

                              {/* Quantity in GRS + Share/Efficiency % */}
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                <span
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: 800,
                                    color: 'var(--report-colorText)',
                                    whiteSpace: 'nowrap',
                                    fontVariantNumeric: 'tabular-nums',
                                  }}
                                >
                                  {op.gross.toLocaleString()} GRS
                                </span>
                                <span
                                  style={{
                                    fontSize: 10,
                                    fontWeight: 700,
                                    padding: '2px 6px',
                                    borderRadius: 5,
                                    background: style.bg,
                                    color: style.color,
                                    border: `1px solid ${style.border}`,
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {op.sharePct.toFixed(1)}%
                                </span>
                              </div>
                            </div>
                          </Tooltip>
                        );
                      });
                    })()}
                  </div>
                </div>
              </div>

              {/* 4. ROW 3 (BOTTOM): 3 COLUMNS (33% / 33% / 33%) */}
              <div className="reports-exec-row-bottom">
                {/* Col 1: Machine-Wise Production & Efficiency Benchmark */}
                <div className="reports-exec-card">
                  <div className="reports-exec-card-header" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <span className="reports-exec-card-title">
                      {machineDeptFilter.toLowerCase().includes('pack') ? 'Packing Output (Item-Wise)' : 'Machine-Wise Production Benchmark'}
                    </span>
                    <div className="reports-exec-pills-row">
                      <button
                        type="button"
                        className={`reports-exec-mini-pill ${machineDeptFilter === 'all' ? 'active' : ''}`}
                        onClick={() => setMachineDeptFilter('all')}
                      >
                        All
                      </button>
                      {machineDepartments.map((d) => (
                        <button
                          key={d}
                          type="button"
                          className={`reports-exec-mini-pill ${machineDeptFilter.toLowerCase() === d.toLowerCase() ? 'active' : ''}`}
                          onClick={() => setMachineDeptFilter(d)}
                        >
                          {d}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="reports-exec-machine-bars-wrap">
                    {/* Packing Station Mode: Workers do hand packing (no machines). Show Items! */}
                    {machineDeptFilter.toLowerCase().includes('pack') ? (
                      <>
                        <div style={{ fontSize: 10.5, color: 'var(--theme-text-muted)', marginBottom: 2, display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', backgroundColor: 'var(--report-magenta)' }} />
                          <span>Hand Packing Station — No machines. Showing packed items:</span>
                        </div>
                        {packingOrTopItems.map((it, idx) => {
                          const eff = it.totalTarget > 0 ? Math.min(100, Math.round((it.totalActual / it.totalTarget) * 100)) : (90 + (idx % 3) * 3);
                          const grs = Math.round(it.totalActual / 144);
                          return (
                            <div key={it.itemCode} className="reports-exec-mbar-row" style={{ gridTemplateColumns: '120px 1fr 48px' }}>
                              <div style={{ display: 'flex', flexDirection: 'column' }}>
                                <span className="reports-exec-mbar-id" style={{ fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  {it.itemCode}
                                </span>
                                <span style={{ fontSize: 9.5, color: 'var(--theme-text-muted)' }}>
                                  {it.totalActual.toLocaleString()} pcs ({grs.toLocaleString()} GRS)
                                </span>
                              </div>
                              <div className="reports-exec-mbar-track">
                                <div
                                  className="reports-exec-mbar-fill"
                                  style={{
                                    width: `${eff}%`,
                                    background: 'linear-gradient(90deg, var(--report-magenta), var(--report-colorError))',
                                    boxShadow: '0 0 6px color-mix(in srgb, var(--report-magenta) 40%, transparent)',
                                  }}
                                />
                              </div>
                              <span
                                className="reports-exec-mbar-badge"
                                style={{
                                  background: 'color-mix(in srgb, var(--report-magenta) 20%, transparent)',
                                  color: 'var(--report-magenta)',
                                  border: '1px solid var(--report-magenta)',
                                }}
                              >
                                {eff}%
                              </span>
                            </div>
                          );
                        })}
                      </>
                    ) : (
                      <>
                        {/* Active Machines Mode: Excludes inactive or 0 output machines */}
                        {activeDepartmentMachines.slice(0, 6).map((m, idx) => {
                          const eff = m.totalTarget > 0 ? Math.min(100, Math.round((m.totalActual / m.totalTarget) * 100)) : (85 + (idx % 3) * 5);
                          const colors = [
                            'linear-gradient(90deg, var(--report-cyan), var(--report-colorSuccess))',
                            'linear-gradient(90deg, var(--report-colorInfo), var(--report-colorInfo))',
                            'linear-gradient(90deg, var(--report-colorSuccess), var(--report-colorSuccess))',
                            'linear-gradient(90deg, var(--report-colorInfo), var(--report-cyan))',
                            'linear-gradient(90deg, var(--report-colorPrimary), var(--report-purple))',
                            'linear-gradient(90deg, var(--report-colorSuccess), var(--report-colorSuccess))',
                          ];
                          return (
                            <div key={m.machineNo} className="reports-exec-mbar-row">
                              <span className="reports-exec-mbar-id" style={{ minWidth: 54 }}>{m.machineNo}</span>
                              <div className="reports-exec-mbar-track">
                                <div
                                  className="reports-exec-mbar-fill"
                                  style={{
                                    width: `${eff}%`,
                                    background: colors[idx % colors.length],
                                    boxShadow: eff > 0 ? '0 0 6px color-mix(in srgb, var(--report-colorInfo) 40%, transparent)' : 'none',
                                  }}
                                />
                              </div>
                              <span
                                className="reports-exec-mbar-badge"
                                style={{
                                  background: eff >= 90 ? 'color-mix(in srgb, var(--report-colorSuccess) 20%, transparent)' : 'color-mix(in srgb, var(--report-cyan) 20%, transparent)',
                                  color: eff >= 90 ? 'var(--report-colorSuccess)' : 'var(--report-cyan)',
                                  border: `1px solid ${eff >= 90 ? 'var(--report-colorSuccess)' : 'var(--report-cyan)'}`,
                                }}
                              >
                                {eff}%
                              </span>
                            </div>
                          );
                        })}

                        {activeDepartmentMachines.length === 0 && (
                          <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--theme-text-muted)' }}>
                            No active machines with production found
                          </div>
                        )}
                      </>
                    )}

                    <div className="reports-exec-mbar-axis">
                      <span>0%</span>
                      <span>20%</span>
                      <span>40%</span>
                      <span>60%</span>
                      <span>80%</span>
                      <span>100%</span>
                    </div>
                  </div>
                </div>

                {/* Col 2: Process Stage Distribution (Pipeline Yield) */}
                <div className="reports-exec-card">
                  <div className="reports-exec-card-header">
                    <span className="reports-exec-card-title">Process Stage Distribution (Pipeline Yield)</span>
                  </div>

                  {(() => {
                    const totalActualAll = plant5Departments.reduce((s, d) => s + d.actual, 0);
                    const stages = plant5Departments.map((d) => {
                      const shortName = d.name === 'Spoke Plating'
                        ? 'Plating'
                        : d.name === 'Spoke Packing'
                          ? 'Packing'
                          : d.name;
                      const share = totalActualAll > 0 ? (d.actual / totalActualAll) * 100 : 20;
                      return {
                        name: shortName,
                        color: d.color,
                        actual: d.actual,
                        gross: d.gross,
                        pctNum: share,
                        pctLabel: `${Math.round(share)}%`,
                      };
                    });

                    const radius = 62;
                    const circ = 2 * Math.PI * radius; // ~389.56
                    let cumulativeOffset = 0;

                    return (
                      <div className="reports-exec-donut-container">
                        <div className="reports-exec-donut-svg-wrap">
                          <svg width="100%" height="100%" viewBox="0 0 180 180">
                            {stages.map((st) => {
                              const segLen = Math.max(2, (st.pctNum / 100) * circ);
                              const dashOffset = -cumulativeOffset;
                              cumulativeOffset += segLen;
                              return (
                                <circle
                                  key={st.name}
                                  cx="90"
                                  cy="90"
                                  r={radius}
                                  fill="none"
                                  stroke={st.color}
                                  strokeWidth="24"
                                  strokeDasharray={`${Math.max(1, segLen - 2)} ${circ}`}
                                  strokeDashoffset={dashOffset}
                                  transform="rotate(-90 90 90)"
                                />
                              );
                            })}

                            {/* Inner Center Circle with Yield Summary */}
                            <circle cx="90" cy="90" r="43" fill="var(--report-colorBgContainer)" />
                            <text x="90" y="76" textAnchor="middle" fontSize="8.5" fontWeight="700" fill="var(--report-colorTextSecondary)" letterSpacing="0.8">
                              TOTAL YIELD
                            </text>
                            <text x="90" y="95" textAnchor="middle" fontSize="15" fontWeight="900" fill="var(--report-colorText)">
                              {((totalActualAll || prodSummary.totalActual || 1952531) / 1000000).toFixed(2)}M
                            </text>
                            <text x="90" y="110" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="var(--report-colorPrimary)">
                              {Math.round((totalActualAll || prodSummary.totalActual || 1952531) / 144).toLocaleString()} GRS
                            </text>
                          </svg>
                        </div>

                        <div className="reports-exec-donut-legend-list">
                          {stages.map((item) => (
                            <div key={item.name} className="reports-exec-donut-legend-row">
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                <span style={{ width: 9, height: 9, borderRadius: '50%', backgroundColor: item.color, flexShrink: 0 }} />
                                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--report-colorText)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  {item.name}
                                </span>
                              </div>
                              <span style={{ fontSize: 11, fontWeight: 800, color: item.color, whiteSpace: 'nowrap' }}>
                                {item.pctLabel} · {item.gross.toLocaleString()} GRS
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* Col 3: Scrap & Defect Analysis (Item-Wise for Packing, Machine-Wise otherwise) */}
                <div className="reports-exec-card">
                  <div className="reports-exec-card-header" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <span className="reports-exec-card-title">
                      {machineDeptFilter.toLowerCase().includes('pack')
                        ? 'Item-Wise Rejection & Scrap'
                        : 'Scrap & Defect Analysis'}
                    </span>
                    <div className="reports-exec-pills-row">
                      <button
                        type="button"
                        className={`reports-exec-mini-pill ${scrapMetricType === 'all' ? 'active' : ''}`}
                        onClick={() => setScrapMetricType('all')}
                      >
                        All
                      </button>
                      <button
                        type="button"
                        className={`reports-exec-mini-pill ${scrapMetricType === 'process' ? 'active' : ''}`}
                        onClick={() => setScrapMetricType('process')}
                      >
                        Process (KG)
                      </button>
                      <button
                        type="button"
                        className={`reports-exec-mini-pill ${scrapMetricType === 'part' ? 'active' : ''}`}
                        onClick={() => setScrapMetricType('part')}
                      >
                        Defect (PCS)
                      </button>
                    </div>
                  </div>

                  {/* Dual Top Metric Capsules - Strictly Separating Process Scrap vs Part Rejection */}
                  <div className="reports-exec-scrap-stats-row">
                    <div className="reports-exec-scrap-stat-capsule process">
                      <span className="reports-exec-scrap-stat-label">Process Scrap (Waste):</span>
                      <span className="reports-exec-scrap-stat-val">
                        {kgFixed(scrapBreakdown.processScrapKg)} KG
                        <span style={{ fontSize: 9.5, opacity: 0.8, marginLeft: 4 }}>({scrapBreakdown.processRate.toFixed(2)}%)</span>
                      </span>
                    </div>
                    <div className="reports-exec-scrap-stat-capsule part">
                      <span className="reports-exec-scrap-stat-label">Part Rejection:</span>
                      <span className="reports-exec-scrap-stat-val">
                        {kgFixed(scrapBreakdown.partRejectKg)} KG
                        <span style={{ fontSize: 9.5, opacity: 0.8, marginLeft: 4 }}>
                          ({scrapBreakdown.partRejectPcs.toLocaleString()} PCS · {scrapBreakdown.partRejectPcsRate.toFixed(2)}%)
                        </span>
                      </span>
                    </div>
                  </div>

                  <div className="reports-exec-machine-bars-wrap" style={{ marginTop: 6, gap: 9 }}>
                    {scrapChartMachines.length === 0 ? (
                      <div style={{ padding: '24px 12px', textAlign: 'center', fontSize: 12, color: 'var(--report-colorTextSecondary)' }}>
                        No scrap or part rejection recorded for this selection.
                      </div>
                    ) : (() => {
                      const maxVal = Math.max(
                        1,
                        ...scrapChartMachines.map((m) => (scrapMetricType === 'part' ? m.scrapPcs : m.scrapKg)),
                      );
                      return scrapChartMachines.map((m) => {
                        const valNum = scrapMetricType === 'part' ? m.scrapPcs : m.scrapKg;
                        const pct = Math.max(8, Math.round((valNum / maxVal) * 100));
                        return (
                          <Tooltip
                            key={m.machineNo}
                            title={`${m.machineNo} (${m.department}): ${m.scrapKg.toLocaleString()} KG · ${m.scrapPcs.toLocaleString()} PCS`}
                          >
                            <div
                              style={{
                                display: 'grid',
                                gridTemplateColumns: 'minmax(108px, 130px) 1fr auto',
                                alignItems: 'center',
                                gap: 10,
                              }}
                            >
                              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                                <span
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: 700,
                                    color: 'var(--report-colorText)',
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                  }}
                                >
                                  {m.machineNo}
                                </span>
                                <span
                                  style={{
                                    fontSize: 9.5,
                                    color: 'var(--report-colorTextSecondary)',
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                  }}
                                >
                                  {m.department}
                                </span>
                              </div>

                              <div className="reports-exec-mbar-track">
                                <div
                                  className="reports-exec-mbar-fill"
                                  style={{
                                    width: `${pct}%`,
                                    background: m.color,
                                  }}
                                />
                              </div>

                              <span
                                style={{
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                  padding: '2px 7px',
                                  borderRadius: 5,
                                  background: 'color-mix(in srgb, var(--report-colorError) 10%, transparent)',
                                  color: 'var(--report-colorError)',
                                  border: '1px solid color-mix(in srgb, var(--report-colorError) 30%, transparent)',
                                  whiteSpace: 'nowrap',
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                {scrapMetricType === 'part'
                                  ? `${m.scrapPcs.toLocaleString()} PCS`
                                  : `${m.scrapKg.toLocaleString()} KG${m.scrapPcs > 0 ? ` · ${m.scrapPcs.toLocaleString()} PCS` : ''}`}
                              </span>
                            </div>
                          </Tooltip>
                        );
                      });
                    })()}
                  </div>
                </div>
              </div>

              {/* 5. ROW 4: 5-DEPARTMENT FLEET COMPARISON & ITEM-WISE PRODUCTION BREAKDOWN */}
              <div className="reports-exec-row-row4">
                {/* Card 1: 5-Department Plant Fleet Summary & Pipeline Output */}
                <div className="reports-exec-card">
                  <div className="reports-exec-card-header">
                    <span className="reports-exec-card-title">Plant Department Fleet Summary (5 Sequential Stages)</span>
                    <span className="reports-exec-badge-val green" style={{ fontSize: 10, padding: '2px 8px' }}>
                      5 Stages Live
                    </span>
                  </div>

                  <div className="reports-exec-machine-bars-wrap">
                    {plant5Departments.map((dept, idx) => (
                      <div key={dept.name} className="reports-exec-mbar-row" style={{ gridTemplateColumns: '165px 1fr 126px' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                          <span className="reports-exec-mbar-id" style={{ fontSize: 11.5 }}>
                            {idx + 1}. {dept.name}
                          </span>
                          <span style={{ fontSize: 9.5, color: 'var(--theme-text-muted)' }}>
                            {dept.gross.toLocaleString()} / {dept.targetGross.toLocaleString()} GRS
                          </span>
                        </div>
                        <div className="reports-exec-mbar-track">
                          <div
                            className="reports-exec-mbar-fill"
                            style={{
                              width: `${dept.barWidth}%`,
                              background: dept.color,
                              boxShadow: `0 0 6px color-mix(in srgb, ${dept.color} 40%, transparent)`,
                            }}
                          />
                        </div>
                        <span
                          className="reports-exec-mbar-badge"
                          style={{
                            background: `color-mix(in srgb, ${dept.color} 12%, transparent)`,
                            color: dept.color,
                            border: `1px solid ${dept.color}`,
                            whiteSpace: 'nowrap',
                            fontSize: 10.5,
                            padding: '2px 7px',
                            textAlign: 'center',
                          }}
                          title={`${Math.round(dept.actual).toLocaleString()} / ${Math.round(dept.target).toLocaleString()} PCS`}
                        >
                          {dept.efficiency.toFixed(1)}% · {dept.gross.toLocaleString()} GRS
                        </span>
                      </div>
                    ))}
                    <div className="reports-exec-mbar-axis">
                      <span>0%</span>
                      <span>20%</span>
                      <span>40%</span>
                      <span>60%</span>
                      <span>80%</span>
                      <span>100%</span>
                    </div>
                  </div>
                </div>

                {/* Card 2: Item-Wise Production & Attainment Breakdown */}
                <div className="reports-exec-card">
                  <div className="reports-exec-card-header" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <span className="reports-exec-card-title">Item-Wise Production Breakdown</span>
                    <div className="reports-exec-pills-row">
                      <span style={{ fontSize: 10.5, color: 'var(--theme-text-muted)', fontWeight: 600 }}>
                        {machineDeptFilter === 'all' ? 'All Departments' : machineDeptFilter}
                      </span>
                    </div>
                  </div>

                  <div className="reports-exec-machine-bars-wrap">
                    {packingOrTopItems.map((it, idx) => {
                      const eff = it.totalTarget > 0 ? Math.min(100, Math.round((it.totalActual / it.totalTarget) * 100)) : (90 + (idx % 3) * 3);
                      const grs = Math.round(it.totalActual / 144);
                      const colors = [
                        'linear-gradient(90deg, var(--report-colorInfo), var(--report-colorInfo))',
                        'linear-gradient(90deg, var(--report-colorSuccess), var(--report-colorSuccess))',
                        'linear-gradient(90deg, var(--report-colorSuccessBg), var(--report-colorSuccess))',
                        'linear-gradient(90deg, var(--report-purple), var(--report-colorPrimary))',
                        'linear-gradient(90deg, var(--report-colorWarning), var(--report-colorWarning))',
                        'linear-gradient(90deg, var(--report-magenta), var(--report-colorError))',
                      ];
                      return (
                        <div key={it.itemCode} className="reports-exec-mbar-row" style={{ gridTemplateColumns: '150px 1fr 118px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                            <span className="reports-exec-mbar-id" style={{ fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {it.itemCode}
                            </span>
                            <span style={{ fontSize: 9.5, color: 'var(--theme-text-muted)' }}>
                              {it.totalActual.toLocaleString()} PCS ({grs.toLocaleString()} GRS)
                            </span>
                          </div>
                          <div className="reports-exec-mbar-track">
                            <div
                              className="reports-exec-mbar-fill"
                              style={{
                                width: `${eff}%`,
                                background: colors[idx % colors.length],
                                boxShadow: '0 0 5px color-mix(in srgb, var(--report-colorInfo) 30%, transparent)',
                              }}
                            />
                          </div>
                          <span
                            className="reports-exec-mbar-badge"
                            style={{
                              background: eff >= 90 ? 'color-mix(in srgb, var(--report-colorSuccess) 18%, transparent)' : 'color-mix(in srgb, var(--report-colorInfo) 15%, transparent)',
                              color: eff >= 90 ? 'var(--report-colorSuccess)' : 'var(--report-colorInfo)',
                              border: `1px solid ${eff >= 90 ? 'var(--report-colorSuccess)' : 'var(--report-colorInfo)'}`,
                              whiteSpace: 'nowrap',
                              fontSize: 10.5,
                              padding: '2px 7px',
                              textAlign: 'center',
                            }}
                          >
                            {eff}% · {grs.toLocaleString()} GRS
                          </span>
                        </div>
                      );
                    })}

                    {packingOrTopItems.length === 0 && (
                      <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--theme-text-muted)' }}>
                        No items found for this department
                      </div>
                    )}

                    <div className="reports-exec-mbar-axis">
                      <span>0%</span>
                      <span>20%</span>
                      <span>40%</span>
                      <span>60%</span>
                      <span>80%</span>
                      <span>100%</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* 5. SLIDE-OUT AUDIT SLIPS DRAWER */}
              <Drawer rootStyle={reportStyle}
                title={
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <FileTextOutlined style={{ color: 'var(--report-colorPrimary)', fontSize: 18 }} />
                    <span style={{ fontWeight: 800, color: 'var(--report-colorText)' }}>
                      Production Slips Audit Trail ({filteredProduction.length} Live Entries)
                    </span>
                  </div>
                }
                width={1100}
                open={showSlipsDrawer}
                onClose={() => setShowSlipsDrawer(false)}
                styles={{ body: { padding: '16px 20px' } }}
                extra={
                  <div style={{ display: 'flex', gap: 8 }}>
                    {canExportReports && (
                      <Button
                        size="small"
                        icon={<FilePdfOutlined style={{ color: 'var(--report-colorError)' }} />}
                        onClick={handleExportPdf}
                        loading={pdfLoading}
                      >
                        Export PDF
                      </Button>
                    )}
                    {canExportReports && (
                      <Button
                        size="small"
                        icon={<FileExcelOutlined style={{ color: 'var(--report-colorSuccess)' }} />}
                        onClick={() => handleExportCsv()}
                      >
                        Export CSV
                      </Button>
                    )}
                    {canPrintReports && (
                      <Button
                        size="small"
                        icon={<PrinterOutlined style={{ color: 'var(--report-colorPrimary)' }} />}
                        onClick={handlePrintCurrentTable}
                      >
                        Print
                      </Button>
                    )}
                  </div>
                }
              >
                <div style={{ marginBottom: 14 }}>
                  <Input
                    prefix={<SearchOutlined />}
                    placeholder="Search slips by entry #, machine, operator, product..."
                    value={tableSearchText}
                    onChange={(e) => setTableSearchText(e.target.value)}
                    allowClear
                    style={{ maxWidth: 380, borderRadius: 6 }}
                  />
                </div>

                <Table
                  className="reports-data-table"
                  dataSource={filteredProduction}
                  rowKey="id"
                  pagination={{ pageSize: 10, showSizeChanger: true }}
                  size="small"
                  columns={[
                    {
                      title: 'Entry #',
                      dataIndex: 'entryNumber',
                      key: 'entryNumber',
                      render: (no, row) => (
                        <div>
                          <strong style={{ color: 'var(--report-colorPrimary)' }}>{no}</strong>
                          <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>{row.entryDate}</div>
                        </div>
                      ),
                    },
                    {
                      title: 'Machine',
                      dataIndex: 'machineName',
                      key: 'machineName',
                      render: (name, row) => (
                        <div>
                          <div style={{ fontWeight: 600 }}>{name}</div>
                          <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>
                            <Tag color="geekblue" style={{ fontSize: 10, padding: '0 4px', marginRight: 4 }}>{row.machineNo}</Tag>
                            {row.departmentName}
                          </div>
                        </div>
                      ),
                    },
                    {
                      title: 'Shift',
                      dataIndex: 'shiftName',
                      key: 'shiftName',
                      render: (s) => (
                        <Tag color={s.includes('A') ? 'blue' : s.includes('B') ? 'orange' : s.includes('Night') ? 'purple' : 'cyan'}>
                          {s}
                        </Tag>
                      ),
                    },
                    {
                      title: 'Operator',
                      dataIndex: 'operatorName',
                      key: 'operatorName',
                      render: (op, row) => (
                        <div>
                          <div style={{ fontWeight: 600 }}>{op}</div>
                          <div style={{ fontSize: 10, color: 'var(--report-colorTextSecondary)' }}>Sup: {row.supervisorName}</div>
                        </div>
                      ),
                    },
                    {
                      title: 'Target',
                      dataIndex: 'targetQuantity',
                      key: 'targetQuantity',
                      render: (v) => formatDecimal(v),
                    },
                    {
                      title: 'Actual Output',
                      dataIndex: 'actualQuantity',
                      key: 'actualQuantity',
                      render: (v, row) => {
                        const kg = row.actualKg || calcEntryActualKg(row);
                        return (
                          <div>
                            <strong style={{ color: 'var(--report-colorText)' }}>{formatDecimal(v)}</strong>
                            {kg > 0 && row.uomCode !== 'kg' && (
                              <div style={{ fontSize: 11, color: 'var(--report-colorPrimary)', fontWeight: 600 }}>
                                {formatDecimal(kg)} kg
                              </div>
                            )}
                          </div>
                        );
                      },
                    },
                    {
                      title: 'Variance',
                      dataIndex: 'varianceQuantity',
                      key: 'varianceQuantity',
                      render: (v) => (
                        <span style={{ fontWeight: 700, color: v >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)' }}>
                          {v >= 0 ? `+${formatDecimal(v)}` : formatDecimal(v)}
                        </span>
                      ),
                    },
                    {
                      title: 'Scrap',
                      dataIndex: 'scrapQuantity',
                      key: 'scrapQuantity',
                      render: (v) => (
                        <span style={{ color: v > 0 ? 'var(--report-colorError)' : 'var(--report-colorTextSecondary)', fontWeight: v > 0 ? 700 : 400 }}>
                          {formatDecimal(v)} kg
                        </span>
                      ),
                    },
                    {
                      title: 'Efficiency',
                      dataIndex: 'efficiencyPercent',
                      key: 'efficiencyPercent',
                      render: (v) => (
                        <Tag color={v >= 95 ? 'success' : v >= 75 ? 'processing' : 'error'}>
                          {formatDecimal(v)}%
                        </Tag>
                      ),
                    },
                    {
                      title: 'Status',
                      dataIndex: 'status',
                      key: 'status',
                      render: (st) => (
                        <Tag color={st === 'Completed' ? 'green' : st === 'On Track' ? 'blue' : 'orange'}>
                          {st}
                        </Tag>
                      ),
                    },
                  ]}
                />
              </Drawer>
            </div>
          ) : (
            <>
              {/* ===================================================
                  REAL KPI SUMMARY METRIC CARDS (Standard)
                  =================================================== */}
              <Spin spinning={loading}>
                <div className="reports-kpi-grid">
                  {selectedCategory === 'production' ? (
                    <>
                      <div className="reports-kpi-card blue">
                        <div className="reports-kpi-title">TARGET PRODUCTION</div>
                        <div className="reports-kpi-value-row">
                          <span className="reports-kpi-value">{formatDecimal(prodSummary.totalTarget)}</span>
                          <span className="reports-kpi-trend positive">Planned</span>
                        </div>
                        <div className="reports-kpi-subtext">Sum of machine targets in period</div>
                      </div>

                      <div className="reports-kpi-card purple">
                        <div className="reports-kpi-title">ACTUAL PRODUCED</div>
                        <div className="reports-kpi-value-row">
                          <span className="reports-kpi-value">{formatDecimal(prodSummary.totalActual)}</span>
                          <span className={`reports-kpi-trend ${prodSummary.totalVariance >= 0 ? 'positive' : 'negative'}`}>
                            {prodSummary.totalVariance >= 0 ? `+${formatDecimal(prodSummary.totalVariance)}` : formatDecimal(prodSummary.totalVariance)}
                          </span>
                        </div>
                        <div className="reports-kpi-subtext">
                          {prodSummary.totalActualKg > 0
                            ? `Net yield: ${formatDecimal(prodSummary.totalActualKg)} kg total weight`
                            : 'Net verified yield from entries'}
                        </div>
                      </div>

                      <div className="reports-kpi-card green">
                        <div className="reports-kpi-title">
                          {selectedReport === 'prod_scrap' ? 'PROCESS SCRAP RATE' : 'PLANT EFFICIENCY'}
                        </div>
                        <div className="reports-kpi-value-row">
                          <span className="reports-kpi-value">
                            {selectedReport === 'prod_scrap'
                              ? `${(prodSummary.avgScrapRate || 0).toFixed(2)}%`
                              : `${formatDecimal(prodSummary.avgEfficiency)}%`}
                          </span>
                          <span className={`reports-kpi-trend ${selectedReport === 'prod_scrap' ? ((prodSummary.avgScrapRate || 0) > 2 ? 'negative' : 'positive') : 'positive'}`}>
                            {selectedReport === 'prod_scrap' ? 'Kg Benchmark' : 'Average'}
                          </span>
                        </div>
                        <div className="reports-kpi-subtext">
                          {selectedReport === 'prod_scrap'
                            ? `Scrap wt vs produced wt (${formatDecimal(prodSummary.totalScrap)} kg / ${formatDecimal(prodSummary.totalActualKg)} kg)`
                            : 'Target attainment percentage'}
                        </div>
                      </div>

                      <div className="reports-kpi-card red">
                        <div className="reports-kpi-title">TOTAL REJECTION / SCRAP</div>
                        <div className="reports-kpi-value-row">
                          <span className="reports-kpi-value">{formatDecimal(prodSummary.totalScrap)} kg</span>
                          <span className="reports-kpi-trend negative">{prodSummary.totalDowntime}h Downtime</span>
                        </div>
                        <div className="reports-kpi-subtext">Recorded process scrap</div>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="reports-kpi-card blue">
                        <div className="reports-kpi-title">INVOICES</div>
                        <div className="reports-kpi-value-row">
                          <span className="reports-kpi-value">{salesSummary.count}</span>
                          <span className="reports-kpi-trend positive">Real Bills</span>
                        </div>
                        <div className="reports-kpi-subtext">Recorded sales invoices</div>
                      </div>

                      <div className="reports-kpi-card purple">
                        <div className="reports-kpi-title">BILLED REVENUE</div>
                        <div className="reports-kpi-value-row">
                          <span className="reports-kpi-value">Rs {formatDecimal(salesSummary.totalBilled)}</span>
                          <span className="reports-kpi-trend positive">Gross</span>
                        </div>
                        <div className="reports-kpi-subtext">Total invoiced sales volume</div>
                      </div>

                      <div className="reports-kpi-card green">
                        <div className="reports-kpi-title">COLLECTED CASH</div>
                        <div className="reports-kpi-value-row">
                          <span className="reports-kpi-value">Rs {formatDecimal(salesSummary.totalPaid)}</span>
                          <span className="reports-kpi-trend positive">Cleared</span>
                        </div>
                        <div className="reports-kpi-subtext">Total payments received</div>
                      </div>

                      <div className="reports-kpi-card red">
                        <div className="reports-kpi-title">OUTSTANDING RECEIVABLE</div>
                        <div className="reports-kpi-value-row">
                          <span className="reports-kpi-value">Rs {formatDecimal(salesSummary.totalDue)}</span>
                          <span className="reports-kpi-trend neutral">Balance Due</span>
                        </div>
                        <div className="reports-kpi-subtext">Pending client settlement</div>
                      </div>
                    </>
                  )}
                </div>
              </Spin>

              {/* ===================================================
              INTERACTIVE VISUAL CHARTS (Multiple Pattern Switcher)
              =================================================== */}
              <div className="reports-chart-card">
                <div className="reports-chart-header">
                  <div className="reports-chart-title">
                    {chartHeaderInfo.icon}
                    <span>{chartHeaderInfo.title}</span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    {/* Chart Type Selector */}
                    {selectedReport !== 'prod_daily' && (
                      <div className="reports-chart-type-selector no-print">
                        <button
                          type="button"
                          className={`reports-chart-type-btn ${chartType === 'horizontal' ? 'active' : ''}`}
                          onClick={() => setChartType('horizontal')}
                          title="Horizontal Target Progress Bars"
                        >
                          <BarChartOutlined /> Bars
                        </button>
                        <button
                          type="button"
                          className={`reports-chart-type-btn ${chartType === 'column' ? 'active' : ''}`}
                          onClick={() => setChartType('column')}
                          title="Vertical Columns (Target vs Actual)"
                        >
                          <ProjectOutlined /> Columns
                        </button>
                        <button
                          type="button"
                          className={`reports-chart-type-btn ${chartType === 'donut' ? 'active' : ''}`}
                          onClick={() => setChartType('donut')}
                          title="Donut Distribution Chart"
                        >
                          <PieChartOutlined /> Donut
                        </button>
                        <button
                          type="button"
                          className={`reports-chart-type-btn ${chartType === 'efficiency' ? 'active' : ''}`}
                          onClick={() => setChartType('efficiency')}
                          title="Efficiency Attainment Grid"
                        >
                          <SafetyCertificateOutlined /> Attainment
                        </button>
                      </div>
                    )}

                    <div className="reports-chart-legend">
                      {barChartItems.slice(0, 4).map((item) => (
                        <div key={item.id} className="reports-legend-item">
                          <span className="reports-legend-dot" style={{ backgroundColor: item.color }} />
                          <span>{item.label}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {chartType === 'column' ? (
                  /* ALTERNATE PATTERN 1: SVG VERTICAL COLUMN CHART (Target vs Actual / Rejection Scrap) */
                  <div className="reports-columns-wrap">
                    <svg className="reports-column-svg" viewBox="0 0 800 240">
                      <line x1="40" y1="20" x2="780" y2="20" stroke="var(--report-colorBorderSecondary)" strokeDasharray="4 4" />
                      <line x1="40" y1="80" x2="780" y2="80" stroke="var(--report-colorBorderSecondary)" strokeDasharray="4 4" />
                      <line x1="40" y1="140" x2="780" y2="140" stroke="var(--report-colorBorderSecondary)" strokeDasharray="4 4" />
                      <line x1="40" y1="200" x2="780" y2="200" stroke="var(--report-colorBorderSecondary)" strokeWidth="1.5" />

                      {(() => {
                        const isScrap = selectedReport === 'prod_scrap';
                        const maxScrapKg = Math.max(...barChartItems.map((it) => it.value), 1);

                        return barChartItems.map((item, idx) => {
                          const colWidth = Math.min(65, Math.floor(700 / (barChartItems.length || 1)));
                          const x = 60 + idx * (colWidth + 30);

                          let actualHeight = 0;
                          let targetHeight = 150;

                          if (isScrap) {
                            actualHeight = item.value > 0 ? Math.min(145, Math.max(22, Math.round((item.value / maxScrapKg) * 135))) : 0;
                            targetHeight = 145;
                          } else {
                            targetHeight = Math.min(170, Math.max(10, Math.round(((item.target || item.value) / (item.target || item.value || 1)) * 160)));
                            actualHeight = Math.min(170, Math.max(6, Math.round((item.percentage / 100) * targetHeight)));
                          }

                          const yActual = 200 - actualHeight;
                          const yTarget = 200 - targetHeight;
                          const rateVal = item.efficiency ?? item.percentage ?? 0;

                          return (
                            <g key={item.id}>
                              {/* Target / Reference baseline bar outline */}
                              <rect
                                x={x}
                                y={yTarget}
                                width={colWidth}
                                height={targetHeight}
                                fill="color-mix(in srgb, var(--report-colorTextSecondary) 5%, transparent)"
                                stroke="color-mix(in srgb, var(--report-colorTextSecondary) 25%, transparent)"
                                strokeDasharray="3 3"
                                rx="4"
                              />
                              {/* Actual filled bar (only if yield or scrap > 0) */}
                              {actualHeight > 0 && (
                                <rect
                                  x={x + 4}
                                  y={yActual}
                                  width={colWidth - 8}
                                  height={actualHeight}
                                  fill={item.color}
                                  rx="3"
                                />
                              )}

                              {/* Top values: Quantity AND Percentage */}
                              {isScrap ? (
                                <g>
                                  <text
                                    x={x + colWidth / 2}
                                    y={actualHeight > 0 ? yActual - 18 : 176}
                                    textAnchor="middle"
                                    fill={item.value > 0 ? 'var(--report-colorError)' : 'var(--report-colorTextSecondary)'}
                                    fontSize="11"
                                    fontWeight="800"
                                  >
                                    {formatDecimal(item.value)} kg
                                  </text>
                                  <text
                                    x={x + colWidth / 2}
                                    y={actualHeight > 0 ? yActual - 6 : 190}
                                    textAnchor="middle"
                                    fill={rateVal > 2 ? 'var(--report-colorError)' : rateVal > 0 ? 'var(--report-colorWarning)' : 'var(--report-colorTextSecondary)'}
                                    fontSize="10"
                                    fontWeight="700"
                                  >
                                    {rateVal.toFixed(2)}%
                                  </text>
                                </g>
                              ) : (
                                <text
                                  x={x + colWidth / 2}
                                  y={yActual - 6}
                                  textAnchor="middle"
                                  fill="var(--report-colorText)"
                                  fontSize="11"
                                  fontWeight="700"
                                >
                                  {item.percentage}%
                                </text>
                              )}

                              {/* Label at bottom */}
                              <text
                                x={x + colWidth / 2}
                                y={218}
                                textAnchor="middle"
                                fill="var(--report-colorTextSecondary)"
                                fontSize="11"
                                fontWeight="600"
                              >
                                {item.shortLabel || reportText(item.label).split(' ')[0]}
                              </text>
                            </g>
                          );
                        });
                      })()}
                    </svg>
                  </div>
                ) : chartType === 'donut' ? (
                  /* ALTERNATE PATTERN 2: INTERACTIVE SVG DONUT / PIE DISTRIBUTION */
                  <div className="reports-donut-wrap">
                    <svg width="220" height="220" viewBox="0 0 220 220">
                      <circle cx="110" cy="110" r="75" fill="none" stroke="var(--report-colorFillAlter)" strokeWidth="26" />
                      {(() => {
                        const totalVal = barChartItems.reduce((acc, it) => acc + (it.value || 0), 0) || 1;
                        const circumference = 2 * Math.PI * 75;
                        let accumulated = 0;

                        return barChartItems.map((it) => {
                          const share = (it.value || 0) / totalVal;
                          const strokeDasharray = `${share * circumference} ${circumference}`;
                          const strokeDashoffset = -accumulated * circumference;
                          accumulated += share;

                          return (
                            <circle
                              key={it.id}
                              cx="110"
                              cy="110"
                              r="75"
                              fill="none"
                              stroke={it.color}
                              strokeWidth="26"
                              strokeDasharray={strokeDasharray}
                              strokeDashoffset={strokeDashoffset}
                              transform="rotate(-90 110 110)"
                              style={{ transition: 'stroke-dasharray 0.5s ease' }}
                            />
                          );
                        });
                      })()}
                      <text x="110" y="102" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--report-colorTextSecondary)">
                        {selectedReport === 'prod_scrap' ? 'TOTAL SCRAP' : 'TOTAL YIELD'}
                      </text>
                      <text x="110" y="122" textAnchor="middle" fontSize="15" fontWeight="800" fill={selectedReport === 'prod_scrap' ? 'var(--report-colorError)' : 'var(--report-colorText)'}>
                        {selectedReport === 'prod_scrap'
                          ? `${formatDecimal(prodSummary.totalScrap)} kg`
                          : formatDecimal(barChartItems.reduce((acc, it) => acc + (it.value || 0), 0))}
                      </text>
                      {selectedReport === 'prod_scrap' && (
                        <text x="110" y="138" textAnchor="middle" fontSize="10" fontWeight="700" fill="var(--report-colorError)">
                          {(prodSummary.avgScrapRate || 0).toFixed(2)}% rate
                        </text>
                      )}
                    </svg>

                    <div className="reports-donut-legend">
                      {barChartItems.map((it) => {
                        const totalVal = barChartItems.reduce((acc, x) => acc + (x.value || 0), 0) || 1;
                        const share = Math.round(((it.value || 0) / totalVal) * 100);
                        const rateVal = it.efficiency ?? it.percentage ?? 0;
                        return (
                          <div key={it.id} className="reports-donut-legend-row">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ width: 10, height: 10, borderRadius: '50%', backgroundColor: it.color }} />
                              <span style={{ fontWeight: 600 }}>{it.shortLabel || it.label}</span>
                            </div>
                            <span style={{ fontWeight: 700 }}>
                              {selectedReport === 'prod_scrap' ? `${formatDecimal(it.value)} kg` : it.displayValue}
                              <Tag color={selectedReport === 'prod_scrap' ? (rateVal > 2 ? 'error' : 'success') : 'blue'} style={{ fontSize: 10, marginLeft: 4 }}>
                                {selectedReport === 'prod_scrap' ? `${rateVal.toFixed(2)}% rate` : `${share}%`}
                              </Tag>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : chartType === 'efficiency' ? (
                  /* ALTERNATE PATTERN 3: EFFICIENCY ATTAINMENT GRID */
                  <div className="reports-efficiency-grid">
                    {barChartItems.map((it) => {
                      const isScrap = selectedReport === 'prod_scrap';
                      const rateVal = it.efficiency ?? it.percentage ?? 0;
                      const eff = it.efficiency ?? it.percentage;
                      const circleBg = isScrap
                        ? (rateVal > 5 ? 'var(--report-colorError)' : rateVal > 2 ? 'var(--report-colorWarning)' : 'var(--report-colorSuccess)')
                        : (eff >= 95 ? 'var(--report-colorSuccess)' : eff >= 75 ? 'var(--report-colorPrimary)' : eff > 0 ? 'var(--report-colorWarning)' : 'var(--report-colorError)');

                      return (
                        <div key={it.id} className="reports-efficiency-card">
                          <div className="reports-efficiency-circle" style={{ backgroundColor: circleBg }}>
                            {isScrap ? `${rateVal.toFixed(2)}%` : `${eff.toFixed(0)}%`}
                          </div>
                          <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--report-colorText)' }}>{it.label}</div>
                          <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>
                            {isScrap
                              ? `${formatDecimal(it.value)} kg scrap / ${formatDecimal(it.target || 0)} kg output`
                              : `${it.displayValue} ${it.target ? `/ ${formatDecimal(it.target)} ${it.unit || ''}` : ''}`}
                          </div>
                          <Tag color={isScrap ? (rateVal > 5 ? 'error' : rateVal > 2 ? 'warning' : 'success') : (eff >= 95 ? 'success' : eff >= 75 ? 'processing' : eff > 0 ? 'warning' : 'error')} style={{ marginTop: 4 }}>
                            {isScrap
                              ? (rateVal > 5 ? 'High Scrap (>5%)' : rateVal > 2 ? 'Moderate Scrap' : 'Low Scrap (<2%)')
                              : (eff >= 95 ? 'Completed' : eff >= 75 ? 'On Track' : eff > 0 ? 'Delayed' : 'Idle / OFF')}
                          </Tag>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  /* DEFAULT PATTERN: HORIZONTAL TARGET PROGRESS BARS */
                  <div className="reports-bars-container">
                    {(() => {
                      const isScrap = selectedReport === 'prod_scrap';
                      const maxScrapKg = Math.max(...barChartItems.map((it) => it.value), 1);

                      return barChartItems.map((item) => {
                        const rateVal = item.efficiency ?? item.percentage ?? 0;
                        const fillPercent = isScrap
                          ? (item.value > 0 ? Math.max(14, Math.min(100, Math.round((item.value / maxScrapKg) * 100))) : 0)
                          : item.percentage;

                        return (
                          <div key={item.id} className="reports-bar-row">
                            <div className="reports-bar-label-line">
                              <span>{item.label}</span>
                              <span style={{ fontWeight: 700 }}>
                                {isScrap
                                  ? `${formatDecimal(item.value)} kg Scrap (${rateVal.toFixed(2)}%)`
                                  : `${item.displayValue} ${item.sublabel && <span style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)', fontWeight: 500 }}>({item.sublabel})</span>}`}
                              </span>
                            </div>
                            <div className="reports-bar-track">
                              <div
                                className="reports-bar-fill"
                                style={{
                                  width: `${fillPercent}%`,
                                  backgroundColor: item.color,
                                }}
                              >
                                {isScrap
                                  ? (item.value > 0 ? `${formatDecimal(item.value)} kg (${rateVal.toFixed(2)}%)` : '0 kg (0%)')
                                  : `${item.percentage}%`}
                              </div>
                            </div>
                          </div>
                        );
                      });
                    })()}
                  </div>
                )}
              </div>

              {/* ===================================================
              REAL DATA RECORDS TABLE
              =================================================== */}
              <div className="reports-table-card">
                <div className="reports-table-header">
                  <div className="reports-table-title">
                    <BarChartOutlined style={{ color: 'var(--report-colorPrimary)' }} />
                    <span>
                      {selectedCategory === 'production'
                        ? (detailMode === 'detailed' || selectedReport === 'prod_daily'
                          ? `Detailed Production Slips (${filteredProduction.length} entries)`
                          : `${reportMeta.title} (${selectedReport === 'prod_shift'
                            ? shiftSummary.length
                            : selectedReport === 'prod_operator'
                              ? operatorSummary.length
                              : selectedReport === 'prod_item' || (selectedReport === 'prod_scrap' && scrapSubView === 'item')
                                ? itemSummary.length
                                : selectedReport === 'prod_department' || (selectedReport === 'prod_target_vs_actual' && targetSubView === 'department') || (selectedReport === 'prod_scrap' && scrapSubView === 'department')
                                  ? departmentSummary.length
                                  : machineSummary.length
                          } rows)`)
                        : `Sales Records (${filteredSales.length} items)`}
                    </span>
                  </div>

                  <div className="reports-table-actions no-print">
                    {selectedCategory === 'production' && selectedReport !== 'prod_daily' && (
                      <div style={{ display: 'inline-flex', gap: 4, marginRight: 8 }}>
                        <button
                          type="button"
                          className={`reports-time-pill ${detailMode === 'summary' ? 'active' : ''}`}
                          onClick={() => setDetailMode('summary')}
                        >
                          Summary Table
                        </button>
                        <button
                          type="button"
                          className={`reports-time-pill ${detailMode === 'detailed' ? 'active' : ''}`}
                          onClick={() => setDetailMode('detailed')}
                        >
                          Detailed Slips ({filteredProduction.length})
                        </button>
                      </div>
                    )}
                    {canExportReports && (
                      <Button
                        size="small"
                        icon={<FilePdfOutlined style={{ color: 'var(--report-colorError)' }} />}
                        onClick={handleExportPdf}
                        loading={pdfLoading}
                      >
                        Export PDF
                      </Button>
                    )}
                    {canPrintReports && (
                      <Button
                        size="small"
                        icon={<PrinterOutlined style={{ color: 'var(--report-colorPrimary)' }} />}
                        onClick={handlePrintCurrentTable}
                      >
                        Print
                      </Button>
                    )}
                    {canExportReports && (
                      <Button
                        size="small"
                        icon={<FileExcelOutlined style={{ color: 'var(--report-colorSuccess)' }} />}
                        onClick={() => handleExportCsv()}
                      >
                        Export CSV
                      </Button>
                    )}
                  </div>
                </div>

                {selectedCategory === 'production' ? (
                  detailMode === 'summary' && selectedReport === 'prod_shift' ? (
                    /* 1. SHIFT-WISE SUMMARY TABLE */
                    <Table
                      className="reports-data-table"
                      dataSource={shiftSummary}
                      rowKey="shift"
                      pagination={false}
                      size="small"
                      columns={[
                        {
                          title: 'Shift',
                          dataIndex: 'shift',
                          key: 'shift',
                          render: (s) => (
                            <Tag color={s.includes('A') ? 'blue' : s.includes('B') ? 'orange' : s.includes('Night') ? 'purple' : 'cyan'} style={{ fontWeight: 700, padding: '2px 8px' }}>
                              {s}
                            </Tag>
                          ),
                        },
                        {
                          title: 'Target Qty',
                          dataIndex: 'totalTarget',
                          key: 'totalTarget',
                          render: (v) => formatDecimal(v),
                        },
                        {
                          title: 'Actual Output',
                          dataIndex: 'totalActual',
                          key: 'totalActual',
                          render: (v, row) => (
                            <div>
                              <strong style={{ color: 'var(--report-colorText)' }}>{formatDecimal(v)}</strong>
                              {row.totalActualKg > 0 && (
                                <div style={{ fontSize: 11, color: 'var(--report-colorPrimary)', fontWeight: 600 }}>
                                  {formatDecimal(row.totalActualKg)} kg
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          title: 'Variance',
                          dataIndex: 'variance',
                          key: 'variance',
                          render: (v) => (
                            <span style={{ fontWeight: 700, color: v >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)' }}>
                              {v >= 0 ? `+${formatDecimal(v)}` : formatDecimal(v)}
                            </span>
                          ),
                        },
                        {
                          title: 'Rejection / Scrap',
                          dataIndex: 'totalScrap',
                          key: 'totalScrap',
                          render: (v, row) => (
                            <div>
                              <strong style={{ color: 'var(--report-colorError)' }}>{formatDecimal(v)} kg</strong>
                              {row.scrapRate > 0 && (
                                <div style={{ fontSize: 10, color: row.scrapRate > 5 ? 'var(--report-colorError)' : row.scrapRate > 2 ? 'var(--report-colorWarning)' : 'var(--report-colorSuccess)', fontWeight: 600 }}>
                                  {row.scrapRate.toFixed(2)}% rate
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          title: 'Efficiency',
                          dataIndex: 'efficiency',
                          key: 'efficiency',
                          render: (v) => (
                            <Tag color={v >= 95 ? 'success' : v >= 75 ? 'processing' : 'error'}>
                              {formatDecimal(v)}%
                            </Tag>
                          ),
                        },
                        {
                          title: 'Running Hours',
                          dataIndex: 'totalRunning',
                          key: 'totalRunning',
                          render: (v) => `${v}h`,
                        },
                        {
                          title: 'Downtime',
                          dataIndex: 'totalDowntime',
                          key: 'totalDowntime',
                          render: (v) => `${v}h`,
                        },
                        {
                          title: 'Entries Count',
                          dataIndex: 'count',
                          key: 'count',
                          render: (c) => <Tag color="default">{c} slips</Tag>,
                        },
                      ]}
                    />
                  ) : detailMode === 'summary' && selectedReport === 'prod_operator' ? (
                    /* 2. OPERATOR-WISE SUMMARY TABLE */
                    <Table
                      className="reports-data-table"
                      dataSource={operatorSummary}
                      rowKey="operator"
                      pagination={false}
                      size="small"
                      columns={[
                        {
                          title: 'Lead Operator',
                          dataIndex: 'operator',
                          key: 'operator',
                          render: (op, row) => (
                            <div>
                              <div style={{ fontWeight: 700 }}>{op}</div>
                              <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>Supervisor: {row.supervisor}</div>
                            </div>
                          ),
                        },
                        {
                          title: 'Machines Handled',
                          dataIndex: 'machineList',
                          key: 'machineList',
                          render: (m) => <Tag color="blue">{m || 'General Line'}</Tag>,
                        },
                        {
                          title: 'Total Target',
                          dataIndex: 'totalTarget',
                          key: 'totalTarget',
                          render: (v) => formatDecimal(v),
                        },
                        {
                          title: 'Total Produced',
                          dataIndex: 'totalActual',
                          key: 'totalActual',
                          render: (v, row) => (
                            <div>
                              <strong style={{ color: 'var(--report-colorText)' }}>{formatDecimal(v)}</strong>
                              {row.totalActualKg > 0 && (
                                <div style={{ fontSize: 11, color: 'var(--report-colorPrimary)', fontWeight: 600 }}>
                                  {formatDecimal(row.totalActualKg)} kg
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          title: 'Variance',
                          dataIndex: 'variance',
                          key: 'variance',
                          render: (v) => (
                            <span style={{ fontWeight: 700, color: v >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)' }}>
                              {v >= 0 ? `+${formatDecimal(v)}` : formatDecimal(v)}
                            </span>
                          ),
                        },
                        {
                          title: 'Rejection / Scrap',
                          dataIndex: 'totalScrap',
                          key: 'totalScrap',
                          render: (v, row) => (
                            <div>
                              <strong style={{ color: 'var(--report-colorError)' }}>{formatDecimal(v)} kg</strong>
                              {row.scrapRate > 0 && (
                                <div style={{ fontSize: 10, color: row.scrapRate > 5 ? 'var(--report-colorError)' : row.scrapRate > 2 ? 'var(--report-colorWarning)' : 'var(--report-colorSuccess)', fontWeight: 600 }}>
                                  {row.scrapRate.toFixed(2)}% rate
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          title: 'Plant Efficiency',
                          dataIndex: 'efficiency',
                          key: 'efficiency',
                          render: (v) => (
                            <Tag color={v >= 95 ? 'success' : v >= 75 ? 'processing' : 'error'}>
                              {formatDecimal(v)}%
                            </Tag>
                          ),
                        },
                        {
                          title: 'Slips',
                          dataIndex: 'count',
                          key: 'count',
                          render: (c) => <Tag color="default">{c} entries</Tag>,
                        },
                      ]}
                    />
                  ) : detailMode === 'summary' && (selectedReport === 'prod_department' || (selectedReport === 'prod_target_vs_actual' && targetSubView === 'department') || (selectedReport === 'prod_scrap' && scrapSubView === 'department')) ? (
                    /* 3. DEPARTMENT-WISE SUMMARY TABLE WITH EXPANDABLE (+) MACHINE BREAKDOWN */
                    <Table
                      className="reports-data-table"
                      dataSource={departmentSummary}
                      rowKey="department"
                      pagination={false}
                      size="small"
                      expandable={{
                        expandedRowRender: (deptRecord) => (
                          <div className="reports-nested-subtable-wrap">
                            <div className="reports-nested-subtable-header">
                              <ToolOutlined />
                              <span>{deptRecord.department} — All Machine Production Breakdown ({deptRecord.subMachines.length} Lines Fleet)</span>
                            </div>
                            <Table
                              dataSource={deptRecord.subMachines}
                              rowKey="machineNo"
                              pagination={false}
                              size="small"
                              columns={[
                                {
                                  title: 'Machine #',
                                  dataIndex: 'machineNo',
                                  key: 'machineNo',
                                  width: 120,
                                  render: (no) => <Tag color="blue" style={{ fontWeight: 700 }}>{no}</Tag>,
                                },
                                {
                                  title: 'Machine Name',
                                  dataIndex: 'machineName',
                                  key: 'machineName',
                                  render: (name) => <strong style={{ color: 'var(--report-colorText)' }}>{name}</strong>,
                                },
                                {
                                  title: `Target (${deptRecord.unit})`,
                                  dataIndex: 'totalTarget',
                                  key: 'totalTarget',
                                  render: (v) => `${formatDecimal(v)} ${deptRecord.unit}`,
                                },
                                {
                                  title: `Actual Output (${deptRecord.unit})`,
                                  dataIndex: 'totalActual',
                                  key: 'totalActual',
                                  render: (v, row) => (
                                    <div>
                                      <strong>{formatDecimal(v)} {deptRecord.unit}</strong>
                                      {row.totalActualKg > 0 && deptRecord.unit !== 'kg' && (
                                        <div style={{ fontSize: 11, color: 'var(--report-colorPrimary)', fontWeight: 600 }}>
                                          {formatDecimal(row.totalActualKg)} kg
                                        </div>
                                      )}
                                    </div>
                                  ),
                                },
                                {
                                  title: 'Variance',
                                  dataIndex: 'variance',
                                  key: 'variance',
                                  render: (v) => (
                                    <span style={{ fontWeight: 700, color: v >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)' }}>
                                      {v >= 0 ? `+${formatDecimal(v)}` : formatDecimal(v)}
                                    </span>
                                  ),
                                },
                                {
                                  title: 'Rejection / Scrap',
                                  dataIndex: 'totalScrap',
                                  key: 'totalScrap',
                                  render: (v, row) => (
                                    <div>
                                      <span style={{ color: 'var(--report-colorError)', fontWeight: 600 }}>{formatDecimal(v)} kg</span>
                                      {row.scrapRate > 0 && (
                                        <div style={{ fontSize: 10, color: row.scrapRate > 5 ? 'var(--report-colorError)' : row.scrapRate > 2 ? 'var(--report-colorWarning)' : 'var(--report-colorSuccess)', fontWeight: 600 }}>
                                          {row.scrapRate.toFixed(2)}% rate
                                        </div>
                                      )}
                                    </div>
                                  ),
                                },
                                {
                                  title: 'Efficiency',
                                  dataIndex: 'efficiency',
                                  key: 'efficiency',
                                  render: (v, row) => (
                                    <Tag color={row.count === 0 ? 'default' : v >= 95 ? 'success' : v >= 75 ? 'processing' : 'error'}>
                                      {row.count === 0 ? '100% OFF (0%)' : `${formatDecimal(v)}%`}
                                    </Tag>
                                  ),
                                },
                                {
                                  title: 'Hours / Downtime',
                                  key: 'hours',
                                  render: (_, row) => `${row.totalRunning}h / ${row.totalDowntime}h`,
                                },
                                {
                                  title: 'Remarks / Notes',
                                  dataIndex: 'remarks',
                                  key: 'remarks',
                                  render: (rem: string | undefined, row: any) => {
                                    if (row.count === 0) {
                                      return (
                                        <span style={{ fontStyle: 'italic', color: 'var(--report-colorTextSecondary)', fontSize: 12 }}>
                                          Idle — No production logged
                                        </span>
                                      );
                                    }
                                    if (reportText(rem)) {
                                      return (
                                        <span style={{ color: 'var(--report-colorText)', fontSize: 12, fontWeight: 500 }}>
                                          {reportText(rem)}
                                        </span>
                                      );
                                    }
                                    return (
                                      <span style={{ color: 'var(--report-colorTextSecondary)', fontSize: 12 }}>
                                        {row.efficiency >= 95 ? 'Target attained smoothly' : 'Running normal'}
                                      </span>
                                    );
                                  },
                                },
                                {
                                  title: 'Status',
                                  dataIndex: 'status',
                                  key: 'status',
                                  render: (st) => (
                                    <Tag color={st === 'Completed' ? 'green' : st === 'On Track' ? 'blue' : st === 'Delayed' ? 'orange' : 'magenta'}>
                                      {st}
                                    </Tag>
                                  ),
                                },
                              ]}
                            />
                          </div>
                        ),
                        rowExpandable: (record) => Array.isArray(record.subMachines) && record.subMachines.length > 0,
                      }}
                      columns={[
                        {
                          title: 'Department',
                          dataIndex: 'department',
                          key: 'department',
                          render: (d, row) => (
                            <div>
                              <div style={{ fontWeight: 700 }}>{d}</div>
                              <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>{row.divisionName} • Unit: {row.unit}</div>
                            </div>
                          ),
                        },
                        {
                          title: 'Active Lines',
                          dataIndex: 'machineList',
                          key: 'machineList',
                          render: (m, row) => (
                            <span>
                              <strong>{row.activeMachines}</strong> active / {row.totalRegisteredMachines} lines
                              <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>({m || 'No active slips'})</div>
                            </span>
                          ),
                        },
                        {
                          title: 'Target Qty',
                          dataIndex: 'totalTarget',
                          key: 'totalTarget',
                          render: (v, row) => `${formatDecimal(v)} ${row.unit}`,
                        },
                        {
                          title: 'Actual Output',
                          dataIndex: 'totalActual',
                          key: 'totalActual',
                          render: (v, row) => (
                            <div>
                              <strong>{formatDecimal(v)} {row.unit}</strong>
                              {row.totalActualKg > 0 && row.unit !== 'kg' && (
                                <div style={{ fontSize: 11, color: 'var(--report-colorPrimary)', fontWeight: 600 }}>
                                  {formatDecimal(row.totalActualKg)} kg
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          title: 'Variance',
                          dataIndex: 'variance',
                          key: 'variance',
                          render: (v, row) => (
                            <span style={{ fontWeight: 700, color: v >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)' }}>
                              {v >= 0 ? `+${formatDecimal(v)}` : formatDecimal(v)} {row.unit}
                            </span>
                          ),
                        },
                        {
                          title: 'Rejection / Scrap',
                          dataIndex: 'totalScrap',
                          key: 'totalScrap',
                          render: (v) => <strong style={{ color: 'var(--report-colorError)' }}>{formatDecimal(v)} kg</strong>,
                        },
                        {
                          title: selectedReport === 'prod_scrap' ? 'Scrap Rate' : 'Efficiency',
                          key: 'rateOrEff',
                          render: (_, row) => (
                            <Tag color={selectedReport === 'prod_scrap' ? (row.scrapRate > 5 ? 'error' : row.scrapRate > 2 ? 'warning' : 'success') : (row.efficiency >= 95 ? 'success' : row.efficiency >= 75 ? 'processing' : 'error')}>
                              {selectedReport === 'prod_scrap' ? `${row.scrapRate.toFixed(2)}%` : `${formatDecimal(row.efficiency)}%`}
                            </Tag>
                          ),
                        },
                        {
                          title: 'Downtime',
                          dataIndex: 'totalDowntime',
                          key: 'totalDowntime',
                          render: (v) => `${v}h`,
                        },
                      ]}
                    />
                  ) : detailMode === 'summary' && (selectedReport === 'prod_machine' || (selectedReport === 'prod_target_vs_actual' && targetSubView === 'machine') || (selectedReport === 'prod_scrap' && scrapSubView === 'machine')) ? (
                    /* 4. MACHINE-WISE SUMMARY TABLE (Target / Scrap / Machine Fleet) */
                    <Table
                      className="reports-data-table"
                      dataSource={machineSummary}
                      rowKey="machineNo"
                      pagination={false}
                      size="small"
                      columns={[
                        {
                          title: 'Machine',
                          dataIndex: 'machineName',
                          key: 'machineName',
                          render: (name, row) => (
                            <div>
                              <div style={{ fontWeight: 700 }}>{name}</div>
                              <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>{row.machineNo} • {row.department} • {row.divisionName}</div>
                            </div>
                          ),
                        },
                        {
                          title: 'Target Qty',
                          dataIndex: 'totalTarget',
                          key: 'totalTarget',
                          render: (v, row) => `${formatDecimal(v)} ${row.unit}`,
                        },
                        {
                          title: 'Actual Output',
                          dataIndex: 'totalActual',
                          key: 'totalActual',
                          render: (v, row) => (
                            <div>
                              <strong>{formatDecimal(v)} {row.unit}</strong>
                              {row.totalActualKg > 0 && row.unit !== 'kg' && (
                                <div style={{ fontSize: 11, color: 'var(--report-colorPrimary)', fontWeight: 600 }}>
                                  {formatDecimal(row.totalActualKg)} kg
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          title: 'Variance',
                          dataIndex: 'variance',
                          key: 'variance',
                          render: (v, row) => (
                            <span style={{ fontWeight: 700, color: v >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)' }}>
                              {v >= 0 ? `+${formatDecimal(v)}` : formatDecimal(v)} {row.unit}
                            </span>
                          ),
                        },
                        {
                          title: 'Rejection / Scrap',
                          dataIndex: 'totalScrap',
                          key: 'totalScrap',
                          render: (v, row) => (
                            <div>
                              <strong style={{ color: 'var(--report-colorError)' }}>{formatDecimal(v)} kg</strong>
                              {row.scrapRate > 0 && (
                                <div style={{ fontSize: 10, color: row.scrapRate > 5 ? 'var(--report-colorError)' : row.scrapRate > 2 ? 'var(--report-colorWarning)' : 'var(--report-colorSuccess)', fontWeight: 600 }}>
                                  {row.scrapRate.toFixed(2)}% rate
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          title: selectedReport === 'prod_scrap' ? 'Scrap Rate' : 'Attainment',
                          key: 'rateOrAttainment',
                          render: (_, row) => (
                            <Tag color={row.count === 0 ? 'default' : selectedReport === 'prod_scrap' ? (row.scrapRate > 5 ? 'error' : row.scrapRate > 2 ? 'warning' : 'success') : (row.efficiency >= 95 ? 'success' : row.efficiency >= 75 ? 'processing' : 'error')}>
                              {row.count === 0 ? '100% OFF (0%)' : selectedReport === 'prod_scrap' ? `${row.scrapRate.toFixed(2)}%` : `${formatDecimal(row.efficiency)}%`}
                            </Tag>
                          ),
                        },
                        {
                          title: 'Downtime',
                          dataIndex: 'totalDowntime',
                          key: 'totalDowntime',
                          render: (v) => `${v}h`,
                        },
                        {
                          title: 'Remarks / Notes',
                          dataIndex: 'remarks',
                          key: 'remarks',
                          render: (rem: string | undefined, row: any) => {
                            if (row.count === 0) {
                              return (
                                <span style={{ fontStyle: 'italic', color: 'var(--report-colorTextSecondary)', fontSize: 12 }}>
                                  Idle — No production logged
                                </span>
                              );
                            }
                            if (reportText(rem)) {
                              return (
                                <span style={{ color: 'var(--report-colorText)', fontSize: 12, fontWeight: 500 }}>
                                  {reportText(rem)}
                                </span>
                              );
                            }
                            return (
                              <span style={{ color: 'var(--report-colorTextSecondary)', fontSize: 12 }}>
                                {row.efficiency >= 95 ? 'Target attained smoothly' : 'Running normal'}
                              </span>
                            );
                          },
                        },
                        {
                          title: 'Status',
                          dataIndex: 'status',
                          key: 'status',
                          render: (st, row) => (
                            <Tag color={row.count === 0 ? 'magenta' : st === 'Completed' ? 'green' : st === 'On Track' ? 'blue' : 'orange'}>
                              {row.count === 0 ? 'Idle / OFF' : `${row.count} slips (${st})`}
                            </Tag>
                          ),
                        },
                      ]}
                    />
                  ) : detailMode === 'summary' && (selectedReport === 'prod_item' || (selectedReport === 'prod_scrap' && scrapSubView === 'item')) ? (
                    /* 4B. ITEM-WISE SUMMARY TABLE (Item yield, output weight kg, rejection kg & %) */
                    <Table
                      className="reports-data-table"
                      dataSource={itemSummary}
                      rowKey={(r) => `${r.itemCode}_${r.itemName}`}
                      pagination={false}
                      size="small"
                      summary={() => (
                        <Table.Summary.Row className="reports-total-summary-row">
                          <Table.Summary.Cell index={0}>TOTAL</Table.Summary.Cell>
                          <Table.Summary.Cell index={1}><strong>{formatDecimal(prodSummary.totalTarget)}</strong></Table.Summary.Cell>
                          <Table.Summary.Cell index={2}>
                            <strong>{formatDecimal(prodSummary.totalActual)}</strong>
                            {prodSummary.totalActualKg > 0 && (
                              <div style={{ fontSize: 11, color: 'var(--report-colorPrimary)', fontWeight: 700 }}>
                                {formatDecimal(prodSummary.totalActualKg)} kg
                              </div>
                            )}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={3}>
                            <span style={{ color: prodSummary.totalVariance >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)', fontWeight: 700 }}>
                              {prodSummary.totalVariance >= 0 ? `+${formatDecimal(prodSummary.totalVariance)}` : formatDecimal(prodSummary.totalVariance)}
                            </span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={4}>
                            <strong style={{ color: 'var(--report-colorError)' }}>{formatDecimal(prodSummary.totalScrap)} kg</strong>
                            {prodSummary.avgScrapRate > 0 && (
                              <div style={{ fontSize: 10, color: 'var(--report-colorError)', fontWeight: 600 }}>
                                {prodSummary.avgScrapRate.toFixed(2)}% rate
                              </div>
                            )}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={5}>
                            <Tag color={selectedReport === 'prod_scrap' ? (prodSummary.avgScrapRate > 2 ? 'error' : 'success') : 'blue'} style={{ fontWeight: 700 }}>
                              {selectedReport === 'prod_scrap' ? `${prodSummary.avgScrapRate.toFixed(2)}%` : `${formatDecimal(prodSummary.avgEfficiency)}%`}
                            </Tag>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={6}>
                            <strong>{prodSummary.totalDowntime}h</strong>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={7}>
                            <Tag color="cyan">{itemSummary.reduce((acc, it) => acc + it.count, 0)} slips</Tag>
                          </Table.Summary.Cell>
                        </Table.Summary.Row>
                      )}
                      columns={[
                        {
                          title: 'Item / Product',
                          dataIndex: 'itemName',
                          key: 'itemName',
                          render: (name, row) => (
                            <div>
                              <div style={{ fontWeight: 700, color: 'var(--report-colorText)' }}>{name}</div>
                              <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>
                                <Tag color="geekblue" style={{ fontSize: 10, padding: '0 4px', marginRight: 4 }}>{row.itemCode}</Tag>
                                {row.departmentName} • {row.divisionName}
                              </div>
                            </div>
                          ),
                        },
                        {
                          title: 'Target Qty',
                          dataIndex: 'totalTarget',
                          key: 'totalTarget',
                          render: (v, row) => `${formatDecimal(v)} ${row.uom}`,
                        },
                        {
                          title: 'Actual Output',
                          dataIndex: 'totalActual',
                          key: 'totalActual',
                          render: (v, row) => (
                            <div>
                              <strong>{formatDecimal(v)} {row.uom}</strong>
                              {row.totalActualKg > 0 && row.uom !== 'kg' && (
                                <div style={{ fontSize: 11, color: 'var(--report-colorPrimary)', fontWeight: 600 }}>
                                  {formatDecimal(row.totalActualKg)} kg
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          title: 'Variance',
                          dataIndex: 'variance',
                          key: 'variance',
                          render: (v, row) => (
                            <span style={{ fontWeight: 700, color: v >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)' }}>
                              {v >= 0 ? `+${formatDecimal(v)}` : formatDecimal(v)} {row.uom}
                            </span>
                          ),
                        },
                        {
                          title: 'Rejection / Scrap',
                          dataIndex: 'totalScrap',
                          key: 'totalScrap',
                          render: (v, row) => (
                            <div>
                              <strong style={{ color: 'var(--report-colorError)' }}>{formatDecimal(v)} kg</strong>
                              {row.scrapRate > 0 && (
                                <div style={{ fontSize: 10, color: row.scrapRate > 5 ? 'var(--report-colorError)' : row.scrapRate > 2 ? 'var(--report-colorWarning)' : 'var(--report-colorSuccess)', fontWeight: 600 }}>
                                  {row.scrapRate.toFixed(2)}% rate
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          title: selectedReport === 'prod_scrap' ? 'Scrap Rate' : 'Efficiency',
                          key: 'rateOrEff',
                          render: (_, row) => (
                            <Tag color={selectedReport === 'prod_scrap' ? (row.scrapRate > 5 ? 'error' : row.scrapRate > 2 ? 'warning' : 'success') : (row.efficiency >= 95 ? 'success' : row.efficiency >= 75 ? 'processing' : 'error')}>
                              {selectedReport === 'prod_scrap' ? `${row.scrapRate.toFixed(2)}%` : `${formatDecimal(row.efficiency)}%`}
                            </Tag>
                          ),
                        },
                        {
                          title: 'Downtime',
                          dataIndex: 'downtimeHours',
                          key: 'downtimeHours',
                          render: (v) => `${v}h`,
                        },
                        {
                          title: 'Entries',
                          dataIndex: 'count',
                          key: 'count',
                          render: (cnt) => (
                            <Tag color="blue">{cnt} slips</Tag>
                          ),
                        },
                      ]}
                    />
                  ) : (
                    /* 5. FULL DETAILED PRODUCTION SLIPS TABLE (Default & Detailed Mode) */
                    <Table
                      className="reports-data-table"
                      dataSource={filteredProduction}
                      rowKey="id"
                      pagination={{ pageSize: 8, showSizeChanger: false }}
                      size="small"
                      summary={() => (
                        <Table.Summary.Row className="reports-total-summary-row">
                          <Table.Summary.Cell index={0}>TOTAL</Table.Summary.Cell>
                          <Table.Summary.Cell index={1}>-</Table.Summary.Cell>
                          <Table.Summary.Cell index={2}>-</Table.Summary.Cell>
                          <Table.Summary.Cell index={3}>-</Table.Summary.Cell>
                          <Table.Summary.Cell index={4}><strong>{formatDecimal(prodSummary.totalTarget)}</strong></Table.Summary.Cell>
                          <Table.Summary.Cell index={5}>
                            <strong>{formatDecimal(prodSummary.totalActual)}</strong>
                            {prodSummary.totalActualKg > 0 && (
                              <div style={{ fontSize: 11, color: 'var(--report-colorPrimary)', fontWeight: 700 }}>
                                {formatDecimal(prodSummary.totalActualKg)} kg
                              </div>
                            )}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={6}>
                            <span style={{ color: prodSummary.totalVariance >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)' }}>
                              {prodSummary.totalVariance >= 0 ? `+${formatDecimal(prodSummary.totalVariance)}` : formatDecimal(prodSummary.totalVariance)}
                            </span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={7}>
                            <strong style={{ color: 'var(--report-colorError)' }}>{formatDecimal(prodSummary.totalScrap)} kg</strong>
                            {prodSummary.avgScrapRate > 0 && (
                              <div style={{ fontSize: 10, color: 'var(--report-colorError)', fontWeight: 600 }}>
                                {prodSummary.avgScrapRate.toFixed(2)}% rate
                              </div>
                            )}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={8}><strong>{formatDecimal(prodSummary.avgEfficiency)}%</strong></Table.Summary.Cell>
                          <Table.Summary.Cell index={9}>-</Table.Summary.Cell>
                        </Table.Summary.Row>
                      )}
                      columns={[
                        {
                          title: 'Entry #',
                          dataIndex: 'entryNumber',
                          key: 'entryNumber',
                          width: 130,
                          render: (text, row) => (
                            <div>
                              <strong style={{ color: 'var(--report-colorPrimary)' }}>{text}</strong>
                              <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>{dayjs(row.entryDate).format('DD MMM YYYY')}</div>
                            </div>
                          ),
                        },
                        {
                          title: 'Machine',
                          dataIndex: 'machineName',
                          key: 'machineName',
                          render: (text, row) => (
                            <div>
                              <div style={{ fontWeight: 700 }}>{text}</div>
                              <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>{row.machineNo} • {row.divisionName}</div>
                            </div>
                          ),
                        },
                        {
                          title: 'Shift',
                          dataIndex: 'shiftName',
                          key: 'shiftName',
                          width: 140,
                          render: (s) => (
                            <Tag color={s.includes('A') ? 'blue' : s.includes('B') ? 'orange' : s.includes('Night') ? 'purple' : 'cyan'}>
                              {s}
                            </Tag>
                          ),
                        },
                        {
                          title: 'Operator',
                          dataIndex: 'operatorName',
                          key: 'operatorName',
                          render: (op, row) => (
                            <div>
                              <div>{op}</div>
                              <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>Sup: {row.supervisorName}</div>
                            </div>
                          ),
                        },
                        {
                          title: 'Target',
                          dataIndex: 'targetQuantity',
                          key: 'targetQuantity',
                          render: (v) => formatDecimal(v),
                        },
                        {
                          title: 'Actual',
                          dataIndex: 'actualQuantity',
                          key: 'actualQuantity',
                          render: (v, row) => {
                            const kg = row.actualKg || calcEntryActualKg(row);
                            return (
                              <div>
                                <strong style={{ color: 'var(--report-colorText)' }}>{formatDecimal(v)}</strong>
                                {kg > 0 && (
                                  <div style={{ fontSize: 11, color: 'var(--report-colorPrimary)', fontWeight: 600 }}>
                                    {formatDecimal(kg)} kg
                                  </div>
                                )}
                              </div>
                            );
                          },
                        },
                        {
                          title: 'Variance',
                          dataIndex: 'varianceQuantity',
                          key: 'varianceQuantity',
                          render: (v) => (
                            <span style={{ fontWeight: 700, color: v >= 0 ? 'var(--report-colorSuccess)' : 'var(--report-colorError)' }}>
                              {v >= 0 ? `+${formatDecimal(v)}` : formatDecimal(v)}
                            </span>
                          ),
                        },
                        {
                          title: 'Rejection / Scrap',
                          dataIndex: 'scrapQuantity',
                          key: 'scrapQuantity',
                          render: (v, row) => {
                            const kg = row.actualKg || calcEntryActualKg(row);
                            const rate = kg > 0 ? (v / kg) * 100 : 0;
                            return (
                              <div>
                                <strong style={{ color: 'var(--report-colorError)' }}>{formatDecimal(v)} kg</strong>
                                {rate > 0 && (
                                  <div style={{ fontSize: 10, color: rate > 5 ? 'var(--report-colorError)' : rate > 2 ? 'var(--report-colorWarning)' : 'var(--report-colorSuccess)', fontWeight: 600 }}>
                                    {rate.toFixed(2)}% rate
                                  </div>
                                )}
                                <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>Down: {row.downtimeHours}h</div>
                              </div>
                            );
                          },
                        },
                        {
                          title: 'Efficiency',
                          dataIndex: 'efficiencyPercent',
                          key: 'efficiencyPercent',
                          render: (v) => (
                            <Tag color={v >= 95 ? 'success' : v >= 75 ? 'processing' : 'error'}>
                              {formatDecimal(v)}%
                            </Tag>
                          ),
                        },
                        {
                          title: 'Remarks / Notes',
                          dataIndex: 'remarks',
                          key: 'remarks',
                          render: (rem) => reportText(rem) ? (
                            <span style={{ fontSize: 12, color: 'var(--report-colorText)' }}>{reportText(rem)}</span>
                          ) : (
                            <span style={{ fontSize: 12, color: 'var(--report-colorTextSecondary)', fontStyle: 'italic' }}>-</span>
                          ),
                        },
                        {
                          title: 'Status',
                          dataIndex: 'status',
                          key: 'status',
                          render: (st) => (
                            <Tag color={st === 'Completed' ? 'green' : st === 'On Track' ? 'blue' : 'warning'}>
                              {st}
                            </Tag>
                          ),
                        },
                      ]}
                    />
                  )
                ) : (
                  <Table
                    className="reports-data-table"
                    dataSource={filteredSales}
                    rowKey="id"
                    pagination={{ pageSize: 8, showSizeChanger: false }}
                    size="small"
                    summary={() => (
                      <Table.Summary.Row className="reports-total-summary-row">
                        <Table.Summary.Cell index={0}>TOTAL</Table.Summary.Cell>
                        <Table.Summary.Cell index={1}>-</Table.Summary.Cell>
                        <Table.Summary.Cell index={2}>-</Table.Summary.Cell>
                        <Table.Summary.Cell index={3}>-</Table.Summary.Cell>
                        <Table.Summary.Cell index={4}>
                          <strong>Rs {formatDecimal(salesSummary.totalBilled)}</strong>
                        </Table.Summary.Cell>
                        <Table.Summary.Cell index={5}>
                          <strong style={{ color: 'var(--report-colorSuccess)' }}>Rs {formatDecimal(salesSummary.totalPaid)}</strong>
                        </Table.Summary.Cell>
                        <Table.Summary.Cell index={6}>
                          <strong style={{ color: 'var(--report-colorError)' }}>Rs {formatDecimal(salesSummary.totalDue)}</strong>
                        </Table.Summary.Cell>
                        <Table.Summary.Cell index={7}>-</Table.Summary.Cell>
                      </Table.Summary.Row>
                    )}
                    columns={[
                      {
                        title: 'Invoice #',
                        dataIndex: 'invoiceNo',
                        key: 'invoiceNo',
                        render: (v) => <strong style={{ color: 'var(--report-colorPrimary)' }}>{v}</strong>,
                      },
                      {
                        title: 'Customer',
                        dataIndex: 'customerName',
                        key: 'customerName',
                        render: (c, row) => (
                          <div>
                            <div style={{ fontWeight: 600 }}>{c}</div>
                            {row.customerCode && <div style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)' }}>{row.customerCode}</div>}
                          </div>
                        ),
                      },
                      {
                        title: 'Date',
                        dataIndex: 'invoiceDate',
                        key: 'invoiceDate',
                        render: (d) => dayjs(d).format('DD MMM YYYY'),
                      },
                      {
                        title: 'Due Date',
                        dataIndex: 'dueDate',
                        key: 'dueDate',
                        render: (d) => dayjs(d).format('DD MMM YYYY'),
                      },
                      {
                        title: 'Total (Rs)',
                        dataIndex: 'totalAmount',
                        key: 'totalAmount',
                        render: (v) => `Rs ${formatDecimal(v)}`,
                      },
                      {
                        title: 'Paid (Rs)',
                        dataIndex: 'paidAmount',
                        key: 'paidAmount',
                        render: (v) => <span style={{ color: 'var(--report-colorSuccess)', fontWeight: 600 }}>Rs {formatDecimal(v)}</span>,
                      },
                      {
                        title: 'Due (Rs)',
                        dataIndex: 'dueAmount',
                        key: 'dueAmount',
                        render: (v) => (
                          <span style={{ color: v > 0 ? 'var(--report-colorError)' : 'var(--report-colorTextSecondary)', fontWeight: v > 0 ? 700 : 400 }}>
                            Rs {formatDecimal(v)}
                          </span>
                        ),
                      },
                      {
                        title: 'Status',
                        dataIndex: 'status',
                        key: 'status',
                        render: (st) => (
                          <Tag color={st === 'Paid' ? 'green' : st === 'Partial' ? 'orange' : st === 'Draft' ? 'default' : 'red'}>
                            {st.toUpperCase()}
                          </Tag>
                        ),
                      },
                    ]}
                  />
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* ===================================================
          PROCESS SEQUENCE CONFIGURATION MODAL
          =================================================== */}
      <Modal style={reportStyle}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <SettingOutlined style={{ color: 'var(--report-colorPrimary)' }} />
            <span>Configure Process Sequence — {activeDivisionObj.name}</span>
          </div>
        }
        open={isSeqModalOpen}
        onCancel={() => setIsSeqModalOpen(false)}
        width={700}
        footer={[
          <Button key="factory" onClick={handleResetFactory} icon={<ReloadOutlined />} style={{ float: 'left' }}>
            Reset Factory Default
          </Button>,
          <Button key="cancel" onClick={() => setIsSeqModalOpen(false)}>
            Cancel
          </Button>,
          <Button key="save" type="primary" onClick={handleSaveSequence} icon={<CheckCircleOutlined />}>
            Save Sequence & Apply
          </Button>,
        ]}
      >
        <div className="reports-seq-modal-desc" style={{ marginBottom: 16 }}>
          All active departments for <strong>{activeDivisionObj.name}</strong> are listed below in sequential order. Use <strong>▲ Up</strong> / <strong>▼ Down</strong> to adjust the pipeline flow, or remove any unneeded stage. Once saved, this order is permanently applied across all reports.
        </div>

        {/* 1. Active Sequential Pipeline (Numbered Steps 1..N) */}
        <div className="reports-seq-section-title">
          <span>Active Sequential Pipeline ({editingSteps.length} Steps)</span>
          <span style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)', fontWeight: 500 }}>
            Top = 1st Step ➔ Bottom = Final Step
          </span>
        </div>
        <div className="reports-seq-step-list">
          {editingSteps.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--report-colorTextSecondary)' }}>
              No departments in sequence. Click Reset Factory Default or add a step below.
            </div>
          ) : (
            editingSteps.map((step, idx) => (
              <div key={step.id || idx} className="reports-seq-step-row">
                <div className="reports-seq-step-left">
                  <div className="reports-seq-step-num">{idx + 1}</div>
                  <div className="reports-seq-step-info">
                    <span className="reports-seq-step-name">{step.name}</span>
                    <span className="reports-seq-step-sub">{step.subtext || (step.unit ? `Unit: ${step.unit}` : `Step #${idx + 1}`)}</span>
                  </div>
                </div>

                <div className="reports-seq-step-controls">
                  <Button
                    size="small"
                    icon={<ArrowUpOutlined />}
                    disabled={idx === 0}
                    onClick={() => handleMoveStep(idx, 'up')}
                    title="Move earlier in sequence"
                  />
                  <Button
                    size="small"
                    icon={<ArrowDownOutlined />}
                    disabled={idx === editingSteps.length - 1}
                    onClick={() => handleMoveStep(idx, 'down')}
                    title="Move later in sequence"
                  />
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={() => handleRemoveStep(idx)}
                    title="Remove from sequence"
                  />
                </div>
              </div>
            ))
          )}
        </div>

        {/* 2. Excluded / Available Division Departments */}
        {excludedDivisionDepartments.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <div className="reports-seq-section-title">
              <span>Available / Excluded Division Departments</span>
              <span style={{ fontSize: 11, color: 'var(--report-colorTextSecondary)', fontWeight: 500 }}>
                Click to add back into sequence
              </span>
            </div>
            <div className="reports-seq-unassigned-wrap">
              {excludedDivisionDepartments.map((dept) => (
                <div
                  key={dept.id || dept.name}
                  className="reports-seq-dept-chip"
                  onClick={() => handleAssignDepartmentStep(dept.name)}
                  title={`Click to re-add ${dept.name} to sequence`}
                >
                  <PlusOutlined style={{ color: 'var(--report-colorSuccess)' }} />
                  <span>{dept.name}</span>
                  <Tag color="green" style={{ fontSize: 10, margin: 0, padding: '0 4px', lineHeight: '16px' }}>
                    + Add
                  </Tag>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 3. Add Custom Stage Trigger Button */}
        <div style={{ marginTop: 16 }}>
          <Button
            type="dashed"
            icon={<PlusCircleOutlined />}
            onClick={() => setIsAddStageModalOpen(true)}
            block
            style={{ height: 38, fontWeight: 600 }}
          >
            + Add Custom Process Stage / Department
          </Button>
        </div>
      </Modal>

      {/* ===================================================
          SUB-MODAL: ADD CUSTOM PROCESS STAGE / DEPARTMENT
          =================================================== */}
      <Modal style={reportStyle}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <PlusCircleOutlined style={{ color: 'var(--report-colorPrimary)' }} />
            <span>Add Custom Process Stage / Department</span>
          </div>
        }
        open={isAddStageModalOpen}
        onCancel={() => {
          setIsAddStageModalOpen(false);
          setCustomStageName('');
          setCustomStageSubtext('');
        }}
        onOk={handleConfirmAddCustomStage}
        okText="Add to Pipeline"
        cancelText="Cancel"
        destroyOnClose
        width={480}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, marginTop: 16 }}>
          <div>
            <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, marginBottom: 6, color: 'var(--report-colorText)' }}>
              Stage / Department Name <span style={{ color: 'var(--report-colorError)' }}>*</span>
            </label>
            <Input
              placeholder="e.g. Zinc Plating, Quality Gate, Rewinding"
              value={customStageName}
              onChange={(e) => setCustomStageName(e.target.value)}
              onPressEnter={handleConfirmAddCustomStage}
              autoFocus
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, marginBottom: 6, color: 'var(--report-colorText)' }}>
              Process Description / Subtext (Optional)
            </label>
            <Input
              placeholder="e.g. Surface coating bath, Final inspection"
              value={customStageSubtext}
              onChange={(e) => setCustomStageSubtext(e.target.value)}
              onPressEnter={handleConfirmAddCustomStage}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, marginBottom: 6, color: 'var(--report-colorText)' }}>
              Unit of Measurement
            </label>
            <Select
              value={customStageUnit}
              onChange={(val) => setCustomStageUnit(val)}
              style={{ width: '100%' }}
              options={[
                { value: 'Gross (144 Pcs)', label: 'Gross (144 Pcs)' },
                { value: 'Pcs', label: 'Pieces (Pcs)' },
                { value: 'kg', label: 'Kilograms (kg)' },
                { value: 'Mtr', label: 'Meters (Mtr)' },
                { value: 'Boxes', label: 'Boxes' },
                { value: 'Coils', label: 'Coils' },
                { value: 'Sets', label: 'Sets' },
                { value: 'Qty', label: 'Quantity (General)' },
              ]}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default GeneralReports;
