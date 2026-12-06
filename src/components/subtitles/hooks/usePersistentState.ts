import { useState, useCallback } from "react";

/**
 * Generic hook for state automatically persisted in localStorage.
 * Returns the current value and a setter that updates both
 * React state and storage simultaneously.
 *
 * @param key — localStorage key
 * @param initialValue — initial value or initializer function
 * @param serialize — converts value to string (defaults to String)
 */
export function usePersistentState<T>(
  key: string,
  initialValue: T | (() => T),
  serialize: (value: T) => string = String
): [T, (next: T) => void] {
  const [value, setValueState] = useState<T>(initialValue);

  const setValue = useCallback(
    (next: T) => {
      setValueState(next);
      try {
        localStorage.setItem(key, serialize(next));
      } catch (err) {
        console.error(
          `Ошибка сохранения состояния в localStorage (ключ: ${key}):`,
          err
        );
      }
    },
    [key, serialize]
  );

  return [value, setValue];
}
