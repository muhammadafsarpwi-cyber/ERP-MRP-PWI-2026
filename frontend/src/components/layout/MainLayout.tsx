import React, { useState } from 'react';
import { startCompanySettingsSync } from '../../utils/settingsSync';
import IdleSignOutGuard from './IdleSignOutGuard';
import { hasAdminRole } from './adminRole';
import { signOutThisBrowser, type SignOutReason } from './signOut';
import { Layout, Menu, Drawer, Grid, Button, Avatar, Input } from 'antd';
import { MenuOutlined, SettingOutlined, LogoutOutlined, UserOutlined, SearchOutlined } from '@ant-design/icons';
import { useNavigate, useLocation } from 'react-router-dom';
import type { MenuProps } from 'antd';
import ThemeSettingsButton from './ThemeCustomizer';
import UiSoundToggle from './UiSoundToggle';
import HeaderSearch from './HeaderSearch';
import NotificationBell from './NotificationBell';
import TeamChatHeaderIcon from './TeamChatHeaderIcon';
import EmailCommunicationIcon from './EmailCommunicationIcon';
import WhatsAppCommunicationIcon from './WhatsAppCommunicationIcon';
import ProfileMenu from './ProfileMenu';
import RawReceiptMinimizedDock from './RawReceiptMinimizedDock';
import FloatingAiAssistant from '../shared/FloatingAiAssistant';
import ProductionEntryDockPill from '../../pages/production/entries/ProductionEntryDockPill';
import ProductionEntryModal from '../../pages/production/entries/ProductionEntryModal';
import WorkspaceTabStrip from './WorkspaceTabStrip';
import WorkspaceTabViewport from './WorkspaceTabViewport';
import { useWorkspaceTabStore } from '../../store/workspaceTabStore';
import './sidebar-nav.css';
import './gradientLoadingBar.css';
import GradientLoadingBar from './GradientLoadingBar';
import { useLoadingStore } from '../../store/loadingStore';
import { dashboardShellStyle } from '../../theme/DashboardTheme';
import { useThemeStore } from '../../theme/themeStore';
import { getOsPrefersDark, resolveThemeMode } from '../../theme/palettes';
import { usePermission } from '../../hooks/usePermission';
import { useHeaderActions } from './headerActionsStore';
import Breadcrumbs from '../shared/Breadcrumbs';
import { useNavBadgeStore } from './navBadgeStore';
import { syncMaintenanceQueueBadges } from './maintenanceQueueBadges';
import { fetchDbInProcessInspections, loadAllSpecs, loadInProcessInspections } from '../../pages/qc/qcSpecsStore';
import { canAccessQcInspectionInbox, syncQcSidebarBadge } from '../../pages/qc/qcReadStateStore';
import apiService from '../../services/api';
import {
  NAV_ENTRIES,
  NAV_ICON_COLOR,
  isNavGroup,
  resolveNavMeta,
  resolveNavActiveKeys,
  navPathForKey,
} from './navigationConfig';
import type { NavColorToken } from './navigationConfig';
import { SETTINGS_VIEW_PERMISSIONS } from '../settings/settingsNavigationConfig';

import { prefetchAllLookups } from '../../services/lookupsCache';

const { Header, Sider, Content } = Layout;

/**
 * Desktop sidebar width — wide enough for the full Maintenance & Inventory queue labels
 * ("Pending Approval", "Started Job Cards", "Pending Review", "Returned Job Cards",
 * "Complete Job Cards", "All Job Cards") to render un-truncated, even with
 * their live-count badge chips. 275px keeps the "label + badge" pair cleanly on one
 * line without pushing the layout past a professional, compact footprint.
 */
const SIDER_WIDTH = 275; // px

const NavIcon: React.FC<{ color: string; size?: 'lg' | 'sm'; icon: React.ComponentType }> = ({ color, size = 'lg', icon: Icon }) => (
  <span className={`erp-nav-icon erp-nav-icon--${size}`} style={{ color }}>
    <Icon />
  </span>
);

// Maintenance module hero titles. Icons for these pages come from the
// canonical navigation config so the header always matches the Sidebar.
const MAINTENANCE_HEADER_META: Record<string, { title: string }> = {
  '/maintenance': { title: 'Maintenance Dashboard' },
  '/maintenance/dashboard-2027': { title: 'Maintenance 2027 Dashboard' },
  '/maintenance/job-cards': { title: 'Maintenance Job Cards' },
  '/maintenance/teams': { title: 'Maintenance Teams' },
  '/maintenance/categories': { title: 'Maintenance Categories' },
  '/maintenance/pm-plans': { title: 'Maintenance PM Plans' },
  '/maintenance/pm-schedules': { title: 'Maintenance PM Schedules' },
  '/maintenance/checklists': { title: 'Machine Checklists' },
  '/maintenance/reports': { title: 'Maintenance Reports' },
};

/**
 * Builds the MAIN ERP SIDEBAR menu.
 *
 * Exported for the PROMPT #01-FIX regression suite so the test exercises the
 * real sidebar rule (an entry with no `permissions` is shown to every
 * authenticated user) instead of re-implementing it. No behaviour changed.
 */
