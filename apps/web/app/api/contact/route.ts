import { NextResponse } from 'next/server';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { name, email, company, interest, message } = body || {};

    if (!email || !name) {
      return NextResponse.json(
        { error: 'Name and email are required.' },
        { status: 400 },
      );
    }

    const upstream = await fetch('https://formsubmit.co/ajax/support@selixes.com', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        name,
        email,
        company: company || 'N/A',
        interest: interest || 'pilot',
        message: message || 'No additional details provided.',
        _subject: `Selixes ${interest || 'Pilot'} Inquiry — ${company || name}`,
        _template: 'table',
      }),
    });

    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok || data.success === 'false') {
      return NextResponse.json(
        { error: data.message || 'Failed to deliver inquiry.' },
        { status: 502 },
      );
    }

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: 'Unable to send inquiry right now.' },
      { status: 500 },
    );
  }
}
