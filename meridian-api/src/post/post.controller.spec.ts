import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as request from 'supertest';

jest.mock('../post/post.entity', () => ({ Post: class Post {} }));
jest.mock('src/users/user.entity', () => ({ User: class User {} }), {
  virtual: true,
});
jest.mock('src/tag/tag.entity', () => ({ Tag: class Tag {} }), {
  virtual: true,
});
jest.mock('src/metaoption/metaoption.entity', () => ({}), { virtual: true });
jest.mock(
  'src/users/providers/user.services',
  () => ({ UserService: class UserService {} }),
  { virtual: true },
);
jest.mock(
  './provider/post.service',
  () => ({ PostsService: class PostsService {} }),
  { virtual: true },
);
jest.mock(
  'src/tag/tags.service',
  () => ({ TagsService: class TagsService {} }),
  { virtual: true },
);
jest.mock(
  'src/common/pagination/providers/pagination.provider',
  () => ({ Pagination: class Pagination {} }),
  { virtual: true },
);
jest.mock(
  'src/common/pagination/interfaces/paginated.interface',
  () => ({ Paginated: class Paginated {} }),
  { virtual: true },
);

import { PostController } from './post.controller';
import { PostsService } from './provider/post.service';
import {
  REQUEST_USER_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from 'src/auth/constant/auth-constant';
import { Permission } from 'src/auth/enums/permission.enum';
import { Role } from 'src/auth/enums/role.enum';
import { ActiveUserData } from 'src/auth/interfaces/active-user-data.interface';

const mockUser: ActiveUserData = {
  sub: 1,
  email: 'author@example.com',
  role: Role.USER,
  permissions: [
    Permission.POSTS_READ,
    Permission.POSTS_CREATE,
    Permission.POSTS_UPDATE,
    Permission.POSTS_DELETE,
  ],
  verified: true,
};

describe('PostController (integration)', () => {
  let app: INestApplication;
  let currentUser: ActiveUserData | undefined;
  let postsService: {
    FindAllposts: jest.Mock;
    createPost: jest.Mock;
    deleteOne: jest.Mock;
    restorePost: jest.Mock;
    UpdatePost: jest.Mock;
  };

  beforeEach(async () => {
    currentUser = mockUser;
    postsService = {
      FindAllposts: jest.fn(async () => ({
        data: [{ id: 1, title: 'Hello' }],
        nextCursor: null,
        total: 1,
      })),
      createPost: jest.fn(async (dto, user) => ({
        id: 1,
        ...dto,
        author: { id: user.sub },
      })),
      deleteOne: jest.fn(async (id) => ({ deleted: true, id })),
      restorePost: jest.fn(async (id) => ({ restored: true, id })),
      UpdatePost: jest.fn(async (dto) => ({ id: dto.id, ...dto })),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [PostController],
      providers: [{ provide: PostsService, useValue: postsService }],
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
        PostController.prototype[handler as keyof PostController],
        PostController,
      ]);

    it('declares permissions on all post handlers', () => {
      expect(permissionsOf('getPosts')).toEqual([Permission.POSTS_READ]);
      expect(permissionsOf('Createpost')).toEqual([Permission.POSTS_CREATE]);
      expect(permissionsOf('deleteOne')).toEqual([Permission.POSTS_DELETE]);
      expect(permissionsOf('restorePost')).toEqual([Permission.POSTS_DELETE]);
      expect(permissionsOf('updatePostTag')).toEqual([Permission.POSTS_UPDATE]);
    });
  });

  it('GET /posts delegates to FindAllposts', async () => {
    await request(app.getHttpServer())
      .get('/posts')
      .expect(200)
      .expect((res) => {
        expect(res.body.data).toHaveLength(1);
      });

    expect(postsService.FindAllposts).toHaveBeenCalled();
  });

  it('POST /posts delegates to createPost with the authenticated user', async () => {
    const dto = {
      title: 'Hello World',
      content: 'World',
      postType: 'post',
      PostStatus: 'draft',
      tags: [1],
    };

    await request(app.getHttpServer())
      .post('/posts')
      .send(dto)
      .expect(201)
      .expect((res) => {
        expect(res.body.title).toBe('Hello World');
        expect(res.body.author.id).toBe(1);
      });

    expect(postsService.createPost).toHaveBeenCalledWith(
      expect.objectContaining(dto),
      mockUser,
    );
  });

  it('POST /posts rejects client-supplied authorId', async () => {
    await request(app.getHttpServer())
      .post('/posts')
      .send({
        title: 'Spoofed Post',
        content: 'World',
        postType: 'post',
        PostStatus: 'draft',
        authorId: 999,
      })
      .expect(400);

    expect(postsService.createPost).not.toHaveBeenCalled();
  });

  it('POST /posts returns 401 when authenticated user is missing', async () => {
    currentUser = undefined;

    await request(app.getHttpServer())
      .post('/posts')
      .send({
        title: 'Hello World',
        content: 'World',
        postType: 'post',
        PostStatus: 'draft',
      })
      .expect(401);

    expect(postsService.createPost).not.toHaveBeenCalled();
  });

  it('DELETE /posts?id=N delegates to deleteOne with acting user', async () => {
    await request(app.getHttpServer())
      .delete('/posts?id=7')
      .expect(200)
      .expect((res) => {
        expect(res.body).toEqual({ deleted: true, id: 7 });
      });

    expect(postsService.deleteOne).toHaveBeenCalledWith(
      7,
      mockUser,
      expect.anything(),
    );
  });

  it('DELETE /posts returns 400 when id is not numeric', async () => {
    await request(app.getHttpServer()).delete('/posts?id=abc').expect(400);
  });

  it('POST /posts/:id/restore delegates to restorePost with acting user', async () => {
    await request(app.getHttpServer())
      .post('/posts/7/restore')
      .expect(201)
      .expect((res) => {
        expect(res.body).toEqual({ restored: true, id: 7 });
      });

    expect(postsService.restorePost).toHaveBeenCalledWith(
      7,
      mockUser,
      expect.anything(),
    );
  });

  it('PATCH /posts delegates to UpdatePost with acting user', async () => {
    const dto = { id: 1, title: 'Updated' };

    await request(app.getHttpServer())
      .patch('/posts')
      .send(dto)
      .expect(200)
      .expect((res) => {
        expect(res.body.id).toBe(1);
      });

    expect(postsService.UpdatePost).toHaveBeenCalledWith(
      expect.objectContaining(dto),
      mockUser,
      expect.anything(),
    );
  });

  it('PATCH /posts rejects client-supplied authorId', async () => {
    await request(app.getHttpServer())
      .patch('/posts')
      .send({ id: 1, title: 'Updated', authorId: 999 })
      .expect(400);

    expect(postsService.UpdatePost).not.toHaveBeenCalled();
  });
});
