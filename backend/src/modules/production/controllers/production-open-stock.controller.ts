import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Query,
  Req,
  UseGuards,
  BadRequestException,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery, ApiBearerAuth } from '@nestjs/swagger';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard, divisionFilterFromRequest } from '../../auth/guards/division-scope.guard';
import { auditActorFromRequest } from '../../../common/utils/activity-log.util';
import { ProductionOpenStockService } from '../services/production-open-stock.service';
import {
  PostProductionOpenStockDto,
  PostProductionStockAdjustmentDto,
} from '../dto/production-open-stock.dto';

@ApiTags('production/open-stock')
@Controller('production/open-stock')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class ProductionOpenStockController {
  constructor(private readonly openStockService: ProductionOpenStockService) {}

  private getCompanyId(req: any): string {
    const companyId =
      req.headers?.['x-company-id'] ||
      req.query?.companyId ||
      req.erpUser?.defaultCompanyId ||
      req.orgScopes?.[0]?.companyId ||
      req.user?.defaultCompanyId;

    if (!companyId) {
      throw new BadRequestException('No company scope found. Set a default company or assign an org scope.');
    }
    return companyId;
  }

  private divisions(req: any): string[] | undefined {
    return divisionFilterFromRequest(req.allowedDivisionIds);
  }

  @Get('items')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.view')
  @ApiOperation({ summary: 'Get production items for open stock with real-time balance annotations' })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'itemType', required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'warehouseId', required: false })
  async getItems(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('itemType') itemType?: string,
    @Query('search') search?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('onlyInWarehouse') onlyInWarehouse?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.openStockService.getProductionItems(companyId, {
      divisionId,
      departmentId,
      itemType,
      search,
      warehouseId,
      allowedDivisionIds: this.divisions(req),
      onlyInWarehouse: onlyInWarehouse === 'true' || onlyInWarehouse === '1',
    });
    return { success: true, data, total: data.length };
  }

  @Get('balance')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.view')
  @ApiOperation({ summary: 'Live book stock for one item in one warehouse' })
  @ApiQuery({ name: 'itemId', required: true })
  @ApiQuery({ name: 'warehouseId', required: true })
  async getLiveBalance(
    @Req() req: any,
    @Query('itemId', new ParseUUIDPipe()) itemId: string,
    @Query('warehouseId', new ParseUUIDPipe()) warehouseId: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.openStockService.getLiveItemBalance(companyId, itemId, warehouseId);
    return { success: true, data };
  }

  @Get('warehouses')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.view')
  @ApiOperation({ summary: 'Get production-relevant warehouses (shop floor & raw material/WIP)' })
  @ApiQuery({ name: 'divisionId', required: false })
  async getWarehouses(@Req() req: any, @Query('divisionId') divisionId?: string) {
    const companyId = this.getCompanyId(req);
    const data = await this.openStockService.getProductionWarehouses(companyId, {
      divisionId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Post Production Item Open Stock lines and update inventory balances' })
  async postOpeningStock(@Req() req: any, @Body() dto: PostProductionOpenStockDto) {
    try {
      const companyId = this.getCompanyId(req);
      const userId = req.erpUser?.id || req.user?.id;
      const result = await this.openStockService.postOpeningStock(companyId, dto, userId);
      return {
        success: true,
        data: result,
        message: `Production Item Open Stock posted successfully (${result.posted} items)`,
      };
    } catch (err: any) {
      console.error('[ProductionOpenStockController] postOpeningStock ERROR:', err);
      throw err;
    }
  }

  @Post('adjust')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Post Production Stock Adjustment (Surplus & Shortage)' })
  async postAdjustment(@Req() req: any, @Body() dto: PostProductionStockAdjustmentDto) {
    try {
      const companyId = this.getCompanyId(req);
      const userId = req.erpUser?.id || req.user?.id;
      const result = await this.openStockService.postStockAdjustment(companyId, dto, userId);
      return {
        success: true,
        data: result,
        message: `Production Stock Adjustment posted successfully (${result.adjusted} items)`,
      };
    } catch (err: any) {
      console.error('[ProductionOpenStockController] postAdjustment ERROR:', err);
      throw err;
    }
  }

  @Get('stats')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.view')
  @ApiOperation({ summary: 'Analytics for Production Open Stock and Stock Adjustments (for charts)' })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'warehouseId', required: false })
  async getStats(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('warehouseId') warehouseId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.openStockService.getStats(companyId, {
      divisionId,
      warehouseId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('matrix')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.view')
  @ApiOperation({ summary: 'Department Stock Breakdown & Hierarchy Matrix (Tab 5)' })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'search', required: false })
  async getDepartmentStockMatrix(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('search') search?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.openStockService.getDepartmentStockMatrix(companyId, {
      divisionId,
      search,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('reconcile')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.view')
  @ApiOperation({
    summary:
      'Compare SYSTEM BOOK STOCK (inventory_balances) against the stock_ledger it is supposed to summarise',
    description:
      'REPORT-ONLY by default. Pass apply=APPLY to write the correction — deliberately ' +
      'unambiguous, so a stray ?apply=true cannot move a balance. Blindly reconciling in ' +
      'either direction is unsafe: the two sides are currently wrong by different amounts, ' +
      'and forcing one to match the other would push several warehouses negative.',
  })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'warehouseId', required: false })
  @ApiQuery({ name: 'itemId', required: false })
  @ApiQuery({ name: 'minAbsDrift', required: false, description: 'Ignore drift below this magnitude (default 0.0001)' })
  @ApiQuery({ name: 'apply', required: false, description: 'Literal "APPLY" to write corrections. Omit to report only.' })
  async reconcile(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('itemId') itemId?: string,
    @Query('minAbsDrift') minAbsDrift?: string,
    @Query('apply') apply?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.openStockService.reconcileBalances(companyId, {
      divisionId,
      warehouseId,
      itemId,
      minAbsDrift: minAbsDrift === undefined ? undefined : Number(minAbsDrift),
      apply,
      allowedDivisionIds: this.divisions(req),
    });
    return {
      success: true,
      data,
      message: data.applied
        ? `Applied reconciliation to ${data.driftPairs} item/warehouse pair(s).`
        : `${data.driftPairs} item/warehouse pair(s) show drift between the ledger and the balance. Report only — nothing was written.`,
    };
  }

  @Get('history')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.view')
  @ApiOperation({ summary: 'History of Production Open Stock and Stock Adjustment transactions' })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'warehouseId', required: false })
  @ApiQuery({ name: 'transactionType', required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async getHistory(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('transactionType') transactionType?: string,
    @Query('search') search?: string,
    @Query('packingSocNo') packingSocNo?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.openStockService.getHistory(companyId, {
      divisionId,
      departmentId,
      warehouseId,
      transactionType,
      search,
      packingSocNo,
      page,
      limit,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, ...data };
  }

  @Post('history/:id/reverse')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.delete', 'manufacturing.open_stock.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reverse/cancel a posted production opening stock or adjustment' })
  async reverseTransaction(@Req() req: any, @Param('id') id: string) {
    const companyId = this.getCompanyId(req);
    const userId = req.erpUser?.id || req.user?.id;
    return await this.openStockService.reverseTransaction(companyId, id, userId);
  }

  @Delete('history/:id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Permanently delete a posted production opening stock or adjustment and revert stock balance' })
  async deleteTransaction(@Req() req: any, @Param('id') id: string) {
    const companyId = this.getCompanyId(req);
    const userId = req.erpUser?.id || req.user?.id;
    return await this.openStockService.deleteTransaction(companyId, id, userId);
  }

  @Patch('history/:id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update customer/SOC allocation notes on an opening stock or adjustment ledger entry' })
  async patchHistoryNotes(
    @Req() req: any,
    @Param('id') id: string,
    @Body('notes') notes: string,
  ) {
    const companyId = this.getCompanyId(req);
    return await this.openStockService.updateNotes(companyId, id, notes);
  }

  @Put('history/:id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update customer/SOC allocation notes on an opening stock or adjustment ledger entry' })
  async putHistoryNotes(
    @Req() req: any,
    @Param('id') id: string,
    @Body('notes') notes: string,
  ) {
    const companyId = this.getCompanyId(req);
    return await this.openStockService.updateNotes(companyId, id, notes);
  }

  @Post('allocate-safety-stock')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.open_stock.create', 'manufacturing.open_stock.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Allocate/Shift stock from Safety Stock to Customer Order with clean partial split support' })
  async allocateSafetyStock(
    @Req() req: any,
    @Body() dto: {
      sourceId: string;
      isOpeningStock: boolean;
      shiftCartons: number;
      totalCartons: number;
      targetCustomer: string;
      targetSoc: string;
      shiftDate: string;
      packagingStyle?: string;
    },
  ) {
    const companyId = this.getCompanyId(req);
    const userId = req.erpUser?.id || req.user?.id;
    return await this.openStockService.allocateSafetyStock(companyId, {
      ...dto,
      userId,
    }, divisionFilterFromRequest(req.allowedDivisionIds));
  }

  @Patch('packing/:id/reassign-soc')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.update', 'manufacturing.packing.update')
  async reassignPackingSoc(
    @Req() req: any, @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: { targetSoc: string; expectedSoc: string; reason: string },
  ) {
    return this.openStockService.reassignPackingSoc(this.getCompanyId(req), id, dto,
      auditActorFromRequest(req), divisionFilterFromRequest(req.allowedDivisionIds));
  }
}

