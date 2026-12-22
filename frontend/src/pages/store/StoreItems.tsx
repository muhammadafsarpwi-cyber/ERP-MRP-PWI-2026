import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  App,
  Card,
  Dropdown,
  Table,
  Select,
  Tag,
  Row,
  Col,
  Space,
  Input,
  InputNumber,
  Button,
  Badge,
  Tooltip,
  theme,
  Alert,
  Typography,
} from 'antd';
import {
  AppstoreOutlined,
  SearchOutlined,
  ReloadOutlined,
  ApartmentOutlined,
  BranchesOutlined,
  BuildOutlined,
  ShopOutlined,
  DownloadOutlined,
  ClearOutlined,
  CheckCircleOutlined,
  InfoCircleOutlined,
  HistoryOutlined,
  CheckOutlined,
  EditOutlined,
  StopOutlined,
  RollbackOutlined,
  DeleteOutlined,
  EyeOutlined,
  EyeInvisibleOutlined,
  WarningOutlined,
  ExclamationCircleOutlined,
  DollarOutlined,
  PlusOutlined,
  FileTextOutlined,
  PrinterOutlined,
  FilePdfOutlined,
  FileExcelOutlined,
  WhatsAppOutlined,
  DownOutlined,
  TeamOutlined,
  UserOutlined,
  UploadOutlined,
  AimOutlined,
} from '@ant-design/icons';
import ArAdminActions from '../../components/sales/ArAdminActions';
import type { ColumnsType } from 'antd/es/table';
import { useNavigate, useLocation } from 'react-router-dom';
import apiService from '../../services/api';
import { usePermission } from '../../hooks/usePermission';
import { useHeaderActions } from '../../components/layout/headerActionsStore';
import { NON_STORE_ITEM_TYPES } from '../../utils/storeItemScope';
import PageHeader from '../../components/shared/PageHeader';
import StoreFilterBar from './components/StoreFilterBar';
import PartyBadges from './components/reorder/PartyBadges';
import StoreItemSheet, { type StoreItemLevels, type StoreItemSheetRecord } from './components/reorder/StoreItemSheet';
import { errorText, fetchItemLinks, fetchParties, formatQty, partyLabel, saveItemLinks, UNLINKED, type ItemLink, type Parties } from './components/reorder/reorderData';
import PillSwitch from './components/reorder/PillSwitch';
import {
  formatLeadTime, hasOrderLevels, LEAD_TIME_LABEL, MAX_LEAD_TIME_DAYS, STOCK_LEVEL_LABELS, stockLevelErrors, suggestedOrderQty,
} from './components/stockLevels/stockLevelModel';
import StockLevelImportSheet from './components/stockLevels/StockLevelImportSheet';
import {
  downloadStockLevelsXlsx,
  matchesStockLevelStatus,
  STOCK_LEVEL_STATUS_LABELS,
  type StockLevelStatus,
} from './components/stockLevels/stockLevelExcel';
import StoreMaterialLifecycleModal from './components/lifecycle/StoreMaterialLifecycleModal';
import {
  printStoreItemsReport,
  downloadStoreItemsPdf,
  downloadStoreItemsXlsx,
  shareStoreItemsWhatsApp,
  type StoreItemExportRow,
  type StoreItemsExportOptions,
} from '../../utils/storeItemsExport';

const { Text } = Typography;

interface Division {
  id: string;
  divisionCode: string;
  name: string;
  status?: string;
}

interface Section {
  id: string;
  sectionCode: string;
  name: string;
  divisionId?: string;
  status?: string;
}

interface Department {
  id: string;
  departmentCode: string;
  name: string;
  divisionId?: string;
  sectionId?: string;
  status?: string;
}

interface Store {
  id: string;
  storeCode: string;
  storeName: string;
  storeType: string;
  divisionId?: string | null;
  sectionId?: string | null;
  departmentId?: string | null;
  warehouseId?: string | null;
  status?: string;
}

const EXCLUDED_MANUFACTURING_TYPES = NON_STORE_ITEM_TYPES;

const matchesParty = (id: string | undefined, filter: string | undefined) =>
  !filter || (filter === UNLINKED ? !id : id === filter);

interface ItemDetail {
  id: string;
  itemCode: string;
  name: string;
  itemType?: string;
  categoryName?: string;
  uomCode?: string;
  uomName?: string;
  costPrice?: number;
}

interface StoreItemRecord {
  id: string;
  storeId: string;
  itemId: string;
  divisionId?: string | null;
  item?: ItemDetail | null;
  store?: Store;
  bin: string | null;
  rack: string | null;
  shelf: string | null;
  locationDetail: string | null;
  minimumStock: number;
  reorderLevel: number;
  maximumStock: number;
  preferredIssueMethod: string;
  batchTracked: boolean;
  serialTracked: boolean;
  onHandStock?: number;
  availableStock?: number;
  status: string;
}

