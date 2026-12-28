import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { TweetService } from './tweet.service';
import { Tweet } from './entities/tweet.entity';
import { UserService } from 'src/users/providers/user.services';
import { AuditService } from 'src/audit/audit.service';
import { AuditAction } from 'src/audit/audit-log.entity';
import { Role } from 'src/auth/enums/role.enum';
import { ActiveUserData } from 'src/auth/interfaces/active-user-data.interface';

const ownerUser: ActiveUserData = {
  sub: 7,
  email: 'owner@example.com',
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
  sub: 1,
  email: 'admin@example.com',
  role: Role.ADMIN,
  permissions: [],
  verified: true,
};

describe('TweetService', () => {
  let service: TweetService;
  let tweetRepository: {
    find: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    findOne: jest.Mock;
    delete: jest.Mock;
  };
  let userService: { findOneById: jest.Mock };
  let auditService: { log: jest.Mock };

  beforeEach(async () => {
    tweetRepository = {
      find: jest.fn(),
      create: jest.fn((dto) => dto),
      save: jest.fn((tweet) => Promise.resolve({ id: 1, ...tweet })),
      findOne: jest.fn(),
      delete: jest.fn(),
    };

    userService = {
      findOneById: jest.fn(),
    };

    auditService = {
      log: jest.fn(async () => undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TweetService,
        {
          provide: getRepositoryToken(Tweet),
          useValue: tweetRepository,
        },
        {
          provide: UserService,
          useValue: userService,
        },
        {
          provide: AuditService,
          useValue: auditService,
        },
      ],
    }).compile();

    service = module.get<TweetService>(TweetService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getAllTweet', () => {
    it('should return tweets if user exists', async () => {
      const tweets = [{ id: 1, text: 'Hello' }];
      userService.findOneById.mockResolvedValue({ id: 7 });
      tweetRepository.find.mockResolvedValue(tweets);

      const result = await service.getAllTweet(7);
      expect(result).toEqual(tweets);
      expect(userService.findOneById).toHaveBeenCalledWith(7);
      expect(tweetRepository.find).toHaveBeenCalledWith({
        where: { user: { id: 7 } },
      });
    });

    it('should throw NotFoundException if user is not found', async () => {
      userService.findOneById.mockResolvedValue(null);

      await expect(service.getAllTweet(99)).rejects.toThrow(NotFoundException);
    });
  });

  describe('createTweet', () => {
    it('should create and save a new tweet for the acting user', async () => {
      const dto = { text: 'New tweet' };
      const owner = { id: 7 };
      userService.findOneById.mockResolvedValue(owner);

      const result = await service.createTweet(dto, ownerUser);
      expect(result).toBeDefined();
      expect(userService.findOneById).toHaveBeenCalledWith(7);
      expect(tweetRepository.create).toHaveBeenCalledWith({
        ...dto,
        user: owner,
      });
      expect(tweetRepository.save).toHaveBeenCalled();
    });

    it('should throw NotFoundException if acting user does not exist', async () => {
      userService.findOneById.mockResolvedValue(null);

      await expect(
        service.createTweet({ text: 'New tweet' }, ownerUser),
      ).rejects.toThrow(NotFoundException);
      expect(tweetRepository.save).not.toHaveBeenCalled();
    });
  });

  describe('updateTweet', () => {
    it('should update and save the tweet when called by the owner', async () => {
      const existing = {
        id: 1,
        text: 'Old',
        image: 'old.png',
        user: { id: 7 },
      };
      tweetRepository.findOne.mockResolvedValue(existing);

      const result = await service.updateTweet(
        { id: 1, text: 'New' },
        ownerUser,
      );
      expect(result).toBeDefined();
      expect(tweetRepository.findOne).toHaveBeenCalledWith({
        where: { id: 1 },
        relations: ['user'],
      });
      expect(tweetRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'New', image: 'old.png' }),
      );
    });

    it('should allow an admin to update another user tweet', async () => {
      const existing = {
        id: 1,
        text: 'Old',
        image: 'old.png',
        user: { id: 7 },
      };
      tweetRepository.findOne.mockResolvedValue(existing);

      await service.updateTweet({ id: 1, text: 'Moderated' }, adminUser);

      expect(tweetRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'Moderated' }),
      );
      expect(auditService.log).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException and audit when a non-owner updates a tweet', async () => {
      const existing = {
        id: 1,
        text: 'Old',
        user: { id: 7 },
      };
      tweetRepository.findOne.mockResolvedValue(existing);

      await expect(
        service.updateTweet({ id: 1, text: 'Hacked' }, otherUser, '127.0.0.1'),
      ).rejects.toThrow(ForbiddenException);

      expect(tweetRepository.save).not.toHaveBeenCalled();
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          entityName: 'authorization',
          action: AuditAction.AUTHORIZATION_DENIED,
          performedById: 42,
          performedByEmail: 'other@example.com',
          ipAddress: '127.0.0.1',
          newValues: expect.objectContaining({
            resourceType: 'Tweet',
            resourceId: '1',
            ownerId: 7,
          }),
        }),
      );
    });

    it('should still throw ForbiddenException if audit logging fails', async () => {
      tweetRepository.findOne.mockResolvedValue({
        id: 1,
        text: 'Old',
        user: { id: 7 },
      });
      auditService.log.mockRejectedValueOnce(new Error('audit offline'));

      await expect(
        service.updateTweet({ id: 1, text: 'Hacked' }, otherUser),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw NotFoundException if tweet to update is not found', async () => {
      tweetRepository.findOne.mockResolvedValue(null);

      await expect(
        service.updateTweet({ id: 99, text: 'New' }, ownerUser),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('DeleteTweet', () => {
    it('should delete and return deletion info when called by the owner', async () => {
      tweetRepository.findOne.mockResolvedValue({ id: 1, user: { id: 7 } });
      tweetRepository.delete.mockResolvedValue({ affected: 1 });

      const result = await service.DeleteTweet(1, ownerUser);
      expect(result).toEqual({ deleted: true, id: 1 });
      expect(tweetRepository.delete).toHaveBeenCalledWith({ id: 1 });
    });

    it('should allow an admin to delete another user tweet', async () => {
      tweetRepository.findOne.mockResolvedValue({ id: 1, user: { id: 7 } });
      tweetRepository.delete.mockResolvedValue({ affected: 1 });

      const result = await service.DeleteTweet(1, adminUser);
      expect(result).toEqual({ deleted: true, id: 1 });
      expect(tweetRepository.delete).toHaveBeenCalledWith({ id: 1 });
    });

    it('should throw ForbiddenException and audit when a non-owner deletes a tweet', async () => {
      tweetRepository.findOne.mockResolvedValue({ id: 1, user: { id: 7 } });

      await expect(
        service.DeleteTweet(1, otherUser, '10.0.0.1'),
      ).rejects.toThrow(ForbiddenException);

      expect(tweetRepository.delete).not.toHaveBeenCalled();
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.AUTHORIZATION_DENIED,
          performedById: 42,
          ipAddress: '10.0.0.1',
          newValues: expect.objectContaining({
            resourceType: 'Tweet',
            resourceId: '1',
            ownerId: 7,
          }),
        }),
      );
    });

    it('should throw NotFoundException if tweet to delete does not exist', async () => {
      tweetRepository.findOne.mockResolvedValue(null);

      await expect(service.DeleteTweet(99, ownerUser)).rejects.toThrow(
        NotFoundException,
      );
      expect(tweetRepository.delete).not.toHaveBeenCalled();
    });
  });
});
