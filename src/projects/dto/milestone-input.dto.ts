import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, registerDecorator } from 'class-validator';
import { MilestoneTrigger } from '../../../generated/prisma/client.js';
import {
  IsDateOnly,
  IsIdrAmount,
  IsTrimmedText,
  OptionalField,
  OptionalTrimmedText,
} from '../../common/decorators/field-validation.decorator.js';

function IsValidMilestoneTrigger(): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name: 'isValidMilestoneTrigger',
      target: target.constructor,
      propertyName: String(propertyKey),
      options: {
        message:
          'DATE requires readyOn only; PROGRESS requires progressCondition only',
      },
      validator: {
        validate(value: unknown, args): boolean {
          if (!args?.object) return true;
          const dto = args.object as MilestoneInputDto;
          if (value === MilestoneTrigger.DATE) {
            return (
              dto.readyOn !== undefined &&
              dto.readyOn !== null &&
              dto.progressCondition === undefined
            );
          }
          if (value === MilestoneTrigger.PROGRESS) {
            return (
              dto.progressCondition !== undefined &&
              dto.progressCondition !== null &&
              dto.readyOn === undefined
            );
          }
          return true;
        },
      },
    });
  };
}

export class MilestoneInputDto {
  @ApiProperty({ example: 'Revision' })
  @IsTrimmedText(120)
  label: string;

  @ApiProperty({ example: '2400000' })
  @IsIdrAmount()
  amountIdr: string;

  @ApiProperty({ enum: MilestoneTrigger, example: MilestoneTrigger.PROGRESS })
  @IsEnum(MilestoneTrigger)
  @IsValidMilestoneTrigger()
  trigger: MilestoneTrigger;

  @ApiPropertyOptional({ example: '2027-01-05' })
  @OptionalField()
  @IsDateOnly()
  readyOn?: string;

  @ApiPropertyOptional({ example: 'Revision confirmed' })
  @OptionalTrimmedText(500)
  progressCondition?: string;

  @ApiPropertyOptional({ example: '2027-01-12' })
  @OptionalField()
  @IsDateOnly()
  agreedDueOn?: string;
}
