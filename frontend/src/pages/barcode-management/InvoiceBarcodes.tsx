import React from 'react';
import { Descriptions } from 'antd';
import { apiService } from '../../services/api';
import EntityBarcodeList from './EntityBarcodeList';
import { BarcodeEntityType } from './types';

export interface InvoiceBarcodeDetail {
  invoiceNo: string;
  invoiceDate?: string;
  status?: string;
  customer?: { companyName?: string };
  divisionName?: string;
}

export async function loadInvoiceBarcodeDetail(entityId: string): Promise<InvoiceBarcodeDetail> {
  const response = await apiService.get<{ data: InvoiceBarcodeDetail }>('/sales/invoices/' + entityId);
  return response.data;
}

export function InvoiceBarcodeDetails({ invoice }: { invoice: InvoiceBarcodeDetail }) {
  return (
    <Descriptions size="small" column={{ xs: 1, sm: 2 }}>
      <Descriptions.Item label="Invoice Number">{invoice.invoiceNo || '—'}</Descriptions.Item>
      <Descriptions.Item label="Customer">{invoice.customer?.companyName || '—'}</Descriptions.Item>
      <Descriptions.Item label="Invoice Date">{invoice.invoiceDate || '—'}</Descriptions.Item>
      <Descriptions.Item label="Division">{invoice.divisionName || '—'}</Descriptions.Item>
      <Descriptions.Item label="Invoice Status">{invoice.status || '—'}</Descriptions.Item>
    </Descriptions>
  );
}

const InvoiceBarcodes: React.FC = () => (
  <EntityBarcodeList
    entityType={BarcodeEntityType.INVOICE}
    title="Invoice Barcodes"
    loadEntityDetail={loadInvoiceBarcodeDetail}
    renderEntityDetail={(invoice: InvoiceBarcodeDetail) => <InvoiceBarcodeDetails invoice={invoice} />}
  />
);

export default InvoiceBarcodes;