export function buildMenuItems(
  hasPermission: (code: string) => boolean,
  navBadges: Record<string, number> = {},
  isAdminRole = false,
): MenuProps['items'] {
  const can = (child: { permissions?: string[]; adminOnly?: boolean }) => {
    if (child.adminOnly && !isAdminRole) return false;
    const required = child.permissions;
    if (!required || required.length === 0) return true;
    return required.some(p => hasPermission(p));
  };

  const toNavIcon = (Item: { icon: React.ComponentType; color: NavColorToken }, size: 'lg' | 'sm') => (
    <NavIcon color={NAV_ICON_COLOR[Item.color]} icon={Item.icon} size={size} />
  );

  const withBadge = (key: string, label: React.ReactNode): React.ReactNode => {
    if (!(key in navBadges)) return label;
    const count = navBadges[key];
    // Hide QC unread pill cleanly when 0 unread
    if ((key === 'qc' || key === '/qc/inspections') && count <= 0) return label;
    const isRedAlert = (key === '/team-chat' || key === 'qc' || key === '/qc/inspections') && count > 0;
    return (
      <span className="erp-nav-label">
        <span className="erp-nav-label-text">{label}</span>
        <span
          className={`erp-nav-chip${count > 0 ? ' erp-nav-chip--hot' : ''}${
            isRedAlert ? ' erp-nav-chip--red' : ''
          }`}
        >
          {count}
        </span>
      </span>
    );
  };

  const items: MenuProps['items'] = [];

  for (const entry of NAV_ENTRIES) {
    if (entry.key === 'development' && process.env.NODE_ENV === 'production') continue;

    if (isNavGroup(entry)) {
      const children = entry.children
        .filter(child => can(child))
        .map(child => ({
          key: child.key,
          icon: toNavIcon(child, 'sm'),
          label: withBadge(child.key, child.label),
        }));
      if (children.length > 0) {
        items.push({
          key: entry.key,
          className: entry.key === 'barcode-management' ? 'erp-nav-barcode-management' : undefined,
          icon: toNavIcon(entry, 'lg'),
          label: withBadge(entry.key, entry.label),
          children,
        });
      }
    } else if (can(entry)) {
      items.push({
        key: entry.key,
        icon: toNavIcon(entry, 'lg'),
        label: withBadge(entry.key, entry.label),
      });
    }
  }

  return items;
}

interface MainLayoutProps {
  children: React.ReactNode;
}

