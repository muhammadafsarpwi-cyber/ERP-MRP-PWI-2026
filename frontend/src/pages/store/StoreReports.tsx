import React from 'react';
import { Card, Row, Col, theme } from 'antd';
import type { GlobalToken } from 'antd';
import {
  BarChartOutlined,
  FileTextOutlined,
  ArrowUpOutlined,
  ArrowDownOutlined,
  SwapOutlined,
  EditOutlined,
  DatabaseOutlined,
  InboxOutlined,
  ClockCircleOutlined,
  RiseOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import PageHeader from '../../components/shared/PageHeader';

interface ReportCard {
  title: string;
  description: string;
  icon: React.ReactNode;
  path: string;
  color: string;
}

const reports: ReportCard[] = [
  { title: 'Store Inventory Report', description: 'View complete store inventory balances', icon: <DatabaseOutlined style={{ fontSize: 28 }} />, path: '/inventory/reports', color: 'colorPrimary' },
  { title: 'Store Stock Balance', description: 'Current stock levels per store', icon: <InboxOutlined style={{ fontSize: 28 }} />, path: '/store/stock-balance', color: 'colorSuccess' },
  { title: 'Store Stock Ledger & Aging', description: 'Item bin card with running balance, and idle stock by age', icon: <DatabaseOutlined style={{ fontSize: 28 }} />, path: '/store/ledger', color: 'colorInfo' },
  { title: 'Store Issue Note (SIN) Report', description: 'Store Issue Notes (SIN) issued from store', icon: <ArrowUpOutlined style={{ fontSize: 28 }} />, path: '/store/material-issues', color: 'colorError' },
  { title: 'Material Receive Report', description: 'Materials received into store', icon: <ArrowDownOutlined style={{ fontSize: 28 }} />, path: '/store/material-receipts', color: 'colorSuccess' },
  { title: 'GRN Report', description: 'Goods receipt notes', icon: <InboxOutlined style={{ fontSize: 28 }} />, path: '/store/material-receipts', color: 'colorWarning' },
  { title: 'Stock Transfer Report (STN)', description: 'Stock transfers between stores', icon: <SwapOutlined style={{ fontSize: 28 }} />, path: '/store/transfers', color: 'purple6' },
  { title: 'Stock Adjustment Report', description: 'Stock adjustments and corrections', icon: <EditOutlined style={{ fontSize: 28 }} />, path: '/inventory/adjustments', color: 'magenta6' },
  { title: 'Purchase Requisition Report', description: 'Purchase requisitions and status', icon: <FileTextOutlined style={{ fontSize: 28 }} />, path: '/procurement/requisitions', color: 'orange6' },
  { title: 'Material Request Report', description: 'All material requests and fulfillment', icon: <FileTextOutlined style={{ fontSize: 28 }} />, path: '/store/material-requests', color: 'colorPrimary' },
  { title: 'Pending Approval Report', description: 'Items pending approval across store', icon: <ClockCircleOutlined style={{ fontSize: 28 }} />, path: '/store/pending-approvals', color: 'colorError' },
  { title: 'Store Performance Dashboard', description: 'Store efficiency and fulfillment metrics', icon: <RiseOutlined style={{ fontSize: 28 }} />, path: '/store/dashboard', color: 'geekblue6' },
];

const StoreReports: React.FC = () => {
  const navigate = useNavigate();
  const { token } = theme.useToken();

  return (
    <div>
      <PageHeader icon={<BarChartOutlined />} title="Store Reports" />
      <div style={{ padding: '0 24px' }}>
        <Row gutter={[16, 16]}>
          {reports.map((report) => (
            <Col xs={24} sm={12} lg={8} key={report.title}>
              <Card
                hoverable
                onClick={() => navigate(report.path)}
                style={{ cursor: 'pointer', height: '100%' }}
              >
                <div style={{ textAlign: 'center', padding: '12px 0' }}>
                  <div style={{ color: String(token[report.color as keyof GlobalToken] ?? token.colorPrimary), marginBottom: 12 }}>{report.icon}</div>
                  <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 4 }}>{report.title}</div>
                  <div style={{ color: token.colorTextSecondary, fontSize: 13 }}>{report.description}</div>
                </div>
              </Card>
            </Col>
          ))}
        </Row>
      </div>
    </div>
  );
};

export default StoreReports;
