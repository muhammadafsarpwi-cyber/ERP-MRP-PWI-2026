import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { isAdminRoleIdentifier } from '../../../common/utils/admin-override.util';

/**
 * Allows Administrators and Super Administrators only, by role rather than by
 * permission, so the access can never be granted to another role in the
 * permission matrix. Read from the database on every call: a removed role stops
 * working at once. Sets `request.adminUser` for the audit trail.
 */
@Injectable()
export class AdminRoleGuard implements CanActivate {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const rows: Array<{ id: string; display_name: string; name: string; role_code: string }> = request.user?.id
      ? await this.dataSource.query(
          `SELECT u.id, u.display_name, r.name, r.role_code
             FROM public.erp_users u
             JOIN public.user_roles ur ON ur.user_id = u.id AND ur.status = 'ACTIVE' AND ur.is_active
             JOIN public.roles r ON r.id = ur.role_id AND r.status = 'ACTIVE' AND r.is_active
            WHERE u.auth_user_id = $1::uuid AND u.status = 'ACTIVE' AND u.is_active`,
          [request.user.id],
        )
      : [];
    const admin = rows.find((row) => isAdminRoleIdentifier(row.name) || isAdminRoleIdentifier(row.role_code));
    if (!admin) throw new ForbiddenException('Only an Administrator can open the login and session audit.');
    request.adminUser = { id: admin.id, name: admin.display_name };
    return true;
  }
}
