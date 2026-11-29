export const consoleNavigationEvent = "flow:before-console-navigation";
type ConsoleNavigation = { proceed: () => void; restoreFocusTo?: HTMLElement | null };
export type ConsoleNavigationEvent = CustomEvent<ConsoleNavigation>;

export function requestConsoleNavigation(
  proceed: () => void,
  restoreFocusTo?: HTMLElement | null
): boolean {
  return window.dispatchEvent(
    new CustomEvent<ConsoleNavigation>(consoleNavigationEvent, {
      cancelable: true,
      detail: { proceed, restoreFocusTo },
    })
  );
}
