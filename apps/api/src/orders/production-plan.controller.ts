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

async function downloadCatalogImage(url: string): Promise<Buffer> {
  const asset = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!asset.ok || !/^image\/(?:jpeg|png|webp|avif|gif)(?:\s*;|$)/i.test(asset.headers.get('content-type') ?? '') ||
    Number(asset.headers.get('content-length')) > MAX_DESIGN_BYTES || !asset.body) {
    await asset.body?.cancel();
    throw new NotFoundException('Изображение не найдено');
  }
  const reader = asset.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (let block = await reader.read(); !block.done; block = await reader.read()) {
      length += block.value.byteLength;
      if (length > MAX_DESIGN_BYTES) throw new NotFoundException('Изображение не найдено');
      chunks.push(block.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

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
    let source: Buffer | string;
    if (location.kind === 'remote') {
      source = await downloadCatalogImage(location.url).catch(() => {
        throw new NotFoundException('Изображение не найдено');
      });
    } else {
      const path = resolve(uploadsRoot(), location.directory, location.name);
      const file = await lstat(path).catch(() => null);
      if (!file?.isFile() || file.size > MAX_DESIGN_BYTES) throw new NotFoundException('Изображение не найдено');
      source = path;
    }
    const preview = await sharp(source, { limitInputPixels: 24_000_000, animated: false })
      .rotate()
      .resize(2000, 2000, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 88 })
      .toBuffer()
      .catch(() => null);
    if (!preview) throw new NotFoundException('Изображение не найдено');
    return response.type('image/webp').send(preview);
  }
}
