import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getServerApiBaseUrl } from '@/lib/server-api-url';
import { SESSION_COOKIE_NAME } from '@/lib/session-cookie';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const cookieStore = await cookies();
  const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (!sessionCookie) {
    redirect('/login');
  }

  const apiBase = getServerApiBaseUrl();
  try {
    const res = await fetch(`${apiBase}/api/v1/auth/me`, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}` },
      cache: 'no-store',
    });
    if (res.ok) {
      redirect('/dashboard');
    }
  } catch {
    // Fall through to /login when API is unavailable
  }

  redirect('/login');
}
