// Fork only, in plain English: upstream's message catalogs don't have these.
/* eslint-disable lingui/no-unlocalized-strings */
import { PasswordInput } from '@aiostreams/ui/password-input';
import { useSetting } from '@/lib/settings';
import { tmdbKey, useKeyState, type KeyState } from '@/lib/tmdb';

const STATES: Record<KeyState, string> = {
  none: 'Shows what each episode is rated on a show’s page. Get a free key at themoviedb.org, under Settings, API, and paste it here.',
  checking: 'Checking the key…',
  works: 'The key works. Episode ratings show on each show’s page.',
  refused: 'TMDB refused this key. Check that all of it was copied.',
  unreachable: 'TMDB can’t be reached to check the key.',
};

export function TmdbKeyRow() {
  const [key, setKey] = useSetting(tmdbKey);
  return (
    <PasswordInput
      label="TMDB key for episode ratings"
      help={`${STATES[useKeyState()]} The key is kept on this device only. This product uses the TMDB API but is not endorsed or certified by TMDB.`}
      autoComplete="off"
      spellCheck={false}
      value={key}
      onValueChange={(value) => setKey(value.trim())}
    />
  );
}
