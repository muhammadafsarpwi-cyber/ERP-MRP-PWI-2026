import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min,
  ValidateIf, ValidateNested,
} from 'class-validator';
import { IsUUID } from '../../../common/uuid-loose.validator';

/** Filter value for "no preferred supplier" / "no linked customer". */
export const UNLINKED = 'NONE';

export class ReorderWorkbenchQueryDto {
  @IsOptional()
  @IsUUID()
  divisionId?: string;

  @IsOptional()
  @IsUUID()
  storeId?: string;

  /** A supplier id, or NONE for items open to quotation. */
  @IsOptional()
  @ValidateIf((_, value) => value !== UNLINKED)
  @IsUUID()
  supplierId?: string;

  /** A customer id, or NONE for general items. */
  @IsOptional()
  @ValidateIf((_, value) => value !== UNLINKED)
  @IsUUID()
  customerId?: string;
}

export class UpdateItemLinksDto {
  /** null clears the link; leave out to keep it. */
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUUID()
  preferredSupplierId?: string | null;

  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUUID()
  linkedCustomerId?: string | null;

  /** Whole days from ordering to delivery. 0 means not set; leave out to keep it. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3650)
  leadTimeDays?: number;
}

export class ReorderRequisitionLineDto {
  @IsUUID()
  storeId: string;

  @IsUUID()
  itemId: string;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  @Max(9_999_999_999)
  quantity: number;

  /** Suggested supplier for this order. Leave out to open the line for quotation. */
  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /** The user saw that this item is already requested or on order and still wants it. */
  @IsOptional()
  @IsBoolean()
  acknowledgeOpenOrders?: boolean;
}

export class CreateReorderRequisitionsDto {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Required date must be a date (YYYY-MM-DD).' })
  requiredDate: string;

  @IsIn(['STANDARD', 'URGENT'])
  requestType: 'STANDARD' | 'URGENT';

  /** true sends the requisition for approval, otherwise it stays a draft. */
  @IsOptional()
  @IsBoolean()
  submit?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ReorderRequisitionLineDto)
  lines: ReorderRequisitionLineDto[];
}
