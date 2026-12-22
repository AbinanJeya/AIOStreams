// Fork only, in plain English: upstream's message catalogs don't have these.
/* eslint-disable lingui/no-unlocalized-strings */
import { cn } from '@aiostreams/ui/core/styling';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import type { EpisodeRating } from '@/lib/tmdb';

const LOOKS: [from: number, look: string][] = [
  [9, 'bg-emerald-800 text-white'],
  [8, 'bg-green-600 text-white'],
  [7.5, 'bg-yellow-400 text-gray-950'],
  [7, 'bg-amber-500 text-gray-950'],
  [6, 'bg-red-600 text-white'],
  [0, 'bg-purple-900 text-white'],
];

/** The season at a glance: every episode's rating, coloured by how good it is. */
export function EpisodeRatings({
  episodes,
  ratings,
  onSelect,
}: {
  episodes: BaseItemDto[];
  ratings: Map<string, EpisodeRating>;
  onSelect: (episode: BaseItemDto) => void;
}) {
  const rated = episodes.filter((e) => ratings.has(e.Id!));
  if (!rated.length) return null;
  const average =
    rated.reduce((sum, e) => sum + ratings.get(e.Id!)!.value, 0) / rated.length;
  return (
    <div data-ui="episode-ratings" className="space-y-2">
      <p className="text-sm text-[--muted]">
        TMDB ratings · season average {average.toFixed(1)}
      </p>
      <div className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto p-0.5">
        {episodes.map((episode) => {
          const rating = ratings.get(episode.Id!);
          const shown = rating?.value.toFixed(1);
          return (
            <button
              key={episode.Id}
              type="button"
              data-ui="episode-rating"
              title={`${episode.IndexNumber}. ${episode.Name}${rating ? ` · ${shown} from ${rating.votes} votes` : ' · not rated'}`}
              onClick={() => onSelect(episode)}
              className={cn(
                'flex w-14 flex-col items-center rounded-lg py-1 leading-tight transition-transform hover:scale-105',
                rating
                  ? LOOKS.find(([from]) => Number(shown) >= from)![1]
                  : 'bg-gray-800 text-[--muted]'
              )}
            >
              <span className="text-[11px] opacity-80">
                E{episode.IndexNumber}
              </span>
              <span className="text-sm font-semibold">{shown ?? '–'}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
