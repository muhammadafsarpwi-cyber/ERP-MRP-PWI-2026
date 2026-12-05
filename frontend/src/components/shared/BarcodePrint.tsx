import React, { useRef, useCallback, useEffect, useState } from 'react';
import { getCompanyName } from '../../utils/companyProfile';
import { Alert, Button, Modal, Space, Typography, Segmented, QRCode, theme } from 'antd';
import { PrinterOutlined, QrcodeOutlined, BarcodeOutlined, AppstoreOutlined } from '@ant-design/icons';
import JsBarcode from 'jsbarcode';

const { Text } = Typography;

export type BarcodePrintFormat = 'BARCODE' | 'QR' | 'BOTH';

interface BarcodePrintProps {
  open: boolean;
  onClose: () => void;
  itemCode: string;
  itemName: string;
  sku?: string | null;
  barcode?: string | null;
  companyName?: string;
  initialFormat?: BarcodePrintFormat;
}

const renderBarcode = (svg: SVGSVGElement, value: string, ink: { background: string; lineColor: string }): boolean => {
  try {
    JsBarcode(svg, value, {
      format: 'CODE128',
      width: 1.5,
      height: 40,
      displayValue: true,
      fontSize: 12,
      font: 'monospace',
      textMargin: 2,
      margin: 4,
      ...ink,
    });
    return true;
  } catch (err) {
    console.error('JsBarcode render error:', err);
    svg.replaceChildren();
    return false;
  }
};

