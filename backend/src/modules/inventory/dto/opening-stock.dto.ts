import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  IsArray,
  ValidateNested,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsUUID } from '../../../common/uuid-loose.validator';

export class OpeningStockLineDto {
  @ApiProperty({ description: 'Item ID' })
  @IsUUID()
  @IsNotEmpty()
  itemId: string;

  @ApiPropertyOptional({ description: 'Warehouse location ID' })
  @IsUUID()
  @IsOptional()
  locationId?: string;

  @ApiPropertyOptional({ description: 'Batch ID' })
  @IsUUID()
  @IsOptional()
  batchId?: string;

  @ApiProperty({ description: 'Unit of measure ID' })
  @IsUUID()
  @IsNotEmpty()
  uomId: string;

  @ApiProperty({ description: 'Opening quantity' })
  @IsNumber()
  @IsNotEmpty()
  @Min(0.0001)
  quantity: number;

  @ApiPropertyOptional({ description: 'Unit cost' })
  @IsNumber()
  @IsOptional()
  unitCost?: number;

  @ApiPropertyOptional({ description: 'Batch number (creates batch if batch_tracked)' })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  batchNumber?: string;

  @ApiPropertyOptional({ description: 'Serial number (for serial-tracked items)' })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  serialNumber?: string;

  @ApiPropertyOptional({ description: 'Notes' })
  @IsString()
  @IsOptional()
  notes?: string;
}

export class PostOpeningStockDto {
  @ApiPropertyOptional({ description: 'Company ID (optional, defaults to authenticated company)' })
  @IsUUID()
  @IsOptional()
  companyId?: string;

  @ApiProperty({ description: 'Warehouse ID' })
  @IsUUID()
  @IsNotEmpty()
  warehouseId: string;

  @ApiProperty({ description: 'Opening stock reference number' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  referenceNumber: string;

  @ApiPropertyOptional({ description: 'Transaction date (defaults to now)' })
  @IsOptional()
  transactionDate?: Date;

  @ApiPropertyOptional({ description: 'Entry source (MANUAL or IMPORT)' })
  @IsString()
  @IsOptional()
  @MaxLength(30)
  source?: string;

  @ApiPropertyOptional({ description: 'Batch notes' })
  @IsString()
  @IsOptional()
  notes?: string;

  @ApiProperty({ description: 'Opening stock lines', type: [OpeningStockLineDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OpeningStockLineDto)
  @IsNotEmpty()
  lines: OpeningStockLineDto[];
}

export class OpeningStockBatchActionDto {
  @ApiPropertyOptional({ description: 'Warehouse ID to disambiguate batch reference' })
  @IsUUID()
  @IsOptional()
  warehouseId?: string;

  @ApiPropertyOptional({ description: 'Mandatory Administrator reason, stored in the audit trail' })
  @IsString()
  @IsOptional()
  @MaxLength(500)
  reason?: string;
}
