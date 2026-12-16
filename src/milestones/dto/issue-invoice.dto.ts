import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateOnly,
  OptionalField,
} from '../../common/decorators/field-validation.decorator.js';

export class IssueInvoiceDto {
  @ApiPropertyOptional({
    example: '2027-01-12',
    description: 'Required unless the milestone agreement already has a due date',
  })
  @OptionalField()
  @IsDateOnly()
  dueOn?: string;
}
