/**
 * Synchronous, self-contained script string injected into <head> as the very
 * first child. Runs before stylesheets parse and before the first paint, so
 * users never see a flash of opposite theme on cold load (spec FR-006).
 *
 * Keep this tiny (target <500 B minified). It must not depend on any other
 * code in the bundle — it runs before the bundle loads.
 */
export const PRE_PAINT_SCRIPT = `
(function(){try{var s=null;try{s=localStorage.getItem('axon.theme')}catch(e){}
var os=null;try{os=window.matchMedia('(prefers-color-scheme: dark)').matches}catch(e){}
var r;if(s==='light')r='light';else if(s==='dark')r='dark';else r=(os===false?'light':'dark');
var h=document.documentElement;if(r==='light')h.classList.add('light');h.setAttribute('data-theme',r);
}catch(e){}})();
`.trim();
