import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { In } from 'typeorm';

jest.mock('./tag.entity', () => ({ Tag: class Tag {} }));

import { TagsService } from './tags.service';
import { Tag } from './tag.entity';

describe('TagsService', () => {
  let service: TagsService;
  let tagRepository: {
    find: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };

  beforeEach(async () => {
    tagRepository = {
      find: jest.fn(),
      create: jest.fn((dto) => dto),
      save: jest.fn(async (tag) => ({ id: '1', ...tag })),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TagsService,
        {
          provide: getRepositoryToken(Tag),
          useValue: tagRepository,
        },
      ],
    }).compile();

    service = module.get<TagsService>(TagsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findMultiTag', () => {
    it('queries tags matching the provided ids', async () => {
      const tags = [
        { id: '1', name: 'nestjs' },
        { id: '2', name: 'stellar' },
      ];
      tagRepository.find.mockResolvedValueOnce(tags);

      const result = await service.findMultiTag([1, 2]);

      expect(result).toEqual(tags);
      expect(tagRepository.find).toHaveBeenCalledWith({
        where: { id: In([1, 2]) },
      });
    });
  });

  describe('createTag', () => {
    it('creates and persists a tag', async () => {
      const dto = {
        name: 'Stellar',
        slug: 'stellar',
        description: 'Stellar ecosystem tag',
        schema: '{"type":"tag"}',
        featuredImage: 'https://example.com/stellar.png',
      };

      const result = await service.createTag(dto);

      expect(tagRepository.create).toHaveBeenCalledWith(dto);
      expect(tagRepository.save).toHaveBeenCalledWith(dto);
      expect(result).toEqual({ id: '1', ...dto });
    });
  });
});
