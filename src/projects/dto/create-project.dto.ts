import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  ValidateNested,
} from 'class-validator';
import { IsTrimmedText } from '../../common/decorators/field-validation.decorator.js';
import { MilestoneInputDto } from './milestone-input.dto.js';

export class CreateProjectDto {
  @ApiProperty({ example: 'Website' })
  @IsTrimmedText(120)
  title: string;

  @ApiProperty({
    type: [MilestoneInputDto],
    example: [
      {
        label: 'Revision',
        amountIdr: '2400000',
        trigger: 'PROGRESS',
        progressCondition: 'Revision confirmed',
      },
    ],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => MilestoneInputDto)
  milestones: MilestoneInputDto[];
}
