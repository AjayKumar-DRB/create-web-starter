import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from './auth-provider';

function AuthHarness() {
  const { user, loading, setSession } = useAuth();
  return (
    <div>
      <span data-testid="state">{loading ? 'loading' : (user?.email ?? 'anon')}</span>
      <button
        type="button"
        onClick={() =>
          setSession(
            {
              id: 'u1',
              email: 'fresh@example.com',
              name: 'Fresh',
              role: 'USER',
              createdAt: '2026-01-01T00:00:00.000Z',
            },
            'csrf-token-123'
          )
        }
      >
        Login
      </button>
    </div>
  );
}

describe('AuthProvider hydration race protection', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ignores stale initial /auth/me failure after a newer login session is established', async () => {
    let rejectMountCheck: (err: unknown) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((_resolve, reject) => {
            rejectMountCheck = reject;
          })
      )
    );

    render(
      <AuthProvider>
        <AuthHarness />
      </AuthProvider>
    );

    expect(screen.getByTestId('state').textContent).toBe('loading');

    // User signs in before initial mount /auth/me settles
    await act(async () => {
      screen.getByRole('button', { name: 'Login' }).click();
    });
    expect(screen.getByTestId('state').textContent).toBe('fresh@example.com');

    // Late failure from stale mount check must NOT wipe fresh session
    await act(async () => {
      rejectMountCheck(new Error('401 Unauthorized'));
      await Promise.resolve();
    });
    expect(screen.getByTestId('state').textContent).toBe('fresh@example.com');
  });
});
