import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BarcodeService } from './barcode.service';
import { Barcode, BarcodeEntityType, BarcodeStatus } from '../entities/barcode.entity';

describe('BarcodeService', () => {
  let service: BarcodeService;
  let repo: Repository<Barcode>;

  const registry = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    clone: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    getOne: jest.fn(),
    getExists: jest.fn(),
  };
  const transaction = { query: jest.fn() };
  const mockRepo = {
    create: jest.fn(),
    save: jest.fn(),
    find: jest.fn(),
    findOne: jest.fn(),
    findAndCount: jest.fn(),
    query: jest.fn(),
    createQueryBuilder: jest.fn().mockReturnValue(registry),
    manager: { transaction: jest.fn() },
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BarcodeService,
        { provide: getRepositoryToken(Barcode), useValue: mockRepo },
      ],
    }).compile();

    service = module.get<BarcodeService>(BarcodeService);
    repo = module.get<Repository<Barcode>>(getRepositoryToken(Barcode));
  });

  beforeEach(() => {
    mockRepo.query.mockReset();
    mockRepo.findOne.mockReset();
    registry.getOne.mockReset();
    registry.getExists.mockReset();
  });

  afterEach(() => jest.clearAllMocks());

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('generateBarcodeValue', () => {
    it('should generate a 13-digit barcode starting from 8901000000001', async () => {
      mockRepo.query.mockResolvedValue([{ next_value: 8901000000001 }]);
      const value = await service.generateBarcodeValue();
      expect(value).toBe('8901000000001');
      expect(value).toHaveLength(13);
    });

    it('should increment from the max existing barcode', async () => {
      mockRepo.query.mockResolvedValue([{ next_value: 8901000000015 }]);
      const value = await service.generateBarcodeValue();
      expect(value).toBe('8901000000015');
    });

    it('should handle empty table (no barcodes)', async () => {
      mockRepo.query.mockResolvedValue([{ next_value: 8901000000001 }]);
      const value = await service.generateBarcodeValue();
      expect(value).toBe('8901000000001');
    });
  });

  describe('create', () => {
    it('should create a barcode with auto-generated value', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      mockRepo.create.mockReturnValue({ id: '1', barcodeValue: '8901000000001' });
      mockRepo.save.mockResolvedValue({ id: '1', barcodeValue: '8901000000001' });
      mockRepo.query.mockResolvedValueOnce([{ code: 'ITM-001', label: 'Test Item' }])
        .mockResolvedValueOnce([{ next_value: 8901000000001 }]);

      const result = await service.create(
        { entityType: BarcodeEntityType.ITEM, entityId: 'item-1', entityCode: 'ITM-001', entityLabel: 'Test Item' },
        'company-1',
      );
      expect(result.barcodeValue).toBe('8901000000001');
      expect(mockRepo.save).toHaveBeenCalled();
    });

    it('should create a barcode with provided value', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      mockRepo.create.mockReturnValue({ id: '2', barcodeValue: 'CUSTOM-123' });
      mockRepo.save.mockResolvedValue({ id: '2', barcodeValue: 'CUSTOM-123' });
      mockRepo.query.mockResolvedValueOnce([{ code: 'C-001', label: 'Test Customer' }]);

      const result = await service.create(
        { entityType: BarcodeEntityType.CUSTOMER, entityId: 'cust-1', barcodeValue: 'CUSTOM-123', entityCode: 'C-001', entityLabel: 'Test Customer' },
        'company-1',
      );
      expect(result.barcodeValue).toBe('CUSTOM-123');
    });

    it('should throw ConflictException for duplicate barcode', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 'existing', barcodeValue: 'DUP-001' });
      mockRepo.query.mockResolvedValueOnce([{ code: 'ITM-001', label: 'Test Item' }]);

      await expect(
        service.create(
          { entityType: BarcodeEntityType.ITEM, entityId: 'item-2', barcodeValue: 'DUP-001' },
          'company-1',
        ),
      ).rejects.toThrow('already registered');
    });
  });

  describe('findByValue', () => {
    it('should find an active barcode by value', async () => {
      const mockBarcode = { id: '1', barcodeValue: '8901000000001', status: BarcodeStatus.ACTIVE };
      registry.getOne.mockResolvedValue(mockBarcode);

      const result = await service.findByValue('company-1', '8901000000001');
      expect(result.barcodeValue).toBe('8901000000001');
    });

    it('should throw NotFoundException for unknown barcode', async () => {
      registry.getOne.mockResolvedValue(null);
      registry.getExists.mockResolvedValue(false);
      mockRepo.query.mockResolvedValueOnce([]);

      await expect(
        service.findByValue('company-1', 'UNKNOWN'),
      ).rejects.toThrow('No barcode found');
    });
  });

  it('resolves an unregistered gate pass inside the company and division without writing', async () => {
    registry.getOne.mockResolvedValue(null);
    registry.getExists.mockResolvedValue(false);
    mockRepo.query.mockResolvedValueOnce([{
      id: 'delivery-1', code: 'GP-123', label: 'Outward Gate Pass: GP-123', barcodeValue: 'GP-123',
      entityType: BarcodeEntityType.GATE_PASS,
    }]);

    await expect(service.findByValue('company-1', 'GP-123', ['division-1'])).resolves.toMatchObject({
      id: null, companyId: 'company-1', entityId: 'delivery-1', barcodeValue: 'GP-123',
    });
    expect(mockRepo.query).toHaveBeenCalledWith(expect.stringContaining('erp_sales.sales_deliveries'),
      expect.arrayContaining(['company-1', ['division-1'], ['gp-123'], '']));
    expect(mockRepo.save).not.toHaveBeenCalled();
  });

  describe('findByEntity', () => {
    it('should find barcodes for an entity', async () => {
      const mockBarcodes = [{ id: '1', entityType: BarcodeEntityType.ITEM, entityId: 'item-1' }];
      mockRepo.find.mockResolvedValue(mockBarcodes);

      const result = await service.findByEntity('company-1', BarcodeEntityType.ITEM, 'item-1');
      expect(result).toHaveLength(1);
      expect(result[0].entityId).toBe('item-1');
    });
  });

  describe('ensureBarcodeForEntity', () => {
    it('should return existing barcode if one exists', async () => {
      const existing = { id: '1', entityType: BarcodeEntityType.ITEM, entityId: 'item-1' };
      mockRepo.find.mockResolvedValue([existing]);

      const result = await service.ensureBarcodeForEntity('company-1', BarcodeEntityType.ITEM, 'item-1', 'ITM-001', 'Test Item');
      expect(result.id).toBe('1');
      expect(mockRepo.create).not.toHaveBeenCalled();
    });

    it('should create new barcode if none exists', async () => {
      mockRepo.find.mockResolvedValue([]);
      mockRepo.findOne.mockResolvedValue(null);
      mockRepo.create.mockReturnValue({ id: '2' });
      mockRepo.save.mockResolvedValue({ id: '2' });

      const result = await service.ensureBarcodeForEntity('company-1', BarcodeEntityType.ITEM, 'item-1', 'ITM-001', 'Test Item');
      expect(result.id).toBe('2');
      expect(mockRepo.save).toHaveBeenCalled();
    });
  });

  describe('getStats', () => {
    it('should return counts by entity type', async () => {
      mockRepo.createQueryBuilder.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue([
          { entityType: 'ITEM', count: '10' },
          { entityType: 'CUSTOMER', count: '5' },
        ]),
      });

      const stats = await service.getStats('company-1');
      expect(stats.total).toBe(15);
      expect(stats.ITEM).toBe(10);
      expect(stats.CUSTOMER).toBe(5);
    });
  });

  describe('backfill', () => {
    beforeEach(() => {
      mockRepo.manager.transaction.mockImplementation((run) => run(transaction));
    });

    it('registers missing gate passes under the advisory lock', async () => {
      transaction.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 120, pending: 120, created: 120 }]);

      const result = await service.backfill('company-1', BarcodeEntityType.GATE_PASS);
      expect(result).toMatchObject({ totalScanned: 120, created: 120, alreadyExisting: 0, failed: 0 });
      expect(transaction.query).toHaveBeenNthCalledWith(1, expect.stringContaining('pg_advisory_xact_lock'),
        ['sales-barcodes:company-1']);
      expect(transaction.query).toHaveBeenNthCalledWith(2, expect.stringContaining('BTRIM(s.gate_pass_number)'),
        ['company-1', null, BarcodeEntityType.GATE_PASS, null, null]);
    });

    it('counts a registered invoice as existing', async () => {
      transaction.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 1, pending: 0, created: 0 }]);
      const result = await service.backfill('company-1', BarcodeEntityType.INVOICE, ['division-1']);
      expect(result).toMatchObject({ totalScanned: 1, created: 0, alreadyExisting: 1, failed: 0 });
      expect(transaction.query).toHaveBeenLastCalledWith(expect.stringContaining('BTRIM(s.invoice_no)'),
        ['company-1', ['division-1'], BarcodeEntityType.INVOICE, null, null]);
    });
  });
});
