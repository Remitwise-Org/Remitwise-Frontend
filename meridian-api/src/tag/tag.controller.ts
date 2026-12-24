import { Body, Controller, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { TagsService } from './tags.service';
import { CreateTagDto } from './dto/create-tag.dto';
import { RequirePermissions } from 'src/auth/decorators/permissions/permissions.decorator';
import { Permission } from 'src/auth/enums/permission.enum';

@ApiTags('Tags')
@ApiBearerAuth()
@Controller('tag')
export class TagController {
  constructor(private readonly tagService: TagsService) {}

  @Post()
  @RequirePermissions(Permission.TAGS_CREATE)
  @ApiOperation({ summary: 'Create a new tag (moderator or admin only)' })
  @ApiResponse({ status: 201, description: 'Tag created successfully' })
  @ApiResponse({ status: 400, description: 'Bad request / Validation failure' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — a valid token is required',
  })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — missing tags:create permission',
  })
  public createTag(@Body() createTagDto: CreateTagDto) {
    return this.tagService.createTag(createTagDto);
  }
}
