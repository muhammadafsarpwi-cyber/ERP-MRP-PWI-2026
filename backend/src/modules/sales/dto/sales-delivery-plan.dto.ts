import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class SalesDeliveryPlanItemDto {
  @IsOptional()
  @IsUUID()
  itemId?: string | null;

  @IsString()
  @MaxLength(255)
  itemName: string;

  @IsNumber()
  @Min(0)
  quantity: number;

  @IsIn(['GRS', 'M'])
  uom: 'GRS' | 'M';

  @IsOptional()
  @IsNumber()
  @Min(0)
  packSize?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  packCount?: number | null;

  @IsOptional()
  @IsBoolean()
  packCountManual?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0)
  weightKg?: number | null;

  @IsOptional()
  @IsBoolean()
  weightManual?: boolean;
}

export class SalesDeliveryPlanDropDto {
  @IsDateString()
  deliveryDate: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => SalesDeliveryPlanItemDto)
  items: SalesDeliveryPlanItemDto[];
}

export class SaveSalesDeliveryPlanDto {
  @IsUUID()
  customerId: string;

  @IsIn(['SPI', 'CCD'])
  divisionCode: 'SPI' | 'CCD';

  @IsOptional()
  @IsUUID()
  divisionId?: string | null;

  @IsString()
  @MaxLength(200)
  title: string;

  @IsDateString()
  planMonth: string;

  @IsOptional()
  @IsUUID()
  salesOrderId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(31)
  @ValidateNested({ each: true })
  @Type(() => SalesDeliveryPlanDropDto)
  drops: SalesDeliveryPlanDropDto[];
}
