import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsUUID } from 'class-validator';
import { InvoiceStatus } from '../../../generated/prisma/client.js';
import { PaginationDto } from '../../common/dto/pagination.dto.js';
import {
  IsDateOnly,
  OptionalField,
} from '../../common/decorators/field-validation.decorator.js';

export class QueryInvoicesDto extends PaginationDto {
  @ApiPropertyOptional({ example: '00000000-0000-4000-8000-000000000000' })
  @OptionalField()
  @IsUUID()
  clientId?: string;

  @ApiPropertyOptional({ enum: InvoiceStatus, example: InvoiceStatus.OPEN })
  @OptionalField()
  @IsEnum(InvoiceStatus)
  status?: InvoiceStatus;

  @ApiPropertyOptional({ example: '2027-01-01' })
  @OptionalField()
  @IsDateOnly()
  dueFrom?: string;

  @ApiPropertyOptional({ example: '2027-01-31' })
  @OptionalField()
  @IsDateOnly()
  dueTo?: string;
}
