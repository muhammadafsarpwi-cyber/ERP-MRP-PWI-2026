import React from 'react';
import { Alert, Button, Descriptions, Modal } from 'antd';
import { ArrowRightOutlined } from '@ant-design/icons';
import { GlobalLoading } from '../shared';
import type { ItemOverview, ItemRoute, ProductionFlowInfo } from '../../services/dashboardService';
import { fmtFigure, titleCase, useDashboardVars } from './dashboardHomeUi';

interface ItemDetailModalProps {
  open: boolean;
  loading: boolean;
  item: ItemOverview | null;
  route: ItemRoute | null;
  onClose: () => void;
  onOpenItemMaster: () => void;
}

const rupees = (value: number | null): string =>
  value == null ? '—' : `Rs. ${Number(value).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const Step: React.FC<{ label: string; title: string; lines?: Array<string | null | undefined | false>; current?: boolean }> = ({
  label, title, lines = [], current,
}) => (
  <div className={`dh-step${current ? ' dh-step--current' : ''}`}>
    <span className="dh-label">{label}</span>
    <strong title={title}>{title}</strong>
    {lines.filter(Boolean).map((line) => <span key={String(line)}>{line}</span>)}
  </div>
);

const Arrow: React.FC = () => <ArrowRightOutlined className="dh-steps__arrow" aria-hidden="true" />;

const wireLine = (mm?: number | null) => mm != null && `Wire ${mm} mm`;
const strip = (flow: ProductionFlowInfo) =>
  (flow.thicknessMm != null || flow.widthMm != null) && `Flattened ${flow.thicknessMm ?? '—'} × ${flow.widthMm ?? '—'} mm`;

const RouteView: React.FC<{ item: ItemOverview; flow?: ProductionFlowInfo | null; onOpenItemMaster: () => void }> = ({
  item, flow, onOpenItemMaster,
}) => {
  if (flow?.inputItem) {
    const { inputItem, outputItem } = flow;
    return (
      <>
        <div className="dh-steps">
          <Step
            label="Input material"
            title={inputItem.name}
            lines={[inputItem.itemCode, inputItem.uom && `Unit ${inputItem.uom}`, wireLine(inputItem.wireSizeMm), inputItem.departmentName && `From ${inputItem.departmentName}`]}
          />
          <Arrow />
          <Step label="Operation" title={flow.operationName || 'Manufacturing'} lines={[flow.departmentName || 'Production']} />
          <Arrow />
          <Step
            current
            label="This item"
            title={outputItem.name}
            lines={[outputItem.itemCode, outputItem.uom && `Unit ${outputItem.uom}`, wireLine(outputItem.wireSizeMm), outputItem.departmentName]}
          />
        </div>
        {flow.chain?.length > 1 && (
          <>
            <h4 className="dh-subhead">Full chain, {flow.chain.length} stages</h4>
            <div className="dh-steps">
              {flow.chain.map((stage, i) => (
                <React.Fragment key={stage.itemId}>
                  {i > 0 && <Arrow />}
                  <Step current={stage.isCurrent} label={stage.stageName} title={stage.itemCode} lines={[stage.itemName]} />
                </React.Fragment>
              ))}
            </div>
          </>
        )}
      </>
    );
  }

  if (flow?.isRawMaterial) {
    if (!flow.processes?.length && !flow.finalProduct) {
      return <Alert type="info" showIcon message="Raw material with no upstream route" description="It is held in the store and used as input for later stages." />;
    }
    return (
      <>
        <p className="dh-route-meta">
          {[flow.routeTypeName && `Route ${flow.routeTypeName}`, wireLine(flow.wireSizeMm ?? item.wireSizeMm), strip(flow)].filter(Boolean).join(' · ')}
        </p>
        <div className="dh-steps">
          <Step current label="Starting material" title={item.name} lines={[item.itemCode]} />
          {flow.processes?.map((process) => (
            <React.Fragment key={process.step}>
              <Arrow />
              <Step label={`Step ${process.step}`} title={process.name} />
            </React.Fragment>
          ))}
          <Arrow />
          <Step label="Final product" title={flow.finalProduct || 'Finished product'} lines={[flow.packingNextStep && `Next: ${flow.packingNextStep}`]} />
        </div>
      </>
    );
  }

  if (!flow?.hasConfiguredRoute) {
    return (
      <Alert
        type="warning"
        showIcon
        message="No production route set up"
        description="Set the input material in Item Master to define where this item is made."
        action={<Button size="small" onClick={onOpenItemMaster}>Open Item Master</Button>}
      />
    );
  }
  return <Alert type="info" showIcon message="No routing operations defined for this item" />;
};

const ItemDetailModal: React.FC<ItemDetailModalProps> = ({ open, loading, item, route, onClose, onOpenItemMaster }) => {
  const vars = useDashboardVars();
  const unit = item?.uom ? ` ${item.uom}` : '';

  return (
    <Modal
      title={item ? `${item.itemCode} · ${item.name}` : 'Item details'}
      open={open}
      onCancel={onClose}
      width={760}
      footer={[
        <Button key="close" onClick={onClose}>Close</Button>,
        <Button key="items" type="primary" onClick={onOpenItemMaster}>Open Item Master</Button>,
      ]}
    >
      {loading ? (
        <GlobalLoading title="Loading item" subtitle="Stock and production route" minHeight={260} />
      ) : item && (
        <div className="dh-item-detail" style={vars}>
          <Descriptions bordered size="small" column={{ xs: 1, sm: 2 }}>
            <Descriptions.Item label="Department">{item.departmentName || '—'}</Descriptions.Item>
            <Descriptions.Item label="Type">{titleCase(item.itemType)}</Descriptions.Item>
            <Descriptions.Item label="Status">{titleCase(item.status)}</Descriptions.Item>
            <Descriptions.Item label="Manufacturable">{item.isManufacturable ? 'Yes' : 'No'}</Descriptions.Item>
            <Descriptions.Item label="On Hand">{fmtFigure(item.stock?.onHand ?? 0, 2)}{unit}</Descriptions.Item>
            <Descriptions.Item label="Reserved">{fmtFigure(item.stock?.reserved ?? 0, 2)}{unit}</Descriptions.Item>
            <Descriptions.Item label="Available">{fmtFigure(item.stock?.available ?? 0, 2)}{unit}</Descriptions.Item>
            <Descriptions.Item label="Minimum Stock">
              {item.minimumStockLevel == null ? '—' : `${fmtFigure(item.minimumStockLevel, 2)}${unit}`}
            </Descriptions.Item>
            <Descriptions.Item label="Cost Price">{rupees(item.costPrice)}</Descriptions.Item>
            <Descriptions.Item label="Selling Price">{rupees(item.sellingPrice)}</Descriptions.Item>
          </Descriptions>
          {route && (
            <>
              <h3 className="dh-subhead">Production route</h3>
              <RouteView item={item} flow={route.productionFlow} onOpenItemMaster={onOpenItemMaster} />
            </>
          )}
        </div>
      )}
    </Modal>
  );
};

export default ItemDetailModal;
