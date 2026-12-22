// Fork only, in plain English: upstream's message catalogs don't have these.
/* eslint-disable lingui/no-unlocalized-strings */
import { PasswordInput } from '@aiostreams/ui/password-input';
import type { KeyState } from '@/lib/episode-ratings';
import { omdbKey, useOmdbKeyState } from '@/lib/omdb';
import { useSetting } from '@/lib/settings';
import { tmdbKey, useTmdbKeyState } from '@/lib/tmdb';

const states = (site: string) => ({
  checking: 'Checking the key…',
  works: 'The key works.',
  refused: `${site} refused this key. Check that all of it was copied.`,
  limit: 'The key has reached its limit for today.',
  unreachable: `${site} can’t be reached to check the key.`,
});

const OMDB: Record<KeyState, string> = {
  ...states('OMDb'),
  none: 'Only needed where your server has no IMDb ratings of its own. Get a free key at omdbapi.com/apikey.aspx and paste it here.',
};

const TMDB: Record<KeyState, string> = {
  ...states('TMDB'),
  none: 'Shows TMDB’s ratings where there are none from IMDb. Get a free key at themoviedb.org, under Settings, API.',
};

export function OmdbKeyRow() {
  const [key, setKey] = useSetting(omdbKey);
  return (
    <PasswordInput
      label="OMDb key for IMDb episode ratings"
      help={`${OMDB[useOmdbKeyState()]} The key is kept on this device only.`}
      autoComplete="off"
      spellCheck={false}
      value={key}
      onValueChange={(value) => setKey(value.trim())}
    />
  );
}

export function TmdbKeyRow() {
  const [key, setKey] = useSetting(tmdbKey);
  const [omdb] = useSetting(omdbKey);
  return (
    <PasswordInput
      label="TMDB key for episode ratings"
      help={`${TMDB[useTmdbKeyState()]}${key && omdb ? ' Not used while there is an OMDb key.' : ''} The key is kept on this device only. This product uses the TMDB API but is not endorsed or certified by TMDB.`}
      autoComplete="off"
      spellCheck={false}
      value={key}
      onValueChange={(value) => setKey(value.trim())}
    />
  );
}
