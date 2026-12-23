import React, { useEffect, useState } from 'react';
import {
  Modal, Tabs, Tag, Space, Typography, Table, Steps, Spin, Alert, Button, Row, Col, Empty
} from 'antd';
import { LoadingState } from '../../components/shared/LoadingState';
import {
  ToolOutlined, ClockCircleOutlined, CheckCircleOutlined,
  PlayCircleOutlined, StopOutlined, AuditOutlined, RollbackOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { StatusBadge } from '../../components/shared';
import { JobCard, JOB_CARD_BASE, label, errorText, rowsOf } from './jobCards.types';
import { jobCardTechnicianName, partUnitText } from './jobCardFrame';
import { AwaitedPartsPanel } from './awaitedParts';
import './maintTheme.css';
import { ShiftPlanHint } from './machineShiftPlan';
import { downtimeEndMs, formatDowntimeWords, jobCardDowntimeMinutes } from './jobCardDowntime';
import { TimeMetricsPanel, JobCardTimeMetrics } from './JobCardTimeBreakdown';
import { fetchJobCardCost, formatPkr, partCostColumns, partLineTotal, partsCostOf, sourceTag, JobCardCostSummary } from './jobCardCost';

const { Text } = Typography;

interface JobCardViewModalProps {
  open: boolean;
  jobCardId: string | null;
  initialCard?: JobCard | null;
  onClose: () => void;
  onActionTrigger?: (action: string, card: JobCard) => void;
}

const STEP_ORDER = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'PENDING_VERIFICATION', 'VERIFIED', 'CLOSED'];

