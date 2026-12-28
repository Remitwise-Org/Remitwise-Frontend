import { Test, TestingModule } from '@nestjs/testing';
import {
  ExecutionContext,
  ForbiddenException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import * as request from 'supertest';

jest.mock('./metaoption.entity', () => ({ MetaOption: class MetaOption {} }));

import { MetaoptionController } from './metaoption.controller';
import { MetaoptionService } from './metaoption.service';
import { Permission } from '../auth/enums/permission.enum';
import { Role } from '../auth/enums/role.enum';
import { ROLE_PERMISSIONS } from '../auth/enums/role-permissions';
import {
  REQUEST_USER_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from '../auth/constant/auth-constant';
import { RbacGuard } from '../auth/guard/rbac/rbac.guard';
import { AccessTokenGuard } from '../auth/guard/access-token/access-token.guard';
import { AuditService } from '../audit/audit.service';
import { CorrelationIdStore } from '../common/correlation/correlation-id.store';

describe('MetaoptionController', () => {
  let app: INestApplication;
  let metaService: { createMeta: jest.Mock };
  const reflector = new Reflector();

  beforeEach(async () => {
    metaService = {
      createMeta: jest.fn(async (dto) => ({ id: 1, ...dto })),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [MetaoptionController],
      providers: [{ provide: MetaoptionService, useValue: metaService }],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('requires meta-options:create permission on createMeta', () => {
    const permissions = reflector.getAllAndOverride<Permission[]>(
      REQUIRED_PERMISSIONS_KEY,
      [MetaoptionController.prototype.createMeta, MetaoptionController],
    );
    expect(permissions).toEqual([Permission.META_OPTIONS_CREATE]);
  });

  it('grants meta-options:create only to moderator and admin roles', () => {
    expect(ROLE_PERMISSIONS[Role.USER]).not.toContain(
      Permission.META_OPTIONS_CREATE,
    );
    expect(ROLE_PERMISSIONS[Role.VERIFIED_USER]).not.toContain(
      Permission.META_OPTIONS_CREATE,
    );
    expect(ROLE_PERMISSIONS[Role.MODERATOR]).toContain(
      Permission.META_OPTIONS_CREATE,
    );
    expect(ROLE_PERMISSIONS[Role.ADMIN]).toContain(
      Permission.META_OPTIONS_CREATE,
    );
  });

  it('POST /meta-options binds @Body() and delegates valid DTO', async () => {
    const dto = { metaValue: '{"sidebarEnabled": true}' };

    await request(app.getHttpServer())
      .post('/meta-options')
      .send(dto)
      .expect(201)
      .expect((res) => {
        expect(res.body).toEqual({ id: 1, ...dto });
      });

    expect(metaService.createMeta).toHaveBeenCalledWith(
      expect.objectContaining(dto),
    );
  });

  it('POST /meta-options rejects invalid JSON or unknown fields with 400', async () => {
    await request(app.getHttpServer())
      .post('/meta-options')
      .send({ metaValue: 'not-json' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/meta-options')
      .send({ metaValue: '{"ok":true}', extra: 'nope' })
      .expect(400);

    expect(metaService.createMeta).not.toHaveBeenCalled();
  });

  describe('RbacGuard enforcement', () => {
    const makeGuard = () =>
      new RbacGuard(
        reflector,
        { canActivate: jest.fn(async () => true) } as unknown as AccessTokenGuard,
        { get: jest.fn(() => true) } as unknown as ConfigService,
        { log: jest.fn(async () => undefined) } as unknown as AuditService,
        { get: jest.fn(() => 'corr-1') } as unknown as CorrelationIdStore,
      );

    const makeContext = (role: Role): ExecutionContext =>
      ({
        getHandler: () => MetaoptionController.prototype.createMeta,
        getClass: () => MetaoptionController,
        switchToHttp: () => ({
          getRequest: () => ({
            [REQUEST_USER_KEY]: {
              sub: 10,
              email: 'test@example.com',
              role,
              permissions: ROLE_PERMISSIONS[role],
              verified: true,
            },
            method: 'POST',
            route: { path: '/meta-options' },
          }),
        }),
      }) as unknown as ExecutionContext;

    it('rejects regular users without meta-options:create', async () => {
      await expect(
        makeGuard().canActivate(makeContext(Role.USER)),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows moderators and admins with meta-options:create', async () => {
      await expect(
        makeGuard().canActivate(makeContext(Role.MODERATOR)),
      ).resolves.toBe(true);
      await expect(
        makeGuard().canActivate(makeContext(Role.ADMIN)),
      ).resolves.toBe(true);
    });
  });
});
