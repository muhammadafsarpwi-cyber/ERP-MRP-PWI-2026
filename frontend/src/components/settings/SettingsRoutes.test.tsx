import fs from 'fs';
import path from 'path';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { App as AntdApp } from 'antd';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ProtectedRoute from '../auth/ProtectedRoute';
import { findNavEntry } from '../layout/navigationConfig';
import SettingsRoutes from './SettingsRoutes';
import {
  SETTINGS_CATEGORIES,
  SETTINGS_NAV_ENTRIES,
  SETTINGS_NAV_ITEMS,
  SETTINGS_NAV_KEYS,
  SETTINGS_PERMISSIONS,
  SETTINGS_ROUTE_PATHS,
  SETTINGS_OVERVIEW,
  SEEDED_SETTINGS_PERMISSIONS,
  SETTINGS_VIEW_PERMISSIONS,
  findSettingsNavItem,
  requiredSettingsPermissions,
  settingsRelativePath,
  isSettingsItemShown,
} from './settingsNavigationConfig';

jest.mock('../../services/api');
jest.mock('../../services/aiProviderConfigService', () => ({
  __esModule: true,
  default: {
    getConfigs: () => Promise.resolve({ configs: [], activeEngine: null }),
    listModels: () =>
      Promise.resolve({
        models: [],
        details: [],
        summary: { totalModels: 0, freeModelsCount: 0, providerPlatform: 'google_gemini' },
      }),
  },
}));

