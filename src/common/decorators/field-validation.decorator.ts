import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsNotEmpty,
  IsString,
  MaxLength,
  ValidateIf,
  registerDecorator,
} from 'class-validator';
import { IDR_MAX } from '../helpers/idr.helper.js';
import { isDateOnly, isInstant } from '../helpers/date.helper.js';

/**
 * Reads the raw request value instead of the implicitly converted one, so a
 * JSON number cannot silently become a string for exact IDR/date fields.
 */
function RawInput(): PropertyDecorator {
  return Transform(
    ({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key],
  );
}

/** Optional-but-not-nullable: omitted is fine, explicit null is validated and rejected. */
export function OptionalField(): PropertyDecorator {
  return ValidateIf((_object: unknown, value: unknown) => value !== undefined);
}

/** Non-blank trimmed text with length 1..maxLength. Non-string input is rejected. */
export function IsTrimmedText(maxLength: number): PropertyDecorator {
  return (target, propertyKey) => {
    Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
      const raw = obj[key];
      return typeof raw === 'string' ? raw.trim() : raw;
    })(target, propertyKey);
    IsString()(target, propertyKey);
    IsNotEmpty()(target, propertyKey);
    MaxLength(maxLength)(target, propertyKey);
  };
}

/** Normalized email address (trimmed and lowercased), max 254 characters. */
export function IsEmailAddress(): PropertyDecorator {
  return (target, propertyKey) => {
    Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
      const raw = obj[key];
      return typeof raw === 'string' ? raw.trim().toLowerCase() : raw;
    })(target, propertyKey);
    IsEmail()(target, propertyKey);
    MaxLength(254)(target, propertyKey);
  };
}

/** Strict real YYYY-MM-DD date string; rejects timestamps, numbers and invalid dates. */
export function IsDateOnly(): PropertyDecorator {
  return (target, propertyKey) => {
    RawInput()(target, propertyKey);
    registerDecorator({
      name: 'isDateOnly',
      target: target.constructor,
      propertyName: String(propertyKey),
      options: {
        message: `${String(propertyKey)} must be a real date in YYYY-MM-DD format`,
      },
      validator: {
        validate(value: unknown): boolean {
          return typeof value === 'string' && isDateOnly(value);
        },
      },
    });
  };
}

/** Strict ISO 8601 timestamp with an explicit offset; rejects naive timestamps. */
export function IsInstant(): PropertyDecorator {
  return (target, propertyKey) => {
    RawInput()(target, propertyKey);
    registerDecorator({
      name: 'isInstant',
      target: target.constructor,
      propertyName: String(propertyKey),
      options: {
        message: `${String(propertyKey)} must be an ISO 8601 timestamp with an offset`,
      },
      validator: {
        validate(value: unknown): boolean {
          return typeof value === 'string' && isInstant(value);
        },
      },
    });
  };
}

/** Canonical positive whole-rupiah digit string within PostgreSQL signed BIGINT. */
export function IsIdrAmount(): PropertyDecorator {
  return (target, propertyKey) => {
    RawInput()(target, propertyKey);
    registerDecorator({
      name: 'isIdrAmount',
      target: target.constructor,
      propertyName: String(propertyKey),
      options: {
        message: `${String(propertyKey)} must be a canonical positive IDR amount`,
      },
      validator: {
        validate(value: unknown): boolean {
          if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
            return false;
          }
          return BigInt(value) <= IDR_MAX;
        },
      },
    });
  };
}

/** JSON number that is finite and non-negative; rejects strings and other wire types. */
export function IsNonNegativeNumber(): PropertyDecorator {
  return (target, propertyKey) => {
    RawInput()(target, propertyKey);
    registerDecorator({
      name: 'isNonNegativeNumber',
      target: target.constructor,
      propertyName: String(propertyKey),
      options: {
        message: `${String(propertyKey)} must be a finite non-negative number`,
      },
      validator: {
        validate(value: unknown): boolean {
          return (
            typeof value === 'number' && Number.isFinite(value) && value >= 0
          );
        },
      },
    });
  };
}

/** Optional strict text field that rejects explicit null. */
export function OptionalTrimmedText(maxLength: number): PropertyDecorator {
  return (target, propertyKey) => {
    OptionalField()(target, propertyKey);
    IsTrimmedText(maxLength)(target, propertyKey);
  };
}
