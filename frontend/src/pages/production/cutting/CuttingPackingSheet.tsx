import React, { useEffect, useRef, useState } from 'react';
import { Alert, App, AutoComplete, Button, DatePicker, Form, Input, InputNumber, Select, theme } from 'antd';
import dayjs from 'dayjs';
import type { Dayjs } from 'dayjs';
import { Link } from 'react-router-dom';
import { FinanceSheetFrame, RequiredField } from '../../../components/finance/FinanceSheet';
import { EngineeringSheetModal } from '../../../components/procurement/EngineeringSheetForm';
import { SheetCancelButton } from '../../../components/procurement/SheetCloseGuard';
import { nameCode } from '../../../components/sales/SheetGuide';
import { LoadingState } from '../../../components/shared';
import apiService from '../../../services/api';
import { formatApiError } from '../../../utils/apiError';
import { formatNumber } from '../../../utils/numberFormat';
import { StockBadge } from '../../store/components/StoreEntrySheet';
import { CutFigures } from './CutFigures';
import {
  calculateCut, CUTTING_URL, cutLengthFromItem, defaultWeightPerMetre, fetchCuttingFormData, piecesFrom,
  type CuttingEntry, type CuttingFormData, type NamedRef, type StockItem,
} from './cutData';
import './cutting.css';

interface SheetValues {
  entryDate: Dayjs;
  shiftId: string;
  stationNo: string;
  operators: string[];
  warehouseId: string;
  inputItemId: string;
  inputMetres: number;
  outputItemId: string;
  cutLengthMm: number;
  outputPcs: number;
  weightPerMetre: number;
  runningHours: number;
  overtimeHours?: number;
  targetPcs?: number;
  remarks?: string;
}

const option = (ref: NamedRef) => ({ value: ref.id, label: nameCode(ref.name, ref.code) });
const picker = { showSearch: true, optionFilterProp: 'label' } as const;

/** A saved item, store or shift stays selectable after it was switched off in its master. */
function withSaved<T extends NamedRef>(list: T[], saved: NamedRef | null | undefined, rest: Omit<T, keyof NamedRef>): T[] {
  return saved && !list.some((x) => x.id === saved.id) ? [...list, { ...rest, ...saved } as T] : list;
}
/** Required and more than zero, with one plain message for both. */
const moreThanZero = (message: string) => ({
  required: true, validator: (_: unknown, value?: number | null) => (Number(value) > 0 ? Promise.resolve() : Promise.reject(new Error(message))),
});
const NO_STOCK = { weightPerPiece: null, finishedWeightPerMetre: null, weightPerMetre: null, stock: {} };

const SheetTitle = ({ entry }: { entry?: CuttingEntry }) => {
  const { token } = theme.useToken();
  return <div className="sheet-title" style={{ lineHeight: 1.3, fontVariantNumeric: 'tabular-nums' }}>
    <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.09em', textTransform: 'uppercase', color: token.colorTextSecondary }}>
      Control Cable · Cut to Length · {entry ? 'Edit' : 'New'}
    </div>
    <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorTextHeading }}>
      {entry?.entryNumber ?? 'CCD Cutting & Packing'}
    </div>
  </div>;
};

