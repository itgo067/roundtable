import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { getConnectorIcon } from '../lib/mcp/icons';

/**
 * GET /mcp/directory/:id/icon — a connector's logo (lib/mcp/icons.ts).
 * Public on purpose: an <img> cannot send the bearer token, and it only serves
 * logos of directory entries, never user data.
 */
const router = Router();

const iconLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: { error: 'Too many requests' },
});

router.get('/directory/:id/icon', iconLimiter, async (req, res) => {
  const id = String(req.params.id);
  if (!/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(id)) {
    res.status(404).end();
    return;
  }
  const icon = await getConnectorIcon(id);
  if (!icon) {
    res.set('Cache-Control', 'public, max-age=3600').status(404).end();
    return;
  }
  res
    .set({
      'Content-Type': icon.contentType,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
    })
    .send(icon.body);
});

export default router;
