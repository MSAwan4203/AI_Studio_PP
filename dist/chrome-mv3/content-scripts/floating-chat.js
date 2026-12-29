var floatingChat=(function(){var e=`deepseek_pp_floating_chat_enabled`;async function t(){return(await chrome.storage.local.get(e))[e]!==!1}Object.freeze([`http://*/*`,`https://*/*`]);async function n(e){try{return await e.readEnabled()?await e.hasHostPermission()?{kind:`ready`}:{kind:`missing-permission`}:{kind:`disabled`}}catch(t){if(e.isContextInvalidated(t))return{kind:`invalidated`};throw t}}function r(e){let t=e instanceof Error?e.message:String(e);return t.includes(`Extension context invalidated`)||t.includes(`context invalidated`)||t.includes(`Extension context is unavailable`)}var i=`dpp-chat-launcher-css`,a=`dpp-chat-launcher-button`,o=`dpp-floating-chat-window`,s=`data-dpp-chat-launcher-owner`,c=null,l=null;function u(e,t){let n=document.getElementById(a);n&&n.getAttribute(s)===t&&(n.style.display=e?``:`none`,n.title=`Open AI Studio++ Chat`,n.setAttribute(`aria-label`,`Open AI Studio++ Chat`))}function d(e,t){let n=document.createElement(`button`);return n.id=a,n.setAttribute(s,t),n.type=`button`,n.style.display=`none`,n.innerHTML=C(e),document.body.appendChild(n),n}function f(e){let t=document.getElementById(a);!t||e&&t.getAttribute(s)!==e||t.remove()}function p(e,t){let n=document.getElementById(o);if(n){n.remove();return}if(!document.body)return;let r=document.createElement(`section`);r.id=o,r.setAttribute(s,t),r.setAttribute(`role`,`dialog`),r.setAttribute(`aria-label`,`AI Studio++ Chat`),x(r),r.innerHTML=`<div class="dpp-floating-chat__header" data-dpp-drag-handle><span class="dpp-floating-chat__title">AI Studio++ Chat</span><button class="dpp-floating-chat__close" type="button" data-dpp-floating-chat-close aria-label="Close">\u00d7</button></div><iframe class="dpp-floating-chat__frame" title="AI Studio++ Chat" src="${e}&hostTheme=${S()}"></iframe>`,r.querySelector(`[data-dpp-floating-chat-close]`)?.addEventListener(`click`,()=>r.remove()),r.querySelector(`[data-dpp-drag-handle]`)?.addEventListener(`pointerdown`,e=>m(e,r,t)),document.body.appendChild(r)}function m(e,t,n){if(e.button!==0||h(e.target))return;e.preventDefault();try{e.currentTarget.setPointerCapture(e.pointerId)}catch{}let r=t.getBoundingClientRect();c={ownerId:n,isDragging:!0,startX:e.clientX,startY:e.clientY,startRight:window.innerWidth-r.right,startBottom:window.innerHeight-r.bottom},t.classList.add(`dpp-floating-chat--dragging`),document.body.classList.add(`dpp-floating-chat-dragging`),document.addEventListener(`pointermove`,g),document.addEventListener(`pointerup`,_),document.addEventListener(`pointercancel`,_)}function h(e){return e instanceof Element&&e.closest(`button, a, input, textarea, select, [role="button"]`)!==null}function g(e){if(!c?.isDragging)return;let t=document.getElementById(o);if(!t||t.getAttribute(s)!==c.ownerId){v(c.ownerId);return}let n=e.clientX-c.startX,r=e.clientY-c.startY,i=Math.max(0,c.startRight-n),a=Math.max(0,c.startBottom-r);t.style.right=`${Math.min(i,window.innerWidth-t.offsetWidth)}px`,t.style.bottom=`${Math.min(a,window.innerHeight-t.offsetHeight)}px`}function _(){v()}function v(e){if(e&&c?.ownerId!==e)return;let t=document.getElementById(o);e&&t?.getAttribute(s)!==e||t?.classList.remove(`dpp-floating-chat--dragging`),document.body.classList.remove(`dpp-floating-chat-dragging`),c=null,document.removeEventListener(`pointermove`,g),document.removeEventListener(`pointerup`,_),document.removeEventListener(`pointercancel`,_)}function y(e){let t=document.getElementById(o);!t||e&&t.getAttribute(s)!==e||t.remove()}function b(e){let t=document.getElementById(o);t&&t.getAttribute(s)===e&&x(t)}function x(e){let t=S();e.dataset.hostTheme=t,e.classList.toggle(`dpp-floating-chat--dark`,t===`dark`)}function S(){let e=document.documentElement;return e.classList.contains(`dpp-theme-dark`)||e.dataset.dppTheme===`dark`?`dark`:`light`}function C(e){return`<span class="dpp-chat-launcher__icon" style="background-image:url('${e}')"></span>`}function w(){return`launcher-${Date.now()}-${Math.random().toString(36).slice(2)}`}function T(){if(document.getElementById(i)||!document.head)return;let e=document.createElement(`style`);e.id=i,e.textContent=`
#${a} {
  position: fixed;
  right: 22px;
  bottom: max(22px, env(safe-area-inset-bottom));
  z-index: 2147483646;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  outline: none;
  background: rgba(255,255,255,0.82);
  box-shadow: 0 14px 34px rgba(15,23,42,0.18), inset 0 1px 0 rgba(255,255,255,0.75);
  backdrop-filter: blur(18px) saturate(1.2);
  -webkit-backdrop-filter: blur(18px) saturate(1.2);
  cursor: pointer;
  transition: transform 0.12s ease;
  touch-action: none;
}
#${a}:hover { transform: scale(1.06); }
#${a}:active { transform: scale(0.98); }
html.dpp-theme-dark #${a}, [data-dpp-theme="dark"] #${a} {
  background: rgba(17,21,29,0.48);
  box-shadow: 0 18px 46px rgba(0,0,0,0.38), inset 0 1px 0 rgba(255,255,255,0.08);
}
#${a} .dpp-chat-launcher__icon {
  display: block;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background-repeat: no-repeat;
  background-size: cover;
  background-position: center;
  pointer-events: none;
}

#${o} {
  position: fixed;
  right: 22px;
  bottom: 80px;
  z-index: 2147483645;
  width: min(430px, calc(100vw - 28px));
  height: min(720px, calc(100vh - 100px));
  border: 1px solid rgba(0,0,0,0.08);
  border-radius: 18px;
  overflow: hidden;
  background: rgba(250,250,250,0.86);
  box-shadow: 0 24px 60px rgba(15,23,42,0.18);
  animation: dpp-floating-chat-in 170ms ease;
  display: flex;
  flex-direction: column;
}
#${o}.dpp-floating-chat--dark {
  border-color: rgba(148,163,184,0.22);
  background: rgba(7,9,13,0.42);
  box-shadow: 0 28px 82px rgba(0,0,0,0.52), inset 0 1px 0 rgba(255,255,255,0.06);
  backdrop-filter: blur(30px) saturate(1.18);
  -webkit-backdrop-filter: blur(30px) saturate(1.18);
}
#${o} .dpp-floating-chat__frame {
  width: 100%;
  flex: 1;
  min-height: 0;
  border: 0;
  background: transparent;
}
#${o} .dpp-floating-chat__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: rgba(255,255,255,0.95);
  border-bottom: 1px solid rgba(0,0,0,0.06);
  cursor: move;
  user-select: none;
  touch-action: none;
  flex-shrink: 0;
}
#${o}.dpp-floating-chat--dark .dpp-floating-chat__header {
  background: rgba(17,21,29,0.95);
  border-bottom-color: rgba(148,163,184,0.18);
}
#${o} .dpp-floating-chat__title {
  font: 700 13px/1.4 'Inter', 'PingFang SC', -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  color: #4d6bfe;
}
#${o}.dpp-floating-chat--dark .dpp-floating-chat__title { color: #7b93ff; }
#${o} .dpp-floating-chat__close {
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #9ca3af;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  line-height: 1;
}
#${o} .dpp-floating-chat__close:hover { background: rgba(0,0,0,0.06); color: #374151; }
#${o}.dpp-floating-chat--dark .dpp-floating-chat__close { color: #9ca3af; }
#${o}.dpp-floating-chat--dark .dpp-floating-chat__close:hover { background: rgba(255,255,255,0.08); color: #e5e7eb; }
#${o}.dpp-floating-chat--dragging { transition: none !important; user-select: none; }
#${o}.dpp-floating-chat--dragging .dpp-floating-chat__frame { pointer-events: none; }
body.dpp-floating-chat-dragging { cursor: move !important; }
body.dpp-floating-chat-dragging * { cursor: move !important; }

@keyframes dpp-floating-chat-in {
  from { opacity: 0; transform: translateY(8px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@media (max-width: 640px) {
  #${o} {
    right: 14px;
    bottom: 74px;
    width: calc(100vw - 28px);
    height: min(680px, calc(100vh - 100px));
  }
}
`,document.head.appendChild(e)}var E=null;function D(e=O){E?.();let t=e.startLauncher(),n=!1,r=()=>{t?.stop(),t=null},i=r=>{!n&&r.persisted&&!t&&(t=e.startLauncher())},a=()=>{n||(n=!0,t?.stop(),t=null,e.removePageListener(`pagehide`,r),e.removePageListener(`pageshow`,i),E===a&&(E=null))};return e.addPageListener(`pagehide`,r),e.addPageListener(`pageshow`,i),E=a,{stop:a}}var O={startLauncher:function(){if(l?.(),f(),y(),v(),!document.body)return{stop(){}};let e=w(),i,a;try{i=chrome.runtime.getURL(`icon/128.png`),a=chrome.runtime.getURL(`sidepanel.html?surface=floating-chat`)}catch(e){if(r(e))return{stop(){}};throw e}T();let o=d(i,e),s=!1,c=!1,m=0,h=0,g=0,_=0,x=e=>{if(e.button!==0)return;s=!0,c=!1,m=e.clientX,h=e.clientY;let t=o.getBoundingClientRect();g=window.innerWidth-t.right,_=window.innerHeight-t.bottom;try{o.setPointerCapture(e.pointerId)}catch{}},S=e=>{if(!s)return;let t=e.clientX-m,n=e.clientY-h;if(!c&&Math.hypot(t,n)>6&&(c=!0,o.style.cursor=`grabbing`),!c)return;let r=Math.max(0,g-t),i=Math.max(0,_-n),a=window.innerWidth-o.offsetWidth,l=window.innerHeight-o.offsetHeight;o.style.right=`${Math.min(r,a)}px`,o.style.bottom=`${Math.min(i,l)}px`,o.style.top=`auto`,o.style.left=`auto`},C=t=>{if(s){s=!1;try{o.releasePointerCapture(t.pointerId)}catch{}o.style.cursor=`pointer`,c||(t.preventDefault(),p(a,e))}};o.addEventListener(`pointerdown`,x),o.addEventListener(`pointermove`,S),o.addEventListener(`pointerup`,C),o.addEventListener(`pointercancel`,C);let E=!1,D=new MutationObserver(()=>b(e)),O=(e,t)=>{t===`local`&&`deepseek_pp_floating_chat_enabled`in e&&k()},k=async()=>{let i=await n({readEnabled:t,hasHostPermission:async()=>!0,isContextInvalidated:r});E||(i.kind===`invalidated`?A():u(i.kind===`ready`,e))},A=()=>{if(!E){E=!0,o.removeEventListener(`pointerdown`,x),o.removeEventListener(`pointermove`,S),o.removeEventListener(`pointerup`,C),o.removeEventListener(`pointercancel`,C);try{chrome.storage?.onChanged?.removeListener(O)}catch(e){if(!r(e))throw e}D.disconnect(),v(e),f(e),y(e),l===A&&(l=null)}};try{chrome.storage?.onChanged?.addListener(O)}catch(e){if(!r(e))throw e;return A(),{stop:A}}return D.observe(document.documentElement,{attributes:!0,attributeFilter:[`class`,`data-dpp-theme`]}),k(),l=A,{stop:A}},addPageListener(e,t){window.addEventListener(e,t)},removePageListener(e,t){window.removeEventListener(e,t)}},k={matches:[`<all_urls>`],runAt:`document_idle`,async main(){location.hostname!==`aistudio.google.com`&&D()}},A={debug:(...e)=>([...e],void 0),log:(...e)=>([...e],void 0),warn:(...e)=>([...e],void 0),error:(...e)=>([...e],void 0)},j=globalThis.browser?.runtime?.id?globalThis.browser:globalThis.chrome,M=class e extends Event{static EVENT_NAME=N(`wxt:locationchange`);constructor(t,n){super(e.EVENT_NAME,{}),this.newUrl=t,this.oldUrl=n}};function N(e){return`${j?.runtime?.id}:floating-chat:${e}`}var P=typeof globalThis.navigation?.addEventListener==`function`;function F(e){let t,n=!1;return{run(){n||(n=!0,t=new URL(location.href),P?globalThis.navigation.addEventListener(`navigate`,e=>{let n=new URL(e.destination.url);n.href!==t.href&&(window.dispatchEvent(new M(n,t)),t=n)},{signal:e.signal}):e.setInterval(()=>{let e=new URL(location.href);e.href!==t.href&&(window.dispatchEvent(new M(e,t)),t=e)},1e3))}}}var I=class e{static SCRIPT_STARTED_MESSAGE_TYPE=N(`wxt:content-script-started`);id;abortController;locationWatcher=F(this);constructor(e,t){this.contentScriptName=e,this.options=t,this.id=Math.random().toString(36).slice(2),this.abortController=new AbortController,this.stopOldScripts(),this.listenForNewerScripts()}get signal(){return this.abortController.signal}abort(e){return this.abortController.abort(e)}get isInvalid(){return j.runtime?.id??this.notifyInvalidated(),this.signal.aborted}get isValid(){return!this.isInvalid}onInvalidated(e){return this.signal.addEventListener(`abort`,e),()=>this.signal.removeEventListener(`abort`,e)}block(){return new Promise(()=>{})}setInterval(e,t){let n=setInterval(()=>{this.isValid&&e()},t);return this.onInvalidated(()=>clearInterval(n)),n}setTimeout(e,t){let n=setTimeout(()=>{this.isValid&&e()},t);return this.onInvalidated(()=>clearTimeout(n)),n}requestAnimationFrame(e){let t=requestAnimationFrame((...t)=>{this.isValid&&e(...t)});return this.onInvalidated(()=>cancelAnimationFrame(t)),t}requestIdleCallback(e,t){let n=requestIdleCallback((...t)=>{this.signal.aborted||e(...t)},t);return this.onInvalidated(()=>cancelIdleCallback(n)),n}addEventListener(e,t,n,r){t===`wxt:locationchange`&&this.isValid&&this.locationWatcher.run(),e.addEventListener?.(t.startsWith(`wxt:`)?N(t):t,n,{...r,signal:this.signal})}notifyInvalidated(){this.abort(`Content script context invalidated`),A.debug(`Content script "${this.contentScriptName}" context invalidated`)}stopOldScripts(){document.dispatchEvent(new CustomEvent(e.SCRIPT_STARTED_MESSAGE_TYPE,{detail:{contentScriptName:this.contentScriptName,messageId:this.id}})),this.options?.noScriptStartedPostMessage||window.postMessage({type:e.SCRIPT_STARTED_MESSAGE_TYPE,contentScriptName:this.contentScriptName,messageId:this.id},`*`)}verifyScriptStartedEvent(e){let t=e.detail?.contentScriptName===this.contentScriptName,n=e.detail?.messageId===this.id;return t&&!n}listenForNewerScripts(){let t=e=>{e instanceof CustomEvent&&this.verifyScriptStartedEvent(e)&&this.notifyInvalidated()};document.addEventListener(e.SCRIPT_STARTED_MESSAGE_TYPE,t),this.onInvalidated(()=>document.removeEventListener(e.SCRIPT_STARTED_MESSAGE_TYPE,t))}},L={debug:(...e)=>([...e],void 0),log:(...e)=>([...e],void 0),warn:(...e)=>([...e],void 0),error:(...e)=>([...e],void 0)};return(async()=>{try{let{main:e,...t}=k;return await e(new I(`floating-chat`,t))}catch(e){throw L.error(`The content script "floating-chat" crashed on startup!`,e),e}})()})();
floatingChat;