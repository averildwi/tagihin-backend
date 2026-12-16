import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

/** One password policy for every password being set. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/** Emails are compared lowercased and trimmed, so `A@x.com ` and `a@x.com` are one account. */
export function IsAccountEmail(): PropertyDecorator {
  return applyDecorators(
    ApiProperty({ example: 'demo@example.test' }),
    Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
      const raw = obj[key];
      return typeof raw === 'string' ? raw.trim().toLowerCase() : raw;
    }),
    IsEmail(),
    MaxLength(254),
  );
}

/** A password being set: the full policy applies. */
export function IsNewPassword(): PropertyDecorator {
  return applyDecorators(
    ApiProperty({
      example: 'new-sample-password',
      minLength: PASSWORD_MIN_LENGTH,
      maxLength: PASSWORD_MAX_LENGTH,
    }),
    IsString(),
    MinLength(PASSWORD_MIN_LENGTH),
    MaxLength(PASSWORD_MAX_LENGTH),
  );
}

/** A password being checked: no minimum, so the policy is not revealed and old passwords still work. */
export function IsCurrentPassword(): PropertyDecorator {
  return applyDecorators(
    ApiProperty({ example: 'sample-password' }),
    IsString(),
    MaxLength(PASSWORD_MAX_LENGTH),
  );
}
