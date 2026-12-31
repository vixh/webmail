import { NextRequest, NextResponse } from 'next/server';
import { readAiRequest, openJmap, NO_STORE, aiFail } from '@/lib/ai/request';
import { loadAgentConfig } from '@/lib/ai/agent';
import { eligible, finishBooking } from '@/lib/ai/booking';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const input = await readAiRequest(request, 9000);
  if (input instanceof NextResponse) return input;
  const {creds,emailId,body} = input;
  const agent = loadAgentConfig();
  if (!agent || !eligible(creds)) return aiFail(403, 'Booking unavailable');
  try {
    const reply = await finishBooking(agent.key, creds.username, emailId, body, () => openJmap(creds));
    return NextResponse.json(reply,{headers:NO_STORE});
  } catch {
    return aiFail(502, 'Booking status unknown');
  }
}
