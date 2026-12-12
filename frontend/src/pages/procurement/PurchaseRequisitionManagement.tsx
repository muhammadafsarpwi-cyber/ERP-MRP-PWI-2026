import React, { useState, useEffect, useCallback, useRef } from 'react';
import { getCompanyName, getCompanyNameHtml } from '../../utils/companyProfile';
import { useLocation, useNavigate } from 'react-router-dom';
import './procurementResponsive.css';
import {
  Table, Button, Space, Tag, Form, Input, Select, App, Card, Modal, theme,
  Row, Col, DatePicker, Segmented, Tooltip, Popconfirm, Divider, Spin, Steps,
  InputNumber, Badge, Alert, Statistic,
} from 'antd';
import {
  PlusOutlined, EditOutlined, SearchOutlined, SendOutlined, CheckOutlined,
  CloseOutlined, ReloadOutlined, ApartmentOutlined, ShopOutlined, GlobalOutlined,
  FileDoneOutlined, InfoCircleOutlined, PartitionOutlined, DeleteOutlined, EyeOutlined,
  PrinterOutlined, CalendarOutlined, ClockCircleOutlined,
  FileTextOutlined, ThunderboltOutlined, AlertOutlined, SlidersOutlined,
  RiseOutlined, DollarCircleOutlined, WarningOutlined, SyncOutlined, ShoppingOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { triggerTabRefresh } from '../../services/tabSessionCache';
import ProcurementSaveSuccess from '../../components/procurement/ProcurementSaveSuccess';
import { ProcurementAdminActions, ProcurementDocActions, useConfirmedAction } from '../../components/procurement/procurementActions';
import { loadProcurementDoc } from '../../utils/procurementDocBuilders';
import { usePermission } from '../../hooks/usePermission';
import { useUserStore } from '../../store/userStore';
import { DraggableResizableModal } from '../../components/shared';
import PageHeader from '../../components/shared/PageHeader';
import { printHtmlContent } from '../../utils/printTemplates';
import PurchaseRequisitionItems, { repriceForCurrency, type RequisitionLine } from './PurchaseRequisitionItems';
import { plannerImportNote } from './plannerImportDraft';
import type { PlannerImportDraft, PlannerProcurementRouteState } from './plannerImportDraft';

export type StoreRequisitionDraft = Pick<PlannerImportDraft, 'companyId' | 'title' | 'lines'>
  & Partial<Pick<PlannerImportDraft, 'division' | 'requiredDate'>>
  & { warehouse?: Omit<PlannerImportDraft['warehouse'], 'divisionId'> & { divisionId?: string } };

type RequisitionDraft = StoreRequisitionDraft & Pick<Partial<PlannerImportDraft>, 'planner'>;
type RequisitionRouteState = PlannerProcurementRouteState & { storeRequisitionDraft?: StoreRequisitionDraft };

interface PurchaseRequisition {
  id: string;
  requisitionCode: string;
  title?: string;
  description?: string;
  requestType: string;
  requestedDeliveryDate?: string;
  department?: string;
  divisionId?: string;
  divisionName?: string;
  warehouseId?: string;
  warehouseName?: string;
  purchaseType?: string;
  status: string;
  projectCode?: string;
  notes?: string;
}

interface DivisionOption {
  id: string;
  code?: string;
  name: string;
}

interface DepartmentOption {
  id: string;
  code?: string;
  name: string;
  divisionId?: string;
}

const DEFAULT_DIVISIONS: DivisionOption[] = [
  { id: 'd1000000-0000-0000-0000-000000000001', code: 'DIV-001-SPI', name: 'Spoke Division' },
  { id: 'd1000000-0000-0000-0000-000000000002', code: 'DIV-002-CCD', name: 'Control Cable Division' },
  { id: '0653339b-94d0-4cc5-b880-e07908b2015f', code: 'DIV-003-NB', name: 'NB Division' },
  { id: '83ecd746-1cc9-4849-bec4-d00bcc3ceeec', code: 'DIV-004-MDE51', name: 'Main Division E-51' },
];

const DEFAULT_DEPARTMENTS: DepartmentOption[] = [
  // Spoke Plant (DIV-SPD)
  { id: 'd3000000-0000-0000-0000-000000000001', code: 'SPD-DEPT001', name: 'Straightener Department', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000002', code: 'SPD-DEPT002', name: 'Swagging Department', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000003', code: 'SPD-DEPT003', name: 'Spoke Production Department', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000004', code: 'SPD-DEPT004', name: 'Header Department', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000005', code: 'SPD-DEPT005', name: 'Nipple Department', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000006', code: 'SPD-DEPT006', name: 'Spoke Plating Department', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000007', code: 'SPD-DEPT007', name: 'Nipple Plating Department', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000008', code: 'SPD-DEPT008', name: 'Spoke Packing Department', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd3000000-0000-0000-0000-000000000009', code: 'SPD-DEPT009', name: 'Facility Maintenance (SPD)', divisionId: 'd1000000-0000-0000-0000-000000000001' },

  // Control Cable Plant (DIV-CCD)
  { id: 'd3000000-0000-0000-0000-000000000010', code: 'CCD-DEPT001', name: 'Flattening Department', divisionId: 'd1000000-0000-0000-0000-000000000002' },
  { id: 'd3000000-0000-0000-0000-000000000011', code: 'CCD-DEPT002', name: 'Spiral Department', divisionId: 'd1000000-0000-0000-0000-000000000002' },
  { id: 'd3000000-0000-0000-0000-000000000012', code: 'CCD-DEPT003', name: 'PVC Extrusion Department', divisionId: 'd1000000-0000-0000-0000-000000000002' },
  { id: 'd3000000-0000-0000-0000-000000000013', code: 'CCD-DEPT004', name: 'CCD Packing Department', divisionId: 'd1000000-0000-0000-0000-000000000002' },
  { id: 'd8cf64a6-ebfc-4a94-a807-4960d3166752', code: 'CCD-DEPT111', name: 'CCD Stores', divisionId: 'd1000000-0000-0000-0000-000000000002' },

  // Central Departments
  { id: '959c34f7-b712-473f-975a-330535f0229d', code: 'CENT-SC', name: 'Supply Chain & Procurement', divisionId: '3f222d46-6f96-44f6-9ead-27467c7e93a1' },
  { id: '89e75347-5f07-400e-81b4-da06faaec104', code: 'CENT-MAINT', name: 'Central Engineering & Maintenance', divisionId: '83ecd746-1cc9-4849-bec4-d00bcc3ceeec' },
  { id: '29915792-70af-4bb0-be28-17bc77226c77', code: 'CENT-QE', name: 'Quality Assurance & Engineering', divisionId: 'a6b0f919-fcfc-4e31-85e0-ebd35766f9c2' },
  { id: 'fe0d5e8b-7cd2-428b-815b-5e32638ffd0a', code: 'CENT-IT', name: 'IT & Systems', divisionId: '83ecd746-1cc9-4849-bec4-d00bcc3ceeec' },
  { id: 'c50825a6-5ff0-49cf-9e6a-db832a4eb576', code: 'CENT-FIN', name: 'Accounts & Finance', divisionId: '9efc527e-811d-4b45-92ea-4a562ab212cc' },
  { id: 'cd29a8bb-6564-412c-92f4-89876d6a4368', code: 'CENT-HR', name: 'Human Resources', divisionId: '9efc527e-811d-4b45-92ea-4a562ab212cc' },
  { id: '02a79d88-033b-4401-979b-ff0ee7b4f756', code: 'CENT-ADM', name: 'Administration & Security', divisionId: '9efc527e-811d-4b45-92ea-4a562ab212cc' },
];

const DEFAULT_WAREHOUSES: Array<{ id: string; warehouseCode: string; name: string; warehouseType?: string; divisionId?: string }> = [
  // Spoke Division Stores & Warehouses
  { id: '2ec20775-616c-4c6e-818e-1f76912d6dfa', warehouseCode: 'SPI-ST-001', name: 'ST Straightener Department', warehouseType: 'WORK_IN_PROGRESS', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'd5685ddf-923a-4f7c-ba19-a5715cafa02e', warehouseCode: 'SPI-SW-002', name: 'SW Swagging Department', warehouseType: 'WORK_IN_PROGRESS', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'a70e0a7e-2ffa-47e4-83a9-c894d9dff41b', warehouseCode: 'SPI-PL-004', name: 'SPL Spoke Plating Department', warehouseType: 'WORK_IN_PROGRESS', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'a4c9ee6c-938f-4c34-b293-6686cfc3add3', warehouseCode: 'RM-002-SPI', name: 'SPI Raw Material Warehouse', warehouseType: 'RAW_MATERIAL', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: 'cf5c9db8-5e84-41d5-a4b4-988b8dfd122d', warehouseCode: 'WH-002', name: 'SPI Nipple Packing Warehouse', warehouseType: 'FINISHED_GOODS', divisionId: 'd1000000-0000-0000-0000-000000000001' },
  { id: '2f6aabde-69c1-4068-a0ea-b0fe1b8fb0b5', warehouseCode: 'SPI-FGDW-001', name: 'SPI FG Dispatch Warehouse', warehouseType: 'FINISHED_GOODS', divisionId: 'd1000000-0000-0000-0000-000000000001' },

  // Control Cable Division Stores
  { id: '64a9a1b1-dee5-4da4-ab3e-ae68d04999a7', warehouseCode: 'CCD-FT-001', name: 'FT Production Department', warehouseType: 'WORK_IN_PROGRESS', divisionId: 'd1000000-0000-0000-0000-000000000002' },
  { id: 'dc212cb0-364c-47ba-88db-1bde18f842de', warehouseCode: 'CCD-SP-002', name: 'SP Production Department', warehouseType: 'WORK_IN_PROGRESS', divisionId: 'd1000000-0000-0000-0000-000000000002' },
  { id: '37dac1e5-a0b9-479a-b63e-3849a0dd0dd8', warehouseCode: 'CCD-PVC-003', name: 'PVC Production Department', warehouseType: 'WORK_IN_PROGRESS', divisionId: 'd1000000-0000-0000-0000-000000000002' },
  { id: '45de05e2-d7d0-45d1-936f-425e317362db', warehouseCode: 'RM-001-CCD', name: 'CCD Raw Material Warehouse', warehouseType: 'RAW_MATERIAL', divisionId: 'd1000000-0000-0000-0000-000000000002' },
  { id: 'c7735271-bc28-48ce-8f17-bf6241eb6b5a', warehouseCode: 'WH-001', name: 'CCD Main Warehouse', warehouseType: 'FINISHED_GOODS', divisionId: 'd1000000-0000-0000-0000-000000000002' },

  // Central Store
  { id: 'aa9fedcb-27ac-47d2-a963-40d01c2594bc', warehouseCode: 'WH-MAIN-001', name: 'Main Warehouse (PWI-E51)', warehouseType: 'GENERAL', divisionId: '83ecd746-1cc9-4849-bec4-d00bcc3ceeec' },
];

const STATUS_OPTIONS = ['DRAFT', 'SUBMITTED', 'APPROVED', 'CANCELLED'];
const REQUEST_TYPES = ['STANDARD', 'URGENT', 'BLANKET', 'RECURRING'];

const statusColorMap: Record<string, string> = {
  DRAFT: 'default',
  SUBMITTED: 'blue',
  APPROVED: 'green',
  CANCELLED: 'red',
};

const PurchaseRequisitionManagement: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const confirmAction = useConfirmedAction();
  const { isAdmin } = usePermission();
  const navigate = useNavigate();
  const location = useLocation();
  const consumedDraftLocation = useRef<string>();
  const [requisitionDraft, setRequisitionDraft] = useState<RequisitionDraft>();
  const [data, setData] = useState<PurchaseRequisition[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [modalVisible, setModalVisible] = useState(false);
  const [viewModalVisible, setViewModalVisible] = useState(false);
  const [viewingItem, setViewingItem] = useState<any>(null);
  const [viewLoading, setViewLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [editingItem, setEditingItem] = useState<PurchaseRequisition | null>(null);
  const [pendingConfirmPr, setPendingConfirmPr] = useState<{
    isEdit: boolean;
    editId?: string;
    requisitionCode: string;
    divisionLabel: string;
    warehouseLabel: string;
    departmentLabel?: string;
    prDate: string;
    requiredByDate: string;
    requestType: string;
    purchaseType: string;
    preferredSupplier?: string;
    currencyCode: string;
    lines: Array<{
      lineNumber: number;
      itemCode: string;
      itemName: string;
      quantity: number;
      uomCode: string;
      rate: number;
      lineTotal: number;
    }>;
    totalEstimatedAmount: number;
    payload: any;
  } | null>(null);
  const [savedPrSuccess, setSavedPrSuccess] = useState<{
    isEdit: boolean;
    requisitionCode: string;
    divisionLabel: string;
    warehouseLabel: string;
    itemCount: number;
    currencyCode: string;
    totalEstimatedAmount: number;
  } | null>(null);
  const closePrSuccess = useCallback(() => setSavedPrSuccess(null), []);
  const [form] = Form.useForm();
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState<string | undefined>(undefined);
  const [originFilter, setOriginFilter] = useState<'ALL' | 'LOCAL' | 'IMPORT'>('ALL');
  const [pageSize] = useState(20);
  const [lineItems, setLineItems] = useState<RequisitionLine[]>([]);
  const [companyId, setCompanyId] = useState('');

  // Automated Replenishment & System PR State
  const [activeTab, setActiveTab] = useState<'STANDARD' | 'AUTO_SYSTEM'>('STANDARD');
  const [systemPrs, setSystemPrs] = useState<any[]>([]);
  const [systemLoading, setSystemLoading] = useState(false);
  const [systemKpis, setSystemKpis] = useState<{
    totalPendingPrs: number;
    totalDeficitLines: number;
    totalEstimatedValue: number;
    lowStockRMsCount: number;
  }>({
    totalPendingPrs: 0,
    totalDeficitLines: 0,
    totalEstimatedValue: 0,
    lowStockRMsCount: 0,
  });
  const [evaluating, setEvaluating] = useState(false);
  const [convertingId, setConvertingId] = useState<string | null>(null);

  // Review & Adjust Modal State
  const [adjustModalVisible, setAdjustModalVisible] = useState(false);
  const [selectedSystemPr, setSelectedSystemPr] = useState<any | null>(null);
  const [adjustLines, setAdjustLines] = useState<any[]>([]);
  const [adjustSupplierId, setAdjustSupplierId] = useState<string | undefined>(undefined);
  const [adjustNotes, setAdjustNotes] = useState<string>('');
  const [suppliersList, setSuppliersList] = useState<any[]>([]);

  // Master lists
  const [divisions, setDivisions] = useState<DivisionOption[]>(DEFAULT_DIVISIONS);
  const [departments, setDepartments] = useState<DepartmentOption[]>(DEFAULT_DEPARTMENTS);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; warehouseCode: string; name: string; warehouseType?: string; divisionId?: string }>>(DEFAULT_WAREHOUSES);
  const draftDivision = requisitionDraft?.division;
  const draftWarehouse = requisitionDraft?.warehouse;
  const formDivisions = React.useMemo(() => draftDivision && !divisions.some((d) => d.id === draftDivision.id)
    ? [draftDivision, ...divisions] : divisions, [divisions, draftDivision]);
  const formWarehouses = React.useMemo(() => draftWarehouse && !warehouses.some((w) => w.id === draftWarehouse.id)
    ? [draftWarehouse, ...warehouses] : warehouses, [warehouses, draftWarehouse]);

  const watchedDivisionId = Form.useWatch('divisionId', form);
  const watchedWarehouseId = Form.useWatch('warehouseId', form);
  const watchedOrigin = Form.useWatch('purchaseType', form);
  const watchedCurrencyCode = Form.useWatch('currencyCode', form);

  // Filtered/prioritized options based on selected division
  const departmentOptions = React.useMemo(() => {
    const selectedDiv = divisions.find((d) => d.id === watchedDivisionId);
    const divCode = (selectedDiv?.code || '').toUpperCase();

    const list = departments.map((d) => {
      const isMatch = Boolean(
        watchedDivisionId && (
          d.divisionId === watchedDivisionId ||
          (!d.divisionId && divCode && d.code && d.code.toUpperCase().includes(divCode))
        )
      );
      return {
        value: d.name,
        label: d.code ? `[${d.code}] ${d.name}` : d.name,
        isMatch,
      };
    });

    if (watchedDivisionId) {
      return list
        .filter((item) => item.isMatch)
        .sort((a, b) => a.label.localeCompare(b.label));
    }

    return list;
  }, [departments, divisions, watchedDivisionId]);

  const warehouseOptions = React.useMemo(() => {
    const selectedDiv = formDivisions.find((d) => d.id === watchedDivisionId);
    const divCode = (selectedDiv?.code || '').toUpperCase();

    const list = formWarehouses.map((w) => {
      const code = w.warehouseCode || 'WH';
      const isMatch = Boolean(
        watchedDivisionId && (
          w.divisionId === watchedDivisionId ||
          (divCode && code.toUpperCase().includes(divCode)) ||
          (divCode && w.name.toUpperCase().includes(divCode))
        )
      );
      return {
        value: w.id,
        label: `${code} — ${w.name}`,
        isMatch,
      };
    });

    if (watchedDivisionId) {
      return [...list].sort((a, b) => {
        if (a.isMatch && !b.isMatch) return -1;
        if (!a.isMatch && b.isMatch) return 1;
        return a.label.localeCompare(b.label);
      });
    }

    return list;
  }, [formWarehouses, formDivisions, watchedDivisionId]);

  useEffect(() => {
    const user = useUserStore.getState().user;
    if (user?.defaultCompanyId) {
      setCompanyId(user.defaultCompanyId);
    } else {
      const erpUser = localStorage.getItem('erp_user');
      if (erpUser) {
        try {
          const p = JSON.parse(erpUser);
          if (p?.defaultCompanyId) setCompanyId(p.defaultCompanyId);
        } catch { /* ignore */ }
      }
    }

    (async () => {
      // 1. Warehouses: try /warehouses then fallback to /organization/warehouses
      try {
        let items: any[] = [];
        try {
          const w = await apiService.get<any>('/warehouses', { limit: 100 });
          items = Array.isArray(w) ? w : w?.data?.items || w?.items || w?.data || [];
        } catch {
          const w2 = await apiService.get<any>('/organization/warehouses', { limit: 100 });
          items = Array.isArray(w2) ? w2 : w2?.data?.items || w2?.items || w2?.data || [];
        }
        if (items.length > 0) {
          const activeWhs = items.filter(
            (w: any) =>
              w.isActive !== false &&
              (!w.status || String(w.status).toUpperCase() === 'ACTIVE') &&
              /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(w.id)
          );
          if (activeWhs.length > 0) setWarehouses(activeWhs);
        }
      } catch { /* keep DEFAULT_WAREHOUSES */ }

      // 2. Divisions
      try {
        const d = await apiService.get<any>('/divisions', { limit: 50, status: 'ACTIVE' });
        const divItems = Array.isArray(d) ? d : d?.data?.items || d?.data || [];
        if (divItems.length > 0) {
          const activeDivs = divItems
            .filter((x: any) => x.isActive !== false && (!x.status || String(x.status).toUpperCase() === 'ACTIVE'))
            .map((x: any) => ({ id: x.id, code: x.divisionCode, name: x.name }));
          setDivisions(activeDivs.length > 0 ? activeDivs : DEFAULT_DIVISIONS);
        }
      } catch { /* keep DEFAULT_DIVISIONS */ }

      // 3. Departments: fetch live directory from backend
      try {
        let deptItems: any[] = [];
        try {
          const deptRes = await apiService.get<any>('/departments', { limit: 100 });
          deptItems = Array.isArray(deptRes) ? deptRes : deptRes?.data?.items || deptRes?.items || deptRes?.data || [];
        } catch {
          const deptRes2 = await apiService.get<any>('/organization/departments', { limit: 100 });
          deptItems = Array.isArray(deptRes2) ? deptRes2 : deptRes2?.data?.items || deptRes2?.items || deptRes2?.data || [];
        }
        if (deptItems.length > 0) {
          const apiDepts: DepartmentOption[] = deptItems
            .filter((x: any) => x.isActive !== false && (!x.status || String(x.status).toUpperCase() === 'ACTIVE'))
            .map((x: any) => ({
              id: x.id,
              code: x.departmentCode,
              name: x.name,
              divisionId: x.divisionId,
            }));
          if (apiDepts.length > 0) setDepartments(apiDepts);
        }
      } catch { /* keep DEFAULT_DEPARTMENTS */ }
    })();
  }, []);

  const fetchData = useCallback(async (pageNum: number = 1) => {
    setLoading(true);
    try {
      const params: any = { page: pageNum, limit: pageSize };
      if (search) params.search = search;
      if (filterStatus) params.status = filterStatus;
      if (originFilter !== 'ALL') params.origin = originFilter;
      const response = await apiService.get<{ data: PurchaseRequisition[]; total: number }>('/procurement/requisitions', params);
      setData(response.data || []);
      setTotal(response.total || 0);
    } catch {
      message.error('Failed to fetch purchase requisitions');
    } finally {
      setLoading(false);
    }
  }, [search, filterStatus, originFilter, pageSize, message]);

  const fetchSuppliers = useCallback(async () => {
    try {
      const res = await apiService.get<any>('/procurement/suppliers', { limit: 100 });
      const items = Array.isArray(res) ? res : res?.data?.items || res?.items || res?.data || [];
      setSuppliersList(items);
    } catch {
      // fallback
    }
  }, []);

  const fetchSystemPrs = useCallback(async () => {
    setSystemLoading(true);
    try {
      const res = await apiService.get<any>('/procurement/automated-pr/pending', {
        companyId: companyId || undefined,
      });
      if (res && res.success) {
        setSystemPrs(res.requisitions || []);
        if (res.kpis) {
          setSystemKpis(res.kpis);
        }
      }
    } catch (err: any) {
      console.error('Failed to load system PRs:', err);
    } finally {
      setSystemLoading(false);
    }
  }, [companyId]);

  const handleRunEvaluation = async () => {
    setEvaluating(true);
    try {
      const res = await apiService.post<any>('/procurement/automated-pr/evaluate', {
        companyId: companyId || undefined,
      });
      message.success(
        res?.message || '3-Month Sales Forecasting & Safety Stock replenishment evaluation completed successfully!'
      );
      await fetchSystemPrs();
      await fetchData(page);
    } catch (err: any) {
      const errMsg = err?.response?.data?.message || err?.message || 'Failed to execute replenishment evaluation';
      message.error(typeof errMsg === 'string' ? errMsg : 'Evaluation error');
    } finally {
      setEvaluating(false);
    }
  };

  const handleOpenAdjustModal = (record: any) => {
    setSelectedSystemPr(record);
    setAdjustSupplierId(record.lines?.[0]?.supplierId || undefined);
    setAdjustNotes(record.notes || '');
    setAdjustLines(
      (record.lines || []).map((l: any) => ({
        lineId: l.id,
        itemId: l.itemId,
        itemCode: l.item?.itemCode || l.itemCode || 'RM-ITEM',
        itemName: l.justification || l.item?.name || l.itemName || 'Raw Material',
        uomCode: l.uom?.code || l.uomCode || 'PCS',
        quantity: Number(l.quantity || 1),
        unitPrice: Number(l.estimatedUnitPrice || 0),
        supplierId: l.supplierId || undefined,
        currentStock: Number(l.item?.balances?.[0]?.availableStock ?? 0),
        notes: l.notes || '',
      }))
    );
    setAdjustModalVisible(true);
  };

  const handleApproveToPo = async (prId: string, customOverrides?: any) => {
    setConvertingId(prId);
    try {
      const payload: any = customOverrides || {};
      const res = await apiService.post<any>(`/procurement/automated-pr/${prId}/approve-to-po`, payload);
      const poCode = res?.data?.poCode || 'PO';
      message.success(`Requisition approved! Successfully pushed to Active Purchase Order ${poCode}.`);
      setAdjustModalVisible(false);
      await fetchSystemPrs();
      await fetchData(page);
    } catch (err: any) {
      const errMsg = err?.response?.data?.message || err?.message || 'Failed to approve and push to PO';
      message.error(typeof errMsg === 'string' ? errMsg : 'Approval failed');
    } finally {
      setConvertingId(null);
    }
  };

  useEffect(() => {
    fetchData(page);
  }, [page, fetchData]);

  useEffect(() => {
    fetchSystemPrs();
    fetchSuppliers();
  }, [fetchSystemPrs, fetchSuppliers]);

  const generateRequisitionCode = useCallback(() => {
    const currentYear = new Date().getFullYear();
    const nextSeq = (total || data.length || 0) + 1;
    return `PR-${currentYear}-${String(nextSeq).padStart(4, '0')}`;
  }, [total, data.length]);

  const handleCreate = useCallback((draft?: RequisitionDraft) => {
    setEditingItem(null);
    setRequisitionDraft(draft);
    form.resetFields();
    const autoCode = draft ? `PR-${dayjs().format('YYYY-MMDD-HHmmss-SSS')}` : generateRequisitionCode();
    const userCompanyId = draft?.companyId || companyId || useUserStore.getState().user?.defaultCompanyId || '';
    form.setFieldsValue({
      companyId: userCompanyId,
      requisitionCode: autoCode,
      requestType: 'STANDARD',
      purchaseType: draft?.planner ? 'IMPORT' : 'LOCAL',
      currencyCode: draft?.planner ? undefined : 'PKR',
      portOfDischarge: 'Karachi Port (KICT / PICT / QICT)',
      requestedDeliveryDate: draft?.requiredDate ? dayjs(draft.requiredDate) : dayjs().add(7, 'day'),
      ...(draft && {
        divisionId: draft.division?.id,
        warehouseId: draft.warehouse?.id,
        title: draft.title,
        expectedEta: draft.planner && draft.requiredDate ? dayjs(draft.requiredDate) : undefined,
      }),
    });
    setLineItems(draft?.lines.map((line, index) => ({
      ...line,
      id: `planner-line-${index + 1}`,
      rate: 0,
      discountPercent: 0,
      taxPercent: 18,
      lineTotal: 0,
    })) ?? []);
    setModalVisible(true);
  }, [companyId, form, generateRequisitionCode]);

  const showRequisition = useCallback((code: string) => {
    setActiveTab('STANDARD');
    setFilterStatus(undefined);
    setOriginFilter('ALL');
    setSearch(code);
    setPage(1);
  }, []);

  useEffect(() => {
    const state = location.state as RequisitionRouteState | null;
    const draft = state?.storeRequisitionDraft ?? state?.plannerImportDraft;
    if (consumedDraftLocation.current === location.key || (!draft && !state?.plannerRequisitionCode)) return;
    consumedDraftLocation.current = location.key;
    if (draft) handleCreate(draft);
    if (state?.plannerRequisitionCode) showRequisition(state.plannerRequisitionCode);
    navigate(location.pathname + location.search, { replace: true, state: null });
  }, [location, handleCreate, showRequisition, navigate]);

  const handleEdit = async (record: PurchaseRequisition) => {
    setRequisitionDraft(undefined);
    setEditingItem(record);
    try {
      const res = await apiService.get<any>(`/procurement/requisitions/${record.id}`);
      const pr = res?.data || record;
      form.setFieldsValue({
        ...pr,
        requestedDeliveryDate: pr.requestedDeliveryDate ? dayjs(pr.requestedDeliveryDate) : undefined,
        expectedEtd: pr.expectedEtd ? dayjs(pr.expectedEtd) : undefined,
        expectedEta: pr.expectedEta ? dayjs(pr.expectedEta) : undefined,
        purchaseType: pr.purchaseOrigin || pr.purchaseType || 'LOCAL',
      });
      if (pr.lines) {
        setLineItems(pr.lines.map((l: any, idx: number) => ({
          id: `line-${idx + 1}`,
          itemId: l.itemId,
          itemCode: l.itemCode || l.item?.itemCode,
          itemName: l.justification || l.description || l.itemName || l.item?.name,
          quantity: Number(l.quantity || 1),
          uomId: l.uomId,
          uomCode: l.uom?.code || l.uomCode,
          rate: Number(l.estimatedUnitPrice || l.unitPrice || 0),
          lineTotal: Number(l.estimatedTotalPrice || l.estimatedAmount || 0),
        })));
      }
    } catch {
      form.setFieldsValue(record);
    }
    setModalVisible(true);
  };

  const isUuid = (val?: string) => Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();

      // Check if user entered quantity/rate on a row without selecting an item
      const incompleteLines = lineItems.filter((l) => !l.itemId && ((l.quantity && Number(l.quantity) > 1) || (l.rate && Number(l.rate) > 0)));
      if (incompleteLines.length > 0) {
        message.error('Please select an item for all entered rows or remove the unfinished line.');
        return;
      }

      // Filter lines that have an item selected (cleanly ignoring accidental empty rows at bottom)
      const validLines = lineItems.filter((l) => Boolean(l.itemId));
      if (validLines.length === 0) {
        message.warning('Please add at least one requisition line item with an item selected');
        return;
      }

      // Validate each selected line has a valid UUID itemId and positive quantity
      for (let i = 0; i < validLines.length; i++) {
        const l = validLines[i];
        if (!l.itemId || !isUuid(l.itemId)) {
          message.error(`Line #${i + 1} does not have a valid item selected. Please choose an item from the item list or delete the row.`);
          return;
        }
        if (!l.quantity || Number(l.quantity) <= 0) {
          message.error(`Line #${i + 1} (${l.itemCode || 'Item'}) must have a quantity greater than 0.`);
          return;
        }
        if (!l.uomId || !isUuid(l.uomId)) {
          message.error(`Line #${i + 1} (${l.itemCode || 'Item'}) is missing a valid Unit of Measure (UOM).`);
          return;
        }
      }

      const targetCompanyId = requisitionDraft?.companyId || companyId || values.companyId || useUserStore.getState().user?.defaultCompanyId;

      const selectedDiv = formDivisions.find((d) => d.id === values.divisionId);
      const selectedWh = formWarehouses.find((w) => w.id === values.warehouseId);
      const metaParts: string[] = [];
      if (selectedDiv) metaParts.push(`[Division: ${selectedDiv.name}]`);
      if (selectedWh) metaParts.push(`[Store: ${selectedWh.warehouseCode} - ${selectedWh.name}]`);
      if (values.purchaseType) metaParts.push(`[Origin: ${values.purchaseType}]`);
      if (requisitionDraft?.planner) metaParts.push(plannerImportNote(requisitionDraft.planner));

      const prefix = metaParts.join(' ');
      const combinedNotes = [prefix, values.notes].filter(Boolean).join('\n');

      const targetWarehouseId = isUuid(values.warehouseId) ? values.warehouseId : undefined;

      const currencyCode = values.purchaseType === 'IMPORT' ? values.currencyCode : 'PKR';

      const payload: any = {
        companyId: targetCompanyId,
        requisitionCode: values.requisitionCode,
        title: values.title || undefined,
        description: values.description || undefined,
        requestType: values.requestType || 'STANDARD',
        department: values.department || undefined,
        requestedDeliveryDate: values.requestedDeliveryDate ? dayjs(values.requestedDeliveryDate).format('YYYY-MM-DD') : undefined,
        projectCode: values.projectCode || undefined,
        notes: combinedNotes || undefined,
        divisionId: isUuid(values.divisionId) ? values.divisionId : undefined,
        warehouseId: targetWarehouseId,
        purchaseType: values.purchaseType || 'LOCAL',
        purchaseOrigin: values.purchaseType || 'LOCAL',
        importCargoType: values.purchaseType === 'IMPORT' ? values.importCargoType : undefined,
        incoterm: values.purchaseType === 'IMPORT' ? values.incoterm : undefined,
        portOfLoading: values.purchaseType === 'IMPORT' ? values.portOfLoading : undefined,
        portOfDischarge: values.purchaseType === 'IMPORT' ? values.portOfDischarge : undefined,
        currencyCode,
        expectedEtd: values.purchaseType === 'IMPORT' && values.expectedEtd ? dayjs(values.expectedEtd).format('YYYY-MM-DD') : undefined,
        expectedEta: values.purchaseType === 'IMPORT' && values.expectedEta ? dayjs(values.expectedEta).format('YYYY-MM-DD') : undefined,
        importRemarks: values.purchaseType === 'IMPORT' ? values.importRemarks : undefined,
        lines: validLines.map((l, idx) => ({
          lineNumber: idx + 1,
          itemId: l.itemId,
          uomId: l.uomId,
          quantity: Number(l.quantity || 0),
          estimatedUnitPrice: Number(l.rate || 0),
          warehouseId: targetWarehouseId,
          justification: l.itemName || l.itemCode || undefined,
          requiredDate: values.requestedDeliveryDate ? dayjs(values.requestedDeliveryDate).format('YYYY-MM-DD') : undefined,
        })),
      };

      const summaryLines = validLines.map((l, idx) => {
        const qty = Number(l.quantity || 0);
        const rate = Number(l.rate || 0);
        return {
          lineNumber: idx + 1,
          itemCode: l.itemCode || '—',
          itemName: l.itemName || l.itemCode || 'Item',
          quantity: qty,
          uomCode: l.uomCode || '',
          rate,
          lineTotal: qty * rate,
        };
      });
      const totalEstimatedAmount = summaryLines.reduce((sum, r) => sum + r.lineTotal, 0);
      const preferredSupId = values.preferredSupplierId || values.supplierId;
      const preferredSupObj = preferredSupId
        ? suppliersList.find((s: any) => s.id === preferredSupId)
        : undefined;
      const preferredSupplier = preferredSupObj
        ? `${preferredSupObj.supplierCode ? `[${preferredSupObj.supplierCode}] ` : ''}${preferredSupObj.name || preferredSupObj.companyName || ''}`.trim()
        : undefined;

      setPendingConfirmPr({
        isEdit: Boolean(editingItem),
        editId: editingItem?.id,
        requisitionCode: values.requisitionCode || editingItem?.requisitionCode || 'PR-NEW',
        divisionLabel: selectedDiv ? `${selectedDiv.code ? `[${selectedDiv.code}] ` : ''}${selectedDiv.name}` : '—',
        warehouseLabel: selectedWh ? `${selectedWh.warehouseCode} — ${selectedWh.name}` : '—',
        departmentLabel: values.department || undefined,
        prDate: dayjs().format('DD-MMM-YYYY'),
        requiredByDate: values.requestedDeliveryDate ? dayjs(values.requestedDeliveryDate).format('DD-MMM-YYYY') : '—',
        requestType: values.requestType || 'STANDARD',
        purchaseType: values.purchaseType || 'LOCAL',
        preferredSupplier,
        currencyCode,
        lines: summaryLines,
        totalEstimatedAmount,
        payload,
      });
    } catch (error: any) {
      if (error?.errorFields) return;
      const msg = error?.response?.data?.message;
      const displayMsg = Array.isArray(msg)
        ? msg.join(', ')
        : (typeof msg === 'string' ? msg : (error?.message || 'Please review required fields before saving'));
      message.error(displayMsg);
    }
  };

  const executeSavePr = async () => {
    if (!pendingConfirmPr || submitting) return;
    setSubmitting(true);
    try {
      let res: any;
      if (pendingConfirmPr.isEdit && pendingConfirmPr.editId) {
        res = await apiService.patch(`/procurement/requisitions/${pendingConfirmPr.editId}`, pendingConfirmPr.payload);
      } else {
        res = await apiService.post('/procurement/requisitions', pendingConfirmPr.payload);
      }
      const saved = (res as any)?.data || res || {};
      const finalCode = saved.requisitionCode || pendingConfirmPr.requisitionCode;

      setPendingConfirmPr(null);
      setModalVisible(false);
      setSavedPrSuccess({
        isEdit: pendingConfirmPr.isEdit,
        requisitionCode: finalCode,
        divisionLabel: pendingConfirmPr.divisionLabel,
        warehouseLabel: pendingConfirmPr.warehouseLabel,
        itemCount: pendingConfirmPr.lines.length,
        currencyCode: pendingConfirmPr.currencyCode,
        totalEstimatedAmount: pendingConfirmPr.totalEstimatedAmount,
      });
      if (requisitionDraft) showRequisition(finalCode);
      else void fetchData(page);
      triggerTabRefresh('/procurement/requisitions');
    } catch (error: any) {
      const msg = error?.response?.data?.message;
      const displayMsg = Array.isArray(msg)
        ? msg.join(', ')
        : (typeof msg === 'string' ? msg : (error?.message || 'Failed to save purchase requisition'));
      message.error(displayMsg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleView = async (record: PurchaseRequisition) => {
    setViewLoading(true);
    setViewModalVisible(true);
    try {
      const res = await apiService.get<any>(`/procurement/requisitions/${record.id}`);
      setViewingItem(res?.data || record);
    } catch {
      setViewingItem(record);
    } finally {
      setViewLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiService.delete(`/procurement/requisitions/${id}`);
      message.success('Purchase requisition deleted successfully');
      fetchData(page);
    } catch (error: any) {
      const errMsg = error?.response?.data?.message || 'Failed to delete purchase requisition';
      message.error(typeof errMsg === 'string' ? errMsg : 'Failed to delete');
    }
  };

  const PR_ACTIONS: Record<string, { label: string; past: string; content: string; danger?: boolean }> = {
    submit: { label: 'Submit', past: 'submitted for approval', content: 'The requisition is sent to Procurement for approval and can no longer be edited by the requester.' },
    approve: { label: 'Approve', past: 'approved', content: 'The requisition is approved and can be converted into an RFQ or a purchase order.' },
    cancel: { label: 'Cancel Requisition', past: 'cancelled', content: 'The requisition will be cancelled.', danger: true },
  };

  const handleAction = (id: string, action: string, code?: string) => {
    const a = PR_ACTIONS[action];
    return confirmAction({
      title: `${a.label}: purchase requisition ${code || ''}?`,
      content: a.content,
      okText: a.label,
      danger: a.danger,
      withReason: action === 'cancel',
      run: (reason) => apiService.patch(`/procurement/requisitions/${id}/${action}`, reason ? { reason } : undefined),
      success: `Purchase requisition ${code || ''} ${a.past}.`,
      onDone: () => fetchData(page),
    });
  };

  const parsePrMeta = useCallback((item: any) => {
    if (!item) return { division: '—', store: '—', origin: 'LOCAL', cleanNotes: '' };
    const rawNotes = item.notes || '';
    const divMatch = rawNotes.match(/\[Division:\s*([^\]]+)\]/i);
    const storeMatch = rawNotes.match(/\[Store:\s*([^\]]+)\]/i);
    const originMatch = rawNotes.match(/\[Origin:\s*([^\]]+)\]/i);

    const division = divMatch ? divMatch[1] : (divisions.find((d) => d.id === item.divisionId)?.name || item.divisionName || '—');
    const store = storeMatch ? storeMatch[1] : (warehouses.find((w) => w.id === item.warehouseId)?.name || item.warehouseName || '—');
    const origin = item.purchaseOrigin || item.purchaseType || (originMatch ? originMatch[1] : 'LOCAL');

    const cleanNotes = rawNotes
      .replace(/\[Division:\s*[^\]]+\]/gi, '')
      .replace(/\[Store:\s*[^\]]+\]/gi, '')
      .replace(/\[Origin:\s*[^\]]+\]/gi, '')
      .replace(/\[Planner: (?:PE Liner|Nipple)\]/g, '')
      .trim();

    return { division, store, origin, cleanNotes };
  }, [divisions, warehouses]);

  const handlePrintRequisition = (pr: any) => {
    if (!pr) return;
    const meta = parsePrMeta(pr);
    const linesHtml = (pr.lines || []).map((l: any, idx: number) => {
      const qty = Number(l.quantity || 0).toLocaleString();
      const rate = Number(l.estimatedUnitPrice || 0).toLocaleString(undefined, { minimumFractionDigits: 2 });
      const total = Number(l.estimatedTotalPrice || (Number(l.quantity || 0) * Number(l.estimatedUnitPrice || 0))).toLocaleString(undefined, { minimumFractionDigits: 2 });
      const desc = l.justification || l.description || l.itemName || l.item?.name || '—';
      const uom = l.uom?.code || l.uomCode || 'PCS';
      return `
        <tr>
          <td style="text-align: center; border: 1px solid #cbd5e1; padding: 6px;">${idx + 1}</td>
          <td style="border: 1px solid #cbd5e1; padding: 6px; font-weight: 600;">${desc}</td>
          <td style="text-align: right; border: 1px solid #cbd5e1; padding: 6px; font-weight: bold;">${qty}</td>
          <td style="text-align: center; border: 1px solid #cbd5e1; padding: 6px;">${uom}</td>
          <td style="text-align: right; border: 1px solid #cbd5e1; padding: 6px;">${rate}</td>
          <td style="text-align: right; border: 1px solid #cbd5e1; padding: 6px; font-weight: bold;">${total}</td>
        </tr>
      `;
    }).join('');

    let totalAmount = 0;
    (pr.lines || []).forEach((r: any) => {
      totalAmount += Number(r.estimatedTotalPrice || (Number(r.quantity || 0) * Number(r.estimatedUnitPrice || 0)));
    });

    const html = `
      <div style="font-family: Arial, sans-serif; color: #0f172a; padding: 12px;">
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #0284c7; padding-bottom: 8px; margin-bottom: 14px;">
          <div>
            <div style="font-size: 18px; font-weight: 800; color: #0284c7;">${getCompanyNameHtml()}</div>
            <div style="font-size: 13px; font-weight: 700; color: #334155; margin-top: 2px;">PURCHASE REQUISITION VOUCHER</div>
          </div>
          <div style="text-align: right;">
            <div style="font-size: 17px; font-weight: 800; font-family: monospace; color: #0f172a;">${pr.requisitionCode}</div>
            <div style="font-size: 11px; font-weight: bold; display: inline-block; padding: 2px 8px; border-radius: 4px; background: #e0f2fe; color: #0369a1; margin-top: 4px;">
              STATUS: ${pr.status}
            </div>
          </div>
        </div>

        <table style="width: 100%; font-size: 11px; margin-bottom: 16px; border-collapse: collapse;">
          <tr>
            <td style="width: 16%; font-weight: bold; color: #475569; padding: 5px 0;">Requisition Title:</td>
            <td style="width: 34%; font-weight: bold; color: #0f172a; padding: 5px 0;">${pr.title || '—'}</td>
            <td style="width: 16%; font-weight: bold; color: #475569; padding: 5px 0;">Request Type:</td>
            <td style="width: 34%; color: #0f172a; padding: 5px 0;">${pr.requestType || 'STANDARD'} (${meta.origin})</td>
          </tr>
          <tr>
            <td style="font-weight: bold; color: #475569; padding: 5px 0;">Department:</td>
            <td style="color: #0f172a; padding: 5px 0;">${pr.department || '—'}</td>
            <td style="font-weight: bold; color: #475569; padding: 5px 0;">Required Delivery Date:</td>
            <td style="color: #0f172a; padding: 5px 0;">${pr.requestedDeliveryDate ? dayjs(pr.requestedDeliveryDate).format('DD/MM/YYYY') : '—'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; color: #475569; padding: 5px 0;">Division:</td>
            <td style="color: #0f172a; padding: 5px 0;">${meta.division}</td>
            <td style="font-weight: bold; color: #475569; padding: 5px 0;">Target Store:</td>
            <td style="color: #0f172a; padding: 5px 0;">${meta.store}</td>
          </tr>
          ${pr.description ? `
          <tr>
            <td style="font-weight: bold; color: #475569; padding: 5px 0;">Requirement Purpose:</td>
            <td colspan="3" style="color: #0f172a; padding: 5px 0;">${pr.description}</td>
          </tr>
          ` : ''}
        </table>

        <table style="width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 16px;">
          <thead>
            <tr style="background: #f1f5f9; color: #0f172a;">
              <th style="border: 1px solid #cbd5e1; padding: 6px; width: 35px;">#</th>
              <th style="border: 1px solid #cbd5e1; padding: 6px; text-align: left;">Item Description / Specifications</th>
              <th style="border: 1px solid #cbd5e1; padding: 6px; text-align: right; width: 85px;">Quantity</th>
              <th style="border: 1px solid #cbd5e1; padding: 6px; text-align: center; width: 60px;">UOM</th>
              <th style="border: 1px solid #cbd5e1; padding: 6px; text-align: right; width: 110px;">Est. Rate (PKR)</th>
              <th style="border: 1px solid #cbd5e1; padding: 6px; text-align: right; width: 120px;">Total (PKR)</th>
            </tr>
          </thead>
          <tbody>
            ${linesHtml}
            <tr style="background: #f8fafc; font-weight: bold;">
              <td colspan="4" style="border: 1px solid #cbd5e1; padding: 8px; text-align: right;">Grand Total Estimated Amount:</td>
              <td colspan="2" style="border: 1px solid #cbd5e1; padding: 8px; text-align: right; font-size: 12px; color: #0284c7;">
                PKR ${totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </td>
            </tr>
          </tbody>
        </table>

        ${meta.cleanNotes ? `
          <div style="margin-top: 10px; font-size: 10.5px; border-left: 3px solid #cbd5e1; padding-left: 8px;">
            <strong>Notes:</strong> ${meta.cleanNotes}
          </div>
        ` : ''}

        <div style="display: flex; justify-content: space-between; margin-top: 50px; padding-top: 12px; font-size: 10px; border-top: 1px solid #e2e8f0;">
          <div style="text-align: center; width: 150px; border-top: 1px dashed #94a3b8; padding-top: 4px;">Prepared By (Requester)</div>
          <div style="text-align: center; width: 150px; border-top: 1px dashed #94a3b8; padding-top: 4px;">Department Head</div>
          <div style="text-align: center; width: 150px; border-top: 1px dashed #94a3b8; padding-top: 4px;">Procurement Manager</div>
          <div style="text-align: center; width: 150px; border-top: 1px dashed #94a3b8; padding-top: 4px;">Authorized Signatory</div>
        </div>
      </div>
    `;

    printHtmlContent(`PR-${pr.requisitionCode}`, html);
  };

  const columns: ColumnsType<PurchaseRequisition> = [
    {
      title: 'PR Code',
      dataIndex: 'requisitionCode',
      key: 'requisitionCode',
      width: 140,
      render: (code, record) => (
        <a
          onClick={() => handleView(record)}
          style={{ fontWeight: 700, fontFamily: 'monospace', color: token.colorPrimaryText, textDecoration: 'underline' }}
        >
          {code}
        </a>
      ),
    },
    {
      title: 'Title',
      dataIndex: 'title',
      key: 'title',
      width: 230,
      render: (t) => <span style={{ fontWeight: 600 }}>{t || '—'}</span>,
    },
    {
      title: 'Type / Origin',
      dataIndex: 'requestType',
      key: 'requestType',
      width: 170,
      render: (t, record: any) => {
        const origin = (record.purchaseOrigin || parsePrMeta(record).origin || 'LOCAL').toUpperCase();
        return (
          <Space direction="vertical" size={2}>
            <Space size={4}>
              <Tag color={origin === 'IMPORT' ? 'purple' : 'cyan'} style={{ fontWeight: 700, margin: 0 }}>
                {origin}
              </Tag>
              <Tag color={t === 'URGENT' ? 'red' : 'blue'} style={{ margin: 0 }}>{t}</Tag>
            </Space>
            {origin === 'IMPORT' && (record.importCargoType || record.expectedEta) && (
              <span style={{ fontSize: 11, color: token.colorTextSecondary }}>
                {[record.importCargoType, record.incoterm, record.expectedEta ? `ETA ${dayjs(record.expectedEta).format('DD MMM')}` : null].filter(Boolean).join(' • ')}
              </span>
            )}
          </Space>
        );
      },
    },
    {
      title: 'Department',
      dataIndex: 'department',
      key: 'department',
      width: 130,
      render: (dept) => dept || '—',
    },
    {
      title: 'Delivery Date',
      dataIndex: 'requestedDeliveryDate',
      key: 'requestedDeliveryDate',
      width: 120,
      render: (d) => d ? dayjs(d).format('DD/MM/YYYY') : '—',
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 120,
      render: (status: string) => (
        <Tag color={statusColorMap[status] || 'default'} style={{ fontWeight: 700 }}>
          {status}
        </Tag>
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 360,
      render: (_, record) => (
        <Space size={4} wrap>
          <Tooltip title="View Details">
            <Button
              size="small"
              icon={<EyeOutlined />}
              onClick={() => handleView(record)}
            />
          </Tooltip>

          <Tooltip
            title={
              ['DRAFT', 'SUBMITTED'].includes(record.status)
                ? 'Edit Requisition'
                : isAdmin
                  ? 'Edit Requisition (Administrator)'
                  : 'Only DRAFT or SUBMITTED requisitions can be edited'
            }
          >
            <Button
              size="small"
              icon={<EditOutlined />}
              onClick={() => handleEdit(record)}
              disabled={!(['DRAFT', 'SUBMITTED'].includes(record.status) || isAdmin)}
            />
          </Tooltip>

          {record.status === 'DRAFT' && (
            <Tooltip title="Submit to Procurement">
              <Button size="small" type="primary" icon={<SendOutlined />} onClick={() => handleAction(record.id, 'submit', record.requisitionCode)}>
                Submit
              </Button>
            </Tooltip>
          )}

          {record.status === 'SUBMITTED' && (
            <Tooltip title="Approve Requisition">
              <Button size="small" type="primary" icon={<CheckOutlined />} style={{ background: '#10b981', borderColor: '#10b981' }} onClick={() => handleAction(record.id, 'approve', record.requisitionCode)}>
                Approve
              </Button>
            </Tooltip>
          )}

          {record.status === 'APPROVED' && (
            <Tooltip title="Create Multi-Supplier RFQ from this PR">
              <Button
                size="small"
                type="primary"
                icon={<FileTextOutlined />}
                onClick={() => navigate(`/procurement/rfqs?requisitionId=${record.id}`)}
              >
                Create RFQ
              </Button>
            </Tooltip>
          )}

          <ProcurementDocActions load={() => loadProcurementDoc('requisitions', record.id)} />
          <ProcurementAdminActions
            documentLabel="Purchase requisition"
            code={record.requisitionCode}
            status={record.status}
            endpoint={`/procurement/requisitions/${record.id}`}
            cancelStatuses={['DRAFT', 'SUBMITTED']}
            deleteStatuses={['DRAFT', 'CANCELLED']}
            reopenStatuses={['CANCELLED', 'APPROVED', 'SUBMITTED']}
            onDone={() => fetchData(page)}
          />
        </Space>
      ),
    },
  ];

  const systemColumns: ColumnsType<any> = [
    {
      title: 'System PR Code',
      dataIndex: 'requisitionCode',
      key: 'requisitionCode',
      width: 175,
      render: (code: string, record: any) => (
        <Space direction="vertical" size={2}>
          <a
            onClick={() => handleView(record)}
            style={{ fontWeight: 800, fontFamily: 'monospace', color: token.colorPrimaryText, fontSize: 13.5, textDecoration: 'underline' }}
          >
            {code}
          </a>
          <Space size={4}>
            <Tag color="cyan" style={{ fontSize: 10, padding: '0 5px', fontWeight: 700 }}>
              ⚡ AUTO_FORECAST
            </Tag>
            <Tag color="geekblue" style={{ fontSize: 10, padding: '0 5px' }}>
              3M-ROLLING
            </Tag>
          </Space>
        </Space>
      ),
    },
    {
      title: 'Material Family / Category',
      dataIndex: 'department',
      key: 'department',
      width: 200,
      render: (dept: string, record: any) => (
        <Space direction="vertical" size={2}>
          <Tag color="purple" style={{ fontWeight: 700, fontSize: 12 }}>
            {dept || 'Raw Material Group'}
          </Tag>
          <span style={{ fontSize: 11, color: token.colorTextSecondary }}>
            {record.title || 'Dynamic Replenishment Sheet'}
          </span>
        </Space>
      ),
    },
    {
      title: 'Consolidated Deficit Items',
      key: 'deficitSummary',
      width: 250,
      render: (_, record: any) => {
        const lines = record.lines || [];
        return (
          <Space direction="vertical" size={2}>
            <div style={{ fontWeight: 600, color: token.colorText }}>
              {lines.length} Raw Material Item{lines.length === 1 ? '' : 's'} Consolidated
            </div>
            <div style={{ fontSize: 11, color: token.colorWarningText, display: 'flex', alignItems: 'center', gap: 4 }}>
              <AlertOutlined /> Stock below calculated Safety Buffer Line
            </div>
          </Space>
        );
      },
    },
    {
      title: 'Estimated PR Total',
      key: 'totalAmount',
      width: 180,
      align: 'right',
      render: (_, record: any) => {
        const total = (record.lines || []).reduce(
          (sum: number, l: any) => sum + Number(l.estimatedTotalPrice || (Number(l.quantity || 0) * Number(l.estimatedUnitPrice || 0))),
          0
        );
        return (
          <div style={{ textAlign: 'right' }}>
            <span style={{ fontWeight: 800, fontFamily: 'monospace', color: token.colorSuccessText, fontSize: 14 }}>
              PKR {total.toLocaleString(undefined, { minimumFractionDigits: 2 })}
            </span>
          </div>
        );
      },
    },
    {
      title: 'Status & Horizon',
      key: 'status',
      width: 160,
      render: (_, record: any) => (
        <Space direction="vertical" size={2}>
          <Tag color="gold" style={{ fontWeight: 700 }}>
            {record.status === 'DRAFT' ? 'AWAITING APPROVAL' : record.status}
          </Tag>
          <span style={{ fontSize: 11, color: token.colorTextSecondary }}>
            {dayjs(record.createdAt).format('DD/MM/YYYY HH:mm')}
          </span>
        </Space>
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 260,
      render: (_, record: any) => (
        <Space size={8}>
          <Button
            size="small"
            icon={<SlidersOutlined />}
            onClick={() => handleOpenAdjustModal(record)}
            style={{ borderColor: token.colorBorder, fontWeight: 600 }}
          >
            Review & Adjust
          </Button>

          <Popconfirm
            title="Approve & Push to PO Ledger"
            description={
              <div style={{ maxWidth: 280 }}>
                This will approve <b>{record.requisitionCode}</b> and immediately generate an active Purchase Order in the PO ledger.
              </div>
            }
            okText="⚡ Approve & Push"
            cancelText="Cancel"
            okButtonProps={{ style: { background: '#059669', borderColor: '#059669', fontWeight: 700 } }}
            onConfirm={() => handleApproveToPo(record.id)}
          >
            <Button
              size="small"
              type="primary"
              icon={<ThunderboltOutlined />}
              loading={convertingId === record.id}
              style={{ background: '#059669', borderColor: '#059669', fontWeight: 700 }}
            >
              Approve to PO
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const renderSystemPrExpanded = (record: any) => {
    const lines = record.lines || [];
    return (
      <div style={{ padding: '14px 18px', background: token.colorFillAlter, borderRadius: 8, border: `1px solid ${token.colorBorder}`, margin: '4px 0' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: token.colorPrimaryText, display: 'flex', alignItems: 'center', gap: 6 }}>
            <PartitionOutlined />
            <span>Deficit Breakdown & Dynamic Calculation Diagnostics</span>
          </div>
          <Tag color="blue" style={{ fontSize: 11, padding: '2px 8px' }}>
            Formula: Suggested PR Purchase Qty = (3-Month Sales Forecast Qty + Safety Stock Buffer) - Current Available Stock
          </Tag>
        </div>

        <Table
          size="small"
          pagination={false}
          dataSource={lines}
          rowKey={(l: any) => l.id || l.itemId}
          columns={[
            {
              title: '#',
              width: 45,
              render: (_, __, idx) => idx + 1,
            },
            {
              title: 'Item Code',
              key: 'code',
              width: 140,
              render: (_, l: any) => (
                <span style={{ fontFamily: 'monospace', fontWeight: 700, color: token.colorText }}>
                  {l.item?.itemCode || l.itemCode || 'RM'}
                </span>
              ),
            },
            {
              title: 'Raw Material Name',
              key: 'name',
              render: (_, l: any) => (
                <span style={{ fontWeight: 600, color: token.colorText }}>
                  {l.justification || l.item?.name || l.itemName}
                </span>
              ),
            },
            {
              title: 'UOM',
              width: 80,
              render: (_, l: any) => l.uom?.code || l.uomCode || 'PCS',
            },
            {
              title: 'Suggested Purchase Qty',
              dataIndex: 'quantity',
              key: 'quantity',
              width: 180,
              align: 'right',
              render: (q) => (
                <span style={{ fontWeight: 800, color: token.colorPrimaryText, fontSize: 13.5, fontFamily: 'monospace' }}>
                  {Number(q || 0).toLocaleString()}
                </span>
              ),
            },
            {
              title: 'Est. Unit Rate (PKR)',
              dataIndex: 'estimatedUnitPrice',
              key: 'rate',
              width: 160,
              align: 'right',
              render: (r) => `Rs ${Number(r || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}`,
            },
            {
              title: 'Line Total (PKR)',
              key: 'lineTotal',
              width: 160,
              align: 'right',
              render: (_, l: any) => {
                const total = Number(l.estimatedTotalPrice || (Number(l.quantity || 0) * Number(l.estimatedUnitPrice || 0)));
                return (
                  <span style={{ fontWeight: 700, color: token.colorSuccessText, fontFamily: 'monospace' }}>
                    Rs {total.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </span>
                );
              },
            },
            {
              title: 'Engine Diagnostics',
              dataIndex: 'notes',
              key: 'notes',
              render: (n) => <span style={{ fontSize: 11, color: token.colorTextSecondary }}>{n || 'Calculated via 3-Month Rolling Consumption'}</span>,
            },
          ]}
        />
      </div>
    );
  };

  return (
    <Card
      title={
        <Segmented
          value={activeTab}
          onChange={(val: any) => {
            setActiveTab(val);
            if (val === 'AUTO_SYSTEM') {
              fetchSystemPrs();
            }
          }}
          options={[
            {
              label: (
                <Space size={6}>
                  <FileTextOutlined />
                  <span>All Purchase Requisitions</span>
                </Space>
              ),
              value: 'STANDARD',
            },
            {
              label: (
                <Space size={6}>
                  <ThunderboltOutlined style={{ color: token.colorPrimaryText }} />
                  <span style={{ fontWeight: 700 }}>System-Generated Pending PRs</span>
                  {systemPrs.length > 0 && (
                    <Badge
                      count={systemPrs.length}
                      overflowCount={99}
                      style={{ backgroundColor: '#ef4444', borderColor: '#b91c1c', fontWeight: 800 }}
                    />
                  )}
                </Space>
              ),
              value: 'AUTO_SYSTEM',
            },
          ]}
        />
      }
      extra={
        activeTab === 'AUTO_SYSTEM' && (
          <Button
            type="primary"
            icon={<ThunderboltOutlined />}
            onClick={handleRunEvaluation}
            loading={evaluating}
          >
            Run Forecast Evaluation
          </Button>
        )
      }
    >
      <PageHeader
        icon={<FileDoneOutlined />}
        title="Purchase Requisitions"
        extra={
          <Space>
            <Button
              icon={<ReloadOutlined />}
              onClick={activeTab === 'AUTO_SYSTEM' ? fetchSystemPrs : () => fetchData(page)}
              loading={activeTab === 'AUTO_SYSTEM' ? systemLoading : loading}
            >
              Refresh
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
                setActiveTab('STANDARD');
                handleCreate();
              }}
            >
              Create PR
            </Button>
          </Space>
        }
      />
      {activeTab === 'AUTO_SYSTEM' ? (
        <div>
          {/* Automated Replenishment KPI Metrics Grid */}
          <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
            <Col xs={24} sm={12} md={6}>
              <Card
                size="small"
                style={{
                  background: token.colorFillAlter,
                  border: `1px solid ${token.colorBorder}`,
                  borderRadius: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ fontSize: 11, color: token.colorTextSecondary, textTransform: 'uppercase', fontWeight: 700, letterSpacing: 0.5 }}>
                      Replenishment Engine
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 800, color: token.colorPrimaryText, marginTop: 4 }}>
                      3-Month Horizon
                    </div>
                  </div>
                  <Tag color="cyan" style={{ fontWeight: 700 }}>ACTIVE MODEL</Tag>
                </div>
                <div style={{ fontSize: 11, color: token.colorTextSecondary, marginTop: 8 }}>
                  90-day stock consumption + FG sales demand
                </div>
              </Card>
            </Col>

            <Col xs={24} sm={12} md={6}>
              <Card
                size="small"
                style={{
                  background: token.colorFillAlter,
                  border: `1px solid ${token.colorBorder}`,
                  borderRadius: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ fontSize: 11, color: token.colorTextSecondary, textTransform: 'uppercase', fontWeight: 700, letterSpacing: 0.5 }}>
                      Critical RM Deficits
                    </div>
                    <div style={{ fontSize: 20, fontWeight: 800, color: token.colorErrorText, marginTop: 4 }}>
                      {systemKpis.lowStockRMsCount || 0} Material{systemKpis.lowStockRMsCount === 1 ? '' : 's'}
                    </div>
                  </div>
                  <Tag color="error" style={{ fontWeight: 700 }}>BELOW BUFFER</Tag>
                </div>
                <div style={{ fontSize: 11, color: token.colorTextSecondary, marginTop: 8 }}>
                  Available stock &lt; calculated safety threshold
                </div>
              </Card>
            </Col>

            <Col xs={24} sm={12} md={6}>
              <Card
                size="small"
                style={{
                  background: token.colorFillAlter,
                  border: `1px solid ${token.colorBorder}`,
                  borderRadius: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ fontSize: 11, color: token.colorTextSecondary, textTransform: 'uppercase', fontWeight: 700, letterSpacing: 0.5 }}>
                      Pending System PRs
                    </div>
                    <div style={{ fontSize: 20, fontWeight: 800, color: token.colorWarningText, marginTop: 4 }}>
                      {systemPrs.length} Sheet{systemPrs.length === 1 ? '' : 's'}
                    </div>
                  </div>
                  <Tag color="warning" style={{ fontWeight: 700 }}>AWAITING APPROVAL</Tag>
                </div>
                <div style={{ fontSize: 11, color: token.colorTextSecondary, marginTop: 8 }}>
                  Grouped by raw material family & vendor profile
                </div>
              </Card>
            </Col>

            <Col xs={24} sm={12} md={6}>
              <Card
                size="small"
                style={{
                  background: token.colorFillAlter,
                  border: `1px solid ${token.colorBorder}`,
                  borderRadius: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ fontSize: 11, color: token.colorTextSecondary, textTransform: 'uppercase', fontWeight: 700, letterSpacing: 0.5 }}>
                      Procurement Outlay
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 800, color: token.colorSuccessText, marginTop: 4, fontFamily: 'monospace' }}>
                      PKR {Math.round(systemKpis.totalEstimatedValue || 0).toLocaleString()}
                    </div>
                  </div>
                  <Tag color="success" style={{ fontWeight: 700 }}>SUGGESTED</Tag>
                </div>
                <div style={{ fontSize: 11, color: token.colorTextSecondary, marginTop: 8 }}>
                  Total estimated value for pending replenishments
                </div>
              </Card>
            </Col>
          </Row>

          {/* Logic & Policy Diagnostic Alert */}
          <Alert
            message={
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontWeight: 700 }}>
                  <ThunderboltOutlined style={{ marginRight: 6, color: token.colorPrimaryText }} />
                  Automated Purchase Requisition (PR) Engine Active
                </span>
                <span style={{ fontSize: 11, color: token.colorTextSecondary }}>
                  One-click approval pushes directly to active Purchase Order (PO) ledger
                </span>
              </div>
            }
            description={
              <div style={{ fontSize: 12, marginTop: 4, lineHeight: 1.6, color: token.colorText }}>
                <b>The Reorder Condition:</b> Triggered whenever <code>Current Available Stock &lt; Calculated Safety Stock Buffer</code>.
                <br />
                <b>Target Quantity Calculation:</b> <code>Suggested PR Purchase Qty = (3-Month Sales Forecast Qty + Safety Stock Buffer) - Current Available Stock</code>.
                <br />
                Multiple deficits within the same raw material family or vendor profile are consolidated into a single multi-row PR sheet to eliminate manual clutter.
              </div>
            }
            type="info"
            showIcon
            style={{ marginBottom: 16, background: token.colorFillAlter, borderColor: token.colorBorder }}
          />

          {/* System-Generated Pending PRs Approval Table */}
          <Table
            columns={systemColumns}
            dataSource={systemPrs}
            rowKey="id"
            loading={systemLoading}
            scroll={{ x: 'max-content' }}
            pagination={{ pageSize: 15, showSizeChanger: false }}
            expandable={{
              expandedRowRender: renderSystemPrExpanded,
              defaultExpandAllRows: true,
            }}
          />
        </div>
      ) : (
        <div>
          <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
            <Col xs={24} sm={12} md={8}>
              <Input
                placeholder="Search requisitions, titles, departments..."
                prefix={<SearchOutlined />}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onPressEnter={() => fetchData(1)}
                allowClear
              />
            </Col>
            <Col xs={24} sm={8} md={6}>
              <Select
                placeholder="Filter by status"
                allowClear
                style={{ width: '100%' }}
                value={filterStatus}
                onChange={setFilterStatus}
              >
                {STATUS_OPTIONS.map((s) => (
                  <Select.Option key={s} value={s}>{s}</Select.Option>
                ))}
              </Select>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Segmented
                block
                value={originFilter}
                onChange={(val) => setOriginFilter(val as 'ALL' | 'LOCAL' | 'IMPORT')}
                options={[
                  { label: 'All Origins', value: 'ALL' },
                  { label: 'Local', value: 'LOCAL' },
                  { label: 'Import', value: 'IMPORT' },
                ]}
              />
            </Col>
            <Col xs={24} sm={4} md={4}>
              <Button type="primary" onClick={() => fetchData(1)} block>Search</Button>
            </Col>
          </Row>

          <Table
            columns={columns}
            dataSource={data}
            rowKey="id"
            loading={loading}
            scroll={{ x: 'max-content' }}
            pagination={{ current: page, total, pageSize, onChange: setPage, showSizeChanger: false }}
          />
        </div>
      )}

      {/* Upgraded Desktop Draggable & Resizable Modal */}
      <DraggableResizableModal
        title={editingItem ? `Edit Purchase Requisition (${editingItem.requisitionCode})` : 'Create Purchase Requisition (PR)'}
        subtitle="📋 Raise material or item requisitions with live warehouse stock inspection, positive order addition & division store routing"
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        width={1120}
        height={760}
        footer={[
          <Button key="cancel" onClick={() => setModalVisible(false)}>
            Cancel
          </Button>,
          <Button
            key="submit"
            type="primary"
            loading={submitting}
            onClick={handleSubmit}
            style={{ fontWeight: 600 }}
          >
            {editingItem ? 'Update Requisition' : 'Create & Save PR'}
          </Button>,
        ]}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="companyId" hidden><Input /></Form.Item>

          <Card size="small" style={{ marginBottom: 14, background: token.colorFillAlter, borderColor: token.colorBorder }}>
            <Row gutter={16}>
              <Col span={6}>
                <Form.Item
                  name="requisitionCode"
                  label={<span style={{ fontWeight: 600 }}>Requisition Code <Tag color="blue">Auto PR</Tag></span>}
                  rules={[{ required: true, message: 'Requisition code is required' }]}
                >
                  <Input placeholder="e.g. PR-2026-0001" style={{ fontWeight: 700, fontFamily: 'monospace' }} />
                </Form.Item>
              </Col>

              <Col span={8}>
                <Form.Item name="title" label={<span style={{ fontWeight: 600 }}>Title / Subject</span>}>
                  <Input placeholder="e.g. Monthly Wire Drawing Lubricants & Nipple Supply" />
                </Form.Item>
              </Col>

              <Col span={6}>
                <Form.Item
                  name="divisionId"
                  label={
                    <span style={{ fontWeight: 600 }}>
                      <ApartmentOutlined style={{ marginRight: 4, color: token.colorSuccessText }} />
                      Division
                    </span>
                  }
                >
                  <Select
                    placeholder="Select requesting division..."
                    allowClear
                    onChange={() => form.setFieldValue('department', undefined)}
                    options={formDivisions.map((d) => ({
                      value: d.id,
                      label: `${d.code ? `[${d.code}] ` : ''}${d.name}`,
                    }))}
                  />
                </Form.Item>
              </Col>

              <Col span={4}>
                <Form.Item
                  name="purchaseType"
                  label={<span style={{ fontWeight: 600 }}><GlobalOutlined style={{ marginRight: 4 }} />Origin</span>}
                  initialValue="LOCAL"
                >
                  <Segmented
                    block
                    onChange={(origin) => {
                      // An import must state its currency; local is always PKR.
                      const next = origin === 'IMPORT' ? undefined : 'PKR';
                      form.setFieldsValue({ currencyCode: next });
                      setLineItems((current) => repriceForCurrency(current, next));
                    }}
                    options={[
                      { label: 'Local', value: 'LOCAL' },
                      { label: 'Import', value: 'IMPORT' },
                    ]}
                  />
                </Form.Item>
              </Col>
            </Row>

            <Row gutter={16}>
              <Col span={6}>
                <Form.Item
                  name="warehouseId"
                  label={
                    <span style={{ fontWeight: 600 }}>
                      <ShopOutlined style={{ marginRight: 4, color: token.colorWarningText }} />
                      Target Warehouse / Store
                    </span>
                  }
                >
                  <Select
                    placeholder="Select store / warehouse..."
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    options={warehouseOptions}
                  />
                </Form.Item>
              </Col>

              <Col span={6}>
                <Form.Item name="requestType" label={<span style={{ fontWeight: 600 }}>Request Type</span>}>
                  <Select>
                    {REQUEST_TYPES.map((t) => (
                      <Select.Option key={t} value={t}>{t}</Select.Option>
                    ))}
                  </Select>
                </Form.Item>
              </Col>

              <Col span={6}>
                <Form.Item
                  name="department"
                  label={
                    <span style={{ fontWeight: 600 }}>
                      <PartitionOutlined style={{ marginRight: 4, color: token.colorPrimaryText }} />
                      Department
                    </span>
                  }
                >
                  <Select
                    placeholder="Select requesting department..."
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    options={departmentOptions}
                  />
                </Form.Item>
              </Col>

              <Col span={6}>
                <Form.Item name="requestedDeliveryDate" label={<span style={{ fontWeight: 600 }}>Delivery Date</span>}>
                  <DatePicker style={{ width: '100%' }} format="DD/MM/YYYY" />
                </Form.Item>
              </Col>
            </Row>

            {watchedOrigin === 'IMPORT' && (
              <div
                style={{
                  marginTop: 8,
                  padding: '12px 14px',
                  borderRadius: 8,
                  border: '1px dashed var(--theme-primary, #8b5cf6)',
                  background: 'var(--theme-surface-alt, rgba(139, 92, 246, 0.06))',
                }}
              >
                <div style={{ fontWeight: 700, marginBottom: 10, color: 'var(--theme-primary, #a78bfa)', fontSize: 13 }}>
                  <GlobalOutlined style={{ marginRight: 6 }} />
                  Import &amp; Cargo Requirements (LCL / FCL / Port / Schedule)
                </div>
                <Row gutter={[12, 8]}>
                  <Col xs={24} sm={12} md={6}>
                    <Form.Item name="importCargoType" label="Cargo / Shipment Mode" rules={[{ required: true, message: 'Select cargo mode' }]}>
                      <Select
                        placeholder="Select LCL / FCL..."
                        options={[
                          { value: 'LCL', label: 'LCL (Less than Container Load)' },
                          { value: 'FCL_20', label: 'FCL (20ft Container)' },
                          { value: 'FCL_40', label: 'FCL (40ft Container)' },
                          { value: 'AIR', label: 'Air Freight' },
                          { value: 'COURIER', label: 'Courier / DHL / FedEx' },
                        ]}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={4}>
                    <Form.Item name="incoterm" label="Incoterm">
                      <Select
                        allowClear
                        placeholder="FOB / CIF"
                        options={[
                          { value: 'FOB', label: 'FOB' },
                          { value: 'CIF', label: 'CIF' },
                          { value: 'CFR', label: 'CFR' },
                          { value: 'EXW', label: 'EXW' },
                          { value: 'DDP', label: 'DDP' },
                          { value: 'DAP', label: 'DAP' },
                        ]}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={4}>
                    <Form.Item
                      name="currencyCode"
                      label="Currency"
                      tooltip="Currency of the rates entered below. Item master rates are in PKR and are filled in only for PKR."
                      rules={[{ required: true, message: 'Select the currency' }]}
                    >
                      <Select
                        placeholder="Select currency"
                        onChange={(next: string) => setLineItems((current) => repriceForCurrency(current, next))}
                        options={[
                          { value: 'USD', label: 'USD' },
                          { value: 'CNY', label: 'CNY' },
                          { value: 'EUR', label: 'EUR' },
                          { value: 'GBP', label: 'GBP' },
                          { value: 'PKR', label: 'PKR' },
                        ]}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={5}>
                    <Form.Item name="expectedEtd" label="Target ETD (Origin)">
                      <DatePicker style={{ width: '100%' }} format="DD/MM/YYYY" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={5}>
                    <Form.Item name="expectedEta" label="Target ETA (Karachi)">
                      <DatePicker style={{ width: '100%' }} format="DD/MM/YYYY" />
                    </Form.Item>
                  </Col>
                </Row>
                <Row gutter={[12, 8]}>
                  <Col xs={24} sm={12}>
                    <Form.Item name="portOfLoading" label="Port of Loading / Origin Country">
                      <Input placeholder="e.g. Shanghai / Ningbo, China" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12}>
                    <Form.Item name="portOfDischarge" label="Port of Discharge">
                      <Input placeholder="e.g. Karachi Port (KICT / PICT / QICT)" />
                    </Form.Item>
                  </Col>
                </Row>
                <Form.Item name="importRemarks" label="Import / LC / Packing Requirements" style={{ marginBottom: 0 }}>
                  <Input placeholder="e.g. Palletized packing, Certificate of Origin, LC at sight..." />
                </Form.Item>
              </div>
            )}
          </Card>

          <Form.Item name="description" label={<span style={{ fontWeight: 600 }}>Purpose / Requirement Description</span>}>
            <Input.TextArea rows={2} placeholder="Explain purpose of request or special instructions..." />
          </Form.Item>

          {/* Requisition Line Items Table with Live Positive Inbound Stock Calculation */}
          {modalVisible && (
            <PurchaseRequisitionItems
              key={`${requisitionDraft?.companyId || companyId}:${watchedDivisionId ?? ''}`}
              companyId={requisitionDraft?.companyId || companyId}
              divisionId={watchedDivisionId}
              warehouseId={watchedWarehouseId}
              currency={watchedOrigin === 'IMPORT' ? watchedCurrencyCode : 'PKR'}
              lines={lineItems}
              setLines={setLineItems}
            />
          )}

          <Row gutter={16} style={{ marginTop: 12 }}>
            <Col span={24}>
              <Form.Item name="notes" label={<span style={{ fontWeight: 600 }}>Internal Notes</span>}>
                <Input.TextArea rows={2} placeholder="Internal procurement/management notes..." />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </DraggableResizableModal>

      {/* Executive Purchase Requisition Voucher Details Modal */}
      <DraggableResizableModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', paddingRight: 24 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <FileTextOutlined style={{ color: token.colorPrimaryText, fontSize: 20 }} />
              <div>
                <span style={{ fontSize: 16, fontWeight: 700, color: token.colorText }}>
                  Purchase Requisition Voucher
                </span>
                <span style={{ marginLeft: 10, fontFamily: 'monospace', color: token.colorPrimaryText, fontWeight: 700 }}>
                  {viewingItem?.requisitionCode}
                </span>
              </div>
            </div>
            {viewingItem?.status && (
              <Tag
                color={statusColorMap[viewingItem.status] || 'default'}
                style={{
                  fontWeight: 800,
                  padding: '3px 12px',
                  fontSize: 12,
                  letterSpacing: 0.5,
                  borderRadius: 4,
                  margin: 0,
                }}
              >
                {viewingItem.status}
              </Tag>
            )}
          </div>
        }
        open={viewModalVisible}
        onCancel={() => { setViewModalVisible(false); setViewingItem(null); }}
        width={950}
        footer={[
          <Button
            key="print"
            icon={<PrinterOutlined />}
            onClick={() => handlePrintRequisition(viewingItem)}
            style={{ fontWeight: 600 }}
          >
            Print Requisition Voucher
          </Button>,
          viewingItem?.status === 'DRAFT' && (
            <Button
              key="edit"
              icon={<EditOutlined />}
              onClick={() => {
                const item = viewingItem;
                setViewModalVisible(false);
                handleEdit(item);
              }}
            >
              Edit
            </Button>
          ),
          viewingItem?.status === 'DRAFT' && (
            <Button
              key="submit"
              type="primary"
              icon={<SendOutlined />}
              onClick={async () => {
                const id = viewingItem.id;
                setViewModalVisible(false);
                await handleAction(id, 'submit', viewingItem.requisitionCode);
              }}
            >
              Submit to Procurement
            </Button>
          ),
          viewingItem?.status === 'SUBMITTED' && (
            <Button
              key="approve"
              type="primary"
              icon={<CheckOutlined />}
              style={{ background: '#10b981', borderColor: '#10b981' }}
              onClick={async () => {
                const id = viewingItem.id;
                setViewModalVisible(false);
                await handleAction(id, 'approve', viewingItem.requisitionCode);
              }}
            >
              Approve Requisition
            </Button>
          ),
          (viewingItem?.status === 'DRAFT' || viewingItem?.status === 'SUBMITTED') && (
            <Button
              key="cancel"
              danger
              icon={<CloseOutlined />}
              onClick={async () => {
                const id = viewingItem.id;
                setViewModalVisible(false);
                await handleAction(id, 'cancel');
              }}
            >
              Cancel Requisition
            </Button>
          ),
          <Button key="close" onClick={() => { setViewModalVisible(false); setViewingItem(null); }}>
            Close
          </Button>,
        ].filter(Boolean)}
      >
        <Spin spinning={viewLoading}>
          {viewingItem && (() => {
            const meta = parsePrMeta(viewingItem);
            const stepIndex =
              viewingItem.status === 'APPROVED' ? 2 :
                viewingItem.status === 'SUBMITTED' ? 1 :
                  viewingItem.status === 'CANCELLED' ? 1 : 0;

            return (
              <div style={{ padding: '4px 0' }}>
                {/* 1. Executive Banner */}
                <div
                  style={{
                    background: token.colorFillAlter,
                    borderRadius: 8,
                    padding: '16px 20px',
                    border: `1px solid ${token.colorBorder}`,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 16,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: token.colorPrimaryText, letterSpacing: 1, textTransform: 'uppercase' }}>
                      {getCompanyName()} • PROCUREMENT
                    </div>
                    <div style={{ fontSize: 17, fontWeight: 700, color: token.colorText, marginTop: 3 }}>
                      {viewingItem.title || 'Purchase Requisition'}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div
                      style={{
                        background: token.colorBgContainer,
                        border: `1px solid ${token.colorBorder}`,
                        borderRadius: 6,
                        padding: '4px 12px',
                        fontFamily: 'monospace',
                        fontSize: 16,
                        fontWeight: 800,
                        color: token.colorPrimaryText,
                      }}
                    >
                      {viewingItem.requisitionCode}
                    </div>
                    <Tag color={viewingItem.requestType === 'URGENT' ? 'red' : 'blue'} style={{ fontWeight: 700, padding: '4px 10px', fontSize: 12 }}>
                      {viewingItem.requestType || 'STANDARD'}
                    </Tag>
                    <Tag color={meta.origin === 'IMPORT' ? 'purple' : 'cyan'} style={{ fontWeight: 700, padding: '4px 10px', fontSize: 12 }}>
                      {meta.origin}
                    </Tag>
                  </div>
                </div>

                {/* 2. Visual Workflow Stepper */}
                <div
                  style={{
                    background: token.colorFillAlter,
                    padding: '12px 20px',
                    borderRadius: 8,
                    border: `1px solid ${token.colorBorder}`,
                    marginBottom: 16,
                  }}
                >
                  <Steps
                    size="small"
                    current={stepIndex}
                    status={viewingItem.status === 'CANCELLED' ? 'error' : 'process'}
                    items={[
                      { title: 'Draft Created', description: 'Department Initiated' },
                      {
                        title: viewingItem.status === 'CANCELLED' ? 'Cancelled' : 'Submitted',
                        description: viewingItem.status === 'CANCELLED' ? 'Requisition Void' : 'Procurement Review',
                      },
                      { title: 'Approved', description: 'Authorized for PO' },
                      { title: 'PO / Store GRN', description: 'Goods Receipt' },
                    ]}
                  />
                </div>

                {/* 3. Structured Key-Value Grid (Clean 2 Columns, No Text Wrap) */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: 14 }}>
                  {/* Left Column: Organization & Plant */}
                  <div
                    style={{
                      background: token.colorFillAlter,
                      borderRadius: 8,
                      padding: '14px 18px',
                      border: `1px solid ${token.colorBorder}`,
                    }}
                  >
                    <div style={{ fontSize: 11, fontWeight: 700, color: token.colorPrimaryText, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <ApartmentOutlined /> Organization & Plant
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center' }}>
                        <span style={{ width: 150, color: token.colorTextSecondary, fontSize: 12.5, fontWeight: 600, flexShrink: 0 }}>Requesting Dept:</span>
                        <span style={{ color: token.colorText, fontSize: 13, fontWeight: 700 }}>{viewingItem.department || '—'}</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center' }}>
                        <span style={{ width: 150, color: token.colorTextSecondary, fontSize: 12.5, fontWeight: 600, flexShrink: 0 }}>Plant / Division:</span>
                        <span style={{ color: token.colorText, fontSize: 13, fontWeight: 500 }}>{meta.division}</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center' }}>
                        <span style={{ width: 150, color: token.colorTextSecondary, fontSize: 12.5, fontWeight: 600, flexShrink: 0 }}>Target Store / WH:</span>
                        <span style={{ color: token.colorText, fontSize: 13, fontWeight: 500 }}>{meta.store}</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center' }}>
                        <span style={{ width: 150, color: token.colorTextSecondary, fontSize: 12.5, fontWeight: 600, flexShrink: 0 }}>Project Code:</span>
                        <span style={{ color: token.colorText, fontSize: 13, fontFamily: 'monospace' }}>{viewingItem.projectCode || '—'}</span>
                      </div>
                    </div>
                  </div>

                  {/* Right Column: Procurement & Delivery */}
                  <div
                    style={{
                      background: token.colorFillAlter,
                      borderRadius: 8,
                      padding: '14px 18px',
                      border: `1px solid ${token.colorBorder}`,
                    }}
                  >
                    <div style={{ fontSize: 11, fontWeight: 700, color: token.colorPrimaryText, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <ShopOutlined /> Procurement Timeline
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center' }}>
                        <span style={{ width: 150, color: token.colorTextSecondary, fontSize: 12.5, fontWeight: 600, flexShrink: 0 }}>Priority Level:</span>
                        <Tag color={viewingItem.requestType === 'URGENT' ? 'red' : 'blue'} style={{ fontWeight: 700, margin: 0 }}>
                          {viewingItem.requestType || 'STANDARD'}
                        </Tag>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center' }}>
                        <span style={{ width: 150, color: token.colorTextSecondary, fontSize: 12.5, fontWeight: 600, flexShrink: 0 }}>Sourcing Origin:</span>
                        <Tag color={meta.origin === 'IMPORT' ? 'purple' : 'cyan'} style={{ fontWeight: 700, margin: 0 }}>
                          {meta.origin}
                        </Tag>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center' }}>
                        <span style={{ width: 150, color: token.colorTextSecondary, fontSize: 12.5, fontWeight: 600, flexShrink: 0 }}>Required Delivery:</span>
                        <span style={{ color: token.colorText, fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                          <CalendarOutlined style={{ color: token.colorPrimaryText }} />
                          {viewingItem.requestedDeliveryDate ? dayjs(viewingItem.requestedDeliveryDate).format('DD/MM/YYYY') : '—'}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center' }}>
                        <span style={{ width: 150, color: token.colorTextSecondary, fontSize: 12.5, fontWeight: 600, flexShrink: 0 }}>Date Created:</span>
                        <span style={{ color: token.colorText, fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 6 }}>
                          <ClockCircleOutlined style={{ color: token.colorTextSecondary }} />
                          {viewingItem.createdAt ? dayjs(viewingItem.createdAt).format('DD/MM/YYYY HH:mm') : '—'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* 4. Purpose & Remarks Callout Boxes */}
                {viewingItem.description && (
                  <div
                    style={{
                      marginBottom: 10,
                      background: token.colorFillAlter,
                      border: `1px solid ${token.colorBorder}`,
                      borderLeft: `4px solid ${token.colorPrimary}`,
                      borderRadius: '0 8px 8px 0',
                      padding: '10px 16px',
                    }}
                  >
                    <div style={{ fontSize: 11, fontWeight: 700, color: token.colorPrimaryText, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>
                      Purpose / Justification of Requirement
                    </div>
                    <div style={{ color: token.colorText, fontSize: 13.5, fontWeight: 500 }}>
                      {viewingItem.description}
                    </div>
                  </div>
                )}

                {meta.cleanNotes && (
                  <div
                    style={{
                      marginBottom: 14,
                      background: token.colorFillAlter,
                      border: `1px solid ${token.colorBorder}`,
                      borderLeft: `4px solid ${token.colorWarning}`,
                      borderRadius: '0 8px 8px 0',
                      padding: '10px 16px',
                    }}
                  >
                    <div style={{ fontSize: 11, fontWeight: 700, color: token.colorWarningText, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>
                      Internal Procurement & Store Instructions
                    </div>
                    <div style={{ color: token.colorText, fontSize: 13, whiteSpace: 'pre-wrap' }}>
                      {meta.cleanNotes}
                    </div>
                  </div>
                )}

                {/* 5. Requisition Items Table */}
                <div style={{ marginTop: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <span style={{ fontSize: 13.5, fontWeight: 700, color: token.colorText, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <FileTextOutlined style={{ color: token.colorPrimaryText }} />
                      Requisition Items ({viewingItem.lines?.length || 0})
                    </span>
                    <span style={{ fontSize: 12, color: token.colorTextSecondary }}>
                      Currency: <strong style={{ color: token.colorText }}>PKR (Pakistani Rupee)</strong>
                    </span>
                  </div>

                  <Table
                    size="middle"
                    bordered
                    pagination={false}
                    rowKey={(r: any) => r.id || r.lineNumber || Math.random()}
                    dataSource={viewingItem.lines || []}
                    columns={[
                      {
                        title: '#',
                        width: 45,
                        align: 'center',
                        render: (_, __, idx) => <span style={{ color: token.colorTextSecondary, fontWeight: 600 }}>{idx + 1}</span>,
                      },
                      {
                        title: 'Item Description & Technical Specifications',
                        dataIndex: 'justification',
                        key: 'justification',
                        render: (t, r: any) => (
                          <div>
                            <div style={{ fontWeight: 600, fontSize: 13.5, color: token.colorText }}>
                              {t || r.description || r.item?.name || r.item?.itemCode || '—'}
                            </div>
                            {r.item?.itemCode && (
                              <div style={{ fontSize: 11, color: token.colorPrimaryText, fontFamily: 'monospace' }}>
                                Code: {r.item.itemCode}
                              </div>
                            )}
                          </div>
                        ),
                      },
                      {
                        title: 'Quantity',
                        dataIndex: 'quantity',
                        key: 'quantity',
                        width: 120,
                        align: 'right',
                        render: (q) => (
                          <span style={{ fontWeight: 700, fontSize: 14, color: token.colorPrimaryText }}>
                            {Number(q || 0).toLocaleString()}
                          </span>
                        ),
                      },
                      {
                        title: 'UOM',
                        dataIndex: 'uomId',
                        key: 'uomId',
                        width: 90,
                        align: 'center',
                        render: (_, r: any) => (
                          <Tag style={{ fontWeight: 700, fontFamily: 'monospace', margin: 0 }}>
                            {r.uom?.code || r.uomCode || 'PCS'}
                          </Tag>
                        ),
                      },
                      {
                        title: 'Estimated Unit Rate',
                        dataIndex: 'estimatedUnitPrice',
                        key: 'estimatedUnitPrice',
                        width: 160,
                        align: 'right',
                        render: (v) => (
                          <span style={{ fontFamily: 'monospace', fontSize: 13 }}>
                            Rs {Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </span>
                        ),
                      },
                      {
                        title: 'Line Total (PKR)',
                        key: 'lineTotal',
                        width: 170,
                        align: 'right',
                        render: (_, r: any) => {
                          const total = Number(r.estimatedTotalPrice || (Number(r.quantity || 0) * Number(r.estimatedUnitPrice || 0)));
                          return (
                            <span style={{ fontWeight: 700, fontFamily: 'monospace', fontSize: 13.5, color: token.colorSuccessText }}>
                              Rs {total.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </span>
                          );
                        },
                      },
                    ]}
                    summary={(pageData) => {
                      let totalAmount = 0;
                      let totalQty = 0;
                      pageData.forEach((r: any) => {
                        const rowTotal = Number(r.estimatedTotalPrice || (Number(r.quantity || 0) * Number(r.estimatedUnitPrice || 0)));
                        totalAmount += rowTotal;
                        totalQty += Number(r.quantity || 0);
                      });
                      return (
                        <Table.Summary.Row style={{ background: token.colorFillAlter, fontWeight: 700 }}>
                          <Table.Summary.Cell index={0} colSpan={2} align="right">
                            <span style={{ color: token.colorTextSecondary, fontSize: 13 }}>Summary ({pageData.length} item{pageData.length === 1 ? '' : 's'}):</span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={1} align="right">
                            <span style={{ color: token.colorPrimaryText, fontSize: 14 }}>
                              {totalQty.toLocaleString()}
                            </span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={2} colSpan={2} align="right">
                            <span style={{ color: token.colorTextSecondary, fontSize: 13 }}>Grand Total Estimated:</span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={3} align="right">
                            <div style={{ background: token.colorBgContainer, border: `1px solid ${token.colorBorder}`, borderRadius: 6, padding: '4px 10px', display: 'inline-block' }}>
                              <span style={{ color: token.colorSuccessText, fontSize: 15, fontWeight: 800 }}>
                                PKR {totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              </span>
                            </div>
                          </Table.Summary.Cell>
                        </Table.Summary.Row>
                      );
                    }}
                  />
                </div>
              </div>
            );
          })()}
        </Spin>
      </DraggableResizableModal>

      {/* Review & Adjust System-Generated PR Modal */}
      <DraggableResizableModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <SlidersOutlined style={{ color: token.colorPrimaryText, fontSize: 18 }} />
            <span>Review & Adjust System PR ({selectedSystemPr?.requisitionCode})</span>
          </div>
        }
        subtitle="Fine-tune replenishment purchase quantities, select preferred vendor, and approve directly to active Purchase Order (PO) ledger."
        open={adjustModalVisible}
        onCancel={() => setAdjustModalVisible(false)}
        width={1050}
        height={680}
        footer={[
          <Button key="cancel" onClick={() => setAdjustModalVisible(false)}>
            Close
          </Button>,
          <Popconfirm
            key="approveToPoConfirm"
            title="Confirm Direct Push to Active PO"
            description="Are you sure you want to approve this Requisition and push it directly into the active Purchase Order (PO) ledger?"
            okText="Yes, Push to PO"
            cancelText="Cancel"
            okButtonProps={{ style: { background: '#059669', borderColor: '#059669', fontWeight: 700 } }}
            onConfirm={() => {
              if (!selectedSystemPr) return;
              handleApproveToPo(selectedSystemPr.id, {
                supplierId: adjustSupplierId,
                notes: adjustNotes,
                lines: adjustLines.map((l) => ({
                  lineId: l.lineId,
                  quantity: l.quantity,
                  estimatedUnitPrice: l.unitPrice,
                  supplierId: l.supplierId || adjustSupplierId,
                })),
              });
            }}
          >
            <Button
              type="primary"
              loading={convertingId === selectedSystemPr?.id}
              icon={<ThunderboltOutlined />}
              style={{ background: '#059669', borderColor: '#059669', fontWeight: 700 }}
            >
              ⚡ Approve & Push to PO Ledger
            </Button>
          </Popconfirm>,
        ]}
      >
        <div style={{ padding: '4px 0' }}>
          {/* Header Card */}
          <Card size="small" style={{ marginBottom: 14, background: token.colorFillAlter, borderColor: token.colorBorder }}>
            <Row gutter={16} align="middle">
              <Col span={8}>
                <div style={{ fontSize: 11, color: token.colorTextSecondary, textTransform: 'uppercase', fontWeight: 700 }}>
                  Raw Material Family
                </div>
                <div style={{ fontSize: 15, fontWeight: 700, color: token.colorPrimaryText, marginTop: 2 }}>
                  {selectedSystemPr?.department || 'Raw Materials'}
                </div>
              </Col>
              <Col span={8}>
                <div style={{ fontSize: 11, color: token.colorTextSecondary, textTransform: 'uppercase', fontWeight: 700 }}>
                  Replenishment Policy
                </div>
                <div style={{ fontSize: 13, fontWeight: 600, color: token.colorText, marginTop: 2 }}>
                  3-Month Rolling Sales & Consumption Model
                </div>
              </Col>
              <Col span={8}>
                <div style={{ fontSize: 11, color: token.colorTextSecondary, textTransform: 'uppercase', fontWeight: 700 }}>
                  Total Estimated Outlay
                </div>
                <div style={{ fontSize: 15, fontWeight: 800, color: token.colorSuccessText, marginTop: 2, fontFamily: 'monospace' }}>
                  PKR {adjustLines.reduce((acc, l) => acc + (Number(l.quantity || 0) * Number(l.unitPrice || 0)), 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </div>
              </Col>
            </Row>
          </Card>

          {/* Supplier and Approval Notes row */}
          <Row gutter={16} style={{ marginBottom: 14 }}>
            <Col span={12}>
              <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 600, color: token.colorText }}>
                <ShoppingOutlined style={{ marginRight: 6, color: token.colorPrimaryText }} />
                Assign Target Supplier / Vendor for PO
              </div>
              <Select
                placeholder="Select vendor for Purchase Order..."
                style={{ width: '100%' }}
                value={adjustSupplierId}
                onChange={(val) => setAdjustSupplierId(val)}
                options={suppliersList.map((s) => ({
                  value: s.id,
                  label: `${s.supplierCode ? `[${s.supplierCode}] ` : ''}${s.name}`,
                }))}
                allowClear
              />
            </Col>
            <Col span={12}>
              <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 600, color: token.colorText }}>
                <FileTextOutlined style={{ marginRight: 6, color: token.colorPrimaryText }} />
                Approval Notes / Overrides
              </div>
              <Input
                placeholder="Optional procurement notes or justification..."
                value={adjustNotes}
                onChange={(e) => setAdjustNotes(e.target.value)}
              />
            </Col>
          </Row>

          {/* Deficit Items Editable Grid */}
          <div style={{ marginBottom: 8, fontSize: 12, fontWeight: 700, color: token.colorPrimaryText }}>
            Consolidated Deficit Items (Quantities & Rates Override Grid):
          </div>
          <Table
            size="small"
            pagination={false}
            dataSource={adjustLines}
            rowKey="lineId"
            columns={[
              {
                title: '#',
                width: 40,
                render: (_, __, idx) => idx + 1,
              },
              {
                title: 'Item Code',
                dataIndex: 'itemCode',
                key: 'itemCode',
                width: 130,
                render: (c) => <span style={{ fontFamily: 'monospace', fontWeight: 700, color: token.colorText }}>{c}</span>,
              },
              {
                title: 'Raw Material Name',
                dataIndex: 'itemName',
                key: 'itemName',
                render: (n) => <span style={{ fontWeight: 600, color: token.colorText }}>{n}</span>,
              },
              {
                title: 'UOM',
                dataIndex: 'uomCode',
                key: 'uomCode',
                width: 75,
              },
              {
                title: 'Current Available Stock',
                dataIndex: 'currentStock',
                key: 'currentStock',
                width: 140,
                align: 'right',
                render: (s) => (
                  <Tag color="orange" style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                    {Number(s || 0).toLocaleString()}
                  </Tag>
                ),
              },
              {
                title: 'PR Order Qty (Editable)',
                dataIndex: 'quantity',
                key: 'quantity',
                width: 160,
                align: 'right',
                render: (val, record, idx) => (
                  <InputNumber
                    min={1}
                    value={val}
                    onChange={(newVal) => {
                      const updated = [...adjustLines];
                      updated[idx].quantity = Number(newVal || 1);
                      setAdjustLines(updated);
                    }}
                    style={{ width: '100%', fontWeight: 700 }}
                  />
                ),
              },
              {
                title: 'Unit Rate PKR (Editable)',
                dataIndex: 'unitPrice',
                key: 'unitPrice',
                width: 160,
                align: 'right',
                render: (val, record, idx) => (
                  <InputNumber
                    min={0}
                    step={0.5}
                    value={val}
                    onChange={(newVal) => {
                      const updated = [...adjustLines];
                      updated[idx].unitPrice = Number(newVal || 0);
                      setAdjustLines(updated);
                    }}
                    style={{ width: '100%', fontWeight: 700 }}
                  />
                ),
              },
              {
                title: 'Subtotal (PKR)',
                key: 'lineTotal',
                width: 150,
                align: 'right',
                render: (_, r) => {
                  const lineTotal = Number(r.quantity || 0) * Number(r.unitPrice || 0);
                  return (
                    <span style={{ fontWeight: 800, color: token.colorSuccessText, fontFamily: 'monospace' }}>
                      Rs {lineTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </span>
                  );
                },
              },
            ]}
          />
        </div>
      </DraggableResizableModal>

      {/* Pre-Save Centered Confirmation Summary Modal */}
      <Modal
        centered
        open={Boolean(pendingConfirmPr)}
        onCancel={() => { if (!submitting) setPendingConfirmPr(null); }}
        width={680}
        maskClosable={!submitting}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <FileDoneOutlined style={{ color: token.colorPrimary, fontSize: 18 }} />
            <span style={{ fontWeight: 700, color: token.colorText }}>
              {pendingConfirmPr?.isEdit
                ? 'Confirm Purchase Requisition Update'
                : 'Confirm Purchase Requisition Summary'}
            </span>
          </div>
        }
        footer={[
          <Button
            key="cancel"
            disabled={submitting}
            onClick={() => setPendingConfirmPr(null)}
          >
            Cancel
          </Button>,
          <Button
            key="confirm"
            type="primary"
            icon={<CheckOutlined />}
            loading={submitting}
            onClick={() => void executeSavePr()}
            style={{ fontWeight: 600 }}
          >
            {pendingConfirmPr?.isEdit ? 'Confirm & Update PR' : 'Confirm & Save PR'}
          </Button>,
        ]}
      >
        {pendingConfirmPr && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: '8px 16px',
                padding: '10px 14px',
                borderRadius: 8,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
                fontSize: 12.5,
                color: token.colorText,
              }}
            >
              <div>
                <span style={{ color: token.colorTextSecondary }}>PR Number: </span>
                <strong style={{ fontFamily: 'monospace' }}>{pendingConfirmPr.requisitionCode}</strong>
              </div>
              <div>
                <span style={{ color: token.colorTextSecondary }}>Priority / Type: </span>
                <Tag color={pendingConfirmPr.requestType === 'URGENT' ? 'error' : 'blue'} style={{ margin: 0, fontWeight: 600 }}>
                  {pendingConfirmPr.requestType}
                </Tag>{' '}
                <Tag color="default" style={{ margin: 0 }}>{pendingConfirmPr.purchaseType}</Tag>
              </div>
              <div>
                <span style={{ color: token.colorTextSecondary }}>Division: </span>
                <strong>{pendingConfirmPr.divisionLabel}</strong>
              </div>
              <div>
                <span style={{ color: token.colorTextSecondary }}>Store / Warehouse: </span>
                <strong>{pendingConfirmPr.warehouseLabel}</strong>
              </div>
              <div>
                <span style={{ color: token.colorTextSecondary }}>PR Date: </span>
                <strong>{pendingConfirmPr.prDate}</strong>
              </div>
              <div>
                <span style={{ color: token.colorTextSecondary }}>Required By Date: </span>
                <strong>{pendingConfirmPr.requiredByDate}</strong>
              </div>
              {pendingConfirmPr.departmentLabel && (
                <div>
                  <span style={{ color: token.colorTextSecondary }}>Department: </span>
                  <strong>{pendingConfirmPr.departmentLabel}</strong>
                </div>
              )}
              {pendingConfirmPr.preferredSupplier && (
                <div>
                  <span style={{ color: token.colorTextSecondary }}>Preferred Supplier: </span>
                  <strong>{pendingConfirmPr.preferredSupplier}</strong>
                </div>
              )}
            </div>

            <Table
              size="small"
              pagination={false}
              rowKey="lineNumber"
              scroll={{ y: 220 }}
              dataSource={pendingConfirmPr.lines}
              columns={[
                {
                  title: '#',
                  dataIndex: 'lineNumber',
                  width: 40,
                  align: 'center',
                },
                {
                  title: 'Item (Code & Name)',
                  key: 'item',
                  render: (_: any, r: any) => (
                    <div>
                      <div style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: 12 }}>{r.itemCode}</div>
                      <div style={{ fontSize: 12, color: token.colorTextSecondary }}>{r.itemName}</div>
                    </div>
                  ),
                },
                {
                  title: 'Quantity',
                  key: 'qty',
                  width: 115,
                  align: 'right',
                  render: (_: any, r: any) => (
                    <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {r.quantity.toLocaleString()} {r.uomCode}
                    </strong>
                  ),
                },
                {
                  title: `Est. Rate (${pendingConfirmPr.currencyCode})`,
                  dataIndex: 'rate',
                  width: 115,
                  align: 'right',
                  render: (v: number) => (
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  ),
                },
                {
                  title: `Est. Total (${pendingConfirmPr.currencyCode})`,
                  dataIndex: 'lineTotal',
                  width: 125,
                  align: 'right',
                  render: (v: number) => (
                    <strong style={{ fontVariantNumeric: 'tabular-nums', color: token.colorPrimary }}>
                      {Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </strong>
                  ),
                },
              ]}
            />

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 14px',
                borderRadius: 8,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 600, color: token.colorTextSecondary }}>
                Total Items: <strong style={{ color: token.colorText }}>{pendingConfirmPr.lines.length}</strong>
              </span>
              <span style={{ fontSize: 14, fontWeight: 700, color: token.colorText }}>
                Total Estimated Value:{' '}
                <span style={{ color: token.colorSuccess, fontVariantNumeric: 'tabular-nums' }}>
                  {pendingConfirmPr.currencyCode === 'PKR' ? 'Rs ' : `${pendingConfirmPr.currencyCode} `}
                  {pendingConfirmPr.totalEstimatedAmount.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
              </span>
            </div>
          </div>
        )}
      </Modal>

      {/* Branded centered success pop-up: closes itself after 2.2 seconds */}
      <ProcurementSaveSuccess
        open={Boolean(savedPrSuccess)}
        onClose={closePrSuccess}
        title={savedPrSuccess?.isEdit ? 'Purchase Requisition Updated Successfully' : 'Purchase Requisition Saved Successfully'}
        referenceLabel="PR #"
        referenceNumber={savedPrSuccess?.requisitionCode || ''}
        details={savedPrSuccess ? [
          { label: 'Division', value: savedPrSuccess.divisionLabel },
          { label: 'Store / Warehouse', value: savedPrSuccess.warehouseLabel },
          { label: 'Items', value: savedPrSuccess.itemCount },
          {
            label: 'Total Estimated',
            value: `${savedPrSuccess.currencyCode === 'PKR' ? 'Rs' : savedPrSuccess.currencyCode} ${savedPrSuccess.totalEstimatedAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          },
        ] : []}
      />
    </Card>
  );
};

export default PurchaseRequisitionManagement;
