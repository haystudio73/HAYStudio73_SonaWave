import type { IncomingMessage, ServerResponse } from 'node:http';
import { getUsageStats } from './_statsDb.js';

type ApiRequest = IncomingMessage & { method?: string; body?: unknown };
type ApiResponse = ServerResponse & {
  status?: (code: number) => ApiResponse;
  json?: (data: unknown) => void;
};

function sendJson(res: ApiResponse, statusCode: number, payload: unknown): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  try {
    const stats = await getUsageStats();
    sendJson(res, 200, stats);
  } catch (err) {
    console.error('Failed to read usage stats:', err);
    sendJson(res, 500, { error: 'Failed to read usage stats' });
  }
}
