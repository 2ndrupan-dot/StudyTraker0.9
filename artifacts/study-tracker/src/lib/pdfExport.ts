import { Capacitor } from '@capacitor/core';

interface AndroidPrintBridge {
  printHtml: (html: string, title: string) => void;
}

/**
 * Exports a complete HTML document as a PDF / print job.
 * - On Android APK (Capacitor): delegates to the native AndroidPrintBridge
 *   (offscreen WebView + Android PrintManager) so the app WebView is never
 *   replaced by a blank/full-screen PDF page and the native Save-as-PDF dialog opens.
 * - On Web / PWA: opens a dedicated print window and invokes window.print().
 */
export function exportHtmlToPdf(html: string, title = 'Note'): void {
  const bridge = (window as unknown as { AndroidPrintBridge?: AndroidPrintBridge }).AndroidPrintBridge;
  if (Capacitor.isNativePlatform() && bridge?.printHtml) {
    bridge.printHtml(html, title || 'Note');
    return;
  }

  const win = window.open('', '_blank');
  if (!win) return;
  win.document.write(html);
  win.document.close();

  let printed = false;
  const doPrint = () => {
    if (printed) return;
    printed = true;
    win.focus();
    win.print();
  };

  win.addEventListener('load', () => {
    const fonts = (win.document as unknown as { fonts?: FontFaceSet }).fonts;
    if (fonts) {
      fonts.ready.then(doPrint);
    } else {
      setTimeout(doPrint, 200);
    }
  });
  // Safety fallback in case the load event never fires (some popup blockers).
  setTimeout(doPrint, 1500);
}
