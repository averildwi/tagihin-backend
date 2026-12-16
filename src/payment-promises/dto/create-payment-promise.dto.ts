import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateOnly,
  OptionalTrimmedText,
} from '../../common/decorators/field-validation.decorator.js';

export class CreatePaymentPromiseDto {
  @ApiProperty({ example: '2027-01-07' })
  @IsDateOnly()
  promisedOn: string;

  @ApiPropertyOptional({ example: 'Client expects to pay Friday' })
  @OptionalTrimmedText(1000)
  note?: string;
}
