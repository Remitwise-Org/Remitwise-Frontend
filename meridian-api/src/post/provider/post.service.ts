import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Post } from '../post.entity';
import { DataSource, Repository } from 'typeorm';
import { CreatePostDto } from '../dto/create-post.dto';
import { UserService } from 'src/users/providers/user.services';
import { TagsService } from 'src/tag/tags.service';
import { PatchPostDto } from '../dto/patch-post.dto';
import { GetPostsDto } from '../dto/get-posts.dto';
import { Pagination } from 'src/common/pagination/providers/pagination.provider';
import { ActiveUserData } from 'src/auth/interfaces/active-user-data.interface';
import { Role } from 'src/auth/enums/role.enum';
import { AuditService } from 'src/audit/audit.service';
import { AuditAction } from 'src/audit/audit-log.entity';
import { CURRENT_SCHEMA_VERSION } from '../../audit/audit-storage.compatibility';

@Injectable()
export class PostsService {
  private readonly logger = new Logger(PostsService.name);

  constructor(
    @InjectRepository(Post) private postRepository: Repository<Post>,

    private readonly userService: UserService,

    private readonly tagService: TagsService,

    private readonly paginationService: Pagination,

    private readonly dataSource: DataSource,

    private readonly auditService: AuditService,
  ) {}

  public async FindAllposts(
    postQuery: GetPostsDto,
  ): Promise<{ data: Post[]; nextCursor: number | null; total: number }> {
    const posts = await this.paginationService.paginatedCursorQuery(
      {
        limit: postQuery.limit,
        cursor: postQuery.cursor,
        startDate: postQuery.startDate,
        endDate: postQuery.endDate,
      },
      this.postRepository,
      ['tags', 'author', 'metaOptions'],
    );
    return posts;
  }

  /**
   * Soft-deletes a post (issue #427).
   * TypeORM automatically excludes rows with a non-null `deletedAt` from
   * subsequent `find*` calls. Use `restorePost` to undo this operation.
   */
  public async deleteOne(
    id: number,
    actingUser: ActiveUserData,
    ipAddress?: string | null,
  ) {
    const post = await this.postRepository.findOne({
      where: { id },
      relations: ['author'],
    });

    if (!post) {
      throw new NotFoundException(`Post with id ${id} not found`);
    }

    await this.assertOwnerOrAdmin(
      post,
      actingUser,
      'PostsService.deleteOne',
      'delete',
      ipAddress,
    );

    await this.postRepository.softDelete(id);

    return { deleted: true, id };
  }

  /**
   * Restores a soft-deleted post, clearing its `deletedAt` value so it
   * reappears in regular queries.
   */
  public async restorePost(
    id: number,
    actingUser: ActiveUserData,
    ipAddress?: string | null,
  ) {
    const post = await this.postRepository.findOne({
      where: { id },
      withDeleted: true,
      relations: ['author'],
    });

    if (!post || !post.deletedAt) {
      throw new HttpException(
        {
          status: HttpStatus.NOT_FOUND,
          error: `Post with id ${id} was not found or is not soft-deleted`,
        },
        HttpStatus.NOT_FOUND,
      );
    }

    await this.assertOwnerOrAdmin(
      post,
      actingUser,
      'PostsService.restorePost',
      'restore',
      ipAddress,
    );

    const result = await this.postRepository.restore(id);

    if (!result.affected) {
      throw new HttpException(
        {
          status: HttpStatus.NOT_FOUND,
          error: `Post with id ${id} was not found or is not soft-deleted`,
        },
        HttpStatus.NOT_FOUND,
      );
    }

    return { restored: true, id };
  }

  /**
   * Creates a post inside a transaction so that the post row, the MetaOption
   * cascade, and the post-tags join-table rows are all written atomically.
   * Any failure rolls back the entire operation preventing partial writes.
   */
  public async createPost(
    createpostDto: CreatePostDto,
    actingUser: ActiveUserData,
  ) {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const author = await this.userService.findOneId(Number(actingUser.sub));
      const tags = await this.tagService.findMultiTag(createpostDto.tags);
      const post = queryRunner.manager.create(Post, {
        ...createpostDto,
        author,
        tags,
      });
      const saved = await queryRunner.manager.save(Post, post);
      await queryRunner.commitTransaction();
      return saved;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.logger.error(
        'createPost transaction rolled back',
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Updates a post inside a transaction so that the post update and the
   * tag join-table changes are applied atomically.
   */
  public async UpdatePost(
    patchPostDto: PatchPostDto,
    actingUser: ActiveUserData,
    ipAddress?: string | null,
  ) {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const post = await queryRunner.manager.findOne(Post, {
        where: { id: patchPostDto.id },
        relations: ['author'],
      });

      if (!post) {
        throw new NotFoundException(`Post with id ${patchPostDto.id} not found`);
      }

      await this.assertOwnerOrAdmin(
        post,
        actingUser,
        'PostsService.UpdatePost',
        'update',
        ipAddress,
      );

      const tags = await this.tagService.findMultiTag(patchPostDto.tags);

      post.title = patchPostDto.title ?? post.title;
      post.content = patchPostDto.content ?? post.content;
      post.imageUrl = patchPostDto.imageUrl ?? post.imageUrl;
      post.postType = patchPostDto.postType ?? post.postType;
      post.postStatus = patchPostDto.PostStatus ?? post.postStatus;
      post.tags = tags;

      const saved = await queryRunner.manager.save(Post, post);
      await queryRunner.commitTransaction();
      return saved;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.logger.error(
        'UpdatePost transaction rolled back',
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  private async assertOwnerOrAdmin(
    post: Post,
    actingUser: ActiveUserData,
    route: string,
    operation: string,
    ipAddress?: string | null,
  ): Promise<void> {
    const actorId = Number(actingUser.sub);
    const ownerId = post.author?.id ?? null;
    const isAdmin = actingUser.role === Role.ADMIN;
    const isOwner = ownerId !== null && ownerId === actorId;

    if (isOwner || isAdmin) {
      return;
    }

    const reason = `User ${actorId} is not allowed to ${operation} post ${post.id} owned by ${ownerId ?? 'unknown'}`;
    await this.safeAuditDenial(
      post.id,
      ownerId,
      actingUser,
      route,
      reason,
      ipAddress,
    );
    throw new ForbiddenException(
      `You do not have permission to ${operation} this post`,
    );
  }

  private async safeAuditDenial(
    postId: number,
    ownerId: number | null,
    actingUser: ActiveUserData,
    route: string,
    reason: string,
    ipAddress?: string | null,
  ): Promise<void> {
    try {
      await this.auditService.log({
        entityName: 'authorization',
        entityId: String(actingUser.sub),
        action: AuditAction.AUTHORIZATION_DENIED,
        performedById: Number(actingUser.sub),
        performedByEmail: actingUser.email ?? null,
        ipAddress: ipAddress ?? null,
        newValues: {
          route,
          resourceType: 'Post',
          resourceId: String(postId),
          ownerId,
          reason,
          userRole: actingUser.role ?? null,
          schemaVersion: CURRENT_SCHEMA_VERSION,
        },
      });
    } catch (err) {
      this.logger.error(
        JSON.stringify({
          msg: 'audit.write_failed',
          action: AuditAction.AUTHORIZATION_DENIED,
          route,
          resourceId: postId,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }
}
