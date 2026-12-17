import { Controller, Get } from '@nestjs/common';
import { Public } from './auth/decorators';
import { DbService } from './common/db.service';

@Controller('health')
export class HealthController {
  constructor(private readonly db: DbService) {}

  @Public()
  @Get()
  async health() {
    await this.db.pool.query('select 1');
    return { status: 'ok' };
  }
}
