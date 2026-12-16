import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto.js';
import { OptionalField } from '../../common/decorators/field-validation.decorator.js';

export class QueryAuditEventsDto extends PaginationDto {
  @ApiPropertyOptional({ example: '00000000-0000-4000-8000-000000000000' })
  @OptionalField()
  @IsUUID()
  proposalId?: string;
}
