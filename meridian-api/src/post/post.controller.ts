import {
  Body,
  Controller,
  Delete,
  Patch,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { PostsService } from './provider/post.service';
import { CreatePostDto } from './dto/create-post.dto';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { PatchPostDto } from './dto/patch-post.dto';
import { GetPostsDto } from './dto/get-posts.dto';
import { RequirePermissions } from 'src/auth/decorators/permissions/permissions.decorator';
import { Permission } from 'src/auth/enums/permission.enum';
import { REQUEST_USER_KEY } from 'src/auth/constant/auth-constant';
import { ActiveUserData } from 'src/auth/interfaces/active-user-data.interface';

type AuthenticatedRequest = {
  [REQUEST_USER_KEY]?: ActiveUserData;
  ip?: string;
};

@ApiTags('Posts')
@ApiBearerAuth()
@Controller('posts')
export class PostController {
  constructor(private readonly postService: PostsService) {}

  @Get('/:id?')
  @RequirePermissions(Permission.POSTS_READ)
  @ApiOperation({
    summary: 'Fetch all posts with optional filtering and pagination',
  })
  @ApiResponse({ status: 200, description: 'Successfully retrieved posts' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — a valid token is required',
  })
  public getPosts(@Query() getPostDto: GetPostsDto) {
    return this.postService.FindAllposts(getPostDto);
  }

  @Post()
  @ApiOperation({ summary: 'Create a new post' })
  @ApiResponse({ status: 201, description: 'Post created successfully' })
  @ApiResponse({ status: 400, description: 'Bad request / Validation failure' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — a valid token is required',
  })
  @RequirePermissions(Permission.POSTS_CREATE)
  public Createpost(
    @Body() createpostdto: CreatePostDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.postService.createPost(createpostdto, this.getActiveUser(req));
  }

  @Delete()
  @RequirePermissions(Permission.POSTS_DELETE)
  @ApiOperation({ summary: 'Soft-delete a post (issue #427)' })
  @ApiResponse({ status: 200, description: 'Post soft-deleted successfully' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — a valid token is required',
  })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — only the author or an admin may delete this post',
  })
  public deleteOne(
    @Query('id', ParseIntPipe) id: number,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.postService.deleteOne(id, this.getActiveUser(req), req.ip);
  }

  @Post('/:id/restore')
  @RequirePermissions(Permission.POSTS_DELETE)
  @ApiOperation({ summary: 'Restore a soft-deleted post by ID' })
  @ApiResponse({ status: 200, description: 'Post restored successfully' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — a valid token is required',
  })
  @ApiResponse({
    status: 403,
    description:
      'Forbidden — only the author or an admin may restore this post',
  })
  @ApiResponse({
    status: 404,
    description: 'Post not found or not soft-deleted',
  })
  public restorePost(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.postService.restorePost(id, this.getActiveUser(req), req.ip);
  }

  @Patch()
  @RequirePermissions(Permission.POSTS_UPDATE)
  @ApiOperation({ summary: 'Update an existing post' })
  @ApiResponse({ status: 200, description: 'Post updated successfully' })
  @ApiResponse({ status: 400, description: 'Bad request / Validation failure' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — a valid token is required',
  })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — only the author or an admin may update this post',
  })
  public updatePostTag(
    @Body() patchPostDto: PatchPostDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.postService.UpdatePost(
      patchPostDto,
      this.getActiveUser(req),
      req.ip,
    );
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
