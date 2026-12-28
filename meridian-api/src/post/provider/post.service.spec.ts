// Mock entities and aliased paths that Jest cannot resolve.
jest.mock('../post.entity', () => ({ Post: class Post {} }));
jest.mock('src/users/user.entity', () => ({ User: class User {} }), {
  virtual: true,
});
jest.mock('src/tag/tag.entity', () => ({ Tag: class Tag {} }), {
  virtual: true,
});
jest.mock('src/metaoption/metaoption.entity', () => ({}), {
  virtual: true,
});
jest.mock(
  'src/users/providers/user.services',
  () => ({ UserService: class UserService {} }),
  { virtual: true },
);
jest.mock(
  'src/tag/tags.service',
  () => ({ TagsService: class TagsService {} }),
  {
    virtual: true,
  },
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

import {
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { PostsService } from './post.service';
import { AuditAction } from 'src/audit/audit-log.entity';
import { Role } from 'src/auth/enums/role.enum';
import { ActiveUserData } from 'src/auth/interfaces/active-user-data.interface';

const mockAuthor = { id: 1, firstName: 'Jane', lastName: 'Doe' };
const ownerUser: ActiveUserData = {
  sub: 1,
  email: 'jane@example.com',
  role: Role.USER,
  permissions: [],
  verified: true,
};
const otherUser: ActiveUserData = {
  sub: 42,
  email: 'other@example.com',
  role: Role.USER,
  permissions: [],
  verified: true,
};
const adminUser: ActiveUserData = {
  sub: 99,
  email: 'admin@example.com',
  role: Role.ADMIN,
  permissions: [],
  verified: true,
};

const mockTags = [
  { id: 1, name: 'nestjs' },
  { id: 2, name: 'typescript' },
];
const mockPost = {
  id: 10,
  title: 'Hello',
  content: 'World',
  author: mockAuthor,
  tags: mockTags,
};

function makeQueryRunner(managerOverrides: Record<string, jest.Mock> = {}) {
  const manager: Record<string, jest.Mock> = {
    create: jest.fn((_, dto) => ({ id: 10, ...dto })),
    save: jest.fn(async (_, post) => post),
    findOne: jest.fn(async () => ({ ...mockPost })),
    ...managerOverrides,
  };
  return {
    runner: {
      connect: jest.fn(async () => undefined),
      startTransaction: jest.fn(async () => undefined),
      commitTransaction: jest.fn(async () => undefined),
      rollbackTransaction: jest.fn(async () => undefined),
      release: jest.fn(async () => undefined),
      manager,
    },
    manager,
  };
}

describe('PostsService', () => {
  let service: PostsService;
  let postRepository: {
    findOne: jest.Mock;
    softDelete: jest.Mock;
    restore: jest.Mock;
  };
  let userService: { findOneId: jest.Mock };
  let tagService: { findMultiTag: jest.Mock };
  let paginationService: { paginatedCursorQuery: jest.Mock };
  let dataSource: { createQueryRunner: jest.Mock };
  let auditService: { log: jest.Mock };
  let currentQueryRunner: ReturnType<typeof makeQueryRunner>['runner'];

  beforeEach(() => {
    const { runner } = makeQueryRunner();
    currentQueryRunner = runner;

    postRepository = {
      findOne: jest.fn(async () => ({ ...mockPost })),
      softDelete: jest.fn(async () => ({ affected: 1 })),
      restore: jest.fn(async () => ({ affected: 1 })),
    };
    userService = { findOneId: jest.fn(async () => mockAuthor) };
    tagService = { findMultiTag: jest.fn(async () => mockTags) };
    paginationService = {
      paginatedCursorQuery: jest.fn(async () => ({
        data: [mockPost],
        nextCursor: null,
        total: 1,
      })),
    };
    dataSource = { createQueryRunner: jest.fn(() => currentQueryRunner) };
    auditService = { log: jest.fn(async () => undefined) };

    service = new PostsService(
      postRepository as any,
      userService as any,
      tagService as any,
      paginationService as any,
      dataSource as any,
      auditService as any,
    );
  });

  describe('FindAllposts', () => {
    it('delegates to the pagination service and returns paginated results', async () => {
      const query = {
        limit: 10,
        cursor: 5,
        startDate: undefined,
        endDate: undefined,
      } as any;
      const result = await service.FindAllposts(query);

      expect(paginationService.paginatedCursorQuery).toHaveBeenCalledWith(
        { limit: 10, cursor: 5, startDate: undefined, endDate: undefined },
        postRepository,
        ['tags', 'author', 'metaOptions'],
      );
      expect(result).toEqual({
        data: [mockPost],
        nextCursor: null,
        total: 1,
      });
    });
  });

  describe('deleteOne', () => {
    it('soft-deletes a post when called by the owner', async () => {
      const result = await service.deleteOne(10, ownerUser);
      expect(postRepository.findOne).toHaveBeenCalledWith({
        where: { id: 10 },
        relations: ['author'],
      });
      expect(postRepository.softDelete).toHaveBeenCalledWith(10);
      expect(result).toEqual({ deleted: true, id: 10 });
    });

    it('allows an admin to soft-delete another user post', async () => {
      const result = await service.deleteOne(10, adminUser);
      expect(postRepository.softDelete).toHaveBeenCalledWith(10);
      expect(result).toEqual({ deleted: true, id: 10 });
      expect(auditService.log).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException and audits when a non-owner tries to delete', async () => {
      await expect(
        service.deleteOne(10, otherUser, '127.0.0.1'),
      ).rejects.toThrow(ForbiddenException);

      expect(postRepository.softDelete).not.toHaveBeenCalled();
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.AUTHORIZATION_DENIED,
          performedById: 42,
          ipAddress: '127.0.0.1',
          newValues: expect.objectContaining({
            resourceType: 'Post',
            resourceId: '10',
            ownerId: 1,
          }),
        }),
      );
    });

    it('throws NotFoundException when post does not exist', async () => {
      postRepository.findOne.mockResolvedValueOnce(null);

      await expect(service.deleteOne(999, ownerUser)).rejects.toThrow(
        NotFoundException,
      );
      expect(postRepository.softDelete).not.toHaveBeenCalled();
    });
  });

  describe('restorePost', () => {
    it('restores a soft-deleted post when called by the owner', async () => {
      postRepository.findOne.mockResolvedValueOnce({
        ...mockPost,
        deletedAt: new Date(),
      });

      const result = await service.restorePost(10, ownerUser);
      expect(postRepository.findOne).toHaveBeenCalledWith({
        where: { id: 10 },
        withDeleted: true,
        relations: ['author'],
      });
      expect(postRepository.restore).toHaveBeenCalledWith(10);
      expect(result).toEqual({ restored: true, id: 10 });
    });

    it('allows an admin to restore another user soft-deleted post', async () => {
      postRepository.findOne.mockResolvedValueOnce({
        ...mockPost,
        deletedAt: new Date(),
      });

      const result = await service.restorePost(10, adminUser);
      expect(postRepository.restore).toHaveBeenCalledWith(10);
      expect(result).toEqual({ restored: true, id: 10 });
    });

    it('throws ForbiddenException and audits when a non-owner tries to restore', async () => {
      postRepository.findOne.mockResolvedValueOnce({
        ...mockPost,
        deletedAt: new Date(),
      });

      await expect(
        service.restorePost(10, otherUser, '10.0.0.2'),
      ).rejects.toThrow(ForbiddenException);

      expect(postRepository.restore).not.toHaveBeenCalled();
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.AUTHORIZATION_DENIED,
          performedById: 42,
          ipAddress: '10.0.0.2',
          newValues: expect.objectContaining({
            resourceType: 'Post',
            resourceId: '10',
            ownerId: 1,
          }),
        }),
      );
    });

    it('throws 404 HttpException when post is missing or not soft-deleted', async () => {
      postRepository.findOne.mockResolvedValueOnce({
        ...mockPost,
        deletedAt: null,
      });

      await expect(service.restorePost(10, ownerUser)).rejects.toThrow(
        HttpException,
      );
      expect(postRepository.restore).not.toHaveBeenCalled();
    });
  });

  describe('createPost', () => {
    it('opens a transaction, resolves author from acting user + tags, persists the post, and commits', async () => {
      const dto = {
        title: 'Hello',
        content: 'World',
        tags: [1, 2],
      } as any;

      const result = await service.createPost(dto, ownerUser);

      expect(dataSource.createQueryRunner).toHaveBeenCalled();
      expect(currentQueryRunner.connect).toHaveBeenCalled();
      expect(currentQueryRunner.startTransaction).toHaveBeenCalled();
      expect(userService.findOneId).toHaveBeenCalledWith(1);
      expect(tagService.findMultiTag).toHaveBeenCalledWith([1, 2]);
      expect(currentQueryRunner.manager.create).toHaveBeenCalled();
      expect(currentQueryRunner.manager.save).toHaveBeenCalled();
      expect(currentQueryRunner.commitTransaction).toHaveBeenCalled();
      expect(currentQueryRunner.rollbackTransaction).not.toHaveBeenCalled();
      expect(currentQueryRunner.release).toHaveBeenCalled();
      expect(result).toBeDefined();
    });

    it('rolls back and rethrows when the manager save fails', async () => {
      currentQueryRunner.manager.save.mockRejectedValueOnce(
        new Error('disk full'),
      );

      await expect(
        service.createPost({ tags: [] } as any, ownerUser),
      ).rejects.toThrow('disk full');

      expect(currentQueryRunner.rollbackTransaction).toHaveBeenCalled();
      expect(currentQueryRunner.commitTransaction).not.toHaveBeenCalled();
      expect(currentQueryRunner.release).toHaveBeenCalled();
    });

    it('rolls back and rethrows when userService.findOneId throws', async () => {
      userService.findOneId.mockRejectedValueOnce(
        new Error('author not found'),
      );

      await expect(
        service.createPost({ tags: [] } as any, ownerUser),
      ).rejects.toThrow('author not found');

      expect(currentQueryRunner.rollbackTransaction).toHaveBeenCalled();
      expect(currentQueryRunner.release).toHaveBeenCalled();
    });
  });

  describe('UpdatePost', () => {
    it('opens a transaction, patches the post for owner, saves, and commits', async () => {
      const patch = {
        id: 10,
        title: 'New title',
        content: 'New content',
        PostStatus: 'review',
      } as any;

      const result = await service.UpdatePost(patch, ownerUser);

      expect(currentQueryRunner.startTransaction).toHaveBeenCalled();
      expect(currentQueryRunner.manager.findOne).toHaveBeenCalledWith(
        expect.anything(),
        { where: { id: 10 }, relations: ['author'] },
      );
      expect(tagService.findMultiTag).toHaveBeenCalledWith(patch.tags);
      expect(currentQueryRunner.manager.save).toHaveBeenCalled();
      expect(currentQueryRunner.commitTransaction).toHaveBeenCalled();
      expect(currentQueryRunner.rollbackTransaction).not.toHaveBeenCalled();
      expect(result).toBeDefined();
    });

    it('allows an admin to update another user post', async () => {
      await service.UpdatePost({ id: 10, title: 'Admin edit' } as any, adminUser);

      expect(currentQueryRunner.manager.save).toHaveBeenCalled();
      expect(currentQueryRunner.commitTransaction).toHaveBeenCalled();
      expect(auditService.log).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException, rolls back, and audits when a non-owner updates', async () => {
      await expect(
        service.UpdatePost({ id: 10, tags: [2] } as any, otherUser, '10.0.0.3'),
      ).rejects.toThrow(ForbiddenException);

      expect(tagService.findMultiTag).not.toHaveBeenCalled();
      expect(currentQueryRunner.manager.save).not.toHaveBeenCalled();
      expect(currentQueryRunner.rollbackTransaction).toHaveBeenCalled();
      expect(currentQueryRunner.release).toHaveBeenCalled();
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.AUTHORIZATION_DENIED,
          performedById: 42,
          ipAddress: '10.0.0.3',
          newValues: expect.objectContaining({
            resourceType: 'Post',
            resourceId: '10',
            ownerId: 1,
          }),
        }),
      );
    });

    it('throws NotFoundException and rolls back when post is missing', async () => {
      currentQueryRunner.manager.findOne.mockResolvedValueOnce(null);

      await expect(
        service.UpdatePost({ id: 999, tags: [] } as any, ownerUser),
      ).rejects.toThrow(NotFoundException);

      expect(currentQueryRunner.rollbackTransaction).toHaveBeenCalled();
      expect(currentQueryRunner.release).toHaveBeenCalled();
    });

    it('rolls back and rethrows when the manager save fails during update', async () => {
      currentQueryRunner.manager.save.mockRejectedValueOnce(
        new Error('constraint violation'),
      );

      await expect(
        service.UpdatePost({ id: 10, tags: [] } as any, ownerUser),
      ).rejects.toThrow('constraint violation');

      expect(currentQueryRunner.rollbackTransaction).toHaveBeenCalled();
      expect(currentQueryRunner.commitTransaction).not.toHaveBeenCalled();
      expect(currentQueryRunner.release).toHaveBeenCalled();
    });

    it('keeps existing field values when the patch omits them', async () => {
      const existing = {
        id: 10,
        title: 'Same',
        content: 'Same',
        imageUrl: 'img.png',
        postType: 'post',
        postStatus: 'draft',
        author: mockAuthor,
        tags: [],
      };
      currentQueryRunner.manager.findOne.mockResolvedValueOnce({
        ...existing,
      });
      currentQueryRunner.manager.save.mockImplementationOnce(
        async (_, post) => post,
      );

      const result = await service.UpdatePost(
        { id: 10, tags: [] } as any,
        ownerUser,
      );

      expect(result.title).toBe('Same');
      expect(result.imageUrl).toBe('img.png');
    });
  });
});
