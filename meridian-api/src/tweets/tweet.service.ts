import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Tweet } from './entities/tweet.entity';
import { Repository } from 'typeorm';
import { UserService } from 'src/users/providers/user.services';
import { CreateTweetDto } from './dto/create-tweet.dto';
import { InjectRepository } from '@nestjs/typeorm';
import { UpdateTweetDto } from './dto/update-tweet.dto';
import { ActiveUserData } from 'src/auth/interfaces/active-user-data.interface';
import { Role } from 'src/auth/enums/role.enum';
import { AuditService } from 'src/audit/audit.service';
import { AuditAction } from 'src/audit/audit-log.entity';
import { CURRENT_SCHEMA_VERSION } from '../audit/audit-storage.compatibility';

@Injectable()
export class TweetService {
  private readonly logger = new Logger(TweetService.name);

  constructor(
    @InjectRepository(Tweet)
    private tweetRepository: Repository<Tweet>,

    private readonly userService: UserService,

    private readonly auditService: AuditService,
  ) {}

  async getAllTweet(userId: number) {
    const user = await this.userService.findOneById(userId);

    if (!user) {
      throw new NotFoundException(`User with ${userId} not found`);
    }

    this.logger.debug(
      JSON.stringify({ msg: 'tweet.getAllTweet', userId: user.id }),
    );

    return await this.tweetRepository.find({
      where: { user: { id: userId } },
    });
  }

  public async createTweet(
    createTweetDto: CreateTweetDto,
    actingUser: ActiveUserData,
  ) {
    const userId = Number(actingUser.sub);
    const user = await this.userService.findOneById(userId);

    if (!user) {
      throw new NotFoundException(`User with ${userId} not found`);
    }

    const tweet = this.tweetRepository.create({
      ...createTweetDto,
      user,
    });
    return this.tweetRepository.save(tweet);
  }

  public async updateTweet(
    updateTweetDto: UpdateTweetDto,
    actingUser: ActiveUserData,
    ipAddress?: string | null,
  ) {
    const tweet = await this.tweetRepository.findOne({
      where: { id: updateTweetDto.id },
      relations: ['user'],
    });

    if (!tweet) {
      throw new NotFoundException(
        `Tweet with id ${updateTweetDto.id} not found`,
      );
    }

    await this.assertOwnerOrAdmin(
      tweet,
      actingUser,
      'TweetService.updateTweet',
      'update',
      ipAddress,
    );

    tweet.text = updateTweetDto.text ?? tweet.text;
    tweet.image = updateTweetDto.image ?? tweet.image;

    return this.tweetRepository.save(tweet);
  }

  public async DeleteTweet(
    id: number,
    actingUser: ActiveUserData,
    ipAddress?: string | null,
  ) {
    const tweet = await this.tweetRepository.findOne({
      where: { id },
      relations: ['user'],
    });

    if (!tweet) {
      throw new NotFoundException(`Tweet with id ${id} not found`);
    }

    await this.assertOwnerOrAdmin(
      tweet,
      actingUser,
      'TweetService.DeleteTweet',
      'delete',
      ipAddress,
    );

    await this.tweetRepository.delete({
      id,
    });

    return { deleted: true, id };
  }

  private async assertOwnerOrAdmin(
    tweet: Tweet,
    actingUser: ActiveUserData,
    route: string,
    operation: string,
    ipAddress?: string | null,
  ): Promise<void> {
    const actorId = Number(actingUser.sub);
    const ownerId = tweet.user?.id ?? null;
    const isAdmin = actingUser.role === Role.ADMIN;
    const isOwner = ownerId !== null && ownerId === actorId;

    if (isOwner || isAdmin) {
      return;
    }

    const reason = `User ${actorId} is not allowed to ${operation} tweet ${tweet.id} owned by ${ownerId ?? 'unknown'}`;
    await this.safeAuditDenial(
      tweet.id,
      ownerId,
      actingUser,
      route,
      reason,
      ipAddress,
    );
    throw new ForbiddenException(
      `You do not have permission to ${operation} this tweet`,
    );
  }

  private async safeAuditDenial(
    tweetId: number,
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
          resourceType: 'Tweet',
          resourceId: String(tweetId),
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
          resourceId: tweetId,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }
}
