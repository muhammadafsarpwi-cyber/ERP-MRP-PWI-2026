import { BadRequestException, ConflictException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';

/** Explain a database rejection to the user. Returns null for errors that are not a known data or schema problem. */
export function describeDbError(err: unknown, action: string): HttpException | null {
  if (!(err instanceof QueryFailedError)) return null;
  const { code = '', column, constraint } = (err.driverError || {}) as { code?: string; column?: string; constraint?: string };
  const field = (column || '').replace(/_id$/, '').replace(/_/g, ' ');
  if (code === '23505') return new ConflictException(`${action}: the document number was just used. Try again.`);
  if (code === '23502') return new BadRequestException(`${action}: ${field || 'a required field'} is missing.`);
  if (code === '23503') return new BadRequestException(`${action}: a linked record no longer exists (${constraint || 'unknown link'}).`);
  if (code === '23514') return new BadRequestException(`${action}: the database does not allow this value (${constraint || 'unknown rule'}).`);
  if (code.startsWith('22')) return new BadRequestException(`${action}: a date, number or ID is not valid.`);
  if (code === '42703' || code === '42P01') {
    return new ServiceUnavailableException(`${action}: the database is missing a recent update. Ask an administrator to restart the server.`);
  }
  return null;
}
