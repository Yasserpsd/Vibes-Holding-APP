import { useEffect, useRef } from 'react';

import { authApi } from '@/api/auth';
import { ApiError } from '@/api/client';
import { useAuth } from '@/auth/AuthProvider';
import { forgetReferral, useReferralCode } from '@/lib/referral';

/**
 * M313: a representative's code kept on the phone (his link, the Play referrer or the iPhone clipboard) reaches an
 * account that was born without it — the sign-up forms send it themselves when they showed it. The account must
 * still be open to a referrer (`inviteOpen`: no membership and nobody's referral yet); otherwise the code is dropped.
 * A refusal (unknown code, the member's own code) drops it too; only a network failure keeps it for the next try.
 */
const REFUSED = new Set(['invite_code', 'invite_unavailable', 'referral']);

export function ReferralClaim() {
  const { status, me, setMe } = useAuth();
  const code = useReferralCode(false);
  const busy = useRef(false);

  useEffect(() => {
    if (status !== 'signedIn' || !me || !code || busy.current) return;
    if (!me.inviteOpen) {
      forgetReferral();
      return;
    }
    busy.current = true;
    authApi
      .updateMe({ inviteCode: code })
      .then(({ me: next }) => {
        forgetReferral();
        setMe(next);
      })
      .catch((cause: unknown) => {
        // Only a verdict on the code itself drops it; a locked number (403 phone_required) or a busy server tries again later.
        if (cause instanceof ApiError && (REFUSED.has(cause.code) || cause.status === 400)) forgetReferral();
      })
      .finally(() => {
        busy.current = false;
      });
  }, [status, me, code, setMe]);

  return null;
}
