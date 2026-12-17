import { createApp } from './bootstrap';
import { loadConfig } from './common/config';

async function main() {
  const config = loadConfig();
  const app = await createApp(config);
  await app.listen(config.PORT);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
