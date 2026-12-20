import { BadRequestException } from '@nestjs/common';
import { isLooseUuid } from '../../../common/uuid-loose.validator';

/** Copy a submitted division / target warehouse onto an RFQ or quotation. Null clears it; undefined leaves it unchanged. */
export function applySourcingTarget(
  target: { divisionId?: string | null; warehouseId?: string | null },
  dto: { divisionId?: string | null; warehouseId?: string | null },
): void {
  for (const field of ['divisionId', 'warehouseId'] as const) {
    const value = dto[field];
    if (value === undefined) continue;
    if (value && !isLooseUuid(value)) throw new BadRequestException(`${field} must be a UUID`);
    target[field] = value || null;
  }
}
