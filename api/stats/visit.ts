import type { IncomingMessage, ServerResponse } from 'node:http';
import { recordVisit } from '../_statsDb.js';

type ApiRequest = IncomingMessage & { method?: string; body?: unknown };
type ApiResponse = ServerResponse;

function sendJson(res: ApiResponse, statusCode: number, payload: unknown): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  try {
    const stats = await recordVisit();
    sendJson(res, 200, stats);
  } catch (err) {
    console.error('Failed to record visit:', err);
    sendJson(res, 500, { error: 'Failed to record visit' });
  }
}
