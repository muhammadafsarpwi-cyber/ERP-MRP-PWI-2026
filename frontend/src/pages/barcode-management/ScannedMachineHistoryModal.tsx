import { Workspace, quantities, useRows } from './ProfileWorkspace';
import { LiveTools, useRead, type Tool } from './ScanProfiles';
import LoadingState from '../../components/shared/LoadingState';
import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Col, Descriptions, Empty, Row, Space, Table, Tabs, Tag, Typography, theme } from 'antd';
import type { TableColumnsType, TableProps } from 'antd';
import { PrinterOutlined, ToolOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { apiService } from '../../services/api';
import EntityLabel from './EntityLabel';
import { DraggableResizableModal } from '../../components/shared';
import { formatBarcodeNumber as quantity } from './formatBarcodeNumber';

const { Title, Text } = Typography;
const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Karachi' });

function formatDate(value: string | null): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return (value.length === 10 ? date : dateTime).format(parsed);
}

function englishStatus(status: string): string {
  return status.toLowerCase().split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

type HistorySection = 'production' | 'maintenance' | 'parts' | 'tooling';

interface MachineOverview {
  machine: {
    id: string;
    machineCode: string;
    machineName: string;
    division: string | null;
    section: string | null;
    department: string | null;
    status: string;
    barcode: string;
    currency: string;
  };
  access: Record<HistorySection | 'cost', boolean>;
  summary: {
    production: { total: number; achievement: number | null; mixedUnits: boolean } | null;
    maintenance: {
      total: number; open: number; closed: number; cancelled: number;
      downtimeHours: number; openBreakdowns: number; latestOpenCard: string | null;
    } | null;
    partCount: number | null;
    toolCount: number | null;
  };
}

interface ProductionRow {
  id: string;
  date: string;
  shift: string | null;
  itemCode: string | null;
  itemName: string | null;
  uom: string | null;
  target: number;
  actual: number;
  achievement: number | null;
  rejection: number;
  remarks: string | null;
}

interface MaintenanceRow {
  id: string;
  jobCardNo: string;
  bookNumber: string | null;
  reportedAt: string;
  fault: string | null;
  category: string | null;
  type: string;
  status: string;
  downtimeMinutes: number;
  technicians: string[];
  creator: string | null;
}

interface PartRow {
  id: string;
  code: string | null;
  name: string | null;
  issuedAt: string;
  reference: string;
  source: string;
  status: string;
  quantity: number;
  uom: string | null;
  cost: number | null;
}

interface ToolRow {
  id: string;
  code: string;
  name: string | null;
  serial: string;
  run: number | null;
  slot: string | null;
  installedAt: string | null;
  status: string;
  usage: number | null;
  expectedLife: number | null;
  uom: string | null;
  cost: number | null;
  sessions: Array<{ number: number; installedAt: string; removedAt: string | null; usage: number }>;
}

interface HistoryPage<T> {
  rows: T[];
  total: number;
}

function historyError(error: unknown, fallback: string): string {
  const status = (error as { response?: { status?: number } })?.response?.status;
  if (status === 403) return 'You do not have access to this history.';
  if (status === 404) return 'Machine not found in your organization scope.';
  return fallback;
}

function HistoryTable<T extends { id: string }>({
  machineId, section, columns, empty, expandable,
}: {
  machineId: string;
  section: HistorySection;
  columns: TableColumnsType<T>;
  empty: string;
  expandable?: TableProps<T>['expandable'];
}) {
  const [paging, setPaging] = useState({ page: 1, pageSize: 25 });
  const [data, setData] = useState<HistoryPage<T>>({ rows: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError(null);
    setData((previous) => ({ rows: [], total: previous.total }));
    apiService.get<{ data: HistoryPage<T> }>('/machines/' + machineId + '/lifecycle/' + section, paging)
      .then((response) => { if (current) setData(response.data); })
      .catch((reason) => { if (current) setError(historyError(reason, 'Unable to load this history.')); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [machineId, section, paging, attempt]);

  if (error) {
    return <Alert type="error" showIcon message={error} action={<Button onClick={() => setAttempt(attempt + 1)}>Retry</Button>} />;
  }

  if (loading) return <LoadingState size="large" title="Loading Machine History" />;
  return (
    <Table<T>
      rowKey="id"
      size="small"
      scroll={{ x: 'max-content' }}
      columns={columns}
      dataSource={data.rows}
      expandable={expandable}
      locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={empty} /> }}
      pagination={{
        current: paging.page,
        pageSize: paging.pageSize,
        total: data.total,
        pageSizeOptions: [25, 50, 100],
        showSizeChanger: true,
        showTotal: (total, [from, to]) => total ? from + '–' + to + ' of ' + total + ' records' : '0 records',
        onChange: (page, pageSize) => setPaging({ page: pageSize === paging.pageSize ? page : 1, pageSize }),
      }}
    />
  );
}

const productionColumns: TableColumnsType<ProductionRow> = [
  { title: 'Date', dataIndex: 'date', render: formatDate },
  { title: 'Shift', dataIndex: 'shift', render: (value) => value || '—' },
  { title: 'Item', render: (_, row) => <RecordName code={row.itemCode} name={row.itemName} /> },
  { title: 'Target', align: 'right', render: (_, row) => quantity(row.target, row.uom) },
  { title: 'Actual', align: 'right', render: (_, row) => quantity(row.actual, row.uom) },
  { title: 'Achievement', align: 'right', render: (_, row) => quantity(row.achievement, '%') },
  { title: 'Rejection', align: 'right', render: (_, row) => quantity(row.rejection, row.uom) },
  { title: 'Remarks', dataIndex: 'remarks', width: 260, render: (value) => value || '—' },
];

const maintenanceColumns: TableColumnsType<MaintenanceRow> = [
  { title: 'Job Card Number', render: (_, row) => <Link to={'/maintenance/job-cards/' + row.id}>{row.jobCardNo}</Link> },
  { title: 'Book Number', dataIndex: 'bookNumber', render: (value) => value || '—' },
  { title: 'Reported (PKT)', dataIndex: 'reportedAt', render: formatDate },
  {
    title: 'Fault and Category', width: 290,
    render: (_, row) => <RecordName name={row.fault} code={[englishStatus(row.type), row.category].filter(Boolean).join(' / ')} />,
  },
  { title: 'Downtime', align: 'right', render: (_, row) => quantity(row.downtimeMinutes / 60, 'h') },
  { title: 'Status', dataIndex: 'status', render: englishStatus },
  { title: 'Technicians', width: 190, render: (_, row) => row.technicians.join(', ') || '—' },
  { title: 'Reported or Created By', dataIndex: 'creator', render: (value) => value || '—' },
];

function RecordName({ name, code }: { name: string | null; code: string | null }) {
  return (
    <Space direction="vertical" size={0}>
      <Text>{name || code || '—'}</Text>
      {name && code && <Text type="secondary">{code}</Text>}
    </Space>
  );
}

function PartsAndTooling({ overview }: { overview: MachineOverview }) {
  const { machine, access } = overview;
  const money = /^[A-Z]{3}$/.test(machine.currency)
    ? new Intl.NumberFormat('en-GB', {
        style: 'currency', currency: machine.currency, minimumFractionDigits: 0, maximumFractionDigits: 2,
      })
    : number;
  const renderCost = (value: number | null) => value == null ? '—' : money.format(value);
  const partColumns: TableColumnsType<PartRow> = [
    { title: 'Part', render: (_, row) => <RecordName code={row.code} name={row.name} /> },
    { title: 'Issued Date', dataIndex: 'issuedAt', render: formatDate },
    { title: 'Source', render: (_, row) => <RecordName name={row.source} code={row.reference} /> },
    { title: 'Quantity Issued', align: 'right', render: (_, row) => quantity(row.quantity, row.uom) },
    { title: 'Status', dataIndex: 'status' },
    ...(access.cost ? [{ title: 'Recorded Cost', dataIndex: 'cost', align: 'right' as const, render: renderCost }] : []),
  ];
  const toolingColumns: TableColumnsType<ToolRow> = [
    { title: 'Component or Tool', render: (_, row) => <RecordName name={row.name} code={row.code} /> },
    { title: 'Serial or Tool Code', dataIndex: 'serial' },
    { title: 'First Installed', dataIndex: 'installedAt', render: formatDate },
    { title: 'Run', dataIndex: 'run', render: (value) => value ?? '—' },
    { title: 'Slot', dataIndex: 'slot', render: (value) => value || '—' },
    { title: 'Usage on This Machine', align: 'right', render: (_, row) => quantity(row.usage, row.uom) },
    { title: 'Expected Life', align: 'right', render: (_, row) => quantity(row.expectedLife, row.uom) },
    { title: 'Status', dataIndex: 'status' },
    ...(access.cost ? [{ title: 'Recorded Unit Cost', dataIndex: 'cost', align: 'right' as const, render: renderCost }] : []),
  ];

  if (!access.parts && !access.tooling) return <NoHistoryAccess />;
  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <section>
        <Title level={5}>Issued Spare Parts and Materials</Title>
        {access.parts
          ? <HistoryTable machineId={machine.id} section="parts" columns={partColumns} empty="No issued parts on record." />
          : <NoHistoryAccess />}
      </section>
      <section>
        <Title level={5}>Component Changes and Tooling Life</Title>
        {access.tooling ? (
          <HistoryTable
            machineId={machine.id}
            section="tooling"
            columns={toolingColumns}
            empty="No component or tooling runs on record."
            expandable={{
              rowExpandable: (row) => row.sessions.length > 0,
              expandedRowRender: (row) => (
                <Table
                  rowKey="number"
                  size="small"
                  pagination={false}
                  dataSource={row.sessions}
                  columns={[
                    { title: 'Mounting Session', dataIndex: 'number' },
                    { title: 'Installed', dataIndex: 'installedAt', render: formatDate },
                    { title: 'Removed', dataIndex: 'removedAt', render: formatDate },
                    { title: 'Usage', dataIndex: 'usage', render: (value: number) => quantity(value, row.uom) },
                  ]}
                />
              ),
            }}
          />
        ) : <NoHistoryAccess />}
      </section>
    </Space>
  );
}

function NoHistoryAccess() {
  return <Alert showIcon type="info" message="You do not have access to this history." />;
}

interface MachineLifecycleContentProps {
  machineId: string;
  barcodeValue?: string;
}

export function MachineLifecycleContent({ machineId, barcodeValue }: MachineLifecycleContentProps) {
  const { token } = theme.useToken();
  const [overview, setOverview] = useState<MachineOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [printOpen, setPrintOpen] = useState(false);

  useEffect(() => {
    let current = true;
    setOverview(null);
    setError(null);
    setPrintOpen(false);
    apiService.get<{ data: MachineOverview }>('/machines/' + machineId + '/lifecycle')
      .then((response) => { if (current) setOverview(response.data); })
      .catch((reason) => { if (current) setError(historyError(reason, 'Unable to load the machine lifecycle history.')); });
    return () => { current = false; };
  }, [machineId, attempt]);

  const accessForId = overview?.machine.id === machineId ? overview.access : undefined;
  const base = '/machines/' + machineId + '/lifecycle/';
  const production = useRows<ProductionRow>(accessForId?.production ? base + 'production' : undefined);
  const history = useRows<ToolRow>(accessForId?.cost && accessForId.tooling ? base + 'tooling' : undefined);
  const tools = useRead<Tool[]>(accessForId?.tooling ? '/machine-tooling/active-tools?limit=500&machineId=' + machineId : undefined);
  if (error) {
    return <Alert type="error" showIcon message={error} action={<Button onClick={() => setAttempt(attempt + 1)}>Retry</Button>} />;
  }
  if (!overview || overview.machine.id !== machineId) {
    return <LoadingState size="large" title="Loading Machine History" />;
  }

  const { machine, summary, access } = overview;
  const underMaintenance = machine.status === 'MAINTENANCE' ||
    (machine.status === 'ACTIVE' && (summary.maintenance?.openBreakdowns ?? 0) > 0);
  const status = underMaintenance ? 'Under Maintenance' : englishStatus(machine.status);
  const statusColor = underMaintenance ? token.colorWarningText
    : machine.status === 'ACTIVE' ? token.colorSuccessText : token.colorTextSecondary;
  const statusBackground = underMaintenance ? token.colorWarningBg
    : machine.status === 'ACTIVE' ? token.colorSuccessBg : token.colorFillAlter;
  const cost = history?.every(t => t.cost != null && Number.isFinite(Number(t.cost))) ? history.reduce((n,t) => n + Number(t.cost),0) : undefined;
  const table = { size: 'small', rowKey: 'id', scroll: { x: 'max-content' }, pagination: { pageSize: 15 } } as const;
  return (
    <>
      <Workspace metrics={[
        ['Total Production Output', production && quantities(production.map(p => ({value:p.actual,unit:p.uom || undefined}))),
          summary.production && number.format(summary.production.total) + ' entries' +
            (summary.production.achievement == null ? '' : ' / ' + quantity(summary.production.achievement) + '% achievement')],
        ['Active Tools', tools?.total ?? tools?.data?.length,
          cost == null ? 'Total tooling cost unavailable' : 'Total tooling cost: ' + machine.currency + ' ' + number.format(cost)],
        ['Total Maintenance Job Cards',summary.maintenance?.total,summary.maintenance && number.format(summary.maintenance.open) + ' open'],
        ['Total Downtime Hours',summary.maintenance && quantity(summary.maintenance.downtimeHours, 'h'),'Recorded job-card hours'],
      ]} tabs={[
        {key:'live',label:'Live Tooling & Bearings',children:access.tooling ? <LiveTools tools={tools}/> : <NoHistoryAccess />},
        {key:'output',label:'Production History',children:production
          ? <Table<ProductionRow> {...table} columns={productionColumns} dataSource={production}/>
          : !access.production ? <NoHistoryAccess /> : production === null
            ? <Alert type="warning" message="Production history is unavailable." /> : <LoadingState title="Loading Production History" />},
        {key:'jobs',label:'Maintenance Job Cards',children:access.maintenance
          ? <HistoryTable machineId={machine.id} section="maintenance" columns={maintenanceColumns} empty="No job cards on record."/> : <NoHistoryAccess />},
        {key:'downtime',label:'Downtime Logs',children:access.maintenance ? <Downtime machineId={machine.id}/> : <NoHistoryAccess />},
        {key:'parts',label:'Parts & Tooling Life',children:<PartsAndTooling overview={overview}/>},
        {key:'machine',label:'Machine Details',children:<>
          <Space wrap><Title level={4}>{machine.machineName}</Title>
            <Tag style={{color:statusColor,background:statusBackground,borderColor:token.colorBorder}}>{status}</Tag>
            <Button icon={<PrinterOutlined />} onClick={() => setPrintOpen(true)}>Print QR or Code 128 Label</Button>
          </Space>
        <Descriptions size="small" column={{ xs: 1, sm: 2, xl: 4 }} style={{ marginTop: token.marginMD }}>
          <Descriptions.Item label="Machine Code">{machine.machineCode}</Descriptions.Item>
          <Descriptions.Item label="Division">{machine.division || '—'}</Descriptions.Item>
          <Descriptions.Item label="Section">{machine.section || '—'}</Descriptions.Item>
          <Descriptions.Item label="Department">{machine.department || '—'}</Descriptions.Item>
        </Descriptions>
        </>},
      ]} />
      <EntityLabel entityType="MACHINE"
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        itemCode={machine.machineCode}
        itemName={machine.machineName}
        barcode={barcodeValue || machine.barcode}
      />
    </>
  );
}

const ScannedMachineHistoryModal: React.FC<MachineLifecycleContentProps & { open: boolean; onClose: () => void }> = ({
  open, onClose, machineId, barcodeValue,
}) => (
  <DraggableResizableModal
    open={open}
    onCancel={onClose}
    width={1150}
    height={740}
    minWidth={520}
    minHeight={480}
    centered
    allowMaximize
    allowMinimize
    title={<Space><ToolOutlined /> Machine Lifecycle History</Space>}
    footer={<Button onClick={onClose}>Close</Button>}
  >
    {open && <MachineLifecycleContent key={machineId} machineId={machineId} barcodeValue={barcodeValue} />}
  </DraggableResizableModal>
);

export { ScannedMachineHistoryModal };
export default ScannedMachineHistoryModal;

function Downtime({machineId}: {machineId:string}) {
  const rows = useRows<MaintenanceRow>('/machines/' + machineId + '/lifecycle/maintenance');
  if (rows === undefined) return <LoadingState title="Loading Downtime Logs" />;
  if (!rows) return <Alert type="warning" message="Downtime history is unavailable." />;
  return <Table<MaintenanceRow> size="small" rowKey="id" scroll={{x:'max-content'}} pagination={{pageSize:15}}
    columns={maintenanceColumns.filter(col => ['Job Card Number','Reported (PKT)','Fault and Category','Downtime','Status'].includes(String(col.title)))}
    dataSource={rows.filter(row => row.downtimeMinutes > 0)} />;
}
