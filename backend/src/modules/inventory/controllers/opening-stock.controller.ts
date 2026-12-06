import { Controller, Get, Post, Put, Delete, Body, Param, Query, UseGuards, HttpCode, HttpStatus, HttpException, Req, Res } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import type { Response } from 'express';
import { OpeningStockService } from '../services/opening-stock.service';
import { OpeningStockBatchActionDto, PostOpeningStockDto } from '../dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { buildActorContext } from '../../procurement/utils/procurement-actor.util';
import { OpeningStockActorContext } from '../services/opening-stock.service';

const DEFAULT_COMPANY_ID = '7725aa04-a270-4314-9e82-90949cbe7791';

@ApiTags('inventory/opening-stock')
@Controller('inventory/opening-stock')
// H5: rejects an explicit out-of-scope divisionId (query/body/params) and
// denies callers with no division access at all.
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class OpeningStockController {
  constructor(private readonly openingStockService: OpeningStockService) {}

  private resolveCompanyId(req: any, explicitCompanyId?: string): string {
    return (
      explicitCompanyId ||
      req?.erpUser?.defaultCompanyId ||
      req?.erpUser?.companyId ||
      req?.user?.defaultCompanyId ||
      req?.user?.companyId ||
      DEFAULT_COMPANY_ID
    );
  }

  private resolveErpUserId(req: any): string | undefined {
    return req?.erpUser?.id || req?.user?.id;
  }

  /** Administrator / Super Administrator context from the authenticated request only. */
  private async actor(req: any): Promise<OpeningStockActorContext> {
    const ctx = await buildActorContext(req);
    return { ...ctx, userId: this.resolveErpUserId(req) };
  }

  @Get('history')
  @UseGuards(PermissionGuard)
  @RequirePermission('inventory.opening_stock.view')
  @ApiOperation({ summary: 'List opening stock batches (posted & reversed) and their line items' })
  async getHistory(
    @Req() req: any,
    @Query('warehouseId') warehouseId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    const companyId = this.resolveCompanyId(req);
    const data = await this.openingStockService.getHistory(companyId, {
      warehouseId,
      divisionId,
      status,
      search,
    });
    return { success: true, data };
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequirePermission('inventory.opening_stock.create')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Post opening stock balances atomically' })
  async postOpeningStock(@Req() req: any, @Body() dto: PostOpeningStockDto) {
    dto.companyId = this.resolveCompanyId(req, dto.companyId);
    const result = await this.openingStockService.postOpeningStock(dto, this.resolveErpUserId(req));
    return { success: true, data: result, message: `Opening stock posted: ${result.posted} lines` };
  }

  @Post('bulk')
  @UseGuards(PermissionGuard)
  @RequirePermission('inventory.opening_stock.create')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Bulk post opening stock batch atomically from Excel/CSV wizard' })
  async bulkPostOpeningStock(@Req() req: any, @Body() dto: PostOpeningStockDto) {
    dto.companyId = this.resolveCompanyId(req, dto.companyId);
    dto.source = dto.source || 'IMPORT';
    const result = await this.openingStockService.postOpeningStock(dto, this.resolveErpUserId(req));
    return {
      success: true,
      data: result,
      message: `Opening stock batch ${result.referenceNumber} posted: ${result.posted} items`,
    };
  }

  @Post('bulk/progress')
  @UseGuards(PermissionGuard)
  @RequirePermission('inventory.opening_stock.create')
  @ApiOperation({ summary: 'Post opening stock and stream transaction progress as NDJSON' })
  async streamBulkPostOpeningStock(@Req() req: any, @Body() dto: PostOpeningStockDto, @Res() res: Response) {
    dto.companyId = this.resolveCompanyId(req, dto.companyId);
    dto.source = dto.source || 'IMPORT';
    res.status(HttpStatus.OK).set({
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    const send = (event: object) => {
      if (!res.destroyed) res.write(`${JSON.stringify(event)}\n`);
    };
    try {
      const data = await this.openingStockService.postOpeningStock(dto, this.resolveErpUserId(req), (phase) => {
        send({ type: 'progress', phase });
      });
      const { lines, ...summary } = data;
      send({ type: 'complete', data: summary });
    } catch (error) {
      const response = error instanceof HttpException ? error.getResponse() : null;
      const message = typeof response === 'object' && response && 'message' in response
        ? response.message
        : response || 'Opening stock could not be posted.';
      send({ type: 'error', message });
    } finally {
      if (!res.destroyed) res.end();
    }
  }

  @Post('batches/:referenceNumber/reverse')
  @UseGuards(PermissionGuard)
  @RequirePermission('inventory.opening_stock.reverse')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Undo / reverse an opening stock batch safely (prevents negative stock)' })
  async reverseBatch(
    @Req() req: any,
    @Param('referenceNumber') referenceNumber: string,
    @Query('warehouseId') warehouseIdQuery?: string,
    @Body() body?: OpeningStockBatchActionDto,
  ) {
    const companyId = this.resolveCompanyId(req);
    const data = await this.openingStockService.reverseBatch(
      companyId,
      decodeURIComponent(referenceNumber),
      body?.warehouseId || warehouseIdQuery,
      this.resolveErpUserId(req),
      await this.actor(req),
      body?.reason,
    );
    return { success: true, data, message: `Opening stock batch ${data.referenceNumber} reversed safely` };
  }

  @Post('batches/:referenceNumber/restore')
  @UseGuards(PermissionGuard)
  @RequirePermission('inventory.opening_stock.reverse')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Restore / re-post a previously reversed opening stock batch' })
  async restoreBatch(
    @Req() req: any,
    @Param('referenceNumber') referenceNumber: string,
    @Query('warehouseId') warehouseIdQuery?: string,
    @Body() body?: OpeningStockBatchActionDto,
  ) {
    const companyId = this.resolveCompanyId(req);
    const data = await this.openingStockService.restoreBatch(
      companyId,
      decodeURIComponent(referenceNumber),
      body?.warehouseId || warehouseIdQuery,
      this.resolveErpUserId(req),
      await this.actor(req),
      body?.reason,
    );
    return { success: true, data, message: `Opening stock batch ${data.referenceNumber} restored and posted` };
  }

  @Put('lines/:ledgerId')
  @UseGuards(PermissionGuard)
  @RequirePermission('inventory.opening_stock.update')
  @ApiOperation({ summary: 'Update a posted opening stock line quantity/notes and sync inventory balance' })
  async updateLine(
    @Req() req: any,
    @Param('ledgerId') ledgerId: string,
    @Body() body: { quantity: number; unitCost?: number; notes?: string; reason?: string },
  ) {
    const companyId = this.resolveCompanyId(req);
    const data = await this.openingStockService.updateLine(companyId, ledgerId, body, await this.actor(req));
    return { success: true, data, message: 'Opening stock line updated and stock balance synced' };
  }

  @Delete('lines/:ledgerId')
  @UseGuards(PermissionGuard)
  @RequirePermission('inventory.opening_stock.delete')
  @ApiOperation({ summary: 'Reverse and delete a posted opening stock line' })
  async deleteLine(@Req() req: any, @Param('ledgerId') ledgerId: string, @Query('reason') reason?: string) {
    const companyId = this.resolveCompanyId(req);
    const data = await this.openingStockService.deleteLine(companyId, ledgerId, await this.actor(req), reason);
    return { success: true, data, message: 'Opening stock line reversed and deleted' };
  }

  @Delete('batches/:referenceNumber')
  @UseGuards(PermissionGuard)
  @RequirePermission('inventory.opening_stock.delete')
  @ApiOperation({ summary: 'Delete an opening stock batch and roll back its net stock' })
  async deleteBatch(
    @Req() req: any,
    @Param('referenceNumber') referenceNumber: string,
    @Query('reason') reason?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('batchId') batchId?: string,
  ) {
    const companyId = this.resolveCompanyId(req);
    const data = await this.openingStockService.deleteBatch(
      companyId,
      referenceNumber,
      await this.actor(req),
      reason,
      warehouseId,
      batchId,
    );
    return { success: true, data, message: 'Opening stock batch deleted' };
  }
}
