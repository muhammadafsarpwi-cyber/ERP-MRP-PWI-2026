import { BadRequestException, Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { DOCUMENT_TYPES, DocumentType, previewDocumentNumber } from '../utils/document-number.util';

@ApiTags('procurement/document-numbers')
@Controller('procurement/document-numbers')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class DocumentNumberController {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  @Get('next')
  @UseGuards(PermissionGuard)
  @RequirePermission(
    'procurement.requisition.create', 'procurement.rfq.create', 'procurement.quotation.create', 'procurement.order.create',
    'procurement.receipt.create', 'store.receive.create', 'procurement.return.create', 'procurement.invoice.create',
  )
  @ApiOperation({ summary: 'Next number shown in a new document form (<PREFIX>-<DIV>-YYYYMMDD-NNNN)' })
  async next(
    @Req() req: any,
    @Query('type') type?: string,
    @Query('divisionId') divisionId?: string,
    @Query('date') date?: string,
    @Query('companyId') companyId?: string,
  ) {
    if (!DOCUMENT_TYPES.includes(type as DocumentType)) throw new BadRequestException('Unknown document type.');
    const number = await previewDocumentNumber(this.dataSource, {
      type: type as DocumentType, companyId: resolveScopedCompanyId(req, companyId), divisionId, date,
    });
    return { success: true, data: { number } };
  }
}
