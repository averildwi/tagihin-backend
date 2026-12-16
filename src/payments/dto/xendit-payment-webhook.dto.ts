import { Type } from 'class-transformer';
import {
  IsArray,
  IsDefined,
  IsEnum,
  IsObject,
  Validate,
  ValidateNested,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
  type ValidationArguments,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInstant,
  IsNonNegativeNumber,
  IsTrimmedText,
  OptionalField,
} from '../../common/decorators/field-validation.decorator.js';

export enum XenditWebhookEvent {
  PAYMENT_CAPTURE = 'payment.capture',
  PAYMENT_AUTHORIZATION = 'payment.authorization',
  PAYMENT_FAILURE = 'payment.failure',
}

export enum XenditPaymentStatus {
  AUTHORIZED = 'AUTHORIZED',
  CANCELED = 'CANCELED',
  SUCCEEDED = 'SUCCEEDED',
  FAILED = 'FAILED',
  EXPIRED = 'EXPIRED',
  PENDING = 'PENDING',
}

export class XenditCaptureDto {
  @ApiProperty({ example: 'cptr-123' })
  @IsTrimmedText(255)
  capture_id: string;

  @ApiProperty({ example: '2027-01-04T07:12:37.200Z' })
  @IsInstant()
  capture_timestamp: string;

  @ApiProperty({ example: 1800000 })
  @IsNonNegativeNumber()
  capture_amount: number;
}

export class XenditPaymentDataDto {
  @ApiProperty({ example: 'demo-business' })
  @IsTrimmedText(255)
  business_id: string;

  @ApiProperty({ example: 'py-123' })
  @IsTrimmedText(255)
  payment_id: string;

  @ApiProperty({ example: 'pr-123' })
  @IsTrimmedText(255)
  payment_request_id: string;

  @ApiProperty({ example: 'tagihin-qr-demo' })
  @IsTrimmedText(255)
  reference_id: string;

  @ApiProperty({ example: 'ID' })
  @IsTrimmedText(2)
  country: string;

  @ApiProperty({ example: 'IDR' })
  @IsTrimmedText(3)
  currency: string;

  @ApiProperty({ example: 'QRIS' })
  @IsTrimmedText(100)
  channel_code: string;

  @ApiProperty({ example: 'PAY' })
  @IsTrimmedText(32)
  type: string;

  @ApiProperty({ example: 'AUTOMATIC' })
  @IsTrimmedText(32)
  capture_method: string;

  @ApiProperty({
    enum: XenditPaymentStatus,
    example: XenditPaymentStatus.SUCCEEDED,
  })
  @IsEnum(XenditPaymentStatus)
  status: XenditPaymentStatus;

  @ApiProperty({ example: 1800000 })
  @IsNonNegativeNumber()
  request_amount: number;

  @ApiPropertyOptional({ type: [XenditCaptureDto] })
  @OptionalField()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => XenditCaptureDto)
  captures?: XenditCaptureDto[];
}

@ValidatorConstraint({ name: 'captureRequiresCaptures', async: false })
class CaptureRequiresCapturesConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    const root = args.object as XenditPaymentWebhookDto;
    if (root.event !== XenditWebhookEvent.PAYMENT_CAPTURE) return true;
    const data = value as XenditPaymentDataDto | undefined;
    return Array.isArray(data?.captures) && data.captures.length > 0;
  }

  defaultMessage(): string {
    return 'data.captures: at least one capture is required for payment.capture';
  }
}

export class XenditPaymentWebhookDto {
  @ApiProperty({
    enum: XenditWebhookEvent,
    example: XenditWebhookEvent.PAYMENT_CAPTURE,
  })
  @IsEnum(XenditWebhookEvent)
  event: XenditWebhookEvent;

  @ApiProperty({ example: 'demo-business' })
  @IsTrimmedText(255)
  business_id: string;

  @ApiProperty({ example: '2027-01-04T07:12:23.731Z' })
  @IsInstant()
  created: string;

  @ApiProperty({ type: XenditPaymentDataDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => XenditPaymentDataDto)
  @Validate(CaptureRequiresCapturesConstraint)
  data: XenditPaymentDataDto;
}
