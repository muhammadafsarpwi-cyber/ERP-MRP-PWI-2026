import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Button, Card, Col, Input, Row, Tag, theme } from 'antd';
import { ClockCircleOutlined, FileDoneOutlined, FileSearchOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, TrophyOutlined } from '@ant-design/icons';
import { useHeaderActions } from '../../components/layout/headerActionsStore';
import apiService from '../../services/api';

interface Summary { total: number; awaiting: number; received: number; awarded: number; converted: number }

export function useSourcingSummary() {
  const [summary, setSummary] = useState<Summary>();
  const fetchCounts = useCallback(async () => {
    try {
      const res = await apiService.get<{ data: Summary }>('/procurement/quotations/statement-summary');
      setSummary(res.data);
    } catch { setSummary(undefined); }
  }, []);
  return { summary, fetchCounts };
}

const label = (status: string) => status.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

export function StatusTag({ status }: { status: string }) {
  const { token } = theme.useToken();
  const [color, background] = ['SELECTED', 'AWARDED', 'QUOTED'].includes(status)
    ? [token.colorSuccessText, token.colorSuccessBg]
    : ['REJECTED', 'EXPIRED', 'CANCELLED', 'DECLINED'].includes(status)
      ? [token.colorErrorText, token.colorErrorBg] : [token.colorPrimaryText, token.colorPrimaryBg];
  return <Tag bordered={false} style={{ color, background, fontWeight: 600 }}>{label(status)}</Tag>;
}

interface Props {
  rfq: boolean;
  summary?: Summary;
  statuses: string[];
  active: string;
  onStatus: (status: string) => void;
  onSearch: (search: string) => void;
  onRefresh: () => void;
  onCreate: () => void;
  children?: React.ReactNode;
}

export function SourcingHeader({ rfq, summary, statuses, active, onStatus, onSearch, onRefresh, onCreate, children }: Props) {
  const { token } = theme.useToken();
  const [draft, setDraft] = useState('');
  // The workspace keeps inactive registers mounted. Each owns only its own header.
  const callbacks = useRef({ onCreate, onRefresh });
  useLayoutEffect(() => {
    callbacks.current = { onCreate, onRefresh };
  }, [onCreate, onRefresh]);

  useLayoutEffect(() => {
    const tab = rfq ? '/procurement/rfqs' : '/procurement/quotations';
    const header = useHeaderActions.getState();
    header.claimActionsSlot(tab);
    header.setHeaderTitle(rfq ? 'Request for Quotations' : 'Supplier Quotations', undefined, tab);
    header.setHeaderActions([
      {
        key: 'create',
        node: <Button type="primary" icon={<PlusOutlined />} onClick={() => callbacks.current.onCreate()}>
          {rfq ? 'Create Request for Quotation' : 'Create Supplier Quotation'}
        </Button>,
      },
      {
        key: 'refresh',
        node: <Button icon={<ReloadOutlined />} onClick={() => callbacks.current.onRefresh()}>Refresh</Button>,
      },
    ], tab);
    return () => {
      header.clearHeaderActions(tab);
      header.clearHeaderTitle(tab);
      header.releaseActionsSlot(tab);
    };
  }, [rfq]);

  const number = (n?: number) => n?.toLocaleString('en-PK') ?? '—';
  const metrics = [
    { name: 'Total RFQs', value: number(summary?.total), icon: <FileSearchOutlined /> },
    { name: 'Awaiting Quotes', value: number(summary?.awaiting), icon: <ClockCircleOutlined /> },
    { name: 'Quotes Received', value: number(summary?.received), icon: <FileDoneOutlined /> },
    { name: 'Awarded / Converted to PO', value: number(summary?.awarded) + ' / ' + number(summary?.converted), icon: <TrophyOutlined /> },
  ];
  const flex: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'center', justifyContent: 'space-between' };
  return <>
    <Row gutter={[20, 20]}>
      {metrics.map(({ name, value, icon }, i) => <Col xs={12} lg={6} key={name}>
        <Card style={{ height: '100%', borderRadius: token.borderRadiusLG, boxShadow: token.boxShadowTertiary,
          background: i ? token.colorBgContainer : token.colorPrimary, borderColor: i ? token.colorBorderSecondary : token.colorPrimary }}>
          <div style={{ fontSize: token.fontSizeSM, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.6,
            color: i ? token.colorTextSecondary : token.colorTextLightSolid }}>{name}</div>
          <div style={{ ...flex, marginTop: 8, gap: 4, fontSize: token.fontSizeHeading2, fontWeight: 700,
            color: i ? token.colorText : token.colorTextLightSolid }}>
            {value}<span style={{ color: i ? token.colorPrimary : token.colorTextLightSolid, fontSize: 20 }}>{icon}</span>
          </div>
        </Card>
      </Col>)}
    </Row>
    <div style={{ ...flex, justifyContent: 'flex-start', gap: 6, padding: 6, borderRadius: 24,
      background: token.colorFillAlter, border: '1px solid ' + token.colorBorder }}>
      {['ALL', ...statuses].map(s => <Button key={s} shape="round" aria-pressed={active === s}
        type={active === s ? 'primary' : 'default'} onClick={() => onStatus(s)}
        style={{ flex: '1 0 auto', fontWeight: 600, boxShadow: s === active ? token.boxShadowSecondary : undefined }}>
        {s === 'ALL' ? (rfq ? 'All RFQs' : 'All Quotations') : label(s)}
      </Button>)}
    </div>
    <div style={flex}>
      <form style={{ display: 'flex', gap: 8, flex: '1 1 300px', maxWidth: 510 }} onSubmit={e => { e.preventDefault(); onSearch(draft.trim()); }}>
        <Input allowClear prefix={<SearchOutlined />} placeholder={rfq ? 'Search RFQs' : 'Search quotations'}
          value={draft} onChange={e => setDraft(e.target.value)} />
        <Button htmlType="submit">Apply Filters</Button>
      </form>
      {children}
    </div>
  </>;
}
