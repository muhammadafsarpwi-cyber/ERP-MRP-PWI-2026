import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, type InputRef, QRCode, theme, message } from 'antd';
import {
  ArrowRightOutlined, BankOutlined, BarcodeOutlined, BuildOutlined, CarOutlined,
  CopyOutlined, DatabaseOutlined, DownloadOutlined, FileTextOutlined, HomeOutlined,
  PrinterOutlined, QrcodeOutlined, ReloadOutlined, ScanOutlined, SearchOutlined,
  SyncOutlined, TeamOutlined, ToolOutlined, UserOutlined, AuditOutlined,
} from '@ant-design/icons';
import { Link, useNavigate } from 'react-router-dom';
import BarcodeScanner from '../../components/shared/BarcodeScanner';
import { usePermission } from '../../hooks/usePermission';
import { apiService } from '../../services/api';
import { BARCODE_SCAN_PATH, buildEntityQrUrl, parseBarcodeInput } from '../../utils/barcodeUrl';
import type { BarcodeStats } from './types';

const categories: {
  key: Exclude<keyof BarcodeStats, 'total'>;
  label: string;
  path: string;
  icon: typeof BarcodeOutlined;
  permission?: string;
}[] = [
  { key: 'ITEM', label: 'Item Barcodes', path: 'items', icon: DatabaseOutlined },
  { key: 'MACHINE', label: 'Machine Barcodes', path: 'machines', icon: ToolOutlined },
  { key: 'PRODUCTION_ENTRY', label: 'Production Barcodes', path: 'production', icon: BuildOutlined },
  { key: 'CUSTOMER', label: 'Customer Barcodes', path: 'customers', icon: TeamOutlined },
  { key: 'SUPPLIER', label: 'Supplier Barcodes', path: 'suppliers', icon: BankOutlined, permission: 'procurement.supplier.view' },
  { key: 'WAREHOUSE', label: 'Warehouse Barcodes', path: 'warehouses', icon: HomeOutlined },
  { key: 'EMPLOYEE', label: 'Employee Barcodes', path: 'employees', icon: UserOutlined },
  { key: 'JOB_CARD', label: 'Job Card Barcodes', path: 'job-cards', icon: AuditOutlined },
  { key: 'GATE_PASS', label: 'Gate Pass Barcodes', path: 'gate-passes', icon: CarOutlined, permission: 'sales.deliveries.view' },
  { key: 'INVOICE', label: 'Invoice Barcodes', path: 'invoices', icon: FileTextOutlined, permission: 'sales.invoices.view' },
];

// Consistent dark modules on light paper, independent of the active UI mode.
const paper = theme.getDesignToken();

function MobileAccessCard() {
  const origin = window.location.origin;
  const qr = useRef<HTMLDivElement>(null);

  const png = () => {
    const source = qr.current?.querySelector('canvas');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!source?.width || !ctx) {
      message.error('The QR code is not ready. Please try again.');
      return;
    }
    // The surrounding quiet zone is outside Ant Design's canvas.
    const margin = Math.ceil(source.width / 5);
    canvas.width = canvas.height = source.width + 2 * margin;
    ctx.fillStyle = paper.colorBgContainer;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, margin, margin);
    return canvas.toDataURL('image/png');
  };

  const download = () => {
    const image = png();
    if (!image) return;
    const link = document.createElement('a');
    link.href = image;
    link.download = 'PWI-ERP-Mobile-Access.png';
    link.click();
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(origin);
      message.success('App link copied.');
    } catch {
      message.warning('Clipboard access is unavailable. Copy the link shown on the card.');
    }
  };

  const print = () => {
    const image = png();
    if (!image) return;
    const frame = document.createElement('iframe');
    frame.title = 'Print PWI ERP Mobile Access Card';
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0';
    document.body.appendChild(frame);
    const win = frame.contentWindow;
    if (!win) {
      frame.remove();
      message.error('The print view could not open.');
      return;
    }
    const doc = win.document;
    doc.title = 'PWI ERP Mobile Access';
    doc.body.style.cssText = `text-align:center;font:14pt sans-serif;color:${paper.colorText};padding:16mm`;
    const title = doc.createElement('h1');
    title.textContent = 'PWI ERP Mobile Access';
    const picture = doc.createElement('img');
    picture.style.width = '95mm';
    const caption = doc.createElement('p');
    caption.textContent = 'Scan with your phone camera to open PWI ERP.';
    doc.body.append(title, picture, caption, origin);
    win.onafterprint = () => frame.remove();
    picture.onload = () => win.print();
    picture.onerror = () => { frame.remove(); message.error('Unable to print the QR code.'); };
    picture.src = image;
  };

  return <section className="bc-panel bc-access">
    <div ref={qr} className="bc-symbol">
      <QRCode type="canvas" value={origin} errorLevel="Q" size={480} bordered={false}
        style={{ width: 144, height: 144, padding: 0 }} color={paper.colorTextBase} bgColor={paper.colorBgContainer} />
    </div>
    <div className="bc-access-info">
      <h2><QrcodeOutlined /> PWI ERP Mobile Access QR Code</h2>
      <p>Scan with your phone camera to open the ERP.</p>
      <a href={origin} target="_blank" rel="noopener noreferrer">{origin}</a>
      <div className="bc-actions">
        <Button icon={<DownloadOutlined />} type="primary" onClick={download}>Download QR PNG</Button>
        <Button icon={<CopyOutlined />} onClick={copy}>Copy App Link</Button>
        <Button icon={<PrinterOutlined />} onClick={print}>Print Access Card</Button>
      </div>
    </div>
  </section>;
}

