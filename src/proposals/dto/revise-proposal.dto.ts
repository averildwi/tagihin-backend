import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import {
  IsDateOnly,
  OptionalField,
  OptionalTrimmedText,
} from '../../common/decorators/field-validation.decorator.js';

export class ReviseProposalDto {
  @ApiProperty({ example: 1 })
  @Transform(
    ({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key],
  )
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  version: number;

  @ApiPropertyOptional({
    example: '2027-01-12',
    description: 'Due date for an issuance proposal without an agreed date',
  })
  @OptionalField()
  @IsDateOnly()
  dueOn?: string;

  @ApiPropertyOptional({ example: 'Invoice for Website' })
  @OptionalTrimmedText(200)
  emailSubject?: string;

  @ApiPropertyOptional({
    example: 'Hello Studio Demo, please find the invoice.',
  })
  @OptionalTrimmedText(5000)
  emailBody?: string;
}
