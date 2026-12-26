import PartyLedgerPortal, { partySessionKey } from './pages/portal/PartyLedgerPortal';
import { BARCODE_SCAN_PATH } from './utils/barcodeUrl';
import React from 'react';
import { App as AntApp, ConfigProvider, message, notification, theme } from 'antd';
import type { MessageInstance, ArgsProps } from 'antd/es/message/interface';
import { Routes, Route, Navigate, useLocation, useParams } from 'react-router-dom';
import MainLayout from './components/layout/MainLayout';
import { installGlobalModalWindows, ModalWindowDock } from './components/shared/GlobalModalWindows';
import ProtectedRoute from './components/auth/ProtectedRoute';
import PermissionRoute from './components/auth/PermissionRoute';
import Welcome from './pages/auth/Welcome';
import Login from './pages/auth/Login';
import ForgotPassword from './pages/auth/ForgotPassword';
import ResetPassword from './pages/auth/ResetPassword';
import ChangePassword from './pages/auth/ChangePassword';
import Dashboard from './pages/dashboard/Dashboard';
import Dashboard2027 from './pages/dashboard/Dashboard2027';
import Products from './pages/products/Products';
import { CustomerManagement, CustomerAnalytics } from './pages/customers';
import FinancePage from './pages/finance/FinancePage';
import ChartOfAccounts from './pages/finance/ChartOfAccounts';
import JournalEntries from './pages/finance/JournalEntries';
import CashBankBook from './pages/finance/CashBankBook';
import FinanceReports from './pages/finance/FinanceReports';
import ProductCostingSheet from './pages/finance/ProductCostingSheet';
import EmployeesPage from './pages/hr/Employees';
import AttendanceLeave from './pages/hr/AttendanceLeave';
import HrDashboard from './pages/hr/HrDashboard';
import MyAttendance from './pages/hr/MyAttendance';
import AttendanceRegister from './pages/hr/AttendanceRegister';
import ShiftRoster from './pages/hr/ShiftRoster';
import LiveMap from './pages/hr/LiveMap';
import Regularizations from './pages/hr/Regularizations';
import OvertimeApproval from './pages/hr/OvertimeApproval';
import EmployeeAdvances from './pages/hr/EmployeeAdvances';
import Payroll from './pages/hr/Payroll';
import HrComingSoon from './pages/hr/HrComingSoon';
import QcPage from './pages/qc/QcPage';
import NotificationsPage from './pages/notifications/NotificationsPage';
import {
  EmailSettingsPage,
  WhatsAppSettingsPage,
  EmailTemplatesPage,
  WhatsAppTemplatesPage,
  EmailLogsPage,
  WhatsAppLogsPage,
  NotificationRulesPage,
  NotificationPreferencesPage,
  CommunicationCenterPage,
} from './pages/communication';
import {
  SalesQuotationManagement,
  SalesOrderManagement,
  OrderCommandFulfillment,
  SalesOrderDivisionReview,
  SalesDeliveryManagement,
  SalesInvoiceManagement,
  SalesReturnManagement,
  CustomerPayments,
  SalesAnalyticsDashboard,
  FinishedGoodsInventory,
} from './pages/sales';
import SalesMarketingDashboard from './pages/sales/SalesMarketingDashboard';
import {
  Inventory,
  InventoryPolicyManagement,
  BatchManagement,
  StockAdjustmentManagement,
  StockTransferManagement,
  ReservationManagement,
  StockLedgerView,
  InventoryReports,
  NippleDemandBalancePage,
  ImportDemandBalancePage,
  PeLinerDemandBalancePage,
  SerialNumberManagement,
} from './pages/inventory';
import Production from './pages/production/Production';
import ProductionDashboard2027 from './pages/production/ProductionDashboard2027';
import MaintenanceDashboard2027 from './pages/maintenance/MaintenanceDashboard2027';
import MachineChecklists from './pages/maintenance/MachineChecklists';
import { DispatchPackagesPage } from './pages/dispatch';
import {
  CompanyManagement,
  BranchManagement,
  DivisionManagement,
  SectionManagement,
  DepartmentManagement,
  WarehouseManagement,
  LocationManagement,
} from './pages/organization';
import {
  UserManagement,
  RoleManagement,
  PermissionManagement,
  PermissionMatrix,
  RecycleBin,
  LoginSessionAudit,
} from './pages/admin';
import {
  ItemManagement,
  CategoryManagement,
  RouteTypeManagement,
  ItemTypeManagement,
  UomManagement,
  UomConversionManagement,
  MachineManagement,
  OperationManagement,
  MachineToolingManagement,
} from './pages/master-data';
import {
  BarcodeDashboard,
  ScanBarcode,
  ItemBarcodes,
  CustomerBarcodes,
  SupplierBarcodes,
  MachineBarcodes,
  WarehouseBarcodes,
  EmployeeBarcodes,
  ProductionBarcodes,
  JobCardBarcodes,
  GatePassBarcodes,
  InvoiceBarcodes,
} from './pages/barcode-management';
import { MachineLifecycleContent } from './pages/barcode-management/ScannedMachineHistoryModal';
import {
  SupplierManagement,
  PurchaseRequisitionManagement,
  RfqManagement,
  QuotationManagement,
  PurchaseOrderManagement,
  GoodsReceiptManagement,
  PurchaseReturnManagement,
  PurchaseInvoiceManagement,
} from './pages/procurement';
import DevelopmentStatus from './pages/development/DevelopmentStatus';
import SettingsRoutes from './components/settings/SettingsRoutes';
import ProfilePage from './pages/profile/ProfilePage';
import { MaintenanceDashboard, JobCardList, JobCardCreate, JobCardDetail, PmPlansList, PmSchedules, TeamsList, CategoriesList, MaintenanceReports } from './pages/maintenance';
import {
  StoreDashboard,
  StoreManagement,
  StoreItems,
  MaterialRequestManagement,
  MaterialIssueManagement,
  MaterialReturnManagement,
  StoreStockBalance,
  StoreItemLedger,
  MachineToolLifeHistory,
  LowStockQueue,
  StoreReports,
  StoreSettings,
  MyMaterialRequests,
  PendingApprovals,
  StoreIssues,
  StoreReturns,
  StoreAdjustments,
  StoreOpeningStock,
  StoreItemLifecycle,
  GatePasses,
  MaterialTransfers,
  ScrapDisposalManagement,
} from './pages/store';
import AiAssistantPage from './pages/ai-assistant/AiAssistantPage';
import StoreDashboard2027 from './pages/store/StoreDashboard2027';
import TeamChat from './pages/chat/TeamChat';
import GeneralReports from './pages/reports/GeneralReports';
import { VisitorManagement, VisitorLocationManagement } from './pages/visitor';
import apiService from './services/api';
import './App.css';

