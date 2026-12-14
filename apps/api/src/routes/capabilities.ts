import { Router } from 'express';
import { computerKind, getEdition } from '../lib/edition';
import { selfHostPool } from '../lib/computer/config';
import { computerClient } from '../lib/computer/provider';

/**
 * GET /capabilities: what this instance offers, for the web app to decide
 * what to show at runtime (not only at build time). Public and secret-free.
 *
 *   edition       self_host | desktop (docs/editions.md)
 *   computer      a computer service is configured (docs/computer.md).
 *   computerKind  which computer runs the agent's work: local (desktop: this
 *                 device) | self (the server running the open-source code).
 *                 Ajustes → Computadora.
 *   computerPool  self-host only: the admin turned on per-user isolated
 *                 computers (COMPUTER_POOL_ENABLED). Always false elsewhere.
 */
const router = Router();

router.get('/', (_req, res) => {
  const edition = getEdition();
  res.json({
    edition,
    computer: computerClient() !== null,
    computerKind: computerKind(edition),
    computerPool: edition === 'self_host' && selfHostPool() !== null,
  });
});

export default router;
