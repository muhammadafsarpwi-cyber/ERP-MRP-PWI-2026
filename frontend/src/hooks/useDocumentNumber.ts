import { useEffect, useRef } from 'react';
import { Form } from 'antd';
import type { FormInstance } from 'antd';
import dayjs from 'dayjs';
import apiService from '../services/api';

export type DocumentType = 'PR' | 'RFQ' | 'QT' | 'GRN' | 'PRET' | 'INV';

/**
 * Fills `field` of a new document form with the next number, for example
 * RFQ-SPD-20261225-0007. The number follows the division, and the date in
 * `dateField` when given. A number the user typed is kept. The server confirms
 * the number on save and may move on to the next one.
 */
export function useDocumentNumber({ form, field, type, active, companyId, dateField }: {
  form: FormInstance;
  field: string;
  type: DocumentType;
  /** The form is open for a new document. */
  active: boolean;
  companyId?: string;
  dateField?: string;
}) {
  const divisionId: string | undefined = Form.useWatch('divisionId', form);
  const dateValue = Form.useWatch(dateField ?? '__noDate', form);
  const date = dateField && dateValue ? dayjs(dateValue).format('YYYY-MM-DD') : undefined;
  const filled = useRef<string>();

  useEffect(() => {
    if (!active) {
      filled.current = undefined;
      return undefined;
    }
    let current = true;
    void (async () => {
      let number: string;
      try {
        const res = await apiService.get<{ data: { number: string } }>(
          '/procurement/document-numbers/next', { type, divisionId, companyId: companyId || undefined, date }, { silent: true },
        );
        number = res.data.number;
      } catch {
        // The server moves a number that is already in use on to the next free one.
        number = filled.current ?? `${type}-${dayjs(date).format('YYYYMMDD')}-0001`;
      }
      const shown = form.getFieldValue(field);
      if (!current || (shown && shown !== filled.current)) return;
      filled.current = number;
      form.setFieldValue(field, number);
    })();
    return () => { current = false; };
  }, [active, companyId, date, divisionId, field, form, type]);
}