export const JobCardViewModal: React.FC<JobCardViewModalProps> = ({
  open,
  jobCardId,
  initialCard,
  onClose,
  onActionTrigger,
}) => {
  const [card, setCard] = useState<JobCard | null>(initialCard || null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [parts, setParts] = useState<any[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [technicians, setTechnicians] = useState<any[]>([]);
  const [cost, setCost] = useState<JobCardCostSummary | null>(null);
  const [machineParts, setMachineParts] = useState<any[] | null>(null);

  useEffect(() => {
    if (!open || !jobCardId) {
      setCard(null);
      setParts([]);
      setHistory([]);
      setTechnicians([]);
      setCost(null);
      setMachineParts(null);
      setError('');
      return;
    }

    if (initialCard && initialCard.id === jobCardId) {
      setCard(initialCard);
    }

    setLoading(true);
    setError('');

    Promise.all([
      apiService.get<any>(`${JOB_CARD_BASE}/${jobCardId}`),
      apiService.get<any>(`${JOB_CARD_BASE}/${jobCardId}/parts`).catch(() => []),
      apiService.get<any>(`${JOB_CARD_BASE}/${jobCardId}/history`).catch(() => []),
      apiService.get<any>(`${JOB_CARD_BASE}/${jobCardId}/technicians`).catch(() => []),
      fetchJobCardCost(jobCardId).catch(() => null),
    ])
      .then(([jobRes, partsRes, histRes, techRes, costRes]) => {
        setCost(costRes);
        const job = jobRes?.data || jobRes;
        const machineId = job?.machineId || job?.machine?.id;
        if (machineId) {
          apiService
            .get<any>(`${JOB_CARD_BASE}/machine/${machineId}/parts-history`)
            .then((h) => setMachineParts(rowsOf(h) || []))
            .catch(() => setMachineParts([]));
        }
        const c = jobRes?.data || jobRes;
        setCard(c);
        setParts(rowsOf(partsRes) || []);
        setHistory(rowsOf(histRes) || []);
        setTechnicians(rowsOf(techRes) || []);
      })
      .catch(err => {
        setError(errorText(err));
      })
      .finally(() => {
        setLoading(false);
      });
  }, [open, jobCardId, initialCard]);

  if (!open) return null;

  const m = card?.machine;
  const machineName = m?.name || m?.machineName || 'Unnamed Machine';
  const machineCode = m?.machineCode || m?.machineNumber || '—';
  const currentStatus = card?.currentStatus || '';

  // Determine current stepper index
  let currentStepIndex = STEP_ORDER.indexOf(currentStatus);
  if (currentStatus === 'ON_HOLD' || currentStatus === 'WAITING_FOR_PARTS') {
    currentStepIndex = 2; // In Progress stage
  } else if (currentStatus === 'REJECTED') {
    currentStepIndex = 3; // Pending Verification / Review stage
  } else if (currentStatus === 'APPROVED' || currentStatus === 'COMPLETED') {
    currentStepIndex = 5; // Closed
  }
  if (currentStepIndex === -1) currentStepIndex = 0;

  // Priority color
  const p = (card?.priority || '').toUpperCase();
  const priorityColor = p === 'CRITICAL' ? '#dc2626' : p === 'HIGH' ? '#ef4444' : p === 'MEDIUM' ? '#0284c7' : '#16a34a';

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width="min(920px, calc(100vw - 16px))"
      style={{ top: 12, maxWidth: '100vw', paddingBottom: 0 }}
      styles={{ body: { maxHeight: 'calc(100vh - 170px)', overflowY: 'auto', overflowX: 'hidden' } }}
      footer={[
        <Button key="close" onClick={onClose}>
          Close
        </Button>,
        currentStatus && ['OPEN', 'ASSIGNED'].includes(currentStatus) && onActionTrigger ? (
          <Button
            key="start"
            type="primary"
            icon={<PlayCircleOutlined />}
            style={{ backgroundColor: '#2563eb', borderColor: '#2563eb', color: '#ffffff', fontWeight: 600 }}
            onClick={() => card && onActionTrigger('start', card)}
          >
            Start Job Now
          </Button>
        ) : null,
        currentStatus === 'IN_PROGRESS' && onActionTrigger ? (
          <Button
            key="wait-parts"
            icon={<StopOutlined />}
            style={{ backgroundColor: '#d97706', borderColor: '#b45309', color: '#ffffff', fontWeight: 600 }}
            onClick={() => card && onActionTrigger('waiting-for-parts', card)}
          >
            Wait for Parts
          </Button>
        ) : null,
        currentStatus === 'IN_PROGRESS' && onActionTrigger ? (
          <Button
            key="complete"
            type="primary"
            icon={<CheckCircleOutlined />}
            style={{ backgroundColor: '#059669', borderColor: '#059669', color: '#ffffff', fontWeight: 600 }}
            onClick={() => card && onActionTrigger('complete', card)}
          >
            Close Job Now
          </Button>
        ) : null,
        (currentStatus === 'WAITING_FOR_PARTS' || currentStatus === 'ON_HOLD') && onActionTrigger ? (
          <Button
            key="resume"
            type="primary"
            icon={<PlayCircleOutlined />}
            style={{ backgroundColor: '#2563eb', borderColor: '#2563eb', color: '#ffffff', fontWeight: 600 }}
            onClick={() => card && onActionTrigger('resume', card)}
          >
            Resume Work
          </Button>
        ) : null,
        currentStatus === 'PENDING_VERIFICATION' && onActionTrigger ? (
          <Button
            key="review"
            type="primary"
            icon={<AuditOutlined />}
            style={{ backgroundColor: '#7c3aed', borderColor: '#7c3aed', color: '#ffffff', fontWeight: 600 }}
            onClick={() => card && onActionTrigger('verify', card)}
          >
            Review &amp; Verify
          </Button>
        ) : null,
        currentStatus === 'REJECTED' && onActionTrigger ? (
          <Button
            key="resubmit"
            type="primary"
            icon={<RollbackOutlined />}
            style={{ backgroundColor: '#d97706', borderColor: '#d97706', color: '#ffffff', fontWeight: 600 }}
            onClick={() => card && onActionTrigger('submit-for-verification', card)}
          >
            Resubmit for Review
          </Button>
        ) : null,
      ].filter(Boolean)}
      title={(
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, paddingRight: 24 }}>
          <Space size={8} wrap>
            <ToolOutlined style={{ color: 'var(--maint-info-fg)', fontSize: 20 }} />
            <span style={{ fontSize: 16, fontWeight: 700 }}>
              Job Card: {card?.jobCardNo || jobCardId}
            </span>
            {card?.bookNumber && (
              <Tag color="blue" style={{ fontWeight: 600, borderRadius: 4, margin: 0 }}>
                Book #: {card.bookNumber}
              </Tag>
            )}
            <Tag color={priorityColor} style={{ fontWeight: 700, borderRadius: 4, marginLeft: 6 }}>
              {card?.priority || 'NORMAL'}
            </Tag>
            <Tag color="geekblue" style={{ fontWeight: 600, borderRadius: 4 }}>
              {label(card?.maintenanceType || 'MAINTENANCE')}
            </Tag>
          </Space>
          <StatusBadge status={currentStatus} />
        </div>
      )}
    >
      {loading && !card ? (
        <LoadingState title="Loading job card details..." />
      ) : error ? (
        <Alert type="error" showIcon message="Failed to load Job Card" description={error} style={{ margin: '16px 0' }} />
      ) : card ? (
        <div>
          {/* Quick Equipment Summary Banner */}
          <div style={{ background: 'var(--theme-surface-alt)', border: '1px solid var(--theme-border)', borderRadius: 8, padding: '12px 16px', margin: '12px 0 16px 0' }}>
            <Row gutter={[16, 8]} align="middle">
              <Col xs={24} sm={12} md={8}>
                <div style={{ fontSize: 11, color: 'var(--theme-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Equipment / Machine</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--theme-text)' }}>
                  {machineName} <Tag style={{ marginLeft: 4 }}>{machineCode}</Tag>
                </div>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <div style={{ fontSize: 11, color: 'var(--theme-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Location Hierarchy</div>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--theme-text-secondary)' }}>
                  {card.division?.name || m?.division?.name || 'Spoke Division'} &rsaquo; {card.section?.name || m?.section?.name || 'Section'} &rsaquo; {card.assignedDepartment?.name || 'Maintenance'}
                </div>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <div style={{ fontSize: 11, color: 'var(--theme-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Created &amp; Downtime</div>
                <div style={{ fontSize: 12, color: 'var(--theme-text-secondary)' }}>
                  <ClockCircleOutlined style={{ marginRight: 4, color: 'var(--maint-info-fg)' }} />
                  {card.requestedAt ? dayjs(card.requestedAt).format('DD MMM YYYY, hh:mm A') : '—'}
                  {downtimeEndMs(card) != null ? <strong style={{ color: 'var(--maint-danger-fg)', marginLeft: 6, fontVariantNumeric: 'tabular-nums' }}>({formatDowntimeWords(jobCardDowntimeMinutes(card) ?? 0)} downtime)</strong> : null}
                </div>
              </Col>
            </Row>
          </div>

          <AwaitedPartsPanel parts={card.parts} status={currentStatus} />

          {/* Time Breakdown */}
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text)', marginBottom: 6, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
              Time Breakdown <ShiftPlanHint machineId={card.machineId} />
            </div>
            <TimeMetricsPanel metrics={(card as any).timeMetrics as JobCardTimeMetrics | undefined} />
          </div>

          {/* Cost Summary */}
          {cost && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8, marginBottom: 14 }}>
              {[
                { label: 'Parts & Materials Issued', value: `${cost.issuedLines} line(s)${cost.requestedLines ? ` + ${cost.requestedLines} requested` : ''}` },
                { label: 'Total Parts Cost', value: formatPkr(cost.totalCost), strong: true },
              ].map((t) => (
                <div key={t.label} style={{ background: 'var(--theme-surface-alt)', border: '1px solid var(--theme-border)', borderRadius: 8, padding: '8px 10px' }}>
                  <div style={{ fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase', color: 'var(--theme-text-muted)' }}>{t.label}</div>
                  <div style={{ fontSize: t.strong ? 16 : 14, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: t.strong ? 'var(--maint-success-fg, #059669)' : 'var(--theme-text)' }}>{t.value}</div>
                </div>
              ))}
              {(card as any).costConfirmedAt && (
                <div style={{ gridColumn: '1 / -1', fontSize: 11.5, color: 'var(--theme-text-muted)' }}>
                  Cost confirmed on {dayjs((card as any).costConfirmedAt).format('DD MMM YYYY, hh:mm A')}: {formatPkr((card as any).confirmedTotalCost)}
                </div>
              )}
            </div>
          )}

          {/* Stepper Progress Bar */}
          <div style={{ padding: '8px 12px 16px 12px', borderBottom: '1px solid var(--theme-border)', marginBottom: 14 }}>
            <Steps
              size="small"
              current={currentStepIndex}
              items={[
                { title: 'Open' },
                { title: 'Assigned' },
                { title: currentStatus === 'WAITING_FOR_PARTS' ? 'Waiting Parts' : currentStatus === 'ON_HOLD' ? 'On Hold' : 'In Progress' },
                { title: currentStatus === 'REJECTED' ? 'Returned' : 'Review' },
                { title: 'Verified' },
                { title: 'Closed' },
              ]}
            />
          </div>

          {/* Multi-Tab Detailed Content */}
          <Tabs
            defaultActiveKey="overview"
            items={[
              {
                key: 'overview',
                label: 'Overview & Complaint',
                children: (
                  <div style={{ paddingTop: 4 }}>
                    {/* Complaint Callout Box */}
                    <div style={{ background: 'var(--maint-info-bg)', border: '1px solid var(--maint-info-border)', borderRadius: 8, padding: '12px 16px', marginBottom: 14 }}>
                      <div style={{ fontSize: 12, color: 'var(--maint-info-fg-strong)', fontWeight: 700, marginBottom: 4 }}>
                        OPERATIONAL COMPLAINT / FAULT REPORTED:
                      </div>
                      <div style={{ fontSize: 14, color: 'var(--maint-info-fg-strong)', fontWeight: 600 }}>
                        &ldquo;{card.complaint || 'No complaint details entered.'}&rdquo;
                      </div>
                      {card.description && (
                        <div style={{ marginTop: 8, fontSize: 13, color: 'var(--maint-info-fg)', borderTop: '1px dashed var(--maint-info-border)', paddingTop: 6 }}>
                          <strong>Additional Description:</strong> {card.description}
                        </div>
                      )}
                    </div>

                    {card.remarks && (
                      <div style={{ background: 'var(--theme-surface-alt)', border: '1px solid var(--theme-border)', borderRadius: 8, padding: '10px 14px', marginBottom: 14, fontSize: 13 }}>
                        <strong>Remarks:</strong> {card.remarks}
                      </div>
                    )}
                    <Row gutter={[16, 12]}>
                      <Col xs={24} md={12}>
                        <div style={{ background: 'var(--theme-surface-alt)', padding: 12, borderRadius: 6, border: '1px solid var(--theme-border)' }}>
                          <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--theme-text)', marginBottom: 6 }}>Assignment &amp; Team:</div>
                          <div style={{ fontSize: 12, color: 'var(--theme-text-secondary)', marginBottom: 4 }}>
                            <strong>Assigned Technicians:</strong>{' '}
                            {technicians.length > 0
                              ? technicians.map(t => jobCardTechnicianName(t)).join(', ')
                              : (card.assignedTechnician?.name || 'Unassigned')}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--theme-text-secondary)', marginBottom: 4 }}>
                            <strong>Assigned Department:</strong> {card.assignedDepartment?.name || '—'}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--theme-text-secondary)' }}>
                            <strong>Maintenance Team:</strong> {card.team?.name || 'General Maintenance'}
                          </div>
                        </div>
                      </Col>

                      <Col xs={24} md={12}>
                        <div style={{ background: 'var(--theme-surface-alt)', padding: 12, borderRadius: 6, border: '1px solid var(--theme-border)' }}>
                          <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--theme-text)', marginBottom: 6 }}>Timestamps &amp; Actors:</div>
                          <div style={{ fontSize: 12, color: 'var(--theme-text-secondary)', marginBottom: 4 }}>
                            <strong>Started At:</strong> {card.startedAt ? dayjs(card.startedAt).format('DD MMM YYYY, hh:mm A') : '—'}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--theme-text-secondary)', marginBottom: 4 }}>
                            <strong>Work Completed / Closed At:</strong> {downtimeEndMs(card) != null ? dayjs(downtimeEndMs(card)).format('DD MMM YYYY, hh:mm A') : '—'}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--theme-text-secondary)' }}>
                            <strong>Verified At:</strong> {card.verifiedAt ? dayjs(card.verifiedAt).format('DD MMM YYYY, hh:mm A') : '—'}
                          </div>
                        </div>
                      </Col>
                    </Row>
                  </div>
                ),
              },
              {
                key: 'parts',
                label: `Parts & Materials (${parts.length})`,
                children: (
                  <div>
                    {parts.length === 0 ? (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description="No spare parts or materials have been issued to this job card yet."
                      />
                    ) : (
                      <Table
                        size="small"
                        rowKey="id"
                        dataSource={parts}
                        pagination={false}
                        scroll={{ x: 640 }}
                        columns={[
                          { title: 'Item Code', dataIndex: ['item', 'itemCode'], key: 'code', render: (v, r) => v || r.partCode || r.itemCode || '—' },
                          { title: 'Part Description', dataIndex: ['item', 'name'], key: 'name', render: (v, r) => v || r.partName || r.description || '—' },
                          { title: 'Quantity', dataIndex: 'quantity', key: 'qty', width: 100, render: (v, r) => `${Number(v)} ${partUnitText(r, '')}` },
                          ...partCostColumns,
                          { title: 'Source', key: 'src', width: 120, render: (_, r) => sourceTag(r.issueSource) },
                          { title: 'SIN No.', dataIndex: 'issueNumber', key: 'sin', width: 150, render: (v) => v || '—' },
                          { title: 'Remarks', dataIndex: 'remarks', key: 'remarks', render: v => v || '—' },
                        ]}
                        summary={() => (
                          <Table.Summary.Row>
                            <Table.Summary.Cell index={0} colSpan={4}><strong>Total Parts Cost</strong></Table.Summary.Cell>
                            <Table.Summary.Cell index={4} align="right"><strong style={{ fontVariantNumeric: 'tabular-nums' }}>{formatPkr(cost?.totalCost ?? partsCostOf(parts))}</strong></Table.Summary.Cell>
                            <Table.Summary.Cell index={5} colSpan={3} />
                          </Table.Summary.Row>
                        )}
                      />
                    )}
                  </div>
                ),
              },
              {
                key: 'machineParts',
                label: `Machine Parts History${machineParts ? ` (${machineParts.length})` : ''}`,
                children: (
                  <div>
                    <div style={{ fontSize: 12, color: 'var(--theme-text-muted)', marginBottom: 8 }}>
                      Every spare part and material issued to {machineName} across all its job cards, newest first. Reversed lines are kept for the record.
                    </div>
                    {machineParts === null ? (
                      <div style={{ textAlign: 'center', padding: 20 }}><Spin /></div>
                    ) : machineParts.length === 0 ? (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No parts or materials have been issued to this machine." />
                    ) : (
                      <Table
                        size="small"
                        rowKey="id"
                        dataSource={machineParts}
                        footer={() => (
                          <strong style={{ display: 'flex', justifyContent: 'space-between', fontVariantNumeric: 'tabular-nums' }}>
                            <span>Machine Maintenance Cost (reversed lines excluded)</span>
                            <span>{formatPkr(partsCostOf(machineParts.filter((r: any) => !r.reversed && !r.jobCardDeleted)))}</span>
                          </strong>
                        )}
                        pagination={{ pageSize: 10, size: 'small', showSizeChanger: false }}
                        scroll={{ x: 760 }}
                        columns={[
                          { title: 'Date', dataIndex: 'issuedAt', key: 'date', width: 120, render: (v) => (v ? dayjs(v).format('DD MMM YYYY') : '—') },
                          { title: 'Job Card', dataIndex: 'jobCardNo', key: 'jc', width: 140 },
                          {
                            title: 'Part / Material', key: 'part',
                            render: (_, r: any) => (
                              <span style={{ opacity: r.reversed || r.jobCardDeleted ? 0.6 : 1 }}>
                                {r.partName || '—'}
                                {r.partCode ? <span style={{ color: 'var(--theme-text-muted)' }}> · {r.partCode}</span> : null}
                              </span>
                            ),
                          },
                          { title: 'Quantity', key: 'qty', width: 100, render: (_, r: any) => `${Number(r.quantity)} ${r.uomCode || ''}` },
                          { title: 'Cost', key: 'cost', width: 130, align: 'right', render: (_, r: any) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatPkr(partLineTotal(r))}</span> },
                          { title: 'SIN No.', dataIndex: 'issueNumber', key: 'sin', width: 150, render: (v) => v || '—' },
                          {
                            title: 'Status', key: 'st', width: 140,
                            render: (_, r: any) =>
                              r.reversed ? (
                                <Tag color="red" title={r.reversalReason || ''}>Reversed</Tag>
                              ) : r.jobCardDeleted ? (
                                <Tag>Job Card Deleted</Tag>
                              ) : (
                                sourceTag(r.issueSource)
                              ),
                          },
                        ]}
                      />
                    )}
                  </div>
                ),
              },
              {
                key: 'technical',
                label: 'Diagnosis & Work Done',
                children: (
                  <div>
                    <div style={{ marginBottom: 12 }}>
                      <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--theme-text)', marginBottom: 4 }}>
                        Root Cause Diagnosis / Fault Findings:
                      </div>
                      <div style={{ background: 'var(--theme-surface-alt)', padding: 10, borderRadius: 6, border: '1px solid var(--theme-border)', fontSize: 13, color: 'var(--theme-text-secondary)' }}>
                        {card.diagnosis || <Text type="secondary">No diagnosis logged yet.</Text>}
                      </div>
                    </div>

                    <div style={{ marginBottom: 12 }}>
                      <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--theme-text)', marginBottom: 4 }}>
                        Corrective Action Taken / Work Done:
                      </div>
                      <div style={{ background: 'var(--theme-surface-alt)', padding: 10, borderRadius: 6, border: '1px solid var(--theme-border)', fontSize: 13, color: 'var(--theme-text-secondary)' }}>
                        {card.correctiveAction || <Text type="secondary">No corrective action logged yet.</Text>}
                      </div>
                    </div>

                    {card.preventiveAction && (
                      <div style={{ marginBottom: 12 }}>
                        <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--theme-text)', marginBottom: 4 }}>
                          Preventive Recommendations:
                        </div>
                        <div style={{ background: 'var(--theme-surface-alt)', padding: 10, borderRadius: 6, border: '1px solid var(--theme-border)', fontSize: 13, color: 'var(--theme-text-secondary)' }}>
                          {card.preventiveAction}
                        </div>
                      </div>
                    )}

                    {card.remarks && (
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--theme-text)', marginBottom: 4 }}>
                          Closing / General Remarks:
                        </div>
                        <div style={{ background: 'var(--theme-surface-alt)', padding: 10, borderRadius: 6, border: '1px solid var(--theme-border)', fontSize: 13, color: 'var(--theme-text-secondary)' }}>
                          {card.remarks}
                        </div>
                      </div>
                    )}
                  </div>
                ),
              },
              {
                key: 'technicians',
                label: `Technicians (${technicians.length})`,
                children: (
                  <div>
                    {technicians.length === 0 ? (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No individual technicians assigned yet." />
                    ) : (
                      <Table
                        size="small"
                        rowKey="id"
                        dataSource={technicians}
                        pagination={false}
                        scroll={{ x: 640 }}
                        columns={[
                          { title: 'Technician Name', key: 'name', render: (_, r) => jobCardTechnicianName(r) },
                          { title: 'Employee ID', key: 'emp', render: (_, r) => r.technician?.employeeId || '—' },
                          { title: 'Skill / Trade', key: 'skill', render: (_, r) => r.technician?.skill || '—' },
                          { title: 'Department', key: 'dept', render: (_, r) => r.technician?.department || '—' },
                          { title: 'Assigned At', key: 'date', render: (_, r) => r.assignedAt ? dayjs(r.assignedAt).format('DD MMM YYYY, hh:mm A') : '—' },
                        ]}
                      />
                    )}
                  </div>
                ),
              },
              {
                key: 'history',
                label: `Activity Audit Trail (${history.length})`,
                children: (
                  <div>
                    {history.length === 0 ? (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No history transitions logged." />
                    ) : (
                      <Table
                        size="small"
                        rowKey="id"
                        dataSource={history}
                        pagination={false}
                        scroll={{ x: 640 }}
                        columns={[
                          { title: 'Date & Time', dataIndex: 'createdAt', key: 'date', width: 170, render: v => v ? dayjs(v).format('DD MMM YYYY, hh:mm A') : '—' },
                          {
                            title: 'Status Transition', key: 'transition', width: 220,
                            render: (_, r) => (
                              <Space size={4}>
                                <Tag>{r.fromStatus || 'INIT'}</Tag>
                                <span>&rarr;</span>
                                <Tag color="blue">{r.toStatus}</Tag>
                              </Space>
                            ),
                          },
                          { title: 'Changed By', dataIndex: ['user', 'name'], key: 'by', render: (v, r) => v || r.changedBy || 'System' },
                          { title: 'Remarks / Notes', dataIndex: 'remarks', key: 'rem', render: v => v || '—' },
                        ]}
                      />
                    )}
                  </div>
                ),
              },
            ]}
          />
        </div>
      ) : null}
    </Modal>
  );
};
