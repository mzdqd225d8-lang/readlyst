import { resolve } from 'node:path';

const env = process.env;

export const config = {
  port: Number(env.PORT ?? 8788),
  host: env.HOST ?? '0.0.0.0',
  dataDir: resolve(env.DATA_DIR ?? './data'),
  downloadsDir: resolve(env.DOWNLOADS_DIR ?? '/downloads'),
  dockDir: resolve(env.BOOK_DOCK_DIR ?? '/book-dock'),
  webDir: resolve(import.meta.dirname, '../web/dist'),
  hardcoverUrl: env.HARDCOVER_API_URL ?? 'https://api.hardcover.app/v1/graphql',
  telegramUrl: env.TELEGRAM_API_URL ?? 'https://api.telegram.org',
  /** Seconds a finished download must sit unchanged before it is copied, when no client reports on it. */
  settleSeconds: Number(env.SETTLE_SECONDS ?? 120),
  tickSeconds: Number(env.TICK_SECONDS ?? 15),
};
