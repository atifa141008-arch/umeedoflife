import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: Request) {
  if (
    request.headers.get("content-type")?.split(";")[0] !== "application/json"
  ) {
    return NextResponse.json({ error: "Use JSON." }, { status: 415 });
  }
  const input = await request.json().catch(() => null);
  if (
    !input ||
    !["cod", "checkout"].includes(input.op) ||
    !Array.isArray(input.body?.items)
  ) {
    return NextResponse.json({ error: "Invalid checkout." }, { status: 400 });
  }
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user)
    return NextResponse.json(
      { error: "Please sign in again." },
      { status: 401 },
    );
  const { data, error } = await db.rpc("uol_payment", {
    op: input.op,
    body: input.body,
  });
  if (error)
    return NextResponse.json(
      {
        error:
          error.code === "P0001"
            ? error.message
            : "Check your cart and try again.",
      },
      { status: 409 },
    );
  return NextResponse.json(
    { id: data },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
