// Pre-paint theme init (kept in sync with src/lib/theme.ts).
(() => {
	let saved = null;
	try {
		saved = localStorage.getItem("ditto-theme");
	} catch {
		// storage unavailable
	}
	const explicit = saved === "light" || saved === "dark";
	const theme = explicit ? saved : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
	document.documentElement.dataset.theme = theme;
	if (explicit) {
		for (const m of document.querySelectorAll('meta[name="theme-color"]')) {
			m.content = theme === "dark" ? "#222222" : "#fffafa";
		}
	}
})();