const LegacyStoreReceiptRedirect: React.FC = () => {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: "/store/goods-receipts", search, hash }} replace />;
};

const MachineLifecyclePage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  return id ? <MachineLifecycleContent key={id} machineId={id} /> : <Navigate to="/master-data/machines" replace />;
};

installGlobalModalWindows();

const messageDefaults = { top: 160, duration: 9 };
const noticeDefaults = { ...messageDefaults, placement: 'top' as const, closable: true };
message.config(messageDefaults);
notification.config(noticeDefaults);

// Ant Design 5 forwards closable to the notice but omits it from message.config.
// Keep the native key, callback, promise and destroy behavior, including persistent loaders.
const configured = new WeakSet<MessageInstance>();
function enableDismiss(api: MessageInstance) {
  if (configured.has(api)) return;
  configured.add(api);
  const open = api.open.bind(api);
  api.open = args => {
    const options = { ...args, closable: true, duration: args.duration ?? 9 };
    return open(options);
  };
  for (const type of ['success', 'error', 'info', 'warning', 'loading'] as const) {
    api[type] = (value, duration, onClose) => {
      const options: ArgsProps = value && typeof value === 'object' && 'content' in value
        ? value : { content: value };
      return api.open({ ...options, type,
        duration: typeof duration === 'number' ? duration : options.duration,
        onClose: typeof duration === 'function' ? duration : onClose ?? options.onClose });
    };
  }
}
enableDismiss(message);

