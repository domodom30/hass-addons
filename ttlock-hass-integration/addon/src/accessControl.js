/**
 * Source-IP filtering.
 *
 * With `host_network: true` the Ingress port (55099) listens on every host interface,
 * LAN included. Only the Supervisor Ingress proxy (and loopback, for development) may
 * reach it: Home Assistant authentication is done by that proxy, not by the add-on.
 *
 * Must cover BOTH entry points: Express requests AND WebSocket upgrades (`/api`), which
 * `ws` handles without going through Express middleware.
 *
 * Dependency-free so it can be tested without node_modules.
 */

/** Supervisor Ingress proxy (IPv4 and IPv4-mapped) + loopback. */
export const DEFAULT_ALLOWED_IPS = Object.freeze(['172.30.32.2', '::ffff:172.30.32.2', '::1', '::ffff:127.0.0.1']);

/**
 * @param {string|undefined} address adresse distante (req.ip / socket.remoteAddress)
 * @param {readonly string[]} [allowed]
 * @returns {boolean}
 */
export function isAllowedAddress(address, allowed = DEFAULT_ALLOWED_IPS) {
  return typeof address === 'string' && allowed.includes(address);
}

/**
 * Async `verifyClient` hook for `new WebSocket.Server(...)`: rejects the upgrade with
 * 403 when the source address is not allowed.
 * @param {readonly string[]} [allowed]
 * @returns {(info: {req: import('node:http').IncomingMessage}, cb: (ok: boolean, code?: number, message?: string) => void) => void}
 */
export function createWsVerifyClient(allowed = DEFAULT_ALLOWED_IPS) {
  return (info, cb) => {
    const address = info?.req?.socket?.remoteAddress;
    if (isAllowedAddress(address, allowed)) {
      cb(true);
      return;
    }
    console.warn('WebSocket connection refused from', address);
    cb(false, 403, 'Denied');
  };
}
