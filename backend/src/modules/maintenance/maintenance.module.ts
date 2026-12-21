import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { PermissionModule } from '../permission/permission.module';
import { UserModule } from '../user/user.module';
import { AuditModule } from '../audit/audit.module';
import { InventoryModule } from '../inventory/inventory.module';
import { NotificationsModule } from '../notification/notification.module';
import { BarcodeModule } from '../barcode/barcode.module';
import { StoreModule } from '../store/store.module';
import { MachineToolingModule } from '../machine-tooling/machine-tooling.module';
import { MaintenanceCompanyScopeGuard } from './guards/maintenance-company-scope.guard';
import {
  MaintenanceJobCard,
  MaintenanceJobCardTechnician,
  MaintenanceJobCardPart,
  MaintenanceJobCardAttachment,
  MaintenanceJobCardStatusHistory,
  MaintenanceJobCardWorkLog,
  MaintenanceTeam,
  MaintenanceTeamMember,
  MaintenanceComplaintCategory,
  MaintenanceRootCauseCategory,
  MaintenanceFailureCategory,
  MaintenancePmPlan,
  MaintenancePmSchedule,
  MaintenanceTechnician,
  MachineChecklistTemplate,
  MachineChecklistItem,
  MachineChecklistLog,
  MachineChecklistLogItem,
} from './entities';
import { Machine } from '../production/entities/machine.entity';
import { Department } from '../organization/entities/department.entity';
import { Division } from '../organization/entities/division.entity';
import { Section } from '../organization/entities/section.entity';
import { ErpUser } from '../user/entities/erp-user.entity';
import { MaintenanceJobCardService } from './services/maintenance-job-card.service';
import { MaintenanceTeamService } from './services/maintenance-team.service';
import { MaintenanceCategoryService } from './services/maintenance-category.service';
import { MaintenancePmService } from './services/maintenance-pm.service';
import { MaintenanceTechnicianService } from './services/maintenance-technician.service';
import { MaintenanceUserResolverService } from './services/maintenance-user-resolver.service';
import { MaintenanceJobCardController } from './controllers/job-card.controller';
import { MaintenanceTeamController } from './controllers/team.controller';
import { MaintenanceCategoryController } from './controllers/category.controller';
import { MaintenancePmController } from './controllers/pm.controller';
import { MaintenanceTechnicianController } from './controllers/technician.controller';
import { MachineChecklistController } from './controllers/machine-checklist.controller';
import { MachineChecklistService } from './services/machine-checklist.service';

@Module({
  imports: [
    forwardRef(() => AuthModule),
    forwardRef(() => PermissionModule),
    forwardRef(() => UserModule),
    forwardRef(() => AuditModule),
    forwardRef(() => InventoryModule),
    forwardRef(() => NotificationsModule),
    forwardRef(() => BarcodeModule),
    forwardRef(() => StoreModule),
    forwardRef(() => MachineToolingModule),
    TypeOrmModule.forFeature([
      MaintenanceJobCard,
      MaintenanceJobCardTechnician,
      MaintenanceJobCardPart,
      MaintenanceJobCardAttachment,
      MaintenanceJobCardStatusHistory,
      MaintenanceJobCardWorkLog,
      MaintenanceTeam,
      MaintenanceTeamMember,
      MaintenanceComplaintCategory,
      MaintenanceRootCauseCategory,
      MaintenanceFailureCategory,
      MaintenancePmPlan,
      MaintenancePmSchedule,
      Machine,
      Department,
      Division,
      Section,
      ErpUser,
      MaintenanceTechnician,
      MachineChecklistTemplate,
      MachineChecklistItem,
      MachineChecklistLog,
      MachineChecklistLogItem,
    ]),
  ],
  controllers: [
    MaintenanceJobCardController,
    MaintenanceTeamController,
    MaintenanceCategoryController,
    MaintenancePmController,
    MaintenanceTechnicianController,
    MachineChecklistController,
  ],
  providers: [
    MaintenanceJobCardService,
    MaintenanceTeamService,
    MaintenanceCategoryService,
    MaintenancePmService,
    MaintenanceUserResolverService,
    MaintenanceTechnicianService,
    MaintenanceCompanyScopeGuard,
    MachineChecklistService,
  ],
  exports: [
    MaintenanceJobCardService,
    MaintenanceTeamService,
    MaintenanceCategoryService,
    MaintenancePmService,
    MaintenanceUserResolverService,
    MaintenanceTechnicianService,
  ],
})
export class MaintenanceModule {}
