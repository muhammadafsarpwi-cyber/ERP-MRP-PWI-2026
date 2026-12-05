import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Barcode, BarcodeEntityType, BarcodeStatus } from '../entities/barcode.entity';
import { CreateBarcodeDto, UpdateBarcodeDto } from '../dto/barcode.dto';
import { BARCODE_SOURCES, sourceDivisionFilter } from './barcode-sources';

const ENTITY_TYPES = Object.values(BarcodeEntityType);
const DASHBOARD_TYPES = ENTITY_TYPES.filter(
  (type) => type !== BarcodeEntityType.PRODUCTION_UNIT && type !== BarcodeEntityType.DISPATCH_PACKAGE,
);
const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

interface SourceRecord {
  id: string;
  code: string;
  label: string;
  barcodeValue: string;
  sourceBarcode: string | null;
  entityType: BarcodeEntityType;
  existingBarcode?: string | null;
}

@Injectable()
export class BarcodeService {
  constructor(
    @InjectRepository(Barcode)
    private readonly barcodeRepo: Repository<Barcode>,
  ) {}

  async generateBarcodeValue(repo = this.barcodeRepo): Promise<string> {
    const [result] = await repo.query(
      "SELECT COALESCE(MAX(barcode_value::bigint), 8901000000000) + 1 AS next_value " +
      "FROM barcodes WHERE barcode_value ~ '^[0-9]{1,13}$'",
    );
    return String(result?.next_value ?? '8901000000001').padStart(13, '0');
  }

  private async saveBarcode(
    repo: Repository<Barcode>, dto: CreateBarcodeDto, companyId: string, userId?: string,
  ): Promise<Barcode> {
    const barcodeValue = dto.barcodeValue || await this.generateBarcodeValue(repo);
    if (await repo.findOne({ where: { companyId, barcodeValue } })) {
      throw new ConflictException('This barcode value is already registered in this company.');
    }

    return repo.save(repo.create({
      companyId,
      barcodeValue,
      entityType: dto.entityType,
      entityId: dto.entityId,
      barcodeLabel: dto.barcodeLabel || null,
      entityLabel: dto.entityLabel || null,
      entityCode: dto.entityCode || null,
      status: BarcodeStatus.ACTIVE,
      isPrimary: true,
      createdBy: userId || null,
    }));
  }

  async create(
    dto: CreateBarcodeDto, companyId: string, userId?: string, allowedDivisionIds?: string[],
  ): Promise<Barcode> {
    const [target] = await this.getSourceRecords(
      dto.entityType, companyId, allowedDivisionIds, 'AND s.id = $3::uuid', [dto.entityId],
    );
    if (!target) throw new NotFoundException('Barcode target not found.');
    return this.saveBarcode(this.barcodeRepo, {
      ...dto,
      entityCode: target.code,
      entityLabel: target.label,
      barcodeValue: dto.barcodeValue || (dto.entityType === BarcodeEntityType.GATE_PASS ? target.barcodeValue : undefined),
    }, companyId, userId);
  }

  private scopedRegistry(companyId: string, allowedDivisionIds?: string[], entityType?: BarcodeEntityType) {
    const qb = this.barcodeRepo.createQueryBuilder('b')
      .where('b.company_id = :companyId', { companyId });
    const types = entityType ? [entityType] : ENTITY_TYPES;
    const targetChecks = types.map((type) => {
      const source = BARCODE_SOURCES[type];
      const division = sourceDivisionFilter(source, allowedDivisionIds, ':allowedDivisionIds');
      return "(b.entity_type = '" + type + "' AND EXISTS (SELECT 1 FROM " + source.from +
        " WHERE s.id = b.entity_id AND s.company_id = b.company_id AND (" + source.eligible +
        ") AND " + division + "))";
    });

    return qb.andWhere('(' + targetChecks.join(' OR ') + ')', { allowedDivisionIds });
  }

