import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../common/config';

const KEY = /^\d{4}\/\d{2}\/[0-9a-f-]{36}$/;

/**
 * Keeps uploaded file contents on disk under FILE_STORAGE_DIR, named by a random key; the
 * database holds the key, the original name and the checksum. Another driver (object storage)
 * can replace this class without changing callers.
 */
@Injectable()
export class FileStore {
  private readonly root: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.root = path.resolve(config.FILE_STORAGE_DIR);
  }

  async put(content: Buffer): Promise<string> {
    const now = new Date();
    const key = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}`;
    const file = this.pathOf(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content, { flag: 'wx', mode: 0o600 });
    return key;
  }

  read(key: string): Promise<Buffer> {
    return readFile(this.pathOf(key));
  }

  /** Removes contents whose database row was never written (the transaction failed). */
  async discard(key: string): Promise<void> {
    await rm(this.pathOf(key), { force: true });
  }

  private pathOf(key: string): string {
    if (!KEY.test(key)) throw new Error('bad storage key');
    return path.join(this.root, key);
  }
}
