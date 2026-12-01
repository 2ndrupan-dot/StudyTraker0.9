import { useEffect, useRef } from 'react';

type BackHandlerEntry = {
  id: symbol;
  handler: () => void;
};

const backHandlerStack: BackHandlerEntry[] = [];

/**
 * Push a handler onto the back-button stack.
 * Returns a cleanup function that removes this handler.
 */
export function pushBackHandler(handler: () => void): () => void {
  const id = Symbol();
  backHandlerStack.push({ id, handler });
  return () => {
    const idx = backHandlerStack.findIndex((entry) => entry.id === id);
    if (idx !== -1) {
      backHandlerStack.splice(idx, 1);
    }
  };
}

/**
 * Invoke the topmost registered back handler (e.g., to close an open modal).
 * Returns true if a handler was invoked, false otherwise.
 */
export function handleBackOverlay(): boolean {
  const top = backHandlerStack[backHandlerStack.length - 1];
  if (!top) return false;
  top.handler();
  return true;
}

/**
 * Automatically registers/unregisters a back-button handler while `active` is true.
 */
export function useBackHandler(active: boolean, onBack: () => void) {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!active) return;
    return pushBackHandler(() => onBackRef.current());
  }, [active]);
}
