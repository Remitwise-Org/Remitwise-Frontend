import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as request from 'supertest';

jest.mock('./dto/tweet.entity', () => ({ Tweet: class Tweet {} }), {
  virtual: true,
});
jest.mock(
  'src/users/providers/user.services',
  () => ({ UserService: class UserService {} }),
  { virtual: true },
);
jest.mock('src/users/user.entity', () => ({ User: class User {} }), {
  virtual: true,
});
jest.mock('src/post/post.entity', () => ({ Post: class Post {} }), {
  virtual: true,
});

import { TweetController } from './tweet.controller';
import { TweetService } from './tweet.service';
import {
  REQUEST_USER_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from 'src/auth/constant/auth-constant';
import { Permission } from 'src/auth/enums/permission.enum';
import { Role } from 'src/auth/enums/role.enum';
import { ActiveUserData } from 'src/auth/interfaces/active-user-data.interface';

const mockUser: ActiveUserData = {
  sub: 7,
  email: 'user@example.com',
  role: Role.USER,
  permissions: [
    Permission.TWEETS_READ,
    Permission.TWEETS_CREATE,
    Permission.TWEETS_UPDATE,
    Permission.TWEETS_DELETE,
  ],
  verified: true,
};

describe('TweetController (integration)', () => {
  let app: INestApplication;
  let currentUser: ActiveUserData | undefined;
  let tweetService: {
    getAllTweet: jest.Mock;
    createTweet: jest.Mock;
    updateTweet: jest.Mock;
    DeleteTweet: jest.Mock;
  };

  beforeEach(async () => {
    currentUser = mockUser;
    tweetService = {
      getAllTweet: jest.fn(async () => [
        { id: 1, text: 'Hello', user: { id: 7 } },
      ]),
      createTweet: jest.fn(async (dto, user) => ({
        id: 1,
        ...dto,
        user: { id: user.sub },
      })),
      updateTweet: jest.fn(async (dto) => ({
        id: dto.id,
        text: dto.text ?? 'existing',
      })),
      DeleteTweet: jest.fn(async (id) => ({ deleted: true, id })),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [TweetController],
      providers: [{ provide: TweetService, useValue: tweetService }],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use((req, _res, next) => {
      if (currentUser) {
        req[REQUEST_USER_KEY] = currentUser;
      }
      next();
    });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('RBAC metadata', () => {
    const reflector = new Reflector();
    const permissionsOf = (handler: string): Permission[] | undefined =>
      reflector.getAllAndOverride<Permission[]>(REQUIRED_PERMISSIONS_KEY, [
        TweetController.prototype[handler as keyof TweetController],
        TweetController,
      ]);

    it('declares permissions on all tweet handlers', () => {
      expect(permissionsOf('getAllTweet')).toEqual([Permission.TWEETS_READ]);
      expect(permissionsOf('createTweet')).toEqual([Permission.TWEETS_CREATE]);
      expect(permissionsOf('updateTweet')).toEqual([Permission.TWEETS_UPDATE]);
      expect(permissionsOf('DeleteTweet')).toEqual([Permission.TWEETS_DELETE]);
    });
  });

  it('GET /tweets/:userId delegates to getAllTweet', async () => {
    await request(app.getHttpServer())
      .get('/tweets/7')
      .expect(200)
      .expect((res) => {
        expect(res.body).toEqual([{ id: 1, text: 'Hello', user: { id: 7 } }]);
      });

    expect(tweetService.getAllTweet).toHaveBeenCalledWith(7);
  });

  it('GET /tweets/:userId returns 400 for a non-numeric user id', async () => {
    await request(app.getHttpServer()).get('/tweets/abc').expect(400);
  });

  it('POST /tweets/create-tweet delegates with the authenticated user', async () => {
    const dto = { text: 'Hello there' };

    await request(app.getHttpServer())
      .post('/tweets/create-tweet')
      .send(dto)
      .expect(201)
      .expect((res) => {
        expect(res.body.text).toBe('Hello there');
        expect(res.body.user.id).toBe(7);
      });

    expect(tweetService.createTweet).toHaveBeenCalledWith(
      expect.objectContaining(dto),
      mockUser,
    );
  });

  it('POST /tweets/create-tweet rejects client-supplied userId', async () => {
    await request(app.getHttpServer())
      .post('/tweets/create-tweet')
      .send({ text: 'Spoofed', userId: 999 })
      .expect(400);

    expect(tweetService.createTweet).not.toHaveBeenCalled();
  });

  it('POST /tweets/create-tweet returns 401 when authenticated user is missing', async () => {
    currentUser = undefined;

    await request(app.getHttpServer())
      .post('/tweets/create-tweet')
      .send({ text: 'Hello there' })
      .expect(401);

    expect(tweetService.createTweet).not.toHaveBeenCalled();
  });

  it('PATCH /tweets/update-tweet delegates typed DTO and acting user', async () => {
    const patch = { id: 1, text: 'Edited' };

    await request(app.getHttpServer())
      .patch('/tweets/update-tweet')
      .send(patch)
      .expect(200)
      .expect((res) => {
        expect(res.body.text).toBe('Edited');
      });

    expect(tweetService.updateTweet).toHaveBeenCalledWith(
      expect.objectContaining(patch),
      mockUser,
      expect.anything(),
    );
  });

  it('PATCH /tweets/update-tweet validates UpdateTweetDto and rejects invalid bodies', async () => {
    await request(app.getHttpServer())
      .patch('/tweets/update-tweet')
      .send({ text: 'Missing id' })
      .expect(400);

    await request(app.getHttpServer())
      .patch('/tweets/update-tweet')
      .send({ id: 1, text: 'Spoof', userId: 999 })
      .expect(400);

    expect(tweetService.updateTweet).not.toHaveBeenCalled();
  });

  it('DELETE /tweets/:id delegates to DeleteTweet with acting user', async () => {
    await request(app.getHttpServer())
      .delete('/tweets/3')
      .expect(200)
      .expect((res) => {
        expect(res.body).toEqual({ deleted: true, id: 3 });
      });

    expect(tweetService.DeleteTweet).toHaveBeenCalledWith(
      3,
      mockUser,
      expect.anything(),
    );
  });

  it('DELETE /tweets/:id returns 400 for non-numeric ids', async () => {
    await request(app.getHttpServer()).delete('/tweets/abc').expect(400);
  });
});
