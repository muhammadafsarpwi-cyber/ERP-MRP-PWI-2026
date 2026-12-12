import { ArrayMaxSize, IsArray, IsNotEmptyObject, IsObject, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';

export class PasskeyRegisterVerifyDto {
  @ApiProperty({ description: 'Result of navigator.credentials.create(), JSON encoded', type: Object })
  @IsObject()
  @IsNotEmptyObject()
  credential: RegistrationResponseJSON;

  @ApiPropertyOptional({ description: 'Device name shown in the device list', example: 'Production Shift Mobile' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  deviceLabel?: string;
}

export class PasskeyLoginOptionsDto {
  @ApiPropertyOptional({ description: 'ERP user selected on a shared device' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ description: 'Credentials this device holds for that user', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(1400, { each: true })
  credentialIds?: string[];
}

export class PasskeyLoginVerifyDto {
  @ApiProperty({ description: 'Result of navigator.credentials.get(), JSON encoded', type: Object })
  @IsObject()
  @IsNotEmptyObject()
  credential: AuthenticationResponseJSON;
}
