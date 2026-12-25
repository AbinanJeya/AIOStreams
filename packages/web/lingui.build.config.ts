import { defineConfig } from '@lingui/cli';
import { formatter } from '@lingui/format-po';
import config from './lingui.config';
import { titleCase } from './title-case';

const po = formatter({ lineNumbers: false });

/**
 * Lingui shows fuzzy entries as translated. Only the loader reads this:
 * extract would empty them in the files. The fork's capitals are added here
 * too, so the files keep upstream's.
 */
export default defineConfig({
  ...config,
  format: {
    ...po,
    async parse(content, ctx) {
      const catalog = await po.parse(content, ctx);
      for (const message of Object.values(catalog)) {
        const flags = message.extra?.flags;
        if (Array.isArray(flags) && flags.includes('fuzzy'))
          message.translation = '';
      }
      if (ctx.locale?.split('-')[0] === 'en') {
        const messages = Object.values(catalog);
        titleCase(messages.map((m) => m.translation ?? '')).forEach(
          (text, i) => (messages[i].translation = text)
        );
      }
      return catalog;
    },
  },
});
