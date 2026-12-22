import React from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { QrCode } from '@/components/qr-code';
import { currentHost } from '@/lib/hosts';
import type { PhoneState } from '@/lib/phone-setup';
import { useLatest } from '@/hooks/use-latest';

/** Fork: a code a phone scans to go on signing in there. Nothing where the app has no such page. */
export function PhoneCode({
  state,
  onServer,
}: {
  state: PhoneState;
  onServer?: (address: string) => void;
}) {
  const phone = currentHost().phoneSetup;
  const [url, setUrl] = React.useState<string | null>(null);
  const latest = useLatest(onServer);
  React.useEffect(
    () =>
      phone?.listen({
        url: setUrl,
        server: (address) => latest.current?.(address),
      }),
    [phone, latest]
  );
  const { server, code, problem } = state;
  React.useEffect(
    () => phone?.tell({ server, code, problem }),
    [phone, server, code, problem]
  );
  if (!url) return null;
  return (
    <div data-ui="phone-code" className="w-48 shrink-0 space-y-3 text-center">
      <QrCode
        text={url}
        label={t`QR code to sign in with a phone`}
        className="mx-auto size-40 rounded-lg"
      />
      <p className="text-sm text-[--muted]">
        <Trans>
          Or scan this with a phone on the same Wi-Fi to sign in there.
        </Trans>
      </p>
    </div>
  );
}
