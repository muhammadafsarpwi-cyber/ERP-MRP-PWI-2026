import React from 'react';
import { theme, Tooltip } from 'antd';
import { ShopOutlined, UserOutlined } from '@ant-design/icons';
import type { Party } from './reorderData';

/** Preferred supplier and linked customer of a store item. Both are optional. */
export default function PartyBadges({ supplier, customer, emptyText = '—' }: {
  supplier?: Party | null; customer?: Party | null; emptyText?: string;
}) {
  const { token } = theme.useToken();
  const badge = (kind: string, party: Party, icon: React.ReactNode, colors: { text: string; bg: string; border: string }) => (
    <Tooltip title={`${kind}: ${party.name} [${party.code}]`}>
      <span style={{
        display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: 210, padding: '2px 8px',
        borderRadius: token.borderRadiusSM, fontSize: token.fontSizeSM, fontWeight: 600,
        color: colors.text, background: colors.bg, border: `1px solid ${colors.border}`,
      }}>
        {icon}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{party.name}</span>
      </span>
    </Tooltip>
  );
  if (!supplier && !customer) {
    return <span style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{emptyText}</span>;
  }
  return <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
    {supplier && badge('Preferred supplier', supplier, <ShopOutlined aria-label="Preferred supplier" />,
      { text: token.colorPrimaryText, bg: token.colorPrimaryBg, border: token.colorPrimaryBorder })}
    {customer && badge('Linked customer', customer, <UserOutlined aria-label="Linked customer" />,
      { text: token.colorSuccessText, bg: token.colorSuccessBg, border: token.colorSuccessBorder })}
  </div>;
}
