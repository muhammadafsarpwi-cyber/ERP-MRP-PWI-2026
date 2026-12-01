import React, { memo, useState, useEffect, useCallback, useMemo } from 'react';
import {
  Card, Tag, Button, Space, Input, Select, App as AntApp, Spin,
  Tooltip, Popconfirm, Row, Col, Typography, Badge, Dropdown, Empty,
  message as staticMessage, theme,
} from 'antd';
import type { MenuProps } from 'antd';
import {
  SaveOutlined, SearchOutlined, ReloadOutlined, DownOutlined,
  RightOutlined, CompressOutlined, ExpandOutlined, KeyOutlined,
  SafetyCertificateOutlined, ApartmentOutlined, EditOutlined,
  CheckCircleOutlined, CloseCircleOutlined, DownloadOutlined,
  FilePdfOutlined, FileExcelOutlined, UndoOutlined, CheckOutlined,
  CrownOutlined, LockOutlined, InfoCircleOutlined,
} from '@ant-design/icons';
import apiService from '../../services/api';
import { usePermission } from '../../hooks/usePermission';
import { PageHeader, SaveResultDialog } from '../../components/shared';
import { DivisionSelect } from '../../components/shared';
import type { SaveResultData, SaveResultPhase } from '../../components/shared/SaveResultDialog';
import {
  isDefaultQcInboxRole,
  loadQcInboxRoleOverrides,
  QC_INBOX_PERMISSION_KEY,
  QC_INBOX_SYNTHETIC_PERM_ID,
  saveQcInboxRoleOverrides,
} from '../qc/qcReadStateStore';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import './permissionMatrix.css';

const { Text } = Typography;

interface PermissionCell {
  permissionId: string;
  permissionCode: string;
  roleGranted: Record<string, boolean>;
  /**
   * Prompt #16 §24 — DIVISION restriction per role for this permission.
   * `null` (or an absent key) = NO role-level restriction = legacy behaviour.
   * `string[]` = this role's grant only applies inside those divisions.
   */
  roleDivisionScopes?: Record<string, string[] | null>;
}

interface PermissionRow {
  module: string;
  resource: string;
  resourceName: string;
  permissions: Record<string, PermissionCell>;
}

interface RoleInfo {
  id: string;
  roleCode: string;
  name: string;
  isSystemRole: boolean;
  status: string;
}

interface DivisionInfo {
  id: string;
  divisionCode: string;
  name: string;
  status: string;
}

interface PermissionMatrixData {
  roles: RoleInfo[];
  modules: string[];
  rows: PermissionRow[];
  moduleLabels: Record<string, string>;
  resourceLabels: Record<string, string>;
  /** Division master — source of truth for the Division Access panel (§24). */
  divisions?: DivisionInfo[];
}

const MODULE_COLORS: Record<string, string> = {
  workspace: '#0ea5e9',
  organization: '#818cf8',
  admin: '#f43f5e',
  item: '#0ea5e9',
  inventory: '#10b981',
  procurement: '#f59e0b',
  customer: '#14b8a6',
  sales: '#3b82f6',
  manufacturing: '#eab308',
  maintenance: '#06b6d4',
  finance: '#ec4899',
  hr: '#8b5cf6',
  qc: '#6366f1',
  visitor: '#14b8a6',
  notifications: '#a855f7',
  communication: '#d946ef',
  store: '#10b981',
  ai: '#8b5cf6',
  settings: '#6366f1',
};

interface ActionBadgeConfig {
  label: string;
  full: string;
  color: string;
  classPrefix: string;
}

const ACTION_CONFIG: Record<string, ActionBadgeConfig> = {
  VIEW: { label: 'V', full: 'View / Access', color: '#2563eb', classPrefix: 'granted-view' },
  CREATE: { label: 'A', full: 'Add / Create', color: '#16a34a', classPrefix: 'granted-create' },
  UPDATE: { label: 'E', full: 'Edit / Update', color: '#d97706', classPrefix: 'granted-update' },
  DELETE: { label: 'D', full: 'Delete / Remove', color: '#e11d48', classPrefix: 'granted-delete' },
  POST: { label: 'P', full: 'Post to Ledger', color: '#0d9488', classPrefix: 'granted-post' },
  APPROVE: { label: 'P', full: 'Approve / Post', color: '#7c3aed', classPrefix: 'granted-special' },
  EXPORT: { label: 'X', full: 'Export (CSV/Excel/PDF)', color: '#0284c7', classPrefix: 'granted-export' },
  PRINT: { label: 'X', full: 'Print / Export', color: '#0369a1', classPrefix: 'granted-print' },
  REVERSE: { label: 'R', full: 'Reverse Entry', color: '#9333ea', classPrefix: 'granted-reverse' },
  RESTORE: { label: 'R', full: 'Restore Entry', color: '#9333ea', classPrefix: 'granted-reverse' },
  SUBMIT: { label: 'S', full: 'Submit for Review', color: '#6366f1', classPrefix: 'granted-special' },
  EDIT: { label: 'E', full: 'Edit Configuration', color: '#d97706', classPrefix: 'granted-update' },
  MANAGE: { label: 'M', full: 'Manage / Configure', color: '#6366f1', classPrefix: 'granted-special' },
  ACTIVATE: { label: 'Ac', full: 'Activate Record', color: '#16a34a', classPrefix: 'granted-create' },
  DEACTIVATE: { label: 'Dx', full: 'Deactivate Record', color: '#dc2626', classPrefix: 'granted-delete' },
  DISCONTINUE: { label: 'Dc', full: 'Discontinue Item', color: '#be123c', classPrefix: 'granted-delete' },
  CANCEL: { label: 'C', full: 'Cancel Document', color: '#e11d48', classPrefix: 'granted-delete' },
  REJECT: { label: 'Rj', full: 'Reject Request', color: '#dc2626', classPrefix: 'granted-delete' },
  VERIFY: { label: 'Vf', full: 'Verify Completion', color: '#7c3aed', classPrefix: 'granted-special' },
  RELEASE: { label: 'Rl', full: 'Release / Issue', color: '#0d9488', classPrefix: 'granted-post' },
  COMPLETE: { label: 'Cp', full: 'Complete Task', color: '#059669', classPrefix: 'granted-create' },
  CLOSE: { label: 'Cl', full: 'Close Record', color: '#475569', classPrefix: 'granted-special' },
  ASSIGN: { label: 'As', full: 'Assign Task', color: '#6366f1', classPrefix: 'granted-special' },
  START: { label: 'St', full: 'Start Execution', color: '#16a34a', classPrefix: 'granted-create' },
  HOLD: { label: 'Hd', full: 'Place on Hold', color: '#d97706', classPrefix: 'granted-update' },
  PURGE: { label: 'Pg', full: 'Permanently Purge', color: '#991b1b', classPrefix: 'granted-delete' },
  REVERT_DELIVERY: { label: 'Rv', full: 'Revert Delivery Status', color: '#d97706', classPrefix: 'granted-update' },
  CHANGE_STATUS: { label: 'Cs', full: 'Change Status', color: '#d97706', classPrefix: 'granted-update' },
  ESTIMATE_COST: { label: 'Ec', full: 'Estimate Cost', color: '#0284c7', classPrefix: 'granted-export' },
  EXECUTE: { label: 'Ex', full: 'Execute Operation', color: '#0d9488', classPrefix: 'granted-post' },
  ISSUE: { label: 'Is', full: 'Issue Materials', color: '#d97706', classPrefix: 'granted-update' },
  RECEIPT: { label: 'Rc', full: 'Receive Production', color: '#16a34a', classPrefix: 'granted-create' },
  DUPLICATE: { label: 'Dp', full: 'Duplicate Line', color: '#6366f1', classPrefix: 'granted-special' },
  REORDER: { label: 'Ro', full: 'Reorder Sequence', color: '#6366f1', classPrefix: 'granted-special' },
  PLANNING: { label: 'Pl', full: 'Production Planning', color: '#2563eb', classPrefix: 'granted-view' },
  QUERY: { label: 'V', full: 'Run AI Query', color: '#2563eb', classPrefix: 'granted-view' },
  VOICE: { label: 'Vc', full: 'Voice Input', color: '#7c3aed', classPrefix: 'granted-special' },
  REPORT: { label: 'V', full: 'View Report', color: '#2563eb', classPrefix: 'granted-view' },
  VIEW_REPORTS: { label: 'V', full: 'View Reports', color: '#2563eb', classPrefix: 'granted-view' },
  INSPECT: { label: 'In', full: 'Inspect / QC', color: '#7c3aed', classPrefix: 'granted-special' },
  RECORD: { label: 'Rd', full: 'Record Measurement', color: '#0284c7', classPrefix: 'granted-export' },
  EVALUATE: { label: 'Ev', full: 'Evaluate Quote', color: '#6366f1', classPrefix: 'granted-special' },
  SELECT: { label: 'Sl', full: 'Select Winner', color: '#16a34a', classPrefix: 'granted-create' },
  SEND: { label: 'Sn', full: 'Send Request', color: '#0284c7', classPrefix: 'granted-export' },
  CONFIRM: { label: 'Cf', full: 'Confirm / Post Stock', color: '#0d9488', classPrefix: 'granted-post' },
  ACKNOWLEDGE: { label: 'Ak', full: 'Acknowledge Request', color: '#0284c7', classPrefix: 'granted-export' },
  CONVERT: { label: 'Cv', full: 'Convert Request', color: '#7c3aed', classPrefix: 'granted-special' },
  GM_APPROVE: { label: 'Gm', full: 'GM Final Approval', color: '#7c3aed', classPrefix: 'granted-special' },
  RUN: { label: 'Rn', full: 'Run Calculation', color: '#0d9488', classPrefix: 'granted-post' },
  OVERRIDE: { label: 'Ov', full: 'Override Limit', color: '#d97706', classPrefix: 'granted-update' },
  DISBURSE: { label: 'Db', full: 'Disburse Advance', color: '#0d9488', classPrefix: 'granted-post' },
  RECOVER: { label: 'Rv', full: 'Recover Advance', color: '#6366f1', classPrefix: 'granted-special' },
  ASSIGN_ROLES: { label: 'Ar', full: 'Assign Roles', color: '#6366f1', classPrefix: 'granted-special' },
  REMOVE_ROLES: { label: 'Rr', full: 'Remove Roles', color: '#e11d48', classPrefix: 'granted-delete' },
  ASSIGN_PERMISSIONS: { label: 'Ap', full: 'Assign Permissions', color: '#6366f1', classPrefix: 'granted-special' },
  REMOVE_PERMISSIONS: { label: 'Rp', full: 'Remove Permissions', color: '#e11d48', classPrefix: 'granted-delete' },
  MANAGE_SCOPE: { label: 'Sc', full: 'Manage Org Scope', color: '#7c3aed', classPrefix: 'granted-special' },
  SET_DEFAULT_CONTEXT: { label: 'Cx', full: 'Set Default Context', color: '#0284c7', classPrefix: 'granted-export' },
};

