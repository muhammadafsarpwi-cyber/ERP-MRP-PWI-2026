import { describeLineChanges, isAdminRoleIdentifier, isAdministratorRequest } from './admin-override.util';

describe('admin-override.util', () => {
  describe('isAdminRoleIdentifier', () => {
    it.each(['Administrator', 'Super Administrator', 'super admin', 'SUPER_ADMIN', 'ADMIN', 'System Administrator', 'SYSTEM_ADMIN'])(
      'accepts %s',
      (v) => expect(isAdminRoleIdentifier(v)).toBe(true),
    );
    it.each(['Admin & Security', 'SECURITY', 'Sales Manager', '', null])('rejects %s', (v) =>
      expect(isAdminRoleIdentifier(v)).toBe(false),
    );
  });

  describe('isAdministratorRequest', () => {
    it('recognises the "Super Administrator" role loaded through userRoles (roleCode field)', async () => {
      const req = {
        erpUser: { userRoles: [{ status: 'ACTIVE', role: { name: 'Super Administrator', roleCode: 'SUPER_ADMIN' } }] },
      };
      await expect(isAdministratorRequest(req)).resolves.toBe(true);
    });

    it('ignores deactivated role links', async () => {
      const req = { erpUser: { userRoles: [{ status: 'INACTIVE', role: { name: 'Administrator', roleCode: 'ADMIN' } }] } };
      await expect(isAdministratorRequest(req)).resolves.toBe(false);
    });

    it('does not treat "Admin & Security" as an administrator', async () => {
      const req = { erpUser: { userRoles: [{ status: 'ACTIVE', role: { name: 'Admin & Security', roleCode: 'SECURITY' } }] } };
      await expect(isAdministratorRequest(req)).resolves.toBe(false);
    });

    it('falls back to erp_users / user_roles in the database', async () => {
      const query = jest.fn().mockResolvedValue([{ name: 'Super Administrator', role_code: 'SUPER_ADMIN' }]);
      const req = { erpUser: { id: 'u-1' }, user: { id: 'a-1' } };
      await expect(isAdministratorRequest(req, { query } as any)).resolves.toBe(true);
      expect(query.mock.calls[0][0]).toContain('erp_users');
    });
  });

  describe('describeLineChanges', () => {
    it('summarises a replaced item', async () => {
      const query = jest.fn().mockResolvedValue([
        { id: 'i-5', item_code: 'SPI-FG-SPK-005' },
        { id: 'i-7', item_code: 'SPI-FG-SPK-007' },
      ]);
      const text = await describeLineChanges(
        { query } as any,
        [{ itemId: 'i-1', quantity: 10 }, { itemId: 'i-5', quantity: 200 }],
        [{ itemId: 'i-1', quantity: 10 }, { itemId: 'i-7', quantity: 200 }],
      );
      expect(text).toBe('Lines changed: removed SPI-FG-SPK-005 x200; added SPI-FG-SPK-007 x200');
    });

    it('returns an empty string when nothing changed', async () => {
      await expect(describeLineChanges(undefined, [{ itemId: 'a', quantity: 1 }], [{ itemId: 'a', quantity: 1 }])).resolves.toBe('');
    });
  });
});
