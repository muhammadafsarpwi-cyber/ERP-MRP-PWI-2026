import React from 'react';
import { Descriptions } from 'antd';
import { apiService } from '../../services/api';
import EntityBarcodeList from './EntityBarcodeList';
import { formatBarcodeNumber } from './formatBarcodeNumber';
import { BarcodeEntityType } from './types';

export interface SupplierBarcodeDetail {
  supplierCode: string;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  leadTimeDays: number | string | null;
  status: string;
}

export async function loadSupplierBarcodeDetail(entityId: string): Promise<SupplierBarcodeDetail> {
  const response = await apiService.get<{ data: SupplierBarcodeDetail }>('/procurement/suppliers/' + entityId);
  return response.data;
}

export function SupplierBarcodeDetails({ supplier }: { supplier: SupplierBarcodeDetail }) {
  return (
    <Descriptions size="small" column={{ xs: 1, sm: 2 }}>
      <Descriptions.Item label="Supplier Code">{supplier.supplierCode || '—'}</Descriptions.Item>
      <Descriptions.Item label="Supplier Name">{supplier.name || '—'}</Descriptions.Item>
      <Descriptions.Item label="Contact Person">{supplier.contactPerson || '—'}</Descriptions.Item>
      <Descriptions.Item label="Phone">{supplier.phone || '—'}</Descriptions.Item>
      <Descriptions.Item label="Email">{supplier.email || '—'}</Descriptions.Item>
      <Descriptions.Item label="Lead Time (Days)">{formatBarcodeNumber(supplier.leadTimeDays)}</Descriptions.Item>
      <Descriptions.Item label="Supplier Status">{supplier.status === 'ACTIVE' ? 'Active' : supplier.status || '—'}</Descriptions.Item>
    </Descriptions>
  );
}

const SupplierBarcodes: React.FC = () => (
  <EntityBarcodeList
    entityType={BarcodeEntityType.SUPPLIER}
    title="Supplier Barcodes"
    loadEntityDetail={loadSupplierBarcodeDetail}
    renderEntityDetail={(supplier: SupplierBarcodeDetail) => <SupplierBarcodeDetails supplier={supplier} />}
  />
);

export default SupplierBarcodes;
