import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { assertDivisionInScope } from '../../../common/division-scope.util';
import { ProductionBatchContextQueryDto, SaveShiftCrewDto } from '../dto';
import { loadShiftCrews, SHIFT_CREW_SCHEMA_SQL, ShiftCrew, ShiftCrewMember, shiftSlotKey } from './shift-crew.util';

interface CrewCaller { companyId: string; userId?: string; allowedDivisionIds?: string[] }

/** The crew of a department's shift. It belongs to the shift, so every machine of it shares one record. */
@Injectable()
export class ShiftCrewService implements OnModuleInit {
  private readonly logger = new Logger(ShiftCrewService.name);
  private schemaReady: Promise<void> | null = null;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async onModuleInit(): Promise<void> {
    await this.ensureReady().catch(() => undefined); // logged below; the first request retries
  }

  private ensureReady(): Promise<void> {
    this.schemaReady ??= (async () => {
      const [{ found }] = await this.dataSource.query(`SELECT to_regclass('public.production_shift_crews') IS NOT NULL AS found`);
      if (!found) await this.dataSource.query(SHIFT_CREW_SCHEMA_SQL);
    })().catch((err) => {
      this.schemaReady = null;
      this.logger.error(`Shift crew table could not be verified: ${err}`);
      throw new ServiceUnavailableException('Shift crews are not ready yet. Try again in a moment.');
    });
    return this.schemaReady;
  }

  /** The saved crew, or null when none was recorded for this shift. */
  async find(query: ProductionBatchContextQueryDto, caller: CrewCaller): Promise<ShiftCrew | null> {
    await this.ensureReady();
    await this.assertShift(query, caller);
    const slot = { departmentId: query.departmentId, shiftId: query.shiftId, date: query.entryDate };
    return (await loadShiftCrews(this.dataSource, caller.companyId, [slot])).get(shiftSlotKey(slot)) ?? null;
  }

  async save(dto: SaveShiftCrewDto, caller: CrewCaller): Promise<ShiftCrew | null> {
    await this.assertShift(dto, caller);
    const operators = await this.membersOf(caller.companyId, dto.crewOperatorIds);
    await this.write(this.dataSource, dto, operators, dto.overtimeHours, caller);
    return operators.length ? { operators, count: operators.length, overtimeHours: dto.overtimeHours } : null;
  }

  /** Employees behind the picked ids, in the picked order. Also makes the table ready for `write`. */
  async membersOf(companyId: string, ids: string[]): Promise<ShiftCrewMember[]> {
    await this.ensureReady();
    const wanted = [...new Set(ids.map((id) => id.toLowerCase()))];
    if (!wanted.length) return [];
    const rows: ShiftCrewMember[] = await this.dataSource.query(
      `SELECT e.id::text AS id, e.employee_code AS code,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', TRIM(e.first_name), TRIM(e.last_name))), ''), e.employee_code) AS name
         FROM hr_employees e WHERE e.company_id = $1 AND e.id = ANY($2::uuid[])`,
      [companyId, wanted],
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    return wanted.map((id) => {
      const member = byId.get(id);
      if (!member) throw new BadRequestException('A selected crew member is no longer in the employee list. Reload the sheet and pick the crew again.');
      return { id: member.id, name: member.name, code: member.code };
    });
  }

  /** Replaces the shift's crew. An empty crew stays on record as "none". */
  async write(
    runner: Pick<EntityManager, 'query'>, shift: ProductionBatchContextQueryDto, operators: ShiftCrewMember[], overtimeHours: number, caller: CrewCaller,
  ): Promise<void> {
    await runner.query(
      `INSERT INTO production_shift_crews
         (company_id, department_id, shift_id, entry_date, crew_operators, crew_count, overtime_hours, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $8)
       ON CONFLICT (company_id, department_id, shift_id, entry_date) DO UPDATE
         SET crew_operators = EXCLUDED.crew_operators, crew_count = EXCLUDED.crew_count,
             overtime_hours = EXCLUDED.overtime_hours, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [
        caller.companyId, shift.departmentId, shift.shiftId, shift.entryDate.slice(0, 10),
        JSON.stringify(operators), operators.length, overtimeHours, caller.userId ?? null,
      ],
    );
  }

  private async assertShift(query: ProductionBatchContextQueryDto, { companyId, allowedDivisionIds }: CrewCaller): Promise<void> {
    const [[department], [shift]] = await Promise.all([
      this.dataSource.query('SELECT division_id FROM departments WHERE id = $1 AND company_id = $2', [query.departmentId, companyId]),
      this.dataSource.query('SELECT id FROM shifts WHERE id = $1 AND company_id = $2', [query.shiftId, companyId]),
    ]);
    if (!department) throw new NotFoundException('Department not found.');
    assertDivisionInScope(department.division_id, allowedDivisionIds);
    if (!shift) throw new NotFoundException('Shift not found.');
  }
}