const BarcodeDashboard: React.FC = () => {
  const navigate = useNavigate();
  const { can } = usePermission();
  const { token } = theme.useToken();

  const [stats, setStats] = useState<BarcodeStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [canSync, setCanSync] = useState(false);
  const initialSyncAttempted = useRef(false);
  const syncInFlight = useRef(false);

  const syncBarcodes = useCallback(async (salesOnly: boolean) => {
    if (syncInFlight.current) return;
    syncInFlight.current = true;
    setSyncing(true);
    try {
      const response = await apiService.post<{
        success: boolean;
        data: { created: number; alreadyExisting: number; failed: number };
      }>(salesOnly ? '/barcode-management/backfill/sales' : '/barcode-management/backfill');
      if (!response.success || !response.data) {
        message.error('Barcode sync did not complete.');
        return;
      }
      const { created, alreadyExisting, failed } = response.data;
      const counts = 'Created: ' + created + ', Existing: ' + alreadyExisting + ', Failed: ' + failed + '.';
      if (failed) message.warning('Barcode sync completed with failures. ' + counts);
      else if (!salesOnly || created > 0) message.success('Barcode sync complete. ' + counts);
    } catch {
      message.error(salesOnly ? 'Could not synchronize Gate Pass and Invoice barcodes.' : 'Failed to sync barcodes.');
    } finally {
      setSyncing(false);
      syncInFlight.current = false;
    }
  }, []);

  const loadStats = useCallback(async (initial = false) => {
    const fetchStats = () => apiService.get<{
      success: boolean;
      data: BarcodeStats;
      canSync?: boolean;
      needsSalesSync?: boolean;
    }>('/barcode-management/stats');
    try {
      setLoading(true);
      setError(null);
      let response = await fetchStats();
      if (initial && response.canSync && response.needsSalesSync && !initialSyncAttempted.current) {
        initialSyncAttempted.current = true;
        await syncBarcodes(true);
        response = await fetchStats();
      }
      setCanSync(Boolean(response.canSync));
      if (!response.success) setError('Failed to load barcode statistics.');
      else setStats(response.data);
    } catch {
      setError('Failed to load barcode statistics.');
    } finally {
      setLoading(false);
    }
  }, [syncBarcodes]);

  useEffect(() => {
    void loadStats(true);
  }, [loadStats]);

  const handleSyncBackfill = async () => {
    await syncBarcodes(false);
    await loadStats();
  };

  const [scannerOpen, setScannerOpen] = useState(false);
  const closeScanner = useCallback(() => setScannerOpen(false), []);
  const searchInput = useRef<InputRef>(null);
  const search = useCallback((value: string) => {
    if (!value.trim()) {
      searchInput.current?.focus();
      return;
    }
    const scan = parseBarcodeInput(value);
    if (!scan) {
      message.warning('Enter a barcode or scan an ERP record link.');
      return;
    }
    const query = scan.entityType
      ? new URL(buildEntityQrUrl(scan.entityType, scan.code)).search
      : '?' + new URLSearchParams({ code: scan.code }).toString();
    navigate(BARCODE_SCAN_PATH + query);
  }, [navigate]);

  // Keyboard-wedge readers emit a rapid burst followed by Enter. Focused
  // fields handle their own input, including the search box below.
  useEffect(() => {
    if (scannerOpen) return;
    let buffer = '';
    let last = 0;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing ||
          event.repeat || window.location.pathname.replace(/\/$/, '') !== '/barcode-management' || document.querySelector('.ant-modal-wrap:not([style*="display: none"])') ||
          (target instanceof HTMLElement && (target.isContentEditable ||
            target.closest('input,textarea,select,button,a,[role="textbox"]')))) {
        buffer = '';
        return;
      }
      if (event.key === 'Shift') return;
      if (event.timeStamp - last > 80) buffer = '';
      last = event.timeStamp;
      if (event.key === 'Enter' && buffer.length >= 3) {
        event.preventDefault();
        search(buffer);
      }
      buffer = event.key.length === 1 ? buffer + event.key : '';
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [scannerOpen, search]);

  const count = (value?: number) => stats ? (value ?? 0).toLocaleString('en-US') : '—';

  return (
    <div className="bc-hub">
      <style>{`
        .bc-hub{container-type:inline-size;max-width:1500px;margin:auto;padding-bottom:24px;display:grid;
          grid-template-columns:minmax(0,1fr);gap:20px;color:${token.colorText};font-variant-numeric:tabular-nums}
        .bc-hub h1,.bc-hub h2,.bc-hub p{margin:0;color:inherit}
        .bc-hub h1{font-size:${token.fontSizeHeading3}px;font-weight:700;letter-spacing:-.025em}
        .bc-hub h2{font-size:${token.fontSizeHeading5}px;line-height:1.4;font-weight:700}
        .bc-hub .bc-heading,.bc-hub .bc-line{display:flex;align-items:center;justify-content:space-between;gap:12px}
        .bc-hub .bc-heroes,.bc-hub .bc-grid{display:grid;gap:20px}
        .bc-hub .bc-heroes{grid-template-columns:repeat(2,minmax(0,1fr))}
        .bc-hub .bc-panel{min-width:0;padding:24px;border:1px solid ${token.colorBorderSecondary};
          background:${token.colorBgContainer};border-radius:20px;box-shadow:${token.boxShadowTertiary}}
        .bc-hub .bc-spotlight{position:relative;isolation:isolate;overflow:hidden;background:${token.colorPrimary};
          color:${token.colorTextLightSolid};display:flex;flex-direction:column;justify-content:center;gap:20px}
        .bc-hub .bc-spotlight:before{content:'';position:absolute;inset:-20% -5% 25% 60%;z-index:-1;
          transform:rotate(14deg);opacity:.09;mask-image:linear-gradient(to left,currentColor,transparent);
          background:repeating-linear-gradient(90deg,currentColor 0 4px,transparent 4px 10px,currentColor 10px 18px,
          transparent 18px 23px,currentColor 23px 25px,transparent 25px 32px)}
        .bc-hub .bc-total{display:block;font-size:clamp(44px,5cqw,64px);font-weight:700;letter-spacing:-.045em;line-height:1.1;margin-top:8px}
        .bc-hub .bc-actions{display:flex;flex-wrap:wrap;gap:10px}
        .bc-hub .bc-actions button{font-weight:600;min-height:38px;border-radius:10px}
        .bc-hub .bc-scan{background:${token.colorTextLightSolid};color:${token.colorPrimary};border-color:transparent}
        .bc-hub .bc-scan:hover{background:${token.colorBgContainer}!important;color:${token.colorPrimaryText}!important}
        .bc-hub .bc-sync,.bc-hub .bc-sync:disabled{color:inherit;border-color:currentColor;background:transparent}
        .bc-hub .bc-sync:disabled{opacity:.6}
        .bc-hub .bc-access{display:flex;align-items:center;gap:20px}
        .bc-hub .bc-symbol{padding:28px;flex:none;border-radius:16px;background:${paper.colorBgContainer};
          border:1px solid ${token.colorBorderSecondary}}
        .bc-hub .bc-access-info{min-width:0}
        .bc-hub .bc-access-info p{margin:8px 0;color:${token.colorTextSecondary}}
        .bc-hub .bc-access-info a{color:${token.colorLink};overflow-wrap:anywhere;user-select:all}
        .bc-hub .bc-access-info .bc-actions{margin-top:20px}
        .bc-hub .bc-grid{grid-template-columns:repeat(5,minmax(0,1fr))}
        .bc-hub .bc-category{display:flex;flex-direction:column;padding:20px;color:${token.colorText};
          transition:box-shadow ${token.motionDurationFast},border-color ${token.motionDurationFast}}
        .bc-hub .bc-category:is(:hover,:focus-visible){border-color:${token.colorPrimaryHover};box-shadow:${token.boxShadowSecondary}}
        .bc-hub .bc-icon{display:grid;place-items:center;width:38px;height:38px;background:${token.colorPrimaryBg};
          color:${token.colorPrimaryText};border-radius:12px;font-size:20px}
        .bc-hub .bc-arrow{color:${token.colorTextTertiary}}
        .bc-hub .bc-category:hover .bc-arrow{color:${token.colorPrimaryText}}
        .bc-hub .bc-category strong{font-size:${token.fontSizeHeading3}px;line-height:1.2;margin:16px 0 4px}
        .bc-hub .bc-label{font-size:${token.fontSizeSM}px;font-weight:600;letter-spacing:.04em;text-transform:uppercase}
        .bc-hub .bc-category .bc-label{color:${token.colorTextSecondary}}
        @container(max-width:1050px){
          .bc-hub .bc-heroes{grid-template-columns:minmax(0,1fr)}
          .bc-hub .bc-grid{grid-template-columns:repeat(3,minmax(0,1fr))}
        }
        @container(max-width:620px){
          .bc-hub .bc-access{flex-direction:column;text-align:center}
          .bc-hub .bc-access .bc-actions{justify-content:center}
          .bc-hub .bc-panel{padding:16px}
          .bc-hub .bc-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
          .bc-hub h1{font-size:${token.fontSizeHeading4}px}
        }
        @container(max-width:340px){.bc-hub .bc-grid{grid-template-columns:minmax(0,1fr)}}
      `}</style>
      <div className="bc-heading">
        <h1>Barcode &amp; QR Code Management</h1>
        <Button icon={<ReloadOutlined />} onClick={() => void loadStats()} disabled={syncing} loading={loading}>
          Refresh
        </Button>
      </div>
      {error && <Alert type="error" showIcon message={error} />}
      <div className="bc-heroes">
        <section className="bc-panel bc-spotlight">
          <div aria-live="polite" aria-busy={loading}>
            <div className="bc-label"><BarcodeOutlined /> Total Active Barcodes &amp; QR Codes</div>
            <strong className="bc-total">{count(stats?.total)}</strong>
          </div>
          <div className="bc-actions">
            <Button className="bc-scan" type="primary" icon={<ScanOutlined />} onClick={() => setScannerOpen(true)}>
              Scan Barcode / QR
            </Button>
            <Button className="bc-sync" icon={<SyncOutlined />} loading={syncing}
              disabled={!canSync || loading} onClick={handleSyncBackfill}>
              Sync / Backfill Barcodes
            </Button>
          </div>
          <Input.Search ref={searchInput} size="large" allowClear placeholder="Enter a code or scan with a USB reader"
            aria-label="Search barcodes and QR codes" onSearch={(value, _, info) => {
              if (info?.source !== 'clear') search(value);
            }} enterButton={<Button aria-label="Look up code" icon={<SearchOutlined />} />} />
        </section>
        <MobileAccessCard />
      </div>
      <h2>Barcode Categories</h2>
      <nav className="bc-grid" aria-label="Barcode categories" aria-busy={loading}>
        {categories.filter(category => !category.permission || can(category.permission)).map(({ key, path, label, icon: Icon }) => (
          <Link key={key} className="bc-panel bc-category" to={'/barcode-management/' + path}>
            <span className="bc-line">
              <span className="bc-icon"><Icon /></span>
              <ArrowRightOutlined className="bc-arrow" />
            </span>
            <strong>{count(stats?.[key])}</strong>
            <span className="bc-label">{label}</span>
          </Link>
        ))}
      </nav>
      <BarcodeScanner open={scannerOpen} onClose={closeScanner} onScan={search} title="Scan Barcode / QR" />
    </div>
  );
};

export default BarcodeDashboard;
