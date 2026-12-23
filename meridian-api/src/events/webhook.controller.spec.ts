import { UnauthorizedException } from '@nestjs/common';
import { REQUEST_USER_KEY } from 'src/auth/constant/auth-constant';
import { Role } from 'src/auth/enums/role.enum';
import { WebhookController } from './webhook.controller';
import { EventsService } from './events.service';

describe('WebhookController', () => {
  let controller: WebhookController;
  let eventsService: {
    registerWebhook: jest.Mock;
    listWebhooks: jest.Mock;
    deleteWebhook: jest.Mock;
    rotateWebhookSecret: jest.Mock;
  };

  beforeEach(() => {
    eventsService = {
      registerWebhook: jest.fn().mockResolvedValue({ secret: 'raw-secret' }),
      listWebhooks: jest.fn(),
      deleteWebhook: jest.fn(),
      rotateWebhookSecret: jest.fn(),
    };
    controller = new WebhookController(
      eventsService as unknown as EventsService,
    );
  });

  it('derives registration ownership from the authenticated user', async () => {
    const request = { [REQUEST_USER_KEY]: { sub: 42, role: Role.USER } };
    const dto = { url: 'https://hooks.example.com', contract: 'escrow' };

    await controller.register(dto, undefined, request as never);

    expect(eventsService.registerWebhook).toHaveBeenCalledWith(42, {
      url: dto.url,
      contract: dto.contract,
      action: undefined,
      address: undefined,
    });
  });

  it('scopes list, delete, and secret rotation to the authenticated user', async () => {
    const request = { [REQUEST_USER_KEY]: { sub: 42, role: Role.USER } };

    await controller.list(request as never);
    await controller.delete('webhook-id', request as never);
    await controller.rotateSecret('webhook-id', request as never);

    expect(eventsService.listWebhooks).toHaveBeenCalledWith(42);
    expect(eventsService.deleteWebhook).toHaveBeenCalledWith(42, 'webhook-id');
    expect(eventsService.rotateWebhookSecret).toHaveBeenCalledWith(
      42,
      'webhook-id',
    );
  });

  it('rejects requests without an authenticated user identity', async () => {
    await expect(controller.list({} as never)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('requires an authenticated role and is not public', () => {
    const roles = Reflect.getMetadata('requiredRoles', WebhookController);

    expect(Reflect.getMetadata('isPublic', WebhookController)).toBeUndefined();
    expect(roles).toEqual([
      Role.USER,
      Role.VERIFIED_USER,
      Role.MODERATOR,
      Role.ADMIN,
    ]);
  });
});
