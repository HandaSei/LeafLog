import type { NextFunction, Request, Response } from "express";
import { closeKioskStreams } from "../sse";
import { pool } from "../storage";
import {
  challengeDigest, newChallenge, validPublicKey, verifyDeviceProof, type DeviceBinding, type ProofPurpose,
} from "./kiosk-proof";

type Registration = DeviceBinding & { isLocked: boolean; offlineProtected: boolean };

// With no owner in an older client's request, never guess between businesses.
export async function getRegistration(deviceId: string, owner?: number): Promise<Registration | undefined> {
  const { rows } = await pool.query<Registration>(
    `SELECT k.id, k.owner_account_id AS "ownerAccountId", k.device_id AS "deviceId",
            k.restore_public_key AS "restorePublicKey", k.is_locked AS "isLocked",
            k.offline_protected AS "offlineProtected"
     FROM kiosk_devices k JOIN accounts a ON a.id = k.owner_account_id
     WHERE k.device_id = $1 AND ($2::integer IS NULL OR k.owner_account_id = $2)
       AND a.role IN ('manager','admin')
     ORDER BY k.restore_public_key IS NOT NULL DESC, k.id LIMIT 2`,
    [deviceId, owner],
  );
  return owner === undefined && rows.length !== 1 ? undefined : rows[0];
}

export async function issueChallenge(device: DeviceBinding, purpose: ProofPurpose) {
  const challenge = newChallenge();
  await pool.query(
    `WITH expired AS (DELETE FROM kiosk_challenges WHERE expires_at <= NOW())
     INSERT INTO kiosk_challenges (digest, expires_at) VALUES ($1, NOW() + INTERVAL '1 minute')`,
    [challengeDigest(device, purpose, challenge)],
  );
  return challenge;
}

// Check the registration generation, not just the browser's persistent ID.
// This also rejects sessions on other server instances and stale cookies after
// a device with the same ID is registered again.
export async function checkKioskRegistration(req: Request, res: Response, next: NextFunction) {
  const session = req.session;
  if (!session.steepinMode || !session.kioskDeviceId) return next();
  const device = await getRegistration(session.kioskDeviceId, session.userId);
  if (!device || (session.kioskRegistrationId && session.kioskRegistrationId !== device.id) ||
      (session.kioskAuth === "legacy" && device.restorePublicKey)) {
    session.destroy(() => res.status(401).json({ code: "DEVICE_REVOKED", message: "Device access removed" }));
    return;
  }
  if (!session.kioskRegistrationId) session.kioskRegistrationId = device.id;
  if (device.offlineProtected) session.offlineProtected = true;
  res.locals.kioskRegistration = device;
  next();
}

export async function consumeChallenge(
  device: DeviceBinding, purpose: ProofPurpose, challenge: string, signature: string,
) {
  const key = purpose.kind === "restore" ? device.restorePublicKey : purpose.publicKey;
  if (!key || !await verifyDeviceProof(key, challenge, signature)) return false;
  const result = await pool.query(
    "DELETE FROM kiosk_challenges WHERE digest = $1 AND expires_at > NOW() RETURNING digest",
    [challengeDigest(device, purpose, challenge)],
  );
  return result.rows.length === 1;
}

// A password login can recover a lost key. A valid pre-upgrade session can
// enroll once, but identifier-only recovery is never proof of device ownership.
export function canEnroll(req: Request, device: Registration) {
  const session = req.session;
  if (!session.steepinMode || session.kioskAuth === "legacy" ||
      session.userId !== device.ownerAccountId || session.kioskDeviceId !== device.deviceId ||
      session.kioskRegistrationId !== device.id) return false;
  return !device.restorePublicKey || (session.kioskAuth === "password" &&
    Date.now() - (session.kioskCredentialAt ?? 0) < 5 * 60_000);
}

export async function enrollRestoreKey(req: Request, res: Response) {
  const { ownerId, deviceId, publicKey, challenge, signature } = req.body ?? {};
  if (!req.session.steepinMode || ownerId !== req.session.userId ||
      !deviceId || deviceId !== req.session.kioskDeviceId || !validPublicKey(publicKey)) {
    return res.sendStatus(403);
  }
  const device = await getRegistration(deviceId, ownerId);
  if (!device || !canEnroll(req, device)) return res.sendStatus(403);
  const purpose: ProofPurpose = { kind: "enroll", sessionId: req.sessionID, publicKey };
  if (!challenge && !signature) return res.json({ challenge: await issueChallenge(device, purpose) });
  if (!await consumeChallenge(device, purpose, challenge, signature)) return res.sendStatus(403);

  // A concurrent replacement or removal invalidates an in-flight enrollment.
  const updated = await pool.query(
    `UPDATE kiosk_devices SET restore_public_key = $1
     WHERE id = $2 AND owner_account_id = $3 AND device_id = $4
       AND restore_public_key IS NOT DISTINCT FROM $5 RETURNING id`,
    [publicKey, device.id, ownerId, deviceId, device.restorePublicKey],
  );
  if (!updated.rows.length) return res.sendStatus(409);
  closeKioskStreams(device.id, true);
  delete req.session.kioskCredentialAt;
  return res.json({ enrolled: true });
}
