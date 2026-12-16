import {
  IsAccountEmail,
  IsCurrentPassword,
} from '../decorators/auth-fields.decorator.js';

export class LoginDto {
  @IsAccountEmail()
  email: string;

  @IsCurrentPassword()
  password: string;
}
