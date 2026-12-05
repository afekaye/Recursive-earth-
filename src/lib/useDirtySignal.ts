import { useEffect, useRef } from 'react';

export function useDirtySignal(
  dirty: boolean,
  onDirtyChange?: (dirty: boolean) => void
): void {
  const callbackRef = useRef(onDirtyChange);
  callbackRef.current = onDirtyChange;

  useEffect(() => {
    callbackRef.current?.(dirty);
  }, [dirty]);

  useEffect(
    () => () => {
      callbackRef.current?.(false);
    },
    []
  );
}
