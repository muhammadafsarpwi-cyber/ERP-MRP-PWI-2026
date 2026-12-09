import { ForbiddenException } from '@nestjs/common';

/**
 * Segregation of duties for HR approvals: nobody may approve a request they
 * submitted themselves, or one raised for their own employee record.
 *
 * `erp_users.employee_id` holds the linked employee's CODE (the same
 * convention the self-service resolvers use); the employee UUID is also
 * accepted for safety.
 */
export function assertNotSelfApproval(
  approver: { id: string; employeeId?: string | null },
  request: { submittedBy?: string | null; employeeId?: string | null; employeeCode?: string | null },
  subject: string,
): void {
  const submittedBySelf = Boolean(request.submittedBy) && request.submittedBy === approver.id;
  const linked = approver.employeeId ? String(approver.employeeId).trim() : '';
  const ownEmployee = linked !== '' && (linked === request.employeeCode || linked === request.employeeId);
  if (submittedBySelf || ownEmployee) {
    throw new ForbiddenException(`You cannot approve your own ${subject}. Another approver must decide it.`);
  }
}
