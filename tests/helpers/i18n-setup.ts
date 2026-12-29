import { zhCN } from '../../core/i18n/resources/zh-CN';
import { primeLocaleCatalog } from '../../entrypoints/sidepanel/i18n';

// Prime the default locale catalog in tests so component tests that render
// sidepanel pages directly without <I18nProvider> receive synchronous translations
// without bundling either locale catalog into the production sidepanel shell.
primeLocaleCatalog('zh-CN', zhCN);
