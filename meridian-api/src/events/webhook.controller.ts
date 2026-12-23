import {
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Body,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { RequireRoles } from 'src/auth/decorators/roles/roles.decorator';
import { REQUEST_USER_KEY } from 'src/auth/constant/auth-constant';
import { Role } from 'src/auth/enums/role.enum';
import { ActiveUserData } from 'src/auth/interfaces/active-user-data.interface';
import { EventsService } from './events.service';
import { WebhookRegistrationDto } from './dto/webhook-registration.dto';

type AuthenticatedRequest = Request & {
  [REQUEST_USER_KEY]?: ActiveUserData;
};

@ApiTags('Webhooks')
@ApiBearerAuth()
@RequireRoles(Role.USER, Role.VERIFIED_USER, Role.MODERATOR, Role.ADMIN)
@Controller('webhooks')
export class WebhookController {
  private static readonly pendingRegistrations = new Map<
    string,
    Promise<unknown>
  >();

  constructor(private readonly eventsService: EventsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Register a webhook to receive contract events' })
  @ApiResponse({
    status: 201,
    description: 'Webhook registered; secret is shown once',
  })
  async register(
    @Body() dto: WebhookRegistrationDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    const ownerId = this.getOwnerId(request);
    const key = this.buildIdempotencyKey(ownerId, dto, idempotencyKey);
    const pending = WebhookController.pendingRegistrations.get(key);
    if (pending) return pending;

    const registrationPromise = this.eventsService
      .registerWebhook(ownerId, {
        url: dto.url,
        contract: dto.contract,
        action: dto.action,
        address: dto.address,
      })
      .finally(() => WebhookController.pendingRegistrations.delete(key));

    WebhookController.pendingRegistrations.set(key, registrationPromise);
    return registrationPromise;
  }

  @Get()
  @ApiOperation({ summary: "List the authenticated user's webhooks" })
  async list(@Req() request: AuthenticatedRequest) {
    return this.eventsService.listWebhooks(this.getOwnerId(request));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete an owned webhook' })
  @ApiResponse({ status: 404, description: 'Webhook not found' })
  async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.eventsService.deleteWebhook(this.getOwnerId(request), id);
  }

  @Post(':id/rotate-secret')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Rotate the signing secret for an owned webhook' })
  @ApiResponse({ status: 200, description: 'New secret is shown once' })
  @ApiResponse({ status: 404, description: 'Webhook not found' })
  async rotateSecret(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.eventsService.rotateWebhookSecret(this.getOwnerId(request), id);
  }

  private getOwnerId(request: AuthenticatedRequest): number {
    const ownerId = request[REQUEST_USER_KEY]?.sub;
    if (
      typeof ownerId !== 'number' ||
      !Number.isSafeInteger(ownerId) ||
      ownerId < 1
    ) {
      throw new UnauthorizedException('Authenticated user identity is missing');
    }
    return ownerId;
  }

  private buildIdempotencyKey(
    ownerId: number,
    dto: WebhookRegistrationDto,
    idempotencyKey?: string,
  ): string {
    const identity = idempotencyKey
      ? `header:${idempotencyKey}`
      : `body:${JSON.stringify(
          Object.fromEntries(
            Object.entries(dto).sort(([a], [b]) => a.localeCompare(b)),
          ),
        )}`;
    return `${ownerId}:${identity}`;
  }
}
