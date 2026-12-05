import { Injectable } from '@nestjs/common';
import { DataSource, EntitySubscriberInterface, InsertEvent } from 'typeorm';
import { BarcodeService } from '../../barcode/services/barcode.service';
import { SalesInvoice } from '../entities/sales-invoice.entity';

@Injectable()
export class SalesInvoiceBarcodeSubscriber implements EntitySubscriberInterface<SalesInvoice> {
  constructor(dataSource: DataSource, private readonly barcodes: BarcodeService) {
    dataSource.subscribers.push(this);
  }

  listenTo(): typeof SalesInvoice {
    return SalesInvoice;
  }

  async afterInsert({ entity, manager, queryRunner }: InsertEvent<SalesInvoice>): Promise<void> {
    const register = (transaction: typeof manager) => this.barcodes.registerInvoiceBarcode(
      transaction, entity.companyId, entity.id, entity.createdBy ?? undefined,
    );
    if (queryRunner.isTransactionActive) await register(manager);
    else await manager.transaction(register);
  }
}