const LEGEND_ACTIONS: Array<{ key: string; label: string; full: string; color: string }> = [
  { key: 'VIEW', label: 'V', full: 'View / Access', color: '#2563eb' },
  { key: 'CREATE', label: 'A', full: 'Add / Create', color: '#16a34a' },
  { key: 'UPDATE', label: 'E', full: 'Edit / Update', color: '#d97706' },
  { key: 'DELETE', label: 'D', full: 'Delete / Deactivate', color: '#e11d48' },
  { key: 'POST', label: 'P', full: 'Post / Approve (Ap if both)', color: '#0d9488' },
  { key: 'EXPORT', label: 'X', full: 'Export / Print (Pr if both)', color: '#0284c7' },
  { key: 'REVERSE', label: 'R', full: 'Reverse / Restore (Rs if both)', color: '#9333ea' },
  { key: 'SUBMIT', label: 'S', full: 'Submit / Manage (M)', color: '#6366f1' },
];

const STANDARD_ACTIONS = ['VIEW', 'CREATE', 'UPDATE', 'DELETE'] as const;
const STANDARD_ACTION_SET = new Set<string>(STANDARD_ACTIONS);
const STANDARD_ALIASES: Record<string, readonly string[]> = {
  VIEW: ['REPORT', 'VIEW_REPORTS'],
  CREATE: ['SUBMIT'],
  UPDATE: ['EDIT', 'MANAGE'],
  DELETE: ['DEACTIVATE', 'DISCONTINUE'],
};

function resolveCellPermission(row: PermissionRow, action: string): PermissionCell | undefined {
  if (row.permissions[action]) return row.permissions[action];
  const aliases = STANDARD_ALIASES[action];
  if (!aliases) return undefined;
  for (const alias of aliases) {
    if (row.permissions[alias]) return row.permissions[alias];
  }
  return undefined;
}

function splitRowPermissions(row: PermissionRow): {
  standardCells: Array<{ action: string; perm: PermissionCell | undefined }>;
  extraEntries: Array<[string, PermissionCell]>;
} {
  const consumedAliases = new Set<string>();
  const standardCells = STANDARD_ACTIONS.map(action => {
    const direct = row.permissions[action];
    if (direct) return { action, perm: direct };
    const aliases = STANDARD_ALIASES[action] || [];
    for (const alias of aliases) {
      if (row.permissions[alias]) {
        consumedAliases.add(alias);
        return { action, perm: row.permissions[alias] };
      }
    }
    return { action, perm: undefined };
  });

  const extraEntries = Object.entries(row.permissions).filter(
    ([act]) => !STANDARD_ACTION_SET.has(act) && !consumedAliases.has(act),
  );

  return { standardCells, extraEntries };
}

function resolveActionBadge(actionKey: string, rowPermissions: Record<string, PermissionCell>): ActionBadgeConfig {
  if (actionKey === 'APPROVE' && rowPermissions['POST']) {
    return { label: 'Ap', full: 'Approve / Verify', color: '#7c3aed', classPrefix: 'granted-special' };
  }
  if (actionKey === 'PRINT' && rowPermissions['EXPORT']) {
    return { label: 'Pr', full: 'Print Document', color: '#0369a1', classPrefix: 'granted-print' };
  }
  if (actionKey === 'RESTORE' && rowPermissions['REVERSE']) {
    return { label: 'Rs', full: 'Restore Entry', color: '#9333ea', classPrefix: 'granted-reverse' };
  }
  return ACTION_CONFIG[actionKey] || {
    label: actionKey.slice(0, 2),
    full: actionKey,
    color: '#7c3aed',
    classPrefix: 'granted-special',
  };
}

