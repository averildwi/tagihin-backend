import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto.js';
import { OptionalField } from '../../common/decorators/field-validation.decorator.js';

export const ACTION_QUEUE_KINDS = [
  'REVIEW_PROPOSAL',
  'REVIEW_PAYMENT',
  'RECONCILE_PAYMENT',
  'BILL_MILESTONE',
] as const;

export type ActionQueueKind = (typeof ACTION_QUEUE_KINDS)[number];

export class QueryActionQueueDto extends PaginationDto {
  @ApiPropertyOptional({
    enum: ACTION_QUEUE_KINDS,
    example: 'REVIEW_PAYMENT',
  })
  @OptionalField()
  @IsIn([...ACTION_QUEUE_KINDS])
  kind?: ActionQueueKind;
}
