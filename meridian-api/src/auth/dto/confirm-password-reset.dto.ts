import {
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MAX_LENGTH_MESSAGE,
  PASSWORD_MIN_LENGTH,
  PASSWORD_STRENGTH_MESSAGE,
  PASSWORD_STRENGTH_REGEX,
} from 'src/users/dto/create-user.dto';

/** Reset tokens are 64-char hex; cap at 256 to reject oversized payloads. */
const MAX_TOKEN_LENGTH = 256;

export class ConfirmPasswordResetDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(32)
  @MaxLength(MAX_TOKEN_LENGTH)
  @ApiProperty({
    description: 'Raw password reset token delivered via email.',
    example:
      '9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7',
    maxLength: MAX_TOKEN_LENGTH,
  })
  token: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(PASSWORD_MIN_LENGTH)
  @MaxLength(PASSWORD_MAX_LENGTH, { message: PASSWORD_MAX_LENGTH_MESSAGE })
  @Matches(PASSWORD_STRENGTH_REGEX, {
    message: PASSWORD_STRENGTH_MESSAGE,
  })
  @ApiProperty({
    description: `New password. Must be ${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} characters and meet the strength policy.`,
    example: 'NewPassword123!',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
  })
  password: string;
}
