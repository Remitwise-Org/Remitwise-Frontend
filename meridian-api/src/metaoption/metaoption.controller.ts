import { Body, Controller, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { MetaoptionService } from './metaoption.service';
import { CreatePostMetaOptionsDto } from './dto/create-post-meta-options.dto';
import { RequirePermissions } from 'src/auth/decorators/permissions/permissions.decorator';
import { Permission } from 'src/auth/enums/permission.enum';

@ApiTags('Meta Options')
@ApiBearerAuth()
@Controller('meta-options')
export class MetaoptionController {
  constructor(private readonly metaService: MetaoptionService) {}

  @Post()
  @RequirePermissions(Permission.META_OPTIONS_CREATE)
  @ApiOperation({
    summary: 'Create post meta options (moderator or admin only)',
  })
  @ApiResponse({
    status: 201,
    description: 'Meta options created successfully',
  })
  @ApiResponse({ status: 400, description: 'Bad request / Validation failure' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — a valid token is required',
  })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — missing meta-options:create permission',
  })
  public createMeta(@Body() createPostMetadto: CreatePostMetaOptionsDto) {
    return this.metaService.createMeta(createPostMetadto);
  }
}