const BarcodePrint: React.FC<BarcodePrintProps> = ({
  open,
  onClose,
  itemCode,
  itemName,
  sku,
  barcode,
  companyName = getCompanyName(),
  initialFormat = 'BOTH',
}) => {
  const { token } = theme.useToken();
  const svgRef = useRef<SVGSVGElement>(null);
  const qrRef = useRef<HTMLDivElement>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [format, setFormat] = useState<BarcodePrintFormat>(initialFormat);
  const renderAttempted = useRef(false);

  // Fallback to itemCode if barcode prop is empty/null
  const effectiveBarcode = barcode || itemCode || '';

  useEffect(() => {
    if (open && initialFormat) {
      setFormat(initialFormat);
    }
  }, [open, initialFormat]);

  const attemptRender = useCallback(() => {
    if (!effectiveBarcode) return;
    const svg = svgRef.current;
    if (!svg) return;
    const ok = renderBarcode(svg, effectiveBarcode, { background: token.colorBgContainer, lineColor: token.colorText });
    setRenderError(ok ? null : `Failed to render barcode: ${effectiveBarcode}`);
    renderAttempted.current = true;
  }, [effectiveBarcode, token.colorBgContainer, token.colorText]);

  useEffect(() => {
    renderAttempted.current = false;
    setRenderError(null);
    if (!open || !effectiveBarcode) return;

    if (format === 'BARCODE' || format === 'BOTH') {
      const timers: NodeJS.Timeout[] = [];
      [0, 50, 150, 300].forEach((delay) => {
        timers.push(setTimeout(() => {
          if (!renderAttempted.current) {
            attemptRender();
          }
        }, delay));
      });
      return () => timers.forEach(clearTimeout);
    }
  }, [open, effectiveBarcode, format, attemptRender]);

  const svgCallbackRef = useCallback((node: SVGSVGElement | null) => {
    (svgRef as React.MutableRefObject<SVGSVGElement | null>).current = node;
    if (node && open && effectiveBarcode && !renderAttempted.current) {
      requestAnimationFrame(() => {
        attemptRender();
      });
    }
  }, [open, effectiveBarcode, attemptRender]);

  const handlePrint = useCallback(() => {
    if (!effectiveBarcode) return;

    const qrPreview = qrRef.current?.querySelector('svg');
    if (format !== 'BARCODE' && !qrPreview) {
      setRenderError('The QR code is unavailable.');
      return;
    }
    const popup = window.open('', '_blank', 'width=450,height=350');
    if (!popup) {
      setRenderError('Allow popups to print the label.');
      return;
    }
    popup.opener = null;

    const doc = popup.document;
    doc.title = 'Label - ' + itemCode;
    const styles = doc.createElement('style');
    styles.textContent = '@page { size: 62mm 45mm; margin: 2mm; }' +
      'body { margin: 0; padding: 4px; font: 9px monospace; background: #fff; color: #000; text-align: center; }' +
      '.symbols { display: flex; justify-content: center; align-items: center; gap: 8px; margin-top: 4px; }' +
      'svg { max-width: 100%; }';
    doc.head.append(styles);

    const label = doc.createElement('main');
    const name = doc.createElement('strong');
    name.textContent = itemName;
    const fields = [companyName, 'Code: ' + itemCode, ...(sku ? ['Category / SKU: ' + sku] : []), 'Value: ' + effectiveBarcode];
    const lines = fields.map((value) => {
      const line = doc.createElement('div');
      line.textContent = value;
      return line;
    });
    label.append(lines[0], name, ...lines.slice(1));

    const symbols = doc.createElement('div');
    symbols.className = 'symbols';
    if (format !== 'BARCODE' && qrPreview) {
      const qr = doc.importNode(qrPreview, true);
      qr.querySelectorAll('[fill]').forEach((part) => {
        part.setAttribute('fill', part.getAttribute('fill') === token.colorBgContainer ? '#fff' : '#000');
      });
      qr.setAttribute('width', '70');
      qr.setAttribute('height', '70');
      symbols.append(qr);
    }
    if (format !== 'QR') {
      const barcodeSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      if (!renderBarcode(barcodeSvg, effectiveBarcode, { background: '#fff', lineColor: '#000' })) {
        popup.close();
        setRenderError('The value cannot be printed as Code 128. Try QR Code.');
        return;
      }
      symbols.append(barcodeSvg);
    }
    label.append(symbols);
    doc.body.replaceChildren(label);
    setRenderError(null);
    popup.setTimeout(() => popup.print(), 300);
  }, [itemCode, itemName, sku, effectiveBarcode, companyName, format, token.colorBgContainer]);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      zIndex={1300}
      wrapClassName="erp-barcode-modal-wrap"
      footer={
        <Space>
          <Button onClick={onClose}>Close</Button>
          <Button type="primary" icon={<PrinterOutlined />} onClick={handlePrint} disabled={!effectiveBarcode}>
            Print Label
          </Button>
        </Space>
      }
      title={
        <Space>
          <QrcodeOutlined style={{ color: token.colorPrimary }} />
          <BarcodeOutlined style={{ color: token.colorPrimary }} />
          <span>Print Barcode & QR Code Label</span>
        </Space>
      }
      width={460}
      destroyOnHidden
    >
      <div style={{ marginBottom: 14, textAlign: 'center' }}>
        <Segmented
          value={format}
          onChange={(val) => {
            setFormat(val as BarcodePrintFormat);
            renderAttempted.current = false;
          }}
          options={[
            { label: 'Barcode and QR Code', value: 'BOTH', icon: <AppstoreOutlined /> },
            { label: 'QR Code (2D)', value: 'QR', icon: <QrcodeOutlined /> },
            { label: 'Code 128 Barcode', value: 'BARCODE', icon: <BarcodeOutlined /> },
          ]}
        />
      </div>

      <div>
        <div
          style={{
            background: token.colorFillAlter,
            padding: 16,
            borderRadius: 8,
            border: '1px solid ' + token.colorBorderSecondary,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
          }}
        >
          {/* Authentic Physical Thermal Sticker Label Preview */}
          <div
            style={{
              width: '100%',
              maxWidth: 320,
              background: token.colorBgContainer,
              color: token.colorText,
              borderRadius: 6,
              padding: '14px 12px',
              border: '1px solid ' + token.colorBorder,
              boxShadow: token.boxShadowSecondary,
            }}
          >
            <div
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: 0.5,
                marginBottom: 3,
                textAlign: 'center',
                color: token.colorTextSecondary,
              }}
            >
              {companyName}
            </div>
            <div
              style={{
                fontSize: 14,
                fontWeight: 800,
                margin: '3px 0',
                textAlign: 'center',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                color: token.colorText,
              }}
            >
              {itemName}
            </div>
            <div
              style={{
                fontSize: 11,
                margin: '4px 0',
                textAlign: 'center',
                color: token.colorTextSecondary,
                lineHeight: 1.4,
              }}
            >
              <div>Code: <strong style={{ color: token.colorText }}>{itemCode}</strong></div>
              {sku && <div>Category / SKU: <strong style={{ color: token.colorText }}>{sku}</strong></div>}
              <div style={{ marginTop: 2 }}>
                Value: <span style={{ fontFamily: 'monospace', background: token.colorFillSecondary, padding: '1px 6px', borderRadius: 4, color: token.colorText, fontWeight: 600, border: '1px solid ' + token.colorBorderSecondary, fontSize: 10.5 }}>{effectiveBarcode || 'N/A'}</span>
              </div>
            </div>

            {/* Hidden reference for QR SVG in ALL formats so print can extract SVG */}
            <div style={{ display: 'none' }}>
              {effectiveBarcode && (
                <div ref={qrRef}>
                  <QRCode value={effectiveBarcode} type="svg" size={90} bordered={false} marginSize={4} color={token.colorText} bgColor={token.colorBgContainer} />
                </div>
              )}
            </div>

            {effectiveBarcode ? (
              <div style={{ marginTop: 10 }}>
                {format === 'QR' && (
                  <div style={{ display: 'flex', justifyContent: 'center', padding: 4 }}>
                    <QRCode value={effectiveBarcode} type="svg" size={130} color={token.colorText} bgColor={token.colorBgContainer} />
                  </div>
                )}

                {format === 'BARCODE' && (
                  <div style={{ margin: '6px 0', display: 'flex', justifyContent: 'center', overflow: 'hidden' }}>
                    <svg ref={svgCallbackRef} style={{ maxWidth: '100%' }} />
                  </div>
                )}

                {format === 'BOTH' && (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                    <div style={{ padding: 4, background: token.colorBgContainer, borderRadius: 4 }}>
                      <QRCode value={effectiveBarcode} type="svg" size={90} color={token.colorText} bgColor={token.colorBgContainer} />
                    </div>
                    <div style={{ width: '100%', display: 'flex', justifyContent: 'center', overflow: 'hidden' }}>
                      <svg ref={svgCallbackRef} style={{ maxWidth: '100%' }} />
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div style={{ padding: '12px 0', textAlign: 'center', color: token.colorTextSecondary, fontSize: 11 }}>
                No barcode / QR code assigned
              </div>
            )}

            {renderError && (
              <Alert type="error" showIcon message="Label Error" description={renderError} style={{ marginTop: 8 }} />
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
};

export default BarcodePrint;
