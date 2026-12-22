import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsNumber, IsOptional, IsString, MaxLength, ValidateNested,
} from 'class-validator';
import { IsUUID } from '../../../common/uuid-loose.validator';

/** The value as it was sent. Implicit conversion would turn an empty text into 0 and so clear a level. */
const AsSent = (key: string) => Transform(({ obj }) => obj[key]);

export class BulkStockLevelRowDto {
  @IsString()
  @MaxLength(100)
  itemCode: string;

  /** Leave out to keep the current level. Rules on the value itself are reported per row by the service. */
  @IsOptional()
  @AsSent('minStock')
  @IsNumber()
  minStock?: number | null;

  @IsOptional()
  @AsSent('reorderLevel')
  @IsNumber()
  reorderLevel?: number | null;

  /** The Maximum Stock. */
  @IsOptional()
  @AsSent('targetStock')
  @IsNumber()
  targetStock?: number | null;

  @IsOptional()
  @AsSent('leadTimeDays')
  @IsNumber()
  leadTimeDays?: number | null;

  /** Leave out or send empty to keep the current supplier. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  preferredSupplierCode?: string | null;
}

export class BulkStockLevelsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10000)
  @ValidateNested({ each: true })
  @Type(() => BulkStockLevelRowDto)
  rows: BulkStockLevelRowDto[];

  /** The store whose own levels are edited. Without it the levels apply to every store that holds the item. */
  @IsOptional()
  @IsUUID()
  storeId?: string;

  /** Check the rows and return the result without saving anything. */
  @IsOptional()
  @AsSent('validateOnly')
  @IsBoolean()
  validateOnly?: boolean;
}
