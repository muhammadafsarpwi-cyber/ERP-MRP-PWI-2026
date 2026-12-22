import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InventoryPolicy, Batch, InventoryBalance, StockLedger, StockAdjustment, StockAdjustmentLine, StockAdjustmentHistory, StockTransfer, StockTransferLine, StockTransferHistory, InventoryReservation, SerialNumber, RawMaterialReceipt, RawMaterialReceiptLine, RawMaterialReturn, RawMaterialReturnLine, RawMaterialReceiptDocument, RawMaterialReturnDocument } from './entities';
import { Division, Section, Department } from '../organization/entities';
import { Warehouse } from '../organization/entities/warehouse.entity';
import { Item } from '../item/entities/item.entity';
import { Uom } from '../item/entities/uom.entity';
import { NotificationDelivery } from '../notification/entities/notification-delivery.entity';
import { CommunicationSetting } from '../notification/entities/communication-setting.entity';
import { InventoryPolicyService } from './services/inventory-policy.service';
import { BatchService } from './services/batch.service';
import { InventoryBalanceService } from './services/inventory-balance.service';
import { StockLedgerService } from './services/stock-ledger.service';
import { StockAdjustmentService } from './services/stock-adjustment.service';
import { StockTransferService } from './services/stock-transfer.service';
import { InventoryReservationService } from './services/inventory-reservation.service';
import { OpeningStockService } from './services/opening-stock.service';
import { SerialNumberService } from './services/serial-number.service';
import { RawMaterialReceivingService } from './services/raw-material-receiving.service';
import { InventoryPolicyController } from './controllers/inventory-policy.controller';
import { BatchController } from './controllers/batch.controller';
import { InventoryBalanceController } from './controllers/inventory-balance.controller';
import { StockAdjustmentController } from './controllers/stock-adjustment.controller';
import { StockTransferController } from './controllers/stock-transfer.controller';
import { InventoryReservationController } from './controllers/inventory-reservation.controller';
import { StockReportController } from './controllers/stock-report.controller';
import { OpeningStockController } from './controllers/opening-stock.controller';
import { SerialNumberController } from './controllers/serial-number.controller';
import { InventoryReceiptController } from './controllers/inventory-receipt.controller';
import { ImportDemandController } from './controllers/import-demand.controller';
import { ImportDemandService } from './services/import-demand.service';
import { BulkStockLevelsController } from './controllers/bulk-stock-levels.controller';
import { BulkStockLevelsService } from './services/bulk-stock-levels.service';
import { AuthModule } from '../auth/auth.module';
import { FinanceModule } from '../finance/finance.module';
import { ProcurementAuditInterceptor } from '../procurement/interceptors/procurement-audit.interceptor';
import { PermissionModule } from '../permission/permission.module';
import { UserModule } from '../user/user.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      InventoryPolicy, Batch, InventoryBalance, StockLedger,
      StockAdjustment, StockAdjustmentLine, StockAdjustmentHistory, StockTransfer, StockTransferLine, StockTransferHistory,
      InventoryReservation, SerialNumber,
      RawMaterialReceipt, RawMaterialReceiptLine, RawMaterialReturn, RawMaterialReturnLine, RawMaterialReceiptDocument, RawMaterialReturnDocument,
      Division, Section, Department, Warehouse, Item, Uom,
      NotificationDelivery, CommunicationSetting,
    ]),
    forwardRef(() => AuthModule),
    forwardRef(() => PermissionModule),
    forwardRef(() => UserModule),
    forwardRef(() => FinanceModule),
  ],
  controllers: [
    InventoryPolicyController, BatchController, InventoryBalanceController,
    StockAdjustmentController, StockTransferController, InventoryReservationController,
    StockReportController, OpeningStockController, SerialNumberController,
    InventoryReceiptController,
    ImportDemandController, BulkStockLevelsController,
  ],
  providers: [
    ProcurementAuditInterceptor,
    InventoryPolicyService, BatchService, InventoryBalanceService, StockLedgerService,
    StockAdjustmentService, StockTransferService, InventoryReservationService,
    OpeningStockService, SerialNumberService, RawMaterialReceivingService,
    ImportDemandService, BulkStockLevelsService,
  ],
  exports: [InventoryBalanceService, StockLedgerService, InventoryPolicyService, BatchService],
})
export class InventoryModule {}
