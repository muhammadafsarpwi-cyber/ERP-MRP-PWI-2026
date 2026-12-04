import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  COMPANY_LOGO_MAX_LENGTH,
  COMPANY_LOGO_PATTERN,
  COMPANY_TAX_ID_PATTERN,
} from '../../organization/helpers/company-branding';

export class UpdateWhatsAppSettingsDto {
  @ApiProperty({ description: 'Default country code added to local numbers', example: '92' })
  @IsString()
  @Matches(/^\+?\d{1,4}$/, { message: 'Default country code must be 1 to 4 digits (for example 92).' })
  countryCode: string;

  @ApiProperty({
    description: 'Template key to message text. Only templates that differ from the built-in default need to be sent.',
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  @IsObject()
  templates: Record<string, string>;
}

export class UpdateCompanyProfileDto {
  @ApiProperty({ description: 'Company name printed on documents' })
  @IsString()
  @IsNotEmpty({ message: 'Company name is required.' })
  @MaxLength(255)
  companyName: string;

  @ApiPropertyOptional({ description: 'Billing e-mail address' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== '')
  @IsEmail({}, { message: 'Billing e-mail must be a valid e-mail address.' })
  @MaxLength(100)
  billingEmail?: string | null;

  @ApiPropertyOptional({ description: 'Phone number' })
  @IsOptional()
  @IsString()
  @MaxLength(20, { message: 'Phone number must be 20 characters or fewer.' })
  phone?: string | null;

  @ApiPropertyOptional({ description: 'Registered address' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  address?: string | null;

  @ApiPropertyOptional({ description: 'National Tax Number (NTN)' })
  @IsOptional()
  @IsString()
  @MaxLength(30, { message: 'NTN must be 30 characters or fewer.' })
  @Matches(COMPANY_TAX_ID_PATTERN, { message: 'NTN may contain only letters, digits, spaces and hyphens.' })
  ntn?: string | null;

  @ApiPropertyOptional({ description: 'Sales Tax Registration Number (STRN)' })
  @IsOptional()
  @IsString()
  @MaxLength(30, { message: 'STRN must be 30 characters or fewer.' })
  @Matches(COMPANY_TAX_ID_PATTERN, { message: 'STRN may contain only letters, digits, spaces and hyphens.' })
  strn?: string | null;

  @ApiPropertyOptional({ description: 'Website' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  website?: string | null;

  @ApiPropertyOptional({ description: 'Base currency (ISO 4217)', example: 'PKR' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'Currency must be a 3-letter code such as PKR.' })
  currency?: string;

  @ApiPropertyOptional({ description: 'Fiscal year start (MM-DD)', example: '07-01' })
  @IsOptional()
  @IsString()
  @Matches(/^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/, { message: 'Fiscal year start must be in MM-DD format.' })
  fiscalYearStart?: string;

  @ApiPropertyOptional({ description: 'Time zone', example: 'Asia/Karachi' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  timezone?: string;

  @ApiPropertyOptional({ description: 'Logo: PNG/JPEG/WebP/SVG data URI, URL or site path. null removes the logo.' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== '')
  @IsString()
  @MaxLength(COMPANY_LOGO_MAX_LENGTH, { message: 'Company logo is too large. Please upload an image under 500 KB.' })
  @Matches(COMPANY_LOGO_PATTERN, { message: 'Company logo must be a PNG, JPEG, WebP or SVG image.' })
  logoUrl?: string | null;
}
