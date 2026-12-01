import React, { useMemo, useState } from 'react';
import {
  App,
  Badge,
  Button,
  Empty,
  Input,
  Segmented,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ApartmentOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  DownOutlined,
  EyeOutlined,
  InboxOutlined,
  MailOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { QmsInProcessInspection } from './types';
import { getFixedQmsDocRef } from './qcSpecsStore';

const { Text } = Typography;

export interface InspectionReviewInboxProps {
  inspections: QmsInProcessInspection[];
  readIds: Set<string>;
  onOpenInspection: (insp: QmsInProcessInspection) => void;
  onMarkRead: (id: string) => void;
  onMarkUnread: (id: string) => void;
  onMarkAllRead: (ids: string[], scopeLabel: string) => void;
  onRefresh: () => void;
}

interface DeptGroup {
  departmentName: string;
  total: number;
  unread: number;
  read: number;
}

interface DivisionGroup {
  divisionName: string;
  total: number;
  unread: number;
  read: number;
  departments: DeptGroup[];
}

export const InspectionReviewInbox: React.FC<InspectionReviewInboxProps> = ({
  inspections,
  readIds,
  onOpenInspection,
  onMarkRead,
  onMarkUnread,
  onMarkAllRead,
  onRefresh,
}) => {
  const { token } = theme.useToken();
  const { modal } = App.useApp();

  const [selectedDivision, setSelectedDivision] = useState<string>('ALL');
  const [selectedDepartment, setSelectedDepartment] = useState<string>('ALL');
  const [expandedDivisions, setExpandedDivisions] = useState<Record<string, boolean>>({});
  const [readFilter, setReadFilter] = useState<'ALL' | 'UNREAD' | 'READ'>('ALL');
  const [searchText, setSearchText] = useState<string>('');

  // Build Division -> Department hierarchy with live Total / Unread / Read counts
  const divisionGroups = useMemo<DivisionGroup[]>(() => {
    const divMap = new Map<
      string,
      {
        total: number;
        unread: number;
        read: number;
        deptMap: Map<string, { total: number; unread: number; read: number }>;
      }
    >();

    for (const insp of inspections) {
      const divName = String(insp.divisionName || 'Unassigned Division').trim();
      const deptName = String(insp.departmentName || 'General').trim();
      const isRead = readIds.has(insp.id);

      let dEntry = divMap.get(divName);
      if (!dEntry) {
        dEntry = { total: 0, unread: 0, read: 0, deptMap: new Map() };
        divMap.set(divName, dEntry);
      }
      dEntry.total += 1;
      if (isRead) dEntry.read += 1;
      else dEntry.unread += 1;

      let deptEntry = dEntry.deptMap.get(deptName);
      if (!deptEntry) {
        deptEntry = { total: 0, unread: 0, read: 0 };
        dEntry.deptMap.set(deptName, deptEntry);
      }
      deptEntry.total += 1;
      if (isRead) deptEntry.read += 1;
      else deptEntry.unread += 1;
    }

    return Array.from(divMap.entries())
      .map(([divisionName, val]) => ({
        divisionName,
        total: val.total,
        unread: val.unread,
        read: val.read,
        departments: Array.from(val.deptMap.entries())
          .map(([departmentName, dv]) => ({
            departmentName,
            total: dv.total,
            unread: dv.unread,
            read: dv.read,
          }))
          .sort((a, b) => b.unread - a.unread || b.total - a.total || a.departmentName.localeCompare(b.departmentName)),
      }))
      .sort((a, b) => b.unread - a.unread || b.total - a.total || a.divisionName.localeCompare(b.divisionName));
  }, [inspections, readIds]);

  // Global summary counters
  const summary = useMemo(() => {
    const total = inspections.length;
    let read = 0;
    for (const i of inspections) {
      if (readIds.has(i.id)) read += 1;
    }
    return { total, read, unread: total - read };
  }, [inspections, readIds]);

  // Scope-filtered reports for the active Division / Department / Read filter / Search
  const scopedInspections = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return inspections
      .filter((insp) => {
        const divName = String(insp.divisionName || 'Unassigned Division').trim();
        const deptName = String(insp.departmentName || 'General').trim();
        if (selectedDivision !== 'ALL' && divName !== selectedDivision) return false;
        if (selectedDepartment !== 'ALL' && deptName !== selectedDepartment) return false;
        const isRead = readIds.has(insp.id);
        if (readFilter === 'UNREAD' && isRead) return false;
        if (readFilter === 'READ' && !isRead) return false;
        if (q) {
          const docRef = getFixedQmsDocRef(insp.divisionName, insp.docRef).toLowerCase();
          const hay = `${insp.inspectionNo} ${docRef} ${insp.itemCode} ${insp.itemName} ${insp.machineNo} ${insp.inspectorName} ${divName} ${deptName}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        // Unread first, then newest date/createdAt first
        const aRead = readIds.has(a.id) ? 1 : 0;
        const bRead = readIds.has(b.id) ? 1 : 0;
        if (aRead !== bRead) return aRead - bRead;
        return String(b.createdAt || b.inspectionDate || '').localeCompare(String(a.createdAt || a.inspectionDate || ''));
      });
  }, [inspections, readIds, selectedDivision, selectedDepartment, readFilter, searchText]);

  const scopedUnreadIds = useMemo(
    () => scopedInspections.filter((i) => !readIds.has(i.id)).map((i) => i.id),
    [scopedInspections, readIds],
  );

  const activeScopeLabel = useMemo(() => {
    if (selectedDivision === 'ALL') return 'All Divisions';
    if (selectedDepartment === 'ALL') return selectedDivision;
    return `${selectedDivision} → ${selectedDepartment}`;
  }, [selectedDivision, selectedDepartment]);

  const handleToggleDivision = (divName: string) => {
    const isSame = selectedDivision === divName && selectedDepartment === 'ALL';
    setExpandedDivisions((prev) => ({
      ...prev,
      [divName]: isSame ? !prev[divName] : true,
    }));
    setSelectedDivision(divName);
    setSelectedDepartment('ALL');
  };

  const handleSelectDepartment = (divName: string, deptName: string) => {
    setSelectedDivision(divName);
    setSelectedDepartment(deptName);
    setExpandedDivisions((prev) => ({ ...prev, [divName]: true }));
  };

  const handleConfirmMarkAllRead = () => {
    if (scopedUnreadIds.length === 0) return;
    modal.confirm({
      title: 'Mark Reports as Reviewed (Read)?',
      content: `Mark ${scopedUnreadIds.length} unread QC inspection report(s) in "${activeScopeLabel}" as Read?`,
      okText: 'Mark All as Read',
      cancelText: 'Cancel',
      onOk: () => {
        onMarkAllRead(scopedUnreadIds, activeScopeLabel);
      },
    });
  };

  const columns: ColumnsType<QmsInProcessInspection> = [
    {
      title: 'Review',
      key: 'readState',
      width: 98,
      align: 'center',
      render: (_, r) => {
        const isRead = readIds.has(r.id);
        return isRead ? (
          <Tag color="default" style={{ margin: 0, fontSize: 11, fontWeight: 600 }}>
            Read
          </Tag>
        ) : (
          <Tag color="processing" style={{ margin: 0, fontSize: 11, fontWeight: 700 }}>
            ● Unread
          </Tag>
        );
      },
    },
    {
      title: 'Inspection #',
      dataIndex: 'inspectionNo',
      key: 'inspectionNo',
      width: 120,
      render: (val: string, r) => {
        const isRead = readIds.has(r.id);
        return (
          <span
            style={{
              fontFamily: 'monospace',
              fontWeight: isRead ? 600 : 800,
              color: isRead ? token.colorText : token.colorPrimary,
              whiteSpace: 'nowrap',
            }}
          >
            {val}
          </span>
        );
      },
    },
    {
      title: 'Doc Ref',
      key: 'docRef',
      width: 115,
      render: (_, r) => (
        <Tag color="geekblue" style={{ margin: 0, fontFamily: 'monospace', fontWeight: 700, fontSize: 11 }}>
          {getFixedQmsDocRef(r.divisionName, r.docRef)}
        </Tag>
      ),
    },
    {
      title: 'Date & Shift',
      key: 'dateShift',
      width: 135,
      render: (_, r) => (
        <span style={{ whiteSpace: 'nowrap', fontSize: 12, color: token.colorTextSecondary }}>
          <strong style={{ color: token.colorText }}>{r.inspectionDate}</strong> · Shift {r.shift || 'G'}
        </span>
      ),
    },
    {
      title: 'Division / Dept',
      key: 'dept',
      width: 170,
      render: (_, r) => (
        <div style={{ lineHeight: 1.25 }}>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: token.colorText }}>{r.departmentName}</div>
          <div style={{ fontSize: 10.5, color: token.colorTextTertiary }}>{r.divisionName}</div>
        </div>
      ),
    },
    {
      title: 'Item',
      key: 'item',
      render: (_, r) => (
        <div style={{ lineHeight: 1.25 }}>
          <span style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: 11.5, color: token.colorPrimary }}>
            {r.itemCode}
          </span>
          <div style={{ fontSize: 11.5, color: token.colorTextSecondary }}>{r.itemName}</div>
        </div>
      ),
    },
    {
      title: 'Status',
      dataIndex: 'overallResult',
      key: 'overallResult',
      width: 90,
      align: 'center',
      render: (res: string) => {
        const up = String(res || 'PENDING').toUpperCase();
        const color = up === 'PASS' ? 'success' : up === 'FAIL' ? 'error' : 'warning';
        return (
          <Tag color={color} style={{ margin: 0, fontWeight: 700 }}>
            {up}
          </Tag>
        );
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 155,
      align: 'right',
      render: (_, r) => {
        const isRead = readIds.has(r.id);
        return (
          <Space size={6}>
            <Tooltip title="Open inspection report (automatically marks as Read)">
              <Button
                type="primary"
                size="small"
                icon={<EyeOutlined />}
                onClick={() => onOpenInspection(r)}
              >
                View
              </Button>
            </Tooltip>
            <Tooltip title={isRead ? 'Mark as Unread' : 'Mark as Read'}>
              <Button
                size="small"
                icon={isRead ? <MailOutlined /> : <CheckCircleOutlined />}
                onClick={(e) => {
                  e.stopPropagation();
                  if (isRead) onMarkUnread(r.id);
                  else onMarkRead(r.id);
                }}
              />
            </Tooltip>
          </Space>
        );
      },
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top Summary Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: 12,
        }}
      >
        <div
          style={{
            backgroundColor: token.colorBgContainer,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: 12,
            padding: '12px 16px',
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: token.colorTextTertiary }}>
            Total Reports
          </div>
          <div style={{ fontSize: 22, fontWeight: 800, color: token.colorText, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
            {summary.total}
          </div>
          <div style={{ fontSize: 11.5, color: token.colorTextSecondary }}>
            Across {divisionGroups.length} division(s)
          </div>
        </div>

        <div
          style={{
            backgroundColor: token.colorBgContainer,
            border: `1px solid ${summary.unread > 0 ? 'rgba(239, 68, 68, 0.45)' : token.colorBorderSecondary}`,
            borderRadius: 12,
            padding: '12px 16px',
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: summary.unread > 0 ? '#ef4444' : token.colorTextTertiary }}>
            Unread (Pending Review)
          </div>
          <div style={{ fontSize: 22, fontWeight: 800, color: summary.unread > 0 ? '#ef4444' : '#10b981', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
            {summary.unread}
          </div>
          <div style={{ fontSize: 11.5, color: token.colorTextSecondary }}>
            {summary.unread > 0 ? 'Awaiting supervisor review' : 'All reports reviewed'}
          </div>
        </div>

        <div
          style={{
            backgroundColor: token.colorBgContainer,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: 12,
            padding: '12px 16px',
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#10b981' }}>
            Reviewed (Read)
          </div>
          <div style={{ fontSize: 22, fontWeight: 800, color: '#10b981', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
            {summary.read}
          </div>
          <div style={{ fontSize: 11.5, color: token.colorTextSecondary }}>
            {summary.total > 0 ? `${Math.round((summary.read / summary.total) * 100)}% review completion` : 'No reports yet'}
          </div>
        </div>
      </div>

      {/* Main Split View: Division -> Department Tree (Left) + Reports List (Right) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(265px, 310px) minmax(0, 1fr)',
          gap: 14,
          alignItems: 'start',
        }}
      >
        {/* Left: Division -> Department Expandable Breakdown */}
        <div
          style={{
            backgroundColor: token.colorBgContainer,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: 12,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              padding: '10px 14px',
              backgroundColor: token.colorFillAlter,
              borderBottom: `1px solid ${token.colorBorderSecondary}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <span style={{ fontWeight: 800, fontSize: 12.5, color: token.colorText }}>
              <ApartmentOutlined style={{ marginRight: 6, color: token.colorPrimary }} />
              Divisions &amp; Departments
            </span>
            <Tag color={summary.unread > 0 ? 'error' : 'success'} style={{ margin: 0, fontWeight: 700 }}>
              {summary.unread} Unread
            </Tag>
          </div>

          <div style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {/* All Divisions Item */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => {
                setSelectedDivision('ALL');
                setSelectedDepartment('ALL');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  setSelectedDivision('ALL');
                  setSelectedDepartment('ALL');
                }
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 10px',
                borderRadius: 8,
                cursor: 'pointer',
                backgroundColor: selectedDivision === 'ALL' ? token.colorPrimaryBg : 'transparent',
                border: `1px solid ${selectedDivision === 'ALL' ? token.colorPrimaryBorder : 'transparent'}`,
              }}
            >
              <span style={{ fontWeight: 700, fontSize: 12.5, color: token.colorText }}>
                <InboxOutlined style={{ marginRight: 6 }} />
                All Divisions
              </span>
              <Space size={6}>
                {summary.unread > 0 && (
                  <Badge count={summary.unread} style={{ backgroundColor: '#ef4444', fontWeight: 700 }} />
                )}
                <Text type="secondary" style={{ fontSize: 11.5 }}>
                  {summary.total}
                </Text>
              </Space>
            </div>

            {divisionGroups.map((div) => {
              const isExpanded = Boolean(expandedDivisions[div.divisionName]);
              const isDivActive = selectedDivision === div.divisionName && selectedDepartment === 'ALL';
              return (
                <div
                  key={div.divisionName}
                  style={{
                    border: `1px solid ${token.colorBorderSecondary}`,
                    borderRadius: 8,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => handleToggleDivision(div.divisionName)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') handleToggleDivision(div.divisionName);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '8px 10px',
                      cursor: 'pointer',
                      backgroundColor: isDivActive ? token.colorPrimaryBg : token.colorFillAlter,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      {isExpanded ? <DownOutlined style={{ fontSize: 10 }} /> : <RightOutlined style={{ fontSize: 10 }} />}
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontWeight: 700,
                            fontSize: 12.5,
                            color: token.colorText,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                          title={div.divisionName}
                        >
                          {div.divisionName}
                        </div>
                        <div style={{ fontSize: 10.5, color: token.colorTextTertiary }}>
                          Total: {div.total} · Read: {div.read}
                        </div>
                      </div>
                    </div>

                    <Badge
                      count={div.unread}
                      showZero={false}
                      style={{ backgroundColor: '#ef4444', fontWeight: 700 }}
                    />
                  </div>

                  {isExpanded && (
                    <div
                      style={{
                        padding: '4px 6px 6px 18px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                        backgroundColor: token.colorBgContainer,
                      }}
                    >
                      {div.departments.map((dept) => {
                        const isDeptActive =
                          selectedDivision === div.divisionName && selectedDepartment === dept.departmentName;
                        return (
                          <div
                            key={`${div.divisionName}-${dept.departmentName}`}
                            role="button"
                            tabIndex={0}
                            onClick={() => handleSelectDepartment(div.divisionName, dept.departmentName)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                handleSelectDepartment(div.divisionName, dept.departmentName);
                              }
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '5px 8px',
                              borderRadius: 6,
                              cursor: 'pointer',
                              backgroundColor: isDeptActive ? token.colorPrimaryBg : 'transparent',
                              border: `1px solid ${isDeptActive ? token.colorPrimaryBorder : 'transparent'}`,
                            }}
                          >
                            <div>
                              <div style={{ fontSize: 12, fontWeight: isDeptActive ? 700 : 600, color: token.colorText }}>
                                {dept.departmentName}
                              </div>
                              <div style={{ fontSize: 10, color: token.colorTextTertiary }}>
                                Total: {dept.total} · Read: {dept.read}
                              </div>
                            </div>
                            {dept.unread > 0 ? (
                              <Tag color="error" style={{ margin: 0, fontSize: 10.5, fontWeight: 700, borderRadius: 10 }}>
                                {dept.unread}
                              </Tag>
                            ) : (
                              <CheckCircleOutlined style={{ color: '#10b981', fontSize: 13 }} />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Scoped Inspection Reports Sheet */}
        <div
          style={{
            backgroundColor: token.colorBgContainer,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: 12,
            padding: 14,
            minWidth: 0,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              marginBottom: 12,
            }}
          >
            <div>
              <div style={{ fontWeight: 800, fontSize: 14, color: token.colorText }}>
                {activeScopeLabel}
              </div>
              <Text type="secondary" style={{ fontSize: 11.5 }}>
                Showing {scopedInspections.length} report(s) · {scopedUnreadIds.length} unread
              </Text>
            </div>

            <Space wrap size={8}>
              <Input
                allowClear
                size="small"
                prefix={<SearchOutlined />}
                placeholder="Search inspection #, item, machine..."
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                style={{ width: 215 }}
              />
              <Segmented
                size="small"
                value={readFilter}
                onChange={(v) => setReadFilter(v as 'ALL' | 'UNREAD' | 'READ')}
                options={[
                  { label: 'All', value: 'ALL' },
                  { label: `Unread (${scopedUnreadIds.length})`, value: 'UNREAD' },
                  { label: 'Read', value: 'READ' },
                ]}
              />
              <Button
                size="small"
                type="primary"
                icon={<CheckOutlined />}
                disabled={scopedUnreadIds.length === 0}
                onClick={handleConfirmMarkAllRead}
              >
                Mark All as Read
              </Button>
              <Button size="small" icon={<ReloadOutlined />} onClick={onRefresh}>
                Refresh
              </Button>
            </Space>
          </div>

          <Table<QmsInProcessInspection>
            size="small"
            rowKey="id"
            dataSource={scopedInspections}
            columns={columns}
            scroll={{ x: 'max-content' }}
            pagination={{ pageSize: 15, showSizeChanger: true, pageSizeOptions: ['10', '15', '30', '50'] }}
            locale={{
              emptyText: <Empty description="No QC inspection reports match the selected filter." />,
            }}
            onRow={(record) => ({
              style: {
                cursor: 'pointer',
                backgroundColor: !readIds.has(record.id) ? token.colorPrimaryBg : undefined,
              },
              onClick: () => onOpenInspection(record),
            })}
          />
        </div>
      </div>
    </div>
  );
};

export default InspectionReviewInbox;
