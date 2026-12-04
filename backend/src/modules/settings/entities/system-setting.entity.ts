import { Column, Entity, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/base.entity';

/** One company-wide configuration document per (company, setting key). */
@Entity('system_settings')
@Unique('uq_system_settings_company_key', ['companyId', 'settingKey'])
export class SystemSetting extends BaseEntity {
  @Column({ name: 'company_id', type: 'uuid' })
  companyId: string;

  @Column({ name: 'setting_key', type: 'varchar', length: 100 })
  settingKey: string;

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  value: Record<string, unknown>;
}
