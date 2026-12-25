/* eslint-disable lingui/no-unlocalized-strings -- fork only */
import { useAiUpscalersReady } from '@/lib/hosts/shell/ai-upscalers';
import { toast } from '@/lib/toast';

const say = () =>
  void toast.success('AI upscalers are ready', {
    description: 'They turn on by themselves for anime and older movies.',
  });

/** Fork: says when the desktop app has its AI upscalers, which it fetches in the background. */
export function AiUpscalersNotice() {
  useAiUpscalersReady(say);
  return null;
}
