import { Request, Response } from 'express';
import { getGeminiPoolStats } from './utils/trafficController.js';

export default function handler(_req: Request, res: Response) {
  const stats = getGeminiPoolStats();
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.status(200).json({
    serverProxyActive: true,
    poolConfigured: stats.totalConfiguredKeys > 0,
    healthyLanes: stats.healthyKeys,
    totalLanes: stats.totalConfiguredKeys,
  });
}
