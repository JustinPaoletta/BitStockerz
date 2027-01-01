import { Controller, Get, NotFoundException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { AppConfigService } from '../config/app-config.service';
import { APPLE_ASSOCIATION_PATH } from '../common/http/api-prefix';

@ApiExcludeController()
@Controller(APPLE_ASSOCIATION_PATH)
export class AssociatedDomainsController {
  constructor(private readonly config: AppConfigService) {}

  @Get()
  getAppleAssociation() {
    const apps = this.config.server.iosAssociatedAppIds;
    if (apps.length === 0) throw new NotFoundException();
    return { webcredentials: { apps } };
  }
}
