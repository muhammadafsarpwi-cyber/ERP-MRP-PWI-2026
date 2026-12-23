import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { databaseConfig } from './config/database.config';
import { ResponseCacheService } from './common/cache/response-cache.service';
import { DatabaseVersionService } from './common/cache/database-version.service';
import { ResponseCacheInterceptor } from './common/cache/response-cache.interceptor';
import { OrganizationModule } from './modules/organization/organization.module';
import { AuthModule } from './modules/auth/auth.module';
import { UserModule } from './modules/user/user.module';
import { RoleModule } from './modules/role/role.module';
import { PermissionModule } from './modules/permission/permission.module';
import { ItemModule } from './modules/item/item.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { ProcurementModule } from './modules/procurement/procurement.module';
import { CustomerModule } from './modules/customer/customer.module';
import { SalesModule } from './modules/sales/sales.module';
import { BomModule } from './modules/bom/bom.module';
import { ProductionRoutingModule } from './modules/production-routing/production-routing.module';
import { ProductionModule } from './modules/production/production.module';
import { MachineModule } from './modules/machine/machine.module';
import { MachineTargetModule } from './modules/machine-target/machine-target.module';
import { MachineToolingModule } from './modules/machine-tooling/machine-tooling.module';
import { OperationModule } from './modules/operation/operation.module';
import { NotificationsModule } from './modules/notification/notification.module';
import { AuditModule } from './modules/audit/audit.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { MaintenanceModule } from './modules/maintenance/maintenance.module';
import { FinanceModule } from './modules/finance/finance.module';
import { HrModule } from './modules/hr/hr.module';
import { QcModule } from './modules/qc/qc.module';
import { TraceabilityModule } from './modules/traceability/traceability.module';
import { BarcodeModule } from './modules/barcode/barcode.module';
import { StoreModule } from './modules/store/store.module';
import { DispatchModule } from './modules/dispatch/dispatch.module';
import { VisitorModule } from './modules/visitor/visitor.module';
import { RecycleBinModule } from './modules/recycle-bin/recycle-bin.module';
import { AiModule } from './modules/ai/ai.module';
import { SettingsModule } from './modules/settings/settings.module';
import { TeamChatModule } from './modules/team-chat/team-chat.module';
import * as net from 'net';

function isDatabaseAvailable(host: string, port: number, timeout = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, timeout);
    socket.connect(port, host, () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

@Module({
  imports: [
    // Configuration
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
    }),

    // Database - TypeORM with graceful degradation when DB unavailable
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: async (configService: ConfigService) => {
        const dbHost = configService.get<string>('DB_HOST', 'localhost');
        const dbPort = configService.get<number>('DB_PORT', 5432);

        const available = await isDatabaseAvailable(dbHost, dbPort, 10000);
        if (!available) {
          console.warn(`[DB] PostgreSQL not reachable at ${dbHost}:${dbPort} - starting in offline mode`);
        }

        const config = databaseConfig(configService);
        return {
          ...config,
          autoLoadEntities: true,
        };
      },
    }),

    // Modules
    OrganizationModule,
    AuthModule,
    UserModule,
    RoleModule,
    PermissionModule,
    ItemModule,
    InventoryModule,
    ProcurementModule,
    CustomerModule,
    SalesModule,
    BomModule,
    ProductionRoutingModule,
    ProductionModule,
    MachineModule,
    MachineTargetModule,
    MachineToolingModule,
    OperationModule,
    NotificationsModule,
    AuditModule,
    DashboardModule,
    MaintenanceModule,
    FinanceModule,
    HrModule,
    QcModule,
    TraceabilityModule,
    BarcodeModule,
    StoreModule,
    DispatchModule,
    VisitorModule,
    RecycleBinModule,
    // AI assistant (Text-to-SQL + Voice) — read-only by design, own pg pool
    AiModule,
    SettingsModule,
    TeamChatModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    ResponseCacheService,
    DatabaseVersionService,
    {
      provide: APP_INTERCEPTOR,
      useClass: ResponseCacheInterceptor,
    },
  ],
})
export class AppModule {}