type ChangeMap = Map<string, boolean>;

interface MatrixResourceRowProps {
  row: PermissionRow;
  roles: RoleInfo[];
  divisions?: DivisionInfo[];
  showModuleHeader: boolean;
  isCollapsed: boolean;
  isExpandedDivision: boolean;
  moduleColor: string;
  moduleLabel: string;
  moduleCount: number;
  canUpdateMatrix: boolean;
  localChanges: ChangeMap;
  divisionChanges: Map<string, string[] | null>;
  token: ReturnType<typeof theme.useToken>['token'];
  onToggleModule: (module: string) => void;
  onTogglePermission: (roleId: string, permissionId: string, originalValue: boolean) => void;
  onToggleDivisionRow: (row: PermissionRow) => void;
  onSetDivisionScope: (
    roleId: string,
    permissionId: string,
    original: string[] | null | undefined,
    next: string[] | null,
  ) => void;
}

/**
 * Memoized matrix resource row: only re-renders when a toggle/scope change affects
 * this row's own permissions across roles, keeping 180x13 matrix updates instantaneous.
 */
const MatrixResourceRow: React.FC<MatrixResourceRowProps> = memo(
  ({
    row,
    roles,
    divisions,
    showModuleHeader,
    isCollapsed,
    isExpandedDivision,
    moduleColor,
    moduleLabel,
    moduleCount,
    canUpdateMatrix,
    localChanges,
    divisionChanges,
    token,
    onToggleModule,
    onTogglePermission,
    onToggleDivisionRow,
    onSetDivisionScope,
  }) => {
    const { standardCells, extraEntries } = useMemo(() => splitRowPermissions(row), [row]);
    const divisionPermissions = useMemo(() => {
      if (!isExpandedDivision) return [];
      const seen = new Set<string>();
      const list: PermissionCell[] = [];
      for (const cell of Object.values(row.permissions)) {
        if (seen.has(cell.permissionId)) continue;
        seen.add(cell.permissionId);
        list.push(cell);
      }
      return list;
    }, [isExpandedDivision, row.permissions]);

    const permCount = Object.keys(row.permissions).length;

    return (
      <>
        {showModuleHeader && (
          <tr className="matrix-module-row">
            <td
              colSpan={roles.length + 1}
              onClick={() => onToggleModule(row.module)}
              style={{ cursor: 'pointer' }}
            >
              <Space size={8}>
                <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                  {isCollapsed
                    ? <RightOutlined style={{ fontSize: 10, color: token.colorPrimary }} />
                    : <DownOutlined style={{ fontSize: 10, color: token.colorPrimary }} />}
                </span>
                <span
                  style={{
                    display: 'inline-block',
                    width: 10,
                    height: 10,
                    borderRadius: 3,
                    background: moduleColor,
                  }}
                />
                <span style={{ color: moduleColor }}>
                  {moduleLabel}
                </span>
                <Badge
                  count={moduleCount}
                  style={{ backgroundColor: token.colorPrimary, fontSize: 11 }}
                />
              </Space>
            </td>
          </tr>
        )}

        {!isCollapsed && (
          <tr>
            {/* Sticky Left Resource Column */}
            <td className="matrix-sticky-col">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span>{row.resourceName}</span>
                <Space size={4}>
                  <Button
                    size="small"
                    type="text"
                    title="Division Access — restrict which divisions each role may use this permission in"
                    data-testid={`division-access-toggle-${row.module}-${row.resource}`}
                    aria-label={`Division Access for ${row.resourceName}`}
                    icon={
                      <ApartmentOutlined
                        style={{
                          color: isExpandedDivision
                            ? token.colorPrimary
                            : token.colorTextTertiary,
                        }}
                      />
                    }
                    onClick={() => onToggleDivisionRow(row)}
                  />
                  <InfoCircleOutlined
                    title={`Resource code: ${row.resource} (${permCount} controls)`}
                    style={{ color: token.colorTextTertiary, fontSize: 12 }}
                  />
                </Space>
              </div>
            </td>

            {/* Role Permission Matrix Cells */}
            {roles.map(role => (
              <td key={role.id} className="matrix-cell-td">
                <div className="matrix-btn-group">
                  {standardCells.map(({ action, perm }) => {
                    const config = ACTION_CONFIG[action];

                    if (!perm) {
                      return (
                        <span
                          key={action}
                          title={`${config.full} not configured for this resource`}
                          style={{
                            width: 27,
                            height: 24,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: 11,
                            color: token.colorTextQuaternary,
                          }}
                        >
                          -
                        </span>
                      );
                    }

                    const originalVal = perm.roleGranted[role.id] || false;
                    const changeKey = `${role.id}:${perm.permissionId}`;
                    const hasPendingChange = localChanges.has(changeKey);
                    const currentVal = hasPendingChange ? localChanges.get(changeKey)! : originalVal;

                    return (
                      <button
                        key={action}
                        type="button"
                        disabled={!canUpdateMatrix}
                        title={`${config.full}: ${currentVal ? 'GRANTED' : 'REVOKED'}\n${perm.permissionCode}\nRole: ${role.name}${hasPendingChange ? ' (Unsaved Change)' : ''}`}
                        className={`matrix-act-btn ${
                          currentVal ? config.classPrefix : 'ungranted'
                        } ${hasPendingChange ? 'has-pending-change' : ''}`}
                        onClick={() => onTogglePermission(role.id, perm.permissionId, originalVal)}
                      >
                        {config.label}
                      </button>
                    );
                  })}

                  {/* Extra & Workflow Actions (Approve, Post, Export, Print, Reverse, Restore, Deactivate, etc.) */}
                  {extraEntries.map(([act, perm]) => {
                    const config = resolveActionBadge(act, row.permissions);
                    const originalVal = perm.roleGranted[role.id] || false;
                    const changeKey = `${role.id}:${perm.permissionId}`;
                    const hasPendingChange = localChanges.has(changeKey);
                    const currentVal = hasPendingChange ? localChanges.get(changeKey)! : originalVal;

                    return (
                      <button
                        key={act}
                        type="button"
                        disabled={!canUpdateMatrix}
                        title={`${config.full}: ${currentVal ? 'GRANTED' : 'REVOKED'}\n${perm.permissionCode}\nRole: ${role.name}${hasPendingChange ? ' (Unsaved Change)' : ''}`}
                        className={`matrix-act-btn ${
                          currentVal ? config.classPrefix : 'ungranted'
                        } ${hasPendingChange ? 'has-pending-change' : ''}`}
                        onClick={() => onTogglePermission(role.id, perm.permissionId, originalVal)}
                      >
                        {config.label}
                      </button>
                    );
                  })}
                </div>
              </td>
            ))}
          </tr>
        )}

        {/* Expandable Division Access panel */}
        {!isCollapsed && isExpandedDivision && (
          <tr
            className="matrix-division-row"
            data-testid={`division-access-row-${row.module}-${row.resource}`}
          >
            <td colSpan={roles.length + 1}>
              <div
                style={{
                  padding: '10px 14px',
                  background: token.colorFillAlter,
                  borderTop: `1px dashed ${token.colorBorder}`,
                  borderBottom: `1px dashed ${token.colorBorder}`,
                }}
              >
                <Space direction="vertical" size={10} style={{ width: '100%' }}>
                  <Space size={8} wrap>
                    <ApartmentOutlined style={{ color: token.colorPrimary }} />
                    <Text strong>Division Access</Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      Empty = no restriction for that grant (every division the user&apos;s own
                      organization scope allows). Selecting divisions limits the grant to exactly
                      those; a user always receives the intersection of their own scope and this
                      setting.
                    </Text>
                  </Space>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
                      gap: 12,
                    }}
                  >
                    {roles.map(role => (
                      <div
                        key={role.id}
                        style={{
                          border: `1px solid ${token.colorBorderSecondary}`,
                          borderRadius: 10,
                          padding: 10,
                          background: token.colorBgContainer,
                        }}
                      >
                        <Space size={6} style={{ marginBottom: 8 }} wrap>
                          <Tag color={role.isSystemRole ? 'gold' : 'blue'} style={{ margin: 0 }}>
                            {role.roleCode}
                          </Tag>
                          <Text style={{ fontSize: 12 }}>{role.name}</Text>
                        </Space>

                        <Space direction="vertical" size={6} style={{ width: '100%' }}>
                          {divisionPermissions.map(perm => {
                            const original = perm.roleDivisionScopes?.[role.id] ?? null;
                            const changeKey = `${role.id}:${perm.permissionId}`;
                            const dirty = divisionChanges.has(changeKey);
                            const current = dirty ? divisionChanges.get(changeKey)! : original;
                            const originalGrant = perm.roleGranted[role.id] || false;
                            const granted = localChanges.has(changeKey)
                              ? localChanges.get(changeKey)!
                              : originalGrant;

                            return (
                              <div
                                key={perm.permissionId}
                                style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                              >
                                <span
                                  title={perm.permissionCode}
                                  style={{
                                    width: 132,
                                    flexShrink: 0,
                                    fontSize: 11,
                                    color: granted ? token.colorText : token.colorTextTertiary,
                                    textDecoration: granted ? 'none' : 'line-through',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {perm.permissionCode}
                                </span>
                                <DivisionSelect
                                  mode="multiple"
                                  size="small"
                                  style={{ flex: 1, minWidth: 0 }}
                                  value={current}
                                  divisions={divisions ?? null}
                                  disabled={!granted || !canUpdateMatrix}
                                  allowClear
                                  placeholder="All divisions"
                                  onChange={(v: any) =>
                                    onSetDivisionScope(
                                      role.id,
                                      perm.permissionId,
                                      original,
                                      Array.isArray(v) && v.length > 0 ? (v as string[]) : null,
                                    )
                                  }
                                />
                                {dirty && (
                                  <Tag color="orange" style={{ margin: 0 }}>
                                    new
                                  </Tag>
                                )}
                              </div>
                            );
                          })}
                        </Space>
                      </div>
                    ))}
                  </div>
                </Space>
              </div>
            </td>
          </tr>
        )}
      </>
    );
  },
  (prev, next) => {
    if (
      prev.row !== next.row ||
      prev.roles !== next.roles ||
      prev.divisions !== next.divisions ||
      prev.showModuleHeader !== next.showModuleHeader ||
      prev.isCollapsed !== next.isCollapsed ||
      prev.isExpandedDivision !== next.isExpandedDivision ||
      prev.moduleColor !== next.moduleColor ||
      prev.moduleLabel !== next.moduleLabel ||
      prev.moduleCount !== next.moduleCount ||
      prev.canUpdateMatrix !== next.canUpdateMatrix ||
      prev.token !== next.token
    ) {
      return false;
    }

    if (prev.localChanges !== next.localChanges) {
      const cells = Object.values(next.row.permissions);
      for (const cell of cells) {
        for (const role of next.roles) {
          const key = `${role.id}:${cell.permissionId}`;
          if (prev.localChanges.get(key) !== next.localChanges.get(key)) {
            return false;
          }
        }
      }
    }

    if (
      (prev.isExpandedDivision || next.isExpandedDivision) &&
      prev.divisionChanges !== next.divisionChanges
    ) {
      const cells = Object.values(next.row.permissions);
      for (const cell of cells) {
        for (const role of next.roles) {
          const key = `${role.id}:${cell.permissionId}`;
          if (prev.divisionChanges.get(key) !== next.divisionChanges.get(key)) {
            return false;
          }
        }
      }
    }

    return true;
  },
);

