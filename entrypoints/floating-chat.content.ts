/**
 * Global floating-chat launcher.
 *
 * Injects a draggable chat ball on every page that opens an iframe to the
 * sidepanel chat surface. Gated by the `deepseek_pp_floating_chat_enabled`
 * storage key (default ON). Lives on its own content script so the DeepSeek-only
 * content script does not run on unrelated sites.
 */
import {
  installGlobalCrashCapture,
  sendCrashReportViaRuntime,
  type GlobalCrashCaptureHandle,
} from '../core/diagnostics/crash-capture';
import { startChatLauncherPageLifecycle } from './content/adapters/chat-launcher-page-lifecycle';

let crashCaptureHandle: GlobalCrashCaptureHandle | null = null;

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  async main() {
    // The AI Studio++ context bar already runs on Google AI Studio.
    // Skip the global launcher there to avoid double-injection and visual overlap.
    if (location.hostname === 'aistudio.google.com') {
      return;
    }
    crashCaptureHandle?.dispose();
    crashCaptureHandle = installGlobalCrashCapture({
      runtime: 'floating-chat',
      filterToExtensionOrigin: true,
      extensionOrigin:
        typeof chrome !== 'undefined' && chrome.runtime?.getURL
          ? chrome.runtime.getURL('/')
          : undefined,
      onCrash: sendCrashReportViaRuntime,
    });
    startChatLauncherPageLifecycle();
  },
});
