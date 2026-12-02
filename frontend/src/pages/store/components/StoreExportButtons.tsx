import React from 'react';
import { App, Button, Space, Tooltip } from 'antd';
import { FilePdfOutlined, PrinterOutlined, WhatsAppOutlined } from '@ant-design/icons';
import {
  exportStoreReportPdf,
  printStoreReport,
  shareStoreReportWhatsApp,
  type StoreExportSpec,
} from '../../../utils/storeReportExport';

/** Print / PDF / WhatsApp buttons for a Store list screen. `getSpec` reads the rows currently shown. */
function StoreExportButtons<T>({
  getSpec,
  disabled,
}: {
  getSpec: () => StoreExportSpec<T> | Promise<StoreExportSpec<T>>;
  disabled?: boolean;
}) {
  const { message } = App.useApp();
  const [busy, setBusy] = React.useState(false);

  const run = async (action: 'print' | 'pdf' | 'whatsapp') => {
    setBusy(true);
    try {
      const spec = await getSpec();
      if (!spec.rows.length) {
        message.warning('There are no records to export for the selected filters.');
        return;
      }
      if (action === 'print') printStoreReport(spec);
      if (action === 'pdf') {
        exportStoreReportPdf(spec);
        message.success(`${spec.title} PDF downloaded.`);
      }
      if (action === 'whatsapp') {
        shareStoreReportWhatsApp(spec);
        message.success('Report summary copied and WhatsApp opened.');
      }
    } catch (err) {
      console.error(err);
      message.error('The report could not be exported. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Space size={6} wrap>
      <Tooltip title="Print">
        <Button icon={<PrinterOutlined />} onClick={() => void run('print')} disabled={disabled} loading={busy} aria-label="Print">
          Print
        </Button>
      </Tooltip>
      <Tooltip title="Download PDF">
        <Button icon={<FilePdfOutlined />} onClick={() => void run('pdf')} disabled={disabled} loading={busy} aria-label="Download PDF">
          PDF
        </Button>
      </Tooltip>
      <Tooltip title="Share on WhatsApp">
        <Button icon={<WhatsAppOutlined />} onClick={() => void run('whatsapp')} disabled={disabled} loading={busy} aria-label="Share on WhatsApp">
          WhatsApp
        </Button>
      </Tooltip>
    </Space>
  );
}

export default StoreExportButtons;