const MainLayout: React.FC<MainLayoutProps> = ({ children }) => {
  const [collapsed, setCollapsed] = useState(false);
  const [hoverOpen, setHoverOpen] = useState(false);
  const [openKeys, setOpenKeys] = useState<string[]>([]);
  const closeTimerRef = React.useRef<number | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.lg;
  const navigate = useNavigate();
  const location = useLocation();
  const { can, isLoaded, user, permissions, isAdmin } = usePermission();
  const { actions: headerActions, title: headerTitle, subtitle: headerSubtitle, icon: headerIcon, extra: headerExtra } = useHeaderActions();
  const navBadges = useNavBadgeStore((s) => s.badges);

  // Hydrate the Maintenance & Inventory sidebar count badges from real APIs so
  // they are visible on EVERY page — gated by permissions to avoid 403 polling.
  React.useEffect(() => {
    const cid = user?.defaultCompanyId;
    if (!cid || !isLoaded) return;
    if (can('maintenance.job_card.view')) {
      void syncMaintenanceQueueBadges(String(cid));
    }
    if (can('inventory.adjustment.view')) {
      apiService.get<{ data: { pendingApproval: number } }>('/inventory/adjustments/counts', { companyId: cid }, { silent: true })
        .then((res) => {
          if (res?.data?.pendingApproval !== undefined) {
            useNavBadgeStore.getState().setNavBadge('/inventory/adjustments/pending-approval', res.data.pendingApproval);
          }
        })
        .catch(() => {});
    }
    if (can('qc.inspection.view') && canAccessQcInspectionInbox(user, permissions, isAdmin)) {
      syncQcSidebarBadge(loadInProcessInspections());
      fetchDbInProcessInspections(String(cid), loadAllSpecs())
        .then((dbInsps) => {
          if (Array.isArray(dbInsps) && dbInsps.length > 0) {
            syncQcSidebarBadge(dbInsps);
          }
        })
        .catch(() => {});
    } else {
      useNavBadgeStore.getState().setNavBadge('qc', 0);
      useNavBadgeStore.getState().setNavBadge('/qc/inspections', 0);
    }
  }, [user, permissions, isAdmin, isLoaded, can]);

  // Global top loading bar — brief pulse on every route change (real API
  // traffic is tracked automatically by the ApiService request/response
  // interceptors against the same loading store). The pulse always ends,
  // even if the route changes again before the timer fires, so the counter
  // never leaks and the bar fully disappears when nothing is running.
  React.useEffect(() => {
    const { begin, end } = useLoadingStore.getState();
    let ended = false;
    begin();
    const pulseTimer = window.setTimeout(() => {
      ended = true;
      end();
    }, 600);
    return () => {
      window.clearTimeout(pulseTimer);
      if (!ended) end();
    };
  }, [location.pathname]);

  const effectiveCan = React.useCallback((key: string) => {
    if (!isLoaded) return true;
    return can(key);
  }, [isLoaded, can]);

  const isAdminRole = hasAdminRole(user);
  const menuItems = React.useMemo(
    () => buildMenuItems(effectiveCan, navBadges, isAdminRole),
    [effectiveCan, navBadges, isAdminRole],
  );

  const [sidebarSearch, setSidebarSearch] = useState<string>('');

  const filteredMenuItems = React.useMemo(() => {
    if (!sidebarSearch.trim()) return menuItems;
    const term = sidebarSearch.trim().toLowerCase();

    const filterList = (list: MenuProps['items']): any[] => {
      if (!list) return [];
      const out: any[] = [];
      for (const it of list as any[]) {
        if (!it) continue;
        const rawLabel = typeof it.label === 'string' ? it.label : (it.key || '');
        const labelText = String(rawLabel);
        const matchesSelf = labelText.toLowerCase().includes(term);

        if (it.children && Array.isArray(it.children)) {
          const matchedChildren: any[] = filterList(it.children);
          if (matchesSelf || (matchedChildren && matchedChildren.length > 0)) {
            out.push({
              ...it,
              children: matchedChildren.length > 0 ? matchedChildren : it.children,
            });
          }
        } else if (matchesSelf) {
          out.push(it);
        }
      }
      return out;
    };

    return filterList(menuItems);
  }, [menuItems, sidebarSearch]);

  const activeKeys = React.useMemo(
    () => resolveNavActiveKeys(location.pathname, location.search),
    [location.pathname, location.search]
  );

  const effectiveOpenKeys = React.useMemo(() => {
    if (sidebarSearch.trim()) {
      return (filteredMenuItems || []).map((it: any) => it?.key).filter(Boolean);
    }
    return openKeys;
  }, [sidebarSearch, filteredMenuItems, openKeys]);

  React.useEffect(() => {
    setOpenKeys((prev) => {
      if (activeKeys.openKeys.length === 0) return prev;
      return Array.from(new Set([...prev, ...activeKeys.openKeys]));
    });
  }, [activeKeys.openKeys]);

  const canHover = React.useMemo(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return true;
    return (
      window.matchMedia('(any-hover: hover)').matches ||
      window.matchMedia('(hover: hover)').matches
    );
  }, []);

  const effectivelyCollapsed = collapsed && !hoverOpen;

  const handleManualCollapse = (value: boolean, type?: 'clickTrigger' | 'responsive') => {
    if (type === 'clickTrigger') {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      setHoverOpen(false);
    }
    setCollapsed(value);
  };

  const openHoverSidebar = () => {
    if (!canHover) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setHoverOpen(true);
  };

  const scheduleCloseHoverSidebar = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setHoverOpen(false);
    }, 250);
  };

  const handleLogout = React.useCallback((reason?: SignOutReason) => {
    signOutThisBrowser(reason);
    navigate('/login');
  }, [navigate]);

  React.useEffect(
    () => () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    },
    []
  );

  const hasStatusParam = React.useMemo(
    () => {
      const q = new URLSearchParams(location.search);
      return Boolean(q.get('status') || q.get('statuses'));
    },
    [location.search]
  );
  const maintenanceHeader = !hasStatusParam ? MAINTENANCE_HEADER_META[location.pathname] : undefined;
  const headerNavMeta = React.useMemo(
    () => resolveNavMeta(location.pathname, location.search),
    [location.pathname, location.search]
  );

  const pageTitle = React.useMemo(() => {
    if (/^\/production\/entries\/new\b/.test(location.pathname)) return 'New Production Entry';
    if (/^\/production\/entries\/select\b/.test(location.pathname)) return 'New Production Entry';
    if (/^\/production\/entries\/[^/]+\/edit$/.test(location.pathname)) return 'Edit Production Entry';
    if (/^\/production\/entries\/[^/]+$/.test(location.pathname)) return 'Production Entry Details';
    if (headerNavMeta) return headerNavMeta.label;
    const findLabel = (items: MenuProps['items']): string | undefined => {
      for (const item of items ?? []) {
        if (!item) continue;
        const candidate = item as {
          key?: React.Key;
          label?: React.ReactNode;
          children?: MenuProps['items'];
        };
        if (candidate.children) {
          const nested = findLabel(candidate.children);
          if (nested) return nested;
        }
        if (candidate.key === location.pathname) {
          return typeof candidate.label === 'string' ? candidate.label : undefined;
        }
      }
      return undefined;
    };
    const fromMenu = findLabel(menuItems);
    if (fromMenu) return fromMenu;
    const segment = location.pathname.split('/').filter(Boolean).pop();
    if (!segment) return 'Dashboard';
    return segment
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }, [location.pathname, headerNavMeta, menuItems]);

  const headerTitleText = headerTitle ?? maintenanceHeader?.title ?? pageTitle;

  let headerIconNode: React.ReactNode = null;
  let headerIconColor: string | undefined;
  if (headerIcon) {
    headerIconNode = headerIcon;
    headerIconColor = headerNavMeta?.colorVar ?? 'var(--theme-text-muted)';
  } else if (headerNavMeta) {
    headerIconNode = React.createElement(headerNavMeta.icon);
    headerIconColor = headerNavMeta.colorVar;
  }

  React.useEffect(() => {
    useThemeStore.getState().initializeForUser();
    void prefetchAllLookups();
    // Company profile + WhatsApp templates come from PostgreSQL for every user.
    return startCompanySettingsSync();
  }, []);

  // Sync active route with the Workspace Tab Store.
  // Immediately sync header actions/metadata for the new active tab and open the tab
  // with its canonical nav title.
  React.useEffect(() => {
    if (!location.pathname || location.pathname === '/' || location.pathname === '/login') return;

    // Immediately sync header actions and meta for the newly navigated tab
    useHeaderActions.getState().syncHeaderForActiveTab(location.pathname);

    const isSettings = location.pathname.startsWith('/settings');
    const tabId = isSettings ? '/settings' : location.pathname;

    let initialTitle = isSettings ? 'Settings' : undefined;
    if (!initialTitle) {
      if (/^\/production\/entries\/new\b/.test(location.pathname)) initialTitle = 'New Daily Production Entry';
      else if (/^\/production\/entries\/select\b/.test(location.pathname)) initialTitle = 'New Daily Production Entry';
      else if (/^\/production\/entries\/[^/]+\/edit\b/.test(location.pathname)) initialTitle = 'Edit Daily Production Entry';
      else if (/^\/production\/entries\/[^/]+$/.test(location.pathname)) initialTitle = 'Production Entry Details';
      else if (location.pathname === '/production/entries') initialTitle = 'Daily Production Entry';
      else {
        const navMeta = resolveNavMeta(location.pathname, location.search);
        initialTitle = (typeof pageTitle === 'string' ? pageTitle : navMeta?.label) || 'Page';
      }
    }

    const tabStore = useWorkspaceTabStore.getState();

    // Prune any legacy or duplicate /settings/* sub-tabs so only single canonical 'Company Settings' tab remains
    if (isSettings) {
      const duplicateTabs = tabStore.tabs.filter(
        (t) => t.id !== '/settings' && t.id.startsWith('/settings')
      );
      if (duplicateTabs.length > 0) {
        duplicateTabs.forEach((dup) => tabStore.closeTab(dup.id));
      }
    }

    tabStore.openTab({
      id: tabId,
      route: `${location.pathname}${location.search}`,
      pathname: location.pathname,
      title: initialTitle,
      closable: location.pathname !== '/dashboard',
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname, location.search]);

  // If a tab has a custom dynamic header title explicitly registered for ITSELF, update the tab title
  React.useEffect(() => {
    const isSettings = location.pathname.startsWith('/settings');
    if (isSettings) return; // Keep Settings tab label strictly 'Settings'

    const metaForThisTab = useHeaderActions.getState().tabMetaMap[location.pathname];
    if (metaForThisTab?.title && typeof metaForThisTab.title === 'string') {
      const store = useWorkspaceTabStore.getState();
      const existing = store.tabs.find((t) => t.id === location.pathname);
      if (existing && existing.title !== metaForThisTab.title) {
        store.openTab({ ...existing, title: metaForThisTab.title });
      }
    }
  }, [headerTitle, location.pathname]);


  const handleMenuClick = (info: { key: string }) => {
    setMobileOpen(false);
    const targetPath = navPathForKey(info.key);
    const isSettings = targetPath.startsWith('/settings');
    const canonicalKey = isSettings ? '/settings' : targetPath;
    const navMeta = resolveNavMeta(targetPath);
    let menuTabTitle = isSettings ? 'Settings' : undefined;
    if (!menuTabTitle) {
      if (targetPath === '/production/entries') menuTabTitle = 'Daily Production Entry';
      else menuTabTitle = navMeta?.label || 'Page';
    }
    // Seamlessly focus existing tab if already opened, or navigate to open a new tab
    const existing = useWorkspaceTabStore.getState().tabs.find(
      (t) => t.id === canonicalKey || t.pathname === canonicalKey
    );
    if (existing) {
      if (isSettings) {
        useWorkspaceTabStore.getState().activateTab(existing.id);
        navigate(existing.route || targetPath);
      } else if (menuTabTitle && existing.title !== menuTabTitle) {
        useWorkspaceTabStore.getState().openTab({ ...existing, title: menuTabTitle });
        navigate(existing.route);
      } else {
        useWorkspaceTabStore.getState().activateTab(existing.id);
        navigate(existing.route);
      }
    } else {
      useWorkspaceTabStore.getState().openTab({
        id: canonicalKey,
        route: targetPath,
        pathname: targetPath,
        title: menuTabTitle,
        closable: canonicalKey !== '/dashboard',
      });
      navigate(targetPath);
    }
  };

  /**
   * Parent expansion behavior: opening a new top-level group closes the
   * previously open one (accordion), while the active parent automatically
   * stays/becomes open on URL navigation or refresh.
   */
  const handleOpenChange = (nextOpenKeys: string[]) => {
    const latestOpenKey = nextOpenKeys.find((key) => !openKeys.includes(key));
    setOpenKeys(latestOpenKey ? [latestOpenKey] : []);
  };

  React.useEffect(() => {
    const width = isMobile ? '0px' : (effectivelyCollapsed ? '80px' : `${SIDER_WIDTH}px`);
    document.documentElement.style.setProperty('--erp-sidebar-width', width);
  }, [isMobile, effectivelyCollapsed]);

  const themeMode = useThemeStore((state) => state.draft.mode);
  const [osPrefersDark, setOsPrefersDark] = useState<boolean>(() => getOsPrefersDark());

  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    setOsPrefersDark(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setOsPrefersDark(e.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  const resolvedThemeMode = resolveThemeMode(themeMode, osPrefersDark);
  const isDashboard = location.pathname === '/dashboard';
  const showTitleRow = !isDashboard || Boolean(headerTitle || headerSubtitle || headerActions.length || headerExtra);
  const isLight = resolvedThemeMode === 'light' && (isMobile || !isDashboard);
  const novaPreset = useThemeStore(({ draft }) => draft.paletteId === 'nova-warm-glass' && !draft.customAccent);

  return (
    <Layout className={isDashboard ? 'dh-shell' : undefined} style={{ minHeight: '100vh', ...(isDashboard ? dashboardShellStyle : {}) }}>
      {/* Settings → Security & Session Policy (idle sign-out) */}
      <IdleSignOutGuard onSignOut={handleLogout} />
      {!isMobile && (
        <Sider
          collapsible
          collapsed={effectivelyCollapsed}
          onCollapse={handleManualCollapse}
          // Keep Nova's collapsed rail stationary for menu tooltips and flyouts.
          onMouseEnter={resolvedThemeMode === 'light' && novaPreset ? undefined : openHoverSidebar}
          onMouseLeave={scheduleCloseHoverSidebar}
          breakpoint="lg"
          collapsedWidth={80}
          width={SIDER_WIDTH}
          theme={isLight ? 'light' : 'dark'}
          className={`erp-desktop-sider ${isLight ? 'theme-light-sider' : 'theme-dark-sider'}`}
          style={{
            display: 'flex',
            flexDirection: 'column',
            height: '100vh',
            position: 'fixed',
            left: 0,
            top: 0,
            bottom: 0,
            overflow: 'hidden',
            background: isLight ? 'var(--nav-bg, #ffffff)' : 'var(--theme-sider-bg, #0b1120)',
            borderRight: isLight ? '1px solid var(--nav-border, #e2e8f0)' : '1px solid var(--theme-border, rgba(255, 255, 255, 0.08))',
            zIndex: 1001,
          }}
        >
          {/* FIXED SIDEBAR BRAND HEADER — Pinned at top, never scrolls */}
          <div
            className="erp-sidebar-brand-fixed"
            style={{
              flexShrink: 0,
              padding: effectivelyCollapsed ? '14px 8px' : '14px 14px',
              background: isLight ? 'var(--theme-surface-alt, #f1f5f9)' : 'var(--theme-sider-bg, var(--theme-surface, #070b14))',
              borderBottom: isLight ? '1px solid var(--nav-border-strong, #cbd5e1)' : '1px solid var(--theme-border, rgba(255, 255, 255, 0.08))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: effectivelyCollapsed ? 'center' : 'flex-start',
              gap: 10,
              overflow: 'hidden',
              userSelect: 'none',
            }}
          >
            <img
              className="pwi-app-logo"
              src={`${process.env.PUBLIC_URL}/logo.png`}
              alt="PWI Logo"
              style={{
                display: 'block',
                flexShrink: 0,
                height: effectivelyCollapsed ? 28 : 32,
                width: effectivelyCollapsed ? 28 : 32,
                borderRadius: 'var(--ui-radius-sm)',
                objectFit: 'contain',
              }}
            />
            {!effectivelyCollapsed && (
              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden' }}>
                <span
                  style={{
                    color: isLight ? 'var(--nav-ink, #0f172a)' : '#ffffff',
                    fontSize: 14,
                    fontWeight: 700,
                    letterSpacing: '0.02em',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    lineHeight: 1.2,
                  }}
                >
                  PWI ERP SYSTEM
                </span>
                <span
                  style={{
                    color: isLight ? 'var(--nav-text, #475569)' : '#94a3b8',
                    fontSize: 10,
                    fontWeight: 500,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    lineHeight: 1.3,
                    marginTop: 2,
                  }}
                >
                  Pakistan Wire Industries (Pvt.) LTD
                </span>
              </div>
            )}
          </div>

          {/* QUICK SEARCH BAR IN SIDEBAR */}
          {!effectivelyCollapsed && (
            <div style={{ padding: '10px 12px 8px 12px', flexShrink: 0, borderBottom: isLight ? '1px solid var(--nav-fill, #f1f5f9)' : '1px solid rgba(255, 255, 255, 0.05)' }}>
              <Input
                prefix={<SearchOutlined style={{ color: isLight ? 'var(--nav-muted, #64748b)' : '#94a3b8', fontSize: 14 }} />}
                placeholder="Quick Search..."
                value={sidebarSearch}
                onChange={(e) => setSidebarSearch(e.target.value)}
                allowClear
                size="middle"
                style={{
                  height: 36,
                  borderRadius: 10,
                  background: isLight ? 'var(--nav-fill, #f1f5f9)' : 'rgba(255, 255, 255, 0.06)',
                  border: isLight ? '1px solid var(--nav-border-strong, #cbd5e1)' : '1px solid rgba(255, 255, 255, 0.12)',
                  color: isLight ? 'var(--nav-ink, #0f172a)' : '#f8fafc',
                  fontSize: 13,
                  padding: '4px 12px',
                }}
              />
            </div>
          )}

          {/* SCROLLABLE MENU — Scrollbar stays strictly contained beneath fixed brand header */}
          <div
            className="erp-sidebar-menu-scrollable"
          >
            <Menu
              theme={isLight ? 'light' : 'dark'}
              mode="inline"
              inlineIndent={14}
              selectedKeys={[activeKeys.selectedKey]}
              {...(effectivelyCollapsed ? {} : { openKeys: effectiveOpenKeys })}
              items={filteredMenuItems}
              onClick={handleMenuClick}
              onOpenChange={handleOpenChange}
              style={{
                background: 'transparent',
                borderRight: 0,
                paddingBottom: 96,
              }}
            />
          </div>

          {/* PINNED SIDEBAR FOOTER (Matches Approved Mockup) */}
          <div
            className="erp-sidebar-footer-fixed"
            style={{
              flexShrink: 0,
              marginTop: 'auto',
              borderTop: isLight ? '1px solid var(--nav-border, #e2e8f0)' : '1px solid rgba(255, 255, 255, 0.08)',
              background: isLight ? 'var(--nav-fill-soft, #f8fafc)' : 'rgba(0, 0, 0, 0.2)',
              padding: effectivelyCollapsed ? '10px 4px' : '10px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            {/* Settings */}
            {SETTINGS_VIEW_PERMISSIONS.some((code) => effectiveCan(code)) && (
            <div
              onClick={() => handleMenuClick({ key: '/settings' })}
              title="Settings"
              aria-current={location.pathname.startsWith('/settings') ? 'page' : undefined}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                cursor: 'pointer',
                padding: '6px 8px',
                borderRadius: 'var(--ui-radius-sm)',
                background: location.pathname.startsWith('/settings')
                  ? (isLight ? 'var(--nav-active-bg, #e0f2fe)' : 'rgba(56, 189, 248, 0.16)')
                  : 'transparent',
                color: location.pathname.startsWith('/settings')
                  ? (isLight ? 'var(--nav-active-text, #0284c7)' : '#38bdf8')
                  : (isLight ? 'var(--nav-text, #475569)' : '#94a3b8'),
                fontSize: 13,
                fontWeight: location.pathname.startsWith('/settings') ? 600 : 500,
                justifyContent: effectivelyCollapsed ? 'center' : 'flex-start',
                transition: 'background 0.2s, color 0.2s',
              }}
              onMouseEnter={(e) => {
                if (!location.pathname.startsWith('/settings')) {
                  e.currentTarget.style.background = isLight ? 'var(--nav-fill-hover, #e2e8f0)' : 'rgba(255,255,255,0.06)';
                }
              }}
              onMouseLeave={(e) => {
                if (!location.pathname.startsWith('/settings')) {
                  e.currentTarget.style.background = 'transparent';
                }
              }}
            >
              <SettingOutlined style={{ fontSize: 16 }} />
              {!effectivelyCollapsed && <span>Settings</span>}
            </div>
            )}

            {/* User */}
            <div
              onClick={() => navigate('/profile')}
              title="User Profile"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                cursor: 'pointer',
                padding: '6px 8px',
                borderRadius: 'var(--ui-radius-sm)',
                color: isLight ? 'var(--nav-ink, #0f172a)' : '#ffffff',
                fontSize: 13,
                fontWeight: 600,
                justifyContent: effectivelyCollapsed ? 'center' : 'flex-start',
                transition: 'background 0.2s',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = isLight ? 'var(--nav-fill-hover, #e2e8f0)' : 'rgba(255,255,255,0.06)')}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <Avatar size={24} icon={<UserOutlined />} style={{ backgroundColor: '#0284c7' }} />
              {!effectivelyCollapsed && (
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {user?.displayName || user?.firstName || 'Muhammad Afsar'}
                </span>
              )}
            </div>

            {/* Logout */}
            <div
              onClick={() => handleLogout()}
              title="Logout"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                cursor: 'pointer',
                padding: '6px 8px',
                borderRadius: 'var(--ui-radius-sm)',
                color: '#ef4444',
                fontSize: 13,
                fontWeight: 500,
                justifyContent: effectivelyCollapsed ? 'center' : 'flex-start',
                transition: 'background 0.2s',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = isLight ? '#fee2e2' : 'rgba(239,68,68,0.1)')}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <LogoutOutlined style={{ fontSize: 16 }} />
              {!effectivelyCollapsed && <span>Logout</span>}
            </div>

            {/* Connected Status Pill */}
            {!effectivelyCollapsed && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', fontSize: 11, color: '#16a34a', fontWeight: 600 }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#22c55e', display: 'inline-block' }} />
                <span>Connected</span>
              </div>
            )}
          </div>
        </Sider>
      )}
      {isMobile && (
        <Drawer
          placement="left"
          width={300}
          open={mobileOpen}
          onClose={() => setMobileOpen(false)}
          className="erp-mobile-nav-drawer"
          rootClassName="erp-mobile-nav-drawer"
          styles={{ body: { padding: 0 } }}
          title={
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <img
                className="pwi-app-logo"
                src={`${process.env.PUBLIC_URL}/logo.png`}
                alt="Company logo"
                style={{ height: 26, width: 26, borderRadius: 6, objectFit: 'contain' }}
              />
              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                <span style={{ fontWeight: 700, fontSize: 15, lineHeight: 1.2, color: 'var(--theme-text, #0f172a)' }}>
                  PWI ERP System
                </span>
                <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--theme-text-secondary, #64748b)', lineHeight: 1.2, marginTop: 2 }}>
                  Pakistan Wire Industries (Pvt.) LTD
                </span>
              </div>
            </div>
          }
        >
          <Menu
            theme={resolvedThemeMode}
            mode="inline"
            selectedKeys={[activeKeys.selectedKey]}
            openKeys={openKeys}
            items={menuItems}
            onClick={handleMenuClick}
            onOpenChange={handleOpenChange}
            style={{ borderRight: 0 }}
          />
          <div
            style={{
              padding: '12px 14px',
              borderTop: isLight ? '1px solid var(--nav-border, #e2e8f0)' : '1px solid rgba(255, 255, 255, 0.08)',
              marginTop: 'auto',
            }}
          >
            {SETTINGS_VIEW_PERMISSIONS.some((code) => effectiveCan(code)) && (
            <div
              onClick={() => {
                setMobileOpen(false);
                handleMenuClick({ key: '/settings' });
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                cursor: 'pointer',
                padding: '8px 10px',
                borderRadius: 'var(--ui-radius-sm)',
                background: location.pathname.startsWith('/settings')
                  ? (isLight ? 'var(--nav-active-bg, #e0f2fe)' : 'rgba(56, 189, 248, 0.16)')
                  : 'transparent',
                color: location.pathname.startsWith('/settings')
                  ? (isLight ? 'var(--nav-active-text, #0284c7)' : '#38bdf8')
                  : (isLight ? 'var(--nav-text, #475569)' : '#94a3b8'),
                fontSize: 13,
                fontWeight: location.pathname.startsWith('/settings') ? 600 : 500,
              }}
            >
              <SettingOutlined style={{ fontSize: 16 }} />
              <span>Settings</span>
            </div>
            )}
          </div>
        </Drawer>
      )}
      <Layout
        style={{
          marginLeft: isMobile ? 0 : (effectivelyCollapsed ? 80 : SIDER_WIDTH),
          transition: 'margin-left 0.2s',
          minWidth: 0,
          width: '100%',
          maxWidth: '100vw',
          overflowX: 'clip',
        }}
      >
        <Header
          className="erp-app-header"
          style={{
            height: 'auto',
            minHeight: 'auto',
            padding: isMobile ? '3px 6px 6px' : '4px 10px 6px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: isMobile ? 3 : 5,
            lineHeight: 'normal',
            position: 'sticky',
            top: 0,
            zIndex: 1000,
            background: 'var(--theme-surface, #ffffff)',
            width: '100%',
            maxWidth: '100vw',
            boxSizing: 'border-box',
          }}
        >
          {/* Running Corporate Slide / Marquee Banner */}
          <div className="pwi-company-marquee-banner" role="marquee" aria-label="Company Announcement">
            <div className="pwi-marquee-track">
              <span className="pwi-marquee-item">
                <img src={`${process.env.PUBLIC_URL}/logo-marquee.png`} alt="" aria-hidden="true" className="pwi-marquee-logo" draggable={false} />
                <strong>Pakistan Wire Industries (Pvt.) LTD</strong> &nbsp;•&nbsp; Enterprise ERP & MRP System
              </span>
              <span className="pwi-marquee-item">
                <img src={`${process.env.PUBLIC_URL}/logo-marquee.png`} alt="" aria-hidden="true" className="pwi-marquee-logo" draggable={false} />
                <strong>Pakistan Wire Industries (Pvt.) LTD</strong> &nbsp;•&nbsp; Enterprise ERP & MRP System
              </span>
              <span className="pwi-marquee-item">
                <img src={`${process.env.PUBLIC_URL}/logo-marquee.png`} alt="" aria-hidden="true" className="pwi-marquee-logo" draggable={false} />
                <strong>Pakistan Wire Industries (Pvt.) LTD</strong> &nbsp;•&nbsp; Enterprise ERP & MRP System
              </span>
              <span className="pwi-marquee-item">
                <img src={`${process.env.PUBLIC_URL}/logo-marquee.png`} alt="" aria-hidden="true" className="pwi-marquee-logo" draggable={false} />
                <strong>Pakistan Wire Industries (Pvt.) LTD</strong> &nbsp;•&nbsp; Enterprise ERP & MRP System
              </span>
            </div>
          </div>

          {/* TOP ROW — menu · page icon · breadcrumb · right controls */}
          <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 6 : 12, minWidth: 0 }}>
            {isMobile && (
              <Button
                aria-label="Open navigation menu"
                type="text"
                icon={<MenuOutlined style={{ fontSize: 20 }} />}
                onClick={() => setMobileOpen(true)}
                style={{ flexShrink: 0, minWidth: 40, minHeight: 40, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              />
            )}
            <div
              style={{
                minWidth: 0,
                overflowX: 'auto',
                overflowY: 'hidden',
                whiteSpace: 'nowrap',
                flex: '1 1 auto',
                scrollbarWidth: 'none',
                display: 'flex',
                alignItems: 'center',
              }}
            >
              <Breadcrumbs
                style={{
                  marginBottom: 0,
                  whiteSpace: 'nowrap',
                  display: 'inline-flex',
                  alignItems: 'center',
                  flexWrap: 'nowrap',
                }}
              />
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexShrink: 0,
                marginLeft: 'auto',
                paddingRight: 6,
              }}
            >
              <HeaderSearch />
              {(!isLoaded || can('workspace.team_chat.view')) && <TeamChatHeaderIcon />}
              <NotificationBell />
              {(!isLoaded || can('email.settings.manage') || can('email.log.view') || can('notifications.view')) && <EmailCommunicationIcon />}
              {(!isLoaded || can('whatsapp.settings.manage') || can('whatsapp.log.view') || can('notifications.view')) && <WhatsAppCommunicationIcon />}
              <UiSoundToggle />
              <ThemeSettingsButton />
              <ProfileMenu />
            </div>
          </div>

          {/* The dashboard has its own scope heading. Keep any registered header actions. */}
          {showTitleRow && <div
            style={{
              display: 'flex',
              flexDirection: isMobile ? 'column' : 'row',
              alignItems: isMobile ? 'stretch' : 'center',
              justifyContent: 'space-between',
              gap: isMobile ? 4 : 12,
              minWidth: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 8 : 12, minWidth: 0, flex: isMobile ? '1 1 auto' : '1 1 auto' }}>
              {headerIconNode && (
                <span
                  className="erp-app-header-icon"
                  style={{ color: headerIconColor, fontSize: isMobile ? 20 : 26, flexShrink: 0 }}
                >
                  {headerIconNode}
                </span>
              )}
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: isMobile ? 16 : 22,
                    fontWeight: 700,
                    lineHeight: 1.2,
                    color: 'var(--theme-text)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {headerTitleText}
                </div>
                {headerSubtitle && (
                  <div
                    style={{
                      fontSize: isMobile ? 11 : 13,
                      marginTop: 1,
                      color: 'var(--theme-text-muted)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {headerSubtitle}
                  </div>
                )}
              </div>
            </div>

            {(headerActions.length > 0 || headerExtra) && (
              <div
                className="erp-header-extra"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: isMobile ? 'nowrap' : 'wrap',
                  overflowX: isMobile ? 'auto' : 'visible',
                  WebkitOverflowScrolling: 'touch',
                  justifyContent: isMobile ? 'flex-start' : 'flex-end',
                  flexShrink: 0,
                  maxWidth: '100%',
                  scrollbarWidth: 'none',
                  paddingBottom: isMobile ? 2 : 0,
                }}
              >
                {headerActions.map((a) => (
                  <div key={a.key} style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                    {a.node}
                  </div>
                ))}
                {headerActions.length === 0 && headerExtra}
              </div>
            )}
          </div>}
          <GradientLoadingBar />
        </Header>
        <WorkspaceTabStrip />
        <Content
          className="erp-app-content"
          style={{
            margin: 0,
            padding: isMobile ? '2px 2px 8px' : '4px 4px 12px',
            borderRadius: 0,
            border: 'none',
            background: 'transparent',
            minHeight: 280,
            width: '100%',
            maxWidth: '100%',
            boxSizing: 'border-box',
            overflowX: 'auto',
          }}
        >
          <WorkspaceTabViewport>
            {children}
          </WorkspaceTabViewport>
        </Content>
      </Layout>
      {/* Application-level persistent minimized receipt bar (RMR-01-A).
          Lives outside the routed <Content> so it survives page changes. */}
      <RawReceiptMinimizedDock />
      {/* Application-level persistent modal window & dock pill for Daily Production Entry */}
      <ProductionEntryDockPill />
      <ProductionEntryModal />
      <FloatingAiAssistant key={`${user?.id}-${user?.defaultCompanyId}`} />
    </Layout>
  );
};

export default MainLayout;
