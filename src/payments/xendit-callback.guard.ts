import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

function secureCompare(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  if (left.length !== right.length) {
    timingSafeEqual(right, right);
    return false;
  }
  return timingSafeEqual(left, right);
}

@Injectable()
export class XenditCallbackGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const raw = request.headers['x-callback-token'];
    const provided = Array.isArray(raw) ? raw[0] : raw;
    const expected = this.config.getOrThrow<string>(
      'XENDIT_TEST_CALLBACK_TOKEN',
    );
    if (typeof provided !== 'string' || !secureCompare(provided, expected)) {
      throw new UnauthorizedException('Invalid callback token');
    }
    return true;
  }
}
