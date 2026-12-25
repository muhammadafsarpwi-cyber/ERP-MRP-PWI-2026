import { QmsInProcessInspection } from './types';
import { getFixedQmsDocRef } from './qcSpecsStore';
import {
  getCompanyName,
  DEFAULT_QMS_BATCH_WHATSAPP_TEMPLATE,
  DEFAULT_QMS_INSPECTION_WHATSAPP_TEMPLATE,
  resolveWhatsAppTemplate,
  WHATSAPP_CREDIT_LINE_RE,
  renderWhatsAppTemplate,
} from '../../utils/whatsappTemplateRenderer';

export {
  DEFAULT_QMS_INSPECTION_WHATSAPP_TEMPLATE,
  DEFAULT_QMS_BATCH_WHATSAPP_TEMPLATE,
};

function sampleSection(insp: QmsInProcessInspection): string[] {
  const sampleLines: string[] = [];
  if (insp.samples && insp.samples.length > 0) {
    sampleLines.push('------------------------------------');
    sampleLines.push('*DIMENSIONAL CHECKS:*');
    sampleLines.push('------------------------------------');
    insp.samples.forEach((s, idx) => {
      sampleLines.push('');
      const tolStr = `(±${s.tolPlus}${s.unit})`;
      sampleLines.push(`*${idx + 1}. ${s.charName}*`);
      sampleLines.push(`   • Dimension Req: ${s.nominal} ${tolStr}`);
      // Number before filtering so a blank reading never shifts later sample positions.
      const readings = [s.s1, s.s2, s.s3, s.s4, s.s5].flatMap((value, index) => {
        const reading = String(value ?? '').trim();
        return reading ? [`     - ${index + 1}) ${reading}`] : [];
      });
      if (readings.length) {
        sampleLines.push(`   • ${readings.length} ${readings.length === 1 ? 'Sample' : 'Samples'}:`, ...readings);
      }
      const avg = Number(s.average || 0).toFixed(2);
      const isPass =
        s.status === 'PASS' ||
        (s.nominal - s.tolMinus <= Number(s.average) && Number(s.average) <= s.nominal + s.tolPlus);
      sampleLines.push(`   • Average: *${avg} ${s.unit}*  -->  *${isPass ? 'PASS' : 'FAIL'}*`);
    });
  }

  return sampleLines;
}

interface ReportSections {
  metadata?: boolean;
  dimensions?: boolean;
}

// Filter the template before interpolation so inspection values and remarks are never parsed as headings.
function withoutMetadata(template: string): string {
  const field = /\{(?:division|department|date|shift|machine|operator|item_name|item_code|inspector|approved_by_line)\}/gi;
  return template
    .replace(/^(?:[-=]{3,}\r?\n)?[ *]*GENERAL METADATA[: *]*\r?\n(?:[-=]{3,}\r?\n)?/im, '')
    .split('\n')
    .flatMap(line => {
      const stripped = line.replace(field, '');
      return stripped === line || /\{\w+\}/.test(stripped) ? [stripped] : [];
    }).join('\n');
}

export function buildQmsWhatsAppMessage(insp: QmsInProcessInspection, sections: ReportSections = {}): string {
  const attrLines: string[] = [];
  if (insp.attributes && insp.attributes.length > 0) {
    attrLines.push('');
    attrLines.push('------------------------------------');
    attrLines.push('*VISUAL & FUNCTIONAL CHECKS:*');
    attrLines.push('------------------------------------');
    insp.attributes.forEach((a) => {
      const isPass = (a.defectsQty || 0) === 0;
      attrLines.push(
        `• *${a.checkName}:* ${a.checkedQty || 10}/${a.defectsQty || 0} defects  -->  *${isPass ? 'PASS' : 'FAIL'}*`,
      );
    });
  }

  const template = resolveWhatsAppTemplate('[QMS-INSP]', DEFAULT_QMS_INSPECTION_WHATSAPP_TEMPLATE);
  return renderWhatsAppTemplate(sections.metadata === false ? withoutMetadata(template) : template, {
    company: getCompanyName().toUpperCase(),
    doc_ref: getFixedQmsDocRef(insp.divisionName, insp.docRef),
    rev_no: insp.revNo || '02',
    issue_date: insp.issueDate || '09-Jun-2022',
    inspection_no: insp.inspectionNo || '—',
    division: insp.divisionName || 'Spoke Division',
    department: insp.departmentName || 'Spoke',
    date: insp.inspectionDate || '—',
    shift: insp.shift || '—',
    machine: insp.machineNo || '—',
    operator: insp.operatorName || '—',
    item_name: insp.itemName || '—',
    item_code: insp.itemCode || '—',
    inspector: insp.inspectorName || '—',
    approved_by_line: insp.approvedBy ? `• *Approved By:* ${insp.approvedBy}\n` : '',
    samples_section: sections.dimensions === false ? '' : sampleSection(insp).join('\n'),
    attributes_section: attrLines.join('\n'),
    overall_result: insp.overallResult || 'PASS',
    remarks: insp.remarks || 'Ok',
  }, false, { signature: WHATSAPP_CREDIT_LINE_RE.test(template) });
}

/**
 * Builds `[QMS-BATCH]` Batch Inspection Summary strictly from Settings -> WhatsApp Messages (`qmsBatchSummary`).
 */
export function buildBatchQmsWhatsAppMessage(inspections: QmsInProcessInspection[], sections: ReportSections = {}): string {
  if (!inspections || inspections.length === 0) return '';
  if (inspections.length === 1) return buildQmsWhatsAppMessage(inspections[0], sections);

  const itemLines: string[] = [];
  inspections.forEach((insp, idx) => {
    itemLines.push(`*${idx + 1}. Inspection #${insp.inspectionNo}*  -->  *${insp.overallResult || 'PASS'}*`);
    if (sections.metadata !== false) {
      itemLines.push(`   • *Part:* ${insp.itemName} (${insp.itemCode})`);
      itemLines.push(`   • *Date / Shift:* ${insp.inspectionDate} | Shift ${insp.shift}`);
      itemLines.push(`   • *Machine / Op:* ${insp.machineNo} | ${insp.operatorName}`);
      itemLines.push(`   • *Standard:* ${insp.docRef} (Rev ${insp.revNo})`);
    }
    if (sections.dimensions !== false) itemLines.push(...sampleSection(insp));
    itemLines.push('------------------------------------');
  });

  const passCount = inspections.filter((i) => (i.overallResult || 'PASS') === 'PASS').length;
  const failCount = inspections.length - passCount;
  const dateStr = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  return renderWhatsAppTemplate('[QMS-BATCH]', {
    company: getCompanyName().toUpperCase(),
    date: dateStr,
    records_count: String(inspections.length),
    passed_count: String(passCount),
    failed_count: String(failCount),
    items: itemLines.join('\n'),
  });
}
