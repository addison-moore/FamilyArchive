"use server";

import {
  clientIp,
  consumeRateLimit,
  describeRetryAfter,
  getTreeRole,
  hashPassword,
  isAuthError,
  REGISTER_PER_IP,
  requireUser,
  signIn,
} from "@familyarchive/auth";
import { getDb, treeMemberships, users } from "@familyarchive/db";
import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { recordAudit } from "@/lib/audit";
import { consumeInvite, getValidInvite } from "@/lib/invites";
import { registrationSchema } from "@/lib/users";

class InviteJoinRollback extends Error {
  constructor(readonly reason: "invalid_invite" | "email_exists" | "already_member") {
    super(reason);
  }
}

/** Logged-in user accepts an invite. */
export async function acceptInviteAction(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  const invitePath = `/invite/${encodeURIComponent(token)}`;
  const user = await requireUser();
  const invite = await getValidInvite(token);
  if (!invite) redirect(invitePath);

  let membershipId: string;
  try {
    membershipId = await getDb().transaction(async (tx) => {
      // Existing members keep their role without burning a single-use invite.
      const existing = await tx
        .select({ id: treeMemberships.id })
        .from(treeMemberships)
        .where(and(eq(treeMemberships.treeId, invite.treeId), eq(treeMemberships.userId, user.id)))
        .limit(1);
      if (existing[0]) throw new InviteJoinRollback("already_member");

      const consumed = await consumeInvite(tx, invite.id);
      if (!consumed) throw new InviteJoinRollback("invalid_invite");

      const joined = await tx
        .insert(treeMemberships)
        .values({ treeId: invite.treeId, userId: user.id, role: invite.role })
        .onConflictDoNothing()
        .returning({ id: treeMemberships.id });
      if (!joined[0]) throw new InviteJoinRollback("already_member");
      return joined[0].id;
    });
  } catch (error) {
    if (error instanceof InviteJoinRollback) {
      if (error.reason === "already_member" || (await getTreeRole(user, invite.treeId))) {
        redirect(`/trees/${invite.treeId}`);
      }
      redirect(invitePath);
    }
    throw error;
  }

  await recordAudit({
    treeId: invite.treeId,
    actorId: user.id,
    action: "membership.joined",
    targetType: "membership",
    targetId: membershipId,
    summary: `Joined as ${invite.role} through an invite link`,
    metadata: { inviteId: invite.id },
  });
  redirect(`/trees/${invite.treeId}`);
}

/** New user registers through an invite link (the only open registration path). */
export async function registerViaInviteAction(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  const invitePath = `/invite/${encodeURIComponent(token)}`;

  // Bounded per source address: an invite link is a bearer token, so anyone
  // holding one can create accounts until it expires.
  const ip = clientIp(await headers());
  if (ip !== "unknown") {
    const limit = await consumeRateLimit(`register:ip:${ip}`, REGISTER_PER_IP);
    if (!limit.allowed) {
      const message = `Too many attempts. Try again ${describeRetryAfter(limit.retryAfterSeconds)}.`;
      redirect(`${invitePath}?error=${encodeURIComponent(message)}`);
    }
  }

  const invite = await getValidInvite(token);
  if (!invite) redirect(invitePath);

  const parsed = registrationSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? "Invalid input";
    redirect(`${invitePath}?error=${encodeURIComponent(message)}`);
  }

  // Hash before taking a database transaction so argon2id never holds row locks.
  const passwordHash = await hashPassword(parsed.data.password);

  let joined: { userId: string; membershipId: string };
  try {
    joined = await getDb().transaction(async (tx) => {
      const created = await tx
        .insert(users)
        .values({
          name: parsed.data.name,
          email: parsed.data.email,
          passwordHash,
          role: "user",
        })
        .onConflictDoNothing({ target: users.email })
        .returning({ id: users.id });
      const userId = created[0]?.id;
      if (!userId) throw new InviteJoinRollback("email_exists");

      // Claiming the invite inside the same transaction means a losing race on
      // a single-use link rolls back the user row rather than leaving an orphan.
      const consumed = await consumeInvite(tx, invite.id);
      if (!consumed) throw new InviteJoinRollback("invalid_invite");

      const membershipRows = await tx
        .insert(treeMemberships)
        .values({ treeId: invite.treeId, userId, role: invite.role })
        .returning({ id: treeMemberships.id });
      return { userId, membershipId: membershipRows[0]!.id };
    });
  } catch (error) {
    if (error instanceof InviteJoinRollback) {
      if (error.reason === "email_exists") {
        const message = "Email already registered — sign in instead, then open this link again.";
        redirect(`${invitePath}?error=${encodeURIComponent(message)}`);
      }
      redirect(invitePath);
    }
    throw error;
  }

  await recordAudit({
    treeId: invite.treeId,
    actorId: joined.userId,
    action: "membership.joined",
    targetType: "membership",
    targetId: joined.membershipId,
    summary: `Joined as ${invite.role} through an invite link`,
    metadata: { inviteId: invite.id },
  });

  try {
    await signIn("credentials", {
      email: parsed.data.email,
      password: parsed.data.password,
      redirectTo: `/trees/${invite.treeId}`,
    });
  } catch (error) {
    if (isAuthError(error)) redirect("/login");
    throw error;
  }
}
