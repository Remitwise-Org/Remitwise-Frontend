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

jest.mock('./tag.entity', () => ({ Tag: class Tag {} }));

import { TagController } from './tag.controller';
import { TagsService } from './tags.service';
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

describe('TagController', () => {
  let app: INestApplication;
  let tagsService: { createTag: jest.Mock };
  const reflector = new Reflector();

  beforeEach(async () => {
    tagsService = {
      createTag: jest.fn(async (dto) => ({ id: '1', ...dto })),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [TagController],
      providers: [{ provide: TagsService, useValue: tagsService }],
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

  it('requires tags:create permission on createTag', () => {
    const permissions = reflector.getAllAndOverride<Permission[]>(
      REQUIRED_PERMISSIONS_KEY,
      [TagController.prototype.createTag, TagController],
    );
    expect(permissions).toEqual([Permission.TAGS_CREATE]);
  });

  it('grants tags:create only to moderator and admin roles', () => {
    expect(ROLE_PERMISSIONS[Role.USER]).not.toContain(Permission.TAGS_CREATE);
    expect(ROLE_PERMISSIONS[Role.VERIFIED_USER]).not.toContain(
      Permission.TAGS_CREATE,
    );
    expect(ROLE_PERMISSIONS[Role.MODERATOR]).toContain(Permission.TAGS_CREATE);
    expect(ROLE_PERMISSIONS[Role.ADMIN]).toContain(Permission.TAGS_CREATE);
  });

  it('POST /tag delegates a valid CreateTagDto to TagsService', async () => {
    const dto = { name: 'NestJS', slug: 'nestjs' };

    await request(app.getHttpServer())
      .post('/tag')
      .send(dto)
      .expect(201)
      .expect((res) => {
        expect(res.body).toEqual({ id: '1', ...dto });
      });

    expect(tagsService.createTag).toHaveBeenCalledWith(
      expect.objectContaining(dto),
    );
  });

  it('POST /tag rejects invalid DTO payloads with 400', async () => {
    await request(app.getHttpServer())
      .post('/tag')
      .send({ name: 'ab', slug: 'INVALID SLUG' })
      .expect(400);

    expect(tagsService.createTag).not.toHaveBeenCalled();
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
        getHandler: () => TagController.prototype.createTag,
        getClass: () => TagController,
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
            route: { path: '/tag' },
          }),
        }),
      }) as unknown as ExecutionContext;

    it('rejects regular users without tags:create', async () => {
      await expect(
        makeGuard().canActivate(makeContext(Role.USER)),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows moderators and admins with tags:create', async () => {
      await expect(
        makeGuard().canActivate(makeContext(Role.MODERATOR)),
      ).resolves.toBe(true);
      await expect(
        makeGuard().canActivate(makeContext(Role.ADMIN)),
      ).resolves.toBe(true);
    });
  });
});
