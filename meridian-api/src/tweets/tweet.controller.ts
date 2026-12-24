import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { TweetService } from './tweet.service';
import { CreateTweetDto } from './dto/create-tweet.dto';
import { UpdateTweetDto } from './dto/update-tweet.dto';
import {
  ApiBearerAuth,
  ApiTags,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { RequirePermissions } from 'src/auth/decorators/permissions/permissions.decorator';
import { Permission } from 'src/auth/enums/permission.enum';
import { REQUEST_USER_KEY } from 'src/auth/constant/auth-constant';
import { ActiveUserData } from 'src/auth/interfaces/active-user-data.interface';

type AuthenticatedRequest = {
  [REQUEST_USER_KEY]?: ActiveUserData;
  ip?: string;
};

@ApiTags('Tweets')
@ApiBearerAuth()
@Controller('tweets')
export class TweetController {
  constructor(private readonly tweetService: TweetService) {}

  @Get(':userId')
  @RequirePermissions(Permission.TWEETS_READ)
  @ApiOperation({ summary: 'Retrieve all tweets of a specific user' })
  @ApiResponse({ status: 200, description: 'Tweets retrieved successfully' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — a valid token is required',
  })
  public getAllTweet(@Param('userId', ParseIntPipe) userId: number) {
    return this.tweetService.getAllTweet(userId);
  }

  @Post('create-tweet')
  @RequirePermissions(Permission.TWEETS_CREATE)
  @ApiOperation({ summary: 'Create a new tweet for the authenticated user' })
  @ApiResponse({ status: 201, description: 'Tweet created successfully' })
  @ApiResponse({ status: 400, description: 'Bad request / Validation failure' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — a valid token is required',
  })
  public createTweet(
    @Body() createTweetdto: CreateTweetDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tweetService.createTweet(
      createTweetdto,
      this.getActiveUser(req),
    );
  }

  @Patch('update-tweet')
  @RequirePermissions(Permission.TWEETS_UPDATE)
  @ApiOperation({ summary: 'Update an existing tweet (owner or admin)' })
  @ApiResponse({ status: 200, description: 'Tweet updated successfully' })
  @ApiResponse({ status: 400, description: 'Bad request / Validation failure' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — a valid token is required',
  })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — only the owner or an admin may update this tweet',
  })
  public updateTweet(
    @Body() updateTweetDto: UpdateTweetDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tweetService.updateTweet(
      updateTweetDto,
      this.getActiveUser(req),
      req.ip,
    );
  }

  @Delete(':id')
  @RequirePermissions(Permission.TWEETS_DELETE)
  @ApiOperation({ summary: 'Delete a specific tweet by ID (owner or admin)' })
  @ApiResponse({ status: 200, description: 'Tweet deleted successfully' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — a valid token is required',
  })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — only the owner or an admin may delete this tweet',
  })
  public DeleteTweet(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tweetService.DeleteTweet(id, this.getActiveUser(req), req.ip);
  }

  private getActiveUser(req: AuthenticatedRequest): ActiveUserData {
    const user = req[REQUEST_USER_KEY];
    const sub = Number(user?.sub);
    if (!user || !Number.isSafeInteger(sub) || sub < 1) {
      throw new UnauthorizedException('Authenticated user identity is missing');
    }
    return user;
  }
}
