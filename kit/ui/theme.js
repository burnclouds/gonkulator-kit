// A colour choice for light, dark or the system setting. The choice is a display
// preference: store it under a key the app names, never in the app's data.
export const CHOICES = ['system', 'light', 'dark'];

export function themeChoice(key) {
  try {
    const choice = globalThis.localStorage?.getItem(key);
    return CHOICES.includes(choice) ? choice : 'system';
  } catch {
    return 'system';
  }
}

export function setThemeChoice(key, choice) {
  if (!CHOICES.includes(choice)) return;
  try {
    globalThis.localStorage?.setItem(key, choice);
  } catch {
    // The page still applies the choice for this visit.
  }
}

// Sets data-theme on the root element; removing it returns to the system setting.
export function applyTheme(choice, root = globalThis.document?.documentElement) {
  if (!root) return;
  if (choice === 'light' || choice === 'dark') root.dataset.theme = choice;
  else delete root.dataset.theme;
}
