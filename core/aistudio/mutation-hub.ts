export interface MutationSubscription {
  readonly matches: (mutations: readonly MutationRecord[]) => boolean;
  readonly handle: (mutations: readonly MutationRecord[]) => void;
}

export type UrlChangeListener = (nextHref: string, previousHref: string) => void;

export interface MutationHubSnapshot {
  readonly active: boolean;
  readonly deliveries: number;
  readonly subscriberCallbacks: number;
  readonly subscribers: number;
  readonly urlListeners: number;
}

export interface AiStudioMutationHub {
  start(): void;
  stop(): void;
  subscribe(subscription: MutationSubscription): () => void;
  onUrlChange(listener: UrlChangeListener): () => void;
  snapshot(): MutationHubSnapshot;
}

export interface CreateAiStudioMutationHubOptions {
  readonly root?: Node | null;
  readonly document?: Document;
  readonly getHref?: () => string;
  readonly createObserver?: (callback: MutationCallback) => MutationObserver;
  readonly reportError?: (error: unknown) => void;
}

function isElementNode(node: Node | null | undefined): node is Element {
  return Boolean(node && node.nodeType === 1);
}

export function mutationsAddMatchingElement(
  mutations: readonly MutationRecord[],
  selector: string,
): boolean {
  for (const mutation of mutations) {
    if (mutation.type !== 'childList' || mutation.addedNodes.length === 0) continue;
    for (const node of Array.from(mutation.addedNodes)) {
      if (!isElementNode(node)) continue;
      if (node.matches(selector) || node.querySelector(selector) !== null) {
        return true;
      }
    }
  }
  return false;
}

export function mutationsAffectSelector(
  mutations: readonly MutationRecord[],
  selector: string,
): boolean {
  for (const mutation of mutations) {
    if (mutation.type === 'characterData') {
      const parent = mutation.target.parentElement;
      if (parent && parent.closest(selector) !== null) {
        return true;
      }
      continue;
    }

    if (mutation.type !== 'childList') continue;

    if (isElementNode(mutation.target) && mutation.target.closest(selector) !== null) {
      return true;
    }

    for (const node of Array.from(mutation.addedNodes)) {
      if (!isElementNode(node)) continue;
      if (node.matches(selector) || node.querySelector(selector) !== null) {
        return true;
      }
    }

    for (const node of Array.from(mutation.removedNodes)) {
      if (!isElementNode(node)) continue;
      if (node.matches(selector) || node.querySelector(selector) !== null) {
        return true;
      }
    }
  }
  return false;
}

export function createAiStudioMutationHub(
  options: CreateAiStudioMutationHubOptions = {},
): AiStudioMutationHub {
  const targetDocument = options.document ?? document;
  const getHref =
    options.getHref ?? (() => (typeof window !== 'undefined' ? window.location.href : ''));
  const createObserver = options.createObserver ?? ((callback) => new MutationObserver(callback));
  const reportError =
    options.reportError ??
    ((error) => {
      console.error('[AI Studio++] MutationHub error:', error);
    });

  const subscriptions = new Set<MutationSubscription>();
  const urlListeners = new Set<UrlChangeListener>();

  let observer: MutationObserver | null = null;
  let active = false;
  let lastHref = '';
  let deliveries = 0;
  let subscriberCallbacks = 0;
  let popstateHandler: (() => void) | null = null;

  const checkUrlChange = (): void => {
    if (!active) return;
    const nextHref = getHref();
    if (nextHref === lastHref) return;
    const previousHref = lastHref;
    lastHref = nextHref;
    for (const listener of [...urlListeners]) {
      try {
        listener(nextHref, previousHref);
      } catch (error) {
        reportError(error);
      }
    }
  };

  return {
    start() {
      if (active) return;
      const target = options.root ?? targetDocument.body ?? targetDocument.documentElement;
      if (!target || typeof MutationObserver === 'undefined') return;

      active = true;
      deliveries = 0;
      subscriberCallbacks = 0;
      lastHref = getHref();

      observer = createObserver((mutations) => {
        if (!active) return;
        deliveries += 1;
        checkUrlChange();
        for (const subscription of [...subscriptions]) {
          try {
            if (!subscription.matches(mutations)) continue;
            subscriberCallbacks += 1;
            subscription.handle(mutations);
          } catch (error) {
            reportError(error);
          }
        }
      });

      observer.observe(target, {
        childList: true,
        subtree: true,
        characterData: true,
      });

      if (typeof window !== 'undefined') {
        popstateHandler = () => {
          checkUrlChange();
        };
        window.addEventListener('popstate', popstateHandler);
      }
    },

    stop() {
      active = false;
      observer?.disconnect();
      observer = null;
      if (popstateHandler && typeof window !== 'undefined') {
        window.removeEventListener('popstate', popstateHandler);
        popstateHandler = null;
      }
      subscriptions.clear();
      urlListeners.clear();
    },

    subscribe(subscription) {
      subscriptions.add(subscription);
      return () => {
        subscriptions.delete(subscription);
      };
    },

    onUrlChange(listener) {
      urlListeners.add(listener);
      return () => {
        urlListeners.delete(listener);
      };
    },

    snapshot() {
      return Object.freeze({
        active,
        deliveries,
        subscriberCallbacks,
        subscribers: subscriptions.size,
        urlListeners: urlListeners.size,
      });
    },
  };
}