const StoreItems: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const { can, isAdmin, user: permissionUser } = usePermission();

  // Claim top-right header action slot so stale buttons from other modules never bleed into Store Items
  const routeTabId = location.pathname || '/store/items';
  useEffect(() => {
    const store = useHeaderActions.getState();
    store.claimActionsSlot(routeTabId);
    return () => store.releaseActionsSlot(routeTabId);
  }, [routeTabId]);

  const canRevealInventoryValue = useMemo(() => {
    if (isAdmin || can('store.value.view')) return true;
    const u = permissionUser as any;
    const roleStrings: string[] = [];
    if (u?.roleName) roleStrings.push(String(u.roleName));
    if (u?.roleCode) roleStrings.push(String(u.roleCode));
    if (typeof u?.role === 'string') {
      roleStrings.push(u.role);
    } else if (u?.role) {
      if (u.role.name) roleStrings.push(String(u.role.name));
      if (u.role.roleCode) roleStrings.push(String(u.role.roleCode));
    }
    if (Array.isArray(u?.roles)) {
      for (const r of u.roles) {
        if (typeof r === 'string') roleStrings.push(r);
        else if (r) {
          if (r.name) roleStrings.push(String(r.name));
          if (r.roleCode) roleStrings.push(String(r.roleCode));
        }
      }
    }
    const allowed = [
      'super admin',
      'super_admin',
      'superadmin',
      'administrator',
      'admin',
      'store manager',
      'store_manager',
      'finance manager',
      'finance_manager',
      'director',
    ];
    return roleStrings
      .map((s) => s.trim().toLowerCase())
      .some((r) => allowed.some((tok) => r === tok || r.includes(tok)));
  }, [isAdmin, can, permissionUser]);
  const [showInventoryValue, setShowInventoryValue] = useState(false);

  // Master lookups
  const [divisions, setDivisions] = useState<Division[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [stores, setStores] = useState<Store[]>([]);
  const [itemMasterMap, setItemMasterMap] = useState<Map<string, { itemCode: string; name: string; itemType?: string; categoryName?: string; uomCode?: string; costPrice?: number }>>(new Map());
  const [allGeneralItems, setAllGeneralItems] = useState<StoreItemRecord[]>([]);
  const [balanceByWarehouse, setBalanceByWarehouse] = useState<Map<string, Map<string, { onHand: number; available: number }>>>(new Map());

  // Selection states
  const [selectedDivisionId, setSelectedDivisionId] = useState<string | undefined>();
  const [selectedSectionId, setSelectedSectionId] = useState<string | undefined>();
  const [selectedDepartmentId, setSelectedDepartmentId] = useState<string | undefined>();
  const [selectedStoreId, setSelectedStoreId] = useState<string | undefined>();

  // Filter & Search states
  const [searchText, setSearchText] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [stockHealthFilter, setStockHealthFilter] = useState<'ALL' | 'HEALTHY' | 'LOW' | 'OUT'>('ALL');
  const [levelStatusFilter, setLevelStatusFilter] = useState<StockLevelStatus>('ALL');
  const [importOpen, setImportOpen] = useState<boolean>(false);
  const [supplierFilter, setSupplierFilter] = useState<string | undefined>();
  const [customerFilter, setCustomerFilter] = useState<string | undefined>();
  const [exporting, setExporting] = useState<boolean>(false);

  // Optional preferred supplier / linked customer per item. null while the links are not loaded.
  const [itemLinks, setItemLinks] = useState<Map<string, ItemLink> | null>(null);
  const [parties, setParties] = useState<Parties>({ suppliers: [], customers: [] });
  const [sheetItem, setSheetItem] = useState<StoreItemSheetRecord | null>(null);

  // Data & loading states
  const [items, setItems] = useState<StoreItemRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [lookupsLoading, setLookupsLoading] = useState<boolean>(true);
  const [lifecycleItem, setLifecycleItem] = useState<{ itemId: string; itemCode?: string; itemName?: string } | null>(null);
  const [editingCell, setEditingCell] = useState<{
    itemId: string;
    field: 'locationDetail' | 'minimumStock' | 'reorderLevel' | 'maximumStock' | 'leadTimeDays';
  } | null>(null);
  const [editingValue, setEditingValue] = useState<string | number | null>(null);
  const [savingCell, setSavingCell] = useState<boolean>(false);

  // 1. Initial Load of master data (Divisions, Sections, Departments, Stores, Items, Balances)
  const loadInitialLookups = useCallback(async () => {
    setLookupsLoading(true);
    try {
      const [divRes, secRes, deptRes, storeRes, itemRes, balRes] = await Promise.allSettled([
        apiService.get<any>('/divisions', { limit: 100, status: 'ACTIVE' }),
        apiService.get<any>('/sections', { limit: 200, status: 'ACTIVE' }),
        apiService.get<any>('/departments', { limit: 300, status: 'ACTIVE' }),
        apiService.get<any>('/store/stores', { status: 'ACTIVE' }),
        apiService.get<any>('/master-data/items/lookup'),
        apiService.get<any>('/inventory/balances', { limit: 5000 }),
      ]);

      if (divRes.status === 'fulfilled') {
        const raw = divRes.value;
        setDivisions(Array.isArray(raw) ? raw : raw?.data || []);
      }
      if (secRes.status === 'fulfilled') {
        const raw = secRes.value;
        setSections(Array.isArray(raw) ? raw : raw?.data || []);
      }
      if (deptRes.status === 'fulfilled') {
        const raw = deptRes.value;
        setDepartments(Array.isArray(raw) ? raw : raw?.data || []);
      }
      if (storeRes.status === 'fulfilled') {
        const raw = storeRes.value;
        const rawStores: Store[] = Array.isArray(raw) ? raw : raw?.data || [];
        setStores(rawStores.filter((s) => String(s.storeType || '').toUpperCase() === 'GENERAL'));
      }
      if (balRes.status === 'fulfilled') {
        const raw = balRes.value;
        const list: any[] = Array.isArray(raw) ? raw : raw?.data || [];
        const whMap = new Map<string, Map<string, { onHand: number; available: number }>>();
        list.forEach((b: any) => {
          const whId = b.warehouseId || b.warehouse_id;
          const itemId = b.itemId || b.item_id;
          if (!whId || !itemId) return;
          const onHand = Number(b.onHand ?? b.on_hand ?? 0);
          const available = Number(b.available ?? onHand);
          if (!whMap.has(whId)) whMap.set(whId, new Map());
          const itemMap = whMap.get(whId)!;
          const sum = itemMap.get(itemId);
          itemMap.set(itemId, { onHand: (sum?.onHand || 0) + onHand, available: (sum?.available || 0) + available });
        });
        setBalanceByWarehouse(whMap);
      }
      if (itemRes.status === 'fulfilled') {
        const raw = itemRes.value;
        const list = Array.isArray(raw) ? raw : raw?.data || [];
        const map = new Map<string, { itemCode: string; name: string; itemType?: string; categoryName?: string; uomCode?: string; costPrice?: number }>();
        const generalRecords: StoreItemRecord[] = [];
        list.forEach((it: any) => {
          const itemType = String(it.itemType || 'OTHER').toUpperCase();
          const isStoreItem = Boolean(it.isStoreItem ?? it.is_store_item);
          if (it.id && isStoreItem && !EXCLUDED_MANUFACTURING_TYPES.has(itemType)) {
            const uomCode = it.baseUom?.code || it.uom?.code || it.uomCode;
            const categoryName = it.category?.name || it.categoryName;
            const storageLocation = it.storageLocation || it.storage_location || null;
            const costPrice = Number(
              it.standardCost ?? it.costPrice ?? it.unitCost ?? it.averageCost ?? it.purchasePrice ?? 0,
            );
            map.set(it.id, {
              itemCode: it.itemCode,
              name: it.name,
              itemType,
              categoryName,
              uomCode,
              costPrice: Number.isFinite(costPrice) ? costPrice : 0,
            });
            generalRecords.push({
              id: `master-${it.id}`,
              storeId: '',
              itemId: it.id,
              divisionId: it.divisionId || it.division_id || null,
              item: {
                id: it.id,
                itemCode: it.itemCode,
                name: it.name,
                itemType,
                categoryName,
                uomCode,
                uomName: it.baseUom?.name || it.uom?.name,
                costPrice: Number.isFinite(costPrice) ? costPrice : 0,
              },
              bin: null,
              rack: null,
              shelf: null,
              locationDetail: storageLocation,
              minimumStock: Number(it.minimumStockLevel || 0),
              reorderLevel: Number(it.reorderLevel || 0),
              maximumStock: Number(it.maximumStockLevel || 0),
              preferredIssueMethod: 'MANUAL',
              batchTracked: Boolean(it.batchTracked),
              serialTracked: Boolean(it.serialTracked),
              status: it.isActive === false ? 'INACTIVE' : 'ACTIVE',
            });
          }
        });
        setItemMasterMap(map);
        setAllGeneralItems(generalRecords);
      }
    } catch (err) {
      console.error('Failed to load initial lookups:', err);
    } finally {
      setLookupsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadInitialLookups();
  }, [loadInitialLookups]);

  const loadLinks = useCallback(async () => {
    const [links, people] = await Promise.allSettled([fetchItemLinks(), fetchParties()]);
    setItemLinks(links.status === 'fulfilled' ? links.value : null);
    if (people.status === 'fulfilled') setParties(people.value);
  }, []);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  // 2. Cascaded filtered lists (strictly Store-related Sections & Departments)
  const storeLinkedSectionIds = useMemo(() => {
    const ids = new Set<string>();
    stores.forEach((st) => {
      if (st.sectionId) ids.add(st.sectionId);
    });
    departments.forEach((d) => {
      if (
        d.sectionId &&
        (stores.some((st) => st.departmentId === d.id) ||
          d.name.toLowerCase().includes('store'))
      ) {
        ids.add(d.sectionId);
      }
    });
    return ids;
  }, [stores, departments]);

  const availableSections = useMemo(() => {
    return sections.filter((s) => {
      if (selectedDivisionId && s.divisionId !== selectedDivisionId) return false;
      const isStoreSection =
        storeLinkedSectionIds.has(s.id) || s.name.toLowerCase().includes('store');
      return isStoreSection;
    });
  }, [sections, selectedDivisionId, storeLinkedSectionIds]);

  const availableDepartments = useMemo(() => {
    return departments.filter((d) => {
      if (selectedDivisionId && d.divisionId !== selectedDivisionId) return false;
      if (selectedSectionId) {
        return d.sectionId === selectedSectionId;
      }
      const isStoreDept =
        stores.some((st) => st.departmentId === d.id) ||
        d.name.toLowerCase().includes('store');
      return isStoreDept;
    });
  }, [departments, selectedDivisionId, selectedSectionId, stores]);

  // Auto-select Department when a Section is chosen and has exactly 1 matching department
  useEffect(() => {
    if (selectedSectionId && availableDepartments.length === 1) {
      const onlyDeptId = availableDepartments[0].id;
      if (selectedDepartmentId !== onlyDeptId) {
        setSelectedDepartmentId(onlyDeptId);
      }
    }
  }, [selectedSectionId, availableDepartments, selectedDepartmentId]);

  // Stores filtered by current hierarchy selection
  const matchingStores = useMemo(() => {
    return stores.filter((st) => {
      if (selectedDivisionId && st.divisionId && st.divisionId !== selectedDivisionId) return false;
      if (selectedSectionId && st.sectionId && st.sectionId !== selectedSectionId) return false;
      if (selectedDepartmentId && st.departmentId && st.departmentId !== selectedDepartmentId) return false;
      return true;
    });
  }, [stores, selectedDivisionId, selectedSectionId, selectedDepartmentId]);

  // 3. Silently auto-resolve linked Store when Division -> Section -> Department are selected
  useEffect(() => {
    if (selectedDepartmentId) {
      if (matchingStores.length > 0) {
        if (!selectedStoreId || !matchingStores.some((s) => s.id === selectedStoreId)) {
          setSelectedStoreId(matchingStores[0].id);
        }
      } else {
        setSelectedStoreId(undefined);
      }
    } else {
      setSelectedStoreId(undefined);
    }
  }, [selectedDepartmentId, matchingStores, selectedStoreId]);

  // 4. Fetch store items when selectedStoreId changes
  const loadItems = useCallback(async (storeId: string) => {
    setLoading(true);
    try {
      const response = await apiService.get<any>(`/store/stores/${storeId}/items`);
      const list: StoreItemRecord[] = Array.isArray(response) ? response : response?.data || [];
      setItems(list);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedDepartmentId && selectedStoreId) {
      loadItems(selectedStoreId);
      return;
    }

    // Progressive live filter across all General Store items & warehouses
    const activeWhIds = stores
      .filter((s) => !selectedDivisionId || !s.divisionId || s.divisionId === selectedDivisionId)
      .map((s) => s.warehouseId)
      .filter((id): id is string => Boolean(id));

    const nextItems = allGeneralItems
      .filter((it) => {
        if (!selectedDivisionId) return true;
        return it.divisionId === selectedDivisionId;
      })
      .map((it) => {
        let onHand = 0;
        let available = 0;
        activeWhIds.forEach((whId) => {
          const balance = balanceByWarehouse.get(whId)?.get(it.itemId);
          if (balance) {
            onHand += balance.onHand;
            available += balance.available;
          }
        });
        return {
          ...it,
          onHandStock: onHand,
          availableStock: available,
        };
      });

    setItems(nextItems);
  }, [selectedDepartmentId, selectedStoreId, selectedDivisionId, stores, allGeneralItems, balanceByWarehouse, loadItems]);

  // Selection handlers
  const handleDivisionChange = (divisionId?: string) => {
    setSelectedDivisionId(divisionId);
    setSelectedSectionId(undefined);
    setSelectedDepartmentId(undefined);
  };

  const handleSectionChange = (sectionId?: string) => {
    setSelectedSectionId(sectionId);
    setSelectedDepartmentId(undefined);
  };

  const handleDepartmentChange = (departmentId?: string) => {
    setSelectedDepartmentId(departmentId);
  };

  const handleResetFilters = () => {
    setSelectedDivisionId(undefined);
    setSelectedSectionId(undefined);
    setSelectedDepartmentId(undefined);
    setSelectedStoreId(undefined);
    setSearchText('');
    setCategoryFilter('ALL');
    setStatusFilter('ALL');
    setStockHealthFilter('ALL');
    setLevelStatusFilter('ALL');
    setSupplierFilter(undefined);
    setCustomerFilter(undefined);
  };

  const getItemStockHealth = useCallback((item: StoreItemRecord): 'OUT' | 'LOW' | 'HEALTHY' => {
    const qty = Number(item.onHandStock || 0);
    if (qty <= 0) return 'OUT';
    const threshold = Math.max(Number(item.reorderLevel || 0), Number(item.minimumStock || 0));
    if (threshold > 0 && qty <= threshold) return 'LOW';
    return 'HEALTHY';
  }, []);

  const getItemCostPrice = useCallback(
    (item: StoreItemRecord): number => {
      const master = itemMasterMap.get(item.itemId);
      return Number(item.item?.costPrice ?? master?.costPrice ?? 0) || 0;
    },
    [itemMasterMap],
  );

  // Find active selected store record
  const currentStore = useMemo(() => {
    return stores.find((s) => s.id === selectedStoreId);
  }, [stores, selectedStoreId]);

  const availableCategories = useMemo(() => {
    const types = new Set<string>();
    items.forEach((item) => {
      const master = itemMasterMap.get(item.itemId);
      const t = (item.item?.itemType || master?.itemType || '').toUpperCase();
      if (t && !EXCLUDED_MANUFACTURING_TYPES.has(t)) {
        types.add(t);
      }
    });
    return Array.from(types).sort();
  }, [items, itemMasterMap]);

  // Base filtered items (before KPI stockHealthFilter) so all 5 KPI cards stay visible & clickable
  const baseFilteredItems = useMemo(() => {
    return items
      .filter((item) => {
        const master = itemMasterMap.get(item.itemId);
        const itemType = (item.item?.itemType || master?.itemType || '').toUpperCase();
        if (EXCLUDED_MANUFACTURING_TYPES.has(itemType)) {
          return false;
        }
        if (categoryFilter !== 'ALL' && itemType !== categoryFilter) {
          return false;
        }
        if (statusFilter !== 'ALL' && item.status !== statusFilter) {
          return false;
        }
        const link = itemLinks?.get(item.itemId);
        if (!matchesParty(link?.preferredSupplier?.id, supplierFilter) || !matchesParty(link?.linkedCustomer?.id, customerFilter)) {
          return false;
        }
        if (!searchText.trim()) return true;

        const q = searchText.toLowerCase().trim();
        const code = (item.item?.itemCode || master?.itemCode || '').toLowerCase();
        const name = (item.item?.name || master?.name || '').toLowerCase();
        const cat = (item.item?.categoryName || master?.categoryName || itemType || '').toLowerCase();
        const rawId = item.itemId?.toLowerCase() || '';
        const bin = item.bin?.toLowerCase() || '';
        const rack = item.rack?.toLowerCase() || '';
        const shelf = item.shelf?.toLowerCase() || '';
        const loc = item.locationDetail?.toLowerCase() || '';

        return (
          code.includes(q) ||
          name.includes(q) ||
          cat.includes(q) ||
          rawId.includes(q) ||
          bin.includes(q) ||
          rack.includes(q) ||
          shelf.includes(q) ||
          loc.includes(q) ||
          Boolean(link?.preferredSupplier?.name.toLowerCase().includes(q)) ||
          Boolean(link?.linkedCustomer?.name.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        const stockA = Number(a.onHandStock || 0);
        const stockB = Number(b.onHandStock || 0);
        if ((stockB > 0 ? 1 : 0) !== (stockA > 0 ? 1 : 0)) {
          return stockB > 0 ? 1 : -1;
        }
        const codeA = (a.item?.itemCode || itemMasterMap.get(a.itemId)?.itemCode || '').toLowerCase();
        const codeB = (b.item?.itemCode || itemMasterMap.get(b.itemId)?.itemCode || '').toLowerCase();
        return codeA.localeCompare(codeB);
      });
  }, [items, searchText, categoryFilter, statusFilter, itemMasterMap, itemLinks, supplierFilter, customerFilter]);

  const kpiMetrics = useMemo(() => {
    let healthyCount = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    let totalValue = 0;
    baseFilteredItems.forEach((item) => {
      const health = getItemStockHealth(item);
      if (health === 'OUT') outOfStockCount += 1;
      else if (health === 'LOW') lowStockCount += 1;
      else healthyCount += 1;
      const qty = Math.max(0, Number(item.onHandStock || 0));
      totalValue += qty * getItemCostPrice(item);
    });
    return {
      totalItems: baseFilteredItems.length,
      healthyCount,
      lowStockCount,
      outOfStockCount,
      totalValue,
    };
  }, [baseFilteredItems, getItemStockHealth, getItemCostPrice]);

  const formatCompactCurrency = (val: number): string => {
    const abs = Math.abs(val);
    const sign = val < 0 ? '-' : '';
    if (abs >= 1_000_000) {
      return `Rs ${sign}${(abs / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Mn`;
    }
    if (abs >= 1_000) {
      return `Rs ${sign}${(abs / 1_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} K`;
    }
    return `Rs ${sign}${abs.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  };

  // Counted before the stock level filter, so every pill keeps its number while one is active
  const levelStatusCounts = useMemo(() => ({
    MISSING: baseFilteredItems.filter((item) => matchesStockLevelStatus(item, 'MISSING')).length,
    CONFIGURED: baseFilteredItems.filter((item) => matchesStockLevelStatus(item, 'CONFIGURED')).length,
  }), [baseFilteredItems]);

  // Filtered & sorted items including KPI card stockHealthFilter and stock level status
  const filteredItems = useMemo(
    () => baseFilteredItems.filter((item) =>
      (stockHealthFilter === 'ALL' || getItemStockHealth(item) === stockHealthFilter)
      && matchesStockLevelStatus(item, levelStatusFilter)),
    [baseFilteredItems, stockHealthFilter, levelStatusFilter, getItemStockHealth],
  );

  const buildExportOptions = useCallback((): StoreItemsExportOptions => {
    const activeFilters: string[] = [];
    if (selectedDivisionId) {
      const d = divisions.find((x) => x.id === selectedDivisionId);
      activeFilters.push(`Division: ${d ? d.name : selectedDivisionId}`);
    }
    if (selectedSectionId) {
      const s = sections.find((x) => x.id === selectedSectionId);
      activeFilters.push(`Section: ${s ? s.name : selectedSectionId}`);
    }
    if (selectedDepartmentId) {
      const dp = departments.find((x) => x.id === selectedDepartmentId);
      activeFilters.push(`Department: ${dp ? dp.name : selectedDepartmentId}`);
    }
    if (currentStore) {
      activeFilters.push(`Store: ${currentStore.storeCode} - ${currentStore.storeName}`);
    }
    if (categoryFilter !== 'ALL') {
      activeFilters.push(`Item Type: ${categoryFilter.replace(/_/g, ' ')}`);
    }
    if (statusFilter !== 'ALL') {
      activeFilters.push(`Status: ${statusFilter}`);
    }
    if (stockHealthFilter !== 'ALL') {
      const lbl =
        stockHealthFilter === 'HEALTHY'
          ? 'Healthy Stock'
          : stockHealthFilter === 'LOW'
            ? 'Low Stock / Reorder'
            : 'Out of Stock';
      activeFilters.push(`Stock Health: ${lbl}`);
    }
    if (levelStatusFilter !== 'ALL') {
      activeFilters.push(`Stock Level Status: ${STOCK_LEVEL_STATUS_LABELS[levelStatusFilter]}`);
    }
    if (supplierFilter) {
      const name = parties.suppliers.find((p) => p.id === supplierFilter)?.name;
      activeFilters.push(`Preferred Supplier: ${supplierFilter === UNLINKED ? 'None' : name || supplierFilter}`);
    }
    if (customerFilter) {
      const name = parties.customers.find((p) => p.id === customerFilter)?.name;
      activeFilters.push(`Linked Customer: ${customerFilter === UNLINKED ? 'None' : name || customerFilter}`);
    }
    if (searchText.trim()) {
      activeFilters.push(`Search: "${searchText.trim()}"`);
    }

    const exportRows: StoreItemExportRow[] = filteredItems.map((r) => {
      const master = itemMasterMap.get(r.itemId);
      const qty = Number(r.onHandStock || 0);
      const costPrice = getItemCostPrice(r);
      const locParts = [
        r.bin ? `Bin ${r.bin}` : '',
        r.rack ? `Rack ${r.rack}` : '',
        r.shelf ? `Shelf ${r.shelf}` : '',
        r.locationDetail && r.locationDetail !== 'Auto-linked from Item Master / Ledger'
          ? r.locationDetail
          : '',
      ].filter(Boolean);
      return {
        itemCode: r.item?.itemCode || master?.itemCode || r.itemId || '',
        itemName: r.item?.name || master?.name || '',
        category: String(r.item?.categoryName || master?.categoryName || r.item?.itemType || master?.itemType || '—').replace(/_/g, ' '),
        uom: r.item?.uomCode || master?.uomCode || '',
        location: locParts.join(' · ') || '—',
        onHandQty: qty,
        minStock: Number(r.minimumStock || 0),
        reorderLevel: Number(r.reorderLevel || 0),
        maxStock: Number(r.maximumStock || 0),
        orderQty: suggestedOrderQty(Number(r.availableStock || 0), r),
        stockHealth: getItemStockHealth(r),
        status: r.status || 'ACTIVE',
        costPrice,
        stockValue: Math.max(0, qty) * costPrice,
      };
    });

    const filteredValue = exportRows.reduce((s, r) => s + r.stockValue, 0);
    return {
      rows: exportRows,
      activeFilters,
      storeTitle: currentStore ? `${currentStore.storeCode} (${currentStore.storeName})` : undefined,
      summary: {
        totalItems: exportRows.length,
        healthyCount: exportRows.filter((r) => r.stockHealth === 'HEALTHY').length,
        lowStockCount: exportRows.filter((r) => r.stockHealth === 'LOW').length,
        outOfStockCount: exportRows.filter((r) => r.stockHealth === 'OUT').length,
        totalValue: filteredValue,
        includeValue: canRevealInventoryValue && showInventoryValue,
      },
    };
  }, [
    filteredItems,
    selectedDivisionId,
    selectedSectionId,
    selectedDepartmentId,
    divisions,
    sections,
    departments,
    currentStore,
    categoryFilter,
    statusFilter,
    stockHealthFilter,
    levelStatusFilter,
    supplierFilter,
    customerFilter,
    parties,
    searchText,
    itemMasterMap,
    getItemCostPrice,
    getItemStockHealth,
    canRevealInventoryValue,
    showInventoryValue,
  ]);

  const handleExportAction = async (action: 'print' | 'pdf' | 'xlsx' | 'whatsapp') => {
    if (filteredItems.length === 0) {
      message.warning('No store items match the current filters to export.');
      return;
    }
    setExporting(true);
    try {
      const opts = buildExportOptions();
      if (action === 'print') {
        printStoreItemsReport(opts);
      } else if (action === 'pdf') {
        await downloadStoreItemsPdf(opts);
        message.success('Store Items PDF downloaded.');
      } else if (action === 'xlsx') {
        downloadStoreItemsXlsx(opts);
        message.success('Store Items Excel (.xlsx) downloaded.');
      } else if (action === 'whatsapp') {
        shareStoreItemsWhatsApp(opts);
        message.success('Store Items summary copied and WhatsApp opened.');
      }
    } catch (err) {
      console.error('Store Items export error:', err);
      message.error('Failed to export Store Items report.');
    } finally {
      setExporting(false);
    }
  };

  // Template for the stock level import: the rows in view, with editable level and supplier columns
  const handleExportStockLevels = () => {
    const masterDivision = new Map(allGeneralItems.map((it) => [it.itemId, it.divisionId]));
    const divisionName = new Map(divisions.map((d) => [d.id, d.name]));
    try {
      downloadStockLevelsXlsx(filteredItems.map((r) => {
        const master = itemMasterMap.get(r.itemId);
        return {
          itemCode: r.item?.itemCode || master?.itemCode || '',
          itemName: r.item?.name || master?.name || '',
          division: divisionName.get(masterDivision.get(r.itemId) || '') || '',
          uom: r.item?.uomCode || master?.uomCode || '',
          availableStock: Number(r.availableStock || 0),
          minimumStock: Number(r.minimumStock || 0),
          reorderLevel: Number(r.reorderLevel || 0),
          maximumStock: Number(r.maximumStock || 0),
          leadTimeDays: itemLinks?.get(r.itemId)?.leadTimeDays ?? 0,
          supplierCode: itemLinks?.get(r.itemId)?.preferredSupplier?.code || '',
        };
      }), levelStatusFilter);
      message.success(`Stock levels of ${filteredItems.length.toLocaleString('en-US')} items exported.`);
    } catch (err) {
      console.error('Stock level export error:', err);
      message.error('The stock levels could not be exported.');
    }
  };

  const availableByCode = useMemo(() => new Map(items.map((r) => [
    (r.item?.itemCode || itemMasterMap.get(r.itemId)?.itemCode || '').trim().toUpperCase(), Number(r.availableStock || 0),
  ])), [items, itemMasterMap]);

  const refreshAll = () => {
    loadInitialLookups();
    void loadLinks();
    if (selectedStoreId) loadItems(selectedStoreId);
  };

  // Export to CSV
  const handleExportCSV = () => {
    if (filteredItems.length === 0) return;
    const storeLabel = currentStore ? `${currentStore.storeCode}_${currentStore.storeName}` : 'StoreItems';
    const filename = `${storeLabel}_Items_${new Date().toISOString().slice(0, 10)}.csv`;

    const headers = [
      'Item Code',
      'Item Name',
      'UOM',
      'Bin',
      'Rack',
      'Shelf',
      'Location Detail',
      'Min Stock',
      'Reorder Level',
      'Max Stock',
      'Issue Method',
      'Batch Tracked',
      'Serial Tracked',
      'Status',
    ];

    const rows = filteredItems.map((r) => {
      const master = itemMasterMap.get(r.itemId);
      const code = r.item?.itemCode || master?.itemCode || r.itemId || '';
      const name = r.item?.name || master?.name || '';
      const uom = r.item?.uomCode || master?.uomCode || '';
      return [
        `"${code}"`,
        `"${name.replace(/"/g, '""')}"`,
        `"${uom}"`,
        `"${r.bin || ''}"`,
        `"${r.rack || ''}"`,
        `"${r.shelf || ''}"`,
        `"${(r.locationDetail || '').replace(/"/g, '""')}"`,
        r.minimumStock || 0,
        r.reorderLevel || 0,
        r.maximumStock || 0,
        `"${r.preferredIssueMethod || ''}"`,
        r.batchTracked ? 'Yes' : 'No',
        r.serialTracked ? 'Yes' : 'No',
        `"${r.status || ''}"`,
      ];
    });

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map((e) => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleInlineSave = async (
    record: StoreItemRecord,
    field: 'locationDetail' | 'minimumStock' | 'reorderLevel' | 'maximumStock' | 'leadTimeDays',
    rawVal: string | number | null,
  ) => {
    const itemId = record.itemId;
    if (!itemId) {
      setEditingCell(null);
      return;
    }

    // The lead time belongs to the item, not to a store, so it is saved with the supplier link.
    if (field === 'leadTimeDays') {
      setSavingCell(true);
      try {
        const link = await saveItemLinks(itemId, { leadTimeDays: Number(rawVal || 0) });
        setItemLinks((current) => new Map(current ?? []).set(link.itemId, link));
        message.success('Lead time saved.');
        setEditingCell(null);
      } catch (error) {
        message.error(errorText(error, 'The lead time could not be saved.'));
      } finally {
        setSavingCell(false);
      }
      return;
    }

    const payload: {
      storeId?: string;
      locationDetail?: string | null;
      minStock?: number;
      reorderLevel?: number;
      maxStock?: number;
    } = {
      storeId: selectedStoreId || record.storeId || undefined,
    };

    if (field === 'locationDetail') {
      payload.locationDetail = typeof rawVal === 'string' ? rawVal.trim() || null : null;
    } else {
      const levels = {
        minimumStock: Number(record.minimumStock || 0),
        reorderLevel: Number(record.reorderLevel || 0),
        maximumStock: Number(record.maximumStock || 0),
        [field]: Number(rawVal || 0),
      };
      const [reason] = Object.values(stockLevelErrors(levels));
      if (reason) {
        message.error(`${reason} Use Edit to change all three levels together.`);
        return;
      }
      // Saved together, so a store that had other levels never ends up with them out of order.
      payload.minStock = levels.minimumStock;
      payload.reorderLevel = levels.reorderLevel;
      payload.maxStock = levels.maximumStock;
    }

    setSavingCell(true);
    try {
      await apiService.put(`/store/items/${itemId}/inline-sync`, payload);
      const applyUpdate = (list: StoreItemRecord[]) =>
        list.map((r) => {
          if (r.itemId !== itemId) return r;
          return {
            ...r,
            locationDetail: field === 'locationDetail' ? (payload.locationDetail ?? null) : r.locationDetail,
            minimumStock: field === 'minimumStock' ? (payload.minStock ?? 0) : r.minimumStock,
            reorderLevel: field === 'reorderLevel' ? (payload.reorderLevel ?? 0) : r.reorderLevel,
            maximumStock: field === 'maximumStock' ? (payload.maxStock ?? 0) : r.maximumStock,
          };
        });
      setItems(applyUpdate);
      setAllGeneralItems(applyUpdate);
      message.success('Saved & synced with Item Master');
      setEditingCell(null);
    } catch {
      message.error('Failed to save inline update');
    } finally {
      setSavingCell(false);
    }
  };

  const openSheet = (record: StoreItemRecord) => {
    const master = itemMasterMap.get(record.itemId);
    const category = record.item?.categoryName || master?.categoryName || record.item?.itemType || master?.itemType;
    const storeId = selectedStoreId || record.storeId || undefined;
    setSheetItem({
      itemId: record.itemId,
      itemCode: record.item?.itemCode || master?.itemCode || record.itemId,
      itemName: record.item?.name || master?.name || record.item?.itemCode || 'Store item',
      uomCode: record.item?.uomCode || master?.uomCode,
      category: category ? String(category).replace(/_/g, ' ') : undefined,
      storeId,
      storeName: stores.find((s) => s.id === storeId)?.storeName,
      locationDetail: record.locationDetail === 'Auto-linked from Item Master / Ledger' ? null : record.locationDetail,
      availableStock: Number(record.availableStock || 0),
      minimumStock: Number(record.minimumStock || 0),
      reorderLevel: Number(record.reorderLevel || 0),
      maximumStock: Number(record.maximumStock || 0),
    });
  };

  const handleLevelsSaved = (itemId: string, levels: StoreItemLevels) => {
    const apply = (list: StoreItemRecord[]) => list.map((r) => (r.itemId === itemId ? { ...r, ...levels } : r));
    setItems(apply);
    setAllGeneralItems(apply);
  };

  const columns: ColumnsType<StoreItemRecord> = [
    {
      title: '#',
      key: 'idx',
      width: 50,
      align: 'center',
      render: (_: any, __: any, index: number) => (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {index + 1}
        </Text>
      ),
    },
    {
      title: 'Item Code & Description',
      key: 'itemInfo',
      width: 320,
      render: (_: any, record: StoreItemRecord) => {
        const master = itemMasterMap.get(record.itemId);
        const itemCode = record.item?.itemCode || master?.itemCode || record.itemId;
        const itemName = record.item?.name || master?.name || null;
        const uomCode = record.item?.uomCode || master?.uomCode;

        return (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Button
                type="link"
                size="small"
                style={{ padding: 0, height: 'auto', fontWeight: 700, fontSize: 13 }}
                onClick={() => setLifecycleItem({ itemId: record.itemId, itemCode, itemName: itemName || undefined })}
              >
                {itemCode}
              </Button>
              {uomCode && (
                <Tag color="cyan" style={{ fontSize: 11, padding: '0 6px', margin: 0 }}>
                  {uomCode}
                </Tag>
              )}
            </div>
            {itemName ? (
              <div style={{ color: token.colorTextSecondary, fontSize: 12, marginTop: 2 }}>
                {itemName}
              </div>
            ) : (
              <div style={{ color: token.colorTextTertiary, fontSize: 11, marginTop: 2, fontFamily: 'monospace' }}>
                UUID: {record.itemId}
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: 'Category',
      key: 'category',
      width: 150,
      render: (_: any, record: StoreItemRecord) => {
        const master = itemMasterMap.get(record.itemId);
        const cat = record.item?.categoryName || master?.categoryName || record.item?.itemType || master?.itemType;
        return cat ? (
          <Tag color="blue" style={{ fontSize: 11, margin: 0 }}>
            {String(cat).replace(/_/g, ' ')}
          </Tag>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>—</Text>
        );
      },
    },
    {
      title: 'Supplier & Customer',
      key: 'parties',
      width: 220,
      render: (_: any, record: StoreItemRecord) => {
        const link = itemLinks?.get(record.itemId);
        return <PartyBadges supplier={link?.preferredSupplier} customer={link?.linkedCustomer} />;
      },
    },
    {
      title: 'Storage Location',
      key: 'location',
      width: 210,
      render: (_: any, record: StoreItemRecord) => {
        const isEditing =
          editingCell?.itemId === record.itemId && editingCell?.field === 'locationDetail';
        const cleanDetail =
          record.locationDetail && record.locationDetail !== 'Auto-linked from Item Master / Ledger'
            ? record.locationDetail
            : null;

        if (isEditing) {
          return (
            <Space.Compact style={{ width: '100%' }} size="small">
              <Input
                autoFocus
                size="small"
                placeholder="e.g. Rack A-01 / Bin-14"
                value={typeof editingValue === 'string' ? editingValue : ''}
                disabled={savingCell}
                onChange={(e) => setEditingValue(e.target.value)}
                onPressEnter={() => handleInlineSave(record, 'locationDetail', editingValue)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setEditingCell(null);
                }}
              />
              <Button
                size="small"
                type="primary"
                icon={<CheckOutlined />}
                loading={savingCell}
                onClick={() => handleInlineSave(record, 'locationDetail', editingValue)}
              />
            </Space.Compact>
          );
        }

        return (
          <Tooltip title="Click to edit Storage Location">
            <div
              role="button"
              tabIndex={0}
              onClick={() => {
                setEditingCell({ itemId: record.itemId, field: 'locationDetail' });
                setEditingValue(cleanDetail || '');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setEditingCell({ itemId: record.itemId, field: 'locationDetail' });
                  setEditingValue(cleanDetail || '');
                }
              }}
              style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 24 }}
            >
              {!record.bin && !record.rack && !record.shelf && !cleanDetail ? (
                <Text type="secondary" style={{ fontSize: 12 }}>—</Text>
              ) : (
                <Space direction="vertical" size={2}>
                  {(record.bin || record.rack || record.shelf) && (
                    <Space size={4} wrap>
                      {record.bin ? <Tag style={{ margin: 0, fontSize: 11 }}>Bin: {record.bin}</Tag> : null}
                      {record.rack ? <Tag style={{ margin: 0, fontSize: 11 }}>Rack: {record.rack}</Tag> : null}
                      {record.shelf ? <Tag style={{ margin: 0, fontSize: 11 }}>Shelf: {record.shelf}</Tag> : null}
                    </Space>
                  )}
                  {cleanDetail && (
                    <Text style={{ fontSize: 12 }}>{cleanDetail}</Text>
                  )}
                </Space>
              )}
              <EditOutlined style={{ fontSize: 11, color: token.colorTextTertiary }} />
            </div>
          </Tooltip>
        );
      },
    },
    {
      title: 'In-Hand Qty',
      dataIndex: 'onHandStock',
      key: 'onHandStock',
      width: 165,
      align: 'right',
      render: (v: number, record: StoreItemRecord) => {
        const master = itemMasterMap.get(record.itemId);
        const uomCode = record.item?.uomCode || master?.uomCode || '';
        const qty = Number(v || 0);
        const health = getItemStockHealth(record);
        const threshold = Math.max(Number(record.reorderLevel || 0), Number(record.minimumStock || 0));
        const qtyColor =
          health === 'OUT'
            ? token.colorError
            : health === 'LOW'
              ? token.colorWarningText
              : token.colorSuccess;
        return (
          <Space size={6} style={{ justifyContent: 'flex-end' }}>
            <Text
              strong
              style={{
                fontVariantNumeric: 'tabular-nums',
                color: qtyColor,
                fontSize: 13,
              }}
            >
              {qty.toLocaleString()}{uomCode ? ` ${uomCode}` : ''}
            </Text>
            {health === 'OUT' && (
              <Tooltip title="Out of stock (0 in hand)">
                <Tag color="error" style={{ margin: 0, fontSize: 10, fontWeight: 700, lineHeight: '16px', padding: '0 5px' }}>
                  Out
                </Tag>
              </Tooltip>
            )}
            {health === 'LOW' && (
              <Tooltip title={`Low stock: at or below Min / Reorder threshold (${threshold.toLocaleString()})`}>
                <Tag color="warning" style={{ margin: 0, fontSize: 10, fontWeight: 700, lineHeight: '16px', padding: '0 5px' }}>
                  Low
                </Tag>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    ...(['minimumStock', 'reorderLevel', 'maximumStock', 'leadTimeDays'] as const).map((fieldKey) => {
      const meta =
        fieldKey === 'minimumStock'
          ? { title: STOCK_LEVEL_LABELS.minimumStock, width: 130, color: undefined, weight: 500 }
          : fieldKey === 'reorderLevel'
          ? { title: STOCK_LEVEL_LABELS.reorderLevel, width: 125, color: token.colorWarningText, weight: 600 }
          : fieldKey === 'maximumStock'
          ? { title: STOCK_LEVEL_LABELS.maximumStock, width: 135, color: undefined, weight: 500 }
          : { title: LEAD_TIME_LABEL, width: 145, color: undefined, weight: 500 };
      const isLeadTime = fieldKey === 'leadTimeDays';

      return {
        title: meta.title,
        dataIndex: fieldKey,
        key: fieldKey,
        width: meta.width,
        align: 'right' as const,
        render: (value: number, record: StoreItemRecord) => {
          const v = isLeadTime ? itemLinks?.get(record.itemId)?.leadTimeDays ?? 0 : value;
          if (isLeadTime && !itemLinks) return <Text type="secondary">—</Text>;
          const isEditing =
            editingCell?.itemId === record.itemId && editingCell?.field === fieldKey;

          if (isEditing) {
            return (
              <Space.Compact size="small" style={{ width: '100%', justifyContent: 'flex-end' }}>
                <InputNumber
                  autoFocus
                  size="small"
                  min={0}
                  max={isLeadTime ? MAX_LEAD_TIME_DAYS : undefined}
                  precision={isLeadTime ? 0 : undefined}
                  controls={false}
                  style={{ width: 72 }}
                  value={typeof editingValue === 'number' ? editingValue : Number(v || 0)}
                  disabled={savingCell}
                  onChange={(val) => setEditingValue(val ?? 0)}
                  onPressEnter={() => handleInlineSave(record, fieldKey, editingValue)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setEditingCell(null);
                  }}
                />
                <Button
                  size="small"
                  type="primary"
                  icon={<CheckOutlined />}
                  loading={savingCell}
                  onClick={() => handleInlineSave(record, fieldKey, editingValue)}
                />
              </Space.Compact>
            );
          }

          return (
            <Tooltip title={`Click to edit ${meta.title}`}>
              <span
                role="button"
                tabIndex={0}
                onClick={() => {
                  setEditingCell({ itemId: record.itemId, field: fieldKey });
                  setEditingValue(Number(v || 0));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setEditingCell({ itemId: record.itemId, field: fieldKey });
                    setEditingValue(Number(v || 0));
                  }
                }}
                style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
              >
                <Text style={{ fontWeight: meta.weight, color: meta.color, fontVariantNumeric: 'tabular-nums' }}>
                  {isLeadTime ? formatLeadTime(v) : formatQty(Number(v || 0))}
                </Text>
                <EditOutlined style={{ fontSize: 10, color: token.colorTextTertiary }} />
              </span>
            </Tooltip>
          );
        },
      };
    }),
    {
      title: 'Order Qty',
      key: 'orderQty',
      width: 130,
      align: 'right',
      sorter: (a: StoreItemRecord, b: StoreItemRecord) =>
        suggestedOrderQty(Number(a.availableStock || 0), a) - suggestedOrderQty(Number(b.availableStock || 0), b),
      render: (_: unknown, record: StoreItemRecord) => {
        if (!hasOrderLevels(record)) {
          return <Tooltip title="Set a Reorder Level and a Maximum Stock to get an order quantity"><Text type="secondary">—</Text></Tooltip>;
        }
        const available = Number(record.availableStock || 0);
        const quantity = suggestedOrderQty(available, record);
        const uomCode = record.item?.uomCode || itemMasterMap.get(record.itemId)?.uomCode || '';
        return (
          <Tooltip title={quantity > 0
            ? `Maximum Stock ${formatQty(record.maximumStock)} less available ${formatQty(available)}`
            : `No order needed: ${formatQty(available)} available`}>
            <Text strong={quantity > 0} type={quantity > 0 ? undefined : 'secondary'} style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
              {formatQty(quantity)}{quantity > 0 && uomCode ? ` ${uomCode}` : ''}
            </Text>
          </Tooltip>
        );
      },
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      align: 'center',
      render: (status: string) => (
        <Tag
          color={status === 'ACTIVE' ? 'success' : 'error'}
          style={{ fontWeight: 500, fontSize: 11 }}
        >
          {status}
        </Tag>
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 210,
      align: 'center',
      render: (_: any, record: StoreItemRecord) => {
        const master = itemMasterMap.get(record.itemId);
        const itemCode = record.item?.itemCode || master?.itemCode || record.itemId;
        const itemName = record.item?.name || master?.name || undefined;
        const inactive = String(record.status || '').toUpperCase() === 'INACTIVE';
        return (
          <Space size={4}>
            {can('store.item.update') && (
              <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openSheet(record)}>
                Edit
              </Button>
            )}
            <Button
              type="link"
              size="small"
              icon={<HistoryOutlined />}
              onClick={() => setLifecycleItem({ itemId: record.itemId, itemCode, itemName })}
            >
              Lifecycle
            </Button>
            <ArAdminActions
              documentLabel="Store Item"
              code={String(itemCode)}
              onDone={() => {
                loadInitialLookups();
                if (selectedStoreId) loadItems(selectedStoreId);
              }}
              actions={[
                inactive
                  ? {
                      key: 'reactivate',
                      label: 'Reactivate Item',
                      icon: <RollbackOutlined />,
                      title: `Reactivate Store Item ${itemCode}?`,
                      description: 'The item becomes available again in Store documents and lists.',
                      okText: 'Reactivate',
                      method: 'patch' as const,
                      path: `/store/items/${record.itemId}/admin-reactivate`,
                      success: `Store Item ${itemCode} reactivated.`,
                    }
                  : {
                      key: 'deactivate',
                      label: 'Deactivate Item',
                      icon: <StopOutlined />,
                      title: `Deactivate Store Item ${itemCode}?`,
                      description:
                        'The item can no longer be selected in new Store documents. Stock balances and history are unchanged.',
                      okText: 'Deactivate',
                      danger: true,
                      method: 'patch' as const,
                      path: `/store/items/${record.itemId}/admin-deactivate`,
                      success: `Store Item ${itemCode} deactivated.`,
                    },
                {
                  key: 'remove',
                  label: 'Remove from Store Items',
                  icon: <DeleteOutlined />,
                  title: `Remove ${itemCode} from Store Items?`,
                  description:
                    'The Store Item flag is turned off and its store settings are removed. Stock balances and ledger history are not changed; the on-hand quantity is recorded in the audit trail.',
                  okText: 'Remove',
                  danger: true,
                  method: 'delete' as const,
                  path: `/store/items/${record.itemId}/admin`,
                  success: `${itemCode} removed from Store Items.`,
                },
              ]}
            />
          </Space>
        );
      },
    },
  ];

  return (
    <div style={{ paddingBottom: 24 }}>
      <PageHeader
        icon={<AppstoreOutlined />}
        title="Store Items"
        extra={
          <Space wrap size={8}>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => navigate('/master-data/items')}
            >
              New Store Item
            </Button>
            <Button
              icon={<FileTextOutlined />}
              onClick={() => navigate('/store/material-requests')}
            >
              Material Request
            </Button>
            <Button
              icon={<ReloadOutlined />}
              onClick={refreshAll}
              loading={lookupsLoading || loading}
            >
              Refresh
            </Button>
            <Dropdown
              disabled={filteredItems.length === 0 || exporting}
              menu={{
                items: [
                  {
                    key: 'print',
                    label: 'Print View',
                    icon: <PrinterOutlined />,
                    onClick: () => void handleExportAction('print'),
                  },
                  {
                    key: 'pdf',
                    label: 'Download PDF',
                    icon: <FilePdfOutlined />,
                    onClick: () => void handleExportAction('pdf'),
                  },
                  {
                    key: 'xlsx',
                    label: 'Download Excel (.xlsx)',
                    icon: <FileExcelOutlined />,
                    onClick: () => void handleExportAction('xlsx'),
                  },
                  {
                    type: 'divider',
                  },
                  {
                    key: 'whatsapp',
                    label: 'Share on WhatsApp',
                    icon: <WhatsAppOutlined />,
                    onClick: () => void handleExportAction('whatsapp'),
                  },
                ],
              }}
            >
              <Button icon={<DownloadOutlined />} loading={exporting} disabled={filteredItems.length === 0}>
                Export <DownOutlined style={{ fontSize: 11 }} />
              </Button>
            </Dropdown>
          </Space>
        }
      />

      <div style={{ padding: '0 24px' }}>
        {/* 5 Clickable KPI Cards (100% Ant Design theme tokens) */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))',
            gap: 12,
            marginBottom: 14,
          }}
        >
          {/* Card 1: Total Store Items */}
          <Card
            size="small"
            hoverable
            onClick={() => {
              setStockHealthFilter('ALL');
              setLevelStatusFilter('ALL');
            }}
            style={{
              cursor: 'pointer',
              borderRadius: 10,
              borderLeft: `3px solid ${token.colorPrimary}`,
              borderColor: stockHealthFilter === 'ALL' ? token.colorPrimary : token.colorBorderSecondary,
            }}
            styles={{ body: { padding: '12px 14px' } }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <Text type="secondary" style={{ fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Total Store Items
              </Text>
              <AppstoreOutlined style={{ color: token.colorPrimary, fontSize: 16 }} />
            </div>
            <div style={{ fontSize: 22, fontWeight: 800, color: token.colorText, fontVariantNumeric: 'tabular-nums', lineHeight: 1.2 }}>
              {kpiMetrics.totalItems.toLocaleString()}
            </div>
            <Text type="secondary" style={{ fontSize: 11.5 }}>
              Click to view all items
            </Text>
          </Card>

          {/* Card 2: Healthy Stock */}
          <Card
            size="small"
            hoverable
            onClick={() => setStockHealthFilter((prev) => (prev === 'HEALTHY' ? 'ALL' : 'HEALTHY'))}
            style={{
              cursor: 'pointer',
              borderRadius: 10,
              borderLeft: `3px solid ${token.colorSuccess}`,
              borderColor: stockHealthFilter === 'HEALTHY' ? token.colorSuccess : token.colorBorderSecondary,
            }}
            styles={{ body: { padding: '12px 14px' } }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <Text type="secondary" style={{ fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Healthy Stock
              </Text>
              <CheckCircleOutlined style={{ color: token.colorSuccess, fontSize: 16 }} />
            </div>
            <div style={{ fontSize: 22, fontWeight: 800, color: token.colorSuccess, fontVariantNumeric: 'tabular-nums', lineHeight: 1.2 }}>
              {kpiMetrics.healthyCount.toLocaleString()}
            </div>
            <Text type="secondary" style={{ fontSize: 11.5 }}>
              Above Min / Reorder level
            </Text>
          </Card>

          {/* Card 3: Low Stock / Reorder */}
          <Card
            size="small"
            hoverable
            onClick={() => setStockHealthFilter((prev) => (prev === 'LOW' ? 'ALL' : 'LOW'))}
            style={{
              cursor: 'pointer',
              borderRadius: 10,
              borderLeft: `3px solid ${token.colorWarning}`,
              borderColor: stockHealthFilter === 'LOW' ? token.colorWarning : token.colorBorderSecondary,
            }}
            styles={{ body: { padding: '12px 14px' } }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <Text type="secondary" style={{ fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Low Stock / Reorder
              </Text>
              <WarningOutlined style={{ color: token.colorWarning, fontSize: 16 }} />
            </div>
            <div style={{ fontSize: 22, fontWeight: 800, color: token.colorWarningText, fontVariantNumeric: 'tabular-nums', lineHeight: 1.2 }}>
              {kpiMetrics.lowStockCount.toLocaleString()}
            </div>
            <Text type="secondary" style={{ fontSize: 11.5 }}>
              At or below Min / Reorder
            </Text>
          </Card>

          {/* Card 4: Out of Stock */}
          <Card
            size="small"
            hoverable
            onClick={() => setStockHealthFilter((prev) => (prev === 'OUT' ? 'ALL' : 'OUT'))}
            style={{
              cursor: 'pointer',
              borderRadius: 10,
              borderLeft: `3px solid ${token.colorError}`,
              borderColor: stockHealthFilter === 'OUT' ? token.colorError : token.colorBorderSecondary,
            }}
            styles={{ body: { padding: '12px 14px' } }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <Text type="secondary" style={{ fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Out of Stock
              </Text>
              <ExclamationCircleOutlined style={{ color: token.colorError, fontSize: 16 }} />
            </div>
            <div style={{ fontSize: 22, fontWeight: 800, color: token.colorError, fontVariantNumeric: 'tabular-nums', lineHeight: 1.2 }}>
              {kpiMetrics.outOfStockCount.toLocaleString()}
            </div>
            <Text type="secondary" style={{ fontSize: 11.5 }}>
              Zero in-hand quantity
            </Text>
          </Card>

          {/* Card 5: Store Inventory Value (Management-Only Eye Toggle) */}
          <Card
            size="small"
            style={{
              borderRadius: 10,
              borderLeft: `3px solid ${token.colorInfo}`,
              borderColor: token.colorBorderSecondary,
            }}
            styles={{ body: { padding: '12px 14px' } }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <Text type="secondary" style={{ fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Store Inventory Value
              </Text>
              {canRevealInventoryValue ? (
                <Tooltip title={showInventoryValue ? 'Hide inventory value' : 'Reveal inventory value'}>
                  <Button
                    type="text"
                    size="small"
                    icon={showInventoryValue ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                    onClick={() => setShowInventoryValue((prev) => !prev)}
                    aria-label={showInventoryValue ? 'Hide inventory value' : 'Reveal inventory value'}
                    style={{
                      color: token.colorTextSecondary,
                      width: 24,
                      height: 24,
                      minWidth: 24,
                      padding: 0,
                    }}
                  />
                </Tooltip>
              ) : (
                <DollarOutlined style={{ color: token.colorInfo, fontSize: 16 }} />
              )}
            </div>
            <div
              title={
                canRevealInventoryValue && showInventoryValue
                  ? `Rs ${kpiMetrics.totalValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} PKR`
                  : undefined
              }
              style={{
                fontSize: 20,
                fontWeight: 800,
                color: token.colorText,
                fontVariantNumeric: 'tabular-nums',
                lineHeight: 1.25,
              }}
            >
              {canRevealInventoryValue && showInventoryValue
                ? formatCompactCurrency(kpiMetrics.totalValue)
                : 'Rs •••••••'}
            </div>
            <Text type="secondary" style={{ fontSize: 11.5 }}>
              {canRevealInventoryValue && showInventoryValue ? 'In-hand qty × unit cost' : 'Restricted financial value'}
            </Text>
          </Card>
        </div>
        <StoreFilterBar
          loading={loading || lookupsLoading}
          fields={[
            {
              key: 'divisionId',
              label: 'Division',
              icon: <ApartmentOutlined />,
              allLabel: 'All Divisions',
              options: divisions.map((d) => ({
                value: d.id,
                label: `${d.divisionCode ? `${d.divisionCode} - ` : ''}${d.name}`,
              })),
              value: selectedDivisionId,
              clears: ['sectionId', 'departmentId'],
              loading: lookupsLoading,
            },
            {
              key: 'sectionId',
              label: 'Section',
              icon: <BranchesOutlined />,
              allLabel: 'All Store Sections',
              options: (d) =>
                sections
                  .filter((s) => {
                    if (d.divisionId && s.divisionId && s.divisionId !== d.divisionId) return false;
                    return availableSections.some((a) => a.id === s.id);
                  })
                  .map((s) => ({
                    value: s.id,
                    label: `${s.sectionCode ? `${s.sectionCode} - ` : ''}${s.name}`,
                  })),
              value: selectedSectionId,
              clears: ['departmentId'],
              loading: lookupsLoading,
            },
            {
              key: 'departmentId',
              label: 'Department',
              icon: <BuildOutlined />,
              allLabel: 'All Store Departments',
              options: (d) =>
                departments
                  .filter((dp) => {
                    if (d.divisionId && dp.divisionId && dp.divisionId !== d.divisionId) return false;
                    if (d.sectionId && dp.sectionId && dp.sectionId !== d.sectionId) return false;
                    return availableDepartments.some((a) => a.id === dp.id);
                  })
                  .map((dp) => ({
                    value: dp.id,
                    label: `${dp.departmentCode ? `${dp.departmentCode} - ` : ''}${dp.name}`,
                  })),
              value: selectedDepartmentId,
              loading: lookupsLoading,
            },
            {
              key: 'category',
              label: 'Item Type',
              icon: <ShopOutlined />,
              allLabel: 'All Item Types',
              options: availableCategories.map((cat) => ({
                value: cat,
                label: cat.replace(/_/g, ' '),
              })),
              value: categoryFilter === 'ALL' ? undefined : categoryFilter,
            },
            {
              key: 'status',
              label: 'Status',
              icon: <CheckCircleOutlined />,
              allLabel: 'All Statuses',
              options: [
                { value: 'ACTIVE', label: 'Active' },
                { value: 'INACTIVE', label: 'Inactive' },
              ],
              value: statusFilter === 'ALL' ? undefined : statusFilter,
            },
            {
              key: 'levelStatus',
              label: 'Stock Level Status',
              icon: <AimOutlined />,
              allLabel: STOCK_LEVEL_STATUS_LABELS.ALL,
              options: (['MISSING', 'CONFIGURED'] as const).map((value) => ({ value, label: STOCK_LEVEL_STATUS_LABELS[value] })),
              value: levelStatusFilter === 'ALL' ? undefined : levelStatusFilter,
            },
            {
              key: 'supplier',
              label: 'Preferred Supplier',
              icon: <TeamOutlined />,
              allLabel: 'All Suppliers',
              options: [
                { value: UNLINKED, label: 'No preferred supplier' },
                ...parties.suppliers.map((p) => ({ value: p.id, label: partyLabel(p) })),
              ],
              value: supplierFilter,
              disabled: !itemLinks,
            },
            {
              key: 'customer',
              label: 'Linked Customer',
              icon: <UserOutlined />,
              allLabel: 'All Customers',
              options: [
                { value: UNLINKED, label: 'No linked customer' },
                ...parties.customers.map((p) => ({ value: p.id, label: partyLabel(p) })),
              ],
              value: customerFilter,
              disabled: !itemLinks,
            },
          ]}
          search={{
            label: 'Search',
            placeholder: 'Item code, description, category, bin, rack, or shelf...',
            value: searchText,
          }}
          onApply={(values, text) => {
            setSelectedDivisionId(values.divisionId);
            setSelectedSectionId(values.sectionId);
            setSelectedDepartmentId(values.departmentId);
            setCategoryFilter(values.category || 'ALL');
            setStatusFilter(values.status || 'ALL');
            setLevelStatusFilter((values.levelStatus as StockLevelStatus) || 'ALL');
            setSupplierFilter(values.supplier);
            setCustomerFilter(values.customer);
            setSearchText(text);
          }}
        />

        {/* Stock level setup: one-click status filter, and the Excel round trip for the rows in view */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
          gap: token.marginSM, marginBottom: token.margin,
        }}>
          <PillSwitch<StockLevelStatus>
            label="Stock Level Status"
            value={levelStatusFilter}
            onChange={setLevelStatusFilter}
            options={[
              { value: 'ALL', label: STOCK_LEVEL_STATUS_LABELS.ALL },
              {
                value: 'MISSING',
                label: loading || lookupsLoading
                  ? 'Missing Stock Levels'
                  : `Missing Stock Levels: ${levelStatusCounts.MISSING.toLocaleString('en-US')} ${levelStatusCounts.MISSING === 1 ? 'item' : 'items'}`,
              },
              {
                value: 'CONFIGURED',
                label: loading || lookupsLoading
                  ? STOCK_LEVEL_STATUS_LABELS.CONFIGURED
                  : `${STOCK_LEVEL_STATUS_LABELS.CONFIGURED}: ${levelStatusCounts.CONFIGURED.toLocaleString('en-US')}`,
              },
            ]}
          />
          <Space wrap size={8}>
            <Button
              icon={<FileExcelOutlined />}
              disabled={filteredItems.length === 0 || loading || lookupsLoading}
              onClick={handleExportStockLevels}
            >
              Export Stock Levels Excel
            </Button>
            {can('store.item.update') && (
              <Button icon={<UploadOutlined />} disabled={loading || lookupsLoading} onClick={() => setImportOpen(true)}>
                Import Stock Levels Excel
              </Button>
            )}
          </Space>
        </div>

        {/* Active Auto-Detection Banner */}
        {currentStore && (
          <div
            style={{
              marginBottom: 14,
              padding: '8px 14px',
              borderRadius: 8,
              background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <Space size={8} wrap>
              <Badge status="success" />
              <ShopOutlined style={{ color: token.colorPrimary, fontSize: 15 }} />
              <Text strong style={{ fontSize: 13 }}>
                Active Store: {currentStore.storeCode} — {currentStore.storeName}
              </Text>
              <Tag color="geekblue" style={{ margin: 0, fontSize: 11 }}>
                {currentStore.storeType || 'GENERAL'}
              </Tag>
              {selectedDepartmentId && (
                <Tag color="cyan" icon={<CheckCircleOutlined />} style={{ margin: 0, fontSize: 11 }}>
                  Auto-Determined from Department
                </Tag>
              )}
            </Space>

            <Text type="secondary" style={{ fontSize: 12 }}>
              Showing <strong>{filteredItems.length}</strong> items in this store
            </Text>
          </div>
        )}

        {/* Notice when Department is selected but no store matches */}
        {selectedDepartmentId && matchingStores.length === 0 && (
          <Alert
            type="warning"
            showIcon
            icon={<InfoCircleOutlined />}
            style={{ marginBottom: 14 }}
            message="No Store Configured for this Department"
            description="There is currently no active store mapped to this department. You can clear the department filter or link a store in Store Master."
          />
        )}

        {/* Store Items List Card */}
        <Card
          style={{
            borderRadius: 8,
            boxShadow: '0 1px 2px rgba(0, 0, 0, 0.03)',
          }}
          styles={{ body: { padding: '16px 20px' } }}
        >

          <Table
            columns={columns}
            dataSource={filteredItems}
            rowKey="id"
            loading={loading || lookupsLoading}
            pagination={{
              pageSize: 20,
              showSizeChanger: true,
              pageSizeOptions: ['10', '20', '50', '100'],
              showTotal: (total, range) => `${range[0]}-${range[1]} of ${total} items`,
            }}
            scroll={{ x: 'max-content' }}
            size="middle"
          />
        </Card>
      </div>

      <StoreItemSheet
        record={sheetItem}
        link={sheetItem ? itemLinks?.get(sheetItem.itemId) : undefined}
        linksReady={itemLinks !== null}
        parties={parties}
        onClose={() => setSheetItem(null)}
        onLevelsSaved={handleLevelsSaved}
        onLinkSaved={(link) => setItemLinks((current) => new Map(current ?? []).set(link.itemId, link))}
      />

      <StockLevelImportSheet
        open={importOpen}
        storeId={currentStore?.id}
        storeName={currentStore?.storeName}
        availableByCode={availableByCode}
        onClose={() => setImportOpen(false)}
        onSaved={refreshAll}
      />

      <StoreMaterialLifecycleModal
        open={Boolean(lifecycleItem)}
        itemId={lifecycleItem?.itemId}
        initialItemCode={lifecycleItem?.itemCode}
        initialItemName={lifecycleItem?.itemName}
        initialStoreId={selectedStoreId}
        onClose={() => setLifecycleItem(null)}
      />
    </div>
  );
};

export default StoreItems;
