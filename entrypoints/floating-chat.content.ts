/**
 * Global floating-chat launcher.
 *
 * Injects a draggable chat ball on every page that opens an iframe to the
 * sidepanel chat surface. Gated by the `deepseek_pp_floating_chat_enabled`
 * storage key (default ON). Lives on its own content script so the DeepSeek-only
 * content script does not run on unrelated sites.
 */
import { createDiagnosticClientLogger } from '../core/diagnostics/client-logger';
import { startChatLauncherPageLifecycle } from './content/adapters/chat-launcher-page-lifecycle';

const floatingChatLogger = createDiagnosticClientLogger({
  context: 'floating-chat',
  defaultSource: 'floating-chat-launcher',
});

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  async main() {
    // The AI Studio++ context bar already runs on Google AI Studio.
    // Skip the global launcher there to avoid double-injection and visual overlap.
    if (location.hostname === 'aistudio.google.com') {
      return;
    }
    try {
      startChatLauncherPageLifecycle();
    } catch (error) {
      floatingChatLogger.error('Failed to start floating chat launcher', error);
      throw error;
    }
  },
});
