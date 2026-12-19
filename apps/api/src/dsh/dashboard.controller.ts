import { Controller, Get } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { Access } from '../auth/decorators';
import { DashboardService } from './dashboard.service';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly s: DashboardService) {}

  /** Live figures for the signed-in user's own work and scope; empty when they hold none of the permissions behind them. */
  @Get()
  home(@Access() a: AccessContext) {
    return this.s.home(a);
  }
}
