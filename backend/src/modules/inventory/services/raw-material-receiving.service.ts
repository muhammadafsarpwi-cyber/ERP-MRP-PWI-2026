import {
  Injectable, BadRequestException, NotFoundException, OnModuleInit, Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository, EntityManager, SelectQueryBuilder } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import {
  RawMaterialReceipt, RawMaterialReceiptLine,
  RawMaterialReturn, RawMaterialReturnLine,
  RawMaterialReceiptDocument, RawMaterialReturnDocument,
  InventoryBalance,
} from '../entities';
import { StockLedger } from '../entities';
import { Item, ItemType } from '../../item/entities/item.entity';
import { Uom } from '../../item/entities/uom.entity';
import { Warehouse } from '../../organization/entities/warehouse.entity';
import { Division, Section, Department } from '../../organization/entities';
import { NotificationDelivery } from '../../notification/entities/notification-delivery.entity';
import { CommunicationSetting } from '../../notification/entities/communication-setting.entity';
import { StockLedgerService } from './stock-ledger.service';
import { InventoryBalanceService } from './inventory-balance.service';
import { FinanceAutoPostingService } from '../../finance/services/finance-auto-posting.service';
import { recomputePoReceipts, findOverReceipts } from '../../procurement/utils/po-receipt-sync.util';
import { requireExchangeRate, getOverReceiptTolerancePct, round2 } from '../../procurement/utils/procurement-fx.util';
import { AdminAuditActor, recordAdminOverrideAudit } from '../../../common/utils/admin-override.util';

/** Server-derived caller authority for audited overrides on raw-material receipts. */
export interface RawMaterialReceiptOverrideContext {
  isSuperAdmin?: boolean;
  actor?: AdminAuditActor;
}
import {
  CreateRawMaterialReceiptDto, CreateRawMaterialReturnDto,
  UpdateRawMaterialReceiptDto, UpdateRawMaterialReturnDto,
  RawMaterialReceivingReportQuery, WhatsAppReceiptShareDto,
} from '../dto/raw-material-receiving.dto';
import { populateAuditNames } from '../../organization/helpers/audit-names';
import { applyDivisionScopeFilter, assertDivisionInScope, isUnrestricted } from '../../../common/division-scope.util';

interface LineArg {
  itemId: string;
  uomId: string;
  gatePassQuantity?: number;
  receivedQuantity?: number;
  quantity?: number;
  remarks?: string;
}

/**
 * Prompt #26 — the server-derived effective division scope for the caller.
 *
 * `undefined` ⇒ unrestricted (SUPER_ADMIN / company-wide scope) — no filtering.
 * `[]`        ⇒ deny-all — every query must match nothing.
 * `[ids…]`    ⇒ restrict to exactly these divisions.
 *
 * It is ALWAYS produced by the guard chain from the authenticated identity and
 * is never taken from the request body, query string or any client-side state.
 */
export type DivisionScope = string[] | undefined;

/**
 * Trailing window used by `getReport` when the request carries no start date.
 * Guarantees the report can never degenerate into an unbounded history scan.
 */
const REPORT_WINDOW_DAYS = 31;

