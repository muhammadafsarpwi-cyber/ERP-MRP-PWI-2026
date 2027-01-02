import React, { useEffect, useMemo, useState } from 'react';
import {
  App as AntApp,
  Button,
  Col,
  DatePicker,
  Divider,
  Input,
  InputNumber,
  Modal,
  Row,
  Segmented,
  Select,
  Space,
  Tooltip,
  theme,
} from 'antd';
import { CopyOutlined, DeleteOutlined, PlusOutlined, UndoOutlined, WhatsAppOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import apiService from '../../services/api';
import type { CustomerOption } from './useSalesMarketingData';
import {
  autoPackCount,
  autoWeight,
  buildDeliveryPlanWhatsApp,
  copyText,
  deliveryPlanApi,
  dropTotals,
  kgPerUnitFor,
  ordinal,
  packSizeFor,
  packWordOf,
  unitOfPlan,
  whatsAppUrl,
  type DeliveryPlan,
  type PlanDivision,
  type PlanItemOption,
} from './deliveryPlans';

interface FormItem {
  key: string;
  itemId: string | null;
  itemName: string;
  quantity: number;
  packSize: number | null;
  packCount: number | null;
  packCountManual: boolean;
  weightKg: number | null;
  weightManual: boolean;
  kgPerUnit: number | null;
}

interface FormDrop {
  key: string;
  deliveryDate: string | null;
  items: FormItem[];
}

let keySeq = 0;
const nextKey = () => `k${(keySeq += 1)}`;

const blankItem = (): FormItem => ({
  key: nextKey(),
  itemId: null,
  itemName: '',
  quantity: 0,
  packSize: null,
  packCount: null,
  packCountManual: false,
  weightKg: null,
  weightManual: false,
  kgPerUnit: null,
});

const blankDrop = (date: string | null): FormDrop => ({ key: nextKey(), deliveryDate: date, items: [blankItem()] });

interface Props {
  open: boolean;
  plan: DeliveryPlan | null;
  defaultDate: string;
  defaultDivision: PlanDivision;
  customers: CustomerOption[];
  divisionIdFor: (code: PlanDivision) => string | undefined;
  onClose: () => void;
  onSaved: (plan: DeliveryPlan) => void;
}

const DeliveryPlanModal: React.FC<Props> = ({ open, plan, defaultDate, defaultDivision, customers, divisionIdFor, onClose, onSaved }) => {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [division, setDivision] = useState<PlanDivision>(defaultDivision);
  const [planMonth, setPlanMonth] = useState<Dayjs>(dayjs(defaultDate).startOf('month'));
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [salesOrderId, setSalesOrderId] = useState<string | null>(null);
  const [drops, setDrops] = useState<FormDrop[]>([blankDrop(defaultDate)]);
  const [itemOptions, setItemOptions] = useState<PlanItemOption[]>([]);
  const [orderOptions, setOrderOptions] = useState<{ value: string; label: string }[]>([]);
  const [saving, setSaving] = useState(false);

  // Reset the form whenever the modal opens.
  useEffect(() => {
    if (!open) return;
    if (plan) {
      setCustomerId(plan.customerId);
      setDivision(plan.divisionCode);
      setPlanMonth(dayjs(plan.planMonth));
      setTitle(plan.title);
      setTitleTouched(true);
      setSalesOrderId(plan.salesOrderId);
      setDrops(
        plan.drops.map((d) => ({
          key: nextKey(),
          deliveryDate: d.deliveryDate,
          items: d.items.map((it) => ({
            key: nextKey(),
            itemId: it.itemId,
            itemName: it.itemName,
            quantity: it.quantity,
            packSize: it.packSize,
            packCount: it.packCount,
            packCountManual: it.packCountManual,
            weightKg: it.weightKg,
            weightManual: it.weightManual,
            kgPerUnit: it.weightKg && it.quantity ? it.weightKg / it.quantity : null,
          })),
        })),
      );
    } else {
      setCustomerId(null);
      setDivision(defaultDivision);
      setPlanMonth(dayjs(defaultDate).startOf('month'));
      setTitle('');
      setTitleTouched(false);
      setSalesOrderId(null);
      setDrops([blankDrop(defaultDate)]);
    }
  }, [open, plan, defaultDate, defaultDivision]);

  // Items for the chosen division.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    deliveryPlanApi
      .items(divisionIdFor(division))
      .then((rows) => !cancelled && setItemOptions(rows))
      .catch(() => !cancelled && setItemOptions([]));
    return () => {
      cancelled = true;
    };
  }, [open, division, divisionIdFor]);

  // Open sales orders of the chosen customer, for the optional link.
  useEffect(() => {
    if (!open || !customerId) {
      setOrderOptions([]);
      return;
    }
    let cancelled = false;
    const divisionId = divisionIdFor(division);
    apiService
      .get<any>('/sales/orders', { customerId, ...(divisionId ? { divisionId } : {}), limit: 100 }, { silent: true })
      .then((res: any) => {
        if (cancelled) return;
        const rows: any[] = Array.isArray(res?.data) ? res.data : [];
        setOrderOptions(
          rows
            .filter((o) => !['cancelled', 'closed'].includes(String(o.status || '').toLowerCase()))
            .map((o) => ({ value: String(o.id), label: `${o.orderNumber}${o.status ? ` · ${o.status}` : ''}` })),
        );
      })
      .catch(() => !cancelled && setOrderOptions([]));
    return () => {
      cancelled = true;
    };
  }, [open, customerId, division, divisionIdFor]);

  const customerName = useMemo(() => {
    const label = customers.find((c) => c.value === customerId)?.label || plan?.customerName || '';
    return label.includes(' · ') ? label.split(' · ').slice(1).join(' · ') : label;
  }, [customers, customerId, plan]);

  // Default title follows customer and month until the user edits it.
  useEffect(() => {
    if (!titleTouched) setTitle(`Delivery Schedule: ${planMonth.format('MMMM YYYY')}`);
  }, [planMonth, titleTouched]);

  const unit = unitOfPlan(division);
  const packWord = packWordOf(division);

  const updateItem = (dropKey: string, itemKey: string, patch: (it: FormItem) => FormItem) =>
    setDrops((ds) => ds.map((d) => (d.key !== dropKey ? d : { ...d, items: d.items.map((it) => (it.key === itemKey ? patch(it) : it)) })));

  const recalc = (it: FormItem): FormItem => ({
    ...it,
    packCount: it.packCountManual ? it.packCount : autoPackCount(it.quantity, it.packSize),
    weightKg: it.weightManual ? it.weightKg : autoWeight(it.quantity, it.kgPerUnit),
  });

  const pickItem = (dropKey: string, itemKey: string, itemId: string | null) => {
    const opt = itemOptions.find((o) => o.id === itemId) || null;
    updateItem(dropKey, itemKey, (it) =>
      recalc({
        ...it,
        itemId,
        itemName: opt ? `${opt.itemCode} ${opt.name}`.trim() : it.itemName,
        packSize: packSizeFor(division, opt),
        kgPerUnit: kgPerUnitFor(division, opt),
      }),
    );
  };

  const changeDivision = (next: PlanDivision) => {
    setDivision(next);
    // Units change (GRS ↔ M), so item choices and maths start over.
    setDrops((ds) => ds.map((d) => ({ ...d, items: [blankItem()] })));
    setSalesOrderId(null);
  };

  const previewPlan = {
    customerName: customerName || 'Customer',
    divisionCode: division,
    title,
    planMonth: planMonth.format('YYYY-MM-DD'),
    salesOrderNumber: orderOptions.find((o) => o.value === salesOrderId)?.label.split(' · ')[0] || null,
    drops: drops
      .filter((d) => d.deliveryDate)
      .map((d) => ({
        deliveryDate: d.deliveryDate as string,
        items: d.items
          .filter((it) => it.itemName && it.quantity > 0)
          .map((it) => ({ ...it, uom: unit, itemId: it.itemId })),
      })),
  };
  const whatsappText = buildDeliveryPlanWhatsApp(previewPlan);

  const validationError = (): string | null => {
    if (!customerId) return 'Select a customer.';
    if (!title.trim()) return 'Enter a plan title.';
    if (drops.length === 0) return 'Add at least one delivery.';
    for (let i = 0; i < drops.length; i += 1) {
      const d = drops[i];
      if (!d.deliveryDate) return `${ordinal(i + 1)} Delivery needs a date.`;
      const valid = d.items.filter((it) => it.itemName.trim() && it.quantity > 0);
      if (valid.length === 0) return `${ordinal(i + 1)} Delivery needs at least one item with a quantity.`;
    }
    return null;
  };

  const save = async () => {
    const problem = validationError();
    if (problem) {
      message.warning(problem);
      return;
    }
    setSaving(true);
    try {
      const payload = {
        customerId: customerId as string,
        divisionCode: division,
        divisionId: divisionIdFor(division) || null,
        title: title.trim(),
        planMonth: planMonth.startOf('month').format('YYYY-MM-DD'),
        salesOrderId: salesOrderId || null,
        drops: drops.map((d) => ({
          deliveryDate: d.deliveryDate as string,
          items: d.items
            .filter((it) => it.itemName.trim() && it.quantity > 0)
            .map((it) => ({
              itemId: it.itemId,
              itemName: it.itemName.trim(),
              quantity: Number(it.quantity),
              uom: unit,
              packSize: it.packSize,
              packCount: it.packCount,
              packCountManual: it.packCountManual,
              weightKg: it.weightKg,
              weightManual: it.weightManual,
            })),
        })),
      };
      const saved = plan ? await deliveryPlanApi.update(plan.id, payload) : await deliveryPlanApi.create(payload);
      message.success(plan ? 'Delivery plan updated' : 'Delivery plan saved');
      onSaved(saved);
    } catch (err: any) {
      message.error(err?.response?.data?.message || err?.message || 'Could not save the delivery plan.');
    } finally {
      setSaving(false);
    }
  };

  const label = (text: string) => (
    <div style={{ fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorTextSecondary, marginBottom: 4 }}>{text}</div>
  );

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={980}
      destroyOnHidden
      title={plan ? 'Edit Delivery Plan' : 'Add Delivery Plan'}
      footer={
        <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
          <Space>
            <Button
              icon={<CopyOutlined />}
              onClick={async () => {
                if (await copyText(whatsappText)) message.success('Schedule copied');
                else message.error('Could not copy the schedule');
              }}
            >
              Copy Schedule
            </Button>
            <Button icon={<WhatsAppOutlined />} onClick={() => window.open(whatsAppUrl(whatsappText), '_blank', 'noopener')}>
              WhatsApp
            </Button>
          </Space>
          <Space>
            <Button onClick={onClose}>Cancel</Button>
            <Button type="primary" loading={saving} onClick={save}>
              {plan ? 'Save Changes' : 'Save Delivery Plan'}
            </Button>
          </Space>
        </Space>
      }
    >
      <Row gutter={[16, 12]}>
        <Col xs={24} md={12}>
          {label('Customer')}
          <Select
            style={{ width: '100%' }}
            showSearch
            optionFilterProp="label"
            placeholder="Select customer"
            value={customerId ?? undefined}
            options={customers}
            onChange={(v) => {
              setCustomerId(v);
              setSalesOrderId(null);
            }}
          />
        </Col>
        <Col xs={24} md={12}>
          {label('Division')}
          <Segmented
            block
            value={division}
            onChange={(v) => changeDivision(v as PlanDivision)}
            options={[
              { label: 'Spoke (GRS · Cartons)', value: 'SPI' },
              { label: 'Control Cable (M · Coils)', value: 'CCD' },
            ]}
          />
        </Col>
        <Col xs={24} md={6}>
          {label('Plan Month')}
          <DatePicker
            picker="month"
            allowClear={false}
            format="MMMM YYYY"
            style={{ width: '100%' }}
            value={planMonth}
            onChange={(v) => v && setPlanMonth(v.startOf('month'))}
          />
        </Col>
        <Col xs={24} md={10}>
          {label('Plan Title')}
          <Input
            value={title}
            maxLength={200}
            onChange={(e) => {
              setTitle(e.target.value);
              setTitleTouched(true);
            }}
          />
        </Col>
        <Col xs={24} md={8}>
          {label('Linked Sales Order (optional)')}
          <Select
            style={{ width: '100%' }}
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder={customerId ? 'No linked order' : 'Select a customer first'}
            disabled={!customerId}
            value={salesOrderId ?? undefined}
            options={orderOptions}
            onChange={(v) => setSalesOrderId(v ?? null)}
          />
        </Col>
      </Row>

      <Divider style={{ margin: `${token.marginMD}px 0 ${token.marginSM}px` }} />

      <div style={{ display: 'flex', flexDirection: 'column', gap: token.marginSM, maxHeight: '46vh', overflowY: 'auto', paddingRight: 4 }}>
        {drops.map((drop, dIdx) => {
          const t = dropTotals({ deliveryDate: drop.deliveryDate || '', items: drop.items.map((it) => ({ ...it, uom: unit })) }, true);
          return (
            <div
              key={drop.key}
              style={{
                border: `1px solid ${token.colorBorderSecondary}`,
                borderLeft: `4px solid ${token.geekblue6}`,
                borderRadius: token.borderRadiusLG,
                padding: token.paddingSM,
                background: token.colorFillQuaternary,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: token.marginSM, flexWrap: 'wrap', marginBottom: 8 }}>
                <span
                  style={{
                    fontWeight: 700,
                    color: token.geekblue9,
                    background: token.geekblue1,
                    border: `1px solid ${token.geekblue6}`,
                    borderRadius: 12,
                    padding: '0 10px',
                  }}
                >
                  {ordinal(dIdx + 1)} Delivery
                </span>
                <DatePicker
                  format="DD-MMM-YYYY"
                  placeholder="Delivery date"
                  value={drop.deliveryDate ? dayjs(drop.deliveryDate) : null}
                  onChange={(v) =>
                    setDrops((ds) => ds.map((d) => (d.key === drop.key ? { ...d, deliveryDate: v ? v.format('YYYY-MM-DD') : null } : d)))
                  }
                />
                <span style={{ marginLeft: 'auto', fontSize: token.fontSizeSM, color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
                  {t.qty.toLocaleString('en-US')} {unit} · {t.packs != null && <>{t.packs.toLocaleString('en-US', { maximumFractionDigits: 2 })} {packWord} · </>}{' '}
                  {t.weight.toLocaleString('en-US', { maximumFractionDigits: 2 })} KG
                </span>
                <Tooltip title="Remove this delivery">
                  <Button
                    size="small"
                    type="text"
                    danger
                    icon={<DeleteOutlined />}
                    disabled={drops.length === 1}
                    onClick={() => setDrops((ds) => ds.filter((d) => d.key !== drop.key))}
                  />
                </Tooltip>
              </div>

              <Row gutter={8} style={{ fontSize: 11, fontWeight: 600, color: token.colorTextTertiary, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 }}>
                <Col span={9}>Item</Col>
                <Col span={4}>Quantity ({unit})</Col>
                <Col span={3}>{unit} per {division === 'CCD' ? 'Coil' : 'Carton'}</Col>
                <Col span={3}>{packWord}</Col>
                <Col span={4}>Weight (KG)</Col>
                <Col span={1} />
              </Row>
              {drop.items.map((it) => (
                <Row key={it.key} gutter={8} align="middle" style={{ marginBottom: 6 }}>
                  <Col span={9}>
                    <Select
                      style={{ width: '100%' }}
                      showSearch
                      allowClear
                      optionFilterProp="label"
                      placeholder="Select item"
                      value={it.itemId ?? undefined}
                      options={itemOptions.map((o) => ({ value: o.id, label: `${o.itemCode} · ${o.name}` }))}
                      onChange={(v) => pickItem(drop.key, it.key, v ?? null)}
                      notFoundContent={it.itemName && !it.itemId ? it.itemName : undefined}
                    />
                  </Col>
                  <Col span={4}>
                    <InputNumber
                      style={{ width: '100%' }}
                      min={0}
                      value={it.quantity || null}
                      onChange={(v) => updateItem(drop.key, it.key, (x) => recalc({ ...x, quantity: Number(v) || 0 }))}
                    />
                  </Col>
                  <Col span={3}>
                    <InputNumber
                      style={{ width: '100%' }}
                      min={0}
                      value={it.packSize}
                      onChange={(v) => updateItem(drop.key, it.key, (x) => recalc({ ...x, packSize: v === null ? null : Number(v) }))}
                    />
                  </Col>
                  <Col span={3}>
                    <InputNumber
                      style={{ width: '100%' }}
                      min={0}
                      value={it.packCount}
                      status={it.packCountManual ? 'warning' : undefined}
                      onChange={(v) => updateItem(drop.key, it.key, (x) => ({ ...x, packCount: v === null ? null : Number(v), packCountManual: true }))}
                    />
                  </Col>
                  <Col span={4}>
                    <Space.Compact style={{ width: '100%' }}>
                      <InputNumber
                        style={{ width: '100%' }}
                        min={0}
                        value={it.weightKg}
                        status={it.weightManual ? 'warning' : undefined}
                        placeholder={it.kgPerUnit ? undefined : 'Enter KG'}
                        onChange={(v) => updateItem(drop.key, it.key, (x) => ({ ...x, weightKg: v === null ? null : Number(v), weightManual: true }))}
                      />
                      {(it.weightManual || it.packCountManual) && (
                        <Tooltip title="Back to automatic cartons / coils and weight">
                          <Button
                            icon={<UndoOutlined />}
                            onClick={() => updateItem(drop.key, it.key, (x) => recalc({ ...x, weightManual: false, packCountManual: false }))}
                          />
                        </Tooltip>
                      )}
                    </Space.Compact>
                  </Col>
                  <Col span={1}>
                    <Button
                      size="small"
                      type="text"
                      icon={<DeleteOutlined />}
                      disabled={drop.items.length === 1}
                      onClick={() => setDrops((ds) => ds.map((d) => (d.key === drop.key ? { ...d, items: d.items.filter((x) => x.key !== it.key) } : d)))}
                    />
                  </Col>
                </Row>
              ))}
              <Button
                size="small"
                type="dashed"
                icon={<PlusOutlined />}
                onClick={() => setDrops((ds) => ds.map((d) => (d.key === drop.key ? { ...d, items: [...d.items, blankItem()] } : d)))}
              >
                Add Item
              </Button>
            </div>
          );
        })}
        <Button
          type="dashed"
          icon={<PlusOutlined />}
          onClick={() => {
            const last = drops[drops.length - 1]?.deliveryDate;
            setDrops((ds) => [...ds, blankDrop(last ? dayjs(last).add(7, 'day').format('YYYY-MM-DD') : null)]);
          }}
        >
          Add {ordinal(drops.length + 1)} Delivery
        </Button>
      </div>

      <Divider style={{ margin: `${token.marginMD}px 0 ${token.marginSM}px` }} />
      <div style={{ fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorTextSecondary, marginBottom: 4 }}>WhatsApp Preview</div>
      <pre
        style={{
          margin: 0,
          maxHeight: 180,
          overflow: 'auto',
          whiteSpace: 'pre-wrap',
          fontFamily: 'inherit',
          fontSize: token.fontSizeSM,
          background: token.colorFillTertiary,
          borderRadius: token.borderRadius,
          padding: token.paddingSM,
          color: token.colorText,
        }}
      >
        {whatsappText}
      </pre>
    </Modal>
  );
};

export default DeliveryPlanModal;
