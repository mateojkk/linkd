import { NextResponse } from "next/server";
import { validateRelayOrigin } from "@/lib/relay-policy";
import { getSessionSecret, verifySessionValue } from "@/lib/session-cookie";
import {
  getEmailLinkByContract,
  getEmailLinkByCredentialId,
  updateUserProfile,
} from "@/lib/smart-account-births";

export const dynamic = "force-dynamic";

function readCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

async function getAuthenticatedRecord(request: Request) {
  const secret = getSessionSecret();
  if (!secret) return { authenticated: false as const, sub: null, rec: null };
  const token = readCookie(request.headers.get("cookie"), "linkd_party");
  const session = await verifySessionValue(token, secret);
  if (!session || (session.mode !== "privy" && session.mode !== "smart-account")) {
    return { authenticated: false as const, sub: null, rec: null };
  }
  const rec =
    session.mode === "privy" && session.sub.startsWith("did:privy:")
      ? await getEmailLinkByCredentialId(session.sub)
      : await getEmailLinkByContract(session.sub);
  return { authenticated: true as const, sub: session.sub, rec };
}

export async function GET(request: Request) {
  const auth = await getAuthenticatedRecord(request);
  if (!auth.authenticated || !auth.sub) {
    return NextResponse.json({ ok: false, error: "Not authenticated." }, { status: 401 });
  }
  const rec = auth.rec;
  if (!rec) {
    return NextResponse.json({
      ok: true,
      profile: {
        contractId: auth.sub,
        email: null,
        displayName: null,
        username: null,
        bio: null,
        avatarColor: null,
      },
    });
  }
  return NextResponse.json({
    ok: true,
    profile: {
      contractId: rec.contractId,
      email: rec.email,
      displayName: rec.displayName || null,
      username: rec.username || null,
      bio: rec.bio || null,
      avatarColor: rec.avatarColor || null,
    },
  });
}

export async function PATCH(request: Request) {
  const originCheck = validateRelayOrigin(
    request.headers.get("origin"),
    request.url,
    process.env.ALLOWED_RELAY_ORIGINS
  );
  if (!originCheck.ok) {
    return NextResponse.json({ ok: false, error: originCheck.error }, { status: 403 });
  }

  const auth = await getAuthenticatedRecord(request);
  if (!auth.authenticated || !auth.sub) {
    return NextResponse.json({ ok: false, error: "Not authenticated." }, { status: 401 });
  }
  if (!auth.rec) {
    return NextResponse.json(
      { ok: false, code: "NOT_FOUND", error: "Account profile not found. Link your email first." },
      { status: 404 }
    );
  }

  let body: {
    displayName?: string;
    username?: string | null;
    bio?: string;
    avatarColor?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const result = await updateUserProfile(auth.rec.contractId, {
    displayName: body.displayName,
    username: body.username,
    bio: body.bio,
    avatarColor: body.avatarColor,
  });

  if (!result.ok) {
    const status =
      result.code === "NOT_FOUND"
        ? 404
        : result.code === "USERNAME_TAKEN"
          ? 409
          : 400;
    return NextResponse.json(
      { ok: false, code: result.code, error: result.error },
      { status }
    );
  }

  const rec = result.record;
  return NextResponse.json({
    ok: true,
    profile: {
      contractId: rec.contractId,
      email: rec.email,
      displayName: rec.displayName || null,
      username: rec.username || null,
      bio: rec.bio || null,
      avatarColor: rec.avatarColor || null,
    },
  });
}
