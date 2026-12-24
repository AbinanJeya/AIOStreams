import React from 'react';
import { useServerInfo } from '@/lib/jellyfin/server-info';
import { CachedImage } from './cached-image';

/** Fork: a server without a logo of its own sends the official one, which this fork's stands in for. */
const official = (logo: string) => /^https?:\/\/[^/]+\/logo\.png$/.test(logo);

/** The configuration's logo, or the product's when it has none or it fails. */
export function BrandLogo({ className }: { className?: string }) {
  const { name, logo } = useServerInfo();
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => setFailed(false), [logo]);
  return (
    <CachedImage
      data-ui="brand-logo"
      src={
        logo && !failed && !official(logo)
          ? logo
          : __STANDALONE__
            ? // Apart from the official logo an update finds saved under the plain address.
              './logo.png?fork'
            : '/logo.png'
      }
      alt={name ?? 'AIOAbzamer'}
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
