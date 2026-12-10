import { NextResponse } from "next/server";
import { listAllModels, PROVIDER_CATALOG } from "@batchpilot/providers";

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: "batchpilot",
    version: "1.0.0",
    providers: Object.keys(PROVIDER_CATALOG),
    models: listAllModels(),
  });
}
