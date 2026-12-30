import {
  Controller, Header, HttpCode, HttpException, Injectable, Post, Req, Res,
  ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { json } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import * as argon2 from 'argon2';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { enforceAuthRateLimit } from '../auth/auth-rate-limit';
import { RolesGuard } from '../auth/roles.guard';
import { SessionGuard } from '../auth/session.guard';

const planPath = '/api/production-plan';
const imagePath = /^\/api\/production-plan\/[^/]+\/images\/(?:order|item|file)\/[^/]+$/;
const cookieName = 'yoleotard_production_plan_access';
const cacheControl = 'private, no-store';
const daySeconds = 24 * 60 * 60;
const lifetimeSeconds = 30 * daySeconds;
const renewalWindowSeconds = 7 * daySeconds;
const maxPasswordBytes = 1280;
const maxConfigBytes = 8192;
const base64Url32 = /^[A-Za-z0-9_-]{43}$/;
const tokenPattern = /^([1-9]\d{0,11})\.([A-Za-z0-9_-]{43})$/;
const parseAccessJson = json({ limit: '8kb', inflate: false });

/** Mount on the access endpoint before the API-wide body parsers. */
export const productionPlanAccessBodyParser: RequestHandler = (request, response, next) => {
  if (request.method !== 'POST') return next();
  response.setHeader('Cache-Control', cacheControl);
  if (!request.is('application/json')) {
    response.status(401).json({ statusCode: 401, message: 'Unauthorized' });
    return;
  }
  parseAccessJson(request, response, (error?: { status?: number }) => {
    if (!error) return next();
    const status = error.status === 413 ? 413 : 400;
    response.status(status).json({ statusCode: status, message: 'Не удалось обработать запрос входа' });
  });
};

type AccessConfig = {
  inviteDigest: Buffer;
  passwordHash: string;
  signingKey: Buffer;
};

function decodeBase64Url32(value: unknown): Buffer | null {
  if (typeof value !== 'string' || !base64Url32.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.length === 32 && bytes.toString('base64url') === value ? bytes : null;
}

function validPasswordHash(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^\$argon2id\$v=19\$m=(\d{1,6}),t=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{22,86})\$([A-Za-z0-9+/]{22,86})$/.exec(value);
  if (!match) return false;
  const [, memory, time, parallelism, salt, digest] = match;
  // Read-only config still has to bound the memory and work of each verification.
  return Number(memory) >= 19456 && Number(memory) <= 131072
    && Number(time) >= 2 && Number(time) <= 6
    && Number(parallelism) >= 1 && Number(parallelism) <= 4
    && [salt!, digest!].every(part => Buffer.from(part, 'base64').toString('base64').replace(/=+$/, '') === part);
}

function loadConfig(): AccessConfig | null {
  const path = process.env.PRODUCTION_PLAN_ACCESS_FILE;
  if (!path) return null;
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stats = fstatSync(fd);
      if (!stats.isFile() || stats.size < 1 || stats.size > maxConfigBytes) return null;
      const buffer = Buffer.alloc(stats.size + 1);
      const length = readSync(fd, buffer);
      if (length !== stats.size) return null;
      const { inviteSha256, passwordHash, signingKey } = JSON.parse(buffer.toString('utf8', 0, length));
      const key = decodeBase64Url32(signingKey);
      if (!key || typeof inviteSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(inviteSha256)
        || !validPasswordHash(passwordHash)) return null;
      return { inviteDigest: Buffer.from(inviteSha256, 'hex'), passwordHash, signingKey: key };
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

function sign(config: AccessConfig, expires: string): Buffer {
  return createHmac('sha256', config.signingKey)
    .update('yoleotard-crm:production-plan:team-access:v1\0')
    .update(config.inviteDigest)
    .update(config.passwordHash)
    .update('\0')
    .update(expires, 'ascii')
    .digest();
}

function createToken(config: AccessConfig, now: number): string {
  const expires = String(now + lifetimeSeconds);
  return expires + '.' + sign(config, expires).toString('base64url');
}

function setAccessCookie(response: Response, token: string): void {
  response.cookie(cookieName, token, {
    secure: true,
    httpOnly: true,
    sameSite: 'strict',
    path: planPath,
    maxAge: lifetimeSeconds * 1000,
  });
}

@Injectable()
export class ProductionPlanAccessService {
  private readonly config = loadConfig();

  async issue(body: unknown, ip: string | undefined): Promise<string> {
    const config = this.config;
    if (!config || !body || typeof body !== 'object') throw new UnauthorizedException();
    const { invite, password } = body as { invite?: unknown; password?: unknown };
    if (typeof invite !== 'string' || !decodeBase64Url32(invite)
      || typeof password !== 'string' || password.length === 0
      || password.length > maxPasswordBytes || Buffer.byteLength(password, 'utf8') > maxPasswordBytes
      || !timingSafeEqual(createHash('sha256').update(invite, 'ascii').digest(), config.inviteDigest)) {
      throw new UnauthorizedException();
    }

    // Only holders of the high-entropy invite can spend the Argon2 budget.
    // Gate on the shared budget first to bound how many Redis IP keys can be created.
    try {
      await enforceAuthRateLimit('production-plan-shared', 'team', 60);
      await enforceAuthRateLimit('production-plan-ip', ip ?? 'unknown', 10);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Защита входа временно недоступна');
    }
    const matches = await argon2.verify(config.passwordHash, password).catch(() => false);
    if (!matches) throw new UnauthorizedException();
    return createToken(config, Math.floor(Date.now() / 1000));
  }

  authorizeRead(token: unknown, renewOn: Response | undefined): boolean {
    const config = this.config;
    if (!config || typeof token !== 'string' || token.length > 56) return false;
    const match = tokenPattern.exec(token);
    if (!match) return false;
    const expires = match[1]!;
    const now = Math.floor(Date.now() / 1000);
    const remaining = Number(expires) - now;
    const signature = decodeBase64Url32(match[2]);
    if (signature === null || remaining <= 0 || remaining > lifetimeSeconds
      || !timingSafeEqual(signature, sign(config, expires))) return false;
    if (renewOn && remaining <= renewalWindowSeconds) {
      setAccessCookie(renewOn, createToken(config, now));
    }
    return true;
  }
}

@Controller('production-plan')
export class ProductionPlanAccessController {
  constructor(private readonly access: ProductionPlanAccessService) {}

  @Post('access')
  @HttpCode(204)
  @Header('Cache-Control', cacheControl)
  async grant(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    if (!request.is('application/json')) throw new UnauthorizedException();
    const token = await this.access.issue(request.body, request.ip);
    setAccessCookie(response, token);
  }
}

@Injectable()
export class ProductionPlanAccessGuard implements CanActivate {
  constructor(
    private readonly access: ProductionPlanAccessService,
    private readonly session: SessionGuard,
    private readonly roles: RolesGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    response.setHeader('Cache-Control', cacheControl);
    const renewOn = request.method === 'GET' && request.path === planPath ? response : undefined;
    if ((request.method === 'GET' || request.method === 'HEAD')
      && (request.path === planPath || imagePath.test(request.path))
      && this.access.authorizeRead(request.cookies?.[cookieName], renewOn)) return true;
    return (await this.session.canActivate(context)) && this.roles.canActivate(context);
  }
}
