import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIdrAmount,
  IsInstant,
  OptionalTrimmedText,
} from '../../common/decorators/field-validation.decorator.js';

export class RecordTransferDto {
  @ApiProperty({ example: '1800000' })
  @IsIdrAmount()
  amountIdr: string;

  @ApiProperty({ example: '2027-01-04T14:12:00+07:00' })
  @IsInstant()
  paidAt: string;

  @ApiPropertyOptional({ example: 'BANK-DEMO-01' })
  @OptionalTrimmedText(120)
  bankReference?: string;
}
