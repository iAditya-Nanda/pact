import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json(
    { error: "Text-to-speech is disabled." },
    { status: 410 }
  );
}
