import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  IsIn,
  IsArray,
  ValidateNested,
  MaxLength,
  Min,
  IsDateString,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsUUID } from '../../../common/uuid-loose.validator';

export class CreateSalesDeliveryLineDto {
  @ApiPropertyOptional({ description: 'Existing line ID (edit only) so the row is kept instead of re-created' })
  @IsString()
  @IsOptional()
  id?: string;

  @ApiProperty({ description: 'Item ID' })
  @IsUUID()
  @IsNotEmpty()
  itemId: string;

  @ApiPropertyOptional({ description: 'Description' })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiProperty({ description: 'Quantity' })
  @IsNumber()
  @IsNotEmpty()
  @Min(0.0001)
  quantity: number;

  @ApiProperty({ description: 'UOM ID' })
  @IsUUID()
  @IsNotEmpty()
  uomId: string;

  @ApiPropertyOptional({ description: 'Warehouse ID' })
  @IsUUID()
  @IsOptional()
  warehouseId?: string;

  @ApiPropertyOptional({ description: 'Packing style dispatched (required when the SOC item has stock in 2+ styles)' })
  @IsString()
  @IsOptional()
  @MaxLength(150)
  packingStyle?: string;

  @ApiProperty({ description: 'Unit price' })
  @IsNumber()
  @IsNotEmpty()
  unitPrice: number;

  @ApiPropertyOptional({ description: 'Tax amount' })
  @IsNumber()
  @IsOptional()
  taxAmount?: number;

  @ApiPropertyOptional({ description: 'Line total' })
  @IsNumber()
  @IsOptional()
  lineTotal?: number;
}

export class CreateSalesDeliveryDto {
  @ApiPropertyOptional({ description: 'Administrator override edit of a non-draft delivery note: mandatory reason (at least 10 characters)' })
  @IsString()
  @MaxLength(500)
  @IsOptional()
  adminOverrideReason?: string;

  @ApiPropertyOptional({ description: 'Company ID (set from JWT if omitted)' })
  @IsUUID()
  @IsOptional()
  companyId?: string;

  @ApiPropertyOptional({ description: 'Sales Order ID' })
  @IsUUID()
  @IsOptional()
  salesOrderId?: string;

  @ApiPropertyOptional({ description: 'Customer PO #' })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  customerPo?: string;

  @ApiProperty({ description: 'Customer ID' })
  @IsUUID()
  @IsNotEmpty()
  customerId: string;

  @ApiPropertyOptional({ description: 'Delivery date' })
  @IsDateString()
  @IsOptional()
  deliveryDate?: string;

  @ApiPropertyOptional({ description: 'Expected date' })
  @IsDateString()
  @IsOptional()
  expectedDate?: string;

  @ApiPropertyOptional({ description: 'Warehouse ID' })
  @IsUUID()
  @IsOptional()
  warehouseId?: string;

  @ApiPropertyOptional({ description: 'Ship to address' })
  @IsString()
  @IsOptional()
  shipToAddress?: string;

  @ApiPropertyOptional({ description: 'Carrier' })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  carrier?: string;

  @ApiPropertyOptional({ description: 'Tracking number' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  trackingNumber?: string;

  @ApiPropertyOptional({ description: 'Physical Gate Pass Book serial number' })
  @IsString()
  @IsOptional()
  @MaxLength(60)
  gatePassNumber?: string;

  @ApiPropertyOptional({ description: 'Notes' })
  @IsString()
  @IsOptional()
  notes?: string;

  @ApiPropertyOptional({ description: 'Authorized credit policy override flag' })
  @IsOptional()
  creditOverride?: boolean;

  @ApiPropertyOptional({ description: 'Authorized credit policy override audit reason' })
  @IsString()
  @IsOptional()
  creditOverrideReason?: string;

  @ApiPropertyOptional({ description: 'Super Administrator emergency override of the SOC packing check' })
  @IsOptional()
  packingOverride?: boolean;

  @ApiPropertyOptional({ description: 'Reason for the SOC packing check emergency override' })
  @IsString()
  @IsOptional()
  packingOverrideReason?: string;

  @ApiPropertyOptional({ description: 'Delivery lines' })
  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => CreateSalesDeliveryLineDto)
  lines?: CreateSalesDeliveryLineDto[];
}

export class SalesDeliveryFilterDto {
  @ApiPropertyOptional({ description: 'Page number', default: 1 })
  @IsNumber()
  @IsOptional()
  @Type(() => Number)
  page?: number = 1;

  @ApiPropertyOptional({ description: 'Items per page', default: 20 })
  @IsNumber()
  @IsOptional()
  @Type(() => Number)
  limit?: number = 20;

  @ApiPropertyOptional({ description: 'Search term' })
  @IsString()
  @IsOptional()
  search?: string;

  @ApiPropertyOptional({ description: 'Filter by status' })
  @IsString()
  @IsOptional()
  status?: string;

  @ApiPropertyOptional({ description: 'Filter by company ID' })
  @IsUUID()
  @IsOptional()
  companyId?: string;

  @ApiPropertyOptional({ description: 'Sort field' })
  @IsString()
  @IsOptional()
  sortField?: string;

  @ApiPropertyOptional({ description: 'Sort order (ASC or DESC)' })
  @IsString()
  @IsOptional()
  @IsIn(['ASC', 'DESC'])
  sortOrder?: string;
}
