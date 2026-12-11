import React from 'react';
import { Alert, Space, theme } from 'antd';

/**
 * Stages where off-cuts / trimmings (Process Scrap, KG) are part of the
 * process: PVC extrusion and the cutting stages of the spoke and wire lines.
 * Spiral, Packing, Plating and similar stages do not produce cutting scrap.
 */
const PROCESS_SCRAP_STAGE_PATTERN = /pvc|extru|straight|swag|header|wire draw|drawing|cutting|flatten/i;

export function expectsProcessScrap(departmentName?: string | null): boolean {
  const name = String(departmentName ?? '').trim();
  if (!name) return true;
  if (/pack|plat/i.test(name) && !/cutting/i.test(name)) return false;
  if (/^spoke$/i.test(name)) return true;
  return PROCESS_SCRAP_STAGE_PATTERN.test(name);
}

interface ScrapEntryWarningsProps {
  departmentName?: string | null;
  processScrapKg?: number | string | null;
  producedQty?: number | string | null;
  scrapQty?: number | string | null;
  uomLabel?: string | null;
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Non-blocking data-entry warnings for scrap fields on production entries. */
export const ScrapEntryWarnings: React.FC<ScrapEntryWarningsProps> = ({
  departmentName,
  processScrapKg,
  producedQty,
  scrapQty,
  uomLabel,
}) => {
  const { token } = theme.useToken();
  const proc = num(processScrapKg);
  const produced = num(producedQty);
  const scrap = num(scrapQty);
  const unit = (uomLabel || '').trim();
  const stage = String(departmentName ?? '').trim();

  const warnings: Array<{ key: string; message: string; description: string }> = [];

  if (proc > 0 && !expectsProcessScrap(stage)) {
    warnings.push({
      key: 'stage',
      message: `Process Scrap is not expected on the ${stage || 'selected'} stage`,
      description:
        'Process Scrap (KG) is for cutting off-cuts and trimmings (e.g. PVC, Straightener, Swagging). ' +
        'Record rejected product as Product Rejection instead, and check this value was not typed in the wrong field.',
    });
  }
  if (proc > 0 && produced > 0 && Math.abs(proc - produced) < 1e-6) {
    warnings.push({
      key: 'same',
      message: 'Process Scrap equals the produced quantity',
      description: `Process Scrap is ${proc} KG and production is ${produced}${unit ? ` ${unit}` : ''}. This usually means the produced quantity was entered in the scrap field.`,
    });
  }
  if (scrap > 0 && produced > 0 && scrap > produced) {
    warnings.push({
      key: 'over',
      message: 'Rejection is greater than production',
      description: `Product Rejection (${scrap}${unit ? ` ${unit}` : ''}) is more than the good production (${produced}${unit ? ` ${unit}` : ''}). Please confirm both quantities.`,
    });
  }

  if (warnings.length === 0) return null;
  return (
    <Space direction="vertical" size={token.marginXS} style={{ width: '100%', marginTop: token.marginSM }}>
      {warnings.map((w) => (
        <Alert key={w.key} type="warning" showIcon message={w.message} description={w.description} />
      ))}
    </Space>
  );
};

export default ScrapEntryWarnings;
