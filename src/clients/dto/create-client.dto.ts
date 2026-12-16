import { ApiProperty } from '@nestjs/swagger';
import {
  IsEmailAddress,
  IsTrimmedText,
} from '../../common/decorators/field-validation.decorator.js';

export class CreateClientDto {
  @ApiProperty({ example: 'Studio Demo' })
  @IsTrimmedText(120)
  displayName: string;

  @ApiProperty({ example: 'studio@example.test' })
  @IsEmailAddress()
  email: string;
}
