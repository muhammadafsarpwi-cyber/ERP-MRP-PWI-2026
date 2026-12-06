import React from 'react';
import { BuildOutlined } from '@ant-design/icons';
import { PageHeader } from '../../components/shared';
import { NippleDemandStockBalanceCard } from '../../components/analytics/NippleDemandStockBalanceCard';

export default function PeLinerDemandBalancePage() {
  return (
    <div style={{ paddingBlock: 4 }}>
      <PageHeader title="PE Liner Demand & Stock Balance" icon={<BuildOutlined />}
        subtitle="Control Cable sales orders, finished goods stock and incoming PE Liner shipments" />
      <NippleDemandStockBalanceCard planner="pe-liner" marginTop={12} />
    </div>
  );
}
