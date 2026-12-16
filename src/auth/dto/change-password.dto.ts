import {
  IsCurrentPassword,
  IsNewPassword,
} from '../decorators/auth-fields.decorator.js';

export class ChangePasswordDto {
  @IsCurrentPassword()
  currentPassword: string;

  @IsNewPassword()
  newPassword: string;
}
