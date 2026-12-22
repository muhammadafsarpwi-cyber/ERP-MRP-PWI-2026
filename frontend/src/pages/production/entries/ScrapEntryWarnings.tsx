import React from 'react';
import { Alert, Button, Checkbox, Form, Input, Space, theme } from 'antd';

const PROCESS_SCRAP_STAGE = /pvc|extru|straight|swag|header|wire draw|drawing|cutting|flatten|^spoke$/i;
const NO_PROCESS_SCRAP_STAGE = /spiral|pack|plat/i;

export function expectsProcessScrap(departmentName?: string | null, itemCode?: string | null, machineNo?: string | null): boolean {
  const stage = departmentName?.trim() || '';
  if (NO_PROCESS_SCRAP_STAGE.test(stage) || /^WIP-CS/i.test(itemCode || '') || /HAND.PACK/i.test(machineNo || '')) return false;
  return !stage || PROCESS_SCRAP_STAGE.test(stage);
}

export function productionUnit(code?: string | null, family?: string | null): 'KG' | 'M' | 'PCS' | null {
  const unit = code?.trim().toUpperCase();
  if (unit) {
    if (/^(KG|KGS|KGM|KILOGRAMS?)$/.test(unit)) return 'KG';
    if (/^(M|MTR|METERS?|METRES?)$/.test(unit)) return 'M';
    if (/^(PCS|PC|PIECES?|EA|NOS|NO|UNIT|GRS|GROSS)$/.test(unit)) return 'PCS';
    return null;
  }
  if (family === 'WEIGHT') return 'KG';
  if (family === 'LENGTH') return 'M';
  if (family === 'COUNT') return 'PCS';
  return null;
}

interface OutputWeight {
  weightPerMeter?: number | string | null;
  weightPerPiece?: number | string | null;
  piecesPerKg?: number | string | null;
}

export function productionQtyToKg(quantity: number, uom: string, item: OutputWeight | null | undefined): number | null {
  if (quantity === 0) return 0;
  switch (productionUnit(uom)) {
    case 'KG': return quantity;
    case 'M': return Number(item?.weightPerMeter) > 0 ? quantity * Number(item?.weightPerMeter) : null;
    case 'PCS': {
      const pieces = /^(GRS|GROSS)$/i.test(uom) ? quantity * 144 : quantity;
      const weight = Number(item?.weightPerPiece);
      const piecesPerKg = Number(item?.piecesPerKg);
      return weight > 0 ? pieces * weight : piecesPerKg > 0 ? pieces / piecesPerKg : null;
    }
    default: return null;
  }
}

export function formatRejectionPercent(percent: number): string {
  return percent.toLocaleString('en-US', { maximumFractionDigits: 6 }) + '%';
}

interface ScrapOutput {
  produced: number;
  rejected: number;
  producedKg: number | null;
  label?: string;
}

export function checkProductionScrap(outputs: ScrapOutput[], processScrapKg: number, processScrapAllowed: boolean) {
  const excess = outputs.find(({ rejected, produced }) => rejected > produced);
  const highestRejection = outputs.reduce((highest, { produced, rejected }) =>
    produced > 0 ? Math.max(highest, rejected / produced * 100) : highest, 0);
  let error: string | undefined;
  if (excess) {
    error = 'Product rejection cannot exceed good production' + (excess.label ? ' for ' + excess.label : '') + '.';
  } else if (processScrapKg > 0) {
    if (!processScrapAllowed) {
      error = 'Process scrap is unavailable for this production stage.';
    } else if (outputs.some(({ producedKg }) => producedKg === null)) {
      error = 'A production weight conversion to KG is required to validate process scrap.';
    } else if (Math.round(processScrapKg * 10000) >= Math.round(outputs.reduce((sum, output) => sum + (output.producedKg ?? 0), 0) * 10000)) {
      error = 'Process scrap must be less than good production weight in KG.';
    }
  }
  return { error, highestRejection };
}

export const ScrapEntryWarnings: React.FC<{
  check: ReturnType<typeof checkProductionScrap>;
  clearProcessScrap?: () => void;
}> = ({ check, clearProcessScrap }) => {
  const { token } = theme.useToken();
  if (!check.error && check.highestRejection <= 5) return null;
  return (
    <Space direction="vertical" size={token.marginXS} style={{ width: '100%', marginBlock: token.marginSM }}>
      {check.error && (
        <Alert type="error" showIcon message={check.error}
          action={clearProcessScrap && <Button size="small" onClick={clearProcessScrap}>Clear Process Scrap</Button>} />
      )}
      {check.highestRejection > 5 && (
        <>
          <Alert type="error" showIcon message={'High rejection: ' + formatRejectionPercent(check.highestRejection)}
            description="Product rejection exceeds 5% of good production. Verify the quantity and record the defect before saving." />
          <Form.Item name="rejectionVerified" valuePropName="checked" style={{ marginBottom: 0 }}
            rules={[{ validator: (_, value) => value === true ? Promise.resolve() : Promise.reject(new Error('Verify the rejection quantity.')) }]}>
            <Checkbox>I verified the rejection quantity</Checkbox>
          </Form.Item>
          <Form.Item name="rejectionVerificationReason" label="Defect or Rejection Reason"
            rules={[{ required: true, whitespace: true, message: 'Enter a defect or rejection reason.' }]} style={{ marginBottom: 0 }}>
            <Input.TextArea rows={2} placeholder="Describe the defect" />
          </Form.Item>
        </>
      )}
    </Space>
  );
};

export default ScrapEntryWarnings;

