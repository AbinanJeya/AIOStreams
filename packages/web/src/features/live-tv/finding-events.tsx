import { Trans } from '@lingui/react/macro';
import { LuLoaderCircle } from 'react-icons/lu';

/** Fork: over a list of events still being read, which can take some seconds the first time. */
export const FindingEvents = () => (
  <p
    data-ui="live-finding"
    className="flex items-center gap-2 px-3 py-2 text-sm font-semibold text-gray-300"
  >
    <LuLoaderCircle className="flex-none animate-spin text-lg" />
    <Trans>Finding events in all your groups…</Trans>
  </p>
);
