import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Machine } from '../production/entities/machine.entity';
import { ProductionEntry } from '../production/entities/production-entry.entity';
import { Department } from '../organization/entities/department.entity';
import { Division } from '../organization/entities/division.entity';
import { Section } from '../organization/entities/section.entity';
import { MachineService } from './services';
import { MachineController } from './controllers';
import { AuthModule } from '../auth/auth.module';
import { PermissionModule } from '../permission/permission.module';
import { UserModule } from '../user/user.module';
import { BarcodeModule } from '../barcode/barcode.module';
import { MachineLifecycleController } from './controllers/machine-lifecycle.controller';
import { MachineLifecycleService } from './services/machine-lifecycle.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Machine, Department, Division, Section, ProductionEntry]),
    forwardRef(() => AuthModule),
    forwardRef(() => PermissionModule),
    forwardRef(() => UserModule),
    forwardRef(() => BarcodeModule),
  ],
  controllers: [MachineController, MachineLifecycleController],
  providers: [MachineService, MachineLifecycleService],
  exports: [MachineService],
})
export class MachineModule {}
