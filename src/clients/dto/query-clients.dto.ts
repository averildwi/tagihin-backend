import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationDto } from '../../common/dto/pagination.dto.js';
import { OptionalTrimmedText } from '../../common/decorators/field-validation.decorator.js';

export class QueryClientsDto extends PaginationDto {
  @ApiPropertyOptional({
    example: 'studio',
    description: 'Case-insensitive name or email search',
  })
  @OptionalTrimmedText(100)
  search?: string;
}
