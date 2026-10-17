// Server-written audit trail (activity_logs; migration 0008 adds `target`).
// The actor comes from the live session, never the request body. Best-effort:
// a failed audit write never fails the action it describes.

import { insertDoc, newId } from "./d1.ts";
import { cleanLine, cleanText, isIpAddress } from "./sanitize.ts";

export interface AuditActor { uid: string; email?: string | null; name?: string | null }

export async function audit(req: Request, actor: AuditActor, action: string, target: string, details: string): Promise<void> {
  const ip = req.headers.get("CF-Connecting-IP");
  await insertDoc("activity_logs", {
    id: newId(),
    user_id: actor.uid,
    action,
    target: cleanLine(target, 200) || null,
    details: cleanText(details, 4000),
    ip: isIpAddress(ip) ? ip : null,
    user_email: actor.email || null,
    user_name: actor.name || null,
    user_agent: cleanLine(req.headers.get("user-agent") || "", 500) || null,
    created_at: new Date().toISOString(),
  }).catch((e) => console.warn("[audit] write failed:", (e as Error)?.message));
}
