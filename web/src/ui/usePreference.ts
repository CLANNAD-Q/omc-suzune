import { useCallback, useState } from 'react';

// Only store fixed UI choices. Read before the first render so an automatic
// query never runs with the default period while the saved one is loading.
export function usePreference<T extends string>(
  name: string,
  choices: readonly [T, ...T[]],
  storage: 'localStorage' | 'sessionStorage' = 'localStorage',
) {
  const key = `omc-suzune:ui:${name}`;
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = window[storage].getItem(key);
      return choices.find(choice => choice === saved) ?? choices[0];
    } catch {
      return choices[0];
    }
  });

  const change = useCallback((next: string) => {
    const choice = choices.find(item => item === next);
    if (choice === undefined) return;
    setValue(choice);
    try {
      window[storage].setItem(key, choice);
    } catch { /* Storage may be blocked in an embedded page. Keep the in-memory choice. */ }
  }, [choices, key, storage]);
  return [value, change] as const;
}
