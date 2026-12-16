import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsUUID } from 'class-validator';
import {
  PaymentSource,
  PaymentStatus,
} from '../../../generated/prisma/client.js';
import { PaginationDto } from '../../common/dto/pagination.dto.js';
import { OptionalField } from '../../common/decorators/field-validation.decorator.js';

export class QueryPaymentsDto extends PaginationDto {
  @ApiPropertyOptional({ example: '00000000-0000-4000-8000-000000000000' })
  @OptionalField()
  @IsUUID()
  invoiceId?: string;

  @ApiPropertyOptional({ enum: PaymentStatus, example: PaymentStatus.RECORDED })
  @OptionalField()
  @IsEnum(PaymentStatus)
  status?: PaymentStatus;

  @ApiPropertyOptional({
    enum: PaymentSource,
    example: PaymentSource.MANUAL_TRANSFER,
  })
  @OptionalField()
  @IsEnum(PaymentSource)
  source?: PaymentSource;
}
