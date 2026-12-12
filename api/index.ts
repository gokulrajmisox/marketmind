import type { IncomingMessage, ServerResponse } from 'node:http';
import { getMarketMindApp } from '../app';

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const app = await getMarketMindApp();
  app(req as never, res as never);
}
