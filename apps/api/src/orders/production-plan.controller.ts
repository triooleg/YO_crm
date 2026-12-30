import { Controller, Get, Injectable, NotFoundException, Param, Res, UseGuards } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import type { Response } from 'express';
import { lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { Roles } from '../auth/roles.decorator';
import { ProductionPlanAccessGuard } from './production-plan-access';
import { uploadsRoot } from '../uploads';
import { ProductionPlanService } from './production-plan.service';

const MAX_DESIGN_BYTES = 15 * 1024 * 1024;

@Injectable()
class ProductionPlanNoStore implements CanActivate {
  canActivate(context: ExecutionContext) {
    context.switchToHttp().getResponse<Response>().setHeader('Cache-Control', 'private, no-store');
    return true;
  }
}

@Controller('production-plan')
@UseGuards(ProductionPlanNoStore, ProductionPlanAccessGuard)
@Roles('OWNER', 'ADMIN', 'MANAGER', 'PRODUCTION', 'VIEWER')
export class ProductionPlanController {
  constructor(private readonly plan: ProductionPlanService) {}

  @Get()
  list() {
    return this.plan.list();
  }

  @Get(':orderId/images/:kind/:designId')
  async image(@Param('orderId') orderId: string, @Param('kind') kind: string, @Param('designId') designId: string, @Res() response: Response) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    const location = await this.plan.image(orderId, kind, designId);
    const path = resolve(uploadsRoot(), location.directory, location.name);
    const file = await lstat(path).catch(() => null);
    if (!file?.isFile() || file.size > MAX_DESIGN_BYTES) throw new NotFoundException('Изображение не найдено');
    const preview = await sharp(path, { limitInputPixels: 24_000_000, animated: false })
      .rotate()
      .resize(2000, 2000, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 88 })
      .toBuffer()
      .catch(() => null);
    if (!preview) throw new NotFoundException('Изображение не найдено');
    return response.type('image/webp').send(preview);
  }
}
