import apiService from '../../services/api';

interface QuotationFields {
  id: string;
  supplierId?: string;
  supplierName?: string;
  supplier?: string | { id?: string; name?: string } | null;
  vendorName?: string;
  quotationNumber?: string;
  quotationCode?: string;
  code?: string;
}

function identity(quote: QuotationFields) {
  const supplier = typeof quote.supplier === 'string' ? undefined : quote.supplier;
  return {
    name: quote.supplierName?.trim() || supplier?.name?.trim() || quote.vendorName?.trim()
      || (typeof quote.supplier === 'string' ? quote.supplier.trim() : ''),
    code: quote.quotationNumber?.trim() || quote.code?.trim() || quote.quotationCode?.trim(),
    supplierId: quote.supplierId || supplier?.id,
  };
}

// Never infer a bidder from the parent RFQ or the position of an invited supplier.
export async function resolveQuotationIdentity<T extends QuotationFields>(
  quote: T, rfqTitle: string | undefined, signal: AbortSignal,
) {
  let { name, code, supplierId } = identity(quote);
  // Cross-RFQ selections lack a common title to check against. Verify a
  // flattened legacy string against its own quotation in that case.
  const unlinkedLabel = !rfqTitle && !supplierId && typeof quote.supplier === 'string'
    && !quote.supplierName?.trim() && !quote.vendorName?.trim();
  if (!name || !code || unlinkedLabel || name.toLowerCase() === rfqTitle?.trim().toLowerCase()) {
    const { data } = await apiService.get<{ data: QuotationFields }>(
      '/procurement/quotations/' + encodeURIComponent(quote.id), undefined, { signal });
    const detail = identity(data);
    if (data.id !== quote.id || (supplierId && detail.supplierId && detail.supplierId !== supplierId)) {
      throw new Error('The quotation supplier changed. Reopen the comparison.');
    }
    const linked = typeof data.supplier === 'object' ? data.supplier : null;
    name = linked?.name?.trim() || detail.name;
    code = detail.code || code;
    supplierId = detail.supplierId || supplierId;
  }
  if (!name && supplierId) {
    const { data } = await apiService.get<{ data: { id: string; name: string } }>(
      '/procurement/suppliers/' + encodeURIComponent(supplierId), undefined, { signal });
    if (data.id === supplierId) name = data.name?.trim();
  }
  if (!name || !code) throw new Error('Could not verify the supplier and quotation number for this bid.');
  return { ...quote, supplier: name, code, supplierId };
}
