import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import {
  IsDateOnly,
  IsIdrAmount,
} from '../../common/decorators/field-validation.decorator.js';

export class CreateInvoiceDto {
  @ApiProperty({ example: '00000000-0000-4000-8000-000000000000' })
  @IsUUID()
  clientId: string;

  @ApiProperty({ example: '1800000' })
  @IsIdrAmount()
  amountIdr: string;

  @ApiProperty({ example: '2027-01-05' })
  @IsDateOnly()
  dueOn: string;
}