MatrixResourceRow.displayName = 'MatrixResourceRow';

const PermissionMatrix: React.FC = () => {
  const app = AntApp.useApp();
  const message = app?.message || staticMessage;
  const { token } = theme.useToken();
  const { can } = usePermission();
  const canUpdateMatrix = can('admin.matrix.update');
  const canExportMatrix = can('admin.matrix.export');
  const [matrix, setMatrix] = useState<PermissionMatrixData | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [filterModule, setFilterModule] = useState<string | undefined>();
  const [localChanges, setLocalChanges] = useState<ChangeMap>(new Map());
  const [collapsedModules, setCollapsedModules] = useState<Set<string>>(new Set());
  const [exportLoading, setExportLoading] = useState(false);

  // Prompt #16 §24 — expandable "Division Access" panel per resource row.
  const [expandedDivisionRows, setExpandedDivisionRows] = useState<Set<string>>(new Set());
  /**
   * Pending division-scope edits. Key `${roleId}:${permissionId}`.
   * Value `null` = unrestricted (no restriction rows). Value `string[]` =
   * restrict to exactly those divisions. Missing key = untouched.
   */
  const [divisionChanges, setDivisionChanges] = useState<Map<string, string[] | null>>(new Map());

  // Animated SaveResultDialog state
  const [saveDialogVisible, setSaveDialogVisible] = useState(false);
  const [saveDialogPhase, setSaveDialogPhase] = useState<SaveResultPhase>('loading');
  const [saveDialogResult, setSaveDialogResult] = useState<SaveResultData | null>(null);
  const [saveDialogError, setSaveDialogError] = useState<string | undefined>(undefined);
  const [saveDialogSuccessTitle, setSaveDialogSuccessTitle] = useState<string>('Matrix Saved Successfully');
  const [saveDialogLoadingTitle, setSaveDialogLoadingTitle] = useState<string>('Saving Permissions Matrix...');
  const [saveDialogLoadingHint, setSaveDialogLoadingHint] = useState<string>('Updating role-permission authorization matrix across all ERP modules...');
  const [saveDialogRetry, setSaveDialogRetry] = useState<(() => void) | undefined>(undefined);

  const fetchMatrix = useCallback(async () => {
    setLoading(true);
    try {
      const response = await apiService.get<{ data: PermissionMatrixData }>('/admin/permissions-matrix');
      const data = response.data;
      const alreadyHasInbox = data.rows.some(
        (r) =>
          r.module === 'qc' &&
          (r.resource === 'inspection_inbox' ||
            Object.values(r.permissions).some((p) => p.permissionCode === QC_INBOX_PERMISSION_KEY)),
      );
      if (!alreadyHasInbox) {
        const overrides = loadQcInboxRoleOverrides();
        const roleGranted: Record<string, boolean> = {};
        for (const role of data.roles) {
          if (role.id in overrides) {
            roleGranted[role.id] = Boolean(overrides[role.id]);
          } else if (role.roleCode in overrides) {
            roleGranted[role.id] = Boolean(overrides[role.roleCode]);
          } else {
            roleGranted[role.id] = isDefaultQcInboxRole(role.name) || isDefaultQcInboxRole(role.roleCode);
          }
        }
        const inboxRow: PermissionRow = {
          module: 'qc',
          resource: 'inspection_inbox',
          resourceName: 'Review QC Inspection Inbox',
          permissions: {
            VIEW: {
              permissionId: QC_INBOX_SYNTHETIC_PERM_ID,
              permissionCode: QC_INBOX_PERMISSION_KEY,
              roleGranted,
            },
          },
        };
        const lastQcIdx = data.rows.reduce((acc, r, idx) => (r.module === 'qc' ? idx : acc), -1);
        const nextRows = [...data.rows];
        if (lastQcIdx >= 0) {
          nextRows.splice(lastQcIdx + 1, 0, inboxRow);
        } else {
          nextRows.push(inboxRow);
        }
        setMatrix({
          ...data,
          rows: nextRows,
          resourceLabels: {
            ...data.resourceLabels,
            inspection_inbox: 'Review QC Inspection Inbox',
          },
        });
      } else {
        setMatrix(data);
      }
      setLocalChanges(new Map());
      setDivisionChanges(new Map());
    } catch (error) {
      message.error('Failed to load permission matrix');
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { fetchMatrix(); }, [fetchMatrix]);

  const filteredRows = useMemo(() => {
    if (!matrix) return [];
    let rows = matrix.rows;
    if (filterModule) {
      rows = rows.filter(r => r.module === filterModule);
    }
    if (search) {
      const lower = search.toLowerCase();
      rows = rows.filter(r =>
        r.resourceName.toLowerCase().includes(lower) ||
        r.resource.toLowerCase().includes(lower) ||
        r.module.toLowerCase().includes(lower) ||
        Object.values(r.permissions).some(p => p.permissionCode.toLowerCase().includes(lower))
      );
    }
    return rows;
  }, [matrix, search, filterModule]);

  const changeKey = useCallback((roleId: string, permissionId: string) => `${roleId}:${permissionId}`, []);

  const isGranted = useCallback((roleId: string, permissionId: string, originalRoleGranted: boolean): boolean => {
    const key = changeKey(roleId, permissionId);
    if (localChanges.has(key)) {
      return localChanges.get(key)!;
    }
    return originalRoleGranted;
  }, [localChanges, changeKey]);

  const togglePermission = useCallback((roleId: string, permissionId: string, originalValue: boolean) => {
    if (!canUpdateMatrix) return;
    const key = `${roleId}:${permissionId}`;
    setLocalChanges(prev => {
      const currentlyGranted = prev.has(key) ? prev.get(key)! : originalValue;
      const nextVal = !currentlyGranted;
      const next = new Map(prev);
      if (nextVal === originalValue) {
        // Reverted back to initial state
        next.delete(key);
      } else {
        next.set(key, nextVal);
      }
      return next;
    });
  }, [canUpdateMatrix]);

  const hasChanges = localChanges.size > 0 || divisionChanges.size > 0;

  const toggleDivisionAccessRow = useCallback((row: PermissionRow) => {
    const key = `${row.module}:${row.resource}`;
    setExpandedDivisionRows(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  /** `null` = unrestricted; an emptied selection is stored as `null` (§27). */
  const setDivisionScope = useCallback(
    (
      roleId: string,
      permissionId: string,
      original: string[] | null | undefined,
      next: string[] | null,
    ) => {
      const key = changeKey(roleId, permissionId);
      const before: string[] | null = original ?? null;
      const clean: string[] | null = next && next.length > 0 ? next : null;
      const same =
        (before === null && clean === null) ||
        (before !== null &&
          clean !== null &&
          before.length === clean.length &&
          before.every((id, i) => id === clean[i]));
      setDivisionChanges(prev => {
        const map = new Map(prev);
        if (same) map.delete(key);
        else map.set(key, clean);
        return map;
      });
    },
    [changeKey],
  );

  const toggleModule = useCallback((module: string) => {
    setCollapsedModules(prev => {
      const next = new Set(prev);
      if (next.has(module)) next.delete(module);
      else next.add(module);
      return next;
    });
  }, []);

  const toggleAllModules = useCallback(() => {
    if (!matrix) return;
    setCollapsedModules(prev => {
      if (prev.size === matrix.modules.length) return new Set<string>();
      return new Set(matrix.modules);
    });
  }, [matrix]);

  // Save All Changes with Animated SaveResultDialog
  const handleSave = useCallback(async () => {
    if (!matrix || (localChanges.size === 0 && divisionChanges.size === 0)) return;
    try {
      setSaving(true);
      setSaveDialogLoadingTitle('Saving Permissions Matrix...');
      setSaveDialogLoadingHint(
        `Applying ${localChanges.size} permission toggle(s) and ${divisionChanges.size} division scope change(s)...`,
      );
      setSaveDialogPhase('loading');
      setSaveDialogVisible(true);
      setSaveDialogRetry(() => () => void handleSave());

      // permissionId → cell, so a division-only edit can carry the correct
      // `granted` value without forcing the admin to toggle anything.
      const cellByPermissionId = new Map<string, PermissionCell>();
      for (const row of matrix.rows) {
        for (const cell of Object.values(row.permissions)) {
          cellByPermissionId.set(cell.permissionId, cell);
        }
      }

      type TogglePayload = { permissionId: string; granted: boolean; divisionIds?: string[] | null };
      const rolePermMap = new Map<string, TogglePayload[]>();

      const pushOrMerge = (
        roleId: string,
        permissionId: string,
        granted: boolean,
        divisionIds: string[] | null | undefined,
      ) => {
        const list = rolePermMap.get(roleId) || [];
        const existing = list.find(p => p.permissionId === permissionId);
        if (existing) {
          existing.granted = granted;
          if (divisionIds !== undefined) existing.divisionIds = divisionIds;
        } else {
          const entry: TogglePayload = { permissionId, granted };
          if (divisionIds !== undefined) entry.divisionIds = divisionIds;
          list.push(entry);
        }
        rolePermMap.set(roleId, list);
      };

      const nextInboxOverrides = { ...loadQcInboxRoleOverrides() };
      let inboxOverridesChanged = false;
      const affectedRoleIds = new Set<string>();

      for (const [key, granted] of localChanges.entries()) {
        const [roleId, permissionId] = key.split(':');
        affectedRoleIds.add(roleId);
        if (permissionId === QC_INBOX_SYNTHETIC_PERM_ID) {
          nextInboxOverrides[roleId] = granted;
          const roleObj = matrix.roles.find((r) => r.id === roleId);
          if (roleObj?.roleCode) nextInboxOverrides[roleObj.roleCode] = granted;
          inboxOverridesChanged = true;
          continue;
        }
        // Only include `divisionIds` when it was actually edited — omitting the
        // field entirely is what tells the backend "leave scope untouched".
        const divisionIds = divisionChanges.has(key) ? divisionChanges.get(key)! : undefined;
        pushOrMerge(roleId, permissionId, granted, divisionIds);
      }

      // Division-only edits (the grant itself did not change).
      for (const [key, divisionIds] of divisionChanges.entries()) {
        if (localChanges.has(key)) continue;
        const [roleId, permissionId] = key.split(':');
        if (permissionId === QC_INBOX_SYNTHETIC_PERM_ID) continue;
        affectedRoleIds.add(roleId);
        const cell = cellByPermissionId.get(permissionId);
        pushOrMerge(roleId, permissionId, cell ? cell.roleGranted[roleId] || false : false, divisionIds);
      }

      if (inboxOverridesChanged) {
        saveQcInboxRoleOverrides(nextInboxOverrides);
      }

      const roleUpdates = Array.from(rolePermMap.entries()).map(([roleId, permissions]) => ({
        roleId,
        permissions,
      }));

      if (roleUpdates.length > 0) {
        await apiService.put('/admin/permissions-matrix', { roles: roleUpdates });
      }

      const affectedRoles = matrix.roles.filter(r => rolePermMap.has(r.id) || affectedRoleIds.has(r.id));
      const totalToggles = localChanges.size + divisionChanges.size;

      setSaveDialogSuccessTitle('Matrix Updated Successfully');
      setSaveDialogResult({
        title: 'Authorization Matrix Synchronized',
        message: `Successfully synchronized ${totalToggles} update(s) across ${affectedRoles.length} role(s).`,
        userName: `${affectedRoles.length} Roles Configured`,
        userEmail: `${totalToggles} Granular Rights Assigned`,
        tags: affectedRoles.map(r => ({ label: r.roleCode, color: r.isSystemRole ? 'gold' : 'blue' })),
      });
      setSaveDialogPhase('success');

      await fetchMatrix();
    } catch (error: any) {
      setSaveDialogError(error?.response?.data?.message || 'Failed to save permissions matrix');
      setSaveDialogPhase('error');
    } finally {
      setSaving(false);
    }
  }, [matrix, localChanges, divisionChanges, fetchMatrix]);

  // Bulk column actions: Toggle all permissions for an action in a role column
  const handleToggleColumnAction = useCallback((roleId: string, action: string, value: boolean) => {
    if (!matrix || !canUpdateMatrix) return;
    const targetRows = (search || filterModule) ? filteredRows : matrix.rows;
    setLocalChanges(prev => {
      const next = new Map(prev);
      for (const row of targetRows) {
        const perm = resolveCellPermission(row, action);
        if (perm) {
          const original = perm.roleGranted[roleId] || false;
          const key = changeKey(roleId, perm.permissionId);
          if (value === original) {
            next.delete(key);
          } else {
            next.set(key, value);
          }
        }
      }
      return next;
    });
  }, [matrix, canUpdateMatrix, search, filterModule, filteredRows, changeKey]);

  // Bulk Grant All in Column
  const handleGrantAllInRole = useCallback((roleId: string) => {
    if (!matrix || !canUpdateMatrix) return;
    const targetRows = (search || filterModule) ? filteredRows : matrix.rows;
    setLocalChanges(prev => {
      const next = new Map(prev);
      for (const row of targetRows) {
        for (const cell of Object.values(row.permissions)) {
          const original = cell.roleGranted[roleId] || false;
          const key = changeKey(roleId, cell.permissionId);
          if (true === original) {
            next.delete(key);
          } else {
            next.set(key, true);
          }
        }
      }
      return next;
    });
  }, [matrix, canUpdateMatrix, search, filterModule, filteredRows, changeKey]);

  // Bulk Revoke All in Column
  const handleRevokeAllInRole = useCallback((roleId: string) => {
    if (!matrix || !canUpdateMatrix) return;
    const targetRows = (search || filterModule) ? filteredRows : matrix.rows;
    setLocalChanges(prev => {
      const next = new Map(prev);
      for (const row of targetRows) {
        for (const cell of Object.values(row.permissions)) {
          const original = cell.roleGranted[roleId] || false;
          const key = changeKey(roleId, cell.permissionId);
          if (false === original) {
            next.delete(key);
          } else {
            next.set(key, false);
          }
        }
      }
      return next;
    });
  }, [matrix, canUpdateMatrix, search, filterModule, filteredRows, changeKey]);

  // Export Matrix to PDF
  const handleExportPdf = async () => {
    if (!matrix) return;
    try {
      setExportLoading(true);
      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      doc.setFontSize(16);
      doc.setTextColor(30, 41, 59);
      doc.text('PWI ERP — Roles & Permissions Matrix (2027 Model)', 40, 42);

      doc.setFontSize(9);
      doc.setTextColor(100, 116, 139);
      doc.text(`Generated: ${new Date().toLocaleString()} | Modules: ${matrix.modules.length} | Protected Rows: ${filteredRows.length}`, 40, 58);

      const tableHead = [['Module', 'Page / Resource', ...matrix.roles.map(r => r.name)]];
      const tableBody = filteredRows.map(row => {
        const roleCells = matrix.roles.map(r => {
          const activeActions: string[] = [];
          for (const [actionName, cell] of Object.entries(row.permissions)) {
            if (isGranted(r.id, cell.permissionId, cell.roleGranted[r.id])) {
              activeActions.push(ACTION_CONFIG[actionName]?.label || actionName[0]);
            }
          }
          return activeActions.join(' ') || '-';
        });
        return [row.module.toUpperCase(), row.resourceName, ...roleCells];
      });

      autoTable(doc, {
        head: tableHead,
        body: tableBody,
        startY: 75,
        styles: { fontSize: 8, cellPadding: 4 },
        headStyles: { fillColor: [79, 70, 229], textColor: [255, 255, 255], fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });

      doc.save(`permissions-matrix-2027-${new Date().toISOString().slice(0, 10)}.pdf`);
      message.success('Permissions matrix exported to PDF successfully');
    } catch (err) {
      message.error('Failed to export PDF');
    } finally {
      setExportLoading(false);
    }
  };

  // Export Matrix to Excel / CSV
  const handleExportCsv = async () => {
    if (!matrix) return;
    try {
      setExportLoading(true);
      const headers = ['Module', 'Resource Name', 'Resource Code', ...matrix.roles.map(r => `"${r.name} (${r.roleCode})"`)];
      const rows = filteredRows.map(row => {
        const roleCols = matrix.roles.map(r => {
          const activeList: string[] = [];
          for (const [act, cell] of Object.entries(row.permissions)) {
            if (isGranted(r.id, cell.permissionId, cell.roleGranted[r.id])) {
              activeList.push(act);
            }
          }
          return `"${activeList.join(', ') || 'NONE'}"`;
        });
        return [`"${row.module}"`, `"${row.resourceName}"`, `"${row.resource}"`, ...roleCols];
      });

      const csvContent = '\uFEFF' + [headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `permissions-matrix-2027-${new Date().toISOString().slice(0, 10)}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      message.success('Permissions matrix CSV exported successfully');
    } catch (err) {
      message.error('Failed to export CSV');
    } finally {
      setExportLoading(false);
    }
  };

  // Discard all unsaved changes
  const handleDiscardChanges = useCallback(() => {
    setLocalChanges(new Map());
    setDivisionChanges(new Map());
    message.info('All unsaved changes have been discarded.');
  }, [message]);

  // Counts for 4 Crystal KPI Cards
  const totalMatrixPerms = useMemo(() => {
    if (!matrix) return 0;
    const set = new Set<string>();
    for (const r of matrix.rows) {
      for (const cell of Object.values(r.permissions)) {
        set.add(cell.permissionId);
      }
    }
    return set.size;
  }, [matrix]);

  const rolesCount = matrix?.roles?.length || 0;
  const protectedRowsCount = matrix?.rows?.length || 0;
  const pendingChangesCount = localChanges.size + divisionChanges.size;

  // Count of rows per module within filtered rows (avoids O(N^2) filtering inside JSX loop)
  const moduleCountsMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of filteredRows) {
      map.set(r.module, (map.get(r.module) || 0) + 1);
    }
    return map;
  }, [filteredRows]);

  const exportMenuItems: MenuProps['items'] = [
    {
      key: 'pdf',
      icon: <FilePdfOutlined style={{ color: '#ef4444', fontSize: 16 }} />,
      label: 'Export Matrix as PDF Document',
      onClick: handleExportPdf,
    },
    {
      key: 'csv',
      icon: <FileExcelOutlined style={{ color: '#10b981', fontSize: 16 }} />,
      label: 'Export Matrix as Excel / CSV',
      onClick: handleExportCsv,
    },
  ];

  // Header Extra Actions
  const headerExtra = (
    <Space size={8} wrap>
      {canUpdateMatrix && (
        <Popconfirm
          title="Save all permission changes?"
          description={`This will immediately apply ${pendingChangesCount} permission update(s).`}
          onConfirm={handleSave}
          okButtonProps={{ loading: saving }}
          okText="Save Now"
          disabled={!hasChanges}
        >
          <Button
            type="primary"
            icon={<SaveOutlined />}
            disabled={!hasChanges}
            loading={saving}
            style={{
              background: hasChanges ? 'linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%)' : undefined,
              border: 'none',
              boxShadow: hasChanges ? '0 4px 12px rgba(79, 70, 229, 0.4)' : undefined,
            }}
          >
            Save Changes {hasChanges && `(${pendingChangesCount})`}
          </Button>
        </Popconfirm>
      )}

      {canUpdateMatrix && hasChanges && (
        <Button icon={<UndoOutlined />} onClick={handleDiscardChanges} danger>
          Discard ({pendingChangesCount})
        </Button>
      )}

      {canExportMatrix && (
        <Dropdown menu={{ items: exportMenuItems }} placement="bottomRight">
          <Button icon={<DownloadOutlined />} loading={exportLoading}>
            Export Matrix
          </Button>
        </Dropdown>
      )}

      <Button
        icon={<ReloadOutlined />}
        onClick={fetchMatrix}
        loading={loading}
      >
        Refresh
      </Button>

      {matrix && (
        <Button
          icon={collapsedModules.size === matrix.modules.length ? <ExpandOutlined /> : <CompressOutlined />}
          onClick={toggleAllModules}
        >
          {collapsedModules.size === matrix.modules.length ? 'Expand All' : 'Collapse All'}
        </Button>
      )}
    </Space>
  );

  if (!matrix && loading) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: 480 }}>
        <Spin size="large" />
        <Text style={{ marginTop: 16, color: '#6366f1', fontWeight: 600 }}>Loading 2027 RBAC Permissions Matrix...</Text>
      </div>
    );
  }

  return (
    <div className="permission-matrix-container">
      {/* Registers Page Title and Actions into Shared Application Main Header */}
      <PageHeader
        icon={<SafetyCertificateOutlined style={{ color: '#4f46e5' }} />}
        title="Roles & Permissions"
        subtitle="2027 Model • Granular Access Matrix & Multi-Role Authorization Control"
        extra={headerExtra}
      />

      {/* 4 Crystal KPI Cards */}
      <Row gutter={[16, 16]} className="matrix-kpi-row">
        <Col xs={24} sm={12} lg={6}>
          <div className="matrix-crystal-card">
            <div className="matrix-card-content">
              <div className="matrix-card-info">
                <span className="matrix-card-title">Matrix Controls</span>
                <span className="matrix-card-value">{totalMatrixPerms}</span>
                <span className="matrix-card-badge" style={{ color: '#7c3aed' }}>
                  <Badge status="processing" /> 2027 Model RBAC Matrix
                </span>
              </div>
              <div className="matrix-card-icon icon-gradient-purple">
                <KeyOutlined />
              </div>
            </div>
          </div>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <div className="matrix-crystal-card">
            <div className="matrix-card-content">
              <div className="matrix-card-info">
                <span className="matrix-card-title">Active Roles</span>
                <span className="matrix-card-value" style={{ color: '#4f46e5' }}>{rolesCount}</span>
                <span className="matrix-card-badge" style={{ color: '#4f46e5' }}>
                  <CrownOutlined /> Enterprise RBAC Matrix
                </span>
              </div>
              <div className="matrix-card-icon icon-gradient-primary">
                <SafetyCertificateOutlined />
              </div>
            </div>
          </div>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <div className="matrix-crystal-card">
            <div className="matrix-card-content">
              <div className="matrix-card-info">
                <span className="matrix-card-title">Pages & Resources</span>
                <span className="matrix-card-value" style={{ color: '#059669' }}>{protectedRowsCount}</span>
                <span className="matrix-card-badge" style={{ color: '#059669' }}>
                  <CheckCircleOutlined /> 100% Coverage Configured
                </span>
              </div>
              <div className="matrix-card-icon icon-gradient-success">
                <ApartmentOutlined />
              </div>
            </div>
          </div>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <div className="matrix-crystal-card">
            <div className="matrix-card-content">
              <div className="matrix-card-info">
                <span className="matrix-card-title">Unsaved Changes</span>
                <span className="matrix-card-value" style={{ color: pendingChangesCount > 0 ? '#d97706' : '#64748b' }}>
                  {pendingChangesCount}
                </span>
                <span className="matrix-card-badge" style={{ color: pendingChangesCount > 0 ? '#d97706' : '#64748b' }}>
                  {pendingChangesCount > 0 ? (
                    <>
                      <span className="matrix-save-dock-pulse" style={{ display: 'inline-block', marginRight: 4 }} />
                      Pending Save Action Required
                    </>
                  ) : (
                    <>
                      <CheckOutlined /> All Roles Synchronized
                    </>
                  )}
                </span>
              </div>
              <div className="matrix-card-icon icon-gradient-warning">
                <EditOutlined />
              </div>
            </div>
          </div>
        </Col>
      </Row>

      {/* Main Table Card */}
      <Card
        style={{
          borderRadius: 16,
        }}
        title={
          <Space>
            <KeyOutlined style={{ color: '#4f46e5' }} />
            <span>Authorization Matrix & Granular Policy</span>
            <span className="matrix-model-badge">2027 Model</span>
          </Space>
        }
      >
        <Row style={{ marginBottom: 16 }} justify="space-between" align="middle" gutter={[12, 12]}>
          <Col xs={24} sm={16} md={12}>
            <Space style={{ width: '100%' }} wrap>
              <Input
                placeholder="Search modules, resources, permissions..."
                prefix={<SearchOutlined />}
                value={search}
                onChange={e => setSearch(e.target.value)}
                style={{ width: 300 }}
                allowClear
              />
              <Select
                placeholder="All Modules"
                value={filterModule}
                onChange={setFilterModule}
                allowClear
                style={{ width: 180 }}
              >
                {matrix?.modules?.map(mod => (
                  <Select.Option key={mod} value={mod}>
                    {matrix.moduleLabels[mod] || mod}
                  </Select.Option>
                ))}
              </Select>
            </Space>
          </Col>
          <Col xs={24} sm={8} md={12} style={{ textAlign: 'right' }}>
            <Text type="secondary" style={{ fontSize: 13 }}>
              Showing {filteredRows.length} of {matrix?.rows?.length || 0} protected system resources
            </Text>
          </Col>
        </Row>

        {/* STICKY Table Architecture (Fixed Headers on Vertical Scroll, Fixed Resource Column on Horizontal Scroll) */}
        <div className="matrix-scroll-wrapper" data-testid="matrix-scroll-wrapper">
          <table className="matrix-table">
            <thead>
              <tr>
                {/* Top-Left Corner: Permanently fixed at top:0 left:0 */}
                <th className="matrix-corner-th">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Space size={6}>
                      <ApartmentOutlined style={{ color: token.colorPrimary }} />
                      <span style={{ fontWeight: 700, fontSize: 13, color: token.colorTextHeading }}>Module / Resource</span>
                    </Space>
                    <Tooltip title="Fixed sticky column on scroll">
                      <LockOutlined style={{ color: token.colorTextTertiary, fontSize: 11 }} />
                    </Tooltip>
                  </div>
                </th>

                {/* Role Column Headers: Permanently sticky at top:0 */}
                {matrix?.roles?.map(role => (
                  <th key={role.id}>
                    <div className="matrix-th-role-card">
                      <div className="matrix-th-role-title">{role.name}</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <Tag
                          color={role.isSystemRole ? 'gold' : 'blue'}
                          style={{ fontSize: 10, lineHeight: '14px', padding: '0 4px', margin: 0, fontWeight: 600 }}
                        >
                          {role.isSystemRole ? 'System' : 'Custom'}
                        </Tag>
                        {canUpdateMatrix && (
                          <Dropdown
                            menu={{
                              items: [
                                {
                                  key: 'grant-all',
                                  label: 'Grant All Permissions in Column',
                                  icon: <CheckCircleOutlined style={{ color: '#16a34a' }} />,
                                  onClick: () => handleGrantAllInRole(role.id),
                                },
                                {
                                  key: 'revoke-all',
                                  label: 'Revoke All Permissions in Column',
                                  icon: <CloseCircleOutlined style={{ color: '#e11d48' }} />,
                                  onClick: () => handleRevokeAllInRole(role.id),
                                },
                              ],
                            }}
                            trigger={['click']}
                          >
                            <Button type="text" size="small" style={{ padding: '0 4px', height: 16, fontSize: 11 }}>
                              ▾
                            </Button>
                          </Dropdown>
                        )}
                      </div>

                      {/* Quick action column batch toggles */}
                      {canUpdateMatrix && (
                        <div className="matrix-th-batch-actions">
                          {STANDARD_ACTIONS.map(action => {
                            const config = ACTION_CONFIG[action];
                            return (
                              <Tooltip key={action} title={`Toggle all ${config.full} for ${role.name}`} placement="top">
                                <button
                                  type="button"
                                  className="matrix-th-act-toggle"
                                  onClick={() => {
                                    const sampleRows = filteredRows.length > 0 ? filteredRows : matrix.rows;
                                    let refPerm: PermissionCell | undefined;
                                    for (const r of sampleRows) {
                                      refPerm = resolveCellPermission(r, action);
                                      if (refPerm) break;
                                    }
                                    const curVal = refPerm
                                      ? isGranted(role.id, refPerm.permissionId, refPerm.roleGranted[role.id])
                                      : false;
                                    handleToggleColumnAction(role.id, action, !curVal);
                                  }}
                                >
                                  {config.label}
                                </button>
                              </Tooltip>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>

            <tbody>
              {(() => {
                let lastModule: string | null = null;
                return filteredRows.map(row => {
                  const showModuleHeader = row.module !== lastModule;
                  lastModule = row.module;
                  const isCollapsed = collapsedModules.has(row.module) && !search;
                  if (isCollapsed && !showModuleHeader) return null;

                  return (
                    <MatrixResourceRow
                      key={`${row.module}-${row.resource}`}
                      row={row}
                      roles={matrix?.roles || []}
                      divisions={matrix?.divisions}
                      showModuleHeader={showModuleHeader}
                      isCollapsed={isCollapsed}
                      isExpandedDivision={expandedDivisionRows.has(`${row.module}:${row.resource}`)}
                      moduleColor={MODULE_COLORS[row.module] || token.colorTextHeading}
                      moduleLabel={matrix?.moduleLabels[row.module] || row.module}
                      moduleCount={moduleCountsMap.get(row.module) || 0}
                      canUpdateMatrix={canUpdateMatrix}
                      localChanges={localChanges}
                      divisionChanges={divisionChanges}
                      token={token}
                      onToggleModule={toggleModule}
                      onTogglePermission={togglePermission}
                      onToggleDivisionRow={toggleDivisionAccessRow}
                      onSetDivisionScope={setDivisionScope}
                    />
                  );
                });
              })()}
            </tbody>
          </table>
        </div>

        {filteredRows.length === 0 && (
          <div style={{ padding: 40, textAlign: 'center' }}>
            <Empty description="No modules or resources match your filter criteria." />
          </div>
        )}
      </Card>

      {/* Legend Information Toolbar */}
      <div style={{ marginTop: 18, display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'center' }}>
        {LEGEND_ACTIONS.map(item => (
          <Space key={item.key} size={6}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 22,
                height: 20,
                fontSize: 10,
                fontWeight: 700,
                borderRadius: 4,
                color: '#ffffff',
                background: item.color,
                boxShadow: '0 2px 4px rgba(0, 0, 0, 0.15)',
              }}
            >
              {item.label}
            </span>
            <span style={{ fontSize: 12, color: token.colorTextSecondary, fontWeight: 500 }}>
              = {item.full}
            </span>
          </Space>
        ))}
        <Space size={6} style={{ marginLeft: 'auto' }}>
          <span className="matrix-act-btn ungranted" style={{ width: 22, height: 20, fontSize: 10 }}>-</span>
          <span style={{ fontSize: 12, color: token.colorTextSecondary }}>= Revoked / Inactive</span>
        </Space>
      </div>

      {/* Floating Bottom Save Dock (Appears when user has unsaved changes) */}
      {canUpdateMatrix && hasChanges && (
        <div className="matrix-floating-save-dock" data-testid="matrix-floating-save-dock">
          <span className="matrix-save-dock-pulse" />
          <span className="matrix-save-dock-text">
            Unsaved Changes: {localChanges.size} permission toggle(s)
            {divisionChanges.size > 0 ? ` · ${divisionChanges.size} division scope(s)` : ''}
          </span>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            loading={saving}
            onClick={handleSave}
            className="matrix-save-dock-btn"
          >
            Save Changes Now
          </Button>
          <Button
            type="text"
            icon={<UndoOutlined />}
            onClick={handleDiscardChanges}
            style={{ color: token.colorTextSecondary }}
          >
            Discard
          </Button>
        </div>
      )}

      {/* Animated Save Result Dialog Feedback */}
      <SaveResultDialog
        open={saveDialogVisible}
        phase={saveDialogPhase}
        result={saveDialogResult}
        errorMessage={saveDialogError}
        successTitle={saveDialogSuccessTitle}
        loadingTitle={saveDialogLoadingTitle}
        loadingHint={saveDialogLoadingHint}
        onRetry={saveDialogRetry}
        onClose={() => setSaveDialogVisible(false)}
      />
    </div>
  );
};

export default PermissionMatrix;
