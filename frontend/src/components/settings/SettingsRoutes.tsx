import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import Settings from '../../pages/settings';
import SettingsShell from './SettingsShell';
import CompanySettings from './CompanySettings';
import WhatsAppSettings from './WhatsAppSettings';
import AppearanceSettings from './AppearanceSettings';
import AiProviderSettingsPage from '../../pages/ai-assistant/AiProviderSettingsPage';
import {
  DocumentNumberingSettings,
  EditLockSettings,
  InventoryStoreSettings,
  SecuritySessionSettings,
  PaymentTermsSettings,
  PrintTemplateSettings,
  TaxCurrencySettings,
} from './BusinessSettingsScreens';
import {
  SETTINGS_NAV_ITEMS,
  SETTINGS_OVERVIEW,
  canAccessSettingsItem,
  settingsNavHref,
  settingsRelativePath,
  visibleSettingsNavItems,
} from './settingsNavigationConfig';
import { usePermission } from '../../hooks/usePermission';
import './settings.css';

const SettingsIndexElement: React.FC = () => {
  const { can } = usePermission();
  if (canAccessSettingsItem(can, SETTINGS_OVERVIEW)) {
    return <Settings />;
  }
  const firstPermitted = visibleSettingsNavItems(can)[0];
  if (firstPermitted && !firstPermitted.overview) {
    return <Navigate to={settingsNavHref(firstPermitted)} replace />;
  }
  return <Settings />;
};

/**
 * The `/settings/*` route hierarchy.
 *
 * Mounted by `App.tsx` as `<Route path="/settings/*" element={<SettingsRoutes />} />`,
 * exactly like the existing nested routers in this project
 * (`/production/*` → `Production.tsx`, `/products/*` → `Products.tsx`).
 */
const SettingsRoutes: React.FC = () => (
  <SettingsShell>
    <Routes>
      {/* `/settings` — overview keeps the pre-existing Theme Studio + Audio page, or opens the user's first permitted category. */}
      <Route index element={<SettingsIndexElement />} />

      {/* `/settings/company` — Company Settings (Business identity, currency, logo) */}
      <Route path="company" element={<CompanySettings />} />
      <Route path="profile-branding" element={<CompanySettings />} />

      {/* `/settings/whatsapp` — real WhatsApp Messages module */}
      <Route path="whatsapp" element={<WhatsAppSettings />} />

      {/* `/settings/appearance` — the theme engine (mode, corner matrix, glass, accent) */}
      <Route path="appearance" element={<AppearanceSettings />} />

      {/* `/settings/ai-provider` — Multi-Provider AI (BYOK) Configuration */}
      <Route path="ai-provider" element={<AiProviderSettingsPage />} />
      <Route path="ai" element={<Navigate to="/settings/ai-provider" replace />} />

      {/* Phase 2 — stored in PostgreSQL (system_settings) and used across the ERP */}
      <Route path="document-numbering" element={<DocumentNumberingSettings />} />
      <Route path="tax" element={<TaxCurrencySettings />} />
      <Route path="payment-terms" element={<PaymentTermsSettings />} />
      <Route path="print-templates" element={<PrintTemplateSettings />} />

      {/* Phase 3 — operational and security rules enforced by the backend / app shell */}
      <Route path="inventory" element={<InventoryStoreSettings />} />
      <Route path="edit-lock" element={<EditLockSettings />} />
      <Route path="security" element={<SecuritySessionSettings />} />

      {/*
        Categories that are not working Settings sections: "linked" ones open
        the module that really owns them; "hidden" ones (not delivered, or
        browser-only forms nothing reads) fall back to the overview so no
        dead-end screen is ever shown.
      */}
      {SETTINGS_NAV_ITEMS.filter(
        (item) => !item.overview && (item.availability === 'linked' || item.availability === 'hidden'),
      ).map((item) => (
        <Route
          key={item.id}
          path={settingsRelativePath(item)}
          element={<Navigate to={item.availability === 'linked' && item.externalPath ? item.externalPath : '/settings'} replace />}
        />
      ))}

      {/* Unknown slug under /settings → back to the overview. */}
      <Route path="*" element={<Navigate to="/settings" replace />} />
    </Routes>
  </SettingsShell>
);

export default SettingsRoutes;
