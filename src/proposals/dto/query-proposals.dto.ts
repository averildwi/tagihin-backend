import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsUUID } from 'class-validator';
import {
  ProposalStatus,
  ProposalType,
} from '../../../generated/prisma/client.js';
import { PaginationDto } from '../../common/dto/pagination.dto.js';
import { OptionalField } from '../../common/decorators/field-validation.decorator.js';

export class QueryProposalsDto extends PaginationDto {
  @ApiPropertyOptional({
    enum: ProposalStatus,
    example: ProposalStatus.PENDING,
  })
  @OptionalField()
  @IsEnum(ProposalStatus)
  status?: ProposalStatus;

  @ApiPropertyOptional({
    enum: ProposalType,
    example: ProposalType.ISSUE_INVOICE,
  })
  @OptionalField()
  @IsEnum(ProposalType)
  type?: ProposalType;

  @ApiPropertyOptional({ example: '00000000-0000-4000-8000-000000000000' })
  @OptionalField()
  @IsUUID()
  invoiceId?: string;

  @ApiPropertyOptional({ example: '00000000-0000-4000-8000-000000000000' })
  @OptionalField()
  @IsUUID()
  milestoneId?: string;
}