  async findAll(
    companyId: string, entityType?: BarcodeEntityType, page = 1, limit = 50, search?: string,
    allowedDivisionIds?: string[],
  ): Promise<{ data: Barcode[]; total: number }> {
    const qb = this.scopedRegistry(companyId, allowedDivisionIds, entityType)
      .andWhere('b.status = :status AND b.is_active', { status: BarcodeStatus.ACTIVE });
    if (search?.trim()) {
      qb.andWhere(
        '(b.barcode_value ILIKE :search OR b.entity_label ILIKE :search OR b.entity_code ILIKE :search OR b.barcode_label ILIKE :search)',
        { search: '%' + search.trim() + '%' },
      );
    }
    const [data, total] = await qb.orderBy('b.created_at', 'DESC').addOrderBy('b.id', 'DESC')
      .skip((page - 1) * limit).take(limit).getManyAndCount();
    return { data, total };
  }

  async findOne(id: string, companyId: string, allowedDivisionIds?: string[]): Promise<Barcode> {
    const barcode = await this.scopedRegistry(companyId, allowedDivisionIds)
      .andWhere('b.id = :id', { id }).getOne();
    if (!barcode) throw new NotFoundException('Barcode not found.');
    return barcode;
  }

  async findByValue(companyId: string, barcodeValue: string, allowedDivisionIds?: string[]) {
    const input = barcodeValue.trim().replace(/^['"]+|['"]+$/g, '').trim();
    if (!input) throw new NotFoundException('Barcode value cannot be empty.');

    let reference = input;
    let entityType: BarcodeEntityType | undefined;
    if (/^https?:\/\//i.test(input) || input.startsWith('/') || input.startsWith('?')) {
      try {
        const url = new URL(input, 'http://localhost');
        const machine = url.pathname.match(/^\/(?:production\/)?machines\/([^/]+)\/?$/i);
        if (machine && UUID_PATTERN.test(machine[1])) entityType = BarcodeEntityType.MACHINE;
        reference = (url.searchParams.get('code') || url.searchParams.get('barcode') ||
          url.searchParams.get('gatePass') || url.searchParams.get('entityId') ||
          url.searchParams.get('id') || machine?.[1] || input).trim();
      } catch {
        // Continue with the original scanner payload.
      }
    }
    const entityId = UUID_PATTERN.test(reference) ? reference.toLowerCase() : '';
    const values = [...new Set([input, reference].map((value) => value.toLowerCase()))];
    const registry = this.scopedRegistry(companyId, allowedDivisionIds, entityType);
    const exact = 'b.barcode_value IN (:...exactValues)';
    const parameters = { values, exactValues: [...new Set([input, reference])], entityId };
    const barcode = await registry.clone()
      .andWhere('b.is_active AND b.status = :status', { status: BarcodeStatus.ACTIVE })
      .andWhere(
        '(LOWER(b.barcode_value) IN (:...values) OR LOWER(b.entity_code) IN (:...values) OR b.entity_id::text = :entityId)',
        parameters,
      )
      .orderBy('CASE WHEN ' + exact + ' THEN 0 WHEN LOWER(b.barcode_value) IN (:...values) THEN 1 ELSE 2 END', 'ASC')
      .addOrderBy('b.is_primary', 'DESC').addOrderBy('b.created_at', 'DESC').addOrderBy('b.id', 'DESC')
      .getOne();
    if (barcode) return barcode;

    const disabled = await registry.clone()
      .andWhere('(NOT b.is_active OR b.status <> :status)', { status: BarcodeStatus.ACTIVE })
      .andWhere('LOWER(b.barcode_value) IN (:...values)', { values })
      .getExists();
    if (disabled) throw new NotFoundException('Barcode is inactive.');

    const types = entityType ? [entityType] : ENTITY_TYPES;
    const queries = types.map((type) => {
      const source = BARCODE_SOURCES[type];
      const aliases = [source.code, ...(source.aliases ?? [])];
      if (type === BarcodeEntityType.GATE_PASS) {
        aliases.push("'GP-OUT-' || REGEXP_REPLACE(s.delivery_number, '[^a-zA-Z0-9]', '', 'g')");
      }
      const exactAlias = aliases.map((field) => 'LOWER(' + field + ') = ANY($3::text[])').join(' OR ');
      const itemAliases = type === BarcodeEntityType.ITEM
        ? " OR EXISTS (SELECT 1 FROM item_barcodes ib WHERE ib.item_id = s.id AND ib.is_active AND ib.status = 'ACTIVE' AND LOWER(ib.barcode) = ANY($3::text[]))"
        : '';
      return this.sourceSelect(type, allowedDivisionIds) +
        ' AND (s.id::text = $4 OR ' + exactAlias + itemAliases + ')';
    });
    const matches: SourceRecord[] = await this.barcodeRepo.query(
      queries.join(' UNION ALL ') + ' LIMIT 2', [companyId, allowedDivisionIds ?? null, values, entityId],
    );
    if (matches.length > 1) throw new ConflictException('This reference matches more than one record. Scan a unique barcode.');
    if (!matches.length) throw new NotFoundException('No barcode found for this reference.');

    const target = matches[0];
    // A source match represents a scan result, without creating a registry identity.
    return {
      id: null,
      companyId,
      entityType: target.entityType,
      entityId: target.id,
      entityCode: target.code,
      entityLabel: target.label,
      barcodeValue: target.barcodeValue,
      barcodeLabel: null,
      status: BarcodeStatus.ACTIVE,
      isPrimary: false,
    };
  }

  async findByEntity(companyId: string, entityType: BarcodeEntityType, entityId: string): Promise<Barcode[]> {
    return this.barcodeRepo.find({
      where: { companyId, entityType, entityId, status: BarcodeStatus.ACTIVE, isActive: true },
      order: { isPrimary: 'DESC', createdAt: 'DESC' },
    });
  }

  async update(id: string, dto: UpdateBarcodeDto, companyId: string, allowedDivisionIds?: string[]): Promise<Barcode> {
    const barcode = await this.findOne(id, companyId, allowedDivisionIds);
    if (dto.status !== undefined) barcode.status = dto.status;
    if (dto.isPrimary !== undefined) barcode.isPrimary = dto.isPrimary;
    if (dto.barcodeLabel !== undefined) barcode.barcodeLabel = dto.barcodeLabel;
    if (dto.entityLabel !== undefined) barcode.entityLabel = dto.entityLabel;
    return this.barcodeRepo.save(barcode);
  }

  deactivate(id: string, companyId: string, allowedDivisionIds?: string[]): Promise<Barcode> {
    return this.update(id, { status: BarcodeStatus.INACTIVE }, companyId, allowedDivisionIds);
  }

  async getStats(companyId: string, allowedDivisionIds?: string[]): Promise<Record<string, number>> {
    const rows = await this.scopedRegistry(companyId, allowedDivisionIds)
      .select('b.entity_type', 'entityType')
      .addSelect('COUNT(*)', 'count')
      .andWhere('b.status = :status AND b.is_active', { status: BarcodeStatus.ACTIVE })
      .groupBy('b.entity_type').getRawMany<{ entityType: BarcodeEntityType; count: string }>();
    const stats = Object.fromEntries(ENTITY_TYPES.map((type) => [type, 0]));
    for (const row of rows) stats[row.entityType] = Number(row.count);
    return { ...stats, total: DASHBOARD_TYPES.reduce((total, type) => total + stats[type], 0) };
  }

  async ensureBarcodeForEntity(
    companyId: string,
    entityType: BarcodeEntityType,
    entityId: string,
    entityCode: string,
    entityLabel: string,
    userId?: string,
    preferredBarcodeValue?: string,
  ): Promise<Barcode> {
    const [existing] = await this.findByEntity(companyId, entityType, entityId);
    if (existing) return existing;

    const preferred = preferredBarcodeValue || entityCode;
    const conflict = preferred && await this.barcodeRepo.findOne({ where: { companyId, barcodeValue: preferred } });
    return this.saveBarcode(this.barcodeRepo, {
      entityType, entityId, entityCode, entityLabel, barcodeValue: conflict ? undefined : preferred,
    }, companyId, userId);
  }

  async backfill(
    companyId: string, entityType?: BarcodeEntityType, allowedDivisionIds?: string[], userId?: string,
  ) {
    const result = { totalScanned: 0, created: 0, alreadyExisting: 0, failed: 0, errors: [] as string[] };
    for (const type of entityType ? [entityType] : DASHBOARD_TYPES) {
      try {
        const targets = await this.getSourceRecords(type, companyId, allowedDivisionIds, '', [], true);
        result.totalScanned += targets.length;
        for (const target of targets) {
          try {
            if (target.existingBarcode && (!BARCODE_SOURCES[type].sourceBarcode || target.sourceBarcode?.trim())) {
              result.alreadyExisting++;
              continue;
            }
            const created = await this.backfillTarget(target, companyId, allowedDivisionIds, userId);
            if (created) result.created++;
            else result.alreadyExisting++;
          } catch (error) {
            result.failed++;
            result.errors.push(type + ':' + target.id + ' - ' + (error as Error).message);
          }
        }
      } catch (error) {
        result.failed++;
        result.errors.push(type + ' query failed: ' + (error as Error).message);
      }
    }
    return result;
  }

  private backfillTarget(
    target: SourceRecord, companyId: string, allowedDivisionIds?: string[], userId?: string,
  ): Promise<boolean> {
    const { entityType, id } = target;
    return this.barcodeRepo.manager.transaction(async (manager) => {
      // Serialize registration for concurrent backfills of the same company.
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['barcode-backfill:' + companyId]);
      const [current]: SourceRecord[] = await manager.query(
        this.sourceSelect(entityType, allowedDivisionIds) + ' AND s.id = $3::uuid FOR SHARE OF s',
        [companyId, allowedDivisionIds ?? null, id],
      );
      if (!current) throw new NotFoundException('Barcode target no longer in scope.');
      const repo = manager.getRepository(Barcode);
      let barcode = await repo.findOne({
        where: { companyId, entityType, entityId: id, isActive: true, status: BarcodeStatus.ACTIVE },
        order: { isPrimary: 'DESC', createdAt: 'DESC' },
      });
      const created = !barcode;
      if (!barcode) {
        const preferred = BARCODE_SOURCES[entityType].value ? current.barcodeValue : undefined;
        const conflict = preferred && await repo.findOne({ where: { companyId, barcodeValue: preferred } });
        barcode = await this.saveBarcode(repo, {
          entityType, entityId: id, entityLabel: current.label, entityCode: current.code,
          barcodeValue: conflict ? undefined : preferred,
        }, companyId, userId);
      }

      if (entityType === BarcodeEntityType.ITEM && !current.sourceBarcode?.trim()) {
        await manager.query("UPDATE items SET barcode = $1 WHERE id = $2 AND company_id = $3 AND NULLIF(BTRIM(barcode), '') IS NULL",
          [barcode.barcodeValue, id, companyId]);
      } else if (entityType === BarcodeEntityType.MACHINE && !current.sourceBarcode?.trim()) {
        await manager.query("UPDATE machines SET qr_code = $1 WHERE id = $2 AND company_id = $3 AND NULLIF(BTRIM(qr_code), '') IS NULL",
          ['/production/machines/' + id, id, companyId]);
      }
      return created;
    });
  }

  private sourceSelect(type: BarcodeEntityType, allowedDivisionIds?: string[], includeExisting = false): string {
    const source = BARCODE_SOURCES[type];
    const division = sourceDivisionFilter(source, allowedDivisionIds, '$2');
    const code = 'COALESCE(' + source.code + ', s.id::text)';
    const existing = includeExisting
      ? ", (SELECT b.barcode_value FROM barcodes b WHERE b.company_id = s.company_id AND b.entity_type = '" + type +
        "' AND b.entity_id = s.id AND b.is_active AND b.status = 'ACTIVE' ORDER BY b.is_primary DESC, b.created_at DESC LIMIT 1) AS \"existingBarcode\""
      : '';
    return 'SELECT s.id, ' + code + ' AS code, COALESCE(' + source.label + ', ' + code + ') AS label, ' +
      (source.value ? 'COALESCE(' + source.value + ', ' + code + ')' : code) +
      ' AS "barcodeValue", ' + (source.sourceBarcode ?? 'NULL::text') +
      ' AS "sourceBarcode", \'' + type + '\' AS "entityType"' + existing + ' FROM ' + source.from +
      ' WHERE s.company_id = $1::uuid AND ($2::uuid[] IS NULL OR ' + division + ') AND (' + source.eligible + ')';
  }

  private getSourceRecords(
    type: BarcodeEntityType, companyId: string, allowedDivisionIds?: string[], predicate = '',
    parameters: unknown[] = [], includeExisting = false,
  ): Promise<SourceRecord[]> {
    return this.barcodeRepo.query(
      this.sourceSelect(type, allowedDivisionIds, includeExisting) + ' ' + predicate,
      [companyId, allowedDivisionIds ?? null, ...parameters],
    );
  }
}