/** Mounted while open, so every opening reads live stock. */
export default function CuttingPackingSheet({ entry, onClose, onSaved }: {
  entry?: CuttingEntry; onClose: () => void; onSaved: () => void;
}) {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const [form] = Form.useForm<SheetValues>();
  const [data, setData] = useState<CuttingFormData>();
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  // Pieces and weight follow the other fields until the operator types their own.
  const typed = useRef({ pieces: false, weight: false });
  const v = (Form.useWatch([], form) ?? {}) as Partial<SheetValues>;

  useEffect(() => {
    const controller = new AbortController();
    setLoadError('');
    fetchCuttingFormData(controller.signal)
      .then((loaded) => {
        setData({
          ...loaded,
          warehouses: withSaved(loaded.warehouses, entry?.warehouse, {}),
          shifts: withSaved(loaded.shifts, entry?.shift, { plannedHours: 0 }),
          coils: withSaved<StockItem>(loaded.coils, entry?.inputItem, NO_STOCK),
          cutItems: withSaved<StockItem>(loaded.cutItems, entry?.outputItem, NO_STOCK),
        });
      })
      .catch((err) => { if (!controller.signal.aborted) setLoadError(formatApiError(err, 'The form could not be loaded.')); });
    return () => controller.abort();
  }, [entry, attempt]);

  useEffect(() => {
    if (!data) return;
    if (entry) {
      form.setFieldsValue({
        ...entry, entryDate: dayjs(entry.entryDate), operators: entry.operatorName.split('/'),
        targetPcs: entry.targetPcs || undefined, remarks: entry.remarks ?? undefined,
      });
      const standard = defaultWeightPerMetre(
        data.coils.find((c) => c.id === entry.inputItemId), data.cutItems.find((c) => c.id === entry.outputItemId), entry.cutLengthMm);
      typed.current = {
        pieces: entry.outputPcs !== piecesFrom(entry.inputMetres, entry.cutLengthMm),
        weight: entry.weightPerMetre !== standard,
      };
    } else {
      form.setFieldsValue({ entryDate: dayjs(data.today), stationNo: data.stations[0], warehouseId: data.warehouses[0]?.id });
    }
  }, [data, entry, form]);

  const piece = data?.cutItems.find((c) => c.id === v.outputItemId);
  /** Metres free to cut. An edit first gives its own coil back, so that length counts again. */
  const metresFree = ({ inputItemId, warehouseId }: Partial<SheetValues>) => {
    const item = data?.coils.find((c) => c.id === inputItemId);
    if (!item || !warehouseId) return undefined;
    return (item.stock[warehouseId] ?? 0)
      + (entry?.inputItemId === inputItemId && entry?.warehouseId === warehouseId ? entry?.inputMetres ?? 0 : 0);
  };
  const available = metresFree(v);

  const cut = calculateCut(v);
  const short = cut.scrapMetres !== undefined && cut.scrapMetres < 0;
  const scrapShare = cut.scrapMetres !== undefined && !short && v.inputMetres ? (cut.scrapMetres / v.inputMetres) * 100 : undefined;

  /** Runs after any coil, item or length change. The form already holds the new value. */
  const follow = () => {
    const now = form.getFieldsValue();
    if (!typed.current.pieces) form.setFieldValue('outputPcs', piecesFrom(now.inputMetres, now.cutLengthMm));
    if (!typed.current.weight) {
      form.setFieldValue('weightPerMetre', defaultWeightPerMetre(
        data?.coils.find((c) => c.id === now.inputItemId), data?.cutItems.find((c) => c.id === now.outputItemId), now.cutLengthMm));
    }
    const filled = (['inputMetres', 'outputPcs'] as const).filter((name) => form.getFieldValue(name));
    if (filled.length) form.validateFields(filled).catch(() => undefined);
  };

  const chooseCutItem = (id: string) => {
    if (!form.getFieldValue('cutLengthMm')) form.setFieldValue('cutLengthMm', cutLengthFromItem(data?.cutItems.find((c) => c.id === id)));
    follow();
  };

  const save = async () => {
    let values: SheetValues;
    try {
      values = await form.validateFields();
    } catch {
      message.warning('Complete the fields marked in red.');
      return;
    }
    const { operators, entryDate, ...rest } = values;
    const payload = {
      ...rest,
      entryDate: entryDate.format('YYYY-MM-DD'),
      operatorName: operators.join('/'),
      overtimeHours: rest.overtimeHours ?? 0,
      targetPcs: rest.targetPcs ?? 0,
      remarks: rest.remarks ?? '',
    };
    setSaving(true);
    try {
      const result = entry
        ? await apiService.put<{ message: string }>(`${CUTTING_URL}/${entry.id}`, payload)
        : await apiService.post<{ message: string }>(CUTTING_URL, payload);
      message.success(`${result.message} Stock and Daily Production Entry are up to date.`);
      onSaved();
    } catch (err) {
      message.error(formatApiError(err, 'The entry could not be saved.'));
    } finally {
      setSaving(false);
    }
  };

  const stockOption = (unit: string, list: StockItem[]) => ({
    ...picker,
    options: list.map(option),
    optionRender: (o: { value?: string | number; label?: React.ReactNode }) => <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.label}</span>
      {v.warehouseId && <StockBadge quantity={list.find((i) => i.id === o.value)?.stock[v.warehouseId] ?? 0} unit={unit} />}
    </div>,
  });

  const locked = (label: string, ref: NamedRef) => <Form.Item label={label} className="fin-filled">
    <Input value={nameCode(ref.name, ref.code)} readOnly tabIndex={-1} />
  </Form.Item>;

  return <EngineeringSheetModal
    open
    title={<SheetTitle entry={entry} />}
    minimizedTitle="CCD Cutting & Packing"
    onCancel={onClose}
    width={1080}
    height={840}
    footer={[
      <SheetCancelButton key="cancel" />,
      <Button key="save" type="primary" loading={saving} disabled={!data} onClick={save} style={{ fontWeight: 600 }}>
        {entry ? 'Save changes' : 'Post entry'}
      </Button>,
    ]}
  >
    {loadError && <Alert type="error" showIcon message={loadError}
      action={<Button size="small" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>} />}
    {!data && !loadError && <LoadingState />}
    {data && <FinanceSheetFrame form={form}>
      {!data.cutItems.length && <Alert type="warning" showIcon style={{ marginBottom: 24 }}
        message="There are no cut-length items yet"
        description={<>Add each cut length to <Link to="/master-data/items">Products & Items</Link> as a Control Cable
          Finished Good with PCS as its base unit, then open this form again.</>} />}

      <h3>Run</h3>
      <div className="sheet-fields">
        {locked('Division', data.division)}
        {locked('Department', data.department)}
        <RequiredField name="entryDate" label="Date" rules={[{ required: true, message: 'Select a date' }]}>
          <DatePicker format="DD/MM/YYYY" placeholder="DD/MM/YYYY" allowClear={false}
            disabledDate={(d) => d.format('YYYY-MM-DD') > data.today} />
        </RequiredField>
        <RequiredField name="shiftId" label="Shift" rules={[{ required: true, message: 'Select a shift' }]}>
          <Select {...picker} placeholder="Select a shift" options={data.shifts.map(option)} />
        </RequiredField>
        <RequiredField name="stationNo" label="Cutting station" rules={[{ required: true, whitespace: true, message: 'Enter the station' }]}>
          <AutoComplete options={data.stations.map((value) => ({ value }))} maxLength={50} placeholder="CUT-01" />
        </RequiredField>
        <RequiredField name="operators" label="Operator" normalize={(list?: string[]) => (list?.length ? list : undefined)}
          rules={[{ required: true, message: 'Select at least one operator' }]}>
          <Select mode="tags" tokenSeparators={['/', ',']} placeholder="Select or type operator names" optionFilterProp="label"
            optionLabelProp="value" options={data.operators.map((o) => ({ value: o.name, label: nameCode(o.name, o.code) }))} />
        </RequiredField>
      </div>

      <h3>Coil and cut</h3>
      <div className="sheet-fields">
        <RequiredField name="warehouseId" label="Finished Goods store" className="fin-wide"
          extra="The coil leaves this store and the cut pieces enter it."
          rules={[{ required: true, message: 'Select the store' }]}>
          <Select {...picker} placeholder="Select the store" options={data.warehouses.map(option)} onChange={follow} />
        </RequiredField>
        <RequiredField name="inputItemId" label="Input coil" rules={[{ required: true, message: 'Select the input coil' }]}
          extra={available !== undefined && <StockBadge quantity={available} unit="M" />}>
          <Select {...stockOption('M', data.coils)} placeholder="Select a finished coil" onChange={follow} />
        </RequiredField>
        <RequiredField name="inputMetres" label="Coil length used (M)" extra="Include the scrap. This length leaves stock."
          rules={[
            moreThanZero('Enter the coil length used'),
            // Reads the form, not this render: it also runs right after the coil or store changes.
            { validator: (_, value) => {
              const free = metresFree(form.getFieldsValue());
              return value && free !== undefined && value > free + 1e-6
                ? Promise.reject(new Error(`Only ${formatNumber(free)} M is in this store`)) : Promise.resolve();
            } },
          ]}>
          <InputNumber min={0} precision={2} placeholder="0" onChange={follow} />
        </RequiredField>
        <RequiredField name="outputItemId" label="Cut-length item" rules={[{ required: true, message: 'Select the cut-length item' }]}
          extra={piece && <StockBadge quantity={(v.warehouseId && piece.stock[v.warehouseId]) || 0} unit="PCS" />}>
          <Select {...stockOption('PCS', data.cutItems)} placeholder="Select a finished cut piece" onChange={chooseCutItem}
            notFoundContent="No cut-length items in Products & Items" />
        </RequiredField>
        <RequiredField name="cutLengthMm" label="Cut length (mm)" rules={[moreThanZero('Enter the cut length')]}>
          <InputNumber min={1} precision={2} placeholder="675" onChange={follow} />
        </RequiredField>
        <RequiredField name="outputPcs" label="Output pieces (PCS)" extra="Good pieces only. Filled from the coil length until you change it."
          rules={[
            moreThanZero('Enter the output pieces'),
            { validator: () => {
              const { netMetres, scrapMetres } = calculateCut(form.getFieldsValue());
              return scrapMetres !== undefined && scrapMetres < 0
                ? Promise.reject(new Error(`These pieces need ${formatNumber(netMetres)} M, more than the coil length used`)) : Promise.resolve();
            } },
          ]}>
          <InputNumber min={0} precision={0} placeholder="0" onChange={(value) => { typed.current.pieces = value !== null; }} />
        </RequiredField>
        <RequiredField name="weightPerMetre" label="Weight per metre (KG/M)" extra="From Item Master when it is set there."
          normalize={(value?: number | null) => (value ? Math.round(value * 1e6) / 1e6 : value)}
          rules={[moreThanZero('Enter the weight per metre')]}>
          <InputNumber<number> min={0} max={1000} step={0.001} placeholder="0.000000"
            onChange={(value) => { typed.current.weight = value !== null; }} />
        </RequiredField>
      </div>

      <section aria-label="Calculated cut" style={{
        marginBottom: 24, padding: '20px 24px', borderRadius: 12, background: token.colorFillAlter, border: `1px solid ${token.colorBorderSecondary}`,
        '--cut-net': token.colorPrimary, '--cut-scrap': token.colorWarning, '--cut-empty': token.colorFillSecondary,
      } as React.CSSProperties}>
        <CutFigures live items={[
          { label: 'Output Pieces', value: cut.pieces, unit: 'PCS' },
          { label: 'Equivalent Metres', value: cut.netMetres, unit: 'M' },
          { label: 'Calculated Weight', value: cut.weightKg, unit: 'KG' },
          {
            label: 'Cutting Scrap / Variance', value: cut.scrapMetres, unit: 'M', tone: short ? 'error' : cut.scrapMetres ? 'warning' : undefined,
            note: short ? 'Coil length is too short' : scrapShare !== undefined ? `${formatNumber(scrapShare)}% of the coil length` : undefined,
          },
        ]} />
        <div className="cut-coil" aria-hidden="true">
          {scrapShare !== undefined && <>
            <span className="cut-coil-net" style={{ flexGrow: 100 - scrapShare }} />
            <span className="cut-coil-scrap" style={{ flexGrow: scrapShare }} />
          </>}
        </div>
      </section>

      <h3>Time and notes</h3>
      <div className="sheet-fields">
        <RequiredField name="runningHours" label="Running hours" extra="Time this cut took, overtime included."
          rules={[moreThanZero('Enter the running hours')]}>
          <InputNumber min={0} max={24} precision={2} placeholder="0" />
        </RequiredField>
        <Form.Item name="overtimeHours" label="Overtime hours" dependencies={['runningHours']}
          rules={[{ validator: (_, value) => ((value ?? 0) > (form.getFieldValue('runningHours') ?? 24)
            ? Promise.reject(new Error('Overtime cannot be more than the running hours')) : Promise.resolve()) }]}>
          <InputNumber min={0} max={24} precision={2} placeholder="0" />
        </Form.Item>
        <Form.Item name="targetPcs" label="Target pieces (PCS)" extra="Optional. Used for achievement in the daily report.">
          <InputNumber min={0} precision={0} placeholder="0" />
        </Form.Item>
        <Form.Item name="remarks" label="Remarks">
          <Input maxLength={500} placeholder="Optional" />
        </Form.Item>
      </div>
    </FinanceSheetFrame>}
  </EngineeringSheetModal>;
}
