import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsUUID,
} from 'class-validator';
import { OptionalField } from '../../common/decorators/field-validation.decorator.js';

export class RunAgentCheckDto {
  @ApiPropertyOptional({
    type: [String],
    example: ['00000000-0000-4000-8000-000000000000'],
    description: 'Optional owned project IDs to scope this evaluation',
  })
  @OptionalField()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsUUID(undefined, { each: true })
  @ArrayUnique()
  projectIds?: string[];
}