@Injectable()
export class RawMaterialReceivingService implements OnModuleInit {
  private readonly logger = new Logger(RawMaterialReceivingService.name);
  private static readonly PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
  private static readonly PHOTO_MAX_BYTES = 5 * 1024 * 1024;
  private static readonly ATTACH_EXT_ALLOW = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv']);
  private static readonly BLOCKED_EXT = new Set(['exe', 'bat', 'cmd', 'com', 'sh', 'ps1', 'js', 'jar', 'dll', 'msi', 'scr', 'vbs', 'wsf', 'apk', 'bin', 'iso', 'svg', 'html', 'htm']);
  private static readonly ATTACH_MIME_RE = /^(application\/pdf|application\/msword|application\/vnd\.ms-excel|application\/vnd\.ms-powerpoint|application\/vnd\.openxmlformats-officedocument\.[a-z0-9.]+|text\/plain|text\/csv|application\/csv)$/;
  private static readonly MAGIC: Array<{ check: string; test: (buf: Buffer) => boolean }> = [
    { check: 'pdf', test: (b) => b.length >= 4 && b.slice(0, 4).toString() === '%PDF' },
    { check: 'image/jpeg', test: (b) => b.length > 2 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { check: 'image/png', test: (b) => b.length > 8 && b[0] === 0x89 && b.slice(1, 4).toString() === 'PNG' },
    { check: 'image/webp', test: (b) => b.length > 12 && b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' },
    { check: 'ole', test: (b) => b.length >= 8 && b.slice(0, 8).toString('hex') === 'd0cf11e0a1b11ae1' },
    { check: 'zip', test: (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04 },
    { check: 'text', test: (b) => {
      const len = Math.min(b.length, 512);
      for (let i = 0; i < len; i += 1) if (b[i] === 0) return false;
      return len > 0;
    } },
  ];

  private readonly storagePath: string;

  constructor(
    @InjectRepository(RawMaterialReceipt)
    private readonly receiptRepo: Repository<RawMaterialReceipt>,
    @InjectRepository(RawMaterialReceiptLine)
    private readonly receiptLineRepo: Repository<RawMaterialReceiptLine>,
    @InjectRepository(RawMaterialReceiptDocument)
    private readonly docRepo: Repository<RawMaterialReceiptDocument>,
    @InjectRepository(RawMaterialReturn)
    private readonly returnRepo: Repository<RawMaterialReturn>,
    @InjectRepository(RawMaterialReturnLine)
    private readonly returnLineRepo: Repository<RawMaterialReturnLine>,
    @InjectRepository(RawMaterialReturnDocument)
    private readonly returnDocRepo: Repository<RawMaterialReturnDocument>,
    @InjectRepository(StockLedger)
    private readonly ledgerRepo: Repository<StockLedger>,
    @InjectRepository(Item)
    private readonly itemRepo: Repository<Item>,
    @InjectRepository(Uom)
    private readonly uomRepo: Repository<Uom>,
    @InjectRepository(Warehouse)
    private readonly warehouseRepo: Repository<Warehouse>,
    @InjectRepository(Division)
    private readonly divisionRepo: Repository<Division>,
    @InjectRepository(Section)
    private readonly sectionRepo: Repository<Section>,
    @InjectRepository(Department)
    private readonly departmentRepo: Repository<Department>,
    @InjectRepository(CommunicationSetting)
    private readonly settingRepo: Repository<CommunicationSetting>,
    @InjectRepository(NotificationDelivery)
    private readonly deliveryRepo: Repository<NotificationDelivery>,
    private readonly ledgerService: StockLedgerService,
    private readonly balanceService: InventoryBalanceService,
    configService: ConfigService,
    @Optional()
    private readonly autoPosting?: FinanceAutoPostingService,
  ) {
    this.storagePath = path.resolve(configService.get<string>('STORAGE_PATH', './storage'));
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.receiptRepo.manager.query(`
        ALTER TABLE purchase_order_lines DROP CONSTRAINT IF EXISTS ck_po_lines_received;
      `);
      this.logger.log('Verified purchase_order_lines flexible receipt constraint.');
    } catch (err: any) {
      this.logger.warn(`Could not ensure ck_po_lines_received dropped: ${err.message}`);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Prompt #26 — division scope enforcement
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Narrow a TypeORM query to the caller's effective divisions.
   * Delegates to the shared helper so every division-scoped ERP module behaves
   * identically (and so no module can accidentally re-implement the rules).
   */
  private static scopeQuery<T extends Record<string, any>>(
    qb: SelectQueryBuilder<T>,
    column: string,
    allowedDivisionIds: DivisionScope,
  ): SelectQueryBuilder<T> {
    applyDivisionScopeFilter(qb as any, column, allowedDivisionIds);
    return qb;
  }

  /**
   * Refuse a single-document read/write whose division is outside the caller's
   * effective scope. Applied to every by-id endpoint so a leaked/guessed UUID
   * can never reach a document in another division.
   *
   * PROMPT #27 — this now delegates to the shared `assertDivisionInScope`
   * helper so Sales / Store / Inventory cannot drift into three different
   * definitions of "in scope". Behaviour is unchanged.
   */
  private static assertDivisionAllowed(divisionId: string | null | undefined, allowedDivisionIds: DivisionScope): void {
    assertDivisionInScope(divisionId, allowedDivisionIds);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Validators
  // ─────────────────────────────────────────────────────────────────────────

  private async validateOrg(
    companyId: string,
    divisionId: string,
    sectionId: string,
    departmentId: string,
  ): Promise<void> {
    const division = await this.divisionRepo.findOne({ where: { id: divisionId, companyId } });
    if (!division) throw new NotFoundException(`Division '${divisionId}' not found in this company.`);
    if (division.status !== 'ACTIVE') throw new BadRequestException('Division is not ACTIVE.');

    const section = await this.sectionRepo.findOne({ where: { id: sectionId } });
    if (!section) throw new NotFoundException(`Section '${sectionId}' not found.`);
    if (section.divisionId !== divisionId) {
      throw new BadRequestException(`Section does not belong to the selected Division.`);
    }

    const department = await this.departmentRepo.findOne({ where: { id: departmentId } });
    if (!department) throw new NotFoundException(`Department '${departmentId}' not found.`);
    if (department.sectionId && department.sectionId !== sectionId) {
      throw new BadRequestException(`Department does not belong to the selected Section.`);
    }
    if (department.divisionId && department.divisionId !== divisionId) {
      throw new BadRequestException(`Department does not belong to the selected Division.`);
    }
  }

  private async validateWarehouse(warehouseId: string, companyId: string): Promise<Warehouse> {
    const warehouse = await this.warehouseRepo.findOne({ where: { id: warehouseId, companyId } });
    if (!warehouse) throw new NotFoundException(`Warehouse '${warehouseId}' not found in this company.`);
    if (warehouse.status !== 'ACTIVE') throw new BadRequestException('Warehouse is not ACTIVE.');
    return warehouse;
  }

  private async validateItem(companyId: string, itemId: string): Promise<Item> {
    const item = await this.itemRepo.findOne({ where: { id: itemId, companyId } });
    if (!item) throw new NotFoundException(`Item '${itemId}' not found in this company.`);
    if (item.status !== 'ACTIVE') throw new BadRequestException(`Item '${item.itemCode}' is not ACTIVE.`);
    if (item.itemType !== 'RAW_MATERIAL') {
      throw new BadRequestException(
        `Item '${item.itemCode}' is classified as ${item.itemType} and is not a Raw Material. Only RAW MATERIAL items can be received or returned.`,
      );
    }
    return item;
  }

  private async validateLines(
    companyId: string,
    lines: LineArg[],
    opts: { checkRawMaterial: boolean; divisionId?: string; sectionId?: string; departmentId?: string },
  ): Promise<void> {
    const uomCache = new Map<string, Uom>();
    for (const line of lines) {
      const item = await this.validateItem(companyId, line.itemId);
      if (opts.checkRawMaterial && item.itemType !== 'RAW_MATERIAL') {
        throw new BadRequestException(`Item '${item.itemCode}' is not a Raw Material.`);
      }
      if (opts.divisionId && item.divisionId && item.divisionId !== opts.divisionId) {
        throw new BadRequestException(`Item '${item.itemCode}' does not belong to the selected Division.`);
      }
      if (opts.sectionId && item.sectionId && item.sectionId !== opts.sectionId) {
        throw new BadRequestException(`Item '${item.itemCode}' does not belong to the selected Section.`);
      }
      if (opts.departmentId && item.departmentId && item.departmentId !== opts.departmentId) {
        throw new BadRequestException(`Item '${item.itemCode}' does not belong to the selected Department.`);
      }
      if (!uomCache.has(line.uomId)) {
        const uom = await this.uomRepo.findOne({ where: { id: line.uomId } });
        if (!uom) throw new NotFoundException(`UOM '${line.uomId}' not found.`);
        uomCache.set(line.uomId, uom);
      }
    }
  }

  private async checkReturnAvailability(
    companyId: string,
    warehouseId: string,
    lines: LineArg[],
  ): Promise<void> {
    for (const line of lines) {
      const quantity = Number(line.quantity || 0);
      if (quantity <= 0) continue;
      const available = await this.balanceService.getAvailableStock(
        companyId, line.itemId, warehouseId, undefined, undefined,
      );
      if (quantity > available) {
        const item = await this.itemRepo.findOne({ where: { id: line.itemId } });
        throw new BadRequestException(
          `Insufficient available stock for '${item?.itemCode ?? line.itemId}' in the selected warehouse. Available: ${available}, requested: ${quantity}.`,
        );
      }
    }
  }

  private async nextCode(kind: 'receipt' | 'return', manager: EntityManager): Promise<string> {
    const seq = kind === 'receipt' ? 'raw_material_receipt_seq' : 'raw_material_return_seq';
    const prefix = kind === 'receipt' ? 'RMR-' : 'RMTN-';
    const result = await manager.query(`SELECT nextval('${seq}') AS n`);
    const n = Number(result[0]?.n || 0);
    return `${prefix}${String(n).padStart(5, '0')}`;
  }

  private dedupeItems(items: { itemId: string; uomId: string }[]): void {
    const seen = new Set<string>();
    for (const it of items) {
      const key = `${it.itemId}::${it.uomId}`;
      if (seen.has(key)) {
        throw new BadRequestException(`Duplicate item line: an item can only appear once per document.`);
      }
      seen.add(key);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Receipt documents (photos + attachments) — validation & local-FS storage
  // ─────────────────────────────────────────────────────────────────────────

  private validateReceiptFile(file: any, kind: 'PHOTO' | 'ATTACHMENT'): { buffer: Buffer; mime: string; ext: string } {
    if (!file || !file.buffer || !file.originalname) {
      throw new BadRequestException('No file uploaded.');
    }
    const originalName = String(file.originalname);
    const ext = path.extname(originalName).slice(1).toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    const size = Number(file.size) || Buffer.byteLength(file.buffer);

    if (kind === 'PHOTO') {
      if (!RawMaterialReceivingService.PHOTO_MIMES.includes(mime)) {
        throw new BadRequestException('Photo must be a JPEG, PNG or WebP image.');
      }
      if (size > RawMaterialReceivingService.PHOTO_MAX_BYTES) {
        throw new BadRequestException('Photo exceeds the 5 MB limit.');
      }
      const ok = RawMaterialReceivingService.MAGIC.some((m) => m.check === mime && m.test(file.buffer));
      if (!ok) throw new BadRequestException('Photo content does not match its file type.');
      const extMap: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
      return { buffer: file.buffer, mime, ext: extMap[mime] || 'jpg' };
    }

    // ATTACHMENT — safe document allow-list + executable(s) blocked.
    if (RawMaterialReceivingService.BLOCKED_EXT.has(ext)) {
      throw new BadRequestException(`File type '.${ext}' is not allowed.`);
    }
    if (!RawMaterialReceivingService.ATTACH_EXT_ALLOW.has(ext)) {
      throw new BadRequestException(
        `File extension '.${ext}' is not in the allowed list (pdf, doc, docx, xls, xlsx, ppt, pptx, txt, csv).`,
      );
    }
    if (!RawMaterialReceivingService.ATTACH_MIME_RE.test(mime)) {
      throw new BadRequestException(`File type '${mime || 'unknown'}' is not an allowed document type.`);
    }
    if (size > Number(process.env.STORAGE_MAX_SIZE || 10 * 1024 * 1024)) {
      throw new BadRequestException('Attachment exceeds the 10 MB limit.');
    }

    const byExt: Record<string, string[]> = {
      pdf: ['pdf'], doc: ['ole'], xls: ['ole'], ppt: ['ole'],
      docx: ['zip'], xlsx: ['zip'], pptx: ['zip'], txt: ['text'], csv: ['text'],
    };
    const checks = byExt[ext] || [];
    const ok = checks.some((c) => RawMaterialReceivingService.MAGIC.some((m) => m.check === c && m.test(file.buffer)));
    if (!ok) throw new BadRequestException('File content does not match its declared type.');

    return { buffer: file.buffer, mime, ext };
  }

  private deleteReceiptFile(fileUrl: string): void {
    if (!fileUrl || !fileUrl.startsWith('/uploads/receipts/')) return;
    const relativePath = fileUrl.replace('/uploads/', '');
    const filePath = path.join(this.storagePath, relativePath);
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // non-fatal: file may have been deleted already
    }
  }

  async addReceiptDocument(
    companyId: string,
    receiptId: string,
    kind: 'PHOTO' | 'ATTACHMENT',
    file: any,
    userId?: string,
    allowedDivisionIds?: DivisionScope,
  ) {
    const receipt = await this.receiptRepo.findOne({ where: { id: receiptId, companyId } });
    if (!receipt) throw new NotFoundException(`Receipt '${receiptId}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(receipt.divisionId, allowedDivisionIds);

    const normKind = kind === 'PHOTO' ? 'PHOTO' : 'ATTACHMENT';
    const { buffer, mime, ext } = this.validateReceiptFile(file, normKind);

    const dir = path.join(this.storagePath, 'receipts', companyId, receiptId);
    const fileName = `${crypto.randomUUID()}.${ext}`;
    const filePath = path.join(dir, fileName);
    let written = false;
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath, buffer);
      written = true;
      const doc = await this.docRepo.save(this.docRepo.create({
        companyId,
        receiptId,
        kind: normKind,
        fileName: String(file.originalname).slice(0, 255),
        fileUrl: `/uploads/receipts/${companyId}/${receiptId}/${fileName}`,
        mimeType: mime,
        fileSize: Buffer.byteLength(buffer),
        createdBy: userId ?? null,
      }));
      return doc;
    } catch (error) {
      if (written && fs.existsSync(filePath)) {
        try { fs.unlinkSync(filePath); } catch { /* ignore */ }
      }
      throw error;
    }
  }

  async listReceiptDocuments(companyId: string, receiptId: string, allowedDivisionIds?: DivisionScope) {
    const receipt = await this.receiptRepo.findOne({ where: { id: receiptId, companyId } });
    if (!receipt) throw new NotFoundException(`Receipt '${receiptId}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(receipt.divisionId, allowedDivisionIds);
    const docs = await this.docRepo.find({
      where: { receiptId, companyId },
      order: { uploadedAt: 'ASC' },
    });
    return docs.map((d) => ({
      id: d.id,
      kind: d.kind,
      fileName: d.fileName,
      fileUrl: d.fileUrl,
      mimeType: d.mimeType,
      fileSize: d.fileSize,
      uploadedAt: d.uploadedAt,
    }));
  }

  async removeReceiptDocument(companyId: string, receiptId: string, docId: string, allowedDivisionIds?: DivisionScope): Promise<void> {
    const receipt = await this.receiptRepo.findOne({ where: { id: receiptId, companyId } });
    if (!receipt) throw new NotFoundException(`Receipt '${receiptId}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(receipt.divisionId, allowedDivisionIds);
    const doc = await this.docRepo.findOne({ where: { id: docId, receiptId, companyId } });
    if (!doc) throw new NotFoundException(`Document '${docId}' not found in this company.`);
    await this.docRepo.delete({ id: docId });
    this.deleteReceiptFile(doc.fileUrl);
  }

  async shareReceiptWhatsApp(companyId: string, receiptId: string, dto: WhatsAppReceiptShareDto, userId?: string, allowedDivisionIds?: DivisionScope) {
    const receipt = await this.receiptRepo.findOne({ where: { id: receiptId, companyId } });
    if (!receipt) throw new NotFoundException(`Receipt '${receiptId}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(receipt.divisionId, allowedDivisionIds);

    const setting = await this.settingRepo.findOne({
      where: { settingType: 'WHATSAPP', enabled: true, isActive: true, companyId },
    } as any);
    if (!setting) {
      return { enqueued: false, reason: 'WA_NOT_CONFIGURED' };
    }

    const delivery = await this.deliveryRepo.save(this.deliveryRepo.create({
      companyId,
      channel: 'WHATSAPP',
      recipientType: 'PHONE',
      recipientAddress: dto.phone,
      renderedSubject: null,
      renderedBody: dto.message,
      templateCode: 'RMR_RECEIPT_SHARE',
      status: 'QUEUED',
      maxRetries: 3,
      createdBy: userId ?? null,
    }));
    return { enqueued: true, deliveryId: delivery.id };
  }

  private deleteReturnFile(fileUrl: string): void {
    if (!fileUrl || !fileUrl.startsWith('/uploads/returns/')) return;
    const relativePath = fileUrl.replace('/uploads/', '');
    const filePath = path.join(this.storagePath, relativePath);
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // non-fatal: file may have been deleted already
    }
  }

  async addReturnDocument(
    companyId: string,
    returnId: string,
    kind: 'PHOTO' | 'ATTACHMENT',
    file: any,
    userId?: string,
    allowedDivisionIds?: DivisionScope,
  ) {
    const returnHeader = await this.returnRepo.findOne({ where: { id: returnId, companyId } });
    if (!returnHeader) throw new NotFoundException(`Return '${returnId}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(returnHeader.divisionId, allowedDivisionIds);

    const normKind = kind === 'PHOTO' ? 'PHOTO' : 'ATTACHMENT';
    const { buffer, mime, ext } = this.validateReceiptFile(file, normKind);

    const dir = path.join(this.storagePath, 'returns', companyId, returnId);
    const fileName = `${crypto.randomUUID()}.${ext}`;
    const filePath = path.join(dir, fileName);
    let written = false;
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath, buffer);
      written = true;
      const doc = await this.returnDocRepo.save(this.returnDocRepo.create({
        companyId,
        returnId,
        kind: normKind,
        fileName: String(file.originalname).slice(0, 255),
        fileUrl: `/uploads/returns/${companyId}/${returnId}/${fileName}`,
        mimeType: mime,
        fileSize: Buffer.byteLength(buffer),
        createdBy: userId ?? null,
      }));
      return doc;
    } catch (error) {
      if (written && fs.existsSync(filePath)) {
        try { fs.unlinkSync(filePath); } catch { /* ignore */ }
      }
      throw error;
    }
  }

  async listReturnDocuments(companyId: string, returnId: string, allowedDivisionIds?: DivisionScope) {
    const returnHeader = await this.returnRepo.findOne({ where: { id: returnId, companyId } });
    if (!returnHeader) throw new NotFoundException(`Return '${returnId}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(returnHeader.divisionId, allowedDivisionIds);
    const docs = await this.returnDocRepo.find({
      where: { returnId, companyId },
      order: { uploadedAt: 'ASC' },
    });
    return docs.map((d) => ({
      id: d.id,
      kind: d.kind,
      fileName: d.fileName,
      fileUrl: d.fileUrl,
      mimeType: d.mimeType,
      fileSize: d.fileSize,
      uploadedAt: d.uploadedAt,
    }));
  }

  async removeReturnDocument(companyId: string, returnId: string, docId: string, allowedDivisionIds?: DivisionScope): Promise<void> {
    const returnHeader = await this.returnRepo.findOne({ where: { id: returnId, companyId } });
    if (!returnHeader) throw new NotFoundException(`Return '${returnId}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(returnHeader.divisionId, allowedDivisionIds);
    const doc = await this.returnDocRepo.findOne({ where: { id: docId, returnId, companyId } });
    if (!doc) throw new NotFoundException(`Document '${docId}' not found in this company.`);
    await this.returnDocRepo.delete({ id: docId });
    this.deleteReturnFile(doc.fileUrl);
  }

  async shareReturnWhatsApp(companyId: string, returnId: string, dto: WhatsAppReceiptShareDto, userId?: string, allowedDivisionIds?: DivisionScope) {
    const returnHeader = await this.returnRepo.findOne({ where: { id: returnId, companyId } });
    if (!returnHeader) throw new NotFoundException(`Return '${returnId}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(returnHeader.divisionId, allowedDivisionIds);

    const setting = await this.settingRepo.findOne({
      where: { settingType: 'WHATSAPP', enabled: true, isActive: true, companyId },
    } as any);
    if (!setting) {
      return { enqueued: false, reason: 'WA_NOT_CONFIGURED' };
    }

    const delivery = await this.deliveryRepo.save(this.deliveryRepo.create({
      companyId,
      channel: 'WHATSAPP',
      recipientType: 'PHONE',
      recipientAddress: dto.phone,
      renderedSubject: null,
      renderedBody: dto.message,
      templateCode: 'RMR_RETURN_SHARE',
      status: 'QUEUED',
      maxRetries: 3,
      createdBy: userId ?? null,
    }));
    return { enqueued: true, deliveryId: delivery.id };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Stock posting helpers (inside an active transaction)
  // ─────────────────────────────────────────────────────────────────────────

  private async postReceiptStock(
    manager: EntityManager,
    header: RawMaterialReceipt,
    lines: RawMaterialReceiptLine[],
    userId: string | undefined,
  ): Promise<void> {
    for (const line of lines) {
      const received = Number(line.receivedQuantity || 0);
      if (received <= 0) continue; // Business rule: no stock movement for zero received quantity.
      await this.ledgerService.create({
        companyId: header.companyId,
        transactionType: 'RECEIPT',
        transactionDate: new Date(`${header.receiptDate}T00:00:00`),
        itemId: line.itemId!,
        warehouseId: header.warehouseId!,
        quantity: received,
        uomId: line.uomId!,
        direction: 'IN',
        referenceType: 'MATERIAL_RECEIPT',
        referenceId: line.id,
        referenceNumber: header.receiptCode,
        notes: `Raw material receipt ${header.receiptCode}${header.gatePassNo ? ` — gate pass ${header.gatePassNo}` : ''}`,
        createdBy: userId,
        divisionId: header.divisionId,
        sectionId: header.sectionId,
        departmentId: header.departmentId,
      }, manager);
      await this.balanceService.updateBalance(
        header.companyId, line.itemId!, header.warehouseId!, null, null, line.uomId!, received, 'IN', manager,
      );
    }
  }

  private async postReturnStock(
    manager: EntityManager,
    header: RawMaterialReturn,
    lines: RawMaterialReturnLine[],
    userId: string | undefined,
  ): Promise<void> {
    for (const line of lines) {
      const quantity = Number(line.quantity || 0);
      if (quantity <= 0) continue;
      await this.ledgerService.create({
        companyId: header.companyId,
        transactionType: 'RETURN_OUT',
        transactionDate: new Date(`${header.returnDate}T00:00:00`),
        itemId: line.itemId!,
        warehouseId: header.warehouseId!,
        quantity,
        uomId: line.uomId!,
        direction: 'OUT',
        referenceType: 'MATERIAL_RETURN',
        referenceId: line.id,
        referenceNumber: header.returnCode,
        notes: `Raw material return ${header.returnCode}${header.sourceNo ? ` — source ${header.sourceNo}` : ''}`,
        createdBy: userId,
        divisionId: header.divisionId,
        sectionId: header.sectionId,
        departmentId: header.departmentId,
      }, manager);
      await this.balanceService.updateBalance(
        header.companyId, line.itemId!, header.warehouseId!, null, null, line.uomId!, quantity, 'OUT', manager,
      );
    }
  }

  private async reverseStockForLines(
    manager: EntityManager,
    companyId: string,
    dirForLine: (line: { itemId: string | null; uomId: string | null; receivedQuantity?: number; quantity?: number }) => { direction: 'IN' | 'OUT'; qty: number } | null,
    lines: Array<{ id: string; itemId: string | null; uomId: string | null; receivedQuantity?: number; quantity?: number }>,
    warehouseId: string,
    allowNegative: boolean = false,
  ): Promise<void> {
    for (const line of lines) {
      const mapped = dirForLine(line);
      if (!mapped || mapped.qty <= 0) continue;
      const reverseDir: 'IN' | 'OUT' = mapped.direction === 'IN' ? 'OUT' : 'IN';
      await this.balanceService.updateBalance(
        companyId, line.itemId!, warehouseId, null, null, line.uomId!, mapped.qty, reverseDir, manager, allowNegative,
      );
      await manager.getRepository(StockLedger).delete({
        companyId,
        referenceType: In(['MATERIAL_RECEIPT', 'MATERIAL_RETURN']),
        referenceId: line.id,
      });
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Create
  // ─────────────────────────────────────────────────────────────────────────

  // ---------------------------------------------------------------------------
  // Procurement Phase 2 (C8) - keep PO receipts, over-receipt control and the
  // GRN accrual (DR 1210 / CR 2010) aligned with raw-material receipts.
  // ---------------------------------------------------------------------------

  /**
   * Recompute the PO's received quantities / value / status from its source
   * documents and enforce the over-receipt tolerance. Must run inside the
   * receipt transaction AFTER the receipt lines are written.
   */
  private async syncPurchaseOrder(
    manager: EntityManager,
    poId: string | null | undefined,
    receiptCode: string,
    receiptId: string,
    ctx?: RawMaterialReceiptOverrideContext,
    itemIds?: Array<string | null | undefined>,
  ): Promise<void> {
    if (!poId) return;
    const result = await recomputePoReceipts(manager, poId);
    if (!result) return;
    // Only the items on THIS receipt are checked: re-syncing older drift on
    // other lines must never block an unrelated delivery.
    const scope = new Set((itemIds || []).filter(Boolean) as string[]);
    const over = findOverReceipts(scope.size ? result.lines.filter((l) => scope.has(l.itemId)) : []);
    if (over.length === 0) return;
    if (!ctx?.isSuperAdmin) {
      throw new BadRequestException(
        `Over-receipt on purchase order ${result.poCode} beyond the ${getOverReceiptTolerancePct()}% tolerance: ${over.join('; ')}. Correct the received quantity, amend the purchase order, or ask a Super Administrator to override.`,
      );
    }
    await recordAdminOverrideAudit(manager, {
      actor: ctx.actor,
      action: 'SUPER_ADMIN_OVERRIDE_OVER_RECEIPT',
      targetType: 'GOODS_RECEIPT',
      targetId: receiptId,
      targetName: receiptCode,
      previousStatus: 'CONFIRMED',
      details: `Super Administrator accepted an over-receipt on raw material receipt ${receiptCode} against purchase order ${result.poCode}: ${over.join('; ')}.`,
    });
  }

  /** Base-currency (PKR) value of a raw-material receipt at its PO line prices. */
  private async receiptAccrualValue(
    manager: EntityManager,
    poId: string,
    receiptCode: string,
    lines: Array<{ itemId: string | null; receivedQuantity?: number | string | null }>,
  ): Promise<{ amount: number; supplierId: string | null; divisionId: string | null }> {
    const poRows: any[] = await manager.query(
      `SELECT supplier_id, currency_code, exchange_rate, division_id FROM purchase_orders WHERE id = $1`,
      [poId],
    );
    const po = poRows?.[0];
    if (!po) return { amount: 0, supplierId: null, divisionId: null };
    const priceRows: any[] = await manager.query(
      `SELECT item_id, unit_price FROM purchase_order_lines WHERE po_id = $1 ORDER BY line_number ASC`,
      [poId],
    );
    const priceByItem = new Map<string, number>();
    for (const r of priceRows || []) {
      if (!priceByItem.has(r.item_id)) priceByItem.set(r.item_id, Number(r.unit_price || 0));
    }
    let value = 0;
    for (const l of lines) {
      if (!l.itemId) continue;
      value += Number(l.receivedQuantity || 0) * (priceByItem.get(l.itemId) || 0);
    }
    if (value <= 0) return { amount: 0, supplierId: po.supplier_id, divisionId: po.division_id || null };
    const rate = requireExchangeRate(po.currency_code, `Raw material receipt ${receiptCode}`, po.exchange_rate);
    return { amount: round2(value * rate), supplierId: po.supplier_id, divisionId: po.division_id || null };
  }

  /**
   * Bring the receipt's GL accrual to `target` (base currency): the first
   * accrual posts DR 1210 / CR 2010, later changes post the exact delta as an
   * adjustment (or a reversal when the receipt is removed).
   */
  private async syncReceiptAccrual(
    manager: EntityManager,
    header: { id: string; companyId: string; receiptCode: string; receiptDate?: string | null; divisionId?: string | null },
    previous: number,
    target: number,
    meta: { supplierId: string | null; divisionId: string | null },
    userId: string | undefined,
    kind: 'POST' | 'REVERSE',
  ): Promise<void> {
    if (!this.autoPosting) return;
    const delta = round2(target - previous);
    if (Math.abs(delta) <= 0.005) return;
    const divisionId = header.divisionId || meta.divisionId || null;
    if (previous <= 0.005 && delta > 0) {
      await this.autoPosting.postGoodsReceiptAccrual({
        companyId: header.companyId,
        grnId: header.id,
        grnNumber: header.receiptCode,
        receiptDate: header.receiptDate ? new Date(`${String(header.receiptDate).slice(0, 10)}T00:00:00`) : new Date(),
        amount: delta,
        supplierId: meta.supplierId,
        divisionId,
        actorId: userId,
        manager,
        referenceType: 'MATERIAL_RECEIPT',
      });
      return;
    }
    await this.autoPosting.postGoodsReceiptAccrualAdjustment({
      companyId: header.companyId,
      grnId: header.id,
      grnNumber: header.receiptCode,
      amount: delta,
      kind: kind === 'REVERSE' ? 'REVERSAL' : 'ADJUSTMENT',
      supplierId: meta.supplierId,
      divisionId,
      reason: kind === 'REVERSE' ? 'raw material receipt removed' : 'raw material receipt edited',
      actorId: userId,
      manager,
      sourceType: 'MATERIAL_RECEIPT',
    });
  }

  async createReceipt(
    companyId: string,
    dto: CreateRawMaterialReceiptDto,
    userId?: string,
    allowedDivisionIds?: DivisionScope,
    ctx?: RawMaterialReceiptOverrideContext,
  ) {
    // Prompt #26 — refuse to POST into a division outside the caller's scope
    // BEFORE any validation or stock posting happens.
    RawMaterialReceivingService.assertDivisionAllowed(dto.divisionId, allowedDivisionIds);
    await this.validateOrg(companyId, dto.divisionId, dto.sectionId, dto.departmentId);
    await this.validateWarehouse(dto.warehouseId, companyId);
    await this.validateLines(companyId, dto.items, {
      checkRawMaterial: true,
      divisionId: dto.divisionId,
      sectionId: dto.sectionId,
      departmentId: dto.departmentId,
    });
    this.dedupeItems(dto.items);

    const gatePassNo = dto.gatePassNo && String(dto.gatePassNo).trim() ? String(dto.gatePassNo).trim() : null;

    let duplicate = false;
    const header = await this.receiptRepo.manager.transaction(async (manager) => {
      if (gatePassNo) {
        const lockKey = `${companyId}|${gatePassNo}`;
        await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKey]);
        const prior = await manager.getRepository(RawMaterialReceipt).findOne({
          where: { companyId, gatePassNo, status: Not('CANCELLED') },
          order: { createdAt: 'ASC' },
        });
        if (prior) {
          duplicate = true;
          return { header: prior, lines: [] };
        }
      }

      // Determine if a PO was referenced
      const targetOrderId = (dto as any).purchaseOrderId || dto.productionOrderId;
      let purchaseOrderId: string | null = null;
      let productionOrderId: string | null = null;
      let poCodeRef: string | null = null;

      if (targetOrderId) {
        const poRows = await manager.query(
          `SELECT id, po_code FROM purchase_orders WHERE id = $1 AND company_id = $2`,
          [targetOrderId, companyId],
        );
        if (poRows && poRows.length > 0) {
          purchaseOrderId = poRows[0].id;
          poCodeRef = poRows[0].po_code;
        } else {
          productionOrderId = targetOrderId;
        }
      }

      const receiptCode = await this.nextCode('receipt', manager);
      const savedHeader = await manager.getRepository(RawMaterialReceipt).save(
        manager.getRepository(RawMaterialReceipt).create({
          companyId,
          receiptCode,
          gatePassNo,
          sourceNo: dto.sourceNo ?? null,
          heatNumber: dto.heatNumber ?? null,
          receiptDate: dto.receiptDate ? dto.receiptDate.slice(0, 10) : new Date().toISOString().slice(0, 10),
          divisionId: dto.divisionId,
          sectionId: dto.sectionId,
          departmentId: dto.departmentId,
          warehouseId: dto.warehouseId,
          purchaseOrderId,
          productionOrderId,
          reference: dto.reference || poCodeRef || null,
          status: 'CONFIRMED',
          remarks: dto.remarks ?? null,
          createdBy: userId ?? null,
        }),
      );

      const lineRepo = manager.getRepository(RawMaterialReceiptLine);
      const lines: RawMaterialReceiptLine[] = [];
      for (let i = 0; i < dto.items.length; i++) {
        const it = dto.items[i];
        const received = Number(it.receivedQuantity || 0);
        lines.push(await lineRepo.save(lineRepo.create({
          companyId,
          receiptId: savedHeader.id,
          lineNumber: i + 1,
          itemId: it.itemId,
          uomId: it.uomId,
          gatePassQuantity: Number(it.gatePassQuantity || 0),
          receivedQuantity: received,
          difference: Number(it.gatePassQuantity || 0) - received,
          remarks: it.remarks ?? null,
          createdBy: userId ?? null,
        })));
      }

      await this.postReceiptStock(manager, savedHeader, lines, userId);

      if (purchaseOrderId) {
        // PO received qty / value / status recomputed from all source documents,
        // with the over-receipt tolerance enforced (Super Administrator may override).
        await this.syncPurchaseOrder(manager, purchaseOrderId, receiptCode, savedHeader.id, ctx, lines.map((l) => l.itemId));
        const accrual = await this.receiptAccrualValue(manager, purchaseOrderId, receiptCode, lines);
        await this.syncReceiptAccrual(manager, savedHeader, 0, accrual.amount, accrual, userId, 'POST');
        if (accrual.amount > 0.005) {
          await manager.query(`UPDATE raw_material_receipts SET accrued_amount = $1 WHERE id = $2`, [accrual.amount, savedHeader.id]);
        }
      }
      return { header: savedHeader, lines };
    });

    const receipt = await this.findReceiptById(companyId, header.header.id, allowedDivisionIds);
    return duplicate ? { ...receipt, alreadyProcessed: true } : receipt;
  }

  async createReturn(companyId: string, dto: CreateRawMaterialReturnDto, userId?: string, allowedDivisionIds?: DivisionScope) {
    RawMaterialReceivingService.assertDivisionAllowed(dto.divisionId, allowedDivisionIds);
    await this.validateOrg(companyId, dto.divisionId, dto.sectionId, dto.departmentId);
    await this.validateWarehouse(dto.warehouseId, companyId);
    await this.validateLines(companyId, dto.items, {
      checkRawMaterial: true,
      divisionId: dto.divisionId,
      sectionId: dto.sectionId,
      departmentId: dto.departmentId,
    });
    this.dedupeItems(dto.items);
    await this.checkReturnAvailability(companyId, dto.warehouseId, dto.items);

    const created = await this.returnRepo.manager.transaction(async (manager) => {
      const returnCode = await this.nextCode('return', manager);
      const savedHeader = await manager.getRepository(RawMaterialReturn).save(
        manager.getRepository(RawMaterialReturn).create({
          companyId,
          returnCode,
          sourceNo: dto.sourceNo ?? null,
          returnDate: dto.returnDate ? dto.returnDate.slice(0, 10) : new Date().toISOString().slice(0, 10),
          divisionId: dto.divisionId,
          sectionId: dto.sectionId,
          departmentId: dto.departmentId,
          warehouseId: dto.warehouseId,
          referenceReceiptId: dto.referenceReceiptId ?? null,
          productionOrderId: dto.productionOrderId ?? null,
          reference: dto.reference ?? null,
          reason: dto.reason ?? null,
          status: 'CONFIRMED',
          remarks: dto.remarks ?? null,
          createdBy: userId ?? null,
        }),
      );

      const lineRepo = manager.getRepository(RawMaterialReturnLine);
      const lines: RawMaterialReturnLine[] = [];
      for (let i = 0; i < dto.items.length; i++) {
        const it = dto.items[i];
        lines.push(await lineRepo.save(lineRepo.create({
          companyId,
          returnId: savedHeader.id,
          lineNumber: i + 1,
          itemId: it.itemId,
          uomId: it.uomId,
          quantity: Number(it.quantity || 0),
          remarks: it.remarks ?? null,
          createdBy: userId ?? null,
        })));
      }

      await this.postReturnStock(manager, savedHeader, lines, userId);
      return { header: savedHeader, lines };
    });

    return this.findReturnById(companyId, created.header.id, allowedDivisionIds);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Update (delta-based stock handling; mirrors the inventory adjustment pattern)
  // ─────────────────────────────────────────────────────────────────────────

  async updateReceipt(
    id: string,
    companyId: string,
    dto: UpdateRawMaterialReceiptDto,
    userId?: string,
    allowedDivisionIds?: DivisionScope,
    ctx?: RawMaterialReceiptOverrideContext,
  ) {
    const existing = await this.receiptRepo.findOne({
      where: { id, companyId },
      relations: ['lines'],
    });
    if (!existing) throw new NotFoundException(`Receipt '${id}' not found in this company.`);
    // Prompt #26 — cannot edit a document that is not already in scope, and
    // cannot move a document INTO an out-of-scope division.
    RawMaterialReceivingService.assertDivisionAllowed(existing.divisionId, allowedDivisionIds);

    const divisionId = dto.divisionId ?? existing.divisionId!;
    const sectionId = dto.sectionId ?? existing.sectionId!;
    const departmentId = dto.departmentId ?? existing.departmentId!;
    const warehouseId = dto.warehouseId ?? existing.warehouseId!;
    if (!divisionId || !sectionId || !departmentId || !warehouseId) {
      throw new BadRequestException('Division, Section, Department and Warehouse are required.');
    }
    RawMaterialReceivingService.assertDivisionAllowed(divisionId, allowedDivisionIds);
    await this.validateOrg(companyId, divisionId, sectionId, departmentId);
    await this.validateWarehouse(warehouseId, companyId);
    if (dto.items) {
      await this.validateLines(companyId, dto.items, {
        checkRawMaterial: true,
        divisionId,
        sectionId,
        departmentId,
      });
      this.dedupeItems(dto.items);
    }

    const targetGatePassNo =
      dto.gatePassNo !== undefined && dto.gatePassNo !== null && String(dto.gatePassNo).trim()
        ? String(dto.gatePassNo).trim()
        : null;
    if (targetGatePassNo) {
      const clash = await this.receiptRepo.findOne({
        where: { companyId, gatePassNo: targetGatePassNo, id: Not(id), status: Not('CANCELLED') },
      });
      if (clash) {
        throw new BadRequestException(
          `Gate pass '${targetGatePassNo}' is already processed by receipt '${clash.receiptCode}'. A gate pass can be processed only once.`,
        );
      }
    }

    await this.receiptRepo.manager.transaction(async (manager) => {
      const lineRepo = manager.getRepository(RawMaterialReceiptLine);

      if (dto.items) {
        await this.reverseStockForLines(
          manager, companyId,
          (line) => {
            const qty = Number(line.receivedQuantity || 0);
            return qty > 0 ? { direction: 'IN' as const, qty } : null;
          },
          existing.lines,
          existing.warehouseId!,
          true,
        );

        const existingLines = existing.lines!.map((l) => l.id);
        if (existingLines.length > 0) {
          await lineRepo.delete({ id: In(existingLines) });
        }
      }

      // Determine if a PO was referenced (Purchase Order vs Production Order)
      const targetOrderId = (dto as any).purchaseOrderId !== undefined 
        ? (dto as any).purchaseOrderId 
        : dto.productionOrderId;
      let purchaseOrderId: string | null = existing.purchaseOrderId ?? null;
      let productionOrderId: string | null = existing.productionOrderId ?? null;
      let poCodeRef: string | null = null;

      if (targetOrderId !== undefined) {
        if (!targetOrderId) {
          purchaseOrderId = null;
          productionOrderId = null;
        } else {
          const poRows = await manager.query(
            `SELECT id, po_code FROM purchase_orders WHERE id = $1 AND company_id = $2`,
            [targetOrderId, companyId],
          );
          if (poRows && poRows.length > 0) {
            purchaseOrderId = poRows[0].id;
            productionOrderId = null;
            poCodeRef = poRows[0].po_code;
          } else {
            purchaseOrderId = null;
            productionOrderId = targetOrderId;
          }
        }
      }

      const { lines: _removedLines, ...existingScalar } = existing;
      const updated = await manager.getRepository(RawMaterialReceipt).save({
        ...existingScalar,
        gatePassNo: dto.gatePassNo !== undefined ? targetGatePassNo : existing.gatePassNo,
        sourceNo: dto.sourceNo !== undefined ? dto.sourceNo ?? null : existing.sourceNo,
        heatNumber: dto.heatNumber !== undefined ? dto.heatNumber ?? null : existing.heatNumber,
        receiptDate: dto.receiptDate ? dto.receiptDate.slice(0, 10) : existing.receiptDate,
        divisionId,
        sectionId,
        departmentId,
        warehouseId,
        purchaseOrderId,
        productionOrderId,
        reference: dto.reference !== undefined ? (dto.reference ?? null) : (poCodeRef || existing.reference),
        remarks: dto.remarks !== undefined ? dto.remarks ?? null : existing.remarks,
        updatedBy: userId ?? null,
      });

      if (dto.items) {
        const lines: RawMaterialReceiptLine[] = [];
        for (let i = 0; i < dto.items.length; i++) {
          const it = dto.items[i];
          const received = Number(it.receivedQuantity || 0);
          lines.push(await lineRepo.save(lineRepo.create({
            companyId,
            receiptId: updated.id,
            lineNumber: i + 1,
            itemId: it.itemId,
            uomId: it.uomId,
            gatePassQuantity: Number(it.gatePassQuantity || 0),
            receivedQuantity: received,
            difference: Number(it.gatePassQuantity || 0) - received,
            remarks: it.remarks ?? null,
            createdBy: userId ?? null,
          })));
        }
        await this.postReceiptStock(manager, updated, lines, userId);
      }

      // Re-sync every PO this receipt touches (old link and new link); the
      // over-receipt check covers the items on this receipt.
      const previousPoId = existing.purchaseOrderId ?? null;
      const currentLines = await lineRepo.find({ where: { receiptId: updated.id } });
      for (const poId of Array.from(new Set([previousPoId, purchaseOrderId].filter(Boolean)))) {
        await this.syncPurchaseOrder(
          manager, poId as string, updated.receiptCode, updated.id, ctx,
          poId === purchaseOrderId ? currentLines.map((l) => l.itemId) : [],
        );
      }
      const previousAccrual = Number((existing as any).accruedAmount || 0);
      const accrual = purchaseOrderId
        ? await this.receiptAccrualValue(manager, purchaseOrderId, updated.receiptCode, currentLines)
        : { amount: 0, supplierId: null, divisionId: null };
      await this.syncReceiptAccrual(manager, updated, previousAccrual, accrual.amount, accrual, userId, 'POST');
      if (Math.abs(accrual.amount - previousAccrual) > 0.005) {
        await manager.query(`UPDATE raw_material_receipts SET accrued_amount = $1 WHERE id = $2`, [accrual.amount, updated.id]);
      }
    });

    return this.findReceiptById(companyId, id, allowedDivisionIds);
  }

  async updateReturn(id: string, companyId: string, dto: UpdateRawMaterialReturnDto, userId?: string, allowedDivisionIds?: DivisionScope) {
    const existing = await this.returnRepo.findOne({
      where: { id, companyId },
      relations: ['lines'],
    });
    if (!existing) throw new NotFoundException(`Return '${id}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(existing.divisionId, allowedDivisionIds);

    const divisionId = dto.divisionId ?? existing.divisionId!;
    const sectionId = dto.sectionId ?? existing.sectionId!;
    const departmentId = dto.departmentId ?? existing.departmentId!;
    const warehouseId = dto.warehouseId ?? existing.warehouseId!;
    if (!divisionId || !sectionId || !departmentId || !warehouseId) {
      throw new BadRequestException('Division, Section, Department and Warehouse are required.');
    }
    RawMaterialReceivingService.assertDivisionAllowed(divisionId, allowedDivisionIds);
    await this.validateOrg(companyId, divisionId, sectionId, departmentId);
    await this.validateWarehouse(warehouseId, companyId);
    if (dto.items) {
      await this.validateLines(companyId, dto.items, {
        checkRawMaterial: true,
        divisionId,
        sectionId,
        departmentId,
      });
      this.dedupeItems(dto.items);
      await this.checkReturnAvailability(companyId, warehouseId, dto.items);
    }

    await this.returnRepo.manager.transaction(async (manager) => {
      const lineRepo = manager.getRepository(RawMaterialReturnLine);

      if (dto.items) {
        await this.reverseStockForLines(
          manager, companyId,
          (line) => {
            const qty = Number(line.quantity || 0);
            return qty > 0 ? { direction: 'OUT' as const, qty } : null;
          },
          existing.lines,
          existing.warehouseId!,
        );

        const existingLines = existing.lines!.map((l) => l.id);
        if (existingLines.length > 0) {
          await lineRepo.delete({ id: In(existingLines) });
        }
      }

      const { lines: _removedLines, ...existingScalar } = existing;
      const updated = await manager.getRepository(RawMaterialReturn).save({
        ...existingScalar,
        sourceNo: dto.sourceNo !== undefined ? dto.sourceNo ?? null : existing.sourceNo,
        returnDate: dto.returnDate ? dto.returnDate.slice(0, 10) : existing.returnDate,
        divisionId,
        sectionId,
        departmentId,
        warehouseId,
        referenceReceiptId: dto.referenceReceiptId !== undefined ? dto.referenceReceiptId ?? null : existing.referenceReceiptId,
        productionOrderId: dto.productionOrderId !== undefined ? dto.productionOrderId ?? null : existing.productionOrderId,
        reference: dto.reference !== undefined ? dto.reference ?? null : existing.reference,
        reason: dto.reason !== undefined ? dto.reason ?? null : existing.reason,
        remarks: dto.remarks !== undefined ? dto.remarks ?? null : existing.remarks,
        updatedBy: userId ?? null,
      });

      if (dto.items) {
        const lines: RawMaterialReturnLine[] = [];
        for (let i = 0; i < dto.items.length; i++) {
          const it = dto.items[i];
          lines.push(await lineRepo.save(lineRepo.create({
            companyId,
            returnId: updated.id,
            lineNumber: i + 1,
            itemId: it.itemId,
            uomId: it.uomId,
            quantity: Number(it.quantity || 0),
            remarks: it.remarks ?? null,
            createdBy: userId ?? null,
          })));
        }
        await this.postReturnStock(manager, updated, lines, userId);
      }
    });

    return this.findReturnById(companyId, id, allowedDivisionIds);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Delete (reverses posted stock, atomic)
  // ─────────────────────────────────────────────────────────────────────────

  async removeReceipt(
    id: string,
    companyId: string,
    allowedDivisionIds?: DivisionScope,
    userId?: string,
  ): Promise<void> {
    const existing = await this.receiptRepo.findOne({
      where: { id, companyId },
      relations: ['lines', 'documents'],
    });
    if (!existing) throw new NotFoundException(`Receipt '${id}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(existing.divisionId, allowedDivisionIds);

    await this.receiptRepo.manager.transaction(async (manager) => {
      await this.reverseStockForLines(
        manager, companyId,
        (line) => {
          const qty = Number(line.receivedQuantity || 0);
          return qty > 0 ? { direction: 'IN' as const, qty } : null;
        },
        existing.lines,
        existing.warehouseId!,
        true,
      );
      await manager.getRepository(RawMaterialReceipt).delete({ id });

      // The PO no longer counts this receipt, and its accrual is reversed.
      if (existing.purchaseOrderId) {
        await this.syncPurchaseOrder(manager, existing.purchaseOrderId, existing.receiptCode, existing.id);
      }
      const previousAccrual = Number((existing as any).accruedAmount || 0);
      if (previousAccrual > 0.005) {
        await this.syncReceiptAccrual(
          manager, existing, previousAccrual, 0, { supplierId: null, divisionId: null }, userId, 'REVERSE',
        );
      }
    });

    // Header (and its document rows) are gone via ON DELETE CASCADE — clean bytes
    // off disk so no orphans remain.
    for (const doc of existing.documents || []) {
      this.deleteReceiptFile(doc.fileUrl);
    }
  }

  async removeReturn(id: string, companyId: string, allowedDivisionIds?: DivisionScope): Promise<void> {
    const existing = await this.returnRepo.findOne({
      where: { id, companyId },
      relations: ['lines'],
    });
    if (!existing) throw new NotFoundException(`Return '${id}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(existing.divisionId, allowedDivisionIds);

    await this.returnRepo.manager.transaction(async (manager) => {
      await this.reverseStockForLines(
        manager, companyId,
        (line) => {
          const qty = Number(line.quantity || 0);
          return qty > 0 ? { direction: 'OUT' as const, qty } : null;
        },
        existing.lines,
        existing.warehouseId!,
        true,
      );
      await manager.getRepository(RawMaterialReturn).delete({ id });
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Queries
  // ─────────────────────────────────────────────────────────────────────────

  async getFormReferenceData(companyId: string, allowedDivisionIds?: DivisionScope) {
    const [warehouses, items, uoms, divisions, productionOrders, sections, departments] = await Promise.all([
      this.warehouseRepo.find({
        where: { companyId, status: 'ACTIVE' as any },
        order: { warehouseCode: 'ASC' },
      }),
      this.itemRepo.find({
        where: { companyId, status: 'ACTIVE' as any, itemType: ItemType.RAW_MATERIAL },
        order: { itemCode: 'ASC' },
        take: 500,
      }),
      this.uomRepo.find({
        where: { status: 'ACTIVE' as any },
        order: { code: 'ASC' },
      }),
      this.divisionRepo.find({
        where: { companyId, isActive: true, status: 'ACTIVE' as any },
        order: { name: 'ASC' as any },
      }),
      this.receiptRepo.manager.query(
        `SELECT id, po_code AS "order_number", po_code, status, warehouse_id
           FROM purchase_orders
          WHERE company_id = $1 AND is_active = true
          UNION ALL
         SELECT id, order_number, order_number AS po_code, status, NULL::uuid AS warehouse_id
           FROM production_orders
          WHERE company_id = $1 AND deleted_at IS NULL
          ORDER BY "order_number" DESC
          LIMIT 200`,
        [companyId],
      ),
      // Bundle the full (small) organization lookup lists into the single form-data
      // response so Division → Section → Department cascades resolve client-side
      // without three extra guarded round-trips to the (high-latency) database.
      this.sectionRepo.find({
        where: { status: 'ACTIVE' as any },
        order: { name: 'ASC' },
      }),
      this.departmentRepo.find({
        where: { status: 'ACTIVE' as any },
        order: { name: 'ASC' },
      }),
    ]);

    // Prompt #26 — the pickers must only ever offer divisions the caller may
    // actually post into, otherwise the UI would let a user pick a division
    // that the server then rejects. `unrestricted` keeps the old behaviour.
    if (isUnrestricted(allowedDivisionIds)) {
      return { warehouses, items, uoms, divisions, productionOrders, sections, departments };
    }
    const ids = allowedDivisionIds as string[];
    const idSet = new Set(ids);
    const scopedDivisions = divisions.filter((d) => idSet.has(d.id));
    return {
      warehouses,
      items,
      uoms,
      divisions: scopedDivisions,
      productionOrders,
      sections: sections.filter((s) => !s.divisionId || idSet.has(s.divisionId)),
      departments: departments.filter((d) => !d.divisionId || idSet.has(d.divisionId)),
    };
  }

  async getPoFulfillment(companyId: string, poId: string) {
    const poRows = await this.receiptRepo.manager.query(
      `SELECT po.id, po.po_code, po.order_date, po.status, po.warehouse_id,
              w.name AS warehouse_name, w.warehouse_code, s.name AS supplier_name
         FROM purchase_orders po
         LEFT JOIN warehouses w ON w.id = po.warehouse_id
         LEFT JOIN suppliers s ON s.id = po.supplier_id
        WHERE po.id = $1 AND po.company_id = $2`,
      [poId, companyId],
    );
    if (!poRows || poRows.length === 0) {
      throw new NotFoundException('Purchase Order ' + poId + ' not found.');
    }

    const lines = await this.receiptRepo.manager.query(
      `SELECT pol.id AS po_line_id, pol.item_id, pol.quantity AS ordered_qty, pol.unit_price,
              i.item_code, i.name AS item_name, pol.uom_id, COALESCE(u.code, u.symbol, 'KG') AS uom_code
         FROM purchase_order_lines pol
         JOIN items i ON i.id = pol.item_id
         LEFT JOIN uoms u ON u.id = pol.uom_id
        WHERE pol.po_id = $1
        ORDER BY pol.line_number ASC`,
      [poId],
    );

    const receiptsAgg = await this.receiptRepo.manager.query(
      `SELECT rl.item_id,
              COALESCE(SUM(rl.received_quantity), 0) AS total_received,
              COALESCE(SUM(rl.gate_pass_quantity), 0) AS total_gp,
              COUNT(DISTINCT r.id) AS receipt_count
         FROM raw_material_receipts r
         JOIN raw_material_receipt_lines rl ON rl.receipt_id = r.id
        WHERE (r.purchase_order_id = $1 OR r.reference = $2)
          AND r.status != 'CANCELLED'
        GROUP BY rl.item_id`,
      [poId, poRows[0].po_code],
    );

    const receivedMap = new Map<string, { totalReceived: number; totalGp: number; receiptCount: number }>();
    for (const r of receiptsAgg) {
      receivedMap.set(r.item_id, {
        totalReceived: Number(r.total_received) || 0,
        totalGp: Number(r.total_gp) || 0,
        receiptCount: Number(r.receipt_count) || 0,
      });
    }

    const items = lines.map((l: any) => {
      const agg = receivedMap.get(l.item_id) || { totalReceived: 0, totalGp: 0, receiptCount: 0 };
      const ordered = Number(l.ordered_qty) || 0;
      const received = agg.totalReceived;
      const remaining = Math.max(0, ordered - received);
      const percent = ordered > 0 ? Math.min(100, Math.round((received / ordered) * 100)) : 100;
      const isClosed = received >= ordered;
      const overReceived = received > ordered ? received - ordered : 0;

      return {
        poLineId: l.po_line_id,
        itemId: l.item_id,
        itemCode: l.item_code,
        itemName: l.item_name,
        uomId: l.uom_id,
        uomCode: l.uom_code,
        orderedQty: ordered,
        receivedQty: received,
        remainingQty: remaining,
        percent,
        isClosed,
        overReceived,
        receiptCount: agg.receiptCount,
      };
    });

    return {
      po: poRows[0],
      items,
    };
  }

  async findAllReceipts(companyId: string, filter: {
    page?: number;
    limit?: number;
    status?: string;
    divisionId?: string;
    sectionId?: string;
    departmentId?: string;
    warehouseId?: string;
    gatePassNo?: string;
    dateFrom?: string;
    dateTo?: string;
  } = {},
    allowedDivisionIds?: DivisionScope,
  ) {
    const { page = 1, limit = 20 } = filter;
    const qb = this.receiptRepo
      .createQueryBuilder('r')
      .leftJoinAndSelect('r.division', 'division')
      .leftJoinAndSelect('r.section', 'section')
      .leftJoinAndSelect('r.department', 'department')
      .leftJoinAndSelect('r.warehouse', 'warehouse')
      .loadRelationCountAndMap('r.lineCount', 'r.lines')
      .where('r.companyId = :companyId', { companyId });

    // Prompt #26 — company scope alone is NOT enough. Without this the query
    // was `WHERE company_id = :companyId` and returned every division.
    // NOTE: `allowedDivisionIds` is a separate positional argument, never part
    // of the client-supplied `filter`, so it cannot be influenced by a request.
    RawMaterialReceivingService.scopeQuery(qb, 'r.divisionId', allowedDivisionIds);

    if (filter.status) qb.andWhere('r.status = :status', { status: filter.status });
    if (filter.divisionId) qb.andWhere('r.divisionId = :divisionId', { divisionId: filter.divisionId });
    if (filter.sectionId) qb.andWhere('r.sectionId = :sectionId', { sectionId: filter.sectionId });
    if (filter.departmentId) qb.andWhere('r.departmentId = :departmentId', { departmentId: filter.departmentId });
    if (filter.warehouseId) qb.andWhere('r.warehouseId = :warehouseId', { warehouseId: filter.warehouseId });
    if (filter.gatePassNo) {
      qb.andWhere(
        '(r.gatePassNo ILIKE :q OR r.receiptCode ILIKE :q OR r.sourceNo ILIKE :q OR r.heatNumber ILIKE :q OR r.reference ILIKE :q)',
        { q: `%${filter.gatePassNo.trim()}%` },
      );
    }
    if (filter.dateFrom) qb.andWhere('r.receiptDate >= :dateFrom', { dateFrom: filter.dateFrom });
    if (filter.dateTo) qb.andWhere('r.receiptDate <= :dateTo', { dateTo: filter.dateTo });

    qb.orderBy('r.receiptDate', 'DESC').addOrderBy('r.createdAt', 'DESC');
    const [data, total] = await qb.skip((page - 1) * limit).take(limit).getManyAndCount();
    await populateAuditNames(this.receiptRepo.manager.connection, data);

    const ids = data.map((h) => h.id);
    const totals: Record<string, { gatePassTotal: number; receivedTotal: number; differenceTotal: number }> = {};
    const linesMap: Record<string, any[]> = {};

    if (ids.length > 0) {
      const rows: any[] = await this.receiptLineRepo
        .createQueryBuilder('l')
        .select('l.receiptId', 'receiptId')
        .addSelect('COALESCE(SUM(l.gatePassQuantity), 0)', 'gatePass')
        .addSelect('COALESCE(SUM(l.receivedQuantity), 0)', 'received')
        .addSelect('COALESCE(SUM(l.gatePassQuantity - l.receivedQuantity), 0)', 'difference')
        .where('l.receiptId IN (:...ids)', { ids })
        .groupBy('l.receiptId')
        .getRawMany();
      for (const r of rows) {
        totals[r.receiptId] = {
          gatePassTotal: Number(r.gatePass || 0),
          receivedTotal: Number(r.received || 0),
          differenceTotal: Number(r.difference || 0),
        };
      }

      const allLines = await this.receiptLineRepo.find({
        where: { receiptId: In(ids) },
        relations: ['item', 'uom'],
        order: { lineNumber: 'ASC' },
      });
      for (const l of allLines) {
        if (!linesMap[l.receiptId]) linesMap[l.receiptId] = [];
        linesMap[l.receiptId].push({
          id: l.id,
          lineNumber: l.lineNumber,
          itemId: l.itemId,
          item: l.item ? { id: l.item.id, itemCode: l.item.itemCode, name: l.item.name } : null,
          uom: l.uom ? { id: l.uom.id, code: l.uom.code, name: l.uom.name, symbol: l.uom.symbol } : null,
          gatePassQuantity: Number(l.gatePassQuantity || 0),
          receivedQuantity: Number(l.receivedQuantity || 0),
          difference: Number(l.gatePassQuantity || 0) - Number(l.receivedQuantity || 0),
          remarks: l.remarks,
        });
      }
    }

    const poIds = data.map((h) => h.purchaseOrderId).filter(Boolean) as string[];
    const poMap = new Map<string, { poCode: string | null; supplierName: string | null; supplierCode: string | null }>();
    if (poIds.length > 0) {
      const pos: any[] = await this.receiptRepo.manager.query(
        `SELECT po.id, po.po_code, s.name AS supplier_name, s.supplier_code
           FROM purchase_orders po
           LEFT JOIN suppliers s ON s.id = po.supplier_id
          WHERE po.id = ANY($1)`,
        [poIds],
      );
      for (const p of pos) {
        poMap.set(p.id, {
          poCode: p.po_code || null,
          supplierName: p.supplier_name || null,
          supplierCode: p.supplier_code || null,
        });
      }
    }

    return {
      data: data.map((h) => {
        const poInfo = poMap.get(h.purchaseOrderId || '');
        return {
          ...h,
          poCode: poInfo?.poCode || h.reference || null,
          supplierName: poInfo?.supplierName || null,
          supplierCode: poInfo?.supplierCode || null,
          lineCount: (h as any).lineCount ?? (linesMap[h.id]?.length || 0),
          gatePassTotal: totals[h.id]?.gatePassTotal ?? 0,
          receivedTotal: totals[h.id]?.receivedTotal ?? 0,
          differenceTotal: totals[h.id]?.differenceTotal ?? 0,
          lines: linesMap[h.id] || [],
        };
      }),
      total,
    };
  }

  async findReceiptById(companyId: string, id: string, allowedDivisionIds?: DivisionScope) {
    const header = await this.receiptRepo.findOne({
      where: { id, companyId },
      relations: ['division', 'section', 'department', 'warehouse', 'lines', 'lines.item', 'lines.uom', 'documents'],
    });
    if (!header) throw new NotFoundException(`Receipt '${id}' not found in this company.`);
    // Prompt #26 — a guessed/known UUID from another division must 403, not 404.
    RawMaterialReceivingService.assertDivisionAllowed(header.divisionId, allowedDivisionIds);

    const lineIds = header.lines.map((l) => l.id);
    let ledgerEntries: StockLedger[] = [];
    if (lineIds.length > 0) {
      ledgerEntries = await this.ledgerRepo.find({
        where: { companyId, referenceType: 'MATERIAL_RECEIPT', referenceId: In(lineIds) },
        order: { transactionDate: 'ASC' },
      });
    }

    let gatePassTotal = 0; let receivedTotal = 0; let differenceTotal = 0;
    for (const line of header.lines) {
      const gp = Number(line.gatePassQuantity || 0);
      const rc = Number(line.receivedQuantity || 0);
      gatePassTotal += gp;
      receivedTotal += rc;
      differenceTotal += gp - rc;
    }

    // The linked order's own number wins over the free-text reference, so the
    // WhatsApp "PO Number" and the screen always show the real PO.
    let poCode: string | null = null;
    if (header.purchaseOrderId) {
      const poRows = await this.receiptRepo.manager.query(
        `SELECT po_code FROM purchase_orders WHERE id = $1`,
        [header.purchaseOrderId],
      );
      if (poRows.length > 0) poCode = poRows[0].po_code || null;
    } else if ((header as any).productionOrderId) {
      const prodRows = await this.receiptRepo.manager.query(
        `SELECT order_number FROM production_orders WHERE id = $1`,
        [(header as any).productionOrderId],
      );
      if (prodRows.length > 0) poCode = prodRows[0].order_number || null;
    }
    poCode = poCode || header.reference || null;

    return {
      ...header,
      poCode,
      lineCount: header.lines.length,
      lineCountPosted: ledgerEntries.length,
      gatePassTotal,
      receivedTotal,
      differenceTotal,
      documents: (header.documents || []).map((d) => ({
        id: d.id,
        kind: d.kind,
        fileName: d.fileName,
        fileUrl: d.fileUrl,
        mimeType: d.mimeType,
        fileSize: d.fileSize,
        uploadedAt: d.uploadedAt,
      })),
      ledgerEntries: ledgerEntries.map((l) => ({
        id: l.id,
        transactionType: l.transactionType,
        direction: l.direction,
        quantity: Number(l.quantity),
        transactionDate: l.transactionDate,
        referenceNumber: l.referenceNumber,
      })),
    };
  }

  /**
   * READ-ONLY inventory view for the items received in a receipt.
   * One company-scoped request: loads the receipt (from the authenticated
   * user's company), reads its lines, then resolves current on-hand balance
   * for every distinct (item, warehouse) pair from the EXISTING
   * inventory_balances source of truth in a single bulk query (no N+1).
   * This NEVER posts ledger / mutates balances — it is a viewing feature.
   */
  async getReceiptInventory(companyId: string, id: string, allowedDivisionIds?: DivisionScope) {
    const header = await this.receiptRepo.findOne({
      where: { id, companyId },
      relations: ['warehouse'],
    });
    if (!header) throw new NotFoundException(`Receipt '${id}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(header.divisionId, allowedDivisionIds);

    const lines = await this.receiptLineRepo.find({
      where: { receiptId: header.id },
      relations: ['item', 'uom'],
      order: { lineNumber: 'ASC' },
    });

    const warehouseId = header.warehouseId;
    const pairs: Array<{ itemId: string; warehouseId: string }> = [];
    const seen = new Set<string>();
    for (const l of lines) {
      if (l.itemId && warehouseId) {
        const key = `${l.itemId}|${warehouseId}`;
        if (!seen.has(key)) {
          seen.add(key);
          pairs.push({ itemId: l.itemId, warehouseId });
        }
      }
    }

    const balances = await this.balanceService.findBalancesForItemWarehousePairs(companyId, pairs);
    const byPair = new Map(balances.map((b) => [`${b.itemId}|${b.warehouseId}`, b]));

    return {
      receiptCode: header.receiptCode,
      receiptDate: header.receiptDate,
      status: header.status,
      warehouse: header.warehouse
        ? { id: header.warehouse.id, name: header.warehouse.name, warehouseCode: header.warehouse.warehouseCode, warehouseType: header.warehouse.warehouseType }
        : null,
      items: lines.map((l, idx) => {
        const pair = l.itemId && warehouseId ? `${l.itemId}|${warehouseId}` : null;
        const balance = pair ? byPair.get(pair) : null;
        const onHand = balance ? Number(balance.onHand) : 0;
        const received = Number(l.receivedQuantity || 0);
        const previousOnHand = header.status === 'CONFIRMED' ? Math.max(0, onHand - received) : onHand;
        return {
          lineNumber: l.lineNumber ?? idx + 1,
          item: l.item ? { id: l.item.id, itemCode: l.item.itemCode, name: l.item.name, uomCode: l.uom?.code || null } : null,
          uom: l.uom ? { id: l.uom.id, code: l.uom.code, name: l.uom.name, symbol: l.uom.symbol } : null,
          receivedQuantity: received,
          gatePassQuantity: Number(l.gatePassQuantity || 0),
          balance: balance
            ? {
                exists: true,
                previousOnHand,
                onHand,
                reserved: Number(balance.reserved),
                available: Number(balance.available),
                uom: balance.uom ? { code: balance.uom.code, symbol: balance.uom.symbol } : null,
                lastUpdatedAt: balance.updatedAt || null,
              }
            : { exists: false, previousOnHand: 0, onHand: null, reserved: null, available: null, uom: null, lastUpdatedAt: null },
        };
      }),
    };
  }

  async findAllReturns(companyId: string, filter: {
    page?: number;
    limit?: number;
    status?: string;
    divisionId?: string;
    sectionId?: string;
    departmentId?: string;
    warehouseId?: string;
    sourceNo?: string;
    dateFrom?: string;
    dateTo?: string;
  } = {},
    allowedDivisionIds?: DivisionScope,
  ) {
    const { page = 1, limit = 20 } = filter;
    const qb = this.returnRepo
      .createQueryBuilder('r')
      .leftJoinAndSelect('r.division', 'division')
      .leftJoinAndSelect('r.section', 'section')
      .leftJoinAndSelect('r.department', 'department')
      .leftJoinAndSelect('r.warehouse', 'warehouse')
      .loadRelationCountAndMap('r.lineCount', 'r.lines')
      .where('r.companyId = :companyId', { companyId });

    // Prompt #26 — same enforcement as findAllReceipts.
    RawMaterialReceivingService.scopeQuery(qb, 'r.divisionId', allowedDivisionIds);

    if (filter.status) qb.andWhere('r.status = :status', { status: filter.status });
    if (filter.divisionId) qb.andWhere('r.divisionId = :divisionId', { divisionId: filter.divisionId });
    if (filter.sectionId) qb.andWhere('r.sectionId = :sectionId', { sectionId: filter.sectionId });
    if (filter.departmentId) qb.andWhere('r.departmentId = :departmentId', { departmentId: filter.departmentId });
    if (filter.warehouseId) qb.andWhere('r.warehouseId = :warehouseId', { warehouseId: filter.warehouseId });
    if (filter.sourceNo) qb.andWhere('r.sourceNo ILIKE :sourceNo', { sourceNo: `%${filter.sourceNo}%` });
    if (filter.dateFrom) qb.andWhere('r.returnDate >= :dateFrom', { dateFrom: filter.dateFrom });
    if (filter.dateTo) qb.andWhere('r.returnDate <= :dateTo', { dateTo: filter.dateTo });

    qb.orderBy('r.returnDate', 'DESC').addOrderBy('r.createdAt', 'DESC');
    const [data, total] = await qb.skip((page - 1) * limit).take(limit).getManyAndCount();
    await populateAuditNames(this.returnRepo.manager.connection, data);

    const ids = data.map((h) => h.id);
    const totals: Record<string, { quantityTotal: number }> = {};
    const linesByReturnId: Record<string, any[]> = {};
    if (ids.length > 0) {
      const returnLines = await this.returnLineRepo.find({
        where: { returnId: In(ids) },
        relations: ['item', 'uom'],
      });
      for (const line of returnLines) {
        if (!totals[line.returnId]) totals[line.returnId] = { quantityTotal: 0 };
        totals[line.returnId].quantityTotal += Number(line.quantity || 0);
        if (!linesByReturnId[line.returnId]) linesByReturnId[line.returnId] = [];
        linesByReturnId[line.returnId].push(line);
      }
    }

    return {
      data: data.map((h) => ({
        ...h,
        lineCount: linesByReturnId[h.id]?.length ?? (h as any).lineCount ?? 0,
        quantityTotal: totals[h.id]?.quantityTotal ?? 0,
        lines: linesByReturnId[h.id] ?? [],
      })),
      total,
    };
  }

  async findReturnById(companyId: string, id: string, allowedDivisionIds?: DivisionScope) {
    const header = await this.returnRepo.findOne({
      where: { id, companyId },
      relations: ['division', 'section', 'department', 'warehouse', 'referenceReceipt', 'lines', 'lines.item', 'lines.uom', 'documents'],
    });
    if (!header) throw new NotFoundException(`Return '${id}' not found in this company.`);
    RawMaterialReceivingService.assertDivisionAllowed(header.divisionId, allowedDivisionIds);

    const lineIds = header.lines.map((l) => l.id);
    let ledgerEntries: StockLedger[] = [];
    if (lineIds.length > 0) {
      ledgerEntries = await this.ledgerRepo.find({
        where: { companyId, referenceType: 'MATERIAL_RETURN', referenceId: In(lineIds) },
        order: { transactionDate: 'ASC' },
      });
    }

    let quantityTotal = 0;
    for (const line of header.lines) quantityTotal += Number(line.quantity || 0);

    return {
      ...header,
      lineCount: header.lines.length,
      lineCountPosted: ledgerEntries.length,
      quantityTotal,
      ledgerEntries: ledgerEntries.map((l) => ({
        id: l.id,
        transactionType: l.transactionType,
        direction: l.direction,
        quantity: Number(l.quantity),
        transactionDate: l.transactionDate,
        referenceNumber: l.referenceNumber,
      })),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Monthly report (receiving + return + legacy ledger entries)
  // ─────────────────────────────────────────────────────────────────────────

  async getReport(companyId: string, filter: RawMaterialReceivingReportQuery, allowedDivisionIds?: DivisionScope) {
    // The report must never degrade into a full-table fetch: close any open end
    // of the window at "today" and, when no start is given, default to the
    // trailing REPORT_WINDOW_DAYS (the UI itself defaults to the current month).
    const isoDay = (d: Date) => d.toISOString().slice(0, 10);
    let { dateFrom, dateTo } = filter;
    if (!dateTo) dateTo = isoDay(new Date());
    if (!dateFrom) {
      const from = new Date(`${dateTo}T00:00:00Z`);
      from.setUTCDate(from.getUTCDate() - (REPORT_WINDOW_DAYS - 1));
      dateFrom = isoDay(from);
    }

    const receiptsQb = this.receiptLineRepo
      .createQueryBuilder('line')
      .leftJoinAndSelect('line.receipt', 'h')
      .leftJoinAndSelect('line.item', 'item')
      .leftJoinAndSelect('line.uom', 'uom')
      .leftJoinAndSelect('h.division', 'division')
      .leftJoinAndSelect('h.section', 'section')
      .leftJoinAndSelect('h.department', 'department')
      .leftJoinAndSelect('h.warehouse', 'warehouse')
      .where('line.companyId = :companyId', { companyId });

    const returnsQb = this.returnLineRepo
      .createQueryBuilder('line')
      .leftJoinAndSelect('line.return', 'h')
      .leftJoinAndSelect('line.item', 'item')
      .leftJoinAndSelect('line.uom', 'uom')
      .leftJoinAndSelect('h.division', 'division')
      .leftJoinAndSelect('h.section', 'section')
      .leftJoinAndSelect('h.department', 'department')
      .leftJoinAndSelect('h.warehouse', 'warehouse')
      .where('line.companyId = :companyId', { companyId });

    const applyCommon = (qb: any, dateColumn: string) => {
      // Prompt #26 — the header division is the authoritative scope column for
      // both the receipt and the return side of the report.
      RawMaterialReceivingService.scopeQuery(qb, 'h.divisionId', allowedDivisionIds);
      if (dateFrom) qb.andWhere(`${dateColumn} >= :dateFrom`, { dateFrom });
      if (dateTo) qb.andWhere(`${dateColumn} <= :dateTo`, { dateTo });
      if (filter.divisionId) qb.andWhere('h.divisionId = :divisionId', { divisionId: filter.divisionId });
      if (filter.sectionId) qb.andWhere('h.sectionId = :sectionId', { sectionId: filter.sectionId });
      if (filter.departmentId) qb.andWhere('h.departmentId = :departmentId', { departmentId: filter.departmentId });
      if (filter.warehouseId) qb.andWhere('h.warehouseId = :warehouseId', { warehouseId: filter.warehouseId });
      if (filter.itemId) qb.andWhere('line.itemId = :itemId', { itemId: filter.itemId });
      if (filter.status) qb.andWhere('h.status = :status', { status: filter.status });
      return qb;
    };

    applyCommon(receiptsQb, 'h.receiptDate');
    if (filter.gatePassNo) receiptsQb.andWhere('h.gatePassNo ILIKE :gatePassNo', { gatePassNo: `%${filter.gatePassNo}%` });
    if (filter.sourceNo) receiptsQb.andWhere('h.sourceNo ILIKE :sourceNo', { sourceNo: `%${filter.sourceNo}%` });
    receiptsQb.orderBy('h.receiptDate', 'DESC').addOrderBy('h.receiptCode', 'ASC').addOrderBy('line.lineNumber', 'ASC');

    applyCommon(returnsQb, 'h.returnDate');
    if (filter.sourceNo) returnsQb.andWhere('h.sourceNo ILIKE :sourceNo', { sourceNo: `%${filter.sourceNo}%` });
    returnsQb.orderBy('h.returnDate', 'DESC').addOrderBy('h.returnCode', 'ASC').addOrderBy('line.lineNumber', 'ASC');

    const [receiptLines, returnLines] = await Promise.all([
      receiptsQb.getMany(),
      returnsQb.getMany(),
    ]);

    const receipts = this.groupReceipts(receiptLines);
    const returns = this.groupReturns(returnLines);

    let legacy: StockLedger[] = [];
    if (!filter.status || filter.status === 'CONFIRMED') {
      const legacyQb = this.ledgerRepo.createQueryBuilder('l')
        .leftJoinAndSelect('l.item', 'item')
        .leftJoinAndSelect('l.warehouse', 'warehouse')
        .leftJoinAndSelect('l.uom', 'uom')
        .where('l.companyId = :companyId', { companyId })
        .andWhere('l.transactionType IN (:...types)', { types: ['RECEIPT', 'RETURN_OUT'] })
        .andWhere('(l.referenceType IS NULL OR l.referenceType IN (:...legacyTypes))', { legacyTypes: ['RECEIPT', 'RETURN_OUT'] });
      // Prompt #26 — the legacy ledger side must be scoped identically, or the
      // report would leak out-of-scope rows through its legacy section.
      RawMaterialReceivingService.scopeQuery(legacyQb, 'l.divisionId', allowedDivisionIds);
      if (dateFrom) legacyQb.andWhere('l.transactionDate >= :dateFrom', { dateFrom: `${dateFrom} 00:00:00` });
      if (dateTo) legacyQb.andWhere('l.transactionDate <= :dateTo', { dateTo: `${dateTo} 23:59:59` });
      if (filter.warehouseId) legacyQb.andWhere('l.warehouseId = :warehouseId', { warehouseId: filter.warehouseId });
      if (filter.itemId) legacyQb.andWhere('l.itemId = :itemId', { itemId: filter.itemId });
      if (filter.divisionId) legacyQb.andWhere('l.divisionId = :divisionId', { divisionId: filter.divisionId });
      if (filter.sectionId) legacyQb.andWhere('l.sectionId = :sectionId', { sectionId: filter.sectionId });
      if (filter.departmentId) legacyQb.andWhere('l.departmentId = :departmentId', { departmentId: filter.departmentId });
      legacyQb.orderBy('l.transactionDate', 'DESC');
      legacy = await legacyQb.getMany();
    }

    let itemStockSummary: any = null;
    if (filter.itemId) {
      const itemRecord = await this.itemRepo.findOne({
        where: { id: filter.itemId, companyId },
        relations: ['baseUom'],
      });
      if (itemRecord) {
        const balanceQb = this.ledgerRepo.manager.getRepository(InventoryBalance).createQueryBuilder('b')
          .leftJoinAndSelect('b.warehouse', 'w')
          .where('b.companyId = :companyId', { companyId })
          .andWhere('b.itemId = :itemId', { itemId: filter.itemId })
          .andWhere('b.status = :status', { status: 'ACTIVE' });
        if (filter.warehouseId) {
          balanceQb.andWhere('b.warehouseId = :warehouseId', { warehouseId: filter.warehouseId });
        }
        const balances = await balanceQb.getMany();
        const totalOnHand = balances.reduce((sum, b) => sum + Number(b.onHand || 0), 0);
        const totalAvailable = balances.reduce((sum, b) => sum + Number(b.available || 0), 0);
        const totalReserved = balances.reduce((sum, b) => sum + Number(b.reserved || 0), 0);

        const prodConsumptionQb = this.ledgerRepo.createQueryBuilder('l')
          .where('l.companyId = :companyId', { companyId })
          .andWhere('l.itemId = :itemId', { itemId: filter.itemId })
          .andWhere('l.transactionType = :txType', { txType: 'PRODUCTION_CONSUMPTION' });
        if (filter.warehouseId) {
          prodConsumptionQb.andWhere('l.warehouseId = :warehouseId', { warehouseId: filter.warehouseId });
        }
        if (dateFrom) prodConsumptionQb.andWhere('l.transactionDate >= :dateFrom', { dateFrom: `${dateFrom} 00:00:00` });
        if (dateTo) prodConsumptionQb.andWhere('l.transactionDate <= :dateTo', { dateTo: `${dateTo} 23:59:59` });
        // Aggregate in SQL: a JS reduce over every consumption row in the window
        // would pull the whole ledger slice into memory just to add it up.
        const prodConsumptionTotal = await prodConsumptionQb
          .select('COALESCE(SUM(l.quantity), 0)', 'total')
          .getRawOne<{ total: string }>();
        const totalProductionConsumption = Number(prodConsumptionTotal?.total || 0);

        const lastTxQb = this.ledgerRepo.createQueryBuilder('l')
          .leftJoinAndSelect('l.warehouse', 'w')
          .where('l.companyId = :companyId', { companyId })
          .andWhere('l.itemId = :itemId', { itemId: filter.itemId });
        if (filter.warehouseId) {
          lastTxQb.andWhere('l.warehouseId = :warehouseId', { warehouseId: filter.warehouseId });
        }
        const lastTx = await lastTxQb.orderBy('l.transactionDate', 'DESC')
          .addOrderBy('l.createdAt', 'DESC')
          .getOne();

        itemStockSummary = {
          itemId: itemRecord.id,
          itemCode: itemRecord.itemCode,
          itemName: itemRecord.name,
          uomCode: itemRecord.baseUom?.code || 'KG',
          totalOnHand,
          totalAvailable,
          totalReserved,
          totalProductionConsumption,
          warehouseBreakdown: balances.map((b) => ({
            warehouseCode: b.warehouse?.warehouseCode,
            warehouseName: b.warehouse?.name,
            quantityOnHand: Number(b.onHand || 0),
            quantityAvailable: Number(b.available || 0),
          })),
          lastTransaction: lastTx ? {
            transactionType: lastTx.transactionType,
            direction: lastTx.direction,
            quantity: Number(lastTx.quantity),
            transactionDate: lastTx.transactionDate,
            referenceNumber: lastTx.referenceNumber,
            notes: lastTx.notes,
            warehouseName: lastTx.warehouse?.name,
            warehouseCode: lastTx.warehouse?.warehouseCode,
          } : null,
        };
      }
    }

    return {
      receipts,
      returns,
      legacyLedger: legacy,
      itemStockSummary,
      summary: {
        gatePassTotal: receipts.reduce((s, r) => s + Number(r.gatePassTotal || 0), 0),
        receivedTotal: receipts.reduce((s, r) => s + Number(r.receivedTotal || 0), 0),
        differenceTotal: receipts.reduce((s, r) => s + Number(r.differenceTotal || 0), 0),
        returnTotal: returns.reduce((s, r) => s + Number(r.quantityTotal || 0), 0),
        legacyReceiptTotal: legacy.filter((l) => l.transactionType === 'RECEIPT').reduce((s, l) => s + Number(l.quantity), 0),
        legacyReturnTotal: legacy.filter((l) => l.transactionType === 'RETURN_OUT').reduce((s, l) => s + Number(l.quantity), 0),
      },
    };
  }

  private groupReceipts(lines: RawMaterialReceiptLine[]): any[] {
    const grouped = new Map<string, any>();
    for (const line of lines) {
      const h = line.receipt;
      if (!grouped.has(h.id)) {
        grouped.set(h.id, {
          id: h.id,
          receiptCode: h.receiptCode,
          gatePassNo: h.gatePassNo,
          sourceNo: h.sourceNo,
          receiptDate: h.receiptDate,
          status: h.status,
          reference: h.reference,
          remarks: h.remarks,
          divisionId: h.divisionId,
          divisionName: h.division?.name ?? null,
          sectionId: h.sectionId,
          sectionName: h.section?.name ?? null,
          departmentId: h.departmentId,
          departmentName: h.department?.name ?? null,
          warehouseId: h.warehouseId,
          warehouseCode: h.warehouse?.warehouseCode ?? null,
          warehouseName: h.warehouse?.name ?? null,
          gatePassTotal: 0,
          receivedTotal: 0,
          differenceTotal: 0,
          lines: [],
        });
      }
      const row = grouped.get(h.id);
      const gp = Number(line.gatePassQuantity || 0);
      const rc = Number(line.receivedQuantity || 0);
      row.gatePassTotal += gp;
      row.receivedTotal += rc;
      row.differenceTotal += gp - rc;
      row.lines.push({
        lineNumber: line.lineNumber,
        itemId: line.itemId,
        itemCode: line.item?.itemCode ?? null,
        itemName: line.item?.name ?? null,
        uomCode: line.uom?.code ?? null,
        gatePassQuantity: gp,
        receivedQuantity: rc,
        difference: gp - rc,
        remarks: line.remarks,
      });
    }
    return Array.from(grouped.values());
  }

  private groupReturns(lines: RawMaterialReturnLine[]): any[] {
    const grouped = new Map<string, any>();
    for (const line of lines) {
      const h = line.return;
      if (!grouped.has(h.id)) {
        grouped.set(h.id, {
          id: h.id,
          returnCode: h.returnCode,
          sourceNo: h.sourceNo,
          returnDate: h.returnDate,
          status: h.status,
          reason: h.reason,
          divisionId: h.divisionId,
          divisionName: h.division?.name ?? null,
          sectionId: h.sectionId,
          sectionName: h.section?.name ?? null,
          departmentId: h.departmentId,
          departmentName: h.department?.name ?? null,
          warehouseId: h.warehouseId,
          warehouseCode: h.warehouse?.warehouseCode ?? null,
          warehouseName: h.warehouse?.name ?? null,
          quantityTotal: 0,
          lines: [],
        });
      }
      const row = grouped.get(h.id);
      const qty = Number(line.quantity || 0);
      row.quantityTotal += qty;
      row.lines.push({
        lineNumber: line.lineNumber,
        itemId: line.itemId,
        itemCode: line.item?.itemCode ?? null,
        itemName: line.item?.name ?? null,
        uomCode: line.uom?.code ?? null,
        quantity: qty,
        remarks: line.remarks,
      });
    }
    return Array.from(grouped.values());
  }

  async getItemLedgerHistory(
    companyId: string,
    itemId: string,
    warehouseId?: string,
    allowedDivisionIds?: DivisionScope,
  ) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(itemId);
    const item = await this.itemRepo.findOne({
      where: isUuid ? { id: itemId, companyId } : { itemCode: itemId, companyId },
      relations: ['baseUom'],
    });
    if (!item) throw new NotFoundException(`Item '${itemId}' not found in this company.`);

    const qb = this.ledgerRepo
      .createQueryBuilder('sl')
      .leftJoinAndSelect('sl.warehouse', 'warehouse')
      .leftJoinAndSelect('sl.uom', 'uom')
      .leftJoinAndSelect('sl.division', 'division')
      .leftJoinAndSelect('sl.section', 'section')
      .leftJoinAndSelect('sl.department', 'department')
      .where('sl.companyId = :companyId', { companyId })
      .andWhere('sl.itemId = :itemId', { itemId: item.id });

    RawMaterialReceivingService.scopeQuery(qb, 'sl.divisionId', allowedDivisionIds);

    if (warehouseId) {
      qb.andWhere('sl.warehouseId = :warehouseId', { warehouseId });
    }

    qb.orderBy('sl.transactionDate', 'ASC').addOrderBy('sl.createdAt', 'ASC');

    const records = await qb.getMany();

    const isSalesDelivery = (record: StockLedger) =>
      record.referenceType === 'SALES_DELIVERY' || record.transactionType === 'SALES_DELIVERY';
    const deliveryRecords = records.filter(isSalesDelivery);
    const deliveryNumbers = [...new Set(deliveryRecords.map((r) => r.referenceNumber).filter(Boolean))];
    const deliveryIds = [...new Set(deliveryRecords.map((r) => r.referenceId).filter(Boolean))];

    type DeliveryInfo = {
      deliveryNumber: string;
      gatePassNumber: string | null;
      customerName: string | null;
      customerCode?: string;
      poNumber?: string;
      socNumber?: string;
      deliveryCreatedAt?: Date;
    };
    const deliveryById = new Map<string, DeliveryInfo>();
    const deliveryByNumber = new Map<string, DeliveryInfo>();
    if (deliveryIds.length || deliveryNumbers.length) {
      try {
        const rows = await this.ledgerRepo.manager.query(
          `SELECT sd.id, sd.delivery_number, sd.gate_pass_number, sd.created_at, c.company_name, c.customer_code,
                  COALESCE(sd.customer_po, so.customer_po) AS po_number,
                  so.order_number AS default_soc_number, sdl.description AS line_description
           FROM erp_sales.sales_deliveries sd
           LEFT JOIN erp_sales.customers c ON c.id = sd.customer_id
           LEFT JOIN erp_sales.sales_orders so ON so.id = sd.sales_order_id
           LEFT JOIN LATERAL (
             SELECT line.description
             FROM erp_sales.sales_delivery_lines line
             WHERE line.delivery_id = sd.id AND line.item_id = $4
             ORDER BY line.line_number DESC NULLS LAST, line.id
             LIMIT 1
           ) sdl ON true
           WHERE sd.company_id = $1 AND (sd.id = ANY($2::uuid[]) OR sd.delivery_number = ANY($3::text[]))`,
          [companyId, deliveryIds, deliveryNumbers, item.id],
        );
        for (const row of rows) {
          if (row.delivery_number) {
            let itemSoc = row.default_soc_number || null;
            if (row.line_description) {
              const socMatch = row.line_description.match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+|[0-9A-Za-z-]+)/i);
              if (socMatch) itemSoc = socMatch[1].trim();
            }
            const info: DeliveryInfo = {
              deliveryNumber: row.delivery_number,
              gatePassNumber: row.gate_pass_number || null,
              customerName: row.company_name || null,
              customerCode: row.customer_code || null,
              poNumber: row.po_number || null,
              socNumber: itemSoc || null,
              deliveryCreatedAt: row.created_at || null,
            };
            deliveryById.set(row.id, info);
            deliveryByNumber.set(row.delivery_number, info);
          }
        }

        const distinctSocs = Array.from(
          new Set(
            Array.from(deliveryById.values())
              .map((v) => v.socNumber)
              .filter(Boolean) as string[],
          ),
        );
        if (distinctSocs.length > 0) {
          const soRows = await this.ledgerRepo.manager.query(
            `SELECT so.order_number, so.customer_po, c.company_name
             FROM erp_sales.sales_orders so
             LEFT JOIN erp_sales.customers c ON c.id = so.customer_id
             WHERE so.order_number = ANY($1) AND so.company_id = $2`,
            [distinctSocs, companyId],
          );
          const soMap = new Map<string, any>();
          for (const s of soRows) {
            if (s.order_number) soMap.set(s.order_number, s);
          }
          for (const dInfo of deliveryById.values()) {
            if (dInfo.socNumber && soMap.has(dInfo.socNumber)) {
              const sData = soMap.get(dInfo.socNumber);
              if (!dInfo.poNumber && sData.customer_po) dInfo.poNumber = sData.customer_po;
              if (!dInfo.customerName && sData.company_name) dInfo.customerName = sData.company_name;
            }
          }
        }
      } catch (err) {
        console.warn(`Failed to resolve delivery info for ledger: ${(err as any)?.message}`);
      }
    }

    // Enrich production entries (PE-...) with SOC #, customer name, and PO #
    const peNumbers = records
      .filter((r) => r.referenceType === 'PRODUCTION_ENTRY' || (r.referenceNumber && r.referenceNumber.startsWith('PE-')))
      .map((r) => r.referenceNumber)
      .filter(Boolean);

    const peInfoMap = new Map<string, { customerName?: string; poNumber?: string; socNumber?: string; peCreatedAt?: Date }>();
    if (peNumbers.length > 0) {
      try {
        const peRows = await this.ledgerRepo.manager.query(
          `SELECT pe.entry_number, pe.remarks, pe.created_at, pe.entry_date
           FROM public.production_entries pe
           WHERE pe.entry_number = ANY($1)`,
          [peNumbers],
        );
        for (const row of peRows) {
          if (row.entry_number) {
            const remarks = row.remarks || '';
            const socMatch = remarks.match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+|[0-9A-Za-z-]+)/i);
            const custMatch = remarks.match(/Customer[:\s]+([^|]+)/i);
            const poMatch = remarks.match(/PO[:\s]+([A-Za-z0-9-]+)/i);
            const socNumber = socMatch ? socMatch[1].trim() : null;
            const customerName = custMatch ? custMatch[1].trim() : null;
            const poNumber = poMatch ? poMatch[1].trim() : null;
            peInfoMap.set(row.entry_number, {
              socNumber: socNumber || undefined,
              customerName: customerName || undefined,
              poNumber: poNumber || undefined,
              peCreatedAt: row.created_at || (row.entry_date ? new Date(row.entry_date) : undefined),
            });
          }
        }

        // Cross-enrich from sales orders if socNumber was found
        const socList = Array.from(
          new Set(
            Array.from(peInfoMap.values())
              .map((v) => v.socNumber)
              .filter(Boolean) as string[],
          ),
        );
        if (socList.length > 0) {
          const soRows = await this.ledgerRepo.manager.query(
            `SELECT so.order_number, so.customer_po, c.company_name, c.customer_code
             FROM erp_sales.sales_orders so
             LEFT JOIN erp_sales.customers c ON c.id = so.customer_id
             WHERE so.order_number = ANY($1)`,
            [socList],
          );
          const soMap = new Map<string, any>();
          for (const so of soRows) {
            if (so.order_number) soMap.set(so.order_number, so);
          }
          for (const peInfo of peInfoMap.values()) {
            if (peInfo.socNumber && soMap.has(peInfo.socNumber)) {
              const soData = soMap.get(peInfo.socNumber);
              if (!peInfo.poNumber && soData.customer_po) peInfo.poNumber = soData.customer_po;
              if (!peInfo.customerName && soData.company_name) peInfo.customerName = soData.company_name;
            }
          }
        }
      } catch (err) {
        console.warn(`Failed to resolve production entry info for ledger: ${(err as any)?.message}`);
      }
    }

    let runningBalance = 0;
    let totalIn = 0;
    let totalOut = 0;
    let totalDispatched = 0;

    // PRODUCTION_SCRAP is an audit-only trail (never alters physical stock balance).
    const movements = records.map((r) => {
      const qty = Number(r.quantity || 0);
      const isIncoming = r.direction === 'IN';
      const isAuditOnly = r.transactionType === 'PRODUCTION_SCRAP';
      if (!isAuditOnly) {
        if (isIncoming) {
          runningBalance += qty;
          totalIn += qty;
        } else {
          runningBalance -= qty;
          totalOut += qty;
          if (isSalesDelivery(r)) totalDispatched += qty;
        }
      }

      const salesDelivery = isSalesDelivery(r);
      const delInfo = salesDelivery
        ? (r.referenceId ? deliveryById.get(r.referenceId) : undefined)
          ?? (r.referenceNumber ? deliveryByNumber.get(r.referenceNumber) : undefined)
        : undefined;
      const isDispatch = salesDelivery && r.direction === 'OUT';
      const deliveryNumber = isDispatch
        ? delInfo?.deliveryNumber ?? (r.referenceNumber && /^DN-/i.test(r.referenceNumber) ? r.referenceNumber : null)
        : null;
      const peInfo = r.referenceNumber ? peInfoMap.get(r.referenceNumber) : undefined;

      // Extract PO and SOC from delInfo, peInfo, or notes
      let poNumber = delInfo?.poNumber || peInfo?.poNumber || null;
      let socNumber = delInfo?.socNumber || peInfo?.socNumber || null;
      let customerName = delInfo?.customerName || peInfo?.customerName || null;
      let customerCode = delInfo?.customerCode || null;

      if (!socNumber && r.notes) {
        const socMatch = r.notes.match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+|[0-9A-Za-z-]+)/i);
        if (socMatch) socNumber = socMatch[1];
      }
      if (!poNumber && r.notes) {
        const poMatch = r.notes.match(/PO[:\s]+([A-Za-z0-9-]+)/i);
        if (poMatch) poNumber = poMatch[1];
      }
      if (!customerName && r.notes) {
        const custMatch = r.notes.match(/Customer[:\s]+([^|,;]+)/i);
        if (custMatch) customerName = custMatch[1].trim();
      }

      // Preserve actual time instead of displaying 00:00 midnight
      let actualDate = r.transactionDate ? new Date(r.transactionDate) : (r.createdAt ? new Date(r.createdAt) : new Date());
      const isMidnight =
        (actualDate.getUTCHours() === 0 && actualDate.getUTCMinutes() === 0) ||
        (actualDate.getUTCHours() === 19 && actualDate.getUTCMinutes() === 0);
      if (isMidnight) {
        const timeSource = delInfo?.deliveryCreatedAt || peInfo?.peCreatedAt || r.createdAt;
        if (timeSource) {
          const t = new Date(timeSource);
          actualDate = new Date(actualDate);
          actualDate.setHours(t.getHours(), t.getMinutes(), t.getSeconds());
        }
      }

      return {
        id: r.id,
        date: actualDate,
        transactionDate: r.transactionDate,
        createdAt: r.createdAt,
        transactionType: r.transactionType,
        direction: r.direction,
        quantity: qty,
        inQuantity: isIncoming ? qty : 0,
        outQuantity: isIncoming ? 0 : qty,
        runningBalance: Math.round(runningBalance * 10000) / 10000,
        referenceType: r.referenceType,
        referenceNumber: r.referenceNumber || '-',
        notes: r.notes || '',
        customerName: customerName || null,
        customerCode: customerCode || null,
        poNumber: poNumber || null,
        socNumber: socNumber || null,
        deliveryNumber,
        gatePassNumber: isDispatch ? delInfo?.gatePassNumber ?? null : null,
        warehouse: r.warehouse ? { id: r.warehouse.id, name: r.warehouse.name, code: r.warehouse.warehouseCode } : null,
        division: r.division ? { id: r.division.id, name: r.division.name } : null,
        section: r.section ? { id: r.section.id, name: r.section.name } : null,
        department: r.department ? { id: r.department.id, name: r.department.name } : null,
      };
    });

    return {
      item: {
        id: item.id,
        itemCode: item.itemCode,
        name: item.name,
        uomCode: item.baseUom?.code || item.baseUom?.symbol || 'KG',
      },
      summary: {
        totalIn: Math.round(totalIn * 10000) / 10000,
        totalOut: Math.round(totalOut * 10000) / 10000,
        totalDispatched: Math.round(totalDispatched * 10000) / 10000,
        currentBalance: Math.round(runningBalance * 10000) / 10000,
        totalMovements: movements.length,
      },
      movements: movements.reverse(),
    };
  }

  async getRawMaterialsStockAndUsage(
    companyId: string,
    warehouseId?: string,
    allowedDivisionIds?: DivisionScope,
  ) {
    const balanceQb = this.ledgerRepo.manager
      .getRepository(InventoryBalance)
      .createQueryBuilder('b')
      .select('b.itemId', 'itemId')
      .addSelect('COALESCE(SUM(b.onHand), 0)', 'onHand')
      .addSelect('COALESCE(SUM(b.available), 0)', 'available')
      .where('b.companyId = :companyId', { companyId })
      .andWhere('b.status = :status', { status: 'ACTIVE' });

    if (warehouseId) {
      balanceQb.andWhere('b.warehouseId = :warehouseId', { warehouseId });
    }
    balanceQb.groupBy('b.itemId');
    const balanceRows = await balanceQb.getRawMany<{ itemId: string; onHand: string; available: string }>();

    const usageQb = this.ledgerRepo
      .createQueryBuilder('sl')
      .select('sl.itemId', 'itemId')
      .addSelect(
        `COALESCE(SUM(CASE 
           WHEN sl.direction = 'OUT' AND (sl.transactionType IN ('PRODUCTION_CONSUMPTION', 'PRODUCTION_ISSUE') OR sl.referenceType = 'PRODUCTION_ENTRY') THEN sl.quantity 
           WHEN sl.direction = 'IN' AND sl.transactionType IN ('PRODUCTION_REVERSAL', 'PRODUCTION_SCRAP') THEN -sl.quantity
           ELSE 0 
         END), 0)`,
        'usedInProduction',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN sl.transactionType <> 'PRODUCTION_SCRAP' THEN (CASE WHEN sl.direction = 'IN' THEN sl.quantity ELSE -sl.quantity END) ELSE 0 END), 0)`,
        'ledgerNetBalance',
      )
      .where('sl.companyId = :companyId', { companyId });

    RawMaterialReceivingService.scopeQuery(usageQb, 'sl.divisionId', allowedDivisionIds);

    if (warehouseId) {
      usageQb.andWhere('sl.warehouseId = :warehouseId', { warehouseId });
    }
    usageQb.groupBy('sl.itemId');
    const usageRows = await usageQb.getRawMany<{ itemId: string; usedInProduction: string; ledgerNetBalance: string }>();

    const balanceMap: Record<string, { onHand: number; available: number; usedInProduction: number; ledgerNetBalance: number }> = {};

    for (const b of balanceRows) {
      if (!balanceMap[b.itemId]) {
        balanceMap[b.itemId] = { onHand: 0, available: 0, usedInProduction: 0, ledgerNetBalance: 0 };
      }
      balanceMap[b.itemId].onHand = Math.round(Number(b.onHand || 0) * 1000) / 1000;
      balanceMap[b.itemId].available = Math.round(Number(b.available || 0) * 1000) / 1000;
    }

    for (const u of usageRows) {
      if (!balanceMap[u.itemId]) {
        balanceMap[u.itemId] = { onHand: 0, available: 0, usedInProduction: 0, ledgerNetBalance: 0 };
      }
      balanceMap[u.itemId].usedInProduction = Math.max(0, Math.round(Number(u.usedInProduction || 0) * 1000) / 1000);
      balanceMap[u.itemId].ledgerNetBalance = Math.round(Number(u.ledgerNetBalance || 0) * 1000) / 1000;
    }

    return balanceMap;
  }

  /**
   * Authoritative, zero-N+1 item-wise and KPI audit summary for Raw Material Receiving.
   * Cleanly separates Opening Stock (`OPENING` + prior balance / initial stock) from
   * Gate Pass Declared & Gate Pass Received quantities (`raw_material_receipt_lines`),
   * and enforces identical totals between Top KPI Cards and Item-Wise Totals across
   * every Period preset (`All Time`, `This Month`, `Last Month`, `This Quarter`, `FY`, `Custom`).
   */
  async getGatePassAuditSummary(
    companyId: string,
    filter: {
      status?: string;
      divisionId?: string;
      sectionId?: string;
      departmentId?: string;
      warehouseId?: string;
      gatePassNo?: string;
      dateFrom?: string;
      dateTo?: string;
    } = {},
    allowedDivisionIds?: DivisionScope,
  ) {
    if (filter.divisionId) {
      RawMaterialReceivingService.assertDivisionAllowed(filter.divisionId, allowedDivisionIds);
    }

    const round3 = (n: number) => Math.round((Number(n) || 0) * 1000) / 1000;

    if (!isUnrestricted(allowedDivisionIds) && (!allowedDivisionIds || allowedDivisionIds.length === 0)) {
      return {
        kpiSummary: {
          receiptsCount: 0,
          linesCount: 0,
          uniquePoCount: 0,
          totalGatePassKg: 0,
          totalReceivedKg: 0,
          totalDifferenceKg: 0,
          totalReturnedKg: 0,
          returnsCount: 0,
          totalOpeningKg: 0,
          totalUsedInProdKg: 0,
          totalClosingBalanceKg: 0,
        },
        items: [],
      };
    }

    const effectiveDivisionIds: string[] | null = filter.divisionId
      ? [filter.divisionId]
      : !isUnrestricted(allowedDivisionIds)
        ? (allowedDivisionIds as string[])
        : null;

    // 1. Receipt Header + Line Filter (Gate Pass receipts only)
    const gpParams: any[] = [companyId];
    const gpWhere: string[] = ['r.company_id = $1'];

    if (effectiveDivisionIds) {
      gpParams.push(effectiveDivisionIds);
      gpWhere.push(`r.division_id = ANY($${gpParams.length}::uuid[])`);
    }
    if (filter.status) {
      gpParams.push(filter.status);
      gpWhere.push(`r.status = $${gpParams.length}`);
    } else {
      gpWhere.push(`r.status != 'CANCELLED'`);
    }
    if (filter.sectionId) {
      gpParams.push(filter.sectionId);
      gpWhere.push(`r.section_id = $${gpParams.length}::uuid`);
    }
    if (filter.departmentId) {
      gpParams.push(filter.departmentId);
      gpWhere.push(`r.department_id = $${gpParams.length}::uuid`);
    }
    if (filter.warehouseId) {
      gpParams.push(filter.warehouseId);
      gpWhere.push(`r.warehouse_id = $${gpParams.length}::uuid`);
    }
    if (filter.gatePassNo && filter.gatePassNo.trim()) {
      gpParams.push(`%${filter.gatePassNo.trim()}%`);
      const idx = gpParams.length;
      gpWhere.push(
        `(r.gate_pass_no ILIKE $${idx} OR r.receipt_code ILIKE $${idx} OR r.source_no ILIKE $${idx} OR r.heat_number ILIKE $${idx} OR r.reference ILIKE $${idx})`,
      );
    }
    if (filter.dateFrom) {
      gpParams.push(filter.dateFrom.slice(0, 10));
      gpWhere.push(`r.receipt_date >= $${gpParams.length}::date`);
    }
    if (filter.dateTo) {
      gpParams.push(filter.dateTo.slice(0, 10));
      gpWhere.push(`r.receipt_date <= $${gpParams.length}::date`);
    }

    const gpWhereSql = gpWhere.join(' AND ');

    // 2. Formal Returns Filter (`raw_material_returns`)
    const retParams: any[] = [companyId];
    const retWhere: string[] = [`ret.company_id = $1`, `ret.status != 'CANCELLED'`];
    if (effectiveDivisionIds) {
      retParams.push(effectiveDivisionIds);
      retWhere.push(`ret.division_id = ANY($${retParams.length}::uuid[])`);
    }
    if (filter.sectionId) {
      retParams.push(filter.sectionId);
      retWhere.push(`ret.section_id = $${retParams.length}::uuid`);
    }
    if (filter.departmentId) {
      retParams.push(filter.departmentId);
      retWhere.push(`ret.department_id = $${retParams.length}::uuid`);
    }
    if (filter.warehouseId) {
      retParams.push(filter.warehouseId);
      retWhere.push(`ret.warehouse_id = $${retParams.length}::uuid`);
    }
    if (filter.dateFrom) {
      retParams.push(filter.dateFrom.slice(0, 10));
      retWhere.push(`ret.return_date >= $${retParams.length}::date`);
    }
    if (filter.dateTo) {
      retParams.push(filter.dateTo.slice(0, 10));
      retWhere.push(`ret.return_date <= $${retParams.length}::date`);
    }
    const retWhereSql = retWhere.join(' AND ');

    // 3. Stock Ledger RM Warehouse Rollforward Filter
    // Scope strictly to active RAW_MATERIAL warehouses in the selected division/company
    // (or the explicit warehouseId) so non-RM general/WIP seed entries do not pollute RM balances.
    const slParams: any[] = [companyId];
    const slWhere: string[] = [
      `sl.company_id = $1`,
      `i.item_type = 'RAW_MATERIAL'`,
      `i.status = 'ACTIVE'`,
    ];
    if (filter.warehouseId) {
      slParams.push(filter.warehouseId);
      slWhere.push(`sl.warehouse_id = $${slParams.length}::uuid`);
    } else {
      slWhere.push(`w.warehouse_type = 'RAW_MATERIAL'`);
      if (effectiveDivisionIds) {
        slParams.push(effectiveDivisionIds);
        slWhere.push(`w.division_id = ANY($${slParams.length}::uuid[])`);
      }
    }
    if (filter.sectionId) {
      slParams.push(filter.sectionId);
      slWhere.push(`(i.section_id IS NULL OR i.section_id = $${slParams.length}::uuid)`);
    }
    if (filter.departmentId) {
      slParams.push(filter.departmentId);
      slWhere.push(`(i.department_id IS NULL OR i.department_id = $${slParams.length}::uuid)`);
    }

    const cleanDateFrom = filter.dateFrom ? filter.dateFrom.slice(0, 10) : null;
    const cleanDateTo = filter.dateTo ? filter.dateTo.slice(0, 10) : null;

    let dateFromIdx = 0;
    let dateToIdx = 0;
    if (cleanDateFrom) {
      slParams.push(cleanDateFrom);
      dateFromIdx = slParams.length;
    }
    if (cleanDateTo) {
      slParams.push(cleanDateTo);
      dateToIdx = slParams.length;
    }

    const localDateExpr = `(sl.transaction_date AT TIME ZONE 'Asia/Karachi')::date`;
    const inPeriodCondParts: string[] = [];
    if (dateFromIdx > 0) inPeriodCondParts.push(`${localDateExpr} >= $${dateFromIdx}::date`);
    if (dateToIdx > 0) inPeriodCondParts.push(`${localDateExpr} <= $${dateToIdx}::date`);
    const inPeriodCond = inPeriodCondParts.length > 0 ? inPeriodCondParts.join(' AND ') : 'TRUE';

    const openingBeforeCond = dateFromIdx > 0 ? `${localDateExpr} < $${dateFromIdx}::date` : 'FALSE';
    const initialStockTypesCond = `(sl.transaction_type = 'OPENING' OR (sl.transaction_type = 'RECEIPT' AND (sl.reference_type IS NULL OR sl.reference_type != 'MATERIAL_RECEIPT')) OR sl.transaction_type IN ('TRANSFER_IN', 'TRANSFER_OUT'))`;
    const signedQtyExpr = `CASE WHEN sl.direction = 'IN' THEN sl.quantity ELSE -sl.quantity END`;
    const prodUsedSignedExpr = `CASE
      WHEN sl.direction = 'OUT' AND (sl.transaction_type IN ('PRODUCTION_CONSUMPTION', 'PRODUCTION_ISSUE') OR sl.reference_type = 'PRODUCTION_ENTRY') THEN sl.quantity
      WHEN sl.direction = 'IN' AND sl.transaction_type IN ('PRODUCTION_REVERSAL', 'PRODUCTION_SCRAP') THEN -sl.quantity
      ELSE 0
    END`;

    const [gpHeaderAggRows, gpItemRows, retHeaderAggRows, retItemRows, slItemRows] = await Promise.all([
      this.receiptRepo.manager.query(
        `SELECT COUNT(DISTINCT r.id)::int AS receipts_count,
                COUNT(rl.id)::int AS lines_count,
                COUNT(DISTINCT NULLIF(TRIM(COALESCE(po.po_code, r.reference, '')), ''))::int AS unique_po_count,
                COALESCE(SUM(rl.gate_pass_quantity), 0) AS total_gp_kg,
                COALESCE(SUM(rl.received_quantity), 0) AS total_received_kg
           FROM raw_material_receipts r
           JOIN raw_material_receipt_lines rl ON rl.receipt_id = r.id
           LEFT JOIN purchase_orders po ON po.id = r.purchase_order_id
          WHERE ${gpWhereSql}`,
        gpParams,
      ),
      this.receiptRepo.manager.query(
        `SELECT rl.item_id AS "itemId",
                MAX(i.item_code) AS "itemCode",
                MAX(i.name) AS "itemName",
                COALESCE(MAX(u.code), MAX(u.symbol), 'KG') AS "uomCode",
                COALESCE(SUM(rl.gate_pass_quantity), 0) AS "gatePassTotal",
                COALESCE(SUM(rl.received_quantity), 0) AS "receivedTotal",
                COUNT(DISTINCT r.id)::int AS "receiptCount",
                ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(TRIM(COALESCE(r.gate_pass_no, r.receipt_code)), '')), NULL) AS "gatePassNumbers",
                ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(TRIM(COALESCE(po.po_code, r.reference)), '')), NULL) AS "poNumbers"
           FROM raw_material_receipts r
           JOIN raw_material_receipt_lines rl ON rl.receipt_id = r.id
           JOIN items i ON i.id = rl.item_id
           LEFT JOIN uoms u ON u.id = COALESCE(rl.uom_id, i.base_uom_id)
           LEFT JOIN purchase_orders po ON po.id = r.purchase_order_id
          WHERE ${gpWhereSql}
          GROUP BY rl.item_id`,
        gpParams,
      ),
      this.receiptRepo.manager.query(
        `SELECT COUNT(DISTINCT ret.id)::int AS returns_count
           FROM raw_material_returns ret
          WHERE ${retWhereSql}`,
        retParams,
      ),
      this.receiptRepo.manager.query(
        `SELECT retl.item_id AS "itemId",
                MAX(i.item_code) AS "itemCode",
                MAX(i.name) AS "itemName",
                COALESCE(MAX(u.code), MAX(u.symbol), 'KG') AS "uomCode",
                COALESCE(SUM(retl.quantity), 0) AS "returnedTotal"
           FROM raw_material_returns ret
           JOIN raw_material_return_lines retl ON retl.return_id = ret.id
           JOIN items i ON i.id = retl.item_id
           LEFT JOIN uoms u ON u.id = COALESCE(retl.uom_id, i.base_uom_id)
          WHERE ${retWhereSql}
          GROUP BY retl.item_id`,
        retParams,
      ),
      this.receiptRepo.manager.query(
        `SELECT sl.item_id AS "itemId",
                MAX(i.item_code) AS "itemCode",
                MAX(i.name) AS "itemName",
                COALESCE(MAX(u.code), MAX(u.symbol), 'KG') AS "uomCode",
                COALESCE(SUM(CASE
                  WHEN (${openingBeforeCond}) AND sl.transaction_type != 'PRODUCTION_SCRAP' THEN (${signedQtyExpr})
                  WHEN (${inPeriodCond}) AND (${initialStockTypesCond}) THEN (${signedQtyExpr})
                  ELSE 0
                END), 0) AS "openingStock",
                COALESCE(SUM(CASE WHEN (${inPeriodCond}) THEN (${prodUsedSignedExpr}) ELSE 0 END), 0) AS "usedInProduction",
                COALESCE(SUM(CASE
                  WHEN (${inPeriodCond}) AND sl.transaction_type = 'RETURN_OUT' AND (sl.reference_type IS NULL OR sl.reference_type != 'MATERIAL_RETURN')
                  THEN sl.quantity ELSE 0
                END), 0) AS "legacyReturnTotal",
                COUNT(*) FILTER (
                  WHERE (${inPeriodCond}) AND sl.transaction_type = 'RETURN_OUT' AND (sl.reference_type IS NULL OR sl.reference_type != 'MATERIAL_RETURN')
                )::int AS "legacyReturnCount",
                COALESCE(SUM(CASE
                  WHEN (${inPeriodCond}) AND sl.transaction_type IN ('ADJUSTMENT_IN', 'ADJUSTMENT_OUT')
                  THEN (${signedQtyExpr}) ELSE 0
                END), 0) AS "stockAdjustmentTotal"
           FROM stock_ledger sl
           JOIN items i ON i.id = sl.item_id
           LEFT JOIN uoms u ON u.id = i.base_uom_id
           LEFT JOIN warehouses w ON w.id = sl.warehouse_id
          WHERE ${slWhere.join(' AND ')}
          GROUP BY sl.item_id`,
        slParams,
      ),
    ]);

    const gpAgg = gpHeaderAggRows?.[0] || {};
    const receiptsCount = Number(gpAgg.receipts_count || 0);
    const linesCount = Number(gpAgg.lines_count || 0);
    const uniquePoCount = Number(gpAgg.unique_po_count || 0);
    const totalGatePassKg = round3(Number(gpAgg.total_gp_kg || 0));
    const totalReceivedKg = round3(Number(gpAgg.total_received_kg || 0));
    const totalDifferenceKg = round3(totalReceivedKg - totalGatePassKg);

    const hasSearchFilter = !!(filter.gatePassNo && filter.gatePassNo.trim());
    const gpByItem = new Map<string, any>();
    for (const r of gpItemRows || []) gpByItem.set(r.itemId, r);

    const retByItem = new Map<string, any>();
    for (const r of retItemRows || []) retByItem.set(r.itemId, r);

    const slByItem = new Map<string, any>();
    for (const r of slItemRows || []) slByItem.set(r.itemId, r);

    const allItemIds = new Set<string>();
    for (const id of gpByItem.keys()) allItemIds.add(id);
    if (!hasSearchFilter) {
      for (const id of retByItem.keys()) allItemIds.add(id);
      for (const [id, slRow] of slByItem.entries()) {
        const hasActivity =
          Math.abs(Number(slRow.openingStock || 0)) > 0.0001 ||
          Math.abs(Number(slRow.usedInProduction || 0)) > 0.0001 ||
          Math.abs(Number(slRow.legacyReturnTotal || 0)) > 0.0001 ||
          Math.abs(Number(slRow.stockAdjustmentTotal || 0)) > 0.0001;
        if (hasActivity) allItemIds.add(id);
      }
    }

    let totalReturnedKg = 0;
    let totalLegacyReturnCount = 0;
    let totalOpeningKg = 0;
    let totalUsedInProdKg = 0;
    let totalClosingBalanceKg = 0;

    const items: any[] = [];
    for (const itemId of allItemIds) {
      const gp = gpByItem.get(itemId);
      const ret = retByItem.get(itemId);
      const sl = slByItem.get(itemId);

      const openingStock = round3(Number(sl?.openingStock || 0));
      const gatePassTotal = round3(Number(gp?.gatePassTotal || 0));
      const receivedTotal = round3(Number(gp?.receivedTotal || 0));
      const formalRet = round3(Number(ret?.returnedTotal || 0));
      const legacyRet = round3(Number(sl?.legacyReturnTotal || 0));
      const returnedTotal = round3(formalRet + legacyRet);
      const usedInProduction = round3(Math.max(0, Number(sl?.usedInProduction || 0)));
      const stockAdjustmentTotal = round3(Number(sl?.stockAdjustmentTotal || 0));

      const netBalanceTotal = round3(openingStock + receivedTotal - returnedTotal);
      const currentStoreBalance = round3(
        openingStock + receivedTotal - returnedTotal - usedInProduction + stockAdjustmentTotal,
      );
      const differenceTotal = round3(receivedTotal - gatePassTotal);

      totalReturnedKg += returnedTotal;
      totalLegacyReturnCount += Number(sl?.legacyReturnCount || 0);
      totalOpeningKg += openingStock;
      totalUsedInProdKg += usedInProduction;
      totalClosingBalanceKg += currentStoreBalance;

      items.push({
        itemId,
        itemCode: gp?.itemCode || ret?.itemCode || sl?.itemCode || 'RAW-MAT',
        itemName: gp?.itemName || ret?.itemName || sl?.itemName || 'Raw Material',
        uomCode: gp?.uomCode || ret?.uomCode || sl?.uomCode || 'KG',
        openingStock,
        gatePassTotal,
        receivedTotal,
        returnedTotal,
        netBalanceTotal,
        usedInProduction,
        stockAdjustmentTotal,
        currentStoreBalance,
        differenceTotal,
        receiptCount: Number(gp?.receiptCount || 0),
        gatePassNumbers: Array.isArray(gp?.gatePassNumbers) ? gp.gatePassNumbers : [],
        poNumbers: Array.isArray(gp?.poNumbers) ? gp.poNumbers : [],
      });
    }

    items.sort((a, b) => (b.receivedTotal - a.receivedTotal) || (b.openingStock - a.openingStock) || a.itemCode.localeCompare(b.itemCode));

    return {
      kpiSummary: {
        receiptsCount,
        linesCount,
        uniquePoCount,
        totalGatePassKg,
        totalReceivedKg,
        totalDifferenceKg,
        totalReturnedKg: round3(totalReturnedKg),
        returnsCount: Number(retHeaderAggRows?.[0]?.returns_count || 0) + (hasSearchFilter ? 0 : totalLegacyReturnCount),
        totalOpeningKg: round3(totalOpeningKg),
        totalUsedInProdKg: round3(totalUsedInProdKg),
        totalClosingBalanceKg: round3(totalClosingBalanceKg),
      },
      items,
    };
  }
}
