// Shared theme helpers for the app and the 404 page. public/theme.js applies the initial theme pre-paint.

export type Theme = "light" | "dark";

const STORAGE_KEY = "ditto-theme";
const THEME_COLOR: Record<Theme, string> = { light: "#fffafa", dark: "#222222" };

export function currentTheme(): Theme {
	return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function storedTheme(): Theme | null {
	try {
		const saved = localStorage.getItem(STORAGE_KEY);
		return saved === "light" || saved === "dark" ? saved : null;
	} catch {
		return null;
	}
}

/** Apply a theme to <html> and the theme-color metas; `persist` records it as an explicit choice. */
export function applyTheme(next: Theme, persist = false): void {
	document.documentElement.dataset.theme = next;
	for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
		m.content = THEME_COLOR[next];
	}
	if (!persist) return;
	try {
		localStorage.setItem(STORAGE_KEY, next);
	} catch {
		// storage unavailable
	}
}

/** Follow OS appearance changes unless the user picked a theme explicitly. Returns an unsubscribe. */
export function followSystemTheme(onChange?: (next: Theme) => void): () => void {
	const mq = window.matchMedia("(prefers-color-scheme: dark)");
	const listener = (ev: MediaQueryListEvent) => {
		if (storedTheme()) return;
		const next = ev.matches ? "dark" : "light";
		applyTheme(next);
		onChange?.(next);
	};
	mq.addEventListener("change", listener);
	return () => mq.removeEventListener("change", listener);
}