beforeAll(() => {
  window.matchMedia = (query: string) =>
    ({
      matches: query.includes('992px'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
});

function seedPermissions(permissions: string[]) {
  localStorage.setItem('token', 'test-token');
  localStorage.setItem(
    'erp_user',
    JSON.stringify({ id: 'user-1', email: 'qa@example.test', displayName: 'QA', permissions }),
  );
  localStorage.setItem('erp_permissions_ts', Date.now().toString());
}

/**
 * Real permission codes the RPC migrations DO seed (see
 * `navigationConfig.test.tsx` → `SEEDED_VIEW_PERMISSIONS`).
 *
 * Deliberately contains NO `settings.*` code: the whole point of the
 * PROMPT #01-FIX suite is that Settings stays reachable for a user who holds
 * none of them, because they are not present in the backend catalog yet.
 */
const NO_SETTINGS_USER_PERMISSIONS = ['company.view', 'inventory.view', 'sales.orders.view'];
const REAL_USER_PERMISSIONS = [...NO_SETTINGS_USER_PERMISSIONS, ...SETTINGS_VIEW_PERMISSIONS];

/**
 * Mirrors the real mounting in `App.tsx`:
 * outer `/*` → ProtectedRoute → app `<Routes>` → `/settings/*` → SettingsRoutes,
 * i.e. the same nesting depth (MainLayout is layout chrome, not routing).
 */
const renderSettingsAt = (
  pathName: string,
  permissions: string[] = REAL_USER_PERMISSIONS,
  options: { session?: boolean } = {},
) => {
  // `{ session: false }` ⇒ no token at all, which is how `ProtectedRoute`
  // decides between /login and the app.
  if (options.session === false) localStorage.clear();
  else seedPermissions(permissions);
  return render(
    <AntdApp>
      <MemoryRouter initialEntries={[pathName]}>
        <Routes>
          <Route path="/login" element={<div data-testid="login-redirect" />} />
          <Route
            path="/*"
            element={
              <ProtectedRoute>
                <Routes>
                  <Route path="/settings/*" element={<SettingsRoutes />} />
                  <Route path="*" element={<div data-testid="route-unmatched" />} />
                </Routes>
              </ProtectedRoute>
            }
          />
        </Routes>
      </MemoryRouter>
    </AntdApp>,
  );
};

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('Settings route architecture (/settings/*)', () => {
  it('4. resolves /settings to the shell + pre-existing overview page', () => {
    // No settings.* code is granted — access must not depend on one.
    renderSettingsAt('/settings');

    expect(screen.getByTestId('settings-shell')).toBeInTheDocument();
    expect(screen.getByTestId('settings-navigation')).toBeInTheDocument();
    // The Theme Studio + Audio page is preserved as the overview.
    expect(screen.getByText('Theme Studio & Appearance')).toBeInTheDocument();
    expect(screen.getByTestId('settings-nav-overview')).toHaveAttribute('aria-current', 'page');
    // No placeholder is mounted on the overview.
    expect(screen.queryByTestId('settings-placeholder-overview')).not.toBeInTheDocument();
  });

  it('5. sends a hidden browser-only category (/settings/invoice) back to the overview', () => {
    renderSettingsAt('/settings/invoice');

    expect(screen.queryByTestId('invoice-settings')).not.toBeInTheDocument();
    expect(screen.getByText('Theme Studio & Appearance')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-nav-invoice')).not.toBeInTheDocument();
  });

  it('5b. resolves EVERY registered settings route without crashing', () => {
    seedPermissions(REAL_USER_PERMISSIONS);
    expect(SETTINGS_ROUTE_PATHS.length).toBe(SETTINGS_CATEGORIES.length);

    for (const item of SETTINGS_CATEGORIES) {
      cleanup();
      const slug = item.path.replace('/settings/', '');
      renderSettingsAt(item.path, REAL_USER_PERMISSIONS);

      if (item.availability === 'linked' && item.externalPath?.startsWith('/settings/')) {
        // Currency & Exchange is edited inside Tax & Currency.
        expect(screen.getByTestId('business-settings-tax_currency')).toBeInTheDocument();
        continue;
      }
      if (item.availability === 'linked') {
        // Opens the module that owns the working screen, outside the Settings shell.
        expect(screen.queryByTestId('settings-shell')).not.toBeInTheDocument();
        continue;
      }
      expect(screen.getByTestId('settings-shell')).toBeInTheDocument();
      if (item.availability === 'hidden') {
        expect(screen.getByText('Theme Studio & Appearance')).toBeInTheDocument();
      } else if (slug === 'company' || slug === 'profile-branding') {
        expect(screen.getByTestId('company-settings')).toBeInTheDocument();
      } else if (slug === 'whatsapp') {
        expect(screen.getByTestId('whatsapp-settings')).toBeInTheDocument();
      } else if (slug === 'appearance') {
        expect(screen.getByTestId('appearance-settings')).toBeInTheDocument();
      } else if (slug === 'ai-provider') {
        expect(screen.getByText(/Multi-Provider AI/i)).toBeInTheDocument();
      } else if (slug === 'document-numbering') {
        expect(screen.getByTestId('business-settings-document_numbering')).toBeInTheDocument();
      } else if (slug === 'tax') {
        expect(screen.getByTestId('business-settings-tax_currency')).toBeInTheDocument();
      } else if (slug === 'payment-terms') {
        expect(screen.getByTestId('business-settings-payment_terms')).toBeInTheDocument();
      } else if (slug === 'print-templates') {
        expect(screen.getByTestId('business-settings-print_templates')).toBeInTheDocument();
      } else if (slug === 'inventory') {
        expect(screen.getByTestId('business-settings-inventory_store')).toBeInTheDocument();
      } else if (slug === 'edit-lock') {
        expect(screen.getByTestId('business-settings-edit_lock')).toBeInTheDocument();
      } else if (slug === 'security') {
        expect(screen.getByTestId('business-settings-security_session')).toBeInTheDocument();
      } else {
        throw new Error(`Unexpected live settings category: ${slug}`);
      }
      // Exactly one sidebar is mounted for the whole shell.
      expect(screen.getAllByTestId('settings-navigation')).toHaveLength(1);
    }
  });

  it('6. active navigation state follows the routed section', () => {
    renderSettingsAt('/settings/whatsapp', REAL_USER_PERMISSIONS);

    expect(screen.getByTestId('settings-nav-whatsapp')).toHaveAttribute('aria-current', 'page');
    expect(screen.getAllByTestId('settings-nav-whatsapp')).toHaveLength(1);
    expect(screen.getByTestId('settings-nav-appearance')).not.toHaveAttribute('aria-current');
  });

  it('7a. denies /settings when user lacks any settings.* view permission', () => {
    renderSettingsAt('/settings', NO_SETTINGS_USER_PERMISSIONS);

    expect(screen.getByText('Access Denied')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-shell')).not.toBeInTheDocument();
  });

  it('7b. still enforces AUTHENTICATION — without a token the settings never open', () => {
    renderSettingsAt('/settings', [], { session: false });

    expect(screen.getByTestId('login-redirect')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-shell')).not.toBeInTheDocument();
    expect(screen.queryByTestId('settings-navigation')).not.toBeInTheDocument();
  });

  it('7c. denies /settings/whatsapp without settings.whatsapp.view, and allows with grant', () => {
    renderSettingsAt('/settings/whatsapp', NO_SETTINGS_USER_PERMISSIONS);
    expect(screen.getByText('Access Denied')).toBeInTheDocument();

    cleanup();
    renderSettingsAt('/settings/whatsapp', REAL_USER_PERMISSIONS);
    expect(screen.queryByText('Access Denied')).not.toBeInTheDocument();
    expect(screen.getByTestId('whatsapp-settings')).toBeInTheDocument();
  });

  it('9. enforces granular settings.* codes across every registered settings route', () => {
    expect(findNavEntry('/settings')?.permissions).toEqual(SETTINGS_VIEW_PERMISSIONS);

    for (const item of SETTINGS_NAV_ITEMS) {
      const route = item.overview ? '/settings' : item.path;
      const entry = findNavEntry(route);
      expect(entry?.key).toBe(route);
      expect(entry?.permissions).toEqual(
        item.overview ? SETTINGS_VIEW_PERMISSIONS : item.viewPermissions,
      );
      expect(requiredSettingsPermissions(item)).toEqual(item.viewPermissions);
    }

    expect(SEEDED_SETTINGS_PERMISSIONS.size).toBe(SETTINGS_NAV_ITEMS.length);
    expect(findSettingsNavItem('/settings/invoice')?.viewPermissions).toEqual([
      SETTINGS_PERMISSIONS.invoice,
    ]);
    expect(findSettingsNavItem('/settings/payment-details')?.viewPermissions).toEqual([
      SETTINGS_PERMISSIONS.paymentDetails,
    ]);
    expect(findSettingsNavItem('/settings/organization')?.viewPermissions).toEqual([
      SETTINGS_PERMISSIONS.organization,
    ]);
    expect(findSettingsNavItem('/settings/audit')?.viewPermissions).toEqual([
      SETTINGS_PERMISSIONS.audit,
    ]);
  });

  it('8. lists only working sections: no placeholder or browser-only form is offered', () => {
    seedPermissions(REAL_USER_PERMISSIONS);
    renderSettingsAt('/settings', REAL_USER_PERMISSIONS);

    const shown = SETTINGS_NAV_ITEMS.filter(isSettingsItemShown).map((item) => item.id);
    expect(shown).toEqual([
      'overview',
      'appearance',
      'profile-branding',
      'ai-provider',
      'whatsapp',
      'inventory',
      'edit-lock',
      'document-numbering',
      'tax',
      'currency',
      'payment-terms',
      'organization',
      'print-templates',
      'email',
      'notifications',
      'security',
    ]);
    for (const item of SETTINGS_CATEGORIES.filter((c) => c.availability === 'hidden')) {
      expect(screen.queryByTestId(`settings-nav-${item.id}`)).not.toBeInTheDocument();
    }
    expect(screen.getByTestId('settings-nav-email')).toHaveAttribute('href', '/communication/email-settings');
    expect(screen.getByTestId('settings-nav-notifications')).toHaveAttribute('href', '/communication/rules');
    expect(screen.queryByTestId(/settings-placeholder-/)).not.toBeInTheDocument();
  });

  it('8b. resolves /settings/company to the real CompanySettings module', () => {
    seedPermissions(REAL_USER_PERMISSIONS);
    renderSettingsAt('/settings/company', REAL_USER_PERMISSIONS);

    expect(screen.getByTestId('company-settings')).toBeInTheDocument();
    expect(screen.getByText('Business identity')).toBeInTheDocument();
    expect(screen.getAllByText('Currency').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Logo & preview')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save changes/i })).toBeInTheDocument();
  });

  it('8c. resolves /settings/profile-branding to the real CompanySettings module with live invoice header preview', () => {
    seedPermissions(REAL_USER_PERMISSIONS);
    renderSettingsAt('/settings/profile-branding', REAL_USER_PERMISSIONS);

    expect(screen.getByTestId('company-settings')).toBeInTheDocument();
    expect(screen.getByText('Business identity')).toBeInTheDocument();
    expect(screen.getByText('Logo & preview')).toBeInTheDocument();
    expect(screen.getByText('Live preview of your invoice header.')).toBeInTheDocument();
  });

  it('redirects an unknown settings slug back to the overview', () => {
    renderSettingsAt('/settings/definitely-not-a-category');

    expect(screen.queryByTestId('route-unmatched')).not.toBeInTheDocument();
    expect(screen.getByText('Theme Studio & Appearance')).toBeInTheDocument();
  });
});

describe('settingsNavigationConfig — canonical registry (Phase 5 / Phase 9)', () => {
  it('11. remains the single registry: 1 overview + 24 categories, unique ids and paths', () => {
    expect(SETTINGS_NAV_ITEMS[0]).toBe(SETTINGS_OVERVIEW);
    expect(SETTINGS_CATEGORIES).toHaveLength(24);
    expect(SETTINGS_NAV_ITEMS).toHaveLength(25);

    const ids = SETTINGS_NAV_ITEMS.map((item) => item.id);
    const paths = SETTINGS_NAV_ITEMS.map((item) => item.path);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(paths).size).toBe(paths.length);

    for (const item of SETTINGS_NAV_ITEMS) {
      expect(item.path).toBe('/settings' + (item.overview ? '' : `/${item.id}`));
      expect(item.label.length).toBeGreaterThan(0);
      expect(item.description.length).toBeGreaterThan(0);
      expect(item.viewPermissions.length).toBeGreaterThan(0);
      expect(item.editPermission.length).toBeGreaterThan(0);
    }
  });

  it('11b. generates the navigation and route metadata from itself, with no duplicate tree', () => {
    expect(SETTINGS_NAV_ENTRIES).toHaveLength(SETTINGS_CATEGORIES.length);
    expect(SETTINGS_NAV_KEYS.size).toBe(SETTINGS_CATEGORIES.length);
    expect(SETTINGS_ROUTE_PATHS).toEqual(SETTINGS_CATEGORIES.map((item) => item.path));

    // The nested <Routes> paths are derived, never restated.
    for (const item of SETTINGS_NAV_ITEMS.filter((entry) => !entry.overview)) {
      expect(settingsRelativePath(item)).toBe(item.id);
      expect(`/settings/${settingsRelativePath(item)}`).toBe(item.path);
    }
    expect(settingsRelativePath(SETTINGS_OVERVIEW)).toBe('');
    expect(findNavEntrySafe('/settings/profile-branding')).toBe(true);
  });
});

/** `findNavEntry` resolves settings categories through the canonical registry. */
function findNavEntrySafe(route: string): boolean {
  return SETTINGS_NAV_KEYS.has(findNavEntry(route)?.key ?? '');
}

describe('Settings source hygiene (no obsolete files or imports)', () => {
  const SRC_ROOT = path.resolve(__dirname, '..', '..');
  const SETTINGS_DIR = __dirname;

  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, out);
      else if (/\.tsx?$/.test(entry.name)) out.push(full);
    }
    return out;
  }

  it('10. contains no old `./SettingsNavigation` import anywhere in the frontend', () => {
    const offenders = walk(SRC_ROOT)
      .map((file) => ({ file, text: fs.readFileSync(file, 'utf8') }))
      .filter(({ text }) => /from\s+['"][^'"]*\/SettingsNavigation['"]/.test(text))
      .map(({ file }) => path.relative(SRC_ROOT, file));

    expect(offenders).toEqual([]);
  });

  it('10b. has no obsolete settingsNavigation.ts / SettingsNavigation.tsx file', () => {
    const basenames = fs.readdirSync(SETTINGS_DIR).map((name) => name.toLowerCase());
    expect(basenames).not.toContain('settingsnavigation.ts');
    expect(basenames).not.toContain('settingsnavigation.tsx');
    expect(basenames).toContain('settingsnavigationconfig.ts');
    expect(basenames).toContain('settingssidenavigation.tsx');
    expect(basenames).toContain('settingsroutes.tsx');
  });

  it('10c. declares exactly one settings route tree in App.tsx', () => {
    const appSource = fs.readFileSync(path.join(SRC_ROOT, 'App.tsx'), 'utf8');
    const settingsRoutes = appSource.match(/<Route\s+path="\/settings[^"]*"\s+element=/g) ?? [];
    expect(settingsRoutes).toHaveLength(1);
    expect(settingsRoutes[0]).toContain('/settings/*');
    // The old flat route is gone.
    expect(appSource).not.toContain('path="/settings" element=');
  });

  it('11c. has exactly one file that exports the canonical categories', () => {
    const exportsRegistry = walk(SRC_ROOT)
      .filter((file) => !/\.(test|spec)\.tsx?$/.test(file))
      .filter((file) => /export const SETTINGS_CATEGORIES/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC_ROOT, file));
    expect(exportsRegistry).toEqual([
      path.join('components', 'settings', 'settingsNavigationConfig.ts'),
    ]);
  });
});