function AlertDefaults() {
  const api = AntApp.useApp();
  React.useLayoutEffect(() => enableDismiss(api.message), [api.message]);
  const { token } = theme.useToken();
  return <style>{`
    body .ant-message, body .ant-notification.ant-notification-top {
      top:160px!important; left:50%!important; transform:translateX(-50%)!important;
      right:auto!important; bottom:auto!important; z-index:100000!important;
    }
    body .ant-message .ant-message-notice { position:relative; align-items:center; }
    body .ant-message .ant-message-notice-content { padding-right:44px!important; pointer-events:auto; }
    body .ant-message .ant-message-notice-close {
      position:absolute; right:8px; top:50%; transform:translateY(-50%); pointer-events:auto;
      display:grid; place-items:center; width:28px; height:28px; border-radius:50%; color:${token.colorText};
    }
    body .ant-message .ant-message-notice-close:hover { background:${token.colorFillSecondary}; }
    body .ant-message .ant-message-notice-content, body .ant-notification .ant-notification-notice-message,
    body .ant-notification .ant-notification-notice-description { font-size:14.5px!important; }
  `}</style>;
}

const App: React.FC = () => {
  // PROMPT #26 (issue #3) — keep the session alive across long idle periods.
  //
  // Without this, a tab left open past the access-token lifetime only recovered
  // reactively (a 401 AFTER a request had already failed), and the identity /
  // permission / division context on the client stayed stale for the rest of
  // the 5-minute cache window. Mounted once at the app root so every route —
  // including ones that never call the API — benefits.
  //
  // Explicitly NOT a `window.location.reload()`: this revalidates in place and
  // leaves the user's open tabs, form state and scroll position alone.
  // Access tokens refresh automatically just-in-time before any API request
  // in api.ts request interceptor; avoid idle 60s background polling.
  React.useEffect(() => apiService.startSessionWatchdog(), []);

  const location = useLocation();
  const partySession = sessionStorage.getItem(partySessionKey);
  const routes = (
    <Routes>
      <Route path="/portal/ledger" element={<PartyLedgerPortal />} />
      <Route path="/" element={<Welcome />} />
      <Route path="/login" element={<Login />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route
        path="/*"
        element={
          <ProtectedRoute>
            <MainLayout>
              <Routes>
                  <Route path="/dashboard" element={<Dashboard />} />
                  <Route path="/dashboard-2027" element={<Dashboard2027 />} />
                  <Route path="/team-chat" element={<TeamChat />} />
                  <Route path="/reports" element={<GeneralReports />} />
                  <Route
                    path="/ai-assistant"
                    element={
                      <PermissionRoute permissions={['ai.assistant.view', 'ai.query']}>
                        <AiAssistantPage />
                      </PermissionRoute>
                    }
                  />
                  <Route path="/ai-assistant/settings" element={<Navigate to="/settings/ai-provider" replace />} />
                  <Route path="/settings/*" element={<SettingsRoutes />} />
                  <Route path="/profile" element={<ProfilePage />} />
                  <Route path="/change-password" element={<ChangePassword />} />
                  <Route path="/products/*" element={<Products />} />
                  <Route path="/customers" element={<CustomerManagement />} />
                  <Route path="/customers/analytics" element={<CustomerAnalytics />} />
                  <Route path="/sales/analytics" element={<SalesAnalyticsDashboard />} />
                  <Route path="/sales/dashboard" element={<Navigate to="/sales/analytics" replace />} />
                  <Route path="/sales/marketing-dashboard" element={<SalesMarketingDashboard />} />
                  <Route path="/sales/finished-goods" element={<FinishedGoodsInventory />} />
                  <Route path="/sales/quotations" element={<SalesQuotationManagement />} />
                  <Route path="/sales/orders" element={<SalesOrderManagement />} />
                  <Route path="/sales/order-command" element={<OrderCommandFulfillment />} />
                  <Route path="/sales/orders-division-review" element={<SalesOrderDivisionReview />} />
                  <Route path="/sales/deliveries" element={<SalesDeliveryManagement />} />
                  <Route path="/sales/packages" element={<DispatchPackagesPage />} />
                  <Route path="/dispatch/packages" element={<DispatchPackagesPage />} />
                  <Route path="/sales/invoices" element={<SalesInvoiceManagement />} />
                  <Route path="/invoices" element={<SalesInvoiceManagement />} />
                  <Route path="/sales/receipts" element={<CustomerPayments />} />
                  <Route path="/sales/customers-ledger" element={<CustomerManagement />} />
                  <Route path="/sales/returns" element={<SalesReturnManagement />} />
                  <Route path="/inventory" element={<Inventory />} />
                  <Route path="/inventory/finished-goods" element={<Navigate to="/inventory" replace />} />
                  <Route path="/inventory/receiving" element={<Navigate to="/production/receiving" replace />} />
                  <Route path="/inventory/policies" element={<InventoryPolicyManagement />} />
                  <Route path="/inventory/batches" element={<BatchManagement />} />
                  <Route path="/inventory/serial-numbers" element={<SerialNumberManagement />} />
                  <Route path="/inventory/opening-stock" element={<Navigate to="/store/opening-stock" replace />} />
                  <Route path="/inventory/adjustments" element={<StockAdjustmentManagement />} />
                  <Route path="/inventory/adjustments/pending-approval" element={<StockAdjustmentManagement defaultTab="PENDING_APPROVAL" />} />
                  <Route path="/inventory/stock-adjustments" element={<Navigate to="/inventory/adjustments" replace />} />
                  <Route path="/inventory/stock-adjustments/pending-approval" element={<StockAdjustmentManagement defaultTab="PENDING_APPROVAL" />} />
                  <Route path="/inventory/transfers" element={<StockTransferManagement />} />
                  <Route path="/inventory/transfers/pending-approval" element={<StockTransferManagement defaultTab="PENDING_APPROVAL" />} />
                  <Route path="/inventory/stock-transfers" element={<Navigate to="/inventory/transfers" replace />} />
                  <Route path="/inventory/stock-transfers/pending-approval" element={<StockTransferManagement defaultTab="PENDING_APPROVAL" />} />
                  <Route path="/inventory/reservations" element={<ReservationManagement />} />
                  <Route path="/inventory/ledger" element={<StockLedgerView />} />
                  <Route path="/inventory/reports" element={<InventoryReports />} />
                  <Route path="/inventory/nipple-demand" element={<NippleDemandBalancePage />} />
                  <Route path="/inventory/pe-liner-demand" element={<PeLinerDemandBalancePage />} />
                  <Route path="/inventory/import-demand" element={<ImportDemandBalancePage />} />
                  <Route path="/procurement/suppliers" element={<SupplierManagement />} />
                  <Route path="/suppliers" element={<Navigate to="/procurement/suppliers" replace />} />
                  <Route path="/procurement/requisitions" element={<PurchaseRequisitionManagement />} />
                  <Route path="/procurement/rfqs" element={<RfqManagement />} />
                  <Route path="/procurement/quotations" element={<QuotationManagement />} />
                  <Route path="/procurement/orders" element={<PurchaseOrderManagement />} />
                  <Route path="/procurement/receipts" element={<GoodsReceiptManagement />} />
                  <Route path="/procurement/returns" element={<PurchaseReturnManagement />} />
                  <Route path="/procurement/invoices" element={<PurchaseInvoiceManagement />} />
                  <Route path="/production/dashboard-2027" element={<ProductionDashboard2027 />} />
                  <Route path="/production/entries/new" element={<Navigate to="/production/entries" replace />} />
                  <Route path="/production/*" element={<Production />} />
                  <Route path="/maintenance" element={<MaintenanceDashboard />} />
                  <Route path="/maintenance/dashboard-2027" element={
                    <PermissionRoute permissions={['maintenance.job_card.view']}><MaintenanceDashboard2027 /></PermissionRoute>
                  } />
                  <Route path="/maintenance/job-cards" element={<JobCardList />} />
                  <Route path="/maintenance/job-cards/new" element={<JobCardList initialCreateOpen={true} />} />
                  <Route path="/maintenance/job-cards/:id" element={<JobCardDetail />} />
                  <Route path="/maintenance/teams" element={<TeamsList />} />
                  <Route path="/maintenance/categories" element={<CategoriesList />} />
                  <Route path="/maintenance/preventive-maintenance" element={<PmPlansList />} />
                  <Route path="/maintenance/pm-plans" element={<PmPlansList />} />
                  <Route path="/maintenance/pm-schedules" element={<PmSchedules />} />
                  <Route path="/maintenance/checklists" element={<PermissionRoute permissions={['maintenance.pm.view']}><MachineChecklists /></PermissionRoute>} />
                  <Route path="/maintenance/reports" element={<MaintenanceReports />} />
                  <Route path="/finance" element={<FinancePage />} />
                  <Route path="/finance/accounts" element={<ChartOfAccounts />} />
                  <Route path="/finance/journals" element={<JournalEntries />} />
                  <Route path="/finance/journals/new" element={<JournalEntries />} />
                  <Route path="/finance/cash-bank" element={<CashBankBook />} />
                  <Route path="/finance/reports/*" element={<FinanceReports />} />
                  <Route path="/finance/costing-sheet" element={<ProductCostingSheet />} />
                  <Route path="/hr/dashboard" element={<HrDashboard />} />
                  <Route path="/hr/attendance-register" element={<AttendanceRegister />} />
                  <Route path="/hr/leaves" element={<AttendanceLeave />} />
                  <Route path="/hr/my-attendance" element={<MyAttendance />} />
                  <Route path="/hr/shift-roster" element={<ShiftRoster />} />
                  <Route path="/hr/live-map" element={<LiveMap />} />
                  <Route path="/hr/regularizations" element={<Regularizations />} />
                  <Route path="/hr/overtime-approval" element={<OvertimeApproval />} />
                  <Route path="/hr/advances" element={<EmployeeAdvances />} />
                  <Route path="/hr/employee-documents" element={<HrComingSoon section="Employee Documents" />} />
                  <Route path="/hr/attendance-exceptions" element={<HrComingSoon section="Attendance Exceptions" />} />
                  <Route path="/hr/payroll" element={<Payroll />} />
                  <Route path="/hr/final-settlement" element={<HrComingSoon section="Final Settlement" />} />
                  <Route path="/hr/employees" element={<EmployeesPage />} />
                  <Route path="/hr/attendance" element={<Navigate to="/hr/attendance-register" replace />} />
                  <Route path="/hr/leave" element={<Navigate to="/hr/leaves" replace />} />
                  <Route path="/hr/shifts" element={<Navigate to="/hr/attendance-register" replace />} />
                  <Route path="/hr/holidays" element={<Navigate to="/hr/leaves" replace />} />
                  <Route path="/qc" element={<QcPage />} />
                  <Route path="/qc/inspections" element={<QcPage />} />
                  <Route path="/qc/ncr" element={<QcPage />} />
                  <Route path="/qc/capa" element={<QcPage />} />
                  <Route path="/notifications" element={<NotificationsPage />} />
                  <Route path="/notifications/settings" element={<NotificationPreferencesPage />} />
                  <Route path="/notifications/preferences" element={<NotificationPreferencesPage />} />
                  <Route path="/communication" element={<CommunicationCenterPage />} />
                  <Route path="/communication/email" element={<Navigate to="/communication/email-settings" replace />} />
                  <Route path="/communication/whatsapp" element={<Navigate to="/communication/whatsapp-settings" replace />} />
                  <Route path="/communication/email-settings" element={<EmailSettingsPage />} />
                  <Route path="/communication/email-templates" element={<EmailTemplatesPage channel="EMAIL" title="Email Templates" />} />
                  <Route path="/communication/email-logs" element={<EmailLogsPage channel="EMAIL" title="Email Delivery Logs" />} />
                  <Route path="/communication/whatsapp-settings" element={<WhatsAppSettingsPage />} />
                  <Route path="/communication/whatsapp-templates" element={<WhatsAppTemplatesPage channel="WHATSAPP" title="WhatsApp Templates" />} />
                  <Route path="/communication/whatsapp-logs" element={<WhatsAppLogsPage channel="WHATSAPP" title="WhatsApp Delivery Logs" />} />
                  <Route path="/communication/rules" element={<NotificationRulesPage />} />
                  <Route path="/organization/companies" element={<CompanyManagement />} />
                  <Route path="/organization/branches" element={<BranchManagement />} />
                  <Route path="/organization/divisions" element={<DivisionManagement />} />
                  <Route path="/organization/sections" element={<SectionManagement />} />
                  <Route path="/organization/departments" element={<DepartmentManagement />} />
                  <Route path="/organization/warehouses" element={<WarehouseManagement />} />
                  <Route path="/organization/locations" element={<LocationManagement />} />
                  <Route path="/visitor-management/visitors" element={<VisitorManagement />} />
                  <Route path="/visitor-management/locations" element={<VisitorLocationManagement />} />
                  <Route path="/admin/users" element={<UserManagement />} />
                  <Route path="/admin/roles" element={<RoleManagement />} />
                  <Route path="/admin/permissions" element={<PermissionManagement />} />
                  <Route path="/admin/permissions-matrix" element={<PermissionMatrix />} />
                  <Route path="/admin/recycle-bin" element={<RecycleBin />} />
                  <Route path="/admin/login-audit" element={<LoginSessionAudit />} />
                  <Route path="/master-data/items" element={<ItemManagement />} />
                  <Route path="/master-data/categories" element={<CategoryManagement />} />
                  <Route path="/master-data/route-types" element={<RouteTypeManagement />} />
                  <Route path="/master-data/item-types" element={<ItemTypeManagement />} />
                  <Route path="/master-data/uom" element={<UomManagement />} />
                  <Route path="/master-data/uom-conversions" element={<UomConversionManagement />} />
                  <Route path="/master-data/machines" element={<MachineManagement />} />
                  <Route path="/production/machines/:id" element={<MachineLifecyclePage />} />
                  <Route path="/machines/:id" element={<MachineLifecyclePage />} />
                  <Route path="/master-data/operations" element={<OperationManagement />} />
                  <Route path="/master-data/machine-tools" element={<MachineToolingManagement />} />
                  <Route path="/barcode-management" element={<BarcodeDashboard />} />
                  <Route path="/barcode-management/scan" element={<ScanBarcode />} />
                  <Route path="/barcode-management/items" element={<ItemBarcodes />} />
                  <Route path="/barcode-management/customers" element={<CustomerBarcodes />} />
                  <Route path="/barcode-management/suppliers" element={<SupplierBarcodes />} />
                  <Route path="/barcode-management/machines" element={<MachineBarcodes />} />
                  <Route path="/barcode-management/warehouses" element={<WarehouseBarcodes />} />
                  <Route path="/barcode-management/employees" element={<EmployeeBarcodes />} />
                  <Route path="/barcode-management/production" element={<ProductionBarcodes />} />
                  <Route path="/barcode-management/job-cards" element={<JobCardBarcodes />} />
                  <Route path="/barcode-management/gate-passes" element={<GatePassBarcodes />} />
                  <Route path="/barcode-management/invoices" element={<InvoiceBarcodes />} />
                  <Route path="/store/dashboard" element={<StoreDashboard />} />
                  <Route path="/store/dashboard-2027" element={
                    <PermissionRoute permissions={['store.view']}><StoreDashboard2027 /></PermissionRoute>
                  } />
                  <Route path="/store/master" element={<StoreManagement />} />
                  <Route path="/store/items" element={<StoreItems />} />
                  <Route path="/store/my-requests" element={<MyMaterialRequests />} />
                  <Route path="/store/material-requests" element={<MaterialRequestManagement />} />
                  <Route path="/store/pending-approvals" element={<PendingApprovals />} />
                  <Route path="/store/material-issues" element={<StoreIssues />} />
                  <Route path="/store/goods-receipts" element={<GoodsReceiptManagement store />} />
                  <Route path="/store/material-receipts" element={<LegacyStoreReceiptRedirect />} />
                  <Route path="/store/material-returns" element={<StoreReturns />} />
                  <Route path="/store/transfers" element={<MaterialTransfers />} />
                  <Route path="/store/gate-passes" element={<GatePasses />} />
                  <Route path="/store/scrap-disposals" element={<ScrapDisposalManagement />} />
                  <Route path="/store/adjustments" element={<StoreAdjustments />} />
                  <Route path="/store/opening-stock" element={<StoreOpeningStock />} />
                  <Route path="/store/stock-balance" element={<StoreStockBalance />} />
                  <Route path="/store/stock-ledger" element={<PermissionRoute permissions={['store.ledger.view']}><StockLedgerView key="store" storeLedger /></PermissionRoute>} />
                  <Route path="/store/ledger" element={<StoreItemLedger />} />
                  <Route path="/store/tool-life-history" element={<MachineToolLifeHistory />} />
                  <Route path="/store/material-trace" element={<StoreItemLifecycle />} />
                  <Route path="/store/material-trace/:itemId" element={<StoreItemLifecycle />} />
                  <Route path="/store/low-stock" element={<LowStockQueue />} />
                  <Route path="/store/reports" element={<StoreReports />} />
                  <Route path="/store/settings" element={<StoreSettings />} />
                  {process.env.NODE_ENV !== 'production' && (
                    <Route path="/development/status" element={<DevelopmentStatus />} />
                  )}
                </Routes>
            </MainLayout>
          </ProtectedRoute>
        }
      />
    </Routes>
  );
  const { token } = theme.useToken();
  if (partySession && location.pathname !== '/portal/ledger') {
    const query = location.pathname === BARCODE_SCAN_PATH ? location.search : '';
    return <Navigate replace to={'/portal/ledger' + query} />;
  }
  // Ant Design renders the tip beside the indicator, outside the card's token scope.
  const spinStyle = {
    '--erp-loader-gap': `${token.marginSM}px`,
    '--erp-loader-line-height': token.lineHeight,
    '--erp-tip-color': token.colorText,
    '--erp-tip-size': `${token.fontSizeHeading4}px`,
    '--erp-tip-margin': `${token.marginXS}px`,
    '--erp-tip-padding': `${token.paddingLG}px`,
  } as React.CSSProperties;
  return (
    <ConfigProvider spin={{ style: spinStyle }}>
      <AntApp component={false} message={messageDefaults} notification={noticeDefaults}>
        <AlertDefaults />
        {routes}
      </AntApp>
      {location.pathname !== '/portal/ledger' && <ModalWindowDock />}
    </ConfigProvider>
  );
};

export default App;
