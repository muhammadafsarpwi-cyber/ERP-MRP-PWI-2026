import { Controller, Get, Post, Patch, Delete, Body, Param, Query, HttpCode, HttpStatus, UseGuards, Req, ForbiddenException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { auditActorFromRequest } from '../../../common/utils/activity-log.util';
import { isAdministratorRequest } from '../../../common/utils/admin-override.util';
import { COMPANY_BRANDING_FIELDS } from '../helpers/company-branding';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { ApiTags, ApiOperation, ApiResponse, ApiParam, ApiQuery } from '@nestjs/swagger';
import { CompanyService } from '../services';
import { CreateCompanyDto, UpdateCompanyDto } from '../dto';
import { CompanyStatus } from '../entities';

@ApiTags('companies')
@Controller('companies')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, PermissionGuard)
export class CompanyController {
  constructor(
    private readonly companyService: CompanyService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  @Post()
  @RequirePermission('company.create')
  @ApiOperation({ summary: 'Create a new company' })
  @ApiResponse({ status: 201, description: 'Company created successfully' })
  @ApiResponse({ status: 409, description: 'Company code already exists' })
  async create(@Body() createCompanyDto: CreateCompanyDto) {
    const company = await this.companyService.create(createCompanyDto);
    return { success: true, data: company, message: 'Company created successfully' };
  }

  @Get()
  @RequirePermission('company.view')
  @ApiOperation({ summary: 'Get all companies' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, enum: CompanyStatus })
  async findAll(
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('search') search?: string,
    @Query('status') status?: CompanyStatus,
  ) {
    const result = await this.companyService.findAll({ page: Number(page) || 1, limit: Number(limit) || 20, search, status });
    return { success: true, ...result };
  }

  @Get(':id')
  @RequirePermission('company.view')
  @ApiOperation({ summary: 'Get a company by ID' })
  @ApiParam({ name: 'id', description: 'Company ID' })
  @ApiResponse({ status: 200, description: 'Company found' })
  @ApiResponse({ status: 404, description: 'Company not found' })
  async findOne(@Param('id') id: string) {
    const company = await this.companyService.findOne(id);
    return { success: true, data: company };
  }

  @Patch(':id')
  @RequirePermission('company.update')
  @ApiOperation({ summary: 'Update a company' })
  @ApiParam({ name: 'id', description: 'Company ID' })
  @ApiResponse({ status: 200, description: 'Company updated successfully' })
  @ApiResponse({ status: 404, description: 'Company not found' })
  async update(@Param('id') id: string, @Body() updateCompanyDto: UpdateCompanyDto, @Req() req: any) {
    // Name, logo and tax identifiers appear on every printed document, so only
    // an Administrator / Super Administrator may change them.
    const current = await this.companyService.findOne(id);
    const touchesBranding = COMPANY_BRANDING_FIELDS.some((f) => {
      const next = (updateCompanyDto as any)[f];
      if (next === undefined) return false;
      return String(next ?? '') !== String((current as any)[f] ?? '');
    });
    if (touchesBranding && !(await isAdministratorRequest(req, this.dataSource.manager))) {
      throw new ForbiddenException('Only an Administrator can change the company name, logo, NTN or STRN.');
    }
    const company = await this.companyService.updateWithAudit(id, updateCompanyDto, auditActorFromRequest(req));
    return { success: true, data: company, message: 'Company updated successfully' };
  }

  @Patch(':id/activate')
  @RequirePermission('company.activate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Activate a company' })
  @ApiParam({ name: 'id', description: 'Company ID' })
  @ApiResponse({ status: 200, description: 'Company activated successfully' })
  async activate(@Param('id') id: string) {
    const company = await this.companyService.activate(id);
    return { success: true, data: company, message: 'Company activated successfully' };
  }

  @Patch(':id/deactivate')
  @RequirePermission('company.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate a company' })
  @ApiParam({ name: 'id', description: 'Company ID' })
  @ApiResponse({ status: 200, description: 'Company deactivated successfully' })
  async deactivate(@Param('id') id: string) {
    const company = await this.companyService.deactivate(id);
    return { success: true, data: company, message: 'Company deactivated successfully' };
  }

  @Delete(':id')
  @RequirePermission('company.delete')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a company' })
  @ApiParam({ name: 'id', description: 'Company ID' })
  @ApiResponse({ status: 204, description: 'Company deleted successfully' })
  async remove(@Param('id') id: string) {
    await this.companyService.remove(id);
  }
}
